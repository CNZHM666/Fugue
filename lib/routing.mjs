import { effortChoice, isCorrection, learnedPick, topicOf } from './learning.mjs'
import {typoRequest,simpleConversion} from './intent.mjs'

// Pure, deterministic policy shared by the plan preview and the executor.
export const modes = {
  balanced: '均衡',
  quality: '优先质量',
  speed: '优先速度',
  economy: '节省额度',
}
export const defaultPreferences={quality:1,cost:1,speed:1,continuity:1,history:true,choices:true,projectFirst:true,expiring:true}
export const MODEL_DOMAINS=[
  {id:'ui',zh:'界面',en:'UI'},
  {id:'backend',zh:'后端',en:'Backend'},
  {id:'test',zh:'测试',en:'Testing'},
  {id:'docs',zh:'文档',en:'Docs'},
  {id:'review',zh:'复核',en:'Review'},
]
const VALID_STRENGTH_DOMAINS=new Set(['ui','backend','test','docs','review','general','plan'])

export function modelFamily(protocol,model){
  const id=String(model||'').toLowerCase()
  if(/claude.*opus|opus/i.test(id))return 'claude-opus'
  if(/claude.*sonnet|sonnet/i.test(id))return 'claude-sonnet'
  if(/claude.*haiku|haiku/i.test(id))return 'claude-haiku'
  if(/gemini.*flash|flash/i.test(id))return 'gemini-flash'
  if(/gemini/i.test(id))return 'gemini-pro'
  if(/astra/i.test(id))return 'gpt-astra'
  if(/luna/i.test(id))return 'gpt-luna'
  if(/sol/i.test(id))return 'gpt-sol'
  if(/codex|gpt-[56]|o[134]-/i.test(id))return 'gpt-codex'
  if(/deepseek/i.test(id))return 'deepseek'
  if(/grok/i.test(id))return 'grok'
  if(/qwen/i.test(id))return 'qwen'
  if(/kimi/i.test(id))return 'kimi'
  if(/glm/i.test(id))return 'glm'
  return String(protocol||'generic').toLowerCase()
}

const FAMILY_PRIORS={
  'claude-sonnet':{ui:3,docs:2,backend:1,review:1},
  'claude-opus':{ui:3,backend:2,docs:2,review:2},
  'claude-haiku':{docs:2,review:1},
  'gpt-codex':{backend:3,test:3,review:2},
  'gpt-sol':{backend:2,test:3,review:2},
  'gpt-astra':{backend:3,test:2,review:2},
  'gpt-luna':{docs:2,review:2,test:1},
  'gemini-pro':{docs:3,ui:2,review:1},
  'gemini-flash':{docs:2},
  deepseek:{backend:2,test:2},
  grok:{backend:2,docs:2},
}

export function familyPrior(protocol,model,domain,role='work'){
  const fam=modelFamily(protocol,model)
  const map=FAMILY_PRIORS[fam]
  if(!map)return 0
  const key=role==='review'?'review':domain
  return map[key]||0
}

export function priorDomainsFor(protocol,model){
  const map=FAMILY_PRIORS[modelFamily(protocol,model)]||{}
  return Object.entries(map).filter(([,v])=>v>=2).map(([k])=>k)
}

export function strengthEntry(modelStrengths,protocol,agent,model){
  if(!modelStrengths||typeof modelStrengths!=='object')return null
  const keys=[
    model&&agent?`${agent}:${model}`:'',
    model&&protocol?`${protocol}:${model}`:'',
    model||'',
    agent||'',
  ].filter(Boolean)
  for(const k of keys){
    const hit=modelStrengths[k]
    if(hit&&typeof hit==='object')return hit
  }
  return null
}

function sanitizeStrength(value){
  if(!value||typeof value!=='object')return null
  const prefer=[...new Set((Array.isArray(value.prefer)?value.prefer:[]).filter(d=>VALID_STRENGTH_DOMAINS.has(d)))]
  const avoid=[...new Set((Array.isArray(value.avoid)?value.avoid:[]).filter(d=>VALID_STRENGTH_DOMAINS.has(d)&&!prefer.includes(d)))]
  const note=typeof value.note==='string'?value.note.replace(/[\r\n]+/g,' ').trim().slice(0,160):''
  if(!prefer.length&&!avoid.length&&!note)return null
  return {
    ...(prefer.length?{prefer}:{}),
    ...(avoid.length?{avoid}:{}),
    ...(note?{note}:{}),
  }
}

// Exclusions apply across accounts on the same platform. Unknown defaults
// cannot be used to bypass an exclusion when a CLI omits its model name.
export function modelExcluded(settings,protocol,model){
  const list=(settings?.preferences??settings)?.excludedModels
  if(!Array.isArray(list)||!list.length||!protocol)return false
  const prefix=protocol.toLowerCase()+':'
  return model?list.includes(prefix+model.toLowerCase()):list.some(key=>key.startsWith(prefix))
}
export function inheritedAgent(settings){
  return settings?.inheritAccount!==false && settings?.planner?.match(/^@([\w-]+)/)?.[1] || ''
}
export function updatePreferences(current,patch,agents,now=Date.now()){
  if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('无效的调度偏好')
  const next={...current}
  for(const [key,value] of Object.entries(patch)){
    if(key==='mode'&&Object.hasOwn(modes,value))next.mode=value
    else if(key==='reset'&&value===true)Object.assign(next,defaultPreferences,{mode:'balanced',accounts:{},models:{},modelStrengths:{}})
    else if(key==='exclusion'&&typeof value?.key==='string'&&/^[\w-]+:[\p{L}\p{N}][\p{L}\p{N} ._:/+()@-]{0,159}$/u.test(value.key)&&typeof value.exclude==='boolean'){
      const list=new Set(next.excludedModels||[])
      const id=value.key.toLowerCase()
      if(value.exclude)list.add(id)
      else list.delete(id)
      next.excludedModels=[...list]
    }
    else if(key==='forget'&&value===true)next.since=now
    else if(key==='account'&&agents.includes(value?.id)&&['normal','preferred','backup'].includes(value.priority)){
      next.accounts={...next.accounts,[value.id]:value.priority}
    }else if(key==='model'&&agents.includes(value?.id)&&typeof value.model==='string'&&value.model.length<=180&&!/[\r\n]/.test(value.model)){
      next.models={...next.models,[value.id]:value.model}
    }else if(key==='modelStrength'&&typeof value?.key==='string'&&value.key.trim()&&value.key.length<=180&&!/[\r\n]/.test(value.key)){
      const id=value.key.trim()
      const map={...(next.modelStrengths||{})}
      if(value.reset===true){
        delete map[id]
      }else{
        const clean=sanitizeStrength(value)
        if(clean)map[id]=clean
        else delete map[id]
      }
      next.modelStrengths=map
    }else if(Object.hasOwn(defaultPreferences,key)&&(typeof defaultPreferences[key]==='boolean'?typeof value==='boolean':[0,1,2].includes(value)))next[key]=value
    else throw Error('无效的调度偏好：'+key)
  }
  return next
}
export const supportsReadOnly = (protocol) =>
  ['codex', 'claude', 'antigravity'].includes(protocol)
export const supportsVision = (protocol) =>
  ['codex', 'claude'].includes(protocol)
