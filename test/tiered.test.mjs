import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {processAudit,tierFor,validateFiles} from '../lib/validation.mjs'
import {staticResponse} from '../lib/preview.mjs'
import {remainingGraph,reusableCheck,updateGraph} from '../lib/runtime-graph.mjs'

test('局部扩展只接受本步工作，按依赖排序并拒绝循环、丢失和未知项',()=>{
  const tasks=['联调','补齐接口']
  const reply=needs=>'HANDOFF '+JSON.stringify({completed:['W1'],remaining:[
    {id:'W3',action:tasks[0],required:true,needs:['W2']},
    {id:'W2',action:tasks[1],required:true,needs}]})
  const step={last:reply(['W1'])}
  assert.deepEqual(updateGraph({},step,tasks).tasks,['补齐接口','联调'])
  assert.ok(remainingGraph(reply(['W3']),tasks).stop)
  assert.ok(remainingGraph(reply(['W0']),tasks).stop)
  step.last='HANDOFF {"status":"complete"}'
  assert.deepEqual(updateGraph({},step,[]).closed,['W2','W3'])
})
test('仅在命令和版本完全一致时复用自动检查',()=>{
  const step={goal:'g',modern:true,routing:{},node:{title:'运行 npm test',meta:{dag:'1'}}}
  const run={steps:[step],snapshots:[{index:0,tree:'a',activities:[{kind:'命令',label:'npm test',status:'done'}]}]}
  assert.ok(reusableCheck(run,step,'a'))
  assert.ok(!reusableCheck(run,step,'b'))
  step.routing.manual=true
  assert.ok(!reusableCheck(run,step,'a'))
  step.routing.manual=false
  step.node.title='修复接口并运行 npm test'
  assert.ok(!reusableCheck(run,step,'a'))
})
test('订单校验、JSON、文字修改和离线预览均在隔离区内进行',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'tier-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const write=(f,text)=>fs.writeFileSync(path.join(root,f),text)
  const goal='汇总 orders.csv 按升序生成 report.txt，末行 TOTAL=总数'
  write('orders.csv','item,amount\npear,3\napple,2\npear,4\napple,1')
  write('report.txt','apple=3\npear=7\nTOTAL=10')
  write('data.json','{bad}')
  assert.deepEqual(validateFiles(root,goal,['data.json']).map(x=>x.ok),[true,false])
  write('report.txt','apple=3\npear=7\nTOTAL=9')
  assert.equal(validateFiles(root,goal,[])[0].ok,false)
  assert.equal(validateFiles(root,'将“苹果”改为“青苹果”',['report.txt'])[0].ok,false)
  write('index.html','<!doctype html><h1>test</h1>')
  assert.equal(staticResponse(root,'http://127.0.0.1:49157/index.html').responseCode,200)
  assert.equal(staticResponse(root,'https://example.org/index.html').responseCode,404)
  assert.equal(staticResponse(root,'http://127.0.0.1:49157/data.json').responseCode,404)
})
test('验收分级与外部限制独立，审计缺口不会冒充验证成功',()=>{
  assert.equal(tierFor('数据库迁移并更新配置.json'),'critical')
  assert.equal(tierFor('修复网页显示'),'visual')
  assert.equal(tierFor('修复错别字'),'local')
  const step={goal:'g',originalRequest:'禁止安装或联网，必须证明'}
  const run={steps:[step],snapshots:[{index:0,activities:[{kind:'命令',label:'npm install'}]}]}
  const audit=processAudit(run,step)
  assert.equal(audit.strict,true)
  assert.deepEqual(audit.suspect,['安装'])
})

import {attachOutputs} from '../lib/runtime-graph.mjs'
test('实际产物仅为后续自动步骤补边，手动和已完成步骤不变',()=>{
  const steps=['生成数据','使用 prices.json','检查 prices.json','查看 prices.json'].map((title,i)=>({
    goal:'g',modern:true,routing:{manual:i===2},integrated:i===3,node:{title,meta:{uid:String(i),dag:'1'}}}))
  const r={steps}
  const t={reply:'HANDOFF {"outputs":["prices.json","missing.json"]}',files:['prices.json']}
  attachOutputs(r,steps[0],t)
  attachOutputs(r,steps[0],t)
  assert.equal(r.adjustments.length,1)
  assert.equal(steps[1].node.meta.needs,'0')
  assert.equal(steps[2].node.meta.needs,undefined)
  assert.equal(steps[3].node.meta.needs,undefined)
})
