import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { describe, choose, quotaOf, supportsReadOnly, supportsVision } from '../lib/routing.mjs'
import { catalog, observedCost } from '../lib/planning.mjs'
import { Scheduler, routingSummary } from '../lib/scheduler.mjs'
import { Engine } from '../lib/engine.mjs'
import {QuotaQueue,quotaDecision,nextAllowed} from '../lib/quota-wait.mjs'
import { goal } from '../lib/goals.mjs'
import { readPlan } from '../lib/outline.mjs'
import { Routines } from '../lib/routines.mjs'
import { launch } from '../lib/agents.mjs'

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

test('额度窗口保留真实数据，不触发跨账号调度或强度变更', () => {
  const now = 10_000_000
  const expiringAcc = {
    agent: 'codex',
    protocol: 'codex',
    available: true,
    models: ['gpt-5'],
    windows: [
      { window: '5h', remaining: 60, reset: now + 35 * 60000, at: now },
      { window: 'weekly', remaining: 75, reset: now + 5 * 86400000, at: now },
    ],
  }
  const weeklyTightAcc = {
    agent: 'claude',
    protocol: 'claude',
    available: true,
    models: ['claude-sonnet'],
    windows: [
      { window: '5h', remaining: 90, reset: now + 4 * 3600000, at: now },
      { window: 'weekly', remaining: 10, reset: now + 4 * 86400000, at: now },
    ],
  }
  const q = quotaOf(expiringAcc, now, 'gpt-5')
  assert.equal(q.shortWindow.window, '5h')
  assert.equal(q.longWindow.window, 'weekly')

  const pick = choose({ title: '补充单元测试' }, [weeklyTightAcc, expiringAcc], now)
  assert.equal(pick.agent,'claude')
  assert.equal(pick.effort,undefined)
  assert.equal(choose({title:'测试',suggested:'@codex:gpt-5~high'},[weeklyTightAcc,expiringAcc]).effort,'high')

  const lowPick = choose({ title: '修正注释拼写',level:'low' }, [expiringAcc], now)
  assert.equal(lowPick.effort, undefined)

  const highPick = choose({ title: '安全架构重构',level:'high' }, [expiringAcc], now)
  assert.equal(highPick.effort, undefined)
})

test('P0.2: 历史实测 Token 样本 >= 5 时覆盖模型名正则成本档位', () => {
  const highStats = {
    [JSON.stringify(['codex', 'custom-model', 'backend'])]: {
      count: 6, wins: 6, ms: 60000, tokens: 600000, metered: 6, rework: 0, accepted: 6,
    },
  }
  const lowStats = {
    [JSON.stringify(['codex', 'pro-model', 'ui'])]: {
      count: 5, wins: 5, ms: 15000, tokens: 50000, metered: 5, rework: 0, accepted: 5,
    },
  }
  const highCost = observedCost(highStats, 'codex', 'custom-model')
  assert.equal(highCost.cost, '高')
  assert.equal(highCost.costSource, 'history')

  const lowCost = observedCost(lowStats, 'codex', 'pro-model')
  assert.equal(lowCost.cost, '低')
  assert.equal(lowCost.costSource, 'history')

  const rows = catalog([{ agent: 'codex', protocol: 'codex', available: true, models: ['custom-model'], stats: highStats }])
  assert.equal(rows[0].cost, '高')
  assert.equal(rows[0].costSource, 'history')
  assert.deepEqual(rows[0].efforts, ['low', 'medium', 'high'])
})

