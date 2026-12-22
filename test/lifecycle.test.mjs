import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import {readIntent} from '../lib/intent.mjs'
import {localDraft} from '../lib/local-draft.mjs'
import {Engine} from '../lib/engine.mjs'
import {readPlan} from '../lib/outline.mjs'
import {deliveryHistory} from '../lib/delivery-cost.mjs'
import {validateFiles} from '../lib/validation.mjs'
import * as repo from '../lib/git.mjs'

function fixture(t) {
  const tmp=fs.realpathSync(os.tmpdir())
  const root=fs.realpathSync(fs.mkdtempSync(path.join(tmp,'fugue-cycle-')))
  assert.equal(path.dirname(root),tmp)
  t.after(()=>{
    if(fs.realpathSync(root)===root&&path.basename(root).startsWith('fugue-cycle-'))
      fs.rmSync(root,{recursive:true,force:true,maxRetries:5})
  })
  const put=(name,body)=>fs.writeFileSync(path.join(root,name),body)
  put('PLAN.md','# Demo\n')
  return {root,put,g:(...args)=>repo.git(root,args)}
}

test('询问与明确实施区分，提问不走本地改写',()=>{
  for(const s of ['可以帮我再深入分析一下现在的整个主流程看看还有哪些值得优化的地方，不只包括上面提到的','你觉得 README.md 的文案还有哪些值得优化的地方？','README.md 的标题需要修改吗？','帮我看看怎么优化页面','请评估一下这个方案','如何修改项目的标题？','先不要实际改动']){
    assert.equal(readIntent(s),true,s)
    assert.equal(localDraft({title:s}),undefined,s)
  }
  for(const s of ['就按你之前的优化建议全部执行','先分析再修改 README.md','看看哪些问题，分析完帮我直接修复','请帮我优化一下','按你刚才的方案落实 P0 到 P2','能帮我把 README.md 的标题改成应用吗？','检查 a.js 然后修复错误']){
    assert.equal(readIntent(s,true),false,s)
  }
})
test('直接派发的后续行可以限制权限，引用正文不改变权限',t=>{
  const {root}=fixture(t), e=new Engine(root,()=>{})
  let read
  e.start=(line,rev,opt)=>{
    const p=readPlan(root)
    read=!!e.prepareSteps(p,[p.nodes.find(x=>x.line===line)],false,false,opt.readOnly)[0].readOnly
    return {status:'probe'}
  }
  for(const [title,want] of [['评估页面\n先别动代码',true],['实现建议\n引用成果（仅供参考，不扩展当前授权）\n只读分析',false]]){
    e.dispatch({task:'@codex '+title,requestId:randomUUID()})
    assert.equal(read,want)
  }
})
test('恢复调整与用户补充时保留中断指令与后续队列',()=>{
  for(const kind of ['adjust','supplement','steer','quota','upgrade']){
    const last={kind,index:0,user:'追加',prompt:'完整上下文',resumeInput:'仅修复标题',queue:['再测试'],adjustment:{tasks:['标题']}}
    const r={id:'1',status:'interrupted',index:0,steps:[{}],snapshots:[last]}
    let called
    Engine.prototype.action.call({runs:new Map([['1',r]]),live:new Map(),execute:(...args)=>called=args},'1','resume')
    assert.equal(called[1],last.resumeInput)
    assert.equal(called[3],kind)
    if(kind==='adjust')assert.deepEqual(r.steps[0].pendingAdjustment,last.adjustment)
    assert.deepEqual(called[5],['再测试'])
  }
})
test('坏历史记录不能阻止启动',t=>{
  const {root,put}=fixture(t),id=randomUUID()
  fs.mkdirSync(path.join(root,'.agent-runs/runs',id),{recursive:true})
  put('.agent-runs/runs/'+id+'/run.json','{')
  const e=new Engine(root,()=>{})
  assert.equal(e.runs.size,0)
  assert.equal(e.skippedRuns,1)
})
test('等待验收只计消耗不记胜，撤销、额度受阻不影响质量',()=>{
  const sample=(status,other)=>Object.values(deliveryHistory([{status,...other,steps:[{goal:'g',node:{title:'修复文案'}}],snapshots:[{agent:'codex',model:'x',outcome:'ok',quotaCost:{windows:{weekly:{points:1}}}}]}]))[0]?.weekly
  assert.equal(sample('review_ready').wins,0)
  assert.equal(sample('merged').wins,1)
  assert.equal(sample('merged',{restored:1}),undefined)
  assert.equal(sample('blocked',{quotaWait:{}}),undefined)
})
test('文案替换、JSON 值检查不能只看新值存在或格式正确',t=>{
  const {root,put}=fixture(t)
  for(const [file,request,bad,good] of [
    ['a.txt','将「旧版」改为「新版」','旧版\n新版','新版\n新版'],
    ['config.json','将 config.json 中的 port 设置为 8080','{"port":80}','{"port":8080}']
  ]){
    put(file,bad)
    assert(validateFiles(root,request,[file]).some(c=>!c.ok),file)
    put(file,good)
    assert(validateFiles(root,request,[file]).every(c=>c.ok),file)
  }
})
test('同名文件变化与合入时依赖变化均可检测，无关改动放行',t=>{
  const {root,put,g}=fixture(t)
  g('init','-q','-b','main')
  g('config','user.name','Trial');g('config','user.email','trial@example.invalid')
  put('price.txt','10');put('docs.md','old')
  g('add','.');g('commit','-qm','initial')
  const r={branch:'main',base:g('rev-parse','HEAD'),title:'读取 price.txt 生成 total.txt',steps:[]}
  put('total.txt','40');g('add','total.txt')
  const tree=g('write-tree')
  g('restore','--staged','--worktree','total.txt')
  put('price.txt','11')
  const stamp=repo.sourceVersion(root,true)
  put('price.txt','12')
  assert.notEqual(repo.sourceVersion(root,true),stamp)
  g('add','price.txt');g('commit','-qm','price')
  assert.throws(()=>repo.merge(root,r,tree),/上游/)
  g('restore','--source='+r.base,'price.txt');put('docs.md','new')
  g('add','.');g('commit','-qm','docs')
  assert(repo.merge(root,r,tree))
})

