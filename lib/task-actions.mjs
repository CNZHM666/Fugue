import {decodeContract} from './verification/contract.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {readPlan,savePlan} from './outline.mjs'
import {overview} from './run-index.mjs'
import {hash,library,criteriaFor,patchLine,split,store} from './knowledge.mjs'
import {taskReference} from './handoff.mjs'

export function branch(plan,id,allowArchivedRun=false) {
  const node=plan.nodes.find(n=>n.meta.uid===id && (n.meta.goal ||
    (allowArchivedRun && n.kind==='task' && n.meta.dispatch && n.meta.run && n.meta.archived==='1')))
  if(!node || !/^[a-f0-9-]{36}$/.test(id)) throw Error('任务已变化，请刷新后再试')
  const children=[]
  for(const n of plan.nodes.slice(plan.nodes.indexOf(node)+1)){
    if(n.depth<=node.depth) break
    children.push(n)
  }
  return {node,children,stamp:hash(JSON.stringify([node,...children].map(n=>[n.title,n.depth,{...n.meta,tag:undefined,archived:undefined,archived_at:undefined}])))}
}

export function pending(root,id,draft) {
  const {node,children,stamp}=branch(readPlan(root),id)
  const tasks=children.filter(n=>n.kind==='task')
  if(!tasks.length || tasks.some(n=>n.meta.run || n.meta.status)) throw Error('任务已有运行记录，请打开任务查看')
  const file=path.join(root,'.agent-runs','pending-'+id+'.json')
  if(draft===null){fs.rmSync(file,{force:true});return {}}
  if(draft!==undefined){
    if(draft.stamp!==stamp || !Array.isArray(draft.steps)||JSON.stringify(draft).length>500000) throw Error('待办已变化或内容过长，未覆盖原记录')
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file+'.tmp',JSON.stringify(draft))
    fs.renameSync(file+'.tmp',file)
    return {}
  }
  if(fs.existsSync(file)){
    const saved=JSON.parse(fs.readFileSync(file,'utf8'))
    if(saved.stamp===stamp)return {draft:{...saved,pendingId:id,usageId:id}}
  }
  const m=node.meta
  const units=tasks.filter(n=>n.meta.role!=='review')
  const review=tasks.find(n=>n.meta.role==='review')
  const db=library(root)
  const source=db.items.find(i=>i.attachment && i.scope===id && tasks.some(n=>split(n.meta.inputs).includes(i.id)))
  const body=source?.body?.slice(source.referenceStart||0)
  const steps=units.map((n,i)=>{
    const t=n.meta, u=source?.units?.find(x=>x.id===t.uid)
    return {title:n.title,assignment:t.assigned||t.agent||m.agent,
      permission:t.readonly?'readonly':t.restrict,
      hint:{taskId:t.uid,...(t.skip_images==='1'?{requiresImages:false}:{}),needs:t.needs?split(t.needs):!t.dag&&i?[units[i-1].meta.uid]:[],
        items:u?.items,locations:u?.locations,area:decodeURIComponent(t.area||''),reason:decodeURIComponent(t.why||'')}}
  })
  return {draft:{pendingId:id,stamp,...(m.contract?{contract:decodeContract(m.contract,root)}:{}),usageId:id,planIds:split(m.plans),title:node.title,discussionId:m.discussion,
    assignment:m.agent||steps[0]?.assignment||'@codex',steps,auto:false,
    parallel:!tasks.some(n=>n.meta.serial),allowDelegation:!!m.conductor,selfOnly:units.some(n=>n.meta.self_only==='1'),
    reviewRequired:!!review?.meta.review_required,userReview:review?.meta.review_source==='user',retry:m.max_retries!=='0',
    checks:[...criteriaFor(node),...children.filter(n=>n.kind==='constraint').map(n=>n.title)],
    reviewer:review?.meta.agent||'',reviewChosen:!!review,readOnly:units.every(n=>n.meta.readonly),
    files:m.files?{id:m.files}:undefined,reference:body?{body,titles:[source.name],ids:source.references?.map(r=>r.id),versions:source.references?.map(r=>r.updated)}:undefined}}
}

