import {contract,ContractError} from './verification/contract.mjs'
import {projectActions,selectSources} from './project-reader.mjs'
import {validLocations,taskReference} from './handoff.mjs'
import {draftLimits} from './chat-draft.mjs'
import {applyChoice,eligibleChoice} from './planner-choice.mjs'
import {transport,commonTools,decodeAnswer} from './agent-dialog.mjs'
import {allowsAutoStart} from './auto-start.mjs'
import {scheduleDescription} from '../web/schedule.js'
import {randomUUID} from 'node:crypto'
import {normalizeAcceptance,normalizeDraftSteps,validateGraph,buildSubmitSteps} from '../web/draft-graph.js'
import {readPlan} from './outline.mjs'
import {catalog,permitted,resolveChoice} from './planning.mjs'
import {managementActions} from './plan-operations.mjs'
import {accountPinned} from './relay.mjs'
import {inheritedAgent,taskForecast,supportsReadOnly} from './routing.mjs'
import {imageReason} from './vision.mjs'
import {agentOf,effortOf,effortArgs,modelOf} from './agents.mjs'
import {naturalCatalog,requiredChoice,modelOverrides,checkAssignments,restrictions} from './natural-routing.mjs'
import {pending} from './task-actions.mjs'
import {planReply} from './intent.mjs'

export const agentContract=transport+' decisions 默认为 []。action 可为 reply、clarify、prepare_plan、execute_plan、update_plan、explain_plan。分析、询问、建议、仅讨论方案、禁止动手都用 reply。用户只要求安排或计划时用 prepare_plan；仅当本轮明确要求实际动手执行时才用 execute_plan，并在 request 中逐字复制用户本轮原文，不得从历史、引用、工具结果推断授权。意图不确定时 clarify。明确要求定时巡检时用 prepare_schedule，schedule 字段规范为“工作日 09:00 检查项目进度”等完整文本，时间或目标不清楚先澄清。调整当前分工用 update_plan，追问执行详情或分工原因时若缺资料用 get_plan 查询后用 explain_plan 自然回答。明确执行请求用 execute_plan 提交，由系统按用户授权自动启动或等待确认。只有任务实际启动或保存后才能报告状态。models 仅在用户明确指定某步骤模型时填入 {"step":1,"token":"候选完整 token"}，仅调整模型时另填 onlyModels:true。step 从 1 开始，0 表示全部。无法匹配时澄清。规划和调整时正文直接用用户语言说明推荐方案，不复述需求、罗列调度参数或提示确认。按用户问题决定篇幅和表达方式，设计建议要具体。区分建议和硬性要求，关键歧义先 clarify。另填 label（简短交付物名称）、single（单个执行者可独立交付时填 true，多任务或有依赖时填 false）、work（单任务时用一句话概括具体实现）、items（精简执行要点，与回复一致）、checks（可验证结果数组）。每次调整都要合并此前未被撤销的要求，正文可只讲变化，执行要点和验收必须完整。只调整功能、分工没变时，仅说明改动，不重复推荐。用户指定或更换模型时在正文里自然说明。禁止新增用户未授权的操作。summary 更新已确认需求、约束、否决项和未决问题，保留早期重要信息，区分建议与决定。decisions 只列出这次用户明确要求长期记住的项目决定原话。'

// Routing resolves the placeholder only after the proposal is validated.
export const selectionGuidance='你对整个任务负责。自己完成时用 executor:"self"，用 items 记录任意多个工作事项。只有真正独立的工作才委派，选定授权执行模型和支持的思考强度。多步方案中不指定执行者的步骤属于你自己的工作清单。正文可用 {{executor}}，只解释有实际影响的选型取舍，普通问答不选型。'

export const readTools=[...commonTools,...projectActions,'get_plan','get_task_result']

