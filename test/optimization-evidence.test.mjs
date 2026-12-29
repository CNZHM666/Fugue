import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
import {tapSummary,testEnvironmentId} from '../lib/activity.mjs'
import {reviseGoal,reviewedGoal} from '../lib/task-goal.mjs'
import {acceptanceRequirements} from '../lib/acceptance.mjs'
import {dispatchPrompt} from '../lib/handoff.mjs'
import {checkConflict} from '../lib/handoff.mjs'
import {observeTestResult,completeCases} from '../lib/test-evidence.mjs'
import {saveProjectChecks,runNativeChecks,evaluateVerificationState} from '../lib/check-runner.mjs'
import {recordTaskMemory} from '../lib/memory.mjs'

function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fg-evidence-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  fs.mkdirSync(path.join(root,'test'))
  const code="import test from 'node:test';test('重复名称',()=>{})"
  for(const f of ['a','b'])fs.writeFileSync(path.join(root,'test',f+'.test.mjs'),code)
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({scripts:{test:'node --test "test/*.test.mjs"'}}))
  return root
}
const one='node --test test/a.test.mjs'
test('新目标替代旧阶段验收，旧 PASS、旧返工和同树缓存不能跨目标复用',()=>{
  const old='本轮只实现 preview，不启用 apply 和 history'
  const current='授权完成剩余协议。实现 apply、history，不修改协议、样例、依赖和用户库。'
  const make=review=>({goal:'g',modern:true,node:{title:old,meta:{}},originalRequest:old,
    review,criteria:[old],context:{rows:[]},prompt:old,last:'VERDICT: PASS',session:'old'})
  const work=make(false),review=make(true)
  const r={index:1,goalTitle:old,steps:[work,review],status:'review_ready',localEvidence:{tree:'same'},
    snapshots:[{index:1,role:'review',tree:'same',reviewTree:'same',exitCode:0,outcome:'ok',verdict:{state:'PASS'}}]}
  reviseGoal(r,work,current)
  assert.equal(r.goalHistory[0].request,old)
  assert.deepEqual(acceptanceRequirements(r,review),[current])
  assert.equal(review.session,undefined)
  assert(!reviewedGoal(r,'same'))
  assert.notEqual(evaluateVerificationState(r,{currentTree:'same'}).state,'passed')
  const {prompt}=dispatchPrompt(r,review,[],{files:['cli.mjs'],diff:'+apply',reviewTree:'same'})
  assert(prompt.includes(current)&&prompt.indexOf(current)<prompt.indexOf(old))
  assert.match(prompt,/当前验收目标 v2/)
  r.snapshots.push({...r.snapshots[0],goalVersion:2})
  assert(reviewedGoal(r,'same'))
  assert(!reviewedGoal(r,'changed'))
})

