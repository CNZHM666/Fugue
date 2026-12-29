import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {discussionService} from '../lib/discussions.mjs'
import {agentTurn,decodeAnswer,mayAutoStart} from '../lib/agent-dialog.mjs'


test('持续讨论中的明确执行请求只授权当前安排一次',async t=>{
  const {invoke,cfg,queue,jobs}=chat(t)
  cfg.autoExecute=true
  const data={op:'message',planner:cfg.planner,key:'turn',text:'麻烦你帮我完成一个待办页面'}
  queue.push({action:'reply'},{action:'execute_plan',request:data.text})
  await invoke({...data,text:'讨论下布局'})
  const result=await invoke(data)
  assert.ok(result.autoVersion)
  assert.equal(jobs.length,0)
  const commit={...data,id:result.thread.id,version:result.autoVersion,autoVersion:result.autoVersion}
  const started=await invoke(commit)
  assert.equal(started.thread.turns.length,2)
  assert.equal(jobs.length,1)
  await assert.rejects(invoke(commit))
  assert.equal(jobs.length,1)
})

test('关闭自动运行使先前自动授权失效',async t=>{
  const {invoke,cfg,queue,jobs}=chat(t)
  cfg.autoExecute=true
  const data={op:'message',planner:cfg.planner,key:'turn',text:'帮我实现待办页面'}
  queue.push({action:'execute_plan',request:data.text,allowDelegation:false})
  const result=await invoke(data)
  assert.ok(result.autoVersion)
  cfg.autoExecute=false
  await assert.rejects(invoke({...data,id:result.thread.id,version:result.autoVersion,autoVersion:result.autoVersion}),/自动运行/)
  assert.equal(jobs.length,0)
})

test('额度不足或选择源码时切换到完全访问，自动启动停在方案卡',async t=>{
  const {invoke,cfg,queue,resource,jobs}=chat(t)
  const data={op:'message',planner:cfg.planner,key:'budget',text:'修登录页暗色模式'}
  queue.push({action:'execute_plan',request:data.text},{action:'execute_plan',request:data.text})
  resource.quota={remaining:4,at:Date.now()}
  const low=await invoke(data)
  assert.ok(low.thread.plan.budget.low&&!low.autoVersion)
  assert.match(low.thread.turns.at(-1).answer,/额度偏低/)
  await invoke({...data,key:'cancel',version:low.thread.plan.version,text:'取消'})
  resource.quota.remaining=80
  const {autoVersion}=await invoke(data)
  assert.ok(autoVersion)
  await assert.rejects(invoke({...data,version:autoVersion,autoVersion,fullAccess:true}),/自动运行/)
  assert.equal(jobs.length,0)
})

test('跨讨论引用、交接、受限权限及伪造确认不产生自动授权',()=>{
  const request='帮我实现首页'
  for(const data of [{reference:'执行',referenceData:{body:'执行',chats:['other']}},{referenceData:{body:'交接'}},
    {version:'prior'},{source:{}},{through:1},{taskPermission:'readonly'},{taskPermission:'full'}]){
    assert.equal(mayAutoStart(request,{action:'execute_plan',request},data),false)
  }
  assert.equal(mayAutoStart('先看看',{action:'execute_plan',request},{}),false)
  assert.equal(decodeAnswer('{"action":"confirm","reply":"ok"}',[],[]).action,'reply')
  assert.equal(decodeAnswer('[说明](./README.md)',[],[]).action,'reply')
})

test('工具中途丢失会话后补齐本轮与已有查询，重复查询终止',async()=>{
  const calls=[]
  const result=await agentTurn({session:'abc',prompt:resume=>resume?'delta':'full',parse:action=>({action}),
    request:async(text,id)=>{
      calls.push([text,id])
      if(calls.length===2)throw Error('session expired')
      return {session:'abc',message:'list_tasks'}
    },lookup:()=>['task1']})
  assert.equal(result.decision.invalid,true)
  assert.equal(calls.length,3)
  assert.match(calls[2][0],/^full[\s\S]*task1/)
  assert.equal(calls[2][1],undefined)
})

test('混合查询按需返回任务、额度和调度建议，不重复发送整段历史',async t=>{
  const {send,queue,requests,jobs}=chat(t)
  queue.push({action:'list_tasks'},{action:'get_model_quota'},{action:'recommend_dispatch'},{action:'reply',reply:'先检查额度'})
  const thread=await send('先看项目任务和额度，再建议分工，不要开工')
  assert.equal(thread.turns.at(-1).answer,'先检查额度')
  assert.equal(requests.length,4)
  for(const call of requests.slice(1)){
    assert.equal(call.resume,'abc')
    assert.doesNotMatch(call.prompt,/用户本轮问题/)
  }
  assert.match(requests[2].prompt,/quotas/)
  assert.match(requests[3].prompt,/勿重复查询/)
  assert.equal(jobs.length,0)
})

test('模型整理的定时任务仅在确认后创建',async t=>{
  const {send,queue,schedules}=chat(t)
  queue.push({action:'prepare_schedule',schedule:'工作日 08:30 检查进度'})
  const thread=await send('帮我安排周一到周五早上八点半巡检进度')
  assert.equal(thread.plan.schedule.minute,30)
  assert.equal(schedules.length,0)
  await send('确认创建')
  assert.equal(schedules.length,1)
})