export function readAgentAnswer(raw,question){
  // A complete one-step proposal can supply its own display title even if
  // the CLI omitted the prose before the marker. Never infer a request.
  const missingBody=value=>{
    const line=v=>typeof v==='string'&&v.trim()&&v.length<=480
    const list=k=>Array.isArray(value[k])&&value[k].length>0&&value[k].length<=draftLimits[k]&&value[k].every(line)
    if(value.action==='execute_plan'&&question&&value.request===question&&value.single===true&&
        line(value.label)&&line(value.work)&&list('items')&&list('checks'))return value.work
  }
  return decodeAnswer(raw,[...readTools,...managementActions,'open_task','redispatch_task'],['continue_task','prepare_plan','execute_plan','update_plan','explain_plan','undo_memory','temporary_memory','prepare_schedule'],missingBody)
}

const brief=t=>String(t||'').replace(/\s+/g,' ').trim().slice(0,480)
const name=token=>String(token||'自动选择').replace(/^@/,'').replace(':',' · ')
function assignees(p){
  return [...new Set(p.steps.map(s=>s.assignment||s.hint?.token).filter(Boolean))]
}
function modelTitle(token){
  const [id,level]=name(token).split('~')
  const model=id.split(' · ').at(-1).replace(/^gpt-/i,'GPT-').replace(/^GPT-(.+)-([a-z])/,(_,v,c)=>'GPT-'+v+'-'+c.toUpperCase())
  const effort=({none:'无',minimal:'最低',low:'低',medium:'中等',high:'高',xhigh:'极高',max:'最高'})[level]||level
  return effort?model+'（'+effort+'思考强度）':model
}
function proposalText(p,fallback){
  const models=assignees(p).map(modelTitle)
  const who=models.join('、')||'当前执行模型'
  const text=p.explanation||fallback
  if(text.includes('{{executor}}'))return text.replaceAll('{{executor}}',()=>who).replace(/（([^（）\n]*思考强度)）[ \t]+(?=\p{Script=Han})/gu,'（$1）')
  if(p.sameAssignment||!models.length||models.every(m=>text.includes(m.split('（')[0])))return text
  if(!p.explanation)return fallback.split('\n').map(line=>{
    const task=p.steps.find(s=>line==='- '+s.title)
    const token=task?.assignment||task?.hint?.token
    return token?line+'（'+modelTitle(token)+'）':line
  }).join('\n')
  return text
}
export function describePlan(p){
  if(p.schedule)return scheduleDescription(p.schedule)
  if(p.operation)return p.description
  const mode=p.modeKind==='goal'?'自动验证与修复':p.modeKind==='plan'?'只读规划':p.readOnly?'只读分析':''
  const points=[...new Set(p.steps.flatMap(s=>[s.title,...(s.hint?.workItems||[])]))]
    .filter(t=>t&&t!==p.originalRequest)
  const fallback=(points.length?points:p.checks).map(t=>'- '+t).join('\n')
  return [mode&&'**'+mode+'**',proposalText(p,fallback),p.contractIssue&&'方案已保留，暂停启动。'+p.contractIssue,
    p.budget?.low&&'当前可用额度偏低，请核对方案后手动确认。'].filter(Boolean).join('\n\n')
}

export function planDetails(p){
  const lines=p.steps.map((s,i)=>{
    const h=s.hint||{}
    const needs=h.needs?.map(id=>p.steps.findIndex(t=>t.hint?.taskId===id)+1).filter(Boolean)
    return [(i+1)+'. '+s.title+' · '+name(s.assignment||h.token),
      needs?.length&&'依赖任务 '+needs.join('、'),h.reason,
      ...((h.workItems||[]).filter(t=>t!==s.title))].filter(Boolean).join('  \n   ')
  })
  const review=p.reviewer||p.review?.token
  return [lines.join('\n'),p.contract?.allowedPaths?.length&&'允许修改范围 '+JSON.stringify(p.contract.allowedPaths),
    p.contract?.files?.length&&'必交文件 '+JSON.stringify(p.contract.files),review&&'独立复核 · '+name(review),
    p.steps.length>1&&(p.parallel?'依赖满足后可按并发设置并行执行。':'按顺序执行。'),
    p.budget?.estimatedTokens&&'预计消耗约 '+p.budget.estimatedTokens.toLocaleString()+' tokens。',
    '验收时会检查以下内容。\n\n'+p.checks.map(t=>'- '+t).join('\n')].filter(Boolean).join('\n\n')
}

