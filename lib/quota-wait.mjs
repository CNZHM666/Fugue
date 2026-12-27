import { createHash } from 'node:crypto'
import { changes, git, workspaceTree,isolatedCopy } from './git.mjs'
import {capture} from './folder.mjs'
import {accountPinned,relayEnabled} from './relay.mjs'
import {relayInstructions} from './handoff.mjs'
import { readPlan } from './outline.mjs'
import { modelGroup } from './routing.mjs'

const minute = 60000
const measurable = new Set(['codex', 'antigravity', 'claude'])
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const allowed = (mode) => mode === 'wait' || mode === 'pool-wait'
const stepOf = (r) => r.steps[r.index]
function resource(engine, s) {
  return engine.scheduler
    .resources(s.agent, false, true, [s.agent])
    .find((x) => x.agent === s.agent)
}
function windows(account, s) {
  const list = account?.windows || []
  if (!list.some((w) => w.group)) return list
  const group = modelGroup(list, s.model)
  return group ? list.filter((w) => w.group === group) : []
}
const windowId = (w) => JSON.stringify([w.group, w.window])
const exhausted = (w) => w.count === 0 || w.remaining === 0
function eligible(r, s) {
  return (
    !!s &&
    !r.direct &&
    !r.interactive &&
    !r.parallel &&
    !r.fullAccess &&
    (!r.folder||s.modern&&isolatedCopy(r)) &&
    !r.conflict &&
    !r.readOnlyRun &&
    !r.build &&
    !r.buildBlocked &&
    !r.pauseAfter &&
    !s.readOnly &&
    !s.resumeCwd &&
    !r.approval &&
    !r.snapshots.at(-1)?.queue?.length &&
    !r.dynamicSubtasks?.some((t) => t.status === 'running')
  )
}
function scene(e, r) {
  const s = stepOf(r)
  const nodes = readPlan(e.root).nodes
  const anchors = r.steps.map((step) => {
    const node = nodes.find((n) => n.meta.run && n.meta.run === step.node.meta.run)
    const goal = step.goal && nodes.find((n) => n.meta.uid === step.goal)
    if (step.goal && (!goal || goal.meta.archived === '1' || goal.title !== step.goalTitle))
      throw Error('目标已变化')
    if (!node || node.meta.archived === '1' || node.title !== step.node.title)
      throw Error('任务清单已变化')
    return [node.title, node.meta, goal?.title, goal?.meta]
  })
  return digest([
    e.root,
    r.id,
    r.index,
    r.cwd,
    r.base,
    r.steps,
    anchors,
    e.permission?.(),
    e.rules?.(),
    r.snapshots,
    r.history,
    r.title,
    r.goalTitle,
    r.auto,
    r.maxRetries,
    r.retries,
    r.recoveries,
    e.scheduler.quotaKey(s.agent),
    ...(r.folder
      ? [capture(r, e.root)]
      : r.cwd && r.cwd !== e.root
        ? [git(r.cwd, ['rev-parse', 'HEAD'])]
        : [git(e.root, ['symbolic-ref', 'HEAD']), git(e.root, ['rev-parse', 'HEAD'])]),
    workspaceTree(r),
  ])
}
// Keep the resume authorization outside the project. A copied run.json cannot opt itself in.
export function queueQuota(e, r, failure, baseline) {
  const s = stepOf(r),
    mode = e.scheduler.settings().failover
  if (
    !allowed(mode) ||
    !baseline ||
    !eligible(r, s) ||
    !e.quotaGrant ||
    s.quotaAttempts >= 2 ||
    /insufficient_quota|payment|billing|balance|余额不足|欠费|unauthorized|invalid.api.key/i.test(
      failure,
    )
  )
    return false
  const account = resource(e, s)
  if (!account?.available || !measurable.has(account.protocol)) return false
  const now = Date.now(),
    list = windows(account, s)
  const zeros = list.filter((w) => exhausted(w) && (w.reset ? w.reset > now : now - w.at < 5 * minute))
  if (
    !zeros.length &&
    !/quota exceeded|quota exhausted|usage.limit|额度已?用尽|用量.*上限|hit your .*limit/i.test(failure)
  )
    return false
  const turn = r.snapshots.findLast(t=>t.index===r.index) || {}
  if (s.review) {
    if (workspaceTree(r) !== baseline) return false
  } else if (
    !s.session && !(s.parallelCheckpoint && s.parallelCheckpoint.tree===workspaceTree(r)) &&
    (turn.kind === 'followup' ||
      turn.user ||
      turn.activities?.length ||
      turn.partial ||
      s.last ||
      workspaceTree(r) !== baseline)
  )
    return false
  // Selection rechecks the approved model, read capability and live grants.
  const route = s.routing || s.relayPool
  const alternatives =
    mode === 'pool-wait' &&
    route && relayEnabled(e.scheduler.settings(), route) &&
    !accountPinned(s.originalRequest) && !accountPinned(turn.user) &&
    (s.failovers || 0) < 2 &&
    (r.recoveries || 0) < 4 &&
    !turn.queue?.length
      ? e.scheduler
          .resources(route.owner || s.agent, false, true, [...new Set([s.agent, ...e.scheduler.relayIds()])])
          .filter(
            (a) =>
              a.agent !== s.agent &&
              (route.relay ?? route.pool ?? []).includes(a.agent) &&
              a.available &&
              measurable.has(a.protocol) &&
              !a.sharedWith?.includes(s.agent),
          )
      : []
  const changes = alternatives.flatMap((a) =>
    (a.windows || [])
      .filter(exhausted)
      .map((w) => w.reset)
      .filter((t) => t > now),
  )
  const expected = Math.max(now + minute, ...zeros.map((w) => w.reset || 0))
  const wait = {
    since: now,
    next: nextAllowed(Math.min(expected, ...changes), e.scheduler.settings().resumeHours),
    mode,
    misses: 0,
    priority: false,
  }
  r.quotaWait = wait
  e.status(r, 'blocked', '等待额度恢复，工作进度已保存。')
  try {
    const identity = e.scheduler.quotaIdentity(s.agent)
    const backups = alternatives.map((a) => ({
      agent: a.agent,
      key: digest(e.scheduler.quotaKey(a.agent)),
      identity: digest(e.scheduler.quotaIdentity(a.agent) || null),
      required: (a.windows || []).map(windowId),
    }))
    e.quotaGrant(r, {
      scene: scene(e, r),
      since: now,
      mode,
      identity: identity ? digest(identity) : null,
      backups,
      required: list.map(windowId),
    })
    e.quotaNotice?.(r, '等待额度恢复')
  } catch {
    cancelQuota(e, r, '无法保存恢复授权，请手动继续。')
  }
  return true
}
export function cancelQuota(e, r, reason) {
  delete r.quotaWait
  e.quotaGrant(r, null)
  e.status(r, 'blocked', reason)
}
export function nextAllowed(now, hours) {
  if (!hours) return now
  const [start, end] = hours.split('-').map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)))
  const d = new Date(now),
    t = d.getHours() * 60 + d.getMinutes()
  if (start === end || (start < end ? t >= start && t < end : t >= start || t < end)) return now
  if (t > start) d.setDate(d.getDate() + 1)
  d.setHours(0, start, 0, 0)
  return d.getTime()
}
export function quotaDecision(account, s, wait, started, now, reserve = 0) {
  const list = windows(account, s)
  if (
    !account?.available ||
    account.cached ||
    account.unavailable ||
    !list.length ||
    wait.required.some((id) => !list.some((w) => windowId(w) === id)) ||
    list.some(
      (w) =>
        !(w.at >= started && w.at <= now) ||
        (w.reset && w.reset <= now) ||
        (w.count != null && (!Number.isSafeInteger(w.count) || w.count < 0)) ||
        (w.remaining != null &&
          (!Number.isFinite(w.remaining) || w.remaining < 0 || w.remaining > 100)) ||
        (!Number.isFinite(w.remaining) && (!Number.isFinite(w.count) || reserve > 0)),
    )
  )
    return {}
  const floor = Math.max(
    reserve,
    s.routing?.level === 'high' ? 10 : s.routing?.level === 'medium' ? 5 : 0,
  )
  const low = list.filter((w) => exhausted(w) || (Number.isFinite(w.remaining) && w.remaining <= floor))
  const until = Math.max(
    account.blockedUntil || 0,
    account.cooldowns?.[list[0].group] || 0,
    ...low.map((w) => w.reset || 0),
  )
  if (low.length || until > now) return { next: until > now ? until : undefined, low: true }
  return { ready: true }
}