import {priorityItems,requestedItems,referenceSet} from '../lib/results.mjs'
test('长报告按优先级复用，多个来源都保留结论，撤销后不再可引用',()=>{
  const text='## P0\n- 修复输入模式\n'+ '内容'.repeat(4100)+'\n## P1\n1. 调整动态调度\n## P2\n| 顺序 | 优化内容 |\n|---|---|\n|1|检查性能|\n'
  assert.equal(priorityItems(text).length,3)
  const runs=new Map(Array.from({length:6},(_,i)=>[i,{id:i,title:'任务'+i,status:'completed',steps:[{last:text+'结尾'+i}]}]))
  const r=referenceSet(runs,[0])
  assert.deepEqual(requestedItems(r,'只做 P2'),['P2 · 检查性能'])
  assert.equal(requestedItems(r,'按之前建议从 P0 到 P2 全部实施').length,3)
  assert.deepEqual(requestedItems(r,'跳过 P2，只做 P0'),[])
  const many=referenceSet(runs,[...runs.keys()])
  assert(many.body.length<=8000)
  for(const i of runs.keys())assert(many.body.includes('结尾'+i))
  runs.get(0).restored=true
  assert.throws(()=>referenceSet(runs,[0]),/撤销/)
})
test('常用修复、明确检查及单字段配置可以离线生成计划',()=>{
  for(const title of ['运行 npm test 并汇报结果','修复 main.js 中的 TypeError','将 config.json 中的 port 设置为 8080'])
    assert(localDraft({title}),title)
  for(const title of ['修复 main.js 和 lib.js 中的 TypeError','运行 npm test 然后发布','执行 npm test && npm publish'])
    assert(!localDraft({title}),title)
})

