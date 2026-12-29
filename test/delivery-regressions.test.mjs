import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {launch} from '../lib/agents.mjs'

import {tapSummary} from '../lib/activity.mjs'
import {observeTestResult} from '../lib/test-evidence.mjs'
import {checkConflict,failedChecks,currentChecks,verificationSummary} from '../lib/handoff.mjs'



function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-proof-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({scripts:{test:'node --test "test/*.test.mjs"'}}))
  fs.mkdirSync(path.join(root,'test'))
  for(const f of ['a','b'])fs.writeFileSync(path.join(root,'test',f+'.test.mjs'),'// '+f)
  return root
}

test('CLI 自己退出时保留退出码，Fugue 不按静默时间中断',async t=>{
  const root=fixture(t)
  const exit=await new Promise(resolve=>{
    launch({agent:'codex',cwd:root,prompt:'ping',
      commands:{codex:{command:process.execPath,protocol:'codex',transport:'exec',
        args:['-e','setTimeout(()=>process.exit(124),500)']}}},
      (type,value)=>{if(type==='exit')resolve(value)})
  })
  assert.equal(exit,124)
})

function report(names,fail=0){
  return ['TAP version 13',...names.map((s,i)=>(i<fail?'not ':'')+'ok '+(i+1)+' - '+s),
    '# tests '+names.length,'# pass '+(names.length-fail),'# fail '+fail,
    '# skipped 0','# todo 0','# cancelled 0'].join('\n')
}

const turn=(...activities)=>({role:'work',tree:'final',checkScope:'same',exitCode:0,activities})
const edit={kind:'文件变更',status:'done'}
function recorded(root,label,log,output,exitCode){
  const file=path.join(root,log)
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,output)
  const action={kind:'命令',label,status:exitCode?'failed':'done',exitCode,durationMs:1000}
  observeTestResult(root,action)
  fs.unlinkSync(file)
  return action
}

test('同一工作轮最终 npm 全测可覆盖不同临时目录的已证明失败和筛选命令',t=>{
  const root=fixture(t)
  const names=Array.from({length:662},(_,i)=>'case '+i)
  const setup="$tmp=Join-Path (Get-Location) '.scratch'; New-Item -ItemType Directory -Force -Path $tmp | Out-Null; "
  const earlier=recorded(root,setup+'node --test test/a.test.mjs test/b.test.mjs *> "$tmp/focus.log"; exit $LASTEXITCODE',
    '.scratch/focus.log',report([names[650],names[11]],1),1)
  const failed=recorded(root,'npm test *> .earlier/all.log','.earlier/all.log',report([...names].reverse(),1),1)
  const probe=recorded(root,'node --test --test-name-pattern="工作树" test/a.test.mjs > .check/filter.log',
    '.check/filter.log',report([names[432]],1),1)
  const final=recorded(root,'npm.cmd test *> .final/full.log','.final/full.log',report(names),0)
  const trial=turn(earlier,failed,probe,edit,final)
  const lost={...probe,status:'done',exitCode:0,tap:undefined,suite:undefined}
  assert(checkConflict([turn({...lost,unproven:true},probe,edit,final)],'final',['npm test']))
  assert(checkConflict([turn({...lost,status:'failed',exitCode:1},edit,final)],'final'))
  assert.equal(failedChecks([turn(earlier,failed,probe)]).length,3)
  assert.equal(failedChecks([trial]).length,0)
  assert.equal(checkConflict([trial],'final',['npm test']),'')
  assert.equal(verificationSummary([trial],'final').test,'有通过记录')
  assert.deepEqual(currentChecks([trial],'final'),['npm test'])
  assert(checkConflict([trial],'final',['npm test'],{separateTests:true}))
  assert(checkConflict([trial],'later'))
  assert(checkConflict([turn(earlier,final,edit)],'final'))
  for(const change of [{env:{MODE:'test'}},{cwd:'another'},{exitCode:1},
    {tap:{...final.tap,skipped:1}},{tap:tapSummary(report(names.slice(0,600)))}]){
    assert(checkConflict([turn(earlier,edit,{...final,...change})],'final'))
  }
})

test('链式命令、越界日志、旧报告和不匹配的测试脚本不能作为全测证据',t=>{
  const root=fixture(t)
  fs.writeFileSync(path.join(root,'result.log'),report(['original']))
  for(const label of ['npm test && echo done','npm test > ../result.log','npm test > result.log; echo ok',
    'npm test -- --only > result.log','$env:NODE_OPTIONS="other"; npm test > result.log']){
    const action={kind:'命令',status:'done',exitCode:0,label,durationMs:500}
    observeTestResult(root,action)
    assert.equal(action.suite,undefined)
  }
  const action={kind:'命令',status:'done',exitCode:0,label:'npm test > result.log'}
  observeTestResult(root,action,Date.now()+5000)
  assert.equal(action.suite,undefined)
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({scripts:{test:'node --test --only'}}))
  observeTestResult(root,action,Date.now()-5000)
  assert.equal(action.suite,undefined)
})
