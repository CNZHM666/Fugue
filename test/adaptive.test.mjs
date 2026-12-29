import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { describe, statsFor, sharedHistory } from '../lib/routing.mjs'
import { catalog } from '../lib/planning.mjs'
import { Scheduler } from '../lib/scheduler.mjs'
import { Engine } from '../lib/engine.mjs'
import { goal } from '../lib/goals.mjs'
import { readPlan } from '../lib/outline.mjs'
import { recordDecisionMemory } from '../lib/memory.mjs'

function gitProject(t, planText = '# P0\n- 收件箱\n') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p0-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const run = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  run('init', '-b', 'main')
  run('config', 'user.email', 'test@fugue.local')
  run('config', 'user.name', 'Fugue Test')
  fs.writeFileSync(path.join(root, 'PLAN.md'), planText)
  fs.writeFileSync(path.join(root, 'README.md'), 'init\n')
  run('add', '.')
  run('commit', '-m', 'init')
  return root
}

function waitForStatus(run, target = 'review_ready', timeout = 15000) {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const check = () => {
      if (run.status === target) return resolve(run)
      if (['failed', 'blocked', 'interrupted', 'review_ready', 'completed'].includes(run.status) && run.status !== target)
        return reject(Error(`expected ${target}, got ${run.status}: ${run.error || ''}`))
      if (Date.now() - start > timeout)
        return reject(Error(`timeout waiting for ${target}, current ${run.status}`))
      setTimeout(check, 25)
    }
    check()
  })
}