// Lines are scoped to the revision checked by the caller. Older cards can lack a UID.
function selectedCards(plan,selected,archived){
  if(!Array.isArray(selected)||!selected.length)throw Error('请先选择任务。')
  const byLine=new Map(plan.nodes.map((node,index)=>[node.line,index]))
  return [...new Set(selected)].map(line=>{
    const start=byLine.get(line),node=plan.nodes[start]
    if(!node||(node.meta.archived==='1')!==archived||(!node.meta.goal&&node.kind!=='task'))throw Error('任务已变化，请重新选择。')
    if(!node.meta.goal)for(let parent=plan.nodes[byLine.get(node.parent)];parent;parent=plan.nodes[byLine.get(parent.parent)]){
      if(parent.meta.goal)throw Error('请归档整个任务。')
    }
    const children=[]
    for(let i=start+1;i<plan.nodes.length&&plan.nodes[i].depth>node.depth;i++)children.push(plan.nodes[i])
    return {node,children}
  })
}


export function archiveCompleted(root,b,runs){
  const plan=readPlan(root)
  if(b.revision!==plan.revision)throw Error('任务已更新，请重新选择。')
  const lines=plan.text.split(/\r?\n/),byAnchor=new Map(),now=String(Date.now())
  for(const run of runs.values()){
    const view=overview(run)||run
    for(const anchor of view.anchors||run.steps.map(step=>step.node.meta.run)){
      if(!anchor)continue
      const previous=byAnchor.get(anchor)
      if(!previous||(previous.created??0)<(view.created??0))byAnchor.set(anchor,view)
    }
  }
  for(const {node,children} of selectedCards(plan,b.lines,false)){
    const line=node.line
    const tasks=[node,...children].filter(n=>n.kind==='task')
    if(!tasks.length||tasks.some(task=>{
      const run=byAnchor.get(task.meta.run)
      return run?.quotaWait||!['completed','merged'].includes(run?.status||task.meta.status)
    }))throw Error('仅支持批量归档已完成的任务。')
    lines[line]=patchLine(lines[line],{archived:'1',archived_at:now})
  }
  savePlan(root,plan.revision,lines.join(plan.text.includes('\r\n')?'\r\n':'\n'))
}

export function manageGoals(root,b){
  const plan=readPlan(root)
  if(b.revision!==plan.revision)throw Error('任务已更新，请刷新后再试')
  const lines=plan.text.split(/\r?\n/),remove=new Set()
  const cards=b.lines!==undefined?selectedCards(plan,b.lines,true):[...new Set(b.ids)].map(id=>branch(plan,id,true))
  for(const {node,children} of cards){
    if(b.action==='drop'){
      if(!node.meta.archived && children.some(n=>n.meta.run))throw Error('只能删除待办或归档任务')
      const ids=new Set([node,...children].map(n=>n.meta.uid).filter(Boolean))
      if(plan.nodes.some(n=>!ids.has(n.meta.uid)&&[...split(n.meta.needs),...split(n.meta.refs)].some(k=>ids.has(k)))) throw Error('任务仍被其他任务引用')
      for(const n of [node,...children])remove.add(n.line)
    }else if(b.action==='restore')lines[node.line]=patchLine(lines[node.line],{archived:null,archived_at:null})
    else throw Error('操作无效')
  }
  savePlan(root,plan.revision,lines.filter((_,i)=>!remove.has(i)).join(plan.text.includes('\r\n')?'\r\n':'\n'))
  if(remove.size)for(const {node} of cards){
    const id=node.meta.uid
    if(/^[a-f0-9-]{36}$/.test(id))fs.rmSync(path.join(root,'.agent-runs','pending-'+id+'.json'),{force:true})
  }
}

