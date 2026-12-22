import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Engine} from '../lib/engine.mjs'
import {localDraft} from '../lib/local-draft.mjs'
import {goal} from '../lib/goals.mjs'
import {readPlan} from '../lib/outline.mjs'
import {capture,setupFolder} from '../lib/folder.mjs'
import {localEvidence,recordValidationFailure,replayCandidate} from '../lib/acceptance.mjs'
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
test('实现、同名测试和明确命令在本地合并，保存原始要求、理由和两项文件验收',async t=>{
  const e=fixture(t)
  const call=b=>goal(e,readPlan(e.root),{items:[]},{title,smart:true,mode:'balanced',assignment:'@codex',...b},assert.fail)
  const d=await call({op:'outline-goal',localOnly:true})
  assert.equal(d.local,true)
  assert.deepEqual(d.steps,[title])
  const [hint]=d.hints
  await call({op:'goal',acceptance:d.acceptance.split('；'),steps:[{title,hint,dynamic:true,assignment:hint.token}]})
  const plan=readPlan(e.root)
  const [s]=e.prepareSteps(plan,plan.nodes.filter(n=>n.kind==='task'),false,true)
  assert.match(s.routing.reason,/省去模型规划/)
  assert.equal(s.node.meta.focused,'1')
  assert.equal(s.prompt.split(title).length,2)
  assert.match(s.prompt,/空串.*首尾空白.*小数和越界整数.*输入不变/)
  assert.equal(localEvidence({cwd:e.root,steps:[s]},s).issues.length,2)
})
test('仅合并明确配对的本地任务，保留显式规划、风险、人工要求及依赖',()=>{
  for(const text of [title,'修复lib/sum.js，添加lib/sum.spec.js，运行 node --test lib/sum.spec.js',
    '实现 util.py，编写 test_util.py，运行 pytest test_util.py'])assert.equal(localDraft({title:text}).steps.length,1)
  for(const text of [title.replace('node --test count.test.mjs','npm test'),title.replace('node --test count','node --test other'),
    title.replace('node --test count.test.mjs','node --test count.test.mjs && echo ok'),
    title.replaceAll('count.test','math.test'),title.replace('补充','不要补充'),
    ...['先出计划','请规划','分两步做','独立复核','依赖其他模块','并行实现','调整访问控制','修改策略.json','全局配置','安全校验','只读分析','数据库迁移','提交到远程','联网下载'].map(s=>s+'。'+title)])
    assert.equal(localDraft({title:text}),undefined,text)
  for(const extra of [{modeKind:'plan'},{locks:[1]},{files:'files'},{reference:{}},{refine:{}},{readOnly:true}])
    assert.equal(localDraft({title,...extra}),undefined)
  const numbered='1. 修改 util.js；2. 补充 util.test.js，运行 node --test util.test.js'
  assert.equal(localDraft({title:numbered}).steps.length,2)
})
test('明确列出同目录辅助文件、单一入口和测试时本地生成一步并验收全部文件',async t=>{
  const e=fixture(t)
  const title='完成候补队列模块。只改 normalize.mjs、queue.mjs、report.mjs、report.test.mjs。按 id 全局首个合法事件去重，report(rows,cap) 串联两模块，cap 非负安全整数。不得改输入。用 node:test 覆盖递补和重入，单独运行 node --test report.test.mjs 验证。不安装、不联网、不提交。'
  const call=b=>goal(e,readPlan(e.root),{items:[]},{title,originalRequest:title,smart:true,mode:'economy',assignment:'@codex',...b},assert.fail)
  const draft=await call({op:'outline-goal',localOnly:true})
  assert.equal(draft.local,true)
  assert.deepEqual(draft.steps,[title])
  const [hint]=draft.hints
  await call({op:'goal',acceptance:draft.acceptance.split('；'),steps:[{title,hint,dynamic:true,assignment:hint.token}]})
  const plan=readPlan(e.root)
  const [step]=e.prepareSteps(plan,plan.nodes.filter(n=>n.kind==='task'),false,true)
  assert.equal(step.node.meta.focused,'1')
  assert.equal(step.prompt.split(title).length,2)
  assert.equal(localEvidence({cwd:e.root,steps:[step]},step).issues.length,4)
  const short='实现汇总模块。只改 src/sum.js、src/main.js、src/main.spec.js。main() 调用 sum，补齐测试，运行 node --test src/main.spec.js'
  assert.equal(localDraft({title:short}).steps.length,1)
  for(const [from,to] of [['候补队列','跨模块'],['只改','参考'],['只改','分步完成，只改'],['串联两模块','输出结果'],
    ['report(rows','other(rows'],['normalize.mjs','../normalize.mjs'],['queue.mjs','sub/queue.mjs'],['queue.mjs','other.test.mjs'],
    ['queue.mjs','queue.mjs、extra.mjs'],['用 node:test','独立复核，用 node:test'],['用 node:test','还需修改 a.json，用 node:test'],
    ['运行 node','不要运行 node'],['验证。','&& npm test。'],['验证。',' --watch。'],['验证。','验证。运行 node --test other.mjs。']]){
    const request=title.replace(from,to)
    assert.equal(localDraft({title:request}),undefined,request)
  }
})
test('同版本文件恢复旧规则误拦，无需模型，保留费用与原判，排除错误质量样本',t=>{
  const e=fixture(t)
  fs.writeFileSync(path.join(e.root,'PLAN.md'),'# Test\n- '+title+' <!-- kind:task run:offline-0 -->\n')
  const step={goal:'g',modern:true,node:readPlan(e.root).nodes.find(n=>n.kind==='task'),last:'已完成'}
  const r={id:'offline',record:path.join(e.root,'.agent-runs','record.json'),folder:true,status:'blocked',
    steps:[step],index:0,snapshots:[],verificationIssue:'缺少指定测试文件的验证记录：count.test.mjs'}
  setupFolder(e.root,r)
  for(const file of ['count.mjs','count.test.mjs'])fs.writeFileSync(path.join(r.cwd,file),'// fixture')
  const tree=capture(r)
  const turn={index:0,tree,agent:'codex',model:'mini',domain:'general',outcome:'failed',validationFailed:true,
    activities:[{kind:'命令',label:'pwsh -Command "node --test count.test.mjs"',status:'done'}],
    quotaCost:{windows:{weekly:{points:2}}}}
  r.snapshots.push(turn)
  r.localEvidence={tree,issues:[]}
  assert.equal(replayCandidate(r,'other'),undefined)
  assert.equal(replayCandidate({...r,steps:[{...step,goal:null}]},tree),undefined)
  assert.equal(replayCandidate({...r,verificationIssue:'缺少指定交付文件 count.test.mjs'},tree),undefined)
  assert.equal(replayCandidate({...r,localEvidence:{tree,version:2}},tree),undefined)
  assert.equal(replayCandidate({...r,snapshots:[turn,{index:0,tree,outcome:'ok'}]},tree),undefined)
  assert.equal(Object.values(statsFor([r]))[0].count,1)
  e.runs.set(r.id,r)
  e.execute=assert.fail
  e.action(r.id,'resume')
  assert.equal(r.status,'review_ready')
  assert.equal(r.error,'')
  assert.equal(turn.outcome,'failed')
  assert.equal(turn.validationCorrection.tree,tree)
  assert.deepEqual(statsFor([r]),{})
  assert.deepEqual(roleHistory([r]),{})
  assert.equal(runReport(r).correctedValidations,1)
  assert.equal(runReport(r).observedUsage[0].windows.weekly.points,2)
  const cost=Object.values(deliveryHistory([r]))[0].weekly
  assert.equal(cost.wins,0)
  assert.equal(cost.pendingPoints,2)
  const legacy=structuredClone(r)
  delete legacy.snapshots[0].validationCorrection
  delete legacy.localEvidence.version
  legacy.undoTree='different'
  e.restoreValidationResult(legacy)
  assert.equal(legacy.snapshots[0].validationCorrection,undefined)
  legacy.undoTree=tree
  e.restoreValidationResult(legacy)
  assert.equal(legacy.snapshots[0].validationCorrection.tree,tree)
  assert.equal(legacy.snapshots[0].outcome,'failed')
})
test('漏交按任务行标明责任步骤，保留前一步结果',()=>{
  const steps=['实现 count.mjs，不改测试文件','编写 count.test.mjs'].map(title=>({goal:'g',node:{title}}))
  const snapshots=steps.map((_,index)=>({index,outcome:'ok'}))
  assert.match(recordValidationFailure({steps,snapshots},steps[1],'缺少指定交付文件 count.test.mjs'),/第 2 步/)
  assert.deepEqual(snapshots.map(t=>t.outcome),['ok','failed'])
})
