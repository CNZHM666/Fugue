import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { loopUsage } from './loop-usage.mjs'
import { unionMs } from './activity.mjs'
import {tokenCost} from './pricing.mjs'
import {readMemoryMeta,updateMemoryMeta} from './preferences.mjs'
import { evaluateVerificationState } from './check-runner.mjs'

const MAX_ENTRIES = 500

// Reference API token pricing ($ / 1M tokens) for transparent comparison only.
// Never presented as actual subscription billing.
export function estimateTurnUsd(meterItems, fallbackModel = '', time=Date.now()) {
  if (!Array.isArray(meterItems) || !meterItems.length) return null
  let totalUsd = 0
  let pricedAny = false
  for (const m of meterItems) {
    const model = String(m?.model || fallbackModel || '')
    const {input,output,write=0,read=0,total}=m||{}
    if(!Number.isSafeInteger(input)||!Number.isSafeInteger(output))continue
    const base=total==null?input-read:total-output-read-write
    if(![base,base+read+write].includes(input))continue
    const cost=tokenCost(model,base,read,output,write,time)
    if(cost===undefined)continue
    totalUsd+=cost
    pricedAny=true
  }
  return pricedAny ? +totalUsd.toFixed(4) : null
}

function ledgerFile(root) {
  return path.join(root, '.agent-runs', 'delivery-ledger.json')
}

export function readDeliveryLedger(root) {
  if (!root) return []
  const file = ledgerFile(root)
  try {
    if (!fs.existsSync(file)) return []
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return Array.isArray(parsed?.entries) ? parsed.entries : []
  } catch {
    return []
  }
}

function writeDeliveryLedger(root, entries) {
  const dir = path.join(root, '.agent-runs')
  fs.mkdirSync(dir, { recursive: true })
  const file = ledgerFile(root)
  const tmp = file + '.' + randomUUID().slice(0, 8) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, updated: Date.now(), entries: entries.slice(0, MAX_ENTRIES) }, null, 2))
  fs.renameSync(tmp, file)
}

export function deriveFinalOutcome(run, reworkCount = 0) {
  if (run.restored||run.undone||run.reverted) return 'undone'
  if (run.status === 'discarded') return 'discarded'
  if (run.status === 'failed') return 'failed'
  if (run.status === 'blocked') return 'blocked'
  if (run.status === 'merged') return reworkCount > 0 ? 'merged_after_edit' : 'merged'
  if (run.status === 'completed') return reworkCount > 0 ? 'completed_after_edit' : 'completed'
  if (run.status === 'review_ready') return 'review_ready'
  return 'in_progress'
}

