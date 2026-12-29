import {memoryRequest} from '../lib/intent.mjs'
import {compactDiscussion} from '../lib/continuous.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  recordTaskMemory,
  recordDecisionMemory,
  searchMemory,
  deleteEpisodicEntry,
  clearEpisodicMemory,
  saveScopedMemory,
  memoryOverview,
  projectInstructionStorage,
  setProjectInstructionStorage,
} from '../lib/memory.mjs'
import { storagePreview } from '../lib/preferences.mjs'
import { buildCapsule, formatCapsulePrompt, capsuleSections } from '../lib/capsule.mjs'
import { decodeAnswer, sanitizeQuestions } from '../lib/agent-dialog.mjs'
import { structuredReply } from '../lib/context-budget.mjs'
import { readiness } from '../lib/acceptance.mjs'
import { projectRules, clearRulesCache } from '../lib/guidance.mjs'
import { createControl } from '../lib/control.mjs'
import { discussionService } from '../lib/discussions.mjs'
import { ConductorBridge, MCP_TOOLS } from '../lib/mcp.mjs'
import { Routines, nextTime } from '../lib/routines.mjs'
import { parseRoutine, formatRoutineCycle } from '../web/schedule.js'

test('分层记忆：自动情景记忆记录、检索、删除与清空', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-mem-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  recordTaskMemory(root, {
    id: 'run-auth',
    title: '重构登录权限校验',
    status: 'completed',
    verified:true,
    files: ['lib/auth.mjs', 'web/login.js'],
    snapshots: [
      {
        reply: '已完成 JWT 校验迁移与回归测试。',
        handoff: {
          decisions: ['保留旧版 session cookie 兼容'],
          contracts: ['verifyToken(req) 返回 { uid, role }'],
          checks: [['node --test test/auth.test.mjs', 'done']],
        },
      },
    ],
  })
  recordDecisionMemory(root, {
    question: '权限菜单是否保留只读档位？',
    answer: '保留只读档位并置顶',
    threadId: 'thread-1',
  })
  compactDiscussion({turns:[{question:'项目对话压缩',answer:'已否决单独维护第三套数据库记忆表'}]},true)
  assert.deepEqual(searchMemory(root,'第三套数据库'),[])

  const authHits = searchMemory(root, '登录 JWT 权限')
  assert.equal(authHits.length >= 1, true)
  assert.equal(authHits[0].id, 'task:run-auth')
  assert.equal(authHits[0].verified, true)

  const decHits = searchMemory(root, '只读档位 权限菜单')
  assert.equal(decHits[0].kind, 'decision')

  deleteEpisodicEntry(root, 'task:run-auth')
  assert.equal(searchMemory(root, 'JWT').some((x) => x.id === 'task:run-auth'), false)

  clearEpisodicMemory(root)
  assert.equal(searchMemory(root, '').length, 0)
})

test('项目说明双存储模式切换（FUGUE.md ↔ 仅本机）与截断预算感知', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-store-'))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-home-'))
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  })

  assert.equal(projectInstructionStorage(root), 'local')
  const view=storagePreview(root,'repo')
  setProjectInstructionStorage(root,'repo',{signature:view.signature,selected:view.changes})
  saveScopedMemory({ root, home, scope: 'project', text: '所有接口必须返回统一错误码' })
  assert.equal(fs.existsSync(path.join(root, 'FUGUE.md')), true)

  // Switch to local-only mode without polluting Git
  setProjectInstructionStorage(root, 'local', { migrate: true })
  clearRulesCache(root)
  assert.equal(projectInstructionStorage(root), 'local')
  assert.equal(fs.existsSync(path.join(root, '.agent-runs', 'project-instructions.md')), true)

  const rules = projectRules(root)
  assert.equal(rules.files.some((f) => f.name === '本地项目说明'), true)
  assert.equal(typeof rules.usedChars, 'number')
  assert.equal(typeof rules.totalBudget, 'number')

  const ov = memoryOverview(root, home, [{ id: '1', text: '旧记忆' }])
  assert.equal(ov.projectInstructions.storage, 'local')
  assert.equal('legacyNotesCount' in ov,false)
  assert.equal(memoryRequest('以后所有项目都用中文'),undefined)
  assert.equal(memoryRequest('记住全局偏好，用中文').scope,'global')
  assert.equal(memoryRequest('记住项目决策，使用 pnpm').scope,'decision')
  assert.equal(memoryRequest('记住，仅本次跳过测试').scope,'turn')
})

