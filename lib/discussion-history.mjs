// Sequence numbers order events that share a turn position. Legacy events
// use their original position, with reset boundaries retained independently.
export function advance(thread){
  return thread.seq=Math.max(thread.seq||0,thread.turns.length)+1
}
export function appendTurn(thread,turn){
  turn.seq=advance(thread)
  thread.turns.push(turn)
  return turn
}
export function cutoff(thread){
  return {id:thread.id,through:thread.turns.length,discussionSeq:thread.seq??thread.turns.length}
}
export function historicalView(thread,through,seq){
  if(!Number.isInteger(through)&&!Number.isInteger(seq))return thread
  const end=Math.min(thread.turns.length,Math.max(0,through??thread.turns.length))
  const stop=seq??thread.turns[end-1]?.seq
  const visible=e=>e.seq!=null&&stop!=null?e.seq<=stop:(e.at??0)<=end
  const start=thread.resetMarks?.findLast(visible)?.at||0
  const turns=thread.turns.slice(start,end).filter(visible).map(t=>({
    ...t,confirmed:t.confirmed?.filter(visible)
  }))
  const workingNote=thread.workingNote&&visible(thread.workingNote)&&thread.workingNote.at>=start?thread.workingNote:undefined
  return {id:thread.id,title:thread.title,updated:thread.updated,seq:stop??end,turns,workingNote,
    sources:[...new Set([...(thread.sources||[]),thread.id])],bounded:true,
    ...(start?{}:{context:thread.context,mergedFrom:thread.mergedFrom})}
}
export function visibleMemory(thread,db){
  if(!thread)return ()=>true
  const excluded=new Set(thread.sources||[])
  if(thread.bounded||thread.resetMarks?.length)excluded.add(thread.id)
  const confirmed=new Set(thread.turns.slice(thread.resetMarks?.at(-1)?.at||0).flatMap(t=>t.confirmed?.map(c=>c.id)||[]))
  return e=>e.kind!=='decision'||!excluded.has(e.source)||confirmed.has(e.id)
}