test('项目续聊可复用有效额度，真正提交前仍强制刷新',async t=>{
  const {engine,send,queue}=chat(t)
  const calls=[]
  engine.scheduler.refresh=async(id,force,single,options)=>{calls.push([force,options?.draft])}
  queue.push({action:'prepare_plan'},{action:'update_plan'})
  await send('制作待办页面')
  calls.length=0
  await send('调整布局')
  assert.deepEqual(calls,[[false,true],[false,true]])
  await send('确认执行')
  assert.deepEqual(calls.at(-1),[true,false])
})

function chat(t,autoSource,legacy=[]){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-plan-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# 任务\n')
  const cfg={planner:'@codex:mini',plannerOwner:'codex',mode:'balanced'}
  const resource={agent:'codex',protocol:'codex',models:['mini','big'],available:true}
  const engine={root,runs:new Map(),scheduler:{settings:()=>cfg,refresh:async()=>{},planner:()=>cfg.planner,
    ids:()=>['codex'],resources:()=>[resource]}}
  let db={threads:[],decisions:legacy},thread
  const jobs=[],requests=[],queue=[],schedules=[],launches=[]
  const service=discussionService({autoSource,schedule:(_,spec)=>{schedules.push(spec);return {id:'routine',...spec}},load:()=>structuredClone(db),save:(_,data)=>db=structuredClone(data),
    suggest:async(_,prompt,model,key,files,ticket)=>{
      requests.push({prompt,resume:ticket.resume})
      const action=queue.shift()
      if(action instanceof Error)throw action
      ticket.sample={session:'abc'}
      return JSON.stringify({reply:'答复',...action})
    },
    workflow:async(_,b)=>{
      if(b.op==='goal'){jobs.push(b);return {uid:String(jobs.length)}}
      return {steps:['优化布局'],hints:[{token:'@codex:mini'}],acceptance:'检查窄屏'}
    },start:async(_,out,b)=>{launches.push(b);return {id:'started'}}})
  async function send(text,extra={}){
    const result=await service(engine,{op:'message',planner:cfg.planner,id:thread?.id,version:thread?.plan?.version,text,...extra})
    thread=result.thread
    return thread
  }
  return {engine,send,jobs,queue,requests,cfg,resource,schedules,launches,invoke:data=>service(engine,{...data,continuous:true})}
}

test('仅接受最新分工，保留多次任务链接，追问后不把简单肯定当作执行授权',async t=>{
  const {send,queue,jobs,resource}=chat(t)
  queue.push({action:'prepare_plan'},{action:'update_plan',onlyModels:true,models:[{step:1,token:'@codex:big'}]})
  const {plan}=await send('优化布局')
  const revised=await send('第一步改用 big')
  assert.equal(revised.plan.steps[0].assignment,'@codex:big')
  await assert.rejects(send('确认',{version:plan.version}),/已更新/)
  queue.push({action:'explain_plan'},{action:'reply'})
  await send('为什么这样安排？')
  await send('好')
  assert.equal(jobs.length,0)
  resource.available=false
  await assert.rejects(send('确认执行'),/不可用/)
  resource.available=true
  await send('确认，开始执行')
  assert.equal(jobs[0].steps[0].assignment,'@codex:big')
  await assert.rejects(send('确认',{version:revised.plan.version}),/已更新/)
  await send('继续改进',{prepare:true})
  queue.push({action:'reply'})
  await send('好')
  assert.equal(jobs.length,1)
  assert.equal((await send('确认执行')).links.length,2)
  assert.equal(jobs.length,2)
})

test('调整失败不会沿用旧安排，取消后禁止模型自行确认',async t=>{
  const {send,queue,jobs}=chat(t)
  await send('调整布局',{prepare:true})
  queue.push({action:'update_plan',onlyModels:true,models:[{step:1,token:'@codex:other'}]})
  assert.equal((await send('改给 other')).plan.blocked,true)
  await assert.rejects(send('确认执行'),/调整未完成/)
  await send('取消')
  queue.push({action:'confirm'})
  assert.equal((await send('先分析')).plan,undefined)
  assert.equal(jobs.length,0)
})

test('项目工具只查询当前项目，原生会话失效自动恢复，切换模型只延续摘要和可见记录',async t=>{
  const {engine,queue,send,requests,cfg}=chat(t)
  engine.runs.set('a',{id:'a'.repeat(36),title:'首页',status:'completed',steps:[{last:'窄屏通过'}],layoutAudit:{results:[{width:390,screenshotFile:'b'.repeat(36)+'.png'}]}})
  engine.runs.set('b',{title:'隐藏任务',archived:true})
  queue.push({action:'list_tasks'},{action:'get_task_result',index:1},{action:'reply',summary:'保留窄屏布局'})
  await send('上次验收结果是什么？')
  assert.match(requests[2].prompt,/窄屏通过/)
  assert.match(requests[2].prompt,/fugue-shot\/a{36}\/b{36}\.png/)
  assert.doesNotMatch(requests[2].prompt,/隐藏任务/)
  assert.equal(requests[1].resume,'abc')
  queue.push(Error('session expired'),{action:'reply'})
  await send('详细说说')
  assert.equal(requests[3].resume,'abc')
  assert.equal(requests[4].resume,undefined)
  cfg.planner='@codex:big'
  queue.push({action:'recommend_dispatch'},{action:'reply'})
  await send('如何安排模型？')
  assert.equal(requests[5].resume,undefined)
  assert.match(requests[5].prompt,/保留窄屏布局/)
  assert.match(requests[6].prompt,/工具结果/)
})