export function buildLedgerEntry(run, { plans = [], root = '', approvedChecks = [], summary } = {}) {
  if (!run?.id) return null
  const turns = (run.snapshots || []).filter((t) => t.kind !== 'compaction' && t.kind !== 'rewind')
  const subtasks = run.dynamicSubtasks || []
  const usage = loopUsage(run, plans)
  const models = []
  const accounts = []
  const seenModel = new Set()
  const addModel = (agent, model, effort, role) => {
    if (!agent && !model) return
    const key = [agent || '', model || '', effort || '', role || 'work'].join('|')
    if (!seenModel.has(key)) {
      seenModel.add(key)
      models.push({ agent: agent || '', model: model || '', effort: effort || '', role: role || 'work' })
    }
    if (agent && !accounts.includes(agent)) accounts.push(agent)
  }
  for (const t of turns) {
    const role = run.steps?.[t.index]?.review ? 'review' : (t.role || 'work')
    addModel(t.agent, t.model || t.meter?.[0]?.model || '', t.effort || run.steps?.[t.index]?.effort || '', role)
  }
  if (!models.length) {
    for (const s of run.steps || []) {
      addModel(s.agent, s.model || '', s.effort || '', s.review ? 'review' : 'work')
    }
  }

  // Transparent quota accounting: separate measured points from overlap/unmeasured turns.
  const quotaMeasured = { '5h': 0, weekly: 0 }
  let measuredTurns = 0
  let overlapTurns = 0
  let unmeasuredTurns = 0
  let apiUsd = 0
  let hasApiUsd = false
  let unpricedApprovalTokens = 0

  for (const t of [...turns, ...subtasks]) {
    if (t.quotaCost?.windows) {
      let added = false
      for (const win of ['5h', 'weekly']) {
        const pts = t.quotaCost.windows[win]?.points
        if (Number.isFinite(pts) && pts >= 0) {
          quotaMeasured[win] = +(quotaMeasured[win] + pts).toFixed(4)
          added = true
        }
      }
      if (added) measuredTurns++
    } else if (t.quotaStatus === 'overlap') {
      overlapTurns++
    } else if (t.quotaStatus && !['batch', 'pending'].includes(t.quotaStatus)) {
      unmeasuredTurns++
    }
    const items = Array.isArray(t.meter) ? t.meter : [t.meter].filter(Boolean)
    const usd = estimateTurnUsd(items, t.model || '',t.time)
    if (usd != null) {
      apiUsd += usd
      hasApiUsd = true
    }
    for (const m of items) {
      if (Number.isSafeInteger(m?.approvalTokens) && m.approvalTokens > 0) {
        unpricedApprovalTokens += m.approvalTokens
      }
    }
  }

  const quotaStatus =
    overlapTurns > 0
      ? measuredTurns > 0 ? 'partial_overlap' : 'overlap'
      : measuredTurns > 0
        ? unmeasuredTurns > 0 ? 'partial' : 'measured'
        : 'unmeasured'

  const intervals = turns
    .map((t) => {
      const start = Number(t.time)
      const dur = Number(t.elapsed)
      return Number.isFinite(start) && Number.isFinite(dur) && dur >= 0 ? [start, start + dur] : null
    })
    .filter(Boolean)
  const execMs = intervals.length ? unionMs(intervals) : turns.reduce((s, t) => s + (Number(t.elapsed) || 0), 0)
  const created = Number(run.created) || Date.now()
  const finished = Number(run.updated) || Date.now()
  const wallMs = Math.max(execMs, finished - created)
  const waitMs = Math.max(0, wallMs - execMs)

  const followups = turns.filter((t) => t.kind === 'followup' || t.kind === 'supplement').length
  const reworkTurns = turns.filter((t) => t.rework || t.outcome === 'rework').length
  const reworkCount = (run.retries || 0) + reworkTurns + followups
  const failoverTurns = turns.filter((t) => t.kind === 'failover' || t.kind === 'recovery').length
  const relayCount = Math.max(run.recoveries || 0, failoverTurns, Math.max(0, accounts.length - 1))
  const verification = summary??evaluateVerificationState(run, { approvedChecks })
  const finalOutcome = deriveFinalOutcome(run, reworkCount)

  return {
    runId: run.id,
    project: root || '',
    title: String(run.goalTitle || run.title || '任务').slice(0, 140),
    created,
    updated: finished,
    status: run.status,
    finalOutcome,
    verificationState: verification.state,
    verificationDetail: verification.detail,
    models,
    accounts,
    relayCount,
    reworkCount,
    followups,
    filesChanged: Array.isArray(run.files) ? run.files.length : 0,
    execMs,
    waitMs,
    wallMs,
    tokens: {
      total: usage.total,
      cached: usage.cached,
      output: usage.output,
      fresh: usage.fresh,
      unpricedApproval: unpricedApprovalTokens || 0,
      partial: !!usage.partial,
    },
    apiEstimateUsd: hasApiUsd ? +apiUsd.toFixed(4) : null,
    quota: {
      measured: quotaMeasured,
      status: quotaStatus,
      measuredTurns,
      overlapTurns,
      unmeasuredTurns,
    },
  }
}

