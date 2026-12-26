import {cacheSample,promptTokens} from './providers.mjs'
import {estimate,reusableRow} from './context-budget.mjs'
import { hash, split } from './knowledge.mjs'

import {readIntent} from './intent.mjs'
export {readIntent}

export function lockedRead(run, step) {
  return !!(run.readOnlyRun || run.readOnlyDirect || step.node.meta.readonly || step.readOnly)
}

// An approved self-check step already inherited the user's read-only scope
// in prepareSteps. Its generated title can describe a question to document.
export function executionReadOnly(run, step, instruction) {
  return lockedRead(run,step) || (instruction != null && !step.selfCheck &&
    !run.interactive && !step.review && !run.direct && readIntent(instruction,false,!!step.goal))
}

export function deliveriesFor(run, index, parallel = false) {
  const step = run.steps[index], prev = run.steps[index - 1]
  const meta = step.node.meta
  const prior = run.steps.slice(0, index).filter(x => x.last?.trim())
  const stage = !parallel && prev && run.auto && !step.session && !step.goal && !prev.goal &&
    prev.node.parent !== step.node.parent && !meta.skip && !meta.refs && !meta.inputs &&
    !prev.node.meta.source && !meta.source
    ? prior.filter(x => x.node.parent === prev.node.parent && !x.node.meta.source).slice(-4) : []
  const direct = prior.filter(x => split(meta.needs).includes(x.node.meta.uid) ||
    split(meta.after).includes(x.node.meta.run) ||
    (!parallel && x === prev && (!run.auto || (!meta.dag && step.node.parent === x.node.parent &&
      !meta.skip && !meta.inputs && !x.node.meta.source))))
  return [...new Set([...direct,...stage])].map(source => ({source, stage: !direct.includes(source)}))
}

// The comparison covers shared material only. Private work is always sent anew.
export function sharedFingerprint(step) {
  return hash(JSON.stringify([step.goal, step.files, step.node.meta.inputs, step.node.meta.refs,
    step.context?.rows?.filter(r => !r.excluded && !['本步工作','前置任务'].includes(r.role))
      .map(r => [r.key,r.fingerprint])]))
}

export function sessionPlan(run, step, previous) {
  if (!previous?.session || !run.auto || step.session || step.review || previous.review ||
      step.agent !== previous.agent || step.model !== previous.model || step.effort !== previous.effort ||
      step.node.meta.restrict !== previous.node.meta.restrict || step.node.parent !== previous.node.parent || !!step.readOnly !== !!previous.readOnly ||
      step.integrated || previous.integrated || step.files !== previous.files || step.resumeCwd || previous.resumeCwd ||
      [step,previous].some(x => ['source','skip','resume','bound'].some(k => x.node.meta[k])) ||
      (step.node.meta.dag && !split(step.node.meta.needs).includes(previous.node.meta.uid)) ||
      sharedFingerprint(step) !== sharedFingerprint(previous)) return
  const turn = run.snapshots?.at(-1)
  if ((turn?.index != null && run.steps?.[turn.index] !== previous) ||
      (turn?.outcome && turn.outcome !== 'ok') ||
      turn?.activities?.some(a => a.status === 'failed')) return
  // A resumed turn only adds private work. Do not charge shared text or a
  // whole series of tool requests against the live context window again.
  const shared = step.context?.rows?.reduce((n,row)=>n+(reusableRow(row)?row.body.length:0),0) || 0
  const size = (previous.sessionSize || previous.lastPrompt?.length || previous.prompt.length) +
    (previous.last?.length || 0) + Math.max(0,step.prompt.length-shared) +
    (turn?.activities || []).reduce((n,a) => n + (a.output?.length || 0),0)
  const meter = turn?.meter
  const latest = Array.isArray(meter) ? meter.at(-1) : meter?.items?.at(-1) || meter
  const sample = cacheSample(latest)
  const cold = estimate(step.prompt)+estimate(previous.last||'')
  if(sample && sample.base>24000 && sample.base-sample.read>cold*6 && size>45000)
    return {restart:true,reason:'large-uncached-session'}
  if (size >= 120000 || promptTokens(latest) >= 80000) return { restart: true }
  return {size, sharedChars:shared, session: previous.session}
}

export function reworkTarget(run, review) {
  const prior = run.steps.slice(0,run.index)
  const issues = review.last.split('\n').filter(line => /失败|未通过|缺失|未验证|问题|reject|fail|^ISSUE\b/i.test(line))
    .sort((a,b) => Number(/^ISSUE\b/i.test(b)) - Number(/^ISSUE\b/i.test(a)))
  for (const line of issues) {
    const match = prior.findIndex(s => !s.review && s.node.meta.uid && line.includes('[' + s.node.meta.uid + ']'))
    if (match >= 0) return match
  }
  for (const turn of [...run.snapshots].reverse()) {
    if (prior[turn.index] && !prior[turn.index].review &&
        turn.files?.some(file => issues.some(line => line.includes(file)))) return turn.index
  }
  const meta = review.node.meta
  const owner = prior.findLastIndex(s => !s.review && (split(meta.after).includes(s.node.meta.run) ||
    split(meta.needs).includes(s.node.meta.uid)))
  return owner < 0 ? prior.findLastIndex(s => !s.review) : owner
}
