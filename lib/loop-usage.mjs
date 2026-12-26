import {cacheSample,promptTokens} from './providers.mjs'

const valid=n=>Number.isSafeInteger(n)&&n>=0

// A plan may have multiple attempts. Deduplicate physical calls, not plans.
export function loopCalls(run,plans=[]){
  const ids=new Set((run.steps||[]).flatMap(s=>s.planIds||[]))
  const seen=new Set()
  const planning=ids.size?(typeof plans==='function'?plans():plans).filter(t=>{
    if(!ids.has(t.planId)||t.callId&&seen.has(t.callId))return false
    if(t.callId)seen.add(t.callId)
    return true
  }):[]
  const missingPlans=ids.size-new Set(planning.map(t=>t.planId)).size
  const all=[...planning,...(run.snapshots||[]),...(run.dynamicSubtasks||[])]
  return {planning,all,missingPlans}
}

function measured(turns){
  let total=0,reported=0,rounds=0,cached=0,output=0,peakInput=0
  let complete=true,hasOutput=true,hasInput=true
  const sourceStats={queries:0,reads:0,hits:0,bytes:0,inventories:0,repeated:0,prefetched:0,reusedLines:0,prefetchMs:0,previewLines:0}
  for(const t of turns){
    for(const key of Object.keys(sourceStats)){
      const n=t.contextMetrics?.sourceStats?.[key]
      if(valid(n))sourceStats[key]+=n
    }
    const meter=Array.isArray(t.meter)?t.meter:[t.meter].filter(Boolean)
    if(!meter.length||!meter.every(m=>valid(m?.total))){
      complete=hasInput=hasOutput=false
      if(valid(t.tokens)){total+=t.tokens;reported++}
      continue
    }
    reported++
    for(const m of meter){
      total+=m.total
      rounds++
      const sample=cacheSample(m)
      if(sample)cached+=sample.read
      else complete=false
      if(valid(m.output)&&m.output<=m.total)output+=m.output
      else hasOutput=false
      if(valid(m.output)&&m.output<=m.total||valid(m.input))peakInput=Math.max(peakInput,promptTokens(m))
      else hasInput=false
    }
  }
  return {calls:turns.length,reported,rounds,total:reported?total:null,
    cached:complete&&reported?cached:null,output:hasOutput&&reported?output:null,
    fresh:complete&&hasOutput&&reported?total-output-cached:null,peakInput:hasInput&&rounds?peakInput:null,
    ...(sourceStats.queries?{sourceStats}:{})}
}

export function loopUsage(run,plans=[],calls=loopCalls(run,plans)){
  const {all,planning,missingPlans}=calls
  const turns=run.snapshots||[]
  const stages={
    discussion:planning.filter(t=>t.discussion),planning:planning.filter(t=>!t.discussion),
    work:turns.filter(t=>!run.steps?.[t.index]?.review),review:turns.filter(t=>run.steps?.[t.index]?.review),
    subtask:run.dynamicSubtasks||[]
  }
  const summary=measured(all)
  return {...summary,missingPlans,partial:missingPlans>0||summary.reported<summary.calls,
    stages:Object.fromEntries(Object.entries(stages).filter(([,items])=>items.length).map(([key,items])=>[key,measured(items)]))}
}
