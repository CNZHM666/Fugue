import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Engine} from '../lib/engine.mjs'
import {workflow} from '../lib/workflow.mjs'
import {readPlan} from '../lib/outline.mjs'
import {observedCost,rankModels,statsFor} from '../lib/routing.mjs'
import {catalog} from '../lib/planning.mjs'
import {localRoute} from '../lib/draft.mjs'
import {canShareWave,readyWave} from '../lib/parallel.mjs'
import {reusableCheck} from '../lib/runtime-graph.mjs'
import {validateGraph,normalizeDraftSteps,parallelPeers} from '../web/draft-graph.js'

const resource={agent:'codex',protocol:'codex',available:true,models:['gpt-6.3-astra','gpt-6.2-sol','gpt-6-luna'],quota:{remaining:64,at:Date.now()}}
const metric=(model,elapsed,read=99000)=>({agent:'codex',model,role:'work',domain:'test',outcome:'ok',
  elapsed,meter:[{total:110000,read}],decision:{level:'medium'},effort:'medium'})
test('成本分档扣除有效缓存，保留原始总量，异常缓存不抵扣',()=>{
  const row=metric('m',60000)
  const stats=statsFor([{snapshots:Array(5).fill(row)}])
  const cost=observedCost(stats,'codex','m')
  assert.equal(cost.cost,'低')
  assert.equal(cost.avgUncached,11000)
  assert.equal(cost.avgTokens,110000)
  const invalid=statsFor([{snapshots:Array(5).fill(metric('m',60000,999999))}])
  assert.equal(observedCost(invalid,'codex','m').cost,'高')
})

test('实测额度和 Token 报告不改变选型',()=>{
  const sample={weekly:{count:6,wins:6,positive:6,points:12}}
  const r={...resource,models:['m'],quota:{...resource.quota,window:'weekly'},costs:{'["codex","m","work","medium",""]':sample}}
  function selected(read){
    const stats=statsFor([{snapshots:Array(5).fill(metric('m',60000,read))}])
    const roles={'["codex","m","work"]':stats['["codex","m","test"]']}
    return rankModels({title:'补充接口集成测试'},[{...r,stats,roles}])[0].token
  }
  assert.equal(selected(0),'@codex:m')
  assert.equal(selected(0),selected(99000))
  delete r.costs
  assert.equal(selected(0),selected(99000))
})

test('显式指定不受耗时、难度和旧质量模式影响',()=>{
  const title='补充接口集成测试'
  const item={title,domain:'test',suggested:'@codex:gpt-6.3-astra'}
  assert.equal(rankModels(item,[resource])[0].model,'gpt-6.3-astra')
  assert.equal(rankModels(item,[resource])[0].model,'gpt-6.3-astra')
  assert.equal(rankModels({title:'重构跨模块服务并测试'},[resource])[0].model,'gpt-6.3-astra')
  const fixed='@codex:gpt-6.3-astra~high'
  assert.equal(localRoute([{title,assignment:fixed}],catalog([resource]),{},false)[0].token,fixed)
  const stats=statsFor([{snapshots:['long','short'].flatMap(m=>Array(5).fill(metric(m,m==='long'?620000:190000)))}])
  const chosen=rankModels({title,domain:'test',suggested:'@codex:long'},[{...resource,models:['long','short'],stats}])
  assert.equal(chosen[0].model,'long')
})

test('仅复用同一环境同一版本的纯文件测试，不跳过额外工作、重跑和手动选择',()=>{
  const cmd='node --test tests/old.test.mjs tests/new.test.mjs'
  const item={modern:true,goal:'g',routing:{},node:{meta:{dag:'1'},title:'执行 '+cmd}}
  const run={steps:[item],snapshots:[{index:0,tree:'v',checkScope:'a',activities:[{kind:'命令',status:'done',label:cmd,output:'# tests 4'}]}]}
  const check=(scope='a')=>reusableCheck(run,item,'v',scope)
  assert.ok(check())
  assert.ok(!check('other'))
  assert.ok(!reusableCheck(run,item,'old','a'))
  const action=run.snapshots[0].activities[0]
  action.output=''
  assert.ok(!check())
  action.output='# tests 4'
  action.env={CI:'true'}
  assert.ok(!check())
  delete action.env
  action.cwd='/different'
  assert.ok(!check())
  delete action.cwd
  item.routing.manual=true
  assert.ok(!check())
  item.routing.manual=false
  item.contract={separateTests:true}
  assert.ok(!check())
  item.contract={}
  item.context={rows:[{role:'本步工作',body:'补充边界用例'}]}
  assert.ok(!check())
  delete item.context
  for(const suffix of [' --watch',' && echo ok',' 并输出报告']){
    item.node.title=cmd+suffix
    assert.ok(!check())
  }
})

