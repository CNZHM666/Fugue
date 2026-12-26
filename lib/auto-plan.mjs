import {localDraft} from './local-draft.mjs'
import {folderFiles} from './folder.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { classifyError } from './routing.mjs'
import { normalizeAcceptance, normalizeDraftSteps, validateGraph, buildSubmitSteps } from '../web/draft-graph.js'

// Each project has one active planner. Only the read-only phase may be replayed.
export async function autoPlan(engine, request, ticket, {workflow,start,notify}) {
  const {root}=engine
  const {draft:d,revision,language,refine}=request
  const dir=path.join(root,'.agent-runs')
  const file=path.join(dir,'goal-draft.json')
  const trace={time:Date.now(),id:d.usageId,phases:[]}
  function phase(name){
    if(ticket.cancelled)throw Error('已取消规划')
    trace.phases.push({name,ms:Date.now()-trace.time})
    ticket.phase=name
    notify(name)
  }
  function save(){
    const text=JSON.stringify(d)
    if(text.length>150000)throw Error('草稿过长')
    fs.writeFileSync(file+'.tmp',text)
    fs.renameSync(file+'.tmp',file)
  }
  const settings=engine.scheduler.settings()
  if(!settings.autoExecute && d.modeKind!=='plan')throw Error('自主执行已关闭')
  const allowLocal=!d.plannerChoice||d.mode==='economy'&&!d.modelDriven
  let repoFiles
  try{if(allowLocal&&root)repoFiles=folderFiles(root)}catch{}
  const inline=allowLocal&&localDraft({...d,files:d.files?.id,initialDraft:true,refine},repoFiles)
  if(!inline&&(!d.plannerChoice || settings.planner!==d.plannerChoice))throw Error('请重新选择主 Agent')
  if(fs.existsSync(file))throw Error('请先处理当前草稿')
  fs.mkdirSync(dir,{recursive:true})
  save()
  let created
  try{
    phase('检查可用模型')
    const owner=d.assignment.slice(1).split(':')[0]
    const pool=engine.scheduler.ids(owner)
    if(!pool.every(id=>engine.scheduler.hasCache(id)))await engine.scheduler.refresh(owner)
    else engine.scheduler.refresh(owner,false).catch(()=>{})
    d.pool=pool
    const common={selfCheck:!!d.plannerChoice&&!inline,assignment:d.assignment,plannerPicked:d.plannerPicked,smart:true,mode:d.mode,pool,modeKind:d.modeKind||undefined,
      title:d.title,originalRequest:d.originalRequest,reference:d.reference,files:d.files?.id,usageId:d.usageId,revision}
    let result
    for(let attempt=0;attempt<2;attempt++){
      phase(inline?'整理执行步骤':attempt?'重新连接主 Agent':'正在规划')
      try{
        result=await workflow(engine,{...common,op:'outline-goal',language,localOnly:!!inline,planner:d.plannerChoice,locks:[],initialDraft:!d.planIds?.length,refine},ticket)
        break
      }catch(error){
        if(attempt||ticket.cancelled||classifyError(error.message)!=='temporary')throw error
        await new Promise(resolve=>setTimeout(resolve,650))
      }
    }
    phase('核对分工')
    d.steps=normalizeDraftSteps(result.steps.map((title,i)=>({title,hint:result.hints[i]})))
    d.readOnly=result.readOnly===true
    if(result.allowDelegation===false)d.allowDelegation=false
    if(result.parallel===false)d.parallel=false
    d.review=result.review
    d.reviewRequired=result.reviewRequired
    d.planner=result.planner
    d.caption={title:d.title,label:result.label}
    if(result.planId)d.planIds=[...new Set([...(d.planIds||[]),result.planId])]
    if(result.checks || result.acceptance)d.checks=normalizeAcceptance(result.checks??result.acceptance)
    const parallel=d.parallel!==false&&(settings.concurrency??2)>1
    if(!d.steps.length||!validateGraph(d.steps,{parallel,folder:engine.folder}).ok)
      throw Error('请检查分工依赖')
    const steps=buildSubmitSteps(d.steps,s=>{
      if(!s.hint.token)throw Error('请为分工选择可用模型')
      return {token:s.hint.token,dynamic:true}
    })
    if(ticket.cancelled||!engine.scheduler.settings().autoExecute&&d.modeKind!=='plan')throw Error('自主执行已关闭或已取消')
    if(result.budget?.low&&d.modeKind!=='plan')throw Error('可用额度偏低，请核对方案后手动确认。')
    phase('创建任务')
    created=await workflow(engine,{...common,op:'goal',planner:d.plannerChoice,steps,readOnly:d.readOnly,review:d.review,reviewRequired:d.reviewRequired,
      parallel,allowDelegation:d.allowDelegation,acceptance:d.checks,planIds:d.planIds,label:result.label,retry:d.retry})
    fs.rmSync(file,{force:true})
    phase('启动任务')
    const run=await start(created)
    trace.run=run.id
    return {id:run.id}
  }catch(error){
    // Record diagnostic categories, never raw prompts, paths or CLI output.
    trace.reason=ticket.cancelled?'取消':classifyError(error.message)||
      [/超时|timeout/i,/额度|模型|账号/,/依赖|步骤|计划/,/审批|权限/,/更新|变化/]
        .map((pattern,i)=>pattern.test(error.message)&&['超时','模型不可用','计划校验','权限','版本变化'][i]).find(Boolean)||error.name
    if(!created)save()
    return {error:error.message,pending:!!created,stage:trace.phases.at(-1)?.name}
  }finally{
    trace.elapsed=Date.now()-trace.time
    try{
      const log=path.join(dir,'auto-plan.jsonl')
      if(fs.existsSync(log)&&fs.statSync(log).size>256000)fs.renameSync(log,log+'.previous')
      fs.appendFileSync(log,JSON.stringify(trace)+'\n')
    }catch{}
  }
}
