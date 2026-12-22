import {meteredLaunch} from './quota-cost.mjs'
import {ranked} from './draft.mjs'
import {recordEvent} from './activity.mjs'
import {captureHandoff, dispatchPrompt} from './handoff.mjs'
import {deliveriesFor} from './orchestration.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {spareCalls} from './acceptance.mjs'
import { randomBytes, randomUUID } from 'node:crypto'
import { agentConfig, agentOf, effortArgs, effortOf, modelOf } from './agents.mjs'
import { catalog, observedCost, permitted, resolveChoice } from './planning.mjs'
import { choose, classifyError, quotaOf, supportsReadOnly } from './routing.mjs'
import { git, mergeWorktree, removeWorktree, setup, treeChanges, workspaceTree } from './git.mjs'
import { readPlan, savePlan } from './outline.mjs'
import { patchLine } from './knowledge.mjs'

export const MCP_TOOLS = [
  {
    name: 'fugue_quota_pool',
    description: '查询当前项目已授权账号池的实时额度、重置倒计时、可用模型、思考强度与历史表现。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'fugue_dispatch_subtask',
    description: '在隔离工作区或只读沙箱中动态派发一个独立子任务，完成后自动做三方合并冲突检测。',
    inputSchema: {
      type: 'object',
      required: ['title', 'prompt'],
      properties: {
        title: { type: 'string', description: '子任务简短标题（单行，限 120 字）' },
        prompt: { type: 'string', description: '子任务具体指令与验收要求' },
        target: { type: 'string', description: '可选目标账号与模型，如 @claude:sonnet~low；省略时自动按额度择优' },
        readonly: { type: 'boolean', description: '是否仅只读探索/审阅' },
        area: { type: 'string', description: '可选推荐修改范围（软提示路径）' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'fugue_request_escalation',
    description: '任务复杂度高于预期时，向本地调度器申请升级到更强模型或更高思考强度（严格遵守项目额度与高消耗策略）。',
    inputSchema: {
      type: 'object',
      required: ['reason'],
      properties: {
        reason: { type: 'string', description: '升级理由' },
        suggestedTarget: { type: 'string', description: '可选建议目标，如 @codex:gpt-5~high' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'fugue_sync_outline',
    description: '将运行中动态拆分的子任务或进展记录同步到当前目标的大纲中。',
    inputSchema: {
      type: 'object',
      required: ['operations'],
      properties: {
        operations: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            required: ['op', 'title'],
            properties: {
              op: { type: 'string', enum: ['add', 'note'] },
              title: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
]

export function shouldEnableConductor(engine, r, step) {
  if (!engine?.scheduler || !r || !step) return false
  if (r.direct || r.interactive || r.folder) return false
  if (step.review || step.readOnly) return false
  if (!step.routing?.pool?.length) return false
  if(step.agent&&!['codex','claude'].includes(agentConfig(step.agent,engine.commands).protocol))return false
  if(step.routing.manual||step.routing.locked||step.relayed||engine.scheduler.settings?.().maxSubtasks===0)return false
  if (step.goal) return !!step.conductor
  if (step.routing.mode === 'speed' && r.steps.filter((x) => !x.review).length <= 1 && !/自由调度|动态拆|子任务|autonomous/i.test(r.title || '')) return false
  return (
    r.steps.length >= 2 ||
    step.routing.level === 'high' ||
    /自由调度|动态拆|子任务|autonomous/i.test(r.title || '')
  )
}

export class ConductorBridge {
  constructor() {
    this.sessions = new Map()
    this.url = null
  }
  setPort(port) {
    this.url = `http://127.0.0.1:${port}/mcp`
  }
  register(engine, run, step, { maxSubtasks = 8, maxConcurrent = 3 } = {}) {
    if (!this.url) return null
    const token = randomBytes(24).toString('hex')
    const session = {
      token,
      engine,
      run,
      step,
      owner: step.routing.owner,
      pool: [...step.routing.pool],
      mode: step.routing.mode || 'balanced',
      maxSubtasks,
      maxConcurrent,
      spawned: 0,
      active: 0,
      workers: new Set(),
      closed: false,
    }
    this.sessions.set(token, session)
    return { url: this.url, token }
  }
  release(token) {
    const s = this.sessions.get(token)
    if (s) {
      s.closed = true
      for(const worker of s.workers)worker?.kill?.()
      this.sessions.delete(token)
    }
  }
  async callTool(token, name, args = {}) {
    const session = this.sessions.get(token)
    if (!session || session.closed) throw Object.assign(Error('调度会话已失效'), { code: -32001 })
    if (name === 'fugue_quota_pool') return this.quotaPool(session)
    if (name === 'fugue_dispatch_subtask') return this.dispatchSubtask(session, args)
    if (name === 'fugue_request_escalation') return this.requestEscalation(session, args)
    if (name === 'fugue_sync_outline') return this.syncOutline(session, args)
    throw Object.assign(Error('未知调度工具：' + name), { code: -32601 })
  }
  quotaPool(session) {
    const { engine, owner, pool, mode } = session
    const settings = engine.scheduler.settings()
    const now = Date.now()
    const resources = engine.scheduler
      .resources(owner)
      .filter((r) => pool.includes(r.agent))
    return {
      mode,
      reserve: settings.reserve || 0,
      expensivePolicy: settings.expensive || 'complex',
      subtasksRemaining: Math.max(0,Math.min(spareCalls(session.run,session.step)-session.active,session.maxSubtasks-session.spawned,
        Number(settings.maxSubtasks??8)-(session.run.dynamicSubtasks?.length||0)-session.active)),
      accounts: resources.map((r) => {
        const q = quotaOf(r, now)
        return {
          agent: r.agent,
          protocol: r.protocol,
          available: r.available,
          readOnly: supportsReadOnly(r.protocol),
          models: r.models || [],
          efforts: r.efforts?.default || [],
          remaining: q.remaining ?? null,
          window: q.window || null,
          resetMinutes: q.reset && q.reset > now ? Math.max(1, Math.round((q.reset - now) / 60000)) : null,
          blocked: !!q.blocked,
        }
      }),
    }
  }
  async dispatchSubtask(session, args) {
    const title = String(args?.title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120)
    const prompt = String(args?.prompt || '').trim().slice(0, 12000)
    if (!title || !prompt) throw Error('子任务需要非空的 title 和 prompt。')
    if (session.spawned >= session.maxSubtasks)
      throw Error(`已达到单次目标动态子任务上限（${session.maxSubtasks}）。`)
    if (session.active >= session.maxConcurrent)
      throw Error(`已达到并发子任务上限（${session.maxConcurrent}），请稍候再试。`)

    const { engine, run, owner, pool, mode } = session
    const settings = engine.scheduler.settings()
    if(spareCalls(run,session.step)<=session.active)throw Error('已达到目标额外调用上限')
    const used=run.dynamicSubtasks||[]
    const cap=Math.min(session.maxSubtasks,Number(settings.maxSubtasks??8))
    if(used.length+session.active>=cap)throw Error('已达到目标累计子任务上限')
    const budget=Number(settings.subtaskTokens)||0
    if(budget>0 && (session.active||used.some(t=>!t.meter?.length)||used.reduce((n,t)=>n+t.tokens,0)>=budget))
      throw Error('子任务预算已用完或尚无完整用量数据')
    const readonly = !!args?.readonly
    const resources = engine.scheduler
      .resources(owner)
      .filter((r) => pool.includes(r.agent))

    let chosenAgent, chosenModel, chosenEffort, reason
    if (args?.target) {
      const target = String(args.target).trim()
      const agent = agentOf(target, engine.commands)
      if (!agent || !pool.includes(agent))
        throw Error('目标账号不在本项目已授权池内：' + target)
      const protocol = agentConfig(agent, engine.commands).protocol
      if (readonly && !supportsReadOnly(protocol))
        throw Error('只读子任务需要支持只读模式的账号：' + target)
      const rows = catalog(resources, false)
      const row = resolveChoice(rows, target)
      if (!row || !permitted(row, settings, mode, 'medium', false))
        throw Error('目标模型超出额度预留或高消耗策略限制：' + target)
      const eff = effortOf(target)
      if (eff) effortArgs(protocol, eff)
      chosenAgent = agent
      chosenModel = row.model || undefined
      chosenEffort = eff || undefined
      reason = '总控模型指定子任务分工'
    } else {
      const filtered = resources.map((r) => {
        if (!r.models?.length) return r
        const models = r.models.filter((m) =>
          permitted(observedCost(r.stats, r.agent, m), settings, mode, 'medium'),
        )
        return { ...r, models, available: r.available && !!models.length }
      })
      const pick = choose({ title, review: readonly }, filtered, mode)
      if (!pick) throw Error('已授权账号池内没有可用额度派发子任务。')
      chosenAgent = pick.agent
      chosenModel = pick.model || undefined
      chosenEffort = pick.effort || undefined
      reason = pick.reason
    }

    session.spawned++
    session.active++
    const job = { id: randomUUID(), record: run.record }
    const root = engine.root
    const parent=session.step
    const index=run.steps.indexOf(parent)
    const turn={id:job.id,time:Date.now(),index,parentId:parent.node.meta.uid,title,agent:chosenAgent,model:chosenModel||'',readonly}
    let worker
    try {
      const before = workspaceTree(run)
      const base = git(root, [
        '-c', 'user.name=Fugue', '-c', 'user.email=fugue@localhost',
        'commit-tree', before, '-p', run.base, '-m', 'Fugue subtask base',
      ])
      setup(root, job, base)
      const hintArea = typeof args?.area === 'string' && args.area.trim() ? args.area.trim().slice(0, 180) : ''
      const instruction = [
        '当前是 Fugue 总控模型动态委派的独立子任务。请亲自完成本子任务，不要再次委派。',
        '子任务：' + title,
        prompt,
        hintArea ? '建议优先修改范围：' + hintArea : '',
      ].filter(Boolean).join('\n\n')

      const child={node:{title,meta:{uid:job.id}},readOnly:readonly,context:parent.context,
        prompt:[instruction,parent.context?.prompt&&'父任务背景，遵守原始约束，仅执行子任务：',parent.context?.prompt].filter(Boolean).join('\n')}
      const {prompt:workerPrompt,metrics}=dispatchPrompt({...run,cwd:job.cwd},child,deliveriesFor(run,index),null,'')
      turn.contextMetrics=metrics
      let output = '', error = ''
      await new Promise((resolve) => {
        try {
          worker=meteredLaunch(engine.scheduler,turn,
            {measurementRun:run,
              agent: chosenAgent,
              taskTitle: title,
              model: chosenModel,
              effort: chosenEffort,
              fast: !!engine.scheduler?.settings?.().fastMode,
              cwd: job.cwd,
              prompt: workerPrompt,
              review: readonly,
              permission: parent.node.meta.restrict==='workspace' ? 'default' : run.fullAccess ? 'full' : engine.permission?.(),
              commands: engine.commands,
            },
            (type, value) => {
              recordEvent(turn,type,value)
              if (type === 'limits') engine.scheduler?.observe(chosenAgent, value)
              if (type === 'message') output = value
              if (type === 'error' || type === 'unstructured') error = String(value)
              if (type === 'exit') {
                if (value !== 0) error ||= 'CLI 退出码 ' + value
                if (classifyError(error) === 'limit')
                  engine.scheduler?.block(chosenAgent, chosenModel)
                resolve()
              }
            },
          )
          session.workers.add(worker)
        } catch (e) {
          error = e.message
          resolve()
        }
      })

      if(session.closed||run.stopRequested)error='父任务已结束，跳过合入'
      const affected = treeChanges(job, before)
      turn.tree=affected.after
      turn.files=affected.files
      turn.handoff=captureHandoff({...child,context:undefined,last:output},turn,job.cwd)
      turn.elapsed=Date.now()-turn.time
      let status = error ? 'failed' : 'ok'
      let conflictFiles = []
      if (!error && readonly && affected.files.length) {
        status = 'failed'
        error = '只读子任务产生了文件变更，已阻止合入。'
      } else if (!error && !readonly && affected.files.length) {
        const baseline = workspaceTree(run)
        const merged = mergeWorktree(root, run, base, affected.after)
        if (!merged.ok) {
          status = 'conflict'
          conflictFiles = merged.conflict.files
          const conflictFile = path.join(
            path.dirname(run.record),
            'conflict-subtask-' + session.spawned + '.diff',
          )
          if (affected.diff) fs.writeFileSync(conflictFile, affected.diff)
        } else {
          const pending=run.pendingChange
          run.pendingChange = {
            baseline,
            id: randomUUID(),
            time: Date.now(),
            kind: 'subtask',
            prompt: title,
            files: [],
          }
          try{engine.finishChange(run, 'done')}finally{if(pending)run.pendingChange=pending}
        }
      }
      ;(run.dynamicSubtasks ??= []).push(Object.assign(turn,{
        agent: chosenAgent,
        model: chosenModel || '',
        effort: chosenEffort || '',
        readonly,
        status,
        files: affected.files,
        reason,
      }))
      engine.log(
        run,
        `[子任务] ${title} · ${[chosenAgent, chosenModel].filter(Boolean).join(' / ')} · ${status}\n`,
      )
      engine.persist(run)
      return {
        status,
        handoff:turn.handoff,
        agent: chosenAgent,
        model: chosenModel || '',
        effort: chosenEffort || '',
        readonly,
        files: affected.files,
        conflictFiles,
        error: error || undefined,
        output: output.slice(0, 6000),
      }
    } finally {
      session.workers.delete(worker)
      session.active--
      if (job.cwd && fs.existsSync(job.cwd)) {
        try {
          removeWorktree(root, job)
        } catch {}
      }
    }
  }
  requestEscalation(session, args) {
    const reason = String(args?.reason || '').trim().slice(0, 300)
    if (!reason) throw Error('请提供升级原因。')
    const { engine, run, step, owner, pool, mode } = session
    const settings = engine.scheduler.settings()
    if(step.routing?.manual||step.routing?.locked||step.relayed||run.fullAccess||step.pendingUpgrade||step.upgradeUsed)
      return {approved:false,reason:'当前分工已锁定或已申请升级'}
    const resources = engine.scheduler
      .resources(owner)
      .filter((r) => pool.includes(r.agent))
    let approvedTarget = '', approvedEffort = '', note = ''
    if (args?.suggestedTarget) {
      const target = String(args.suggestedTarget).trim()
      const agent = agentOf(target, engine.commands)
      if (!agent || !pool.includes(agent))
        return { approved: false, reason: '建议账号不在本项目已授权池内。' }
      const rows = catalog(resources, !!step.vision)
      const row = resolveChoice(rows, target)
      if (!row || !permitted(row, settings, mode, 'high', false))
        return { approved: false, reason: '建议模型超出当前高消耗策略或额度预留限制。' }
      approvedTarget = row.token
      approvedEffort = effortOf(target) || (row.efforts.includes('high')?'high':'')
      if(approvedEffort&&!row.efforts.includes(approvedEffort))return {approved:false,reason:'不支持该思考强度'}
      note = '已按高复杂度策略批准指定升级'
    } else {
      const rows=catalog(resources,!!step.vision).filter(row=>permitted(row,settings,mode,'high')&&
        (row.token!=='@'+step.agent+(step.model?':'+encodeURIComponent(step.model):'')||
          (row.efforts.includes('high')&&!['high','xhigh','max'].includes(step.effort))))
      const best=ranked(rows,settings,'quality',{title:step.node.title,level:'high',domain:step.routing.domain},false)[0]
      const pick=best&&{token:best.row.token,effort:best.effort,reason:best.reason}
      if (!pick) return { approved: false, reason: '账号池内暂无更强可用模型。' }
      approvedTarget = pick.token
      approvedEffort = pick.effort || ''
      note = pick.reason
    }
    if(approvedTarget==='@'+step.agent+(step.model?':'+encodeURIComponent(step.model):'')&&approvedEffort===(step.effort||''))
      return {approved:false,reason:'已在使用该模型和强度'}
    step.pendingUpgrade={token:approvedTarget+(approvedEffort?(approvedTarget.includes(':')?'~':':~')+approvedEffort:''),reason}
    ;(run.escalations ??= []).push({
      time: Date.now(),
      from: '@' + step.agent + (step.model ? ':' + step.model : ''),
      to: approvedTarget,
      effort: approvedEffort,
      reason,
      approved: true,
    })
    engine.log(run, `[申请升级] ${reason} → 批准 ${approvedTarget}${approvedEffort ? '~' + approvedEffort : ''}\n`)
    engine.persist(run)
    return { approved: true, target: approvedTarget, effort: approvedEffort, reason: note, next:'停止修改并输出交接摘要，Fugue 将在本轮结束后切换模型继续。' }
  }
  syncOutline(session, args) {
    const ops = Array.isArray(args?.operations) ? args.operations.slice(0, 10) : []
    if (!ops.length) throw Error('请提供至少一条大纲同步操作。')
    const { engine, step } = session
    const plan = readPlan(engine.root)
    const goalUid = step.goal || step.node.meta.uid
    const anchor = plan.nodes.find((n) => n.meta.uid === goalUid)
    if (!anchor) return { synced: 0, note: '未找到关联目标节点，跳过同步。' }
    const lines = plan.text.split(/\r?\n/)
    const eol = plan.text.includes('\r?\n') ? '\r\n' : '\n'
    let insertAt = anchor.line + 1
    while (insertAt < lines.length) {
      const node = plan.nodes.find((n) => n.line === insertAt)
      if (node && node.indent <= anchor.indent) break
      insertAt++
    }
    const added = []
    const indent = ' '.repeat(anchor.indent + 2)
    for (const op of ops) {
      const clean = String(op?.title || '').replace(/[\r\n]+/g, ' ').replace(/<!--/g, '').trim().slice(0, 160)
      if (!clean) continue
      if (op.op === 'note') {
        added.push(indent + '- 摘要：' + clean)
      } else if (op.op === 'add') {
        added.push(patchLine(indent + '- ' + clean, { kind: 'task', uid: randomUUID(), status: 'completed' }))
      }
    }
    if (!added.length) return { synced: 0 }
    lines.splice(insertAt, 0, ...added)
    savePlan(engine.root, plan.revision, lines.join(eol))
    engine.notify()
    return { synced: added.length }
  }
  async handleRpc(token, message) {
    const id = message?.id ?? null
    const method = message?.method
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'fugue-conductor', version: '0.1.0' },
        },
      }
    }
    if (method === 'notifications/initialized') return null
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } }
    }
    if (method === 'tools/call') {
      try {
        const result = await this.callTool(token, message.params?.name, message.params?.arguments || {})
        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(result) }] },
        }
      } catch (e) {
        return {
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: e.message || String(e) }] },
        }
      }
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: 'Unsupported MCP method: ' + method },
    }
  }
}
