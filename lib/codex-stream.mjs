import {tapSummary} from './activity.mjs'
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
  permission, requireWrite=false,
  session, interactiveApproval=false,
  outputSchema,
  onPhase,
}) {
  let threadId,
    turnId,
    complete = false,
    stage = 1
  const approvals=new Map()
  const readonly=review||permission==='readonly'
  const ask=interactiveApproval&&!readonly&&permission!=='auto'&&permission!=='full'
  const requested=readonly?'read-only':permission==='full'?'danger-full-access':'workspace-write'
  function publish(){
    event('approval',approvals.values().next().value||null)
  }
  const pending = new Map()
  const timeout = setTimeout(
    () => finish('Codex 启动超时，请检查 CLI 或登录状态。'),
    45000,
  )
  timeout.unref()
  function finish(error) {
    if (complete) return
    complete = true
    if(approvals.size){approvals.clear();publish()}
    clearTimeout(timeout)
    if (error) event('error', error)
    close()
  }
  const request = (id, method, params) => send({ id, method, params })
  request(1, 'initialize', {
    clientInfo: { name: 'fugue', title: 'Fugue', version: '0.0.3' },
  })
  function receive({ method, id, params: p = {}, error, result }) {
    if (complete) return
    if (method && id != null) {
      if(ask&&method==='item/commandExecution/requestApproval'){
        const net=p.networkApprovalContext
        const command=p.command
        if(!threadId||!turnId||p.threadId!==threadId||p.turnId!==turnId||
           !(net?.host||typeof command==='string'&&command.trim())||
           (Array.isArray(p.availableDecisions)&&!p.availableDecisions.includes('accept'))){
          send({id,result:{decision:'decline'}})
          return
        }
        approvals.set(id,{id,command,host:net?.host,session:p.availableDecisions?.includes('acceptForSession')===true,protocol:net?.protocol,cwd:p.cwd||cwd,reason:p.reason,item:p.itemId})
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
      if (id !== stage) return
      if (error) return finish(error.message || 'Codex 请求失败')
      if (stage === 1) {
        stage = 2
        send({ method: 'initialized', params: {} })
        request(2, session ? 'thread/resume' : 'thread/start', {
          ...(session ? { threadId: session } : {}),
          cwd,
          model: model || undefined,
          sandbox: requested,
          ...(!readonly && permission==='auto'
            ? {approvalPolicy:'on-request',approvalsReviewer:'auto_review'}
            : {approvalPolicy:ask?'on-request':'never'}),
        })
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
        clearTimeout(timeout)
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
    decide(id,allow){
      if(complete||!approvals.has(id)||approvals.keys().next().value!==id)throw Error('审批请求已失效。')
      if(allow==='session'&&!approvals.get(id).session)throw Error('当前请求不支持会话授权。')
      approvals.delete(id)
      send({id,result:{decision:allow==='session'?'acceptForSession':allow?'accept':'decline'}})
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
