import {leadPlan} from './main-agent.mjs'
import {decisionReferences} from './memory.mjs'
import {provider} from './capabilities.mjs'
import {reviewProof} from './task-goal.mjs'
import {verificationHistory} from './test-evidence.mjs'
import {structuredVerdict} from './context-budget.mjs'
import {normalizeAcceptance} from '../web/draft-graph.js'
import fs from 'node:fs'
import path from 'node:path'
import { branch } from './task-actions.mjs'
import {eligibleChoice} from './planner-choice.mjs'
import {naturalCatalog,requiredChoice,modelOverrides,checkAssignments,restrictions,allowedToken} from './natural-routing.mjs'
import {accountPinned,readRelay} from './relay.mjs'
import {agentTurn} from './agent-dialog.mjs'
import {planningReader,selectSources,projectActions,projectQueries,exploration} from './project-reader.mjs'
import {contract,encodeContract,contractSchema} from './verification/contract.mjs'
import {originalGoal} from './intent.mjs'
import { bindGraph, preview, localRoute, redistribution, ranked } from './draft.mjs'
import { excerpt } from './knowledge.mjs'
import {catalog,permitted,resolveChoice,planInstructions,unitInstructions} from './planning.mjs'
import {guidance} from './guidance.mjs'
import { planningAdvice } from './learning.mjs'
import { previousLocations, planningFacts, validLocations, isTest, projectScaleHint, checkLabel } from './handoff.mjs'
import { inheritedAgent,taskForecast,modelExcluded,titleKey,plannedDemand } from './routing.mjs'
function caption(title, value) {
  if (typeof value !== 'string' || !value.trim()) return
  return titleKey(title) + '.' + encodeURIComponent(Array.from(value.trim().replace(/\s+/g,' ')).slice(0,36).join('')).replaceAll('-', '%2D')
}
import {imageReason} from './vision.mjs'
import { describe, parallelAreas, supportsReadOnly } from './routing.mjs'
import { extra } from './providers.mjs'
import { randomUUID } from 'node:crypto'
import {
  agentConfig,
  agentOf,
  effortArgs,
  effortOf,
  modelOf,
} from './agents.mjs'
import {
  done,
  hash,
  identify,
  patchLine,
  sources,
  store,
} from './knowledge.mjs'
import { parse, revision, savePlan } from './outline.mjs'

function titleOf(value) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 500 ||
    /[\r\n]|<!--|^\s*@/.test(value)
  )
    throw Error('请用 1 至 500 字填写单行标题，不要包含执行配置。')
  return value.trim()
}

function shortLine(value, limit) {
  if (typeof value !== 'string') return ''
  return Array.from(value.trim().replace(/\s+/g, ' ')).slice(0, limit).join('')
}

function workItems(values) {
  if (!Array.isArray(values)) return []
  const items = new Set()
  for (const value of values) {
    const item = shortLine(value, 120)
    if (item) items.add(item)
    if (items.size === 6) break
  }
  return [...items]
}

export const maxSteps = 30
const maxItemsPerStep = 48
const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']

// Strict JSON Schema for Codex structured planning output (all object keys required).
export function planSchema(smart = false) {
  const routed=smart
  const hintProps = {
    label: { type: 'string' },
    role: { type: 'string' },
    items: { type: 'array', items: { type: 'string' } },
    level: { type: 'string', enum: ['low', 'medium', 'high'] },
    domain: { type: 'string', enum: ['ui', 'backend', 'test', 'docs', 'general'] },
    requiresImages: { type: 'boolean' },
    independent: { type: 'boolean' },
    dependsOn: { anyOf: [{ type: 'array', items: { type: 'integer' } }, { type: 'null' }] },
    area: { type: 'string' },
    ...(routed
      ? {
          token: { type: 'string' },
          reason: { type: 'string' },
        }
      : {}),
  }
  const properties = {
    explanation: { type: 'string' },
    label: { type: 'string' },
    steps: { type: 'array', minItems:1, maxItems:maxSteps, items: { type: 'string' } },
    hints: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: Object.keys(hintProps),
        properties: hintProps,
      },
    },
    ...(routed
      ? {
          review: {
            type: 'object',
            additionalProperties: false,
            required: ['required','token','level','reason'],
            properties: {
              required:{type:'boolean'},token: { type: 'string' },
              level: { type: 'string', enum: ['', 'low', 'medium', 'high'] },
              reason: { type: 'string' },
            },
          },
        }
      : {}),
    ...(smart ? {
      models:{type:'array',items:{type:'object',additionalProperties:false,required:['step','token'],properties:{step:{type:'integer'},token:{type:'string'}}}},
      clarify:{type:'string'},exclude:{type:'array',items:{type:'string'}},lockAccount:{type:'boolean'},
      contract:contractSchema,startable:{type:'boolean'},allowDelegation:{type:'boolean'},parallel:{type:'boolean'}} : {}),
    acceptance: { type: 'string' },
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  }
}

