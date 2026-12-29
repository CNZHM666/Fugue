import {launch,agentConfig} from './agents.mjs'
import {modelExcluded,learnable,modelGroup,turnRole} from './routing.mjs'

// Account identities and in-flight locks never leave memory. Measurements are
// observed percentage points, not prices or claims about provider billing.
const active=new Set()
export function reading(protocol,windows,model,now=Date.now()){
  const group=protocol==='antigravity'?modelGroup(windows,model):undefined
  if(!group&&windows.some(w=>w.group))return
  const result={}
  for(const w of windows){
    if(w.group!==group||!['weekly','5h'].includes(w.window)||!Number.isFinite(w.remaining)||
      w.remaining<0||w.remaining>100||!Number.isFinite(w.at)||now-w.at>90000||w.at>now||
      !Number.isFinite(w.reset)||w.reset<=now)continue
    if(result[w.window])return
    result[w.window]={remaining:w.remaining,at:w.at,reset:w.reset,...(w.requestedAt?{requestedAt:w.requestedAt}:{})}
  }
  if(Object.keys(result).length)return {group,windows:result}
}

export function difference(before,after,started){
  if(!before||!after||before.group!==after.group)return
  const windows={}
  for(const [name,a] of Object.entries(before.windows)){
    const b=after.windows[name]
    if(!b||a.reset!==b.reset||b.at<=Math.max(started,a.at)||a.remaining<b.remaining)continue
    windows[name]={before:a.remaining,after:b.remaining,points:+(a.remaining-b.remaining).toFixed(6)}
  }
  if(Object.keys(windows).length)return {group:before.group,windows}
}

// A slow provider may only return a reading after the next turn has started.
// Carry the baseline across consecutive turns of one goal, never across users,
// parallel jobs or unrelated goals. A batch is reported once, not learned as
// the price of its final model.
const boundaries=new Map()
export function watchQuota(scheduler,turn,model,agent,run){
  if(!scheduler?.costReading)return
  const initial=scheduler.costReading(agent,model)
  if(!initial){turn.quotaStatus='unsupported';return}
  turn.quotaStatus='pending'
  const {key,identity,protocol}=initial
  const scope=turn.usageId||run?.steps[turn.index]?.goal||run?.id
  const phase=turn.phase||(turn.planId?'plan':turn.role==='review'?'review':'work')
  const lock={turn,phase,key,identity,protocol,scope,scheduler,started:Date.now(),before:initial.reading,count:1}
  const boundary=boundaries.get(key)
  if(boundary&&Object.values(lock.before?.windows||{}).some(w=>w.at<boundary))lock.before=undefined
  for(const peer of active){
    if(!(peer.key===key||identity&&identity===peer.identity||
      protocol===peer.protocol&&(!identity||!peer.identity)))continue
    // A native event may already supply a boundary while a slower refresh is
    // in flight. Consume it synchronously before grouping the next call.
    if(peer.ended&&!peer.overlap&&peer.close?.())continue
    if(peer.ended&&peer.scheduler===scheduler&&scope&&scope===peer.scope&&key===peer.key&&
        identity===peer.identity&&peer.before&&peer.before.group===initial.reading?.group&&!peer.overlap){
      lock.before=peer.before
      lock.started=peer.started
      lock.count+=peer.count
      if(lock.phase!==peer.phase)lock.phase='mixed'
      peer.turn.quotaStatus='batch'
      peer.superseded=true
      active.delete(peer)
    }else lock.overlap=peer.overlap=true
  }
  active.add(lock)
  return async function finish(cancel=false){
    let timer
    const gap=reason=>{
      if(!lock.superseded&&!turn.quotaCost){
        turn.quotaStatus=reason
        try{scheduler.saveMeasurement?.(turn,run)}catch{}
      }
    }
    let missing='timeout'
    try{
      lock.ended=Date.now()
      boundaries.set(key,lock.ended)
      if(cancel||lock.overlap)return gap(cancel?'cancelled':'overlap')
      if(!lock.before)return gap(initial.reason||'baseline')
      const sample=()=>{
        const end=scheduler.costReading(agent,model)
        if(lock.overlap||lock.superseded){missing='overlap';return}
        if(end?.key!==key||end.identity!==identity){missing='identity';return}
        if(!end.reading){missing=end.reason||'unavailable';return}
        const windows=Object.fromEntries(Object.entries(end.reading.windows)
          .filter(([,w])=>w.at>=lock.ended&&(!w.requestedAt||w.requestedAt>=lock.ended)))
        if(!Object.keys(windows).length){missing='stale';return}
        const diff=difference(lock.before,{...end.reading,windows},lock.started)
        if(!diff)missing='reset'
        return diff
      }
      lock.close=()=>{
        try{
          const value=sample()
          if(!value)return false
          lock.superseded=true
          active.delete(lock)
          if(lock.count>1)value.calls=lock.count
          value.phase=lock.phase
          value.kind=lock.count>1?'batch':'single'
          value.delayMs=Math.max(0,Date.now()-lock.ended)
          turn.quotaCost=value
          turn.quotaStatus='measured'
          scheduler.saveMeasurement?.(turn,run)
          return true
        }catch{return false}
      }
      let value=lock.close()
      if(!value){
        const limit=new Promise(resolve=>{timer=setTimeout(resolve,30000);timer.unref?.()})
        // An already pending probe can have started before the model exited.
        for(let i=0;i<2&&!value&&!lock.superseded&&!lock.overlap;i++){
          if(!await Promise.race([Promise.resolve(scheduler.probe(agent)).then(()=>true),limit])){missing='timeout';break}
          value=lock.close()
        }
      }
      if(!value)gap(lock.overlap?'overlap':missing)
    }catch{
      gap('unavailable')
      // Telemetry failure must never change a task outcome.
    }finally{clearTimeout(timer);active.delete(lock)}
  }
}