test('P0.2 + P0.3: 规划模型保留思考强度且正则不强行覆写模型难度判断', async (t) => {
  assert.equal(describe('权限配置说明文档').level, 'medium')
  assert.equal(
    describe('权限配置说明文档', { title: '权限配置说明文档', level: 'low', domain: 'docs' }).level,
    'low',
  )

  const root = gitProject(t)
  const engine = new Engine(root, () => {})
  const settings = { expensive: 'complex', pool: ['claude'] }
  const scheduler = (engine.scheduler = new Scheduler(engine, () => settings, () => {}, () => ({})))
  scheduler.refresh = async () => {}
  scheduler.resources = () => [
    { agent: 'codex', available: true, protocol: 'codex', models: ['standard'], efforts: { default: ['low', 'medium', 'high'] } },
    { agent: 'claude', available: true, protocol: 'claude', models: ['sonnet'], efforts: { default: ['low', 'medium', 'high'] } },
  ]
  const plan = readPlan(root)
  const spec = { op: 'outline-goal', assignment: '@codex', mode: 'balanced', smart: true, title: '权限文档微调', pool: ['codex', 'claude'], planner: '@codex:standard' }
  const draft = await goal(engine, plan, { items: [] }, spec, async () =>
    JSON.stringify({
      label: '权限文档',
      reviewRequired: true, readOnly: false,
      steps: ['权限配置说明文档'],
      hints: [{ token: '@codex:standard~low', level: 'low', domain: 'docs', reason: '纯文案修改，低强度即可。' }],
      review: { token: '@claude:sonnet~medium', level: 'medium', reason: '跨模型 Claude 只读验收。' },
      acceptance: '检查文档准确',
    }),
  )
  assert.equal(draft.hints[0].token, '@codex:standard~low')
  assert.equal(draft.hints[0].level, 'low')
  assert.equal(draft.review.token, '@claude:sonnet~medium')

  await goal(engine, plan, { items: [] }, {
    ...spec,
    op: 'goal',
    reviewer: draft.review.token,
    review: draft.review,
    autoReview: true,
    steps: [{ title: draft.steps[0], hint: draft.hints[0], dynamic: true, assignment: draft.hints[0].token }],
    acceptance: draft.acceptance,
  })
  const saved = readPlan(root)
  const tasks = saved.nodes.filter((n) => n.kind === 'task')
  const [execStep, revStep] = engine.prepareSteps(saved, tasks, false)
  assert.equal(execStep.model, 'standard')
  assert.equal(execStep.effort, 'low')
  assert.equal(revStep.agent, 'claude')
  assert.equal(revStep.model, 'sonnet')
  assert.equal(revStep.effort, 'medium')
  assert.equal(revStep.review, true)
})

test('混合附件计划保存再加载时仅向依赖原图的步骤传图',async t=>{
  const root=gitProject(t)
  const engine=new Engine(root,()=>{},{
    agy1:{command:process.execPath,protocol:'antigravity'},
    legacy:{command:process.execPath,protocol:'text'},
  })
  const {fileSet}=await import('../lib/files.mjs')
  engine.materials=fileSet(root,root)
  const {id}=engine.materials.store([{name:'layout.png',data:'iVBORw0KGgo='},
    {name:'notes.txt',data:Buffer.from('spec').toString('base64')}])
  await goal(engine,readPlan(root),{items:[]},{op:'goal',assignment:'@agy1',title:'混合任务',files:id,
    steps:[{title:'看图',assignment:'@agy1:gemini-4-neon-medium'},
      {title:'整理接口',assignment:'@legacy',hint:{requiresImages:false}}],acceptance:'检查结果'})
  const saved=readPlan(root)
  const steps=engine.prepareSteps(saved,saved.nodes.filter(n=>n.kind==='task'),false)
  assert.deepEqual(steps.map(s=>s.vision),[true,false])
  const [first,second]=steps.map(s=>engine.materials.load(s.files,s.vision))
  assert.equal(first.images.length,1)
  assert.deepEqual(second.images,[])
  assert.match(second.note,/spec/)
  assert.doesNotMatch(second.note,/layout.png/)
})