test('过滤后的失败只能由原文件完整补验消除，保留原记录和项目全量测试要求',async t=>{
  const root=setup(t),home=path.join(root,'.home')
  const approvedChecks=saveProjectChecks(root,[{command:one},{command:'npm test'}],home)
  const a={kind:'命令',label:one+" | Select-String 'ok |pass |fail '",status:'failed',cwd:root,exitCode:1,
    output:'not ok 1 - 重复名称\n# pass 0\n# fail 1'}
  observeTestResult(root,a)
  assert.equal(a.filtered?.command,one)
  const brief={...a,filtered:undefined,label:one+" | Select-String 'not ok|expected:|actual:|# pass|# fail'",output:'not ok 2 - 重复名称\r\n# pass 1\r\n# fail 1\r\n'}
  observeTestResult(root,brief)
  assert.equal(brief.filtered.total,2)
  assert.match(checkConflict([turn('before',brief)],'after'),/待补验/)
  const r={id:'filtered',cwd:root,index:0,status:'blocked',verificationIssue:'存在未通过的测试命令，请重新验证后再交付。',
    steps:[{criteria:[one,'npm test']}],snapshots:[{...turn('before',a),cwd:root,launchEnv:testEnvironmentId(process.env)}]}
  const state=()=>evaluateVerificationState(r,{currentTree:'after',approvedChecks})
  assert.deepEqual(state().recheck.commands,[one,'npm test'])
  assert(!evaluateVerificationState(r).canRunChecks)
  const nc=await runNativeChecks(root,r,{home})
  assert(nc.ok)
  for(const result of nc.results)result.beforeTree=result.afterTree='after'
  r.nativeChecks={...nc,tree:'after'}
  assert.equal(state().resolvedTestFailure,true,state().detail)
  assert.equal(a.status,'failed')
  const prior=a.filtered
  a.filtered=brief.filtered
  assert.equal(state().resolvedTestFailure,undefined)
  a.filtered=prior
  for(const patch of [{envHash:'other'},{beforeTree:'before'},{owned:[]},{step:1},{runId:'other'}]){
    r.nativeChecks.results=[{...nc.results[0],...patch},nc.results[1]]
    assert.notEqual(state().state,'passed')
  }
  r.nativeChecks.results=nc.results
  a.filtered.hashes['test/a.test.mjs']='changed'
  assert.equal(state().state,'passed')
  assert.match(state().detail,/测试文件已修改/)
  const shell={...a,label:one+' | Select-String ok; echo hi',filtered:undefined}
  observeTestResult(root,shell)
  assert(!shell.filtered)
})
const turn=(tree,...activities)=>({tree,activities,exitCode:0,checkScope:'fixture',role:'work',index:0})
function run(root,label,names,fail=-1,cwd){
  const output=['TAP version 13',...names.map((name,i)=>(fail===i?'not ':'')+'ok '+(i+1)+' - '+name),
    '# tests '+names.length,'# pass '+(names.length-Number(fail>=0)),'# fail '+Number(fail>=0),
    '# skipped 0','# cancelled 0','# todo 0'].join('\n')
  const log=label.split(' > ')[1]
  if(log)fs.writeFileSync(path.join(root,log),output)
  const a={kind:'命令',label,cwd,exitCode:Number(fail>=0),status:fail>=0?'failed':'done',durationMs:3000,
    ...(!log?{tap:tapSummary(output),output:output.slice(-4000)}:{})}
  observeTestResult(root,a)
  return a
}

test('CLI 复验要求原文件存在、内容不变、用例重数不减，排除环境和目录变更',t=>{
  const root=setup(t), old=run(root,one,['a','a'],0)
  const history=next=>[turn('before',old),turn('after',next)]
  const valid=run(root,'npm test',['a','a','b'])
  assert.equal(checkConflict(history(valid),'after'),'')
  assert(checkConflict(history(valid),'after',[],{separateTests:true}))
  assert(checkConflict(history(run(root,'npm test',['a','b','c'])),'after'))
  for(const change of [{cwd:'other'},{env:{FEATURE:'test'}},{exitCode:1}])
    assert(checkConflict(history({...valid,...change}),'after'))
  for(const label of ['$env:FUGUE_HOME="x"; npm test','$env:FUGUE_ALLOWED_MODELS=$null; npm test','cd tmp; npm test']){
    const a=run(root,label,['a','a'])
    assert(!a.suite)
    assert(checkConflict(history(a),'after'))
  }
  fs.writeFileSync(path.join(root,'test/a.test.mjs'),'// removed original')
  assert(checkConflict(history(run(root,'npm test',['a','a','b'])),'after'))
  fs.unlinkSync(path.join(root,'test/a.test.mjs'))
  assert(checkConflict(history(run(root,'npm test',['a','a','b'])),'after'))
  assert(!run(root,'npm test',['a','a'],-1,'..').suite)
})

