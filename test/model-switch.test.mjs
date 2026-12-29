import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {Engine} from '../lib/engine.mjs'
import {discussionService} from '../lib/discussions.mjs'
import {createControl} from '../lib/control.mjs'
import {readPlan} from '../lib/outline.mjs'
import {goal} from '../lib/goals.mjs'
import {workflow} from '../lib/workflow.mjs'
import {rememberDraft,submitDraft} from '../lib/draft-submit.mjs'
import {naturalCatalog,requiredChoice,checkAssignments} from '../lib/natural-routing.mjs'
import {sessionTTL} from '../lib/model-sessions.mjs'
import {draftBuffer} from '../lib/chat-draft.mjs'
import {ConductorBridge} from '../lib/mcp.mjs'
import {normalizeDraftSteps,buildSubmitSteps} from '../web/draft-graph.js'

const a='@codex:gpt-5.4',b='@codex:gpt-5.3',c='@antigravity:claude-sonnet-4-6'
const request='让codex里面的gpt5.4做后端，再让antigravity审核一下'
const models=[{step:1,token:a},{step:2,token:c}]
function fixture(t){
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-switch-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# 计划\n')
  const engine=new Engine(root,()=>{},{codex:{protocol:'codex',command:process.execPath},antigravity:{protocol:'antigravity',command:process.execPath}})
  engine.folder=true
  const cfg={planner:a,plannerOwner:'codex',mode:'balanced',pool:['codex']}
  const all=[
    {agent:'codex',protocol:'codex',models:['gpt-5.4','gpt-5.3'],available:true,login:'ready'},
    {agent:'antigravity',protocol:'antigravity',models:['claude-sonnet-4-6'],available:true,login:'ready'},
    {agent:'claude',protocol:'claude',models:['signed-out-model'],available:true,login:'signed-out',signedOut:true},
  ]
  const identities={codex:'account-a',antigravity:'account-b'}
  engine.scheduler={settings:()=>({...cfg}),planner:()=>cfg.planner,refresh:async()=>{},cachedModels:()=>({}),
    ids:id=>[...new Set([id,...cfg.pool])],quotaIdentity:id=>identities[id],resources:(id,full)=>full?all:all.filter(r=>r.agent===id||cfg.pool.includes(r.agent))}
  const calls=[],queue=[],jobs=[]
  let db={threads:[]}
  const service=discussionService({load:()=>structuredClone(db),save:(_,value)=>db=structuredClone(value),
    suggest:async(_,prompt,planner,key,files,ticket)=>{
      calls.push({prompt,planner,resume:ticket.resume})
      ticket.sample={session:ticket.resume||'native-'+calls.length}
      return JSON.stringify({action:'reply',reply:'答复-'+calls.length,...queue.shift()})
    },
    workflow:async(engine,body,ticket)=>{
      jobs.push(body)
      return workflow(engine,body,ticket)
    },start:()=>({id:'run'})})
  const invoke=data=>service(engine,{continuous:true,...data})
  const ask=async(text,sessionModel,extra={})=>(await invoke({op:'message',text,sessionModel,
    id:db.current,planner:cfg.planner,version:db.threads[0]?.plan?.version,naturalRouting:true,...extra})).thread
  return {engine,cfg,all,identities,calls,queue,jobs,invoke,ask,stored:()=>db.threads[0]}
}