function busy(engines, e, r, id = stepOf(r).agent) {
  const identity = e.scheduler.quotaIdentity(id)
  for (const other of engines) {
    const active = [...other.runs.values()].filter((x) =>
      ['running', 'starting', 'needs_approval'].includes(x.status),
    )
    if (other === e && active.length >= (e.scheduler.settings().concurrency || 2)) return true
    if (
      active.some((x) => {
        const agent = stepOf(x)?.agent
        return agent === id || (identity && identity === other.scheduler.quotaIdentity(agent))
      })
    )
      return true
  }
  return false
}
function inspect(e, r, w) {
  const s = stepOf(r),
    grant = e.quotaGrant(r)
  if (
    !grant ||
    grant.since !== w.since ||
    !allowed(w.mode) ||
    grant.mode !== w.mode ||
    !allowed(e.scheduler.settings().failover) ||
    !eligible(r, s) ||
    r.status !== 'blocked' ||
    (s.routing &&
      (!(s.relayed ? e.scheduler.relayIds() : e.scheduler.ids(s.routing.owner)).includes(s.agent) ||
       !(s.relayed ? s.routing.relay ?? s.routing.pool : s.routing.pool).includes(s.agent))) ||
    s.quotaAttempts >= 2 ||
    grant.scene !== scene(e, r)
  )
    throw Error('任务、权限或执行现场已变化，请检查后手动继续。')
  return grant
}
async function check(e, r, engines, enabled) {
  const w = r.quotaWait,
    s = stepOf(r),
    now = Date.now()
  const postpone = (next, reason) => {
    Object.assign(w, { next: nextAllowed(next, e.scheduler.settings().resumeHours), reason })
    e.persist(r)
  }
  const stop = (reason) => {
    cancelQuota(e, r, reason)
    e.quotaNotice?.(r, '需要手动确认')
  }
  try {
    const policy = e.scheduler.settings()
    if (!allowed(policy.failover)) return stop('自动继续设置已变化，请手动继续。')
    if (w.next > now) return
    const allowedAt = nextAllowed(now, policy.resumeHours)
    if (allowedAt > now) return postpone(allowedAt, '等待允许执行的时段')
    if (busy(engines, e, r)) return postpone(now + minute, '等待空闲执行位')
    const grant = inspect(e, r, w)
    const backupIds = (policy.failover === 'pool-wait' ? grant.backups : []).filter(
      (b) =>
        e.scheduler.relayIds().includes(b.agent) &&
        digest(e.scheduler.quotaKey(b.agent)) === b.key &&
        !busy(engines, e, r, b.agent),
    )
    await Promise.all([s.agent, ...backupIds.map((b) => b.agent)].map((id) => e.scheduler.probe(id)))
    if (r.quotaWait !== w || !enabled(e) || e.live.has(r.id)) return
    const fresh = resource(e, s),
      identity = e.scheduler.quotaIdentity(s.agent)
    if (
      !fresh?.available ||
      fresh.signedOut ||
      (grant.identity && identity && grant.identity !== digest(identity))
    )
      return stop('账号已变化或不可用，请核对登录状态。')
    const time = Date.now(),
      settings = e.scheduler.settings()
    let result =
      grant.identity && !identity ? {} : quotaDecision(fresh, s, grant, now, time, settings.reserve)
    let replacement
    if (!result.ready && settings.failover === 'pool-wait' && backupIds.length && (!grant.identity || identity)) {
      const allowedIds = backupIds.filter(
        (b) =>
          digest(e.scheduler.quotaIdentity(b.agent) || null) === b.identity &&
          !busy(engines, e, r, b.agent) &&
          digest(e.scheduler.quotaKey(b.agent)) === b.key,
      )
      const route = s.routing || s.relayPool || { owner: s.agent, pool: [s.agent], relay: e.scheduler.relayIds() }
      const candidate = { ...s, routing: { ...route } }
      if(r.snapshots.findLast(t=>t.index===r.index)?.phase==='analysis')candidate.readOnly=true
      delete candidate.session
      delete candidate.sessionSize
      const excluded = [...new Set([s.agent, ...(route.relay ?? route.pool ?? [])])].filter((id) => !allowedIds.some((b) => b.agent === id))
      try {
        e.scheduler.select(candidate, '', excluded, false, { failover: true })
        const alt = allowedIds.find((b) => b.agent === candidate.agent)
        const a = resource(e, candidate)
        if (
          alt &&
          a &&
          !a.sharedWith?.includes(s.agent) &&
          quotaDecision(a, candidate, alt, now, time, settings.reserve).ready
        ) {
          result = { ready: true }
          replacement = candidate
        }
      } catch {
        /* Keep the original account and its session. */
      }
      if (!replacement && result.next) {
        const resets = allowedIds.flatMap((b) =>
          windows(resource(e, { ...s, agent: b.agent }), s)
            .map((x) => x.reset)
            .filter((t) => t > time),
        )
        result.next = Math.min(result.next, ...resets)
      }
    }
    if (!result.ready) {
      if (result.next) {
        w.misses = 0
        return postpone(Math.max(result.next, time + minute), '等待额度恢复')
      }
      if (++w.misses > 3) return stop('未能确认额度充足，请刷新额度后手动继续。')
      return postpone(
        time + [1, 5, 15][w.misses - 1] * minute,
        result.low ? '额度低于恢复要求' : '暂时无法确认额度',
      )
    }
    const start = nextAllowed(time, settings.resumeHours)
    if (start > time) return postpone(start, '等待允许执行的时段')
    if (busy(engines, e, r)) return postpone(time + minute, '等待空闲执行位')
    inspect(e, r, w)
    if (!replacement && s.model) {
      const modelList = e.scheduler
        .resources(s.agent, false, false, [s.agent])
        .find((a) => a.agent === s.agent)?.models
      if (modelList?.length && !modelList.includes(s.model)) return stop('原模型不可用，请确认分工。')
    }
    if (!replacement && s.routing?.confirmed) {
      const choice = { ...s, routing: { ...s.routing } }
      e.scheduler.select(choice)
      if (choice.agent !== s.agent || choice.model !== s.model) return stop('原模型不可用，请确认分工。')
    }
    // Consume authorization synchronously before launch, even if the process crashes.
    let note = !s.review && s.session
      ? '额度已恢复。请先核对当前工作区和上轮进度，仅完成原任务剩余部分，不重复已执行的操作。'
      : ''
    if(!s.review&&!replacement&&s.session&&r.checkpoint?.progress&&r.checkpoint.index===r.index&&
       r.checkpoint.tree===workspaceTree(r))
      note+='\n'+relayInstructions(r.checkpoint.progress)
    if(!replacement&&s.parallelCheckpoint){
      note='并行任务额度已恢复。先核对已保留的改动和其他步骤成果，只完成本步剩余工作，勿重复有副作用的操作。涉及文件：'+JSON.stringify(s.parallelCheckpoint.files)
      delete s.parallelCheckpoint
    }
    if (replacement) {
      note = e.relayStep(r, s, replacement, changes(r))
    }
    if (s.review) {
      delete s.session
      delete s.sessionSize
    }
    e.quotaGrant(r, null)
    delete r.quotaWait
    delete s.exhaustedAccounts
    s.quotaAttempts = (s.quotaAttempts || 0) + 1
    e.persist(r)
    e.execute(r, note, false, 'quota')
    if (r.status === 'running') e.quotaNotice?.(r, '额度已恢复，任务已继续')
  } catch {
    if (r.quotaWait === w) stop('无法核实原任务或工作区，请检查后手动继续。')
    else if (!r.quotaWait && !e.live.has(r.id) && r.status === 'blocked')
      e.status(r, 'blocked', '恢复未完成，请手动检查。')
  }
}
export class QuotaQueue {
  constructor(engines, enabled = () => true) {
    this.engines = engines
    this.enabled = enabled
  }
  async tick() {
    if (this.running) return
    this.running = true
    try {
      const engines = [...this.engines()]
      const jobs = engines.flatMap((e) =>
        [...e.runs.values()].filter((r) => r.quotaWait).map((r) => ({ e, r })),
      )
      jobs.sort(
        (a, b) =>
          Number(b.r.quotaWait.priority) - Number(a.r.quotaWait.priority) ||
          a.r.quotaWait.since - b.r.quotaWait.since,
      )
      for (const { e, r } of jobs)
        if (r.quotaWait && this.enabled(e)) await check(e, r, engines, this.enabled)
    } finally {
      this.running = false
    }
  }
}