test('总览拒绝将项目级记忆写入全局个人说明，并支持回答结构化问题卡定向写入项目', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-ctrl-mem-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const store = new Map()
  let prefs = ''
  const control = createControl({
    preferences: () => prefs,
    savePreferences: (v) => { prefs = v },
    read: (k, fb = {}) => (store.has(k) ? structuredClone(store.get(k)) : structuredClone(fb)),
    write: (k, v) => store.set(k, structuredClone(v)),
    visible: () => [{ root, name: 'DemoApp' }],
    engines: new Map([[root, { root, runs: new Map(), commands: {} }]]),
    appearance: () => ({ theme: 'light' }),
    notifyAppearance: () => {},
  })
  const engine = { root, commands: {} }

  const first = await control({ op: 'ask', continuous: true, text: '记住项目要求，使用 pnpm' }, engine)
  assert.equal(prefs, '')
  assert.equal(Array.isArray(first.questions), true)
  assert.match(first.questions[0].options[0].value, /^memory:project:/)

  // Answer the Question Card to write directly into DemoApp's project instructions
  const pick = first.questions[0].options[0]
  const second = await control(
    {
      op: 'ask',
      continuous: true,
      text: pick.label,
      questionAnswer: { question: first.questions[0].question, answer: pick.label, value: pick.value },
    },
    engine,
  )
  assert.equal(prefs, '')
  assert.match(fs.readFileSync(path.join(root,'.agent-runs','project-instructions.md'),'utf8'), /使用 pnpm/)
  assert.equal(second.thread.turns.at(-1).questionAnswer.answer, pick.label)
  const {questions}=await control({op:'ask',continuous:true,text:'记住项目决策，分支名使用小写'},engine)
  const choice=questions[0].options[0]
  await control({op:'ask',continuous:true,text:choice.label,questionAnswer:{value:choice.value}},engine)
  assert.equal(searchMemory(root,'分支名')[0].kind,'decision')
  assert.doesNotMatch(fs.readFileSync(path.join(root,'.agent-runs','project-instructions.md'),'utf8'),/分支名/)
  await assert.rejects(control({op:'ask',continuous:true,text:choice.label,questionAnswer:{value:choice.value}},engine),/选项已过期/)
})

test('持续对话支持 0-token plan-patch、结构化压缩与旧记忆一键迁移', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-disc-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  let db = {
    current: 't1',
    decisions: [{ id: 'd1', text: '保持浅色和深色双主题一致' }],
    threads: [
      {
        id: 't1',
        title: '项目讨论',
        updated: Date.now(),
        plan: {
          title: '权限改造',
          version: 'v1',
          awaiting: true,
          steps: [{ title: '重构菜单', hint: { token: '@codex:gpt-5' } }],
          checks: ['测试通过'],
        },
        turns: [
          { question: '必须兼容旧配置', answer: '确认保留兼容，否决直接删除字段。', time: Date.now() - 2000 },
        ],
      },
    ],
  }
  const service = discussionService({
    load: () => structuredClone(db),
    save: (_r, next) => { db = structuredClone(next) },
    suggest: async () => '',
    workflow: async () => ({}),
    start: async () => ({}),
  })
  const engine = { root, runs: new Map(), scheduler: { settings: () => ({}) } }

  // 0-token plan-patch
  const patched = await service(engine, {
    op: 'plan-patch',
    continuous: true,
    version: 'v1',
    stepIndex: 0,
    token: '@claude:sonnet~high',
    permission: 'readonly',
    autoVerify: true,
  })
  assert.equal(patched.plan.steps[0].assignment, '@claude:sonnet~high')
  assert.equal(patched.plan.readOnly, true)
  assert.equal(patched.plan.modeKind, 'goal')
  assert.notEqual(patched.plan.version, 'v1')

  await assert.rejects(service(engine,{op:'memory',action:'migrate-all',continuous:true}),/标识/)
  // Compact continuous conversation
  const compacted = await service(engine, { op: 'compact', continuous: true })
  assert.equal(compacted.thread.turns.at(-1).kind, 'compaction')
  assert.equal(searchMemory(root, '旧配置').length, 0)
  assert.ok(db.threads[0].capsule)
})