test('200 → 201、4096 → 4097 和第 351 项换名，复验跨轮且日志目录独立',t=>{
  const root=setup(t)
  for(const n of [200,4096,4097]){
    const names=Array.from({length:n},(_,i)=>'test '+i)
    const old=run(root,'npm test > old.log',names,Math.min(350,n-1))
    const success=run(root,'npm test > new.log',[...names,'extra'])
    const turns=[turn('before',old),turn('after',success)]
    assert.equal(checkConflict(turns,'after'),'')
    assert(recordTaskMemory(root,{id:'run'+n,title:'fixed',status:'review_ready',snapshots:turns}))
    const replaced=names.with(Math.min(350,n-1),'another')
    assert(checkConflict([turn('before',old),turn('after',run(root,'npm test > new.log',replaced))],'after'))
  }
  const huge=run(root,one,Array.from({length:32769},(_,i)=>String(i)),350)
  assert(huge.tap.incomplete)
  assert.equal(completeCases(huge.tap),undefined)
})

test('原生检查不能绕过 CLI 失败、权限拒绝、旧版本、空 handoff 和待审核项',()=>{
  const failed={kind:'命令',label:'npm test',status:'failed',exitCode:1}
  const nc={ok:true,tree:'last',total:1,passed:1,results:[{name:'lint',ok:true}]}
  const run={status:'review_ready',nativeChecks:nc,snapshots:[turn('last',failed)]}
  assert.equal(evaluateVerificationState(run).state,'failed')
  assert.equal(evaluateVerificationState({...run,snapshots:[{tree:'last',permissionDenied:true}]}).state,'unverified')
  assert.equal(evaluateVerificationState({...run,snapshots:[turn('current')]}).state,'unverified')
  assert.equal(evaluateVerificationState({status:'review_ready',snapshots:[{tree:'last',handoff:{checks:[['npm test','done']]}}]}).state,'unverified')
})

test('已批准 Node 和 npm 检查采集真实文件归属，长输出独立截断，跳过和空套件不通过',async t=>{
  const root=setup(t),home=path.join(root,'home')
  fs.appendFileSync(path.join(root,'test/a.test.mjs'),";console.log('x'.repeat(24000))")
  for(const command of ['node --test test/a.test.mjs test/b.test.mjs','npm test']){
    saveProjectChecks(root,[{command}],home)
    const r=await runNativeChecks(root,{cwd:root},{home})
    const first=r.results[0]
    assert.equal(first.ok,true,JSON.stringify([command,first.tap,first.outputTail.slice(-300)]))
    assert.equal(first.tap.tests,2)
    assert.equal(first.tap.ids[0],first.tap.ids[1])
    assert.equal(new Set(first.owned).size,2)
    assert(first.outputTail.length<=6000)
  }
  saveProjectChecks(root,[{command:one}],home)
  for(const code of ["import test from 'node:test';test.skip('unrun',()=>{})",'']){
    fs.writeFileSync(path.join(root,'test/a.test.mjs'),code)
    const result=await runNativeChecks(root,{cwd:root},{home})
    assert.equal(result.ok,false)
  }
})

if(process.platform==='win32')for(const shell of ['powershell.exe','pwsh.exe']){
  test(shell+' 真实重定向含中文，拒绝旧日志与缺失日志',t=>{
    const root=setup(t)
    const command=one+' > report.log'
    const env={...process.env}
    delete env.NODE_TEST_CONTEXT
    const start=Date.now()
    const proc=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8;'+command+';exit $LASTEXITCODE'],{cwd:root,env,windowsHide:true})
    if(proc.error?.code==='ENOENT')return t.skip(shell+' unavailable')
    assert.equal(proc.status,0,String(proc.stderr))
    const result=at=>{
      const a={kind:'命令',label:command,status:'done',exitCode:0}
      observeTestResult(root,a,at)
      return a
    }
    assert.equal(result(start).tap?.cases[0],'重复名称')
    assert(!result(Date.now()+5000).suite)
    fs.unlinkSync(path.join(root,'report.log'))
    assert(!result(start).suite)
  })
}

