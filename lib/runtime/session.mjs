import {randomUUID} from 'node:crypto'

// Mutable provider sessions are scoped to a step. One stable ID joins their
// turns, goal versions and deliveries even when a provider session expires.
export function sessionFor(run) {
  return run.sessionRecord ??= {id:run.id, turns:0, deliveries:[]}
}
export function appendTurn(run, data) {
  const session=sessionFor(run)
  const turn={...data,id:randomUUID(),sessionId:session.id,ordinal:++session.turns}
  ;(run.snapshots??=[]).push(turn)
  return turn
}

const fields=['status','index','error','readyAt','deliveredAt','deliveryResult','commit',
  'deliveredTree','restored','undone','files','pr','packagePaths','base','branch','local',
  'verificationState','verificationNote','verificationIssue','pendingQuestion','checkpoint',
  'nativeChecks','pendingChecks','proofStart','quotaWait','relayOffer','build','delivery','buildBlocked','localEvidence','layoutAudit','reviewTree','undoTree']
export function beginFollowup(run,step) {
  const before=Object.fromEntries(fields.map(k=>[k,run[k]]))
  return {before:structuredClone(before),index:run.steps.indexOf(step),last:step.last,integrated:run.steps.map(s=>s.integrated)}
}
export function matchesDelivery(prior,tree) {
  const before=prior.before
  const expected=before.deliveryResult?.tree||before.deliveredTree||before.reviewTree||before.localEvidence?.tree||before.undoTree
  return !!tree&&(!expected||tree===expected)
}
export function restoreDelivery(run,step,prior) {
  for(const k of fields){
    if(prior.before[k]===undefined)delete run[k]
    else run[k]=prior.before[k]
  }
  delete run.priorDelivery
  step.last=prior.last
  run.steps.forEach((s,i)=>{s.integrated=prior.integrated[i]})
}
export function sealDelivery(run) {
  const session=sessionFor(run)
  const {status,deliveredAt,deliveredTree,commit,deliveryResult,goalVersion=1}=run
  if(!['merged','completed'].includes(status)||!deliveredAt)return
  if(session.deliveries.at(-1)?.at===deliveredAt)return
  session.deliveries.push({goalVersion,status,at:deliveredAt,tree:deliveryResult?.tree||deliveredTree,commit,files:[...(run.files||[])],result:structuredClone(deliveryResult)})
}