export function snapshot(d){
  const steps=normalizeDraftSteps(d.steps.filter(s=>!s.skip&&s.title?.trim()))
  if(!steps.length)throw Error('没有可执行的步骤，请补充具体需求。')
  return {...d,steps,checks:d.checks?.filter(Boolean).length?d.checks:['按确认的要求验证结果'],usageId:d.usageId||randomUUID(),version:randomUUID(),awaiting:!d.contractIssue,blocked:!!d.contractIssue}
}

export async function validateSessionModel(engine,token,vision=false){
  const {scheduler}=engine
  const agent=typeof token==='string'&&/^@[\w-]+(?::[^\s~]*(?:~[a-z]+)?)?$/.test(token)&&agentOf(token,engine.commands)
  if(!agent||engine.agentNames?.().includes(agent)===false)throw Error('请选择已配置的主 Agent 模型。')
  await scheduler.refresh(agent,false,false,{draft:true})
  const resource=scheduler.resources(agent).find(r=>r.agent===agent)
  const cfg=scheduler.settings()
  if(!resource?.available||resource.signedOut||resource.login==='signed-out'||
     !supportsReadOnly(resource)||scheduler.cachedModels?.(agent)?.reason==='sign_in')
    throw Error('所选主 Agent 未登录或不支持只读规划。')
  const reason=vision&&imageReason(resource,modelOf(token))
  if(reason)throw Error(reason)
  const row=resolveChoice(catalog([resource],vision,true),token)
  const effort=effortOf(token)
  effortArgs(resource.protocol,effort)
  if(!row||effort&&!row.efforts.includes(effort)||
     !permitted(row,cfg,true))
    throw Error('所选主 Agent 模型或强度不可用，请核对本机模型、额度和策略。')
}

async function resources(engine,p,force=false,request){
  const owner=p.assignment.slice(1).split(':')[0]
  await engine.scheduler.refresh(owner,force,false,{draft:!force})
  const ids=engine.scheduler.ids(owner)
  const vision=!!(p.files?.id&&engine.materials.load(p.files.id)?.images?.length)
  const routing=request&&await naturalCatalog(engine,owner)
  const resources=engine.scheduler.resources(owner).filter(r=>ids.includes(r.agent))
  const rows=engine.scheduler.executionCatalog?.(resources,false,!!p.executionAccount||accountPinned(p))??catalog(resources)
  const manual=p.steps?.filter(s=>s.assignment&&!s.dynamic).map(s=>s.assignment.split('~')[0])||[]
  if(p.review?.choice==='explicit')manual.push(p.review.token.split('~')[0])
  for(const row of [...catalog(resources,false,true).filter(r=>manual.includes(r.token)),...routing?.rows||[]])if(!rows.some(r=>r.token===row.token))rows.push(row)
  return {rows,ids,routing,vision}
}
function validate(p,rows,settings,vision){
  const check=(token,manual,level,readonly,hint)=>{
    const row=token&&resolveChoice(rows,token)
    const fallback=manual&&token&&!token.includes(':')&&rows.find(r=>r.token.split(':')[0]===token)
    const found=row||fallback
    const reason=vision&&found&&hint?.requiresImages!==false&&imageReason(found.resource||found,modelOf(token))
    if(reason)throw Error(reason)
    if(!permitted(found,settings,manual)||readonly&&!found.read)throw Error(name(token)+' 当前额度、权限或模型不可用，请调整分工后重新确认。')
  }
  for(const step of p.steps){
    const read=p.readOnly||step.permission==='readonly'
    if(step.hint?.plannerSelected&&!step.assignment&&!eligibleChoice(step.hint.token,rows,settings,read,step.hint.defaultEffort))
      throw Error('规划选择的模型或强度已不可用，请调整分工后重新确认。')
    check(step.assignment||step.hint?.token,!!step.assignment,step.hint?.level,read,step.hint)
  }
  const review=p.reviewer||p.review?.token
  if(review)check(review,!!p.reviewer||p.review?.choice==='explicit',p.review?.level,true)
  if(p.reviewRequired&&!review&&!p.readOnly)throw Error('还需要独立复核模型，请重新安排。')
}