test('有文件标识的原生补验只能覆盖相同版本、目录、环境与任务的 CLI 失败',t=>{
  const root=setup(t)
  const old=run(root,one,['one'],0,root)
  const next=run(root,'npm test',['one','two'],-1,root)
  const result={...next,ok:true,command:'npm test',runId:'r1',beforeTree:'after',afterTree:'after',envHash:'env',owned:['f1','f2']}
  function state(patch,contract={}){
    return evaluateVerificationState({id:'r1',status:'blocked',verificationIssue:'存在未通过的测试命令，请重新验证后再交付。',
      steps:[{contract}],snapshots:[{...turn('before',old),cwd:root,launchEnv:'env'}],
      nativeChecks:{tree:'after',ok:true,total:1,passed:1,results:[{...result,...patch}]}},{currentTree:'after'})
  }
  assert.equal(state({}).resolvedTestFailure,true)
  for(const patch of [{envHash:'other'},{cwd:'other'},{runId:'other'},{beforeTree:'before'},{owned:[]}]){
    assert.notEqual(state(patch).state,'passed')
  }
  assert.notEqual(state({},{separateTests:true}).state,'passed')
})

import {activities,recordEvent,isShellWrite} from '../lib/activity.mjs'
import {currentChecks} from '../lib/handoff.mjs'
const tapLog=failed=>['TAP version 13',(failed?'not ':'')+'ok 1 - clock',
  '# tests 1','# pass '+Number(!failed),'# fail '+Number(failed),'# skipped 0','# cancelled 0','# todo 0'].join('\n')
for(const provider of ['claude','antigravity','codex'])test(provider+' 命令和编辑事件绑定到最终版本',t=>{
  const root=setup(t),record={...turn('v'),cwd:root}
  const emit=json=>{
    for(const a of activities(json)){
      recordEvent(record,'activity',a)
      observeTestResult(root,record.activities.at(-1))
    }
  }
  function command(failed){
    const id=String(record.activities.length),output=tapLog(failed)
    if(provider==='claude'){
      emit({message:{content:[{type:'tool_use',id,name:'Bash',input:{command:one}}]}})
      emit({message:{content:[{type:'tool_result',tool_use_id:id,is_error:failed,content:output}]}})
    }else if(provider==='antigravity')emit({step_update:{step_type:'tool',step_index:id,tool_name:'run_command',state:'DONE',
      tool_info:{parameters:{CommandLine:one,Cwd:root},output:'Command exited with code '+Number(failed)+'.\n'+output}}})
    else emit({type:'item.completed',item:{type:'command_execution',id,command:one,exit_code:Number(failed),aggregated_output:output}})
  }
  const conflict=()=>checkConflict([record],'v',[one],{commands:[one]})
  command(true)
  assert.match(conflict(),/未通过/)
  command(false)
  assert.equal(conflict(),'')
  if(provider==='claude'){
    emit({message:{content:[{type:'tool_use',name:'Edit',id:'edit',input:{file_path:'src.js'}}]}})
    emit({message:{content:[{type:'tool_result',tool_use_id:'edit',is_error:false}]}})
  }else if(provider==='antigravity')emit({step_update:{step_type:'tool',step_index:2,state:'DONE',tool_name:'replace_file_content',tool_info:{parameters:{TargetFile:'src.js'}}}})
  else emit({type:'item.completed',item:{type:'file_change',changes:[{path:'src.js'}]}})
  assert.deepEqual(currentChecks([record],'v'),[])
  assert.ok(conflict())
  command(false)
  assert.equal(conflict(),'')
})
for(const filter of ['Select-String "not ok"','grep fail','findstr fail','head -10'])test('过滤失败后同轮完整套件可复验 '+filter,t=>{
  const root=setup(t)
  const first={kind:'命令',label:one+' | '+filter,exitCode:1,status:'failed',output:'not ok 1 - clock'}
  observeTestResult(root,first)
  assert.ok(first.filtered)
  fs.appendFileSync(path.join(root,'test/a.test.mjs'),'\n// new tests')
  const last=run(root,'npm test',['clock','second'])
  const record=turn('v',first,{kind:'编辑',status:'done',label:'test/a.test.mjs'},last)
  const state=()=>evaluateVerificationState({steps:[{}],snapshots:[record]},{currentTree:'v'})
  assert.equal(state().state,'passed',state().detail)
  assert.match(state().detail,/测试文件已修改/)
  last.tap.skipped=1
  assert.notEqual(state().state,'passed')
  last.tap.skipped=0
  last.env={MODE:'other'}
  assert.notEqual(state().state,'passed')
})
test('单文件同标题改断言不能消除原失败，先测后写不保留通过证据',t=>{
  const root=setup(t),first=run(root,one,['clock'],0)
  fs.writeFileSync(path.join(root,'test/a.test.mjs'),'// removed assertion')
  const last=run(root,one,['clock'])
  assert.match(checkConflict([turn('v',first,last)],'v'),/测试文件/)
  for(const label of ['echo 1 > x.js','cp a b','rm x','sed -i s/a/b/ x','python -c "open(f)"','git apply x.patch']){
    assert(isShellWrite(label),label)
    assert.deepEqual(currentChecks([turn('v',last,{kind:'命令',label,status:'done'})],'v'),[])
  }
})
test('替换目标后旧测试、旧命令和原生待补验不能污染新验收',()=>{
  const work={goal:'g',contract:{commands:[one],files:['v1']}}
  const r={steps:[work],snapshots:[turn('v1',{kind:'命令',label:one,status:'failed',exitCode:1})],
    nativeChecks:{pending:[{command:one}],ok:false}}
  reviseGoal(r,work,'v2','replace')
  r.snapshots.push({...turn('v2',{kind:'命令',label:'npm test',status:'done',exitCode:0}),goalVersion:2})
  assert.deepEqual(work.contract,{commands:[],files:[],delivery:''})
  assert.equal(evaluateVerificationState(r,{currentTree:'v2'}).state,'passed')
})

