import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {childContext,childResult} from '../lib/context-budget.mjs'
import {noteSource,projectReader,selectSources} from '../lib/project-reader.mjs'
import {dispatchPrompt,sourceRows} from '../lib/handoff.mjs'
import {estimate} from '../lib/context-budget.mjs'
import {loopUsage} from '../lib/loop-usage.mjs'
import {runReport} from '../lib/report.mjs'
import {recordTransition} from '../lib/agent-loop.mjs'
import {verifyDelegation} from '../benchmarks/main-agent/verify.mjs'
import {ConductorBridge} from '../lib/mcp.mjs'
import {readAgentAnswer} from '../lib/chat-plan.mjs'
import {mayAutoStart} from '../lib/agent-dialog.mjs'

function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-loop-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  execFileSync('git',['init','-q'],{cwd:root,windowsHide:true})
  const write=(name,body)=>fs.writeFileSync(path.join(root,name),body)
  write('index.js','alpha\nbeta\nalpha beta')
  const refs=new Map()
  const query=projectReader(root,(...args)=>noteSource(refs,...args),{compact:true})
  return {root,write,refs,query}
}

test('同轮多词合并扫描，重复命中保留定位，可主动重取，变更和忽略规则立即生效',t=>{
  const {root,query,write}=fixture(t)
  const search=(more={})=>query('search_code',{query:'alpha',also:['beta'],...more})
  assert.deepEqual(search().matches.map(r=>r.line),[1,2,3])
  assert.equal(query.stats.inventories,1)
  assert.equal(query.stats.reads,1)
  assert.ok(search().matches.every(r=>r.seen&&!r.text))
  assert.equal(query.stats.hits,1)
  assert.equal(search({repeat:true}).matches[0].text,'alpha')
  query.resetSeen()
  assert.equal(search().matches[0].text,'alpha')
  assert.ok(search({also:['']}).error)
  assert.ok(search({also:Array(6).fill('a')}).error)
  const file=path.join(root,'index.js')
  write('index.js','omega\nbeta\nalpha beta')
  assert.deepEqual(search().matches.map(r=>r.text),['beta','alpha beta'])
  assert.equal(query('read_file',{path:'index.js'}).lines[0],'1 omega')
  const repeated=query('read_file',{path:'index.js',start:2,count:1})
  assert.deepEqual(repeated.seen,[2])
  assert.deepEqual(repeated.lines,[])
  assert.deepEqual(query('read_file',{path:'index.js',repeat:true,start:2,count:1}).lines,['2 beta'])
  write('.gitignore','index.js\n')
  assert.ok(query('read_file',{path:'index.js'}).error)
  write('.gitignore','')
  fs.linkSync(file,path.join(root,'second.js'))
  assert.ok(query('read_file',{path:'index.js'}).error)
})

test('执行按工作区版本重建已见证据，不持久化内容，不跨变更、忽略或独立复核复用',t=>{
  const {query,refs}=fixture(t)
  const {root,write}=fixture(t)
  query('search_code',{query:'beta'})
  const locations=selectSources([...refs.values()])
  assert.deepEqual(locations[0].lines,[2,3])
  assert.doesNotMatch(JSON.stringify(locations),/beta/)
  const step={prompt:'查看 index.js:2',node:{title:'核对',meta:{}},context:{locations}}
  const build=()=>dispatchPrompt({cwd:root,steps:[step]},step,[])
  const {prompt,metrics}=build()
  assert.match(prompt,/\["index.js",2,"beta"\]/)
  assert.equal(metrics.evidenceLines,2)
  assert.doesNotMatch(JSON.stringify(metrics),/beta/)
  write('index.js','alpha\nnew!\nalpha beta')
  assert.doesNotMatch(build().prompt,/beta/)
  write('index.js','alpha\nbeta\nalpha beta')
  write('.gitignore','index.js\n')
  assert.equal(build().metrics.evidenceLines,0)
  write('.gitignore','')
  step.session='resuming'
  assert.equal(build().metrics.evidenceLines,0)
  delete step.session
  const review=dispatchPrompt({cwd:root,steps:[step]},step,[],{diff:'checked',files:[],reviewTree:'now'})
  assert.doesNotMatch(review.prompt,/beta/)
})

