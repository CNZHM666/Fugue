import { randomUUID } from 'node:crypto'
import { chatProgress } from './chat-progress.mjs'
import { meteredLaunch } from './quota-cost.mjs'
import { agentOf, modelOf, effortOf, checkAgent } from './agents.mjs'
import { supportsReadOnly, costly } from './routing.mjs'
import {composeContext} from './context.mjs'
import {normalizeSlot,rememberSession,sessionsFor} from './model-sessions.mjs'

const clip = (v, n) => String(v || '').trim().slice(0, n)

function defaultSideModel(engine, preferred = '') {
  const tryToken = (tok) => {
    const clean = String(tok || '').trim()
    if (!clean || !/^@[\w-]+(?::[^~\s]*(?:~[a-z]+)?)?$/.test(clean)) return ''
    const agent = agentOf(clean, engine.commands)
    if (!agent) return ''
    const cli = checkAgent(agent, engine.commands)
    return cli.available && supportsReadOnly(cli) ? clean : ''
  }
  const fromPreferred = tryToken(preferred)
  if (fromPreferred) return fromPreferred
  const fromPlanner = tryToken(engine.scheduler?.settings?.()?.planner)
  if (fromPlanner) return fromPlanner
  const names = engine.agentNames?.() || []
  const ro = names.find((id) => {
    const cli = checkAgent(id, engine.commands)
    return cli.available && supportsReadOnly(cli)
  })
  return ro ? '@' + ro : ''
}