for(const [file,full,before,after] of [
  ['pytest -v tests/test_a.py','pytest -v','tests/test_a.py::testA FAILED\n1 failed in 0.4s','tests/test_a.py::testA PASSED\n1 passed in 0.3s'],
  ['vitest run a.test.js','vitest run','× a.test.js > testA\nTests 1 failed','✓ a.test.js > testA\nTests 1 passed'],
  ['go test -v ./app','go test -v ./...','--- FAIL: testA (0.02s)\nFAIL app','--- PASS: testA (0.02s)\nok app 0.02s'],
  ['cargo test --test app','cargo test','test testA ... FAILED\ntest result: FAILED. 0 passed; 1 failed; 0 ignored;','test testA ... ok\ntest result: ok. 1 passed; 0 failed; 0 ignored;']
])test(full+' 跨轮复验只接受同一范围内的完整用例',()=>{
  const failed={kind:'命令',label:file,status:'failed',exitCode:1,output:before}
  const passed={kind:'命令',label:full,status:'done',exitCode:0,output:after}
  const verify=(patch={},policy)=>checkConflict([turn('before',failed),turn('now',{...passed,...patch})],'now',[],policy)
  assert.equal(verify(),'')
  for(const patch of [{cwd:'other'},{env:'different'},{output:after.replace('testA','testB')},{output:after+'\n1 skipped'},{exitCode:1},{label:full+' | head'}])assert(verify(patch))
  assert(verify({},{separateTests:true}))
})