test('跨工作区允许 Git LF 与 CRLF 签出差异，仍拒绝文字、空行或 BOM 变化',t=>{
  const a=fixture(t),b=fixture(t)
  a.query('search_code',{query:'beta'})
  const step={prompt:'查看实现',node:{title:'检查',meta:{}},context:{locations:[...a.refs.values()]}}
  const build=()=>dispatchPrompt({cwd:b.root,steps:[step]},step,[]).metrics.evidenceLines
  b.write('index.js','alpha\r\nbeta\r\nalpha beta')
  assert.equal(build(),2)
  for(const value of ['alpha\r\nBETA\r\nalpha beta','alpha\r\nbeta\r\nalpha beta\r\n','\ufeffalpha\r\nbeta\r\nalpha beta']){
    b.write('index.js',value)
    assert.equal(build(),0)
  }
})

test('检索按行展示，交接按相关性保留定义，并带上同一版本的控件层级',t=>{
  const {root,write,query,refs}=fixture(t)
  const file='options.js'
  const body=[
    "const view=panel('显示偏好')",
    "const layout=section(view,'布局选项')",
    "const extra=section(layout,'更多配置')",
    'extra.open()',
    'extra.toggle()',
    'console.log(extra)',
    "const pageSize=picker('分页数量', [10,20])",
    "field(extra,'每页数量',pageSize,'列表展示的条数')",
    'if(control===pageSize) update({pageSize:Number(control.value)})'
  ].join('\n')
  write(file,body)
  const results=query('search_code',{path:file,query:'pageSize',also:['extra']})
  const order=results.matches.map(r=>r.line)
  assert.deepEqual(order,[...order].sort((a,b)=>a-b))
  assert.equal(refs.get(file).lines[0],7)
  const show=locations=>{
    const step={prompt:'核实分页数量',node:{title:'检查',meta:{}},context:{locations}}
    return dispatchPrompt({cwd:root,steps:[step]},step,[]).prompt
  }
  const prompt=show([...refs.values()])
  for(const n of [7,8,3,2,9])assert.ok(prompt.includes('["options.js",'+n+','))
  const hints=query.prefetch('请更新分页数量的设置')
  assert.ok(show(hints).includes('布局选项'))
  assert.ok(!JSON.stringify(hints).includes('布局选项'))
  write(file,body.replace('更多配置','其他设置'))
  assert.doesNotMatch(show(hints),/其他设置|更多配置|每页数量/)
  write(file,body+"\nconst extra=panel('歧义定义')")
  assert.doesNotMatch(show(query.prefetch('请更新分页数量的设置')),/歧义定义|更多配置|布局选项/)
})

test('证据按文件轮流分配预算，已失效的文件始终跳过',()=>{
  const long='示'.repeat(110)
  const a={file:'a.js',current:true,excerpts:[[1,long],[2,long],[3,long]]}
  const b={file:'b.js',current:true,excerpts:[[8,long]]}
  const rows=sourceRows([a,{...a,current:false,file:'old.js'},b])
  assert.deepEqual(rows.map(([file,n])=>[file,n]),[['a.js',1],['b.js',8]])
  assert.ok(estimate(rows.map(x=>JSON.stringify(x)).join('\n'))<=420)
})

test('仅缺可见正文的单步方案用已有工作描述展示，保留原文和自动执行授权检查',()=>{
  const q='请新增两个文档并检查。'
  const proposal={action:'execute_plan',request:q,single:true,label:'新增文档',work:'编写并检查两份文档',items:['编写文档'],checks:['检查结果']}
  const answer=(d={},question=q)=>readAgentAnswer(':::fugue\n'+JSON.stringify({...proposal,...d}),question)
  assert.equal(answer().reply,proposal.work)
  assert.equal(mayAutoStart(q,answer(),{files:{id:'1'}}),true)
  for(const d of [{single:false},{action:'resume_task'},{request:'上一轮'},{checks:[]},{items:[]},{label:''}]){
    assert.equal(answer(d).invalid,true)
  }
  assert.equal(readAgentAnswer(':::fugue\n{"action":"execute_plan"',q).invalid,true)
  const question='先讨论，不要修改。'
  assert.equal(mayAutoStart(question,answer({request:question,action:'prepare_plan'},question),{}),false)
})

test('委派保留用户限制与验收，排除父任务私有清单、无关文件及已禁用资料',()=>{
  const parent={originalRequest:'限 docs，禁止发布',criteria:['核实路径'],context:{prompt:'完整父任务',
    rows:[{role:'约束',body:'严禁删除'},{role:'约束',excluded:true,body:'旧内容'},
      {role:'本步工作',body:'W1 父任务修改'},{role:'验收条件',body:'验收条件：核实路径'}],
    locations:[{file:'lib/a.js'},{file:'lib/b.js'}]}}
  const c=childContext(parent,'参照 lib/a.js 完成文档')
  assert.equal(c.locations.length,1)
  assert.match(c.prompt,/禁止发布/)
  assert.match(c.prompt,/严禁删除/)
  assert.equal(c.prompt.split('核实路径').length,2)
  assert.doesNotMatch(c.prompt,/旧内容|W1|完整父任务/)
})