test('并行先解锁长依赖链，额度紧张或共用账户时寻找可用的后续候选',()=>{
  const steps=['a','b','c','d','e','f'].map(uid=>({modern:true,agent:'codex',goal:'g',
    node:{parent:1,meta:{uid,area:uid,dag:'1'}},routing:{mode:'balanced'}}))
  steps[3].node.meta.needs='b'
  steps[4].node.meta.needs='c'
  steps[5].node.meta.needs='e'
  const r={folder:true,steps,index:0}
  assert.deepEqual(readyWave(r,2),[0,2])
  steps[1].effort='high'
  assert.ok(canShareWave([steps[0]],steps[1],[resource]))
  delete steps[1].effort
  assert.ok(!canShareWave([steps[0]],steps[1],[{...resource,reserve:10,quota:{remaining:9}}]))
  steps[1].agent='other'
  steps[0].decision={remaining:8}
  const enough=(ids,i)=>canShareWave(ids.map(k=>steps[k]),steps[i],[{...resource,reserve:10}])
  assert.deepEqual(readyWave(r,2,enough),[0,1])
  assert.ok(!canShareWave([steps[0]],steps[1],[{...resource,sharedWith:['other']}]))
  assert.deepEqual(readyWave(r,1),[])
  assert.deepEqual(readyWave({...r,fullAccess:true},2),[])
  steps[0].node.meta.area=''
  assert.deepEqual(readyWave(r,2),[])
})

test('非 Git 计划预览排除重叠、未设置范围和手动串行',()=>{
  const steps=normalizeDraftSteps(['src','src/a','tests',''].map((area,i)=>({title:'开发'+i,hint:{area,taskId:'u'+i,needs:[]}})))
  assert.equal(validateGraph(steps,{folder:true}).maxParallel,2)
  assert.deepEqual(parallelPeers(steps,'u0',{folder:true}),['u2'])
  assert.equal(validateGraph(steps,{folder:true,parallel:false}).maxParallel,1)
})

// Use actual folder snapshots, commits to the isolated result and rollback
// checks. Only the model response and its work duration are scripted.
for(const mode of ['parallel','serial','escape','stale'])test('普通目录隔离执行 '+mode,{timeout:25000},async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-wave-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Sample\n')
  fs.writeFileSync(path.join(root,'b.txt'),'initial')
  const file=path.join(root,'.agent-runs','model.cjs')
  fs.mkdirSync(path.dirname(file))
  fs.writeFileSync(file,[
    "const fs=require('node:fs'),prompt=fs.readFileSync(0,'utf8')",
    "const name=prompt.match(/任务：写入 ([abc])\\.txt/)?.[1]",
    "if(!name)throw Error('task not found')",
    "if(name==='c'&&(fs.readFileSync('a.txt','utf8')!=='a'||fs.readFileSync('b.txt','utf8')!=='b'))throw Error('missing prior output')",
    "if("+JSON.stringify(mode)+"==='parallel'&&name==='b'&&fs.existsSync('a.txt'))throw Error('shared copy')",
    "setTimeout(()=>{",
    "fs.writeFileSync(name+'.txt',name)",
    "if("+JSON.stringify(mode)+"==='escape'&&name==='b')fs.writeFileSync('other.txt','unexpected')",
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已完成'}}))",
    "},name==='b'?540:300)"
  ].join('\n'))
  const engine=new Engine(root,()=>{},{codex:{command:process.execPath,protocol:'codex',transport:'exec',args:[file],models:['mini']}})
  engine.folder=true
  const steps=['a','b','c'].map((key,i)=>({title:'写入 '+key+'.txt',assignment:'@codex',hint:{area:key+'.txt',dependsOn:i===2?[0,1]:[]}}))
  const spec=await workflow(engine,{op:'goal',assignment:'@codex',title:'完成三个文件',steps,smart:false,
    parallel:mode!=='serial',revision:readPlan(root).revision,acceptance:['核对文件']})
  const run=engine.start(null,spec.revision,{auto:true,selection:[spec.line]})
  if(mode==='stale')fs.writeFileSync(path.join(run.cwd,'b.txt'),'user change')
  const until=Date.now()+20000
  while(['starting','running'].includes(run.status)&&Date.now()<until)await delay(35)
  assert.equal(fs.readFileSync(path.join(root,'b.txt'),'utf8'),'initial')
  assert.ok(!fs.existsSync(path.join(root,'a.txt')))
  assert.equal(fs.readdirSync(path.join(root,'.agent-runs','worktrees')).length,1)
  if(mode==='escape'||mode==='stale'){
    assert.equal(run.status,'failed',run.error||run.status)
    assert.equal(fs.readFileSync(path.join(run.cwd,'b.txt'),'utf8'),mode==='stale'?'user change':'initial')
    assert.ok(!fs.existsSync(path.join(run.cwd,'other.txt')))
    assert.ok(!fs.existsSync(path.join(run.cwd,'c.txt')))
    assert.ok(fs.existsSync(path.join(path.dirname(run.record),'conflict-step-1.diff')))
    return
  }
  assert.equal(run.status,'review_ready',run.error||run.status)
  assert.equal(run.snapshots.filter(s=>s.kind==='并行').length,mode==='serial'?0:2)
  assert.equal(fs.readFileSync(path.join(run.cwd,'c.txt'),'utf8'),'c')
  const [a,b,c]=run.snapshots
  if(mode==='parallel')assert.ok(b.time<a.end)
  assert.ok(c.time>=a.end&&c.time>=b.end)
  console.log(mode,{elapsed:c.end-a.time,stages:run.snapshots.map(t=>t.elapsed),overlap:Math.max(0,Math.min(a.end,b.end)-b.time)})
})
