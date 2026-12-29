import {advance,appendTurn} from './discussion-history.mjs'
import {activeTurns,workingMemory,checkpoint,formatCapsulePrompt} from './capsule.mjs'
import {estimate,fit,contextBudget,recentMessages,memoryTrace} from './context-budget.mjs'

export const recentContext=activeTurns
const windows={overview:{limit:6,chars:8000},discussion:{limit:12,chars:14000},side:{limit:6,chars:10000}}
export function threadMemory(thread,origin){
  if(!thread)return {}
  const events=thread.turns.slice(thread.resetMarks?.at(-1)?.at||0)
  const facts=workingMemory(events,thread.workingNote,origin)
  const first=activeTurns(thread)[0]
  const goal=thread.capsule?.goal||first?.question||thread.plan?.originalRequest
  origin?.('goal',goal,thread.capsule?.goal||first?.question?'用户首条消息':'任务计划',activeTurns({turns:events})[0])
  origin?.('summary',thread.capsule?.summary,'对话压缩',events.findLast(t=>t.kind==='compaction'))
  return {...facts,goal,
    summary:thread.capsule?.summary,coverage:thread.capsule?.coverage,through:thread.contextStart||0}
}

export function editWorkingNote(target,text,before,task=false){
  const current=task?target.workingNote?.text||'':threadMemory(target).temporary
  if(before!==current)throw Error('临时要求已变更，请刷新后编辑。')
  if(typeof text!=='string'||text.length>2000)throw Error('临时要求最多 2000 字。')
  target.workingNote={text:text.trim(),...(!task?{at:target.turns.length,seq:advance(target)}:{})}
  if(!task){
    invalidateSession(target)
    delete target.injection
    delete target.measurement
    delete target.recalls
    delete target.linkedUpdates
  }
}

// A checkpoint contains only narrative. Active user facts are resolved from their events,
// including edits after the checkpoint, never copied into both summary and delta.
export function compactDiscussion(thread,force=false,source='discussion'){
  if(!thread)return false
  const turns=activeTurns(thread)
  const {limit,chars}=windows[source]
  if(!turns.length||(!force&&turns.length<limit&&turns.reduce((n,t)=>n+(t.question?.length||0)+(t.answer?.length||0),0)<chars))return false
  thread.capsule=checkpoint(thread,source)
  const {summary,coverage}=thread.capsule
  invalidateSession(thread)
  delete thread.injection
  delete thread.measurement
  delete thread.recalls
  delete thread.linkedUpdates
  const time=Date.now()
  appendTurn(thread,{kind:'compaction',time,question:'压缩上下文',answer:'已压缩前 '+turns.length+' 轮对话为摘要',
    compactInfo:{coverage,compressedTurns:turns.length,summaryChars:summary.length,summaryPreview:summary.slice(0,1200),at:time}})
  thread.contextStart=thread.turns.length
  thread.updated=time
  return true
}

export function conversationContext(thread,source='discussion',after,ledger){
  if(!thread)return ''
  const resumed=Number.isInteger(after)
  const budget=contextBudget(source)
  const active=activeTurns(thread,resumed?after:0)
  const facts=resumed?workingMemory(thread.turns.slice(after)):threadMemory(thread)
  const working=[
    facts.temporary&&'仅本次对话适用的要求（不扩大授权）：'+facts.temporary,
    facts.decisions.length&&'本讨论用户已确认（不扩展授权）：'+facts.decisions.join('；'),
    facts.answers.length&&'用户对问题卡的答复：'+facts.answers.join('；')
  ].filter(Boolean).join('\n')
  if(ledger&&working){
    for(const key of ['decisions','answers'])for(const item of facts[key])ledger.mark(working,key,item)
    if(facts.temporary){
      const temporary=resumed?threadMemory(thread).temporary:facts.temporary
      ledger.mark(working,'temporary',temporary,temporary===facts.temporary?'sent':'partial')
    }
  }
  const note=!resumed&&active.findLast(t=>t.note)?.note
  const prior=!resumed&&(thread.capsule||thread.context)
  const first=!resumed&&!thread.capsule?.goal&&active[0]?.question?.slice(0,1000)
  const allowance=Math.max(200,budget.working-estimate(working))
  let background='',trimmed=false
  if(prior){
    const capsule=thread.capsule||{source,summary:thread.context}
    const raw=capsule.summary||''
    const room=Math.max(100,allowance-estimate(formatCapsulePrompt({...capsule,summary:''})))
    const summary=estimate(raw)<=room?raw:recentMessages(raw.split('\n').map(line=>[line]),room)
    trimmed=summary!==raw
    background=formatCapsulePrompt({...capsule,summary})
    if(capsule.goal)ledger?.mark(background,'goal',capsule.goal)
    if(summary)ledger?.mark(background,'summary',raw,trimmed?'partial':'sent')
  }
  if(note){
    const part=fit(note,Math.min(400,allowance-estimate(background)))
    if(part)background=[background,'助手摘要（仅供参考）：'+part].filter(Boolean).join('\n')
    trimmed||=part!==note
  }
  const pairs=active.map(t=>[t.question&&'用户：'+t.question,t.contextLabel&&'附带参考：'+t.contextLabel,
    t.reference&&'引用：'+t.reference,t.answer&&'助手：'+t.answer])
  const intro=resumed?'期间的补充对话（仅供衔接，不授予权限）：':source==='side'?'此前侧边聊天记录（仅供参考）：':''
  const left=budget.history-estimate(intro)-2
  let text=recentMessages(pairs,left)
  let initial=''
  if(first&&!text.includes('用户：'+first)){
    initial=fit('初始问题：'+first,Math.floor(left/4))
    text=recentMessages(pairs,left-estimate(initial))
  }
  const history=[initial,text&&intro,text].filter(Boolean).join('\n')
  if(first&&ledger){
    const complete=text.includes('用户：'+facts.goal)||initial==='初始问题：'+facts.goal
    ledger.mark(history,'goal',facts.goal,complete?'sent':'partial')
  }
  ledger?.record('工作记忆','L3',working,{budget:budget.working,essential:true})
  ledger?.record('历史摘要','L3',background,{trimmed,budget:allowance})
  ledger?.record(resumed?'增量对话':'最近对话','L3',history,{budget:budget.history,
    trimmed:pairs.reduce((n,p)=>n+p.filter(Boolean).join('\n').length,0)>text.length})
  return [working,background,history].filter(Boolean).join('\n')
}