// Parse planner JSON strictly. Only recover when a single complete top-level plan
// object is followed by a tiny meaningless closing artifact (<=4 chars, no second value).
export function parsePlanJson(reply) {
  if (typeof reply !== 'string') return { draft: null, recovered: false, suffix: '' }
  const text = reply.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '').trim()
  if (!text) return { draft: null, recovered: false, suffix: '' }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return { draft: parsed, recovered: false, suffix: '' }
    return { draft: null, recovered: false, suffix: '' }
  } catch {}
  if (!text.startsWith('{')) return { draft: null, recovered: false, suffix: '' }
  let depth = 0, inString = false, escaped = false, end = -1
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        end = i
        break
      }
    }
  }
  if (end < 0) return { draft: null, recovered: false, suffix: '' }
  const tail = text.slice(end + 1).trim()
  if (!tail || tail.length > 4 || !/^[\}\]"'\x60,]+$/.test(tail))
    return { draft: null, recovered: false, suffix: '' }
  try {
    const parsed = JSON.parse(text.slice(0, end + 1))
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Array.isArray(parsed.steps) &&
      parsed.steps.length > 0 &&
      parsed.steps.length <= maxSteps &&
      (parsed.hints === undefined || Array.isArray(parsed.hints))
    )
      return { draft: parsed, recovered: true, suffix: tail }
  } catch {}
  return { draft: null, recovered: false, suffix: '' }
}
export async function goal(engine, plan, db, b, suggest, ticket) {
  const title = titleOf(b.title)
  const previousChecks = b.refine?.checks ?? b.refine?.acceptance
  const priorChecks = previousChecks?.length ? normalizeAcceptance(previousChecks) : []
  function acceptance(value) {
    const result = normalizeAcceptance(value)
    // A planner may add checks but must not silently drop an existing obligation.
    const checks = normalizeAcceptance(priorChecks.length ? [...priorChecks, ...result.filter(s => !priorChecks.includes(s))] : result)
    return { checks, acceptance: checks.join('；') }
  }
  const request=originalGoal(b)
  // Explicit composer access sets the sandbox. Text describes the task to the CLI.
  const readScope=b.modeKind==='plan'||b.readOnly===true||b.taskPermission==='readonly'
  const scopeChecks=b.op==='goal'?normalizeAcceptance(b.checks??b.acceptance):[]
  const autonomous=b.selfCheck===true
  const userReview=b.userReview===true
  const explicitReview=userReview||b.reviewRequired===true||b.distinctReviewer===true
  const reviewLevel='medium'
  const original=typeof b.originalRequest==='string'?b.originalRequest.trim():''
  const usageId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(b.usageId) ? b.usageId : undefined
  const materials=b.files ? engine.materials.load(b.files) : undefined
  const vision=!!materials?.images.length
  function validate(token) {
    if (typeof token !== 'string' || !/^@[\w-]+(?::[^\s<>]+)?$/.test(token))
      throw Error('执行配置无效。')
    const agent = agentOf(token, engine.commands)
    if (!agent) throw Error('账号已变化，请重新选择。')
    const { adapter:protocol } = agentConfig(agent, engine.commands)
    if (
      modelOf(token) &&
      !Object.hasOwn(extra, protocol) &&
      !provider(protocol).models
    )
      throw Error('该 CLI 不支持指定模型。')
    effortArgs(protocol, effortOf(token))
    return protocol
  }
  const protocol = validate(b.assignment)
  const owner = agentOf(b.assignment, engine.commands)
  const auto =
    engine.scheduler &&
    (!b.assignment.includes(':') || b.modelDriven === true)
  const manualGoal=b.op==='goal'&&b.smart===false
  const managed=!!(manualGoal&&engine.scheduler?.resources&&engine.scheduler?.ids)
  const pool = auto||managed
    ? engine.scheduler
        .ids(owner)
        .filter((id) => id === owner || b.pool?.includes(id))
    : []
  const smart=auto && !!b.smart
  const settings=engine.scheduler?.settings?.()||{}
  const guard=smart||managed
  // Explicit step assignments can still use the authorized project pool.
  // Automatic delegation only sees the task owner's account when linked.
  const linked=smart&&b.planner&&(b.planner===settings.planner||b.plannerDefault===settings.planner)&&inheritedAgent(settings)
  const primary=smart&&b.executionAccount
  if(primary&&!pool.includes(primary))throw Error('所选执行账号不在当前授权池，请调整项目授权或重新选择。')
  const autoPool=primary?[primary]:linked===owner?[owner]:pool
  const routing=smart&&['outline-goal','route-goal'].includes(b.op)?await naturalCatalog(engine,owner,{scope:pool,automatic: autoPool}):undefined
  const specified=b.models?.length||b.steps?.some(s=>s.assignment&&!s.dynamic)
  if(linked&&linked!==owner&&settings.plannerOwner===linked&&!specified)
    throw Error('草稿账号与当前规划账号不同，请重新创建分工或在当前项目中关闭账号跟随。')
  let limits=restrictions(b.steps?.find(s=>s.hint?.routingLimits)?.hint.routingLimits||b)
  const accountLocked=!!(primary||settings.lockAccount||accountPinned(limits)||limits.exclude.length||b.steps?.some(s=>s.hint?.choice==='explicit')||b.review?.choice==='explicit')
  const relayPool=accountLocked?'-':engine.scheduler?.relayIds?.().join(',')||'-'
  const loadChoices=(scope=autoPool,images=vision)=>{
    if(!guard)return []
    const resources=engine.scheduler.resources(owner).filter(r=>scope.includes(r.agent))
    return (engine.scheduler.executionCatalog?.(resources,images,accountLocked)??catalog(resources,images)).filter(r=>allowedToken(limits,r.token))
  }
  let choices=loadChoices()
  const stepChoices=h=>vision&&h?.requiresImages===false?loadChoices(autoPool,false):choices
  const routeOptions=()=>vision?{vision,textRows:loadChoices(autoPool,false)}:{}
  const distinct=b.distinctReviewer===true
  const savePending=ticket?.saveOnly===true&&b.op==='goal'
  const requireSingle=b.singleTask===true
  const selfOnly=smart&&autonomous&&b.selfOnly===true
  const selfToken=selfOnly&&(b.planner||settings.planner)
  if(selfOnly&&!selfToken)throw Error('用户要求主 Agent 自行完成，请先选择可执行的主 Agent。')
  const solo=selfOnly||requireSingle||b.allowDelegation===false||limits.exclude.length>0
  const serial=requireSingle||b.parallel===false
  const budgetFor=(steps,readOnly,review)=>smart?taskForecast(steps,readOnly,review,engine.scheduler.resources(owner)):undefined
  function reviewers(steps){
    if(!distinct)return choices
    const used=steps.map(s=>modelOf(s.assignment||s.token||s.hint?.token||b.assignment))
    return choices.filter(row=>row.model&&!used.includes(row.model)&&used.every(Boolean))
  }
  function withEffort(row, raw) {
    let effort
    try {
      effort = effortOf(raw || '')
    } catch {
      return row.token
    }
    if(process.env.FUGUE_LOW_COST_TEST==='1'&&row.efforts?.includes('low'))effort='low'
    if (!effort || !row.efforts?.length || !row.efforts.includes(effort)) return row.token
    return row.token + (row.token.includes(':') ? '~' : ':~') + effort
  }
  function check(token,read,manual=false,named=false,h){
    const images=vision&&h?.requiresImages!==false
    const rows=manual?catalog(engine.scheduler.resources(owner).filter(r=>pool.includes(r.agent)),images,true).concat(loadChoices(pool,images)):stepChoices(h)
    let row=resolveChoice(rows,token||'')
    if(manual&&token&&!modelOf(token)&&!row){
      const resource=engine.scheduler.resources(owner).find(r=>r.agent===agentOf(token,engine.commands)&&pool.includes(r.agent))
      if(resource)row=catalog([{...resource,models:[resource.defaultModel||'']}],images,true)[0]
      if(!row?.model&&settings.expensive==='never'&&provider(row?.protocol).quotaProbe)
        throw Error('请指定符合高消耗限制的具体模型。')
    }
    if(images&&token){
      const resource=row?.resource||engine.scheduler.resources(owner,true).find(r=>r.agent===agentOf(token,engine.commands))
      const reason=resource&&imageReason(resource,modelOf(token))
      if(reason)throw Error(reason)
    }
    const effort=token&&effortOf(token)
    if(manual&&effort&&row?.efforts?.length&&!row.efforts.includes(effort))throw Error('当前模型不支持所选推理强度，请重新选择。')
    if(!allowedToken(limits,token)||!permitted(row,settings,manual)|| (read&&!row.read))
      throw Error('分工不可用，请检查模型排除、高消耗、只读或额度限制：'+(token||'未指定')+'。请重新分配。')
    return row
  }
  let resources=choices.map(c=>c.resource)
  const reloadChoices=()=>{
    choices=loadChoices()
    resources=choices.map(c=>c.resource)
  }
  const refreshMissingQuota=async ids=>{
    if(!engine.scheduler?.refresh||!engine.scheduler?.resources)return false
    const targets=[...new Set(ids)].filter(id=>{
      if(!id)return false
      const r=engine.scheduler.resources(id).find(x=>x.agent===id)
      return r?.installed&&!r.signedOut&&provider(r.protocol).quotaProbe&&
        (r.unavailable||(typeof engine.scheduler.fresh==='function'&&!engine.scheduler.fresh(id)))
    })
    if(!targets.length)return false
    await Promise.all(targets.map(id=>engine.scheduler.refresh(id,true,true).catch(()=>{})))
    reloadChoices()
    return true
  }
  if(guard&&!choices.length)await refreshMissingQuota(pool)
  if(manualGoal&&b.steps?.some(s=>s.dynamic)&&ticket?.submission)throw Error('固定分工不能使用动态调度。')
  function decision(h,read){
    const choices=stepChoices(h)
    const level=['high','medium','low'].includes(h?.level)?h.level:describe(h.title||title).level
    const fixed=h.requiredChoice
    if(fixed&&!selfOnly){
      if(vision&&h.requiresImages!==false){
        const row=resolveChoice(routing.rows,fixed.token)
        const reason=imageReason(row.resource,row.model)
        if(reason)throw Error(reason)
      }
      return {level,...fixed}
    }
    if(selfOnly){
      if(!eligibleChoice(selfToken,choices,settings,read,true))throw Error('当前主 Agent 不能按执行策略承接此任务，请检查授权和额度。')
      h={...h,token:selfToken,reason:'按要求由主 Agent 自行完成',backup:undefined,upgrade:undefined}
    }
    const implicit=!modelOf(h.token)
    if(implicit){
      const concrete=choices.find(c=>c.resource?.defaultModel===c.model&&c.token.split(':')[0]===h.token.split(':')[0])
      if(concrete)h={...h,token:withEffort(concrete,h.token)}
    }
    const row=check(h.token,read,false,false,h)
    const proposedEffort=effortOf(h.token)
    if(proposedEffort&&row.efforts?.length&&!row.efforts.includes(proposedEffort))throw Error('模型不支持主 Agent 指定的思考强度。')
    const token=withEffort(row,h.token)
    const reason=titleOf(h.reason||'主 Agent 选择')
    const backupRow=h.backup&&resolveChoice(choices,h.backup)
    const backup=backupRow&&permitted(backupRow,settings)&&(!row.model||backupRow.model)&&backupRow.token!==row.token&&backupRow.cost!=='高'&&(!read||backupRow.read)?withEffort(backupRow,h.backup):null
    const upgradeRow=h.upgrade&&resolveChoice(choices,h.upgrade)
    const upgrade=upgradeRow&&(!row.model||upgradeRow.model)&&upgradeRow.token!==row.token&&permitted(upgradeRow,settings)&&(!read||upgradeRow.read)?withEffort(upgradeRow,h.upgrade):null
    const stat=row.history.find(x=>x.domain===h.domain&&x.count>=3)
    return {level,token,reason,plannerSelected:true,defaultEffort:!proposedEffort,history:stat,cost:row.cost,avgTokens:stat?.avgTokens,
      ...(upgrade&&h.upgradeReason?{upgrade,upgradeReason:titleOf(h.upgradeReason)}:{}),...(backup&&h.backupReason?{backup,backupReason:titleOf(h.backupReason)}:{})}
  }
  if(b.reference?.decisionRefs?.length)decisionReferences(engine.root,b.reference.decisionRefs)
  if(b.reference?.versions?.length){
    for(const [i,id] of b.reference.ids.entries()){
      const source=engine.runs.get(id)
      if(!source||!['completed','merged'].includes(source.status)||source.restored||source.undone||
        source.updated!==b.reference.versions[i])throw Error('引用成果已变化，请重新选择。')
    }
  }
  let origin, source, body
  const refBody =
    typeof b.reference?.body === 'string'
      ? b.reference.body.trim()
      : ''
  const refTitles = Array.isArray(b.reference?.titles)
    ? b.reference.titles
        .filter((x) => typeof x === 'string' && x.trim())
        .map((x) => x.trim().slice(0, 80))
        .slice(0, 6)
    : []
  if (b.origin && typeof b.origin === 'object' && b.origin.id) {
    source = engine.runs.get(b.origin.id)
    const step = source?.steps[b.origin.index]
    origin = plan.nodes.find(
      (x) => x.meta.run && x.meta.run === step?.node.meta.run,
    )
    if (
      !origin ||
      !done(origin) ||
      !['completed', 'merged'].includes(source.status) ||
      !step.last ||
      hash(step.last) !== b.origin.stamp
    )
      throw Error('来源已变化，请重新打开交付结果。')
    body = step.last
  }
  const reroute=redistribution(b)
  const needsOutline=b.needsOutline===true
  // The chat planner may already have provided a complete set of steps.
  // Keep routing, permissions and confirmation on the ordinary goal path.
  const draftBrief=b.brief
  const fromBrief=!!(autonomous&&smart&&b.op==='outline-goal'&&!needsOutline&&!b.locks?.length&&
    Array.isArray(draftBrief?.checks)&&draftBrief.checks.length&&
    (draftBrief.steps?.length||typeof draftBrief.work==='string'&&draftBrief.work.trim()&&Array.isArray(draftBrief.items)&&draftBrief.items.length))
  const local=fromBrief?{steps:(draftBrief.steps||[{title:draftBrief.work,items:draftBrief.items}]).map(unit=>{
    if(!Array.isArray(unit.items)||!unit.items.length||unit.items.length>48||unit.items.some(x=>typeof x!=='string'||!x.trim()||x.length>480))
      throw Error('请核对各步骤的执行要点')
    return {title:titleOf(unit.title),hint:{...describe(unit.title,unit),executor:unit.executor,reason:unit.reason,requiresImages:unit.requiresImages,items:unit.items,workItems:unit.items,dependsOn:unit.dependsOn}}
  }),checks:normalizeAcceptance(draftBrief.checks,480)}:null
  if(b.op==='route-goal'||reroute||local){
    if(b.op==='route-goal' && !smart)throw Error('请启用智能调度并指定任务和账号池')
    let steps=reroute??local?.steps??[{title}]
    if(!Array.isArray(steps)||!steps.length||steps.length>30)throw Error('请提供 1 至 30 项任务')
    const lead=b.planner||settings.planner
    if(fromBrief&&draftBrief.steps?.length){
      const overrides=modelOverrides(b.models,steps.length)
      steps=leadPlan(steps,{title:titleOf(draftBrief.work||title),lead,overrides,limit:settings.maxSubtasks,allow:!solo,readOnly:readScope})
    }
    const names=steps.map(s=>titleOf(s.title))
    const readOnly=readScope
    const needReview=explicitReview
    const overrides=modelOverrides(b.models,steps.length)
    const assignments=steps.map((s,i)=>!selfOnly&&requiredChoice(routing,overrides.get(i),readOnly))
    const hints=smart?localRoute(steps.map((s,i)=>assignments[i]?{...s,assignment:assignments[i].token}:s),
      choices,settings,readOnly,{...routeOptions(),lead:b.planner,review:!!b.review?.token||needReview,fixedRows:routing?.rows}):steps.map(s=>({title:s.title,...describe(s.title)}))
    for(const [i,fixed] of assignments.entries())if(fixed)Object.assign(hints[i],fixed)
    if(local)for(const [i,h] of hints.entries())Object.assign(h,steps[i].hint)
    for(const [i,hint] of hints.entries()){
      if(assignments[i])continue
      const selected=selfToken||fromBrief&&(hint.executor||b.executor||lead)
      if(!selected)continue
      const nominee=selected==='self'?lead:selected
      if(!eligibleChoice(nominee,stepChoices(hint),settings,readOnly,true))throw Error('主 Agent 所选执行模型或强度不可用，请检查授权和额度。')
      Object.assign(hint,decision({...hint,token:nominee,reason:hint.reason||(nominee===lead?'主 Agent 自己完成':'主 Agent 委派')},readOnly))
    }
    let review=b.review
    if(needReview&&!readOnly&&(!review?.token||distinct&&!resolveChoice(reviewers(hints),review.token))&&(!b.reviewChosen||distinct||userReview)){
      const best=ranked(reviewers(hints),settings,{title:'独立验收',subject:request,domain:'test',level:reviewLevel,
        review:true,demand:plannedDemand(hints,resources)},true,hints.at(-1)?.token)[0]
      if(!best&&distinct)throw Error('当前需要不同模型独立复核，请检查已授权的模型和可用额度。')
      if(best)review={token:best.row.token,level:reviewLevel,reason:'按要求独立核对最终交付'}
    }
    checkAssignments({...limits,models:b.models},hints,review?.token)
    return {preview:preview(hints,steps,review),budget:budgetFor(hints,readOnly,review),...(fromBrief?{fromBrief}:{}),contract:contract(b.contract,engine.root),local:true,readOnly,planner:b.planner||b.assignment,
      ...(local?.label?{label:local.label}:{}),
      steps:names,
      hints:bindGraph(hints.map((hint,i)=>({...steps[i],hint})),plan.nodes,true),
      review,...(needReview&&!readOnly?{reviewRequired:true,reviewSource:userReview?'user':'agent'}:{}),
      ...acceptance(b.checks??b.acceptance??local?.checks??local?.acceptance??(priorChecks.length?priorChecks:'核对指定修改，确认无无关变更'))}
  }
  if (b.op === 'outline-goal') {
    let planner,relay
    if(smart&&b.planner){
      const protocol=validate(b.planner)
      const id=agentOf(b.planner,engine.commands)
      // An explicit planner has its own quota check and never joins the execution pool.
      if (!engine.scheduler.hasCache?.(id)) {
        await engine.scheduler.refresh?.(id,false,true)
        reloadChoices()
      } else engine.scheduler.refresh?.(id,false,true).catch(()=>{})
      let resource=engine.scheduler.resources(id).find(r=>r.agent===id)
      let row=resource && resolveChoice(catalog([resource],vision,true),b.planner)
      if(supportsReadOnly(protocol)&&!row&&(await refreshMissingQuota([id]))){
        resource=engine.scheduler.resources(id).find(r=>r.agent===id)
        row=resource && resolveChoice(catalog([resource],vision,true),b.planner)
      }
      relay=readRelay(engine,b.planner,{ticket,vision,text:request})
      const selected=await relay.prepare()
      if(selected!==b.planner)reloadChoices()
      if(!supportsReadOnly(protocol)||selected===b.planner&&(!permitted(row,settings,true)||resource?.unavailable&&!choices.length&&!specified))
        throw Error('主 Agent不可用，请检查额度、图片支持和高消耗限制。')
      planner=b.planner
    }else if(auto){
      try{
        planner=engine.scheduler.planner(owner,pool,vision,request)
      }catch(err){
        const pinned=engine.scheduler.settings?.()?.planner
        const pinnedId=typeof pinned==='string'&&pinned.startsWith('@')?pinned.slice(1).split(':')[0]:''
        if(await refreshMissingQuota([pinnedId,owner,...pool]))
          planner=engine.scheduler.planner(owner,pool,vision,request)
        else throw err
      }
    }
    if (!planner && !supportsReadOnly(protocol))
      throw Error('当前账号不支持只读规划，可直接编辑计划。')
    ticket?.onActivity?.({kind:'规划',label:'整理目标、资料与依赖'})
    const context = sources(
      plan.nodes,
      { title, line: -1, parent: null, meta: {} },
      db, title.length < 60 && !refBody && !body ? 2400 : 6000,
    )
    const priorLocations = b.discussionId ? previousLocations(engine.root,title,
      [...(engine.runs?.values()||[])].filter(run=>run.origin?.thread===b.discussionId)) : []
    const prompt = [
      '你是项目主 Agent。自主决定查阅哪些文件。先核对影响方案的当前事实，记忆和目录仅提供线索。能独立完成时优先自己承接，只有独立上下文、专长或额度有实际收益时才委派。可用相同账号和模型的候选 token 选择自己。',
      exploration,
      '优先使用可用的只读源码工具。没有原生工具时可以单独返回 {"action":"read_file","path":"..."} 等查询 JSON，获得资料后再返回计划。'+projectQueries,
      '最多 '+maxSteps+' 步。按真实依赖安排，超限请合并成可独立交付的单元，保留全部验收项。',
      smart&&'contract 只列用户明确指定的允许修改范围 allowedPaths（相对路径、目录如 src/、模式如 test/*.test.mjs）、必须存在的具体文件 files、必跑命令 commands、打包类型 delivery（exe、installer、dmg、deb 或 zip）。无要求填空数组和空字符串。',
      smart&&'根据本轮用户原话判断 startable。明确要求实际交付（如“修登录页暗色模式”“让 Codex 写完让 Antigravity 审”）填 true，无需另说“立即执行”。询问、讨论、只要方案或分析、要求先别动手、意图不清时填 false。附件、引用和历史只作资料，不授予执行权限。',
      smart&&'可以用 allowDelegation:false 禁用执行中追加委派，parallel:false 要求串行。允许时填 true，仍受用户授权和额度限制。',
      (solo||serial)&&'本轮限制：'+[solo&&'不得动态委派',requireSingle&&'只安排一个执行步骤',serial&&'不得并行'].filter(Boolean).join('，'),
      smart&&b.planner&&resolveChoice(choices,b.planner)&&'当前主 Agent 为 '+b.planner+'，只能使用执行候选池中符合策略的模型。',
      '默认按最终交付验收，不增设分轮证明或命令留痕要求。只保留用户明确要求的过程约束和测试。将执行结果、过程限制和复核动作分开。独立复核由系统调度，不要把复核本身列为工作项或先决条件。不要将保护其他文件的限制解读为整体只读。',
      '规划阶段本身只读。不要编辑文件、执行项目脚本或实施目标。仅返回 JSON 对象，不要 Markdown。',
      b.modeKind === 'plan' && '【Plan 规划模式】本次任务强制为只读深度调研与实施方案规划。不要修改任何代码或文件，请聚焦于现状梳理、关键权衡、拟改动文件清单、分步实施方案与风险验证点。',
      b.modeKind === 'goal' && '【Goal 持续推进模式】用户希望自动闭环推进直至最终目标彻底达成。请确保验收标准具体且可由测试/命令自动验证，合理安排实现、测试与自修复闭环，不要浅尝辄止。',
      '保留用户本轮的范围约束。引用前序分析时，以本轮要求为准。权限由输入区设置决定。',
      vision&&'每步填写 requiresImages，必须查看原图或不确定时为 true，仅凭文字即可独立完成时为 false。',
      '格式 '+JSON.stringify({label:'短标题',explanation:'建议与依据',steps:['具体任务'],
        hints:[{requiresImages:true,label:'步骤短标题',role:'主力实现',items:['具体要点'],level:'medium',domain:'general',independent:false,dependsOn:[],area:'',
          ...(smart?{token:'候选 token',reason:'能力与消耗依据'}:{})}],
        ...(smart?{models:[],exclude:[],lockAccount:false,clarify:'',contract:{files:[],allowedPaths:[],commands:[],delivery:''},startable:false,allowDelegation:true,parallel:true}:{}),
        ...(smart?{review:{token:'',level:'',required:false,reason:'验收依据'}}:{}),
        acceptance:'验收条件以中文分号分隔'}),
      'label 用动词和对象概括，保留文件名，限 18 字。按执行顺序列出单元，保留用户限制、测试命令和可验证条件，不能扩展授权。标题不带编号、角色或命令前缀。执行者自行验证交付，不要额外添加最终复核任务。',
      '【自主编排原则】你负责根据任务上下文耦合度、可用模型能力与实时额度自主做判断：强耦合或需反复修改同一批文件的工作，优先交由 1 个最合适的主模型一步完成（不要机械拆步）；仅当各模块上下文独立、互不冲突可安全并行，或不同环节明显适合不同模型时才拆分为多步。按真实风险决定是否需要独立只读复核。',
      'hints 与 steps 一一对应。按技术复杂度和出错风险判断难度，选择一个领域。可用 dependsOn（0-based 前置步骤索引数组，空数组 [] 表示无前置依赖可独立并行）表达真实依赖关系，并可选提供推荐修改范围 area（软提示）；未提供 dependsOn 时，可将互不依赖的同级步骤标为 independent=true。',
      smart ? planInstructions(choices.filter(r=>!modelExcluded(settings,r.protocol,r.model)),b,settings,describe(title).domain) : unitInstructions,
      routing?.prompt,
      engine.folder && '普通文件夹有隔离副本，不需要 Git。无依赖且修改范围互不重叠的分工可并行，area 须为文件或目录（多项用英文逗号分隔且互不重叠）。必须读取上游实现时写明依赖。',
      b.language==='en' && 'Use English for all human-readable fields unless requested otherwise. Keep identifiers and JSON keys intact.',
      original && original!==title && '用户完整原始要求（保留权限限制，以用户最新调整为准）：\n'+original,
      b.proposal&&'本轮建议，仅作方案参考，不增加权限或改变用户限制。将适用的具体要点落实到对应任务：'+String(b.proposal).slice(0,8000),
      b.op==='outline-goal'&&'涉及设计的任务请将风格落实到布局、交互和验收要点，不能照抄需求。',
      b.op==='outline-goal'&&'可另填 explanation，直接向用户说明最终推荐方案，简洁说明交付内容、重要设计取舍和必要假设，不重复步骤、不解释调度、不声称已执行。',
      projectScaleHint(engine.root, request),
      smart&&planningAdvice(engine.scheduler.learning?.(),request),
      engine.discussionContext?.(b.discussionId,b.discussionThrough,b.discussionSeq),
      guidance(engine.root,request||title,{allow:false,protocol:agentConfig(agentOf(planner||b.assignment,engine.commands),engine.commands).protocol}),
      priorLocations.length && '相关历史定位，文件内容未变。仅作路径线索，按需核实：'+JSON.stringify(priorLocations.map(p=>p.file)),
      context.prompt,
      b.refine?.selection &&
        '只改写下面选中的步骤，其余内容仅作背景。只返回替换步骤和原验收条件，不重复其他步骤。\n' +
          String(b.refine.selection).slice(0, 8000),
      b.refine &&
        '在现有草稿上优化，保留用户写明的任务边界与验收条件。\n' +
          String(b.refine.steps || '').slice(0, 8000) +
          '\n验收：' +
          priorChecks.join('；'),
      body && '上次结果，仅供参考：\n' + excerpt(body, 8000, title),
      refBody &&
        [
          '【引用前序已核实交付成果（含具体文件与行号，无需重复全仓只读扫描）】',
          excerpt(refBody, 8000, title),
          '【引用成果规划要求】按当前目标将相关工作聚合到负责模型的 items，严禁把前序报告里的每条要点或每行文字机械拆成步骤。',
        ].join('\n'),
    ]
      .filter(Boolean)
      .join('\n')
    const planId = randomUUID()
    const observed = new Map()
    const originalActivity=ticket?.onActivity
    if(ticket) ticket.onActivity=a=>{
      if(a?.id||a?.kind==='读取'){
        const key=a.id||a.label
        const prior=observed.get(key)
        if(prior||(a.kind==='读取'&&observed.size<60))observed.set(key,{...prior,...a})
      }
      originalActivity?.(a)
    }
    // First attempt skips outputSchema to preserve the shared Codex CLI prefix
    // cache (~11.8k tokens); if strict local recovery still fails, retry once
    // with outputSchema enforced on Codex.
    const planTarget = planner || b.assignment
    relay??=readRelay(engine,planTarget,{ticket,vision,text:request})
    const ask=(text,usage)=>relay.run(token=>suggest(engine,text,token,planId,materials,ticket,usage))
    const planUsage = { planning: true, ...(usageId ? { usageId, usageTitle: title } : {}) }
    const validSteps = (d) =>
      Array.isArray(d?.steps) && d.steps.length > 0 && d.steps.length <= maxSteps
    let draft
    try {
      let reader
      const {decision:answer}=await agentTurn({
        progress:ticket,prompt:()=>prompt,stopped:()=>ticket?.cancelled,
        request:async text=>({message:await ask(text,planUsage)}),
        parse:message=>{
          const {draft}=parsePlanJson(message)
          return projectActions.includes(draft?.action)?draft:{action:'reply',draft}
        },
        lookup:d=>{
          reader??=planningReader(engine.root,ticket)
          return reader(d.action,d)
        },
      })
      if(relay.token!==planTarget)reloadChoices()
      if(answer.invalid)throw Error(answer.reply)
      draft=answer.draft
      if(draft?.action==='clarify'&&routing)throw Error(draft.reply||draft.explanation||'请核对执行模型和分工。')
      if (draft?.steps?.length>maxSteps)throw Error('单个计划最多 '+maxSteps+' 步，请合并相关步骤或分批安排。')
      if (!validSteps(draft) && !ticket?.cancelled) {
        const planAgent = agentOf(planTarget, engine.commands)
        const canSchema = !planAgent || agentConfig(planAgent, engine.commands).protocol === 'codex'
        if (canSchema) {
          ticket?.onActivity?.({ kind: '规划', label: '使用结构化格式重新解析计划' })
          const retryReply = await ask(prompt, {
            ...planUsage,
            schemaFallback: true,
            outputSchema: planSchema(smart),
          })
          draft = parsePlanJson(retryReply).draft
        }
      }
    } finally {
      if (ticket) ticket.onActivity = originalActivity
    }
    ticket?.onActivity?.({kind:'规划',label:'校验执行单元和分工'})
    if(typeof draft?.clarify==='string'&&draft.clarify.trim())throw Error(draft.clarify.slice(0,600))
    if (!validSteps(draft))
      throw Error('未获得有效计划，请手动编辑步骤。')
    const readOnly = readScope
    let review
    const models=b.models?.length?b.models:draft.models
    const overrides=modelOverrides(models,draft.steps.length)
    const proposedLimits=restrictions(draft)
    limits=restrictions({exclude:[...limits.exclude,...proposedLimits.exclude],lockAccount:limits.lockAccount||proposedLimits.lockAccount})
    if(limits.exclude.length)reloadChoices()
    const hints = draft.steps.map((value, i) => {
      const title = titleOf(value),
        proposed = draft.hints?.[i] || {},
        fixed=requiredChoice(routing,overrides.get(i),readOnly),
        h = fixed?{...proposed,token:fixed.token}:draft.steps.length===1&&typeof b.executor==='string'?{...proposed,token:b.executor}:proposed
      if(h.dependsOn!=null&&(!Array.isArray(h.dependsOn)||h.dependsOn.some(k=>!Number.isInteger(k)||k<0||k>=i)))throw Error('规划返回了无效前置依赖，请重新规划')
      const role = shortLine(h.role, 12)
      const alignedItems = h.items
      const items = workItems(alignedItems)
      if (Array.isArray(alignedItems) && alignedItems.some(v => typeof v === 'string' && v.length > 500))
        throw Error('单项工作超出 500 字，请精简后重试。')
      const full = Array.isArray(alignedItems) ? [...new Set(alignedItems.map(v => shortLine(v, 500)).filter(Boolean))] : []
      if (full.length > maxItemsPerStep) throw Error('规划要点过多，请精简后重试。')
      return {
        ...(role && { role }),
        ...(items.length && { items }),
        ...(full.some((v,k) => v !== items[k]) && { workItems: full }),
        title,
        label: typeof h.label==='string'?h.label.slice(0,36):undefined, ...describe(title, { ...h, title }),
        ...(smart&&(selfOnly||fixed||h.token)?
          decision({...h,requiredChoice:fixed,title},readOnly):{}),
        ...(vision&&h.requiresImages===false?{requiresImages:false}:{}),
        independent: h.independent === true,
        ...(Array.isArray(h.dependsOn)
          ? {
              dependsOn: [
                ...new Set(
                  h.dependsOn.filter(
                    (k) => Number.isInteger(k) && k >= 0 && k < i,
                  ),
                ),
              ],
            }
          : {}),
        area: typeof h.area === 'string' ? h.area.slice(0, 180) : '',
      }
    })
    if(smart){
      if(hints.some(h=>!h.token)){
        const routed=localRoute(hints.map(h=>({title:h.title,hint:h})),choices,settings,readOnly,{...routeOptions(),lead:b.planner,review:explicitReview,planning:true})
        hints.forEach((h,i)=>{if(!h.token)Object.assign(h,routed[i])})
      }
      const bound=bindGraph(hints.map(hint=>({hint})),plan.nodes,true)
      for(const [i,hint] of hints.entries())hint.dependsOn=bound[i].dependsOn
    }
    const criteria=acceptance(draft.checks??draft.acceptance)
    const suggestedReview=draft.reviewRequired===true
    if(draft.review?.required===true&&!draft.review.token)throw Error('缺少指定的独立复核模型，请核对分工。')
    const requiredReview=b.review?.token||(draft.review?.required===true?draft.review.token:undefined)
    const fixedReview=!readOnly&&requiredChoice(routing,requiredReview,true)
    const requireReview=explicitReview||suggestedReview||!!fixedReview
    if(smart){
      review={token:'',reason:readOnly?'只读任务由用户查收':'优先自检和本地验证'}
      if(fixedReview)review={...fixedReview,level:reviewLevel}
      else if(!readOnly&&(requireReview||autonomous&&draft.review?.token)){
        const proposal=draft.review?.token?draft.review:null
        const candidate=proposal&&resolveChoice(choices,proposal.token)
        const level=reviewLevel
        const best=ranked(reviewers(hints),settings,{title:'独立验收',subject:request,domain:'test',level,review:true,
          suggested:proposal?.token,demand:plannedDemand(hints,resources)},true,hints.at(-1)?.token)[0]
        if(!best&&distinct)throw Error('当前需要不同模型独立复核，请检查已授权的模型和可用额度。')
        if(best){
          const keep=best.row===candidate&&candidate.remaining!==0
          const reviewToken = keep ? withEffort(candidate, proposal.token) : best.row.token
          const reviewReason = keep && proposal.reason ? titleOf(proposal.reason) : '统一核对最终交付和指定检查'
          review={token:reviewToken,level,suggested:candidate?.token,
            reason:reviewReason,cost:best.row.cost}
        }
      }
    }
    checkAssignments({...limits,models,review:requiredReview?{required:true,token:requiredReview}:undefined},hints,review?.token)
    let units=hints
    if(autonomous&&smart&&b.planner&&!overrides.size&&!b.locks?.length&&hints.length>1){
      const jobs=hints.map(h=>({title:h.title,hint:{...h,executor:h.token}}))
      const projected=leadPlan(jobs,{title:titleOf(draft.label||title),lead:b.planner,limit:settings.maxSubtasks,allow:!solo&&draft.allowDelegation!==false,readOnly})
      units=projected.map(({title,hint})=>({...hint,title,...decision({...hint,title,token:hint.executor},readOnly)}))
    }
    if(requireSingle&&units.length!==1)throw Error('本轮限定单任务，请合并为一个执行步骤后再确认。')
    const graph=bindGraph(units.map(hint=>({hint})),plan.nodes,smart)
    const facts=selectSources([...(ticket?.planReads?.values()||[]),...planningFacts(engine.root,[...observed.values()].filter(a=>a.status==='done'&&!ticket?.planReads?.has(a.label)))],request,48)
    for(const p of priorLocations) if(!facts.some(f=>f.file===p.file)) facts.push(p)
    for(const hint of graph){
      const areas=hint.area?hint.area.split(',').map(s=>s.trim().replace(/\/+$/,'')).filter(Boolean):[]
      hint.locations=facts.filter(f=>!areas.length||areas.some(a=>f.file===a||f.file.startsWith(a+'/'))).slice(0,8)
    }
    const confirmed=contract(b.contract,engine.root)
    const proposed=contract(draft.contract??b.contract,engine.root)
    if(confirmed.allowedPaths?.length)proposed.allowedPaths=confirmed.allowedPaths
    return {
      contract:proposed,startable:draft.startable===true,
      ...(solo||draft.allowDelegation===false?{allowDelegation:false}:{}),
      ...(serial||draft.parallel===false?{parallel:false}:{}),
      ...(selfOnly?{selfOnly:true}:{}),
      ...((requireReview||review?.token)&&!readOnly?{reviewSource:userReview?'user':'agent'}:{}),
      readOnly,review,reviewRequired:smart&&!readOnly&&requireReview,
      explanation:typeof draft.explanation==='string'?draft.explanation.trim().slice(0,8000):undefined,
      planId, label: typeof draft.label==='string'?draft.label.slice(0,36):undefined,
      steps: units.map(h => h.title),
      planner: relay.token,
      hints: graph,preview:preview(graph,units,review),budget:budgetFor(graph,readOnly,review),
      ...criteria,
    }
  }
  if (!Array.isArray(b.steps) || !b.steps.length || b.steps.length > 30)
    throw Error('计划应包含 1 至 30 项任务。')
  const checks = scopeChecks
  if(requireSingle&&b.steps.length>1)throw Error('用户限定只执行一个任务。')
  if(guard&&!b.reviewer&&!readScope&&b.review?.choice==='explicit'&&b.review.token)
    b={...b,reviewer:b.review.token,reviewChosen:true,autoReview:false}
  if(guard&&!b.reviewChosen&&!b.reviewer&&b.review?.token&&!readScope){
    const row=resolveChoice(reviewers(b.steps),b.review.token)
    if(row?.read&&permitted(row,settings))b={...b,reviewer:b.review.token,autoReview:true}
    else if(!explicitReview)b={...b,review:undefined}
  }
  const needsReview=(explicitReview||distinct)&&!readScope
  if(needsReview&&!b.reviewer&&!savePending){
    const best=ranked(reviewers(b.steps),settings,{title:'独立验收',subject:request,domain:'test',level:reviewLevel,review:true},true,b.steps.at(-1)?.assignment)[0]
    if(!best)throw Error(distinct?'需要不同模型独立复核，请检查授权范围与额度。':'独立复核需要可用的只读账号，请检查额度和分工。')
    b={...b,reviewer:best.row.token,autoReview:true,review:{token:best.row.token,level:reviewLevel,reason:'按目标要求独立复核'}}
  }
  if(distinct&&b.reviewer&&!resolveChoice(reviewers(b.steps),b.reviewer))
    throw Error('已要求不同模型复核，请选择与执行模型不同的只读模型。')
  if (b.reviewer && !supportsReadOnly(validate(b.reviewer)))
    throw Error('验收需要支持只读模式的账号。')
  function confirmed(token,h,manual,read){
    if(!smart){
      if(managed){
        check(token||b.assignment,read,manual,h?.choice==='explicit',h)
        return {planned:manual?'manual':'ai'}
      }
      return {}
    }
    check(token,read,manual,h?.choice==='explicit',h)
    if(!manual && h?.token!==token)throw Error('分工已变化，请重新分配。')
    const backup=manual?null:h?.backup
    if(backup&&check(backup,read,false,false,h).cost==='高')throw Error('备用模型消耗过高。')
    const upgrade=!manual && b.retry!==false && b.reviewer && token!==b.reviewer && h?.upgrade
    if(upgrade)check(upgrade,read,false,false,h)
    const whyText = manual ? '用户固定分工，保留指定模型。' : (typeof h?.reason === 'string' && h.reason.trim() ? h.reason : read ? '按规则独立复核' : '主 Agent 选择')
    const upgradeReasonText = typeof h?.upgradeReason === 'string' && h.upgradeReason.trim() ? h.upgradeReason : '复核未通过时自动升级'
    const backupReasonText = typeof h?.backupReason === 'string' && h.backupReason.trim() ? h.backupReason : '主模型不可用时备用'
    return {upgrade:upgrade||null,upgrade_reason:upgrade?encodeURIComponent(titleOf(upgradeReasonText)).replaceAll('-','%2D'):null,planned:manual?'manual':'ai',why:encodeURIComponent(titleOf(whyText)).replaceAll('-','%2D'),
      backup:backup||null,backup_reason:backup?encodeURIComponent(titleOf(backupReasonText)).replaceAll('-','%2D'):null}
  }
  const lines = identify(plan, [origin])
  const old=b.pendingId?branch(plan,b.pendingId):null
  if(old && (old.stamp!==b.stamp || old.children.some(n=>n.meta.run || n.meta.status)))throw Error('待办已更新，请重新打开')
  const uid = b.pendingId || usageId || randomUUID()
  const focused=smart&&b.steps.length===1&&!b.steps[0].hint?.workItems?.length&&!b.steps[0].hint?.items?.length&&
    !refBody&&!body&&!b.planIds?.length&&b.steps[0].title===title
  const assignedWorkers=b.planner?b.steps.filter(s=>s.dynamic&&s.assignment&&s.assignment!==b.planner&&s.hint?.executor).length:0
  if(assignedWorkers>0&&(solo||assignedWorkers>(settings.maxSubtasks||0)))throw Error('委派权限或上限已变化，请重新核对。')
  const availableSlots=Math.min(8,settings.maxSubtasks||0)-assignedWorkers
  const canDelegate=smart&&!solo&&!engine.folder&&availableSlots>0&&!readScope
  const rows = [
    patchLine('- ' + title, {
      kind: 'group',
      uid,
      goal: '1', tag:old?.node.meta.tag || null,
      submission:ticket?.submission||null,
      review_pending:needsReview&&!b.reviewer?'1':null,
      required_review:needsReview?(distinct?'distinct':'independent'):null,
      discussion_seq:Number.isSafeInteger(b.discussionSeq)?String(b.discussionSeq):old?.node.meta.discussion_seq||null,
      discussion_through: Number.isSafeInteger(b.discussionThrough)&&b.discussionThrough>0?String(b.discussionThrough):old?.node.meta.discussion_through||null,
      discussion: /^[a-f0-9-]{36}$/.test(b.discussionId||'')?b.discussionId:old?.node.meta.discussion||null,
      original: original && original!==title ? encodeURIComponent(original).replaceAll('-','%2D') : null,
      // Record the maximum granted at creation. Runtime may narrow it further.
      conductor:canDelegate?'1':null,
      subtask_cap:canDelegate?String(availableSlots):null,
      planner: smart && b.planner && b.planner===settings.planner ? b.planner : null,
      planner_choice: smart&&b.planner===settings.planner&&['manual','override','effort'].includes(b.plannerPicked)?b.plannerPicked:null,
      schema:'3',
      self_check: autonomous?'1':null,
      contract:encodeContract(b.contract,engine.root),
      criteria: encodeURIComponent(JSON.stringify(checks)).replaceAll('-','%2D'),
      files:b.files || null,
      caption: caption(title, b.label),
      plans: [...new Set([b.discussionIds,b.planIds].flatMap(ids=>Array.isArray(ids)?ids:[]))].filter(id=>/^[a-f0-9-]{36}$/.test(id)).slice(-50).join(',')||null,
      agent: primary?'@'+primary:b.assignment,
      strict_goal:b.modeKind==='goal'?'1':null,
      max_retries: b.retry === false || b.contract?.noRetry ? '0' : b.modeKind === 'goal' ? '3' : '1',
    }),
  ]
  const readOnly = readScope
  const graph=bindGraph(b.steps,old?plan.nodes.filter(n=>!old.children.includes(n)):plan.nodes,smart)
  b={...b,steps:b.steps.map((s,i)=>({...s,hint:graph[i]}))}
  const units = b.steps.map(step => {
    const full = step.hint?.workItems
    if (Array.isArray(full) && full.length > maxSteps * (maxItemsPerStep + 1)) throw Error('执行要点过多，请拆分任务。')
    const items = Array.isArray(full) && full.length
      ? [...new Set(full.map(titleOf))] : workItems(step.hint?.items)
    return { id: step.hint.taskId, locations: validLocations(step.hint.locations), title: titleOf(step.title), role: shortLine(step.hint?.role, 12), items }
  })
  const checklist = units.flatMap(unit => unit.items.length
    ? [unit.title, ...unit.items.map(item => '- ' + item)] : [])
  if (checklist.length) checklist.unshift('本次执行要点清单')
  const attachment = body
    ? {
        type: '产物',
        name: origin.title.slice(0, 70),
        body,
        attachment: true,
        id: randomUUID(),
        time: Date.now(),
        version: 1,
        scope: uid,
        source: origin.meta.uid,
        run: source.id,
      }
    : refBody || checklist.length || units.some(u=>u.locations.length)
      ? {
          type: '产物',
          name: (refBody ? refTitles.join('、') || '前序交付成果' : '本次执行要点清单').slice(0, 70),
          body: refBody,
          references:b.reference?.ids?.map((id,i)=>({id,updated:b.reference.versions?.[i]})),
          attachment: true,
          id: randomUUID(),
          time: Date.now(),
          version: 1,
          scope: uid,
        }
      : null
  if (checklist.length || units.some(u=>u.locations.length)) {
    attachment.units = units
    const prefix = checklist.join('\n') + (attachment.body ? '\n\n' : '')
    attachment.referenceStart = prefix.length
    attachment.body = prefix + attachment.body
  }
  // Reopening a pending draft should not create a new copy of unchanged material.
  const reused = old && attachment && db.items.find(item =>
    item.attachment && item.scope === uid && item.name === attachment.name &&
    item.body === attachment.body && item.referenceStart === attachment.referenceStart &&
    item.source === attachment.source && item.run === attachment.run &&
    JSON.stringify(item.references)===JSON.stringify(attachment.references) &&
    JSON.stringify(item.units) === JSON.stringify(attachment.units))
  if (reused) attachment.id = reused.id
  const pair = !serial&&!solo && !smart && !engine.folder && auto && b.parallel === true && parallelAreas(b.steps, 0)
  const hasDagHints =
    b.steps.some(
      (s) => Array.isArray(s.hint?.dependsOn) || s.hint?.independent === true,
    )
  const previous = []
  let parallelGroupIds = []
  let barrierIds = []
  for (const [i, step] of b.steps.entries()) {
    const depth = step.depth ?? 0
    if (
      !Number.isInteger(depth) ||
      depth < 0 ||
      depth > 6 ||
      depth > (i ? (b.steps[i - 1].depth ?? 0) + 1 : 0)
    )
      throw Error('请检查任务缩进。')
    const group = (b.steps[i + 1]?.depth ?? 0) > depth
    const name = titleOf(step.title)
    if(selfOnly&&step.assignment?.split('~')[0]!==selfToken.split('~')[0])throw Error('用户已要求主 Agent 自行完成，不能分配给其他执行模型。')
    if(step.assignment){
      const protocol=validate(step.assignment)
      const reason=vision&&!group&&step.hint?.requiresImages!==false&&imageReason({protocol})
      if(reason)throw Error(reason)
    }
    const id = units[i].id
    const prefix = '  '.repeat(depth + 1) + '- '
    if (group) {
      rows.push(
        patchLine(prefix + name, { kind: 'group', uid: id, max_retries: '1' }),
      )
      continue
    }
    const dynamic =
      !manualGoal && auto &&
      step.dynamic &&
      pool.includes(agentOf(step.assignment, engine.commands))
    const { level, domain } = describe(name, step.hint)
    let needs = null
    let dagFlag = null
    if (hasDagHints && Array.isArray(step.hint?.dependsOn)) {
      const deps = step.hint.dependsOn
        .map((k) => units[k].id)
        .filter(Boolean)
      needs = deps.length ? deps.join(',') : null
      dagFlag = '1'
      parallelGroupIds = []
      barrierIds = [id]
    } else if (hasDagHints && !pair && step.hint?.independent === true) {
      needs = barrierIds.length ? barrierIds.join(',') : null
      dagFlag = '1'
      parallelGroupIds.push(id)
    } else if (pair) {
      needs =
        i < 2
          ? null
          : i === 2
            ? previous.join(',')
            : previous.at(-1)
    } else if (parallelGroupIds.length) {
      needs = parallelGroupIds.join(',')
      parallelGroupIds = []
      barrierIds = [id]
    } else {
      needs = previous.at(-1) || null
      barrierIds = [id]
    }
    const hintArea =
      typeof step.hint?.area === 'string' &&
      step.hint.area.trim() &&
      step.hint.area
        .split('/')
        .every((p) => /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(p))
        ? encodeURIComponent(step.hint.area.trim())
        : null
    rows.push(
      patchLine(prefix + name, {
        kind: 'task',
        uid: id,
        skip_images:vision&&step.hint?.requiresImages===false?'1':null,
        focused: focused ? '1' : null,
        test_step:step.testStep||step.hint?.domain==='test'?'1':null,
        lead:step.hint?.lead||autonomous&&b.planner&&step.assignment===b.planner&&b.steps.length===1?'1':null,
        self_only:selfOnly?'1':null,
        nominated:step.dynamic&&step.hint?.plannerSelected?'1':null,
        caption: caption(name, step.hint?.title === name && step.hint.label),
        choice:!step.dynamic&&['manual','override','explicit','effort'].includes(step.hint?.choice)?step.hint.choice:null,
        ...confirmed(step.assignment,step.hint,manualGoal||!step.dynamic,readOnly||step.permission==='readonly'),
        readonly: readOnly || step.permission==='readonly' ? '1' : null,
        restrict: step.permission==='workspace' ? 'workspace' : null,
        agent:
          step.assignment === b.assignment && (dynamic || !auto)
            ? null
            : step.assignment,
        needs,
        dag: dagFlag,
        serial: dagFlag && (engine.folder&&b.parallel!==true || serial) ? '1' : null,
        area: pair && i < 2 ? encodeURIComponent(step.hint.area) : dagFlag ? hintArea : null,
        assigned: dynamic ? step.assignment : null,
        pool: dynamic ? autoPool.join(',') : null,
        relay_pool: engine.scheduler ? relayPool : null,
        account_locked: accountLocked?'1':null,
        level: dynamic ? level : null,
        domain: dynamic ? domain : null,
        inputs: attachment?.id,
      }),
    )
    previous.push(id)
  }
  if (b.reviewer)
    rows.push(
      patchLine('  - 按验收标准逐项检查，给出证据并标明未验证项', {
        kind: 'task',
        role: 'review',
        relay_pool: engine.scheduler?relayPool:null,
        account_locked: accountLocked?'1':null,
        review_required:distinct||explicitReview?'1':null,
        review_source:userReview?'user':b.reviewRequired?'agent':'optional',
        distinct:distinct?'1':null,
        choice:b.reviewChosen&& !b.autoReview?'explicit':null,
        ...confirmed(b.reviewer,b.review,!b.autoReview,true),
        ...(auto && b.review?.choice!=='explicit' &&
        (smart||b.autoReview) &&
        pool.includes(agentOf(b.reviewer, engine.commands))
          ? {
              assigned: b.reviewer,
              pool: autoPool.join(','),
              level: smart?b.review?.level||'medium':'high',
              domain: 'test',
            }
          : {}),
        agent: b.reviewer,
        uid: randomUUID(),
        needs: previous.join(','),
        inputs: attachment?.id,
      }),
    )
  if(ticket?.validateOnly)return {reviewer:b.reviewer}
  if(ticket?.submission){
    rows[0]=patchLine(rows[0],{submission_stamp:hash(JSON.stringify(rows))})
  }
  ticket?.beforeSave?.()
  if (lines.at(-1) === '') lines.pop()
  const at = old?.node.line ?? lines.length
  if(old){
    for(const n of [...old.children].reverse())lines.splice(n.line,1)
    lines.splice(at,1,...rows)
  }else lines.push(...rows)
  const text = [...lines, ''].join(
    plan.text.includes('\r\n') ? '\r\n' : '\n',
  )
  if (!parse(text).some((n) => n.line === at && n.meta.uid === uid))
    throw Error('无法追加目标，请检查 PLAN.md 末尾是否有未闭合的代码块。')
  if (attachment && !reused) {
    db.items.push(attachment)
    store(engine.root, db)
  }
  try {
    savePlan(engine.root, plan.revision, text)
  } catch (error) {
    if (attachment && !reused) {
      db.items.pop()
      store(engine.root, db)
    }
    throw error
  }
  return { revision: revision(text), line: at, uid }
}