export async function handoff(engine,b,workflow){
  const src=engine.runs.get(b.id)
  if(!src||!['completed','merged','review_ready'].includes(src.status)||b.turnCount!==src.snapshots?.length)
    throw Error('来源任务已变化，请重新查看最新成果')
  const existing=[...engine.runs.values()].find(r=>r.handoffFrom===src.id && r.handoffRequest===b.requestId)
  if(existing && b.requestId)return existing
  const other=(b.taskIds||[]).slice(0,6).flatMap(id=>{
    const r=engine.runs.get(id)
    if(!r||!['merged','completed','review_ready'].includes(r.status))throw Error('引用的任务不可用')
    return [taskReference(r)]
  })
  const body=[taskReference(src),...other].join('\n')
  if(!Array.isArray(b.steps)||!b.steps.length||b.steps.length>30)throw Error('请检查交接分工')
  const steps=b.steps.map((s,i)=>{
    const task=s.title.trim()
    const chunks=task.length>500?task.match(/[\s\S]{1,460}/gu):[]
    const files=i===0?(b.refs||[]).slice(0,16).map(f=>'参考文件：'+f):[]
    return {title:task.slice(0,500),assignment:s.assignment,permission:src.steps.some(x=>x.node.meta.restrict==='workspace')?'workspace':undefined,hint:{items:[...chunks,...files],dependsOn:i?[i-1]:[]}}})
  const plan=readPlan(engine.root)
  const taskPermission=b.fullAccess?'default':b.taskPermission||engine.permission?.()||'default'
  const readOnly=b.readOnly===true||taskPermission==='readonly'
  const created=await workflow(engine,{op:'goal',title:b.title,steps,assignment:steps[0].assignment,
    usageId:randomUUID(),parallel:false,files:b.files,reference:{body,titles:[src.goalTitle||src.title]},
    acceptance:['按当前要求核对结果及未验证项'],readOnly,revision:plan.revision})
  try{
    return engine.start(null,created.revision,{auto:true,selection:[created.line],readOnly,taskPermission,fullAccess:!readOnly&&b.fullAccess===true,
      handoffFrom:src.id,handoffRequest:b.requestId})
  }catch(e){
    if(readPlan(engine.root).revision===created.revision){
      savePlan(engine.root,created.revision,plan.text)
      const db=library(engine.root)
      db.items=db.items.filter(it=>it.scope!==created.uid||!it.attachment)
      store(engine.root,db)
    }
    throw e
  }
}

export async function forkRun(engine,b,workflow,start){
  const src = engine.runs.get(b.id)
  if (!src) throw Error('未找到源任务记录')
  const assign = String(b.assignment || '').trim()
  if (!/^@[\w-]+(?::\S+)?$/.test(assign)) throw Error('请选择要用于 Fork 的有效模型')
  const baseTitle = String(src.goalTitle || src.title || '任务')
    .replace(/^\[Fork\]\s*/i, '')
    .replace(/^@[\w-]+(?::\S+)?\s*/, '')
    .trim()
  const stepTexts = (src.steps || [])
    .filter((s) => !s.review)
    .map((s) => String(s.node?.title || s.title || '').replace(/^@[\w-]+(?::\S+)?\s*/, '').trim())
    .filter(Boolean)
  const steps = (stepTexts.length ? stepTexts : [baseTitle]).map((t) => ({
    title: t,
    assignment: assign,
    permission:src.steps?.some(s=>s.node?.meta?.restrict==='workspace')?'workspace':undefined,
  }))
  const planNow = readPlan(engine.root)
  const taskPermission=b.fullAccess?'default':b.taskPermission||engine.permission?.()||'default'
  const readOnly=b.readOnly===true||taskPermission==='readonly'
  const created = await workflow(engine, {
    op: 'goal',
    title: `[Fork] ${baseTitle}`,
    assignment: assign,
    readOnly,
    steps,
    acceptance: ['按本次任务要求核对结果和未验证项'],
    revision: planNow.revision,
  })
  return start(engine,created,{readOnly,taskPermission,fullAccess:!readOnly&&b.fullAccess===true})
}
