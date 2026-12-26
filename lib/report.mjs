import {loopCalls,loopUsage} from './loop-usage.mjs'
import { summarize } from './providers.mjs'
import { split } from './knowledge.mjs'
import { currentChecks,verificationSummary,unresolvedCheckItems } from './handoff.mjs'

function duration(turns) {
  if (!turns.length) return 0
  if (turns.some((t) => !Number.isFinite(t.time) || !Number.isFinite(t.elapsed))) return null
  let end = 0,
    ms = 0
  for (const { time, elapsed } of [...turns].sort((a, b) => a.time - b.time)) {
    ms += Math.max(0, time + elapsed - Math.max(time, end))
    end = Math.max(end, time + elapsed)
  }
  return ms
}

export function reviewMetrics(runs){
  let evaluated=0,firstPass=0,reworks=0,recovered=0,gaps=0,reviews=0
  for(const run of runs){
    const first=new Set(),pending=new Set()
    for(const t of run.snapshots||[]){
      if(!run.steps?.[t.index]?.review||!t.verdict||t.probed)continue
      reviews++
      const state=t.verdict.state
      if(!first.has(t.index)){first.add(t.index);evaluated++;if(state==='PASS')firstPass++}
      if(state==='REWORK'){reworks++;pending.add(t.index)}
      if(state==='PASS'&&pending.delete(t.index))recovered++
      if(['UNVERIFIED','BLOCKED','NOTE'].includes(state))gaps++
    }
  }
  const rate=(n,d)=>d?Math.round(n*100/d):null
  return {evaluated,reviews,firstPass:rate(firstPass,evaluated),recovery:rate(recovered,reworks),
    inconclusive:rate(gaps,reviews)}
}

function observedUsage(turns,byPhase=false){
  const entries=new Map()
  for(const t of turns){
    if(!t.quotaCost)continue
    const {group,windows}=t.quotaCost
    const phase=t.quotaCost.phase||(t.quotaCost.calls>1?'mixed':t.phase|| (t.planId?'plan':t.role==='review'?'review':'work'))
    const key=JSON.stringify([t.agent,group,byPhase&&phase])
    const entry=entries.get(key)||{agent:t.agent,group,...(byPhase?{phase}:{}),windows:{}}
    for(const [name,data] of Object.entries(windows)){
      const stat=entry.windows[name]??={points:0,samples:0,calls:0}
      stat.calls+=t.quotaCost.calls||1
      stat.points+=data.points
      stat.samples++
    }
    entries.set(key,entry)
  }
  return [...entries.values()]
}

export function deliveryEfficiency(runs, qualified = (r) => ['review_ready', 'merged', 'completed'].includes(r.status)) {
  let totalMs = 0,
    totalUncached = 0,
    uncachedComplete = true,
    qualifiedCount = 0
  for (const run of runs || []) {
    const rep = runReport(run)
    if (Number.isFinite(rep.activeMs) && rep.activeMs > 0) totalMs += rep.activeMs
    else if (Number.isFinite(rep.executionMs)) totalMs += rep.executionMs + (rep.reviewMs || 0) + (rep.planningMs || 0)
    if (Number.isFinite(rep.usage?.uncached)) totalUncached += rep.usage.uncached
    else uncachedComplete = false
    if (qualified(run, rep)) qualifiedCount++
  }
  return {
    runs: (runs || []).length,
    qualified: qualifiedCount,
    totalMs,
    totalUncached: uncachedComplete ? totalUncached : null,
    avgMsPerQualified: qualifiedCount ? Math.round(totalMs / qualifiedCount) : null,
    avgUncachedPerQualified: qualifiedCount && uncachedComplete ? Math.round(totalUncached / qualifiedCount) : null,
  }
}

