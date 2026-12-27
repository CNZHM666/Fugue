import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../lib/engine.mjs'
import { Scheduler, preferredAccount } from '../lib/scheduler.mjs'
import { readPlan } from '../lib/outline.mjs'
import { queueQuota } from '../lib/quota-wait.mjs'
import { buildLedgerEntry, recordDeliveryLedger, readDeliveryLedger, summarizeLedger } from '../lib/ledger.mjs'

function makeRepo(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p1r-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'pipe', encoding: 'utf8' }).trim()
  git('init', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@localhost')
  git('config', 'core.autocrlf', 'false')
  fs.writeFileSync(path.join(root, '.gitignore'), '.agent-runs/\n')
  fs.writeFileSync(path.join(root, 'index.txt'), 'v1\n')
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Demo\n- @codex 任务一 <!-- kind:task uid:t1 -->\n- @codex 任务二 <!-- kind:task uid:t2 -->\n')
  git('add', '.')
  git('commit', '-m', 'init')
  return { root, git }
}

test('并发锁分阶段放宽：待验收（review_ready）任务不再阻塞发起新任务，但仍限制同项目单任务运行中', async (t) => {
  const { root } = makeRepo(t)
  const worker = path.join(root, '.agent-runs', 'worker.mjs')
  fs.mkdirSync(path.dirname(worker), { recursive: true })
  fs.writeFileSync(
    worker,
    `import fs from 'node:fs'
    let p=''; for await (const c of process.stdin) p+=c
    fs.writeFileSync('out-' + Date.now() + '.txt', p.slice(0, 40))
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'done'}}))`,
  )
  const e = new Engine(root, () => {}, { codex: { command: process.execPath, protocol: 'codex', args: [worker] } })
  const plan1 = readPlan(root)
  const r1 = e.start(null, plan1.revision, { auto: true, selection: [1] })
  for (let i = 0; i < 100 && r1.status === 'running'; i++) await delay(40)
  assert.equal(r1.status, 'review_ready')

  // Task 1 is still unmerged (review_ready) -> Task 2 MUST now be allowed to launch!
  const plan2 = readPlan(root)
  const r2 = e.start(null, plan2.revision, { auto: true, selection: [2] })
  for (let i = 0; i < 100 && r2.status === 'running'; i++) await delay(40)
  assert.equal(r2.status, 'review_ready')
  assert.notEqual(r1.id, r2.id)
})