test('交接格式化选段不会附带同一回答的其他内容或后续消息',async t=>{
  const {queue,send}=chat(t)
  queue.push({action:'reply',reply:'**选中内容**，用于验收。\n\n其他内容'},{action:'reply',reply:'后续消息'})
  const first=await send('如何验收？')
  await send('再聊一次')
  await assert.rejects(send('安排执行',{selection:'不存在的选段',through:1}),/不匹配/)
  const fork=await send('安排执行',{selection:'选中内容，用于验收。',through:1})
  assert.notEqual(first.id,fork.id)
  assert.equal(fork.turns.length,2)
  assert.equal(fork.turns[0].answer,'选中内容，用于验收。')
  assert.doesNotMatch(JSON.stringify(fork),/其他内容|后续消息/)
})

test('来源任务新增轮次后旧交接无法启动',async t=>{
  const {send,jobs,engine}=chat(t)
  const source={title:'检查布局',status:'completed',steps:[{node:{meta:{readonly:'1',restrict:'workspace'}}}],snapshots:[{time:123}]}
  engine.runs.set('task',source)
  const {plan}=await send('整理验收报告',{prepare:true,source:{id:'task',turnCount:1,time:123,answer:'已核对'}})
  assert.equal(plan.readOnly,false)
  assert.equal(plan.steps[0].permission,'workspace')
  source.snapshots.push({time:456})
  await assert.rejects(send('确认执行'),/来源任务已变化/)
  assert.equal(jobs.length,0)
})


test('任务管理只操作本次列出的项目任务，确认后才暂停和恢复，变更后拒绝旧确认',async t=>{
  const {engine,send,queue}=chat(t)
  const run={id:'one',auto:true,title:'核对页面',status:'running',index:0,steps:[{agent:'codex'},{agent:'codex'}],snapshots:[]}
  engine.runs.set(run.id,run)
  const calls=[]
  engine.action=(id,action)=>calls.push([id,action])
  const request=(op)=>queue.push({action:'list_tasks'},{action:op,index:1})
  queue.push({action:'pause_task',index:1})
  assert.equal((await send('暂停核对页面')).plan,undefined)
  request('pause_task')
  const first=await send('把核对页面暂停')
  assert.equal(first.plan.operation,'pause_task')
  assert.deepEqual(calls,[])
  run.snapshots.push({time:10})
  await assert.rejects(send('确认执行'),/状态已经变化/)
  assert.deepEqual(calls,[])
  await send('取消')
  request('pause_task')
  await send('暂停核对页面')
  await send('确认')
  assert.deepEqual(calls,[['one','pauseAfter']])
  run.status='interrupted'
  request('resume_task')
  await send('继续核对页面')
  await send('确认执行')
  assert.deepEqual(calls.at(-1),['one','resume'])
})

test('额度等待任务优先级需确认，原有调度器接收变更',async t=>{
  const {engine,send,queue}=chat(t)
  const run={id:'q',title:'布局',status:'blocked',steps:[],quotaWait:{since:10,priority:false}}
  engine.runs.set(run.id,run)
  let written
  engine.persist=r=>{written=r.id}
  queue.push({action:'list_tasks'},{action:'prioritize_task',index:1})
  await send('优先处理布局')
  assert.equal(run.quotaWait.priority,false)
  await send('确认')
  assert.equal(run.quotaWait.priority,true)
  assert.equal(written,run.id)
})

test('待办优先安排保留原步骤，不提前启动任务',async t=>{
  const {engine,send,queue,jobs}=chat(t)
  const file=path.join(engine.root,'PLAN.md')
  const goal=title=>'- '+title+' <!-- goal:1 kind:group uid:'+crypto.randomUUID()+' -->\n  - @codex:mini 核对'+title+'\n'
  fs.writeFileSync(file,'# 任务\n'+goal('甲')+goal('乙'))
  queue.push({action:'list_tasks'},{action:'prioritize_task',index:2})
  await send('将乙提前')
  await send('确认')
  assert.match(fs.readFileSync(file,'utf8'),/乙[\s\S]*核对乙[\s\S]*甲[\s\S]*核对甲/)
  assert.equal(jobs.length,0)
})


test('重置上下文不删除历史或记忆，旧安排需重新选中才能执行',async t=>{
  const {send,queue,invoke,requests,jobs}=chat(t)
  const post=text=>send(text,{continuous:true})
  queue.push({action:'reply',summary:'旧上下文'},{action:'prepare_plan'})
  await post('之前的秘密方案')
  await post('记住项目要求，必须适配窄屏')
  const previous=await post('按上面的安排做')
  const {thread}=await invoke({op:'reset'})
  assert.equal(thread.turns.length,0)
  assert.notEqual(thread.id,previous.id)
  assert.equal(thread.plan,undefined)
  await assert.rejects(post('确认执行'),/已更新/)
  queue.push({action:'reply'})
  await send('新的问题',{continuous:true,id:thread.id,version:undefined})
  assert.equal(requests.at(-1).resume,undefined)
  assert.doesNotMatch(requests.at(-1).prompt,/旧上下文|之前的秘密方案/)
  assert.match(requests.at(-1).prompt,/必须适配窄屏/)
  assert.equal(jobs.length,0)
  const {hits}=await invoke({op:'timeline',query:'秘密'})
  assert.equal(hits[0].source,previous.id)
  const recovered=await invoke({op:'recover',source:previous.id})
  assert.notEqual(recovered.thread.plan.version,previous.plan.version)
  assert.equal(recovered.thread.turns.length,4)
})

