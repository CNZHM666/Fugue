import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Engine} from '../lib/engine.mjs'
import {readPlan} from '../lib/outline.mjs'
import {workflow} from '../lib/workflow.mjs'
import {testFeedback,checkConflict,currentChecks} from '../lib/handoff.mjs'
import {correction} from '../lib/adaptive.mjs'

const cmd='node --test queue.test.mjs'
const title='实现 queue.mjs，补充 queue.test.mjs，运行 node --test queue.test.mjs 验证。不得提交。'
const log=(output,status='done',label=cmd)=>({kind:'命令',label,status,output})
const bad=log('not ok 2 - FIFO\n  expected: C\n  actual: B\n  stack: |-\n    private path\n# tests 4','failed')

test('取同一指定命令的最后一次失败，排除历史失败、环境问题及拼接命令',()=>{
  const data=testFeedback({activities:[log('not ok 1 - stale','failed'),{...bad,label:'pwsh -Command "'+cmd+'"'}]},[title])
  assert.equal(data.count,4)
  assert.match(data.summary,/expected: C.*actual: B/s)
  assert.doesNotMatch(data.summary,/stale|private path/)
  for(const activities of [[bad,log('# tests 4')],[bad,{kind:'文件变更',status:'done'}],
    [{...bad,label:cmd+' && echo OK'}],[{...bad,output:'not ok 1 - EPERM'}],[{...bad,label:'npm test'}]])
    assert.equal(testFeedback({activities},[title]),undefined)
  for(const rule of ['不要运行 '+cmd,cmd+' --watch','npm test'])
    assert.equal(testFeedback({activities:[bad]},[rule]),undefined)
})

test('缺少有效用例及修复后减少或跳过用例都不能通过验收',()=>{
  for(const output of ['# tests 0','# tests 2\n# skipped 2','ok 1 - queue.test.mjs\n# tests 1']){
    const turns=[{tree:'t',activities:[log(output)]}]
    assert.match(checkConflict(turns,'t',[title]),/实际执行/)
    assert.match(checkConflict(turns,'t',[cmd]),/实际执行/)
    assert.equal(testFeedback(turns[0],[title]).count,0)
    assert.deepEqual(currentChecks(turns,'t'),[])
  }
  for(const output of ['# tests 3','# tests 4\n# skipped 1','# tests 4\n# todo 1','']){
    const turns=[{tree:'v1',activities:[bad]},{tree:'v2',adjustment:{testRepair:cmd},activities:[log(output),log(output)]}]
    assert.match(checkConflict(turns,'v2',[title]),/用例数/)
    assert.deepEqual(currentChecks(turns,'v2'),[])
  }
})

test('暂停、权限、只读、用户关闭重试时不自动重跑，普通文件夹不能对原目录修复',()=>{
  const step={modern:true,goal:'g',node:{title,meta:{}},maxRetries:1}
  const turn={index:0,outcome:'ok',tree:'t',activities:[bad],files:['queue.mjs']}
  const run={auto:true,folder:true,id:'run',record:'run.json',cwd:'.',index:0,steps:[step],snapshots:[turn]}
  for(const flag of ['direct','interactive','readOnlyRun','readOnlyDirect','approval','fullAccess','pauseAfter','stopRequested'])
    assert.equal(correction({...run,folder:false,[flag]:true},step,turn),undefined)
  assert.equal(correction(run,step,turn),undefined)
  assert.equal(correction({...run,folder:false},step,{...turn,permissionDenied:true}),undefined)
  assert.equal(correction({...run,folder:false},{...step,contract:{noRetry:true},goalTitle:'不要自动重试'},turn),undefined)
  assert.equal(correction({...run,folder:false},{...step,maxRetries:0},turn),undefined)
})

// Real isolated file changes and TAP output. Only the provider is scripted.
for(const mode of ['repair','repeat','skip','disabled','empty'])test('隔离文件夹验证与修复 '+mode,{timeout:30000},async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-feedback-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Test\n')
  const script=path.join(root,'.agent-runs','fixture.cjs')
  fs.mkdirSync(path.dirname(script),{recursive:true})
  fs.writeFileSync(script,[
    "const fs=require('node:fs'),mode="+JSON.stringify(mode),
    "const emit=item=>console.log(JSON.stringify({type:'item.completed',item}))",
    "const again=fs.existsSync('queue.mjs')",
    "const pass=again&&mode!=='repeat'",
    "fs.writeFileSync('queue.mjs','export const next='+JSON.stringify(pass?'B':'C'))",
    "const body=\x60import test from 'node:test';import assert from 'node:assert/strict';import {next} from './queue.mjs';\x60",
    "const cases=\x60test('FIFO',()=>assert.equal(next,'B'));test('string',()=>assert.equal(typeof next,'string'))\x60",
    "fs.writeFileSync('queue.test.mjs',body+(mode==='empty'&&!again?'':mode==='skip'&&again?cases.replace('test(', 'test.skip('):cases))",
    "delete process.env.NODE_TEST_CONTEXT",
    "const res=require('node:child_process').spawnSync(process.execPath,['--test','--test-reporter=tap','queue.test.mjs'],{encoding:'utf8',windowsHide:true})",
    "emit({type:'command_execution',command:'node --test queue.test.mjs',exit_code:res.status,aggregated_output:res.stdout,id:'check'})",
    "emit({type:'agent_message',text:res.status?'HANDOFF '+JSON.stringify({status:'incomplete',remaining:[{id:'W1',required:true,action:'修复 FIFO 断言'}]}):'已验证'})"
  ].join('\n'))
  const e=new Engine(root,()=>{},{codex:{command:process.execPath,protocol:'codex',transport:'exec',args:[script],models:['mini']}})
  e.folder=true
  const spec=await workflow(e,{op:'goal',assignment:'@codex',title,smart:false,retry:mode!=='disabled',
    steps:[{title,assignment:'@codex'}],revision:readPlan(root).revision,parallel:false,acceptance:[cmd]})
  const run=e.start(null,spec.revision,{auto:true,selection:[spec.line]})
  const end=Date.now()+24000
  while(['running','starting'].includes(run.status)&&Date.now()<end)await new Promise(r=>setTimeout(r,30))
  assert.equal(run.status,['repair','empty'].includes(mode)?'review_ready':'blocked',run.error||run.status)
  assert.equal(run.snapshots.length,mode==='disabled'?1:2)
  assert(!fs.existsSync(path.join(root,'queue.mjs')))
  if(mode==='disabled')return
  assert.equal(run.snapshots[0].outcome,'failed')
  const follow=run.snapshots[1]
  assert.equal(follow.adjustment.testRepair,cmd)
  assert.match(follow.prompt,/不得删除、跳过、放宽/)
  assert.match(follow.prompt,mode==='empty'?/补齐有效测试/:/not ok 1 - FIFO/)
  if(mode==='skip')assert.match(run.error,/用例数/)
  if(['repair','empty'].includes(mode))assert.deepEqual(run.steps[0].runtimeWork,[])
})