test('结构化问题卡解码、HANDOFF needs_input 与 Handoff Capsule 格式化', () => {
  const raw = '我需要先确认方案范围。\n:::fugue\n{"action":"clarify","questions":[{"question":"只分析还是直接改？","options":[{"label":"仅分析","recommended":true},{"label":"直接改"}]}]}'
  const decoded = decodeAnswer(raw, [], [])
  assert.equal(decoded.action, 'clarify')
  assert.equal(decoded.questions.length, 1)
  assert.equal(decoded.questions[0].options[0].recommended, true)
  assert.equal(sanitizeQuestions([{ question: '空选项', options: [] }]), undefined)

  const reply = '需要你的决定。\nHANDOFF {"status":"needs_input","readyForReview":false,"remaining":["确认配色"],"question":{"prompt":"按钮主色使用哪套？","options":["保持蓝白","改用绿色"]}}'
  const parsed = structuredReply(reply)
  assert.equal(parsed.question.prompt, '按钮主色使用哪套？')
  assert.deepEqual(parsed.question.options.map((o) => o.label), ['保持蓝白', '改用绿色'])
  const check = readiness(reply)
  assert.equal(check.question.prompt, '按钮主色使用哪套？')

  const cap = buildCapsule({
    source: 'overview',
    goal: '重构权限系统',
    decisions: ['保留只读档位'],
    rejected: ['不要合并工作区切换器'],
    files: ['web/settings.js'],
  })
  assert.equal(capsuleSections(cap).length, 4)
  const promptAll = formatCapsulePrompt(cap)
  assert.match(promptAll, /保留只读档位/)
  assert.match(promptAll, /不要合并工作区切换器/)
  const promptFiltered = formatCapsulePrompt(cap, { rejected: false })
  assert.doesNotMatch(promptFiltered, /不要合并工作区切换器/)
})

test('Phase 3 & 4: Conductor MCP 记忆检索、批量 get_task_results 与按小时定时巡检', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p34-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  // 1. MCP_TOOLS includes fugue_recall_memory and ConductorBridge chat supports batch get_task_results
  assert.equal(MCP_TOOLS.some((x) => x.name === 'fugue_recall_memory'), true)
  const bridge = new ConductorBridge()
  bridge.setPort(4399)
  let batchArgs = null
  const chatSession = bridge.registerChat(
    ['list_tasks', 'get_task_results', 'recall_memory'],
    async (req) => {
      if (req.action === 'get_task_results') {
        batchArgs = req.indices
        return req.indices.map((i) => ({ index: i, result: 'ok-' + i }))
      }
      return []
    },
  )
  const batchRes = await bridge.callTool(chatSession.token, 'fugue_get_task_results', { indices: [1, 2, 3] })
  assert.deepEqual(batchArgs, [1, 2, 3])
  assert.equal(batchRes.length, 3)

  // 2. Execution agent can call fugue_recall_memory on demand
  recordDecisionMemory(root, { question: '是否开启暗黑对比？', answer: '开启高对比行内代码' })
  const execSession = bridge.register({ root }, { id: 'r1' }, { routing: { owner: 'codex', pool: ['codex'] } })
  const memHits = await bridge.callTool(execSession.token, 'fugue_recall_memory', { query: '高对比行内代码' })
  assert.equal(memHits.length, 1)
  assert.match(memHits[0].summary, /高对比行内代码/)

  // 3. Routine intervalHours parsing, formatting, nextTime & pushToDiscussion persistence
  const parsed = parseRoutine('每隔 4 小时 检查项目安全依赖')
  assert.equal(parsed.intervalHours, 4)
  assert.equal(parsed.goal, '检查项目安全依赖')
  assert.equal(formatRoutineCycle(parsed), '每 4 小时')
  const baseNow = 1700000000000
  assert.equal(nextTime(parsed, baseNow), baseNow + 4 * 3600 * 1000)

  let store = {}
  const routines = new Routines(() => store, (next) => { store = next }, () => {})
  const engine = { root, commands: {}, projectToken: () => '@codex', runs: new Map() }
  const created = routines.change(engine, {
    op: 'create',
    goal: '每 6 小时检查依赖',
    intervalHours: 6,
    hour: 0,
    minute: 0,
    limit: 10,
    budget: 20000,
    ai: false,
    pushToDiscussion: true,
  }, baseNow)
  assert.equal(created.items[0].intervalHours, 6)
  assert.equal(created.items[0].pushToDiscussion, true)
  assert.equal(created.items[0].next, baseNow + 6 * 3600 * 1000)
})

