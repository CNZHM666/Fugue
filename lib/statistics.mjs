import {cacheSample} from './providers.mjs'

import {tokenCost} from './pricing.mjs'
const valid=n=>Number.isSafeInteger(n)&&n>=0
const cache=new WeakMap()
function meter(row,m,time){
  row.tokens+=m.total
  const read=valid(m.read)&&m.read<=m.total?m.read:null
  row.read+=read??0
  const sample=cacheSample(m)
  if(sample){
    row.cacheInput+=sample.base
    row.cacheRead+=sample.read
  }
  for(const k of ['input','write','thought'])if(valid(m[k]))row[k]=(row[k]||0)+m[k]
  const {input,output,write=0}=m
  if(!valid(input)||!valid(output)||!valid(write)||read===null)return
  // Some CLIs include cache reads in input, others report them separately.
  const base=m.total-output-read-write
  if(base<0||![base,base+read+write].includes(input))return
  row.fresh+=base+write
  row.output+=output
  const cost=tokenCost(row.model,base,read,output,write,time)
  if(cost===undefined)return
  row.priced+=m.total
  row.cost+=cost
}

function project(scheduler,first,now){
  const runs=scheduler.engine?.runs
  const key=[+first,scheduler.usageRevision?.(),scheduler.planSamples?.().length,...Array.from(runs?.values()||[],r=>
    [r.id,r.updated,r.activeMs,r.snapshots?.length,r.dynamicSubtasks?.length].join(':'))].join('|')
  const prev=cache.get(scheduler)
  if(prev?.key===key&&now>=prev.now&&now-prev.now<5000&&now<prev.next)return prev.rows
  const groups=new Map()
  let next=Infinity
  scheduler.summary(0,false,(turn,phase,ms)=>{
    if(turn.time>now){next=Math.min(turn.time,next);return}
    const agent=typeof turn.agent==='string'?(scheduler.usageAgent?.(turn.agent,turn.time)??turn.agent):'unknown'
    const stamp=new Date(turn.time)
    stamp.setMinutes(0,0,0)
    if(stamp<first)stamp.setHours(0)
    const items=Array.isArray(turn.meter)?turn.meter.filter(t=>valid(t?.total)):[]
    const models=new Map()
    for(const m of items.length?items:[{}]){
      const model=[m.model,turn.model].find(v=>typeof v==='string'&&v.trim())?.trim()||''
      if(!models.has(model))models.set(model,[])
      if(items.length)models.get(model).push(m)
    }
    let primary=true
    for(const [model,meters] of models){
      const k=JSON.stringify([+stamp,agent,model])
      if(!groups.has(k))groups.set(k,{time:+stamp,agent,model,calls:0,plans:0,subtasks:0,reviews:0,
        tokens:0,read:0,missing:0,cacheKnown:0,cacheRead:0,cacheInput:0,fresh:0,output:0,
        cost:0,priced:0,longest:0,participations:0,extraPlans:0,extraSubs:0,extraReviews:0})
      const row=groups.get(k)
      row.participations++
      if(primary)row.calls++
      if(phase==='规划')row[primary?'plans':'extraPlans']++
      if(phase==='子任务')row[primary?'subtasks':'extraSubs']++
      if(phase==='复核')row[primary?'reviews':'extraReviews']++
      primary=false
      if(valid(ms))row.longest=Math.max(row.longest,ms)
      if(!meters.length)row.missing++
      else if(meters.every(m=>valid(m.read)&&m.read<=m.total))row.cacheKnown++
      for(const m of meters)meter(row,m,turn.time)
    }
  })
  const rows=[...groups.values()]
  cache.set(scheduler,{key,now,next,rows})
  return rows
}

// Only aggregates leave the scheduler. No prompts, paths, session IDs or responses.
export function statistics(engines,now=new Date()){
  const first=new Date(now)
  first.setHours(0,0,0,0)
  first.setDate(first.getDate()-364)
  const rows=[],older=[],merged=new Map()
  for(const {scheduler} of engines.filter(Boolean)){
    for(const row of project(scheduler,first,+now)){
      const key=JSON.stringify([row.time,row.agent,row.model])
      const dest=merged.get(key)
      if(!dest){
        const copy={...row}
        merged.set(key,copy)
        ;(row.time<first?older:rows).push(copy)
      }else for(const field of Object.keys(row)){
        if(field==='longest')dest.longest=Math.max(dest.longest,row.longest)
        else if(field!=='time'&&typeof row[field]==='number')dest[field]=(dest[field]||0)+row[field]
      }
    }
  }
  return {now:+now,rows:rows.sort((a,b)=>a.time-b.time),older}
}
