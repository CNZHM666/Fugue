import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {choose,compareRoutes,updatePreferences,statsFor,describe} from '../lib/routing.mjs'
import {readPlan,localPlan,savePlan} from '../lib/outline.mjs'
import {goal} from '../lib/goals.mjs'
import {localEvidence} from '../lib/acceptance.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {Engine} from '../lib/engine.mjs'
import {watchQuota} from '../lib/quota-cost.mjs'
import {differentReviewer} from '../lib/intent.mjs'

function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-routing-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Test\n')
  return root
}
const account=(agent,remaining=70)=>({agent,protocol:'codex',available:true,models:['demo-low','demo-medium','demo-high'],reserve:5,quota:{remaining,at:Date.now()}})
test('每项加分可复算，收藏不改变选择，预留线优先于偏好',()=>{
  const a=account('a'),b=account('b',0),c=account('c')
  const item={title:'添加导出功能'}
  a.favorites=['demo-low']
  b.priority='preferred'
  c.priority='backup'
  const {ranked,exclusions}=compareRoutes(item,[a,b,c],{},'balanced')
  assert.equal(ranked[0].model,'demo-medium')
  assert.equal(exclusions.get('@c:demo-low'),'仅作备用')
  assert.equal(exclusions.get('@b:demo-low'),'额度已用尽')
  assert.equal(ranked[0].score,Object.values(ranked[0].factors).reduce((s,n)=>s+n,0))
  assert.equal(choose(item,[a,b,c],'speed').model,'demo-low')
  assert.equal(choose(item,[a,b,c],'quality').model,'demo-high')
  a.preferredModel='demo-low'
  assert.match(choose(item,[a]).reason,/偏好模型/)
  a.quota.remaining=5
  assert.equal(choose(item,[a,b,c]).agent,'c')
})
test('策略参数限值、生效范围与历史重置',()=>{
  const pref=updatePreferences({},{quality:2,account:{id:'a',priority:'preferred'},forget:true},['a'],123)
  assert.equal(pref.accounts.a,'preferred')
  assert.throws(()=>updatePreferences(pref,{cost:20},[]))
  assert.throws(()=>updatePreferences(pref,{account:{id:'other',priority:'preferred'}},['a']))
  assert.equal(updatePreferences(pref,{reset:true},[]).since,123)
  const a=account('a')
  a.preferences=pref
  assert.equal(choose({title:'添加项目导出功能'},[a]).model,'demo-high')
  const snapshots=['environment',undefined,'session'].map(failureSource=>({failureSource,agent:'a',model:'m',outcome:'failed',domain:'general'}))
  assert.equal(Object.values(statsFor([{snapshots}]))[0].count,1)
  assert.equal(describe('将 names.tsv 去重并排序输出为 names.txt').level,'low')
  assert.notEqual(describe('多文件批量转换格式到 names.txt').level,'low')
})
test('中文明细、版本证据与不支持的源格式分开处理',t=>{
  const cwd=fixture(t)
  const s={originalRequest:'汇总 orders.csv，品名升序生成 report.txt，末行 TOTAL=总数'}
  const evidence=()=>localEvidence({cwd,steps:[s]},s)
  const csv=path.join(cwd,'orders.csv')
  fs.writeFileSync(csv,'品名,数量\r\n苹果,2\r\n苹果,4\r\n香蕉,1')
  fs.writeFileSync(path.join(cwd,'report.txt'),'苹果=6\n香蕉=1\nTOTAL=7')
  const ok=evidence()
  assert.equal(ok.coverage,'checked')
  assert.equal(ok.checks[0].proof.total,7)
  fs.writeFileSync(csv,'品名,数量\n苹果,8')
  assert.equal(evidence().coverage,'failed')
  assert.notEqual(ok.checks[0].proof.inputHash,evidence().checks[0].proof.inputHash)
  fs.writeFileSync(csv,'品名,数量\n"带,逗号",4')
  assert.equal(evidence().coverage,'unsupported')
})
test('脱离项目大纲后不污染原文，遇到外部变化拒绝覆盖',t=>{
  const root=fixture(t),file=path.join(root,'PLAN.md')
  localPlan(root,true)
  savePlan(root,readPlan(root).revision,'# Test\n- 仅本地\n')
  assert.equal(fs.readFileSync(file,'utf8'),'# Test\n')
  fs.writeFileSync(file,'# 外部')
  assert.throws(()=>localPlan(root,false),/外部/)
  assert.match(readPlan(root).text,/仅本地/)
  fs.writeFileSync(file,'# Test\n')
  localPlan(root,false)
  assert.match(fs.readFileSync(file,'utf8'),/仅本地/)
})
test('失效复核自动补选，明确要求其他模型时不能降级为自检',async t=>{
  const root=fixture(t)
  const a=account('codex')
  const engine={root,commands:{},runs:new Map(),scheduler:{ids:()=>['codex'],settings:()=>({}),resources:()=>[a]}}
  const title='修改页面，使用不同模型复核'
  assert.ok(differentReviewer(title))
  const submit=()=>goal(engine,readPlan(root),{items:[]},{title,smart:true,mode:'balanced',assignment:'@codex',op:'goal',
    review:{token:'@retired:mini'},acceptance:'检查页面',steps:[{title:'修改页面',assignment:'@codex:demo-medium'}]})
  a.models=['demo-medium']
  await assert.rejects(submit,/独立复核/)
  a.models.push('demo-low')
  await submit()
  assert.equal(readPlan(root).nodes.find(n=>n.meta.role==='review').meta.agent,'@codex:demo-low')
})
test('复现只读回复含“没有生成”，不误拦截',async t=>{
  const root=fixture(t)
  const git=(...args)=>execFileSync('git',args,{cwd:root})
  git('init','-q','-b','main')
  git('add','PLAN.md')
  git('-c','user.email=a@example.com','-c','user.name=Trial','commit','-qm','base')
  fs.mkdirSync(path.join(root,'.agent-runs'))
  const cli=path.join(root,'.agent-runs','answer.cjs')
  fs.writeFileSync(cli,"process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'按品名汇总。我没有生成 report.txt。'}})))")
  const engine=new Engine(root,()=>{},{codex:{command:process.execPath,args:[cli],protocol:'codex',transport:'exec',models:['mini']}})
  engine.scheduler=new Scheduler(engine,()=>({}),()=>{},()=>({}))
  const spec=await goal(engine,readPlan(root),{items:[]},{title:'只给建议，如何生成 report.txt？不要改文件',mode:'balanced',op:'goal',smart:true,assignment:'@codex',readOnly:true,
    steps:[{title:'分析生成方法',assignment:'@codex:mini'}],acceptance:'建议'})
  const r=engine.start(null,spec.revision,{auto:true,selection:[spec.line]})
  const until=Date.now()+20000
  while(['running','starting','queued'].includes(r.status)&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,50))
  assert.equal(r.status,'completed',r.error)
  assert.match(r.steps[0].last,/没有生成/)
})
test('Antigravity CLI 真实进程模拟额度降幅，回写对应快照',async t=>{
  const root=fixture(t)
  const cli=path.join(root,'usage.cjs')
  fs.writeFileSync(cli,"const n=+require('fs').readFileSync('percent','utf8');console.log(JSON.stringify({command:{data:{groups:[{name:'Claude and GPT models',buckets:['5h','weekly'].map(window=>({window,remaining_fraction:n,reset_time:'2099-01-01T00:00:00Z'}))}]}}}))")
  const id='agy-test'
  const commands={[id]:{command:process.execPath,args:[cli],protocol:'antigravity'}}
  let persisted=0
  const turn={agent:id,index:0},run={id:'x',steps:[{goal:'g'}],snapshots:[turn]}
  const s=new Scheduler({root,commands,runs:new Map([['x',run]]),persist:()=>persisted++},()=>({}),()=>{},()=>({}))
  fs.writeFileSync(path.join(root,'percent'),'0.756')
  await s.probe(id)
  const finish=watchQuota(s,turn,'claude-sonnet-5-5-low',id,run)
  fs.writeFileSync(path.join(root,'percent'),'0.75')
  await finish()
  assert.equal(turn.quotaStatus,'measured')
  assert.equal(turn.quotaCost.windows.weekly.points,0.6)
  assert.equal(persisted,1)
})
test('缺基线和并发不能当零成本；结束前发起的查询不能冒充结束读数',async()=>{
  const turn={}
  const s={costReading:()=>({key:'test',reason:'missing'})}
  await watchQuota(s,turn,'m','a')()
  assert.equal(turn.quotaStatus,'missing')
  assert.equal(turn.quotaCost,undefined)
  const now=Date.now()
  let calls=0
  s.probe=async()=>{calls++}
  s.costReading=()=>({key:'test2',reading:{windows:{weekly:{remaining:40-calls,reset:now+100000,at:now+calls*10,requestedAt:calls===2?now+10:now-500}}}})
  await watchQuota(s,turn,'m','a')()
  assert.equal(turn.quotaCost.windows.weekly.points,2)
})

