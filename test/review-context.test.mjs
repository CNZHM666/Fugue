import test from 'node:test'
import assert from 'node:assert/strict'
import {dispatchPrompt} from '../lib/handoff.mjs'
import {localReviewProof,repairChecklist,repairPrompt,reviewContext} from '../lib/review-context.mjs'
import {workspaceTree} from '../lib/git.mjs'
import {Engine} from '../lib/engine.mjs'
import {readPlan} from '../lib/outline.mjs'
import {workflow} from '../lib/workflow.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'

function workspace(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-repair-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  const run={folder:true,cwd:path.join(root,'work'),record:path.join(root,'run.json'),auto:true,retries:0}
  fs.mkdirSync(run.cwd)
  fs.mkdirSync(path.join(root,'objects'))
  return run
}

test('返工按靶向精准覆盖倒序标注和未归属缺陷，不盲目连坐已完成且未报错的下游步骤',t=>{
  const run=workspace(t)
  const work=(uid,needs='')=>({goal:'g',modern:true,node:{title:uid,meta:{uid,needs,dag:'1'}}})
  const review={...work('review'),review:true,maxRetries:1}
  run.steps=[work('first'),work('other'),work('second'),work('linked','second'),review]
  run.index=4
  const tree=workspaceTree(run)
  run.snapshots=run.steps.map((s,index)=>({index,tree,outcome:'ok',files:[s.node.title+'.js']}))
  const turn=run.snapshots.at(-1)
  turn.reviewTree=tree
  const fixes=['ISSUE [second] W2 second.js 返回值错误','ISSUE [first] W3 first.js 漏校验','ISSUE 未归属的契约错误']
  let instruction
  Engine.prototype.rework.call({execute(_,text){instruction=text}},run,review,turn,{state:'REWORK',fixes})
  assert.equal(run.index,0)
  assert.ok(instruction.includes(fixes[1])&&instruction.includes(fixes[2])&&!instruction.includes(fixes[0]))
  assert.equal(run.steps[1].integrated,true)
  assert.deepEqual(run.steps[2].rework.issues,[fixes[0]])
  assert.deepEqual(run.steps[2].rework.targets,['W2'])
  assert.equal(run.steps[3].integrated,true)
  assert.equal(run.steps[0].verifyFullSuiteAfterRework,true)
  assert.equal(run.steps[2].verifyFullSuiteAfterRework,true)
})

test('复核使用真实文件快照重建差异，额外文件、失败和版本不一致回退完整差异',t=>{
  const run=workspace(t)
  const file=path.join(run.cwd,'core.js')
  const body='// unrelated\n'.repeat(1200)
  fs.writeFileSync(file,body+'return 0\n')
  const before=workspaceTree(run)
  fs.writeFileSync(file,body+'return 1\n')
  const after=workspaceTree(run)
  run.index=1
  const prior={index:1,tree:before,reviewTree:before,verdict:{fixes:['修复返回值']},exitCode:0,role:'review',outcome:'rejected'}
  const fix={index:0,tree:after,files:['core.js'],exitCode:0,role:'work',outcome:'ok'}
  const review={reviewTree:after,files:['core.js'],diff:body}
  const render=()=>reviewContext(run,{modern:true,review:true,goal:'g'},review,[{files:['core.js']},prior,fix],prior,new Set())
  assert.equal(render().mode,'repair')
  assert.match(render().diff,/\+return 1/)
  fix.outcome='failed'
  assert.equal(render().mode,'full')
  fix.outcome='ok'
  prior.tree='wrong'
  assert.equal(render().mode,'full')
  prior.tree=before
  fs.writeFileSync(path.join(run.cwd,'unexpected.js'),'extra')
  review.reviewTree=fix.tree=workspaceTree(run)
  assert.equal(render().mode,'full')
})

