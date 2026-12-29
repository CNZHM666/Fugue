import {readPlan} from './outline.mjs'
import {branch} from './task-actions.mjs'
import {hash} from './knowledge.mjs'
import {agentOf} from './agents.mjs'
import {taskForecast} from './routing.mjs'
import {allowsAutoStart} from './auto-start.mjs'
import {buildSubmitSteps,draftTitle,normalizeDraftSteps} from '../web/draft-graph.js'

const offers=new WeakMap(), submitting=new WeakMap()
const digest=value=>hash(JSON.stringify(value))
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

// Only an explicit batch action may request the entire outline.
export function selectedLines(plan,b) {
  if('selection' in b || b.all===true && 'lines' in b)throw Error('任务范围冲突，请刷新后重试。')
  if(b.all===true)return []
  if(!Array.isArray(b.lines)||!b.lines.length||
     !b.lines.every(i=>Number.isInteger(i)&&plan.nodes.some(n=>n.line===i)))
    throw Error('请选择有效的任务范围。')
  return [...new Set(b.lines)]
}

function proof(b) {
  return digest([b.revision,b.originalRequest,b.planner,b.assignment,b.usageId,
    b.title,b.steps,b.checks,b.contract,b.review,b.reviewRequired,b.distinctReviewer,b.allowDelegation,b.parallel,b.modeKind,
    b.files,b.taskPermission])
}

function eligible(engine,b,cfg){
  const permission=engine.permission?.()||'default'
  return cfg.autoExecute!==false && b.smart===true && b.planner===cfg.planner &&
    allowsAutoStart(b) && !b.refine && !b.reviewer && !b.saveOnly &&
    ['default','auto'].includes(permission) && (!b.taskPermission||b.taskPermission===permission)
}

// Keep only a short-lived fingerprint. A client-supplied "automatic" flag is not consent.
export function rememberDraft(engine,b,out) {
  if(!b.independent||!uuid.test(b.usageId))return false
  const pool=offers.get(engine)||new Map()
  offers.set(engine,pool)
  for(const [id,entry] of pool)if(entry.until<Date.now())pool.delete(id)
  pool.delete(b.usageId)
  const cfg=engine.scheduler.settings()
  if(!eligible(engine,b,cfg)||!allowsAutoStart(out)||!b.originalRequest?.trim()||out.startable!==true)return false
  const draft=normalizeDraftSteps(out.steps.map((title,i)=>({title,hint:out.hints[i],assignment:out.hints[i]?.choice==='explicit'?out.hints[i].token:''})))
  const steps=buildSubmitSteps(draft,s=>({token:s.hint.token,dynamic:!s.assignment}))
  const key=proof({...b,steps,title:draftTitle(out.label||b.title),checks:out.checks,contract:out.contract,review:out.review,
    reviewRequired:!!out.reviewRequired,allowDelegation:out.allowDelegation,
    parallel:out.parallel!==false&&cfg.concurrency!==1})
  if(pool.size>=64)pool.delete(pool.keys().next().value)
  pool.set(b.usageId,{key,until:Date.now()+180000})
  return true
}

function checkLive(engine,b) {
  const scheduler=engine.scheduler, cfg=scheduler.settings()
  if(b.smart&&cfg.planner!==b.planner ||
     scheduler.usageRevision&&b.bindingRevision!==scheduler.usageRevision())
    throw Error('账号或主 Agent 已变更，请重新核对。')
  if(!b.automatic)return
  const offer=offers.get(engine)?.get(b.usageId)
  if(!eligible(engine,b,cfg)||!offer||offer.until<Date.now()||offer.key!==proof(b))
    throw Error('自主执行条件或方案已变化，请核对后手动确认。')
  if(taskForecast(b.steps,false,b.review,scheduler.resources(agentOf(b.assignment,engine.commands),true)).low)
    throw Error('当前可用额度偏低，请核对方案后手动确认。')
}

function trustedPlans(engine,id){
  return [...new Set((engine.scheduler.planSamples?.()||[])
    .filter(row=>row.usageId===id&&uuid.test(row.planId)).map(row=>row.planId))]
}