test('P0.3: Claude Code 支持只读复核（含防偷改树校验）、定时复核与图片内容传递', async (t) => {
  assert.equal(supportsReadOnly('claude'), true)
  assert.equal(supportsVision('claude'), true)
  assert.equal(supportsVision('opencode'), true)

  const root = gitProject(t)
  const reviewScript = path.join(root, '.agent-runs', 'claude-review.cjs')
  fs.mkdirSync(path.dirname(reviewScript), { recursive: true })
  fs.writeFileSync(
    reviewScript,
    `const fs=require('fs')
    const args=process.argv.slice(2)
    let input='';process.stdin.on('data',c=>input+=c)
    process.stdin.on('end',()=>{
      if(input.includes('TAMPER')) fs.writeFileSync('README.md','tampered')
      console.log(JSON.stringify({type:'result',result:JSON.stringify({args,input})+'\\nVERDICT_JSON {"verdict":"PASS","defects":[]}'}))
    })`,
  )
  const devScript = path.join(root, '.agent-runs', 'codex-dev.cjs')
  fs.writeFileSync(
    devScript,
    `const fs=require('fs')
    process.stdin.resume()
    process.stdin.on('end',()=>{
      fs.writeFileSync('feature.txt','done')
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已实现'}}))
    })`,
  )
  const commands = {
    codex: { command: process.execPath, protocol: 'codex', args: [devScript], transport: 'exec' },
    claude: { command: process.execPath, protocol: 'claude', args: [reviewScript] },
  }
  const engine = new Engine(root, () => {}, commands)
  engine.projectToken = () => '@claude'

  // 1. 定时只读复核允许 Claude Code
  let store = {}
  const routines = new Routines(
    () => store,
    (next) => { store = next },
    () => {},
  )
  const created = routines.change(engine, {
    op: 'create', day: null, hour: 9, minute: 0, limit: 3, budget: 10000, goal: '巡检进度', ai: true,
  })
  assert.equal(created.items[0].token, '@claude')

  // 2. Claude Code 非交互支持图片附件并传输图片内容
  const imgPath = path.join(root, 'mock.png')
  fs.writeFileSync(imgPath, 'png')
  const captured = await new Promise((resolve, reject) => {
    let message = ''
    launch(
      {
        agent: 'claude',
        cwd: root,
        prompt: '检查截图',
        materials: { images: [imgPath], note: '' },
        commands,
      },
      (type, val) => {
        if (type === 'message') message = val
        if (type === 'error') reject(Error(val))
        if (type === 'exit') resolve(message)
      },
    )
  })
  const packet=JSON.parse(captured.split('\n')[0])
  assert(packet.args.includes('--input-format'))
  assert.deepEqual(JSON.parse(packet.input).message.content[1],{
    type:'image',source:{type:'base64',media_type:'image/png',data:Buffer.from('png').toString('base64')}
  })

  // 3. Claude Code 只读复核若偷改文件，被树哈希强校验拦截
  const saved = await goal(engine, readPlan(root), { items: [] }, {
    op: 'goal',
    title: '功能实现 TAMPER',
    assignment: '@codex',
    reviewer: '@claude',
    steps: [{ title: '编写功能', assignment: '@codex' }],
    acceptance: '检查功能',
  })
  const run = engine.start(null, saved.revision, { auto: true, selection: [saved.line] })
  await waitForStatus(run, 'blocked')
  assert.match(run.error, /复核期间文件发生了变化/)
})