test('任务切换同平台和跨平台模型，原生会话只补增量，按目录和账号过滤',t=>{
  const {engine,identities}=fixture(t)
  const step={agent:'codex',model:'gpt-5.4',session:'a',sessionSize:123,originalRequest:'OLD_REQUEST',node:{title:'OLD_TITLE',meta:{}}}
  const run={index:0,steps:[step],goalTitle:'OLD_GOAL',cwd:engine.root,status:'review_ready',readOnlyDirect:true,snapshots:[
    {index:0,agent:'codex',model:step.model,user:'OLD_A',reply:'OLD_REPLY',handoff:{decisions:['OLD_DECISION']}},
  ]}
  const change=(agent,model,effort)=>engine.switchStep(run,step,{agent,model,effort},'OLD_A')
  assert.equal(change('codex','gpt-5.4','high'),undefined)
  assert.equal(step.session,'a')
  const cold=change('codex','gpt-5.3')
  for(const key of ['OLD_A','OLD_REQUEST','OLD_TITLE','OLD_GOAL'])assert.ok(cold.includes(key))
  assert.equal(step.session,undefined)
  step.session='b'
  run.snapshots.push({index:0,user:'NEW_B',reply:'B_REPLY'})
  change('antigravity','claude-sonnet-4-6')
  step.session='c'
  run.snapshots.push({index:0,user:'NEW_C',reply:'C_REPLY'})
  assert.deepEqual(engine.warmModels(run),[c,a,b])
  assert.deepEqual(engine.warmModels({...run,cwd:'elsewhere'}),[c])
  identities.codex='changed'
  assert.deepEqual(engine.warmModels(run),[c])
  identities.codex='account-a'
  const delta=change('codex','gpt-5.4','low')
  assert.match(delta,/NEW_B[\s\S]*NEW_C/)
  assert.doesNotMatch(delta,/OLD_A|OLD_REPLY|OLD_DECISION|OLD_REQUEST|OLD_TITLE|OLD_GOAL/)
  assert.equal(step.session,'a')
  assert.equal(step.sessionSize,123)
  assert.deepEqual(step.sessionsByModel.map(s=>s.id),['b','c'])
  assert.deepEqual(engine.warmModels(run),[a,b,c])
})

test('任务按模型恢复会话，LRU 最多保留六个，外部导入会话不入池',t=>{
  const {engine}=fixture(t)
  const step={agent:'codex',model:'old',session:'legacy',node:{title:'test',meta:{}}}
  const run={steps:[step],index:0,cwd:engine.root,direct:true,snapshots:[{agent:'codex',model:'old',index:0}]}
  const change=model=>engine.switchStep(run,step,{agent:'codex',model},'继续')
  change('second')
  step.session='imported'
  step.resumeCwd=engine.root
  change('old')
  assert.equal(step.session,'legacy')
  assert.deepEqual(step.sessionsByModel,[])
  for(let i=0;i<8;i++){change('m'+i);step.session='id'+i}
  assert.deepEqual(step.sessionsByModel.map(s=>s.id),['id1','id2','id3','id4','id5','id6'])
})

test('项目临时切模支持增量、规则与账号失效，重置清空',async t=>{
  const {ask,invoke,cfg,calls,stored,identities,engine}=fixture(t)
  assert.deepEqual((await ask('FIRST_TURN')).warmModels,[a])
  await ask('SECOND_TURN',c)
  assert.match(calls[1].prompt,/FIRST_TURN/)
  assert.equal(calls[1].resume,undefined)
  assert.equal(stored().session,undefined)
  const thread=await ask('THIRD_TURN',a+'~high')
  assert.deepEqual(thread.warmModels,[c,a])
  assert.equal(calls[2].resume,'native-1')
  assert.match(calls[2].prompt,/SECOND_TURN[\s\S]*答复-2/)
  assert.doesNotMatch(calls[2].prompt,/FIRST_TURN|答复-1/)
  assert.equal(cfg.planner,a)
  for(const op of ['resume','timeline'])assert.deepEqual((await invoke({op})).thread.warmModels,[c,a])
  identities.antigravity='other'
  assert.deepEqual((await invoke({op:'resume'})).thread.warmModels,[a])
  fs.writeFileSync(path.join(engine.root,'FUGUE.md'),'新规则')
  assert.deepEqual((await invoke({op:'timeline'})).thread.warmModels,[])
  await ask('FOURTH_TURN')
  assert.equal(calls[3].resume,undefined)
  await assert.rejects(ask('无效','@codex:unknown'),/不可用/)
  await assert.rejects(ask('已登出','@claude:signed-out-model'),/未登录/)
  assert.deepEqual((await invoke({op:'reset'})).thread.warmModels,[])
  assert.equal(stored().sessionsByModel,undefined)
})

