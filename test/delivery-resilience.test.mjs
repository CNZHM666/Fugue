import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {Engine} from '../lib/engine.mjs'
import {coalesce} from '../lib/goals.mjs'
import {readPlan} from '../lib/outline.mjs'
import {workflow} from '../lib/workflow.mjs'
import {checkConflict,currentChecks,testFeedback,verificationSummary,dispatchPrompt} from '../lib/handoff.mjs'
import {correction,waveCheckPassed,inlineRecovery} from '../lib/adaptive.mjs'
import {captureHandoff,failedCheck,staleWaveSuites,checkScope} from '../lib/handoff.mjs'
import {modelAllowed} from '../lib/agents.mjs'
import {tapSummary} from '../lib/activity.mjs'
import {remainingBudget} from '../lib/routing.mjs'
import {canShareWave} from '../lib/parallel.mjs'
import {reviewRanges} from '../lib/contract-context.mjs'
import {workspaceTree,restoreMissingSource,treeChanges} from '../lib/git.mjs'
import {setupFolder} from '../lib/folder.mjs'
import {runReport} from '../lib/report.mjs'

const legacy='node --test tests/v1.test.mjs'
const combined=legacy+' tests/v2.test.mjs'
test('过滤探测只能由两版均实际执行过相同具名用例的完整套件覆盖',()=>{
  const filtered='node --test --test-name-pattern=^success tests/v2.test.mjs'
  const single=(label,names)=>({kind:'命令',status:'done',label,output:'# tests '+names.length+'\n# fail 0',
    tap:{cases:names,tests:names.length,pass:names.length,fail:0}})
  const turn=(tree,...activities)=>({role:'work',exitCode:0,checkScope:'same',tree,activities})
  const build=()=>[turn('old',single(filtered,['success']),single(combined,['success','failure'])),
      turn('new',single(combined,['success','failure','extra']))]
  assert.equal(checkConflict(build(),'new'),'')
  assert.ok(checkConflict(build(),'new',['单独运行 '+filtered]))
  for(const change of [
    x=>x[0].activities.pop(),x=>delete x[1].activities[0].tap,x=>x[1].checkScope='elsewhere',
    x=>x[1].activities[0].tap.cases[1]='another',x=>x[0].activities[0].status='failed',
    x=>x[0].activities[0].label+=' && echo x',x=>x[0].activities[0].tap.cases=['absent'],
    x=>x[1].activities[0].output+='\n# skipped 1']){
    const turns=build()
    change(turns)
    assert.ok(checkConflict(turns,'new'))
  }
})
const rule='补足自动测试，最后执行 '+combined
const check=(label,tree,output='# tests 2',status='done')=>({tree,activities:[{kind:'命令',status,label,output}]})
const pending='HANDOFF '+JSON.stringify({status:'incomplete',remaining:[{required:true,id:'W1',action:'完成本步'}]})

test('同版本完整测试覆盖旧子集，拒绝不同目录、环境、过滤、失败或过期的证据',()=>{
  const old=check(legacy,'v1'),all=check(combined,'v2')
  assert.equal(checkConflict([old,all],'v2',[rule]),'')
  assert.deepEqual(currentChecks([old,all],'v2'),[combined])
  for(const record of [{...all,cwd:'other'},{...all,env:{TZ:'UTC'}},{...all,checkScope:'different'},
    check(combined+' --test-name-pattern ok','v2'),check(combined,'v1'),
    check('node --test tests/v2.test.mjs','v2'),check('node --test tests/v1.test.mjs tests/v2.test.mjs && echo ok','v2')]){
    assert.ok(checkConflict([old,record],'v2',[rule]))
  }
  assert.match(checkConflict([check(legacy,'v1','','failed'),all],'v2',[rule]),/未通过/)
  assert.match(checkConflict([check(legacy,'v2')],'v2',[rule]),/缺少指定/)
  assert.match(checkConflict([{...all,files:['lib/code.mjs']}],'v2',[rule]),/新增用例/)
  assert.equal(checkConflict([{...all,files:['tests/v2.test.mjs']}],'v2',[rule]),'')
})

