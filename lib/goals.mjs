import {normalizeAcceptance} from '../web/draft-graph.js'
import fs from 'node:fs'
import path from 'node:path'
import { branch } from './task-actions.mjs'
import {eligibleChoice} from './planner-choice.mjs'
import {accountPinned,readRelay} from './relay.mjs'
import {agentTurn} from './agent-dialog.mjs'
import {planningReader,selectSources,projectActions,projectQueries,exploration} from './project-reader.mjs'
import {localDraft} from './local-draft.mjs'
import {folderFiles} from './folder.mjs'
import {tierFor} from './validation.mjs'
import {deliveryType} from './build.mjs'
import {originalGoal,critical,noDelegation,noParallel,singleTask,requiresReview} from './intent.mjs'
import { bindGraph, preview, simpleEdit, localRoute, redistribution, ranked } from './draft.mjs'
import { readIntent } from './orchestration.mjs'
import { excerpt } from './knowledge.mjs'
import {catalog,permitted,resolveChoice,planInstructions,unitInstructions} from './planning.mjs'
import {guidance} from './guidance.mjs'
import { planningAdvice } from './learning.mjs'
import { previousLocations, planningFacts, validLocations, isTest, projectScaleHint, checkLabel } from './handoff.mjs'
import {differentReviewer} from './intent.mjs'
import { inheritedAgent,taskForecast,modelExcluded,titleKey,plannedDemand,deliveryClass } from './routing.mjs'
function caption(title, value) {
  if (typeof value !== 'string' || !value.trim()) return
  return titleKey(title) + '.' + encodeURIComponent(Array.from(value.trim().replace(/\s+/g,' ')).slice(0,36).join('')).replaceAll('-', '%2D')
}
import { describe, parallelAreas, modes, supportsReadOnly, supportsVision } from './routing.mjs'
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

const testCmdPattern =
  /\b(?:node (?:--test|(?:verify|check|test)\.[cm]?js)|(?:npm|pnpm|yarn|bun)(?: run)? (?:test|check|lint)|pytest|cargo test|go test|dotnet test)\b/gi
