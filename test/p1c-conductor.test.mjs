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

test('P1-C: 按需激活策略 — 简单单步零开销，复杂/多步目标才开启调度桥', () => {
  const engine = { scheduler: {} }
  const routing = { owner: 'codex', pool: ['codex', 'claude'], level: 'low' }
  // 简单单步低难度：不激活
  assert.equal(
    shouldEnableConductor(engine, { steps: [{}], title: '修圆角' }, { routing }),
    false,
  )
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
  const settings = { pool: ['claude'], mode: 'balanced', reserve: 5, expensive: 'complex' }
  const scheduler = (engine.scheduler = new Scheduler(engine, () => settings, () => {}, () => ({})))
  scheduler.observe('codex', { primary: { usedPercent: 20, resetsAt: Math.floor(Date.now() / 1000) + 1800 } })
  scheduler.observe('claude', { five_hour: { used_percentage: 30, resets_at: Math.floor(Date.now() / 1000) + 3600 } })

  const saved = await goal(engine, readPlan(root), { items: [] }, {
    op: 'goal',
    title: '自由调度多模块重构',
    assignment: '@codex',
    mode: 'balanced',
    pool: ['codex', 'claude'],
    steps: [{ title: '主任务', assignment: '@codex', dynamic: true }],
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
    target: '@claude:sonnet~low',
  })
  assert.equal(subRes.status, 'ok')
  assert.equal(subRes.agent, 'claude')
  assert.equal(subRes.effort, 'low')
  assert.deepEqual(subRes.files, ['sub.txt'])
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

  // 6. fugue_request_escalation 批准高阶升级
  const esc = await bridge.callTool(token, 'fugue_request_escalation', {
    reason: '发现复杂并发死锁',
    suggestedTarget: '@codex:gpt-6-pro~high',
  })
  assert.equal(esc.approved, true)
  assert.equal(esc.target, '@codex:gpt-6-pro')
  assert.equal(esc.effort, 'high')

  // 7. fugue_sync_outline 同步动态子任务与备注到 PLAN.md（且保持磁盘干净）
  const syncRes = await bridge.callTool(token, 'fugue_sync_outline', {
    operations: [
      { op: 'add', title: '动态子任务：拆分模块' },
      { op: 'note', title: '已合入 sub.txt' },
    ],
  })
  assert.equal(syncRes.synced, 2)
  const afterPlan = readPlan(root)
  assert(afterPlan.nodes.some((n) => n.title === '动态子任务：拆分模块'))
  assert(afterPlan.text.includes('摘要：已合入 sub.txt'))

  // 8. 释放 token 后立即失效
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
