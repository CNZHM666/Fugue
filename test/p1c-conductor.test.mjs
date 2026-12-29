import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { ConductorBridge, MCP_TOOLS, shouldEnableConductor } from '../lib/mcp.mjs'
import { Engine } from '../lib/engine.mjs'
import { Scheduler } from '../lib/scheduler.mjs'
import { goal } from '../lib/goals.mjs'
import { readPlan } from '../lib/outline.mjs'
import { setup } from '../lib/git.mjs'
import { launch } from '../lib/agents.mjs'

function gitProject(t, planText = '# P1C\n- 收件箱\n') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p1c-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }))
  const run = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  run('init', '-b', 'main')
  run('config', 'user.email', 'test@fugue.local')
  run('config', 'user.name', 'Fugue Test')
  fs.writeFileSync(path.join(root, 'PLAN.md'), planText)
  fs.writeFileSync(path.join(root, 'index.txt'), 'hello\n')
  run('add', '.')
  run('commit', '-m', 'init')
  return root
}

test('P1-C: server.mjs 暴露 Pi 与 OpenCode 官方 SVG 路由', () => {
  const serverCode = fs.readFileSync(path.join(process.cwd(), 'server.mjs'), 'utf8')
  assert.match(serverCode, /'pi'/)
  assert.match(serverCode, /'opencode'/)
  assert.equal(fs.existsSync(path.join(process.cwd(), 'web', 'icons', 'pi.svg')), true)
  assert.equal(fs.existsSync(path.join(process.cwd(), 'web', 'icons', 'opencode.svg')), true)
})

test('P1-C: 按用户设置激活委派，任何难度都不能绕过权限', () => {
  let maxSubtasks
  const engine = { scheduler: {settings:()=>({maxSubtasks})} }
  const routing = { owner: 'codex', pool: ['codex', 'claude'], level: 'low' }
  // 未设置时默认关闭
  assert.equal(
    shouldEnableConductor(engine, { steps: [{}], title: '修圆角' }, { routing }),
    false,
  )
  assert.equal(shouldEnableConductor(engine,{steps:[{},{}]}, {routing}),false)
  maxSubtasks=2
  assert.equal(shouldEnableConductor(engine,{title:'修圆角'}, {routing}),true)
  for(const title of ['独立完成别找其它模型','请自己完成。','不要委派','不要拆分']){
    assert.equal(shouldEnableConductor(engine,{title}, {routing}),true,title)
  }
  for(const flags of [{locked:true},{manual:true}]){
    assert.equal(shouldEnableConductor(engine,{}, {routing:{...routing,...flags}}),true)
  }
  // 多步骤目标：激活
  assert.equal(
    shouldEnableConductor(engine, { steps: [{}, {}], title: '优化首页' }, { routing }),
    true,
  )
  // 高难度单步：激活
  assert.equal(
    shouldEnableConductor(engine, { steps: [{}], title: '架构迁移' }, { routing: { ...routing, level: 'high' } }),
    true,
  )
  // 直写/只读复核/本地文件夹：严格关闭
  assert.equal(
    shouldEnableConductor(engine, { direct: true, steps: [{}, {}] }, { routing }),
    false,
  )
  assert.equal(
    shouldEnableConductor(engine, { folder: true, steps: [{}, {}] }, { routing }),
    false,
  )
  assert.equal(
    shouldEnableConductor(engine, { steps: [{}, {}] }, { review: true, routing }),
    false,
  )
})