import {overview} from '../lib/run-index.mjs'
import {runReport} from '../lib/report.mjs'
test('历史索引按需加载，旧版或损坏索引能回退，原始正文不进入索引',t=>{
  const {root,put}=fixture(t),id=randomUUID()
  const dir='.agent-runs/runs/'+id
  fs.mkdirSync(path.join(root,dir),{recursive:true})
  const run={id,status:'completed',index:0,steps:[{node:{meta:{}},last:'only in full record'}],snapshots:[{reply:'only in full record'}]}
  put(dir+'/run.json',JSON.stringify(run))
  const open=()=>new Engine(root,()=>{},{},r=>({id:r.id,status:r.status,index:r.index}))
  const first=open()
  assert.equal(first.runs.get(id).steps[0].last,run.steps[0].last)
  const cold=open()
  assert.equal(overview([...cold.runs.values()][0]).id,id)
  assert(!fs.readFileSync(path.join(root,dir,'run.json.idx'),'utf8').includes('only in full record'))
  assert.equal(cold.runs.get(id).snapshots[0].reply,run.steps[0].last)
  assert(!overview(cold.runs.get(id)))
  put(dir+'/run.json.idx','{')
  assert.equal(open().runs.get(id).id,id)
  put(dir+'/run.json','{}')
  assert.equal(open().skippedRuns,1)
})
test('交付耗时包括用户等待，与模型时间分开，旧记录不伪造时长',()=>{
  const run={steps:[],submittedAt:10,firstFeedbackAt:22,readyAt:56,deliveredAt:90}
  const {firstFeedbackMs,readyMs,deliveryMs}=runReport(run)
  assert.deepEqual([firstFeedbackMs,readyMs,deliveryMs],[12,46,80])
  assert.equal(runReport({steps:[]}).deliveryMs,null)
})

import {autoPlan} from '../lib/auto-plan.mjs'
test('未配置规划模型时自动模式直接本地成稿，不额外请求模型',async t=>{
  const {root}=fixture(t)
  const engine={root,scheduler:{settings:()=>({autoExecute:true}),ids:()=>['codex'],hasCache:()=>true,refresh:async()=>{}}}
  const draft={title:'修复 main.js 中的 TypeError',assignment:'@codex',mode:'balanced',usageId:randomUUID()}
  let requests=0
  const result=await autoPlan(engine,{draft},{},{notify(){},workflow:async(e,b)=>{
    requests++
    if(b.op==='outline-goal'){
      assert(b.localOnly)
      return {local:true,steps:[b.title],hints:[{token:'@codex'}]}
    }
    assert.equal(b.op,'goal')
    return {line:1}
  },start:async()=>({id:'ok'})})
  assert.equal(result.id,'ok',result.error)
  assert.equal(requests,2)
})
test('异常重启恢复队列，不能将上一阶段的未发送内容带入下一步',()=>{
  const last={kind:'adjust',index:0,prompt:'上一步',queue:['上一轮的补充']}
  const r={id:'1',index:1,status:'interrupted',steps:[{},{}],snapshots:[last]}
  let called
  Engine.prototype.action.call({runs:new Map([['1',r]]),live:new Map(),execute:(...args)=>called=args},'1','resume')
  assert.equal(called[1],'')
  assert.equal(called[3],'')
  assert.equal(called[5],undefined)
})