export function recommendedEffort(
  protocol,
  supported = [],
  level = 'medium',
  mode = 'balanced',
  review = false,
  escalate = false,
) {
  if (!['codex', 'claude'].includes(protocol)) return undefined
  const list = Array.isArray(supported) && supported.length ? supported : ['low', 'medium', 'high']
  const lowCost = typeof process !== 'undefined' && process.env?.FUGUE_LOW_COST_TEST === '1'
  let target = 'medium'
  if (lowCost) target = 'low'
  else if (escalate || (level === 'high' && mode !== 'economy') || (review && mode === 'quality'))
    target = 'high'
  else if (level === 'low' || mode === 'economy' || mode === 'speed')
    target = 'low'
  if (list.includes(target)) return target
  if (target === 'low') return list.find((x) => ['minimal', 'low', 'medium'].includes(x))
  if (target === 'high') return list.find((x) => ['high', 'medium'].includes(x))
  return list.find((x) => ['medium', 'low', 'high'].includes(x))
}
export function describe(title, hint = {}) {
  let domain = /按钮|圆角|配色|侧栏|侧边栏|工具栏|欢迎页|选中态|下拉|导航栏|输入框|界面|前端|页面|布局|样式|图标|弹窗|深色|浅色|视觉|动画|组件|svg|css|react|vue|html|ui\b/i.test(title)
    ? 'ui'
    : /测试|复核|审查|审阅|回归|排错|调试|报错|校验|test|review|debug|spec\b/i.test(title)
      ? 'test'
      : /文案|注释|文档|总结|分析|方案|对比|调研|readme|docs/i.test(title)
        ? 'docs'
        : /托盘|任务栏|桌面应用|electron|tauri|数据库|后端|接口|服务|进程|打包|构建|配置|权限|调度|引擎|脚本|api|sql|server|cli\b/i.test(title)
          ? 'backend'
          : 'general'
  const hard =
    /架构|重构|迁移|并发|权限|安全|支付|鉴权|auth|migration|refactor|security/i.test(
      title,
    )
  const paths=new Set(title.match(/[-\p{L}\p{N}_.]+\.(?:csv|tsv|txt|md|json|html?|css|js|ts|py|ya?ml)\b/giu)||[])
  const broad=!simpleConversion(title,paths)&&(/跨表|多表|批量|大文件|百万|流式|算法|服务|可视化|跨模块|安装依赖|多文件|全项目|全仓|联调/.test(title)||paths.size>2)
  const simpleData=!broad&&paths.size>0&&/汇总|合计|排序|升序|降序|去重|转换格式|替换文案|修改标题|调整字号|更正拼写/.test(title)
  let level = hard||/跨模块|跨服务|全栈重构|多模块联调/.test(title)
    ? 'high'
    : simpleData || !broad&&(typoRequest(title)||/文案|格式化|注释|formatting/i.test(title))
      ? 'low'
      : 'medium'
  if (hint.title === title) {
    if (['high', 'medium', 'low'].includes(hint.level))
      level = hint.level
    if (['ui', 'test', 'backend', 'docs', 'general'].includes(hint.domain))
      domain = hint.domain
  }
  return { level, domain }
}
export function allowance(data, now = Date.now()) {
  const windows = [data?.primary, data?.secondary].filter(
    (w) =>
      w &&
      Number.isFinite(w.usedPercent) &&
      w.usedPercent >= 0 &&
      w.usedPercent <= 100 &&
      (w.resetsAt == null ||
        (Number.isFinite(w.resetsAt) && w.resetsAt * 1000 > now)),
  )
  if (!windows.length) return null
  const worst = windows.sort(
    (a, b) =>
      b.usedPercent - a.usedPercent || (b.resetsAt || 0) - (a.resetsAt || 0),
  )[0]
  return {
    remaining: 100 - worst.usedPercent,
    reset: worst.resetsAt ? worst.resetsAt * 1000 : null,
    at: now,
  }
}
// Match against all known groups before checking freshness. An expired
// model group must never borrow the remaining quota of another group.
export function modelGroup(windows, model) {
  const normalize = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const key = normalize(model)
  if (!key) return
  const family = key.match(/gemini|claude|gpt|orchestrator/)?.[0]
  const exact = windows.filter(w => w.description?.split(/[:,]/).some(name => normalize(name) === key))
  const matches = exact.length ? exact : windows.filter(w =>
    family && normalize(w.group + ' ' + w.description).includes(family))
  const names = new Set(matches.map(w => w.group).filter(Boolean))
  if (names.size === 1) return [...names][0]
}
export function quotaOf(resource, now = Date.now(), model = '') {
  if (resource.blockedUntil > now)
    return { blocked: true, reset: resource.blockedUntil }
  if (resource.windows?.length) {
    let active = resource.windows.filter(
      (w) =>
        !(w.reset && w.reset <= now) &&
        (now - w.at <= 300000 || (w.remaining === 0 && w.reset)),
    )
    if (resource.protocol === 'antigravity') {
      const group = modelGroup(resource.windows,model)
      if (group) {
        if(resource.cooldowns?.[group]>now)return {blocked:true,group}
        active = active.filter(w => w.group === group)
      }
      else if (model && resource.windows.some(w => w.group)) return { blocked: true }
      else if (new Set(resource.windows.map((w) => w.group)).size > 1)
        return {
          blocked: active.some(
            (w) =>
              w.remaining === 0 ||
              w.count === 0 ||
              resource.cooldowns?.[w.group] > now,
          ),
        }
    }
    if (
      active.some((w) => w.count === 0 || resource.cooldowns?.[w.group] > now)
    )
      return { blocked: true }
    const measured = active.filter((w) => Number.isFinite(w.remaining))
    const worst = [...measured].sort((a, b) => a.remaining - b.remaining)[0]
    if (!worst) return {}
    const shortWindow = measured.find((w) =>
      /^(?:5h|1h|hourly|session|主要窗口)$/i.test(String(w.window || '')) ||
      (w.reset && w.reset > now && w.reset - now <= 6 * 3600000),
    )
    const longWindow = measured.find((w) =>
      /weekly|7d|week|次要窗口|月/i.test(String(w.window || '')) ||
      (w !== shortWindow && w.reset && w.reset - now > 24 * 3600000),
    )
    return {
      ...worst,
      blocked: worst.remaining === 0,
      ...(shortWindow ? { shortWindow } : {}),
      ...(longWindow ? { longWindow } : {}),
    }
  }
  const q = resource.quota
  if (
    !q ||
    (q.reset && q.reset <= now) ||
    (now - q.at > 300000 && !(q.remaining === 0 && q.reset))
  )
    return {}
  return { ...q, blocked: q.remaining === 0 }
}
export function classifyError(message) {
  if (
    /quota exceeded|usage.limit|quota exhausted|额度已用尽|用量已达上限|rate.limit|429\b|RESOURCE_EXHAUSTED|too many requests|insufficient_quota|额度用尽|用量上限|hit your .*limit/i.test(
      message,
    )
  )
    return 'limit'
  if (
    /ECONNRESET|ETIMEDOUT|timed out|service unavailable|connection reset|server overloaded|temporarily unavailable|UNAVAILABLE|DEADLINE_EXCEEDED|\b50[234]\b|capacity|overloaded|没有返回文本结果|长时间无响应|超时/i.test(
      message,
    )
  )
    return 'temporary'
  return ''
}
// Role samples are independent of the task/domain buckets: rejecting a bad
// delivery is a valid review, not a failed coding attempt.
export function learnable(turn){
  return !turn.validationCorrection&&!turn.failureSource&&!turn.sessionExpired&&!['unverified','blocked','cancelled','interrupted'].includes(turn.outcome)
}
// Cache reads are already included in total. Missing/invalid readings do
// not earn a discount. Quota measurements stay separate from token counts.
function cacheReads(turn,total){
  const read=turn.meter?.reduce((n,m)=>n+(Number.isSafeInteger(m.read)&&m.read>=0&&
    m.read<=m.total&&m.read<=(m.input??m.total)?m.read:0),0)
  return read>0&&read<=total?read:0
}
function uncached(stats){
  const {tokens,cached}=stats
  return Number.isFinite(cached)&&cached>=0&&cached<=tokens?tokens-cached:tokens
}
export function turnRole(run,t){
  const step=run.steps?.[t.index]
  if(t.phase==='review'||t.role==='review'||step?.review)return 'review'
  return t.phase==='analysis'||step?.readOnly?'analysis':'work'
}
export function roleHistory(runs,plans=[]){
  const result={}
  function record(t,role,ok){
    const model=t.model||t.meter?.[0]?.model
    if(!model||!t.agent)return
    const key=JSON.stringify([t.agent,model,role])
    const p=result[key]??={count:0,wins:0,ms:0,tokens:0,metered:0}
    if(p.count>=24)return
    p.count++
    if(t.kind==='adjust'||t.rework)p.extra=(p.extra||0)+1
    if(ok)p.wins++
    p.ms+=Math.min(3600000,Math.max(0,t.elapsed||0))
    const tokens=t.tokens??(t.meter?.length?t.meter.reduce((n,m)=>n+m.total,0):null)
    if(Number.isFinite(tokens)&&tokens>0){
      p.tokens+=tokens;p.metered++
      p.cached=(p.cached||0)+cacheReads(t,tokens)
    }
  }
  for(const plan of plans.slice(-120).reverse())
    if(typeof plan.validPlan==='boolean')record(plan,'plan',plan.validPlan)
  for(const run of [...runs].sort((a,b)=>b.created-a.created).slice(0,120)){
    for(const t of [...(run.snapshots||[])].reverse()){
      if(!learnable(t)||!['ok','rework','failed','rejected','unverified','blocked'].includes(t.outcome))continue
      const role=turnRole(run,t)
      record(t,role,t.outcome==='ok'||(role==='review'&&t.outcome==='rejected'))
    }
  }
  return result
}