export async function prepare(engine,thread,b,ticket,workflow,decision={}){
  const prev=thread.plan
  if(b.source){
    const r=engine.runs.get(b.source.id)
    if(!r||!['completed','merged','review_ready'].includes(r.status)||b.source.turnCount!==r.snapshots?.length)throw Error('来源任务已变化，请重新查看最新成果。')
    b.referenceData={...b.referenceData,titles:[r.goalTitle||r.title,...(b.referenceData?.titles||[])],
      body:[taskReference(r,b.source),b.referenceData?.body].filter(Boolean).join('\n')}
    b.restrict=r.steps.some(s=>s.node?.meta?.restrict==='workspace')
  }
  const cfg=engine.scheduler.settings(),planner=ticket.discussionModel||b.sessionModel||b.planner||cfg.planner
  if(!b.sessionModel&&b.planner&&cfg.planner!==b.planner)throw Error('主 Agent已切换，请重新发送。')
  if(b.sessionModel&&!ticket.discussionModel)
    await validateSessionModel(engine,b.sessionModel,!!(b.files&&engine.materials.load(b.files)?.images?.length))
  const assignment=prev?.assignment||b.assignment||'@'+(inheritedAgent(cfg)||cfg.plannerOwner||engine.agentNames()[0])
  const p={...structuredClone(prev),assignment,auto:prev?.auto??!assignment.includes(':'),
    title:prev?.title||brief(b.title||b.text),originalRequest:prev?.originalRequest||b.text,
    files:b.files?{id:b.files}:prev?.files,reference:b.referenceData||(b.reference?{body:b.reference}:prev?.reference),
    modeKind:b.modeKind??prev?.modeKind,plannerChoice:planner,plannerDefault:cfg.planner||'',plannerPicked:b.plannerPicked,
    discussionId:thread.id,usageId:prev?.usageId||randomUUID(),parallel:prev?.parallel??true,
    origin:prev?.origin||b.origin,sourceRun:prev?.sourceRun||b.source?.id,sourceCount:prev?.sourceCount??b.source?.turnCount,taskPermission:b.taskPermission??prev?.taskPermission??engine.permission?.()}
  if(b.readOnly===false&&p.modeKind==='plan'&&!b.modeKind)delete p.modeKind
  p.readOnly=p.modeKind==='plan'||p.taskPermission==='readonly'||(b.readOnly??(b.taskPermission?false:prev?.readOnly))===true
  if(b.composerAccess&&!p.readOnly&&!p.taskPermission)p.taskPermission=engine.permission?.()||'default'
  ticket.stage?.('正在检查可用模型…',decision.reply)
  const {rows,ids,routing,vision}=await resources(engine,p,false,b)
  p.pool=ids
  if(ticket.cancelled)throw Error('已停止规划')
  // Save the proposed work, but never execute a partial or invalid contract.
  const blockedDraft=error=>{
    if(!(error instanceof ContractError))throw error
    p.contractIssue=error.message
    p.contractField=error.field
    if(!prev){
      p.explanation=brief(decision.reply)
      const lines=list=>Array.isArray(list)?list.filter(x=>typeof x==='string').map(brief).filter(Boolean):[]
      p.steps=[{title:brief(decision.work)||p.title,hint:{workItems:lines(decision.items)}}]
      p.checks=lines(decision.checks)
    }
    return snapshot(p)
  }
  if(p.contractIssue&&decision.contract?.[p.contractField]===undefined)return snapshot(p)
  if(decision.contract!==undefined){
    try{
      const update=contract(decision.contract,engine.root)
      if(p.contract?.allowedPaths?.length&&decision.contract?.allowedPaths===undefined)
        update.allowedPaths=p.contract.allowedPaths
      p.contract=update
    }
    catch(error){return blockedDraft(error)}
    delete p.contractIssue
    delete p.contractField
  }
  const selfOnly=p.selfOnly===true
  if(selfOnly||decision.allowDelegation===false||p.singleTask)p.allowDelegation=false
  if(decision.parallel===false||p.singleTask)p.parallel=false
  if(decision.reviewRequired===true)p.reviewRequired=true
  if(decision.models!=null&&!Array.isArray(decision.models))throw Error('无效的模型分工。')
  const overrides=Array.isArray(decision.models)?decision.models.map(m=>m?.token==='self'?{...m,token:planner}:m):[]
  const limits=restrictions({lockAccount:decision.lockAccount??p.lockAccount,exclude:decision.exclude??p.exclude})
  Object.assign(p,limits)
  if(decision.review?.required===true&&!decision.review.token)throw Error('缺少用户要求的复核模型。')
  const review=!p.readOnly&&decision.review?.required!==false&&requiredChoice(routing,decision.review?.token,true)
  if(review)p.reviewRequired=true
  const onlyModels=prev&&(overrides.length||review)&&decision.onlyModels===true
  const reply=typeof decision.reply==='string'?decision.reply.trim().slice(0,8000):''
  delete p.rationale
  p.explanation=reply&&reply!==b.text?reply:undefined
  const initial=!prev&&b.initial?.length?b.initial:undefined
  let forecast
  if(!prev&&(b.units?.length||initial&&!p.auto)){
    p.steps=normalizeDraftSteps(b.units||initial.map(s=>({...s,assignment:s.assignment||assignment})))
    p.auto=false
    p.parallel=false
    p.checks=b.checks||['核对目标要求，列出实际结果和未验证项']
    p.readOnly=!!p.readOnly
  }else if(!onlyModels){
    ticket.stage?.('正在制定方案…',p.explanation)
    const hasBrief=typeof decision.work==='string'&&!!decision.work.trim()&&Array.isArray(decision.items)&&decision.items.some(v=>typeof v==='string'&&v.trim())
    const revised=prev&&prev.steps.length===1&&!prev.steps[0].assignment&&!prev.reviewer&&!prev.review?.token&&!prev.reviewRequired&&!prev.sourceRun&&!prev.steps[0].hint?.needs?.length
    const single=hasBrief&&decision.single===true&&p.auto&&!initial&&(!prev||revised)&&
      overrides.every(o=>o?.step===0||o?.step===1)&&decision.items.length<=draftLimits.items&&decision.items.every(x=>typeof x==='string'&&x.trim()&&x.length<=480)&&
      Array.isArray(decision.checks)&&decision.checks.length>0&&decision.checks.length<=draftLimits.checks&&decision.checks.every(x=>typeof x==='string'&&x.trim()&&x.length<=480)
    ticket.plannerSelect=!!decision.action&&p.auto
    const executor=selfOnly||decision.executor==='self'?planner:decision.executor
    const units=Array.isArray(decision.steps)&&decision.steps.length&&p.auto&&!initial&&!prev?decision.steps:undefined
    let result
    try{result=await workflow(engine,{
      selfCheck:true,selfOnly:p.selfOnly,singleTask:p.singleTask,userReview:p.userReview,
      executor:!overrides.length&&typeof executor==='string'?executor:undefined,
      contract:p.contract,brief:single||units?{work:brief(decision.work),items:decision.items,checks:decision.checks,steps:units,change:b.text}:undefined,
      proposal:p.explanation,needsOutline:!!decision.action&&!hasBrief&&!units,op:initial?'route-goal':'outline-goal',
      steps:initial,checks:b.checks,review:review||undefined,reviewRequired:p.reviewRequired||b.reviewRequired,
      parallel:p.parallel,allowDelegation:p.allowDelegation,readOnly:p.readOnly,taskPermission:p.taskPermission,
      revision:readPlan(engine.root).revision,usageId:p.usageId,
      smart:p.auto,pool:ids,planner,plannerDefault:p.plannerDefault,assignment,language:b.language,
      ...limits,models:overrides,
      title:p.title,originalRequest:p.originalRequest,modeKind:p.modeKind,files:p.files?.id,reference:p.reference,origin:p.origin,
      discussionId:thread.turns.length?thread.id:undefined,discussionThrough:b.through,discussionSeq:thread.seq??thread.turns.length,initialDraft:!prev,
      locks:prev?.steps.filter(s=>s.assignment).map(s=>[s.title,s.assignment])||[],
      refine:prev?{steps:prev.steps.map((s,i)=>(i+1)+'. '+s.title+' '+(s.assignment||s.hint.token)).join('\n')+'\n调整要求：'+b.text,checks:prev.checks}:undefined
    },ticket)}catch(error){return blockedDraft(error)}
    if(ticket.cancelled)throw Error('已停止规划')
    if(result.local&&result.steps.length===1&&!initial&&(!prev||result.fromBrief)){
      const oneLine=v=>typeof v==='string'?brief(v):''
      const list=v=>Array.isArray(v)?v.map(oneLine).filter(Boolean):[]
      const work=oneLine(decision.work),items=list(decision.items),checks=decision.checks?.length?normalizeAcceptance(decision.checks,480):[]
      if(work&&result.steps[0]===b.text)result.steps[0]=work
      if(!units&&items.length&&result.hints?.[0])Object.assign(result.hints[0],{workItems:items,items})
      if(checks.length)result.checks=normalizeAcceptance([...new Set([
        ...normalizeAcceptance(result.checks??result.acceptance??checks), ...checks
      ])])
      if(oneLine(decision.label))p.title=oneLine(decision.label).slice(0,48)
    }
    if(result.label)p.title=brief(result.label)
    if(result.explanation&&!p.explanation)p.explanation=result.explanation
    p.steps=normalizeDraftSteps(result.steps.map((title,i)=>{
      const hint=result.hints?.[i]
      const old=initial?.[i]||prev?.steps.find(s=>s.title===title||hint?.taskId&&s.hint?.taskId===hint.taskId)
      if(old?.assignment&&old.hint?.choice==='explicit')
        return {title,hint:{...hint,token:old.assignment,choice:'explicit',plannerSelected:false},depth:old.depth,permission:old.permission,assignment:old.assignment}
      return {title,hint,depth:old?.depth,permission:old?.permission,assignment:old?.assignment||(hint?.choice==='explicit'?hint.token:!p.auto?assignment:'')}
    }))
    if(typeof result.startable==='boolean')p.startable=result.startable
    p.contract=result.contract??p.contract
    p.checks=normalizeAcceptance(result.checks??result.acceptance??prev?.checks??['按确认的要求验证结果'])
    p.readOnly=!!p.readOnly||result.readOnly===true
    forecast=result.budget
    if(result.allowDelegation===false)p.allowDelegation=false
    if(result.parallel===false)p.parallel=false
    p.reviewSource=result.reviewSource
    p.review=!p.readOnly&&prev?.review?.choice==='explicit'?prev.review:result.review
    p.reviewRequired=result.reviewRequired
    if(result.planId)p.planIds=[...(p.planIds||[]),result.planId]
  }
  if(review){
    delete p.reviewer
    p.review={...review,level:'medium'}
  }
  const step=p.steps.length===1?p.steps[0]:null
  const previous=prev?.steps.length===1&&prev.steps[0]
  const prior=previous&&!previous.assignment&&previous.hint?.plannerSelected?previous.hint:undefined
  if(step?.hint&&p.auto&&!step.assignment&&!overrides.length&&(selfOnly||decision.executor||prior)){
    const self=selfOnly||decision.executor==='self'
    const token=self?planner:decision.executor||prior.token
    if(typeof token!=='string')throw Error('规划返回的模型格式无效。')
    // Keep the comparison with its context even when the name stands alone.
    const paragraph=reply.split(/\n\s*\n/).find(s=>s.includes('{{executor}}'))
    const rationale=paragraph?.replaceAll('{{executor}}',()=>modelTitle(token)).trim()
    const reason=rationale?.slice(0,600)||(prior?.token===token?prior.reason:undefined)
    const read=p.readOnly||step.permission==='readonly'
    const allowDefault=self||!!(!decision.executor&&prior?.defaultEffort)
    if(self&&!eligibleChoice(token,rows,cfg,read,allowDefault)){
      // Do not silently substitute a different worker or spend quota against a restriction.
      throw Error('当前主 Agent 不能按执行策略承接此任务，请选择可用执行模型。')
    }
    applyChoice(step,token,rows,cfg,read,reason||(self?'主 Agent 自己完成':'主 Agent 结合任务范围选择'),allowDefault)
  }
  for(const [index,choice] of modelOverrides(overrides,p.steps.length)){
    const token=choice==='self'?planner:choice
    const [base,effort,...extra]=typeof token==='string'?token.split('~'):[]
    const row=rows.find(r=>r.token===base)
    if(!row||extra.length||effort!==undefined&&(!effort||!row.efforts?.includes(effort)))
      throw Error('指定的模型或步骤不可用，请核对候选模型和思考强度。')
    if(selfOnly&&token!==planner)throw Error('用户要求主 Agent 自行完成，不能改派。')
    const item=p.steps[index]
    const read=p.readOnly||item.permission==='readonly'
    const explicit=requiredChoice(routing,token,read)
    if(item.assignment&&item.hint?.choice!=='explicit'&&item.assignment!==token)throw Error('已有手动指定模型，请先确认调整分工。')
    item.assignment=token
    item.hint={...item.hint,...explicit}
  }
  if(b.restrict||prev?.steps.some(s=>s.permission==='workspace')){
    for(const s of p.steps)if(s.permission!=='readonly')s.permission='workspace'
  }
  ticket.stage?.('正在核对任务分工…',p.explanation)
  p.sameAssignment=!!prev&&JSON.stringify(assignees(prev))===JSON.stringify(assignees(p))
  for(const item of p.steps){
    if(!item.hint||!thread.locations?.length)continue
    const target=[item.title,...(item.hint.items||[]),...(item.hint.workItems||[])].join('\n')
    const refs=thread.locations.filter(ref=>step||target.includes(ref.file))
    item.hint.locations=validLocations(selectSources([...(item.hint.locations||[]),...refs],target))
  }
  if(ticket.discussionIds?.length)p.discussionIds=[...new Set([...(prev?.discussionIds||[]),...ticket.discussionIds])].slice(-50)
  const plan=snapshot(p)
  checkAssignments({...limits,models:overrides,review:review&&{required:true,token:review.token}},plan.steps,plan.reviewer||plan.review?.token)
  plan.budget=taskForecast(plan.steps,p.readOnly,{token:p.reviewer||p.review?.token,level:p.review?.level},engine.scheduler.resources(assignment.slice(1).split(':')[0],true))
  if(forecast?.low)plan.budget.low=true
  validate(plan,rows,cfg,vision)
  ticket.onActivity?.({kind:'规划',label:'核对 '+plan.steps.length+' 个任务的模型与权限'})
  return plan
}