test('P0.1 + P0.4: 已确认分工中途撞 429 自动跨池接力并生成调度收益账单', async (t) => {
  const root = gitProject(t)
  const limitScript = path.join(root, '.agent-runs', 'limit-mid.cjs')
  const finishScript = path.join(root, '.agent-runs', 'finish-mid.cjs')
  fs.mkdirSync(path.dirname(limitScript), { recursive: true })
  fs.writeFileSync(
    limitScript,
    `const fs=require('fs')
    process.stdin.resume()
    process.stdin.on('end',()=>{
      fs.writeFileSync('a.txt','from-first')
      console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',command:'node -v',exit_code:0}}))
      console.error('429 rate limit exceeded')
      process.exitCode=1
    })`,
  )
  fs.writeFileSync(
    finishScript,
    `const fs=require('fs')
    let input='';process.stdin.on('data',c=>input+=c)
    process.stdin.on('end',()=>{
      if(!fs.existsSync('a.txt')) throw Error('missing partial work')
      fs.writeFileSync('b.txt', input.includes('a.txt') ? 'handoff-ok' : 'no-handoff')
      console.log(JSON.stringify({type:'result',result:'已完成接力'}))
    })`,
  )
  const commands = {
    codex: { command: process.execPath, protocol: 'codex', args: [limitScript], transport: 'exec', models: ['mini'] },
    claude: { command: process.execPath, protocol: 'claude', args: [finishScript], models: ['sonnet'] },
  }
  const engine = new Engine(root, () => {}, commands)
  const settings = { pool: [], relay:{claude:true}, relayScope:'any', mode: 'balanced' }
  engine.scheduler = new Scheduler(engine, () => settings, (next) => Object.assign(settings, next), () => ({}))
  engine.scheduler.refresh=async()=>{}
  engine.scheduler.observe('claude',{windows:[{window:'5h',remaining:65,at:Date.now()}]})
  const saved = await goal(engine, readPlan(root), { items: [] }, {
    op: 'goal',
    title: '跨号中途接力验证',
    assignment: '@codex',
    mode: 'balanced',
    smart: true,
    pool: ['codex', 'claude'],
    steps: [{
      title: '完成两项改动',
      dynamic: true,
      assignment: '@codex:mini',
      hint: { title: '完成两项改动', token: '@codex:mini', level: 'low', domain: 'general', reason: '首选轻模型。' },
    }],
    acceptance: '保留 a.txt 并补充 b.txt',
  })
  const run = engine.start(null, saved.revision, { auto: true, selection: [saved.line] })
  await waitForStatus(run, 'review_ready')

  assert.equal(fs.readFileSync(path.join(run.cwd, 'a.txt'), 'utf8'), 'from-first')
  assert.equal(fs.readFileSync(path.join(run.cwd, 'b.txt'), 'utf8'), 'handoff-ok')
  assert.equal(run.steps[0].agent, 'claude')
  assert.deepEqual(run.steps[0].routing.pool,['codex'])
  assert.deepEqual(run.steps[0].routing.relay,['claude'])
  assert.equal(run.steps[0].failovers, 1)
  const digest = routingSummary(run)
  assert.equal(digest.failovers, 1)
  assert.deepEqual(digest.accounts.sort(), ['claude', 'codex'])
  assert.equal(digest.lowEffortSteps, 0)
  assert.equal(digest.entries.length, 1)
})