// Match similar delivery paths, without storing prompts or project paths.
export function deliveryClass(title,domain,level,steps,review,planning){
  const kind=/调试|排错|修复.*(?:bug|故障|异常)|debug/i.test(title)?'debug':
    /重构|refactor/i.test(title)?'refactor':
    /审阅|审查|代码评审|code review/i.test(title)?'audit':
    /汇总|报表|[.]csv/i.test(title)?'data':domain
  return [kind,level,steps>3?'many':steps,review?'review':'self',planning?'planned':'local'].join('/')
}

const samplesFor=(resource,model,role,level,group)=>resource.costs?.[JSON.stringify([resource.agent,model,role,level,group||''])]
function estimatePoints(resource,stats,q){
  const s=stats?.[q.window]
  if(!s||s.count<4||s.positive<2||!Number.isFinite(q.remaining))return
  // Pending deliveries provide a price estimate only, never quality credit.
  const settled=s.count-(s.pending||0)
  if(settled>0&&(settled<4||s.wins<2))return
  const perSuccess=settled?(s.points-(s.pendingPoints||0))/s.wins:s.points/s.count
  const pressure=perSuccess/Math.max(1,q.remaining-(resource.reserve||0))
  return {window:q.window,perSuccess,count:s.count,pressure}
}
export function observedPoints(resource,model,role,level,q){
  return estimatePoints(resource,samplesFor(resource,model,role,level,q.group),q)
}
function windows(q){
  return [...new Map([q,q.shortWindow,q.longWindow].filter(Boolean).map(w=>[w.window,w])).values()]
}
// Show the source that actually affected ranking, keeping a delivery separate
// from its individual turns and never combining different reset windows.
function costEvidence(r,model,role,level,q,item,projection){
  if(r.preferences?.history===false)return {label:'历史学习已关闭'}
  const turns=samplesFor(r,model,role,level,q.group)
  const deliveries=item.delivery&&r.deliveries?.[JSON.stringify([r.agent,model,item.delivery,q.group||''])]
  const estimate=projection?.estimate
  const available=windows(q).filter(w=>Number.isFinite(w.remaining)&&w.window)
  const window=estimate?.window
  const observations=group=>Math.max(0,...available.map(w=>group?.[w.window]?.count||0))
  const history=r.roles?.[JSON.stringify([r.agent,model,role])]
  const name={analysis:'分析',work:'执行',review:'复核',plan:'规划'}[role]
  const summary=[history&&name+'成功 '+history.wins+'/'+history.count,
    '单次调用 '+observations(turns)+' 次',item.delivery&&'完整交付 '+observations(deliveries)+' 次（含重试）'].filter(Boolean).join(' · ')
  const sample=window&&(projection.total?deliveries:turns)?.[window]
  if(!sample){
    const best=available.flatMap(w=>[turns?.[w.window],deliveries?.[w.window]]).filter(Boolean).sort((a,b)=>b.count-a.count)[0]
    const count=best?.count||0
    const why=!available.length?'没有有效额度读数':!count?'暂无同类样本':
      count<4?'至少需要 4 次观测':best.positive<2?'实际下降不足 2 次':'已结算或成功样本不足'
    return {count,summary,label:'额度观测 '+count+' 次 · '+why+'，未用于估算'}
  }
  const {count,wins,positive,pending=0}=sample
  const settled=count-pending
  // A qualitative sample-size indicator, not a probability or another score.
  const support=Math.min(settled,positive*2,wins*2)
  const confidence=!settled?'待确认':support>=16?'较高':support>=8?'中等':'有限'
  const source=projection.total?'同类交付':'同类调用'
  const period=window==='weekly'?'每周':window==='5h'?'5H':window
  const detail=settled?settled+' 次已结算，成功 '+wins+' 次':'尚未结算，仅估算用量'
  return {count,summary,confidence,window,label:source+' · '+period+' 额度观测 '+count+' 次 · 可信度'+confidence,
    detail:detail+'。额度实际下降 '+positive+' 次。按样本量分档，已结算、下降和成功记录分别达到 8/4/4 次为中等，16/8/8 次为较高。'}
}

