import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {watchQuota,costHistory} from '../lib/quota-cost.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {goal} from '../lib/goals.mjs'
import {readPlan} from '../lib/outline.mjs'
import {verdict} from '../lib/acceptance.mjs'
import {rankModels,plannedDemand,forecast,permitted} from '../lib/routing.mjs'
import {stagedEvidence,switchContext} from '../lib/handoff.mjs'
import {adapt} from '../lib/adaptive.mjs'

function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-result-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  fs.mkdirSync(path.join(root,'.agent-runs'))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Project\n')
  return root
}

test('延迟读数合并同目标连续调用，只归入一次且不冒充每次调用消耗',async()=>{
  const reset=Date.now()+50000
  const state={at:Date.now(),remaining:80,reset}
  const saved=[]
  let resolve
  const pending=new Promise(r=>{resolve=r})
  const s={costReading:()=>({protocol:'codex',identity:'id',key:'late',reading:{windows:{weekly:{...state}}}}),
    probe:()=>pending,saveMeasurement:t=>saved.push(t)}
  const a={usageId:'g',phase:'work'},b={agent:'codex',model:'m',outcome:'ok',usageId:'g',phase:'review'}
  const waiting=watchQuota(s,a,'m','codex')()
  const end=watchQuota(s,b,'m','codex')()
  state.at=Date.now()+5
  state.remaining=77
  resolve()
  await Promise.all([waiting,end])
  assert.deepEqual(saved,[b])
  assert.equal(b.quotaCost.windows.weekly.points,3)
  assert.equal(b.quotaCost.calls,2)
  assert.equal(b.quotaCost.phase,'mixed')
  assert.deepEqual(costHistory([{snapshots:[b]}]),{})
})

test('延迟规划计量重启后只关联原调用，不增加次数',t=>{
  const root=fixture(t)
  const scheduler=()=>new Scheduler({root},()=>({}),()=>{},()=>({}))
  const s=scheduler()
  const sample={planId:'p',time:1,validPlan:true}
  s.recordPlan(sample)
  sample.quotaCost={windows:{weekly:{points:1}}}
  s.saveMeasurement(sample)
  s.saveMeasurement({...sample,time:2})
  assert.deepEqual(scheduler().planSamples(),[sample])
})

test('普通持续目标无需额外复核，保留显式复核和跨模型要求，避开未知默认型号',async t=>{
  const root=fixture(t)
  const engine={root,commands:{},runs:new Map(),scheduler:{
    ids:()=>['codex','claude'],settings:()=>({expensive:'never'}),planner:()=>'@claude:mini',
    resources:()=>[{agent:'codex',protocol:'codex',models:[],available:true,quota:{remaining:100,at:Date.now()}},
      {agent:'claude',protocol:'claude',models:['mini'],available:true}]}}
  const unresolved={model:'',protocol:'codex',cost:'未知'}
  assert.equal(permitted(unresolved,{expensive:'never'}),false)
  assert.equal(permitted(unresolved,{expensive:'never'},true),true)
  const draft=(title,extra={})=>goal(engine,readPlan(root),{items:[]},{assignment:'@codex',mode:'balanced',modeKind:'goal',pool:['claude'],
    smart:true,title,op:'outline-goal',...extra},async()=>JSON.stringify({
      steps:['修改标签'],hints:[{token:'@claude:mini',level:'low',reason:'文案'}],
      review:{token:'@codex',reason:'复核'},acceptance:'核对结果'}))
  assert.equal((await draft('调整按钮文字')).review.token,'')
  assert.equal((await draft('调整按钮文字，无需独立复核')).review.token,'')
  assert.equal((await draft('调整按钮文字，安排独立只读复核',{reviewRequired:true})).review.token,'@claude:mini')
  await assert.rejects(draft('更新鉴权逻辑',{distinctReviewer:true}),/不同模型/)
  const resources=engine.scheduler.resources
  engine.scheduler.resources=()=>resources().map(r=>r.agent==='codex'?{...r,models:['standard']}:r)
  const high=await draft('更新鉴权逻辑',{distinctReviewer:true})
  assert.equal(high.reviewRequired,true)
  assert.notEqual(high.review.token,high.hints[0].token)
  assert.ok(high.review.token.includes(':'))
})

test('仅普通历史缺口转为提醒，不掩盖缺陷、严格举证和高风险',()=>{
  const run={snapshots:[],localEvidence:{tier:'local',issues:[]},processAudit:{strict:false,suspect:[]}}
  const step={modern:true,last:'成品正确，缺少分轮差异\nVERDICT: UNVERIFIED'}
  assert.equal(verdict(run,step).state,'UNVERIFIED')
  for(const text of ['测试失败','ISSUE W1 文件缺失','未运行测试','W8 功能覆盖未验证']){
    assert.equal(verdict(run,{...step,last:text+'\n'+step.last}).state,'UNVERIFIED')
  }
  run.processAudit.strict=true
  assert.equal(verdict(run,step).state,'UNVERIFIED')
  run.processAudit.strict=false
  run.localEvidence.tier='critical'
  assert.equal(verdict(run,step).state,'UNVERIFIED')
})

test('按需提供分轮快照，不传递删除内容',t=>{
  const root=fixture(t)
  const turn={changeId:'1'.repeat(36),index:0,files:['report.txt']}
  fs.writeFileSync(path.join(root,'change-'+turn.changeId+'.diff'),'--- a/report.txt\n+++ b/report.txt\n-private\n+TOTAL=10\n')
  const run={record:path.join(root,'run.json'),steps:[{}],snapshots:[turn]}
  const proof=originalRequest=>stagedEvidence(run,{originalRequest},[turn])
  assert.equal(proof('生成结果'),'')
  assert.match(proof('分两轮交付'),/TOTAL=10/)
  assert.doesNotMatch(proof('分两轮交付'),/private/)
})

test('有序交接无需调规划模型，按依赖启动一次续轮',()=>{
  const step={node:{title:'订单'},goal:'g',modern:true,planner:'@codex:m',routing:{owner:'codex',mode:'balanced'},
    last:'HANDOFF '+JSON.stringify({remaining:[{id:'W4',needs:['W3'],required:true,action:'核对明细'},
      {id:'W3',required:true,action:'写入总计'}]})}
  const run={steps:[step],snapshots:[],index:0}
  let launches=0
  const engine={execute(){launches++},log(){},suggestAdjustment:assert.fail,transferContext:switchContext}
  assert.equal(adapt(engine,run,step,{outcome:'ok'}),true)
  assert.deepEqual(run.adjustments[0].tasks,['写入总计','核对明细'])
  assert.match(step.handoffSummary,/前序任务交接[^]*订单/)
  assert.equal(launches,1)
})

test('调度计入本目标已有消耗预测和返工，不跨账号或跨窗口相加',()=>{
  const row=agent=>({agent,protocol:'codex',models:['m'],available:true,reserve:5,
    quota:{remaining:20,window:'weekly',at:Date.now()},costs:{
      [JSON.stringify([agent,'m','work','medium',''])]:{weekly:{count:6,wins:6,positive:6,points:48}}}})
  const rows=[row('a'),row('b')]
  const calls=[{token:'@a:m',role:'work'}]
  const item={title:'修改文件',suggested:'@a:m',demand:plannedDemand(calls,rows)}
  assert.equal(rankModels(item,rows)[0].agent,'a')
  rows[0].roles={'["a","m","work"]':{count:4,extra:1,metered:4,tokens:12000}}
  assert.equal(forecast(calls,rows).estimatedTokens,4000)
})