export function recordDeliveryLedger(root, run, opts = {}) {
  if (!root || !run?.id) return null
  if (!['review_ready', 'merged', 'completed', 'failed', 'blocked', 'discarded'].includes(run.status) && !run.restored) {
    return null
  }
  const entry = buildLedgerEntry(run, { ...opts, root })
  if (!entry) return null
  if(run.sessionRecord?.deliveries?.length)entry.deliveries=structuredClone(run.sessionRecord.deliveries)
  const existing = readDeliveryLedger(root)
  const next = [entry, ...existing.filter((x) => x.runId !== entry.runId)]
    .sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0))
    .slice(0, MAX_ENTRIES)
  const retained=new Set(next.map(n=>n.runId))
  const lost=existing.filter(r=>r.runId!==entry.runId&&['undone','discarded','failed','blocked','interrupted','abandoned'].includes(r.finalOutcome)&&!retained.has(r.runId))
  if(lost.length){
    const meta=readMemoryMeta(root)
    updateMemoryMeta(root,{
      revokedTasks:[...new Set([...(meta.revokedTasks||[]),...lost.map(r=>r.runId)])],
      undoneTasks:[...new Set([...(meta.undoneTasks||[]),...lost.filter(r=>r.finalOutcome==='undone').map(r=>r.runId)])]
    })
  }
  writeDeliveryLedger(root, next)
  return entry
}

export function summarizeLedger(entries = []) {
  const summary = {
    total: entries.length,
    merged: 0,
    cleanFirstPass: 0,
    undone: 0,
    discarded: 0,
    failed: 0,
    blocked: 0,
    reviewReady: 0,
    totalApiEstimateUsd: 0,
    measured5hPoints: 0,
    measuredWeeklyPoints: 0,
    overlapCount: 0,
    avgExecMs: 0,
    byModel: {},
  }
  let execSum = 0
  for (const e of entries) {
    if (e.finalOutcome === 'merged' || e.finalOutcome === 'merged_after_edit' || e.finalOutcome === 'completed' || e.finalOutcome === 'completed_after_edit') {
      summary.merged++
      if ((e.reworkCount || 0) === 0) summary.cleanFirstPass++
    } else if (e.finalOutcome === 'undone') summary.undone++
    else if (e.finalOutcome === 'discarded') summary.discarded++
    else if (e.finalOutcome === 'failed') summary.failed++
    else if (e.finalOutcome === 'blocked') summary.blocked++
    else if (e.finalOutcome === 'review_ready') summary.reviewReady++
    if (Number.isFinite(e.apiEstimateUsd)) summary.totalApiEstimateUsd = +(summary.totalApiEstimateUsd + e.apiEstimateUsd).toFixed(4)
    if (Number.isFinite(e.quota?.measured?.['5h'])) summary.measured5hPoints = +(summary.measured5hPoints + e.quota.measured['5h']).toFixed(2)
    if (Number.isFinite(e.quota?.measured?.weekly)) summary.measuredWeeklyPoints = +(summary.measuredWeeklyPoints + e.quota.measured.weekly).toFixed(2)
    if (e.quota?.overlapTurns > 0) summary.overlapCount++
    if (Number.isFinite(e.execMs)) execSum += e.execMs
    const primary = e.models?.[0]
    if (primary) {
      const mKey = [primary.agent, primary.model].filter(Boolean).join(':')
      const b = summary.byModel[mKey] ??= { tasks: 0, merged: 0, clean: 0, failed: 0, rework: 0, apiEstimateUsd: 0, execMs: 0 }
      b.tasks++
      if (['merged', 'merged_after_edit', 'completed', 'completed_after_edit'].includes(e.finalOutcome)) {
        b.merged++
        if ((e.reworkCount || 0) === 0) b.clean++
      }
      if (['failed', 'blocked', 'undone'].includes(e.finalOutcome)) b.failed++
      b.rework += e.reworkCount || 0
      if (Number.isFinite(e.apiEstimateUsd)) b.apiEstimateUsd = +(b.apiEstimateUsd + e.apiEstimateUsd).toFixed(4)
      b.execMs += e.execMs || 0
    }
  }
  summary.avgExecMs = entries.length ? Math.round(execSum / entries.length) : 0
  return summary
}
