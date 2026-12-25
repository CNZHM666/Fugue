import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {discussionService,planningContext,progress} from '../lib/discussions.mjs'
import {discussionIntent} from '../lib/intent.mjs'

function fixture(t,suggest){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-ask-test-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const db=new Map()
  const service=discussionService({load:key=>structuredClone(db.get(key)),save:(key,data)=>db.set(key,data),suggest})
  const planner='@codex:test'
  const scheduler={settings:()=>({planner}),refresh:async()=>{},planner:()=>planner,
    resources:()=>[{agent:'codex',protocol:'codex',models:['test'],available:true}]}
  const create=name=>{
    const root=path.join(dir,name)
    fs.mkdirSync(root)
    fs.writeFileSync(path.join(root,'PLAN.md'),'# 任务\n- 首页 <!-- goal:1 kind:group uid:a -->\n  - 优化布局\n')
    const engine={root,scheduler,runs:new Map()}
    return {engine,call:b=>service(engine,{op:'ask',text:'如何布局？',planner,...b}),read:()=>db.get(root)}
  }
  return {create,scheduler}
}

test('问题、明确执行、规划讨论与草稿调整分开处理',()=>{
  for(const text of ['分析一下这个项目','你觉得首页怎么样','这个项目使用什么框架？','解释一下这个函数','现在还剩多少额度？'])assert.equal(discussionIntent(text),'ask')
  for(const text of ['把按钮改成蓝色','直接执行：检查项目','@codex 修改标题','# 标题\n- [ ] 修改首页'])assert.equal(discussionIntent(text),'')
  for(const text of ['就按这个方案做','生成草稿','按照上面的建议实现'])assert.equal(discussionIntent(text,true),'draft')
  for(const text of ['先别生成草稿','为什么要去掉第三步','把第三步去掉有什么风险','调整一下可以吗？','先不要修改'])assert.equal(discussionIntent(text,true,true),'ask')
  for(const text of ['去掉第二步','把第二步交给 Claude','合并最后两步'])assert.equal(discussionIntent(text,true,true),'adjust')
})

test('同一项目可复用历史、合并方案和撤回决策，跨项目不可引用',async t=>{
  const prompts=[]
  const {create}=fixture(t,async(_,p)=>{prompts.push(p);return '建议使用列表'})
  const a=create('a'),b=create('b')
  const {thread}=await a.call({reference:'已有交付版本一'})
  const id=thread.id
  await a.call({op:'decision',id,index:0,text:'保留入口'})
  await a.call({id,text:'展开说说'})
  assert.match(prompts[1],/保留入口/)
  assert.match(prompts[1],/已有交付版本一/)
  await assert.rejects(b.call({id}),/不存在/)
  await b.call({})
  assert.doesNotMatch(prompts[2],/保留入口|交付版本一|建议使用列表/)
  const other=await a.call({text:'第二个方向'})
  const merged=await a.call({op:'merge',ids:[id,other.thread.id]})
  assert.match(planningContext(a.read(),merged.thread.id),/展开说说/)
  await a.call({op:'forget',decision:a.read().decisions[0].id})
  assert.equal(planningContext(a.read()),'')
})

test('总控交接只带入指定回答，引用早期轮次后继续讨论不改写原记录',async t=>{
  const prompts=[]
  const {create}=fixture(t,async(_,prompt)=>{prompts.push(prompt);return '项目回答'})
  const a=create('transfer')
  const {thread}=await a.call({op:'transfer',item:{question:'如何选择模型',answer:'按当前额度分配'}})
  assert.equal(prompts.length,0)
  const id=thread.id
  await a.call({id,text:'新的要求 X'})
  const fork=await a.call({id,through:1,text:'回到最初的方案'})
  assert.notEqual(fork.thread.id,id)
  assert.match(prompts[1],/按当前额度分配/)
  assert.doesNotMatch(prompts[1],/新的要求 X/)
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

test('讨论置顶、重命名与移除历史不影响任务引用',async t=>{
  const {call}=fixture(t,async()=>'建议').create('history')
  const {thread:{id}}=await call({})
  await call({op:'pin',id,pinned:true})
  await call({op:'rename',id,title:'布局'})
  const {threads}=await call({op:'list'})
  assert.equal(threads[0].pinned,true)
  assert.equal(threads[0].title,'布局')
  await call({op:'delete',id})
  assert.deepEqual((await call({op:'list'})).threads,[])
  assert.equal((await call({op:'open',id})).thread.turns[0].answer,'建议')
})