// Compare the tightest projected window. Never add percentages from two windows.
function pressureFor(r,model,role,level,q,item){
  const full=item.delivery&&r.deliveries?.[JSON.stringify([r.agent,model,item.delivery,q.group||''])]
  let worst
  for(const w of windows(q)){
    const total=estimatePoints(r,full,w)
    const single=observedPoints(r,model,role,level,w)
    const estimate=total||single
    const planned=item.demand?.get(budgetKey(r,w))||0
    if(!estimate&&!planned)continue
    const headroom=Math.max(0,w.remaining-(r.reserve||0))
    const demand=planned+(estimate?.perSuccess||0)
    const pressure=demand/Math.max(1,headroom)
    if(!worst||pressure>worst.pressure)worst={estimate,total,pressure,shortfall:demand>0&&demand>=headroom}
  }
  return worst
}
function budgetKey(r,q){
  return JSON.stringify([[r.agent,...(r.sharedWith||[])].sort(),q.group||'',q.window])
}

export function plannedDemand(units,resources){
  const demand=new Map()
  for(const {token,role='work',level='medium'} of units){
    const [agent,raw]=String(token||'').slice(1).split(':')
    const resource=resources.find(r=>r.agent===agent)
    if(!resource||!raw)continue
    let model
    try{model=decodeURIComponent(raw.split('~')[0])}catch{continue}
    const q=quotaOf(resource,Date.now(),model)
    for(const w of windows(q)){
      const estimate=observedPoints(resource,model,role,level,w)
      if(!estimate)continue
      const key=budgetKey(resource,w)
      demand.set(key,(demand.get(key)||0)+estimate.perSuccess)
    }
  }
  return demand
}
// Use the same quota windows and shared-account demand for every launch surface.
export function taskForecast(steps,readOnly,review,resources){
  const units=steps.filter(s=>!s.skip).map(s=>({
    token:s.assignment||s.hint?.token||s.token,
    role:readOnly||s.permission==='readonly'?'analysis':'work',
    level:s.hint?.level||s.level
  }))
  if(review?.token)units.push({token:review.token,role:'review',level:review.level})
  return forecast(units,resources)
}

export function forecast(units,resources){
  const calls=units.length
  let tokens=0,known=0,low=false,priced=0
  const byAccount=new Map()
  const demand=new Map()
  for(const {token,role,level='medium'} of units){
    const [agent,raw]=String(token||'').slice(1).split(':')
    let model
    try{model=decodeURIComponent(raw?.split('~')[0]||'')}catch{continue}
    const resource=resources.find(r=>r.agent===agent)
    if(!resource)continue
    const p=resource.roles?.[JSON.stringify([agent,model,role])]
    if(p?.metered>=3){known++;tokens+=Math.round(p.tokens/p.metered*(1+Math.min(1,(p.extra||0)/Math.max(1,p.count-(p.extra||0)))))}
    const q=quotaOf(resource,Date.now(),model)
    const family=[agent,...(resource.sharedWith||[])].sort().join(',')+'|'+(q.group||'')
    const count=(byAccount.get(family)||0)+1
    byAccount.set(family,count)
    let sampled=false
    for(const w of windows(q)){
      const estimate=observedPoints(resource,model,role,level,w)
      if(!estimate)continue
      sampled=true
      const key=budgetKey(resource,w)
      demand.set(key,(demand.get(key)||0)+estimate.perSuccess)
      if(demand.get(key)>=w.remaining-(resource.reserve||0))low=true
    }
    if(sampled)priced++
    if(q.blocked||q.remaining!=null&&q.remaining<=(resource.reserve||0)+Math.min(20,5*count))low=true
  }
  return {calls,estimatedTokens:known===calls&&known?tokens:null,low,priced}
}

export function pendingUnits(run,exclude){
  return run.steps.slice(run.index).filter(s=>!s.integrated&&s!==exclude).map(s=>({
    token:s.model?'@'+s.agent+':'+encodeURIComponent(s.model):s.routing?.confirmed||'@'+s.agent,
    role:s.review?'review':s.readOnly?'analysis':'work',level:s.routing?.level||'medium'
  }))
}

export function remainingBudget(run,resources){
  const units=pendingUnits(run)
  return {...forecast(units,resources),pendingReviews:units.filter(u=>u.role==='review').length}
}

export function statsFor(runs, now = Date.now(), identity=agent=>agent) {
  const stats = {}
  for (const run of [...runs]
    .sort((a, b) => b.created - a.created)
    .slice(0, 120)) {
    const snapshots = run.snapshots || []
    const followupByStep = new Map(),corrected=new Set(),previous=new Map()
    for (const snap of snapshots) {
      if (snap?.kind === 'followup') {
        if(isCorrection(snap.user)&&previous.has(snap.index))corrected.add(previous.get(snap.index))
        followupByStep.set(snap.index, (followupByStep.get(snap.index) || 0) + 1)
      }
      if(snap?.outcome==='ok')previous.set(snap.index,snap)
    }
    const runDiscarded = run.status === 'discarded' || !!run.restored || !!run.undone
    const creditedFollowup = new Set()
    for (const turn of [...snapshots].reverse()) {
      const { outcome, domain, agent, elapsed } = turn
      const model=turn.model||turn.meter?.[0]?.model
      if (!learnable(turn)||!domain || !['ok', 'failed', 'rework'].includes(outcome)) continue
      // The shared domain history describes execution only. Analysis and
      // review have their own denominators even for the same model/domain.
      if(turnRole(run,turn)!=='work')continue
      const key = JSON.stringify([identity(agent), model || '', domain])
      const s = (stats[key] ??= {
        count: 0,
        wins: 0,
        ms: 0,
        tokens: 0,
        metered: 0,
        cached: 0,
        reused: 0,
        levels: {},
        profiles: {},
        rework: 0,
        accepted: 0,
        followups: 0,
        discarded: 0,
        decayedCount: 0,
        decayedWins: 0,
        decayedAccepted: 0,
        lastTime: 0,
      })
      if (s.count >= 24) continue
      const ts = turn.time || run.updated || run.created || now
      const ageDays = Math.max(0, (now - ts) / 86400000)
      const decay = Math.max(0.25, Math.pow(0.5, ageDays / 30))
      const billed=turn.tokens ?? turn.meter?.reduce((sum,m)=>sum+m.total,0)
      if (Number.isFinite(billed) && billed>=0) {
        s.metered++
        s.tokens += billed
        s.cached+=cacheReads(turn,billed)
      }
      if (turn.session) s.reused++
      const level = turn.decision?.level
      if (['low','medium','high'].includes(level)) {
        const bucket = s.levels[level] ??= {count:0,wins:0}
        if (turn.effort && turn.role) {
          const key=JSON.stringify([level,turn.role,turn.effort])
          const p=s.profiles[key]??={count:0,wins:0,ms:0,metered:0,tokens:0}
          p.count++
          if(outcome==='ok')p.wins++
          p.ms+=Math.min(3600000,elapsed||0)
          if(Number.isFinite(billed)&&billed>=0){
            p.tokens+=billed;p.metered++
            p.cached=(p.cached||0)+cacheReads(turn,billed)
          }
        }
        bucket.count++
        if (outcome === 'ok') bucket.wins++
      }
      s.count++
      s.decayedCount += decay
      if (ts > s.lastTime) s.lastTime = ts
      if (outcome === 'ok') {
        s.wins++
        s.decayedWins += decay
        if (run.status === 'merged' && !run.restored && !run.undone) {
          s.accepted++
          s.decayedAccepted += decay
        }
        if (runDiscarded) s.discarded++
        if(corrected.has(turn))s.corrections=(s.corrections||0)+1
        const fKey = `${run.id}:${turn.index}`
        if (!creditedFollowup.has(fKey) && turn.kind !== 'followup') {
          const fCount = followupByStep.get(turn.index) || 0
          if (fCount > 0) {
            s.followups += fCount
            creditedFollowup.add(fKey)
          }
        }
      }
      if (outcome === 'rework') s.rework++
      s.ms += Math.min(3600000, elapsed || 0)
    }
  }
  return stats
}
// Only numeric aggregates leave the source project. Unknown model aliases stay local.
export function sharedHistory(engines,since=0,now=Date.now()) {
  const totals={}
  for(const e of engines) {
    for(const [key,record] of Object.entries(statsFor([...e.runs.values()].filter(r=>!since||r.created>=since), now))) {
      const [agent,model,domain]=JSON.parse(key)
      if(!model||!['ui','backend','test','docs','general'].includes(domain))continue
      const protocol=e.commands?.[agent]?.protocol||agent
      const keys=[
        JSON.stringify([protocol,model,domain]),
        JSON.stringify([protocol,'family:'+modelFamily(protocol,model),domain]),
      ]
      for(const targetKey of keys){
        const bucket=totals[targetKey]??={count:0,wins:0,accepted:0,rework:0}
        for(const field of ['count','wins','accepted','rework'])bucket[field]+=(record[field]||0)
        if(record.followups)bucket.followups=(bucket.followups||0)+record.followups
        if(record.discarded)bucket.discarded=(bucket.discarded||0)+record.discarded
      }
    }
  }
  return totals
}