export function runReport(run, plans = [], now = Date.now()) {
  const snapshots = run.snapshots || [],
    children = run.dynamicSubtasks || []
  const calls=loopCalls(run,plans)
  const {planning,all,missingPlans}=calls
  const review = snapshots.filter((t) => run.steps[t.index]?.review)
  const execution = snapshots.filter((t) => !run.steps[t.index]?.review)
  const usage = summarize(all, 0)
  const measured = all.flatMap((t) => (Array.isArray(t.meter) ? t.meter : []))
  const cacheComplete =
    usage.reported === all.length &&
    measured.length > 0 &&
    measured.every((m) => Number.isSafeInteger(m.read) && m.read >= 0 && m.read <= m.total)
  const activeMs = (run.activeMs ?? 0) + (run.startedAt ? Math.max(0, now - run.startedAt) : 0)
  const modelMs = duration(snapshots)
  const sinceSend=at=>Number.isFinite(at)&&at>=run.submittedAt?at-run.submittedAt:null
  const last=snapshots.at(-1)
  const tree = run.deliveredTree || last?.reviewTree ||
    (last?.kind==='并行' ? run.localEvidence?.tree||run.mergedTree : last?.tree||run.localEvidence?.tree)
  const verification=verificationSummary(snapshots,tree,run.steps.map(s=>s.originalRequest||s.goalTitle||s.node?.title).join('\n'))
  if(last?.kind==='并行'&&tree&&verification.test==='未验证'&&snapshots.some(t=>t.kind==='并行'&&t.tree!==tree&&currentChecks([t],t.tree).length))
    verification.test='合并后待重验'
  return {
    unresolvedChecks:unresolvedCheckItems(snapshots,tree,run.steps.flatMap(s=>[s.originalRequest,...(s.criteria||[])].filter(Boolean))),
    verification,buildId:run.buildId,remainingBudget:run.remainingBudget,waves:run.waveMetrics,
    deliveryState:run.undone||run.restored?'已撤销':['completed','merged'].includes(run.status)?'已交付':
      run.status==='review_ready'?'待确认':['blocked','failed','discarded','interrupted'].includes(run.status)?'未交付':undefined,
    reworkCalls:execution.filter(t=>t.rework||t.kind==='adjust'||t.kind==='rerun').length,
    correctedValidations:snapshots.filter(t=>t.validationCorrection).length,
    calls: all.length,
    observedUsage:observedUsage(all),
    measuredCalls:all.reduce((n,t)=>n+(t.quotaCost?(t.quotaCost.calls||1):0),0),
    samplingGaps:[...new Set(all.filter(t=>!t.quotaCost&&t.quotaStatus!=='batch').map(t=>t.quotaStatus).filter(Boolean))],
    phaseUsage:observedUsage(all,true),
    firstFeedbackMs:sinceSend(run.firstFeedbackAt),
    readyMs:sinceSend(run.readyAt),
    deliveryMs:sinceSend(run.deliveredAt),
    localChecks:(run.localEvidence?.checks||[]).map(({label,ok})=>({label,ok})),
    localCoverage:run.localEvidence?.coverage,
    adjustments:(run.adjustments||[]).filter(a=>a.recovery||['补充依赖','复用验证'].includes(a.kind)).map(a=>({kind:a.kind,reason:a.reason,tasks:a.tasks})),
    avoidedPromptTokens:snapshots.reduce((n,t)=>n+(t.contextMetrics?.avoidedTokens||0),0),
    samplingMs:all.reduce((n,t)=>n+(t.quotaWaitMs||0),0),
    planningCalls: planning.length,
    missingPlans, loopUsage:loopUsage(run,plans,calls),
    executionUnits: run.steps.filter((s) => !s.review).length,
    executionCalls: execution.length,
    reviewCalls: review.length,
    reviewMetrics:reviewMetrics([run]),
    verifiedFiles:run.localEvidence?.files?.filter(f=>f.ok).length||0,
    subtaskCalls: children.length,
    meteredSubtasks: children.filter((c) => c.meter?.length).length,
    planningMs: duration(planning),
    executionMs: duration(execution),
    reviewMs: duration(review),
    activeMs,
    otherActiveMs: modelMs !== null && activeMs >= modelMs ? activeMs - modelMs : null,
    retries: run.retries || 0,
    failovers: snapshots.filter((t) => t.failover).length,
    reusedSessions: snapshots.filter((t) => t.session).length,
    budgetOverruns: all.filter((t) => t.contextMetrics?.over).length,
    currentChecks: currentChecks(snapshots, tree),
    timing: snapshots.filter((t) => t.timing).map((t) => ({ index: t.index, role: t.role, ...t.timing })),
    audit: run.audit || null,
    usage: {
      ...usage,
      total: usage.reported ? usage.total : null,
      uncached: cacheComplete ? usage.total - measured.reduce((n, m) => n + m.read, 0) : null,
    },
  }
}

export function stageInfo(run, s, i) {
  const latest = run.snapshots?.findLast((t) => t.index === i)
  const needs = split(s.node.meta.needs)
  const current = run.parallel ? run.parallelIndices?.includes(i) : run.index === i
  const done =
    s.integrated || i < run.index || ['completed', 'merged', 'review_ready'].includes(run.status)
  const waitingFor = needs.filter((id) => {
    const k = run.steps.findIndex((x) => x.node.meta.uid === id)
    return k >= run.index && !run.steps[k].integrated && !done
  })
  const state = done ? 'finished' : current ? run.status : waitingFor.length ? 'waiting' : 'pending'
  return {
    taskId: s.node.meta.uid,
    needs,
    waitingFor,
    state,
    current: !!current && !done,
    workIds: (s.context?.rows || []).flatMap((row) => row.workIds || []),
    handoff: latest?.handoff,
    contextMetrics: latest?.contextMetrics,
    rework: latest?.rework,
    reviewVerdict: s.review ? latest?.verdict?.state : undefined,
    outcome: latest?.outcome,
    elapsed: latest?.elapsed,
  }
}