test('壁垒一最小切口：固定模型不锁号时优先消耗 5h 临期额度并保持原模型与强度不变', (t) => {
  const { root } = makeRepo(t)
  const now = Date.now()
  const commands = {
    codexA: { protocol: 'codex', command: process.execPath, models: ['gpt-6.3-astra'] },
    codexB: { protocol: 'codex', command: process.execPath, models: ['gpt-6.3-astra'] },
  }
  const rows = [
    {
      token: '@codexA:gpt-6.3-astra',
      model: 'gpt-6.3-astra',
      efforts: ['low', 'medium'],
      remaining: 80,
      resource: { agent: 'codexA', windows: [{ window: '5h', remaining: 80, reset: now + 4.5 * 3600e3 }] },
    },
    {
      token: '@codexB:gpt-6.3-astra',
      model: 'gpt-6.3-astra',
      efforts: ['low', 'medium'],
      remaining: 55,
      resource: { agent: 'codexB', windows: [{ window: '5h', remaining: 55, reset: now + 35 * 60e3 }] },
    },
  ]
  const picked = preferredAccount(
    '@codexA:gpt-6.3-astra~low',
    rows,
    { reserve: 5, preferences: { expiring: true } },
    commands,
    false,
    true,
  )
  // codexB resets in 35m with 55% remaining -> should burn expiring quota first while preserving model+effort
  assert.equal(picked, '@codexB:gpt-6.3-astra~low')

  // With expiring disabled -> highest remaining (codexA, 80%) wins
  const pickedNoExp = preferredAccount(
    '@codexB:gpt-6.3-astra~low',
    rows,
    { reserve: 5, preferences: { expiring: false } },
    commands,
    false,
    true,
  )
  assert.equal(pickedNoExp, '@codexA:gpt-6.3-astra~low')

  // Scheduler.selectManualAccount wires unlocked manual steps while skipping accountLocked steps
  const engine = new Engine(root, () => {}, commands)
  const settings = { relay: { codexA: true, codexB: true }, failover: 'pool-wait', reserve: 5, preferences: { expiring: true } }
  const scheduler = new Scheduler(engine, () => settings, () => {}, () => ({}))
  scheduler.resources = () => [
    { agent: 'codexA', protocol: 'codex', available: true, models: ['gpt-6.3-astra'], windows: [{ window: '5h', remaining: 80, reset: now + 4.5 * 3600e3, at: now }] },
    { agent: 'codexB', protocol: 'codex', available: true, models: ['gpt-6.3-astra'], windows: [{ window: '5h', remaining: 55, reset: now + 35 * 60e3, at: now }] },
  ]
  const unlockedStep = {
    agent: 'codexA',
    model: 'gpt-6.3-astra',
    effort: 'low',
    node: { meta: {} },
    relayPool: { owner: 'codexA', pool: ['codexA'], relay: ['codexA', 'codexB'], accountLocked: false, manual: true },
  }
  assert.equal(scheduler.selectManualAccount(unlockedStep), true)
  assert.equal(unlockedStep.agent, 'codexB')
  assert.equal(unlockedStep.model, 'gpt-6.3-astra')
  assert.equal(unlockedStep.effort, 'low')

  const lockedStep = {
    agent: 'codexA',
    model: 'gpt-6.3-astra',
    effort: 'low',
    node: { meta: {} },
    relayPool: { owner: 'codexA', pool: ['codexA'], relay: ['codexA', 'codexB'], accountLocked: true, manual: true },
  }
  assert.equal(scheduler.selectManualAccount(lockedStep), false)
  assert.equal(lockedStep.agent, 'codexA')
})

test('quota-wait: 主仓库提交新 commit 不会使隔离工作树中等待额度的任务恢复指纹失效', (t) => {
  const { root, git } = makeRepo(t)
  const wtDir = path.join(root, '.agent-runs', 'worktrees', 'wt-quota')
  fs.mkdirSync(path.dirname(wtDir), { recursive: true })
  git('worktree', 'add', '--detach', wtDir, 'HEAD')
  t.after(() => { try { git('worktree', 'remove', '--force', wtDir) } catch {} })

  const savedPlan = readPlan(root)
  const stepNode = savedPlan.nodes[0]
  stepNode.meta.run = 'run-q-0'
  // Persist run anchor so scene() finds it
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Demo\n- @codex 任务一 <!-- kind:task uid:t1 run:run-q-0 -->\n')

  let grant
  const now = Date.now()
  const fakeEngine = {
    root,
    commands: { codex: { protocol: 'codex' } },
    quotaGrant: (g) => { grant = g },
    status() {},
    log() {},
    permission: () => 'default',
    rules: () => [],
    scheduler: {
      settings: () => ({ failover: 'pool-wait', reserve: 5 }),
      quotaKey: () => 'codex-key',
      quotaIdentity: () => 'acct-1',
      resources: () => [{ agent: 'codex', protocol: 'codex', available: true, windows: [{ window: '5h', remaining: 0, reset: now + 600000, at: now }] }],
      waitInfo: () => ({ measurable: true, at: now + 600000, remaining: 0 }),
    },
  }
  const run = {
    id: 'run-q',
    title: '任务一',
    auto: true,
    index: 0,
    cwd: wtDir,
    base: git('rev-parse', 'HEAD'),
    steps: [{ agent: 'codex', model: 'gpt-6.3-astra', session: 'sess-1', node: stepNode, quotaAttempts: 0 }],
    snapshots: [{ index: 0, activities: [] }],
    history: [],
  }
  assert.equal(queueQuota(fakeEngine, run, 'rate limit exceeded', 'base-tree'), true)
  const firstScene = grant.scene

  // Now commit an unrelated change on the MAIN branch
  fs.writeFileSync(path.join(root, 'main-only.txt'), 'hello main\n')
  git('add', 'main-only.txt')
  git('commit', '-m', 'unrelated main commit')

  // Re-queuing against the same isolated worktree MUST produce the identical scene fingerprint!
  delete run.quotaWait
  run.steps[0].quotaAttempts = 0
  assert.equal(queueQuota(fakeEngine, run, 'rate limit exceeded', 'base-tree'), true)
  assert.equal(grant.scene, firstScene)
})

