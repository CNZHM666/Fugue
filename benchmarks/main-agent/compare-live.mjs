// Compare one explicit pair, never pick the fastest run from a directory.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import path from 'node:path'

function summarize(file){
  const sample=JSON.parse(fs.readFileSync(file,'utf8'))
  const {calls,loopUsage:u}=sample
  assert.ok(u&&!u.partial&&u.calls===calls.length&&u.reported===calls.length,'Incomplete metering')
  assert.equal(sample.feedback.tokens,u.total)
  assert.equal(u.cached+u.fresh+u.output,u.total)
  for(const key of ['total','cached','output','rounds']){
    assert.equal(calls.reduce((n,c)=>n+c[key],0),u[key],key)
  }
  for(const call of calls){
    if(!call.increments)continue
    assert.equal(call.increments.length,call.rounds)
    for(const k of ['input','cached','output','total']){
      assert.equal(call.increments.reduce((n,m)=>n+m[k],0),call[k],k)
    }
  }
  const counts={elapsedMs:sample.elapsedMs,planMs:sample.planMs,afterPlanMs:sample.elapsedMs-sample.planMs,
    rounds:u.rounds,total:u.total,cached:u.cached,fresh:u.fresh,output:u.output,peakInput:u.peakInput}
  return {file:path.basename(file),sample,counts}
}

const [a,b]=process.argv.slice(2)
if(!a||!b)throw Error('Usage: node benchmarks/main-agent/compare-live.mjs before.json after.json')
const before=summarize(a),after=summarize(b)
for(const k of ['kind','text','model','mode','effort','permission','maxSubtasks']){
  assert.equal(before.sample[k],after.sample[k],'Different '+k)
}
const change=Object.fromEntries(Object.entries(after.counts).map(([key,value])=>{
  const old=before.counts[key]
  return [key,{before:old,after:value,delta:value-old,percent:old?+((value/old-1)*100).toFixed(2):null}]
}))
const meta=({file,sample:s})=>({file,build:s.build,autoStart:s.autoStart,confirmed:s.confirmed,
  finalVerified:s.finalVerified??s.verified,delegationVerified:s.delegationVerified??null,
  roles:s.calls.map(c=>({role:c.role,model:c.model,effort:c.effort,rounds:c.rounds,total:c.total,elapsed:c.elapsed}))})
console.log(JSON.stringify({kind:before.sample.kind,before:meta(before),after:meta(after),change},null,2))
