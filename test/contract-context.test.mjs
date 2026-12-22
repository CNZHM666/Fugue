import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {readContract,contractSnapshot,boundaryFocus,reviewNavigation,testSources} from '../lib/contract-context.mjs'
import {dispatchPrompt,captureHandoff} from '../lib/handoff.mjs'
import {correction,waveCheckPassed} from '../lib/adaptive.mjs'
import {workspaceTree} from '../lib/git.mjs'

function setup(t){
  const cwd=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-contract-')))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3}))
  const user='先读 contract.md。完成 Node.js 提供的条目校验函数，最后执行 node --test tests/a.test.mjs tests/b.test.mjs'
  const file=path.join(cwd,'contract.md')
  const content='函数接受数组，数组中只允许普通对象。保留原有字段。\n'
  fs.writeFileSync(file,content)
  const step={modern:true,goal:'g',originalRequest:user,testPass:true,
    node:{title:'补充测试并运行 node --test tests/a.test.mjs tests/b.test.mjs',meta:{uid:'b',needs:'a'}},
    prompt:user,context:{prompt:user,rows:[]}}
  const run={cwd,index:1,steps:[{},step],snapshots:[]}
  return {run,step,content,file,user}
}

test('只为隔离并行任务中明确授权的未完成内存检查安排一次只读补验',t=>{
  const {run,step}=setup(t),root=run.cwd
  Object.assign(run,{id:'wave',record:path.join(root,'runs','wave','run.json'),status:'running',
    auto:true,folder:true,index:0,resumeWaveFrom:0,cwd:path.join(root,'worktrees','wave'),steps:[step]})
  fs.mkdirSync(run.cwd,{recursive:true})
  fs.mkdirSync(path.join(path.dirname(run.record),'objects'),{recursive:true})
  fs.writeFileSync(path.join(run.cwd,'api.mjs'),'export const x=1')
  const task='重跑修正预期后的内存断言'
  Object.assign(step,{maxRetries:1,routing:{mode:'balanced'},originalRequest:'实现接口，用 Node 22 内存断言自检',
    last:'HANDOFF '+JSON.stringify({status:'incomplete',readyForReview:false,outputs:['api.mjs'],
      remaining:[{id:'W1',required:true,needs:[],action:task}]})})
  const turn={kind:'并行',index:0,outcome:'ok',exitCode:0,tree:workspaceTree(run),
    files:['api.mjs'],reply:step.last,activities:[{kind:'命令',label:'node -e code',status:'failed'}]}
  run.snapshots=[turn]
  assert.ok(correction(run,step,turn)?.waveCheck)
  for(const [o,k,v] of [[step,'maxRetries',0],[step,'originalRequest','实现接口'],[step,'session','old'],
    [run,'pauseAfter',true],[run,'adjustments',[{waveCheck:true}]],[turn,'permissionDenied',true],
    [turn,'tree','stale'],[turn,'files',['foreign.mjs']],[step.routing,'manual',true]]){
    const prev=o[k]
    o[k]=v
    assert.ok(!correction(run,step,turn)?.waveCheck,k)
    o[k]=prev
  }
})

test('并行补验须有独立命令及完整交接，改动、失败、回显或口头声明不能通过',()=>{
  const reply='HANDOFF {"status":"complete","readyForReview":true,"remaining":[]}'
  const command={kind:'命令',label:'"C:\\Tools\\pwsh.exe" -Command \'node --input-type=module -e "check()"\'',status:'done'}
  const turn={unchanged:true,activities:[command]}
  assert.ok(waveCheckPassed(turn,reply))
  assert.ok(!waveCheckPassed(turn,'完成'))
  for(const changes of [{unchanged:false},{permissionDenied:true},{activities:[]},
    {activities:[command,{...command,status:'failed'}]},{activities:[{...command,label:'echo node -e "check()"'}]}])
    assert.ok(!waveCheckPassed({...turn,...changes},reply))
})

test('仅显式指定的当前规范供同一任务使用，受限和不明确的输入不预读',t=>{
  const {run,step,content,user,file}=setup(t)
  assert.deepEqual(readContract(run,step),{file:'contract.md',content})
  for(const text of ['查看本地文件','读取 ../contract.md','不要读 contract.md','read contract.md.bak',
    '读 contract.md，读取 SPEC.md','读取密钥.md','不要读取其他文件，先读 contract.md']){
    assert.equal(readContract(run,{...step,originalRequest:text}),undefined,text)
  }
  for(const k of ['session','readOnly'])assert.equal(readContract(run,{...step,[k]:true}),undefined)
  assert.equal(readContract({...run,direct:true},step),undefined)
  assert.equal(contractSnapshot(readContract(run,step),user+content,500),'')
  assert.equal(contractSnapshot(readContract(run,step),user,30),'')
  fs.writeFileSync(file,'变更后的接口')
  assert.equal(readContract(run,step).content,'变更后的接口')
  fs.writeFileSync(file,'x'.repeat(10000))
  assert.equal(readContract(run,step),undefined)
  fs.writeFileSync(file,'\0binary')
  assert.equal(readContract(run,step),undefined)
  fs.linkSync(file,path.join(run.cwd,'other.md'))
  fs.writeFileSync(file,content)
  assert.equal(readContract(run,step),undefined)
})