import {localRoute} from '../lib/draft.mjs'
import {ConductorBridge} from '../lib/mcp.mjs'
test('需求优先级、局部重规划边界及统一选模',()=>{
  const title='数据库并发重构',resources=['mini','reasoning-pro'].map((m,i)=>({
    agent:i?'claude':'codex',protocol:i?'claude':'codex',available:true,models:[m],stats:{},windows:[{remaining:75,at:Date.now()}]}))
  for(const mode of ['balanced','speed','quality','economy']){
    const settings={}
    const pick=localRoute([{title}],catalog(resources),settings,false)[0]
    const scheduler=new Scheduler({},()=>settings)
    scheduler.resources=()=>structuredClone(resources)
    assert.equal(pick.token,scheduler.select({agent:'codex',node:{title,meta:{}},routing:{mode,pool:['codex','claude'],...describe(title)}}))
    assert.equal(describe(title).level,'medium')
  }
})
for(const scenario of ['review','parallel','repair','repeat','adjust','upgrade','missing-build','missing-check','handoff','missing-file','gap','rework','no-op'])test('编排闭环 '+scenario,async t=>{
  const root=gitProject(t)
  const script=path.join(root,'.agent-runs','agent.cjs')
  fs.mkdirSync(path.dirname(script),{recursive:true})
  fs.writeFileSync(script,[
    "const fs=require('fs'),args=process.argv.slice(2),mode="+JSON.stringify(scenario),
    "let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{",
    "const msg=text=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))",
    "if(args.includes('read-only')){",
    "if(mode==='gap'){msg('VERDICT_JSON {\"verdict\":\"UNVERIFIED\",\"defects\":[]}');return}",
    "if(mode==='handoff'&&(!input.includes('必要:下一轮')||!fs.existsSync('two.txt')))throw Error('lost process evidence')",
    "if(mode==='rework'&&!fs.existsSync('two.txt')){msg('VERDICT_JSON {\"verdict\":\"REWORK\",\"defects\":[\"ISSUE W1 缺少明细\"]}');return}",
    "if(mode==='rework'&&!input.includes('增量复核'))throw Error('no incremental context')",
    "msg('VERDICT_JSON {\"verdict\":\"PASS\",\"defects\":[]}');return}",
    "if(mode==='no-op'){msg('HANDOFF '+JSON.stringify({status:'blocked'}));return}",
    "if(mode==='parallel'){",
    "if(args.includes('second')){fs.writeFileSync('two.txt','ok');msg('ok');return}",
    "if(args.includes('backup')){if(!fs.existsSync('one.txt')||!fs.existsSync('two.txt'))throw Error('lost changes');fs.writeFileSync('relay.txt','ok');msg('done');return}",
    "fs.writeFileSync('one.txt','partial');console.error('quota exceeded');process.exitCode=1;return}",
    "const again=fs.existsSync('one.txt');fs.writeFileSync('one.txt','ok')",
    "if(mode==='repair'||mode==='repeat'){console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',id:'test',command:'npm test',exit_code:again&&mode==='repair'?0:1}}))}",
    "if(mode==='handoff'&&!again){msg('HANDOFF '+JSON.stringify({status:'incomplete',remaining:['必要:下一轮必须补齐总计']}));return}",
    "if(again&&['handoff','rework'].includes(mode))fs.writeFileSync('two.txt','ok')",
    "if(mode==='adjust'&&!again){msg('HANDOFF '+JSON.stringify({status:'incomplete',remaining:['阻塞：补齐必要的样式']}));return}",
    "if(mode==='upgrade'&&args.includes('second'))fs.writeFileSync('upgraded.txt','ok')",
    "msg('done')})"
  ].join('\n'))
  const agent=models=>({command:process.execPath,protocol:'codex',transport:'exec',args:[script],models})
  const e=new Engine(root,()=>{},{codex:agent(['standard','second']),backup:agent(['backup'])})
  const settings={mode:'balanced',maxSubtasks:scenario==='upgrade'?2:0,pool:[],relay:{backup:true},relayScope:'provider',planner:'@codex:standard'}
  e.scheduler=new Scheduler(e,()=>settings,()=>{},()=>({}))
  // Fixture CLIs implement text turns only. Supply their quota separately.
  e.scheduler.refresh=async()=>{}
  e.scheduler.observe('backup',{windows:[{window:'5h',remaining:65,at:Date.now()}]})
  const step=(title,model,area)=>({title,dynamic:true,assignment:'@codex:'+model,hint:{token:'@codex:'+model,reason:'推荐',title,area,level:'medium',dependsOn:[]}})
  const steps=[step('调整样式','standard','src')]
  if(scenario==='parallel'){
    steps.push(step('更新文档','second','docs'))
    recordDecisionMemory(root,{answer:'文档统一采用墨绿标题'})
  }
  const additional={'missing-file':'新增 report.txt，禁止改其他文件，最后独立只读复核','missing-build':'打包生成 EXE','missing-check':'运行 npm test'}[scenario]
  const spec=await goal(e,readPlan(root),{items:[]},{op:'goal',smart:true,selfCheck:scenario==='upgrade',assignment:'@codex',planner:settings.planner,
    mode:'balanced',title:'调整页面',contract:{'missing-file':{files:['report.txt']},'missing-check':{commands:['npm test']},'missing-build':{delivery:'exe'}}[scenario],originalRequest:'调整页面\n保留导航栏\n'+(additional||''),steps,pool:['codex'],parallel:true,
    review:['review','gap','handoff','rework','missing-file'].includes(scenario)?{token:'@codex:second',reason:'检查改动'}:undefined,
    acceptance:['repair','repeat'].includes(scenario)?'npm test':'检查结果'})
  let calls=0
  e.suggestAdjustment=async()=>{calls++;return '{"order":[0]}'}
  const r=e.start(null,spec.revision,{auto:true,selection:[spec.line]})
  if(scenario==='upgrade'){
    assert.equal(r.steps[0].selfCheck,true)
    const bridge=new ConductorBridge()
    bridge.setPort(4317)
    const {token}=bridge.register(e,r,r.steps[0])
    const result=await bridge.callTool(token,'fugue_request_escalation',{suggestedTarget:'@codex:second',reason:'需要加强推理'})
    bridge.release(token)
    assert.equal(result.approved,true,result.reason)
  }
  await waitForStatus(r,['repeat','no-op'].includes(scenario)||additional?'blocked':'review_ready',30000)
  assert.match(r.snapshots[0].prompt,/保留导航栏/)
  if(scenario==='gap'){assert.equal(r.snapshots.length,2);assert.equal(r.retries,0);assert.equal(r.snapshots.at(-1).verdict?.state,'UNVERIFIED')}
  if(scenario==='missing-file')assert(!r.snapshots.some(t=>t.role==='review'))
  if(scenario==='handoff')assert.deepEqual(r.snapshots.map(t=>t.role),['work','work','review'])
  if(scenario==='rework')assert.equal(r.retries,1)
  if(scenario==='missing-build')assert.equal(r.buildBlocked,true)
  if(scenario==='missing-check')assert.equal(r.adjustments[0].kind,'验证修复')
  if(scenario==='review')assert.equal(r.steps.at(-1).review,true)
  if(scenario==='parallel'){
    const wave=r.snapshots.filter(x=>x.kind==='并行')
    assert.equal(wave.length,2)
    const docs=wave.find(t=>t.index===1)
    assert.equal(docs.prompt.split('文档统一采用墨绿标题').length,2)
    assert.equal(docs.recalls.length,1)
    assert.ok(docs.injection.rows.some(row=>row.layer==='L2'&&row.count===1))
    assert.doesNotMatch(wave.find(t=>t.index===0).prompt,/墨绿标题/)
    assert(fs.existsSync(path.join(r.cwd,'relay.txt')))
  }
  if(scenario==='adjust'){assert.equal(calls,0);assert.equal(r.adjustments.length,1)}
  if(scenario==='upgrade')assert(fs.existsSync(path.join(r.cwd,'upgraded.txt')))
  if(['repair','repeat'].includes(scenario))assert.equal(r.snapshots.length,2)
})


test('实测强度只作为资料，失败记录不自动覆盖用户选择',()=>{
  const runs=[{status:'merged',snapshots:Array.from({length:8},(_,i)=>({
    agent:'codex',model:'mini',domain:'ui',outcome:i<4?'ok':'rework',
    decision:{level:'medium'},role:'work',effort:i<4?'high':'medium',prompt:'private text',
  }))}]
  const resources=[{available:true,protocol:'codex',agent:'codex',models:['mini'],stats:statsFor(runs)}]
  const [item]=localRoute([{title:'重构 UI',assignment:'@codex:mini~medium'}],catalog(resources),{},false)
  assert.equal(item.token,'@codex:mini~medium')
  const totals=sharedHistory([{runs},{runs}])
  assert.deepEqual(totals[JSON.stringify(['codex','mini','ui'])],{count:16,wins:8,accepted:8,rework:8})
  assert.ok(!JSON.stringify(totals).includes('private text'))
})
