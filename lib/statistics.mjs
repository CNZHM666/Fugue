import {cacheSample} from './providers.mjs'

// Standard USD per million tokens: input, cached input, output.
// https://developers.openai.com/api/docs/models/gpt-5.4
// https://platform.claude.com/docs/en/about-claude/pricing
const rates=new Map([
  ['gpt-6.3-astra',[8,.4,40]],['gpt-6.2-sol',[2,.1,10]],['gpt-6.1-sol',[2,.1,10]],
  ['gpt-6.1-terra',[1,.05,5]],['gpt-6-luna',[.1,.01,.5]],
  ['gpt-5.6-luna',[.2,.02,1.2]],['gpt-5.6-sol',[5,.5,30]],
  ['gpt-5.5',[5,.5,30]],['gpt-5.2',[1.75,.175,14]],['gpt-5.1',[1.25,.125,10]],
  ['gpt-5-mini',[.25,.025,2]],
  ['gpt-5.4-mini',[.75,.075,4.5]],['gpt-5.4-nano',[.2,.02,1.25]],
  ['gemini-4-carbon',[4,.2,20]],['gemini-4-neon',[3,.15,15]],
  ['gemini-3-flash-preview',[.5,.05,3]],['gemini-2.5-flash-lite',[.1,.01,.4]],
  ['gemini-2.5-flash',[.3,.03,2.5]],['gemini-2.5-pro',[1.25,.125,10]],
  ['deepseek-flash',[.3,.006,1.2]],['deepseek-v4-pro',[1.32,.044,3.96]],
  ['grok-4.7',[2,null,6]],['qwen4-max',[1.5,null,4.5]],
  ['kimi-k3',[3,.3,15,3]],['glm-5.3-flash',[.15,.03,.5,0]],
  ...['glm-5.1','glm-5.2','glm-5.3','glm-5.4'].map(id=>[id,[1.4,.26,4.4,0]]),
  ['gpt-5',[1.25,.125,10]],['gpt-5.4',[2.5,.25,15]],
  ['claude-sonnet-4-5',[3,.3,15]],['claude-sonnet-4-6',[3,.3,15]],
  ['claude-opus-4-5',[5,.5,25]],['claude-opus-4-6',[5,.5,25]],
  ['claude-haiku-4-5',[1,.1,5]]
])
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
  const id=row.model.toLowerCase().replace(/^(openai|anthropic|google|deepseek|xai|moonshotai|zai|qwen)\//,'').replace(/-\d{4}-?\d\d-?\d\d$/,'')
  let rate=rates.get(id)
  if(!Array.isArray(rate)||write&&rate[3]==null||read&&rate[1]==null)return
  if(id==='gemini-2.5-pro'&&base+read>200000)rate=[2.5,.25,15]
  if(id.startsWith('gpt-')&&base+read>272000){
    if(!/^gpt-(6|5\.6)/.test(id))return
    rate=[2*rate[0],2*rate[1],1.5*rate[2]]
  }
  if(id.startsWith('claude')&&base+read>200000)return
  if(id.startsWith('deepseek-')){
    const date=new Date(time),hour=date.getUTCHours()
    const peak=date.getUTCDay()%6!==0&&(hour>=1&&hour<4||hour>=6&&hour<10)
    if(!peak)rate=rate.map(n=>n/2)
  }
  row.priced+=m.total
  row.cost+=(base*rate[0]+read*rate[1]+output*rate[2]+write*(rate[3]||0))/1e6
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
