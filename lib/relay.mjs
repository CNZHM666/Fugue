import {effortOf,modelOf} from './agents.mjs'
import {catalog,permitted} from './planning.mjs'
import {classifyError,modelExcluded,recommendedEffort} from './routing.mjs'

export const relayScopes=['exact','effort','provider','any']

export function accountFamily(id,commands={}) {
  const proto=commands[id]?.protocol||id
  return proto==='codebuddy'?proto+'-'+(commands[id]?.region==='intl'?'intl':'cn'):proto
}
export function relayEnabled(settings,route={}) {
  return !settings.lockAccount&&!route.accountLocked&&['pool-wait','auto'].includes(settings.failover)
}
export function quotaFailure(message){
  return classifyError(message)==='limit'&&!/insufficient_quota|payment|billing|balance|余额不足|欠费|unauthorized|invalid.api.key|authentication failed/i.test(message)
}
export function accountPinned(text=''){
  return /(?:不允许|禁止|不要|不得|不准|别)(?:自动)?(?:切换|更换|换)(?:其他|其它|别的)?(?:账号|账户|号)|(?:只(?:用|允许|使用)|仅(?:用|允许|使用)|锁定|固定)(?:当前|这个|该|指定的)?(?:账号|账户)|(?:只(?:用|使用)|仅(?:用|使用)|锁定|固定)\s*(?:codex|claude|账号|账户)\s*[-#]?\d+\b|do not switch accounts|only (?:this|the current) account/i.test(text)
}
export function modelToken({agent,model,effort}){
  return '@'+agent+(model||effort?':'+(model?encodeURIComponent(model):''):'')+(effort?'~'+effort:'')
}
export function modelSlot(token) {
  return {agent:token.slice(1).split(':')[0],model:modelOf(token),effort:effortOf(token)}
}

export function relayCandidates(step,resources,settings,commands,exclude=[],options={}) {
  const route=step.routing||step.relayPool||{}
  const interactive=!!options.interactive
  if(!interactive&&!relayEnabled(settings,route))return []
  const allowed=interactive
    ? Object.keys(settings.relay||{}).filter(id=>settings.relay[id]===true)
    : (route.relay??route.pool??[])
  const denied=new Set([...exclude,step.agent])
  const family=accountFamily(step.agent,commands)
  const scope=route.locked||route.manual||step.review||step.manualModel?'exact':(settings.relayScope??'exact')
  const maxAutoTier=relayScopes.indexOf(scope)
  const seen=new Set()
  const candidates=[]
  const now=Date.now()
  for(const row of catalog(resources,step.vision)){
    const r=row.resource,id=r.agent
    if(!allowed.includes(id)||settings.relay?.[id]!==true||denied.has(id)||
       r.sharedWith?.some(a=>denied.has(a))||r.unavailable||r.cached||
       modelExcluded(settings,row.protocol,row.model))continue
    if((step.readOnly||step.review||step.node?.meta?.readonly)&&!row.read)continue
    const sameFamily=accountFamily(id,commands)===family
    const same=sameFamily&&(step.model||'')===row.model
    const compatible=!step.effort||row.efforts.includes(step.effort)
    const tier=same?(compatible?0:1):sameFamily?2:3
    if(!interactive&&tier>maxAutoTier)continue
    if(!interactive&&!permitted(row,settings,route.mode,route.level,same&&(route.manual||route.planner||step.manualModel)))continue
    const measured=Number.isFinite(row.remaining)
    if(measured&&row.remaining<=Math.max(0,settings.reserve||0))continue
    if(!interactive&&!measured&&(settings.reserve>0||scope==='exact'&&['codex','claude','antigravity'].includes(row.protocol)))continue
    if(interactive&&!measured&&row.remaining===0)continue
    const effort=compatible?step.effort:!row.efforts.length?undefined:recommendedEffort(row.protocol,row.efforts,route.level||'medium',route.mode||settings.mode||'balanced',step.review)
    const win5h=r.windows?.find?.(w=>w.window==='5h'&&Number.isFinite(w.reset)&&w.reset>now&&Number.isFinite(w.remaining))
    const expiringSoon=settings.preferences?.expiring!==false&&!!win5h&&
      (win5h.reset-now)<=9000000&&win5h.remaining>=Math.max((settings.reserve||0)+10,20)
    const resetAt=expiringSoon?win5h.reset:Infinity
    const key=`${id}:${row.model||''}`
    if(seen.has(key))continue
    seen.add(key)
    const autoEligible=relayEnabled(settings,route)&&tier<=maxAutoTier
    candidates.push({
      row,
      tier,
      agent:id,
      label:commands?.[id]?.label||id,
      protocol:row.protocol,
      model:row.model||undefined,
      effort,
      token:modelToken({agent:id,model:row.model||undefined,effort}),
      measured,
      remaining:measured?Math.round(row.remaining):null,
      expiringSoon,
      resetAt,
      windowResetAt:Number.isFinite(win5h?.reset)?win5h.reset:null,
      kind:tier<=1?'same_model':tier===2?'same_provider':'cross_vendor',
      reason:['同模型跨账号续跑','同模型调强度续跑','同平台备选接力','授权跨平台接力'][tier],
      autoEligible,
      crossVendor:tier===3,
    })
  }
  candidates.sort((a,b)=>Number(b.measured)-Number(a.measured)||a.tier-b.tier||
    Number(b.expiringSoon)-Number(a.expiringSoon)||a.resetAt-b.resetAt||
    (b.row.remaining??-1)-(a.row.remaining??-1))
  if(!interactive)return candidates
  // Keep best candidate per physical account so decision cards stay crisp and diverse.
  const byAccount=[]
  const usedAgents=new Set()
  for(const item of candidates){
    if(usedAgents.has(item.agent))continue
    usedAgents.add(item.agent)
    byAccount.push(item)
    if(byAccount.length>=4)break
  }
  return byAccount
}

// Select a physical account for the active model, never for a stale original
// assignment. Both the authorization captured at submission and live grants apply.
export function relayChoice(step,resources,settings,commands,exclude=[]) {
  return relayCandidates(step,resources,settings,commands,exclude,{interactive:false})[0]
}

// Read-only stages may replay a request after a transport quota error. Never
// replay a commit, an approval, or the partial structured answer of a failed CLI.
export function readRelay(engine,token,{ticket,vision,text,mode,planner=true}={}){
  const scheduler=engine.scheduler
  const source=modelSlot(token)
  const route={owner:source.agent,planner,mode,level:'medium',relay:ticket?.relayPool??scheduler?.relayIds?.()??[],
    accountLocked:accountPinned(text)}
  const failed=[]
  let active=token
  const change=async error=>{
    const slot=modelSlot(active)
    const cfg=scheduler?.settings?.()||{}
    if(ticket?.cancelled||failed.length>=2||!route.relay.length||!relayEnabled(cfg,route)||
       modelExcluded(cfg,engine.commands?.[slot.agent]?.protocol||slot.agent,slot.model))throw error
    failed.push(slot.agent)
    await scheduler.refreshRelay(route,failed)
    if(ticket?.cancelled)throw Error('已取消接力')
    if(cfg.planner!==scheduler.settings().planner)throw Error('主 Agent 已切换，请重新发送。')
    const step={...slot,readOnly:true,vision,routing:route}
    const next=scheduler.findRelay(step,failed)
    if(!next)throw error
    const previous=active
    active=modelToken(next)
    const label=s=>[engine.commands?.[s.agent]?.label||s.agent,s.model,s.effort].filter(Boolean).join(' · ')
    const message='额度接力 · '+label(slot)+' → '+label(next)
    ticket?.stage?.(message)
    ticket?.onActivity?.({kind:'接力',label:message,status:'done'})
    if(ticket){
      delete ticket.sample
      delete ticket.resume
      ;(ticket.relays??=[]).push({from:previous,to:active})
    }
  }
  return {
    get token(){return active},
    async prepare(){
      if(scheduler?.quotaLimited?.(source))await change(Error('主 Agent不可用，请检查接力账号、模型和预留额度。'))
      return active
    },
    async run(call){
      const first=active
      for(;;){
        if(ticket?.cancelled)throw Error('已取消接力')
        if(active!==token&&(!relayEnabled(scheduler.settings(),route)||!scheduler.relayIds().includes(modelSlot(active).agent)))
          throw Error('接力授权已撤回。')
        try{return await call(active,active!==first)}
        catch(error){
          if(ticket?.cancelled||!quotaFailure(error.message)||!scheduler?.findRelay)throw error
          const slot=modelSlot(active)
          scheduler.block(slot.agent,slot.model)
          await change(error)
        }
      }
    },
  }
}