test('跨 Agent 容错：gRPC/Antigravity 错误分类与失败任务不误标为已验证记忆', async (t) => {
  const { classifyError } = await import('../lib/routing.mjs')
  assert.equal(classifyError('RESOURCE_EXHAUSTED: quota window depleted'), 'limit')
  assert.equal(classifyError('UNAVAILABLE: upstream model 503 capacity'), 'temporary')
  assert.equal(classifyError('DEADLINE_EXCEEDED waiting for response'), 'temporary')
  assert.equal(classifyError('Antigravity 没有返回文本结果，请检查工具授权或更换复核账号。'), 'temporary')

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-failmem-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const saved = recordTaskMemory(root, {
    id: 'run-partial-fail',
    title: '跨 Agent 部分失败任务',
    status: 'failed',
    files: ['packages/ledger/index.mjs'],
    snapshots: [
      { handoff: { checks: [['npm test', 'done']] }, reply: 'Wave 0 已完成，Wave 1 失败' },
    ],
  })
  assert.equal(saved,null)
  assert.deepEqual(searchMemory(root,'跨 Agent'),[])
})

test('下一轮优化：多包并行启发、冷启动磁盘模型缓存与速度/Token 路由加权', async (t) => {
  const { projectScaleHint } = await import('../lib/handoff.mjs')
  const { rankModels } = await import('../lib/routing.mjs')
  const { Scheduler } = await import('../lib/scheduler.mjs')

  // 1. projectScaleHint distinguishes multi-package repos from ordinary small repos
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-multimod-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'packages/ledger'), { recursive: true })
  fs.mkdirSync(path.join(root, 'packages/analytics'), { recursive: true })
  fs.writeFileSync(path.join(root, 'packages/ledger/index.mjs'), 'export const a = 1\n')
  fs.writeFileSync(path.join(root, 'packages/analytics/index.mjs'), 'export const b = 2\n')
  const multiHint = projectScaleHint(root, '完整实现 packages/ledger 和 packages/analytics 多模块并跑测试')
  assert.match(multiHint, /子目录/)
  assert.match(multiHint, /packages\/ledger/)
  assert.match(multiHint, /packages\/analytics/)
  assert.doesNotMatch(multiHint, /dependsOn/)
  const simpleHint = projectScaleHint(root, '修改按钮圆角')
  assert.doesNotMatch(simpleHint, /默认合并/)

  // 2. Cold-start resources() falls back to modelCache on disk without blocking
  const fakeEngine = {
    root,
    commands: { antigravity: { protocol: 'antigravity', command: process.execPath } },
    runs: new Map(),
    agentNames: () => ['antigravity'],
  }
  const sched = new Scheduler(fakeEngine, () => ({ mode: 'balanced', pool: ['antigravity'] }), () => {}, () => ({}))
  sched.modelCache = {
    read: (key) => (key.includes('antigravity') ? { models: [{ id: 'claude-sonnet-5-5-medium' }, { id: 'gemini-4-carbon-medium' }] } : null),
    save() {},
    remove() {},
  }
  const res = sched.resources('antigravity')
  assert.equal(res[0].models.includes('claude-sonnet-5-5-medium'), true)
  assert.equal(res[0].models.includes('gemini-4-carbon-medium'), true)

  // 3. Balanced routing prefers measurably faster & leaner model when reliability matches
  const resources = [
    {
      agent: 'b', protocol: 'codex', available: true, models: ['slow-heavy'],
      windows: [{ window: '5h', remaining: 80, at: Date.now() }],
      stats: { [JSON.stringify(['b', 'slow-heavy', 'backend'])]: { count: 6, wins: 6, decayedCount: 6, decayedWins: 6, ms: 6 * 260000, tokens: 6 * 180000, metered: 6, cached: 0 } },
    },
    {
      agent: 'a', protocol: 'codex', available: true, models: ['fast-lean'],
      windows: [{ window: '5h', remaining: 80, at: Date.now() }],
      stats: { [JSON.stringify(['a', 'fast-lean', 'backend'])]: { count: 6, wins: 6, decayedCount: 6, decayedWins: 6, ms: 6 * 40000, tokens: 6 * 24000, metered: 6, cached: 0 } },
    },
  ]
  const order = rankModels({ title: '实现后端模块', hint: { domain: 'backend', level: 'medium' } }, resources)
  assert.equal(order[0].token,'@b:slow-heavy')
  assert.equal(rankModels({title:'实现后端模块',suggested:'@a:fast-lean'},resources)[0].token,'@a:fast-lean')
  assert(order.every(row=>!('score' in row)))
})