export function overrideSignal(overrides,agent,model,domain,now=Date.now()){
  if(!Array.isArray(overrides)||!overrides.length||!model)return {score:0,picked:0,replaced:0}
  let picked=0, replaced=0
  for(const o of overrides){
    if(o.domain!==domain)continue
    const ageDays=Math.max(0,(now-(o.time||now))/86400000)
    const decay=Math.max(0.25,Math.pow(0.5,ageDays/30))
    const sameTo=(!o.toAgent||o.toAgent===agent)&&o.toModel===model
    const sameFrom=(!o.fromAgent||o.fromAgent===agent)&&o.fromModel===model
    if(sameTo)picked+=decay
    else if(sameFrom)replaced+=decay
  }
  const score=Math.min(12,picked*4.5)-Math.min(9,replaced*3.5)
  return {score,picked:Math.round(picked*10)/10,replaced:Math.round(replaced*10)/10}
}

export function learnedEffort(stats,protocol,supported,level,mode,review,escalate) {
  const base=recommendedEffort(protocol,supported,level,mode,review,escalate)
  if(!base || escalate || level==='high'|| !supported?.includes(base) ||
    (typeof process!=='undefined' && process.env?.FUGUE_LOW_COST_TEST==='1'))return base
  const score=effort=>{
    const p=stats?.profiles?.[JSON.stringify([level,review?'review':'work',effort])]
    if(!p||p.count<3)return
    const time=Math.min(1,p.ms/p.count/180000)
    const cost=p.metered>=3?Math.min(1,uncached(p)/p.metered/64000):0.5
    return (p.wins+1)/(p.count+2)-time*(mode==='speed'?0.2:0.04)-cost*(mode==='economy'?0.2:0.04)
  }
  const baseline=score(base)
  if(baseline==null)return base
  let best=base, threshold=baseline+0.08
  for(const effort of supported){
    if(!['low','medium','high'].includes(effort))continue
    const value=score(effort)
    if(value>threshold){best=effort;threshold=value}
  }
  return best
}
// Estimated non-cached tokens per success, smoothed for small samples. Never a price.
export function expectedTokens(stats) {
  if (!stats?.metered) return 0
  const average = uncached(stats) / stats.metered
  return Math.round(average * (stats.count + 4) / (stats.wins + 4))
}

// Preview eligible alternatives with the same filters and scoring as execution.
export function compareRoutes(item,resources,settings,mode,prior='',now=Date.now()){
  const exclusions=new Map()
  const {level}=describe(item.title,item.hint)
  const eligible=[]
  for(const r of resources){
    const models=[]
    for(const model of r.models?.length?r.models:['']){
      const token='@'+r.agent+(model?':'+encodeURIComponent(model):'')
      const profile=capability(r,model),q=quotaOf(r,now,model)
      const row={...observedCost(r.stats,r.agent,model),model,protocol:r.protocol}
      const why=!r.available?(r.signedOut?'未登录':r.installed===false?'未检测到 CLI':'当前不可用'):
        (item.review||item.readOnly)&&!profile.read?'不支持只读':
        item.vision&&!profile.vision?'不支持图片':
        item.excludeModels?.includes(model)?'需不同模型复核':
        q.blocked?(q.remaining===0?'额度已用尽':'额度受限或冷却中'):
        r.reserve>0&&q.remaining==null?'预留已开启，额度未知':
        r.reserve>0&&q.remaining<=r.reserve?'已到额度预留线':
        modelExcluded(settings,row.protocol,row.model)?'已排除自动选择':
        !permitted(row,settings,mode,level)?'高消耗模型限制':''
      if(why)exclusions.set(token,why)
      else models.push(model)
    }
    if(models.length)eligible.push({...r,models})
  }
  const ranked=rankModels({...item,exclusions},eligible,mode,prior,now)
  return {ranked,exclusions}
}

export function choose(...args) {
  return rankModels(...args)[0]
}

// Protocol features come from the adapter. Unknown model families remain neutral.
export function capability(r, model) {
  const tier=/(?:-|_)(low|medium|high|xhigh)$/i.exec(model)?.[1]?.toLowerCase()
  const fast=tier?tier==='low':light(model)
  const deep=tier?['high','xhigh'].includes(tier):!fast && /astra|opus|pro\b|reasoning|thinking|max|large/i.test(model)
  return {tier,fast,deep,vision:supportsVision(r.protocol)&&!r.textOnly?.includes(model),
    read:supportsReadOnly(r.protocol),conductor:['claude','codex'].includes(r.protocol),
    efforts:r.efforts?.[model]||r.efforts?.default||[]}
}