test('定时巡检可修改时间和目标，只有最新版本能确认一次',async t=>{
  const {send,schedules,requests}=chat(t)
  const post=text=>send(text,{continuous:true})
  const first=await send('每天早上九点检查进度',{continuous:true,routine:true})
  await post('改成每周一 14:30')
  const last=await post('目标改为检查文档')
  assert.equal(schedules.length,0)
  await assert.rejects(send('确认创建',{continuous:true,version:first.plan.version}),/已更新/)
  const result=await post('确认创建')
  assert.equal(result.turns.at(-1).link.routine,'routine')
  assert.equal(requests.length,0)
  await assert.rejects(send('确认创建',{continuous:true,version:last.plan.version}),/已更新/)
  assert.equal(schedules.length,1)
  const {hour,day,minute,goal}=schedules[0]
  assert.deepEqual([day,hour,minute,goal],[1,14,30,'检查文档'])
})

test('列表返回本轮任务和跨任务依赖，建议继续任务不会启动执行',async t=>{
  const {send,engine,queue,requests,jobs}=chat(t)
  engine.runs.set('a',{id:'a',title:'调查',status:'completed',updated:10,steps:[{node:{meta:{uid:'first'}}}]})
  engine.runs.set('b',{id:'b',title:'开发',status:'blocked',updated:20,steps:[{node:{meta:{uid:'second',needs:'first'}}}]})
  queue.push({action:'list_tasks'},{action:'open_task',index:1,reply:'可以继续开发'})
  const result=await send('应该继续哪个任务？',{continuous:true})
  assert.match(requests.at(-1).prompt,/"needs":\[2\]/)
  assert.equal(result.turns.at(-1).link.run,'b')
  assert.equal(jobs.length,0)
})

test('项目记忆拒绝过期编辑，删除后新提示中不再含该条内容',async t=>{
  const {send,invoke,requests}=chat(t)
  await send('记住项目要求，遵循旧规范',{continuous:true})
  await assert.rejects(invoke({op:'memory',before:'',text:'新规范'}),/记忆已更新/)
  await invoke({op:'memory',before:'遵循旧规范',text:'新规范'})
  await send('有什么建议？',{continuous:true})
  assert.doesNotMatch(requests.at(-1).prompt,/旧规范/)
  assert.match(requests.at(-1).prompt,/新规范/)
})


test('未指定范围的要求留在本轮，明确长期写入受现有冲突保护',async t=>{
  const {engine,send,invoke}=chat(t)
  const file=path.join(engine.root,'FUGUE.md')
  fs.writeFileSync(file,'必须使用中文\n')
  const temporary=await send('记住，保留按钮',{continuous:true})
  assert.equal(temporary.turns.at(-1).temporary,'保留按钮')
  const result=await send('记住项目要求，禁止使用中文',{continuous:true})
  assert.match(result.turns.at(-1).answer,/冲突/)
  await assert.rejects(invoke({op:'memory',action:'promote',decision:'missing'}),/变化/)
  assert.equal(fs.readFileSync(file,'utf8'),'必须使用中文\n')
})

test('聊天中的明确写入命令与问题分开，只有指定规则被写入',async t=>{
  const {engine,send,queue}=chat(t)
  const file=path.join(engine.root,'FUGUE.md')
  queue.push({action:'reply'})
  await send('写入 FUGUE.md：这样合适吗？',{continuous:true})
  assert.equal(fs.existsSync(file),false)
  await send('记住项目要求，发布前测试',{continuous:true})
  await send('帮我把这条规则写进 FUGUE.md',{continuous:true})
  assert.equal(fs.readFileSync(file,'utf8'),'发布前测试\n')
})


test('仅本次要求跟随对话，重置后保留历史但不再影响新上下文',async t=>{
  const {engine,send,invoke,requests}=chat(t)
  const post=text=>send(text,{continuous:true})
  await post('记住，这次使用暖白色')
  const note=(await post('记住项目要求，检查窄屏')).turns.at(-1).savedMemory
  await invoke({op:'memory',action:'conversation',decision:note.id,before:note.text})
  await post('下一步做什么')
  assert.match(requests.at(-1).prompt,/这次使用暖白色/)
  assert.match(requests.at(-1).prompt,/检查窄屏/)
  const {thread}=await invoke({op:'reset'})
  assert.equal(thread.turns.length,0)
  await send('现在开始讨论其他需求',{continuous:true,id:thread.id})
  assert.doesNotMatch(requests.at(-1).prompt,/暖白色|检查窄屏/)
  assert.equal(fs.existsSync(path.join(engine.root,'FUGUE.md')),false)
})
test('项目说明变化后重新加载 CLI 规则，保留历史并去除跨文件的重复列表项',async t=>{
  const {engine,send,requests}=chat(t)
  const file=path.join(engine.root,'FUGUE.md')
  fs.writeFileSync(file,'- 使用简体中文\n- 旧版约定')
  fs.writeFileSync(path.join(engine.root,'AGENTS.md'),'- 使用简体中文\n- 独立约定')
  await send('如何优化布局')
  assert.equal(requests.at(-1).prompt.split('使用简体中文').length,2)
  assert.doesNotMatch(requests.at(-1).prompt,/独立约定/)
  await send('继续')
  assert.equal(requests.at(-1).resume,'abc')
  fs.writeFileSync(file,'- 使用简体中文\n- 最新约定涉及窄屏')
  await send('现在额度还有多少？')
  assert.equal(requests.at(-1).resume,undefined)
  assert.match(requests.at(-1).prompt,/最新约定涉及窄屏/)
  assert.doesNotMatch(requests.at(-1).prompt,/旧版约定/)
  assert.match(requests.at(-1).prompt,/额度快照/)
  assert.match(requests.at(-1).prompt,/如何优化布局/)
})


