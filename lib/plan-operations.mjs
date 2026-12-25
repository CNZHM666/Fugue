import {split} from './knowledge.mjs'
import {randomUUID} from 'node:crypto'
import {readPlan,savePlan} from './outline.mjs'
import {branch,pending} from './task-actions.mjs'
import {forecast,pendingUnits} from './routing.mjs'

const captions={
  pause_task:'在当前步骤结束后暂停',
  resume_task:'继续执行',
  prioritize_task:'优先安排'
}
export const managementActions=Object.keys(captions)
export function taskCatalog(engine,resources){
  const plan=readPlan(engine.root)
  const runs=[...engine.runs.values()].filter(r=>!r.archived&&r.status!=='discarded')
    .sort((a,b)=>b.updated-a.updated)
  const tasks=runs.slice(0,60).map(run=>({run,title:run.goalTitle||run.title,status:run.status}))
  for(const n of plan.nodes){
    if(!n.meta.goal||!/^[a-f0-9-]{36}$/.test(n.meta.uid||'')||n.meta.archived||n.meta.status)continue
    const {children}=branch(plan,n.meta.uid)
    if(children.some(c=>c.meta.run||c.meta.status)||!children.some(c=>c.kind==='task'))continue
    tasks.push({nodes:children,uid:n.meta.uid,title:n.title,status:'pending',line:n.line,parent:n.parent})
  }
  const units=runs.filter(r=>['running','starting','interrupted','needs_approval'].includes(r.status)&&Number.isInteger(r.index)&&r.steps)
    .flatMap(r=>pendingUnits(r))
  const owners=new Map()
  const nodes=tasks.map(({nodes,run,uid},i)=>{
    const meta=nodes?.map(n=>n.meta)||run?.steps?.map(s=>s.node?.meta).filter(Boolean)||[]
    for(const key of [uid,...meta.map(m=>m.uid)])if(key&&!owners.has(key))owners.set(key,i+1)
    return meta
  })
  const dependencies=(i,key)=>[...new Set(nodes[i].flatMap(m=>split(m[key])).map(id=>owners.get(id)).filter(n=>n&&n!==i+1))]
  const rows=tasks.map(({run,title,status,uid},i)=>({
    needs:dependencies(i,'needs'),references:dependencies(i,'refs'),
    index:i+1,title:String(title||'').slice(0,180),status,waitingForQuota:!!run?.quotaWait,
    pauseAfter:!!run?.pauseAfter,priority:!!run?.quotaWait?.priority,
    source:run?.handoffFrom?tasks.findIndex(t=>t.run?.id===run.handoffFrom)+1||undefined:undefined,
    pending:!!uid
  }))
  return {tasks,rows,revision:plan.revision,budget:forecast(units,resources)}
}

function stateKey(r){
  return JSON.stringify([r.id,r.status,r.index,r.snapshots?.length,r.pauseAfter,r.quotaWait?.since,r.quotaWait?.priority,r.snapshots?.at(-1)?.time])
}
function allowed(run,op){
  if(op==='pause_task')return run.auto&&run.status==='running'&&!run.pauseAfter&&run.index+1<run.steps.length
  if(op==='resume_task')return !run.quotaWait&&!run.conflict&&!run.interactive&&!run.direct&&
    (run.status==='interrupted'||run.status==='running'&&run.pauseAfter)
  return op==='prioritize_task'&&run.quotaWait&&!run.quotaWait.priority
}
export function proposeOperation(catalog,decision){
  const {action:operation,index}=decision
  const task=Number.isInteger(index)&&catalog.tasks[index-1]
  if(!task||!managementActions.includes(operation))throw Error('请指定一个明确的项目任务。')
  const {run,uid,title}=task
  if(run?!allowed(run,operation):operation!=='prioritize_task')throw Error('该任务当前无法这样操作，请打开任务查看最新状态。')
  const before=uid&&catalog.tasks.find(t=>t.uid&&t.parent===task.parent&&t.line<task.line)
  if(uid&&!before)throw Error('该待办已经排在最前面。')
  const detail=uid?'移到同组待办首位，不会立即启动。':operation==='prioritize_task'?'额度恢复后优先调度。':
    operation==='resume_task'&&run.pauseAfter?'取消本步结束后的暂停。':''
  return {operation,title,description:captions[operation]+'「'+title+'」。'+detail+'\n\n回复“确认执行”或“取消”。',
    runId:run?.id,uid,before:before?.uid,stamp:run?stateKey(run):catalog.revision,version:randomUUID(),awaiting:true}
}

export function applyOperation(engine,p){
  const op=p.operation
  if(!managementActions.includes(op)||p.blocked)throw Error('请重新提出操作。')
  if(p.uid){
    const plan=readPlan(engine.root)
    if(op!=='prioritize_task'||plan.revision!==p.stamp)throw Error('待办已变化，请重新安排。')
    const {node,children}=branch(plan,p.uid)
    const {node:first}=branch(plan,p.before)
    if(first.parent!==node.parent||first.line>=node.line||children.some(c=>c.meta.needs&&String(c.meta.needs).includes(p.before)))
      throw Error('请检查待办依赖后重新安排。')
    pending(engine.root,p.uid)
    const lines=plan.text.split(/\r?\n/)
    const end=children.at(-1)?.line??node.line
    const moved=lines.splice(node.line,end-node.line+1)
    lines.splice(first.line,0,...moved)
    savePlan(engine.root,plan.revision,lines.join(plan.text.includes('\r\n')?'\r\n':'\n'))
    return {answer:'已移到同组待办首位。',link:{uid:p.uid,title:p.title}}
  }
  const r=engine.runs.get(p.runId)
  if(!r||r.archived||stateKey(r)!==p.stamp||!allowed(r,op))throw Error('任务状态已经变化，请重新确认安排。')
  if(op==='prioritize_task'){
    r.quotaWait.priority=true
    engine.persist(r)
  }else engine.action(r.id,r.status==='interrupted'?'resume':'pauseAfter')
  return {answer:op==='pause_task'?'将在本步结束后暂停。':op==='resume_task'?'已请求继续执行。':'额度恢复后会优先调度。',link:{run:r.id,title:p.title}}
}
