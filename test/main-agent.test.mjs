import test from 'node:test'
import {executionReadOnly} from '../lib/orchestration.mjs'
import {readiness} from '../lib/acceptance.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {projectReader,projectActions} from '../lib/project-reader.mjs'
import {guidance} from '../lib/guidance.mjs'
import {discussionService} from '../lib/discussions.mjs'
import {readPlan} from '../lib/outline.mjs'
import {goal,maxSteps} from '../lib/goals.mjs'
import {ConductorBridge,shouldEnableConductor} from '../lib/mcp.mjs'
import {Engine} from '../lib/engine.mjs'

import {mayAutoStart} from '../lib/agent-dialog.mjs'

test('并行和串行自检沿用授权范围，标题中的问题不覆盖写入任务',()=>{
  const title='新增 source-check.md，说明项目对话如何核实当前实现。'
  const step={selfCheck:true,goal:'docs',node:{title,meta:{}}}
  assert.equal(executionReadOnly({},step,title),false)
  assert.equal(executionReadOnly({readOnlyRun:true},step,title),true)
  assert.equal(executionReadOnly({readOnlyDirect:true},step,title),true)
  assert.equal(executionReadOnly({},{...step,readOnly:true},title),true)
  assert.equal(executionReadOnly({},{...step,node:{meta:{readonly:'1'}}},title),true)
  assert.equal(executionReadOnly({},{...step,selfCheck:false},'只读检查'),false)
  assert.equal(readiness('这一步未能完成：当前环境对工作区是只读的，无法创建文件。'),undefined)
  assert.match(readiness('HANDOFF {"status":"blocked"}').stop,/受阻/)
  assert.equal(readiness('已完成只读权限说明。'),undefined)
})

function project(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-main-agent-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  const write=(name,text)=>fs.writeFileSync(path.join(root,name),text)
  fs.mkdirSync(path.join(root,'lib'))
  fs.mkdirSync(path.join(root,'.agent-runs'))
  write('PLAN.md','# Demo\n')
  write('lib/auth.js','// config\nexport const enabled = true\n')
  const config={planner:'@codex:mini~medium',plannerOwner:'codex',mode:'balanced',expensive:'allow'}
  const resource={agent:'codex',available:true,protocol:'codex',models:['mini','standard'],preferredModel:'standard'}
  const engine=new Engine(root,()=>{},{codex:{protocol:'codex',command:process.execPath,models:resource.models}})
  engine.scheduler={ids:()=>['codex'],settings:()=>config,planner:()=>config.planner,resources:()=>[resource],refresh:async()=>{},select:()=>{}}
  const db={items:[]}
  const spec={op:'outline-goal',assignment:'@codex',smart:true,mode:'balanced',selfCheck:true,planner:config.planner,title:'修复首页按钮间距'}
  const output={steps:[spec.title],hints:[{token:config.planner,level:'medium',domain:'ui',reason:'保留上下文'}],acceptance:'检查首页'}
  const run=(options={},respond=async()=>JSON.stringify(output),ticket={})=>
    goal(engine,readPlan(root),db,{...spec,...options},respond,ticket)
  return {root,write,engine,config,resource,run,output}
}
const submit=d=>({op:'goal',steps:d.steps.map((title,i)=>({title,hint:d.hints[i],assignment:d.hints[i].token,dynamic:true})),acceptance:d.acceptance,review:d.review,reviewRequired:d.reviewRequired})