test('规划正文沿用 CLI 方案，推荐模型与理由来自实际分工',async t=>{
  const {send,queue,requests,jobs}=chat(t)
  const reply='由 {{executor}} 统一做布局和交互，便于一起验证。建议桌面采用侧栏和任务列表，窄屏切换为单栏。'
  queue.push({action:'prepare_plan',reply},{action:'get_plan'},{action:'explain_plan',reply:'执行模型为 mini。'})
  const thread=await send('帮我做一个 to do 的 html，要求参考主流的设计风格')
  assert.match(thread.turns.at(-1).answer,/^由 mini.*统一做布局和交互，便于一起验证。建议桌面采用侧栏和任务列表，窄屏切换为单栏。$/)
  assert.equal(thread.turns.at(-1).planVersion,thread.plan.version)
  const details=await send('刚才那份安排你准备交给谁来做呢？')
  assert.match(requests.at(-1).prompt,/codex · mini/)
  assert.equal(details.turns.at(-1).answer,'执行模型为 mini。')
  assert.equal(jobs.length,0)
})

for(const native of [false,true])test('主 Agent 自主选型，普通问答和调整不拼接推荐（'+(native?'MCP':'兼容')+'）',async t=>{
  const {engine,send,queue,requests,jobs}=chat(t)
  if(native){
    const {ConductorBridge}=await import('../lib/mcp.mjs')
    engine.conductor=new ConductorBridge()
    engine.conductor.setPort(9000)
  }
  const reply='撤销和筛选共用任务状态，让 {{executor}} 一起实现并验证，能避免恢复后计数失准。'
  queue.push({action:'reply',reply:'可以离线使用。'},{action:'prepare_plan',reply},{action:'update_plan',reply:'筛选移到顶部。'})
  const discussion=await send('可以离线使用吗？')
  assert.equal(discussion.turns.at(-1).answer,'可以离线使用。')
  const first=await send('制作待办页面')
  assert.equal(requests[1].resume,'abc')
  assert.match(requests[1].prompt,/自己完成时用 executor/)
  assert.match(requests[1].prompt,/另有隔离执行工作区/)
  if(native)assert.match(requests[1].prompt,/execute_plan[\s\S]*request（完整本轮原文）/)
  assert.equal(first.turns.at(-1).answer,reply.replace('{{executor}}','mini'))
  const adjusted=await send('把筛选移到顶部')
  assert.doesNotMatch(requests[2].prompt,/自己完成时用 executor/)
  assert.equal(adjusted.turns.at(-1).answer,'筛选移到顶部。')
  assert.equal(requests.length,3)
  assert.equal(jobs.length,0)
})

