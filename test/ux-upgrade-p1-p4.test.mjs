import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  localSessions,
  matchesProject,
  isFugueInternalPrompt,
  sessionBrief,
  saveChatRecord,
  chatReferenceBlock,
  getChat,
  followChat,
} from '../lib/chats.mjs'
import { projectRules, guidance } from '../lib/guidance.mjs'
import { Routines } from '../lib/routines.mjs'
import { Engine } from '../lib/engine.mjs'
import { readPlan } from '../lib/outline.mjs'

function makeRepo(prefix = 'fugue-ux-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, windowsHide: true, stdio: 'pipe', encoding: 'utf8' }).trim()
  git('init', '-b', 'main')
  git('config', 'user.name', 'Test User')
  git('config', 'user.email', 'test@localhost')
  fs.writeFileSync(path.join(dir, 'PLAN.md'), '# 测试项目\n\n- 初始任务\n')
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'app.mjs'), 'export const v = 1\n')
  git('add', '.')
  git('commit', '-m', 'init')
  return { dir, git }
}

test('Phase 1: localSessions 过滤 Fugue 内部规划/复核/worktree 会话，仅保留用户真实外部会话', () => {
  const { dir } = makeRepo('fugue-chat-filter-')
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-codex-home-'))
  const sessDir = path.join(codexHome, 'sessions', '2026', '12', '22')
  fs.mkdirSync(sessDir, { recursive: true })
  const wtDir = path.join(dir, '.agent-runs', 'worktrees', 'wt-1')
  const runsDir = path.join(dir, '.agent-runs', 'runs')
  fs.mkdirSync(wtDir, { recursive: true })
  fs.mkdirSync(runsDir, { recursive: true })

  const knownSid = '11111111-1111-1111-1111-111111111111'
  fs.writeFileSync(
    path.join(runsDir, 'run-1.json'),
    JSON.stringify({ id: 'run-1', steps: [{ session: knownSid }] }),
  )

  const writeRollout = (id, cwd, prompt) => {
    const file = path.join(sessDir, `rollout-${id}.jsonl`)
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: 'session_meta', payload: { id, cwd } }),
        JSON.stringify({
          type: 'response_item',
          payload: { role: 'user', content: [{ type: 'input_text', text: prompt }] },
        }),
      ].join('\n') + '\n',
    )
  }

  // 1. Internal planner prompt at root
  writeRollout('22222222-2222-2222-2222-222222222222', dir, '只读规划。不要编辑文件、执行项目脚本或实施目标。')
  // 2. Internal review prompt at root
  writeRollout('33333333-3333-3333-3333-333333333333', dir, '当前仅负责最终只读验收。下文目标中的规划均已结束。')
  // 3. Worktree cwd under .agent-runs/worktrees
  writeRollout('44444444-4444-4444-4444-444444444444', wtDir, '帮我修一下样式')
  // 4. Recorded Fugue run sessionId
  writeRollout(knownSid, dir, '帮我重构登录表单')
  // 5. Genuine user session at root
  writeRollout('55555555-5555-5555-5555-555555555555', dir, '帮我排查移动端导航栏溢出问题')

  assert.equal(matchesProject(dir, wtDir), false)
  assert.equal(isFugueInternalPrompt('只读规划。不要编辑文件'), true)
  assert.equal(isFugueInternalPrompt('帮我排查移动端导航栏溢出问题'), false)

  const prevHome = process.env.CODEX_HOME
  process.env.CODEX_HOME = codexHome
  try {
    const list = localSessions('codex', dir)
    assert.equal(list.length, 1)
    assert.equal(list[0].session, '55555555-5555-5555-5555-555555555555')
    assert.match(list[0].name, /导航栏溢出/)
  } finally {
    if (prevHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = prevHome
  }
})

