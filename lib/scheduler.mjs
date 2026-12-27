import {accountFamily,relayEnabled,relayChoice,relayCandidates,modelToken} from './relay.mjs'
import { accountKey } from './account-directory.mjs'
import { effortChoice, learnedPick, topicOf } from './learning.mjs'
import {modelExcluded} from './routing.mjs'
import {deliveryHistory} from './delivery-cost.mjs'
import {reading,costHistory} from './quota-cost.mjs'
import {readPlan,planPath} from './outline.mjs'
import {ranked} from './draft.mjs'
import {catalog,permitted,resolveChoice,costly,observedCost} from './planning.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { extra, summarize } from './providers.mjs'
import { accountPlan, claudeQuota, fetchAccount } from './quotas.mjs'
import { agentConfig, checkAgent, effortOf, modelOf, modelOptions, lowCostTestModel, modelAllowed } from './agents.mjs'
import { discoverModels, readLimits, discoverable } from './models.mjs'
import { allowance, choose, quotaOf, statsFor, roleHistory, learnedEffort, modes, supportsReadOnly, supportsVision,plannedDemand } from './routing.mjs'

function taskOwner(run,step,owners) {
  const uid = step?.node?.meta?.uid
  return step?.goal || step?.node?.meta?.usage_owner || owners?.get(uid) || uid || run.id
}

function addModels(models, rows) {
  for (const row of rows) {
    const model = models.get(row.model) || {model:row.model,total:0,confirmed:true,agent:row.agent}
    if (model.agent !== row.agent) model.agent = null
    model.total += row.total
    model.confirmed &&= row.confirmed
    models.set(row.model,model)
  }
}
function mergeModels(rows) {
  const models = new Map()
  addModels(models,rows)
  return [...models.values()].sort((a,b)=>b.total-a.total)
}

export function forImages(rows){
  return rows.filter(r=>supportsVision(r.protocol)).map(r=>{
    const models=(r.models||[]).filter(m=>!r.textOnly?.includes(m))
    return {...r,models,available:r.available&&(!r.models?.length||!!models.length)}
  })
}
export function routingSummary(run) {
  if (!run?.steps?.length) return null
  const snapshots = run.snapshots || []
  const entries = []
  const accounts = new Set()
  let lightSteps = 0,
    lowEffortSteps = 0,
    expiringWindowHits = 0,
    failovers = 0,
    upgrades = 0
  for (const snap of snapshots) {
    if (snap.agent) accounts.add(snap.agent)
    if (snap.kind === 'failover' || snap.kind === 'recovery') failovers++
  }
  for (const [index, s] of run.steps.entries()) {
    if (s.agent) accounts.add(s.agent)
    if (!s.decision && !s.failovers) continue
    const effort = s.effort || s.decision?.effort
    if (s.decision?.fast || s.decision?.cost === '低') lightSteps++
    if (effort === 'low' || effort === 'minimal') lowEffortSteps++
    if (s.decision?.expiring) expiringWindowHits++
    if (s.decision?.upgraded) upgrades++
    entries.push({
      index,
      title: s.review ? '只读验收' : s.node?.title || '步骤 ' + (index + 1),
      agent: s.agent,
      model: s.model || '',
      effort: effort || '',
      review: !!s.review,
      failovers: s.failovers || 0,
      reason: s.decision?.reason || '',
    })
  }
  if (!entries.length && !failovers) return null
  return {
    steps: entries.length || run.steps.length,
    accounts: [...accounts],
    lightSteps,
    lowEffortSteps,
    expiringWindowHits,
    failovers,
    upgrades,
    entries,
  }
}

const limits = new Map()
const identities = new Map()
const accounts = new Map()
const checkedAt = new Map()
const emails = new Map()
const shared = new Map()
const lists = new Map()
const signedOut = new Set()
const login = new Map()
const lastAttempt = new Map()
const revisions = new Map()
const probed = new Map()
const warmed = new Map()
const modelReadAt = new Map()
const refreshing=new Map()
const inflight = new Map()
const probesByAccount = new Map()
const keyOf = (id, commands) =>
  JSON.stringify([
    id,
    commands[id]?.protocol,
    commands[id]?.profileDir,
    commands[id]?.command,
    commands[id]?.args,
  ])
const supported = new Set([
  'codex',
  'claude',
  'antigravity',
  ...Object.keys(extra),
])
export {accountFamily}

export function preferredAccount(token,rows,settings,commands,failover=false,allowSwitch=false) {
  const id=token.slice(1).split(':')[0], family=accountFamily(id,commands)
  const pref=settings.accountPolicy?.[family]
  if(!pref&&!failover&&!allowSwitch)return token
  const effort=effortOf(token), model=modelOf(token)
  if(!model)return token
  const reserve=Math.max(0,settings.reserve||0)
  const candidates=rows.filter(row=>{
    if(!failover&&row.resource?.priority==='backup'&&row.token!==token.split('~')[0])return false
    const other=row.token.slice(1).split(':')[0]
    return accountFamily(other,commands)===family && row.model===model &&
      (!effort||row.efforts?.includes(effort)) && !row.shared?.includes(id)
  })
  const selected=candidates.find(r=>r.token===token.split('~')[0])
  const pinned=candidates.find(r=>r.token.split(':')[0]==='@'+pref?.default)
  const base=pinned||selected
  const now=Date.now()
  const useExpiring=settings.preferences?.expiring!==false
  const expiringReset=(r)=>{
    if(!useExpiring)return Infinity
    const w=r.resource?.windows?.find?.(x=>x.window==='5h'&&Number.isFinite(x.reset)&&x.reset>now&&Number.isFinite(x.remaining))
    if(!w||w.reset-now>9000000||w.remaining<Math.max(reserve+10,20))return Infinity
    return w.reset
  }
  const scored=(pref?.auto||failover||allowSwitch) && candidates
    .filter(r=>Number.isFinite(r.remaining)&&r.remaining>reserve)
    .sort((a,b)=>{
      const ea=expiringReset(a), eb=expiringReset(b)
      if(ea!==eb)return ea-eb
      return b.remaining-a.remaining
    })
  const best=scored?.[0]
  const baseExp=base?expiringReset(base):Infinity
  const bestExp=best?expiringReset(best):Infinity
  const better=best&&((bestExp<baseExp)||(bestExp===baseExp&&best.remaining>(base?.remaining??-1)))
  const choice=better?best:base||(failover&&candidates[0])
  return choice?choice.token+token.slice(token.split('~')[0].length):token
}

function modelSlotOf({agent,model,effort}){return {agent,model,effort}}
function allowedResume(row,step,settings){
  return row&&(!step.effort||row.efforts.includes(step.effort))&&
    permitted(row,settings,step.routing.mode,step.routing.level,step.routing.manual)&&
    (!(step.readOnly||step.review)||row.read)
}