test('无历史时提供目录线索，普通目录和 Git 查询均只读取当前项目的真实文件',t=>{
  const {root,write}=project(t)
  for(const q of ['请依据最新源码分析模型分工','说说这个项目的现状','依据当前代码分析']){
    assert.match(guidance(root,q),/lib/)
  }
  const query=projectReader(root)
  assert.ok(query('git_status').error)
  assert.equal(query('read_file',{path:'lib/auth.js',start:2,count:1}).lines[0],'2 export const enabled = true')
  const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,stdio:'pipe'})
  git('init','-q')
  write('.gitignore','ignore.txt\n')
  git('add','lib/auth.js','.gitignore')
  git('-c','user.email=demo@example.org','-c','user.name=Demo','commit','-qm','initial')
  write('lib/auth.js','// new\nexport const enabled = false\n')
  write('lib/untouched.js','export const current = 73\n')
  write('ignore.txt','leakThis')
  for(const file of ['.env.local','credentials.json','auth.json','.agent-runs/log.txt','private.key'])write(file,'leakThis')
  write('blob.bin',Buffer.from([0,1,2]))
  write('large.js','z'.repeat(1024*1024+1))
  fs.linkSync(path.join(root,'ignore.txt'),path.join(root,'linked.txt'))
  for(const name of ['.env.local','.git/config','credentials.json','auth.json','.agent-runs/log.txt','private.key','ignore.txt','linked.txt','blob.bin','large.js','../PLAN.md','C:/tmp/data','lib\\auth.js','lib/../PLAN.md',':(glob)**']){
    for(const op of ['read_file','git_diff'])assert.ok(query(op,{path:name}).error,op+' '+name)
  }
  assert.deepEqual(query('search_code',{query:'leakThis'}).matches,[])
  assert.deepEqual(query('search_code',{query:'enabled = false'}).matches,[{path:'lib/auth.js',line:2,text:'export const enabled = false'}])
  assert.ok(query('list_files',{query:'untouched'}).files.includes('lib/untouched.js'))
  assert.match(query('git_diff',{path:'lib/auth.js'}).lines.join('\n'),/\+export const enabled = false/)
  const sub=projectReader(path.join(root,'lib'))
  assert.deepEqual(sub('git_status').changes.sort(),[' M auth.js','?? untouched.js'])
  assert.doesNotMatch(sub('git_diff',{path:'auth.js'}).lines.join('\n'),/lib\//)
  assert.throws(()=>query('write_file',{}))
  assert.ok(query('read_file',{path:'PLAN.md',start:0}).error)
})

test('只在开启预取的全新自主任务预查源码，问答、禁止读取和关闭自主执行时不附加正文',async t=>{
  const {engine,config,write}=project(t)
  engine.conductor=new ConductorBridge()
  engine.conductor.setPort(4301)
  write('lib/options.js','export const listLayout = "distinct-marker"')
  write('.env.js','export const listLayout = "secret-never-send"')
  write('lib/sample.js','export const sampleWidth = "unrelated"')
  let db,prompt
  const send=discussionService({load:()=>structuredClone(db),save:(_,v)=>db=structuredClone(v),
    suggest:async(_,s)=>{prompt=s;return '收到。'}})
  const run=async(text,autoExecute=true,prefetch=false)=>{
    config.autoExecute=autoExecute
    const result=await send(engine,{op:'message',text,prefetch,planner:config.planner})
    assert.ok(!result.automatic&&!result.autoVersion)
    assert.doesNotMatch(JSON.stringify(result.thread),/distinct-marker|secret-never-send/)
    return prompt
  }
  const task='请调整 listLayout 的默认值'
  assert.doesNotMatch(await run(task,false),/distinct-marker/)
  assert.doesNotMatch(await run('listLayout 的默认值是什么？'),/distinct-marker/)
  assert.doesNotMatch(await run(task+'，不要读取源码'),/distinct-marker/)
  assert.match(await run(task,true,true),/distinct-marker/)
  assert.doesNotMatch(prompt,/secret-never-send|unrelated/)
})

test('连续对话在空历史中查询四次以上并按行续读。自执行沿用定位，不再调用规划模型',async t=>{
  const {engine,config,run,root}=project(t)
  const queries=[{action:'list_tasks'},{action:'recall_memory',query:'enabled'},{action:'list_files'},{action:'search_code',query:'enabled'},
    {action:'read_file',path:'lib/auth.js',start:1,count:1},{action:'read_file',path:'lib/auth.js',start:2,count:1}]
  const question='首页布局错乱，帮我修一下'
  const reply={action:'execute_plan',request:question,contract:{files:['src/clock.mjs'],commands:['npm test'],delivery:''},single:true,executor:'self',reply:'调整首页布局并验证。',work:'修复首页布局',items:['修正按钮间距'],checks:['窄屏没有遮挡']}
  let db,calls=0,starts=0
  const schedule=discussionService({load:()=>structuredClone(db),save:(_,value)=>db=structuredClone(value),
    suggest:async(_,text)=>{
      calls++
      if(queries.length)return JSON.stringify(queries.shift())
      if(calls===7){
        assert.match(text,/2 export const enabled = true/)
        return '当前开关开启，见 lib/auth.js:2。'
      }
      return JSON.stringify(reply)
    },
    workflow:(_,options,ticket)=>run(options,async()=>assert.fail('单任务不应再次请求规划'),ticket),
    start:async()=>{starts++;return {id:'mock'}}})
  const send=b=>schedule(engine,{op:'message',continuous:true,planner:config.planner,...b})
  const first=await send({text:'现在这个功能开启了吗？',key:'inspect'})
  assert.match(first.thread.turns.at(-1).answer,/auth.js:2/)
  assert.equal(first.thread.plan,undefined)
  assert.equal(readPlan(root).nodes.filter(n=>n.kind==='task').length,0)
  config.autoExecute=true
  const turn={text:question,key:'fix',id:first.thread.id}
  const plan=await send(turn)
  assert.ok(plan.autoVersion)
  const [worker]=plan.thread.plan.steps
  assert.equal(worker.hint.token,config.planner)
  assert.equal(worker.hint.locations[0]?.file,'lib/auth.js')
  assert.deepEqual(worker.hint.locations[0].lines,[2,1])
  assert.equal(plan.thread.plan.discussionIds.length,1)
  const commit={...turn,version:plan.autoVersion,autoVersion:plan.autoVersion}
  await send(commit)
  await assert.rejects(send(commit))
  assert.equal(starts,1)
  assert.equal(calls,8)
  assert.equal(readPlan(root).nodes.filter(n=>n.kind==='task').length,1)
})

