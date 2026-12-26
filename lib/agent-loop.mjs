import {loopUsage} from './loop-usage.mjs'
import {indexedGoal,overview} from './run-index.mjs'

const stopped=new Set(['completed','merged','discarded'])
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

function compactRun(run){
  const view=overview(run)||run
  const latest=Array.isArray(view.loop)?view.loop.at(-1):view.loop
  return {id:run.id,title:short(run.goalTitle||run.title,100),status:run.status,
    ...(latest||{summary:labels[run.status]||run.status}),files:view.files?.slice(0,8),
    commit:view.deliveryResult?.commit,base:view.base||latest?.base,source:view.origin,updated:run.updated}
}

export function linkedRuns(engine,thread){
  const links=[...(thread?.links||[]),...(thread?.turns||[]).slice(thread?.inherited||0).map(t=>t.link)].filter(l=>l&&!l.routine)
  const ids=new Set(links.map(l=>l.run).filter(Boolean))
  const goals=new Set(links.map(l=>l.uid).filter(Boolean))
  const rows=[]
  if(!links.length)return rows
  for(const run of engine.runs?.values?.()||[]){
    const view=overview(run)
    const origin=(view||run).origin
    if(!ids.has(run.id)&&!(thread.id&&origin?.thread===thread.id)&&
       !(goals.size&&goals.has(view?indexedGoal(run):run.steps?.[0]?.goal)))continue
    rows.push(compactRun(run))
  }
  return rows.sort((a,b)=>(b.updated||0)-(a.updated||0))
}

export function projectResults(engine,result){
  if(!result?.thread?.turns?.some(t=>t.link))return result
  const rows=linkedRuns(engine,result.thread)
  const turns=result.thread.turns.map(t=>{
    if(!t.link||t.link.routine)return t
    const row=t.link.run?rows.find(r=>r.id===t.link.run):rows.find(r=>r.source?.uid===t.link.uid||t.link.uid&&r.goal===t.link.uid)
    return row?{...t,link:{...t.link,run:row.id,result:row}}:t
  })
  return {...result,thread:{...result.thread,turns}}
}

// Ambiguous continuation is never approval for new work or for delivery.
export function continueLinked(engine,thread,b){
  if(thread.plan||b.version||b.files||b.reference||b.referenceData||b.through||b.prepare||b.source||b.questionAnswer||
    b.modeKind||b.units||b.readOnly||b.fullAccess||b.taskPermission||typeof b.text!=='string'||
    !/^(?:请)?继续(?:执行|原任务)?[。！!]?$/u.test(b.text?.trim()))return
  const rows=linkedRuns(engine,thread)
  const live=rows.filter(r=>!stopped.has(r.status))
  if(!live.length)return rows.length?'上次任务'+rows[0].summary+'。请说明下一步需要做什么。':undefined
  if(live.length>1)return '有多个未完成任务，请选择要继续的任务。\n'+live.slice(0,8).map(r=>'- '+r.title+' · '+r.summary).join('\n')
  const row=live[0],run=engine.runs.get(row.id)
  const state=[row.title,row.summary,row.issue,row.next].filter(Boolean).join(' · ')
  if(row.status!=='interrupted'||run.status!=='interrupted'||run.direct||run.interactive||run.fullAccess||run.quotaWait||
     run.approval||run.pendingQuestion||run.conflict||run.archived||run.restored||engine.live?.has(run.id)||
     !engine.scheduler.settings().autoExecute||run.checkpoint?.cause!=='stop')return state
  try{
    engine.action(run.id,'resume')
    return '已继续原任务「'+row.title+'」。'
  }catch(error){return state+'。'+error.message}
}