export function createSideChat({ load, save }) {
  const active = new Map()

  function readStore(root) {
    const raw = load(root)
    if (!raw || typeof raw !== 'object') {
      return { modelMode: 'follow', model: '', sessionsByModel: [], turns: [] }
    }
    return {
      modelMode: raw.modelMode === 'manual' ? 'manual' : 'follow',
      model: typeof raw.model === 'string' ? raw.model : '',
      lastModel: typeof raw.lastModel === 'string' ? raw.lastModel : '',
      sessionsByModel:raw.sessionsByModel,
      turns: Array.isArray(raw.turns) ? raw.turns : [],
    }
  }

  function validateModel(assignment, engine) {
    const clean = String(assignment || '').trim()
    if (!clean) return ''
    if (!/^@[\w-]+(?::[^~\s]*(?:~[a-z]+)?)?$/.test(clean)) throw Error('模型格式无效，请重新选择。')
    const agent = agentOf(clean, engine.commands)
    if (!agent) throw Error('所选模型不可用，请重新选择。')
    const cli = checkAgent(agent, engine.commands)
    if (!cli.available) throw Error('所选账号未就绪，请先检查登录状态。')
    if (!supportsReadOnly(cli)) throw Error('侧边聊天仅支持只读问答模型，请换选支持只读的账号。')
    return clean
  }

  function warmModelsFor(store, engine) {
    return sessionsFor(engine,store).map(entry=>entry.token)
  }

  return async function sideChat(engine, b = {}) {
    const root = engine.root
    const op = b.op || 'get'

    if (op === 'progress') {
      const job = active.get(root)
      return job ? job.read(b) : {}
    }
    if (op === 'stop') {
      const job = active.get(root)
      if (job && (!b.key || job.key === b.key)) {
        job.cancelled = true
        job.abort?.()
      }
      return { ok: true }
    }

    const store = readStore(root)

    if (op === 'get') {
      const followed = defaultSideModel(engine, b.preferredModel)
      const effectiveModel =
        store.modelMode === 'manual' && store.model && agentOf(store.model, engine.commands)
          ? store.model
          : followed
      return {
        modelMode: store.modelMode,
        model: effectiveModel,
        followedModel: followed,
        lastModel: store.lastModel || '',
        warmModels: warmModelsFor(store, engine),
        turns: store.turns.slice(-60),
        busy: active.has(root),
      }
    }

    if (op === 'set-model') {
      if (b.follow === true || !String(b.model || '').trim()) {
        store.modelMode = 'follow'
        store.model = ''
        save(root, store)
        const followed = defaultSideModel(engine, b.preferredModel)
        return {
          modelMode: 'follow',
          model: followed,
          followedModel: followed,
          warmModels: warmModelsFor(store, engine),
        }
      }
      const nextModel = validateModel(b.model, engine)
      store.modelMode = 'manual'
      store.model = nextModel
      save(root, store)
      return {
        modelMode: 'manual',
        model: store.model,
        warmModels: warmModelsFor(store, engine),
      }
    }

    if (op === 'clear') {
      if (active.has(root)) throw Error('请先停止当前侧边回复。')
      store.turns = []
      store.sessionsByModel = []
      store.lastModel = ''
      save(root, store)
      const followed = defaultSideModel(engine, b.preferredModel)
      const effectiveModel =
        store.modelMode === 'manual' && store.model && agentOf(store.model, engine.commands)
          ? store.model
          : followed
      return {
        modelMode: store.modelMode,
        model: effectiveModel,
        followedModel: followed,
        warmModels: [],
        turns: [],
      }
    }

    if (op !== 'ask') throw Error('未知的侧边聊天操作。')
    if (active.has(root)) throw Error('请等待当前侧边聊天回复完成。')

    const question = clip(b.text, 12000)
    if (!question) throw Error('请输入问题。')

    const requested = b.follow === true
      ? defaultSideModel(engine, b.preferredModel)
      : (b.model || (store.modelMode === 'manual' ? store.model : '') || defaultSideModel(engine, b.preferredModel))
    const assignment = validateModel(requested, engine)
    if (!assignment) throw Error('当前没有可用的只读问答模型，请先配置账号。')

    const agent = agentOf(assignment, engine.commands)
    const model = modelOf(assignment)
    const effort = effortOf(assignment)
    const { scheduler, commands } = engine
    if (scheduler?.settings?.()?.expensive === 'never' && costly(model)) {
      throw Error('当前策略已禁止使用高消耗模型，请换选其他模型。')
    }
    if (scheduler?.cachedModels?.(agent)?.reason === 'sign_in') {
      throw Error('所选账号尚未登录，请先登录后重试。')
    }
    const cli = checkAgent(agent, commands)

    const slots=sessionsFor(engine,store)
    const cached=slots.find(s=>s.token===normalizeSlot(assignment))
    const {history}=composeContext(store,'side',cached)
    const prevAgent = store.lastModel ? agentOf(store.lastModel, commands) : ''
    const crossAgent = !!(store.turns.length && prevAgent && prevAgent !== agent)

    const contextLabel = clip(b.contextLabel, 140)
    const contextText = clip(b.contextText, 6000)
    const sysPrompt =
      '你是 Fugue 项目侧边栏中的独立轻量问答助手（完全独立于项目主 Agent，不修改代码、不创建任务、不写入记忆文件）。' +
      '请直接用用户的语言以简洁清晰的 Markdown 回答问题；可以只读查阅当前项目文件辅助作答，严禁编辑任何文件、严禁执行会改动状态的命令，也不要输出任何协议标记。'

    const contextBlock = contextText
      ? `用户附带的当前参考上下文（${contextLabel || '参考资料'}，仅供参考，不授予修改权限）：\n${contextText}`
      : ''

    let resumeId = cached?.id
    let cacheState = !store.turns.length
      ? 'fresh'
      : cached
        ? (cached.after === store.turns.length ? 'reused' : 'delta-reused')
        : (crossAgent ? 'cross-agent' : 'rebuilt')

    const buildPrompt=resuming=>[!resuming&&sysPrompt,history(resuming),contextBlock,'用户问题：'+question].filter(Boolean).join('\n\n')
    const fullPrompt=buildPrompt(!!resumeId)

    const sentAt = Date.now()
    const ticket = chatProgress(b.key || randomUUID())
    active.set(root, ticket)
    ticket.stage('等待模型响应…')

    const sample = {
      agent,
      model,
      effort,
      time: sentAt,
      planId: randomUUID(),
      discussion: true,
      sideChat: true,
    }

    try {
      const result = await new Promise((resolve, reject) => {
        let answer = ''
        let issue = ''
        let session = resumeId
        const runCall = (promptText, resumeToken) => {
          const job = meteredLaunch(
            scheduler,
            sample,
            {
              manualModel: true,
              agent,
              model,
              effort,
              fast: b.fast === true,
              commands,
              cwd: root,
              session: resumeToken,
              review: true,
              permission: 'readonly',
              prompt: promptText,
            },
            (event, value) => {
              if (event === 'meter') sample.meter = value
              if (event === 'phase') ticket.onPhase(value)
              if (event === 'partial') ticket.onPartial(value)
              if (event === 'activity') ticket.onActivity(value)
              if (event === 'session' && typeof value === 'string' && /^[\w.-]{1,200}$/.test(value)) {
                session = value
              }
              if (event === 'limits') scheduler?.observe?.(agent, value)
              if (event === 'message') answer = String(value).slice(-24000)
              if (event === 'error') issue = String(value)
              if (event === 'exit') {
                if (ticket.cancelled) {
                  reject(Error('已停止回复'))
                } else if (value || issue || !answer) {
                  if (resumeToken && /session|resume|conversation|thread|会话/i.test(issue || '')) {
                    answer = ''
                    issue = ''
                    session = undefined
                    cacheState = crossAgent ? 'cross-agent' : 'rebuilt'
                    const replay = buildPrompt(false)
                    currentJob = runCall(replay, undefined)
                    return
                  }
                  reject(Error(issue || '未收到回复'))
                } else {
                  resolve({ message: answer, session })
                }
              }
            },
          )
          return job
        }
        let currentJob = runCall(fullPrompt, resumeId)
        ticket.abort = () => {
          currentJob?.kill()
          reject(Error('已停止回复'))
        }
      })

      const now = Date.now()
      const turn = {
        id: randomUUID(),
        question,
        answer: clip(result.message, 24000),
        model: assignment,
        cacheState,
        sentAt,
        firstTokenAt: ticket.firstTokenAt,
        time: now,
        ...(contextLabel ? { contextLabel } : {}),
      }
      if (b.follow === true) {
        store.modelMode = 'follow'
        store.model = ''
      } else if (b.model) {
        store.modelMode = 'manual'
        store.model = assignment
      }
      store.lastModel = assignment
      store.turns.push(turn)
      if (store.turns.length > 80) {
        const dropped = store.turns.length - 80
        store.turns = store.turns.slice(-80)
        for(const slot of slots)slot.after=Math.max(0,slot.after-dropped)
      }
      rememberSession(engine,store,slots,{token:assignment,protocol:cli.protocol,id:result.session})
      save(root, store)
      return {
        modelMode: store.modelMode,
        model: assignment,
        lastModel: store.lastModel,
        cacheState,
        warmModels: warmModelsFor(store, engine),
        turn,
        turns: store.turns.slice(-60),
      }
    } finally {
      sample.elapsed = Date.now() - sample.time
      scheduler?.recordPlan?.(sample)
      delete ticket.abort
      if (active.get(root) === ticket) active.delete(root)
    }
  }
}