export function rankModels(
  item,
  resources,
  mode = 'balanced',
  prior = '',
  now = Date.now(),
) {
  const { level, domain } = describe(item.title, item.hint)
  const topic=topicOf(item.subject||item.title,domain)
  const candidates = []
  for (const r of resources) {
    if (
      !r.available ||
      (item.review && !supportsReadOnly(r.protocol))
    )
      continue
    const options = r.models?.length ? r.models : ['']
    for (const model of options) {
      if(modelExcluded(r.preferences,r.protocol,model))continue
      const profile=capability(r,model)
      if((item.vision&&!profile.vision)||(item.readOnly&&!profile.read))continue
      const q = quotaOf(r, now, model)
      if (
        q.blocked ||
        (r.reserve > 0 && (q.remaining == null || q.remaining <= r.reserve))
      )
        continue
      const {tier,fast,deep}=profile
      const token =
        '@' + r.agent + (model ? ':' + encodeURIComponent(model) : '')
      const key=JSON.stringify([r.agent,model,domain])
      const work=!(item.review||item.planning||item.readOnly)
      const stats = work ? r.stats?.[key] : undefined
      const quality=work?r.modelStats?.[JSON.stringify([r.protocol,model,domain])]||stats:undefined
      const global=work ? r.globalStats?.[JSON.stringify([r.protocol,model,domain])] : undefined
      const famBucket=work ? r.familyStats?.[JSON.stringify([r.protocol,'family:'+modelFamily(r.protocol,model),domain])] : undefined
      const transfer=global?.count>=4
        ? ((global.wins/global.count-0.5)*12+((global.accepted||0)-(global.rework||0)-(global.discarded||0))/global.count*2)/(1+(stats?.count||0)/4)
        : famBucket?.count>=4
          ? ((famBucket.wins/famBucket.count-0.5)*8+((famBucket.accepted||0)-(famBucket.rework||0)-(famBucket.discarded||0))/famBucket.count*1.5)/(1+(stats?.count||0)/3)
          : 0
      const n = quality?.count || 0
      const role=item.review?'review':item.planning?'plan':item.readOnly?'analysis':'work'
      const domainKey=item.review?'review':item.planning?'plan':domain
      const userStrength=strengthEntry(r.modelStrengths,r.protocol,r.agent,model)
      const manualPrefer=!!userStrength?.prefer?.includes(domainKey)
      const manualAvoid=!!userStrength?.avoid?.includes(domainKey)
      const manualStrengthScore=manualPrefer?18:manualAvoid?-26:0
      const ov=overrideSignal(r.overrides,r.agent,model,domainKey,now)
      const coldPrior=manualPrefer||manualAvoid?0:familyPrior(r.protocol,model,domain,role)/(1+n/3)
      const pref=r.preferences||defaultPreferences
      const projection=pressureFor(r,model,role,level,q,item)
      const measured=projection?.estimate
      const shortfall=projection?.shortfall?32:0
      const quotaPenalty=measured?Math.min(24,projection.pressure*(mode==='economy'?100:mode==='quality'?24:55))*measured.count/(measured.count+3):0
      const observed=r.roles?.[JSON.stringify([r.agent,model,role])]
      const roleFit=observed?.count>=3?((observed.wins+1)/(observed.count+2)-0.5)*16-
        (mode==='speed'?6:2)*Math.min(1,observed.ms/observed.count/120000)-
        (!measured&&mode==='economy'&&observed.metered>=3?Math.min(6,uncached(observed)/observed.metered/10000):0):0
      const weight = n / (n + 4)
      const bucket = quality?.levels?.[level]
      const decayedRate = quality?.decayedCount > 0 ? quality.decayedWins / quality.decayedCount : (n ? quality.wins / n : 0.5)
      const success = bucket?.count >= 4
        ? (bucket.wins / bucket.count - 0.5) * 42 * bucket.count / (bucket.count + 4)
        : n ? (decayedRate - 0.5) * 42 * weight : 0
      const implicitPenalty = n >= 2
        ? (Math.min(6, ((quality.corrections || 0) / n) * 3.5) + Math.min(8, ((quality.discarded || 0) / n) * 10)) * weight
        : 0
      const duration = stats?.count ? Math.min(1.5, stats.ms / stats.count / 160000) * weight : 0
      const cost = fast ? -1 : deep ? 1 : 0
      const headroom = q.remaining == null ? -4 : (q.remaining - 50) * 0.24
      const fit =
        level === 'high'
          ? cost * 18
          : level === 'low'
            ? -cost * 18
            : tier === 'medium'
              ? 4
              : 0
      const usage = !measured && stats?.metered
        ? Math.min(1, expectedTokens(stats) / 64000) * weight
        : 0
      const bias =
        mode === 'quality'
          ? cost * 12
          : mode === 'speed'
            ? -cost * 8 - duration * 24
            : mode === 'economy'
              ? -cost * 12 + headroom * 0.7 - usage * 15
              : 0
      // Review routing uses fair cross-platform scoring (reliability, speed, cost, headroom, and distinct model diversity).
      const verification = 0
      // A low reasoning setting doesn't make every model equally economical.
      // Prefer lightweight models for routine text, and leave room for quota
      // pressure and observed performance to override this initial preference.
      const simple = level === 'low' || (level !== 'high' && domain === 'docs')
      const modelFit = r.protocol !== 'antigravity' ? 0 :
        /opus/i.test(model) && simple ? -12 :
        /sonnet/i.test(model) ? (simple ? -7 : level === 'high' || item.review ? 6 : 0) : 0
      const reliable = n >= 3 && quality.wins / n >= 0.8
      // Above three minutes the old duration score saturated. Compare
      // elapsed time per win as well for routine test work and reviews.
      const routine=(domain==='test'||item.review)&&level!=='high'&&!item.escalate&&mode!=='quality'
      const timing=item.review?observed:stats
      const testDelay=routine&&timing?.count>=3&&timing.wins>=2&&Number.isFinite(timing.ms)
        ? Math.min(12,Math.max(0,(timing.ms/timing.wins-45000)/45000))*(mode==='speed'?1.5:1) : 0
      const initialCost=routine&&!measured&&deep&&!reliable&&!(item.review&&observed?.count>=3)?7:0
      // Prefer a proven, efficient verifier on routine work only. Account
      // observations outrank token proxies, complex work keeps its quality bias.
      const routineCost=routine&&!measured&&observed?.metered>=4&&observed.wins>=3
        ?Math.min(8,uncached(observed)/observed.metered/6000):0
      const learnedCost = !measured && !item.review && level !== 'high' && mode !== 'quality' && reliable
        ? Math.min(8, (stats?.metered >= 3 ? expectedTokens(stats) / 4000 : 0) + duration * 6) * weight : 0
      const continuity = token === prior && !item.review && q.remaining > 15 &&
        level !== 'high' && (!n || reliable) && mode !== 'quality' ? 4 : 0
      // Prefer a different verifier when comparable options are available.
      const distinct = item.review && prior && model && prior.includes(':') &&
        prior.split(':')[1].split('~')[0]!==encodeURIComponent(model) ? 8 : 0
      const reserve = r.reserve || 0
      const pressure = q.remaining!=null && q.remaining <= reserve+5 ? 16 : 0
      const short = q.shortWindow || (q.reset > now && q.reset - now <= 90 * 60000 ? q : null)
      const long = q.longWindow
      const expiringMs = pref.expiring!==false && !shortfall && short && short.reset > now && short.reset - now <= 90 * 60000 &&
        short.remaining > reserve + 20 && (!long || long.remaining > reserve + 25)
        ? short.reset - now
        : 0
      const expiringMins = expiringMs ? Math.max(1, Math.round(expiringMs / 60000)) : 0
      const expiringBonus = expiringMs
        ? (12 + (1 - expiringMs / (90 * 60000)) * 10) *
          (mode === 'economy' ? 1.25 : mode === 'quality' ? 0.6 : 1)
        : 0
      const longPressure = long && long.remaining <= reserve + 15 ? 14 : 0
      const habit=manualAvoid||manualPrefer||n>=3&&decayedRate<.5?{score:0}:learnedPick(r,model,topic,role,level)
      const baseEffort = learnedEffort(quality,
        r.protocol,
        r.efforts?.[model] || r.efforts?.default,
        level,
        mode,
        item.review,
        item.escalate,
      )
      const effort=effortChoice(baseEffort,habit,profile.efforts,level,mode,item.escalate)
      const learnedStrength=effort&&effort!==baseEffort
      // Only break close calls when the engine can actually resume this session.
      const warm = continuity && item.reuse && effort === item.reuse.effort &&
        !pressure && !longPressure && !item.escalate && !r.busy
        ? Math.min(4,1+Math.floor(item.reuse.sharedChars/2000)) : 0
      const proposal=token===item.suggested?.split('~')[0]? (mode==='quality'?10:5):0
      const reference=token===item.referenceModel&&!item.review&&!item.planning&&
        !shortfall&&!pressure&&!longPressure&&q.remaining>15&&(!n||n<3||reliable)&&!r.busy?5:0
      const scale=key=>[0.45,1,1.65][pref[key]]??1
      const preferred=r.priority==='preferred'?9:0
      const preferredModel=model&&r.preferredModel===model?10:0
      const factors={
        '能力匹配':fit+modelFit+verification+distinct+coldPrior-(!model?(mode==='economy'?36:18):0),
        '调度策略':bias,
        '使用习惯':habit.score,
        '个人偏好':preferred+preferredModel+manualStrengthScore+ov.score,
        '交付记录':scale('quality')*(roleFit+transfer+success+(n?((quality.accepted||0)/n)*weight*6:0)-Math.min(8,(quality?.rework||0)*2)-implicitPenalty),
        '额度余量':headroom-pressure-longPressure-shortfall+expiringBonus,
        '历史消耗':-scale('cost')*(quotaPenalty+learnedCost+usage*(mode==='quality'?3:5)+routineCost),
        '执行速度':-scale('speed')*(duration*(mode==='quality'?3:6)+testDelay+(r.busy||0)*5),
        '上下文延续':scale('continuity')*(reference+warm+continuity),
        '规划建议':proposal,
        '档位偏好':cost*((scale('quality')-1)*9-(scale('speed')-1)*6-(scale('cost')-1)*9)-initialCost*scale('cost'),
      }
      const score=Object.values(factors).reduce((a,b)=>a+b,0)
      candidates.push({
        token,
        ...(habit.score||learnedStrength?{habit:true,learnedStrength:!!learnedStrength}:{}),
        score,factors,standby:r.priority==='backup',
        level,
        domain,
        fast,
        deep,
        effort,
        deliveryCost:projection?.total,
        ...(item.exclusions?{costEvidence:costEvidence(r,model,role,level,q,item,projection)}:{}),
        expiring: expiringBonus > 0,
        expiringMins,
        stats,
        remaining: q.remaining,
        window: q.window,
        group: q.group,
        at: q.at,
        reason: [
          habit.reason,learnedStrength?habit.effortReason:'',
          { low: '简单', medium: '常规', high: '复杂' }[level],
          domain &&
            { ui: '界面', backend: '后端', test: '验证', docs: '文档' }[domain],
          q.remaining != null
            ? '剩余 ' + Number(q.remaining.toFixed(2)) + '%'
            : '额度未知',
          q.group || '',
          expiringMins ? (short.window || '短窗') + ' ' + expiringMins + ' 分钟后重置，优先消化' : '',
          effort ? '思考强度 ' + effort : '',
          preferred?'优先账号':r.priority==='backup'?'备用账号':'',
          preferredModel?'偏好模型':'',
          manualPrefer?'手动设为擅长':manualAvoid?'手动设为避开':'',
          ov.score>=4?'近期常手动选用':'',
          proposal?'规划建议':'',
          reference?'沿用前序成果模型':'',
          measured?(projection.total?'同类任务每次交付约 ':'历史每次成功约 ')+measured.perSuccess.toFixed(2)+' 个百分点（'+measured.window+'，'+measured.count+' 次观测）':'',
          observed?.count>=3?'参考'+({plan:'规划',work:'执行',analysis:'分析',review:'复核'})[role]+'记录 '+observed.count+' 次':'',
          transfer?(global?.count>=4?'参考跨项目交付记录':'参考同家族历史'):'',
          warm ? '复用上一步会话' : continuity ? '延续上一步模型' : '',
          distinct ? '不同模型复核' : '',
          pressure ? '接近额度下限' : '',
          longPressure ? '保护周限额' : '',
          learnedCost ? '参考同类任务耗时和用量' : '',
          testDelay?'同类验证每次成功约 '+Math.round(timing.ms/timing.wins/1000)+' 秒':'',
          initialCost?'常规验证优先控制模型成本':'',
          n >= 3 ? '近期成功 ' + quality.wins + '/' + n : '',
        ]
          .filter(Boolean)
          .join(' · '),
        agent: r.agent,
        model,
      })
    }
  }
  const regular=candidates.filter(c=>!c.standby)
  const eligible=regular.length?regular:candidates
  const safe=mode!=='quality'&&eligible.some(c=>c.model)?eligible.filter(c=>c.model):eligible
  const viable =
    level === 'high' && safe.some((c) => !c.fast)
      ? safe.filter((c) => !c.fast)
      : safe
  const roomy=viable.filter(c=>c.remaining!=null&&c.remaining>15)
  const pool=(item.review||item.planning)&&roomy.length?viable.filter(c=>c.remaining==null||c.remaining>10):viable
  if(item.exclusions){
    const kept=new Set(pool)
    for(const c of candidates)if(!kept.has(c))item.exclusions.set(c.token,
      !eligible.includes(c)?'仅作备用':!safe.includes(c)?'优先明确型号':!viable.includes(c)?'复杂任务优先能力匹配':'保护复核或规划额度')
  }
  // Score authorized profiles first so exclusions, pinned scope and suitability
  // are respected. A second login cannot act as another backup for that model.
  const groups=new Map(resources.filter(r=>r.sharedWith?.length).map(r=>[r.agent,[r.agent,...r.sharedWith].sort()]))
  const seen=new Set()
  return pool.sort((a,b)=>b.score-a.score).filter(c=>{
    if(!groups.has(c.agent))return true
    const key=JSON.stringify([groups.get(c.agent),c.model])
    if(seen.has(key)){
      item.exclusions?.set(c.token,'已合并相同额度的同款模型')
      return false
    }
    seen.add(key)
    return true
  })
}
export function parallelAreas(steps, i) {
  const a = steps[i],
    b = steps[i + 1]
  if (!a || !b || a.depth !== b.depth || steps[i + 2]?.depth > b.depth) return false
  const splitArea = (raw) => {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 180) return []
    const items = raw.split(',').map((x) => x.trim().replace(/\\+/g, '/').replace(/\/+$/, ''))
    if (!items.length || items.length > 4) return []
    return items.every((v) => v && v.split('/').every((p) => /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(p)))
      ? items.map((v) => v.toLowerCase())
      : []
  }
  const [xs, ys] = [a, b].map((s) =>
    s.hint?.title === s.title && s.hint.independent === true ? splitArea(s.hint.area) : [],
  )
  if (!xs.length || !ys.length) return false
  return xs.every((x) => ys.every((y) => x !== y && !x.startsWith(y + '/') && !y.startsWith(x + '/')))
}