test('复核附加的文件哈希检查仅在新旧两版均有独立、同范围的完整成功记录时失效',()=>{
  const tap='# tests 5\n# pass 5\n# fail 0\n# skipped 0'
  const wrap='$start = Get-FileHash -LiteralPath $files; '+combined+'; $rc = $LASTEXITCODE; $end = Get-FileHash -LiteralPath $files; exit $rc'
  const work=tree=>({...check(combined,tree,tap),checkScope:'same',role:'work',files:['tests/v2.test.mjs']})
  const build=()=>[work('old'),{...check(wrap,'old',tap),checkScope:'same',role:'review',
    verdict:{state:'REWORK'},outcome:'rejected',exitCode:0,reviewTree:'old'},work('new')]
  assert.equal(checkConflict(build(),'new',[rule]),'')
  assert.match(checkConflict(build(),'new',[rule,'逐条复跑文件哈希检查']),/旧版本/)
  for(const change of [xs=>xs.shift(),xs=>xs.pop(),xs=>xs[1].outcome='ok',
    xs=>xs[2].checkScope='changed',xs=>xs[1].files=['unexpected'],
    xs=>xs[1].activities[0].status='failed',xs=>xs[2].activities[0].output='# tests 4\n# fail 0',
    xs=>xs[2].activities[0].output=tap+'\n# skipped 1',
    xs=>xs[1].activities[0].label='cd lib; '+wrap,xs=>xs[1].activities[0].label=wrap+'; npm test',
    xs=>xs[1].activities[0].label='$env:MODE=1; '+wrap]){
    const turns=build()
    change(turns)
    assert.ok(checkConflict(turns,'new',[rule]))
  }
})

test('TAP 多文件中的空文件占位不能以旧测试抵扣，并允许对原始合并命令定向修复',()=>{
  const t=check(combined,'v','ok 1 - tests\\\\v2.test.mjs\nok 2 - v1\n# tests 2\n# skipped 0')
  assert.match(checkConflict([t],'v',[rule]),/实际执行/)
  assert.deepEqual(currentChecks([t],'v'),[])
  assert.equal(testFeedback(t,[rule]).count,1)
  assert.equal(testFeedback(check(combined+' && echo ok','v','not ok 1 - failed','failed'),[rule]),undefined)
  assert.equal(checkConflict([t],'v',['运行 '+combined]),'')
})

test('报告分开标注进程、测试、复核、CLI 和规模证据',()=>{
  const t=check(combined,'v','ok 1 - CLI invalid input\n# tests 1\nBENCH 30000 210ms')
  t.exitCode=0
  const proof=verificationSummary([t],'v','CLI 性能')
  assert.equal(proof.execution,'正常退出')
  assert.equal(proof.test,'有通过记录')
  assert.equal(proof.review,'未执行')
  assert.deepEqual(proof.observations,['CLI 成功未单独核实','CLI 失败有用例记录','负载记录 30000 条 / 210 ms'])
  assert.equal(verificationSummary([t],'later','CLI 性能').test,'未验证')
  assert.equal(verificationSummary([t,{role:'review',reviewTree:'v',verdict:{state:'PASS'}}],'v').review,'通过')
})

test('同模型的集成测试保留可验证的依赖边界',()=>{
  const steps=coalesce([{token:'@codex:m',title:'实现核心账本',domain:'backend'},
    {token:'@codex:m',title:'集成测试与修复',domain:'test',dependsOn:[0]}],[])
  assert.equal(steps.length,2)
  assert.deepEqual(steps[1].dependsOn,[0])
})

test('已交付的前置任务只传成果与接口，当前任务、局部修订和全局要求不丢失',()=>{
  const source={goal:'g',node:{meta:{uid:'A'},title:'只改第一个模块'},last:'HANDOFF '+JSON.stringify({
    status:'complete',readyForReview:true,outputs:['a.mjs'],contracts:['foo(input)']})}
  const rows=[{role:'约束',body:'不得联网'},{role:'前置任务',key:'node:A',body:source.node.title}]
  const prompt=rows.map(r=>r.body).join('\n')+'\n任务：接入 b.mjs'
  const step={modern:true,goal:'g',prompt,node:{title:'接入 b.mjs',meta:{}},context:{prompt,rows}}
  const turn={index:0,outcome:'ok',files:['a.mjs'],handoff:{checks:[],contracts:['foo(input)'],outputs:['a.mjs']}}
  const run={steps:[source,step],index:1,snapshots:[turn]}
  const render=()=>dispatchPrompt(run,step,[{source}],null,'').prompt
  assert.doesNotMatch(render(),/只改第一个模块/)
  assert.match(render(),/不得联网[\s\S]*接入 b.mjs[\s\S]*a.mjs[\s\S]*foo\(input\)/)
  source.node.title='原先的标题'
  assert.match(render(),/只改第一个模块/)
})

