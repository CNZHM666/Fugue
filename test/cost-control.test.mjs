import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reading,difference,watchQuota,costHistory} from '../lib/quota-cost.mjs'
import {rankModels} from '../lib/routing.mjs'
import {compactContinuation} from '../lib/context-budget.mjs'

const snap=(at,value,reset=200000)=>reading('codex',[{window:'weekly',remaining:value,reset,at}],'m',at)
test('扣减仅接受同组同周期的新鲜读数，额度恢复不作消耗',()=>{
  assert.equal(difference(snap(100,40),snap(200,38.75),101).windows.weekly.points,1.25)
  for(const end of [snap(100,30),snap(200,42),snap(200,39,300000),{...snap(200,31),group:'other'}])
    assert.equal(difference(snap(100,40),end,101),undefined)
  assert.equal(reading('codex',[{window:'weekly',remaining:1,at:1,reset:200000}],'m',100000),undefined)
})
test('同一订阅并行和别名重叠均丢弃，串行可归因',async()=>{
  let phase=0
  const scheduler={costReading:key=>({key,identity:'same',protocol:'codex',reading:snap(Date.now()+phase,90-phase,Date.now()+10000)}),probe:async()=>{}}
  const a={},b={}
  const finish=watchQuota(scheduler,a,'m','one'), other=watchQuota(scheduler,b,'n','two')
  phase=1
  await Promise.all([finish(),other()])
  assert(!a.quotaCost&&!b.quotaCost)
  const reset=Date.now()+100000
  scheduler.costReading=()=>({key:'one',protocol:'codex',reading:snap(Date.now()+phase,90-phase,reset)})
  const done=watchQuota(scheduler,a,'m','one')
  phase=3
  await done()
  assert.equal(a.quotaCost.windows.weekly.points,2)
})
test('节省模式优先同角色同难度下每次成功消耗较低的型号',()=>{
  const samples=(model,points)=>Array.from({length:6},()=>({agent:'codex',model,outcome:'ok',role:'work',quotaCost:{windows:{weekly:{points}}}}))
  const costs=costHistory([{snapshots:[...samples('big',5),...samples('lean',0.5)]}])
  const r={agent:'codex',protocol:'codex',available:true,models:['big','lean'],costs,quota:{remaining:40,window:'weekly',at:Date.now()}}
  assert.equal(rankModels({title:'更新接口'},[r],'economy')[0].model,'lean')
  assert.equal(rankModels({title:'更新接口',review:true},[r],'economy')[0].model,'big')
})
test('续轮只发必要事项，短消息不做反向膨胀',()=>{
  const adjust={tasks:['核对总计 TOTAL=10']}
  const compact=compactContinuation(adjust,'此前结果'.repeat(500))
  assert.ok(compact.metrics.avoidedTokens>100)
  assert.match(compact.prompt,/TOTAL=10/)
  assert.doesNotMatch(compact.prompt,/此前结果/)
  assert.equal(compactContinuation(adjust,'短消息'),undefined)
})
