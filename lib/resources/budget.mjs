// Provider meters and quota windows account for every request. This policy
// only limits additional work initiated by the agent within an execution.
const interactive=new Set(['followup','steer','supplement','review','rerun','retry','resume','rewind','resolve'])
export function callBudget(run,step) {
  const limit=Number.isSafeInteger(run.extraCallLimit)?Math.max(0,run.extraCallLimit):4
  const seen=new Set()
  let user=0,planned=0,automatic=run.extraPlanning?.[step.goal]||0
  for(const t of (run.snapshots||[]).slice(run.budgetStart||0)){
    if(run.steps[t.index]?.goal!==step.goal)continue
    if(t.kind==='compaction')continue
    if(interactive.has(t.kind)||t.initiator==='user'){user++;continue}
    if(seen.has(t.index))automatic++
    else {seen.add(t.index);planned++}
  }
  const children=(run.dynamicSubtasks||[]).slice(run.subtaskStart||0)
    .filter(t=>!t.relayAttempt&&run.steps[t.index]?.goal===step.goal).length
  automatic+=children
  return {limit,user,planned,automatic,children,remaining:Math.max(0,limit-automatic)}
}
export function spareCalls(run,step){
  return step?.goal?callBudget(run,step).remaining:Infinity
}
