import test from 'node:test'
import assert from 'node:assert/strict'
import {tapSummary} from '../lib/activity.mjs'
import {checkConflict,failedCheck,verificationSummary,currentChecks} from '../lib/handoff.mjs'

const one='node --test tests/feature.test.mjs'
const all='node --test tests/legacy.test.mjs tests/feature.test.mjs'
const probe='node --test --test-name-pattern="core|CLI" tests/feature.test.mjs'
const edit={kind:'文件变更',status:'done'}
function run(label,names,failed=0){
  const output=['TAP version 13',...names.map((name,i)=>
    (i<failed?'not ':'')+'ok '+(i+1)+' - '+name),' '.repeat(6000),
    '# tests '+names.length,'# pass '+(names.length-failed),'# fail '+failed,
    '# cancelled 0','# skipped 0','# todo 0'].join('\n')
  return {kind:'命令',label,status:failed?'failed':'done',exitCode:failed?1:0,
    tap:tapSummary(output),output:output.slice(-4000)}
}
const initial=run(one,['CLI valid','core error'],1)
const filtered=run(probe,['CLI valid','core error'])
const final=run(all,['CLI valid','core error','v1 stock'])
const turn=(...activities)=>({role:'work',tree:'current',checkScope:'scope',exitCode:0,activities})

test('仅在同轮最后一次编辑之后的完整 TAP 可以证明单文件失败及筛选项均已解决',()=>{
  const t=turn(initial,edit,filtered,edit,final)
  assert.deepEqual(initial.tap.failed,['CLI valid'])
  assert.deepEqual(initial.tap.cases,['core error'])
  assert.equal(checkConflict([t],t.tree,[all]),'')
  assert.equal(failedCheck([t]),false)
  assert.equal(verificationSummary([t],t.tree).test,'有通过记录')
  assert.deepEqual(currentChecks([t],t.tree),[all])
  assert(checkConflict([t],t.tree,['分别执行测试']))
  assert(checkConflict([t],'later'))
  assert(checkConflict([turn(initial),turn(final)],t.tree))
  assert(checkConflict([turn(final,initial)],t.tree))
  assert(checkConflict([turn(initial,final,edit)],t.tree))
  assert(checkConflict([turn(filtered,edit,run(all,['CLI valid','v1 stock']))],t.tree))
  for(const patch of [{role:'review'},{checkScope:undefined},{permissionDenied:true},{exitCode:null},{adjustment:{testRepair:one}}])
    assert(checkConflict([{...t,...patch}],t.tree))
})

test('缺失失败名、换范围、跳过、重复名、过滤、命令串和非正常退出均保持阻塞',()=>{
  for(const altered of [
    {...initial,tap:{...initial.tap,failed:undefined}},
    {...initial,label:probe},{...initial,exitCode:2},
    {...initial,tap:{...initial.tap,failed:['x'.repeat(100)]}},
    {...initial,label:'node --test ../tests/feature.test.mjs'}
  ])assert(checkConflict([turn(altered,final)],'current'),altered.label)
  for(const altered of [
    {...final,cwd:'different'},{...final,env:{MODE:'other'}},{...final,exitCode:null},
    {...final,label:all+' && echo success'},{...final,label:all.replace('feature','other')},
    {...final,label:'node --test --only tests/legacy.test.mjs tests/feature.test.mjs'},
    run(all,['v1 stock','core error','missing']),run(all,['CLI valid','core error','CLI valid']),
    run(all,['CLI valid','core error','tests/legacy.test.mjs']),run(all,['CLI valid','core error']),
    ...['todo','skipped','cancelled','fail'].map(key=>({...final,tap:{...final.tap,[key]:1}}))
  ])assert(checkConflict([turn(initial,altered)],'current'),altered.label)
})

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {workspaceTree} from '../lib/git.mjs'
import {setupFolder} from '../lib/folder.mjs'
import {adapt,correction} from '../lib/adaptive.mjs'

test('手动串行只允许在原会话和原文件内补修一次已复现的问题',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'repair-manual-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  fs.writeFileSync(path.join(root,'core.mjs'),'initial')
  fs.mkdirSync(path.join(root,'.agent-runs'))
  const step={goal:'g',session:'original',model:'model',modern:true,maxRetries:1,
    node:{title:'实现 core.mjs 的业务逻辑',meta:{}},goalTitle:'实现业务逻辑和集成'}
  const next={goal:'g',node:{title:'集成接口',meta:{}}}
  const r={folder:true,auto:true,index:0,id:'m',status:'running',steps:[step,next],
    record:path.join(root,'.agent-runs','runs','m','run.json')}
  setupFolder(root,r)
  fs.writeFileSync(path.join(r.cwd,'core.mjs'),'updated')
  const turn={tree:workspaceTree(r),files:['core.mjs'],role:'work',kind:'执行',index:0,model:'model',
    outcome:'ok',exitCode:0,activities:[]}
  const facts={status:'incomplete',readyForReview:false,outputs:turn.files,
    remaining:[{id:'W1',needs:[],required:true,action:'补齐类型校验，已复现空值错误'}]}
  turn.reply=step.last='HANDOFF '+JSON.stringify(facts)
  r.snapshots=[turn]
  assert(correction(r,step,turn)?.manualRepair)
  for(const patch of [{auto:false},{parallel:true},{approval:true},{folder:false},{fullAccess:true},
    {adjustments:[{index:0}]},{steps:[step]},{steps:[step,{...next,integrated:true}]}])
    assert(!correction({...r,...patch},step,turn)?.manualRepair)
  for(const patch of [{routing:{manual:true}},{session:''},{maxRetries:0},{retries:1},{model:'other'},
    {node:{title:'实现 other.mjs 的业务逻辑',meta:{}}},{goalTitle:'禁止自动重试'}])
    assert(!correction(r,{...step,...patch},turn)?.manualRepair)
  for(const patch of [{permissionDenied:true},{activities:[{status:'failed'}]},{tree:'changed'},
    {files:['other.mjs']},{kind:'并行'},{files:[]}])assert(!correction(r,step,{...turn,...patch})?.manualRepair)
  for(const action of ['补齐业务逻辑','已复现，请安装依赖','已复现，需确认权限']){
    const reply='HANDOFF '+JSON.stringify({...facts,remaining:[{...facts.remaining[0],action}]})
    assert(!correction(r,{...step,last:reply},{...turn,reply})?.manualRepair)
  }
  const called=[]
  assert(adapt({log(){},execute(...args){called.push(args)}},r,step,turn))
  assert.equal(called.length,1)
  assert.equal(called[0][3],'adjust')
  assert.equal(step.session,'original')
  assert(r.adjustments[0].manualRepair)
  assert(!correction(r,step,{...turn,outcome:'ok'})?.manualRepair)
})