test('旧记录继续选最早未完成的步骤，已完成前缀不重跑',async()=>{
  const steps=['完成',pending,pending].map(last=>({goal:'g',modern:true,last,node:{meta:{}}}))
  const run={id:'r',status:'blocked',index:2,steps,snapshots:[{index:2,outcome:'failed'}]}
  let started
  await Engine.prototype.action.call({runs:new Map([['r',run]]),live:new Map(),execute:r=>{started=r.index}},'r','resume')
  assert.equal(started,1)
  assert.equal(steps[0].last,'完成')
})

function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-proof-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Test\n')
  fs.writeFileSync(path.join(root,'core.mjs'),'original')
  fs.mkdirSync(path.join(root,'.agent-runs'))
  return root
}

test('内联断言失败保留至同范围自检通过，探测命令不阻塞交付',()=>{
  const command='node --input-type=module -e "if(!value) process.exit(1)"'
  const a=check(command,'v','','failed')
  assert.equal(captureHandoff({node:{}},a,'').checks[0][1],'failed')
  assert(failedCheck([a,check(legacy,'v')]))
  assert(failedCheck([a,{...check(command,'v'),checkScope:'other'}]))
  assert(!failedCheck([a,check(command,'v')]))
  assert(!failedCheck([check('git status','v','','failed')]))
  assert.notEqual(checkScope({cwd:'a'},{agent:'x'},{}),checkScope({cwd:'b'},{agent:'x'},{}))
})

test('更换压测输入不消除原失败，真实套件和新计时均通过才允许独立核对一次',t=>{
  const root=fixture(t)
  const step={goal:'g',agent:'codex',modern:true,maxRetries:1,goalTitle:'运行 '+legacy,prompt:'BENCH <条数> <耗时数字>ms',node:{title:'实现接口',meta:{}}}
  const run={status:'running',index:0,id:'perf',folder:true,auto:true,steps:[step],record:path.join(root,'.agent-runs','runs','perf','run.json')}
  setupFolder(root,run)
  const tree=workspaceTree(run)
  const bench={kind:'命令',label:'node -e "assert.equal(n,1);console.log(\'BENCH\',n)"',status:'failed',exitCode:1,output:'ERR_ASSERTION'}
  const newInput={...bench,label:bench.label.replace('n,1','n,2'),status:'done',exitCode:0,output:'BENCH 30000 12.5ms'}
  const suite=check(legacy,tree,'# tests 2\n# pass 2\n# fail 0').activities[0]
  const source={tree,role:'work',index:0,agent:'codex',checkScope:'local',exitCode:0,files:['core.mjs'],activities:[suite,bench,newInput]}
  run.snapshots=[source]
  const verify=(over={},s=step)=>inlineRecovery(run,s,[{...source,...over}],tree)
  assert(failedCheck([source]))
  assert.equal(verify()?.ids.length,1)
  assert(verify().prompt.includes('n,1'))
  for(const bad of [[bench,newInput],[suite,bench],[suite,newInput,bench],[suite,bench,{...newInput,cwd:'other'}],
    [suite,bench,{...newInput,output:'OK'}],[suite,{...bench,output:'ENOENT'},newInput]])
    assert.equal(verify({activities:bad}),undefined)
  assert.equal(verify({tree:'old'}),undefined)
  assert.equal(verify({},{...step,prompt:''}),undefined)
  assert.equal(verify({},{...step,goalTitle:'禁止自动重试，运行 '+legacy}),undefined)
  const issue='ISSUE [id] W1 core.mjs incorrect output'
  const review={role:'review',verdict:{state:'REWORK',fixes:[issue]}}
  const fail={...bench,label:'node -e "const assert=require(\'node:assert\');assert.equal(require(\'./core.mjs\').n,2)"'}
  const pass={...fail,status:'done',exitCode:0,label:fail.label.replace('n,2','n,3'),output:'ok'}
  const probe=(activities,issues=[issue])=>inlineRecovery(run,step,[review,{...source,activities,rework:{issues}}],tree)
  assert(probe([fail,pass,suite])?.ids.length===1)
  assert(!probe([fail,pass,suite],['unknown issue']))
  assert(!probe([fail,suite]))
  assert(!probe([fail,{...pass,label:pass.label.replace('core','other')},suite]))
  assert(!probe([fail,pass]))
  assert(!probe([fail,{...pass,cwd:'other'},suite]))
  run.adjustments=[{inlineIds:['example']}]
  assert.equal(verify(),undefined)
})