test('P1-C: 4 原语 Conductor MCP 端到端（额度查询、动态派发合入、越权拦截、升级与大纲同步）', async (t) => {
  const root = gitProject(t)
  const workerScript = path.join(root, '.agent-runs', 'sub-worker.cjs')
  fs.mkdirSync(path.dirname(workerScript), { recursive: true })
  fs.writeFileSync(
    workerScript,
    `const fs=require('fs')
    process.stdin.resume()
    process.stdin.on('end',()=>{
      fs.writeFileSync('sub.txt','from-subtask\\n')
      console.log(JSON.stringify({type:'result',result:'子任务完成'}))
    })`,
  )
  const commands = {
    codex: { command: process.execPath, protocol: 'codex', args: [workerScript], transport: 'exec', models: ['mini', 'gpt-6-pro'] },
    claude: { command: process.execPath, protocol: 'claude', args: [workerScript], models: ['sonnet'] },
    other: { command: process.execPath, protocol: 'claude', args: [workerScript], models: ['opus'] },
  }
  const engine = new Engine(root, () => {}, commands)
  const settings = { pool: ['claude'], mode: 'balanced', reserve: 5, expensive: 'complex', maxSubtasks:1 }
  const scheduler = (engine.scheduler = new Scheduler(engine, () => settings, () => {}, () => ({})))
  scheduler.observe('codex', { primary: { usedPercent: 20, resetsAt: Math.floor(Date.now() / 1000) + 1800 } })
  scheduler.observe('claude', { five_hour: { used_percentage: 30, resets_at: Math.floor(Date.now() / 1000) + 3600 } })

  const saved = await goal(engine, readPlan(root), { items: [] }, {
    op: 'goal',
    title: '自由调度多模块重构',
    smart:true,
    assignment: '@codex',
    mode: 'balanced',
    pool: ['codex', 'claude'],
    steps: [{ title: '主任务', assignment: '@codex:mini', dynamic: true, hint:{token:'@codex:mini',level:'medium'} }],
    acceptance: '完成重构',
  })
  const plan = readPlan(root)
  const taskNode = plan.nodes.find((n) => n.kind === 'task')
  const goalNode = plan.nodes.find((n) => n.meta.goal === '1')
  const runDir = path.join(root, '.agent-runs', 'runs', '11111111-1111-1111-1111-111111111111')
  fs.mkdirSync(runDir, { recursive: true })
  const run = {
    id: '11111111-1111-1111-1111-111111111111',
    title: goalNode.title,
    record: path.join(runDir, 'run.json'),
    steps: [],
    index: 0,
  }
  setup(root, run)
  t.after(() => {
    try { execFileSync('git', ['worktree', 'remove', '--force', run.cwd], { cwd: root }) } catch {}
  })
  const step = {
    agent: 'codex',
    model: 'mini',
    goal: goalNode.meta.uid,
    conductor:goalNode.meta.conductor==='1',
    node: taskNode,
    routing: { owner: 'codex', pool: ['codex', 'claude'], mode: 'balanced', level: 'high' },
  }
  run.steps.push(step)

  const bridge = new ConductorBridge()
  bridge.setPort(4317)
  const { token } = bridge.register(engine, run, step, { maxSubtasks: 1, maxConcurrent: 2 })

  // 1. tools/list 返回 4 个标准原语
  const listRes = await bridge.handleRpc(token, { id: 1, method: 'tools/list' })
  assert.deepEqual(
    listRes.result.tools.map((x) => x.name),
    MCP_TOOLS.map((x) => x.name),
  )

  // 2. fugue_quota_pool 仅返回已授权池（不含 other）
  const poolRes = await bridge.callTool(token, 'fugue_quota_pool', {})
  assert.deepEqual(poolRes.accounts.map((a) => a.agent).sort(), ['claude', 'codex'])
  assert.equal(poolRes.subtasksRemaining, 1)

  // 3. fugue_dispatch_subtask 拦截越权账号 other
  await assert.rejects(
    bridge.callTool(token, 'fugue_dispatch_subtask', { title: '越权测试', prompt: 'x', target: '@other:opus' }),
    /不在本项目已授权池内/,
  )

  // 4. 正常派发子任务并经 merge-tree 合入主工作区
  const parentChange = run.pendingChange = {id:'parent',baseline:'original'}
  const subRes = await bridge.callTool(token, 'fugue_dispatch_subtask', {
    title: '拆分模块',
    prompt: '写出 sub.txt',
    delivery:'files',expectedFiles:['sub.txt'],
    target: '@claude:sonnet~low',
  })
  assert.equal(subRes.status, 'ok')
  assert.equal(subRes.agent, 'claude')
  assert.equal(subRes.effort, 'low')
  assert.deepEqual(subRes.files, ['sub.txt'])
  assert.deepEqual(subRes.mergedFiles,['sub.txt'])
  assert.deepEqual(subRes.missingFiles,[])
  assert.equal(bridge.sessions.size,1)
  assert.equal(fs.readFileSync(path.join(run.cwd, 'sub.txt'), 'utf8').replace(/\r\n/g, '\n'), 'from-subtask\n')
  assert.equal(run.dynamicSubtasks.length, 1)
  assert.equal(run.pendingChange,parentChange)
  assert.equal(run.dynamicSubtasks[0].parentId,step.node.meta.uid)
  assert.deepEqual(subRes.handoff.files,['sub.txt'])

  // 5. 超过 maxSubtasks 上限被硬护栏拦截
  await assert.rejects(
    bridge.callTool(token, 'fugue_dispatch_subtask', { title: '超限任务', prompt: 'x' }),
    /动态子任务上限/,
  )

  // 旧难度策略不能自动授权高消耗模型。必须明确允许，且由主 Agent 指定目标。
  assert.equal(scheduler.settings().expensive,'manual')
  const denied = await bridge.callTool(token,'fugue_request_escalation',{
    reason:'复杂任务不授予额外权限',suggestedTarget:'@codex:gpt-6-pro~high'})
  assert.equal(denied.approved,false)
  assert.match(denied.reason,/高消耗/)
  assert.equal(step.pendingUpgrade,undefined)
  settings.expensive='allow'
  const noTarget=await bridge.callTool(token,'fugue_request_escalation',{reason:'需要调整'})
  assert.equal(noTarget.approved,false)
  assert.equal(step.pendingUpgrade,undefined)
  const esc = await bridge.callTool(token, 'fugue_request_escalation', {
    reason: '发现复杂并发死锁',
    suggestedTarget: '@codex:gpt-6-pro~high',
  })
  assert.equal(esc.approved, true)
  assert.equal(esc.target, '@codex:gpt-6-pro')
  assert.equal(esc.effort, 'high')

  // 7. 释放 token 后立即失效
  bridge.release(token)
  await assert.rejects(bridge.callTool(token, 'fugue_quota_pool', {}), /已失效/)
})