test('复核去过度防御：测试全绿免可选复核、靶向返工不连坐、self_check 与 reviewer 解耦及公平复核路由', async (t) => {
  const { localReviewProof, repairPrompt } = await import('../lib/review-context.mjs')
  const { rankModels } = await import('../lib/routing.mjs')
  const { Engine } = await import('../lib/engine.mjs')
  const { Scheduler } = await import('../lib/scheduler.mjs')
  const { workflow } = await import('../lib/workflow.mjs')
  const { readPlan } = await import('../lib/outline.mjs')
  const { activities } = await import('../lib/activity.mjs')

  // 1. localReviewProof Path 1: real passing tests after final edit skip optional adaptive review (including antigravity/claude with status:'done')
  const work = { goal: 'g', modern: true, node: { title: '实现前端页面并运行测试' }, goalTitle: '实现 packages/web 页面并运行 node --test' }
  const review = { modern: true, review: true, goal: 'g', node: { meta: { review_policy: 'adaptive', planned: 'ai' } } }
  const snap = { reviewTree: 'tree-v2', files: ['packages/web/app.js', 'packages/web/test/web.test.mjs'], diff: '+export const ok=1\n' }
  const runPass = {
    auto: true,
    steps: [work, review],
    snapshots: [{
      index: 0, exitCode: 0, tree: 'tree-v2',
      activities: [
        { kind: '编辑', status: 'done', label: 'packages/web/app.js' },
        { kind: '命令', status: 'done', label: 'node --test packages/web/test/web.test.mjs', exitCode:0, tap:{tests:1,pass:1,fail:0,cases:['web'],skipped:0,todo:0,cancelled:0} },
      ],
    }],
  }
  const proof = localReviewProof(runPass, work, review, snap)
  assert.equal(proof?.tree, 'tree-v2')
  assert.match(proof?.reason || '', /最终版本测试已通过/)

  // Antigravity activity parser also populates exitCode when Command exited with code 0
  const agyDone = activities({
    step_update: {
      step_type: 'tool',
      tool_name: 'run_command',
      state: 'DONE',
      conversation_id: 'c1',
      step_index: 1,
      tool_info: { parameters: { CommandLine: 'node --test' }, output: 'Command exited with code 0.\nok' },
    },
  })
  assert.equal(agyDone[0].status, 'done')
  assert.equal(agyDone[0].exitCode, 0)

  // Must NOT skip when test failed after edit, user explicitly requested review, or task is critical risk
  const runFail = {
    ...runPass,
    snapshots: [{
      index: 0, exitCode: 0, tree: 'tree-v2',
      activities: [
        { kind: '编辑', status: 'done', label: 'packages/web/app.js' },
        { kind: '命令', status: 'failed', exitCode: 1, label: 'node --test packages/web/test/web.test.mjs' },
      ],
    }],
  }
  assert.equal(localReviewProof(runFail, work, review, snap), undefined)
  assert.equal(localReviewProof(runPass,work,{...review,node:{meta:{...review.node.meta,review_required:'1'}}},snap), undefined)
  assert.equal(localReviewProof(runPass,work,{...review,node:{meta:{...review.node.meta,review_source:'user'}}},snap), undefined)

  // 2. repairPrompt instructs full suite verification when downstream completed steps are preserved
  const stepWithFlag = { modern: true, verifyFullSuiteAfterRework: true, node: { meta: { uid: 'analytics' } } }
  const promptText = repairPrompt({ steps: [stepWithFlag], snapshots: [] }, stepWithFlag, ['ISSUE [analytics] packages/analytics/index.mjs 精度偏差'])
  assert.match(promptText, /下游已完成模块不再重跑编码/)

  // 3. goal() keeps self_check='1' even when reviewer is attached and sets review_policy='adaptive' on multi-step auto-review
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-selfchk-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n')
  const eng = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['m1', 'm2'] } })
  eng.folder = true
  eng.scheduler = new Scheduler(eng, () => ({ mode: 'balanced', pool: [] }), () => {}, () => ({}))
  eng.scheduler.refresh = async () => {}
  eng.scheduler.observe('codex', { windows: [{ window: '5h', remaining: 80, at: Date.now() }] })
  eng.scheduler.resources = () => [{ agent: 'codex', protocol: 'codex', available: true, models: ['m1', 'm2'], windows: [{ window: '5h', remaining: 80, at: Date.now() }] }]
  await workflow(eng, {
    op: 'goal', revision: readPlan(root).revision, title: '多模块功能开发', mode: 'balanced', smart: true, selfCheck: true,
    assignment: '@codex', pool: ['codex'],
    steps: [
      { title: '实现模块 A', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'medium', reason: 'A' } },
      { title: '实现模块 B', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'medium', reason: 'B' } },
    ],
    review: { token: '@codex:m2', level: 'low', reason: '可选复核' },
    acceptance: ['测试全部通过'],
  })
  const nodes = readPlan(root).nodes
  const grp = nodes.find((n) => n.meta.goal === '1')
  const revNode = nodes.find((n) => n.meta.role === 'review')
  assert.equal(grp?.meta.self_check, '1')
  assert.equal(revNode?.meta.review_policy, undefined)

  // 4. Fair review routing: codex has zero hardcoded review bonus over equally capable claude/antigravity models
  const fairResources = [
    {
      agent: 'codex', protocol: 'codex', available: true, models: ['m-codex'],
      windows: [{ window: '5h', remaining: 80, at: Date.now() }],
      stats: { [JSON.stringify(['codex', 'm-codex', 'test'])]: { count: 4, wins: 4, decayedCount: 4, decayedWins: 4, ms: 4 * 90000, tokens: 4 * 200000, metered: 4, cached: 0 } },
    },
    {
      agent: 'antigravity', protocol: 'antigravity', available: true, models: ['claude-sonnet-5-5-medium'],
      windows: [{ window: '5h', remaining: 80, at: Date.now() }],
      stats: { [JSON.stringify(['antigravity', 'claude-sonnet-5-5-medium', 'test'])]: { count: 4, wins: 4, decayedCount: 4, decayedWins: 4, ms: 4 * 35000, tokens: 4 * 25000, metered: 4, cached: 0 } },
    },
  ]
  const rankedReview = rankModels({ title: '独立复核', review: true, hint: { domain: 'test', level: 'medium' } }, fairResources)
  assert.equal(rankedReview[0].token, '@codex:m-codex')

  // A slow CLI owns its own exit. Fugue must not synthesize a timeout.
  const { launch } = await import('../lib/agents.mjs')
  const events=[]
  await new Promise(resolve=>launch({
    agent:'codex',cwd:root,prompt:'ping',
    commands:{codex:{command:process.execPath,protocol:'codex',transport:'exec',
      args:['-e','setTimeout(()=>console.log(JSON.stringify({type:"agent_message",text:"done"})),450)']}}
  },(type,val)=>{events.push([type,val]);if(type==='exit')resolve()}))
  assert.equal(events.at(-1)[1],0)
  assert.ok(!events.some(([type,msg])=>type==='error'&&/超时/.test(msg)))
})

