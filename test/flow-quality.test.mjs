import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {readIntent} from '../lib/intent.mjs'
import {declaredOutputs} from '../lib/validation.mjs'
import {localEvidence,recordValidationFailure,readiness} from '../lib/acceptance.mjs'
import {statsFor,roleHistory} from '../lib/routing.mjs'
import {dispatchPrompt} from '../lib/handoff.mjs'

const request='读取 orders.csv 按品名升序生成 report.txt 和 汇总.json，报表每行品名=合计，末行 TOTAL=总数，JSON 为品名到合计的对象（不含 TOTAL）。'
test('函数的输入不可变不应把开发任务变成只读，明确禁止写入仍生效',()=>{
  for(const text of ['完成候补模块。只改 normalize.mjs、queue.mjs。不得改输入。运行测试。不安装、不联网、不提交。',
    '实现函数 sum，不得修改输入数组。','修改 src/queue.ts，禁止改变原始输入对象。'])
    assert.equal(readIntent(text,true),false,text)
  for(const text of ['只读分析 functions.js，不得改输入。','实现 normalize.mjs，禁止修改输入文件。',
    '实现函数，不得改输入，也不要修改代码。','仅分析函数，不得改输入。'])
    assert.equal(readIntent(text),true,text)
  assert.match(readiness('**未能完成实现。** 当前工作区为只读，写入时收到 EPERM。运行的测试通过。').stop,/无法写入/)
  assert.equal(readiness('已实现权限检查，覆盖了 EPERM 与只读文件。'),undefined)
})
test('识别否定的动作和限制范围，保留唯一允许的修改',()=>{
  for(const s of ['帮我分析 orders.csv，先不要生成报表','帮我分析一下这个项目，不要创建文件','帮我看看 orders.csv，别生成 report.txt','先分析 orders.csv，禁止生成 report.txt','不要修正 README.md 的错字'])assert.ok(readIntent(s),s)
  for(const s of ['只修正 README.md 的错字，其他文件别动','修正 README.md 的错字，不要修改其他文件','按之前的方案执行 P0，安排独立只读复核','创建 a.txt，不要生成 b.txt'])assert.equal(readIntent(s),false,s)
  for(const s of ['分别写入 report.txt 和 汇总.json','生成两份文件：report.txt、汇总.json','生成报表 report.txt 和汇总文件 汇总.json'])assert.deepEqual(declaredOutputs(s),['report.txt','汇总.json'])
  assert.deepEqual(declaredOutputs('不要分别写入 report.txt 和 汇总.json'),[])
  assert.deepEqual(declaredOutputs('补充 stock.test.mjs 并用 node --test stock.test.mjs 验证'),['stock.test.mjs'])
  assert.equal(readIntent('实现 stock.mjs，不改测试文件。',false,true),false)
  assert.equal(readIntent('编写 stock.test.mjs，不提交'),false)
})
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
test('多文件验收核对同源 JSON 键和值，给复核者提供当前版本证据',t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-cross-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  const step={goal:'g',node:{title:request},modern:true},review={goal:'g',modern:true,review:true,node:{title:'复核'},prompt:'独立只读复核'}
  const run={cwd,steps:[step,review],index:1,snapshots:[{index:0,tree:'old',activities:[{kind:'命令',status:'failed',label:'generate-old-command'}]}]}
  const write=(name,v)=>fs.writeFileSync(path.join(cwd,name),v)
  write('orders.csv','item,amount\npear,3\napple,2\npear,4\napple,1\n')
  write('report.txt','apple=3\npear=7\nTOTAL=10\n')
  for(const bad of ['{}','{"apple":3,"pear":8}','{"apple":3,"pear":7,"TOTAL":10}','{"apple":"3","pear":7}','[]','{']){
    write('汇总.json',bad)
    assert.equal(localEvidence(run,step).coverage,'failed',bad)
  }
  write('汇总.json','{"pear":7,"apple":3}')
  const ev=localEvidence(run,step)
  assert.equal(ev.coverage,'checked')
  assert.deepEqual(ev.checks[0].proof.mapping,{apple:3,pear:7})
  run.localEvidence={...ev,tree:'new'}
  const prompt=dispatchPrompt(run,review,[],{reviewTree:'new',diff:'current change',head:'base',files:[]},'').prompt
  assert.match(prompt,/mappingHash/)
  assert.match(prompt,/旧版本非测试命令/)
  assert.doesNotMatch(prompt,/generate-old-command/)
  run.steps[0].node.title=request.split('，JSON')[0]
  write('汇总.json','{"notAnOrder":1}')
  assert.equal(localEvidence(run,step).checks.some(c=>c.label.includes('品名与合计')),false)
})

import {simpleAnalysis} from '../lib/intent.mjs'
import {localDraft} from '../lib/local-draft.mjs'
import {describe} from '../lib/routing.mjs'
import {deliveryHistory} from '../lib/delivery-cost.mjs'
import {costHistory} from '../lib/quota-cost.mjs'
import {checkConflict,currentChecks} from '../lib/handoff.mjs'
import {lowCostTestModel} from '../lib/agents.mjs'

test('只读直达不吞掉规划、独立复核或执行请求，单源多输出可以本地成稿',()=>{
  for(const text of ['先分析一下报表，别生成任何文件','只读分析项目结构','帮我看看有哪些问题'])assert.ok(simpleAnalysis(text),text)
  for(const text of ['只读分析并给出编排草稿','只读分析后独立复核','请按方案执行 P0','先分析再修改报表'])assert.equal(simpleAnalysis(text),false,text)
  assert.equal(readIntent('实现 stock.mjs 中的 stock(events)，不改测试文件。',false,true),false)
  assert.equal(readIntent('只读分析 stock.mjs，不改测试文件。'),true)
  assert.equal(readIntent('实现 stock.mjs，不改代码。'),true)
  assert.equal(localDraft({title:request}).steps.length,1)
  assert.equal(describe(request).level,'low')
  assert.notEqual(describe('读取 a.csv 和 b.csv 跨表汇总成 c.txt').level,'low')
  assert.equal(lowCostTestModel('gpt-6-luna','medium'),false)
  assert.equal(lowCostTestModel('gpt-6-luna','low'),true)
})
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