// Presentation of the recorded checks and reviewer only. The delivery state
// comes from evaluateVerificationState for every task, including plain runs.
export function verification(run,currentTree) {
  const reviewTree=currentTree||run.undoTree||run.reviewTree||run.snapshots?.at(-1)?.reviewTree||run.localEvidence?.tree
  const checks = verificationHistory(run,reviewTree)
    .flatMap(t => (t.activities||[]).filter(a=>a.kind==='命令').map(a=>({...a, tree:t.tree})))
    .filter(a=>a.kind==='命令' && isTest(a.label))
     .map(({ label, status, tree, exitCode }) => ({ label:checkLabel(label), status, exitCode,
      version: !tree || !reviewTree ? null : tree===reviewTree ? '本轮结束时与复核版本一致' : '旧版本'
    }))
  const proof=reviewProof(run,reviewTree)
  const verdict=structuredVerdict(run.steps.at(-1)?.last)?.state
  const review=proof==='approved'?'模型复核通过':proof==='local'?'实测通过（未触发独立复核）':
    proof==='pending'?(['REJECT','REWORK'].includes(verdict)?'模型复核未通过':'复核未完成'):
    ['merged','completed'].includes(run.status)?'已确认交付':'待人工核对'
  return {checks,review,visual:run.layoutAudit,retries:run.retries||0}
}
