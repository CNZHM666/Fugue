// Only isolated work at ordinary project permissions can skip confirmation.
// "local" selects the source snapshot for a worktree, not direct writes.
export function allowsAutoStart(b){
  if([b.hints,b.steps].some(v=>v!=null&&!Array.isArray(v)))return false
  return !b.review?.confirmChoice&&!b.hints?.some(h=>h?.confirmChoice)&&!b.steps?.some(s=>s?.hint?.confirmChoice)&&
    !b.readOnly && !b.fullAccess && !b.direct && !b.interactive &&
    (!b.taskPermission || ['default','auto'].includes(b.taskPermission)) &&
    b.modeKind!=='plan' && !b.budget?.low &&
    !b.source && !b.sourceRun && !b.through && !b.transferItem && !b.citedThread && !b.origin &&
    !b.referenceData?.chats?.length && !b.reference?.chats?.length &&
    !b.prepare && !b.questionAnswer && !b.queued
}