export function meteredLaunch(scheduler,turn,{measurementRun,manualModel=false,...args},event){
  const {protocol}=agentConfig(args.agent,args.commands)
  if(!manualModel && modelExcluded(scheduler?.settings?.(),protocol,args.model))
    throw Error('该模型已排除自动选择，请更换模型或在模型偏好中恢复。')
  if(args.materials?.images?.length||(args.session||args.mcp)&&['acp','cursoragent','antigravity','opencode'].includes(protocol))
    args.resource=scheduler?.resources?.(args.agent,true,false,[args.agent])?.find(r=>r.agent===args.agent)
  if(measurementRun&&args.materials?.names?.length){
    turn.attachmentNames=args.materials.names
    turn.attachmentSet=args.materials.id
  }
  if(args.session&&protocol==='codex'){
    const history=measurementRun?.snapshots??scheduler?.planSamples?.()??[]
    args.previousUsage=history.findLast(t=>t.meter?.at(-1)?.trace?.threadId===args.session)?.meter.at(-1)
  }
  let finish
  try{finish=watchQuota(scheduler,turn,args.model,args.agent,measurementRun)}catch{}
  if(!finish)return launch(args,event)
  let cancelled=false
  try{
    const handle=launch(args,(type,value)=>{
      if(type==='exit')void finish(cancelled)
      return event(type,value)
    })
    const kill=handle.kill
    handle.kill=(...a)=>{cancelled=true;return kill?.apply(handle,a)}
    return handle
  }catch(err){finish(true);throw err}
}

export function costHistory(runs,plans=[]){
  const buckets={}
  const add=(t,role,level,success)=>{
    if(!t.quotaCost?.windows||t.quotaCost.calls>1||!t.agent)return
    const model=t.model||t.meter?.[0]?.model
    if(!model)return
    const key=JSON.stringify([t.agent,model,role,level,t.quotaCost.group||''])
    const bucket=buckets[key]??={}
    for(const [win,data] of Object.entries(t.quotaCost.windows)){
      if(!['weekly','5h'].includes(win)||!Number.isFinite(data?.points)||data.points<0||data.points>100)continue
      const stat=bucket[win]??={count:0,wins:0,positive:0,points:0}
      if(stat.count>=24)continue
      stat.count++
      if(success)stat.wins++
      if(data.points>0)stat.positive++
      stat.points+=data.points
    }
  }
  for(const t of plans.slice(-120).reverse())if(typeof t.validPlan==='boolean')add(t,'plan','medium',t.validPlan)
  for(const r of [...runs].sort((a,b)=>b.created-a.created).slice(0,120)){
    for(const t of [...(r.snapshots||[])].reverse()){
      if(!t.outcome||!learnable(t))continue
      const role=turnRole(r,t)
      add(t,role,t.decision?.level||'medium',t.outcome==='ok'||role==='review'&&t.outcome==='rejected')
    }
  }
  return buckets
}