test('全流程计量对齐任务报告与反馈，同计划重试要计费，重复调用记录只计一次',()=>{
  const turn=(n,index=0)=>({time:1,index,meter:[{total:n,read:6,output:2}],tokens:n})
  const plan={...turn(12),discussion:true,planId:'a',callId:'start',contextMetrics:{sourceStats:{reads:2,hits:4,queries:3}}}
  const plans=[plan,{...plan},{...turn(14),planId:'a',callId:'retry'},{...turn(90),planId:'other'}]
  const run={index:0,status:'review_ready',steps:[{planIds:['a'],node:{title:'task'}},{planIds:['a'],review:true}],
    snapshots:[turn(20),turn(18,1)],dynamicSubtasks:[turn(16)]}
  const total=loopUsage(run,plans)
  assert.equal(total.total,80)
  assert.equal(total.peakInput,18)
  assert.equal(total.fresh,40)
  assert.equal(total.rounds,5)
  assert.equal(total.cached,30)
  assert.equal(total.sourceStats.hits,4)
  assert.equal(total.stages.discussion.total,12)
  assert.equal(total.stages.review.total,18)
  assert.equal(total.stages.subtask.total,16)
  assert.equal(total.partial,false)
  assert.deepEqual(runReport(run,plans).loopUsage,total)
  recordTransition(run,()=>plans)
  assert.equal(run.loop[0].tokens,total.total)
  recordTransition(run,()=>assert.fail('重复事件无需查记录'))
  const missing=loopUsage({...run,dynamicSubtasks:[{}]})
  assert.equal(missing.partial,true)
  assert.equal(missing.cached,null)
  assert.equal(missing.missingPlans,1)
  assert.equal(missing.total,38)
  assert.equal(loopUsage({snapshots:[{}]}).total,null)
})

test('子任务在工具返回时折叠已交接内容，遇到阻塞保留原文，不改变接力记录',()=>{
  const ack='完成\nHANDOFF {"status":"complete","risks":["注意兼容"]}'
  const original={status:'ok',output:ack,files:['a'],handoff:{files:['a'],risks:['注意兼容'],remaining:[]}}
  const result=childResult(original)
  assert.equal(result.output,'完成')
  assert.deepEqual(result.handoff,{risks:['注意兼容']})
  assert.deepEqual(result.files,['a'])
  assert.equal(original.output,ack)
  const question='HANDOFF {"status":"needs_input","question":"选择目录"}'
  assert.equal(childResult({...original,output:question}).output,question)
  assert.equal(childResult({...original,status:'failed'}).output,ack)
})

test('跨文件多词排序优先定义，公平覆盖少数命中，翻页不漏行不重复',t=>{
  const {write,query}=fixture(t)
  for(let i=0;i<53;i++)write('a'+i+'.md','See featureFlag')
  write('z.js','// featureFlag\nexport const featureFlag = true\nexport const otherKey = 1')
  const args={query:'featureFlag',also:['otherKey']}
  const first=query('search_code',args)
  assert.equal(first.matches.length,40)
  assert.equal(first.matches[0].path,'z.js')
  assert.ok(first.matches.some(m=>m.line===3&&m.path==='z.js'))
  const next=query('search_code',{...args,offset:first.nextOffset})
  assert.equal(next.nextOffset,undefined)
  const all=[...first.matches,...next.matches]
  assert.equal(all.length,56)
  assert.equal(new Set(all.map(m=>m.path+':'+m.line)).size,56)
  assert.ok(all.every(m=>m.text))
})