test('Phase 2: saveChatRecord 零污染归档、sessionBrief 结构化提炼、followChat 支持完整模型强度令牌', () => {
  const { dir } = makeRepo('fugue-chat-brief-')
  const planBefore = fs.readFileSync(path.join(dir, 'PLAN.md'), 'utf8')
  const chat = {
    provider: 'codex',
    session: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    cwd: dir,
    title: '优化订单导出性能',
    messages: [
      { role: 'user', text: '请分析 src/app.mjs 的性能瓶颈，不要改接口签名' },
      { role: 'assistant', text: '已检查 src/app.mjs，主要耗时在同步循环里。' },
      { role: 'user', text: '顺便保留 UTF-8 BOM 以兼容 Excel' },
      { role: 'assistant', text: '结论：已定位 src/app.mjs 与 PLAN.md，建议改成流式写入并加 BOM。' },
    ],
  }
  const stagedId = saveChatRecord(dir, chat, true)
  assert.equal(fs.readFileSync(path.join(dir, 'PLAN.md'), 'utf8'), planBefore)
  assert.equal(getChat(dir, stagedId).title, '优化订单导出性能')

  const brief = sessionBrief(chat, dir)
  assert.equal(brief.rounds, 2)
  assert.match(brief.goal, /性能瓶颈/)
  assert.equal(brief.followups.length, 1)
  assert.match(brief.followups[0], /UTF-8 BOM/)
  assert.deepEqual(brief.files, ['src/app.mjs'])
  assert.match(brief.conclusion, /流式写入/)

  const ref = chatReferenceBlock({ ...chat, id: stagedId }, dir)
  assert.match(ref.block, /外部 Agent 会话承接/)
  assert.match(ref.block, /\.agent-runs\/chats\//)

  followChat(dir, stagedId, '@codex:gpt-6.2-sol~medium', '按上述结论完成流式导出', false)
  const planAfter = readPlan(dir).text
  assert.match(planAfter, /- @codex:gpt-6\.2-sol~medium 按上述结论完成流式导出/)
})

test('Phase 3: 按文件选择性合并、单文件丢弃、按轮次工作区回退与项目规范自动感知', async () => {
  const { dir, git } = makeRepo('fugue-p3-')
  // 3C: projectRules & guidance
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# 工程约定\n- 所有模块使用 ESM\n- 严禁提交密钥\n')
  const rules = projectRules(dir)
  assert.equal(rules.files.length, 1)
  assert.equal(rules.files[0].name, 'AGENTS.md')
  assert.match(rules.promptBlock, /所有模块使用 ESM/)
  assert.match(guidance(dir, '修改 src/app.mjs'), /所有模块使用 ESM/)

  // 3A & 3B: Engine isolated worktree selective merge, single-file revert, and checkpoint rewind
  const engine = new Engine(dir, () => {}, { codex: { command: process.execPath, args: [] } })
  const runId = '12345678-1234-4123-8123-1234567890ab'
  const wtDir = path.join(dir, '.agent-runs', 'worktrees', runId)
  const runDir = path.join(dir, '.agent-runs', 'runs', runId)
  fs.mkdirSync(runDir, { recursive: true })
  const baseCommit = git('rev-parse', 'HEAD')
  execFileSync('git', ['worktree', 'add', '--detach', wtDir, baseCommit], { cwd: dir, windowsHide: true, stdio: 'pipe' })

  // Turn 1 edits keep.txt
  fs.writeFileSync(path.join(wtDir, 'keep.txt'), 'turn1-keep\n')
  const { workspaceTree } = await import('../lib/git.mjs')
  const fakeRun = {
    id: runId,
    title: '测试部分合并与回退',
    branch: 'main',
    base: baseCommit,
    cwd: wtDir,
    record: path.join(runDir, 'run.json'),
    status: 'review_ready',
    agent: 'codex',
    index: 0,
    files: ['keep.txt', 'skip.txt', 'discard.txt'],
    steps: [{ agent: 'codex', model: 'gpt-6.2-sol', session: 'sess-old', node: { title: '测试部分合并与回退', meta: { run: runId } }, last: '完成' }],
    snapshots: [],
  }
  const tree1 = workspaceTree(fakeRun)
  fakeRun.snapshots.push({ index: 0, time: Date.now() - 2000, user: '第1轮修改 keep.txt', reply: '完成1', tree: tree1 })

  // Turn 2 adds skip.txt and discard.txt
  fs.writeFileSync(path.join(wtDir, 'skip.txt'), 'turn2-skip\n')
  fs.writeFileSync(path.join(wtDir, 'discard.txt'), 'turn2-discard\n')
  const tree2 = workspaceTree(fakeRun)
  fakeRun.snapshots.push({ index: 0, time: Date.now() - 1000, user: '第2轮添加 skip 和 discard', reply: '完成2', tree: tree2 })
  engine.runs.set(runId, fakeRun)

  // Single-file discard (discard.txt) clears stale proof without hard-blocking delivery
  Object.assign(fakeRun,{localEvidence:{tree:tree2},layoutAudit:{tree:tree2},nativeChecks:{tree:tree2,ok:true},verificationState:'passed'})
  const reverted = engine.revertFile(runId, 'discard.txt')
  assert.equal(fs.existsSync(path.join(wtDir, 'discard.txt')), false)
  for(const key of ['layoutAudit','nativeChecks','localEvidence'])assert.equal(fakeRun[key],undefined)
  assert.equal(fakeRun.verificationState,'unverified')
  assert.deepEqual(reverted.files.sort(), ['keep.txt', 'skip.txt'])

  // Checkpoint rewind back to Turn 1 (should remove skip.txt and keep keep.txt!)
  const rewound = engine.rewindRun(runId, 0)
  assert.equal(fs.existsSync(path.join(wtDir, 'keep.txt')), true)
  assert.equal(fs.existsSync(path.join(wtDir, 'skip.txt')), false)
  assert.deepEqual(rewound.files, ['keep.txt'])
  assert.equal(fakeRun.steps[0].session, 'sess-old')
  assert.equal(fakeRun.status,'interrupted')
  assert.throws(()=>engine.action(runId,'merge','',rewound.reviewTree))
  assert.equal(fakeRun.snapshots.at(-1).kind, 'rewind')

  // Re-add skip.txt and verify selective per-file merge works cleanly without over-defensive re-verification lock
  fs.writeFileSync(path.join(wtDir, 'skip.txt'), 'not-for-main\n')
  const revTree = workspaceTree(fakeRun)
  fakeRun.files = ['keep.txt', 'skip.txt']
  fakeRun.status = 'review_ready'
  engine.action(runId,'merge','',revTree,undefined,undefined,['keep.txt'])
  assert.equal(fakeRun.status,'merged')
  assert.deepEqual(fakeRun.files,['keep.txt'])
  assert.equal(fs.existsSync(path.join(dir, 'keep.txt')), true)
  assert.equal(fs.existsSync(path.join(dir, 'skip.txt')), false)
})

test('Phase 2 & 4: 上下文压缩保留首轮锚点与估算收益；定时任务支持续期重置与超时跳过', async () => {
  const { dir } = makeRepo('fugue-p4-')
  // Context compaction preserves first user anchor + verified checks + afterTokens + summaryPreview
  const engine = new Engine(dir, () => {}, { codex: { command: process.execPath, args: [] } })
  const runId = '87654321-1234-4123-8123-1234567890ab'
  const runDir = path.join(dir, '.agent-runs', 'runs', runId)
  fs.mkdirSync(runDir, { recursive: true })
  const r = {
    id: runId,
    title: '长任务压缩测试',
    status: 'review_ready',
    agent: 'codex',
    index: 0,
    files: ['src/app.mjs'],
    record: path.join(runDir, 'run.json'),
    steps: [{ agent: 'codex', model: 'gpt-6.2-sol', session: 'sess-1', node: { title: '长任务压缩测试', meta: {} }, last: '已完成核心改动并验证通过。' }],
    snapshots: [
      { index: 0, time: 1, user: '首轮硬约束：绝对不要修改公共 API 签名', reply: '明白', meter: [{ total: 10000, input: 8000, output: 2000 }] },
      { index: 0, time: 2, user: '追问 1：补个边界判断', reply: '已补', meter: [{ total: 20000, input: 16000, output: 4000 }] },
      { index: 0, time: 3, user: '追问 2：修一下空字符串', reply: '已修', meter: [{ total: 30000, input: 25000, output: 5000 }] },
      { index: 0, time: 4, user: '追问 3：整理注释', reply: '已整理', activities: [{ kind: 'command', status: 'done', label: 'node --test' }], meter: [{ total: 48000, input: 42000, output: 6000 }] },
    ],
  }
  engine.runs.set(runId, r)
  const original=structuredClone(r)
  const compacted = await engine.compactRun(runId,'',true)
  assert.deepEqual(r,original)
  assert.equal(compacted.ok, true)
  assert.equal(compacted.beforeTokens, 42000)
  assert(compacted.afterTokens > 0 && compacted.afterTokens < 42000)
  assert.equal(r.steps[0].session,'sess-1')
  assert.equal(r.steps[0].handoffSummary,undefined)
  assert.equal(compacted.mode,'summary')
  const {mode}=await engine.compactRun(runId)
  assert.equal(mode,'handoff')
  assert.equal(r.steps[0].session,undefined)
  const {summaryPreview}=r.snapshots.at(-1).compactInfo
  assert.equal(r.steps[0].handoffSummary,compacted.summaryPreview)
  assert.match(summaryPreview,/前序任务交接/)
  assert.match(summaryPreview,/绝对不要修改公共 API 签名/)
  assert.match(summaryPreview,/node --test/)

  // Routines renew & skipMissed
  let store = {}
  const routines = new Routines(() => store, (next) => { store = next }, () => {}, () => '清单待处理 0 项')
  const now = new Date('2026-12-22T09:00:00+08:00').getTime()
  const { items } = routines.change(engine, {
    op: 'create',
    goal: '每日健康巡检',
    hour: 9,
    minute: 0,
    limit: 1,
    budget: 10000,
    ai: false,
    skipMissed: true,
  }, now - 60000)
  const item = items[0]
  const originalNext = item.next
  // Simulate missed by 15 hours -> skipMissed advances next without running!
  await routines.tick(engine, originalNext + 15 * 3600 * 1000)
  assert.equal(routines.list(engine)[0].count, 0)
  assert(routines.list(engine)[0].next > originalNext + 15 * 3600 * 1000)

  // Exhaust and test renew preserves history
  const cur = routines.list(engine)[0]
  cur.count = 1
  cur.paused = true
  cur.history = [{ time: now, status: '本地巡检', text: '历史报告保留验证', tokens: null }]
  routines.save(engine, [cur])
  assert.throws(() => routines.change(engine, { op: 'resume', id: cur.id }, now), /续期重置/)

  routines.change(engine, { op: 'renew', id: cur.id }, now)
  const renewed = routines.list(engine)[0]
  assert.equal(renewed.count, 0)
  assert.equal(renewed.used, 0)
  assert.equal(renewed.paused, false)
  assert.equal(renewed.history.length, 1)
  assert.equal(renewed.history[0].text, '历史报告保留验证')
})

test('0.0.97: 非 Git 与残缺 .git 优雅初始化、全平台能力矩阵、Grok ACP 权限与通用自动交接压缩', async () => {
  const { initState, initRepository } = await import('../lib/side-git.mjs')
  const { protocolCapabilities, permissionArgs, contextWindowOf } = await import('../lib/agents.mjs')
  const { grokChannel } = await import('../lib/grok.mjs')

  // 1. Plain non-git directory -> canInit + optional initialCommit
  const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-nogit-'))
  fs.writeFileSync(path.join(plainDir, 'hello.txt'), 'world\n')
  const st1 = initState(plainDir)
  assert.equal(st1.canInit, true)
  const res1 = initRepository(plainDir, { initialCommit: true })
  assert.equal(res1.ok, true)
  assert.equal(res1.committed, true)
  assert(res1.sha && res1.sha.length >= 7)

  // 2. Broken .git file (stale worktree pointer) -> detected as brokenGit & safely re-initialized
  const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-brokengit-'))
  fs.writeFileSync(path.join(brokenDir, '.git'), 'gitdir: /nonexistent/worktree/path\n')
  fs.writeFileSync(path.join(brokenDir, 'README.md'), '# test\n')
  const st2 = initState(brokenDir)
  assert.equal(st2.canInit, true)
  assert.equal(st2.brokenGit, true)
  const res2 = initRepository(brokenDir, { initialCommit: false })
  assert.equal(res2.ok, true)
  assert.equal(fs.statSync(path.join(brokenDir, '.git')).isDirectory(), true)

  // 3. CLI capability matrix, permission args & contextWindowOf
  assert.deepEqual(permissionArgs('pi', 'readonly'), ['--tools', 'read,grep,find,ls'])
  assert.equal(protocolCapabilities('cursoragent', 'C:\\tools\\grok.exe').compactMode, 'auto-handoff')
  assert.deepEqual(protocolCapabilities('cursoragent', 'C:\\tools\\grok.exe').permissions, ['default', 'auto', 'full'])
  assert.equal(protocolCapabilities('opencode').permissions.includes('readonly'), true)
  assert.equal(protocolCapabilities('deepseek').compactMode, 'auto-handoff')
  assert.equal(contextWindowOf('deepseek', 'deepseek-v4-pro'), 128000)
  assert.equal(contextWindowOf('cursoragent', 'grok-4.7'), 256000)
  assert.equal(contextWindowOf('opencode', 'qwen4-max'), 262144)

  // 4. Grok ACP permission gate: readonly rejects bash & allows read; auto allows edit & prompts bash
  const sent = []
  const approvals = []
  const chReadOnly = grokChannel({
    send: (m) => sent.push(m),
    close: () => {},
    event: (k, v) => { if (k === 'approval' && v) approvals.push(v) },
    cwd: plainDir,
    prompt: 'check',
    permission: 'readonly',
    interactiveApproval: true,
    key: true,
  })
  chReadOnly.receive({ id: 1, result: { authMethods: [{ id: 'xai.api_key' }] } })
  chReadOnly.receive({ id: 2, result: {} })
  chReadOnly.receive({ id: 3, result: { sessionId: 's-1' } })
  sent.length = 0
  chReadOnly.receive({
    id: 101,
    method: 'session/request_permission',
    params: { sessionId: 's-1', toolCall: { title: 'read_file src/a.js' }, options: [{ kind: 'allow_once', optionId: 'yes' }] },
  })
  assert.equal(sent.at(-1).result.outcome.outcome, 'selected')
  chReadOnly.receive({
    id: 102,
    method: 'session/request_permission',
    params: { sessionId: 's-1', toolCall: { title: 'bash rm -rf tmp' }, options: [{ kind: 'allow_once', optionId: 'yes' }] },
  })
  assert.equal(sent.at(-1).result.outcome.outcome, 'cancelled')
  assert.equal(approvals.length, 0)

  const sentAuto = []
  const autoApprovals = []
  const chAuto = grokChannel({
    send: (m) => sentAuto.push(m),
    close: () => {},
    event: (k, v) => { if (k === 'approval' && v) autoApprovals.push(v) },
    cwd: plainDir,
    prompt: 'edit',
    permission: 'auto',
    interactiveApproval: true,
    key: true,
  })
  chAuto.receive({ id: 1, result: { authMethods: [{ id: 'xai.api_key' }] } })
  chAuto.receive({ id: 2, result: {} })
  chAuto.receive({ id: 3, result: { sessionId: 's-2' } })
  sentAuto.length = 0
  chAuto.receive({
    id: 201,
    method: 'session/request_permission',
    params: { sessionId: 's-2', toolCall: { title: 'edit_file src/a.js' }, options: [{ kind: 'allow_once', optionId: 'yes' }] },
  })
  assert.equal(sentAuto.at(-1).result.outcome.outcome, 'selected')
  chAuto.receive({
    id: 202,
    method: 'session/request_permission',
    params: { sessionId: 's-2', toolCall: { title: 'bash npm test' }, options: [{ kind: 'allow_once', optionId: 'yes' }] },
  })
  assert.equal(autoApprovals.length, 1)

  // 5. Universal auto-handoff compaction on non-Codex/Claude metered CLI (e.g. deepseek)
  const { dir } = makeRepo('fugue-autocompact-')
  const engine = new Engine(dir, () => {}, { deepseek: { command: process.execPath, args: [] } })
  engine.scheduler = { settings: () => ({ compactThreshold: 60 }) }
  const runId = 'aaaaaaaa-1234-4123-8123-1234567890ab'
  const runDir = path.join(dir, '.agent-runs', 'runs', runId)
  fs.mkdirSync(runDir, { recursive: true })
  const step = { agent: 'deepseek', model: 'deepseek-v4-pro', session: 'dsh-sess-1', node: { title: '测试自动压缩', meta: {} }, last: '已完成模块重构。' }
  const turn = { index: 0, time: Date.now(), user: '保留所有现有导出', reply: '已完成模块重构。', meter: [{ total: 95000, input: 85000, output: 10000 }] }
  const run = {
    id: runId,
    title: '测试自动压缩',
    status: 'review_ready',
    agent: 'deepseek',
    index: 0,
    files: ['src/app.mjs'],
    record: path.join(runDir, 'run.json'),
    steps: [step],
    snapshots: [turn],
  }
  engine.runs.set(runId, run)
  engine.maybeAutoCompact(run, step, turn)
  assert.equal(step.session, undefined)
  assert.match(step.handoffSummary, /前序任务交接/)
  assert(step.handoffSummary && step.handoffSummary.includes('已完成模块重构'))
  const divider = run.snapshots.at(-1)
  assert.equal(divider.kind, 'compaction')
  assert.equal(divider.compactInfo.mode, 'auto-handoff')
  assert.equal(divider.compactInfo.beforeTokens, 85000)
  assert(divider.compactInfo.afterTokens > 0 && divider.compactInfo.afterTokens < 85000)
})

test('0.0.98: 零 Markdown 个人偏好与项目约定、纠偏习惯提炼、模型擅长白盒学习与用户可编辑覆盖', async () => {
  const {
    writeUserPreferences,
    appendUserPreference,
    readUserPreferences,
    userPreferencesPrompt,
    writeProjectConventions,
    appendProjectConvention,
    readProjectConventions,
    extractHabitSuggestions,
    recordRoutingOverride,
    readRoutingOverrides,
  } = await import('../lib/preferences.mjs')
  const { preferenceAndRulesBlock, clearRulesCache } = await import('../lib/guidance.mjs')
  const {
    updatePreferences,
    statsFor,
    rankModels,
    modelFamily,
    buildModelProfiles,
  } = await import('../lib/routing.mjs')
  const { catalog, compactCatalog } = await import('../lib/planning.mjs')

  // 1. Global user preferences (zero-Markdown, strip prefixes, disable pause, cache-safe deterministic prompt)
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-prefs-'))
  const prevHome = process.env.FUGUE_HOME
  process.env.FUGUE_HOME = fakeHome
  try {
    writeUserPreferences(
      [
        { text: '- 默认使用中文先给结论', enabled: true },
        { text: '## 不要擅自提交 Git', enabled: true },
        { text: '暂时停用的偏好', enabled: false },
      ],
      fakeHome,
    )
    const loaded = readUserPreferences(fakeHome)
    assert.equal(loaded.items.length, 3)
    assert.equal(loaded.items[0].text, '默认使用中文先给结论')
    assert.equal(loaded.items[1].text, '不要擅自提交 Git')
    const p1 = userPreferencesPrompt(fakeHome)
    const p2 = userPreferencesPrompt(fakeHome)
    assert.equal(p1, p2)
    assert.match(p1, /默认使用中文先给结论/)
    assert.match(p1, /严禁覆盖当前任务的只读\/写权限/)
    assert.doesNotMatch(p1, /暂时停用的偏好/)
    // Plain-text Dots-style write & append deduplication
    writeUserPreferences('默认使用中文先给结论\n不要擅自提交 Git', fakeHome)
    appendUserPreference('不要擅自提交 Git', fakeHome)
    appendUserPreference('界面尽量简洁易用', fakeHome)
    const plainLoaded = readUserPreferences(fakeHome)
    assert.match(plainLoaded.text, /界面尽量简洁易用/)
    assert.equal(plainLoaded.items.length, 3)

    // 2. Project conventions (FUGUE.md plain-text round-trip & append)
    const { dir } = makeRepo('fugue-conv-')
    writeProjectConventions(dir, '界面同步适配浅色与深色模式\n保持配置向后兼容')
    appendProjectConvention(dir, '修改后执行测试')
    clearRulesCache(dir)
    const conv = readProjectConventions(dir)
    assert.equal(conv.exists, true)
    assert.equal(conv.items.length, 3)
    assert.match(conv.text, /修改后执行测试/)
    const combined = preferenceAndRulesBlock(dir)
    assert.match(combined, /默认使用中文先给结论/)
    assert.match(combined, /本地项目说明/)
    assert.match(combined, /界面同步适配浅色与深色模式/)

    // 3. Correction habit extraction: ignores plain runs, extracts from follow-up correction & deduplicates
    const plainRun = {
      status: 'completed',
      title: '修改按钮边距',
      snapshots: [{ kind: 'work', user: '修改按钮边距' }],
    }
    assert.equal(extractHabitSuggestions(plainRun, loaded.items, conv.items).length, 0)
    const correctedRun = {
      status: 'merged',
      title: '优化设置页图标',
      snapshots: [
        { kind: 'work', user: '优化设置页图标' },
        { kind: 'followup', user: '以后不要用 Markdown 编辑偏好，尽量用一键点选更方便。另外不要擅自提交 Git。' },
      ],
    }
    const suggestions = extractHabitSuggestions(correctedRun, loaded.items, conv.items)
    assert.equal(suggestions.length, 1)
    assert.match(suggestions[0].text, /不要用 Markdown 编辑偏好/)

    // 4. White-box model strengths, implicit feedback (followups/discarded/overrides), family fallback & compactCatalog focusDomain
    assert.equal(modelFamily('codex', 'gpt-6.2-sol'), modelFamily('codex', 'gpt-6.1-sol'))
    const prefs = updatePreferences(
      {},
      {
        modelStrength: {
          key: 'claude:claude-sonnet-4-6',
          prefer: ['ui'],
          avoid: ['test'],
          note: '复杂界面视觉优先',
        },
      },
      ['codex', 'claude'],
    )
    assert.deepEqual(prefs.modelStrengths['claude:claude-sonnet-4-6'].prefer, ['ui'])
    assert.deepEqual(prefs.modelStrengths['claude:claude-sonnet-4-6'].avoid, ['test'])

    const now = Date.now()
    const stats = statsFor(
      [
        {
          id: 'r1',
          created: now - 2 * 86400000,
          status: 'merged',
          steps: [{ node: { title: '优化首页样式' } }],
          snapshots: [
            { index: 0, agent: 'codex', model: 'gpt-6.2-sol', domain: 'ui', outcome: 'ok', elapsed: 40000, time: now - 2 * 86400000 },
            { index: 0, kind: 'followup', agent: 'codex', model: 'gpt-6.2-sol', domain: 'ui', outcome: 'ok', elapsed: 20000, time: now - 2 * 86400000 },
            { index: 0, kind: 'followup', agent: 'codex', model: 'gpt-6.2-sol', domain: 'ui', outcome: 'ok', elapsed: 20000, time: now - 2 * 86400000 },
          ],
        },
        {
          id: 'r2',
          created: now - 1 * 86400000,
          status: 'discarded',
          steps: [{ node: { title: '调整弹窗样式' } }],
          snapshots: [
            { index: 0, agent: 'codex', model: 'gpt-6.2-sol', domain: 'ui', outcome: 'ok', elapsed: 35000, time: now - 1 * 86400000 },
          ],
        },
      ],
      now,
    )
    const codexUi = stats[JSON.stringify(['codex', 'gpt-6.2-sol', 'ui'])]
    assert.equal(codexUi.followups, 2)
    assert.equal(codexUi.discarded, 1)

    const resources = [
      {
        agent: 'codex',
        protocol: 'codex',
        available: true,
        models: ['gpt-6.2-sol'],
        quota: { remaining: 80, at: now },
        stats: {
          [JSON.stringify(['codex', 'gpt-6.2-sol', 'backend'])]: { count: 5, wins: 5, ms: 150000, accepted: 5, rework: 0, followups: 0, discarded: 0, decayedCount: 5, decayedWins: 5 },
          [JSON.stringify(['codex', 'gpt-6.2-sol', 'test'])]: { count: 4, wins: 4, ms: 120000, accepted: 4, rework: 0, followups: 0, discarded: 0, decayedCount: 4, decayedWins: 4 },
          [JSON.stringify(['codex', 'gpt-6.2-sol', 'docs'])]: { count: 3, wins: 3, ms: 90000, accepted: 3, rework: 0, followups: 0, discarded: 0, decayedCount: 3, decayedWins: 3 },
          [JSON.stringify(['codex', 'gpt-6.2-sol', 'ui'])]: codexUi,
        },
        modelStrengths: prefs.modelStrengths,
      },
      {
        agent: 'claude',
        protocol: 'claude',
        available: true,
        models: ['claude-sonnet-4-6'],
        quota: { remaining: 80, at: now },
        stats: {},
        modelStrengths: prefs.modelStrengths,
      },
    ]

    // User notes go into the catalog for the lead.
    const uiRanked = rankModels({ title: '调整设置页布局与深色样式',domain:'ui' }, resources, now)
    assert.equal(uiRanked[0].model, 'gpt-6.2-sol')
    assert.equal(rankModels({title:'布局',suggested:'@claude:claude-sonnet-4-6'},resources,now)[0].model,'claude-sonnet-4-6')
    const testRanked = rankModels({ title: '运行测试并排查回归报错',domain:'test' }, resources, now)
    assert.equal(testRanked[0].model, 'gpt-6.2-sol')

    // compactCatalog with focusDomain='ui' keeps 'ui' first even with 4 domains & forwards prefer/avoid/note
    const rows = catalog(resources)
    const compact = compactCatalog(rows, 'ui')
    const codexRow = compact.find((x) => x.token.includes('gpt-6.2-sol'))
    const claudeRow = compact.find((x) => x.token.includes('claude-sonnet-4-6'))
    assert.equal(codexRow.history[0].domain, 'ui')
    assert.equal(codexRow.history[0].followups, 2)
    assert.deepEqual(claudeRow.prefer, ['ui'])
    assert.deepEqual(claudeRow.avoid, ['test'])
    assert.equal(claudeRow.note, '复杂界面视觉优先')

    // buildModelProfiles exposes white-box manual / learned / prior status
    const profiles = buildModelProfiles(resources, prefs, now)
    const claudeProf = profiles.find((p) => p.model === 'claude-sonnet-4-6')
    const codexProf = profiles.find((p) => p.model === 'gpt-6.2-sol')
    assert.equal(claudeProf.hasManual, true)
    assert.equal(claudeProf.domains.ui.source, 'manual')
    assert.equal(claudeProf.domains.ui.status, 'prefer')
    assert.equal(claudeProf.domains.test.status, 'avoid')
    assert.equal(claudeProf.note, '复杂界面视觉优先')
    assert.equal(codexProf.domains.backend.source, 'learned')
    assert.equal(codexProf.domains.backend.effective, 'strong')
  } finally {
    if (prevHome === undefined) delete process.env.FUGUE_HOME
    else process.env.FUGUE_HOME = prevHome
  }
})