// Display-only labels expire when a Markdown title changes.
export function titleKey(text) {
  let value = 2166136261
  for (const ch of text) value = Math.imul(value ^ ch.codePointAt(0), 16777619)
  return (value >>> 0).toString(36)
}

export function displayCaption(title, value) {
  const prefix = titleKey(title) + '.'
  if (!value?.startsWith(prefix)) return ''
  try {
    return decodeURIComponent(value.slice(prefix.length))
      .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g,'$1 $2')
      .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g,'$1 $2')
  } catch { return '' }
}

export const costly = id => /astra|opus|(?:^|[-_])(?:pro|max|xhigh)(?:$|[-_])/i.test(id)
const light = id => /mini|flash|lite|nano|haiku|fast|(?:^|[-_])luna(?:$|[-_])/i.test(id)
export function observedCost(stats, agent, model) {
  let metered = 0, tokens = 0, nonCached = 0
  for (const [key, s] of Object.entries(stats || {})) {
    const [a, id] = JSON.parse(key)
    if (a === agent && id === model && s.metered) {
      metered += s.metered
      tokens += s.tokens
      nonCached+=uncached(s)
    }
  }
  if (metered >= 5) {
    const avg = nonCached / metered
    return { cost: avg >= 80000 ? '高' : avg <= 18000 ? '低' : '中', costSource: 'history',
      avgTokens:Math.round(tokens/metered),avgUncached:Math.round(avg) }
  }
  return { cost: costly(model) ? '高' : light(model) ? '低' : '未知', costSource: 'name' }
}
export function permitted(row,settings,mode,level,manual=false){
  if(!row)return false
  if(!manual&&modelExcluded(settings,row.protocol,row.model))return false
  if(!manual&&settings.expensive==='never'&&row.model===''&&['codex','claude','antigravity'].includes(row.protocol))return false
  if(row.cost!=='高')return true
  const policy=settings.expensive||'allow'
  return policy!=='never' && (manual || (policy!=='manual' && mode!=='economy' && (policy==='allow'||level==='high')))
}