function fixture(){
  const name='tests/contract.test.mjs'
  const cmd='node --test '+name
  const source='diff --git a/src/index.js b/src/index.js\n--- a/src/index.js\n+++ b/src/index.js\n@@ -1,0 +1,1 @@\n+publicApi()\n'
  const tests='diff --git a/'+name+' b/'+name+'\n--- a/'+name+'\n+++ b/'+name+'\n@@ -2,0 +2,605 @@\n'+
    "+test('supports empty values',()=>{\n"+'+  assert.equal(run(), expected)\n'.repeat(603)+'+})\n'
  const review={reviewTree:'now',files:['src/index.js',name],diff:source+tests}
  const step={goal:'g',modern:true,review:true,prompt:'完整验收条件',node:{meta:{uid:'review'}}}
  const action={kind:'命令',status:'done',label:cmd,output:'ok 1 - supports empty values\n# tests 1\n# pass 1\n# fail 0'}
  const run={cwd:process.cwd(),steps:[{goal:'g'},step],index:1,snapshots:[{index:0,tree:'now',activities:[action]}]}
  return {run,review,action,step,tests,source,render:()=>dispatchPrompt(run,step,[],review,'')}
}

test('初审仅为通过当前版本测试的纯新增大文件制作索引，保留完整源码与验收条件',()=>{
  const {render,review,source,tests}=fixture()
  const {prompt,metrics}=render()
  assert.equal(metrics.reviewMode,'indexed')
  assert.ok(metrics.reviewSaved>10000)
  for(const s of ['supports empty values','tests/contract.test.mjs',source,'完整验收条件'])assert.ok(prompt.includes(s))
  assert.equal(prompt.split('assert.equal(run(), expected)').length-1,1)
  assert.equal(review.diff,source+tests)
})

test('中等大小的测试改动保留完整断言，避免仅因缺少正文导致二次复核',()=>{
  const x=fixture()
  x.review.diff=x.source+x.tests.replace('+  assert.equal(run(), expected)\n'.repeat(200),'').replace('+2,605','+2,405')
  const {prompt,metrics}=x.render()
  assert.equal(metrics.reviewMode,'full')
  assert.equal(prompt.split('assert.equal(run(), expected)').length-1,403)
  assert.ok(!prompt.includes('新增测试索引'))
})

test('测试删改、跳过、未知输出、过期、风险与严格审计均保留全量差异',()=>{
  for(const edit of [
    x=>x.review.diff=x.review.diff.replace('+test','-test'),
    x=>x.review.diff=x.review.diff.replace('+test','+test.skip'),
    x=>x.action.output+='\n# skipped 1',x=>x.action.status='failed',x=>x.action.output='',
    x=>x.run.snapshots[0].tree='old',x=>x.run.localEvidence={...x.run.localEvidence,tier:'critical'},
    x=>x.run.processAudit={names:[],strict:true},
  ]){
    const x=fixture()
    edit(x)
    assert.equal(x.render().metrics.reviewMode,'full')
    assert.ok(x.render().prompt.includes(x.review.diff))
  }
})

test('仅当最终版本真实测试全部通过且非高危时才免除可选的自动复核',()=>{
  const work={goal:'g',node:{title:'实现工具函数并测试'},goalTitle:'更新 util.mjs 并运行 node --test util.test.mjs'}
  const review={modern:true,review:true,goal:'g',node:{meta:{review_policy:'adaptive',planned:'ai'}}}
  const snapshot={reviewTree:'v',files:['util.mjs','util.test.mjs'],diff:'@@ -1,1 +1,1 @@\n-old\n+new\n'}
  const passAct={kind:'命令',status:'done',exitCode:0,label:'node --test util.test.mjs',tap:{tests:1,pass:1,fail:0,cases:['util'],skipped:0,todo:0,cancelled:0}}
  const turn={index:0,tree:'v',exitCode:0,outcome:'ok',activities:[{kind:'文件变更',status:'done',label:'util.mjs'},passAct]}
  const run={auto:true,steps:[work,review],snapshots:[turn]}
  const proof=()=>localReviewProof(run,work,review,snapshot)
  assert.equal(proof().tree,'v')
  for(const patch of [{label:'npm run lint'},{tap:undefined},{unproven:true},{label:'node --test util.test.mjs | head'},{label:'node --test --test-name-pattern=util util.test.mjs'}]){
    const saved=turn.activities
    turn.activities=[{...passAct,...patch}]
    assert.equal(proof(),undefined)
    turn.activities=saved
  }
  for(const [obj,key,val] of [[review.node.meta,'review_required','1'],[review.node.meta,'review_source','user'],
    [review.node.meta,'planned','manual'],[run,'fullAccess',true],
    [snapshot,'reviewTree','different'],[turn,'activities',[passAct,{kind:'文件变更',status:'done',label:'util.mjs'}]],
    [turn,'activities',[{kind:'命令',status:'failed',exitCode:1,label:'node --test util.test.mjs'}]],
    [run,'retries',1]]){
    const prev=obj[key]
    obj[key]=val
    assert.equal(proof(),undefined,key)
    obj[key]=prev
  }
})

