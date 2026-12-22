import test from 'node:test'
import assert from 'node:assert/strict'
import {readIntent} from '../lib/intent.mjs'
import {structuredReply,visibleReply} from '../lib/context-budget.mjs'
import {readiness,verdict,reviewHistory} from '../lib/acceptance.mjs'

test('权限只作用于用户指定的阶段和范围',()=>{
  for(const s of ['新增报表并安排独立只读复核','新增报表，禁止改其他文件','生成 report.txt，其他文件保持不变，最后只读验收','修改 a.js，禁止改动其他目录'])
    assert.equal(readIntent(s,true),false,s)
  for(const s of ['只读复核','只读检查代码，评估如何新增报表','新增报表，先别动代码','只读，不允许修改任何文件','先分析，禁止修改代码'])
    assert.equal(readIntent(s),true,s)
})
test('交接识别必要工作、阻塞与可选项，协议不泄露到用户消息',()=>{
  const text='已有明细\nHANDOFF '+JSON.stringify({status:'incomplete',readyForReview:false,remaining:[{required:true,id:'W2',action:'补齐总计'},{required:false,action:'额外图表'}]})
  assert.equal(visibleReply(text),'已有明细')
  assert.deepEqual(readiness(text).tasks,['补齐总计'])
  assert.equal(structuredReply(text).status,'incomplete')
  assert.equal(readiness('HANDOFF {"remaining":["必要:下一轮必须补齐 TOTAL","独立复核尚未执行"]}').tasks.length,1)
  assert.ok(readiness('HANDOFF {"status":"blocked","remaining":[]}').stop)
  assert.ok(readiness('HANDOFF {"readyForReview":false}').stop)
  assert.equal(readiness('HANDOFF {"remaining":["可选：生成图表"]}'),undefined)
})
test('格式化的多行缺陷保留诊断和归属，不把后面的审计备注当作返工理由',()=>{
  const s={modern:true,review:true,last:[
    '**ISSUE [unit] W2 `src/events.mjs:6`**  ',
    '`record()` 接受无原型数组，实际计数 0，期望 1。','',
    '**审计范围与未验证项**','外部隐藏测试未验证。','VERDICT: REWORK'].join('\r\n')}
  const r={index:1,snapshots:[]}
  const first=verdict(r,s)
  assert.equal(first.state,'REWORK')
  assert.deepEqual(first.fixes,['ISSUE [unit] W2 `src/events.mjs:6` `record()` 接受无原型数组，实际计数 0，期望 1。'])
  r.snapshots.push({index:1,verdict:first})
  s.last='- **ISSUE** [unit] W2 `src/events.mjs:6` `record()` 接受无原型数组，实际计数 0，期望 1。\nVERDICT: REWORK'
  assert.equal(verdict(r,s).state,'BLOCKED')
  for(const item of ['**ISSUE [unit] W2 `src/events.mjs:6`**','**ISSUE [unit] W2**\n证据不足',
    '- **ISSUE** [unit] W2 缺少复核证据','```\nISSUE [unit] W2 路径错误\n```']){
    s.last=item+'\nVERDICT: REWORK'
    assert.equal(verdict(r,s).state,'UNVERIFIED',item)
  }
})

test('未验证、权限阻塞、明确缺陷分流，重复问题停止',()=>{
  const s={modern:true,goal:'g',review:true}
  const r={index:1,steps:[{goal:'g'},s],snapshots:[]}
  for(const [text,state] of [['ISSUE W4 未提供独立复核证据\nVERDICT: REJECT','UNVERIFIED'],['VERDICT: BLOCKED','BLOCKED'],['VERDICT: UNVERIFIED','UNVERIFIED'],['ISSUE W2 缺少总计\nVERDICT: REJECT','REWORK'],['VERDICT: PASS','PASS']]){
    s.last=text
    assert.equal(verdict(r,s).state,state)
  }
  s.last='ISSUE W2 缺少总计\nVERDICT: REWORK'
  r.snapshots.push({index:1,verdict:verdict(r,s)})
  assert.equal(verdict(r,s).state,'BLOCKED')
  r.snapshots.unshift({index:0,reply:'HANDOFF {"remaining":["必要:下一轮补总计"]}'})
  assert.match(reviewHistory(r,s),/下一轮补总计/)
})


import {forecast,roleHistory,rankModels} from '../lib/routing.mjs'
import {spareCalls} from '../lib/acceptance.mjs'
import {reviewMetrics} from '../lib/report.mjs'

test('保护低周额度，角色样本隔离，不拿未知用量估算',()=>{
  const turn={agent:'codex',model:'m',tokens:200,role:'work',outcome:'ok'}
  const roles=roleHistory([{snapshots:[turn,turn,turn]}],[{...turn,validPlan:false}])
  const r={agent:'codex',models:['m'],protocol:'codex',available:true,roles,quota:{remaining:9,at:Date.now()}}
  const other={...r,agent:'other',quota:{remaining:42,at:Date.now()}}
  for(const kind of ['planning','review'])
    assert.equal(rankModels({title:'验收',[kind]:true,suggested:'@codex:m'},[r,other],'economy')[0].agent,'other')
  const work={token:'@codex:m',role:'work'}
  assert.equal(forecast([work,work],[r]).estimatedTokens,400)
  assert.equal(forecast([work,{...work,role:'plan'}],[r]).estimatedTokens,null)
  assert.equal(forecast([work,work],[r]).low,true)
})
test('返工、复核、动态子任务和重新规划共享额度',()=>{
  const s={modern:true,goal:'g',routing:{mode:'economy'}}
  const r={steps:[s,{...s,review:true}],snapshots:[{index:0},{index:1,verdict:{state:'REWORK'}},{index:0},{index:1,verdict:{state:'PASS'}}],extraPlanning:{g:1}}
  assert.equal(spareCalls(r,s),0)
  assert.equal(reviewMetrics([r]).recovery,100)
  assert.equal(reviewMetrics([r]).firstPass,0)
  r.extraPlanning.g=0
  r.dynamicSubtasks=[{index:0}]
  assert.equal(spareCalls(r,s),0)
})

import {readyWave} from '../lib/parallel.mjs'
test('就绪步骤优先解锁下游，保留固定分工并跳过未满足的依赖',()=>{
  const steps=['a','b','c','d'].map(uid=>({modern:true,goal:'g',agent:'codex',node:{parent:2,meta:{uid,area:uid,dag:'1'}},routing:{mode:'balanced'}}))
  steps[3].node.meta.needs='c'
  const run={steps,index:0}
  assert.deepEqual(readyWave(run,2),[0,2])
  steps[2].decision={remaining:8}
  assert.deepEqual(readyWave(run,2),[0,1])
  steps[2].decision={remaining:45}
  steps[1].routing.manual=true
  assert.deepEqual(readyWave(run,2),[0,1])
})

import {Scheduler} from '../lib/scheduler.mjs'
test('自动复核在执行前重新评估余量，手动复核始终保持用户选择',()=>{
  const s=new Scheduler({commands:{}},()=>({mode:'economy'}),()=>{},()=>({}))
  s.resources=()=>['codex','backup'].map((agent,i)=>({agent,protocol:'codex',available:true,models:['m'],quota:{remaining:i?40:9,at:Date.now()}}))
  for(const manual of [true,false]){
    const step={agent:'codex',model:'m',node:{title:'核对',meta:{}},review:true,
      routing:{owner:'codex',pool:['codex','backup'],mode:'economy',level:'low',domain:'test',manual,confirmed:'@codex:m'}}
    s.select(step)
    assert.equal(step.agent,manual?'codex':'backup')
  }
})
