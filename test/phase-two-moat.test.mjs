import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { Engine } from '../lib/engine.mjs'
import { Scheduler } from '../lib/scheduler.mjs'
import { relayCandidates } from '../lib/relay.mjs'
import { permitted } from '../lib/remote-auth.mjs'
import { buildLedgerEntry } from '../lib/ledger.mjs'
import { readPlan } from '../lib/outline.mjs'

function makeRepo(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p2-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'pipe' })
  git('init', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@localhost')
  fs.writeFileSync(path.join(root, '.gitignore'), '.agent-runs/\n')
  fs.writeFileSync(path.join(root, 'app.mjs'), 'export const step = 0\n')
  git('add', '.')
  git('commit', '-m', 'init')
  fs.mkdirSync(path.join(root, '.agent-runs'), { recursive: true })
  return root
}

test('relayCandidates: 交互决策卡片优先临期 5h 同模型账号，同时安全列出已授权跨平台候选', () => {
  const now = Date.now()
  const commands = {
    codex: { protocol: 'codex', label: 'Codex 主号' },
    'codex-b': { protocol: 'codex', label: 'Codex 临期号' },
    'codex-c': { protocol: 'codex', label: 'Codex 常规号' },
    claude: { protocol: 'claude', label: 'Claude Code' },
    unauth: { protocol: 'claude', label: '未授权号' },
  }
  const resources = [
    { agent: 'codex', protocol: 'codex', available: true, models: ['gpt-5.4'], windows: [{ window: '5h', remaining: 0, reset: now + 3600000, at: now }] },
    { agent: 'codex-b', protocol: 'codex', available: true, models: ['gpt-5.4'], windows: [{ window: '5h', remaining: 58, reset: now + 45 * 60000, at: now }] },
    { agent: 'codex-c', protocol: 'codex', available: true, models: ['gpt-5.4'], windows: [{ window: '5h', remaining: 92, reset: now + 4 * 3600000, at: now }] },
    { agent: 'claude', protocol: 'claude', available: true, models: ['claude-sonnet-4'], windows: [{ window: '5h', remaining: 76, reset: now + 60 * 60000, at: now }] },
    { agent: 'unauth', protocol: 'claude', available: true, models: ['claude-sonnet-4'], windows: [{ window: '5h', remaining: 99, reset: now + 60 * 60000, at: now }] },
  ]
  const settings = {
    mode: 'balanced',
    failover: 'pool-wait',
    relayScope: 'exact',
    reserve: 5,
    relay: { 'codex-b': true, 'codex-c': true, claude: true, unauth: false },
  }
  const step = {
    agent: 'codex',
    model: 'gpt-5.4',
    manualModel: true,
    relayPool: { owner: 'codex', pool: ['codex'], relay: ['codex-b', 'codex-c', 'claude'], manual: true, accountLocked: false, mode: 'balanced', level: 'medium' },
  }

  // Non-interactive strict auto-relay: only same-model accounts, preferring soon-expiring 5h codex-b over codex-c
  const autoList = relayCandidates(step, resources, settings, commands, [], { interactive: false })
  assert.equal(autoList.length, 2)
  assert.equal(autoList[0].agent, 'codex-b')
  assert.equal(autoList[0].expiringSoon, true)
  assert.equal(autoList[0].crossVendor, false)

  // Interactive decision card: includes same-model + authorized cross-vendor Claude, excludes unauthorized account
  const cardList = relayCandidates(step, resources, settings, commands, [], { interactive: true })
  assert.deepEqual(cardList.map((c) => c.agent), ['codex-b', 'codex-c', 'claude'])
  assert.equal(cardList[2].crossVendor, true)
  assert.equal(cardList[2].autoEligible, false)
  assert.equal(cardList.some((c) => c.agent === 'unauth'), false)
})