test('独立复验需要对应失败编号、实际断言、进程成功、原版本和逐项结论',t=>{
  const root=fixture(t)
  const step={goal:'g',agent:'codex',modern:true,maxRetries:1,goalTitle:'用内存断言检查导出',node:{title:'核对模块',meta:{}}}
  const run={status:'running',index:0,id:'probe',folder:true,auto:true,steps:[step],record:path.join(root,'.agent-runs','runs','probe','run.json')}
  setupFolder(root,run)
  const tree=workspaceTree(run)
  const source={...check('node -e "assert.equal(n, 1)"',tree,'','failed'),role:'work',index:0,agent:'codex',exitCode:0,files:['core.mjs']}
  run.snapshots=[source]
  const lookup=()=>inlineRecovery(run,step,run.snapshots,tree)
  const {ids}=lookup(),id=ids[0]
  const label='node --input-type=module -e "import assert from \'node:assert/strict\';import {n} from \'./core.mjs\';assert.equal(n,1);console.log(\'CHECK_'+id+'_OK\')"'
  const activity={kind:'命令',status:'done',label,exitCode:0,output:'CHECK_'+id+'_OK\n'}
  const turn={index:0,role:'work',tree,unchanged:true,exitCode:0,activities:[activity],
    reply:'VERIFIED '+id+' 输出与规范要求一致',adjustment:{mergedTree:tree,inlineIds:ids,waveCheck:true}}
  assert(waveCheckPassed(turn))
  assert(failedCheck([source,turn]))
  turn.inlineVerified=ids
  assert(!failedCheck([source,turn]))
  assert(failedCheck([source,turn],'different'))
  for(const patch of [{reply:''},{permissionDenied:true},{tree:'another'},{files:['core.mjs']},
      {activities:[{...activity,exitCode:1}]},{activities:[{...activity,label:'echo OK'}]}]){
    assert(failedCheck([source,{...turn,...patch}]))
  }
  source.permissionDenied=true
  assert(!lookup())
  source.permissionDenied=false
  run.adjustments=[turn.adjustment]
  assert(!lookup())
})

test('并行合并只补验授权的独立套件，证据必须来自最终版本且用例未减少',t=>{
  const root=fixture(t)
  const step={goal:'g',modern:true,maxRetries:1,last:'完成',originalRequest:'最后执行 '+legacy,node:{title:'实现功能',meta:{}}}
  const run={status:'running',index:0,id:'verify',folder:true,auto:true,steps:[step],record:path.join(root,'.agent-runs','runs','verify','run.json')}
  setupFolder(root,run)
  const tree=run.mergedTree=workspaceTree(run)
  const turn={...check(legacy,'worker','# tests 2\n# fail 0'),kind:'并行',role:'work',index:0,outcome:'ok',exitCode:0}
  run.snapshots=[turn]
  const change=correction(run,step,{...turn,tree})
  assert.deepEqual(change.mergedSuites,[{command:legacy,count:2}])
  const deferred={...turn,activities:[]}
  assert.deepEqual(correction({...run,snapshots:[deferred]},step,{...deferred,tree}).mergedSuites,[{command:legacy,count:1}])
  assert.equal(runReport(run).verification.test,'合并后待重验')
  const proof={...check(legacy,tree,'# tests 2\n# fail 0'),adjustment:change,unchanged:true}
  assert(waveCheckPassed(proof,''))
  for(const patch of [{tree:'worker'},{unchanged:false},{permissionDenied:true},
    {activities:check(legacy,tree,'# tests 1\n# fail 0').activities}]){
    assert(!waveCheckPassed({...proof,...patch},''))
  }
  for(const cmd of [legacy+' && echo x','node --test ../a.test.js','node --test --watch']){
    assert.deepEqual(staleWaveSuites([{...turn,...check(cmd,'worker','# tests 2\n# fail 0')}],tree),[])
  }
  for(const request of ['无需运行 '+legacy,'只用内存自检','执行其他测试']){
    assert(!correction(run,{...step,originalRequest:request},{...turn,tree})?.mergedSuites)
  }
  assert(!correction({...run,adjustments:[{mergedTree:tree}]},step,{...turn,tree})?.mergedSuites)
})