export class Scheduler {
  constructor(engine, settings, save, preferences) {
    this.engine = engine
    // Existing explicit strategies (including failover-only) keep their meaning.
    this.settings = () => {
      const saved = settings()
      // Freeze legacy combined permissions on the first write, before pool edits.
      const relay = saved.relay ?? Object.fromEntries((saved.pool || []).map(id => [id, !engine.commands?.[id]?.keyProfile]))
      return { ...saved, relayScope:saved.relayScope??'exact', maxSubtasks: saved.maxSubtasks ?? 0, relay, failover: saved.failover ?? 'pool-wait' }
    }
    this.save = save
    this.preferences = preferences
  }
  relayIds() {
    const {relay} = this.settings()
    return this.engine.agentNames().filter(id => relay[id] === true)
  }
  accountKey(id) {
    return accounts.get(this.quotaKey(id)) || ''
  }
  approvalIdentity(id) {
    const key = this.quotaKey(id)
    if (signedOut.has(key) || limits.get(key)?.unavailable || Date.now() - (checkedAt.get(key) || 0) >= 75000) return ''
    return accounts.get(key) || ''
  }
  members(id) {
    const key = this.accountKey(id)
    return key ? this.engine.agentNames().filter(other => this.accountKey(other) === key) : [id]
  }
  setRelay(id, enabled, initial = false) {
    if (!this.engine.agentNames().includes(id) || typeof enabled !== 'boolean')
      throw Error('请重新检查当前项目账号。')
    const prefs = this.settings()
    if (initial && Object.hasOwn(prefs.relay, id)) return false
    const relay = {...prefs.relay}
    // A single opt-in authorizes only the selected profile. Opt-out covers aliases.
    if (!enabled && !initial) for (const other of this.members(id)) relay[other] = false
    relay[id] = enabled
    this.save({...prefs, relay})
    return true
  }
  ids(owner) {
    const names = this.engine.agentNames()
    return [...new Set([owner, ...(this.settings().pool || [])])].filter((id) =>
      names.includes(id),
    )
  }
  configure(owner, pool, mode, reserve = 0, failover, concurrency) {
    if (![0, 5, 10, 20].includes(reserve)) throw Error('无效的额度预留。')
    if (failover !== undefined && !['auto', 'pause', 'wait', 'pool-wait'].includes(failover))
      throw Error('无效的限额接力策略。')
    if (concurrency !== undefined && ![1, 2, 3, 4].includes(concurrency))
      throw Error('无效的并行上限。')
    if (
      !Array.isArray(pool) ||
      !Object.hasOwn(modes, mode) ||
      pool.some((id) => !this.engine.agentNames().includes(id))
    )
      throw Error('请检查账号和调度策略。')
    const current = this.settings()
    this.save({
      ...current,
      pool: [...new Set(pool.filter((id) => id !== owner))],
      mode,
      reserve,
      ...(failover !== undefined ? { failover } : {}),
      ...(concurrency !== undefined ? { concurrency } : {}),
    })
  }
  saveMeasurement(turn,run){
    if(run){
      if(this.engine.runs.get(run.id)===run&&
        (run.snapshots.includes(turn)||run.dynamicSubtasks?.includes(turn)))this.engine.persist(run)
    }else if(turn.planId&&this.planSamples().some(p=>p.planId===turn.planId&&p.time===turn.time)){
      this.recordPlan({measurementFor:turn.planId,time:turn.time,quotaCost:turn.quotaCost,quotaStatus:turn.quotaStatus})
      this.engine.notify?.()
    }
  }
  recordPlan(sample) {
    try {
      const file = path.join(
        this.engine.root,
        '.agent-runs',
        'planning-usage.jsonl',
      )
      fs.appendFileSync(file, JSON.stringify(sample) + '\n')
    } catch {
      console.warn('无法保存规划用量')
    }
  }
  planSamples() {
    const file = path.join(
      this.engine.root,
      '.agent-runs',
      'planning-usage.jsonl',
    )
    const stat=fs.statSync(file,{throwIfNoEntry:false})
    if(!stat)return []
    const key=stat.size+':'+stat.mtimeMs
    if(this.planCache?.key===key)return this.planCache.plans
    const records = fs.existsSync(file)
      ? fs
          .readFileSync(file, 'utf8')
          .split('\n')
          .flatMap((line) => {
            try {
              return [JSON.parse(line)]
            } catch {
              return []
            }
          })
      : []
    const plans=[],byId=new Map()
    for(const record of records){
      if(record?.measurementFor){
        const plan=byId.get(record.measurementFor)
        if(plan&&plan.time===record.time){
          if(record.quotaCost)plan.quotaCost=record.quotaCost
          if(record.quotaStatus)plan.quotaStatus=record.quotaStatus
        }
      }else if(record){
        plans.push(record)
        if(record.planId)byId.set(record.planId,record)
      }
    }
    this.planCache={key,plans}
    return plans
  }
  usageOwners() {
    const titles = new Map(), origins = new Map(), owners = new Map()
    const link = (key,id) => {
      if (!key) return
      // Ambiguous historical IDs must not be credited to either task.
      origins.set(key, origins.has(key) && origins.get(key) !== id ? null : id)
    }
    const root = this.engine.root
    if (root && fs.existsSync(planPath(root))) {
      const nodes = readPlan(root).nodes
      const byLine = new Map()
      for (const node of nodes) {
        const goal = node.meta.goal ? node.meta.uid : byLine.get(node.parent)
        byLine.set(node.line,goal)
        if (!goal) continue
        if (node.meta.uid) owners.set(node.meta.uid,goal)
        if (node.meta.goal) titles.set(goal,node.title)
        for (const key of (node.meta.plans || '').split(',')) link(key,goal)
      }
    }
    for (const run of this.engine.runs.values()) {
      for (const step of run.steps || []) {
        const id = taskOwner(run,step,owners)
        const title = step.goalCaption || step.goalTitle || run.title || step.node?.title
        if (title && (step.goalCaption || !titles.has(id))) titles.set(id,title)
        for (const key of step.planIds || []) link(key,id)
      }
    }
    if (root) {
      try {
        const draft = JSON.parse(fs.readFileSync(path.join(root,'.agent-runs','goal-draft.json'),'utf8'))
        if (Array.isArray(draft?.planIds) && draft.planIds.length) {
          draft.usageId ||= 'draft-' + draft.planIds[0]
          for (const key of draft.planIds) if (!origins.has(key)) link(key,draft.usageId)
          if (!titles.has(draft.usageId)) titles.set(draft.usageId,draft.title)
        }
      } catch { /* A draft is optional. */ }
    }
    return {titles,origins,owners}
  }
  summary(since, detail = false, visit, selection) {
    const plans=this.planSamples()
    const turns = [], groups = new Map()
    const compact = detail === 'compact'
    const planning = []
    const {titles,origins,owners} = detail ? this.usageOwners() : {}
    const owner = (run,step) => taskOwner(run,step,owners)
    let selected
    if (selection?.runId) {
      const run = this.engine.runs.get(selection.runId)
      if (!run) throw Error('找不到该任务')
      selected = new Set(run.steps?.length ? run.steps.map(step=>owner(run,step)) : [run.id])
    } else if (selection?.id) selected = new Set([selection.id])
    const usageAgent=this.usageAgent
    function record(turn, id, title, phase, retry = false, activeMs) {
      if(selection?.end&&turn?.time>=selection.end)return
      if(selection?.agent||selection?.agents){
        const account=usageAgent?.(turn?.agent,turn?.time)??turn?.agent
        if(selection.agent&&account!==selection.agent||selection.agents&&!selection.agents.has(account))return
      }
      if(selection?.model){
        const meter=turn?.meter?.filter(m=>(m.model||turn.model)===selection.model)
        if(!meter?.length)return
        turn={...turn,meter}
      }
      if(visit){
        if(turn?.time>=since&&Number.isFinite(turn.time))visit(turn,phase,activeMs)
        return
      }
      if (!(turn?.time >= since) || (selected && !selected.has(id))) return
      if (!compact) turns.push(turn)
      if (!detail) return
      if (selected) id = "selected"
      if (compact) {
        if (selected && phase==='规划') planning.push(turn)
        if (!groups.has(id)) groups.set(id,{id,title,turns:[]})
        groups.get(id).turns.push(turn)
        return
      }
      if (!groups.has(id)) groups.set(id, { id, title, calls: [], models: new Map(), total: null, missing: 0 })
      const group = groups.get(id)
      const {total, reported, rows} = summarize([turn], since)
      if (reported) group.total = (group.total ?? 0) + total
      else group.missing++
      addModels(group.models, rows)
      group.calls.push({
        phase, retry, time: turn.time, elapsed: turn.elapsed,
        total: reported ? total : null, model: turn.meter?.[0]?.model || turn.model,
        confirmed: !!turn.meter?.[0]?.model, context: turn.contextMetrics
      })
    }
    for (const run of this.engine.runs.values()) {
      if (selected && !selected.has(run.id) && !run.steps?.some(step=>selected.has(owner(run,step)))) continue
      const seen = new Set()
      for(const child of run.dynamicSubtasks||[]){
        const parent=run.steps?.[child.index] || (run.steps?.length===1 ? run.steps[0] : undefined)
        const id = owner(run,parent)
        record(child,id,titles?.get(id)||run.title||'独立任务','子任务',false,run.activeMs)
      }
      for (const turn of run.snapshots || []) {
        const step = run.steps?.[turn.index] || (run.steps?.length===1 ? run.steps[0] : undefined)
        const id = owner(run,step)
        const title = titles?.get(id) || run.title || '独立任务'
        const retry = seen.has(turn.index) && ['执行','retry'].includes(turn.kind)
        record(turn,id,title,step?.review ? '复核' : turn.kind === '执行' ? '步骤 ' + (turn.index+1) : turn.kind || '执行',retry,run.activeMs)
        seen.add(turn.index)
      }
    }
    for (const plan of plans) {
      const key = plan.usageId
      const id = owners?.get(key) || key || origins?.get(plan.planId) || 'plans'
      record(plan,id,titles?.get(id) || plan.usageTitle || '其他用量','规划')
    }
    if(visit)return
    if (compact) {
      return {groups:Array.from(groups.values(),({id,title,turns})=>{
        const {total,reported,missing,rows}=summarize(turns,since)
        const group={id,title,missing,total:reported?total:null}
        if (selected || id==='plans') {
          group.models=mergeModels(rows)
          if (planning.length) {
            const plan = summarize(planning,since)
            const shares = new Map(mergeModels(plan.rows).map(m=>[m.model,m.total]))
            for (const model of group.models) model.planning = shares.get(model.model) ?? null
            group.planningMissing = plan.missing
          }
          selection?.onTurns?.(turns)
        }
        return group
      })}
    }
    const summary = summarize(turns, since)
    if (detail) summary.groups = Array.from(groups.values()).map(g => ({
      ...g, models: [...g.models.values()].sort((a,b)=>b.total-a.total), calls:g.calls.sort((a,b)=>a.time-b.time)
    })).sort((a,b)=>b.calls.at(-1).time-a.calls.at(-1).time)
    return summary
  }
  loginState(id, status) {
    const key = keyOf(id,this.engine.commands)
    if (!['ready','signed-out'].includes(status)) return
    login.set(key,status)
    if (status==='ready') {
      if (signedOut.delete(key)) {lastAttempt.delete(key);probed.delete(key);warmed.delete(key)}
    } else {
      // Ignore late discovery results from the previous authenticated session.
      if(!signedOut.has(key))revisions.set(key,(revisions.get(key)||0)+1)
      signedOut.add(key)
      lastAttempt.set(key,Date.now())
      lists.delete(key)
      limits.delete(key)
      identities.delete(key)
      accounts.delete(key)
      checkedAt.delete(key)
      this.bindingChanged?.(id, '')
      emails.delete(key)
      this.cache?.remove(key)
      this.modelCache?.remove(key,id)
    }
  }
  invalidate(id) {
    const key = keyOf(id,this.engine.commands)
    revisions.set(key,(revisions.get(key)||0)+1)
    for(const map of [limits,identities,accounts,checkedAt,emails,lists,login,signedOut,warmed,probed,modelReadAt,lastAttempt]) map.delete(key)
    this.cache?.remove(key)
    this.modelCache?.remove(key,id)
  }
  needsReading(id) {
    const key = keyOf(id,this.engine.commands)
    if (inflight.has(key + ':' + (revisions.get(key)||0))) return true
    const cooldown = signedOut.has(key) ? 180000 : 30000
    // A fresh shared window doesn't verify the login of another CLI profile.
    const verify = identities.has(key) && Date.now() - (checkedAt.get(key)||0) >= 75000
    return (verify || !this.fresh(id,75000)) && Date.now()-(lastAttempt.get(key)||0)>=cooldown
  }
  observe(id, data) {
    if (!data) return
    const key = keyOf(id, this.engine.commands)
    const codex = agentConfig(id, this.engine.commands).protocol === 'codex'
    const next = codex && accountKey(data)
    const priorEmail = codex && this.accountEmail(id)
    const changed = codex && (next && accounts.has(key) && accounts.get(key) !== next ||
      typeof data.email === 'string' && data.email.trim() && priorEmail && data.email.trim().toLowerCase() !== priorEmail.toLowerCase())
    if (changed) {
      limits.delete(key)
      identities.delete(key)
      accounts.delete(key)
      emails.delete(key)
      lists.delete(key)
      modelReadAt.delete(key)
      this.cache?.remove(key)
      this.modelCache?.remove(key,id)
      if (!next) this.bindingChanged?.(id, '')
    }
    if (next) {
      checkedAt.set(key, Date.now())
      accounts.set(key, next)
      this.bindingChanged?.(id, next)
      // Keep provider identity strictly in memory; never include it in UI resources or run records.
      const workspace=typeof data.workspaceName==='string'?data.workspaceName.trim().toLowerCase():''
      const identity = workspace ? JSON.stringify([data.accountId, workspace]) : data.accountId
      if (!shared.has(identity)) shared.set(identity, {})
      identities.set(key, identity)
      limits.set(key, shared.get(identity))
    }
    const current = limits.get(key) || {}
    let windows = data.windows || claudeQuota(data)
    if (
      data.rateLimitType &&
      Number.isFinite(data.utilization) &&
      data.utilization >= 0 &&
      data.utilization <= 1
    ) {
      const window = { five_hour: '5h', seven_day: 'weekly' }[
        data.rateLimitType
      ]
      if (window)
        windows = [
          ...(current.windows || []).filter(
            (x) => x.window !== window && Date.now() - x.at < 300000,
          ),
          {
            window,
            remaining: 100 - data.utilization * 100,
            reset: data.resetsAt * 1000 || null,
          },
        ]
    }
    const quota = allowance(data)
    if (quota)
      windows = ['primary', 'secondary'].flatMap((k, i) => {
        const w = data[k],
          q = allowance({ primary: w })
        if (!q) return []
        const mins = w.windowDurationMins
        return [
          {
            ...q,
            window:
              mins === 300
                ? '5h'
                : mins === 10080
                  ? 'weekly'
                  : mins
                    ? mins + ' 分钟'
                    : i
                      ? '次要窗口'
                      : '主要窗口',
          },
        ]
      })
    const rawPlan = data.plan || data.planType
    const plan = rawPlan ? (accountPlan({ plan: rawPlan }) || (typeof rawPlan === 'string' && rawPlan.length < 50 ? rawPlan : null)) : null
    const email = typeof data.email === 'string' && data.email.trim() ? data.email.trim().slice(0, 120) : null
    if (email) emails.set(key, email)
    if (!windows.length && !plan && !email) return
    const at = Date.now()
    if (windows.length)
      current.windows = windows.map((w) => ({ ...w, at: w.at || at }))
    if (plan) current.plan = plan
    if (quota) current.quota = quota
    if (windows.length) {
      delete current.cached
      delete current.unavailable
      this.loginState(id,'ready')
      this.cache?.save(key,{...current, email: emails.get(key)})
    } else if (plan || email) {
      this.cache?.save(key,{...current, email: emails.get(key)})
    }
    limits.set(key, current)
    return windows.length > 0
  }
  fresh(id, age = 60000) {
    const entry = limits.get(keyOf(id, this.engine.commands))
    const now = Date.now()
    return !entry?.unavailable && !!entry?.windows?.length &&
      entry.windows.every(w => now - w.at < age && (!w.reset || w.reset > now))
  }
  // Disk snapshots are for display only. Routing still requires the live catalog.
  cachedModels(id, options = modelOptions(this.engine.commands)) {
    const key = keyOf(id, this.engine.commands)
    if (signedOut.has(key)) return {models:[],source:'unavailable',reason:'sign_in'}
    const models = lists.get(key) || options[id]?.models || []
    if (models.length) return {models,source:'cache'}
    const snapshot=this.modelCache?.read(key)
    return snapshot || {models:[],source:'unavailable'}
  }
  displayOptions() {
    const options=modelOptions(this.engine.commands)
    for (const [id,entry] of Object.entries(options)) {
      const {models,source,reason}=this.cachedModels(id, options)
      const metadata=new Map(entry.models.map(model=>[model.id,model]))
      entry.models=models.map(model=>({...metadata.get(model.id),...model}))
      entry.source=source
      entry.reason=reason
      entry.discoverable=discoverable(this.engine.commands[id]?.protocol||id)
      entry.protocol=this.engine.commands[id]?.protocol||id
    }
    return options
  }
  canWarm(id) {
    const commands=this.engine.commands
    const entry=commands[id]
    if (!entry) return discoverable(id)
    if (!entry.profileDir || !entry.label || !discoverable(entry.protocol) || entry.args?.length) return false
    // Profiles created by the account manager must still resolve to the stock CLI.
    const original=checkAgent(entry.protocol,{}).file
    return !!original && checkAgent(id,commands).file===original
  }
  warm(owner, poolOnly = false) {
    const ids = new Set([...this.ids(owner), ...this.relayIds()])
    // Never execute arbitrary custom commands just because a project was opened.
    if (!poolOnly) for (const name of this.engine.agentNames())
      if (this.canWarm(name)) ids.add(name)
    for (const id of ids) {
      const { protocol, available } = checkAgent(id, this.engine.commands)
      if (!available || !supported.has(protocol)) continue
      const key = keyOf(id, this.engine.commands)
      const now = Date.now()
      if (now - (warmed.get(key) || 0) < 30000) continue
      warmed.set(key, now)
      if (discoverable(protocol) && !signedOut.has(key) && now - (modelReadAt.get(key) || 0) >= 1800000)
        this.discover(id, false).catch(() => {})
      if (this.needsReading(id) && ['codex', 'antigravity','claude'].includes(protocol))
        this.probe(id).catch(() => {})
    }
  }
  async probe(id, interactive = false) {
    const key = keyOf(id, this.engine.commands)
    const { protocol, available } = checkAgent(id, this.engine.commands)
    if (!available || !['codex', 'claude', 'antigravity'].includes(protocol))
      return
    const rev = revisions.get(key)||0
    const queryKey = key + ':' + rev
    if (inflight.has(queryKey)) return inflight.get(queryKey)
    const run = (probesByAccount.get(key) || Promise.resolve())
      .then(async () => {
        const delays = Array.isArray(this.probeDelays) ? this.probeDelays : [800, 2000]
        const maxAttempts = delays.length + 1
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          if (key !== keyOf(id, this.engine.commands) || rev !== (revisions.get(key)||0)) return
          if (
            (await this.readAccount(id, interactive))
          )
            return
          if (attempt < delays.length) await new Promise((resolve) => setTimeout(resolve, delays[attempt]))
        }
      })
      .finally(() => inflight.delete(queryKey))
    inflight.set(queryKey, run)
    const tail = run.catch(() => {}).finally(() => {
      if (probesByAccount.get(key) === tail) probesByAccount.delete(key)
    })
    probesByAccount.set(key, tail)
    return run
  }
  async readAccount(id, interactive = false) {
    const { commands, root } = this.engine
    const { file, protocol } = checkAgent(id, commands)
    if (!file || !['codex', 'antigravity', 'claude'].includes(protocol)) return
    const key = keyOf(id, commands)
    const start = Date.now()
    const rev = revisions.get(key)||0
    lastAttempt.set(key,start)
    try {
      const data =
        protocol === 'codex'
          ? await readLimits(id, commands, root)
          : await fetchAccount(
              { ...agentConfig(id, commands), cmd: file, cwd: root },
              interactive,
            )
      if (key !== keyOf(id, this.engine.commands) || rev !== (revisions.get(key)||0)) return
      if (data?.login) this.loginState(id,data.login)
      if (data?.login==='signed-out') return true
      if (data?.login==='ready' && discoverable(protocol) && !lists.get(key)?.length) {
        const cached = this.modelCache?.read(key)
        if (cached?.models?.length) lists.set(key, cached.models)
        else this.discover(id, false).catch(() => {})
      }
      // Auth-only responses (API keys, etc.) should not start more CLI sessions.
      if (protocol==='claude' && data?.login==='ready' && !data.windows?.length) {
        this.observe(id,data)
        return true
      }
      if (this.observe(id, data?.windows?.length?{...data,windows:data.windows.map(w=>({...w,requestedAt:start}))}:data)) return true
    } catch {
      /* Keep a fresh reading with a visible warning on failure. */
    }
    if (rev !== (revisions.get(key)||0)) return
    const current = limits.get(key) || {}
    if (!current.windows?.some((w) => w.at > start)) {
      current.unavailable = true
      limits.set(key, current)
    }
  }
  costReading(id,model){
    const key=this.quotaKey(id),data=limits.get(key)
    const {protocol}=agentConfig(id,this.engine.commands)
    if(!['codex','claude','antigravity'].includes(protocol))return
    const reason=signedOut.has(key)?'signedOut':data?.cached?'cached':data?.unavailable?'unavailable':!data?.windows?.length?'missing':null
    const sample=!reason?reading(protocol,data.windows,model):undefined
    return {key,protocol,identity:identities.get(key),reading:sample,reason:reason||(!sample?'stale':undefined)}
  }
  quotaKey(id) {
    return keyOf(id,this.engine.commands)
  }
  quotaIdentity(id) {
    return identities.get(this.quotaKey(id))
  }
  accountEmail(id) {
    const key = this.quotaKey(id)
    if (signedOut.has(key)) return ''
    return emails.get(key) || this.cache?.meta?.(key)?.email || ''
  }
  recordMeta(id, { email, plan } = {}) {
    const key = this.quotaKey(id)
    let changed = false
    if (typeof email === 'string' && email.trim()) {
      emails.set(key, email.trim().slice(0, 120))
      changed = true
    }
    const cleanPlan = plan ? (accountPlan({ plan }) || (typeof plan === 'string' && plan.length < 50 ? plan : null)) : null
    if (cleanPlan) {
      const current = limits.get(key) || {}
      current.plan = cleanPlan
      limits.set(key, current)
      changed = true
    }
    if (changed) {
      const current = limits.get(key) || {}
      this.cache?.save(key, { ...current, email: emails.get(key) })
    }
  }
  block(id, model) {
    const key = keyOf(id, this.engine.commands)
    const current = limits.get(key) || {}
    const until = Date.now() + 60000
    const protocol = agentConfig(id, this.engine.commands).protocol
    const group =
      model &&
      protocol === 'antigravity' &&
      quotaOf({ ...current, protocol }, Date.now(), model).group
    if (group) current.cooldowns = { ...current.cooldowns, [group]: until }
    else current.blockedUntil = until
    limits.set(key, current)
    return group || null
  }
  async discover(id,force=false){
    const {commands,root}=this.engine
    const key=keyOf(id,commands)
    const rev=revisions.get(key)||0
    const result=await discoverModels(id,commands,root,force,rev)
    if(rev !== (revisions.get(key)||0)||key!==keyOf(id,this.engine.commands))return {models:[],source:'unavailable',reason:'changed'}
    if(result.reason==='sign_in'){
      if (force || !this.fresh(id,180000)) this.loginState(id,'signed-out')
    }else if(result.source==='cli'){
      this.loginState(id,'ready')
      modelReadAt.set(key,Date.now())
      lists.set(key,result.models)
      this.modelCache?.save(key,id,result.models)
    }
    if (!result.models.length && result.reason!=='sign_in') {
      const fallback=this.cachedModels(id)
      if(fallback.models.length)return {...fallback,reason:result.reason}
    }
    return result
  }
  hasCache(id) {
    const key = keyOf(id, this.engine.commands)
    const options = modelOptions(this.engine.commands)[id]
    if(refreshing.has(key+':'+(revisions.get(key)||0)))return false
    const {protocol,available}=checkAgent(id,this.engine.commands)
    if(available&&['codex','claude','antigravity'].includes(protocol)&&(this.needsReading(id)||(limits.get(key)?.unavailable&&!signedOut.has(key))))return false
    return !!lists.get(key)?.length || !!options?.models?.length || (probed.get(key) || 0) > 0
  }
  async refresh(owner, force = false, single = false, {draft=false} = {}) {
    const { commands } = this.engine
    await Promise.all(
      (single ? [owner] : this.ids(owner)).map(async (id) => {
        const key = keyOf(id, commands)
        const { protocol, available } = checkAgent(id, commands, force)
        if (!available || !supported.has(protocol)) return
        const revision=key+':'+(revisions.get(key)||0)
        // A completed planner turn starts background quota accounting. A draft
        // can reuse the live catalog while it runs. Confirmation forces a refresh.
        if(draft&&!force&&inflight.has(revision)&&!signedOut.has(key)&&this.fresh(id)&&
          (!identities.has(key)||Date.now()-(checkedAt.get(key)||0)<60000)&&
          (lists.get(key)?.length||modelOptions(commands)[id]?.models?.length))return
        if(refreshing.has(revision))return refreshing.get(revision)
        const last = probed.get(key) || 0
        if (!force && Date.now() - last < 60000 && (!['codex','claude','antigravity'].includes(protocol)||!this.needsReading(id))) return
        probed.set(key, Date.now())
        const needModels = force || !lists.has(key) || Date.now() - last > 600000
        const refresh=Promise.all([
          needModels ? this.discover(id, force).catch(() => {}) : null,
          force || this.needsReading(id) ? this.probe(id) : null,
        ]).finally(()=>refreshing.delete(revision))
        refreshing.set(revision,refresh)
        return refresh
      }),
    )
    return this.resources(owner)
  }
  resources(owner, all = false, readingsOnly = false, scope) {
    const { commands, runs } = this.engine
    const {reserve=0,preferences={}}=this.settings()
    const {accounts,models:preferredModels,modelStrengths={},since=0,...weights}=preferences
    const learn=!readingsOnly&&preferences.history!==false
    const records=learn?[...runs.values()].filter(r=>!since||r.created>=since):[]
    const options = readingsOnly ? {} : modelOptions(commands),
      stats = statsFor(records),
      // Pool model outcomes across profiles. Cost, quota and latency stay account-specific.
      modelStats = statsFor(records,Date.now(),id=>commands?.[id]?.protocol||id),
      plans = learn&&this.engine.root?this.planSamples().filter(p=>!since||p.time>=since):[],
      costs = costHistory(records,plans),
      deliveries = deliveryHistory(records,plans),
      roles = roleHistory(records,plans),
      globalStats = learn?this.globalHistory?.(since)||{}:{},
      learning = !readingsOnly&&preferences.choices!==false?this.learning?.()||[]:[]
    const ids = scope ?? (all ? this.engine.agentNames() : this.ids(owner))
    return ids.map((agent) => {
      const key = keyOf(agent, commands)
      const { available, protocol } = checkAgent(agent, commands)
      const diskCached = !readingsOnly && !signedOut.has(key) && !lists.get(key)?.length
        ? this.modelCache?.read(key)?.models || []
        : []
      const models = (readingsOnly || signedOut.has(key) ? [] : lists.get(key) || (diskCached.length ? diskCached : options[agent]?.models) || [])
        .map((m) => m.id)
        .filter((id) => {
          try {
            return (
              modelAllowed(id)&&(process.env.FUGUE_LOW_COST_TEST !== '1' || lowCostTestModel(id)) &&
              !!id && modelOf('@' + agent + ':' + encodeURIComponent(id)) === id
            )
          } catch {
            return false
          }
        })
      const modelMeta = options[agent]?.models || []
      const efforts = readingsOnly ? undefined : {
        default: options[agent]?.efforts || [],
        ...Object.fromEntries(modelMeta.filter(m => Array.isArray(m.efforts)).map(m => [m.id, m.efforts])),
      }
      return {
        agent,
        protocol,
        reserve,
        available: available && !signedOut.has(key) && supported.has(protocol) &&
          (readingsOnly || !process.env.FUGUE_ALLOWED_MODELS&&process.env.FUGUE_LOW_COST_TEST !== '1' || models.length > 0),
        installed:available,
        login:login.get(key)||'unknown',
        signedOut:signedOut.has(key),
        ...(readingsOnly && available && !signedOut.has(key) && !limits.get(key)?.windows?.length ? this.cache?.read(key) : {}),
        models,
        defaultModel:lists.get(key)?.find(m=>m.isDefault&&models.includes(m.id))?.id,
        efforts,
        textOnly: modelMeta.filter(m=>m.vision===false).map(m=>m.id),
        deliveries:Object.fromEntries(Object.entries(deliveries).filter(([key])=>JSON.parse(key)[0]===agent)),
        costs:Object.fromEntries(Object.entries(costs).filter(([key])=>JSON.parse(key)[0]===agent)),
        roles:Object.fromEntries(Object.entries(roles).filter(([key])=>JSON.parse(key)[0]===agent)),
        modelStats:Object.fromEntries(Object.entries(modelStats).filter(([key])=>{
          const [provider,id]=JSON.parse(key)
          return protocol===provider&&models.includes(id)
        })),
        globalStats:Object.fromEntries(Object.entries(globalStats).filter(([key])=>{
          const [family,id]=JSON.parse(key)
          return protocol===family&&!id.startsWith('family:')&&models.includes(id)
        })),
        familyStats:Object.fromEntries(Object.entries(globalStats).filter(([key])=>{
          const [family,id]=JSON.parse(key)
          return protocol===family&&id.startsWith('family:')
        })),
        stats: Object.fromEntries(
          Object.entries(stats).filter(([k]) => JSON.parse(k)[0] === agent),
        ),
        modelStrengths,
        learning,knownModels:models,
        preferences:weights,priority:accounts?.[agent]||'normal',preferredModel:preferredModels?.[agent]||'',
        ...limits.get(key),
        sharedWith: identities.has(key)
          ? ids.filter(
              (x) =>
                x !== agent &&
                identities.get(keyOf(x, commands)) === identities.get(key),
            )
          : [],
        busy: readingsOnly ? 0 : [...runs.values()].filter(
          (r) => r.status === 'running' && r.steps[r.index]?.agent === agent,
        ).length,
      }
    })
  }
  quotaLimited(slot){
    const r=this.resources(slot.agent,false,true,[slot.agent]).find(r=>r.agent===slot.agent)
    if(!r?.available||r.unavailable||r.cached)return false
    const q=quotaOf(r,Date.now(),slot.model)
    return q.blocked||q.remaining!=null&&q.remaining<=Math.max(0,this.settings().reserve||0)
  }
  async refreshRelay(route,exclude=[]){
    if(!relayEnabled(this.settings(),route))return
    const approved=route.relay??route.pool
    const ids=this.relayIds().filter(id=>approved.includes(id)&&!exclude.includes(id))
    await Promise.all(ids.map(id=>this.refresh(id,false,true)))
  }
  findRelay(step,exclude=[]){
    const route=step.routing||step.relayPool||{}
    const ids=[...new Set([step.agent,...exclude,...this.relayIds()])]
    return relayChoice({...step,routing:route},this.resources(route.owner||step.agent,false,false,ids),this.settings(),this.engine.commands,exclude)
  }
  relayOptions(step,exclude=[]){
    const route=step.routing||step.relayPool||{}
    const ids=[...new Set([step.agent,...exclude,...this.relayIds()])]
    return relayCandidates({...step,routing:route},this.resources(route.owner||step.agent,false,false,ids),this.settings(),this.engine.commands,exclude,{interactive:true})
      .map(({row:_r,resetAt:_ra,...rest})=>rest)
  }
  selectRelay(step,exclude=[]){
    const next=this.findRelay(step,exclude)
    if(!next)throw Error('已授权接力账号不可用或无可用额度，请检查接力范围、模型排除、思考强度和预留额度。')
    const route=step.routing||step.relayPool||{}
    const before=modelToken(step),{agent,model,effort,tier,row,expiringSoon}=next
    const reason=expiringSoon
      ? (tier<=1?'同模型临期 5h 额度接力':'临期 5h 额度接力')
      : ['同模型同强度换号','同模型调整思考强度','同平台更换模型','跨平台接力'][tier]
    Object.assign(step,{agent,model,effort,decision:{level:route.level||'medium',domain:route.domain||'general',
      mode:route.mode||this.settings().mode||'balanced',remaining:row.remaining,cost:row.cost,effort,expiring:!!expiringSoon,reason,selected:Date.now()}})
    step.reassigned=before+' → '+modelToken(step)
    return modelToken(step)
  }
  // Keep the requested token as the logical slot. Quota, capabilities and
  // effort support must come from an authorized equivalent, checked again at launch.
  executionCatalog(resources,vision=false,locked=false){
    const rows=catalog(resources,vision)
    const settings=this.settings()
    if(locked||!relayEnabled(settings)||!this.relayIds().length)return rows
    for(const source of resources){
      if(!source.available||source.unavailable||source.cached)continue
      for(const model of source.models||[]){
        const q=quotaOf(source,Date.now(),model)
        if(!q.blocked&&!(q.remaining!=null&&q.remaining<=source.reserve))continue
        const slot={agent:source.agent,model}
        const token=modelToken(slot)
        if(settings.planner?.split('~')[0]===token)slot.effort=effortOf(settings.planner)
        const match=this.findRelay({...slot,vision,routing:{owner:slot.agent,relay:this.relayIds(),locked:true,mode:settings.mode,level:'high'}})
        if(!match)continue
        const row={...match.row,token,relayTarget:match.agent}
        Object.defineProperty(row,'resource',{value:{...match.row.resource,agent:slot.agent,relayTarget:match.agent}})
        rows.push(row)
      }
    }
    return rows
  }
  prepareResume(step) {
    const route=step.routing
    if(!route?.confirmed)return
    const pool=step.relayed?(route.relay??route.pool):route.pool
    const approved=step.relayed?this.relayIds():this.ids(route.owner)
    const ids=[...new Set([step.agent,route.confirmed,route.backup].filter(Boolean)
      .map(t=>t.replace(/^@/,'').split(':')[0]))]
      .filter(id=>pool.includes(id)&&approved.includes(id))
    const stale=ids.filter(id=>{
      const models=this.cachedModels(id).models
      return !models.length||id===step.agent&&step.model&&!models.some(m=>m.id===step.model)||
        ['codex','claude','antigravity'].includes(agentConfig(id,this.engine.commands).protocol)&&!this.fresh(id)
    })
    if(!stale.length)return
    const prepare=id=>{
      const models=this.cachedModels(id).models
      if(models.length&&(!step.model||id!==step.agent||models.some(m=>m.id===step.model))&&this.probe)
        return this.probe(id)
      return this.refresh(id,true,true)
    }
    // Cold backup accounts should not delay a fresh, confirmed resume.
    if(!stale.includes(step.agent)&&this.fresh(step.agent)){
      for(const id of stale)Promise.resolve(prepare(id)).catch(()=>{})
      return
    }
    return Promise.all(stale.map(prepare))
  }
  exhausted(step) {
    if(!this.fresh(step.agent))return false
    const r=this.resources(step.agent,false,true,[step.agent]).find(a=>a.agent===step.agent)
    return !!r?.available&&!r.cached&&quotaOf(r,Date.now(),step.model).remaining===0
  }
  // Decouple model lock from account lock: for unlocked manual single-session
  // tasks, pick the best authorized account of the same model (preferring
  // soon-expiring 5h quota or higher headroom) without changing model or effort.
  selectManualAccount(step) {
    const route = step?.relayPool
    if (!route || route.accountLocked || !step.model || step.session || step.lastPrompt) return false
    const settings = this.settings()
    if (!relayEnabled(settings, route)) return false
    const allowed = new Set([step.agent, ...(route.relay || []).filter(id => settings.relay?.[id] === true)])
    if (allowed.size < 2) return false
    const resources = this.resources(step.agent, false, false, [...allowed]).filter(
      (r) => allowed.has(r.agent) && (!step.vision || supportsVision(r.protocol)) &&
        (!(step.readOnly || step.review || step.node?.meta?.readonly) || supportsReadOnly(r.protocol)),
    )
    const rows = catalog(resources, step.vision)
    const before = modelToken(step)
    const picked = preferredAccount(before, rows, settings, this.engine.commands, false, true)
    if (!picked || picked === before) return false
    const nextAgent = picked.slice(1).split(':')[0]
    if (!nextAgent || nextAgent === step.agent) return false
    const pickedRow = rows.find((r) => r.token === picked.split('~')[0])
    const now = Date.now()
    const win5h = pickedRow?.resource?.windows?.find?.((w) => w.window === '5h' && Number.isFinite(w.reset) && w.reset > now && Number.isFinite(w.remaining))
    const expiring = settings.preferences?.expiring !== false && !!win5h && (win5h.reset - now) <= 9000000
    step.agent = nextAgent
    route.owner = nextAgent
    route.pool = [nextAgent]
    step.decision = {
      level: route.level || 'medium',
      domain: route.domain || 'general',
      mode: route.mode || settings.mode || 'balanced',
      remaining: pickedRow?.remaining,
      effort: step.effort,
      expiring,
      reason: expiring ? '启动前优先使用同模型临期 5h 额度' : '启动前优选同模型可用账号',
      selected: now,
    }
    step.reassigned = `启动前优选同模型账号：@${before.slice(1).split(':')[0]} → @${nextAgent}`
    return true
  }
  recheck(routing, previous) {
    const ids = this.ids(routing.owner).filter((id) =>
      routing.pool.includes(id),
    )
    const outdated = ids.filter((id) => {
      const readings = limits.get(keyOf(id, this.engine.commands))?.windows
      return (
        (this.quotaIdentity(id) && this.needsReading(id)) ||
        (!readings?.length && this.settings().reserve>0) ||
        readings?.some(
          (w) =>
            Date.now() - w.at > 120000 || (w.reset && w.reset <= Date.now()),
        ) ||
        (id === previous &&
          readings?.length &&
          Date.now() - Math.max(...readings.map((w) => w.at)) > 30000)
      )
    })
    return outdated.length
      ? Promise.all(outdated.map((id) => this.probe(id)))
      : null
  }
  // Never expand a confirmed plan's pool when a new profile is connected.
  select(step, prior = '', exclude = [], escalate = false, options = {}) {
    const { failover = false } = options
    if(failover)return this.selectRelay(step,exclude)
    const settings=this.settings()
    const { owner, mode, level, domain } = step.routing
    // Earlier plans only recorded a shared pool. Never widen those plans.
    const relay = step.routing.relay ?? step.routing.pool
    if(step.routing.confirmed&&!step.session&&!step.lastPrompt&&!step.relayed&&step.model&&relayEnabled(settings,step.routing)&&
       this.quotaLimited(step)&&this.ids(owner).includes(step.agent)&&!modelExcluded(settings,this.engine.commands?.[step.agent]?.protocol||step.agent,step.model)){
      const before=modelSlotOf(step)
      const token=this.selectRelay(step,[step.agent])
      step.relayed=true
      step.pendingSwitch={from:before,to:modelSlotOf(step),automatic:true}
      step.lastFailover={from:modelToken(before),to:token,files:[]}
      return token
    }
    const resume = step.relayed
    const pool = resume ? relay : step.routing.pool
    const scope = resume ? this.relayIds().filter(id=>id===step.agent) : undefined
    let resources = this.resources(owner, false, false, scope).filter(
      (r) => (!step.vision || supportsVision(r.protocol)) && (!(step.readOnly || step.node.meta?.readonly) || supportsReadOnly(r.protocol)) && pool.includes(r.agent) && !exclude.includes(r.agent),
    )
    if(!step.routing.manual||resume){
      resources=resources.map(r=>{
        const ids=r.models?.length?r.models:['']
        const models=ids.filter(model=>!modelExcluded(settings,r.protocol,model))
        return {...r,models:models.filter(Boolean),available:r.available&&models.length>0}
      })
      if(resources.length&&resources.every(r=>!r.available)&&settings.preferences?.excludedModels?.length)
        throw Error('没有可用的自动候选，请检查模型排除、项目账号和额度。')
    }
    const demand=options.pending?.length?plannedDemand(options.pending,resources):undefined
    if(resume){
      const token=modelToken(step),row=resolveChoice(catalog(resources,step.vision),token)
      if(!scope.includes(step.agent)||!allowedResume(row,step,settings))throw Error('已确认的模型不可用或接力授权已撤回，请检查账号及额度。')
      return token
    }
    if(step.routing.confirmed){
      const rows=catalog(resources,step.vision)
      let original=step.routing.confirmed
      const assigned=resolveChoice(rows,original)
      if(!settings.lockAccount&&!step.routing.accountLocked&&!step.routing.manual&&!step.routing.locked&&!step.session&&!step.lastPrompt&&
          assigned?.remaining!=null&&assigned.remaining<=Math.max(10,(settings.reserve||0)+5)){
        const strength=step.effort||effortOf(original)
        const roomy=rows.filter(row=>(!strength||row.efforts.includes(strength))&&row.remaining!=null&&row.remaining>assigned.remaining+5&&
          (step.review||row.model===assigned.model||row.token===step.routing.backup))
        const alt=ranked(roomy,settings,mode,{title:step.node.title,level,domain,review:step.review,demand},
          !!(step.review||step.readOnly||step.node.meta.readonly),prior)[0]?.row
        if(alt){
          original=alt.token+(strength&&alt.efforts.includes(strength)?(alt.model?'~':':~')+strength:'')
          step.reassigned=step.routing.confirmed+' → '+original
        }
      }
      if((options.reassess||escalate||demand?.size)&&!settings.lockAccount&&!step.routing.accountLocked&&step.modern&&!step.routing.manual&&!step.routing.locked&&
          (!step.routing.nominated||escalate)&&!step.routing.upgraded&&!step.session&&!step.lastPrompt&&assigned&&original===step.routing.confirmed){
        const pool=rows.filter(row=>row===assigned||row.token===step.routing.backup?.split('~')[0]||
          (escalate&&row.token===step.routing.upgrade?.split('~')[0]))
        const ranks=ranked(pool,settings,mode,{title:step.node.title,level:escalate?'high':level,domain,review:step.review,demand},
          !!(step.review||step.readOnly||step.node.meta.readonly),prior)
        const best=ranks[0],base=ranks.find(p=>p.row===assigned)
        if(best&&best.row!==assigned&&(!base||best.score>base.score+8)){
          const candidate=[step.routing.backup,step.routing.upgrade].find(t=>t?.split('~')[0]===best.row.token)
          if(candidate&&permitted(best.row,settings,mode,level)){
            original=candidate
            step.reassigned=step.routing.confirmed+' → '+candidate
          }
        }
      }
      const allowed=t=>{
        const row=resolveChoice(rows,t)
        return permitted(row,settings,mode,level,step.routing.manual) && (!(step.review||step.node.meta.readonly)||row.read)
      }
      const active='@'+step.agent+(step.model?':'+encodeURIComponent(step.model):'')+(step.effort?'~'+step.effort:'')
      const keepSession=(step.session||step.lastPrompt)&&allowed(active)
      const token=settings.lockAccount||step.routing.accountLocked||step.routing.manual||step.routing.locked||step.routing.nominated&&allowed(original) ? original : keepSession ? active :
        preferredAccount(original,rows.filter(r=>allowed(r.token)&&(!step.effort||r.efforts.includes(step.effort))),settings,this.engine.commands)
      const fallback=settings.lockAccount||step.routing.accountLocked||step.routing.locked||step.routing.manual?null:step.routing.backup
      if(allowed(token) || (fallback&&allowed(fallback))){
        const use=allowed(token)?token:fallback
        const row=resolveChoice(rows,use)
        const explicitEffort = (() => { try { return effortOf(use) } catch { return undefined } })()
        const beforeAgent=step.agent, beforeModel=step.model
        step.agent=use.slice(1).split(':')[0]
        step.model=row.model||undefined
        const stats=row.resource?.modelStats?.[JSON.stringify([row.protocol,row.model,domain])]||
          row.resource?.stats?.[JSON.stringify([step.agent,row.model,domain])]
        step.effort=explicitEffort || (use===token&&step.agent===beforeAgent&&step.model===beforeModel ? step.effort : undefined)
        let habitReason=''
        if((!step.effort || process.env.FUGUE_LOW_COST_TEST==='1') && !step.routing.manual && !step.routing.locked){
          const base=learnedEffort(stats,row.protocol,row.efforts,level,mode,step.review,escalate)
          const topic=topicOf(step.review?step.originalRequest:step.node.title,domain)
          const role=step.review?'review':step.readOnly?'analysis':'work'
          const rate=stats?.decayedCount?stats.decayedWins/stats.decayedCount:stats?.wins/stats?.count
          const pick=stats?.count>=3&&rate<.5?null:learnedPick(row.resource||{},row.model,topic,role,level)
          step.effort=effortChoice(base,pick,row.efforts,level,mode,escalate)
          if(step.effort!==base)habitReason=pick.effortReason
        }
        if(use!==original) step.reassigned=original+' → '+use
        step.decision={
          habit:!!habitReason||!!step.routing.habit&&!step.routing.manual&&use===step.routing.confirmed,
          level,domain,mode,remaining:row.remaining,cost:row.cost,effort:step.effort,
          upgraded:!!step.routing.upgraded,
          reason:original!==step.routing.confirmed?(assigned?.remaining<=Math.max(10,(settings.reserve||0)+5)?'优先保护剩余额度':'根据上游结果重新选择已批准的模型'):use===token?(token===original?step.routing.reason:'同模型账号优选'):'原候选不可用。'+step.routing.backupReason,
          selected:Date.now(),
        }
        if(habitReason&&!step.decision.reason?.includes(habitReason))
          step.decision.reason=[habitReason,step.decision.reason].filter(Boolean).join(' · ')
        return use
      }
      if(!(step.review && !settings.lockAccount && !step.routing.accountLocked && !step.routing.manual && !step.routing.locked && ['auto','pool-wait'].includes(settings.failover)))
        throw Error('已确认的模型不可用或未达到额度预留要求，请调整分工。')
    }
    for(const r of resources){
      if(!r.models?.length){
        if(!permitted({model:'',protocol:r.protocol},settings,mode,level,step.routing.manual))r.available=false
        continue
      }
      r.models=r.models.filter(model=>permitted({...observedCost(r.stats,r.agent,model),model,protocol:r.protocol},settings,mode,escalate?'high':level))
      if(!r.models.length)r.available=false
    }
    const title = step.node.title
    const pick = candidates => choose({
      title,subject:step.review?step.originalRequest:undefined,readOnly:step.readOnly,review:step.review,reuse:options.reuse,escalate,demand,hint:{ title,level:escalate?'high':level,domain },
    },step.vision?forImages(candidates):candidates,escalate?'quality':mode,prior)
    let next=pick(resources)
    if(next?.model && !settings.lockAccount && !step.routing.accountLocked && settings.accountPolicy && !step.routing.manual && !step.routing.locked && !options.reuse){
      const preferred=preferredAccount(next.token,catalog(resources,step.vision),settings,this.engine.commands)
      if(preferred!==next.token){
        const id=preferred.slice(1).split(':')[0]
        const alternative=pick(resources.filter(r=>r.agent===id).map(r=>({...r,models:[next.model]})))
        if(alternative&&alternative.effort===next.effort)next=alternative
      }
    }
    if (!next)
      throw Error('账号不可用、已限额或未达到预留要求，请刷新额度或调整分工。')
    const old = step.agent + (step.model ? ' · ' + step.model : '')
    const observed = observedCost(resources.find(r=>r.agent===next.agent)?.stats, next.agent, next.model)
    step.decision = {
      habit:!!next.habit,
      level: next.level,
      domain: next.domain,
      mode: step.review || escalate ? 'quality' : mode,
      remaining: next.remaining,
      window: next.window,
      group: next.group,
      observed: next.at,
      effort: next.effort,
      fast: next.fast,
      cost: observed.cost,
      expiring: next.expiring,
      upgraded: !!step.routing.upgraded,
      reason: next.reason,
      selected: Date.now(),
    }
    step.agent = next.agent
    step.model = next.model || undefined
    step.effort = next.effort || undefined
    const current = step.agent + (step.model ? ' · ' + step.model : '')
    if (current !== old) step.reassigned = old + ' → ' + current
    return next.token
  }
  planner(owner, mode, pool, vision=false, title='任务') {
    const resources = this.resources(owner).filter((r) =>
      pool.includes(r.agent) && (!vision || supportsVision(r.protocol)),
    )
    const pinned=this.settings().planner
    if(pinned){
      const id=pinned.slice(1).split(':')[0]
      const resource=this.engine.agentNames().includes(id)&&this.resources(id).find(r=>r.agent===id)
      const row=resource&&resolveChoice(catalog([resource],vision),pinned)
      if(row&&modelExcluded(this.settings(),row.protocol,row.model))throw Error('主 Agent已排除自动选择，请切换主 Agent。')
      if(!row||!row.read||!permitted(row,this.settings(),mode,'medium',true))throw Error('指定主 Agent不可用，请在输入区重新选择。')
      return pinned
    }
    const rows=catalog(resources,vision).filter(x=>x.read&&permitted(x,this.settings(),mode,'medium'))
    const best=ranked(rows,this.settings(),mode,{title,domain:'general',level:'medium',planning:true},true)[0]
    const choice=best?.row
    if (
      !choice &&
      resources.some(
        (r) =>
          supportsReadOnly(r.protocol) &&
          (r.reserve || quotaOf(r).blocked),
      )
    )
      throw Error('已授权的规划账号额度不足，请稍后再试或直接编辑清单。')
    if (!choice)
      throw Error('没有可用的只读规划账号，可直接编辑或授权支持规划的账号。')
    return best.learnedStrength?choice.token+'~'+best.effort:choice.token
  }
}