test('从磁盘恢复中断补充指令，再单独执行一次排队要求',async t=>{
  const {root,put,g}=fixture(t)
  g('init','-q','-b','main')
  g('config','user.name','Trial');g('config','user.email','trial@example.invalid')
  put('PLAN.md','- @codex 修改标题\n')
  put('.gitignore','.agent-runs/\n')
  g('add','.');g('commit','-qm','initial')
  const agent=path.join(root,'.agent-runs','trial.cjs')
  const commands={codex:{command:process.execPath,args:[agent]}}
  const e=new Engine(root,()=>{},commands)
  put('.agent-runs/trial.cjs',[
    "let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>input+=s);process.stdin.on('end',()=>{",
    "const op=input.includes('执行排队要求')?'queue':input.includes('恢复最新补充')?'resume':'first'",
    "require('fs').appendFileSync('actions.txt',op+'\\n')",
    "console.log(JSON.stringify({type:'thread.started',thread_id:'local-trial'}))",
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已执行'}}))})"
  ].join('\n'))
  async function settle(r){
    const until=Date.now()+20000
    while(r.status==='running'&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,30))
    assert.equal(r.status,'review_ready',r.error)
  }
  const r=e.start(0,readPlan(root).revision)
  await settle(r)
  r.snapshots.push({index:0,kind:'supplement',user:'恢复最新补充',queue:['执行排队要求']})
  r.status='running'
  e.persist(r)
  const restarted=new Engine(root,()=>{},commands)
  const recovered=restarted.runs.get(r.id)
  assert.equal(recovered.status,'interrupted')
  restarted.action(r.id,'resume')
  await settle(recovered)
  assert.equal(fs.readFileSync(path.join(recovered.cwd,'actions.txt'),'utf8'),'first\nresume\nqueue\n')
})

import {localEvidence} from '../lib/acceptance.mjs'
import {runDirectory} from '../lib/run-index.mjs'
test('从只读分析转入执行时，复核只读，保留全局只读和禁止实施',()=>{
  for(const s of ['就按你之前的方案执行 P0，安排独立只读复核。仅允许改 report.txt，禁止联网、安装和提交。',
    '按之前的方案执行，最后只读检查一下。','帮我全部优化，完成后不要再修改代码，只做验收。','按 P0 到 P2 开发，禁止提交。'])
    assert.equal(readIntent(s,true),false,s)
  for(const s of ['完成后不要再修改代码，只做验收','只读检查一下','按之前的方案执行 P0，先别动代码，安排独立只读复核','能否按方案执行 P0？','只读分析，禁止执行'])
    assert.equal(readIntent(s),true,s)
})
test('执行和验收共享已确认的 P0，忽略其他目标和原始引用',t=>{
  const {root,put}=fixture(t)
  put('orders.csv','item,amount\npear,3\napple,2\npear,4\napple,1\n')
  put('report.txt','apple=3\npear=7\nTOTAL=10\n')
  const step={goal:'g',originalRequest:'按之前的方案执行 P0，安排独立只读复核。',criteria:['逐行核对，末行 TOTAL=总数'],
    node:{title:'P0 · 读取 orders.csv 按品名升序汇总生成 report.txt'},prompt:'参考：生成 a.txt'}
  const r={cwd:root,steps:[step,{goal:'x',node:{title:'生成 x.txt'}},{goal:'g',review:true,node:{title:'生成 y.txt'}}]}
  const evidence=localEvidence(r,step)
  assert.deepEqual(evidence.files,[{name:'report.txt',ok:true}])
  assert.equal(evidence.checks[0].ok,true)
  put('report.txt','TOTAL=11')
  assert.ok(localEvidence(r,step).issues.length)
})
test('只读任务冷启动恢复使用真实项目路径，写入任务仍在隔离区',t=>{
  const {root}=fixture(t)
  const e=new Engine(root,()=>{},{})
  const id=randomUUID(),record=path.join(e.dir,id,'run.json')
  fs.mkdirSync(path.dirname(record))
  fs.writeFileSync(record,JSON.stringify({id,index:0,status:'interrupted',readOnlyDirect:true,steps:[{node:{meta:{}}}]}))
  assert.equal(new Engine(root,()=>{},{}).runs.get(id).cwd,root)
  assert.equal(runDirectory(root,id,{}),path.join(root,'.agent-runs','worktrees',id))
})
test('冷启动恢复先刷新，同一次继续只启动剩余步骤，允许中途停止',async()=>{
  for(const stop of [true,false]){
    let release,called=0
    const r={id:'r',status:'interrupted',index:1,steps:[{last:'done'},{review:true,routing:{confirmed:'@codex'}}],snapshots:[{index:0}]}
    const e={runs:new Map([['r',r]]),live:new Map(),status:(r,s)=>r.status=s,
      scheduler:{prepareResume:()=>new Promise(resolve=>release=resolve)},execute:r=>{assert.equal(r.index,1);called++}}
    const launch=Engine.prototype.action.bind(e,'r')
    const pending=launch('resume')
    assert.throws(()=>launch('resume'))
    if(stop)launch('stop')
    release()
    await pending
    assert.equal(called,stop?0:1)
    assert.equal(e.live.size,0)
  }
})