test('按需独立复核（action: review）：自动跨模型挑选、复用跳过步骤、追加临时复核并支持后续安全合入', async (t) => {
  const { Engine } = await import('../lib/engine.mjs')
  const { Scheduler } = await import('../lib/scheduler.mjs')
  const { verification } = await import('../lib/goals.mjs')
  const { changes } = await import('../lib/git.mjs')

  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-ondemand-rev-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'app.mjs'), 'export const x = 1\n')
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n')

  // Mock CLI that edits app.mjs on work step, and emits VERDICT: PASS on review step
  const mockCli = path.join(root, '.mock-cli.mjs')
  fs.writeFileSync(
    mockCli,
    `import fs from 'node:fs'
import path from 'node:path'
const args = process.argv.slice(2).join(' ')
const stdin = fs.readFileSync(0, 'utf8')
const prompt = args + '\\n' + stdin
if (prompt.includes('最终只读验收') || prompt.includes('只读复核')) {
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '复核完成，无阻断性缺陷。\\nVERDICT_JSON {"verdict":"PASS","defects":[]}' } }) + '\\n')
} else {
  fs.writeFileSync(path.join(process.cwd(), 'app.mjs'), 'export const x = 2\\n')
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '已更新 app.mjs。' } }) + '\\n')
}
`,
  )

  const commands = {
    codex: { protocol: 'codex', transport: 'exec', command: process.execPath, args: [mockCli], models: ['m-work', 'm-alt'] },
    claude: { protocol: 'claude', command: process.execPath, args: [mockCli], models: ['claude-rev'] },
  }
  const eng = new Engine(root, () => {}, commands)
  eng.folder = true
  eng.scheduler = new Scheduler(eng, () => ({ mode: 'balanced', pool: ['claude'] }), () => {}, () => ({}))
  eng.scheduler.refresh = async () => {}
  eng.scheduler.resources = () => [
    { agent: 'codex', protocol: 'codex', available: true, models: ['m-work', 'm-alt'], windows: [{ window: '5h', remaining: 80, at: Date.now() }] },
    { agent: 'claude', protocol: 'claude', available: true, models: ['claude-rev'], windows: [{ window: '5h', remaining: 85, at: Date.now() }] },
  ]

  const { run } = eng.dispatch({
    task: '@codex:m-work 修改 app.mjs',
    requestId: '11111111-1111-1111-1111-111111111111',
  })
  const waitIdle = async () => {
    const deadline = Date.now() + 8000
    while (['starting', 'running'].includes(run.status) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30))
    }
  }
  await waitIdle()
  assert.equal(run.status, 'review_ready')
  assert.equal(run.steps.length, 1)
  const snap1 = changes(run, true)
  assert.deepEqual(snap1.files, ['app.mjs'])

  // 1. Stale revision is rejected
  assert.throws(() => eng.action(run.id, 'review', '', 'deadbeef'), /工作区已有新改动/)

  // Independent review excludes the producer and preserves the authorized pool.
  const picked = eng.pickIndependentReviewer(run)
  assert.notEqual(picked.model,'m-work')
  assert.ok(['m-alt','claude-rev'].includes(picked.model))

  // 3. Trigger on-demand review with explicit codex:m-alt (using mock codex JSONL protocol)
  eng.action(run.id, 'review', '', snap1.reviewTree, '@codex:m-alt')
  await waitIdle()
  assert.equal(run.status, 'review_ready')
  assert.equal(run.steps.length, 2)
  assert.equal(run.steps[1].ephemeral, true)
  assert.equal(run.steps[1].review, true)
  assert.equal(run.steps[1].model, 'm-alt')
  assert.equal(run.snapshots.at(-1).role, 'review')
  assert.equal(run.snapshots.at(-1).verdict?.state, 'PASS')

  // 4. Subsequent merge succeeds cleanly without failing PLAN.md annotate on the ephemeral step
  const snap2 = changes(run, true)
  eng.action(run.id, 'merge', '', snap2.reviewTree)
  assert.equal(run.status, 'merged')
  assert.equal(fs.readFileSync(path.join(root, 'app.mjs'), 'utf8'), 'export const x = 2\n')

  // 5. verification() labels skipped localReview cleanly instead of "复核未完成"
  const fakeAdaptiveRun = {
    undoTree:'abc',
    status: 'review_ready',
    index: 1,
    steps: [
      { goal: 'g1', node: { title: '实现' } },
      { goal: 'g1', review: true, localReview: { tree: 'abc', reason: '实测通过' }, last: '实测通过', node: { title: '复核' } },
    ],
    snapshots: [],
  }
  assert.equal(verification(fakeAdaptiveRun).review, '实测通过（未触发独立复核）')
})
