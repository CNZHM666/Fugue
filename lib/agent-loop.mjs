import {loopUsage} from './loop-usage.mjs'
import {indexedGoal,overview,hydrate} from './run-index.mjs'
import {visibleReply} from './context-budget.mjs'

const labels={starting:'准备中',queued:'排队中',running:'执行中',blocked:'待处理',failed:'执行失败',
  needs_approval:'待审批',interrupted:'已暂停',review_ready:'待验收',completed:'已完成',merged:'已交付',discarded:'已放弃'}
const outcomes={result:'已保存结果',merged:'已合并',committed:'已提交',applied:'已应用',pushed:'已推回 PR',exported:'已导出分支'}
const short=(s,n=180)=>String(s||'').replace(/\s+/g,' ').trim().slice(0,n)

// One record per meaningful transition, in the same atomic save as the run.
// Streaming output and individual tool events live in the existing snapshots.
export function recordTransition(r,plans=[]){
  const step=r.steps?.[r.index],last=r.snapshots?.at(-1)
  const status=r.quotaWait?'quota':r.pendingQuestion?'question':r.status
  const delivery=r.deliveryResult
  const version=delivery?.tree||(status==='running'?last?.tree:r.localEvidence?.tree||last?.tree)
  const issue=short(r.verificationIssue||r.error||r.pendingQuestion?.question)
  const attempt=r.snapshots?.length||0
  const previous=r.loop?.at(-1)
  const event={status,index:r.index,attempt,version,issue,kind:delivery?.kind,restored:r.restored||undefined}
  if(previous&&Object.keys(event).every(k=>event[k]===previous[k]))return
  const checks=new Map()
  if(version&&delivery?.verification!=='unverified'){
    for(const t of r.snapshots||[])if(t.tree===version)
      for(const [name,state] of t.handoff?.checks||[])checks.set(name,state)
  }
  const usage=loopUsage(r,plans)
  const tokens=usage.total??undefined
  const passed=[...checks.values()].filter(v=>v==='done').length
  const label=r.restored?'已撤销':outcomes[event.kind]||({quota:'等待额度',question:'等待答复'})[status]||labels[status]||status
  const files=r.files||last?.files||[]
  const evidence=delivery?.verification==='unverified'?'交付版本未验证':checks.size?'检查 '+passed+'/'+checks.size:''
  const summary=[label,files.length&&files.length+' 个文件',evidence,delivery?.recoveryFile&&'未选改动已存补丁'].filter(Boolean).join(' · ')
  const next={review_ready:'打开任务审阅交付',blocked:'核对未完成项',failed:'查看失败原因',interrupted:'继续原任务',
    quota:'等待额度恢复',question:'回答任务问题',needs_approval:'检查权限请求'}[status]
  const row={...event,seq:(previous?.seq||0)+1,time:Date.now(),goal:step?.goal,step:step?.node?.meta?.uid,
    label,summary,next,passed,checks:checks.size,fileCount:files.length,tokens,calls:usage.calls,partial:usage.partial,cached:usage.cached,rounds:usage.rounds,
    meteredCalls:usage.reported,base:r.base,relayCount:r.recoveries||0}
  r.loop=[...(r.loop||[]).slice(-47),row]
}

// Snapshots are the only durable copy of a task message. The discussion
// stores the run ID, never the projected messages or provider logs.
export function taskMessages(run,includeSteps=true){
  const snaps=run.snapshots||[]
  const messages=[]
  for(const [i,t] of snaps.entries()){
    const user=t.user&&(t.steered?.length||['followup','steer','supplement'].includes(t.kind))?t.user:''
    if(!user)continue
    messages.push({id:run.id+'/'+i,question:user,answer:visibleReply(t.reply||t.partial||'',!t.end),
      sentAt:t.time,time:t.end,outcome:t.outcome,
      ...(includeSteps&&t.end?{
        activities:t.activities?.slice(-80).map(({kind,status,label,order})=>({kind,status,label:short(label,240),order})),
        notes:t.notes?.map(note=>visibleReply(note)),noteOrder:t.noteOrder,
      }:{})})
  }
  return {messages,turnCount:snaps.length,queue:run.inbox||snaps.at(-1)?.queue||[]}
}

function compactRun(run){
  const view=overview(run)||run
  const latest=Array.isArray(view.loop)?view.loop.at(-1):view.loop
  // The history panel loads messages separately. Context only needs the
  // latest visible update and the revision from the lightweight run index.
  const snapshots=view===run?run.snapshots||[]:[]
  const turnCount=view===run?snapshots.length:view.turnCount??latest?.attempt
  const last=snapshots.findLast(t=>t.user&&(t.steered?.length||['followup','steer','supplement'].includes(t.kind)))
  const updates=last?[{user:short(last.user,600),reply:short(visibleReply(last.reply||last.partial||'',!last.end),300)}]:[]
  const queue=run.inbox||view.queue||snapshots.at(-1)?.queue
  if(queue?.length)updates.push({queued:short(queue.join(' / '),600)})
  return {id:run.id,updates,turnCount,title:short(run.goalTitle||run.title,100),status:run.status,
    ...(latest||{summary:labels[run.status]||run.status}),files:view.files?.slice(0,8),
    commit:view.deliveryResult?.commit,base:view.base||latest?.base,source:view.origin,updated:run.updated}
}

export function linkedRuns(engine,thread){
  const reset=thread?.resetMarks?.at(-1)?.at||0
  const links=[...(reset?[]:thread?.links||[]),...(thread?.turns||[]).slice(Math.max(reset,thread?.inherited||0)).map(t=>t.link)].filter(l=>l&&!l.routine)
  const ids=new Set(links.map(l=>l.run).filter(Boolean))
  const goals=new Set(links.map(l=>l.uid).filter(Boolean))
  const rows=[]
  if(!links.length)return rows
  for(const run of engine.runs?.values?.()||[]){
    const view=overview(run)
    const origin=(view||run).origin
    if(!ids.has(run.id)&&!(thread.id&&!reset&&origin?.thread===thread.id)&&
       !(goals.size&&goals.has(view?indexedGoal(run):run.steps?.[0]?.goal)))continue
    rows.push(compactRun(run))
  }
  return rows.sort((a,b)=>(b.updated||0)-(a.updated||0))
}

export function projectResults(engine,result){
  if(!result?.thread?.turns?.some(t=>t.link))return result
  const rows=linkedRuns(engine,result.thread)
  const seen=new Set()
  const turns=result.thread.turns.map(t=>{
    if(!t.link||t.link.routine)return t
    const row=t.link.run?rows.find(r=>r.id===t.link.run):rows.find(r=>r.source?.uid===t.link.uid||t.link.uid&&r.goal===t.link.uid)
    if(!row)return t
    const run=engine.runs.get(row.id)
    const chat=seen.has(row.id)?undefined:taskMessages(hydrate(run))
    seen.add(row.id)
    return {...t,link:{...t.link,run:row.id,result:row,chat}}
  })
  return {...result,thread:{...result.thread,turns}}
}