test('默认发现、并发参数和已批准的 npm test 均能补验过滤后的失败',async t=>{
  const root=setup(t),home=path.join(root,'.home')
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({scripts:{test:'node --test'}}))
  const a={kind:'命令',label:one+' | grep fail',exitCode:1,status:'failed',output:'not ok 1 - 重复名称',cwd:root}
  observeTestResult(root,a)
  const first={...turn('old',a),cwd:root,launchEnv:testEnvironmentId(process.env)}
  for(const cmd of ['node --test','node --test --test-concurrency=4 "test/*.test.mjs"']){
    const next=run(root,cmd,['重复名称','重复名称'],-1,root)
    const history=[first,{...turn('new',next),cwd:root,launchEnv:first.launchEnv}]
    assert.equal(checkConflict(history,'new',[cmd],{commands:[cmd]}),'')
  }
  const approvedChecks=saveProjectChecks(root,[{command:'npm test'}],home)
  const job={id:'approved',steps:[{}],cwd:root,index:0,snapshots:[first]}
  const state=()=>evaluateVerificationState(job,{approvedChecks,currentTree:'new'})
  assert.deepEqual(state().recheck.ids,[approvedChecks[0].id])
  const nc=await runNativeChecks(root,job,{home,checkIds:state().recheck.ids})
  for(const result of nc.results)result.beforeTree=result.afterTree='new'
  job.nativeChecks={...nc,tree:'new'}
  assert.equal(state().state,'passed',state().detail)
})

import {testCheckpoint,reconcileEndings} from '../lib/test-evidence.mjs'
import {captureHandoff} from '../lib/handoff.mjs'

function scriptResult(root,label,names,failed,exitCode){
  const tapEvent=run(root,one,names,failed)
  const a={kind:'命令',label,cwd:root,exitCode,status:exitCode?'failed':'done',output:tapEvent.output,tap:tapEvent.tap}
  observeTestResult(root,a)
  return a
}
const sequenceRun=(cwd,events,commands=[])=>({cwd,steps:[{contract:{commands}}],snapshots:[{...turn('final',...events),cwd}]})
const writeTest="@'\n// npm test in a string is not a command\n'@ | Set-Content -LiteralPath test/a.test.mjs -Encoding utf8 -NoNewline\n"

test('同一 PowerShell 命令先写再测，原失败按真实用例、文件和环境消除',t=>{
  const cwd=setup(t)
  const write="'$ErrorActionPreference='\"'Stop'\n"+writeTest
  const first=scriptResult(cwd,write+one+'"',['x','y'],0,1)
  const fixed=scriptResult(cwd,write.replace('test/a.test.mjs','src/clock.mjs')+one+'"',['x','y'],-1,0)
  const full=scriptResult(cwd,"'npm test; git --no-optional-locks status --short'",['x','y','other'],-1,0)
  const job=sequenceRun(cwd,[first,fixed,full],[one,'npm test'])
  assert.equal(evaluateVerificationState(job).state,'passed')
  assert.deepEqual(currentChecks(job.snapshots,'final'),[one,'npm test'])
  assert.equal(first.exitCode,1)
  assert.match(first.label,/Set-Content/)
  assert.equal(first.suite.command,one)
  assert.equal(evaluateVerificationState(sequenceRun(cwd,[first,{...fixed,env:{X:'changed'}}])).state,'failed')
  assert.notEqual(evaluateVerificationState(sequenceRun(cwd,[first,scriptResult(cwd,one,['y'],-1,0)])).state,'passed')
  const stale=scriptResult(cwd,one+'; Set-Content src/clock.mjs 1',['x','y'],-1,0)
  assert.equal(evaluateVerificationState(sequenceRun(cwd,[stale])).state,'unverified')
  for(const label of ['cd other; npm test','npm test; npm test','npm test; echo OK','if ($ok) { npm test }']){
    const a=scriptResult(cwd,label,['x'],-1,0)
    assert(!a.suite)
    assert.notEqual(evaluateVerificationState(sequenceRun(cwd,[a])).state,'passed')
  }
})