test('P1-C: launch 按协议向 Claude/Codex 正确注入 MCP 配置并在退出后清理临时文件', async (t) => {
  const root = gitProject(t)
  const probe = path.join(root, '.agent-runs', 'mcp-probe.cjs')
  fs.mkdirSync(path.dirname(probe), { recursive: true })
  fs.writeFileSync(
    probe,
    `const fs=require('fs')
    const args=process.argv.slice(2)
    const idx=args.indexOf('--mcp-config')
    const cfg=idx>=0?fs.readFileSync(args[idx+1],'utf8'):null
    process.stdin.resume()
    process.stdin.on('end',()=>{
      console.log(JSON.stringify({type:'result',result:JSON.stringify({args,cfg,cfgPath:idx>=0?args[idx+1]:null,envToken:process.env.FUGUE_MCP_TOKEN||null})}))
    })`,
  )
  const commands = {
    claude: { command: process.execPath, protocol: 'claude', args: [probe] },
    codex: { command: process.execPath, protocol: 'codex', args: [probe], transport: 'exec' },
  }
  const runProbe = (agent) =>
    new Promise((resolve, reject) => {
      let msg = ''
      launch(
        {
          agent,
          cwd: root,
          prompt: 'hello',
          commands,
          mcp: { url: 'http://127.0.0.1:4317/mcp', token: 'secret-tok' },
        },
        (type, val) => {
          if (type === 'message') msg = val
          if (type === 'error') reject(Error(val))
          if (type === 'exit') resolve(JSON.parse(msg))
        },
      )
    })

  const claudeOut = await runProbe('claude')
  assert(claudeOut.cfgPath, 'claude should get --mcp-config')
  assert.match(claudeOut.cfg, /Bearer secret-tok/)
  assert.equal(fs.existsSync(claudeOut.cfgPath), false, 'temp mcp config must be cleaned up')

  const codexOut = await runProbe('codex')
  assert.equal(codexOut.envToken, 'secret-tok')
  assert(codexOut.args.some((a) => a.includes('mcp_servers.fugue.url=')))
})