test('P0.1: 池内全部账号均限额时停在 blocked 并保留现场，普通报错不误切号', async (t) => {
  const root = gitProject(t)
  const limitScript = path.join(root, '.agent-runs', 'all-limit.cjs')
  const failScript = path.join(root, '.agent-runs', 'plain-fail.cjs')
  fs.mkdirSync(path.dirname(limitScript), { recursive: true })
  fs.writeFileSync(
    limitScript,
    `const fs=require('fs')
    process.stdin.resume()
    process.stdin.on('end',()=>{
      fs.writeFileSync('kept.txt','still-here')
      console.error('quota exceeded')
      process.exitCode=1
    })`,
  )
  fs.writeFileSync(
    failScript,
    `process.stdin.resume();process.stdin.on('end',()=>{console.error('syntax error');process.exitCode=1})`,
  )

  // 全池耗尽
  const e1 = new Engine(root, () => {}, {
    codex: { command: process.execPath, protocol: 'codex', args: [limitScript], transport: 'exec', models: ['mini'] },
  })
  e1.scheduler = new Scheduler(e1, () => ({ pool: [], mode: 'balanced', failover: 'auto' }), () => {}, () => ({}))
  const s1 = await goal(e1, readPlan(root), { items: [] }, {
    op: 'goal', title: '单号耗尽', assignment: '@codex', mode: 'balanced', pool: ['codex'],
    steps: [{ title: '任务A', dynamic: true, assignment: '@codex' }], acceptance: '检查',
  })
  const r1 = e1.start(null, s1.revision, { auto: true, selection: [s1.line] })
  await waitForStatus(r1, 'blocked')
  assert.equal(fs.readFileSync(path.join(r1.cwd, 'kept.txt'), 'utf8'), 'still-here')
  assert.match(r1.error, /无可用额度|限额/)

  // 普通代码错误不触发切号（独立项目目录）
  const root2 = gitProject(t)
  const failScript2 = path.join(root2, '.agent-runs', 'plain-fail.cjs')
  fs.mkdirSync(path.dirname(failScript2), { recursive: true })
  fs.writeFileSync(
    failScript2,
    `process.stdin.resume();process.stdin.on('end',()=>{console.error('syntax error');process.exitCode=1})`,
  )
  const e2 = new Engine(root2, () => {}, {
    codex: { command: process.execPath, protocol: 'codex', args: [failScript2], transport: 'exec', models: ['mini'] },
    claude: { command: process.execPath, protocol: 'claude', args: [failScript2], models: ['sonnet'] },
  })
  e2.scheduler = new Scheduler(e2, () => ({ pool: ['claude'], mode: 'balanced', failover: 'auto' }), () => {}, () => ({}))
  const s2 = await goal(e2, readPlan(root2), { items: [] }, {
    op: 'goal', title: '普通报错', assignment: '@codex', mode: 'balanced', pool: ['codex', 'claude'],
    steps: [{ title: '任务B', dynamic: true, assignment: '@codex' }], acceptance: '检查',
  })
  const r2 = e2.start(null, s2.revision, { auto: true, selection: [s2.line] })
  await waitForStatus(r2, 'failed')
  assert.equal(r2.steps[0].agent, 'codex')
  assert.equal(r2.steps[0].failovers || 0, 0)
})