test('组合命令的 Git 失败和 TAP 成功分别展示，必跑差异检查仍阻塞',t=>{
  const cwd=setup(t)
  const a=scriptResult(cwd,'"'+writeTest+'npm.cmd test\ngit status --short; git diff --check"',Array.from('123456789'),-1,1)
  const job=sequenceRun(cwd,[a],['npm test'])
  const handoff=job.snapshots[0].handoff=captureHandoff({node:{meta:{}}},job.snapshots[0],cwd)
  assert.deepEqual(handoff.checks,[['npm.cmd test','done']])
  const status=evaluateVerificationState(job)
  assert.equal(status.state,'passed',status.detail)
  assert.equal(status.scripts[0].passed,9)
  assert.match(status.detail,/git diff --check.+脚本退出码 1/)
  assert.equal(a.status,'failed')
  job.steps[0].contract.commands.push('git diff --check')
  assert.equal(evaluateVerificationState(job).state,'failed')
  job.snapshots[0].activities.push({kind:'命令',label:'git diff --check',status:'done',exitCode:0,cwd})
  assert.equal(evaluateVerificationState(job).state,'passed')
  assert(!evaluateVerificationState(job).otherFailures)
  const unknown=scriptResult(cwd,'npm test; unknown-command',['x'],-1,1)
  const incomplete=evaluateVerificationState(sequenceRun(cwd,[unknown]))
  assert.equal(incomplete.state,'unverified')
  assert.match(incomplete.detail,/分别运行/)
})

test('阶段冲突保留当前 TAP 失败、旧断言位置、预期与实际值，后续 Git 成功不能覆盖',t=>{
  const cwd=setup(t)
  const output=['TAP version 13','ok 1 - current protocol','not ok 2 - old usage',
    '  ---',"  location: 'C:\\project\\test\\a.test.mjs:90:1'",'  expected: 2','  actual: 1','  ...',
    '# tests 2','# pass 1','# fail 1','# skipped 0','# cancelled 0','# todo 0'].join('\n')
  const a={kind:'命令',label:writeTest+"$env:npm_config_offline='true'\nnpm test\ngit status --short\ngit diff --check",
    status:'done',exitCode:0,tap:tapSummary(output),output}
  observeTestResult(cwd,a)
  const job=sequenceRun(cwd,[a])
  job.goalVersion=2
  const state=evaluateVerificationState(job)
  assert.equal(state.state,'failed')
  assert.equal(a.exitCode,0)
  assert.equal(state.failures[0].scriptExitCode,0)
  assert.match(state.detail,/1\/2 通过.*脚本退出码 0.*old usage.*test\/a.test.mjs:90:1 期望 2，实际 1/)
  assert.match(state.stageReview,/业务协议/)
  job.snapshots[0].activities.push(run(cwd,'npm test',['current protocol','old usage']))
  assert.equal(evaluateVerificationState(job).state,'failed','不同测试环境不能冲掉原失败')
  assert.equal(evaluateVerificationState(sequenceRun(cwd,[{...a,sequence:undefined,label:'npm test'}])).state,'failed')
})

test('仅末尾 CRLF 和 LF 等价，真实改动、换行数量、内部换行和源码变更仍须补验',t=>{
  const cwd=setup(t),name='test/a.test.mjs',file=path.join(cwd,name)
  const code='// case\r\nassert.equal(actual, 2)'
  fs.writeFileSync(file,code+'\r\n')
  const failed=run(cwd,one,['case'],0),pass=run(cwd,one,['case']),full=run(cwd,'npm test',['case','other'])
  const filter={kind:'命令',label:one+" | Select-String '^# (pass|fail)'; npm test | Select-String '^# (pass|fail)'; git status --short; git diff --check",
    status:'done',exitCode:0,output:'# pass 1\n# fail 0\n# pass 2\n# fail 0'}
  observeTestResult(cwd,filter)
  assert.equal(evaluateVerificationState(sequenceRun(cwd,[filter])).state,'unverified')
  const retest=(content,extra=[])=>{
    fs.writeFileSync(file,content)
    const edit={kind:'命令',label:"[IO.File]::WriteAllText('test/a.test.mjs',$text)",status:'done'}
    const job=sequenceRun(cwd,[failed,pass,full,edit,filter],[one,'npm test'])
    const t=job.snapshots[0]
    const checkpoint=testCheckpoint(t,pass,null,()=>'previous')
    const end=testCheckpoint(t,full,checkpoint,()=>assert.fail('连续成功的测试共享同一份工作树'))
    reconcileEndings(cwd,t,end,()=>[name,...extra])
    return evaluateVerificationState(job)
  }
  const result=retest(code+'\n')
  assert.equal(result.state,'passed',result.detail)
  assert.equal(checkConflict([turn('old',failed),turn('final',run(cwd,one,['case']),run(cwd,'npm test',['case','other']))],'final',[one,'npm test']),'')
  assert.notEqual(retest(code+'\n',['src/a.mjs']).state,'passed')
  for(const other of [code+'\n\n',code.replace('\r\n','\n')+'\n',code.replace('2','1')+'\n','// case\n']){
    assert.notEqual(retest(other).state,'passed')
    assert.ok(checkConflict([turn('old',failed),turn('final',run(cwd,one,['case']))],'final'))
  }
})