// White-box capability & learned insight summary for every available model so
// users can inspect AND directly override what Fugue believes each model excels at.
export function buildModelProfiles(resources,preferences={},overrides=[],now=Date.now()){
  const strengths=preferences?.modelStrengths||{}
  const profiles=[]
  const seen=new Set()
  for(const r of resources||[]){
    if(!r?.available)continue
    const list=r.models?.length?r.models:['']
    for(const model of list){
      if(!model)continue
      const key=`${r.protocol}:${model}`
      const dedupeKey=`${r.agent}:${model}`
      if(seen.has(dedupeKey))continue
      seen.add(dedupeKey)
      const cap=capability(r,model)
      const fam=modelFamily(r.protocol,model)
      const user=strengthEntry(strengths,r.protocol,r.agent,model)
      const reviewStat=r.roles?.[JSON.stringify([r.agent,model,'review'])]
      let totalCount=0,totalWins=0,totalFollowups=0,totalDiscarded=0,totalMs=0
      const domains={}
      for(const dom of MODEL_DOMAINS){
        const isRev=dom.id==='review'
        const local=isRev?reviewStat:r.stats?.[JSON.stringify([r.agent,model,dom.id])]
        const glob=isRev?null:r.globalStats?.[JSON.stringify([r.protocol,model,dom.id])]
        const famStat=isRev?null:r.familyStats?.[JSON.stringify([r.protocol,'family:'+fam,dom.id])]
        const ov=overrideSignal(overrides,r.agent,model,dom.id,now)
        const priorVal=familyPrior(r.protocol,model,dom.id,isRev?'review':'work')
        if(!isRev&&local){
          totalCount+=local.count||0
          totalWins+=local.wins||0
          totalFollowups+=local.followups||0
          totalDiscarded+=local.discarded||0
          totalMs+=local.ms||0
        }
        const manualStatus=user?.prefer?.includes(dom.id)?'prefer':user?.avoid?.includes(dom.id)?'avoid':'auto'
        let effective='neutral', source='prior', detail=''
        const statCount=local?.count||0
        if(manualStatus==='prefer'){
          effective='strong'; source='manual'; detail='已设为擅长（点击取消）'
        }else if(manualStatus==='avoid'){
          effective='weak'; source='manual'; detail='已关闭偏向（点击重新设为擅长）'
        }else if(statCount>=2){
          const rate=(local.wins||0)/statCount
          const fRate=(local.corrections||0)/statCount
          const dRate=(local.discarded||0)/statCount
          const sec=local.ms?Math.round(local.ms/statCount/1000):0
          source='learned'
          if(rate>=0.75&&fRate<=0.6&&dRate<=0.2&&ov.score>=-3)effective='strong'
          else if(rate<0.5||dRate>=0.4||fRate>=1.5||ov.score<=-4)effective='weak'
          else effective='neutral'
          detail=`最近 ${statCount} 次中 ${local.wins} 次通过`+(sec?` · 约 ${sec}s`:'')+(local.corrections?` · 纠错 ${local.corrections} 次`:'')
        }else if(ov.score>=4){
          effective='strong'; source='learned'; detail='最近常手动选用（点击可取消）'
        }else if(ov.score<=-4){
          effective='weak'; source='learned'; detail='最近较少选用（点击可设为擅长）'
        }else if(glob?.count>=3){
          const rate=(glob.wins||0)/glob.count
          source='learned'
          effective=rate>=0.75?'strong':rate<0.5?'weak':'neutral'
          detail=`参考其他项目记录 ${glob.wins}/${glob.count}`
        }else if(famStat?.count>=4){
          const rate=(famStat.wins||0)/famStat.count
          source='learned'
          effective=rate>=0.75?'strong':rate<0.5?'weak':'neutral'
          detail=`参考同系列模型记录 ${famStat.wins}/${famStat.count}`
        }else if(priorVal>=2){
          effective='strong'; source='prior'; detail='默认推荐（点击可关闭）'
        }else{
          detail='点击设为擅长'
        }
        domains[dom.id]={status:manualStatus,effective,source,detail,count:statCount,wins:local?.wins||0}
      }
      const strongLabels=MODEL_DOMAINS.filter(d=>domains[d.id]?.effective==='strong').map(d=>d.zh)
      const avoidLabels=MODEL_DOMAINS.filter(d=>domains[d.id]?.status==='avoid'||domains[d.id]?.effective==='weak').map(d=>d.zh)
      const hasManual=!!(user?.prefer?.length||user?.avoid?.length||user?.note)
      const summary=totalCount
        ? `最近 ${totalCount} 次任务，${totalWins} 次通过`+(totalMs?` · 平均 ${Math.round(totalMs/totalCount/1000)}s`:'')+(totalFollowups?` · 追问 ${totalFollowups} 次`:'')
        : strongLabels.length
          ? `${hasManual?'当前擅长':'默认推荐'}：${strongLabels.join('、')}`
          : '暂无使用记录，会随使用自动调整'
      profiles.push({
        key,
        agent:r.agent,
        protocol:r.protocol,
        model,
        family:fam,
        tier:cap.deep?'deep':cap.fast?'fast':'balanced',
        canReview:cap.read,
        hasManual,
        sampleCount:totalCount,
        wins:totalWins,
        followups:totalFollowups,
        discarded:totalDiscarded,
        note:user?.note||'',
        domains,
        strongLabels,
        avoidLabels,
        summary,
      })
    }
  }
  return profiles
}
