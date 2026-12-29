import test from 'node:test'
import assert from 'node:assert/strict'

import {structuredReply,visibleReply} from '../lib/context-budget.mjs'
import {readiness,verdict,reviewHistory} from '../lib/acceptance.mjs'


test('交接识别必要工作、阻塞与可选项，协议不泄露到用户消息',()=>{
  const text='已有明细\nHANDOFF '+JSON.stringify({status:'incomplete',readyForReview:false,remaining:[{required:true,id:'W2',action:'补齐总计'},{required:false,action:'额外图表'}]})
  assert.equal(visibleReply(text),'已有明细')
  assert.deepEqual(readiness(text).tasks,['补齐总计'])
  assert.equal(structuredReply(text).status,'incomplete')
  assert.equal(readiness('HANDOFF {"remaining":[{"required":true,"action":"下一轮必须补齐 TOTAL"},{"required":false,"action":"独立复核尚未执行"}]}').tasks.length,1)
  assert.ok(readiness('HANDOFF {"status":"blocked","remaining":[]}').stop)
  assert.ok(readiness('HANDOFF {"readyForReview":false}').stop)
  assert.equal(readiness('HANDOFF {"remaining":["可选：生成图表"]}'),undefined)
})
test('结构化复核分离阻塞、缺证、实际缺陷和审计备注，重复返工停止',()=>{
  const r={index:1,snapshots:[]}
  const check=(verdictCode,defects=[],unverified=[])=>verdict(r,{last:'审计范围：外部未验证\nVERDICT_JSON '+JSON.stringify({verdict:verdictCode,defects,unverified})})
  const defect='ISSUE [unit] W2 src/events.mjs:6 record() 实际计数 0，期望 1。'
  for(const state of ['BLOCKED','UNVERIFIED','PASS'])assert.equal(check(state).state,state)
  assert.equal(check('REWORK').state,'UNVERIFIED')
  assert.equal(check('PASS',[defect]).state,'UNVERIFIED')
  assert.equal(check('PASS',[],['未执行测试']).state,'UNVERIFIED')
  const first=check('REWORK',[defect])
  assert.deepEqual(first.fixes,[defect])
  r.snapshots.push({index:1,verdict:first})
  assert.equal(check('REWORK',[defect]).state,'BLOCKED')
  assert.equal(verdict(r,{last:'VERDICT: PASS'}).state,'UNVERIFIED')
})

import {forecast,roleHistory,rankModels} from '../lib/routing.mjs'
import {spareCalls} from '../lib/acceptance.mjs'
import {reviewMetrics} from '../lib/report.mjs'

test('低额度作提示，明确预留才限制调度，角色样本隔离',()=>{
  const turn={agent:'codex',model:'m',tokens:200,role:'work',outcome:'ok'}
  const roles=roleHistory([{snapshots:[turn,turn,turn]}],[{...turn,validPlan:false}])
  const r={agent:'codex',models:['m'],protocol:'codex',available:true,roles,quota:{remaining:9,at:Date.now()}}
  const other={...r,agent:'other',quota:{remaining:42,at:Date.now()}}
  for(const kind of ['planning','review'])
    assert.equal(rankModels({title:'验收',[kind]:true,suggested:'@codex:m'},[r,other])[0].agent,'codex')
  assert.equal(rankModels({title:'验收',suggested:'@codex:m'},[{...r,reserve:10},other])[0].agent,'other')
  const work={token:'@codex:m',role:'work'}
  assert.equal(forecast([work,work],[r]).estimatedTokens,400)
  assert.equal(forecast([work,{...work,role:'plan'}],[r]).estimatedTokens,null)
  assert.equal(forecast([work,work],[r]).low,true)
})
test('返工、复核、动态子任务和重新规划共享额度',()=>{
  const s={modern:true,goal:'g',routing:{mode:'economy'}}
  const r={steps:[s,{...s,review:true}],snapshots:[{index:0},{index:1,verdict:{state:'REWORK'}},{index:0},{index:1,verdict:{state:'PASS'}}],extraPlanning:{g:1}}
  assert.equal(spareCalls(r,s),1)
  r.extraCallLimit=3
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
  assert.deepEqual(readyWave(run,2),[0,2])
  steps[2].decision={remaining:45}
  steps[1].routing.manual=true
  assert.deepEqual(readyWave(run,2),[0,1])
})

import {Scheduler} from '../lib/scheduler.mjs'
test('自动复核与手动复核均保持已确认的可用模型',()=>{
  const s=new Scheduler({commands:{}},()=>({mode:'economy'}),()=>{},()=>({}))
  s.resources=()=>['codex','backup'].map((agent,i)=>({agent,protocol:'codex',available:true,models:['m'],quota:{remaining:i?40:9,at:Date.now()}}))
  for(const manual of [true,false]){
    const step={agent:'codex',model:'m',node:{title:'核对',meta:{}},review:true,
      routing:{owner:'codex',pool:['codex','backup'],mode:'economy',level:'low',domain:'test',manual,confirmed:'@codex:m'}}
    s.select(step)
    assert.equal(step.agent,'codex')
  }
})