test('针对明确失败项压缩自动生成的清单，保留约束、测试、原始要求和相关文件',()=>{
  const body='本步工作（遵守用户限制） [a] 开发\nW1 '+'已交付的文字'.repeat(50)+'\nW2 修复输出\nW3 禁止联网\nW4 运行指定测试'
  const issue='ISSUE [a] W2 src/a.mjs 错误输出'
  const step={modern:true,node:{meta:{uid:'a'}},rework:{targets:['W2'],issues:[issue]},
    context:{rows:[{role:'本步工作',key:'work:a',body,workIds:['a/W1','a/W2','a/W3','a/W4']}]}}
  const prompt='用户要求全文\n'+body
  const short=repairChecklist(step,prompt)
  assert.ok(!short.includes('已交付的文字'))
  for(const text of ['用户要求全文','W2 修复输出','禁止联网','运行指定测试'])assert.ok(short.includes(text))
  const note=repairPrompt({steps:[step],snapshots:[{index:0,files:['src/a.mjs','other.js']}]},step,[issue,issue])
  assert.equal(note.split(issue).length,2)
  assert.ok(!note.includes('other.js'))
  step.rework.targets=['W9']
  assert.equal(repairChecklist(step,prompt),prompt)
})

for(const explicit of [false,true])test('普通目录端到端验证'+(explicit?'用户指定复核':'测试通过后免除可选复核'),async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-proof-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Test\n')
  fs.writeFileSync(path.join(root,'util.mjs'),'export const v = 1\n')
  fs.writeFileSync(path.join(root,'util.test.mjs'),"import test from 'node:test';import assert from 'node:assert/strict';import {v} from './util.mjs';test('actual value',()=>assert.equal(v,2))")
  const file=path.join(root,'.agent-runs','worker.cjs')
  fs.mkdirSync(path.dirname(file))
  fs.writeFileSync(file,[
    "const fs=require('node:fs'),prompt=fs.readFileSync(0,'utf8')",
    "const review=prompt.includes('VERDICT_JSON')",
    "if(!review){",
    "  fs.writeFileSync('util.mjs','export const v = 2\\n')",
    "  delete process.env.NODE_TEST_CONTEXT",
    "  const suite=require('node:child_process').spawnSync(process.execPath,['--test','util.test.mjs'],{encoding:'utf8',windowsHide:true})",
    "  console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',command:'node --test util.test.mjs',aggregated_output:suite.stdout,exit_code:suite.status,status:'completed'}}))",
    "}",
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:review?'VERDICT_JSON {\"verdict\":\"PASS\",\"defects\":[]}':'完成'}}))"
  ].join('\n'))
  const engine=new Engine(root,()=>{},{codex:{command:process.execPath,protocol:'codex',transport:'exec',args:[file],models:['mini','second']}})
  engine.folder=true
  engine.scheduler=new Scheduler(engine,()=>({mode:'balanced',pool:[]}),()=>{},()=>({}))
  engine.scheduler.refresh=async()=>{}
  const title='更新 util.mjs 并运行 node --test util.test.mjs'+(explicit?'，独立复核':'')
  const goal=await workflow(engine,{op:'goal',revision:readPlan(root).revision,title,mode:'balanced',smart:true,reviewRequired:explicit,
    assignment:'@codex',pool:['codex'],steps:[{title,assignment:'@codex:mini'}],
    review:{token:'@codex:second',reason:'可选检查',level:'low'},acceptance:['运行测试通过']})
  const run=engine.start(null,goal.revision,{auto:true,selection:[goal.line]})
  const end=Date.now()+20000
  while(['starting','running'].includes(run.status)&&Date.now()<end)await wait(50)
  assert.equal(run.status,'review_ready',run.error||run.status)
  assert.equal(run.steps.length,2)
  assert.equal(run.snapshots.length,2)
  assert.equal(run.steps[1].localReview,undefined)
  assert.equal(run.snapshots.at(-1).verdict.state,'PASS')
})