test('多文件区间共用一次清单，拒绝越界和超量，执行查询绑定隔离目录，释放后失效',async t=>{
  const {root,write,query}=fixture(t)
  write('b.js','one\ntwo')
  const args={path:'index.js',start:2,count:1,ranges:[{path:'b.js',start:2,count:1}]}
  const bridge=new ConductorBridge()
  bridge.setPort(4303)
  const {token}=bridge.register({root},{cwd:root},{},{browserOnly:true,reader:query})
  const tools=(await bridge.handleRpc(token,{method:'tools/list',id:2})).result.tools
  assert.equal(tools.length,5)
  assert.ok(tools.every(t=>t.annotations.readOnlyHint))
  const result=await bridge.callTool(token,'fugue_read_file',args)
  assert.deepEqual(result.lines,['2 beta'])
  assert.deepEqual(result.ranges[0].lines,['2 two'])
  assert.equal(query.stats.inventories,1)
  for(const r of [{path:'../a',count:1},{path:'b.js',count:200},{path:'b.js',start:0,count:2}]){
    assert.ok(query('read_file',{...args,ranges:[r]}).error)
  }
  write('.gitignore','b.js\n')
  assert.ok(query('read_file',args).error)
  await assert.rejects(bridge.callTool(token,'fugue_dispatch_subtask',{}))
  bridge.release(token)
  await assert.rejects(bridge.callTool(token,'fugue_read_file',args),/失效/)
})

test('执行预取只传定位，父子复用需版本相同、相关且可见，不自动读取敏感文件',t=>{
  const first=fixture(t),other=fixture(t)
  for(const {write} of [first,other]){
    write('config.js','export const featureFlag = 42')
    write('private.js','export const privateField = 9')
    write('.env.js','export const featureFlag = 999')
  }
  const refs=first.query.prefetch('请核对 featureFlag')
  assert.deepEqual(refs.map(r=>r.file),['config.js'])
  assert.ok(!JSON.stringify(refs).includes('featureFlag'))
  const child=other.query
  assert.deepEqual(child.prefetch('featureFlag',refs),refs)
  assert.equal(child.stats.reusedLines,1)
  assert.equal(child.stats.reads,1)
  assert.equal(child.prefetch('privateField',refs)[0].file,'private.js')
  assert.equal(child.stats.reusedLines,0)
  other.write('config.js','export const featureFlag = 0')
  assert.notEqual(child.prefetch('featureFlag',refs)[0].version,refs[0].version)
  assert.equal(child.stats.reusedLines,0)
  other.write('.gitignore','config.js\n')
  assert.deepEqual(child.prefetch('featureFlag',refs),[])
})

test('真实测试区分最终通过与子任务交付，父任务代写、重写或委派两次不能通过',()=>{
  const files=['docs/dispatch-check.md']
  const child={status:'ok',delivery:'files',readonly:false,files,mergedFiles:files,tree:'abc'}
  const verify=turns=>verifyDelegation(turns,()=> 'generated\r\n','generated')
  assert.equal(verify([child]),true)
  assert.equal(verify([{...child,relayAttempt:true},child]),true)
  assert.equal(verify([child,child]),false)
  assert.equal(verify([{...child,files:[]}]),false)
  assert.equal(verify([{...child,mergedFiles:[]}]),false)
  assert.equal(verifyDelegation([child],()=> 'draft','generated'),false)
})

test('正文粘连的任务标记只恢复本轮完整提案，流式显示不泄露 JSON 或执行示例',async()=>{
  const {replyPrefix}=await import('../lib/chat-progress.mjs')
  const q='只改 sample.txt，读取核对'
  const proposal={action:'execute_plan',request:q,label:'更新文件',work:'修改并读取 sample.txt',
    single:true,executor:'self',allowDelegation:false,items:['改一行'],checks:['读回'],contract:{files:['sample.txt']}}
  const body='对话只读。'
  for(const sep of ['\n','\r\n']){
    const raw=body+':::fugue'+sep+JSON.stringify(proposal)+sep+':::'
    for(let n=1;n<=raw.length;n++)assert.ok(body.startsWith(replyPrefix(raw.slice(0,n))))
    const decision=readAgentAnswer(raw,q)
    assert.equal(decision.reply,proposal.work)
    assert.equal(decision.allowDelegation,false)
    assert.deepEqual(decision.contract,proposal.contract)
    assert.ok(mayAutoStart(q,decision,{text:q}))
    assert.equal(mayAutoStart(q,decision,{queued:true}),false)
    assert.equal(readAgentAnswer(raw,'另外一个请求').action,'reply')
    assert.equal(readAgentAnswer(raw.replace('execute_plan','list_tasks'),q).action,'reply')
    assert.deepEqual(readAgentAnswer(raw.split(',"checks"')[0],q),{action:'reply',reply:body})
    const quoted='~~~text'+sep+raw+sep+'~~~'
    assert.deepEqual(readAgentAnswer(quoted,q),{action:'reply',reply:quoted})
    assert.equal(readAgentAnswer(raw+sep+'第二段文字',q).action,'reply')
  }
})