test('输入区由原生主 Agent 提议局部修复，本地不丢弃方案、不擅自启动',async t=>{
  const {engine,config,run}=project(t)
  config.autoExecute=true
  const question='现在授权修复上轮的问题。只能改 src/clock.mjs 和新增 test/clock-regression.test.mjs，不改既有测试和其他文件。不能改变传入数组。'
  const reply={action:'execute_plan',request:question,contract:{files:['src/clock.mjs'],commands:['npm test'],delivery:''},single:true,executor:'self',reply:'核对并修复计时。',work:'修复计时',items:['补充回归测试'],checks:['运行 npm test']}
  let db
  const service=discussionService({load:()=>structuredClone(db),save:(_,value)=>db=structuredClone(value),
    suggest:async()=>JSON.stringify(reply),
    workflow:(_,options,ticket)=>run(options,async()=>assert.fail('无需额外规划'),ticket),
    start:async()=>assert.fail('不得跳过启动授权')})
  const result=await service(engine,{op:'message',composerAccess:true,continuous:true,planner:config.planner,text:question,key:'scope'})
  assert.equal(result.thread.plan.originalRequest,question)
  assert.deepEqual(result.thread.plan.contract,reply.contract)
  assert.equal(result.thread.plan.readOnly,false)
  assert.equal(result.autoVersion,result.thread.plan.version)
  assert.ok(result.autoVersion&&!result.link)
})

test('独立任务通过兼容查询核实源码并保留主 Agent 分工，不强制额外规划',async t=>{
  const {run,config,output}=project(t)
  let calls=0
  const draft=await run({modelDriven:true,title:'修复首页，可以自己完成或者委派给其他模型'},async(_,prompt)=>{
    if(++calls===1)return JSON.stringify({action:'read_file',path:'lib/auth.js'})
    assert.match(prompt,/2 export const enabled = true/)
    return JSON.stringify(output)
  })
  assert.equal(calls,2)
  assert.equal(draft.allowDelegation,undefined)
  assert.equal(draft.hints[0].token,config.planner)
  assert.equal(draft.hints[0].locations[0].file,'lib/auth.js')
  assert.deepEqual(draft.hints[0].locations[0].lines,[1,2])
})