test('交付账本（Ledger v1）：完整留存成功、返工、接力、失败与撤销样本，并隔离实测额度与参考 API 估算口径', (t) => {
  const { root } = makeRepo(t)
  const now = Date.now()
  const runMerged = {
    id: 'run-1',
    title: '添加手机远程访问',
    status: 'merged',
    created: now - 120000,
    updated: now,
    files: ['server.mjs', 'web/settings.js'],
    retries: 1,
    recoveries: 1,
    steps: [{ agent: 'codexA', model: 'gpt-6.3-astra', effort: 'low' }],
    snapshots: [
      {
        index: 0,
        time: now - 100000,
        elapsed: 40000,
        agent: 'codexA',
        model: 'gpt-6.3-astra',
        meter: [{ model: 'gpt-6.3-astra', input: 100000, read: 80000, output: 2000, total: 102000, approvalTokens: 5000 }],
        quotaCost: { windows: { '5h': { points: 5 }, weekly: { points: 1 } } },
      },
      {
        index: 0,
        time: now - 50000,
        elapsed: 30000,
        agent: 'claudeB',
        model: 'claude-sonnet-4',
        kind: 'followup',
        meter: [{ model: 'claude-sonnet-4', input: 20000, read: 0, output: 1000, total: 21000 }],
        quotaStatus: 'overlap',
      },
    ],
  }
  const runFailed = {
    id: 'run-2',
    title: '失败实验任务',
    status: 'failed',
    error: 'boom',
    created: now - 30000,
    updated: now - 5000,
    files: [],
    steps: [{ agent: 'codexA', model: 'gpt-6.3-astra' }],
    snapshots: [{ index: 0, time: now - 25000, elapsed: 15000, agent: 'codexA', model: 'gpt-6.3-astra' }],
  }
  const e1 = recordDeliveryLedger(root, runMerged)
  const e2 = recordDeliveryLedger(root, runFailed)
  assert.equal(e1.finalOutcome, 'merged_after_edit')
  assert.equal(e1.quota.measured['5h'], 5)
  assert.equal(e1.quota.status, 'partial_overlap')
  assert.equal(e1.quota.overlapTurns, 1)
  assert.equal(e1.tokens.unpricedApproval, 5000)
  assert.ok(e1.apiEstimateUsd > 0)
  assert.equal(e1.relayCount, 1) // single failover to second account is counted once
  assert.equal(e2.finalOutcome, 'failed')

  // Undo updates the same ledger entry instead of duplicating
  const e1Undone = recordDeliveryLedger(root, { ...runMerged, restored: true })
  assert.equal(e1Undone.finalOutcome, 'undone')
  const stored = readDeliveryLedger(root)
  assert.equal(stored.length, 2)

  const summary = summarizeLedger(stored)
  assert.equal(summary.total, 2)
  assert.equal(summary.undone, 1)
  assert.equal(summary.failed, 1)
  assert.equal(summary.measured5hPoints, 5)
  assert.equal(summary.overlapCount, 1)
  assert.ok(buildLedgerEntry(runFailed, { root }))
})
