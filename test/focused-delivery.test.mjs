import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Engine} from '../lib/engine.mjs'

import {goal} from '../lib/goals.mjs'
import {readPlan} from '../lib/outline.mjs'
import {capture,setupFolder} from '../lib/folder.mjs'
import {localEvidence,recordValidationFailure} from '../lib/acceptance.mjs'
import {statsFor,roleHistory} from '../lib/routing.mjs'
import {deliveryHistory} from '../lib/delivery-cost.mjs'
import {runReport} from '../lib/report.mjs'

const title='实现 count.mjs 的 count(events)，补充 count.test.mjs 并用 node --test count.test.mjs 验证。非空字符串先 trim，非零安全整数，按 id 全局首个有效事件去重，升序返回，不能改输入。不联网、不安装、不提交。'
function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'focused-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  fs.mkdirSync(path.join(root,'.agent-runs'))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Test\n')
  const e=new Engine(root,()=>{})
  e.folder=true
  e.scheduler={ids:()=>['codex'],settings:()=>({}),select:s=>s.routing.confirmed,
    resources:()=>[{agent:'codex',protocol:'codex',available:true,models:['mini']}]}
  return e
}
test('显式交付清单经磁盘往返，保留命令和两项文件验收',async t=>{
  const e=fixture(t)
  const contract={files:['count.mjs','count.test.mjs'],commands:['node --test count.test.mjs'],delivery:''}
  await goal(e,readPlan(e.root),{items:[]},{title,smart:false,assignment:'@codex',op:'goal',contract,
    acceptance:contract.commands,steps:[{title,assignment:'@codex'}]},assert.fail)
  const plan=readPlan(e.root)
  const [s]=e.prepareSteps(plan,plan.nodes.filter(n=>n.kind==='task'),false,true)
  assert.deepEqual(s.contract,contract)
  assert.equal(localEvidence({cwd:e.root,steps:[s]},s).issues.length,2)
})
test('漏交按任务行标明责任步骤，保留前一步结果',()=>{
  const steps=['实现 count.mjs，不改测试文件','编写 count.test.mjs'].map((title,i)=>({goal:'g',node:{title},contract:{files:[i?'count.test.mjs':'count.mjs']}}))
  const snapshots=steps.map((_,index)=>({index,outcome:'ok'}))
  assert.match(recordValidationFailure({steps,snapshots},steps[1],'缺少指定交付文件 count.test.mjs'),/第 2 步/)
  assert.deepEqual(snapshots.map(t=>t.outcome),['ok','failed'])
})
