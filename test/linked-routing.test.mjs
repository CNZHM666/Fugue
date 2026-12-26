import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {Engine} from '../lib/engine.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {goal} from '../lib/goals.mjs'
import {readPlan} from '../lib/outline.mjs'
import {meteredLaunch} from '../lib/quota-cost.mjs'
import {compareRoutes,rankModels,permitted,modelExcluded,updatePreferences} from '../lib/routing.mjs'
import {localDraft} from '../lib/local-draft.mjs'
import {PreviewSessions,withAuditPage} from '../lib/preview-sessions.mjs'
const preferences=updatePreferences({}, {exclusion:{key:'codex:Mini',exclude:true}},[])
const rows=['codex','other'].map(agent=>({agent,protocol:'codex',models:['mini','standard'],available:true,preferences}))
function project(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-routing-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# 计划\n')
  return root
}
function fixture(t){
  const root=project(t)
  const engine=new Engine(root,()=>{},{other:{command:process.execPath,protocol:'codex'}})
  engine.folder=true
  const settings={planner:'@other:standard~high',plannerOwner:'other',pool:['codex','other'],relay:{codex:true},preferences,
    accountPolicy:{codex:{default:'codex',auto:true}}}
  const scheduler=engine.scheduler=new Scheduler(engine,()=>settings,()=>{},()=>({}))
  scheduler.refresh=async()=>{}
  scheduler.resources=()=>structuredClone(rows)
  const plan=readPlan(root)
  const request={op:'outline-goal',assignment:'@other',smart:true,mode:'balanced',pool:settings.pool,planner:settings.planner,title:'分析界面交互和数据格式'}
  return {engine,settings,scheduler,root,plan,request}
}
test('同平台跨账号硬排除，手动可用，禁止高消耗规则仍优先',()=>{
  assert.deepEqual(preferences.excludedModels,['codex:mini'])
  assert(modelExcluded({preferences},'codex','MINI'))
  assert(modelExcluded({preferences},'codex',''))
  assert(!modelExcluded({preferences},'claude','mini'))
  for(const role of [{},{planning:true},{review:true},{readOnly:true},{escalate:true}]){
    const item={title:'代码检查',...role}
    assert(rankModels(item,rows).every(r=>r.model==='standard'))
    const {exclusions,ranked}=compareRoutes(item,rows,{preferences},'balanced')
    assert.equal(exclusions.get('@other:mini'),'已排除自动选择')
    assert(ranked.length&&ranked.every(r=>r.model==='standard'))
  }
  const row={model:'mini',protocol:'codex',cost:'高'}
  assert(permitted(row,{preferences},'balanced','high',true))
  assert(!permitted(row,{preferences,expensive:'never'},'balanced','high',true))
  assert.deepEqual(updatePreferences(preferences,{reset:true},[]).excludedModels,['codex:mini'])
  assert.deepEqual(updatePreferences(preferences,{exclusion:{key:'codex:mini',exclude:false}},[]).excludedModels,[])
  assert.throws(()=>updatePreferences(preferences,{exclusion:{key:'bad',exclude:true}},[]))
})
test('角色偏好不会覆盖硬排除，规划可以独立调整',()=>{
  const extra=updatePreferences(preferences,{modelStrength:{key:'codex:mini',prefer:['plan','ui']}},[])
  assert.deepEqual(extra.modelStrengths['codex:mini'].prefer,['plan','ui'])
  assert.deepEqual(rankModels({title:'选择分工',planning:true},[{...rows[0],models:['mini'],modelStrengths:extra.modelStrengths}]),[])
  assert.deepEqual(rankModels({title:'测试'},[{...rows[0],models:[]}]),[])
})
test('自动规划提示、两步执行和独立复核均继承账号，忽略其他账号和被排除的建议',async t=>{
  const {root,engine,settings,plan,request}=fixture(t)
  const draft=await goal(engine,plan,{items:[]},request,async(_,prompt,model)=>{
    assert.equal(model,settings.planner)
    assert.doesNotMatch(prompt,/@codex:|@other:mini/)
    return JSON.stringify({steps:['查看布局','分析交互'],hints:[{token:'@codex:standard'},{token:'@other:mini'}],acceptance:'说明结果'})
  })
  assert.deepEqual(draft.hints.map(x=>x.token),['@other:standard','@other:standard'])
  await goal(engine,plan,{items:[]},{...request,op:'goal',title:'完善界面交互',readOnly:false,reviewRequired:true,
    steps:draft.steps.map((title,i)=>({title,hint:draft.hints[i],dynamic:true,assignment:draft.hints[i].token})),acceptance:draft.acceptance})
  const saved=readPlan(root)
  const tasks=saved.nodes.filter(n=>n.kind==='task')
  assert.equal(tasks.length,3)
  for(const n of tasks){
    assert.equal(n.meta.pool,'other')
    assert.equal(n.meta.assigned,'@other:standard')
  }
  const steps=engine.prepareSteps(saved,tasks,false)
  assert(steps.every(s=>s.agent==='other'&&s.model==='standard'))
})
test('切换首个执行账号后自动步骤跟随，单步手动指定仍有效，越权候选被拒',async t=>{
  const {engine,plan,request}=fixture(t)
  const spec={...request,op:'goal',title:'补充文档和页面',executionAccount:'codex',acceptance:'交付结果',steps:[
    {title:'编写文档',assignment:'@other:mini'},
    {title:'核对样式',dynamic:true,assignment:'@codex:standard',hint:{token:'@codex:standard',level:'medium'}}
  ]}
  await assert.rejects(goal(engine,plan,{items:[]},{...spec,executionAccount:'claude'}),/授权池/)
  await goal(engine,plan,{items:[]},spec)
  const tasks=readPlan(engine.root).nodes.filter(n=>n.kind==='task')
  assert.equal(tasks[0].meta.planned,'manual')
  assert.equal(tasks[0].meta.agent,'@other:mini')
  assert.equal(tasks[1].meta.pool,'codex')
})
test('已排除规划器与旧草稿拒绝调用，限额接力也只选择允许的型号',async t=>{
  const {scheduler,settings,engine,plan,request}=fixture(t)
  settings.relayScope='provider'
  settings.planner='@other:mini'
  assert.throws(()=>scheduler.planner('other','balanced',['other']),/排除/)
  await assert.rejects(goal(engine,plan,{items:[]},{...request,planner:settings.planner},()=>assert.fail()),/排除/)
  assert.throws(()=>meteredLaunch(scheduler,{},{agent:'other',commands:engine.commands,model:'mini'},()=>{}),/排除/)
  const step={agent:'other',model:'mini',node:{title:'开发',meta:{}},routing:{owner:'other',pool:['other'],relay:['codex'],mode:'balanced',domain:'ui',level:'medium',confirmed:'@other:mini'}}
  assert.throws(()=>scheduler.select(step),/不可用/)
  scheduler.select(step,'',['other'],false,{failover:true})
  assert.equal(step.agent,'codex')
  assert.equal(step.model,'standard')
  settings.preferences={excludedModels:['codex:mini','codex:standard']}
  assert.throws(()=>scheduler.select(step,'',['other'],false,{failover:true}),/排除/)
})
test('简单单页只走一次模型，复杂工程、显式规划、只读和附件保留规划',()=>{
  const title='帮我完成一个待办的html要求界面美观符合主流设计'
  assert.equal(localDraft({title}).steps.length,1)
  for(const b of [{title,files:'a'},{title,readOnly:true},{title,modeKind:'plan'},{title:'先规划再做一个 HTML 页面'},{title:'做一个 HTML 页面然后打包 EXE'},{title:'实现 HTML 登录和数据库接口'}])
    assert.equal(localDraft(b),undefined)
})
test('不同页面标签独立，验收临时服务只持有本地页面，关闭后释放',async t=>{
  const root=project(t)
  for(const entry of ['first.html','second.html'])fs.writeFileSync(path.join(root,entry),entry)
  const manager=new PreviewSessions()
  t.after(()=>manager.close())
  const open=entry=>manager.open(root,null,{entry,slot:entry},'http://127.0.0.1:7777')
  const first=await open('first.html'),second=await open('second.html')
  assert.notEqual(first.id,second.id)
  assert.equal((await open('first.html')).id,first.id)
  assert.equal(await (await fetch(second.url)).text(),'second.html')
  manager.stopTask(root,null)
  assert.equal(manager.sessions.size,0)
  let address
  await withAuditPage(root,['first.html'],async url=>{
    address=url
    const response=await fetch(url)
    assert.match(response.headers.get('content-security-policy'),/connect-src 'self'/)
  })
  await assert.rejects(fetch(address))
  await withAuditPage(root,['first.html'],(url,bytes)=>{
    assert.match(url,/^file:\/\/\/fugue-[a-f0-9-]+\/first\.html$/)
    assert.equal(bytes.toString(),'first.html')
  },'file')
  assert.ok((await withAuditPage(root,['../first.html'],assert.fail,'file')).manual)
  for(const code of ['<script type="module" src="/src/main.tsx"></script>',"<script>fetch('/api/tasks')</script>",'<img src="https://example.org/logo.png">']){
    fs.writeFileSync(path.join(root,'first.html'),code)
    assert.ok((await withAuditPage(root,['first.html'],()=>assert.fail())).manual)
  }
})