test('授权不足时只能读取信息，撤回授权后已打开的动态工具也会失效',async t=>{
  const {engine,config,root}=project(t)
  const bridge=new ConductorBridge()
  bridge.setPort(4301)
  const read=projectReader(root)
  const source=bridge.registerChat(projectActions,d=>read(d.action,d),{})
  const tools=async s=>(await bridge.handleRpc(s.token,{id:1,method:'tools/list'})).result.tools.map(x=>x.name)
  assert.equal((await tools(source)).length,5)
  assert.ok((await bridge.callTool(source.token,'fugue_read_file',{path:'lib/auth.js'})).lines.length)
  await assert.rejects(bridge.callTool(source.token,'fugue_dispatch_subtask',{}))
  const step={agent:'codex',goal:'g',modern:true,conductor:true,subtaskCap:2,routing:{pool:['codex'],mode:'balanced',owner:'codex'}}
  const run={steps:[step],snapshots:[],title:'优化页面'}
  const session=bridge.register(engine,run,step,{insights:true})
  const info=['fugue_quota_pool','fugue_recall_memory']
  assert.deepEqual((await tools(session)).sort(),info)
  config.maxSubtasks=8
  assert.deepEqual((await tools(session)).sort(),info)
  const active=bridge.register(engine,run,step,{insights:true})
  assert.ok((await tools(active)).includes('fugue_dispatch_subtask'))
  const quota=()=>bridge.callTool(active.token,'fugue_quota_pool')
  assert.equal((await quota()).subtasksRemaining,2)
  config.subtaskTokens=100
  run.dynamicSubtasks=[{index:0,tokens:100,meter:[{}]}]
  assert.equal((await quota()).subtasksRemaining,0)
  await assert.rejects(bridge.callTool(active.token,'fugue_dispatch_subtask',{title:'x',prompt:'x'}),/预算/)
  run.dynamicSubtasks[0].tokens=40
  assert.equal((await quota()).subtasksRemaining,1)
  engine.scheduler.ids=()=>[]
  assert.deepEqual((await quota()).accounts,[])
  await assert.rejects(bridge.callTool(active.token,'fugue_dispatch_subtask',{title:'x',prompt:'x',target:'@codex:mini'}),/授权池/)
  config.maxSubtasks=0
  assert.deepEqual((await tools(active)).sort(),info)
  assert.equal((await quota()).subtasksRemaining,0)
  await assert.rejects(bridge.callTool(active.token,'fugue_dispatch_subtask',{title:'x',prompt:'x'}),/不允许/)
  for(const s of [active,session,source])bridge.release(s.token)
})

test('按用户请求禁用委派时锁定主 Agent，禁止并行只影响调度方式',async t=>{
  const {run,output,engine,root,config}=project(t)
  config.maxSubtasks=2
  const title='修复首页，独立完成别找其它模型'
  const other=async()=>JSON.stringify({...output,hints:[{token:'@codex:standard',level:'medium'}]})
  const plan=await run({title,selfOnly:true},other)
  assert.equal(plan.hints[0].token,config.planner)
  assert.equal(plan.allowDelegation,false)
  await run({...submit(plan),title,selfOnly:true})
  const saved=readPlan(root)
  const [worker]=engine.prepareSteps(saved,saved.nodes.filter(n=>n.kind==='task'),false)
  assert.equal(worker.routing.locked,true)
  assert.equal(shouldEnableConductor(engine,{title},worker),false)
  const serial=await run({title:'修复首页，不要并行',parallel:false},other)
  assert.equal(serial.parallel,false)
  assert.equal(serial.hints[0].token,'@codex:standard')
  assert.equal(serial.allowDelegation,undefined)
})

test('复核由结构化选择和主 Agent 建议控制，跨模型要求不可降级',async t=>{
  const {run,output,resource,config}=project(t)
  const base=await run()
  assert.equal(base.review?.token,'')
  assert.equal(base.hints[0].token,config.planner)
  const proposal=await run({},async()=>JSON.stringify({...output,review:{token:'@codex:standard',reason:'核对浏览器兼容性'}}))
  assert.equal(proposal.reviewRequired,false)
  assert.equal(proposal.review.token,"@codex:standard")
  assert.equal(proposal.reviewSource,'agent')
  for(const spec of [{title:'实现支付鉴权模块'},{mode:'quality'},{title:'请用另一个模型复核'}]){
    assert.equal((await run(spec)).review.token,'')
    spec.distinctReviewer=true
    const draft=await run(spec)
    assert.match(draft.review.token,/standard/)
    await assert.rejects(run({...spec,...submit(draft),reviewer:config.planner,reviewChosen:true}),/不同/)
  }
  resource.models=['mini']
  await assert.rejects(run({mode:'quality',distinctReviewer:true}),/不同模型/)
})

test('主 Agent 提议独立复核时复用已完整的单步方案，保留独立复核且不按标题升级',async t=>{
  const {run,config,output}=project(t)
  const brief={change:'修复首页按钮间距',work:'调整按钮样式',items:['检查间距'],checks:['核对按钮样式']}
  const spec={brief,reviewRequired:true,executor:config.planner}
  const plan=await run(spec,()=>assert.fail('不应重复规划'))
  assert.equal(plan.fromBrief,true)
  assert.equal(plan.reviewRequired,true)
  assert.equal(plan.reviewSource,'agent')
  assert.ok(plan.review.token)
  assert.equal(plan.hints[0].token,config.planner)
  let calls=0
  const high=await run({...spec,title:'实现支付鉴权模块'},async()=>{calls++;return JSON.stringify(output)})
  assert.equal(calls,0)
  assert.equal(high.reviewRequired,true)
  assert.equal(high.review.token,plan.review.token)
})