export function cancelDraft(engine,id){
  offers.get(engine)?.delete(id)
  const entry=submitting.get(engine)
  if(entry?.uid===id)entry.cancelled=true
}
export async function submitDraft(engine,b,{workflow,start,checkSource}) {
  const uid=b.usageId
  if(!uuid.test(uid)||!uuid.test(b.version)||typeof b.smart!=='boolean'||
      typeof b.originalRequest!=='string'||!b.originalRequest.trim()||
      !Array.isArray(b.steps)||!b.steps.length||b.steps.some(s=>!s.assignment)||
      !b.smart&&(b.steps.length!==1||b.steps[0].dynamic)||
      b.modeKind&&!['goal','plan'].includes(b.modeKind))throw Error('独立任务内容或标识无效。')
  const readOnly=b.readOnly===true||b.taskPermission==='readonly'||b.modeKind==='plan'
  const direct=b.direct===true
  if(direct&&(engine.folder||readOnly||b.saveOnly||b.local))
    throw Error('本次直写仅适用于手动启动的可写项目任务。')
  const goal={op:'goal',selfCheck:true,smart:b.smart,title:b.title,originalRequest:b.originalRequest,
    assignment:b.assignment,planner:b.smart?b.planner:undefined,
    allowDelegation:b.smart&&b.allowDelegation,parallel:b.smart&&b.parallel,usageId:uid,
    steps:b.steps,checks:b.saveOnly&&!b.smart&&!b.checks?.length?['按任务要求核对结果和未验证项']:b.checks,contract:b.contract,readOnly,taskPermission:b.fullAccess?'full':b.taskPermission,modeKind:b.modeKind,files:b.files,
    review:b.review,reviewer:b.reviewer,distinctReviewer:b.distinctReviewer===true,reviewChosen:!!b.reviewer,reviewRequired:!!b.reviewRequired,
    retry:!readOnly}
  const identity=digest([goal,b.version,!!b.saveOnly,!!b.fullAccess,b.taskPermission,b.bindingRevision,
    b.sourceVersion,!!b.local,!!b.requireClean,direct])
  const existing=()=>[...engine.runs.values()].find(r=>r.origin?.draft===identity&&r.origin?.uid===uid)
  const prior=existing()
  if(prior)return {id:prior.id,uid}
  if(submitting.has(engine))throw Error('正在提交独立任务，请稍候。')
  const entry={uid}
  submitting.set(engine,entry)
  try {
    const owner=agentOf(b.assignment,engine.commands)
    if(!owner)throw Error('请选择有效的任务账号。')
    const policyKey=()=>{
      const s=engine.scheduler.settings()
      return digest([s.planner,s.pool,s.lockAccount,s.reserve,s.expensive,s.maxSubtasks,s.concurrency,
        s.preferences?.excludedModels,engine.permission?.(),engine.scheduler.usageRevision?.()])
    }
    const policy=policyKey()
    const verify=()=>{
      if(entry.cancelled)throw Error('已停止提交。')
      if(policyKey()!==policy)throw Error('执行策略已变更，请重新核对。')
      checkLive(engine,b)
      if(!b.saveOnly){
        if(b.fullAccess&&b.taskPermission||b.taskPermission&&!['readonly','default','auto'].includes(b.taskPermission))
          throw Error('请重新确认本次权限。')
        if(!engine.folder&&!b.sourceVersion)throw Error('请重新选择源码版本。')
        checkSource(engine,b)
      }
    }
    verify()
    const plain=!b.smart&&!b.modeKind&&!b.saveOnly&&!b.reviewer&&!b.reviewRequired&&!b.distinctReviewer&&
      !b.review?.token&&!b.checks?.length
    if(plain){
      if([...engine.runs.values()].some(r=>r.origin?.uid===uid))throw Error('该任务已经保存或运行，请从原任务继续。')
      if(readPlan(engine.root).revision!==b.revision)throw Error('大纲已更新，请刷新。')
      const token=b.steps[0].assignment
      if(!/^@[\w-]+(?::[^\s<>]+)?$/.test(token)||!agentOf(token,engine.commands))throw Error('请选择有效的任务账号。')
      const {run,error}=engine.dispatch({task:token+' '+b.originalRequest.trim(),requestId:uid,
        origin:{uid,draft:identity,key:uid},files:b.files,contract:b.contract,local:b.local===true,direct,
        taskPermission:readOnly?'readonly':b.taskPermission,readOnly,fullAccess:!readOnly&&b.fullAccess===true})
      if(!run)throw Error(error||'启动任务失败。')
      return {id:run.id,uid}
    }
    await engine.scheduler.refresh(owner)
    verify()
    const stamp=digest([identity,policy])
    goal.pool=engine.scheduler.ids(owner)
    goal.planIds=trustedPlans(engine,uid)
    const plan=readPlan(engine.root)
    const saved=plan.nodes.find(n=>n.meta.uid===uid)
    let created
    if(saved){
      const {children}=branch(plan,uid)
      if(saved.meta.submission!==stamp||saved.meta.archived||children.some(n=>n.meta.run||n.meta.status))
        throw Error('该任务已经保存或运行，请从原待办继续。')
      if(b.saveOnly)return {uid,line:saved.line,revision:plan.revision}
      // Recheck resource and review policy on retry, never create a second goal.
      const {reviewer}=await workflow(engine,{...goal,revision:plan.revision},{validateOnly:true})
      const lines=plan.text.split(/\r?\n/)
      const body=[lines[saved.line].replace(/ submission_stamp:[a-f0-9]+/,''),...children.map(n=>lines[n.line])]
      if(digest(body)!==saved.meta.submission_stamp||reviewer!==children.find(n=>n.meta.role==='review')?.meta.agent)
        throw Error('待办或复核策略已变化，请从原待办重新核对。')
      created={uid,line:saved.line,revision:plan.revision}
    }else{
      if(plan.revision!==b.revision)throw Error('大纲已更新，请刷新。')
      created=await workflow(engine,{...goal,revision:b.revision},
        {submission:stamp,saveOnly:b.saveOnly===true,beforeSave:verify})
    }
    if(b.saveOnly)return created
    verify()
    const run=start(engine,created,{direct,local:b.local===true,sourceVersion:b.sourceVersion,requireClean:b.requireClean,
      readOnly,taskPermission:readOnly?'readonly':b.taskPermission,fullAccess:!readOnly&&b.fullAccess===true,
      origin:{uid,draft:identity,key:uid}})
    offers.get(engine)?.delete(uid)
    return {id:run.id,uid}
  } finally {
    submitting.delete(engine)
  }
}