test('自动接力独立于自动调度，保留旧授权、主动关闭与账号类型',()=>{
  const engine={agentNames:()=>['codex','claude','backup','scan','key'],commands:{key:{keyProfile:true}}}
  let stored={pool:['claude','key']}
  const boot=()=>new Scheduler(engine,()=>stored,v=>{stored=v})
  const scheduler=boot()
  assert.deepEqual(scheduler.relayIds(),['claude'])
  scheduler.configure('codex',['scan'])
  assert.deepEqual(scheduler.relayIds(),['claude'])
  assert.equal(scheduler.setRelay('backup',true,true),true)
  assert.deepEqual(scheduler.ids('codex'),['codex','scan'])
  assert.deepEqual(scheduler.relayIds(),['claude','backup'])
  scheduler.setRelay('backup',false)
  assert.equal(boot().setRelay('backup',true,true),false)
  assert.deepEqual(boot().relayIds(),['claude'])
  assert.throws(()=>scheduler.setRelay('missing',true))
  scheduler.setRelay('claude',false)
  scheduler.resources=()=>[{agent:'claude',protocol:'claude',available:true,models:['sonnet'],stats:{}}]
  const step={agent:'codex',node:{title:'更新页面',meta:{}},routing:{owner:'codex',pool:['codex','claude'],mode:'balanced',level:'low'}}
  assert.throws(()=>scheduler.selectRelay(step,['codex']),/账号不可用/)
})
test('默认接力并等待，已保存的四种限额策略保持不变',()=>{
  for(const failover of [undefined,'auto','pause','wait','pool-wait']){
    const stored=Object.freeze({failover})
    const scheduler=new Scheduler({},()=>stored)
    assert.equal(scheduler.settings().failover,failover??'pool-wait')
  }
})
test('额度队列按实际窗口、预留、模型和跨午夜时段判断',()=>{
  const w={required:[]},s={routing:{level:'medium'},model:'gemini'}
  const a={available:true,windows:[{group:'Gemini',window:'5h',at:10,remaining:60},{group:'Gemini',window:'weekly',at:10,remaining:0,reset:80},{group:'GPT',at:10,remaining:0}]}
  assert.equal(quotaDecision(a,s,w,10,20).next,80)
  a.windows[1].remaining=9
  assert.equal(quotaDecision(a,s,w,10,20).ready,true)
  assert(!quotaDecision(a,s,w,10,20,10).ready)
  assert(!quotaDecision(a,s,w,11,20).ready)
  assert(!quotaDecision(a,s,w,10,81).ready)
  assert(!quotaDecision({...a,cached:true},s,w,10,20).ready)
  assert(!quotaDecision(a,s,{required:['unknown']},10,20).ready)
  assert(!quotaDecision(a,{model:'other'},w,10,20).ready)
  const at=h=>new Date(2026,5,2,h).getTime()
  assert.equal(nextAllowed(at(8),'22:00-07:00'),at(22))
  assert.equal(nextAllowed(at(23),'22:00-07:00'),at(23))
})
for(const scenario of ['restore','changed','cancel','revoked','stale','busy','folder','folderEdited'])test('限额保留会话并安全恢复 '+scenario,async t=>{
  const folder=scenario.startsWith('folder')
  const root=gitProject(t)
  const file=path.join(root,'.agent-runs','fake.cjs')
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,`const fs=require('fs')
    process.stdin.resume()
    process.stdin.on('end',()=>{
      if(fs.existsSync('kept.txt')){
        fs.writeFileSync('continued.txt',process.argv.join(' '))
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'done'}}))
      }else{
        fs.writeFileSync('kept.txt','first')
        console.log(JSON.stringify({type:'thread.started',thread_id:'saved-thread'}))
        console.error('quota exceeded')
        process.exitCode=1
      }
    })`)
  let grant
  function boot(){
    const e=new Engine(root,()=>{},{codex:{command:process.execPath,protocol:'codex',args:[file],transport:'exec',models:['mini']}})
    e.scheduler=new Scheduler(e,()=>({pool:[],mode:'balanced'}),()=>{},()=>({}))
    if(folder)e.folder=true
    e.quotaGrant=(r,g)=>g===undefined?grant:(grant=g)
    return e
  }
  let e=boot()
  const spec=await goal(e,readPlan(root),{items:[]},{op:'goal',schema:folder?2:undefined,title:'自动等待',assignment:'@codex',mode:'balanced',pool:['codex'],steps:[{title:'任务A',dynamic:true,assignment:'@codex'}],acceptance:'检查'})
  let r=e.start(null,spec.revision,{auto:true,selection:[spec.line]})
  await waitForStatus(r,'blocked')
  assert.equal(r.steps[0].session,'saved-thread')
  assert.ok(r.quotaWait,r.error)
  e=boot()
  r=e.runs.get(r.id)
  const q=new QuotaQueue(()=>[e])
  e.scheduler.probe=async id=>{
    if(scenario==='cancel')e.action(r.id,'cancelQuota')
    e.scheduler.observe(id,{windows:[{window:'5h',remaining:75,at:Date.now()}]})
    e.scheduler.resources=()=>[{agent:id,protocol:'codex',available:true,windows:[{window:'5h',remaining:75,at:Date.now()}]}]
  }
  if(scenario==='changed')fs.writeFileSync(path.join(r.cwd,'kept.txt'),'user')
  if(scenario==='folderEdited')fs.writeFileSync(path.join(root,'README.md'),'external edit')
  r.quotaWait.next=0
  if(scenario==='revoked')grant=null
  if(scenario==='stale'){
    e.scheduler.probe=async()=>{}
    for(let i=0;i<3;i++){
      await q.tick()
      assert.equal(r.quotaWait.misses,i+1)
      assert(r.quotaWait.next>Date.now())
      r.quotaWait.next=0
    }
  }
  if(scenario==='busy'){
    e.runs.set('another',{steps:[{agent:'codex'}],index:0,status:'running'})
    await q.tick()
    assert.match(r.quotaWait.reason,/空闲/)
    e.action(r.id,'cancelQuota')
  }
  await Promise.all([q.tick(),q.tick()])
  assert.equal(r.quotaWait,undefined)
  assert(!grant)
  if(scenario==='restore'||scenario==='folder'){
    assert.equal(r.status,'running',r.error)
    assert.equal(r.steps[0].quotaAttempts,1)
    await waitForStatus(r)
    assert.match(fs.readFileSync(path.join(r.cwd,'continued.txt'),'utf8'),/saved-thread/)
  }else{
    assert.equal(r.status,'blocked')
    assert(!fs.existsSync(path.join(r.cwd,'continued.txt')))
  }
})