const testPathTail = /^(?:\s+["']?[\w./\\-]+\.(?:[cm]?[jt]sx?|py|rs|go)["']?)+/i
const normTestPath = (s) => s.replace(/["']/g, '').replace(/\\/g, '/').replace(/^\.\//, '')
const testStem = (s) => s.replace(/\.[^./]+$/, '').toLowerCase()

// Preserve exact test file extensions from the user's authoritative request so
// planner paraphrases (e.g. .mjs -> .js) cannot inject phantom required files.
export function alignTestPaths(text, request, root = '') {
  if (typeof text !== 'string' || !text || typeof request !== 'string' || !request) return text
  const userFiles = new Set()
  const byStem = new Map()
  for (const clause of request.split(/[，。；;\n]/)) {
    if (/禁止|无需|不要|不运行|不得/.test(clause)) continue
    for (const m of clause.matchAll(testCmdPattern)) {
      const paths = clause.slice(m.index + m[0].length).match(testPathTail)?.[0]
      if (!paths) continue
      for (const token of paths.trim().split(/\s+/)) {
        const norm = normTestPath(token)
        userFiles.add(norm)
        const key = testStem(norm)
        if (!byStem.has(key)) byStem.set(key, new Set())
        byStem.get(key).add(norm)
      }
    }
  }
  if (!userFiles.size) return text
  return text.replace(
    /(\b(?:node (?:--test|(?:verify|check|test)\.[cm]?js)|(?:npm|pnpm|yarn|bun)(?: run)? (?:test|check|lint)|pytest|cargo test|go test|dotnet test)\b)((?:\s+["']?[\w./\\-]+\.(?:[cm]?[jt]sx?|py|rs|go)["']?)+)/gi,
    (full, cmd, tail) =>
      cmd +
      tail.replace(/(["']?)([\w./\\-]+\.(?:[cm]?[jt]sx?|py|rs|go))\1/gi, (tok, quote, file) => {
        const norm = normTestPath(file)
        if (userFiles.has(norm)) return tok
        const matches = byStem.get(testStem(norm))
        if (!matches || matches.size !== 1) return tok
        if (root && fs.existsSync(path.join(root, norm))) return tok
        return quote + [...matches][0] + quote
      }),
  )
}

// Strict JSON Schema for Codex structured planning output (all object keys required).
export function planSchema(smart = false, localPolicy = false) {
  const routed = smart && !localPolicy
  const hintProps = {
    label: { type: 'string' },
    role: { type: 'string' },
    items: { type: 'array', items: { type: 'string' } },
    level: { type: 'string', enum: ['low', 'medium', 'high'] },
    domain: { type: 'string', enum: ['ui', 'backend', 'test', 'docs', 'general'] },
    independent: { type: 'boolean' },
    dependsOn: { anyOf: [{ type: 'array', items: { type: 'integer' } }, { type: 'null' }] },
    area: { type: 'string' },
    ...(routed
      ? {
          token: { type: 'string' },
          reason: { type: 'string' },
          backup: { type: 'string' },
          backupReason: { type: 'string' },
          upgrade: { type: 'string' },
          upgradeReason: { type: 'string' },
        }
      : {}),
  }
  const properties = {
    explanation: { type: 'string' },
    label: { type: 'string' },
    readOnly: { type: 'boolean' },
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
            required: ['token', 'level', 'reason'],
            properties: {
              token: { type: 'string' },
              level: { type: 'string', enum: ['', 'low', 'medium', 'high'] },
              reason: { type: 'string' },
            },
          },
        }
      : {}),
    ...(smart ? {allowDelegation:{type:'boolean'},parallel:{type:'boolean'}} : {}),
    ...(localPolicy ? { reviewRequired: { type: 'boolean' } } : {}),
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
export function coalesce(hints, locks) {
  const fixed = new Set(locks.map(lock => Array.isArray(lock) ? lock[0] : lock?.title))
  const canMerge = hint => (!hint.dependsOn||hint.dependsOn.includes(indices.length-1)) && !hint.independent && !fixed.has(hint.title) && hint.dependsOn?.length !== 0
  const modelKey = hint => hint.token.replace(/:?~.*$/, '')
  const units = []
  const indices = []
  for (const hint of hints) {
    const last = units.at(-1)
    const separateCheck=hint.domain==='test'&&last?.domain!=='test'&&
      /跨模块|集成测试|联调|兼容性测试|端到端|压力测试|负载测试|性能验证/.test(hint.title)
    if (last && !separateCheck && !last.independent && last.area === hint.area &&
        !critical(last.title+' '+hint.title) && !/迁移|部署|发布|独立验收/.test(hint.title) &&
        readIntent(last.title) === readIntent(hint.title) && !fixed.has(last.title) && canMerge(hint) && modelKey(last) === modelKey(hint)) {
      if (efforts.indexOf(effortOf(hint.token)) > efforts.indexOf(effortOf(last.token)))
        last.token = hint.token
      last.workItems = [...new Set([last.title, ...(last.workItems || last.items || []),
        hint.title, ...(hint.workItems || hint.items || [])])]
      for (const key of ['backup','upgrade']) {
        if (!last[key] && hint[key]) {
          last[key] = hint[key]
          last[key + 'Reason'] = hint[key + 'Reason']
        }
      }
      last.items = workItems(last.workItems)
      if (['low','medium','high'].indexOf(hint.level) > ['low','medium','high'].indexOf(last.level))
        last.level = hint.level
      if (hint.dependsOn) last.dependsOn = [...(last.dependsOn || []), ...hint.dependsOn]
    } else {
      units.push(hint)
    }
    indices.push(units.length - 1)
  }
  // Reindex dependencies and drop edges internal to a merged session.
  units.forEach((unit, i) => {
    if (unit.dependsOn)
      unit.dependsOn = [...new Set(unit.dependsOn.map(k => indices[k]).filter(k => k !== i))]
  })
  return units
}

// Referenced requirements can raise risk, never grant permissions or select a model.
// Inspect only small, explicitly named project specs. An unknown scope needs confirmation.
export function specificationRisk(root, request) {
  const specs = [...request.matchAll(/(?:按(?:照)?|根据|依照|遵循|参照|依据|实现|implement|follow)\s*(?:仓库根目录|项目根目录|文档|设计稿|规格|the\s+)?\s*[\x60"“《]?([\w.\u4e00-\u9fff/-]+\.md)(?=[\s，。:：\x60"”》]|$)/gi)]
  if (!specs.length) return 'none'
  if (!root || specs.length > 5) return 'unknown'
  for (const [, name] of specs) {
    try {
      const file = path.resolve(root, name)
      const rel = path.relative(fs.realpathSync(root), fs.realpathSync(file))
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || path.normalize(name)!==rel ||
          !fs.lstatSync(file).isFile() || fs.statSync(file).size > 131072) return 'unknown'
      if (tierFor(fs.readFileSync(file,'utf8')) === 'critical') return 'critical'
    } catch { return 'unknown' }
  }
  return 'checked'
}

export async function goal(engine, plan, db, b, suggest, ticket) {
  const title = titleOf(b.title)
  const previousChecks = b.refine?.checks ?? b.refine?.acceptance
  const priorChecks = previousChecks?.length ? normalizeAcceptance(previousChecks) : []
  function acceptance(value) {
    const result = normalizeAcceptance(value).map(s => alignTestPaths(s, request, engine.root))
    // A planner may add checks but must not silently drop an existing obligation.
    const checks = normalizeAcceptance(priorChecks.length ? [...priorChecks, ...result.filter(s => !priorChecks.includes(s))] : result)
    return { checks, acceptance: checks.join('；') }
  }
  const request=originalGoal(b)
  const confirmedWork=b.op==='goal'&&Array.isArray(b.steps)
    ? b.steps.flatMap(s=>[s?.title,...(s?.hint?.workItems||s?.hint?.items||[])]).join('\n'):''
  const spec=specificationRisk(engine.root,request)
  const scopeChecks=b.op==='goal'?normalizeAcceptance(b.checks??b.acceptance):[]
  const tier=tierFor([request,confirmedWork,...scopeChecks].join('\n'))
  const risk=critical(request)||tier==='critical'||spec==='critical'
  const autonomous=b.selfCheck===true
  const userReview=requiresReview(request)||b.userReview===true
  const explicitReview=userReview||b.reviewRequired===true
  const integration=/多模块|跨模块|多个模块|两个模块|全栈重构|跨服务|联调|系统重构|cross[- ](?:module|service)|multi[- ]module/i.test(request+'\n'+confirmedWork)
  const reviewLevel=tier==='local'&&!risk?'low':'medium'
  const original=typeof b.originalRequest==='string'?b.originalRequest.trim():''
  const usageId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(b.usageId) ? b.usageId : undefined
  const materials=b.files ? engine.materials.load(b.files) : undefined
  const vision=!!materials?.images.length
  function validate(token) {
    if (typeof token !== 'string' || !/^@[\w-]+(?::[^\s<>]+)?$/.test(token))
      throw Error('执行配置无效。')
    const agent = agentOf(token, engine.commands)
    if (!agent) throw Error('账号已变化，请重新选择。')
    const { protocol } = agentConfig(agent, engine.commands)
    if (
      modelOf(token) &&
      !Object.hasOwn(extra, protocol) &&
      !['codex', 'claude', 'antigravity'].includes(protocol)
    )
      throw Error('该 CLI 不支持指定模型。')
    effortArgs(protocol, effortOf(token))
    return protocol
  }
  const protocol = validate(b.assignment)
  const owner = agentOf(b.assignment, engine.commands)
  const auto =
    engine.scheduler &&
    (!b.assignment.includes(':') || b.modelDriven === true) &&
    Object.hasOwn(modes, b.mode)
  const modern=typeof b.smart==='boolean'||b.schema===2
  const manualGoal=modern&&b.op==='goal'&&!b.smart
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
  const linked=smart&&b.planner&&settings.planner===b.planner&&inheritedAgent(settings)
  if(linked&&linked!==owner&&settings.plannerOwner===linked)
    throw Error('草稿账号与当前规划账号不同，请重新创建分工或在当前项目中关闭账号跟随。')
  const primary=smart&&b.executionAccount
  if(primary&&!pool.includes(primary))throw Error('所选执行账号不在当前授权池，请调整项目授权或重新选择。')
  const autoPool=primary?[primary]:linked===owner?[owner]:pool
  const accountLocked=!!(primary||engine.scheduler?.settings?.().lockAccount||accountPinned(request))
  const relayPool=accountLocked?'-':engine.scheduler?.relayIds?.().join(',')||'-'
  const loadChoices=(scope=autoPool)=>{
    if(!guard)return []
    const resources=engine.scheduler.resources(owner).filter(r=>scope.includes(r.agent))
    return engine.scheduler.executionCatalog?.(resources,vision,accountLocked)??catalog(resources,vision)
  }
  let choices=loadChoices()
  let policyReview=!!(modern&&(risk||b.mode==='quality'||settings.mode==='quality'))
  let distinct=differentReviewer(request)||policyReview
  const savePending=ticket?.saveOnly===true&&b.op==='goal'
  const requireSingle=singleTask(request)||b.singleTask===true
  const selfOnly=smart&&autonomous&&(noDelegation(request)||b.selfOnly===true)
  const selfToken=selfOnly&&(b.planner||settings.planner)
  if(selfOnly&&!selfToken)throw Error('用户要求主 Agent 自行完成，请先选择可执行的主 Agent。')
  const solo=selfOnly||noDelegation(request)||requireSingle||b.allowDelegation===false
  const serial=noParallel(request)||requireSingle||b.parallel===false
  const declineReview=/无需(?:独立)?复核|不(?:用|要|需要)(?:独立)?复核|no (?:independent )?review/i.test(request)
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
  function check(token,level,read,manual=false){
    const rows=manual?loadChoices(pool):choices
    let row=resolveChoice(rows,token||'')
    if(manual&&token&&!modelOf(token)&&!row){
      const resource=engine.scheduler.resources(owner).find(r=>r.agent===agentOf(token,engine.commands)&&pool.includes(r.agent))
      if(resource)row=catalog([{...resource,models:[resource.defaultModel||'']}],vision)[0]
      if(!row?.model&&settings.expensive==='never'&&['codex','claude','antigravity'].includes(row?.protocol))
        throw Error('请指定符合高消耗限制的具体模型。')
    }
    const effort=token&&effortOf(token)
    if(manual&&effort&&row?.efforts?.length&&!row.efforts.includes(effort))throw Error('当前模型不支持所选推理强度，请重新选择。')
    if(!permitted(row,settings,b.mode,level,manual)|| (read&&!row.read))
      throw Error('分工不可用，请检查模型排除、高消耗、只读或额度限制：'+(token||'未指定')+'。请重新分配。')
    return row
  }
  const reserved=[]
  let resources=choices.map(c=>c.resource)
  const reloadChoices=()=>{
    choices=loadChoices()
    resources=choices.map(c=>c.resource)
  }
  const refreshMissingQuota=async ids=>{
    if(!engine.scheduler?.refresh||!engine.scheduler?.resources)return false
    const tracked=new Set(['codex','claude','antigravity'])
    const targets=[...new Set(ids)].filter(id=>{
      if(!id)return false
      const r=engine.scheduler.resources(id).find(x=>x.agent===id)
      return r?.installed&&!r.signedOut&&tracked.has(r.protocol)&&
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
    const level=['high','medium','low'].includes(h?.level)?h.level:describe(h.title||title).level
    if(selfOnly){
      if(!eligibleChoice(selfToken,choices,settings,b.mode,level,read,true))throw Error('当前主 Agent 不能按执行策略承接此任务，请检查授权和额度。')
      h={...h,token:selfToken,reason:'按要求由主 Agent 自行完成',backup:undefined,upgrade:undefined}
    }
    const implicit=!modelOf(h.token)
    if(implicit){
      const concrete=choices.find(c=>c.resource?.defaultModel===c.model&&c.token.split(':')[0]===h.token.split(':')[0])
      if(concrete)h={...h,token:withEffort(concrete,h.token)}
    }
    const proposed=resolveChoice(choices,h.token)
    if((ticket?.auto||implicit||linked===owner||modelExcluded(settings,proposed?.protocol,proposed?.model)) && (!permitted(proposed,settings,b.mode,level)||(read&&!proposed.read))){
      const [replacement]=localRoute([{title:h.title||title,hint:{level,domain:h.domain}}],choices,settings,b.mode,read)
      const {title:ignored,...route}=replacement
      reserved.push({token:route.token,level})
      return {...route,reason:'原候选因权限、额度或可用性限制需要更换。'+route.reason}
    }
    const proposedRow=check(h?.token,level,read)
    const suggested=proposedRow.token
    const selected=(ticket?.plannerSelect||b.modelDriven||autonomous)&&
      eligibleChoice(h.token,choices,settings,b.mode,level,read,true)
    const best=!selected&&h.title && ranked(choices,settings,b.mode,{...h,level,suggested:h.token,demand:plannedDemand(reserved,resources)},read)[0]
    const row=best?.row||proposedRow
    if(row!==proposedRow)h={...h,token:row.token,reason:best.reason,backup:proposedRow.cost==='高'?undefined:proposedRow.token,backupReason:'规划候选备用',upgrade:undefined}
    const proposedEffort = (() => { try { return effortOf(h?.token || '') } catch { return undefined } })()
    const rawToken =
      !selected && !read &&
      b.mode === 'speed' &&
      settings.speedLowFirst === true &&
      !risk &&
      level !== 'high' &&
      row.efforts?.includes('low') &&
      (!proposedEffort || proposedEffort === 'medium')
        ? row.token + (row.token.includes(':') ? '~low' : ':~low')
        : h?.token
    const token=withEffort(row,best?.learnedStrength&&!proposedEffort?
      row.token+(row.token.includes(':')?'~':':~')+best.effort:rawToken)
    reserved.push({token,level})
    const reason=titleOf(best?.deliveryCost||best?.habit?best.reason:h.reason||best?.reason||'按任务难度和可用额度分配')
    const backupRow=h.backup&&resolveChoice(choices,h.backup)
    const backup=backupRow&&permitted(backupRow,settings,b.mode,level)&&(!row.model||backupRow.model)&&backupRow.token!==row.token&&backupRow.cost!=='高'&&(!read||backupRow.read)?withEffort(backupRow,h.backup):null
    const upgradeRow=h.upgrade&&resolveChoice(choices,h.upgrade)
    const upgrade=upgradeRow&&(!row.model||upgradeRow.model)&&upgradeRow.token!==row.token&&permitted(upgradeRow,settings,b.mode,level)&&(!read||upgradeRow.read)?withEffort(upgradeRow,h.upgrade):null
    const stat=row.history.find(x=>x.domain===h.domain&&x.count>=3)
    return {level,token,reason,suggested,...(selected?{plannerSelected:true,defaultEffort:!proposedEffort}:{}),habit:!!best?.habit,recommendedEffort:best?.effort,history:stat,cost:row.cost,avgTokens:stat?.avgTokens,
      ...(upgrade&&h.upgradeReason?{upgrade,upgradeReason:titleOf(h.upgradeReason)}:{}),...(backup&&h.backupReason?{backup,backupReason:titleOf(h.backupReason)}:{})}
  }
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
  let repoFiles
  if(smart&&!b.modelDriven&&!(autonomous&&(b.planner||settings.planner)&&!b.localOnly)&&!b.discussionId&&!b.brief&&b.op==='outline-goal'&&!risk&&engine.root){
    try{repoFiles=folderFiles(engine.root)}catch{}
  }
  const needsOutline=spec==='unknown'||b.needsOutline===true&&!b.localOnly
  // The chat planner may already have provided a complete, revised single task.
  // Keep routing, permissions and confirmation on the ordinary goal path.
  const draftBrief=b.brief
  // The main agent can request independent review of an already complete
  // single-step brief. Keep that review in needReview below without replanning.
  const fromBrief=!!(autonomous&&smart&&b.op==='outline-goal'&&!needsOutline&&!userReview&&!integration&&!risk&&
    !b.readOnly&&!b.files&&!b.origin&&!b.reference&&!b.modeKind&&!b.locks?.length&&
    typeof draftBrief?.work==='string'&&draftBrief.work.trim()&&Array.isArray(draftBrief.items)&&draftBrief.items.length&&
    Array.isArray(draftBrief.checks)&&draftBrief.checks.length&&
    ![draftBrief.change,draftBrief.work,...draftBrief.items,...draftBrief.checks].some(x=>typeof x!=='string'||critical(x)||requiresReview(x))&&
    !readIntent(draftBrief.change)&&!readIntent(draftBrief.work))
  const modelDriven=!!((b.planner||settings.planner)&&!b.localOnly&&(b.modelDriven||autonomous&&!fromBrief&&!reroute))
  const local=modelDriven?null:fromBrief?{steps:[{title:titleOf(draftBrief.work)}],checks:normalizeAcceptance(draftBrief.checks,480)}:smart&&!needsOutline&&b.op==='outline-goal'&&!b.discussionId&&!risk&&localDraft(b,repoFiles)
  if (b.op==='route-goal' || reroute || local || (!modelDriven&&!needsOutline&&b.op==='outline-goal' && !b.discussionId&&!risk&&!integration&&(!original||original===title)&&simpleEdit(b))) {
    if(b.op==='route-goal' && !smart)throw Error('请启用智能调度并指定任务和账号池')
    const steps=reroute??local?.steps??[{title}]
    if(!Array.isArray(steps)||!steps.length||steps.length>30)throw Error('请提供 1 至 30 项任务')
    const names=steps.map(s=>titleOf(s.title))
    const readOnly=b.modeKind==='plan'||!!b.readOnly||readIntent(request)
    const needReview=policyReview||explicitReview||!autonomous&&(integration||!!local?.reviewRequired)
    const hints=smart?localRoute(steps,choices,settings,b.mode,readOnly,{review:!!b.review?.token||needReview}):steps.map(s=>({title:s.title,...describe(s.title)}))
    const nominee=selfToken||fromBrief&&typeof b.executor==='string'&&b.executor
    if(nominee){
      for(const hint of hints){
        if(!eligibleChoice(nominee,choices,settings,b.mode,hint.level,readOnly,true))throw Error('主 Agent 所选执行模型或强度不可用，请检查授权和额度。')
        Object.assign(hint,decision({title:hint.title,token:nominee,level:hint.level,domain:hint.domain,reason:'主 Agent 根据当前任务选择'},readOnly))
        delete hint.backup
        delete hint.upgrade
      }
    }
    if(local&&!nominee&&linked===owner&&hints.length===1&&hints[0].token===b.planner.split('~')[0]){
      const row=resolveChoice(choices,hints[0].token)
      if(row)hints[0].token=withEffort(row,b.planner)
    }
    if(local?.reason)hints[0].reason=local.reason+'。'+hints[0].reason
    let review=b.review
    if(needReview&&!readOnly&&(!review?.token||distinct&&!resolveChoice(reviewers(hints),review.token))&&(!b.reviewChosen||distinct||userReview)){
      const best=ranked(reviewers(hints),settings,b.mode,{title:'独立验收',subject:request,domain:'test',level:reviewLevel,
        review:true,demand:plannedDemand(hints,resources)},true,hints.at(-1)?.token)[0]
      if(!best&&distinct)throw Error('当前需要不同模型独立复核，请检查已授权的模型和可用额度。')
      if(best)review={token:best.row.token,level:reviewLevel,habit:!!best.habit,reason:best.habit?best.reason:'按要求独立核对最终交付'}
    }
    return {preview:preview(hints,steps,review),budget:budgetFor(hints,readOnly,review),...(fromBrief?{fromBrief}:{}),local:true,readOnly,planner:b.planner||b.assignment,
      ...(local?.label?{label:local.label}:{}),
      steps:names,
      hints:bindGraph(hints.map((hint,i)=>({...steps[i],hint})),plan.nodes,true),
      review,...(needReview&&!readOnly?{reviewRequired:true,reviewSource:userReview?'user':policyReview?'policy':'agent'}:{}),
      ...acceptance(b.checks??b.acceptance??local?.checks??local?.acceptance??(priorChecks.length?priorChecks:'核对指定修改，确认无无关变更'))}
  }
  if (b.op === 'outline-goal') {
    if(b.localOnly)throw Error('本任务需要主 Agent，请选择后继续。')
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
      let row=resource && resolveChoice(catalog([resource],vision),b.planner)
      if(supportsReadOnly(protocol)&&!row&&(await refreshMissingQuota([id]))){
        resource=engine.scheduler.resources(id).find(r=>r.agent===id)
        row=resource && resolveChoice(catalog([resource],vision),b.planner)
      }
      if(modelExcluded(settings,protocol,modelOf(b.planner)))throw Error('主 Agent已排除自动选择，请重新选择。')
      relay=readRelay(engine,b.planner,{ticket,vision,text:request,mode:b.mode})
      const selected=await relay.prepare()
      if(selected!==b.planner)reloadChoices()
      if(!supportsReadOnly(protocol)||selected===b.planner&&!permitted(row,settings,b.mode,'medium',true))
        throw Error('主 Agent不可用，请检查额度、图片支持和高消耗限制。')
      planner=b.planner
    }else if(auto){
      try{
        planner=engine.scheduler.planner(owner,b.mode,pool,vision,request)
      }catch(err){
        const pinned=engine.scheduler.settings?.()?.planner
        const pinnedId=typeof pinned==='string'&&pinned.startsWith('@')?pinned.slice(1).split(':')[0]:''
        if(await refreshMissingQuota([pinnedId,owner,...pool]))
          planner=engine.scheduler.planner(owner,b.mode,pool,vision,request)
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
    const localPolicy=smart && (b.routingPolicy==='local'||(b.mode==='economy'&&!b.planner&&!b.locks?.length))
    const priorLocations = previousLocations(engine.root,title,engine.runs?.values() || [])
    const prompt = [
      '你是项目主 Agent。自主决定查阅哪些文件。先核对影响方案的当前事实，记忆和目录仅提供线索。能独立完成时优先自己承接，只有独立上下文、专长或额度有实际收益时才委派。可用相同账号和模型的候选 token 选择自己。',
      exploration,
      '优先使用可用的只读源码工具。没有原生工具时可以单独返回 {"action":"read_file","path":"..."} 等查询 JSON，获得资料后再返回计划。'+projectQueries,
      '最多 '+maxSteps+' 步。按真实依赖安排，超限请合并成可独立交付的单元，保留全部验收项。',
      smart&&'可以用 allowDelegation:false 禁用执行中追加委派，parallel:false 要求串行。允许时填 true，仍受用户授权和额度限制。',
      (solo||serial)&&'本轮限制：'+[solo&&'不得动态委派',requireSingle&&'只安排一个执行步骤',serial&&'不得并行'].filter(Boolean).join('，'),
      smart&&!localPolicy&&b.planner&&resolveChoice(choices,b.planner)&&'当前主 Agent 为 '+b.planner+'，只能使用执行候选池中符合策略的模型。',
      '默认按最终交付验收，不增设分轮证明或命令留痕要求。只保留用户明确要求的过程约束和测试。将执行结果、过程限制和复核动作分开。独立复核由系统调度，不要把复核本身列为工作项或先决条件。不要将保护其他文件的限制解读为整体只读。',
      '规划阶段本身只读。不要编辑文件、执行项目脚本或实施目标。仅返回 JSON 对象，不要 Markdown。',
      b.modeKind === 'plan' && '【Plan 规划模式】本次任务强制为只读深度调研与实施方案规划（readOnly 必须为 true）。不要修改任何代码或文件，请聚焦于现状梳理、关键权衡、拟改动文件清单、分步实施方案与风险验证点。',
      b.modeKind === 'goal' && '【Goal 持续推进模式】用户希望自动闭环推进直至最终目标彻底达成。请确保验收标准具体且可由测试/命令自动验证，合理安排实现、测试与自修复闭环，不要浅尝辄止。',
      '执行阶段 readOnly 只取决于用户当前目标。引用前序只读审查报告执行修复、实现或优化时 readOnly 必须为 false，严禁把前序报告的“只读”“未修改文件”等限制带入本次步骤、标题或要点。',
      smart&&!localPolicy?'格式 {"label":"短标题","readOnly":false,"steps":["具体任务"],"hints":[{"label":"步骤短标题","role":"主力实现","items":["具体要点"],"level":"low|medium|high","domain":"ui|backend|test|docs|general","token":"候选 token","reason":"能力与消耗依据","independent":false,"area":""}],"review":{"token":"","reason":"验收依据"},"acceptance":"验收条件以中文分号分隔"}。步骤与理由各用一句话，避免重复标题。':
      '格式 {"label":"目标短标题","steps":["具体任务"],"hints":[{"label":"步骤短标题","role":"主力实现","items":["具体要点"],"level":"low|medium|high","domain":"ui|backend|test|docs|general","independent":false,"area":""}],"acceptance":"可观察、可复查的验收标准"}。',
      'label 用动词和对象概括，保留文件名，限 18 字。按执行顺序列出单元，保留用户限制、测试命令和可验证条件，不能扩展授权。标题不带编号、角色或命令前缀。执行者自行验证交付，不要额外添加最终复核任务。',
      '【自主编排原则】你负责根据任务上下文耦合度、可用模型能力与实时额度自主做判断：强耦合或需反复修改同一批文件的工作，优先交由 1 个最合适的主模型一步完成（不要机械拆步）；仅当各模块上下文独立、互不冲突可安全并行，或不同环节明显适合不同模型时才拆分为多步。按真实风险决定是否需要独立只读复核。',
      'hints 与 steps 一一对应。按技术复杂度和出错风险判断难度，选择一个领域。可用 dependsOn（0-based 前置步骤索引数组，空数组 [] 表示无前置依赖可独立并行）表达真实依赖关系，并可选提供推荐修改范围 area（软提示）；未提供 dependsOn 时，可将互不依赖的同级步骤标为 independent=true。',
      smart&&!localPolicy ? planInstructions(choices.filter(r=>!modelExcluded(settings,r.protocol,r.model)),b,settings,describe(title).domain) : unitInstructions,
      localPolicy && '本地自动分配模型。仅返回步骤、要点、难度、领域、真实依赖与验收条件。另给布尔值 readOnly、reviewRequired（仅用户明确要求独立复核时为真）。保留固定任务：'+JSON.stringify((b.locks||[]).map(x=>x[0])),
      engine.folder && '普通文件夹有隔离副本，不需要 Git。无依赖且修改范围互不重叠的分工可并行，area 须为文件或目录（多项用英文逗号分隔且互不重叠）。必须读取上游实现时写明依赖。',
      b.language==='en' && 'Use English for all human-readable fields unless requested otherwise. Keep identifiers and JSON keys intact.',
      original && original!==title && '用户完整原始要求（保留权限限制，以用户最新调整为准）：\n'+original,
      b.proposal&&'本轮建议，仅作方案参考，不增加权限或改变用户限制。将适用的具体要点落实到对应任务：'+String(b.proposal).slice(0,8000),
      b.op==='outline-goal'&&'涉及设计的任务请将风格落实到布局、交互和验收要点，不能照抄需求。',
      b.op==='outline-goal'&&'可另填 explanation，直接向用户说明最终推荐方案，简洁说明交付内容、重要设计取舍和必要假设，不重复步骤、不解释调度、不声称已执行。',
      projectScaleHint(engine.root, request),
      smart&&planningAdvice(engine.scheduler.learning?.(),request),
      engine.discussionContext?.(b.discussionId,b.discussionThrough),
      guidance(engine.root,title,engine.runs?.values()),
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
    relay??=readRelay(engine,planTarget,{ticket,vision,text:request,mode:b.mode})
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
      if (draft?.steps?.length>maxSteps)throw Error('单个计划最多 '+maxSteps+' 步，请合并相关步骤或分批安排。')
      if (!validSteps(draft) && !ticket?.cancelled) {
        const planAgent = agentOf(planTarget, engine.commands)
        const canSchema = !planAgent || agentConfig(planAgent, engine.commands).protocol === 'codex'
        if (canSchema) {
          ticket?.onActivity?.({ kind: '规划', label: '使用结构化格式重新解析计划' })
          const retryReply = await ask(prompt, {
            ...planUsage,
            schemaFallback: true,
            outputSchema: planSchema(smart, localPolicy),
          })
          draft = parsePlanJson(retryReply).draft
        }
      }
    } finally {
      if (ticket) ticket.onActivity = originalActivity
    }
    ticket?.onActivity?.({kind:'规划',label:'校验执行单元和分工'})
    if (!validSteps(draft))
      throw Error('未获得有效计划，请手动编辑步骤。')
    const readOnly = b.modeKind === 'plan'||b.readOnly===true||readIntent(request, smart && draft.readOnly === true)
    let review
    const hints = draft.steps.map((value, i) => {
      const title = titleOf(alignTestPaths(value, request, engine.root)),
        proposed = draft.hints?.[i] || {},
        h = draft.steps.length===1&&typeof b.executor==='string'?{...proposed,token:b.executor}:proposed
      if(h.dependsOn!=null&&(!Array.isArray(h.dependsOn)||h.dependsOn.some(k=>!Number.isInteger(k)||k<0||k>=i)))throw Error('规划返回了无效前置依赖，请重新规划')
      const role = shortLine(h.role, 12)
      const alignedItems = Array.isArray(h.items) ? h.items.map(v => typeof v === 'string' ? alignTestPaths(v, request, engine.root) : v) : h.items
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
        ...(smart&&(selfOnly||!localPolicy&&h.token)?decision({...h,title,delivery:i===0&&!readOnly?deliveryClass(title,describe(title,{...h,title}).domain,
          describe(title,{...h,title}).level,draft.steps.length,explicitReview||risk||integration,true):undefined},readOnly):{}),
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
        const routed=localRoute(hints.map(h=>({title:h.title,hint:h})),choices,settings,b.mode,readOnly,{review:explicitReview||risk||integration,planning:true})
        hints.forEach((h,i)=>{if(!h.token)Object.assign(h,routed[i])})
      }
      const bound=bindGraph(hints.map(hint=>({hint})),plan.nodes,true)
      for(const [i,hint] of hints.entries())hint.dependsOn=bound[i].dependsOn
    }
    const criteria=acceptance(draft.checks??draft.acceptance)
    if(modern&&tierFor([...criteria.checks,...hints.flatMap(h=>[h.title,...(h.workItems||h.items||[])])].join('\n'))==='critical'){
      policyReview=true
      distinct=true
    }
    const complex=integration||hints.some(h=>critical(h.title))||
      (hints.length>1&&hints.some(h=>h.level==='high')&&new Set(hints.map(h=>h.domain)).size>1)
    const suggestedReview=autonomous&&!declineReview&&(draft.reviewRequired===true||!!draft.review?.token)
    const requireReview=explicitReview||policyReview||suggestedReview||!autonomous&&(risk||complex)
    if(smart){
      review={token:'',reason:readOnly?'只读任务由用户查收':'优先自检和本地验证'}
      if(!readOnly&&requireReview){
        const proposal=!localPolicy&&draft.review?.token?draft.review:null
        const candidate=proposal&&resolveChoice(choices,proposal.token)
        const level=risk||complex?'medium':reviewLevel
        const best=ranked(reviewers(hints),settings,b.mode,{title:'独立验收',subject:request,domain:'test',level,review:true,
          suggested:proposal?.token,demand:plannedDemand(hints,resources)},true,hints.at(-1)?.token)[0]
        if(!best&&distinct)throw Error('当前需要不同模型独立复核，请检查已授权的模型和可用额度。')
        if(best){
          const keep=best.row===candidate&&candidate.remaining!==0
          const reviewToken = keep ? withEffort(candidate, proposal.token) : best.row.token
          const reviewReason = keep && proposal.reason ? titleOf(proposal.reason) : '统一核对最终交付和指定检查'
          review={token:reviewToken,level,suggested:candidate?.token,
            habit:!!best.habit,reason:best.habit?best.reason:reviewReason,cost:best.row.cost}
        }
      }
    }
    const units = smart && !b.refine && (!autonomous||requireSingle) && (!b.locks || Array.isArray(b.locks))
      ? coalesce(hints, b.locks || [])
      : hints
    if(requireSingle&&units.length!==1)throw Error('本轮限定单任务，请合并为一个执行步骤后再确认。')
    const graph=bindGraph(units.map(hint=>({hint})),plan.nodes,smart)
    const facts=selectSources([...(ticket?.planReads?.values()||[]),...planningFacts(engine.root,[...observed.values()].filter(a=>a.status==='done'&&!ticket?.planReads?.has(a.label)))],request,48)
    for(const p of priorLocations) if(!facts.some(f=>f.file===p.file)) facts.push(p)
    for(const hint of graph){
      const areas=hint.area?hint.area.split(',').map(s=>s.trim().replace(/\/+$/,'')).filter(Boolean):[]
      hint.locations=facts.filter(f=>!areas.length||areas.some(a=>f.file===a||f.file.startsWith(a+'/'))).slice(0,8)
    }
    return {
      ...(solo||draft.allowDelegation===false?{allowDelegation:false}:{}),
      ...(serial||draft.parallel===false?{parallel:false}:{}),
      ...(requireReview&&!readOnly?{reviewSource:userReview?'user':policyReview?'policy':'agent'}:{}),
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
  if(guard&&!b.reviewChosen&&!b.reviewer&&b.review?.token&&!b.readOnly&&!readIntent(request)&&b.modeKind!=='plan'){
    const row=resolveChoice(reviewers(b.steps),b.review.token)
    if(row?.read&&permitted(row,settings,b.mode,b.review.level||reviewLevel))b={...b,reviewer:b.review.token,autoReview:true}
    else b={...b,reviewRequired:true}
  }
  const needsReview=(guard||modern)&&(!autonomous&&risk||b.reviewRequired||distinct||userReview||(explicitReview||!autonomous&&integration)&&!b.reviewChosen)&&!b.readOnly&&!readIntent(request)&&b.modeKind!=='plan'
  if(needsReview&&!b.reviewer&&!savePending){
    const best=ranked(reviewers(b.steps),settings,b.mode,{title:'独立验收',subject:request,domain:'test',level:reviewLevel,review:true},true,b.steps.at(-1)?.assignment)[0]
    if(!best)throw Error(distinct?'需要不同模型独立复核，请检查授权范围与额度。':'独立复核需要可用的只读账号，请检查额度和分工。')
    b={...b,reviewer:best.row.token,autoReview:true,review:{token:best.row.token,level:reviewLevel,habit:!!best.habit,reason:best.habit?best.reason:'按目标要求独立复核'}}
  }
  if(distinct&&modern&&b.reviewer&&!resolveChoice(reviewers(b.steps),b.reviewer))
    throw Error('已要求不同模型复核，请选择与执行模型不同的只读模型。')
  if (b.reviewer && !supportsReadOnly(validate(b.reviewer)))
    throw Error('验收需要支持只读模式的账号。')
  function confirmed(token,h,manual,read){
    if(!smart){
      if(managed){
        check(token||b.assignment,h?.level,read,manual)
        return {planned:manual?'manual':'ai'}
      }
      return {}
    }
    check(token,h?.level,read,manual)
    if(!manual && h?.token!==token)throw Error('分工已变化，请重新分配。')
    const backup=manual?null:h?.backup
    if(backup&&check(backup,h.level,read).cost==='高')throw Error('备用模型消耗过高。')
    const upgrade=!manual && b.retry!==false && b.reviewer && token!==b.reviewer && h?.upgrade
    if(upgrade)check(upgrade,h.level,read)
    const whyText = manual ? '用户固定分工，保留指定模型。' : (typeof h?.reason === 'string' && h.reason.trim() ? h.reason : read ? '按规则独立复核' : '按规划自动分配')
    const upgradeReasonText = typeof h?.upgradeReason === 'string' && h.upgradeReason.trim() ? h.upgradeReason : '复核未通过时自动升级'
    const backupReasonText = typeof h?.backupReason === 'string' && h.backupReason.trim() ? h.backupReason : '主模型不可用时备用'
    return {habit:!manual&&h?.habit===true?'1':null,upgrade:upgrade||null,upgrade_reason:upgrade?encodeURIComponent(titleOf(upgradeReasonText)).replaceAll('-','%2D'):null,planned:manual?'manual':'ai',why:encodeURIComponent(titleOf(whyText)).replaceAll('-','%2D'),
      backup:backup||null,backup_reason:backup?encodeURIComponent(titleOf(backupReasonText)).replaceAll('-','%2D'):null}
  }
  const lines = identify(plan, [origin])
  const old=b.pendingId?branch(plan,b.pendingId):null
  if(old && (old.stamp!==b.stamp || old.children.some(n=>n.meta.run || n.meta.status)))throw Error('待办已更新，请重新打开')
  const uid = b.pendingId || usageId || randomUUID()
  const focused=smart&&b.steps.length===1&&!b.steps[0].hint?.workItems?.length&&!b.steps[0].hint?.items?.length&&
    !risk&&!integration&&!refBody&&!body&&!b.planIds?.length&&localDraft(b)?.steps.length===1&&b.steps[0].title===title
  const canDelegate=smart&&!solo&&!engine.folder&&settings.maxSubtasks>0&&!b.readOnly&&!readIntent(request)&&b.modeKind!=='plan'
  const rows = [
    patchLine('- ' + title, {
      kind: 'group',
      uid,
      goal: '1', tag:old?.node.meta.tag || null,
      submission:ticket?.submission||null,
      review_pending:needsReview&&!b.reviewer?'1':null,
      required_review:needsReview?(distinct?'distinct':'independent'):null,
      discussion: /^[a-f0-9-]{36}$/.test(b.discussionId||'')?b.discussionId:old?.node.meta.discussion||null,
      original: original && original!==title ? encodeURIComponent(original).replaceAll('-','%2D') : null,
      // Record the maximum granted at creation. Runtime may narrow it further.
      conductor:canDelegate?'1':null,
      subtask_cap:canDelegate?String(Math.min(8,settings.maxSubtasks)):null,
      planner: smart && b.planner && b.planner===settings.planner ? b.planner : null,
      planner_choice: smart&&b.planner===settings.planner&&['manual','override','effort'].includes(b.plannerPicked)?b.plannerPicked:null,
      schema: modern?'2':null,
      self_check: modern&&autonomous?'1':null,
      delivery: deliveryType(request,[...checks,...b.steps.map(s=>s.title)])||null,
      criteria: modern?encodeURIComponent(JSON.stringify(checks)).replaceAll('-','%2D'):null,
      files:b.files || null,
      caption: caption(title, b.label),
      plans: [...new Set([b.discussionIds,b.planIds].flatMap(ids=>Array.isArray(ids)?ids:[]))].filter(id=>/^[a-f0-9-]{36}$/.test(id)).slice(-50).join(',')||null,
      agent: primary?'@'+primary:b.assignment,
      strict_goal:b.modeKind==='goal'?'1':null,
      max_retries: b.retry === false ? '0' : b.modeKind === 'goal' ? '3' : '1',
    }),
    ...(modern?[]:checks).map((check) =>
      patchLine('  - 约束：验收标准 · ' + check, {
        kind: 'constraint',
        uid: randomUUID(),
      }),
    ),
  ]
  const readOnly = b.modeKind === 'plan' ? true : (b.readOnly === true || readIntent(request))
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
    if (!modern && /^(约束|摘要|决策)[:：]/.test(name)) throw Error('请使用普通任务标题。')
    if(selfOnly&&step.assignment?.split('~')[0]!==selfToken.split('~')[0])throw Error('用户已要求主 Agent 自行完成，不能分配给其他执行模型。')
    if (step.assignment && !supportsVision(validate(step.assignment)) && vision)throw Error('图片步骤请使用支持视觉的 Codex 或 Claude Code 模型。')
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
        focused: focused ? '1' : null,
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
        route_mode: dynamic ? b.mode : null,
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
        review_source:userReview?'user':policyReview?'policy':b.reviewRequired?'agent':'optional',
        distinct:distinct?'1':null,
        review_policy:smart&&!distinct&&b.autoReview&&!b.reviewChosen&&!explicitReview&&!risk&&
          b.mode!=='quality'&&!b.files&&!b.reference&&!b.origin?'adaptive':null,
        choice:b.reviewChosen&& !b.autoReview?'explicit':null,
        ...confirmed(b.reviewer,b.review,!b.autoReview,true),
        ...(auto &&
        (smart||b.autoReview) &&
        pool.includes(agentOf(b.reviewer, engine.commands))
          ? {
              route_mode: b.mode,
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
    ticket.beforeSave?.()
  }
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

export function verification(run) {
  if (!run.steps.some((step) => step.goal)) return
  const reviewTree = run.snapshots?.at(-1)?.reviewTree
  const checks = (run.snapshots || [])
    .flatMap(t => (t.activities||[]).filter(a=>a.kind==='命令').map(a=>({...a, tree:t.tree})))
    .filter(a=>a.kind==='命令' && isTest(a.label))
     .map(({ label, status, tree, exitCode }) => ({ label:checkLabel(label), status, exitCode,
      version: !tree || !reviewTree ? null : tree===reviewTree ? '本轮结束时与复核版本一致' : '旧版本'
    }))
  const reviewer =
    run.steps.at(-1)?.review && run.index === run.steps.length - 1
      ? run.steps.at(-1)
      : null
  return {
    checks,
    process:run.processAudit,
    visual:run.layoutAudit,
    retries: run.retries || 0,
    review: run.status==='blocked' && run.verificationIssue ? run.verificationIssue
      : run.status==='blocked' && run.snapshots?.at(-1)?.verdict?.reason ? run.snapshots.at(-1).verdict.reason
      : run.snapshots?.at(-1)?.verdict?.state==='NOTE' ? '成品检查通过，部分过程未核实'
      : !reviewer
      ? run.status === 'merged' || run.status === 'completed'
        ? '已确认交付'
        : '待人工核对'
      : run.status === 'blocked' && /缺少当前版本的测试证据/.test(run.error || '')
        ? '测试未验证，需补充证据'
      : run.status === 'blocked' && /测试.*来自旧版本/.test(run.error || '')
        ? '测试已过期，需重新验收'
      : run.status === 'blocked' && /存在未通过的测试命令/.test(run.error || '')
        ? '测试失败，需重新验收'
      : run.status === 'blocked' && /复核期间/.test(run.error || '')
        ? '文件已变更，需重新验收'
      : reviewer.localReview
        ? '实测通过（未触发独立复核）'
      : reviewer.skippedReview
        ? '待人工核对'
      : /VERDICT:\s*PASS\s*$/i.test(reviewer.last || '')
          ? run.processAudit?.names.length?'交付复核通过，过程限制未完全核实':'模型复核通过'
          : /VERDICT:\s*(?:REJECT|REWORK)\s*$/i.test(reviewer.last || '')
            ? '模型复核未通过'
            : '复核未完成',
  }
}