test('真实候选、额度和同领域历史进入规划，非首选模型及强度跨轮保留至确认',async t=>{
  const {send,queue,requests,jobs,resource}=chat(t)
  resource.quota={remaining:63,at:Date.now()}
  resource.stats={ [JSON.stringify(['codex','big','general'])]:{wins:4,count:5,rework:1,ms:50000,tokens:5000,cached:2300,metered:5} }
  const executor='@codex:big~high'
  queue.push({action:'prepare_plan',executor,reply:'跨屏状态复杂，由 {{executor}} 处理。与 mini 相比有同类实测可参考。'},
    {action:'update_plan',reply:'加入筛选。'})
  const first=await send('做一个 HTML 页面')
  assert.match(requests[0].prompt,/@codex:big".*"remaining":63.*"wins":"4\/5","rework":1.*"sec":10,"tok":1000/)
  assert.equal(first.turns.at(-1).answer,'跨屏状态复杂，由 big（高思考强度）处理。与 mini 相比有同类实测可参考。')
  assert.equal(first.plan.steps[0].assignment,'')
  const second=await send('加上筛选')
  assert.match(requests[0].prompt,/"uncached":540,"metered":5/)
  assert.match(requests[0].prompt,/executor:"self"/)
  assert.match(second.plan.steps[0].hint.reason,/与 mini 相比/)
  assert.equal(second.plan.steps[0].hint.token,executor)
  assert.doesNotMatch(requests[1].prompt,/平均Token/)
  await send('确认执行')
  assert.equal(jobs[0].steps[0].assignment,executor)
  assert.equal(jobs[0].steps[0].dynamic,true)
  assert.equal(requests.length,2)
})

test('未授权模型与无效强度不能冒充人工选择，确认前重查支持的强度',async t=>{
  const {send,queue,jobs,resource}=chat(t)
  resource.efforts={big:['low','medium']}
  for(const executor of ['@other:big~low','@codex:big~high','@codex:unknown~low']){
    queue.push({action:'prepare_plan',executor})
    await assert.rejects(send('制作页面'),/不可用/)
  }
  queue.push({action:'prepare_plan',executor:'@codex:big~medium'})
  await send('制作页面')
  resource.efforts.big=['low']
  await assert.rejects(send('确认执行'),/不可用/)
  assert.equal(jobs.length,0)
})

test('只读对话 MCP 仅开放当前会话授权的查询，释放即失效',async()=>{
  const {ConductorBridge}=await import('../lib/mcp.mjs')
  const {chatProgress}=await import('../lib/chat-progress.mjs')
  const bridge=new ConductorBridge(),progress=chatProgress('a')
  bridge.setPort(9000)
  const {token}=bridge.registerChat(['get_model_quota','list_tasks'],d=>d.action,progress)
  const list=await bridge.handleRpc(token,{method:'tools/list'})
  assert.deepEqual(list.result.tools.map(t=>t.name),['fugue_get_model_quota','fugue_list_tasks'])
  assert.equal(await bridge.callTool(token,'fugue_get_model_quota'),'get_model_quota')
  assert.equal(progress.history().activities[0].label,'查询模型额度')
  for(const name of ['fugue_sync_outline','fugue_browser','fugue_dispatch_subtask','fugue_read_discussion'])
    await assert.rejects(bridge.callTool(token,name),/只读/)
  bridge.release(token)
  await assert.rejects(bridge.callTool(token,'fugue_list_tasks'),/失效/)
})

test('只显示公开回复的增量，合并真实工具状态并隔离请求',async()=>{
  const {chatProgress}=await import('../lib/chat-progress.mjs')
  const p=chatProgress('key')
  const state=()=>p.read({key:'key'})
  p.stage('正在思考…')
  p.onPartial('{"action":"list_tasks","reply":"hidden')
  assert.equal(state().preview,'')
  p.onPartial('{"action":"reply","reply":"已查到","summary":"hidden')
  assert.equal(state().preview,'已查到')
  p.onActivity({id:'one',kind:'读取',label:'README.md',status:'running',output:'private'})
  assert.equal(state().status,'正在执行…')
  p.onActivity({id:'one',kind:'读取',label:'README.md',status:'done'})
  assert.equal(state().activities.length,1)
  assert.doesNotMatch(JSON.stringify(state()),/hidden|private/)
  assert.deepEqual(p.read({key:'other'}),{})
  assert.deepEqual(p.read({key:'key',revision:state().revision}),{})
})

test('Markdown 正文支持真实推理状态，增量不暴露末尾调度数据',async()=>{
  const {chatProgress}=await import('../lib/chat-progress.mjs')
  const {readAgentAnswer}=await import('../lib/chat-plan.mjs')
  const p=chatProgress('key'),state=()=>p.read({key:'key'})
  p.onPhase({kind:'reasoning',status:'running',id:1})
  assert.equal(state().status,'正在思考…')
  p.onPhase({kind:'reasoning',status:'done',id:1})
  assert.notEqual(state().status,'正在思考…')
  const body='## 核心改动\n\n- **撤销**'
  const raw=body+'\n:::fugue\n{"action":"update_plan","summary":"private"}'
  for(let i=1;i<=raw.length;i++){
    p.onPartial(raw.slice(0,i))
    assert.ok(body.startsWith(state().preview))
  }
  assert.equal(readAgentAnswer(raw).reply,body)
  assert.equal(readAgentAnswer(raw).action,'update_plan')
  assert.deepEqual(readAgentAnswer(raw.slice(0,-1)),{action:'reply',reply:body})
})

test('后端直接启动只创建一次，重复请求返回同一个任务，取消和换版本不会越权',async t=>{
  const {invoke,cfg,queue,jobs}=chat(t,()=>({local:false}))
  const data={op:'message',planner:cfg.planner,key:'launch-1',text:'请修改 README.md 的标题，不要委派'}
  queue.push({action:'execute_plan',request:data.text,allowDelegation:false})
  const first=await invoke(data)
  assert.equal(first.automatic,true)
  assert.equal(first.link.run,'started')
  const second=await invoke(data)
  assert.equal(second.existing,true)
  assert.equal(second.link.run,first.link.run)
  assert.equal(jobs.length,1)
  assert.equal(jobs[0].allowDelegation,false)
  await assert.rejects(invoke({...data,text:'请删除 README.md'}),/编号/)
  await assert.rejects(invoke({...data,autoVersion:first.link.version}),/自动运行/)
  assert.equal(jobs.length,1)
})
test('带思考强度的分工只接受目录中受支持的强度，不放宽已指定步骤',async t=>{
  const {send,queue}=chat(t)
  queue.push({action:'prepare_plan',models:[{step:1,token:'@codex:big~invalid'}]})
  await assert.rejects(send('请修改 README.md'),/思考强度/)
})

test('续接只发送改变的项目资料，会话失效恢复首问一次并重建资料',async t=>{
  const {queue,send,requests,engine}=chat(t)
  fs.mkdirSync(path.join(engine.root,'unique-repo-dir'))
  fs.writeFileSync(path.join(engine.root,'unique-repo-dir','app.js'),'export const value=1')
  queue.push({action:'reply'},{action:'reply'},Error('session expired'),{action:'reply'})
  await send('这是我的首问')
  await send('继续解释')
  await send('举例')
  assert.match(requests[0].prompt,/unique-repo-dir/)
  assert.equal(requests[1].resume,'abc')
  assert.doesNotMatch(requests[1].prompt,/unique-repo-dir/)
  assert.match(requests[1].prompt,/继续解释/)
  assert.equal(requests[3].resume,undefined)
  assert.match(requests[3].prompt,/unique-repo-dir/)
  assert.equal(requests[3].prompt.split('这是我的首问').length,2)
})

test('本地记忆提升保留 FUGUE.md 原文、换行、历史消息与其他本地条目',async t=>{
  const {engine,send,invoke}=chat(t)
  const {updateMemoryMeta}=await import('../lib/preferences.mjs')
  updateMemoryMeta(engine.root,{storage:'local'})
  const file=path.join(engine.root,'FUGUE.md')
  const original='# 项目约定\r\n\r\n- 必须使用中文\r\n'
  fs.writeFileSync(file,original)
  const note='检查窄屏布局'+'并核对间距'.repeat(55)
  const post=text=>send(text,{continuous:true})
  const {id}=(await post('记住项目要求，'+note)).turns.at(-1).savedMemory
  await post('记住项目要求，保留菜单')
  const promote=before=>invoke({op:'memory',action:'promote',decision:id,before})
  await assert.rejects(promote('过期文本'),/变化/)
  await promote(note)
  assert.equal(fs.readFileSync(file,'utf8'),original+note+'\r\n')
  const result=await post('查看记忆')
  assert.equal(result.turns.length,3)
  assert.match(result.turns.at(-1).answer,/保留菜单/)
  assert.doesNotMatch(result.turns.at(-1).answer,/窄屏/)
})
test('冲突与超长文件拒绝合并，保留本地记忆和旧文件',async t=>{
  const {engine,send,invoke}=chat(t)
  const {updateMemoryMeta}=await import('../lib/preferences.mjs')
  updateMemoryMeta(engine.root,{storage:'local'})
  const file=path.join(engine.root,'FUGUE.md')
  const {id,text}=(await send('记住项目要求，禁止使用中文',{continuous:true})).turns.at(-1).savedMemory
  for(const [raw,reason] of [['必须使用中文\n',/冲突/],['文'.repeat(4000),/4000/]]){
    fs.writeFileSync(file,raw)
    await assert.rejects(invoke({op:'memory',action:'promote',decision:id,before:text}),reason)
    assert.equal(fs.readFileSync(file,'utf8'),raw)
    assert.match((await send('查看记忆',{continuous:true})).turns.at(-1).answer,/禁止使用中文/)
  }
})
test('定时任务故障提问和继续都交给主 Agent，方案可显式切出只读',async t=>{
  const {send,queue,requests,invoke,launches}=chat(t)
  await send('每天 9 点定时任务报超时，帮我查原因',{continuous:true})
  await send('继续',{continuous:true})
  assert.equal(requests.length,2)
  queue.push({action:'prepare_plan'})
  const {plan}=await send('分析',{modeKind:'plan',continuous:true})
  assert(plan.readOnly)
  const result=await invoke({op:'plan-patch',version:plan.version,permission:'default'})
  assert.equal(result.plan.readOnly,false)
  assert.equal(result.plan.modeKind,undefined)
  await send('确认执行',{continuous:true,version:result.plan.version,taskPermission:'auto'})
  assert.equal(launches.at(-1).taskPermission,'default')
})

test('新建、检索、切换、归档和清空按项目隔离，任务补充只投影一次',async t=>{
  const {engine,invoke,requests,queue}=chat(t)
  queue.push({action:'reply',summary:'STALE_SUMMARY'},{action:'reply'},{action:'reply'})
  const {thread:first}=await invoke({op:'message',key:'a',text:'OLD_QUESTION'})
  const run={id:'run',status:'completed',title:'OLD_TITLE',steps:[],snapshots:[
    {time:2,end:3,user:'TASK_UPDATE',kind:'followup',reply:'NEW_REPLY',prompt:'PRIVATE_TEXT',
     activities:[{kind:'命令',label:'git status',status:'done',output:'PRIVATE_OUTPUT'}],notes:['公开进度\nFUGUE_TURN PRIVATE_NOTE']},
  ]}
  engine.runs.set(run.id,run)
  await invoke({op:'attach-task',id:first.id,run:run.id})
  const {thread:updated}=await invoke({op:'message',key:'b',text:'进展'})
  assert.match(requests.at(-1).prompt,/TASK_UPDATE/)
  assert.doesNotMatch(requests.at(-1).prompt,/PRIVATE_TEXT/)
  const projected=updated.turns[1].link.chat.messages[0]
  assert.equal(projected.id,'run/0')
  assert.equal(projected.activities[0].label,'git status')
  assert.deepEqual(projected.notes,['公开进度'])
  assert.doesNotMatch(JSON.stringify(projected),/PRIVATE_/)
  assert.doesNotMatch(requests.at(-1).prompt,/PRIVATE_|公开进度/)
  const {thread:fresh}=await invoke({op:'new'})
  assert.notEqual(fresh.id,first.id)
  assert.equal(fresh.turns.length,0)
  const {thread}=await invoke({op:'message',id:fresh.id,key:'c',text:'different'})
  assert.equal(thread.turns.length,1)
  assert.doesNotMatch(requests.at(-1).prompt,/OLD_QUESTION|STALE_SUMMARY|TASK_UPDATE|OLD_TITLE|NEW_REPLY/)
  assert.equal(requests.at(-1).resume,undefined)
  assert.equal((await invoke({op:'list',query:'OLD_QUESTION'})).threads.length,1)
  assert.equal((await invoke({op:'select',id:first.id})).thread.turns.length,3)
  await invoke({op:'archive',id:first.id})
  assert.equal((await invoke({op:'list'})).threads.find(t=>t.id===first.id).archived,true)
  await invoke({op:'clear'})
  assert.deepEqual((await invoke({op:'list'})).threads,[])
  await assert.rejects(invoke({op:'select',id:first.id}),/已删除/)
  assert.equal(engine.runs.get(run.id),run)
})

test('停止在提交中生效，即便已完成规划也不再执行',async t=>{
  const {engine,cfg}=chat(t)
  let db,started=false,verified=false
  const saving=Promise.withResolvers(),resume=Promise.withResolvers()
  const call=discussionService({
    load:()=>structuredClone(db),save:(_,value)=>{db=structuredClone(value)},
    suggest:async()=>JSON.stringify({action:'execute_plan',reply:'开始安排',request:'调整布局'}),
    autoSource:()=>({local:false}),
    workflow:async(_,request,ticket)=>{
      if(request.op!=='goal')return {steps:['调整布局'],hints:[{token:cfg.planner}],acceptance:'检查'}
      saving.resolve()
      await resume.promise
      ticket.beforeSave()
      verified=true
      return {uid:'should-not-save'}
    },
    start:()=>{started=true;return {id:'should-not-start'}}
  })
  const result=call(engine,{op:'message',continuous:true,text:'调整布局',key:'stop-before-save'})
  await saving.promise
  assert.equal((await call(engine,{op:'stop',key:'stop-before-save'})).stopped,true)
  resume.resolve()
  assert.equal((await result).interrupted,'stopped')
  assert.equal(started,false)
  assert.equal(verified,false)
})

test('已停止的公开正文可回看，不泄漏控制数据，不复用半轮会话和未完成授权',async t=>{
  const {engine}=chat(t)
  let db
  const call=discussionService({
    load:()=>structuredClone(db),save:(_,v)=>{db=structuredClone(v)},
    suggest:async(_,prompt,model,id,files,ticket)=>{
      ticket.onPartial('PUBLIC_TEXT\n:::fugue\n{"action":"execute_plan"}')
      await call(engine,{op:'stop',key:'partial'})
      return 'late'
    }
  })
  const {thread}=await call(engine,{op:'message',continuous:true,text:'interrupted question',key:'partial'})
  assert.equal(thread.turns[0].answer,'PUBLIC_TEXT')
  assert.equal(thread.turns[0].interrupted,'stopped')
  assert.equal(thread.activeTurns,0)
  assert.equal(thread.plan,undefined)
  assert.ok(thread.turns[0].firstTokenAt>=thread.turns[0].sentAt)
})
test('压缩会话保留临时要求，新会话不继承',async t=>{
  const {invoke,queue,requests}=chat(t)
  queue.push({action:'reply'},{action:'reply'},{action:'reply'})
  await invoke({op:'message',text:'记住，这次使用暖白色'})
  await invoke({op:'message',text:'聊聊设计'})
  await invoke({op:'compact'})
  await invoke({op:'message',text:'继续'})
  assert.match(requests.at(-1).prompt,/暖白色/)
  await invoke({op:'new'})
  await invoke({op:'message',text:'下一项'})
  assert.doesNotMatch(requests.at(-1).prompt,/暖白色/)
})

test('只对当前会话的唯一隔离任务转发明确原文，不给队列或直写任务增加授权',async t=>{
  const {engine,invoke,queue}=chat(t)
  const r={id:'one',title:'task',index:0,status:'running',cwd:path.join(engine.root,'isolated'),
    steps:[{agent:'codex',model:'mini'}],snapshots:[{time:1}]}
  engine.runs.set(r.id,r)
  const calls=[]
  engine.action=(...args)=>calls.push(args)
  await invoke({op:'attach-task',run:r.id})
  const extra=async(key,opts={})=>{
    queue.push({action:'continue_task',request:'同时支持深色',run:r.id})
    return invoke({op:'message',key,text:'同时支持深色',...opts})
  }
  const result=await extra('test1')
  assert.equal(result.continued,r.id)
  assert.deepEqual(calls,[[r.id,'queue','同时支持深色',1]])
  assert.equal(result.thread.turns.length,1)
  await extra('test2',{queued:true})
  r.direct=true
  await extra('test3')
  assert.equal(calls.length,1)
})
test('进入新会话不能用排队的确认词提交新方案',async t=>{
  const {invoke,queue,jobs}=chat(t)
  queue.push({action:'prepare_plan'})
  const {thread}=await invoke({op:'message',key:'plan',text:'只要方案'})
  await assert.rejects(invoke({op:'message',version:thread.plan.version,queued:true,key:'later',text:'确认执行'}),/排队消息/)
  assert.equal(jobs.length,0)
})

test('连续立即发送保留原题、引用和两组附件，补问仍然独立记录且不能代替确认',async t=>{
  const {engine}=chat(t)
  const {fileSet}=await import('../lib/files.mjs')
  engine.materials=fileSet(engine.root,engine.root)
  const upload=name=>engine.materials.store([{name,data:Buffer.from(name).toString('base64')}]).id
  let db
  const prompts=[]
  const call=discussionService({
    load:()=>structuredClone(db),save:(_,v)=>{db=structuredClone(v)},
    suggest:async(_,prompt,model,id,files,ticket)=>{
      prompts.push({prompt,files})
      if(prompts.length<=2){
        ticket.onPartial('进行中')
        await call(engine,{op:'stop',key:'msg'+prompts.length})
      }
      return JSON.stringify({action:'reply',reply:'完成'})
    }
  })
  const send=(n,text,extra)=>call(engine,{op:'message',continuous:true,key:'msg'+n,
    queued:n>1,continueFrom:n>1?'msg'+(n-1):undefined,text,...extra})
  await send(1,'分析甲模块',{files:upload('original.txt'),reference:'参考原型'})
  await send(2,'也检查乙模块',{files:upload('extra.txt')})
  const {thread}=await send(3,'补充验收清单')
  assert.deepEqual(thread.turns.map(t=>t.question),['分析甲模块','也检查乙模块','补充验收清单'])
  const {prompt,files}=prompts.at(-1)
  assert.match(prompt,/尚未答完的原始问题[\s\S]*分析甲模块[\s\S]*也检查乙模块[\s\S]*补充验收清单/)
  assert.match(prompt,/参考原型/)
  assert.deepEqual(files.names,['original.txt','extra.txt'])
  await assert.rejects(send(4,'确认执行',{confirming:true}),/排队消息不能/)
})