import {git,changes,workspaceTree} from '../lib/git.mjs'

function temporaryRepo(t){
  const cwd=setup(t)
  git(cwd,['init','-q'])
  git(cwd,['config','core.autocrlf','false'])
  git(cwd,['config','core.whitespace','trailing-space,cr-at-eol'])
  git(cwd,['add','--','test','package.json'])
  const base=git(cwd,['write-tree'])
  return {cwd,base,record:path.join(cwd,'.git','run.json')}
}

test('Git 改名同时检查源路径与目标路径',t=>{
  const r=temporaryRepo(t)
  const step={contract:{allowedPaths:['src/']}}
  r.steps=[step]
  fs.mkdirSync(path.join(r.cwd,'src'))
  fs.renameSync(path.join(r.cwd,'test/a.test.mjs'),path.join(r.cwd,'src/a.test.mjs'))
  const {files}=changes(r,true)
  assert.ok(files.includes('test/a.test.mjs')&&files.includes('src/a.test.mjs'))
})

if(process.platform==='win32')test('真实 PowerShell 写入、TAP、Git 差异检查与末尾换行工作树核对',t=>{
  const r=temporaryRepo(t)
  const env={...process.env}
  delete env.NODE_TEST_CONTEXT
  const execute=command=>{
    const result=spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',command],
      {cwd:r.cwd,encoding:'utf8',env,windowsHide:true})
    if(result.error?.code==='ENOENT'){t.skip('PowerShell 7 unavailable');return}
    assert.ifError(result.error)
    const [a]=activities({type:'item.completed',item:{type:'command_execution',exit_code:result.status,
      aggregated_output:result.stdout+'\n'+result.stderr,command:'pwsh.exe -Command "'+command+'"'}})
    observeTestResult(r.cwd,a)
    return a
  }
  const write="@'\nimport test from 'node:test'\ntest('one',()=>{})  \n'@ | Set-Content -Encoding UTF8 test/a.test.mjs\n"
  const a=execute(write+one+'\ngit status --short; git diff --check')
  if(!a)return
  assert.notEqual(a.exitCode,0)
  assert.equal(a.tap.pass,1)
  const first=evaluateVerificationState(sequenceRun(r.cwd,[a],[one]))
  assert.equal(first.state,'passed',first.detail)
  assert.equal(first.otherFailures[0].command,'git diff --check')
  const pass=execute(one)
  const t1=turn('',pass)
  const point=testCheckpoint(t1,pass,null,()=>workspaceTree(r))
  const change=execute("$p='test/a.test.mjs'; $data=[IO.File]::ReadAllText($p); [IO.File]::WriteAllText($p, $data.TrimEnd([char]13,[char]10)+[char]10)")
  assert.equal(change.exitCode,0)
  t1.activities.push(change)
  t1.tree=workspaceTree(r)
  assert.notEqual(point.tree,t1.tree)
  assert.ok(checkConflict([t1],t1.tree))
  reconcileEndings(r.cwd,t1,point,(before,after)=>git(r.cwd,['diff','--name-only','-z',before,after]).split('\0').filter(Boolean))
  assert.deepEqual(t1.testLineEndings,['test/a.test.mjs'])
  assert.equal(checkConflict([t1],t1.tree),'')
})