test('第二阶段壁垒一：手动单会话限额自动同模型跨号续跑，并在无同模型备选时产出跨平台授权决策卡片', async (t) => {
  const root = makeRepo(t)
  const worker = path.join(root, '.agent-runs', 'worker.cjs')
  fs.writeFileSync(worker, [
    "const fs = require('node:fs');",
    "const role = process.argv[2];",
    "const prompt = fs.readFileSync(0, 'utf8');",
    "const emit = (o) => console.log(JSON.stringify(o));",
    "if (role === 'codex-a') {",
    "  fs.writeFileSync('app.mjs', 'export const step = 1 // partial from codex-a\\n');",
    "  console.error('You have hit your 5h usage limit. Quota exceeded.');",
    "  process.exit(1);",
    "}",
    "if (role === 'codex-b') {",
    "  if (!fs.readFileSync('app.mjs', 'utf8').includes('step = 1')) throw new Error('worktree lost');",
    "  fs.writeFileSync('app.mjs', 'export const step = 2 // resumed by codex-b\\n');",
    "  emit({ type: 'item.completed', item: { type: 'agent_message', text: '同模型跨号续跑完成。' } });",
    "  process.exit(0);",
    "}",
    "if (role === 'claude') {",
    "  if (!fs.readFileSync('app.mjs', 'utf8').includes('step = 1')) throw new Error('worktree lost');",
    "  if (!prompt.includes('app.mjs')) throw new Error('handoff diff missing');",
    "  fs.writeFileSync('app.mjs', 'export const step = 3 // cross-vendor relayed by claude\\n');",
    "  emit({ type: 'result', result: '跨平台授权接力已完成剩余修改。' });",
    "  process.exit(0);",
    "}",
  ].join('\n'))

  const commands = {
    codex: { label: 'Codex A', protocol: 'codex', transport: 'exec', command: process.execPath, args: [worker, 'codex-a'], models: ['gpt-5.4'] },
    'codex-b': { label: 'Codex B', protocol: 'codex', transport: 'exec', command: process.execPath, args: [worker, 'codex-b'], models: ['gpt-5.4'] },
    claude: { label: 'Claude Code', protocol: 'claude', transport: 'exec', command: process.execPath, args: [worker, 'claude'], models: ['claude-sonnet-4'] },
  }

  // Case 1: Manual unlocked single-session hits quota on Codex A -> auto-resumes on Codex B (same model) preserving worktree edit!
  const engine1 = new Engine(root, () => {}, commands)
  const now = Date.now()
  let settings1 = {
    mode: 'balanced',
    failover: 'pool-wait',
    relayScope: 'exact',
    reserve: 5,
    relay: { 'codex-b': true, claude: true },
  }
  const s1 = new Scheduler(engine1, () => settings1, (n) => { settings1 = n }, () => ({}))
  s1.refresh = async () => {}
  s1.refreshRelay = async () => {}
  s1.resources = (_owner, _ro, _inc, scope) => {
    const all = [
      { agent: 'codex', protocol: 'codex', available: true, models: ['gpt-5.4'], windows: [{ window: '5h', remaining: 82, reset: now + 4 * 3600000, at: now }] },
      { agent: 'codex-b', protocol: 'codex', available: true, models: ['gpt-5.4'], windows: [{ window: '5h', remaining: 75, reset: now + 4 * 3600000, at: now }] },
      { agent: 'claude', protocol: 'claude', available: true, models: ['claude-sonnet-4'], windows: [{ window: '5h', remaining: 88, reset: now + 4 * 3600000, at: now }] },
    ]
    return scope?.length ? all.filter((x) => scope.includes(x.agent)) : all
  }
  engine1.scheduler = s1

  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n- @codex:gpt-5.4 完成 app.mjs 改造 <!-- kind:task uid:t1 relay_pool:codex-b,claude -->\n')
  const r1 = engine1.start(1, readPlan(root).revision)
  // Manually start without pre-launch switch so Codex A runs first and hits quota mid-flight
  const deadline1 = Date.now() + 15000
  while (['starting', 'running'].includes(r1.status) && Date.now() < deadline1) {
    await new Promise((res) => setTimeout(res, 40))
  }
  assert.equal(r1.status, 'review_ready', r1.error)
  assert.equal(r1.steps[0].agent, 'codex-b')
  assert.equal(fs.readFileSync(path.join(r1.cwd, 'app.mjs'), 'utf8').includes('step = 2'), true)
  engine1.action(r1.id, 'discard')

  // Case 2: No same-model backup available (only Claude cross-vendor authorized) -> surfaces relayOffer, then explicit authorized cross-vendor relay succeeds!
  const engine2 = new Engine(root, () => {}, commands)
  let settings2 = {
    mode: 'balanced',
    failover: 'pause',
    relayScope: 'exact',
    reserve: 5,
    relay: { claude: true },
  }
  const s2 = new Scheduler(engine2, () => settings2, (n) => { settings2 = n }, () => ({}))
  s2.refresh = async () => {}
  s2.refreshRelay = async () => {}
  s2.resources = (_owner, _ro, _inc, scope) => {
    const all = [
      { agent: 'codex', protocol: 'codex', available: true, models: ['gpt-5.4'], windows: [{ window: '5h', remaining: 0, reset: now + 3600000, at: now }] },
      { agent: 'claude', protocol: 'claude', available: true, models: ['claude-sonnet-4'], windows: [{ window: '5h', remaining: 84, reset: now + 40 * 60000, at: now }] },
    ]
    return scope?.length ? all.filter((x) => scope.includes(x.agent)) : all
  }
  engine2.scheduler = s2

  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n- @codex:gpt-5.4 完成跨平台接力验证 <!-- kind:task uid:t2 relay_pool:claude -->\n')
  const r2 = engine2.start(1, readPlan(root).revision)
  const deadline2 = Date.now() + 15000
  while (['starting', 'running'].includes(r2.status) && Date.now() < deadline2) {
    await new Promise((res) => setTimeout(res, 40))
  }
  assert.equal(r2.status, 'blocked')
  assert.ok(r2.relayOffer, 'should produce structured relayOffer for Decision Card')
  assert.equal(r2.relayOffer.candidates.length, 1)
  assert.equal(r2.relayOffer.candidates[0].agent, 'claude')
  assert.equal(r2.relayOffer.candidates[0].crossVendor, true)
  assert.equal(r2.relayOffer.worktreePreserved, true)

  // Remote strict guard: rejects unauthorized agent '@codex-b' not in relayIds()
  assert.throws(
    () => engine2.action(r2.id, 'relay', '', undefined, '@codex-b:gpt-5.4', false, undefined, { remoteStrict: true }),
    /远程端仅允许接力至主机已授权的接力账号/,
  )

  // Authorized cross-vendor relay to Claude succeeds and preserves partial worktree edit!
  engine2.action(r2.id, 'relay', '', undefined, '@claude:claude-sonnet-4', false, undefined, { remoteStrict: true })
  const deadline3 = Date.now() + 15000
  while (['starting', 'running'].includes(r2.status) && Date.now() < deadline3) {
    await new Promise((res) => setTimeout(res, 40))
  }
  assert.equal(r2.status, 'review_ready', r2.error)
  assert.equal(r2.relayOffer, undefined)
  assert.equal(r2.steps[0].agent, 'claude')
  assert.equal(r2.steps[0].failovers, 1)
  assert.equal(fs.readFileSync(path.join(r2.cwd, 'app.mjs'), 'utf8').includes('step = 3'), true)
  const ledger = buildLedgerEntry(r2, root)
  assert.equal(ledger.relayCount, 1)
  assert.ok(ledger.accounts.includes('claude'))
})

test('remote-auth: 手机端受限模式允许授权接力、取消等待与调整恢复优先级，仍禁止修改主机检查命令', () => {
  assert.equal(permitted('/action', { action: 'relay', assignment: '@claude:claude-sonnet-4' }, true), true)
  assert.equal(permitted('/action', { action: 'cancelQuota' }, true), true)
  assert.equal(permitted('/quota-wait', { op: 'priority' }, true), true)
  assert.equal(permitted('/action', { action: 'relay', local: true }, true), false)
  assert.equal(permitted('/project-checks', { op: 'save', checks: [] }, false), false)
})