test('接力优先选择有实际余额的模型，跳过共用额度、未授权和已尝试账号',()=>{
  const pool=['codex','unknown','claude','shared']
  const scheduler=new Scheduler({agentNames:()=>pool},()=>({mode:'balanced',pool,relayScope:'any'}))
  const resource=(agent,remaining)=>({agent,protocol:agent==='claude'?'claude':'codex',available:true,models:['mini'],stats:{},windows:remaining==null?[]:[{window:'5h',remaining,at:Date.now()}]})
  scheduler.resources=()=>[resource('unknown'),resource('outside',100),{...resource('shared',100),sharedWith:['codex']},resource('claude',22)]
  const s={agent:'codex',model:'mini',node:{title:'修改页面',meta:{}},routing:{owner:'codex',pool,level:'medium',domain:'ui',mode:'balanced',confirmed:'@codex:mini',backup:'@unknown:mini'}}
  scheduler.selectRelay(s,['codex'])
  assert.equal(s.agent,'claude')
  scheduler.selectRelay(s,['codex','claude'])
  assert.equal(s.agent,'unknown')
})

test('复核中途触发限额时，同模型同强度换号并在只读沙箱重查差异',async t=>{
  const root=gitProject(t)
  const script=path.join(root,'.agent-runs','review-relay.cjs')
  fs.mkdirSync(path.dirname(script),{recursive:true})
  fs.writeFileSync(script,`
    const fs=require('node:fs'),args=process.argv.slice(2)
    let input=''
    process.stdin.on('data',c=>input+=c)
    process.stdin.on('end',()=>{
      const msg=text=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
      if(args[0]==='work'){fs.writeFileSync('one.txt','confirmed');msg('已写入 one.txt');return}
      if(!args.includes('read-only'))throw Error('review sandbox required')
      if(args[0]==='first'){console.error('usage limit reached');process.exitCode=1;return}
      if(!input.includes('one.txt')||fs.readFileSync('one.txt','utf8')!=='confirmed')throw Error('review context missing')
      msg('VERDICT_JSON {"verdict":"PASS","defects":[]}')
    })`)
  const cli=name=>({command:process.execPath,protocol:'codex',args:[script,name],transport:'exec',models:['mini','standard']})
  const engine=new Engine(root,()=>{},{codex:cli('work'),first:cli('first'),second:cli('second')})
  const settings={mode:'balanced',pool:['first'],relay:{second:true},reserve:5}
  const scheduler=engine.scheduler=new Scheduler(engine,()=>settings,()=>{},()=>({}))
  scheduler.refresh=async()=>{}
  for(const id of ['codex','first','second'])scheduler.observe(id,{windows:[{window:'5h',remaining:70,at:Date.now()}]})
  const plan=await goal(engine,readPlan(root),{items:[]},{
    op:'goal',title:'写入 one.txt',assignment:'@codex:mini',reviewer:'@first:standard~medium',
    steps:[{title:'新增 one.txt',assignment:'@codex:mini'}],acceptance:'文件内容为 confirmed'
  })
  const run=engine.start(null,plan.revision,{auto:true,selection:[plan.line]})
  await waitForStatus(run,'review_ready')
  assert.deepEqual(run.snapshots.map(s=>s.agent),['codex','first','second'])
  const last=run.snapshots.at(-1)
  assert.equal(last.role,'review')
  assert.equal(last.model,'standard')
  assert.equal(last.effort,'medium')
  assert.equal(last.verdict.state,'PASS')
  assert.equal(last.session,false)
  assert.deepEqual(run.files,['one.txt'])
})
