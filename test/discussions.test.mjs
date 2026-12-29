import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {discussionService,planningContext,progress} from '../lib/discussions.mjs'


function fixture(t,suggest,services={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-ask-test-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const db=new Map()
  const service=discussionService({load:key=>structuredClone(db.get(key)),save:(key,data)=>db.set(key,data),suggest,...services})
  const planner='@codex:test'
  const settings={planner}
  const scheduler={settings:()=>settings,ids:()=>['codex'],refresh:async()=>{},planner:()=>planner,
    resources:()=>[{agent:'codex',protocol:'codex',models:['test'],available:true}]}
  const create=name=>{
    const root=path.join(dir,name)
    fs.mkdirSync(root)
    fs.writeFileSync(path.join(root,'PLAN.md'),'# 任务\n- 首页 <!-- goal:1 kind:group uid:a -->\n  - 优化布局\n')
    const engine={root,scheduler,runs:new Map()}
    return {engine,call:b=>service(engine,{op:'ask',text:'如何布局？',planner,...b}),read:()=>db.get(root)}
  }
  return {create,scheduler,settings}
}

test('项目主 Agent 默认按本轮意图开工，附件及项目内引用可随任务进入隔离区',async t=>{
  const text='直接修掉这个报错',files='screenshot',reference='上次验证发现窄屏遮挡'
  const jobs=[],starts=[]
  let action='execute_plan'
  const {create,settings}=fixture(t,async()=>JSON.stringify({action,request:text,reply:'修复窄屏遮挡。'}),{
    autoSource:()=>({local:false}),
    workflow:async(_,b)=>{
      if(b.op==='goal'){jobs.push(b);return {uid:'task'}}
      return {steps:['修复遮挡'],hints:[{token:'@codex:test'}],checks:['验证窄屏']}
    },
    start:(_,out,b)=>{starts.push(b);return {id:'run'}}
  })
  const send=(key,extra={})=>{
    const {engine,call}=create(key)
    engine.materials={load:id=>{assert.equal(id,files);return {images:['shot.png']}}}
    return call({op:'message',key,text,assignment:'@codex',...extra})
  }
  assert.equal((await send('plain')).automatic,true)
  const data={files,reference,referenceData:{body:reference,chats:[]}}
  const attached=await send('attached',data)
  assert.equal(attached.link.run,'run')
  assert.equal(jobs[1].files,files)
  assert.deepEqual(jobs[1].reference,data.referenceData)
  assert.ok(starts.every(b=>!b.fullAccess&&!b.direct))
  for(const [key,extra] of Object.entries({cross:{...data,referenceData:{body:reference,chats:['chat']}},
    read:{readOnly:true},readonly:{taskPermission:'readonly'},full:{taskPermission:'full'},
    high:{fullAccess:true},direct:{direct:true}})){
    const result=await send(key,extra)
    assert.ok(result.thread.plan.awaiting&&!result.autoVersion&&!result.automatic,key)
  }
  action='prepare_plan'
  assert.ok((await send('plan',{text:'先给我拆解一下步骤，先别动手'})).thread.plan.awaiting)
  action='reply'
  assert.equal((await send('question',{text:'为什么会这样？'})).thread.plan,undefined)
  action='execute_plan'
  settings.autoExecute=false
  const disabled=await send('disabled',data)
  assert.ok(disabled.thread.plan.awaiting&&!disabled.autoVersion&&!disabled.automatic)
  assert.equal(jobs.length,2)
  assert.equal(starts.length,2)
})


test('同一项目可复用历史、合并方案和撤回决策，跨项目不可引用',async t=>{
  const prompts=[]
  const {create}=fixture(t,async(_,p)=>{prompts.push(p);return '建议使用列表'})
  const a=create('a'),b=create('b')
  const {thread}=await a.call({reference:'已有交付版本一'})
  const id=thread.id
  const {decision}=await a.call({op:'decision',id,index:0,text:'保留入口'})
  await a.call({id,text:'展开说说'})
  assert.match(prompts[1],/保留入口/)
  assert.match(prompts[1],/已有交付版本一/)
  await assert.rejects(b.call({id}),/不存在/)
  await b.call({})
  assert.doesNotMatch(prompts[2],/保留入口|交付版本一|建议使用列表/)
  const other=await a.call({text:'第二个方向'})
  const merged=await a.call({op:'merge',ids:[id,other.thread.id]})
  assert.match(planningContext(a.read(),merged.thread.id),/展开说说/)
  for(const key of [id,merged.thread.id])assert.match(planningContext(a.read(),key),/保留入口/)
  await a.call({op:'forget',decision:decision.id,version:decision.version})
  for(const key of [id,merged.thread.id])assert.doesNotMatch(planningContext(a.read(),key),/保留入口/)
})

test('总控交接只带入指定回答，引用早期轮次后继续讨论不改写原记录',async t=>{
  const prompts=[]
  const {create}=fixture(t,async(_,prompt)=>{prompts.push(prompt);return '项目回答'})
  const a=create('transfer')
  const {thread}=await a.call({op:'message',continuous:true,text:'接着讨论',
    transferItem:{capsule:{source:'overview',goal:'如何选择模型',excerpt:'按当前额度分配'}}})
  assert.match(prompts[0],/按当前额度分配/)
  const id=thread.id
  await a.call({id,text:'新的要求 X'})
  const fork=await a.call({id,through:1,text:'回到最初的方案'})
  assert.notEqual(fork.thread.id,id)
  assert.match(prompts[2],/按当前额度分配/)
  assert.doesNotMatch(prompts[2],/新的要求 X/)
  assert.match(planningContext(a.read(),id),/新的要求 X/)
  assert.doesNotMatch(planningContext(a.read(),id,1),/新的要求 X/)
  assert.match(planningContext(a.read(),fork.thread.id),/回到最初的方案/)
})

test('规划账号被阻止或切换时不调用模型，不落入直接执行',async t=>{
  const {create,scheduler}=fixture(t,()=>assert.fail('unexpected launch'))
  const a=create('quota')
  await assert.rejects(a.call({planner:'@other'}),/重新选择/)
  scheduler.planner=()=>{throw Error('额度不足')}
  await assert.rejects(a.call({}),/额度不足/)
  assert.equal(a.read(),undefined)
})

test('停止请求只影响当前项目匹配的讨论，取消后不保留半轮',async t=>{
  const started=Promise.withResolvers()
  const {create}=fixture(t,async(_engine,_prompt,_model,_id,_materials,ticket)=>{
    const call=Promise.withResolvers()
    ticket.abort=()=>call.resolve('已停止')
    started.resolve()
    return call.promise
  })
  const a=create('cancel')
  const result=a.call({key:'one'})
  await started.promise
  await a.call({op:'stop',key:'two'})
  await assert.rejects(a.call({}),/等待回复/)
  await a.call({op:'stop',key:'one'})
  await assert.rejects(result,/停止讨论/)
  assert.equal(a.read(),undefined)
})

test('进展汇总区分待办、验收和缺失证据',t=>{
  const a=fixture(t).create('progress')
  a.engine.runs.set('1',{title:'验证登录',status:'review_ready',verificationIssue:'缺少测试记录'})
  const summary=progress(a.engine)
  assert.equal(summary.pendingCount,1)
  assert.equal(summary.counts.review_ready,1)
  assert.match(summary.unverified[0],/缺少测试记录/)
})

test('讨论置顶、重命名与删除，删除后不能再通过 ID 访问',async t=>{
  const {call}=fixture(t,async()=>'建议').create('history')
  const {thread:{id}}=await call({})
  await call({op:'pin',id,pinned:true})
  await call({op:'rename',id,title:'布局'})
  const {threads}=await call({op:'list'})
  assert.equal(threads[0].pinned,true)
  assert.equal(threads[0].title,'布局')
  await call({op:'delete',id})
  assert.deepEqual((await call({op:'list'})).threads,[])
  await assert.rejects(call({op:'open',id}),/不存在/)
})