test('临时主 Agent 的待确认卡跨模型仍可确认，变更项目默认模型才拦截',async t=>{
  const {ask,cfg,queue,jobs}=fixture(t)
  const proposal={action:'prepare_plan',single:true,work:'修改样式',items:['编辑 CSS'],checks:['检查布局']}
  queue.push(proposal)
  const {plan}=await ask('安排修改',b)
  assert.equal(cfg.planner,a)
  assert.equal(plan.plannerChoice,b)
  assert.equal(jobs[0].planner,b)
  assert.deepEqual((await ask('解释思路')).plan,plan)
  assert.equal((await ask('确认执行')).plan,undefined)
  queue.push(proposal)
  await ask('另一个方案',b)
  cfg.planner=c
  await assert.rejects(ask('确认执行'),/主 Agent已变化/)
})

test('项目重新访问的型号保留在最近六个槽位中，过期后不再恢复',async t=>{
  const {ask,invoke,all,stored,calls}=fixture(t)
  const added=Array.from({length:5},(_,i)=>'extra-'+i)
  all[0].models.push(...added)
  for(const token of [a,b,...added.slice(0,4).map(m=>'@codex:'+m),a,'@codex:extra-4'])await ask('继续讨论',token)
  const slots=stored().sessionsByModel
  assert.equal(slots.length,6)
  assert.ok(slots.some(s=>s.token===a))
  assert.ok(!slots.some(s=>s.token===b))
  slots.find(s=>s.token===a).updatedAt=Date.now()-sessionTTL-1
  assert.ok(!(await invoke({op:'timeline'})).thread.warmModels.includes(a))
  await ask('已过期',a)
  assert.equal(calls.at(-1).resume,undefined)
})

test('临时主 Agent 生成的独立审核分工在账号退出时暂停确认，原方案仍保留',async t=>{
  const {ask,queue,all,cfg,stored}=fixture(t)
  cfg.pool.push('antigravity')
  queue.push({action:'prepare_plan',single:true,work:'实现接口',items:['实现 API'],checks:['测试'],
    models:[{step:1,token:a}],review:{token:c}})
  const {plan}=await ask(request,c)
  assert.equal(cfg.planner,a)
  assert.equal(plan.plannerChoice,c)
  assert.equal(plan.steps[0].assignment,a)
  assert.equal(plan.review.token,c)
  assert.equal(plan.review.choice,'explicit')
  assert.deepEqual((await ask('解释思路')).plan,plan)
  Object.assign(all[1],{signedOut:true,login:'signed-out',available:false})
  await assert.rejects(ask('确认执行'),/不可用/)
  assert.deepEqual(stored().plan,plan)
})