test('手动编排在隔离目录自动续验一次，测试步骤仍须交付并通过',async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-verify-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Test\n')
  const file=path.join(root,'.agent-runs','worker.cjs')
  fs.mkdirSync(path.dirname(file))
  fs.writeFileSync(file,[
    "const fs=require('node:fs'),prompt=fs.readFileSync(0,'utf8')",
    "const emit=e=>console.log(JSON.stringify(e))",
    "emit({type:'thread.started',thread_id:'dev-test'})",
    "let reply={status:'complete',readyForReview:true,completed:['W1'],outputs:['api.mjs'],remaining:[]}",
    "if(!fs.existsSync('api.mjs')){",
    " fs.writeFileSync('api.mjs','export const version=2\\n')",
    " Object.assign(reply,{status:'incomplete',readyForReview:false,remaining:[{id:'W2',required:true,needs:[],owner:'next_step',kind:'test',action:'后续执行新测试并核验接口输出边界'}]})",
    "}else if(prompt.includes('仅处理本步未完成的验证')){",
    " reply.remaining=[{required:true,owner:'next_step',kind:'test',action:'下一步补写并完整运行新测试，核验接口输出'}]",
    "}else{",
    " fs.writeFileSync('api.test.mjs',\"import test from 'node:test';import assert from 'node:assert/strict';import {version} from './api.mjs';test('api',()=>assert.equal(version,2))\\n\")",
    " delete process.env.NODE_TEST_CONTEXT",
    " const output=require('node:child_process').execFileSync(process.execPath,['--test','api.test.mjs'],{encoding:'utf8'})",
    " emit({type:'item.completed',item:{type:'command_execution',command:'node --test api.test.mjs',aggregated_output:output,exit_code:0,status:'completed'}})",
    " reply.outputs=['api.test.mjs']",
    "}",
    "emit({type:'item.completed',item:{type:'agent_message',text:'HANDOFF '+JSON.stringify(reply)}})"
  ].join('\n'))
  const engine=new Engine(root,()=>{},{codex:{command:process.execPath,protocol:'codex',transport:'exec',args:[file],models:['mini','second']}})
  engine.folder=true
  engine.scheduler=new Scheduler(engine,()=>({mode:'balanced',pool:[]}),()=>{},()=>({}))
  engine.scheduler.refresh=async()=>{}
  const title='开发 api.mjs 接口并补充测试 api.test.mjs，运行 node --test api.test.mjs'
  const goal=await workflow(engine,{op:'goal',revision:readPlan(root).revision,title,originalRequest:title,
    smart:false,parallel:false,contract:{commands:['node --test api.test.mjs']},retry:true,assignment:'@codex:mini',steps:[
      {title:'开发 api.mjs 接口，下一步负责新测试',assignment:'@codex:mini'},
      {testStep:true,title:'补充测试 api.test.mjs 并运行 node --test api.test.mjs',assignment:'@codex:second'}],
    acceptance:['运行 node --test api.test.mjs']})
  const run=engine.start(null,goal.revision,{auto:true,selection:[goal.line]})
  const end=Date.now()+20000
  while(['starting','running'].includes(run.status)&&Date.now()<end)await wait(50)
  assert.equal(run.status,'review_ready',run.error||run.status)
  assert.deepEqual(run.snapshots.map(t=>t.index),[0,0,1])
  assert.ok(run.snapshots[1].session)
  assert.equal(run.snapshots[1].testTransfer?.command,'node --test api.test.mjs')
  assert.equal(run.adjustments.filter(a=>a.kind==='补充核验').length,1)
})
