import {provider,modelVariant} from './capabilities.mjs'
import { isCorrection } from './learning.mjs'

export const defaultPreferences={history:true,choices:true,projectFirst:true,expiring:true}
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
  // Project data from releases before the main agent may still contain ranking weights.
  const next={...current}
  for(const k of ['mode','quality','speed','cost','continuity'])delete next[k]
  for(const [key,value] of Object.entries(patch)){
    if(key==='reset'&&value===true)Object.assign(next,defaultPreferences,{accounts:{},models:{},modelStrengths:{}})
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
export const supportsReadOnly = protocol => provider(protocol).readonly
export {supportsVision} from './capabilities.mjs'
import {imageReason} from './capabilities.mjs'
// A missing effort means use the provider default, never infer it from task text.

export function describe(title, hint = {}) {
  let domain='general', level='medium'
  if (hint.title === undefined || hint.title === title) {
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
  // agy usage can list display names (Gemini Neon) in separate buckets,
  // while agy models reports IDs such as gemini-4-neon-medium.
  const base=modelVariant('antigravity',model)?.base||model
  const display=normalize(base.replace(/^gemini-\d+(?:\.\d+)?-/i,'gemini-'))
  const byName=windows.filter(w=>[w.group,...(w.description?.split(/[:,]/)||[])].some(name=>normalize(name)===display))
  const matches = exact.length ? exact : byName.length ? byName : windows.filter(w =>
    family && normalize(w.group + ' ' + w.description).includes(family))
  const names = new Set(matches.map(w => w.group).filter(Boolean))
  if (names.size === 1) return [...names][0]
}
export function quotaOf(resource, now = Date.now(), model = '') {
  if(model&&resource.modelCooldowns?.[model]>now)return {blocked:true,reset:resource.modelCooldowns[model]}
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
        if(resource.cooldowns?.[group]>now)return {blocked:true,group,reset:resource.cooldowns[group]}
        active = active.filter(w => w.group === group)
      }
      else if (model && resource.windows.some(w => w.group)) return {unknown:true,blocked:false}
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
    const exhausted=active.find(w=>w.count===0||resource.cooldowns?.[w.group]>now)
    if(exhausted)return {...exhausted,blocked:true}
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
  return !turn.failureSource&&!turn.sessionExpired&&!['unverified','blocked','cancelled','interrupted'].includes(turn.outcome)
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


export function expectedTokens(stats) {
  if (!stats?.metered) return 0
  const average = uncached(stats) / stats.metered
  return Math.round(average * (stats.count + 4) / (stats.wins + 4))
}

// The chooser exposes eligible resources in provider order. Only explicit selections have precedence.
export function compareRoutes(item,resources,settings,now=Date.now()){
  const exclusions=new Map()
  const eligible=[]
  for(const r of resources){
    const models=[]
    for(const model of r.models?.length?r.models:['']){
      const token='@'+r.agent+(model?':'+encodeURIComponent(model):'')
      const profile=capability(r,model),q=quotaOf(r,now,model)
      const row={...observedCost(r.stats,r.agent,model),model,protocol:r.protocol}
      const why=!r.available?(r.signedOut?'未登录':r.installed===false?'未检测到 CLI':'当前不可用'):
        (item.review||item.readOnly)&&!profile.read?'不支持只读':
        item.vision&&!profile.vision?imageReason(r,model):
        item.excludeModels?.includes(model)?'需不同模型复核':
        q.blocked?(q.remaining===0?'额度已用尽':'额度受限或冷却中'):
        r.reserve>0&&q.remaining==null?'预留已开启，额度未知':
        r.reserve>0&&q.remaining<=r.reserve?'已到额度预留线':
        modelExcluded(settings,row.protocol,row.model)?'已排除自动选择':
        !permitted(row,settings)?'高消耗模型限制':''
      if(why)exclusions.set(token,why)
      else models.push(model)
    }
    if(models.length)eligible.push({...r,models})
  }
  const ranked=rankModels({...item,exclusions},eligible,now)
  return {ranked,exclusions}
}

export function choose(...args) {
  return rankModels(...args)[0]
}

// Protocol features come from the adapter. Unknown model families remain neutral.
export function capability(r, model) {
  return {vision:!imageReason(r,model),
    read:supportsReadOnly(r),conductor:provider(r).mcp,
    efforts:r.efforts?.[model]||(provider(r).modelEffort?[]:r.efforts?.default)||[]}
}

export function rankModels(
  item,
  resources,
  now = Date.now(),
) {
  const {level,domain}=describe(item.title,item.hint??item)
  const candidates = []
  for (const r of resources) {
    if (
      !r.available || r.unavailable || r.signedOut || r.login==='signed-out' ||
      (item.review && !supportsReadOnly(r))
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
      const token='@'+r.agent+(model?':'+encodeURIComponent(model):'')
      if(item.excludeModels?.includes(model))continue
      const cost=observedCost(r.stats,r.agent,model)
      const explicit=item.suggested?.split('~')[0]===token
      const effort=explicit?item.suggested.split('~')[1]:modelVariant(r.protocol,model)?.effort
      const reason=explicit?'主 Agent 指定':r.preferredModel===model?'账号偏好模型':r.defaultModel===model?'账号默认模型':'可用模型'
      const pick={token,agent:r.agent,model,effort,domain,level,reason,remaining:q.remaining,window:q.window,group:q.group,at:q.at,
        ...cost,capability:profile,standby:r.priority==='backup'}
      if(item.exclusions)pick.costEvidence=costEvidence(r,model,item.review?'review':'work',level,q,item,pressureFor(r,model,item.review?'review':'work',level,q,item))
      candidates.push(pick)
    }
  }
  const selected=item.suggested?.split('~')[0]
  const buckets=[[],[],[],[]]
  for(const c of candidates){
    const resource=resources.find(r=>r.agent===c.agent)
    buckets[c.token===selected?0:c.standby?3:resource.defaultModel===c.model||resource.preferredModel===c.model?1:2].push(c)
  }
  const seen=new Set()
  return buckets.flat().filter(c=>{
    const {sharedWith=[]}=resources.find(r=>r.agent===c.agent)
    const key=JSON.stringify([[...sharedWith,c.agent].sort(),c.model])
    if(seen.has(key))return false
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
export function permitted(row,settings,manual=false){
  if(!row)return false
  if(!manual&&modelExcluded(settings,row.protocol,row.model))return false
  if(!manual&&settings.expensive==='never'&&row.model===''&&provider(row.protocol).quotaProbe)return false
  if(row.cost!=='高')return true
  const policy=settings.expensive||'allow'
  return policy!=='never' && (manual || policy==='allow')
}

// White-box capability & learned insight summary for every available model so
// users can inspect AND directly override what Fugue believes each model excels at.
export function buildModelProfiles(resources,preferences={},now=Date.now()){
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
          if(rate>=0.75&&fRate<=0.6&&dRate<=0.2)effective='strong'
          else if(rate<0.5||dRate>=0.4||fRate>=1.5)effective='weak'
          else effective='neutral'
          detail=`最近 ${statCount} 次中 ${local.wins} 次通过`+(sec?` · 约 ${sec}s`:'')+(local.corrections?` · 纠错 ${local.corrections} 次`:'')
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
