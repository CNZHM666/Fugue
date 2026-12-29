import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'


import {localEvidence,recordValidationFailure,readiness} from '../lib/acceptance.mjs'
import {statsFor,roleHistory} from '../lib/routing.mjs'
import {dispatchPrompt} from '../lib/handoff.mjs'

const request='读取 orders.csv 按品名升序生成 report.txt 和 汇总.json，报表每行品名=合计，末行 TOTAL=总数，JSON 为品名到合计的对象（不含 TOTAL）。'


test('权限拒绝和漏交不记为成功，保留已发生的额度记录',()=>{
  const step={goal:'g',node:{title:request}}
  for(const permissionDenied of [true,false]){
    const t={index:0,agent:'a',model:'m',domain:'general',phase:'work',outcome:'ok',permissionDenied,quotaCost:{windows:{weekly:{points:1}}}}
    const r={steps:[step],snapshots:[t],status:'blocked'}
    recordValidationFailure(r,step,'缺少指定交付文件 report.txt')
    assert.equal(t.outcome,'failed')
    assert.equal(t.quotaCost.windows.weekly.points,1)
    assert.equal(t.failureSource,permissionDenied?'permission':undefined)
    for(const h of [statsFor([r]),roleHistory([r])]){
      assert.equal(Object.values(h).length,permissionDenied?0:1)
      assert.ok(Object.values(h).every(s=>s.wins===0))
    }
  }
})
test('多文件验收校验通用 JSON 语法，并抑制复核提示中的旧版本非测试命令',t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-cross-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  const step={goal:'g',node:{title:request},contract:{files:['report.txt','汇总.json']}},review={goal:'g',modern:true,review:true,node:{title:'复核'},prompt:'独立只读复核'}
  const run={cwd,steps:[step,review],index:1,snapshots:[{index:0,tree:'old',activities:[{kind:'命令',status:'failed',label:'generate-old-command'}]}]}
  const write=(name,v)=>fs.writeFileSync(path.join(cwd,name),v)
  write('report.txt','ok\n')
  write('汇总.json','{broken')
  assert.equal(localEvidence(run,step).coverage,'failed')
  write('汇总.json','{"pear":7,"apple":3}')
  const ev=localEvidence(run,step)
  assert.equal(ev.coverage,'checked')
  assert.equal(ev.checks.some(c=>c.label==='汇总.json JSON 格式'&&c.ok),true)
  run.localEvidence={...ev,tree:'new'}
  const prompt=dispatchPrompt(run,review,[],{reviewTree:'new',diff:'current change',head:'base',files:[]},'').prompt
  assert.match(prompt,/旧版本非测试命令/)
  assert.match(prompt,/VERDICT_JSON/)
  assert.doesNotMatch(prompt,/generate-old-command/)
})



import {describe} from '../lib/routing.mjs'
import {deliveryHistory} from '../lib/delivery-cost.mjs'
import {costHistory} from '../lib/quota-cost.mjs'
import {checkConflict,currentChecks} from '../lib/handoff.mjs'
import {lowCostTestModel} from '../lib/agents.mjs'


test('真实 PowerShell 外层引号不会导致指定测试文件漏判，输出文本、其他文件和旧快照不能通过',()=>{
  const cmd='node --test stock.test.mjs'
  const records=(label,status='done')=>({tree:'current',activities:[{kind:'命令',status,label}]})
  const wrapped=records('"C:\\Program Files\\PowerShell\\pwsh.exe" -Command \''+cmd+'\'')
  for(const t of [wrapped,records('/bin/bash -lc "'+cmd+'"'),records(cmd)]){
    assert.equal(checkConflict([t],'current',[cmd]),'')
    assert.match(checkConflict([t],'new',[cmd]),/旧版本/)
    assert.deepEqual(currentChecks([t],'current'),[cmd])
    assert.match(checkConflict([t],'current',[cmd+' more.test.mjs']),/缺少/)
  }
  for(const label of ['pwsh -Command "Write-Output \''+cmd+'\'"','node --test other.test.mjs','node --test stock.test.mjs; echo OK']){
    assert.match(checkConflict([records(label)],'current',[cmd]),/缺少/)
  }
  assert.equal(checkConflict([records(cmd,'failed'),wrapped],'current',[cmd]),'')
})
test('完整交付保留已恢复的权限失败成本，各角色不互相计功',()=>{
  const t={agent:'codex',model:'m',domain:'general',index:0,outcome:'ok',quotaCost:{windows:{'5h':{points:1}}}}
  const denied={...t,outcome:'failed',failureSource:'permission'}
  const run={status:'merged',steps:[{goal:'g',node:{title:'开发'}}],snapshots:[denied,{...t,kind:'rerun'}]}
  const delivery=Object.values(deliveryHistory([run]))[0]['5h']
  assert.equal(delivery.points,2)
  assert.equal(delivery.wins,1)
  assert.equal(Object.values(costHistory([run]))[0]['5h'].count,1)
  run.snapshots.push({...t,phase:'analysis'},{...t,role:'review',outcome:'rejected'})
  assert.equal(Object.values(statsFor([run]))[0].count,1)
  assert.equal(Object.keys(roleHistory([run])).length,3)
  assert.equal(Object.keys(costHistory([run])).length,3)
  denied.failureSource='cancelled'
  assert.deepEqual(deliveryHistory([run]),{})
})

import {Engine} from '../lib/engine.mjs'
import {readPlan} from '../lib/outline.mjs'
import {workflow} from '../lib/workflow.mjs'
test('手动分工保留全局要求，将测试留给指定的后续步骤',async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-manual-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Test\n')
  const e=new Engine(root,()=>{})
  e.folder=true
  const steps=['实现 stock.mjs 中的 stock(events)，不改测试文件。','编写 stock.test.mjs 并运行 node --test stock.test.mjs']
    .map((title,i)=>({title,assignment:'@codex',hint:i?{dependsOn:[0]}:{}}))
  await workflow(e,{op:'goal',smart:false,assignment:'@codex',title:'实现 stock.mjs 并补充 stock.test.mjs，不提交',
    steps,revision:readPlan(root).revision,parallel:false,acceptance:['测试通过']})
  const plan=readPlan(root)
  const work=e.prepareSteps(plan,plan.nodes.filter(n=>n.kind==='task'),false,true)
  assert.equal(work.length,2)
  assert(work.every(s=>!s.readOnly&&s.prompt.includes('不提交')))
  assert.match(work[0].prompt,/后续步骤负责的测试/)
  assert.doesNotMatch(work[1].prompt,/后续步骤负责的测试/)
  assert.match(work[1].prompt,/局部限制/)
})