test('正式规划容纳 9 至 30 步，超限不重试、不删减，结构化重试声明相同上限',async t=>{
  const {run,output}=project(t)
  for(const count of [9,maxSteps,maxSteps+1]){
    let calls=0
    const plan=run({},async()=>{
      calls++
      return JSON.stringify({...output,steps:Array.from({length:count},(_,i)=>'调整模块 '+i),
        hints:Array.from({length:count},()=>({...output.hints[0],dependsOn:[]}))})
    })
    if(count>maxSteps)await assert.rejects(plan,/最多 30 步/)
    else {
      const result=await plan
      assert.equal(result.steps.length,1)
      assert.deepEqual(result.hints[0].workItems.filter(v=>v.startsWith('调整模块 ')),Array.from({length:count},(_,i)=>'调整模块 '+i))
    }
    assert.equal(calls,1)
  }
  let calls=0
  await run({},async(...args)=>{
    if(++calls===1)return 'invalid'
    assert.equal(args[6].outputSchema.properties.steps.maxItems,maxSteps)
    return JSON.stringify(output)
  })
  assert.equal(calls,2)
})

test('主 Agent 通过工具提交多步草案时只请求一次模型，保留前置关系',async t=>{
  const {engine,config,run}=project(t)
  let buffer,calls=0,db
  engine.conductor={url:'fixture',registerChat(_tools,_lookup,_ticket,draft){buffer=draft;return {token:'once'}},release(){}}
  const send=discussionService({
    load:()=>structuredClone(db),save:(_,value)=>db=structuredClone(value),
    suggest:async()=>{
      calls++
      buffer.stage({label:'改进首页',steps:[{title:'调整按钮',items:['修正间距'],dependsOn:[]},
        {title:'测试按钮',items:['检查窄屏'],dependsOn:[0]}],checks:['点击无异常']})
      return '先调整按钮，再验证交互。'
    },
    workflow:(_,options,ticket)=>run(options,()=>assert.fail('多步方案不应二次规划'),ticket)
  })
  const {thread}=await send(engine,{op:'message',continuous:true,text:'改进首页，先给出方案',planner:config.planner,key:'plan'})
  assert.equal(calls,1)
  assert.equal(thread.plan.steps.length,1)
  assert.equal(thread.plan.steps[0].hint.token,config.planner)
  assert.deepEqual(thread.plan.steps[0].hint.workItems,['调整按钮','修正间距','测试按钮','检查窄屏'])
})

test('规划样例、结构化字段和普通文本规划保留同一份可启动标记和交付清单',async t=>{
  const {planSchema}=await import('../lib/goals.mjs')
  const {run,output}=project(t)
  const contract={files:['.github/workflows/ci.yml'],commands:['npm run lint && npm test'],delivery:'zip'}
  const schema=planSchema(true,false)
  const plan=await run({},async(_,prompt)=>{
    const example=JSON.parse(prompt.match(/格式 (\{[^\n]+\})/)[1])
    assert.deepEqual(Object.keys(example).sort(),[...schema.required].sort())
    assert.deepEqual(Object.keys(example.hints[0]).sort(),[...schema.properties.hints.items.required].sort())
    assert.deepEqual(Object.keys(example.contract).sort(),['allowedPaths','commands','delivery','files'])
    assert.equal(example.startable,false)
    return JSON.stringify({...output,startable:true,contract})
  })
  assert.equal(plan.startable,true)
  assert.deepEqual(plan.contract,contract)
})

test('主 Agent 可以直接提交含目录、通配符的旧版修改范围',async t=>{
  const {engine,config,run,root}=project(t)
  config.autoExecute=true
  const question='现在执行，只能修改 cli.mjs、src/ 和 test/*.test.mjs。'
  const files=['cli.mjs','src/','test/*.test.mjs']
  const reply={action:'execute_plan',request:question,contract:{files,commands:['npm test'],delivery:''},
    single:true,executor:'self',reply:'核对接口并修复。',work:'修复接口',items:['补充回归测试'],checks:['npm test']}
  let db
  const service=discussionService({load:()=>structuredClone(db),save:(_,value)=>db=structuredClone(value),
    suggest:async()=>JSON.stringify(reply),workflow:(_,options,ticket)=>run(options,async()=>assert.fail('无需重新规划'),ticket),
    start:async()=>({id:'range-started'})})
  const request={op:'message',composerAccess:true,continuous:true,planner:config.planner,text:question,key:'range'}
  const result=await service(engine,request)
  assert.deepEqual(result.thread.plan.contract.allowedPaths,files)
  assert.equal(result.autoVersion,result.thread.plan.version)
  assert.ok(result.autoVersion)
  const launched=await service(engine,{...request,id:result.thread.id,version:result.autoVersion,autoVersion:result.autoVersion})
  assert.equal(launched.link.run,'range-started')
  const goal=readPlan(root).nodes.find(n=>n.meta.goal)
  const {decodeContract}=await import('../lib/verification/contract.mjs')
  assert.deepEqual(decodeContract(goal.meta.contract).allowedPaths,files)
})