test('动态委派按交付类型核验，缺少目标、无改动、越权或阻塞不误报完成',async t=>{
  const root=gitProject(t)
  const dir=path.join(root,'.agent-runs','contracts')
  fs.mkdirSync(dir,{recursive:true})
  const script=path.join(dir,'worker.cjs')
  fs.writeFileSync(script,"let body='';process.stdin.on('data',x=>body+=x).on('end',()=>{"+
    "if(body.includes('WRITE_OTHER'))require('fs').writeFileSync('other.txt','wrong');"+
    "console.log(JSON.stringify({type:'result',result:body.includes('BLOCKED')?'HANDOFF {\"status\":\"blocked\"}':'draft'}))})")
  const engine=new Engine(root,()=>{},{claude:{command:process.execPath,protocol:'claude',args:[script],models:['sonnet']}})
  const cfg={mode:'balanced',reserve:5,maxSubtasks:1}
  const scheduler=engine.scheduler=new Scheduler(engine,()=>cfg,()=>{},()=>({}))
  scheduler.observe('claude',{five_hour:{used_percentage:25,resets_at:Math.floor(Date.now()/1000)+3600}})
  const step={agent:'claude',model:'sonnet',goal:'g',modern:true,conductor:true,node:{title:'主任务',meta:{uid:'s'}},
    routing:{owner:'claude',pool:['claude'],mode:'balanced',level:'medium'}}
  const run={id:'44444444-4444-4444-4444-444444444444',status:'running',record:path.join(dir,'run.json'),steps:[step],index:0,snapshots:[]}
  setup(root,run)
  const bridge=new ConductorBridge()
  bridge.setPort(4317)
  const check=async args=>{
    run.dynamicSubtasks=[]
    const {token}=bridge.register(engine,run,step)
    try{return await bridge.callTool(token,'fugue_dispatch_subtask',{title:'测试',prompt:'plain',target:'@claude:sonnet',...args})}
    finally{bridge.release(token);assert.equal(bridge.sessions.size,0)}
  }
  await assert.rejects(check({delivery:'files',readonly:true}),/只读/)
  await assert.rejects(check({expectedFiles:['../escape.txt']}),/相对路径/)
  assert.equal((await check({readonly:false})).status,'partial')
  assert.equal((await check({delivery:'draft'})).status,'ok')
  assert.equal((await check({delivery:'research',prompt:'BLOCKED'})).status,'blocked')
  const result=await check({delivery:'files',expectedFiles:['index.txt'],prompt:'WRITE_OTHER'})
  assert.equal(result.status,'partial')
  assert.deepEqual(result.missingFiles,['index.txt'])
  assert.deepEqual(result.mergedFiles,[])
  assert.equal(fs.existsSync(path.join(run.cwd,'other.txt')),false)
  assert.equal((await check({delivery:'draft',prompt:'WRITE_OTHER'})).status,'failed')
  assert.equal(fs.existsSync(path.join(run.cwd,'other.txt')),false)
})

