// Only the final protocol line of the current response can describe a goal
// change. Free text, attachments and tool logs never act as control messages.
export const followupProtocol='如本轮增补或替换目标，在答复末行单独写 FUGUE_TURN {"action":"extend"} 或 {"action":"replace"}。讨论、继续原任务、补验无需修改目标。'
export function readTurnResult(answer) {
  const body=String(answer??'').trimEnd()
  if((body.match(/^FUGUE_TURN /gm)||[]).length!==1)return
  const lines=body.split(/\r?\n/)
  if(/^HANDOFF[ \t]+\{[^\r\n]+\}$/.test(lines.at(-1))){
    try{JSON.parse(lines.pop().slice(7))}catch{return}
  }
  const line=lines.at(-1)||''
  if(!line.startsWith('FUGUE_TURN ')||line.length>256)return
  try {
    const v=JSON.parse(line.slice(11))
    if(['extend','replace'].includes(v?.action)&&Object.keys(v).length===1)return v.action
  }catch{}
}
export function resolveTurn(turn,answer,checks,pending) {
  const action=turn.exitCode===0&&turn.outcome==='ok'&&readTurnResult(answer)
  if(action&&!turn.permissionDenied&&turn.tree&&(!turn.unchanged||action==='extend'))return action
  if(!turn.unchanged)return turn.tree?'change':'unknown'
  if(checks.length||turn.activities?.some(a=>a.status==='failed'))return 'verify'
  if(pending||turn.permissionDenied||turn.handoff?.remaining?.length)return 'pending'
  return 'discussion'
}