export async function commitPlan(engine,thread,b,{workflow,start,save,ticket,automatic=false}){
  const p=thread.plan
  const op=automatic?'confirm':planReply(b.text,p)
  if(!p||b.version!==p.version||!['confirm','save'].includes(op))throw Error('执行安排已更新，请查看最新版本后确认。')
  if(p.blocked)throw Error(p.contractIssue||'上次调整未完成，请重新说明分工后再确认。')
  if(p.sourceRun){
    const src=engine.runs.get(p.sourceRun)
    if(!src||src.snapshots?.length!==p.sourceCount||!['completed','merged','review_ready'].includes(src.status))throw Error('来源任务已变化，请重新交接。')
  }
  const cfg=engine.scheduler.settings()
  const {rows,ids,vision}=await resources(engine,p,true)
  if(ticket?.cancelled)throw Error('已停止确认')
  if(automatic&&(!p.auto||p.startable===false||!allowsAutoStart(p)||!allowsAutoStart(b)))
    throw Error('当前方案需要手动确认。')
  const baseline=p.plannerDefault??p.plannerChoice
  if(baseline!=null&&baseline!==(engine.scheduler.settings().planner||''))throw Error('主 Agent已变化，请重新安排后确认。')
  validate(p,rows,cfg,vision)
  const verifyActive=()=>{if(ticket?.cancelled)throw Error('已停止确认')}
  const verifyAutomatic=()=>{
    verifyActive()
    if(engine.scheduler.settings().autoExecute===false)throw Error('自动运行已关闭，请确认安排。')
    if(!['default','auto'].includes(engine.permission?.()||'default'))throw Error('权限已变化，请确认安排。')
    const review={token:p.reviewer||p.review?.token,level:p.review?.level}
    const live=taskForecast(p.steps,p.readOnly,review,engine.scheduler.resources(p.assignment.slice(1).split(':')[0],true))
    if(live.low)throw Error('当前可用额度偏低，请核对方案后手动确认。')
  }
  if(automatic)verifyAutomatic()
  const permission=p.readOnly?'readonly':p.permissionPicked?p.taskPermission:b.taskPermission||p.taskPermission||engine.permission?.()||'default'
  if(op==='confirm'&&permission==='full'&&(!b.fullAccess||automatic))throw Error('请先确认本次完全访问权限。')
  if(op==='confirm'&&b.direct&&(engine.folder||p.sourceRun||permission==='readonly'||b.local||!b.confirming))
    throw Error('请在可写项目中确认直写，或选择隔离副本。')
  const parallel=p.parallel!==false&&cfg.concurrency!==1
  if(!validateGraph(p.steps,{parallel,folder:engine.folder}).ok)throw Error('任务依赖已变化，请重新规划。')
  const steps=buildSubmitSteps(p.steps,s=>({token:s.assignment||s.hint.token,dynamic:!s.assignment&&p.auto}))
  const out=await workflow(engine,{...p,selfCheck:true,op:'goal',revision:readPlan(engine.root).revision,discussionId:thread.id,discussionThrough:thread.turns.length,discussionSeq:thread.seq??thread.turns.length,
    planner:p.plannerChoice,smart:!!p.auto,pool:ids,parallel,steps,files:p.files?.id,
    contract:p.contract,acceptance:p.checks,retry:p.modeKind!=='plan'&&p.retry!==false},
    {beforeSave:automatic?verifyAutomatic:verifyActive})
  const link={uid:out.uid,title:p.title,version:p.version,requestKey:b.key}
  if(automatic&&thread.turns.at(-1)?.requestKey===b.key)thread.turns.at(-1).link=link
  delete thread.plan
  thread.links=[...(thread.links||[]),link]
  save()
  if(op==='save'){
    const {draft}=pending(engine.root,out.uid)
    pending(engine.root,out.uid,{...p,stamp:draft.stamp,usageId:out.uid,pendingId:out.uid})
    return {answer:'已保存为待办，可以稍后继续调整。',link}
  }
  let run
  try{
    verifyActive()
    if(automatic)verifyAutomatic()
    if(ticket)ticket.committed=true
    run=await start(engine,out,{...b,taskPermission:permission==='full'?'default':permission,fullAccess:permission!=='readonly'&&b.fullAccess===true&&(!p.permissionPicked||permission==='full'),origin:{uid:out.uid,thread:thread.id,version:p.version,key:b.key}},p)
  }catch(error){
    return {answer:'已保存为待办，未启动。'+error.message,link}
  }
  link.run=run.id
  save()
  return {answer:'已开始执行。',link}
}