test('动态子任务限额时复用检查点，换号计调用但不增加分工，撤权立即中止',async t=>{
  for(const revoke of [false,true]){
    const root=gitProject(t)
    const dir=path.join(root,'.agent-runs','relay')
    fs.mkdirSync(dir,{recursive:true})
    const script=path.join(dir,'worker.cjs')
    fs.writeFileSync(script,`const fs=require('fs')
      process.stdin.resume()
      process.stdin.on('end',()=>{
        if(!fs.existsSync('partial.txt')){
          fs.writeFileSync('partial.txt','progress')
          console.error('usage limit reached')
          process.exitCode=1
        }else{
          fs.writeFileSync('final.txt',fs.readFileSync('partial.txt'))
          console.log(JSON.stringify({type:'result',result:'完成'}))
        }
      })`)
    const worker={command:process.execPath,protocol:'claude',args:[script],models:['sonnet']}
    const engine=new Engine(root,()=>{},{claude:worker,backup:{...worker}})
    const cfg={pool:['backup'],relay:{backup:true},failover:'auto',mode:'balanced',reserve:5,maxSubtasks:1}
    const scheduler=engine.scheduler=new Scheduler(engine,()=>cfg,()=>{},()=>({}))
    for(const id of ['claude','backup'])scheduler.observe(id,{five_hour:{used_percentage:25,resets_at:Math.floor(Date.now()/1000)+3600}})
    scheduler.refreshRelay=async()=>{if(revoke)cfg.relay.backup=false}
    const step={agent:'claude',model:'sonnet',goal:'g',modern:true,conductor:true,node:{title:'主任务',meta:{uid:'s'}},
      routing:{owner:'claude',pool:['claude','backup'],relay:['backup'],mode:'balanced',level:'medium'}}
    const run={id:'22222222-2222-2222-2222-222222222222',status:'running',record:path.join(dir,'run.json'),steps:[step],index:0,snapshots:[]}
    setup(root,run)
    const bridge=new ConductorBridge()
    bridge.setPort(4317)
    const {token}=bridge.register(engine,run,step)
    const result=await bridge.callTool(token,'fugue_dispatch_subtask',{title:'检查接力',prompt:'核对进度',target:'@claude:sonnet'})
    assert.equal(result.status,revoke?'failed':'ok',result.error)
    assert.equal(run.dynamicSubtasks.length,revoke?1:2)
    assert.equal(fs.existsSync(path.join(run.cwd,'final.txt')),!revoke)
    if(!revoke){
      assert.equal(run.dynamicSubtasks[0].relayTo,'backup')
      assert.equal(fs.readFileSync(path.join(run.cwd,'final.txt'),'utf8'),'progress')
    }
    assert.equal((await bridge.callTool(token,'fugue_quota_pool',{})).subtasksRemaining,0)
    bridge.release(token)
  }
})

test('并行两路同时限额，保留互不覆盖的进度及成功分支，余下任务逐个接力',async t=>{
  const {runWave}=await import('../lib/parallel.mjs')
  const root=gitProject(t)
  const dir=path.join(root,'.agent-runs','wave')
  fs.mkdirSync(dir,{recursive:true})
  const script=path.join(dir,'worker.cjs')
  fs.writeFileSync(script,`const fs=require('fs'),name=process.argv[2]
    process.stdin.resume()
    process.stdin.on('end',()=>{
      fs.writeFileSync(name+'.txt',name)
      if(name==='c')console.log(JSON.stringify({type:'result',result:'完成'}))
      else{console.error('usage limit reached');process.exitCode=1}
    })`)
  const ids=['a','b','c']
  const engine=new Engine(root,()=>{},Object.fromEntries(ids.map(id=>[id,{command:process.execPath,protocol:'claude',args:[script,id],models:['sonnet']}])))
  engine.scheduler={settings:()=>({}),block(){}}
  engine.materials={load(){}}
  const steps=ids.map(id=>({agent:id,model:'sonnet',node:{title:'写入 '+id,meta:{uid:id,area:id+'.txt'}},
    prompt:'创建文件',context:{rows:[]},routing:{owner:'a',mode:'balanced',pool:ids}}))
  const run={id:'33333333-3333-3333-3333-333333333333',title:'分工',record:path.join(dir,'run.json'),steps,index:0,snapshots:[]}
  setup(root,run)
  const first=await runWave(engine,run,[0,1,2])
  assert.equal(first.index,0)
  assert.ok(first.limited)
  assert.equal(run.steps[2].integrated,true)
  assert.ok(run.steps[1].pendingLimit)
  for(const id of ids)assert.equal(fs.readFileSync(path.join(run.cwd,id+'.txt'),'utf8'),id)
  let next
  engine.limited=(_r,s)=>{next=s.agent}
  run.index=1
  engine.execute(run)
  assert.equal(next,'b')
  assert.equal(run.steps[1].pendingLimit,undefined)
})