test('非法清单保留草案和字段下标，修正前不能确认或自动执行',async t=>{
  const {engine,config,run}=project(t)
  config.autoExecute=true
  const question='现在修复接口，改动范围仅限 src/，完成后验证。'
  const reply={action:'execute_plan',request:question,contract:{allowedPaths:['src/','../invalid']},
    single:true,executor:'self',reply:'按范围核对并修复。',work:'修复接口',items:['检查接口'],checks:['npm test']}
  let db
  const service=discussionService({load:()=>structuredClone(db),save:(_,value)=>db=structuredClone(value),
    suggest:async()=>JSON.stringify(reply),workflow:(_,options,ticket)=>run(options,async()=>assert.fail('无需重新规划'),ticket)})
  const send=(text,key,id)=>service(engine,{op:'message',composerAccess:true,continuous:true,planner:config.planner,text,key,id,version:db?.threads[0].plan?.version})
  const {thread,autoVersion}=await send(question,'bad')
  assert.equal(autoVersion,undefined)
  assert.equal(thread.plan.blocked,true)
  assert.match(thread.plan.contractIssue,/allowedPaths\[1\]/)
  assert.equal(thread.plan.steps[0].title,'修复接口')
  assert.deepEqual(thread.plan.checks,['npm test'])
  await assert.rejects(send('确认执行','confirm',thread.id),/allowedPaths\[1\]/)
  reply.action='update_plan'
  reply.contract={allowedPaths:['src/'],commands:['npm test']}
  const fixed=await send('修正范围为 src/','fix',thread.id)
  assert.equal(fixed.thread.plan.blocked,false)
  assert.deepEqual(fixed.thread.plan.contract.allowedPaths,['src/'])
})

test('清单与委派分离，授权数量、执行模型及最终验收由主 Agent 保持',async t=>{
  const {root,config,run,engine}=project(t)
  const brief={work:'实现两个模块',steps:[
    {title:'界面',items:['可键盘操作'],executor:'@codex:standard~high',reason:'独立处理界面',dependsOn:[]},
    {title:'后端',items:['保留兼容性'],dependsOn:[]}
  ],checks:['运行相关测试']}
  const solo=await run({brief})
  assert.deepEqual(solo.hints.map(h=>h.token),[config.planner])
  assert.deepEqual(solo.hints[0].workItems,['界面','可键盘操作','后端','保留兼容性'])
  config.maxSubtasks=2
  const plan=await run({brief})
  assert.deepEqual(plan.hints.map(h=>h.token),['@codex:standard~high',config.planner,config.planner])
  assert.deepEqual(plan.hints[2].dependsOn,[0,1])
  assert.ok(plan.hints[2].lead)
  config.maxSubtasks=0
  await assert.rejects(run(submit(plan)),/委派权限/)
  config.maxSubtasks=2
  await run(submit(plan))
  const saved=readPlan(root)
  const steps=engine.prepareSteps(saved,saved.nodes.filter(n=>n.kind==='task'),false)
  assert.deepEqual(steps.map(s=>s.conductor),[false,false,true])
  assert.equal(steps.at(-1).subtaskCap,1)
  assert.match(steps.at(-1).prompt,/本任务的主 Agent/)
  assert.doesNotMatch(steps[0].prompt,/本任务的主 Agent/)
})
test('主 Agent 清单遵守前置关系，拒绝丢失和循环依赖',async()=>{
  const {leadPlan}=await import('../lib/main-agent.mjs')
  const own=(...deps)=>leadPlan(deps.map((d,i)=>({title:String(i),hint:{dependsOn:d}})),{lead:'@a:m',title:'任务'})
  assert.deepEqual(own([1],[])[0].hint.items,['1','0'])
  assert.throws(()=>own([1],[0]),/循环/)
  assert.throws(()=>own([4]),/无效/)
})
