import {tapSummary} from './activity.mjs'

const configId = 5, requirementsId = 6

function needsWindowsSandbox(config) {
  return config && typeof config === 'object' && !Array.isArray(config) &&
    config.windows?.sandbox == null && config.windows?.allow_mxc !== false &&
    config.features?.prefer_mxc == null && config.default_permissions == null &&
    (config.sandbox_mode == null || config.sandbox_mode === 'workspace-write')
}

function allowsMxc(policy) {
  // A null policy means no managed requirements. A missing response is unknown.
  if (policy === null) return true
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return false
  const allows = (list, value) => list == null || (Array.isArray(list) && list.includes(value))
  return policy.defaultPermissions == null && policy.allowedPermissionProfiles == null &&
    policy.featureRequirements?.prefer_mxc !== false &&
    allows(policy.allowedSandboxModes, 'workspace-write') &&
    allows(policy.allowedWindowsSandboxImplementations, 'mxc')
}

// Codex app-server stdio lifecycle. Never retry a submitted turn automatically.
export function codexStream({
  send,
  event,
  close,
  prompt, images = [],
  cwd,
  model,
  effort,
  review,
  permission, requireWrite=false, windows=false,
  session, interactiveApproval=false,
  outputSchema,
  onPhase,
}) {
  let threadId,
    turnId,
    complete = false,
    stage = 1
  const approvals=new Map()
  const steering=new Map()
  let sequence=0
  const readonly=review||permission==='readonly'
  const ask=interactiveApproval&&!readonly&&permission!=='auto'&&permission!=='full'
  const requested=readonly?'read-only':permission==='full'?'danger-full-access':'workspace-write'
  function publish(){
    event('approval',approvals.values().next().value||null)
  }
  const pending = new Map()
  function finish(error) {
    if (complete) return
    complete = true
    for(const text of steering.values())event('steerUnknown',text)
    steering.clear()
    if(approvals.size){approvals.clear();publish()}
    if (error) event('error', error)
    close()
  }
  const request = (id, method, params) => send({ id, method, params })
  function startThread(preferMxc=false) {
    stage = 2
    const autoReview = !readonly && permission === 'auto'
    request(2, session ? 'thread/resume' : 'thread/start', {
      ...(session ? { threadId: session } : {}),
      cwd,
      model: model || undefined,
      sandbox: requested,
      ...(preferMxc ? { config: { 'features.prefer_mxc': true } } : {}),
      approvalPolicy: ask || autoReview ? 'on-request' : 'never',
      // Selecting a sandbox can change the CLI's default approval reviewer.
      ...(autoReview ? { approvalsReviewer: 'auto_review' } : {}),
      ...(preferMxc && ask ? { approvalsReviewer: 'user' } : {}),
    })
  }
  request(1, 'initialize', {
    clientInfo: { name: 'fugue', title: 'Fugue', version: '0.0.3' },
  })
  function receive({ method, id, params: p = {}, error, result }) {
    if (complete) return
    if (method && id != null) {
      if(ask&&method==='item/fileChange/requestApproval'){
        if(!threadId||!turnId||p.threadId!==threadId||p.turnId!==turnId)return send({id,result:{decision:'decline'}})
        approvals.set(id,{id,command:'Codex · 文件变更 '+(p.grantRoot||p.itemId||''),singleUse:true,session:false,
          cwd,reason:p.reason||'允许本次文件变更',item:p.itemId})
        if(approvals.size===1)publish()
        return
      }
      if(ask&&method==='item/commandExecution/requestApproval'){
        const net=p.networkApprovalContext
        const command=p.command
        const singleUse=!!p.kind&&p.kind!=='command'
        const options=p.availableDecisions??p.available_decisions??p.decisions
        const decisions=Array.isArray(options)?options.map(o=>typeof o==='string'?o:o?.type??o?.decision):null
        if(!threadId||!turnId||p.threadId!==threadId||p.turnId!==turnId||
           !(net?.host||typeof command==='string'&&command.trim())||
           (decisions&&!decisions.includes('accept'))){
          send({id,result:{decision:'decline'}})
          return
        }
        approvals.set(id,{id,command,host:net?.host,singleUse,session:!singleUse&&!!(decisions?.includes('acceptForSession')||decisions?.includes('accept_for_session')||!decisions&&p.kind==='command'),protocol:net?.protocol,cwd:p.cwd||cwd,reason:p.reason,item:p.itemId})
        if(approvals.size===1)publish()
        return
      }
      send({
        id,
        error: { code: -32601, message: 'Interactive requests unavailable' },
      })
      return
    }
    if (!method) {
      if(steering.has(id)){
        const text=steering.get(id)
        steering.delete(id)
        event(error?'steerRejected':result?.turnId===turnId?'steerAccepted':'steerUnknown',text)
        return
      }
      if (id !== stage) return
      // An isolated CODEX_HOME may have no Windows sandbox selected. In that
      // case Codex can silently reduce workspace-write to read-only. Let the
      // CLI select MXC when supported, without changing the user's config.
      if (stage === configId) {
        if (error || !needsWindowsSandbox(result?.config)) return startThread()
        stage = requirementsId
        return request(requirementsId, 'configRequirements/read', {})
      }
      if (stage === requirementsId) return startThread(!error && allowsMxc(result?.requirements))
      if (error) return finish(error.message || 'Codex 请求失败')
      if (stage === 1) {
        send({ method: 'initialized', params: {} })
        if (windows && requested === 'workspace-write') {
          stage = configId
          return request(configId, 'config/read', { cwd, includeLayers: false })
        }
        startThread()
      } else if (stage === 2) {
        threadId = result?.thread?.id
        if (!threadId) return finish('Codex 未返回会话。')
        if(result.sandbox||result.approvalPolicy){
          const raw=result.sandbox?.type??result.sandbox
          const sandbox=({readOnly:'read-only',workspaceWrite:'workspace-write',dangerFullAccess:'danger-full-access',
            'read-only':'read-only','workspace-write':'workspace-write','danger-full-access':'danger-full-access'})[raw]||'unknown'
          const approval=typeof result.approvalPolicy==='string'?result.approvalPolicy:'unknown'
          onPhase?.({kind:'permissions',requested,sandbox,approval})
          // Never widen the sandbox. Avoid a paid turn only when the CLI
          // explicitly rules out both writing and asking for permission.
          if(requireWrite&&sandbox==='read-only'&&approval==='never'){
            event('permissionDenied',true)
            return finish('子任务需要交付文件，当前会话只读且不允许申请写入。')
          }
        }
        event('session', threadId)
        stage = 3
        request(3, 'turn/start', {
          threadId,
          effort: effort || undefined,
          ...(outputSchema ? { outputSchema } : {}),
          input: [{ type: 'text', text: prompt }, ...images.map(path=>({type:'localImage',path}))],
        })
      } else if (stage === 3) {
        turnId = result?.turn?.id
        stage = 4
        onPhase?.({ kind: 'turnStarted', at: Date.now() })
      }
      return
    }
    if (
      !threadId ||
      p.threadId !== threadId ||
      (turnId && p.turnId && p.turnId !== turnId)
    )
      return
    if(method==='item/completed'){
      for(const [key,a] of approvals)if(a.item&&a.item===p.item?.id){approvals.delete(key);publish()}
    }
    if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') {
      if (!pending.has(p.itemId)) pending.clear()
      const value = (pending.get(p.itemId) || '') + p.delta
      pending.set(p.itemId, value)
      event('partial', value)
    }
    if (method === 'item/started' || method === 'item/completed') {
      const item = p.item,
        done = method === 'item/completed'
      if (!item) return
      if (item.type === 'userMessage' && done) onPhase?.({ kind: 'userMessage', at: Date.now() })
      if (item.type === 'reasoning')
        onPhase?.({ kind: 'reasoning', status: done ? 'done' : 'running', id: item.id, at: Date.now() })
      if (item.type === 'agentMessage') {
        if (!done && !pending.has(item.id)) pending.clear()
        if (done) {
          const text = item.text || pending.get(item.id)
          pending.clear()
          if (text) event('message', text)
        }
      }
      const status = !done
        ? 'running'
        : item.status === 'failed' || item.exitCode
          ? 'failed'
          : 'done'
      const add = (kind, label, id = item.id) => {
        if (label)
          event('activity', {
            kind,
            label,
            status,
            id,
            ...(kind==='命令'?{cwd:item.cwd||cwd}:{}),
            output: item.aggregatedOutput?.slice(-4000),
            ...(kind==='命令'&&done?{exitCode:item.exitCode,durationMs:item.durationMs,tap:tapSummary(item.aggregatedOutput)}:{}),
          })
      }
      if (item.type === 'commandExecution') add('命令', item.command)
      if (item.type === 'fileChange')
        for (const change of item.changes || [])
          add('文件变更', change.path, item.id + ':' + change.path)
      if (item.type === 'webSearch') add('搜索', item.query)
      if (item.type === 'mcpToolCall') add('工具', item.tool)
      if (item.type === 'collabAgentToolCall') add('子任务',[item.tool,...(item.receiverThreadIds||[])].join(' · '))
      if (item.type === 'contextCompaction') add('压缩','Codex 上下文压缩')
    }
    if (method === 'turn/completed' && (!turnId || p.turn?.id === turnId)) {
      if (p.turn?.status !== 'completed')
        return finish(p.turn?.error?.message || 'Codex 执行未完成')
      for (const text of pending.values()) if (text) event('message', text)
      finish()
    }
  }
  return {
    receive,
    steer(text){
      if(complete||readonly||stage!==4||!threadId||!turnId||approvals.size||steering.size)return false
      const id='fugue-steer-'+ ++sequence
      steering.set(id,text)
      request(id,'turn/steer',{threadId,expectedTurnId:turnId,input:[{type:'text',text}]})
      return true
    },
    interrupt(){
      if(complete||!threadId||!turnId)return false
      request('fugue-stop','turn/interrupt',{threadId,turnId})
      finish()
      return true
    },
    decide(id,allow){
      if(complete||!approvals.has(id)||approvals.keys().next().value!==id)throw Error('审批请求已失效。')
      if(allow==='session'&&!approvals.get(id).session)throw Error('当前请求不支持会话授权。')
      send({id,result:{decision:allow==='session'?'acceptForSession':allow?'accept':'decline'}})
      approvals.delete(id)
      publish()
    },
    acceptsUsage(p) {
      return (
        stage === 4 &&
        (!p?.threadId || p.threadId === threadId) &&
        (!p?.turnId || p.turnId === turnId)
      )
    },
    ended() {
      if (!complete) finish('Codex 在返回结果前退出。')
    },
  }
}