test('单步计划省略文档名时沿用目标的明确指示，独立分工不继承无关文件',t=>{
  const {run,step,user}=setup(t)
  delete step.testPass
  step.node.title='实现清洗并补齐自动测试'
  step.goalTitle=user
  delete step.originalRequest
  const review={goal:step.goal,review:true}
  run.steps=[step,review]
  run.index=0
  const built=dispatchPrompt(run,step,[])
  assert.equal(built.metrics.contractFile,'contract.md')
  assert.match(built.prompt,/补断言/)
  run.steps.splice(1,0,{goal:step.goal})
  assert.equal(readContract(run,step),undefined)
})

test('按公开函数输入类型提示推演反例，复核定位独立于用例名和通过记录',t=>{
  const {run,step}=setup(t)
  const spec=readContract(run,step)
  assert.match(boundaryFocus(step,spec),/原型.*可迭代性.*嵌套.*断言/)
  assert.match(boundaryFocus({...step,review:true},spec,{}),/反例.*ISSUE/)
  assert.equal(boundaryFocus(step,{content:'仅接受 JSON 文本，解析数组'}),'')
  assert.equal(boundaryFocus(step,{content:'当前任务不涉及清洗。'}),'')
  assert.equal(boundaryFocus({...step,originalRequest:'读取 Python 规范',node:{title:'测试'}},spec),'')
  assert.equal(reviewNavigation({mode:'full'}),'')
  assert.match(reviewNavigation({mode:'indexed'}),/索引行号/)
})

test('边界提示以分工和明确的特殊类型契约为准，集成步骤不重复清洗策略',t=>{
  const {step}=setup(t)
  const spec={content:'函数接收普通记录数组，需要稳定排序'}
  const build={...step,testPass:false,node:{title:'实现核心清洗'}}
  const integration={...build,node:{title:'接入 HTTP 和 CLI'}}
  const focus=boundaryFocus(build,spec)
  assert.match(focus,/普通记录.*避免逐项抛异常/)
  assert.doesNotMatch(focus,/弱引用|内置平台|特殊对象/)
  assert.doesNotMatch(boundaryFocus(integration,spec),/逐项抛异常|同值输入/)
  assert.match(boundaryFocus(integration,{content:spec.content+'，拒绝修改原型的容器'}),/特殊对象/)
  assert.match(boundaryFocus({...integration,review:true},spec,true),/普通记录.*独立验证/)
})

test('单一实现步骤内联用户指定套件的小文件，多个命令和否定指令不推测范围',t=>{
  const {run,step}=setup(t)
  run.steps=[step]
  run.index=0
  delete step.testPass
  fs.mkdirSync(path.join(run.cwd,'tests'))
  fs.writeFileSync(path.join(run.cwd,'tests/a.test.mjs'),"test('legacy',()=>{})")
  const read=request=>{
    step.originalRequest='读取 contract.md，'+request
    return dispatchPrompt(run,step,[]).metrics.testFileSnapshots??[]
  }
  assert.deepEqual(read('执行 node --test tests/a.test.mjs'),['tests/a.test.mjs'])
  assert.deepEqual(read('禁止执行 node --test tests/a.test.mjs'),[])
  assert.deepEqual(read('node --test tests/a.test.mjs，node --test tests/b.test.mjs'),[])
})

test('测试交接内联指定的小用例，保留用户要求和风险，较大或未知路径按需读',t=>{
  const {run,step,user}=setup(t)
  fs.mkdirSync(path.join(run.cwd,'tests'))
  fs.writeFileSync(path.join(run.cwd,'tests/a.test.mjs'),"test('legacy',()=>{})")
  fs.writeFileSync(path.join(run.cwd,'tests/b.test.mjs'),'')
  fs.writeFileSync(path.join(run.cwd,'tests/c.test.mjs'),'x'.repeat(1100))
  assert.deepEqual(testSources(run,step,['../a.test.mjs','tests/c.test.mjs','contract.md'],user,500),[])
  const source=run.steps[0]={goal:'g',node:{title:'校验实现',meta:{uid:'a'}},last:'HANDOFF '+JSON.stringify({
    status:'complete',outputs:['api.mjs'],contracts:['check(items)'],remaining:['原型未验证']})}
  const turn={index:0,outcome:'ok',tree:'v',files:['api.mjs']}
  turn.handoff=captureHandoff(source,turn)
  run.snapshots.push(turn)
  const {prompt,metrics}=dispatchPrompt(run,step,[{source}])
  assert.ok(metrics.focusedTest)
  assert.deepEqual(metrics.testFileSnapshots,['tests/a.test.mjs','tests/b.test.mjs'])
  assert.equal(metrics.contractFile,'contract.md')
  for(const token of [user,'原型未验证',"test('legacy'",'普通对象'])
    assert.ok(prompt.includes(token),token)
  assert.equal(prompt.split('保留原有字段').length,2)
  assert.ok(!prompt.includes('c.test.mjs'))
})