test('总览 A → B → A 真的向模拟 CLI 发送原句柄和增量，偏好变化与 reset 清空',async t=>{
  const {engine}=fixture(t)
  const file=path.join(engine.root,'cli.cjs')
  fs.writeFileSync(file,`let input=''
    process.stdin.on('data',chunk=>input+=chunk)
    process.stdin.on('end',()=>{
      const args=process.argv.slice(2)
      const model=args[args.indexOf('--model')+1]
      require('node:fs').appendFileSync(__filename+'.log',JSON.stringify({input,args})+'\\n')
      console.log(JSON.stringify({type:'thread.started',thread_id:'id-'+model}))
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'答复'}}))
    })`)
  Object.assign(engine.commands.codex,{args:[file],transport:'exec'})
  const store={}
  let prefs='偏好'
  const control=createControl({read:(k,d={})=>structuredClone(store[k]??d),write:(k,v)=>store[k]=structuredClone(v),
    visible:()=>[],preferences:()=>prefs})
  const send=(text,assignment,op='ask')=>control({continuous:true,text,assignment,op},engine)
  await send('FIRST_TURN',a)
  await send('记住，TEMPORARY_REQUIREMENT',a)
  await send('SECOND_TURN',b)
  const {thread}=await send('THIRD_TURN',a+'~high')
  assert.deepEqual(thread.warmModels,[b,a])
  const calls=fs.readFileSync(file+'.log','utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.match(calls[1].input,/FIRST_TURN/)
  assert.ok(calls[2].args.includes('id-gpt-5.4'))
  assert.match(calls[2].input,/SECOND_TURN/)
  assert.doesNotMatch(calls[2].input,/FIRST_TURN/)
  assert.equal(thread.measurement.resumed,true)
  for(const request of calls.slice(1))assert.equal(request.input.split('TEMPORARY_REQUIREMENT').length,2)
  await send('','','compact')
  const cold=await send('压缩后继续',a)
  assert.equal(cold.thread.measurement.resumed,false)
  const latestInput=()=>JSON.parse(fs.readFileSync(file+'.log','utf8').trim().split('\n').at(-1)).input
  assert.equal(latestInput().split('TEMPORARY_REQUIREMENT').length,2)
  await send('下一轮继续',a)
  assert.doesNotMatch(latestInput(),/TEMPORARY_REQUIREMENT/)
  prefs='新偏好'
  assert.deepEqual((await send('','','timeline')).thread.warmModels,[])
  await send('新问答',a)
  assert.deepEqual((await send('','','reset')).thread.warmModels,[])
  assert.equal(store['overview-chats'][0].sessionsByModel,undefined)
  await send('新话题',a)
  assert.doesNotMatch(latestInput(),/TEMPORARY_REQUIREMENT|FIRST_TURN/)
})

test('项目中文连续点名跨平台分工，方案卡调整后按原指定模型写入任务',async t=>{
  const {ask,queue,calls,engine,jobs,cfg}=fixture(t)
  cfg.pool.push('antigravity')
  queue.push({action:'prepare_plan',steps:[{title:'实现接口',items:['添加后端']},{title:'审核实现',items:['核对逻辑'],dependsOn:[0]}],
    checks:['接口可用'],models})
  const {plan}=await ask(request)
  assert.match(calls[0].prompt,/@antigravity:claude-sonnet-4-6/)
  assert.doesNotMatch(calls[0].prompt,/signed-out-model/)
  assert.deepEqual(plan.steps.map(s=>s.assignment),[a,c])
  assert.deepEqual(plan.steps.map(s=>s.hint.choice),['explicit','explicit'])
  queue.push({action:'update_plan',onlyModels:true,models:[{step:1,token:b}]})
  const adjusted=await ask('改用chatgpt5.3写接口')
  assert.deepEqual(adjusted.plan.steps.map(s=>s.assignment),[b,c])
  await ask('确认执行')
  assert.deepEqual(jobs.at(-1).steps.map(s=>s.dynamic),[false,false])
  const tasks=readPlan(engine.root).nodes.filter(n=>n.kind==='task')
  assert.deepEqual(tasks.map(n=>n.meta.agent),[b,c])
  assert.deepEqual(tasks.map(n=>n.meta.choice),['explicit','explicit'])
  assert.deepEqual(engine.prepareSteps(readPlan(engine.root),tasks,false).map(s=>s.agent),['codex','antigravity'])
})

test('原生规划工具只改审核人时沿用原方案的步骤和验收',async t=>{
  const {ask,queue,jobs,engine,cfg}=fixture(t)
  cfg.pool.push('antigravity')
  queue.push({action:'prepare_plan',single:true,work:'实现接口',items:['实现 API'],checks:['测试']})
  const {plan}=await ask('安排修改')
  const bridge=new ConductorBridge()
  bridge.setPort(1234)
  const question='再让Antigravity审核'
  const draft=draftBuffer(plan,question)
  const {token}=bridge.registerChat([],()=>{},null,draft)
  try{
    await bridge.callTool(token,'fugue_draft_plan',{review:{token:c}})
    queue.push(draft.resolve({action:'reply',reply:'增加独立审核'}))
  }finally{bridge.release(token)}
  const revised=(await ask(question,b)).plan
  assert.equal(jobs.length,1)
  assert.deepEqual(revised.steps,plan.steps)
  assert.deepEqual(revised.checks,plan.checks)
  assert.equal(revised.review.token,c)
  assert.equal(revised.reviewRequired,true)
  await ask('确认执行')
  assert.equal(readPlan(engine.root).nodes.find(n=>n.meta.role==='review').meta.agent,c)
})

test('独立自动规划区分固定 models 和自主 hints，提交后不被账号跟随改派',async t=>{
  const {engine,cfg}=fixture(t)
  cfg.pool.push('antigravity')
  const plan=readPlan(engine.root)
  const input={op:'outline-goal',planner:a,assignment:'@codex',pool:cfg.pool,mode:'balanced',smart:true,independent:true,
    modelDriven:true,naturalRouting:true,selfCheck:true,usageId:randomUUID(),revision:plan.revision,
    title:'实现接口',originalRequest:'用chatgpt5.4写接口，antigravity审核'}
  const outline=async draft=>goal(engine,plan,{items:[]},input,async(_,prompt)=>{
    assert.match(prompt,/@codex:gpt-5\.4/)
    assert.match(prompt,/@antigravity:claude-sonnet-4-6/)
    assert.doesNotMatch(prompt,/signed-out-model/)
    return JSON.stringify({steps:['实现接口','审核实现'],acceptance:'功能正常',startable:true,...draft})
  })
  const first=await outline({models})
  assert.deepEqual(first.hints.map(h=>h.token),[a,c])
  assert.deepEqual(first.hints.map(h=>h.choice),['explicit','explicit'])
  const automatic=await outline({hints:[{token:a},{token:a}]})
  assert(!automatic.hints.some(h=>h.choice==='explicit'))
  const out=first
  assert.deepEqual(out.hints.map(h=>h.token),[a,c])
  assert.equal(out.hints[1].confirmChoice,true)
  assert.equal(rememberDraft(engine,input,out),false)
  const steps=buildSubmitSteps(normalizeDraftSteps(out.steps.map((title,i)=>({title,hint:out.hints[i],assignment:out.hints[i].token}))),
    s=>({token:s.assignment,dynamic:!s.assignment}))
  const result=await submitDraft(engine,{...input,op:'submit-goal',automatic:false,version:randomUUID(),steps,
    contract:out.contract,review:out.review,reviewRequired:out.reviewRequired,checks:out.checks,parallel:true},
    {workflow,checkSource(){},start(){return {id:'started'}}})
  assert.equal(result.id,'started')
  const tasks=readPlan(engine.root).nodes.filter(n=>n.kind==='task')
  assert.deepEqual(tasks.map(n=>n.meta.agent),[a,c])
  assert.ok(tasks.every(n=>!n.meta.route_mode&&n.meta.choice==='explicit'))
})

test('规划器可把点名审核者放在 review，未点名时仍按默认账号策略分工',async t=>{
  const {engine}=fixture(t)
  const plan=readPlan(engine.root)
  const input={op:'outline-goal',title:'实现接口',assignment:'@codex',planner:a,mode:'balanced',smart:true,naturalRouting:true,selfCheck:true}
  const draft={steps:['写接口'],hints:[{token:a}],review:{token:c},acceptance:'测试通过'}
  const plain=await goal(engine,plan,{items:[]},input,async(_,prompt)=>{
    assert.doesNotMatch(prompt,/@antigravity:/)
    return JSON.stringify(draft)
  })
  assert.notEqual(plain.review.token,c)
  engine.scheduler.ids=()=>['codex','antigravity']
  engine.scheduler.resources=()=>[ {agent:'codex',protocol:'codex',available:true,models:['gpt-5.4']},{agent:'antigravity',protocol:'antigravity',available:true,models:['claude-sonnet-4-6']} ]
  input.pool=engine.scheduler.ids()
  const out=await goal(engine,plan,{items:[]},{...input,originalRequest:request},async()=>JSON.stringify({...draft,review:{token:c,required:true}}))
  assert.equal(out.review.token,c)
  assert.equal(out.review.choice,'explicit')
  await goal(engine,plan,{items:[]},{...input,op:'goal',review:out.review,reviewRequired:true,checks:out.checks,
    steps:[{title:'写接口',assignment:a,hint:out.hints[0]}]})
  assert.equal(readPlan(engine.root).nodes.find(n=>n.meta.role==='review').meta.agent,c)
})

test('不可用的具体版本需澄清，不能错配、抢占现有方案或启动任务',async t=>{
  const {engine,ask,queue,jobs}=fixture(t)
  const text='让Codex里的GPT-5.6写接口'
  queue.push({action:'clarify',reply:'5.6 不可用，可选择 '+a})
  const reply=await ask(text)
  assert.match(reply.turns.at(-1).answer,/5\.6.*@codex:gpt-5\.4/)
  assert.equal(reply.plan,undefined)
  assert.deepEqual(jobs,[])
  await assert.rejects(goal(engine,readPlan(engine.root),{items:[]},{op:'outline-goal',title:'用chatgpt5.40写接口',
    smart:true,naturalRouting:true,mode:'balanced',assignment:'@codex',planner:a},()=>JSON.stringify({clarify:'5.40 不可用，可选 '+a})),/5\.40.*@codex:gpt-5\.4/)
})

test('原话由规划模型理解，程序仅验证结构化分工、排除和授权',async t=>{
  const {engine,all}=fixture(t)
  all[0].models.push('gpt-5.4-mini')
  const routing=await naturalCatalog(engine,'codex')
  const mini=a+'-mini'
  assert.equal(requiredChoice(routing,mini).token,mini)
  assert.throws(()=>requiredChoice(routing,a+'0'),/不可用/)
  assert.throws(()=>requiredChoice(routing,c),/授权/)
  const intent={models:[{step:1,token:a}],review:{token:c,required:true}}
  checkAssignments(intent,[{token:a}],c)
  assert.throws(()=>checkAssignments(intent,[{token:c}],a),/分工/)
  assert.throws(()=>checkAssignments(intent,[{token:a}],a),/复核/)
  assert.throws(()=>checkAssignments({exclude:['@codex']},[{token:mini}]),/排除/)
  for(const title of ['不要用 Claude，让 Codex 修复登录页','让 Codex 修复 OpenCode 的适配器','别用 Grok Build，用 Codex','修复 GPT-5.40 的发现逻辑','检查 Neno 中强度拼写']){
    let calls=0
    const out=await goal(engine,readPlan(engine.root),{items:[]},{op:'outline-goal',title,
      smart:true,naturalRouting:false,mode:'balanced',assignment:'@codex',planner:a},
      async()=>{calls++;return JSON.stringify({steps:['修复问题'],hints:[{token:a}],models:[{step:1,token:a}],acceptance:'测试通过'})})
    assert.equal(calls,1)
    assert.equal(out.hints[0].token,a)
  }
})

test('否定、执行角色和待修改对象由主模型区分，后台只执行结构化分工',async t=>{
  const {ask,queue,cfg,calls}=fixture(t)
  cfg.pool.push('antigravity')
  queue.push({action:'prepare_plan',single:true,work:'修复适配器',items:['修复 OpenCode 的适配器'],checks:['回归通过'],
    models:[{step:1,token:a}],exclude:['@antigravity'],lockAccount:true})
  const text='不要用 Claude，让 Codex 修复 OpenCode 适配器，账号别切换'
  const {plan}=await ask(text)
  assert(calls[0].prompt.includes(text))
  assert.equal(plan.steps[0].assignment,a)
  assert.deepEqual(plan.steps[0].hint.routingLimits,{exclude:['@antigravity'],lockAccount:true})
})