test('TAP 原始摘要保留开头 CLI 用例，过滤跳过项，复核只列已经附带的行',()=>{
  const text='TAP version 13\nok 1 - CLI success\nok 2 - CLI fails # SKIP\n'+' '.repeat(6000)+'\n# tests 2\n# skipped 1\n'
  const tap=tapSummary(text)
  assert.deepEqual(tap.cases,['CLI success'])
  assert.equal(tap.skipped,1)
  const a=check(legacy,'v',text.slice(-4000))
  a.activities[0].tap=tap
  assert.deepEqual(verificationSummary([a],'v','CLI').observations,['CLI 成功有用例记录','CLI 失败未单独核实'])
  const ranges=reviewRanges({diff:'+++ b/src/x.mjs\n@@ -1,3 +4,6 @@\n'+'+foo\n'.repeat(800)})
  assert.match(ranges,/src\/x.mjs",4,9/)
})

test('允许列表锁定模型，预测包含复核，已有历史才按并发开销放弃短任务',()=>{
  const previous=process.env.FUGUE_ALLOWED_MODELS
  try{
    process.env.FUGUE_ALLOWED_MODELS='a,b'
    assert(modelAllowed('a'))
    assert(!modelAllowed(''))
    assert(!modelAllowed('astra'))
  }finally{if(previous==null)delete process.env.FUGUE_ALLOWED_MODELS
    else process.env.FUGUE_ALLOWED_MODELS=previous}
  const step={model:'m',agent:'codex',routing:{domain:'code',level:'medium'}}
  const r={agent:'codex',quota:{remaining:12,at:Date.now()},reserve:5}
  const budget=remainingBudget({index:0,steps:[step,{...step,integrated:true},{...step,review:true}]},[r])
  assert.equal(budget.pendingReviews,1)
  assert.equal(budget.calls,2)
  assert.equal(budget.priced,0)
  assert(budget.low)
  r.quota.remaining=75
  assert(canShareWave([step],step,[r],10000))
  r.stats={'["codex","m","code"]':{ms:24000,count:4,wins:4}}
  assert(!canShareWave([step],step,[r],10000))
  assert(canShareWave([step],step,[r],2000))
})

test('无操作重派尊重授权、暂停、预算、现有改动和用户重试设置',t=>{
  const root=fixture(t)
  const step={goal:'g',modern:true,maxRetries:1,last:pending,node:{title:'实现功能',meta:{}}}
  const run={index:0,id:'test',folder:true,auto:true,steps:[step],record:path.join(root,'.agent-runs','runs','test','run.json')}
  setupFolder(root,run)
  const turn={index:0,outcome:'ok',tree:workspaceTree(run),unchanged:true,files:[],exitCode:0}
  run.snapshots=[turn]
  assert.equal(correction(run,step,turn).recovery,'idle')
  for(const flag of ['stopRequested','pauseAfter','approval','fullAccess','direct','interactive','readOnlyRun'])
    assert.equal(correction({...run,[flag]:true},step,turn)?.recovery,undefined)
  for(const patch of [{maxRetries:0},{last:'需要授权\n'+pending},{goalTitle:'不要自动重试'},{readOnly:true}])
    assert.equal(correction(run,{...step,...patch},turn)?.recovery,undefined)
  for(const patch of [{permissionDenied:true},{activities:[{}]},{files:['x']},{unchanged:false},{exitCode:2}])
    assert.equal(correction(run,step,{...turn,...patch})?.recovery,undefined)
  fs.writeFileSync(path.join(run.cwd,'core.mjs'),'user change')
  assert.match(correction(run,step,turn).stop,/变化/)
})

test('只从该轮隔离快照恢复遗失源码，拒绝覆盖后来写入的文件',t=>{
  const root=fixture(t)
  const run={id:'test',folder:true,record:path.join(root,'.agent-runs','runs','test','run.json')}
  setupFolder(root,run)
  const file=path.join(run.cwd,'core.mjs')
  fs.writeFileSync(file,'verified earlier work')
  const beforeTree=workspaceTree(run)
  fs.unlinkSync(file)
  const turn={beforeTree,deleted:['core.mjs'],tree:treeChanges(run,beforeTree).after}
  fs.writeFileSync(file,'user change')
  assert.throws(()=>restoreMissingSource(run,turn,'core.mjs'))
  assert.equal(fs.readFileSync(file,'utf8'),'user change')
  fs.unlinkSync(file)
  assert.throws(()=>restoreMissingSource(run,turn,'../core.mjs'))
  restoreMissingSource(run,turn,'core.mjs')
  assert.equal(fs.readFileSync(file,'utf8'),'verified earlier work')
  assert.equal(fs.readFileSync(path.join(root,'core.mjs'),'utf8'),'original')
})

for(const mode of ['idle','twice','missing','disabled','blocked','dependency'])test('隔离编排中断恢复 '+mode,{timeout:30000},async t=>{
  const root=fixture(t)
  const script=path.join(root,'.agent-runs','fixture.cjs')
  fs.writeFileSync(script,[
    "const fs=require('node:fs'),mode="+JSON.stringify(mode),
    "const emit=item=>console.log(JSON.stringify({type:'item.completed',item}))",
    "const msg=text=>emit({type:'agent_message',text})",
    "const counter=__filename+'.count',count=fs.existsSync(counter)?Number(fs.readFileSync(counter)):0",
    "fs.writeFileSync(counter,String(count+1))",
    "if(count===0||mode==='twice'){",
    " if(mode==='missing'||mode==='dependency'){",
    "   if(mode==='missing')fs.unlinkSync('core.mjs')",
    "   emit({type:'command_execution',command:'node --test',exit_code:1,aggregated_output:'ERR_MODULE_NOT_FOUND '+(mode==='missing'?'core.mjs':'absent.mjs'),id:'check'})",
    " }",
    " msg(mode==='blocked'?'HANDOFF {\"status\":\"blocked\"}':"+JSON.stringify(pending)+")",
    "}else{",
    " if(count===1&&fs.readFileSync('core.mjs','utf8')!=='original')throw Error('missing original')",
    " fs.writeFileSync(count===1?'core.mjs':'service.mjs','done')",
    " if(mode==='missing')emit({type:'command_execution',command:'node --test',exit_code:0,aggregated_output:'# tests 2',id:'check'})",
    " msg('已完成')",
    "}"
  ].join('\n'))
  const e=new Engine(root,()=>{},{codex:{command:process.execPath,protocol:'codex',transport:'exec',args:[script],models:['mini']}})
  e.folder=true
  const title='实现 core.mjs 并接入 service.mjs'
  const spec=await workflow(e,{op:'goal',assignment:'@codex',title,smart:false,retry:mode!=='disabled',
    steps:['实现 core.mjs','接入 service.mjs'].map(title=>({title,assignment:'@codex'})),
    revision:readPlan(root).revision,parallel:false,acceptance:['完成两步']})
  const run=e.start(null,spec.revision,{auto:true,selection:[spec.line]})
  const end=Date.now()+24000
  while(['running','starting'].includes(run.status)&&Date.now()<end)await new Promise(r=>setTimeout(r,35))
  const success=['idle','missing'].includes(mode)
  assert.equal(run.status,success?'review_ready':'blocked',run.error||run.status)
  assert.deepEqual(run.snapshots.map(t=>t.index),success?[0,0,1]:mode==='twice'?[0,0]:[0])
  if(success){
    assert.equal(runReport(run).adjustments.length,1)
    assert.equal(fs.readFileSync(path.join(run.cwd,'service.mjs'),'utf8'),'done')
    if(mode==='missing'){
      assert.deepEqual(run.snapshots[0].deleted,['core.mjs'])
      assert.equal(run.history.filter(row=>row.kind==='restore').length,1)
    }
  }else assert.equal(run.index,0)
  assert.equal(fs.readFileSync(path.join(root,'core.mjs'),'utf8'),'original')
})