import {parse,pendingLeaves} from '../lib/parse.mjs'
import {choose,describe} from '../lib/routing.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {acceptanceRequirements} from '../lib/acceptance.mjs'
import {relayProgress} from '../lib/handoff.mjs'
test('新工作台不注入示例，旧示例不参与总览与执行，用户改动和任务行号保留',()=>{
  const read=file=>fs.readFileSync(new URL(file,import.meta.url),'utf8')
  assert.deepEqual(parse(read('../desktop/starter.md')),[])
  const old=read('fixtures/legacy-starter.md')
  assert.deepEqual(parse(old),[])
  const text=old+'\n- @codex 自己的任务'
  const [task]=pendingLeaves(parse(text))
  assert.equal(task.line,text.split('\n').length-1)
  assert.equal(task.title,'@codex 自己的任务')
  assert.equal(pendingLeaves(parse(text.replace('简明的 README','详细的 README'))).length,2)
  assert.equal(parse(text.replace('example-dev','my-run')).filter(n=>n.title==='开发与审阅').length,1)
})
test('本地报表选模兼顾前序成果、复杂性和预留额度',()=>{
  const title='读取 orders.csv 按品名升序生成 report.txt，末行 TOTAL=总数'
  assert.equal(describe(title).level,'low')
  assert.equal(describe(title+'，处理并发数据迁移').level,'high')
  const resources=['a','b'].map(agent=>({agent,protocol:'codex',available:true,models:['astra','mini'],reserve:5,quota:{remaining:40,at:Date.now()}}))
  const select=()=>choose({title,referenceModel:'@b:mini'},resources).token
  assert.equal(select(),'@b:mini')
  resources[1].quota.remaining=4
  assert.equal(select(),'@a:mini')
})
test('恢复只刷新仍获准且缺少缓存的模型，缓存新鲜时不重复探测',async()=>{
  const calls=[]
  const s={ids:()=>['codex','claude'],engine:{commands:{}},fresh:()=>true,
    cachedModels:()=>({models:[]}),refresh:(...args)=>calls.push(args)}
  const step={agent:'codex',model:'mini',routing:{pool:['codex'],confirmed:'@codex:mini',backup:'@claude:other'}}
  await Scheduler.prototype.prepareResume.call(s,step)
  assert.deepEqual(calls,[['codex',true,true]])
  s.cachedModels=()=>({models:[{id:'mini'}]})
  assert.equal(Scheduler.prototype.prepareResume.call(s,step),undefined)
})
test('验收继承本步清单，恢复不再重复过期的待办和已合并的并行步骤',()=>{
  const step={goal:'g',node:{title:'修复',meta:{uid:'id'}},context:{rows:[
    {key:'work:id',workIds:['id/W1'],body:'工作\nW1 运行 npm test'},
    {key:'item:other',body:'创建 extra.txt'}]}}
  const r={steps:[step,{node:{title:'已完成'},integrated:true}],index:0,
    snapshots:[{index:0,handoff:{remaining:['旧问题']}},{index:0,handoff:{remaining:[]}}]}
  assert.deepEqual(acceptanceRequirements(r,step),['修复','运行 npm test'])
  const p=relayProgress(r,step)
  assert.deepEqual(p.previous,['已完成'])
  assert.deepEqual(p.remaining,[])
  assert.deepEqual(p.upcoming,[])
})