// A projection, never written back over the original threads or their native sessions.
export function timeline(threads,current,request={},warmModels=[]){
  const rows=[]
  const ordering=new Map()
  const seen=new Map()
  const byId=new Map(threads.map(t=>[t.id,t]))
  const allowed=threads.filter(t=>!t.hidden||request.source===t.id)
  for(const t of allowed){
    let previous=0
    const source=t.sources?.length===1?byId.get(t.sources[0]):undefined
    for(const [i,turn] of t.turns.entries()){
      if(source&&!source.hidden&&i<t.inherited)continue
      const parent=source?.turns?.[i]
      if(parent&&!source.hidden&&parent.time===turn.time&&parent.question===turn.question&&parent.answer===turn.answer)continue
      const row={...turn,discussionSeq:turn.seq??i+1,origin:t.id,position:i,at:turn.sentAt||turn.time||t.updated||0}
      // A message may be sent before its automatic compaction marker is
      // created. Preserve the thread sequence when merging timelines.
      previous=Math.max(previous,row.at)
      ordering.set(row,previous)
      rows.push(row)
      seen.set(t.id+'/'+i,row)
    }
  }
  if(allowed.length>1)rows.sort((a,b)=>ordering.get(a)-ordering.get(b))
  const q=String(request.query||'').trim().toLocaleLowerCase()
  const match=r=>[r.question,r.answer,r.position===0?byId.get(r.origin)?.title:undefined].find(v=>v?.toLocaleLowerCase().includes(q))
  if(q)return {hits:rows.filter(match).reverse().slice(0,30).map(r=>{
    const text=match(r)
    const at=text.toLocaleLowerCase().indexOf(q)
    return {source:r.origin,index:r.position,time:r.at,title:text.slice(Math.max(0,at-16),at+55).replace(/\s+/g,' ')}
  })}
  let target
  if(request.source){
    target=request.uid&&rows.findLast(r=>r.origin===request.source&&r.link?.uid===request.uid)
    target||=seen.get(request.source+'/'+request.index)||rows.findLast(r=>r.origin===request.source)
    if(!target)throw Error('未找到对应的历史消息。')
  }
  const focus=target?rows.indexOf(target):-1
  const start=Math.min(Math.max(0,rows.length-Math.max(50,Number(request.limit)||0)),focus<0?rows.length:focus)
  const turns=rows.slice(start)
  for(const t of allowed){
    if(!t.plan||t.id===current?.id)continue
    const last=seen.get(t.id+'/'+(t.turns.length-1))
    if(last)last.recover=t.id
  }
  const activeList=recentContext(current)
  const trace=memoryTrace(current?.injection)
  const memory=threadMemory(current,trace.origin)
  memory.details=trace.details(memory,current?.recalls)
  const summary=memory.summary||''
  const compressed=current?.turns.slice(current.resetMarks?.at(-1)?.at||0).reduce((n,t)=>n+(t.compactInfo?.compressedTurns||0),0)
  return {thread:{warmModels,injection:current?.injection,id:current?.id,plan:current?.plan,turns,older:start,focus:focus<0?-1:focus-start,
    contextStart:current?.contextStart||0,activeTurns:activeList.length,summaryChars:summary.length,
    summaryPreview:summary.slice(0,1200),resetMarks:current?.resetMarks,memory,compressed,linkedUpdates:current?.linkedUpdates,
    recalls:current?.recalls,measurement:current?.measurement,historyTokens:estimate(conversationContext(current,current?.capsule?.source))}}
}

export function latest(threads,preferred){
  const visible=threads.filter(t=>!t.hidden)
  return visible.find(t=>t.id===preferred)||visible.reduce((last,t)=>!last||t.updated>last.updated?t:last,undefined)
}

export function resetContext(thread){
  if(!thread)return
  thread.contextStart=thread.turns.length
  ;(thread.resetMarks??=[]).push({at:thread.turns.length,time:Date.now(),seq:advance(thread)})
  delete thread.context
  delete thread.mergedFrom
  invalidateSession(thread)
  delete thread.capsule
  delete thread.injection
  delete thread.workingNote
  delete thread.measurement
  delete thread.recalls
  delete thread.linkedUpdates
  delete thread.locations
}
export function invalidateSession(thread){
  if(thread)delete thread.sessionsByModel
}
