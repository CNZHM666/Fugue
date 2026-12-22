import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { activities, isShellWrite, recordEvent, tapSummary, unionMs } from '../lib/activity.mjs'
import { codexStream } from '../lib/codex-stream.mjs'
import { contextLimit, structuredReply, structuredVerdict, visibleReply } from '../lib/context-budget.mjs'
import { boundaryFocus, formatStaticClues, starterSources, staticReviewClues } from '../lib/contract-context.mjs'
import { alignTestPaths, goal, parsePlanJson, planSchema } from '../lib/goals.mjs'
import { isSpeculativeRework, isUnquotedClaimRework, readiness, verdict } from '../lib/acceptance.mjs'
import { caseCount, checkConflict, dispatchPrompt, envHint, failedCheck, failedChecks, inlineAssertion, inlineProof, performanceEvidence, runtimeScope, testFeedback, testTransfer, verificationSummary, captureHandoff } from '../lib/handoff.mjs'
import { waveCheckPassed } from '../lib/adaptive.mjs'
import { repairPrompt, reviewContext } from '../lib/review-context.mjs'
import { deliveryEfficiency, reviewMetrics, runReport } from '../lib/report.mjs'
import { areasDisjoint, canShareWave, fileInArea, parseAreas } from '../lib/parallel.mjs'
import { parallelAreas } from '../lib/routing.mjs'
import { folderChanges, capture } from '../lib/folder.mjs'
import { shouldEnableConductor } from '../lib/mcp.mjs'
import { Engine } from '../lib/engine.mjs'
import { Scheduler } from '../lib/scheduler.mjs'
import { QuotaQueue } from '../lib/quota-wait.mjs'
import { readPlan } from '../lib/outline.mjs'
import { workflow } from '../lib/workflow.mjs'
import { workspaceTree } from '../lib/git.mjs'

test('P0-1: 毫秒级区间并集与首次调用前缀缓存遥测不重复计数重叠区间', () => {
  assert.equal(unionMs([[10, 50], [30, 80], [100, 120]]), 90)
  const turn = {
    time: 1000,
    session: false,
    contextMetrics: { estimatedTokens: 3857 },
  }
  recordEvent(turn, 'phase', { kind: 'turnStarted', at: 1500 }, 1500)
  recordEvent(turn, 'phase', { kind: 'reasoning', status: 'running', id: 'r1', at: 2000 }, 2000)
  recordEvent(turn, 'phase', { kind: 'reasoning', status: 'done', id: 'r1', at: 3200 }, 3200)
  // Two overlapping commands: [4000..4700] and [4200..5000] -> union = 1000ms
  recordEvent(turn, 'activity', { id: 'c1', kind: '命令', label: 'node --test a.test.mjs', status: 'running' }, 4000)
  recordEvent(turn, 'activity', { id: 'c2', kind: '命令', label: 'rg foo', status: 'running' }, 4200)
  recordEvent(turn, 'activity', { id: 'c1', kind: '命令', label: 'node --test a.test.mjs', status: 'done' }, 4700)
  recordEvent(turn, 'activity', { id: 'c2', kind: '命令', label: 'rg foo', status: 'done' }, 5000)
  recordEvent(turn, 'activity', { id: 'e1', kind: '文件变更', label: 'src/a.mjs', status: 'running' }, 6000)
  recordEvent(turn, 'activity', { id: 'e1', kind: '文件变更', label: 'src/a.mjs', status: 'done' }, 7500)
  recordEvent(turn, 'meter', [{ input: 20929, read: 7936, output: 137, thought: 0, total: 21066 }], 7600)
  recordEvent(turn, 'exit', 0, 11000)

  assert.equal(turn.timing.elapsedMs, 10000)
  assert.equal(turn.timing.startupMs, 500)
  assert.equal(turn.timing.firstResponseMs, 1000)
  assert.equal(turn.timing.firstToolMs, 3000)
  assert.equal(turn.timing.firstEditMs, 5000)
  assert.equal(turn.timing.lastEditMs, 6500)
  assert.equal(turn.timing.cmdWallMs, 1000)
  assert.equal(turn.timing.cmdCount, 2)
  assert.equal(turn.timing.testWallMs, 700)
  assert.equal(turn.timing.testCount, 1)
  assert.equal(turn.timing.editWallMs, 1500)
  assert.equal(turn.timing.toolWallMs, 2500)
  assert.equal(turn.timing.reasoningWallMs, 1200)
  assert.equal(turn.timing.unclassifiedMs, 10000 - (500 + 1200 + 1000 + 1500))
  assert.deepEqual(turn.timing.firstCall, {
    input: 20929,
    read: 7936,
    uncached: 12993,
    output: 137,
    thought: 0,
    promptTokens: 3857,
    prefixGap: 9136,
    reusedSession: false,
  })

  // codexStream emits phase callbacks only when onPhase is provided
  const phases = []
  const rpc = codexStream({
    send() {},
    event() {},
    close() {},
    onPhase: (p) => phases.push(p),
    prompt: 'hi',
  })
  rpc.receive({ id: 1, result: {} })
  rpc.receive({ id: 2, result: { thread: { id: 't1' } } })
  rpc.receive({ id: 3, result: { turn: { id: 'u1' } } })
  rpc.receive({ method: 'item/started', params: { threadId: 't1', turnId: 'u1', item: { id: 'r1', type: 'reasoning' } } })
  rpc.receive({ method: 'item/completed', params: { threadId: 't1', turnId: 'u1', item: { id: 'r1', type: 'reasoning' } } })
  assert.deepEqual(phases.map((x) => x.kind + (x.status ? ':' + x.status : '')), ['turnStarted', 'reasoning:running', 'reasoning:done'])
})

test('P0-1: deliveryEfficiency 统计每次合格交付的平均耗时与未缓存 Token', () => {
  const mk = (status, ms, total, read) => ({
    status,
    activeMs: ms,
    steps: [{ node: { title: 'task', meta: {} } }],
    snapshots: [{ index: 0, time: 1, elapsed: ms, role: 'work', meter: [{ total, read }] }],
  })
  const eff = deliveryEfficiency([
    mk('blocked', 100000, 50000, 30000),
    mk('review_ready', 200000, 100000, 70000),
  ])
  assert.equal(eff.runs, 2)
  assert.equal(eff.qualified, 1)
  assert.equal(eff.avgMsPerQualified, 300000)
  assert.equal(eff.avgUncachedPerQualified, 50000)
})

test('P0-2: 单步现代开发获得表驱动精简测试提示，普通目录获得禁 Git 提示', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p02-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), [
    '- 升级模块 <!-- kind:group uid:g1 goal:1 schema:2 original:' + encodeURIComponent('跨模块升级并补足自动测试，最后运行 node --test tests/a.test.mjs') + ' -->',
    '  - @codex:mini 实现升级并补足自动测试 <!-- kind:task uid:t1 -->',
    '  - @codex:mini 复核 <!-- kind:task uid:r1 role:review -->',
  ].join('\n'))
  const engine = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['mini'] } })
  const plan = readPlan(root)
  const list = plan.nodes.filter((n) => n.kind === 'task')
  const steps = engine.prepareSteps(plan, list, false)
  assert.match(steps[0].prompt, /表驱动和共享夹具/)
  assert.match(steps[0].prompt, /不做风格微调|避免纯风格微调/)
  assert.match(steps[0].prompt, /小规模正确性断言与大规模计时职责分离/)

  const built = dispatchPrompt({ cwd: root, folder: true, steps, snapshots: [] }, steps[0], [])
  assert.match(built.prompt, /普通文件夹（无 Git），勿执行 git/)
})

test('P0-3: BENCH 性能记录按末次修改绑定版本，过期自述在复核中被显式标记', () => {
  const benchCmd = { kind: '命令', status: 'done', label: 'node -e bench', output: 'BENCH 30000 118.90ms\n' }
  const edit = { kind: '文件变更', status: 'done', label: 'src/events.mjs' }
  const suite = {
    kind: '命令',
    status: 'done',
    label: 'node --test tests/a.test.mjs',
    output: 'TAP version 13\nok 1 - a\n# tests 1\n# pass 1\n# fail 0\n',
    tap: { tests: 1, pass: 1, fail: 0, skipped: 0, todo: 0, cancelled: 0, cases: ['a'] },
  }
  const staleTurn = { index: 0, role: 'work', tree: 'v1', files: ['src/events.mjs'], activities: [benchCmd, edit, suite] }
  const perfStale = performanceEvidence([staleTurn], 'v1')
  assert.equal(perfStale.current, null)
  assert.deepEqual(perfStale.stale, { count: 30000, ms: '118.90' })
  assert.ok(verificationSummary([staleTurn], 'v1', '输入规模 3 万条').observations.some((s) => /已过期/.test(s)))

  const source = {
    goal: 'g',
    node: { title: '实现', meta: { uid: 'w1' } },
    last: 'HANDOFF ' + JSON.stringify({ status: 'complete', readyForReview: true, outputs: ['src/events.mjs', 'BENCH 30000 118.90ms'] }),
  }
  const reviewStep = { goal: 'g', modern: true, review: true, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const out = dispatchPrompt(
    { folder: true, steps: [source, reviewStep], index: 1, snapshots: [staleTurn] },
    reviewStep,
    [{ source }],
    { reviewTree: 'v1', files: ['src/events.mjs'], diff: 'diff --git a/src/events.mjs b/src/events.mjs\n+x\n' },
  )
  assert.match(out.prompt, /性能记录已过期/)
  assert.match(out.prompt, /BENCH 30000 118\.90ms（已过期：末次修改前）/)

  // When BENCH ran after the final edit on the current tree, it is reported as verified current
  const freshTurn = { ...staleTurn, activities: [edit, benchCmd, suite] }
  assert.deepEqual(performanceEvidence([freshTurn], 'v1').current, { count: 30000, ms: '118.90' })
})

test('P0-4: 复核结论 PASS 与正文 ISSUE/清单失败/结构化缺陷矛盾时拒绝放行，保留合法过程审计局限', () => {
  const step = { modern: true, goal: 'g', review: true }
  const run = { index: 1, steps: [{ goal: 'g' }, step], snapshots: [], processAudit: { strict: false, suspect: [] } }

  // Contradictory ISSUE + PASS -> REWORK
  step.last = 'ISSUE [w1] W1 src/events.mjs 排序未按 UTF-16 升序\nVERDICT: PASS'
  const r1 = verdict(run, step)
  assert.equal(r1.state, 'REWORK')
  assert.equal(r1.fixes.length, 1)

  // Contradictory checklist row marked 失败 + PASS -> UNVERIFIED
  step.last = '- [w1] W1 · 排序规则 · 代码未排序 · **失败**。\nVERDICT: PASS'
  assert.equal(verdict(run, step).state, 'UNVERIFIED')

  // Contradictory checklist row marked 未验证 (non-audit) + PASS -> UNVERIFIED
  step.last = '- [w1] W3 · 指定测试通过 · 未见测试记录 · **未验证**。\nVERDICT: PASS'
  assert.equal(verdict(run, step).state, 'UNVERIFIED')

  // Contradictory VERDICT_JSON defects + PASS -> REWORK
  step.last = '总体不错\nVERDICT_JSON {"verdict":"PASS","defects":["ISSUE [w1] W2 缺少边界校验"]}\nVERDICT: PASS'
  assert.equal(verdict(run, step).state, 'REWORK')
  assert.equal(visibleReply(step.last), '总体不错\nVERDICT: PASS')
  assert.equal(structuredVerdict(step.last).defects.length, 1)

  // Valid PASS with non-strict process-audit limitation note stays PASS
  step.last = [
    '- [w1] W1 · 接口符合规范 · **通过**。',
    '- [w1] W2 · 过程审计范围仅为已上报命令，无法证明记录之外未联网 · **未验证**。',
    '过程审计范围仅为已上报命令，此审计局限不作为文件缺陷。',
    'VERDICT: PASS',
  ].join('\n')
  assert.equal(verdict(run, step).state, 'PASS')

  // Structured HANDOFF remaining metadata works for manual stop and next-step test transfer
  const manualHandoff = 'HANDOFF ' + JSON.stringify({
    status: 'incomplete',
    readyForReview: false,
    remaining: [{ id: 'W2', required: true, owner: 'user', kind: 'external', action: 'Confirm prod token' }],
  })
  assert.ok(readiness(manualHandoff).stop)
  assert.equal(structuredReply(manualHandoff).structuredRemaining[0].owner, 'user')

  const nextTestStep = {
    goal: 'g',
    modern: true,
    testPass: true,
    node: { title: 'add tests/a.test.mjs and run node --test tests/a.test.mjs', meta: { uid: 't2', needs: 't1' } },
  }
  const producer = {
    goal: 'g',
    modern: true,
    originalRequest: 'implement and run node --test tests/a.test.mjs',
    node: { title: 'implement core', meta: { uid: 't1' } },
    last: 'HANDOFF ' + JSON.stringify({
      status: 'complete',
      readyForReview: true,
      completed: ['W1'],
      outputs: ['src/core.mjs'],
      remaining: [{ id: 'W2', required: true, owner: 'next_step', kind: 'test', action: 'run unit suite next' }],
    }),
  }
  const prodTurn = { index: 0, tree: 'v1', exitCode: 0, outcome: 'ok', files: ['src/core.mjs'], reply: producer.last, activities: [] }
  const transfer = testTransfer(
    { auto: true, index: 0, steps: [producer, nextTestStep], snapshots: [prodTurn] },
    producer,
    prodTurn,
    ['run unit suite next'],
  )
  assert.equal(transfer?.command, 'node --test tests/a.test.mjs')
})

test('P0-4 端到端: Engine 不再绕过 verdict() 放行正文含 ISSUE 的 VERDICT: PASS', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-pass-bug-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n')
  fs.writeFileSync(path.join(root, 'app.mjs'), 'export const v = 0\n')
  const worker = path.join(root, '.agent-runs', 'worker.cjs')
  fs.mkdirSync(path.dirname(worker))
  fs.writeFileSync(worker, [
    "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
    "const emit=item=>console.log(JSON.stringify({type:'item.completed',item}))",
    "if(!prompt.includes('VERDICT:')){",
    "  const next=fs.readFileSync('app.mjs','utf8').includes('0')?'export const v = 1\\n':'export const v = 2\\n'",
    "  fs.writeFileSync('app.mjs',next)",
    "  emit({type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"app.mjs\"],\"remaining\":[]}'})",
    "}else{",
    "  const bad=fs.readFileSync('app.mjs','utf8').includes('1')",
    "  emit({type:'agent_message',text:bad?'ISSUE W1 app.mjs 返回值应为 2\\nVERDICT: PASS':'一切正常\\nVERDICT: PASS'})",
    "}",
  ].join('\n'))
  const engine = new Engine(root, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [worker], models: ['m1', 'm2'] } })
  engine.folder = true
  engine.scheduler = new Scheduler(engine, () => ({ mode: 'balanced', pool: [] }), () => {}, () => ({}))
  engine.scheduler.refresh = async () => {}
  const g = await workflow(engine, {
    op: 'goal', revision: readPlan(root).revision, title: '更新 app.mjs 并独立复核', mode: 'balanced', smart: true,
    assignment: '@codex', pool: ['codex'], steps: [{ title: '更新 app.mjs', assignment: '@codex:m1' }],
    review: { token: '@codex:m2', reason: '复核', level: 'low' }, acceptance: ['v 等于 2'],
  })
  const run = engine.start(null, g.revision, { auto: true, selection: [g.line] })
  const end = Date.now() + 20000
  while (['starting', 'running'].includes(run.status) && Date.now() < end) await delay(50)
  assert.equal(run.status, 'review_ready', run.error || run.status)
  // First review contradicted PASS -> triggered rework -> second work fixed v=2 -> second review PASS
  assert.equal(run.retries, 1)
  assert.equal(fs.readFileSync(path.join(run.cwd, 'app.mjs'), 'utf8'), 'export const v = 2\n')
})

test('P1-1 & P1-2: 复核去重、动态预算、测试索引保留输入夹具与边界性能提示', () => {
  const tap = { tests: 2, pass: 2, fail: 0, skipped: 0, todo: 0, cancelled: 0, cases: ['c1', 'c2'] }
  const tapOut = 'TAP version 13\nok 1 - c1\n---\nduration_ms: 1.2\n...\nok 2 - c2\n# tests 2\n# pass 2\n# fail 0\n'
  const source = {
    goal: 'g',
    node: { title: '实现', meta: { uid: 'w1' } },
    last: 'HANDOFF ' + JSON.stringify({ status: 'complete', readyForReview: true, outputs: ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'], decisions: ['d1'] }),
  }
  const turn = {
    index: 0, role: 'work', tree: 'v1', files: ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'],
    activities: [
      { kind: '命令', status: 'done', label: 'Get-Content src/a.mjs -TotalCount 5', output: 'export const a=1' },
      { kind: '命令', status: 'done', label: 'node --test tests/a.test.mjs', output: tapOut, tap },
    ],
  }
  const reviewStep = { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const bigDiff = ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'].map((f) => `diff --git a/${f} b/${f}\n+++ b/${f}\n@@ -1,0 +1,200 @@\n` + '+const x = 1\n'.repeat(120)).join('')
  const review = { reviewTree: 'v1', files: ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'], diff: bigDiff }
  const out = dispatchPrompt({ folder: true, steps: [source, reviewStep], index: 1, snapshots: [turn] }, reviewStep, [{ source }], review)

  // Clean TAP drops raw YAML duration_ms noise, keeps structured pass count & cases
  assert.ok(!out.prompt.includes('duration_ms: 1.2'))
  assert.ok(out.prompt.includes('"pass":2'))
  assert.ok(out.prompt.includes('"c1"'))
  // Non-strict review drops trailing read-only Get-Content output
  assert.ok(!out.prompt.includes('export const a=1'))
  // Full diff omits redundant REVIEW_RANGES_INDEX
  assert.ok(!out.prompt.includes('当前差异已含以下文件及行段'))
  // Dynamic budget for 3+ file modern review > 6000 while lightweight review stays 6000
  assert.equal(out.metrics.tokenBudget, 10000)
  assert.equal(contextLimit({ review: true, modern: true }, { files: ['a.js'] }), 6000)

  // testIndex preserves key setup inputs alongside assertions on large additive test diffs
  const testDiff = 'diff --git a/tests/s.test.mjs b/tests/s.test.mjs\n--- a/tests/s.test.mjs\n+++ b/tests/s.test.mjs\n@@ -1,0 +1,700 @@\n' +
    "+test('sort order', () => {\n" +
    "+  const rows = [{ sku: 'a' }, { sku: 'Z' }]\n" +
    '+  assert.deepEqual(run(rows), expected)\n'.repeat(690) + '+})\n'
  const indexed = reviewContext({ cwd: process.cwd(), index: 1 }, reviewStep, { reviewTree: 'v1', files: ['tests/s.test.mjs'], diff: testDiff }, [turn], null, new Set(['tests/s.test.mjs']))
  assert.equal(indexed.mode, 'indexed')
  assert.match(indexed.diff, /sku: 'a'.*sku: 'Z'/)

  // P1-2 boundaryFocus: comparator out-of-order + fast/slow path + JSON vs in-memory boundary
  const bf = boundaryFocus({ modern: true, goal: 'g', node: { title: '实现核心清洗' } }, { content: 'Node.js 导出函数处理普通记录数组并按字符串排序' })
  assert.match(bf, /零异常快慢路径/)
  assert.match(bf, /JSON 反序列化/)
  assert.match(bf, /按目标比较器构造真正逆序/)
})

test('P2: 多协议 activity 捕获输出/退出码、复核步限额排队自动恢复、高余量并行放宽', async (t) => {
  // Multi-protocol activity evidence (codex exec exitCode + Claude tool_result output/tap/exitCode)
  const codexDone = activities({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'node --test a.test.mjs', exit_code: 0, aggregated_output: 'TAP version 13\nok 1 - ok\n# tests 1\n# pass 1\n# fail 0\n' } })
  assert.equal(codexDone[0].exitCode, 0)
  assert.equal(codexDone[0].tap.pass, 1)

  const claudeRes = activities({
    type: 'user',
    message: {
      content: [{
        type: 'tool_result',
        tool_use_id: 'tu1',
        is_error: false,
        exit_code: 0,
        content: [{ type: 'text', text: 'TAP version 13\nok 1 - spec\n# tests 1\n# pass 1\n# fail 0\n' }],
      }],
    },
  })
  assert.equal(claudeRes[0].exitCode, 0)
  assert.equal(claudeRes[0].tap.pass, 1)
  assert.match(claudeRes[0].output, /ok 1 - spec/)

  // P2 canShareWave: level:'high' with non-high effort & non-costly model shares wave only when headroom > reserve + 30
  const s1 = { agent: 'codex', model: 'sol', effort: 'medium', routing: { level: 'high' } }
  const s2 = { agent: 'codex', model: 'luna', effort: 'medium', routing: { level: 'high' } }
  assert.equal(canShareWave([s1], s2, [{ agent: 'codex', reserve: 5, quota: { remaining: 60 } }]), true)
  assert.equal(canShareWave([s1], s2, [{ agent: 'codex', reserve: 5, quota: { remaining: 30 } }]), false)
  assert.equal(canShareWave([s1], { ...s2, effort: 'high' }, [{ agent: 'codex', reserve: 5, quota: { remaining: 90 } }]), false)

  // P2 QuotaQueue supports read-only review step hitting quota limit and resuming cleanly
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-qrev-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n')
  fs.writeFileSync(path.join(root, 'a.txt'), 'init\n')
  const flag = path.join(root, '.agent-runs', 'review-limited')
  const worker = path.join(root, '.agent-runs', 'worker.cjs')
  fs.mkdirSync(path.dirname(worker))
  fs.writeFileSync(worker, [
    "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8'), flag=" + JSON.stringify(flag),
    "const emit=item=>console.log(JSON.stringify({type:'item.completed',item}))",
    "if(!prompt.includes('VERDICT:')){",
    "  fs.writeFileSync('a.txt','updated\\n')",
    "  emit({type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"a.txt\"],\"remaining\":[]}'})",
    "}else if(!fs.existsSync(flag)){",
    "  fs.writeFileSync(flag,'1')",
    "  console.log(JSON.stringify({type:'thread.started',thread_id:'rev-sess'}))",
    "  console.error('quota exceeded')",
    "  process.exitCode=1",
    "}else{",
    "  if(!prompt.includes('a.txt'))throw Error('missing fresh review prompt')",
    "  emit({type:'agent_message',text:'已复核\\nVERDICT: PASS'})",
    "}",
  ].join('\n'))
  let grant
  const e = new Engine(root, () => {}, { codex: { command: process.execPath, protocol: 'codex', args: [worker], transport: 'exec', models: ['m1', 'm2'] } })
  e.folder = true
  e.scheduler = new Scheduler(e, () => ({ pool: [], mode: 'balanced', failover: 'pool-wait' }), () => {}, () => ({}))
  e.scheduler.refresh = async () => {}
  e.scheduler.observe('codex', { windows: [{ window: '5h', remaining: 50, at: Date.now() }] })
  e.quotaGrant = (r, g) => (g === undefined ? grant : (grant = g))
  const g = await workflow(e, {
    op: 'goal', revision: readPlan(root).revision, title: '改 a.txt 并独立复核', assignment: '@codex', mode: 'balanced', smart: true, pool: ['codex'],
    steps: [{ title: '改 a.txt', assignment: '@codex:m1' }],
    review: { token: '@codex:m2', reason: '复核', level: 'low' }, acceptance: ['核对 a.txt'],
  })
  const run = e.start(null, g.revision, { auto: true, selection: [g.line] })
  const end1 = Date.now() + 15000
  while (['starting', 'running'].includes(run.status) && Date.now() < end1) await delay(40)
  assert.equal(run.status, 'blocked', run.error)
  assert.equal(run.index, 1)
  assert.ok(run.quotaWait, run.error)
  assert.deepEqual(grant.backups, [])
  // Simulate quota window reset & tick
  run.quotaWait.next = 0
  e.scheduler.probe = async (id) => {
    e.scheduler.observe(id, { windows: [{ window: '5h', remaining: 80, at: Date.now() }] })
    e.scheduler.resources = () => [{ agent: id, protocol: 'codex', available: true, models: ['m1', 'm2'], windows: [{ window: '5h', remaining: 80, at: Date.now() }] }]
  }
  const q = new QuotaQueue(() => [e])
  await q.tick()
  const end2 = Date.now() + 15000
  while (['starting', 'running'].includes(run.status) && Date.now() < end2) await delay(40)
  assert.equal(run.status, 'review_ready', run.error)
  assert.equal(runReport(run).verification.review, '通过')
})

test('P0-A: 规划 outputSchema 透传与严格尾随残片容错，拒绝多对象和截断输出', async (t) => {
  // 1. codexStream passes outputSchema only when supplied
  const sentWith = [], sentWithout = []
  const schema = planSchema(true, false)
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(schema.required, Object.keys(schema.properties))
  assert.deepEqual(schema.properties.hints.items.required, Object.keys(schema.properties.hints.items.properties))
  assert.deepEqual(schema.properties.review.required, Object.keys(schema.properties.review.properties))
  const localSchema = planSchema(true, true)
  assert.ok(localSchema.required.includes('reviewRequired'))

  for (const [sent, opt] of [[sentWith, { outputSchema: schema }], [sentWithout, {}]]) {
    const rpc = codexStream({ send: (x) => sent.push(x), event() {}, close() {}, prompt: 'plan', review: true, ...opt })
    rpc.receive({ id: 1, result: {} })
    rpc.receive({ id: 2, result: { thread: { id: 't1' } } })
  }
  assert.deepEqual(sentWith.at(-1).params.outputSchema, schema)
  assert.equal('outputSchema' in sentWithout.at(-1).params, false)

  // 2. parsePlanJson recovers tiny closing artifacts (0.0.75 Luna trailing "}) and rejects unsafe replies
  const validObj = {
    label: '履约升级',
    readOnly: false,
    steps: ['完成核心实现与测试'],
    hints: [{ label: '实现', role: '主力实现', items: ['按规范实现'], level: 'medium', domain: 'backend', token: '@codex:m1', reason: '合适', independent: false, dependsOn: null, area: '', backup: '', backupReason: '', upgrade: '', upgradeReason: '' }],
    review: { token: '@codex:m2', level: 'low', reason: '独立复核' },
    acceptance: '不联网、不安装、不提交',
  }
  const cleanJson = JSON.stringify(validObj)
  assert.equal(parsePlanJson(cleanJson).recovered, false)
  assert.deepEqual(parsePlanJson(cleanJson).draft.steps, validObj.steps)

  const trailed = parsePlanJson(cleanJson + '"}')
  assert.equal(trailed.recovered, true)
  assert.equal(trailed.suffix, '"}')
  assert.deepEqual(trailed.draft.steps, validObj.steps)

  assert.equal(parsePlanJson('```json\n' + cleanJson + '}\n```').recovered, true)
  // Reject multi-object, trailing prose, extra tokens, truncated JSON, and empty steps
  assert.equal(parsePlanJson(cleanJson + '{"steps":["b"]}').draft, null)
  assert.equal(parsePlanJson(cleanJson + ' ok').draft, null)
  assert.equal(parsePlanJson(cleanJson + ' 1').draft, null)
  assert.equal(parsePlanJson(cleanJson.slice(0, -5)).draft, null)
  assert.equal(parsePlanJson('{"steps":[]}"}').draft, null)

  // 3. End-to-end goal('outline-goal'): first call skips outputSchema to preserve
  // shared prefix cache and recovers trailing "} locally; only unparseable JSON
  // falls back to a second call with outputSchema enforced.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p0a-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n')
  const engine = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['m1', 'm2'] } })
  engine.scheduler = new Scheduler(engine, () => ({ mode: 'speed', pool: [], planner: '@codex:m2' }), () => {}, () => ({}))
  engine.scheduler.refresh = async () => {}
  engine.scheduler.observe('codex', { windows: [{ window: '5h', remaining: 80, at: Date.now() }] })
  engine.scheduler.resources = () => [{ agent: 'codex', protocol: 'codex', available: true, models: ['m1', 'm2'], windows: [{ window: '5h', remaining: 80, at: Date.now() }] }]
  const calls1 = []
  const draft = await goal(
    engine,
    readPlan(root),
    { items: [] },
    { op: 'outline-goal', title: '跨模块升级并测试', assignment: '@codex', mode: 'speed', smart: true, planner: '@codex:m2' },
    async (_e, _p, _a, _id, _m, _t, usage) => {
      calls1.push(usage)
      return cleanJson + '"}'
    },
  )
  assert.equal(calls1.length, 1)
  assert.equal(calls1[0]?.outputSchema, undefined)
  assert.deepEqual(draft.steps, ['完成核心实现与测试'])
  assert.deepEqual(draft.hints[0].dependsOn, [])

  // Unparseable first response triggers 1 automatic fallback retry WITH outputSchema
  const calls2 = []
  const draft2 = await goal(
    engine,
    readPlan(root),
    { items: [] },
    { op: 'outline-goal', title: '跨模块升级并测试', assignment: '@codex', mode: 'speed', smart: true, planner: '@codex:m2' },
    async (_e, _p, _a, _id, _m, _t, usage) => {
      calls2.push(usage)
      return calls2.length === 1 ? 'not valid json at all' : cleanJson
    },
  )
  assert.equal(calls2.length, 2)
  assert.equal(calls2[0]?.outputSchema, undefined)
  assert.equal(calls2[1]?.schemaFallback, true)
  assert.equal(calls2[1]?.outputSchema?.additionalProperties, false)
  assert.deepEqual(draft2.steps, ['完成核心实现与测试'])
})

test('P0-B: 多行混合写测命令保守退役，保留作用域/漏用例/写后于测/逐条复跑阻塞', (t) => {
  const mixedLabel =
    '"C:\\Program Files\\pwsh.exe" -Command "@\'\nexport const x = 1\n\'@ | Set-Content src/service.mjs\n@\'\nexport const y = 2\n\'@ | Set-Content src/report.mjs\nnode --test tests/legacy.test.mjs"'
  const oldTapOut = 'TAP version 13\nok 1 - v1 stock\nok 2 - v1 HTTP\n# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  const oldTap = { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0, cases: ['v1 stock', 'v1 HTTP'] }
  const fullTapOut = 'TAP version 13\nok 1 - v1 stock\nok 2 - v1 HTTP\nok 3 - v2 flow\n# tests 3\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  const fullTap = { tests: 3, pass: 3, fail: 0, cancelled: 0, skipped: 0, todo: 0, cases: ['v1 stock', 'v1 HTTP', 'v2 flow'] }
  const criteria = ['最后执行 node --test tests/legacy.test.mjs tests/fulfillment.test.mjs']

  const step2 = {
    role: 'work', tree: 'tree-2', checkScope: 'scope-1', cwd: '/app', exitCode: 0,
    activities: [{ kind: '命令', status: 'done', exitCode: 0, label: mixedLabel, output: oldTapOut, tap: oldTap }],
  }
  const step3 = {
    role: 'work', tree: 'tree-3', checkScope: 'scope-1', cwd: '/app', exitCode: 0,
    activities: [
      { kind: '命令', status: 'done', exitCode: 0, label: '"pwsh.exe" -Command "@\'\ntest()\n\'@ | Set-Content tests/fulfillment.test.mjs"' },
      { kind: '命令', status: 'done', exitCode: 0, label: '"pwsh.exe" -Command "node --test tests/legacy.test.mjs tests/fulfillment.test.mjs"', output: fullTapOut, tap: fullTap },
    ],
  }
  // Exact 0.0.75 manual scenario: clean standalone final suite covers all files + cases in same scope -> retired
  assert.equal(checkConflict([step2, step3], 'tree-3', criteria), '')

  // Different scope -> still blocked
  assert.match(checkConflict([step2, { ...step3, checkScope: 'scope-2' }], 'tree-3', criteria), /旧版本/)

  // Missing one old test case name in final suite -> still blocked
  const droppedStep3 = {
    ...step3,
    activities: [
      step3.activities[0],
      {
        kind: '命令', status: 'done', exitCode: 0,
        label: 'node --test tests/legacy.test.mjs tests/fulfillment.test.mjs',
        output: 'TAP version 13\nok 1 - v1 stock\nok 2 - v2 flow\n# tests 2\n# pass 2\n# fail 0\n',
        tap: { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0, cases: ['v1 stock', 'v2 flow'] },
      },
    ],
  }
  assert.match(checkConflict([step2, droppedStep3], 'tree-3', criteria), /旧版本/)

  // Explicit separate-run requirement -> still blocked
  assert.match(checkConflict([step2, step3], 'tree-3', [...criteria, '请分别执行每个测试']), /旧版本/)

  // Environment mutation before trailing test -> still blocked
  const envStep2 = {
    ...step2,
    activities: [{ kind: '命令', status: 'done', exitCode: 0, label: 'pwsh -Command "$env:NODE_ENV=\'x\'; Set-Content a.mjs 1\nnode --test tests/legacy.test.mjs"', output: oldTapOut, tap: oldTap }],
  }
  assert.match(checkConflict([envStep2, step3], 'tree-3', criteria), /缺少当前版本的测试证据|旧版本/)

  // Test BEFORE write in the same command -> stale (tree: null) -> blocked even on same tree
  const writeAfterTest = {
    role: 'work', tree: 'tree-2', checkScope: 'scope-1', cwd: '/app', exitCode: 0,
    activities: [{ kind: '命令', status: 'done', exitCode: 0, label: 'pwsh -Command "node --test tests/legacy.test.mjs; Set-Content src/service.mjs 1"', output: oldTapOut, tap: oldTap }],
  }
  assert.match(checkConflict([writeAfterTest], 'tree-2', []), /缺少当前版本的测试证据/)

  // BENCH followed by PowerShell Set-Content (no native fileChange) -> detected as stale!
  const benchBeforeShellWrite = {
    role: 'work', tree: 'tree-3', checkScope: 'scope-1', exitCode: 0,
    activities: [
      { kind: '命令', status: 'done', label: 'node -e bench', output: 'BENCH 30000 95.10ms\n' },
      { kind: '命令', status: 'done', label: 'pwsh -Command "@\'\ncode\n\'@ | Set-Content src/events.mjs"' },
    ],
  }
  const perf = performanceEvidence([benchBeforeShellWrite], 'tree-3')
  assert.equal(perf.current, null)
  assert.deepEqual(perf.stale, { count: 30000, ms: '95.10' })

  // 0.0.76 compound test + inline assertion (Step 2) retires ONLY when final clean TAP covers all files + cases
  const inlineCombo =
    '"pwsh.exe" -Command "node --test tests/legacy.test.mjs\n@\'\nimport assert from \'node:assert/strict\'\nassert.equal(1, 1)\n\'@ | node --input-type=module"'
  const step2Inline = {
    role: 'work', tree: 'tree-2', checkScope: 'scope-1', cwd: '/app', exitCode: 0,
    activities: [{ kind: '命令', status: 'done', exitCode: 0, label: inlineCombo, output: oldTapOut, tap: oldTap }],
  }
  const step3WithEarlierDot = {
    ...step3,
    activities: [
      { kind: '命令', status: 'done', exitCode: 0, label: 'node --test --test-reporter=dot tests/legacy.test.mjs tests/fulfillment.test.mjs', output: '...\n' },
      ...step3.activities,
    ],
  }
  assert.equal(checkConflict([step2Inline, step3WithEarlierDot], 'tree-3', criteria), '')
  // Filtered Select-String output without TAP case names stays blocked!
  const filteredStep3 = {
    ...step3,
    activities: [
      step3.activities[0],
      { kind: '命令', status: 'done', exitCode: 0, label: 'node --test tests/legacy.test.mjs tests/fulfillment.test.mjs | Select-String "^# pass"', output: '# pass 57\n' },
    ],
  }
  assert.match(checkConflict([step2Inline, filteredStep3], 'tree-3', criteria), /旧版本/)

  // Prompt instructs separating file writes/inline checks/tests and prohibits dot/Select-String TAP filtering
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p0b-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '- 任务 <!-- kind:group uid:g1 goal:1 schema:2 -->\n  - @codex:mini 实现 <!-- kind:task uid:t1 -->\n')
  const engine = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['mini'] } })
  const plan = readPlan(root)
  const steps = engine.prepareSteps(plan, plan.nodes.filter((n) => n.kind === 'task'), false)
  assert.match(steps[0].prompt, /文件写入、内联断言与指定测试分条执行/)
  assert.match(steps[0].prompt, /--test-reporter=dot/)
  assert.match(steps[0].prompt, /Select-String/)
})

test('P1-A & P1-B: 命令内写入遥测、规划计时采样与通用内部槽提示', async (t) => {
  // Shell write detection precision
  assert.equal(isShellWrite('"pwsh.exe" -Command "@\'\na\n\'@ | Set-Content src/a.mjs"'), true)
  assert.equal(isShellWrite('node -e "fs.writeFileSync(\'src/a.mjs\', \'x\')"'), true)
  assert.equal(isShellWrite('node -e "const d=fs.mkdtempSync(os.tmpdir()); fs.writeFileSync(d+\'/a\', \'x\')"'), false)
  assert.equal(isShellWrite('pwsh -Command "Get-Content src/a.mjs"'), false)
  assert.equal(isShellWrite('node --test tests/a.test.mjs'), false)

  // Timing tracks shellWriteCount & shellWriteWallMs without double-counting toolWallMs or editWallMs
  const turn = { time: 1000 }
  recordEvent(turn, 'activity', { id: 'w1', kind: '命令', label: 'pwsh -Command "@\'\nx\n\'@ | Set-Content src/a.mjs"', status: 'running' }, 2000)
  recordEvent(turn, 'activity', { id: 'w1', kind: '命令', label: 'pwsh -Command "@\'\nx\n\'@ | Set-Content src/a.mjs"', status: 'done' }, 2600)
  recordEvent(turn, 'exit', 0, 5000)
  assert.equal(turn.timing.editCount, 0)
  assert.equal(turn.timing.editWallMs, 0)
  assert.equal(turn.timing.shellWriteCount, 1)
  assert.equal(turn.timing.shellWriteWallMs, 600)
  assert.equal(turn.timing.cmdWallMs, 600)
  assert.equal(turn.timing.toolWallMs, 600)
  assert.equal(turn.timing.firstEditMs, 1000)
  assert.equal(turn.timing.lastEditMs, 1600)

  // Planner suggest: cache-first attempt omits --output-schema (recovers trailing "} locally);
  // malformed first attempt automatically falls back to --output-schema file on retry.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p1a-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n')
  const plannerWorker = path.join(root, '.agent-runs', 'planner.cjs')
  const modeFlag = path.join(root, '.agent-runs', 'break-first')
  fs.mkdirSync(path.dirname(plannerWorker))
  fs.writeFileSync(plannerWorker, [
    "const fs=require('node:fs'); fs.readFileSync(0,'utf8')",
    "const idx=process.argv.indexOf('--output-schema')",
    "const hasSchema=idx>=0&&fs.existsSync(process.argv[idx+1])",
    "const plan={label:'升级',readOnly:false,steps:['实现并测试'],hints:[{label:'实现',role:'主力实现',items:['实现'],level:'medium',domain:'backend',token:'@codex:m1',reason:'合适',independent:false,dependsOn:null,area:'',backup:'',backupReason:'',upgrade:'',upgradeReason:''}],review:{token:'',level:'',reason:''},acceptance:'通过测试'}",
    "console.log(JSON.stringify({type:'thread.started',thread_id:'p-1'}))",
    "const broken=fs.existsSync(" + JSON.stringify(modeFlag) + ")&&!hasSchema",
    "const text=broken?'unparseable prose':hasSchema?JSON.stringify(plan):JSON.stringify(plan)+'\"}\'",
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))",
    "console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1200,cached_input_tokens:hasSchema?0:800,output_tokens:120}}))",
  ].join('\n'))
  const engine = new Engine(root, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [plannerWorker], models: ['m1', 'm2'] } })
  engine.scheduler = new Scheduler(engine, () => ({ mode: 'speed', pool: [], planner: '@codex:m2' }), () => {}, () => ({}))
  engine.scheduler.refresh = async () => {}
  engine.scheduler.observe('codex', { windows: [{ window: '5h', remaining: 80, at: Date.now() }] })
  engine.scheduler.resources = () => [{ agent: 'codex', protocol: 'codex', available: true, models: ['m1', 'm2'], windows: [{ window: '5h', remaining: 80, at: Date.now() }] }]
  const out = await workflow(engine, {
    op: 'outline-goal', revision: readPlan(root).revision, title: '跨模块升级并测试', assignment: '@codex', mode: 'speed', smart: true, planner: '@codex:m2',
  })
  assert.deepEqual(out.steps, ['实现并测试'])
  const sample = engine.scheduler.planSamples().at(-1)
  assert.equal(sample.validPlan, true)
  assert.equal(sample.planRecovered, '"}')
  assert.equal(sample.schemaFallback, undefined)
  assert.ok(sample.timing && sample.timing.elapsedMs >= 0)
  assert.equal(sample.timing.firstCall.input, 1200)
  assert.equal(sample.timing.firstCall.read, 800)

  // Now simulate broken first reply -> triggers automatic --output-schema fallback retry
  fs.writeFileSync(modeFlag, '1')
  const out2 = await workflow(engine, {
    op: 'outline-goal', revision: readPlan(root).revision, title: '跨模块升级并测试', assignment: '@codex', mode: 'speed', smart: true, planner: '@codex:m2',
  })
  assert.deepEqual(out2.steps, ['实现并测试'])
  const fallbackSample = engine.scheduler.planSamples().at(-1)
  assert.equal(fallbackSample.validPlan, true)
  assert.equal(fallbackSample.schemaFallback, true)

  // P1-B boundaryFocus: util.types limitation + review UNVERIFIED guard (no counterproductive heavy-probe churn hint)
  const bf = boundaryFocus({ modern: true, goal: 'g', node: { title: '实现核心清洗' } }, { content: 'Node.js 导出函数处理普通记录数组并按字符串排序' })
  assert.match(bf, /util\.types/)
  assert.match(bf, /平台对象与迭代器/)
  assert.doesNotMatch(bf, /重型探测时须控制数万条批量开销/)
  assert.doesNotMatch(bf, /WeakRef|FinalizationRegistry|URLSearchParams|Blob/)

  const bfRev = boundaryFocus({ modern: true, goal: 'g', review: true, node: { title: '复核' } }, { content: 'Node.js 导出函数处理普通记录数组' }, true)
  assert.match(bfRev, /勿在零探测且未发现违约时/)
  const revPrompt = dispatchPrompt(
    { folder: true, steps: [{ goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: 'done' }, { goal: 'g', modern: true, review: true, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }], index: 1, snapshots: [] },
    { goal: 'g', modern: true, review: true, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } },
    [],
    { reviewTree: 'v1', files: ['src/a.mjs'], diff: 'diff --git a/src/a.mjs b/src/a.mjs\n+x\n' },
  )
  assert.match(revPrompt.prompt, /不得仅因未再次重跑同版本已通过测试/)
})

test('0.0.78 P0-1 & P0-2: 规划测试路径保真、权威门禁防扩展名漂移、补验前置探索失败不误杀', (t) => {
  // P0-1 Layer 1: alignTestPaths corrects planner extension drift (.js -> .mjs) against authoritative user request
  const userReq = '升级履约并最后执行 node --test tests/legacy.test.mjs tests/fulfillment.test.mjs'
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p01-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.mkdirSync(path.join(root, 'tests'))
  fs.writeFileSync(path.join(root, 'tests/legacy.test.mjs'), '')
  assert.equal(
    alignTestPaths('自动测试通过命令 node --test tests/legacy.test.js tests/fulfillment.test.js', userReq, root),
    '自动测试通过命令 node --test tests/legacy.test.mjs tests/fulfillment.test.mjs',
  )
  // Does not alter unrelated files or files that genuinely exist on disk
  fs.writeFileSync(path.join(root, 'tests/legacy.test.js'), '')
  assert.equal(
    alignTestPaths('运行 node --test tests/legacy.test.js tests/other.test.js', userReq, root),
    '运行 node --test tests/legacy.test.js tests/other.test.js',
  )

  // P0-1 Layer 2: checkConflict defense-in-depth ignores extension drift in secondary planner criteria once primary passed
  const tapOut = 'TAP version 13\nok 1 - v1\nok 2 - v2\n# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'
  const turn = {
    role: 'work', tree: 'v1', checkScope: 's1', exitCode: 0,
    activities: [{
      kind: '命令', status: 'done', exitCode: 0,
      label: 'node --test tests/legacy.test.mjs tests/fulfillment.test.mjs',
      output: tapOut,
      tap: { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0, cases: ['v1', 'v2'] },
    }],
  }
  assert.equal(
    checkConflict([turn], 'v1', [userReq, '自动测试通过命令 node --test tests/legacy.test.js tests/fulfillment.test.js']),
    '',
  )
  // Genuine missing different file in secondary criteria STILL blocks
  assert.match(
    checkConflict([turn], 'v1', [userReq, '运行 node --test tests/extra.test.mjs']),
    /缺少指定测试文件的验证记录：tests\/extra\.test\.mjs/,
  )
  // Primary request missing file STILL blocks
  assert.match(
    checkConflict([turn], 'v1', ['运行 node --test tests/legacy.test.js']),
    /缺少指定测试文件的验证记录：tests\/legacy\.test\.js/,
  )

  // P0-2: inlineProof & failedCheck allow an earlier exploratory inline failure before final passing CHECK_<id>_OK
  const srcFail = {
    role: 'work', tree: 'v1', checkScope: 's1', exitCode: 0, files: ['src/events.mjs'],
    activities: [{ kind: '命令', status: 'failed', exitCode: 1, label: 'node --input-type=module -e "import assert from \'node:assert/strict\'; assert.equal(1, 2)"', output: 'ERR_ASSERTION' }],
  }
  const id = '737f0494cc0b50a6'
  const proofCmd = {
    kind: '命令', status: 'done', exitCode: 0,
    label: `node --input-type=module -e "import assert from 'node:assert/strict'; import {normalize} from './src/events.mjs'; assert.ok(normalize); console.log('CHECK_${id}_OK')"`,
    output: `CHECK_${id}_OK\n`,
  }
  const earlierExploreFail = {
    kind: '命令', status: 'failed', exitCode: 1,
    label: 'node --input-type=module -e "import assert from \'node:assert/strict\'; assert.equal(1, 3)"',
    output: 'ERR_ASSERTION',
  }
  const baseAdj = {
    role: 'work', tree: 'v1', checkScope: 's1', unchanged: true, exitCode: 0,
    adjustment: { mergedTree: 'v1', inlineIds: [id], waveCheck: true },
    reply: `VERIFIED ${id} — 按 SPEC.md 修正排序预期后内存断言全部通过。`,
    activities: [earlierExploreFail, proofCmd],
  }
  assert.equal(inlineProof(baseAdj, id), true)
  assert.equal(waveCheckPassed(baseAdj, baseAdj.reply), true)
  // Failure AFTER proofCmd MUST still be rejected
  assert.equal(inlineProof({ ...baseAdj, activities: [proofCmd, earlierExploreFail] }, id), false)
  // Permission failure or test-suite failure or shell write failure in turn MUST still be rejected
  assert.equal(inlineProof({ ...baseAdj, activities: [{ ...earlierExploreFail, output: 'EACCES permission denied' }, proofCmd] }, id), false)
  assert.equal(inlineProof({ ...baseAdj, activities: [{ kind: '命令', status: 'failed', exitCode: 1, label: 'node --test tests/legacy.test.mjs' }, proofCmd] }, id), false)
  assert.equal(inlineProof({ ...baseAdj, activities: [{ kind: '命令', status: 'failed', exitCode: 1, label: 'Set-Content src/events.mjs 1' }, proofCmd] }, id), false)

  // failedCheck clears BOTH original step failure AND exploratory failure inside the verified recovery turn
  const realId = failedChecks([srcFail], 'v1')[0].id
  const realProofCmd = {
    ...proofCmd,
    label: proofCmd.label.replaceAll(id, realId),
    output: `CHECK_${realId}_OK\n`,
  }
  const verifiedAdj = {
    ...baseAdj,
    adjustment: { mergedTree: 'v1', inlineIds: [realId], waveCheck: true },
    inlineVerified: [realId],
    reply: `VERIFIED ${realId} — 按 SPEC.md 修正排序预期后内存断言全部通过。`,
    activities: [earlierExploreFail, realProofCmd],
  }
  assert.equal(failedCheck([srcFail], 'v1'), true)
  assert.equal(failedCheck([srcFail, verifiedAdj], 'v1'), false)
  // Without inlineVerified, original failure stays pending
  assert.equal(failedCheck([srcFail, { ...verifiedAdj, inlineVerified: undefined }], 'v1'), true)
})

test('0.0.79: TAP 200 条采集、复核改前失败去重与动态预算、speedLowFirst 与返工自动 low→medium 升档', async (t) => {
  // 1. tapSummary preserves >40 (e.g. 60) case names
  const lines = ['TAP version 13']
  for (let i = 1; i <= 60; i++) lines.push(`ok ${i} - case ${i}`)
  lines.push('# tests 60', '# pass 60', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0')
  const parsed = tapSummary(lines.join('\n'))
  assert.equal(parsed.tests, 60)
  assert.equal(parsed.cases.length, 60)
  assert.equal(parsed.cases[59], 'case 60')

  // 2. Review collapses superseded pre-edit failed test & scales 6+ file budget to 12500
  assert.equal(contextLimit({ review: true, modern: true, routing: { level: 'medium' } }, { files: ['a', 'b', 'c', 'd', 'e', 'f'] }), 12500)
  assert.equal(contextLimit({ review: true, modern: true, routing: { level: 'medium' } }, { files: ['a', 'b', 'c'] }), 10000)
  const failTap = { tests: 2, pass: 1, fail: 1, skipped: 0, todo: 0, cancelled: 0, cases: ['ok1'], failed: ['bad1'] }
  const passTap = { tests: 2, pass: 2, fail: 0, skipped: 0, todo: 0, cancelled: 0, cases: ['ok1', 'bad1'] }
  const workTurn = {
    index: 0, role: 'work', tree: 'v1', files: ['src/a.mjs'],
    activities: [
      { kind: '命令', status: 'failed', label: 'node --test tests/a.test.mjs', output: 'not ok 2 - bad1\n' + 'x'.repeat(800), tap: failTap },
      { kind: '文件变更', status: 'done', label: 'src/a.mjs' },
      { kind: '命令', status: 'done', label: 'node --test tests/a.test.mjs', output: 'TAP version 13\nok 1 - ok1\nok 2 - bad1\n# tests 2\n# pass 2\n# fail 0\n', tap: passTap },
    ],
  }
  const source = { goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: 'done' }
  const revStep = { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const revOut = dispatchPrompt(
    { folder: true, steps: [source, revStep], index: 1, snapshots: [workTurn] },
    revStep,
    [{ source }],
    { reviewTree: 'v1', files: ['src/a.mjs'], diff: 'diff --git a/src/a.mjs b/src/a.mjs\n+x\n' },
  )
  assert.match(revOut.prompt, /"version":"末次修改前".*"该命令随后在当前版本完整通过。"/)
  assert.ok(!revOut.prompt.includes('x'.repeat(200)))

  // 3. speedLowFirst opt-in caps initial speed dev effort to low (default keeps medium)
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-079-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n')
  const planReply = JSON.stringify({
    label: '升级', readOnly: false, steps: ['实现并测试'],
    hints: [{ label: '实现', role: '主力实现', items: ['实现'], level: 'medium', domain: 'backend', token: '@codex:m1~medium', reason: '合适', independent: false, dependsOn: null, area: '', backup: '', backupReason: '', upgrade: '', upgradeReason: '' }],
    review: { token: '@codex:m2~low', level: 'low', reason: '复核' }, acceptance: '通过测试',
  })
  const makeEng = (speedLowFirst) => {
    const e = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['m1', 'm2'] } })
    e.scheduler = new Scheduler(e, () => ({ mode: 'speed', pool: [], planner: '@codex:m2~low', speedLowFirst }), () => {}, () => ({}))
    e.scheduler.refresh = async () => {}
    e.scheduler.observe('codex', { windows: [{ window: '5h', remaining: 80, at: Date.now() }] })
    e.scheduler.resources = () => [{ agent: 'codex', protocol: 'codex', available: true, models: ['m1', 'm2'], efforts: { m1: ['low', 'medium', 'high'], m2: ['low', 'medium'] }, windows: [{ window: '5h', remaining: 80, at: Date.now() }] }]
    return e
  }
  const dDefault = await goal(makeEng(false), readPlan(root), { items: [] }, { op: 'outline-goal', title: '跨模块升级', assignment: '@codex', mode: 'speed', smart: true, planner: '@codex:m2~low' }, async () => planReply)
  const dLow = await goal(makeEng(true), readPlan(root), { items: [] }, { op: 'outline-goal', title: '跨模块升级', assignment: '@codex', mode: 'speed', smart: true, planner: '@codex:m2~low' }, async () => planReply)
  assert.equal(dDefault.hints[0].token, '@codex:m1~medium')
  assert.equal(dDefault.review.token, '@codex:m2~low')
  assert.equal(dLow.hints[0].token, '@codex:m1~low')
  assert.equal(dLow.review.token, '@codex:m2~medium')

  // 4. End-to-end Engine.rework auto-escalates low -> medium on review REWORK while keeping session
  const r2 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-esc-')))
  t.after(() => fs.rmSync(r2, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(r2, 'PLAN.md'), '# Test\n')
  fs.writeFileSync(path.join(r2, 'app.mjs'), 'export const v = 0\n')
  const logFile = path.join(r2, '.agent-runs', 'efforts.log')
  const worker = path.join(r2, '.agent-runs', 'worker.cjs')
  fs.mkdirSync(path.dirname(worker))
  fs.writeFileSync(worker, [
    "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
    "const eff=(process.argv.find(a=>a.startsWith('model_reasoning_effort='))||'').split('=')[1]||''",
    "const emit=item=>console.log(JSON.stringify({type:'item.completed',item}))",
    "if(!prompt.includes('VERDICT:')){",
    "  fs.appendFileSync(" + JSON.stringify(logFile) + ", eff + '\\n')",
    "  console.log(JSON.stringify({type:'thread.started',thread_id:'dev-sess-1'}))",
    "  const next=fs.readFileSync('app.mjs','utf8').includes('0')?'export const v = 1\\n':'export const v = 2\\n'",
    "  fs.writeFileSync('app.mjs',next)",
    "  emit({type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"app.mjs\"],\"remaining\":[]}'})",
    "}else{",
    "  const bad=fs.readFileSync('app.mjs','utf8').includes('1')",
    "  emit({type:'agent_message',text:bad?'ISSUE W1 app.mjs 返回值应为 2\\nVERDICT: REWORK':'已验证\\nVERDICT: PASS'})",
    "}",
  ].join('\n'))
  const e2 = new Engine(r2, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [worker], models: ['m1', 'm2'] } })
  e2.folder = true
  e2.scheduler = new Scheduler(e2, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
  e2.scheduler.refresh = async () => {}
  const g = await workflow(e2, {
    op: 'goal', revision: readPlan(r2).revision, title: '更新 app.mjs 并独立复核', mode: 'speed', smart: true,
    assignment: '@codex', pool: ['codex'], steps: [{ title: '更新 app.mjs', assignment: '@codex:m1~low', dynamic: true, hint: { token: '@codex:m1~low', level: 'medium', reason: '速度优先' } }],
    review: { token: '@codex:m2~low', reason: '复核', level: 'low' }, acceptance: ['v 等于 2'],
  })
  const run = e2.start(null, g.revision, { auto: true, selection: [g.line] })
  const end = Date.now() + 20000
  while (['starting', 'running'].includes(run.status) && Date.now() < end) await delay(50)
  assert.equal(run.status, 'review_ready', run.error || run.status)
  assert.equal(run.retries, 1)
  const seenEfforts = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map((s) => s.replace(/^"|"$/g, ''))
  assert.deepEqual(seenEfforts, ['low', 'medium'])
})

test('0.0.80: 非严格过程审计局限（含清单通过行提及原子失败/0项失败）转为 NOTE，严格审计/真缺陷/非过程未验证保持阻塞', () => {
  const med3Reply = [
    '[w1] W1 · 规范与修改范围 · 仅修改授权文件。通过',
    '[w1] W2 · v2 功能与兼容 · 测试含部分发货、原子失败、过期边界、HTTP/CLI 失败路径。通过',
    '[w1] W3 · 指定测试 · 末次修改后执行指定套件，11 项通过、0 项失败。通过',
    '[w1] W4 · 项目范围、不联网、不安装、不提交 · 提供的过程审计记录对这些事项仅为部分覆盖，不能据此确认完整执行过程；未发现文件或测试方面的冲突缺陷。未验证',
    'VERDICT: UNVERIFIED',
  ].join('\n')
  const baseRun = {
    snapshots: [],
    localEvidence: { tier: 'local', issues: [] },
    processAudit: { strict: false, suspect: [], coverage: 'partial' },
  }
  const step = { modern: true, goal: 'g', review: true, originalRequest: '实现升级，不联网、不安装、不提交', last: med3Reply }
  assert.equal(verdict(baseRun, step).state, 'NOTE')

  // All real-risk / strict / non-audit gap variants MUST stay UNVERIFIED
  assert.equal(verdict({ ...baseRun, processAudit: { ...baseRun.processAudit, strict: true } }, step).state, 'UNVERIFIED')
  assert.equal(verdict({ ...baseRun, processAudit: { ...baseRun.processAudit, suspect: ['curl https://x'] } }, step).state, 'UNVERIFIED')
  assert.equal(verdict({ ...baseRun, localEvidence: { tier: 'critical', issues: [] } }, step).state, 'UNVERIFIED')
  assert.equal(verdict(baseRun, { ...step, last: med3Reply.replace('0 项失败', '1 项失败') }).state, 'UNVERIFIED')
  assert.equal(verdict(baseRun, { ...step, last: med3Reply.replace('W2 · v2 功能与兼容 · 测试含部分发货、原子失败、过期边界、HTTP/CLI 失败路径。通过', 'W2 · v2 功能与兼容 · 边界路径未核实。未验证') }).state, 'UNVERIFIED')
  assert.equal(verdict(baseRun, { ...step, originalRequest: '实现升级，必须逐轮验收留证' }).state, 'UNVERIFIED')

  // Review prompt instructs writing PASS when only non-strict process audit is partial
  const revPrompt = dispatchPrompt(
    { folder: true, steps: [{ goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: 'done' }, { goal: 'g', modern: true, review: true, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }], index: 1, snapshots: [] },
    { goal: 'g', modern: true, review: true, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } },
    [],
    { reviewTree: 'v1', files: ['src/a.mjs'], diff: 'diff --git a/src/a.mjs b/src/a.mjs\n+x\n' },
  )
  assert.match(revPrompt.prompt, /勿因过程审计 partial 判 UNVERIFIED/)
})

test('0.0.81: 低强度开发自动提档复核至 medium、speedLowFirst 尊重高难/高危、复核长内联命令无损压缩与轻量批处理提示', async (t) => {
  // 1. speedLowFirst respects level=high and critical/risk while still enabling low on non-critical medium
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-081-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n')
  const makeEng = (speedLowFirst) => {
    const e = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['m1', 'm2'] } })
    e.scheduler = new Scheduler(e, () => ({ mode: 'speed', pool: [], planner: '@codex:m2~low', speedLowFirst }), () => {}, () => ({}))
    e.scheduler.refresh = async () => {}
    e.scheduler.observe('codex', { windows: [{ window: '5h', remaining: 80, at: Date.now() }] })
    e.scheduler.resources = () => [{ agent: 'codex', protocol: 'codex', available: true, models: ['m1', 'm2'], efforts: { m1: ['low', 'medium', 'high'], m2: ['low', 'medium'] }, windows: [{ window: '5h', remaining: 80, at: Date.now() }] }]
    return e
  }
  const highPlan = JSON.stringify({
    label: '升级', readOnly: false, steps: ['实现并测试'],
    hints: [{ label: '实现', role: '主力实现', items: ['实现'], level: 'high', domain: 'backend', token: '@codex:m1~medium', reason: '合适', independent: false, dependsOn: null, area: '', backup: '', backupReason: '', upgrade: '', upgradeReason: '' }],
    review: { token: '@codex:m2~low', level: 'low', reason: '复核' }, acceptance: '通过测试',
  })
  const dHigh = await goal(makeEng(true), readPlan(root), { items: [] }, { op: 'outline-goal', title: '跨模块升级', assignment: '@codex', mode: 'speed', smart: true, planner: '@codex:m2~low' }, async () => highPlan)
  assert.equal(dHigh.hints[0].token, '@codex:m1~medium')
  assert.equal(dHigh.review.token, '@codex:m2~low')

  const riskPlan = JSON.stringify({
    label: '鉴权', readOnly: false, steps: ['调整鉴权校验并测试'],
    hints: [{ label: '鉴权', role: '主力实现', items: ['实现'], level: 'medium', domain: 'backend', token: '@codex:m1~medium', reason: '合适', independent: false, dependsOn: null, area: '', backup: '', backupReason: '', upgrade: '', upgradeReason: '' }],
    review: { token: '@codex:m2~low', level: 'low', reason: '复核' }, acceptance: '通过测试',
  })
  const dRisk = await goal(makeEng(true), readPlan(root), { items: [] }, { op: 'outline-goal', title: '安全鉴权升级', assignment: '@codex', mode: 'speed', smart: true, planner: '@codex:m2~low' }, async () => riskPlan)
  assert.equal(dRisk.hints[0].token, '@codex:m1~medium')
  assert.equal(dRisk.review.token, '@codex:m2~low')

  // 2. Runtime safety net: low dev auto-promotes non-manual review low -> medium; medium dev keeps review low
  const runCase = async (devEffort, manualReview) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-081-run-')))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
    fs.writeFileSync(path.join(dir, 'PLAN.md'), '# Test\n')
    fs.writeFileSync(path.join(dir, 'app.mjs'), 'export const v = 0\n')
    const logFile = path.join(dir, '.agent-runs', 'roles.log')
    const worker = path.join(dir, '.agent-runs', 'worker.cjs')
    fs.mkdirSync(path.dirname(worker))
    fs.writeFileSync(worker, [
      "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
      "const eff=(process.argv.find(a=>a.startsWith('model_reasoning_effort='))||'').split('=')[1]||''",
      "const emit=item=>console.log(JSON.stringify({type:'item.completed',item}))",
      "if(!prompt.includes('VERDICT:')){",
      "  fs.appendFileSync(" + JSON.stringify(logFile) + ", 'dev:' + eff + '\\n')",
      "  fs.writeFileSync('app.mjs','export const v = 1\\n')",
      "  emit({type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"app.mjs\"],\"remaining\":[]}'})",
      "}else{",
      "  fs.appendFileSync(" + JSON.stringify(logFile) + ", 'rev:' + eff + '\\n')",
      "  emit({type:'agent_message',text:'已验证\\nVERDICT: PASS'})",
      "}",
    ].join('\n'))
    const e = new Engine(dir, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [worker], models: ['m1', 'm2'] } })
    e.folder = true
    e.scheduler = new Scheduler(e, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
    e.scheduler.refresh = async () => {}
    const req = {
      op: 'goal', revision: readPlan(dir).revision, title: '更新 app.mjs 并独立复核', mode: 'speed', smart: true,
      assignment: '@codex', pool: ['codex'],
      steps: [{ title: '更新 app.mjs', assignment: '@codex:m1~' + devEffort, dynamic: true, hint: { token: '@codex:m1~' + devEffort, level: 'medium', reason: '测试' } }],
      acceptance: ['v 等于 1'],
      ...(manualReview
        ? { reviewer: '@codex:m2~low', reviewChosen: true, review: { token: '@codex:m2~low', reason: '人工指定', level: 'low' } }
        : { review: { token: '@codex:m2~low', reason: '自动复核', level: 'low' } }),
    }
    const g = await workflow(e, req)
    const run = e.start(null, g.revision, { auto: true, selection: [g.line] })
    const end = Date.now() + 20000
    while (['starting', 'running'].includes(run.status) && Date.now() < end) await delay(40)
    assert.equal(run.status, 'review_ready', run.error || run.status)
    return fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map(s => s.replaceAll('"', ''))
  }
  assert.deepEqual(await runCase('low', false), ['dev:low', 'rev:medium'])
  assert.deepEqual(await runCase('medium', false), ['dev:medium', 'rev:low'])
  assert.deepEqual(await runCase('low', true), ['dev:low', 'rev:low'])

  // 3. Zero-loss review compression: obsolete pre-edit inline fail & duplicate done BENCH script compacted in non-strict mode,
  //    while current-tree failure, full test commands, and strict mode stay intact
  const longProbe = "@'\n" + 'const x = 1; '.repeat(70) + "\n'@ | node --input-type=module"
  const longBench = "@'\n" + 'const b = 2; '.repeat(70) + "\n'@ | node --input-type=module"
  const suiteTap = { tests: 2, pass: 2, fail: 0, skipped: 0, todo: 0, cancelled: 0, cases: ['c1', 'c2'] }
  const turn = {
    index: 0, role: 'work', tree: 'v1', files: ['src/events.mjs'],
    activities: [
      { kind: '命令', status: 'failed', label: longProbe, output: 'SyntaxError: bad probe\n' + 'at frame\n'.repeat(80) },
      { kind: '文件变更', status: 'done', label: 'src/events.mjs' },
      { kind: '命令', status: 'done', label: longBench, output: 'BENCH 30000 289.91ms\n' },
      { kind: '命令', status: 'done', label: 'node --test tests/a.test.mjs', output: 'TAP version 13\nok 1 - c1\nok 2 - c2\n# tests 2\n# pass 2\n# fail 0\n', tap: suiteTap },
    ],
  }
  const srcStep = { goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: 'done' }
  const revStep = { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const reviewObj = { reviewTree: 'v1', files: ['src/events.mjs'], diff: 'diff --git a/src/events.mjs b/src/events.mjs\n+export const x=1\n' }

  const nonStrict = dispatchPrompt({ folder: true, processAudit: { names: ['联网'], suspect: [], strict: false }, steps: [srcStep, revStep], index: 1, snapshots: [turn] }, revStep, [{ source: srcStep }], reviewObj)
  assert.match(nonStrict.prompt, /当前版本性能实测（末次修改后）：BENCH 30000 289\.91ms/)
  assert.ok(!nonStrict.prompt.includes('const b = 2; '.repeat(30)))
  assert.ok(!nonStrict.prompt.includes('const x = 1; '.repeat(30)))
  assert.match(nonStrict.prompt, /SyntaxError: bad probe/)
  assert.match(nonStrict.prompt, /自产测试全绿不证明无契约缺陷/)
  assert.match(nonStrict.prompt, /node --test tests\/a\.test\.mjs/)

  // Strict mode preserves full raw command and longer output
  const strict = dispatchPrompt({ folder: true, processAudit: { names: ['联网'], suspect: [], strict: true }, steps: [srcStep, revStep], index: 1, snapshots: [turn] }, revStep, [{ source: srcStep }], reviewObj)
  assert.ok(strict.prompt.includes('const b = 2; '.repeat(30)))
  assert.ok(strict.prompt.includes('const x = 1; '.repeat(30)))

  // Current-tree post-edit failure is NOT truncated to 180 chars
  const currFailTurn = {
    index: 0, role: 'work', tree: 'v1', files: ['src/events.mjs'],
    activities: [
      { kind: '文件变更', status: 'done', label: 'src/events.mjs' },
      { kind: '命令', status: 'failed', label: 'node -e "assert()"', output: 'ASSERT_HEAD\n' + 'detail-line-'.repeat(40) + 'TAIL_MARKER' },
    ],
  }
  const currFail = dispatchPrompt({ folder: true, steps: [srcStep, revStep], index: 1, snapshots: [currFailTurn] }, revStep, [{ source: srcStep }], reviewObj)
  assert.ok(currFail.prompt.includes('TAIL_MARKER'))

  // 4. Lightweight batching principle & review defect-catching in boundaryFocus (no API/class leaks)
  const bfDev = boundaryFocus({ modern: true, goal: 'g', node: { title: '实现核心清洗' } }, { content: 'Node.js 导出函数处理普通记录数组' })
  assert.match(bfDev, /一次批量合并/)
  assert.doesNotMatch(bfDev, /node:inspector|structuredClone|WeakRef|FinalizationRegistry/)
  const bfRev = boundaryFocus({ modern: true, goal: 'g', review: true, node: { title: '复核' } }, { content: 'Node.js 导出函数处理普通记录数组' }, true)
  assert.match(bfRev, /纯原型\/表层校验.*ISSUE 判 REWORK/)
  assert.match(bfRev, /勿在零探测且未发现违约时/)
})

test('0.0.82: HANDOFF risks 不触发自锁且可隐藏、返工移除漏洞分支提示、confirmed 缺 reason 兜底与 6+ 大差异复核预算校准', async (t) => {
  // 1. HANDOFF risks: parsed by structuredReply, hidden by visibleReply, does not block readiness, preserved separately by captureHandoff
  const handoffWithRisks = '已完成全部明确契约与指定测试。\n\nHANDOFF ' + JSON.stringify({
    status: 'complete',
    readyForReview: true,
    contracts: ['normalize(events, asOf)'],
    decisions: ['分批读取对象元信息'],
    outputs: ['src/events.mjs'],
    remaining: [],
    risks: ['运行时自定义标签与原生类名冲突属于固有判定局限'],
    completed: ['W1', 'W2'],
  })
  const parsed = structuredReply(handoffWithRisks)
  assert.deepEqual(parsed.risks, ['运行时自定义标签与原生类名冲突属于固有判定局限'])
  assert.equal(visibleReply(handoffWithRisks), '已完成全部明确契约与指定测试。')
  assert.equal(readiness(handoffWithRisks), undefined)
  const cap = captureHandoff({ node: { meta: { uid: 'w1' } }, last: handoffWithRisks }, { tree: 'v1', files: ['src/events.mjs'], activities: [] })
  assert.deepEqual(cap.risks, ['运行时自定义标签与原生类名冲突属于固有判定局限'])
  assert.deepEqual(cap.remaining, [])

  // Genuine incomplete + required:true STILL blocks readiness
  const genuineIncomplete = 'HANDOFF ' + JSON.stringify({
    status: 'incomplete',
    readyForReview: false,
    remaining: [{ id: 'W2', required: true, action: '修复失败断言' }],
  })
  assert.deepEqual(readiness(genuineIncomplete)?.tasks, ['修复失败断言'])

  // Dev prompt and repairPrompt clearly separate runtime limitations (risks) from incomplete self-blocking
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-082-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), [
    '- 跨模块升级 <!-- kind:group uid:g1 goal:1 schema:2 -->',
    '  - @codex:m1 实现核心并测试 <!-- kind:task uid:t1 -->',
  ].join('\n'))
  const e = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['m1', 'm2'] } })
  const plan = readPlan(root)
  const steps = e.prepareSteps(plan, plan.nodes.filter((n) => n.kind === 'task'), false)
  assert.match(steps[0].prompt, /"risks":\[\]/)
  assert.match(steps[0].prompt, /status=complete.*risks.*勿自锁为 incomplete/)
  const rep = repairPrompt({ steps, snapshots: [{ index: 0, tree: 'v1', files: ['src/events.mjs'] }] }, steps[0], ['ISSUE W2 src/events.mjs 移除宽松放行分支'])
  assert.match(rep, /优先直接移除或收紧为安全判定/)
  assert.match(rep, /写入 risks 并按 complete 交付复核/)

  // 2. confirmed() in lib/goals.mjs handles omitted review.reason / hint.reason without throwing title error (0.0.81 smart-low-1 bug)
  const r2 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-082-goal-')))
  t.after(() => fs.rmSync(r2, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(r2, 'PLAN.md'), '# Test\n')
  const e2 = new Engine(r2, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['m1', 'm2'] } })
  e2.scheduler = new Scheduler(e2, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
  e2.scheduler.refresh = async () => {}
  e2.scheduler.observe('codex', { windows: [{ window: '5h', remaining: 80, at: Date.now() }] })
  e2.scheduler.resources = () => [{ agent: 'codex', protocol: 'codex', available: true, models: ['m1', 'm2'], windows: [{ window: '5h', remaining: 80, at: Date.now() }] }]
  const created = await workflow(e2, {
    op: 'goal', revision: readPlan(r2).revision, title: '升级模块并独立复核', mode: 'speed', smart: true,
    assignment: '@codex', pool: ['codex'],
    steps: [{ title: '完成实现', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'medium' } }],
    review: { token: '@codex:m2', level: 'low' },
    acceptance: ['指定测试通过'],
  })
  assert.ok(created.line >= 0)
  const nodes = readPlan(r2).nodes
  const revNode = nodes.find((n) => n.meta.role === 'review')
  const devNode = nodes.find((n) => n.kind === 'task' && n.meta.role !== 'review')
  assert.ok(revNode)
  assert.equal(decodeURIComponent(revNode.meta.why || ''), '按规则独立复核')
  assert.equal(decodeURIComponent(devNode.meta.why || ''), '按规划自动分配')

  // 3. Calibrated review dynamic budget for 6+ file large full diffs (>=7500 diff tokens)
  const sixFiles = ['a', 'b', 'c', 'd', 'e', 'f']
  assert.equal(contextLimit({ review: true, modern: true, routing: { level: 'medium' } }, { files: sixFiles }), 12500)
  assert.equal(contextLimit({ review: true, modern: true, routing: { level: 'medium' } }, { files: sixFiles, diff: '+x\n'.repeat(100) }), 12500)
  assert.equal(contextLimit({ review: true, modern: true, routing: { level: 'medium' } }, { files: sixFiles, diff: '+export const line = 1234567890\n'.repeat(800) }), 13700)
  assert.equal(contextLimit({ review: true, modern: true, routing: { level: 'high' } }, { files: sixFiles, diff: '+export const line = 1234567890\n'.repeat(800) }), 14000)
  assert.equal(contextLimit({ review: true, modern: true, routing: { level: 'medium' } }, { files: ['a', 'b', 'c'], diff: '+export const line = 1234567890\n'.repeat(800) }), 10000)
})

test('0.0.83: Codex 断流重试残片不再覆盖完整回复，返工内联闭环与复核免冗余重跑提示生效', (t) => {
  // 1. Exact 0.0.82 smart-med-1 Turn #6 regression: aborted pre-retry delta must NOT overwrite completed PASS on turn/completed
  const runStream = (steps) => {
    const messages = []
    const rpc = codexStream({
      send() {},
      event(type, value) { if (type === 'message') messages.push(value) },
      close() {},
      prompt: 'review',
      review: true,
    })
    rpc.receive({ id: 1, result: {} })
    rpc.receive({ id: 2, result: { thread: { id: 't1' } } })
    rpc.receive({ id: 3, result: { turn: { id: 'u1' } } })
    const emit = (method, p) => rpc.receive({ method, params: { threadId: 't1', turnId: 'u1', ...p } })
    steps(emit)
    emit('turn/completed', { turn: { id: 'u1', status: 'completed' } })
    return messages
  }

  // Case A: aborted delta (msg_old) -> retried item/completed (msg_new, no delta) -> turn/completed
  assert.deepEqual(runStream((emit) => {
    emit('item/agentMessage/delta', { itemId: 'msg_old', delta: 'W1 通过\nW2 截断残片' })
    emit('item/completed', { item: { id: 'msg_new', type: 'agentMessage', text: 'W1-W4 全部通过\nVERDICT: PASS' } })
  }), ['W1-W4 全部通过\nVERDICT: PASS'])

  // Case B: aborted delta (msg_old) -> item/started + delta + completed (msg_new) -> turn/completed
  assert.deepEqual(runStream((emit) => {
    emit('item/agentMessage/delta', { itemId: 'msg_old', delta: '截断残片' })
    emit('item/started', { item: { id: 'msg_new', type: 'agentMessage' } })
    emit('item/agentMessage/delta', { itemId: 'msg_new', delta: '完整结论\nVERDICT: PASS' })
    emit('item/completed', { item: { id: 'msg_new', type: 'agentMessage', text: '完整结论\nVERDICT: PASS' } })
  }), ['完整结论\nVERDICT: PASS'])

  // Case C: legacy delta-only server (no item/completed) still flushes live message once
  assert.deepEqual(runStream((emit) => {
    emit('item/agentMessage/delta', { itemId: 'm1', delta: '第一段' })
    emit('item/agentMessage/delta', { itemId: 'm1', delta: '第二段' })
  }), ['第一段第二段'])

  // Case D: delta-only stream retry flushes only the new attempt, never the abandoned first attempt
  assert.deepEqual(runStream((emit) => {
    emit('item/agentMessage/delta', { itemId: 'm1', delta: '断流半句' })
    emit('item/agentMessage/delta', { itemId: 'm2', delta: '重试完整\nVERDICT: PASS' })
  }), ['重试完整\nVERDICT: PASS'])

  // 2. P0-2 & P1-1 prompt checks
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-083-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), [
    '- 跨模块升级 <!-- kind:group uid:g1 goal:1 schema:2 -->',
    '  - @codex:m1 实现核心并测试 <!-- kind:task uid:t1 -->',
    '  - @codex:m2 复核 <!-- kind:task uid:r1 role:review -->',
  ].join('\n'))
  const e = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['m1', 'm2'] } })
  const plan = readPlan(root)
  const steps = e.prepareSteps(plan, plan.nodes.filter((n) => n.kind === 'task'), false)
  assert.match(steps[0].prompt, /相关修改尽量合并落盘/)
  const rep = repairPrompt({ steps, snapshots: [{ index: 0, tree: 'v1', files: ['src/events.mjs'] }] }, steps[0], ['ISSUE W1 src/events.mjs 缺陷'])
  assert.match(rep, /复现缺陷优先直接写入正式测试文件运行/)
  assert.match(rep, /修复后须原样复跑确认通过以关闭失败记录/)

  const revStep = { goal: 'g1', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const builtRev = dispatchPrompt(
    { folder: true, steps: [steps[0], revStep], index: 1, snapshots: [] },
    revStep,
    [],
    { reviewTree: 'v1', files: ['src/a.mjs'], diff: 'diff --git a/src/a.mjs b/src/a.mjs\n+x\n' },
  )
  assert.match(builtRev.prompt, /未发现可疑缺陷无需重跑该套件/)
})

test('0.0.84: 改前失败的定向过滤测试经修复后被同范围完整 TAP 退役，无编辑/改后失败/漏名仍阻塞，全量差异复核防批量重读', () => {
  const failedName = 'normalize rejects proxy records, proxy prototypes and proxy item arrays without invoking traps'
  const filterCmd = "node --test --test-name-pattern='normalize rejects proxy records' tests/fulfillment.test.mjs"
  const fullCmd = 'node --test tests/legacy.test.mjs tests/fulfillment.test.mjs'
  const failedFilterAct = {
    kind: '命令', status: 'failed', exitCode: 1, label: filterCmd,
    output: `TAP version 13\nnot ok 1 - ${failedName}\n# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n`,
    tap: { tests: 1, pass: 0, fail: 1, skipped: 0, todo: 0, cancelled: 0, cases: [], failed: [failedName] },
  }
  const fullPassAct = {
    kind: '命令', status: 'done', exitCode: 0, label: fullCmd,
    output: `TAP version 13\nok 1 - v1 stock\nok 2 - ${failedName}\n# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n`,
    tap: { tests: 2, pass: 2, fail: 0, skipped: 0, todo: 0, cancelled: 0, cases: ['v1 stock', failedName], failed: [] },
  }
  const editTest = { kind: '文件变更', status: 'done', label: 'tests/fulfillment.test.mjs' }
  const editSrc = { kind: '文件变更', status: 'done', label: 'src/events.mjs' }
  const makeTurn = (...activities) => ({
    role: 'work', tree: 'v2', checkScope: 's1', cwd: '/app', exitCode: 0, activities,
  })

  // Exact 0.0.83 smart-low-3 TDD rework sequence: edit test -> failed filtered run -> edit src -> full TAP pass -> retired!
  const tddTurn = makeTurn(editTest, failedFilterAct, editSrc, fullPassAct)
  assert.deepEqual(failedChecks([tddTurn], 'v2', [fullCmd]), [])
  assert.equal(checkConflict([tddTurn], 'v2', [fullCmd]), '')

  // Safety negative checks: MUST STILL BLOCK!
  // 1. No edit after failed filtered run (i >= lastEdit)
  assert.equal(failedChecks([makeTurn(editTest, failedFilterAct, fullPassAct)], 'v2', [fullCmd]).length, 1)
  assert.equal(failedChecks([makeTurn(failedFilterAct, fullPassAct)], 'v2', [fullCmd]).length, 1)
  // 2. Post-edit failed filtered run (after final pass)
  assert.equal(failedChecks([makeTurn(editSrc, fullPassAct, failedFilterAct)], 'v2', [fullCmd]).length, 1)
  // 3. Final full suite missing the previously failed case name
  const missingCaseFull = { ...fullPassAct, tap: { ...fullPassAct.tap, cases: ['v1 stock', 'other case'] } }
  assert.equal(failedChecks([makeTurn(editTest, failedFilterAct, editSrc, missingCaseFull)], 'v2', [fullCmd]).length, 1)
  // 4. Scope mismatch (different cwd)
  assert.equal(failedChecks([makeTurn(editTest, failedFilterAct, editSrc, { ...fullPassAct, cwd: '/other' })], 'v2', [fullCmd]).length, 1)
  // 5. Abnormal exit code (exitCode=2) or skipped test
  assert.equal(failedChecks([makeTurn(editTest, { ...failedFilterAct, exitCode: 2 }, editSrc, fullPassAct)], 'v2', [fullCmd]).length, 1)
  assert.equal(failedChecks([makeTurn(editTest, failedFilterAct, editSrc, { ...fullPassAct, tap: { ...fullPassAct.tap, skipped: 1 } })], 'v2', [fullCmd]).length, 1)
  // 6. Explicit separate-run requirement
  assert.equal(failedChecks([tddTurn], 'v2', [fullCmd, '请分别执行每个测试']).length, 1)

  // P1: Full-diff review prompt includes anti-reread guidance while keeping '\n变更：\n' intact
  const srcStep = { goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: 'done' }
  const revStep = { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const fullRev = dispatchPrompt(
    { folder: true, steps: [srcStep, revStep], index: 1, snapshots: [tddTurn] },
    revStep,
    [{ source: srcStep }],
    { reviewTree: 'v2', files: ['src/events.mjs'], diff: 'diff --git a/src/events.mjs b/src/events.mjs\n+export const x=1\n' },
  )
  assert.match(fullRev.prompt, /勿批量重读已在差异中的文件/)
  assert.ok(fullRev.prompt.includes('\n变更：\n'))
  assert.match(fullRev.prompt, /该次用例均已由本轮最终完整套件重新通过。/)
})

test('0.0.85: 空格型 --test-name-pattern 改前失败退役、复核拦截静态黑名单与防内置模块误判 UNVERIFIED、repair 增量防批量重读', (t) => {
  const failedName = 'normalize rejects non-records even after their prototypes are replaced'
  const fullCmd = 'node --test tests/legacy.test.mjs tests/fulfillment.test.mjs'
  const editTest = { kind: '文件变更', status: 'done', label: 'tests/fulfillment.test.mjs' }
  const editSrc = { kind: '文件变更', status: 'done', label: 'src/events.mjs' }
  const mkFail = (label) => ({
    kind: '命令', status: 'failed', exitCode: 1, label,
    output: `TAP version 13\nnot ok 1 - ${failedName}\n# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n`,
    tap: { tests: 1, pass: 0, fail: 1, skipped: 0, todo: 0, cancelled: 0, cases: [], failed: [failedName] },
  })
  const fullPass = {
    kind: '命令', status: 'done', exitCode: 0, label: fullCmd,
    output: `TAP version 13\nok 1 - v1 stock\nok 2 - ${failedName}\n# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n`,
    tap: { tests: 2, pass: 2, fail: 0, skipped: 0, todo: 0, cancelled: 0, cases: ['v1 stock', failedName], failed: [] },
  }
  const mkTurn = (...activities) => ({
    role: 'work', tree: 'v2', checkScope: 's1', cwd: '/app', exitCode: 0, activities,
  })

  // Both space-separated forms (pattern before file, and file before pattern) retire when pre-edit & covered by post-edit full TAP
  const spaceCmd = 'node --test --test-name-pattern "normalize rejects non-records" tests/fulfillment.test.mjs'
  const trailingPatternCmd = 'node --test tests/fulfillment.test.mjs --test-name-pattern "normalize rejects non-records"'
  assert.deepEqual(failedChecks([mkTurn(editTest, mkFail(spaceCmd), editSrc, fullPass)], 'v2', [fullCmd]), [])
  assert.equal(checkConflict([mkTurn(editTest, mkFail(spaceCmd), editSrc, fullPass)], 'v2', [fullCmd]), '')
  assert.deepEqual(failedChecks([mkTurn(editTest, mkFail(trailingPatternCmd), editSrc, fullPass)], 'v2', [fullCmd]), [])

  // Safety checks MUST still block: no subsequent edit, shell chaining, or missing case name
  assert.equal(failedChecks([mkTurn(editTest, mkFail(spaceCmd), fullPass)], 'v2', [fullCmd]).length, 1)
  assert.equal(failedChecks([mkTurn(editTest, mkFail(spaceCmd + '; echo ok'), editSrc, fullPass)], 'v2', [fullCmd]).length, 1)
  const dropped = { ...fullPass, tap: { ...fullPass.tap, cases: ['v1 stock', 'other'] } }
  assert.equal(failedChecks([mkTurn(editTest, mkFail(spaceCmd), editSrc, dropped)], 'v2', [fullCmd]).length, 1)

  // P0-1: review boundaryFocus explicitly flags static util.types blacklist & direct property reads
  const bfRev = boundaryFocus({ modern: true, goal: 'g', review: true, node: { title: '复核' } }, { content: 'Node.js 导出函数处理普通记录数组' }, true)
  assert.match(bfRev, /仅靠 util\.types 枚举/)
  assert.match(bfRev, /直接读属性未防未知 getter/)
  assert.match(bfRev, /ISSUE 判 REWORK/)
  assert.doesNotMatch(bfRev, /WeakRef|FinalizationRegistry|URLSearchParams|Blob/)

  // P1-1 & P1-2: repair mode gets incremental anti-reread guidance (without bulk-reading unchanged files), and built-in target-runtime rule prevents speculative UNVERIFIED
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-085-rep-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const workDir = path.join(root, 'work')
  fs.mkdirSync(workDir)
  fs.mkdirSync(path.join(root, 'objects'))
  const file = path.join(workDir, 'events.mjs')
  const pad = '// keep\n'.repeat(300)
  fs.writeFileSync(file, pad + 'export const v = 1\n')
  const runObj = { folder: true, cwd: workDir, record: path.join(root, 'run.json'), auto: true, retries: 1 }
  const before = workspaceTree(runObj)
  fs.writeFileSync(file, pad + 'export const v = 2\n')
  const after = workspaceTree(runObj)
  const srcStep = { goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: 'done' }
  const revStep = { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const work1 = { index: 0, role: 'work', tree: before, files: ['events.mjs'], outcome: 'rework', exitCode: 0 }
  const prevRework = { index: 1, role: 'review', tree: before, reviewTree: before, outcome: 'rejected', exitCode: 0, verdict: { state: 'REWORK', fixes: ['ISSUE W1 events.mjs 修复普通记录校验'] } }
  const work2 = { index: 0, role: 'work', tree: after, files: ['events.mjs'], outcome: 'ok', exitCode: 0, activities: [editSrc, fullPass] }
  const repairRev = dispatchPrompt(
    { ...runObj, steps: [srcStep, revStep], index: 1, snapshots: [work1, prevRework, work2] },
    revStep,
    [{ source: srcStep }],
    { reviewTree: after, files: ['events.mjs'], diff: pad + '+export const v = 2\n' },
  )
  assert.equal(repairRev.metrics.reviewMode, 'repair')
  assert.match(repairRev.prompt, /上次复核已通过且本轮未改动的文件无需整批重读/)
  assert.doesNotMatch(repairRev.prompt, /下方已附全部改动文件的完整差异/)
  assert.match(repairRev.prompt, /主观质疑已通过当前目标运行时测试的授权内置模块跨环境可用性判 UNVERIFIED/)
})

test('0.0.86 P0-1/P0-2/P2: 单步不误判为仅集成、单步短标题生效一次设计提示、PowerShell 提示解耦、单步 speed 不挂 MCP', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-086-p0-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'Node.js 导出函数处理普通记录数组并按字符串排序，禁止修改输入。\n')
  fs.writeFileSync(path.join(root, 'PLAN.md'), [
    '- 升级履约 <!-- kind:group uid:g1 goal:1 schema:2 original:' +
      encodeURIComponent('先读 SPEC.md，实现跨模块订单履约，接通 HTTP 与 CLI，补足自动测试，最后执行 node --test tests/a.test.mjs') +
      ' -->',
    '  - @codex:m1 实现 v2 履约、接入与测试 <!-- kind:task uid:t1 -->',
    '  - @codex:m2 复核 <!-- kind:task uid:r1 role:review -->',
  ].join('\n'))

  const e = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['m1', 'm2'] } })
  const plan = readPlan(root)
  const steps = e.prepareSteps(plan, plan.nodes.filter((n) => n.kind === 'task'), false)

  // P0-2: sole-work step with short title (no literal '补足测试' in title) gets single-step test/design prompt & boundaryChecks
  assert.match(steps[0].prompt, /一次设计实现与测试边界并集中修改/)
  assert.match(steps[0].prompt, /表驱动和共享夹具/)
  assert.match(steps[0].prompt, /测试建议：/)

  // P0-1: sole-work step titled with '接入' is NOT misclassified as integration-only -> keeps plain-record & comparator-sort guidance
  steps[0].prompt = '项目结构骨架（后台缓存参考）：src/\n' + steps[0].prompt
  const built = dispatchPrompt({ cwd: root, folder: true, steps, index: 0, snapshots: [] }, steps[0], [])
  assert.match(built.prompt, /普通记录须区分数组/)
  assert.match(built.prompt, /按目标比较器构造真正逆序/)
  // P2: Windows PowerShell hint injected even when guidance skeleton suppressed repoMap
  if (process.platform === 'win32') assert.match(built.prompt, /Windows PowerShell/)

  // Multi-step integration step AFTER an earlier work step STILL omits duplicate cleaning strategy
  const coreStep = { modern: true, goal: 'g2', node: { title: '实现核心清洗', meta: { uid: 'c1' } }, prompt: '核心' }
  const intStep = {
    modern: true, goal: 'g2', originalRequest: '先读 SPEC.md，实现 Node.js 导出函数处理普通记录数组并按字符串排序',
    node: { title: '接入 HTTP 和 CLI', meta: { uid: 'c2' } }, prompt: '接入',
  }
  const intBuilt = dispatchPrompt({ cwd: root, folder: true, steps: [coreStep, intStep], index: 1, snapshots: [] }, intStep, [])
  assert.doesNotMatch(intBuilt.prompt, /避免逐项抛异常/)

  // P2: single-step speed goal does not set adaptive conductor; balanced or multi-step speed still does
  const r2 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-086-mcp-')))
  t.after(() => fs.rmSync(r2, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(r2, 'PLAN.md'), '# Test\n')
  const e2 = new Engine(r2, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['m1', 'm2'] } })
  e2.scheduler = new Scheduler(e2, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
  e2.scheduler.refresh = async () => {}
  e2.scheduler.observe('codex', { windows: [{ window: '5h', remaining: 80, at: Date.now() }] })
  e2.scheduler.resources = () => [{ agent: 'codex', protocol: 'codex', available: true, models: ['m1', 'm2'], windows: [{ window: '5h', remaining: 80, at: Date.now() }] }]
  await goal(e2, readPlan(r2), { items: [] }, {
    op: 'goal', title: '单步高速升级', assignment: '@codex', mode: 'speed', smart: true, pool: ['codex'],
    steps: [{ title: '单步实现', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'high', reason: '核心' } }],
    acceptance: ['通过测试'],
  })
  const speedGroup = readPlan(r2).nodes.find((n) => n.meta.goal === '1' && n.title === '单步高速升级')
  assert.equal(speedGroup.meta.conductor, undefined)
  await goal(e2, readPlan(r2), { items: [] }, {
    op: 'goal', title: '均衡升级', assignment: '@codex', mode: 'balanced', smart: true, pool: ['codex'],
    steps: [{ title: '单步实现', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'high', reason: '核心' } }],
    acceptance: ['通过测试'],
  })
  const balGroup = readPlan(r2).nodes.find((n) => n.meta.goal === '1' && n.title === '均衡升级')
  assert.equal(balGroup.meta.conductor, 'adaptive')
  assert.equal(shouldEnableConductor({ scheduler: {} }, { steps: [{}], title: '高难单步' }, { routing: { owner: 'codex', pool: ['codex'], mode: 'speed', level: 'high' } }), false)
})

test('0.0.86 P0-3 & P1-1: 静态差异线索精准识别、零工具 UNVERIFIED 定向核实、零探针 PASS 质询与 repair 复核热会话复用', async (t) => {
  // 1. staticReviewClues unit precision & recall
  const revStep = { modern: true, goal: 'g', review: true, node: { title: '复核' }, originalRequest: '读 SPEC.md' }
  const spec = { file: 'SPEC.md', content: 'Node.js 导出函数处理普通记录数组' }
  const protoDiff = 'diff --git a/src/events.mjs b/src/events.mjs\n+++ b/src/events.mjs\n+function isRecord(v){\n+  const prototype = Object.getPrototypeOf(v)\n+  if (prototype === null || prototype === Object.prototype) return true\n+}\n+function clean(row){ if(Array.isArray(row))return; const { id } = row }\n'
  const cluesProto = staticReviewClues(revStep, spec, { diff: protoDiff })
  assert.deepEqual(cluesProto.map((c) => c.code), ['shallow-record-check', 'unguarded-record-read'])

  const utilBlacklistDiff = 'diff --git a/src/events.mjs b/src/events.mjs\n+++ b/src/events.mjs\n+import { types } from "node:util"\n+const ok = !types.isDate(v) && !types.isMap(v)\n'
  assert.deepEqual(staticReviewClues(revStep, spec, { diff: utilBlacklistDiff }).map((c) => c.code), ['shallow-record-check'])

  const cleanInspectorDiff = 'diff --git a/src/events.mjs b/src/events.mjs\n+++ b/src/events.mjs\n+import { Session } from "node:inspector"\n+const own = (o,k) => Object.getOwnPropertyDescriptor(o,k)?.value\n+const prototype = Object.getPrototypeOf(v)\n+if (prototype === null || prototype === Object.prototype) return true\n'
  assert.deepEqual(staticReviewClues(revStep, spec, { diff: cleanInspectorDiff }), [])

  const cleanVmDiff = 'diff --git a/src/events.mjs b/src/events.mjs\n+++ b/src/events.mjs\n+import { runInNewContext } from "node:vm"\n+Error.prepareStackTrace = (_, [f]) => f.getTypeName()\n+const own = (o,k) => Object.getOwnPropertyDescriptor(o,k)?.value\n+const p = Object.getPrototypeOf(v); if (p === Object.prototype) return true\n'
  assert.deepEqual(staticReviewClues(revStep, spec, { diff: cleanVmDiff }), [])

  // 2. End-to-end: zero-tool UNVERIFIED triggers 1 warm review_probe -> resolves to PASS -> review_ready
  const runUnverifiedCase = async (resolveOnProbe) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-086-probe-')))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
    fs.writeFileSync(path.join(dir, 'PLAN.md'), '# Test\n')
    fs.writeFileSync(path.join(dir, 'app.mjs'), 'export const v = 0\n')
    const logFile = path.join(dir, '.agent-runs', 'calls.jsonl')
    const worker = path.join(dir, '.agent-runs', 'worker.cjs')
    fs.mkdirSync(path.dirname(worker))
    fs.writeFileSync(worker, [
      "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
      "const resumeIdx=process.argv.indexOf('resume')",
      "const resumed=resumeIdx>=0?process.argv[resumeIdx+1]:null",
      "const emit=obj=>console.log(JSON.stringify(obj))",
      "if(!prompt.includes('VERDICT:')){",
      "  fs.writeFileSync('app.mjs','export const v = 1\\n')",
      "  emit({type:'item.completed',item:{type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"app.mjs\"],\"remaining\":[]}'}})",
      "}else{",
      "  fs.appendFileSync(" + JSON.stringify(logFile) + ", JSON.stringify({resumed, isProbe: prompt.includes('未调用任何只读工具即给出了 UNVERIFIED')}) + '\\n')",
      "  emit({type:'thread.started',thread_id:'rev-thread-1'})",
      "  if(!resumed){",
      "    emit({type:'item.completed',item:{type:'agent_message',text:'运行时回调时序未核实\\nVERDICT: UNVERIFIED'}})",
      "  }else if(" + JSON.stringify(resolveOnProbe) + "){",
      "    emit({type:'item.completed',item:{id:'c1',type:'command_execution',command:'node -e \"console.log(1)\"',exit_code:0,aggregated_output:'1\\n'}})",
      "    emit({type:'item.completed',item:{type:'agent_message',text:'已实测确认同步执行无违约\\nVERDICT: PASS'}})",
      "  }else{",
      "    emit({type:'item.completed',item:{type:'agent_message',text:'客观无法在只读环境确认\\nVERDICT: UNVERIFIED'}})",
      "  }",
      "}",
    ].join('\n'))
    const e = new Engine(dir, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [worker], models: ['m1', 'm2'] } })
    e.folder = true
    e.scheduler = new Scheduler(e, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
    e.scheduler.refresh = async () => {}
    const g = await workflow(e, {
      op: 'goal', revision: readPlan(dir).revision, title: '更新 app.mjs 并独立复核', mode: 'speed', smart: true,
      assignment: '@codex', pool: ['codex'],
      steps: [{ title: '更新 app.mjs', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'medium', reason: '测试' } }],
      review: { token: '@codex:m2', reason: '复核', level: 'medium' }, acceptance: ['v 等于 1'],
    })
    const run = e.start(null, g.revision, { auto: true, selection: [g.line] })
    const end = Date.now() + 20000
    while (['starting', 'running'].includes(run.status) && Date.now() < end) await delay(40)
    const calls = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
    return { run, calls }
  }
  const rescued = await runUnverifiedCase(true)
  assert.equal(rescued.run.status, 'review_ready', rescued.run.error)
  assert.equal(rescued.calls.length, 2)
  assert.equal(rescued.calls[1].resumed, 'rev-thread-1')
  assert.equal(rescued.calls[1].isProbe, true)

  const capped = await runUnverifiedCase(false)
  assert.equal(capped.run.status, 'blocked')
  assert.equal(capped.calls.length, 2) // Capped at 1 probe retry; never loops

  // 3. End-to-end: staticClues + zero-tool PASS -> 1 review_probe challenge -> REWORK -> fix -> warm repair review session reuse -> PASS!
  const dir3 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-086-clue-warm-')))
  t.after(() => fs.rmSync(dir3, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(dir3, 'PLAN.md'), '# Test\n')
  fs.writeFileSync(path.join(dir3, 'SPEC.md'), 'Node.js 导出函数 normalize(events) 处理普通记录数组。\n')
  fs.writeFileSync(path.join(dir3, 'events.mjs'), 'export function normalize(a){ return a }\n')
  fs.writeFileSync(path.join(dir3, 'service.mjs'), 'export function run(a){ return a }\n')
  const revLog = path.join(dir3, '.agent-runs', 'rev.jsonl')
  const worker3 = path.join(dir3, '.agent-runs', 'worker.cjs')
  fs.mkdirSync(path.dirname(worker3))
  fs.writeFileSync(worker3, [
    "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
    "const resumeIdx=process.argv.indexOf('resume')",
    "const resumed=resumeIdx>=0?process.argv[resumeIdx+1]:null",
    "const emit=obj=>console.log(JSON.stringify(obj))",
    "if(!prompt.includes('VERDICT:')){",
    "  emit({type:'thread.started',thread_id:'dev-t1'})",
    "  if(!resumed){",
    "    fs.writeFileSync('service.mjs', Array.from({length:60},(_,i)=>'export const helper_'+i+' = '+i).join('\\n')+'\\n')",
    "    fs.writeFileSync('events.mjs', 'export function normalize(a){ const p=Object.getPrototypeOf(a[0]); if(p===Object.prototype||p===null)return true; return false }\\n')",
    "  }else{",
    "    fs.writeFileSync('events.mjs', 'import { Session } from \"node:inspector\"\\nexport function normalize(a){ const own=Object.getOwnPropertyDescriptor(a[0],\"id\"); return Boolean(Session && own) }\\n')",
    "  }",
    "  emit({type:'item.completed',item:{type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"events.mjs\",\"service.mjs\"],\"remaining\":[]}'}})",
    "}else{",
    "  fs.appendFileSync(" + JSON.stringify(revLog) + ", JSON.stringify({resumed, hasClue: prompt.includes('静态差异风险线索'), isChallenge: prompt.includes('高风险契约线索'), isWarmRepair: prompt.includes('增量复核续接'), hasSpec: prompt.includes('指定规范已从本轮工作区完整读入')}) + '\\n')",
    "  emit({type:'thread.started',thread_id:'rev-warm-1'})",
    "  if(!resumed){",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'看起来没问题\\nVERDICT: PASS'}})",
    "  }else if(prompt.includes('高风险契约线索')){",
    "    emit({type:'item.completed',item:{id:'c2',type:'command_execution',command:'node -e \"console.log(0)\"',exit_code:0,aggregated_output:'0\\n'}})",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'ISSUE W1 events.mjs 仅凭原型判定普通记录\\nVERDICT: REWORK'}})",
    "  }else{",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'已按增量修复差异核实通过\\nVERDICT: PASS'}})",
    "  }",
    "}",
  ].join('\n'))
  const e3 = new Engine(dir3, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [worker3], models: ['m1', 'm2'] } })
  e3.folder = true
  e3.scheduler = new Scheduler(e3, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
  e3.scheduler.refresh = async () => {}
  const g3 = await workflow(e3, {
    op: 'goal', revision: readPlan(dir3).revision, title: '先读 SPEC.md 实现 events.mjs 并独立复核', mode: 'speed', smart: true,
    assignment: '@codex', pool: ['codex'],
    steps: [{ title: '实现 events.mjs', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'medium', reason: '开发' } }],
    review: { token: '@codex:m2', reason: '复核', level: 'medium' }, acceptance: ['遵守 SPEC.md'],
  })
  const run3 = e3.start(null, g3.revision, { auto: true, selection: [g3.line] })
  const end3 = Date.now() + 20000
  while (['starting', 'running'].includes(run3.status) && Date.now() < end3) await delay(40)
  assert.equal(run3.status, 'review_ready', run3.error)
  assert.equal(run3.retries, 1)
  const revCalls = fs.readFileSync(revLog, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
  assert.equal(revCalls.length, 3)
  assert.equal(revCalls[0].hasClue, true)
  assert.equal(revCalls[1].resumed, 'rev-warm-1')
  assert.equal(revCalls[1].isChallenge, true)
  assert.equal(revCalls[2].resumed, 'rev-warm-1')
  assert.equal(revCalls[2].isWarmRepair, true)
  assert.equal(revCalls[2].hasSpec, false) // Warm repair review omits redundant SPEC.md!
})

test('0.0.86 P1-2/P1-3/P2: folderChanges 真 Myers 分块 diff、racy-clean 快照缓存与复核头无损去重', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-086-folder-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const work = path.join(root, 'work')
  fs.mkdirSync(work)
  fs.mkdirSync(path.join(root, 'objects'))
  const rec = { folder: true, cwd: work, record: path.join(root, 'run.json') }

  // Myers hunk diff on 200-line file with edits at L2 & L195 emits 2 compact hunks (no duplicated unchanged middle!)
  const linesA = Array.from({ length: 200 }, (_, i) => 'export const line_' + i + ' = ' + i)
  const linesB = [...linesA]
  linesB[1] = "import { v8 } from 'node:v8'"
  linesB[194] = 'export const line_194 = 999'
  const bigFile = path.join(work, 'big.mjs')
  fs.writeFileSync(bigFile, linesA.join('\n') + '\n')
  const t1 = capture(rec)
  fs.writeFileSync(bigFile, linesB.join('\n') + '\n')
  const ch = folderChanges(rec, t1)
  assert.deepEqual(ch.files, ['big.mjs'])
  assert.equal(ch.diff.split('\n').filter((l) => l.startsWith('@@ ')).length, 2)
  assert.equal(ch.diff.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).length, 2)
  assert.equal(ch.diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).length, 2)
  assert.ok(!ch.diff.includes('-export const line_100'))

  // Racy-clean guard: rapid same-size edit within 1ms MUST still produce a new tree hash
  const fastFile = path.join(work, 'fast.mjs')
  fs.writeFileSync(fastFile, 'export const v = 0\n')
  const beforeFast = capture(rec)
  fs.writeFileSync(fastFile, 'export const v = 1\n')
  const afterFast = capture(rec)
  assert.notEqual(beforeFast, afterFast)

  // Backdated unchanged file (>5s old) hits stat cache cleanly and stays identical
  const oldTime = new Date(Date.now() - 10000)
  fs.utimesSync(fastFile, oldTime, oldTime)
  const cached1 = capture(rec)
  const cached2 = capture(rec)
  assert.equal(cached1, cached2)

  // Review header micro-dedup: omits redundant inspected files, duplicate fresh BENCH, and single-turn history
  const srcStep = {
    goal: 'g',
    node: { title: '实现', meta: { uid: 'w1' } },
    last: '已完成。\n存在固有判定局限。\nHANDOFF ' + JSON.stringify({
      status: 'complete', readyForReview: true, outputs: ['src/a.mjs', 'BENCH 30000 120.00ms', '指定测试 10/10 通过'],
      decisions: ['存在固有判定局限。'], remaining: [], completed: ['W1'],
    }),
  }
  const revStep = { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const turn = {
    index: 0, role: 'work', tree: 'v1', files: ['src/a.mjs'], reply: srcStep.last,
    activities: [
      { kind: '读取', status: 'done', label: 'src/a.mjs' },
      { kind: '文件变更', status: 'done', label: 'src/a.mjs' },
      { kind: '命令', status: 'done', label: 'node -e bench', output: 'BENCH 30000 120.00ms\n' },
    ],
  }
  const builtRev = dispatchPrompt(
    { folder: true, steps: [srcStep, revStep], index: 1, snapshots: [turn] },
    revStep,
    [{ source: srcStep }],
    { reviewTree: 'v1', files: ['src/a.mjs'], diff: 'diff --git a/src/a.mjs b/src/a.mjs\n+export const a = 1\n' },
  )
  assert.ok(!builtRev.prompt.includes('已查阅/定位文件'))
  assert.ok(!builtRev.prompt.includes('历史交接原记录'))
  assert.equal(builtRev.prompt.split('BENCH 30000 120.00ms').length - 1, 1)
  assert.equal(builtRev.prompt.split('存在固有判定局限。').length - 1, 1)
})

test('0.0.87: 外层入参自有数据字段契约、零工具推测性 REWORK 探针拦截、repeatCheck 防误杀与热复核去锚定', async (t) => {
  // 1. boundaryFocus & repairPrompt & warmReview wording checks (zero benchmark/class-name hardcoding)
  const spec = { content: 'Node.js 导出函数处理普通记录数组并按字符串排序' }
  const bfDev = boundaryFocus({ modern: true, goal: 'g', node: { title: '升级并接入 HTTP 与 CLI' } }, spec, false, true)
  assert.match(bfDev, /自有数据属性（属性描述符）读取所有外层与嵌套入参.*接受原型继承字段/)
  assert.doesNotMatch(bfDev, /WeakRef|FinalizationRegistry|URLSearchParams|Blob|node:inspector|structuredClone|ParcelFlow|fulfillment/)

  const bfRev = boundaryFocus({ modern: true, goal: 'g', review: true, node: { title: '独立复核' } }, spec, true)
  assert.match(bfRev, /直接读属性未防未知 getter/)
  assert.match(bfRev, /不得凭未经核实的猜测或规范未明示的假设（如要求放宽校验以接受原型继承字段）发起 REWORK/)
  assert.doesNotMatch(bfRev, /WeakRef|FinalizationRegistry|URLSearchParams|Blob|node:inspector|structuredClone/)

  const rep = repairPrompt({ snapshots: [] }, { node: { meta: { uid: 'w1' } } }, ['ISSUE W1 src/events.mjs 疑似问题'])
  assert.match(rep, /逐条对照规范核实每条 ISSUE.*勿引入违约回归/)

  // 2. isSpeculativeRework precision & recall across real 0.0.82-0.0.86 REWORK phrasing
  assert.equal(isSpeculativeRework([
    'ISSUE [w1] W1 src/events.mjs：对普通记录的边界判断缺少自定义迭代器反例验证，且字段读取不接受继承字段；需按 SPEC 复核是否属于允许的普通记录输入。',
  ]), true)
  assert.equal(isSpeculativeRework([
    'ISSUE [w1] W1 src/service.mjs：`const { asOf, events } = input ?? {}` 触发 getter。',
    'ISSUE [w1] W3 src/events.mjs：改原型的内置对象仍可能被判为普通对象；Inspector 可能将其报告为 Object。',
  ]), true)
  assert.equal(isSpeculativeRework([
    'ISSUE [w1] W1 src/events.mjs: prototype check might accept re-prototyped host objects',
  ]), true)
  // Concrete bugs and negated wording must NOT trigger speculative probe
  assert.equal(isSpeculativeRework([
    'ISSUE [w1] W2 src/service.mjs：`snapshot` 直接读取 `input?.asOf` 会触发 getter 异常，违反 SPEC 返回 400 的要求。',
  ]), false)
  assert.equal(isSpeculativeRework([
    'ISSUE [w1] W1 src/events.mjs：纯原型校验不可能拦截改原型后的内置容器。',
  ]), false)
  assert.equal(isSpeculativeRework([]), false)

  // 3. E2E Case A (0.0.86 low-2 rescue): zero-tool speculative REWORK -> 1 warm review_probe -> drops bad assumption -> PASS with 0 reworks!
  const dirA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-087-spec-pass-')))
  t.after(() => fs.rmSync(dirA, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(dirA, 'PLAN.md'), '# Test\n')
  fs.writeFileSync(path.join(dirA, 'app.mjs'), 'export const v = 0\n')
  const logA = path.join(dirA, '.agent-runs', 'calls.jsonl')
  const workerA = path.join(dirA, '.agent-runs', 'worker.cjs')
  fs.mkdirSync(path.dirname(workerA))
  fs.writeFileSync(workerA, [
    "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
    "const resumeIdx=process.argv.indexOf('resume')",
    "const resumed=resumeIdx>=0?process.argv[resumeIdx+1]:null",
    "const emit=obj=>console.log(JSON.stringify(obj))",
    "if(!prompt.includes('VERDICT:')){",
    "  fs.writeFileSync('app.mjs','export const v = 1\\n')",
    "  emit({type:'item.completed',item:{type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"app.mjs\"],\"remaining\":[]}'}})",
    "}else{",
    "  fs.appendFileSync(" + JSON.stringify(logA) + ", JSON.stringify({resumed, isSpecProbe: prompt.includes('包含未经实测或待按规范确认的推测性表述')}) + '\\n')",
    "  emit({type:'thread.started',thread_id:'rev-spec-1'})",
    "  if(!resumed){",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'ISSUE W1 app.mjs 字段读取不接受继承字段；需按 SPEC 复核是否属于允许的普通记录输入。\\nVERDICT: REWORK'}})",
    "  }else{",
    "    emit({type:'item.completed',item:{id:'c1',type:'command_execution',command:'node -e \"console.log(1)\"',exit_code:0,aggregated_output:'1\\n'}})",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'已按规范核实，撤回无依据的继承字段假设，当前实现无违约。\\nVERDICT: PASS'}})",
    "  }",
    "}",
  ].join('\n'))
  const eA = new Engine(dirA, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [workerA], models: ['m1', 'm2'] } })
  eA.folder = true
  eA.scheduler = new Scheduler(eA, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
  eA.scheduler.refresh = async () => {}
  const gA = await workflow(eA, {
    op: 'goal', revision: readPlan(dirA).revision, title: '实现 app.mjs 并独立复核', mode: 'speed', smart: true,
    assignment: '@codex', pool: ['codex'],
    steps: [{ title: '实现 app.mjs', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'low', reason: '开发' } }],
    review: { token: '@codex:m2', reason: '复核', level: 'medium' }, acceptance: ['v 等于 1'],
  })
  const runA = eA.start(null, gA.revision, { auto: true, selection: [gA.line] })
  const endA = Date.now() + 20000
  while (['starting', 'running'].includes(runA.status) && Date.now() < endA) await delay(40)
  assert.equal(runA.status, 'review_ready', runA.error)
  assert.equal(runA.retries, 0)
  const callsA = fs.readFileSync(logA, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
  assert.equal(callsA.length, 2)
  assert.equal(callsA[1].resumed, 'rev-spec-1')
  assert.equal(callsA[1].isSpecProbe, true)
  assert.equal(runA.adjustments.some((a) => a.reviewProbe === 'speculative-rework-zero-tool'), true)
  assert.equal(runA.snapshots.filter((s) => s.role === 'review' && s.probed).length, 1)
  assert.deepEqual(reviewMetrics([runA]), { evaluated: 1, reviews: 1, firstPass: 100, recovery: null, inconclusive: 0 })

  // 4. E2E Case B (0.0.86 low-1 mixed real + speculative ISSUE): probe keeps exact real ISSUE key -> repeatCheck must NOT false-block -> rework -> warm repair PASS!
  const dirB = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-087-spec-rework-')))
  t.after(() => fs.rmSync(dirB, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(dirB, 'PLAN.md'), '# Test\n')
  fs.writeFileSync(path.join(dirB, 'app.mjs'), 'export const v = 0\n')
  fs.writeFileSync(path.join(dirB, 'helper.mjs'), 'export const h = 0\n')
  const logB = path.join(dirB, '.agent-runs', 'calls.jsonl')
  const workerB = path.join(dirB, '.agent-runs', 'worker.cjs')
  fs.mkdirSync(path.dirname(workerB))
  fs.writeFileSync(workerB, [
    "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
    "const resumeIdx=process.argv.indexOf('resume')",
    "const resumed=resumeIdx>=0?process.argv[resumeIdx+1]:null",
    "const emit=obj=>console.log(JSON.stringify(obj))",
    "if(!prompt.includes('VERDICT:')){",
    "  emit({type:'thread.started',thread_id:'dev-b1'})",
    "  if(!resumed){",
    "    fs.writeFileSync('helper.mjs', Array.from({length:60},(_,i)=>'export const h_'+i+' = '+i).join('\\n')+'\\n')",
    "    fs.writeFileSync('app.mjs','export function run(x){ const { a } = x ?? {}; return a }\\n')",
    "  }else{",
    "    fs.writeFileSync('app.mjs','export function run(x){ return Object.getOwnPropertyDescriptor(x, \"a\")?.value }\\n')",
    "  }",
    "  emit({type:'item.completed',item:{type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"app.mjs\",\"helper.mjs\"],\"remaining\":[]}'}})",
    "}else{",
    "  const isSpecProbe = prompt.includes('包含未经实测或待按规范确认的推测性表述')",
    "  const isWarmRepair = prompt.includes('禁止沿用上轮结论，亦勿把上轮未经规范明确支撑的边界假设当作既定要求')",
    "  fs.appendFileSync(" + JSON.stringify(logB) + ", JSON.stringify({resumed, isSpecProbe, isWarmRepair}) + '\\n')",
    "  emit({type:'thread.started',thread_id:'rev-spec-2'})",
    "  if(!resumed){",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'ISSUE W1 app.mjs 直接解构入参触发未知 getter\\nISSUE W2 app.mjs 改原型后仍可能被判为普通对象\\nVERDICT: REWORK'}})",
    "  }else if(isSpecProbe){",
    "    emit({type:'item.completed',item:{id:'c2',type:'command_execution',command:'node -e \"console.log(1)\"',exit_code:0,aggregated_output:'1\\n'}})",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'探针撤回 W2 猜测，仅确认 W1 真实违约：\\nISSUE W1 app.mjs 直接解构入参触发未知 getter\\nVERDICT: REWORK'}})",
    "  }else{",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'已按描述符修复 W1，无回归\\nVERDICT: PASS'}})",
    "  }",
    "}",
  ].join('\n'))
  const eB = new Engine(dirB, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [workerB], models: ['m1', 'm2'] } })
  eB.folder = true
  eB.scheduler = new Scheduler(eB, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
  eB.scheduler.refresh = async () => {}
  const gB = await workflow(eB, {
    op: 'goal', revision: readPlan(dirB).revision, title: '实现 app.mjs 并独立复核', mode: 'speed', smart: true,
    assignment: '@codex', pool: ['codex'],
    steps: [{ title: '实现 app.mjs', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'low', reason: '开发' } }],
    review: { token: '@codex:m2', reason: '复核', level: 'medium' }, acceptance: ['防止未知 getter'],
  })
  const runB = eB.start(null, gB.revision, { auto: true, selection: [gB.line] })
  const endB = Date.now() + 20000
  while (['starting', 'running'].includes(runB.status) && Date.now() < endB) await delay(40)
  assert.equal(runB.status, 'review_ready', runB.error)
  assert.equal(runB.retries, 1)
  const callsB = fs.readFileSync(logB, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
  assert.equal(callsB.length, 3)
  assert.equal(callsB[1].isSpecProbe, true)
  assert.equal(callsB[2].isWarmRepair, true)
  assert.equal(callsB[2].resumed, 'rev-spec-2')
  assert.deepEqual(reviewMetrics([runB]), { evaluated: 1, reviews: 2, firstPass: 0, recovery: 100, inconclusive: 0 })
})

test('0.0.88: Object.prototype 原型伪装对称防护、null-only 静态线索、探针不完整兜底、mock getter 防误杀与复核头去重', async (t) => {
  // 1. boundaryFocus dev/review split: blocks Object.prototype fast-path & formatting-output fallback, review is leaner than dev, zero class/module leaks
  const spec = { content: 'Node.js 导出函数处理普通记录数组并按字符串排序' }
  const bfDev = boundaryFocus({ modern: true, goal: 'g', node: { title: '升级并接入 HTTP 与 CLI' } }, spec, false, true)
  const bfRev = boundaryFocus({ modern: true, goal: 'g', review: true, node: { title: '独立复核' } }, spec, true)
  assert.match(bfDev, /快路径不得因原型是 Object\.prototype 就跳过内部类型核验/)
  assert.match(bfDev, /格式化字符串输出代替内部类型核验/)
  assert.match(bfRev, /仅对 null 深检而放行 Object\.prototype/)
  assert.match(bfRev, /同时测 Object\.prototype 与 null 及顶层与嵌套位置/)
  assert.ok(bfRev.length < bfDev.length, 'review boundaryFocus should omit dev-only implementation prose')
  for (const text of [bfDev, bfRev]) {
    assert.doesNotMatch(text, /WeakRef|FinalizationRegistry|URLSearchParams|Blob|node:inspector|structuredClone|ParcelFlow|fulfillment/)
  }

  // 2. staticReviewClues catches null-only-internal-check (0.0.87 low-1 post-rework bug) without false positives on full internal checks
  const revStepMeta = { modern: true, goal: 'g', review: true, node: { title: '复核' } }
  const nullOnlyDiff = [
    'diff --git a/src/events.mjs b/src/events.mjs',
    '+import { Session } from "node:inspector"',
    '+export function isRecord(v){ return hasShape(v) && (Object.getPrototypeOf(v) !== null || !exotic([v]).has(v)) }',
    '+function collect(v){ if (hasShape(v) && Object.getPrototypeOf(v) === null) candidates.push(v) }',
  ].join('\n')
  const nullClues = staticReviewClues(revStepMeta, spec, { diff: nullOnlyDiff })
  assert.equal(nullClues.length, 1)
  assert.equal(nullClues[0].code, 'null-only-internal-check')
  assert.match(formatStaticClues(nullClues), /Object\.prototype 与 null.*顶层记录与嵌套项/)

  const cleanInternalDiff = [
    'diff --git a/src/events.mjs b/src/events.mjs',
    '+import { Session } from "node:inspector"',
    '+export function isRecord(v){ return hasShape(v) && !rejectedRecords([v]).has(v) }',
  ].join('\n')
  assert.deepEqual(staticReviewClues(revStepMeta, spec, { diff: cleanInternalDiff }), [])

  // 3. inlineAssertion ignores mock getter `throw new Error` in scratch runtime probes while preserving real assertions
  const mockGetterProbe = `pwsh.exe -Command "@'\nimport { Session } from 'node:inspector'\nObject.defineProperty(v,'constructor',{get(){throw new Error('constructor run')}})\nObject.defineProperty(v,'tag',{get: () => { throw new Error('tag run') }})\n'@ | node --input-type=module"`
  assert.equal(inlineAssertion(mockGetterProbe), false)
  assert.equal(failedCheck([{ role: 'work', tree: 'v1', checkScope: 's1', activities: [{ kind: '命令', label: mockGetterProbe, status: 'failed', exitCode: 1 }] }], 'v1'), false)
  // Real assertions MUST still be detected and block
  assert.equal(inlineAssertion('node -e "import {f} from \'./a.mjs\'; if(!f()) throw new Error(\'bad\')"'), true)
  assert.equal(inlineAssertion('node -e "import assert from \'node:assert\'; const x={get a(){throw new Error(\'g\')}}; assert.throws(()=>f(x))"'), true)
  assert.equal(inlineAssertion('node --input-type=module -e "if(!ok) process.exit(1)"'), true)

  // 4. E2E Case A (0.0.87 low-2/low-3 catch): shallow-record-check + null-only probe + PASS -> 1 warm clue-incomplete-probe-pass -> REWORK -> fix -> warm repair PASS!
  const runIncompleteProbeCase = async (probeCoversObjectProto) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-088-inc-probe-')))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
    fs.writeFileSync(path.join(dir, 'PLAN.md'), '# Test\n')
    fs.writeFileSync(path.join(dir, 'SPEC.md'), 'Node.js 导出函数 normalize(events) 处理普通记录数组。\n')
    fs.writeFileSync(path.join(dir, 'events.mjs'), 'export function normalize(a){ return a }\n')
    fs.writeFileSync(path.join(dir, 'service.mjs'), 'export function run(a){ return a }\n')
    const log = path.join(dir, '.agent-runs', 'rev.jsonl')
    const worker = path.join(dir, '.agent-runs', 'worker.cjs')
    fs.mkdirSync(path.dirname(worker))
    const firstProbeCmd = probeCoversObjectProto
      ? 'node -e "Object.setPrototypeOf(new URL(\'https://a.test\'), Object.prototype); Object.setPrototypeOf(new URL(\'https://a.test\'), null); console.log(1)"'
      : 'node -e "const u=Object.setPrototypeOf(new URL(\'https://a.test\'), null); console.log(Object.prototype.toString.call(u))"'
    fs.writeFileSync(worker, [
      "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
      "const resumeIdx=process.argv.indexOf('resume')",
      "const resumed=resumeIdx>=0?process.argv[resumeIdx+1]:null",
      "const emit=obj=>console.log(JSON.stringify(obj))",
      "if(!prompt.includes('VERDICT:')){",
      "  emit({type:'thread.started',thread_id:'dev-88'})",
      "  if(!resumed){",
      "    fs.writeFileSync('service.mjs', Array.from({length:60},(_,i)=>'export const helper_'+i+' = '+i).join('\\n')+'\\n')",
      "    fs.writeFileSync('events.mjs', 'import { inspect, types } from \"node:util\"\\nexport function normalize(a){ const p=Object.getPrototypeOf(a[0]); if(p!==null)return true; return inspect(a[0]).startsWith(\"[Object\") }\\n')",
      "  }else{",
      "    fs.writeFileSync('events.mjs', 'import { Session } from \"node:inspector\"\\nexport function normalize(a){ return Boolean(Session && Object.getOwnPropertyDescriptor(a[0],\"id\")) }\\n')",
      "  }",
      "  emit({type:'item.completed',item:{type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"events.mjs\",\"service.mjs\"],\"remaining\":[]}'}})",
      "}else{",
      "  const isIncompleteChallenge = prompt.includes('未覆盖将原型替换为 Object.prototype 的反例')",
      "  const isWarmRepair = prompt.includes('增量复核续接')",
      "  fs.appendFileSync(" + JSON.stringify(log) + ", JSON.stringify({resumed, isIncompleteChallenge, isWarmRepair}) + '\\n')",
      "  emit({type:'thread.started',thread_id:'rev-88'})",
      "  if(!resumed){",
      "    emit({type:'item.completed',item:{id:'c1',type:'command_execution',command:" + JSON.stringify(firstProbeCmd) + ",exit_code:0,aggregated_output:'1\\n'}})",
      "    emit({type:'item.completed',item:{type:'agent_message',text:'探针拒绝了目标对象\\nVERDICT: PASS'}})",
      "  }else if(isIncompleteChallenge){",
      "    emit({type:'item.completed',item:{id:'c2',type:'command_execution',command:'node -e \"Object.setPrototypeOf(new URL(\\'https://a.test\\'), Object.prototype); console.log(0)\"',exit_code:0,aggregated_output:'0\\n'}})",
      "    emit({type:'item.completed',item:{type:'agent_message',text:'ISSUE W1 events.mjs 将原型改为 Object.prototype 时短路放行\\nVERDICT: REWORK'}})",
      "  }else{",
      "    emit({type:'item.completed',item:{type:'agent_message',text:'已全面核验 Object.prototype 与 null 两类原型替换，无回归\\nVERDICT: PASS'}})",
      "  }",
      "}",
    ].join('\n'))
    const e = new Engine(dir, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [worker], models: ['m1', 'm2'] } })
    e.folder = true
    e.scheduler = new Scheduler(e, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
    e.scheduler.refresh = async () => {}
    const g = await workflow(e, {
      op: 'goal', revision: readPlan(dir).revision, title: '先读 SPEC.md 实现 events.mjs 并独立复核', mode: 'speed', smart: true,
      assignment: '@codex', pool: ['codex'],
      steps: [{ title: '实现 events.mjs', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'low', reason: '开发' } }],
      review: { token: '@codex:m2', reason: '复核', level: 'medium' }, acceptance: ['遵守 SPEC.md'],
    })
    const run = e.start(null, g.revision, { auto: true, selection: [g.line] })
    const end = Date.now() + 20000
    while (['starting', 'running'].includes(run.status) && Date.now() < end) await delay(40)
    const calls = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
    return { run, calls }
  }

  // Null-only probe -> triggers clue-incomplete-probe-pass -> catches bug -> REWORK -> warm repair PASS
  const caught = await runIncompleteProbeCase(false)
  assert.equal(caught.run.status, 'review_ready', caught.run.error)
  assert.equal(caught.run.retries, 1)
  assert.equal(caught.calls.length, 3)
  assert.equal(caught.calls[1].isIncompleteChallenge, true)
  assert.equal(caught.calls[1].resumed, 'rev-88')
  assert.equal(caught.calls[2].isWarmRepair, true)
  assert.equal(caught.run.adjustments.some((a) => a.reviewProbe === 'clue-incomplete-probe-pass'), true)

  // Probe already tested Object.prototype -> passes directly in 1 call with 0 extra probe turns!
  const direct = await runIncompleteProbeCase(true)
  assert.equal(direct.run.status, 'review_ready', direct.run.error)
  assert.equal(direct.run.retries, 0)
  assert.equal(direct.calls.length, 1)
  assert.equal((direct.run.adjustments || []).some((a) => a.reviewProbe === 'clue-incomplete-probe-pass'), false)
})

test('0.0.89: 同条自撤 ISSUE 豁免、排序与去重区分、0 改动契约反驳热复核（rebuttal）与改前探索去重收口预算', async (t) => {
  // 1. P0-A: Self-retracted prose ISSUE + VERDICT: PASS passes cleanly; real defects, failed checklist rows, and structured defects STILL block!
  const selfRetractedReply = [
    '[w1] W1 · 按规范核对 · 通过',
    'ISSUE [w1] W1 `src/events.mjs`：合同要求使用默认字符串升序，而实现用 `<`/`>` 比较字符串。对于字符串，关系比较会按 UTF-16 码元次序比较；此处与合同一致，无缺陷。',
    'VERDICT: PASS',
  ].join('\n')
  assert.deepEqual(verdict({ processAudit: { strict: false, suspect: [] }, snapshots: [] }, { modern: true, last: selfRetractedReply }), { state: 'PASS' })
  // Must STILL convert unresolved ISSUE to REWORK
  const realConflict = '[w1] W1 · 通过\nISSUE [w1] W1 `src/events.mjs`：缺少去重逻辑。\nVERDICT: PASS'
  assert.equal(verdict({ processAudit: { strict: false, suspect: [] }, snapshots: [] }, { modern: true, last: realConflict }).state, 'REWORK')
  // Must STILL reject PASS when a checklist row failed even if ISSUE retracted
  const failedRowReply = '[w1] W1 · 核对排序 · 失败\nISSUE [w1] W1 `src/events.mjs`：此处与合同一致，无缺陷。\nVERDICT: PASS'
  assert.equal(verdict({ processAudit: { strict: false, suspect: [] }, snapshots: [] }, { modern: true, last: failedRowReply }).state, 'UNVERIFIED')
  // Must STILL reject PASS when structured defects array is non-empty
  const structDefect = 'VERDICT_JSON {"state":"PASS","defects":["src/events.mjs 漏校验"]}\nVERDICT: PASS'
  assert.equal(verdict({ processAudit: { strict: false, suspect: [] }, snapshots: [] }, { modern: true, last: structDefect }).state, 'REWORK')

  // 2. P0-B Part 1: boundaryFocus distinguishes explicit sort keys vs dedup keys / input-order preservation
  const spec = { content: 'Node.js 导出函数处理普通记录数组并按字符串排序' }
  const bfDev = boundaryFocus({ modern: true, goal: 'g', node: { title: '实现核心清洗' } }, spec, false, true)
  const bfRev = boundaryFocus({ modern: true, goal: 'g', review: true, node: { title: '独立复核' } }, spec, true)
  assert.match(bfDev, /仅对规范明确规定的排序键.*勿把去重键或同值保序误当作额外排序键/)
  assert.match(bfRev, /勿将“按某键去重”或“同值保留原输入顺序”误读为按该键排序/)

  // 3. P1: Pre-edit passing scratch exploration command omitted in non-strict review (strict & failed & assertions preserved); 8600+ diff caps at 14000
  assert.equal(contextLimit({ review: true, modern: true, routing: { level: 'medium' } }, { files: ['a', 'b', 'c', 'd', 'e', 'f'], diff: '+export const line = 1234567890\n'.repeat(800) }), 13700)
  assert.equal(contextLimit({ review: true, modern: true, routing: { level: 'medium' } }, { files: ['a', 'b', 'c', 'd', 'e', 'f'], diff: '+export const line = 1234567890\n'.repeat(850) }), 14000)

  const srcStep = { goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: 'done' }
  const revStep = { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const scratchCmd = { kind: '命令', status: 'done', label: 'node -e "console.log(123456)"', output: 'SCRATCH_ONLY_OUT_999\n' }
  const editAct = { kind: '文件变更', status: 'done', label: 'src/a.mjs' }
  const passSuite = { kind: '命令', status: 'done', label: 'node --test tests/a.test.mjs', exitCode: 0, tap: { tests: 1, pass: 1, fail: 0, skipped: 0, todo: 0, cancelled: 0, cases: ['ok'] }, output: 'ok 1 - ok\n# tests 1\n# pass 1\n# fail 0\n' }
  const workSnap = { index: 0, role: 'work', tree: 'v1', files: ['src/a.mjs'], activities: [scratchCmd, editAct, passSuite] }
  const revObj = { reviewTree: 'v1', files: ['src/a.mjs'], diff: 'diff --git a/src/a.mjs b/src/a.mjs\n+export const a = 1\n' }
  const nonStrictRev = dispatchPrompt({ folder: true, processAudit: { names: ['联网'], suspect: [], strict: false }, steps: [srcStep, revStep], index: 1, snapshots: [workSnap] }, revStep, [{ source: srcStep }], revObj)
  assert.ok(!nonStrictRev.prompt.includes('SCRATCH_ONLY_OUT_999'))
  assert.ok(nonStrictRev.prompt.includes('node --test tests/a.test.mjs'))
  assert.match(nonStrictRev.prompt, /仅对最终确认的未解决缺陷写 ISSUE 前缀/)
  const strictRev = dispatchPrompt({ folder: true, processAudit: { names: ['联网'], suspect: [], strict: true }, steps: [srcStep, revStep], index: 1, snapshots: [workSnap] }, revStep, [{ source: srcStep }], revObj)
  assert.ok(strictRev.prompt.includes('SCRATCH_ONLY_OUT_999'))

  // 4. P0-B Part 2: reviewContext mode='rebuttal' on 0-edit rework + cold-session full-diff fallback + full E2E warm rebuttal rescue (0.0.88 low-2!)
  const fakeHash = 'a'.repeat(64)
  const priorRev = { index: 1, role: 'review', tree: fakeHash, reviewTree: fakeHash, exitCode: 0, outcome: 'rejected', verdict: { state: 'REWORK', fixes: ['ISSUE W1 app.mjs 缺少按去重键排序'] } }
  const rebWork = { index: 0, role: 'work', tree: fakeHash, files: [], exitCode: 0, outcome: 'ok', reply: '核对 SPEC.md 确认仅要求按时间排序并按去重键去重，未改动文件。\nHANDOFF {"status":"complete","readyForReview":true,"decisions":["保留现有实现"]}', activities: [passSuite] }
  const rcReb = reviewContext({ cwd: process.cwd(), folder: true, index: 1 }, revStep, { reviewTree: fakeHash, files: ['src/a.mjs'], diff: revObj.diff }, [{ index: 0, role: 'work', tree: fakeHash, files: ['src/a.mjs'], outcome: 'ok' }, priorRev, rebWork], priorRev, new Set())
  assert.equal(rcReb.mode, 'rebuttal')
  assert.match(rcReb.rebuttal, /核对 SPEC\.md 确认仅要求按时间排序/)
  // Cold fallback (no warmReview) MUST still deliver full diff alongside the rebuttal notice
  const coldReb = dispatchPrompt({ cwd: process.cwd(), folder: true, steps: [srcStep, revStep], index: 1, snapshots: [{ index: 0, role: 'work', tree: fakeHash, files: ['src/a.mjs'], outcome: 'ok' }, priorRev, rebWork] }, revStep, [{ source: srcStep }], { reviewTree: fakeHash, files: ['src/a.mjs'], diff: revObj.diff })
  assert.equal(coldReb.metrics.reviewMode, 'full')
  assert.ok(coldReb.prompt.includes('export const a = 1'))
  assert.ok(coldReb.prompt.includes('开发方未改动文件并基于规范原文反驳上轮 ISSUE'))

  // E2E Engine test: false REWORK -> dev 0-edit contract rebuttal -> warm rebuttal review reuses thread & omits SPEC/diff -> withdraws & PASS -> review_ready!
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-089-rebuttal-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(dir, 'PLAN.md'), '# Test\n')
  fs.writeFileSync(path.join(dir, 'SPEC.md'), '先按时间升序、同刻保序，最后按 ID 去重（不按 ID 排序）。\n')
  fs.writeFileSync(path.join(dir, 'app.mjs'), 'export const v = 0\n')
  const log = path.join(dir, '.agent-runs', 'rev.jsonl')
  const worker = path.join(dir, '.agent-runs', 'worker.cjs')
  fs.mkdirSync(path.dirname(worker))
  fs.writeFileSync(worker, [
    "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
    "const resumeIdx=process.argv.indexOf('resume')",
    "const resumed=resumeIdx>=0?process.argv[resumeIdx+1]:null",
    "const emit=obj=>console.log(JSON.stringify(obj))",
    "if(!prompt.includes('VERDICT:')){",
    "  emit({type:'thread.started',thread_id:'dev-89'})",
    "  if(!resumed){",
    "    fs.writeFileSync('app.mjs', 'export const v = 1\\n')",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"app.mjs\"],\"remaining\":[]}'}})",
    "  }else{",
    "    // 0-file contract rebuttal: developer verifies SPEC and refuses to introduce regression",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'已逐字核对 SPEC.md：规范要求同刻保序后按 ID 去重，不按 ID 排序，本轮未修改文件。\\nHANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"decisions\":[\"按 SPEC 保留原实现\"],\"outputs\":[\"本轮无文件变更\"],\"remaining\":[]}'}})",
    "  }",
    "}else{",
    "  fs.appendFileSync(" + JSON.stringify(log) + ", JSON.stringify({resumed, isWarmRebuttal: prompt.includes('零改动契约复核续接'), hasRebuttal: prompt.includes('不按 ID 排序'), hasFullDiff: prompt.includes('export const v = 1'), hasSpec: prompt.includes('指定规范已从本轮工作区完整读入')}) + '\\n')",
    "  emit({type:'thread.started',thread_id:'rev-89'})",
    "  if(!resumed){",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'ISSUE W1 app.mjs 缺少按 ID 的排序\\nVERDICT: REWORK'}})",
    "  }else{",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'已逐字复核 SPEC.md，确认规范仅要求按 ID 去重而非排序，撤回上轮误判。\\nVERDICT: PASS'}})",
    "  }",
    "}",
  ].join('\n'))
  const e = new Engine(dir, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [worker], models: ['m1', 'm2'] } })
  e.folder = true
  e.scheduler = new Scheduler(e, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
  e.scheduler.refresh = async () => {}
  const g = await workflow(e, {
    op: 'goal', revision: readPlan(dir).revision, title: '先读 SPEC.md 实现 app.mjs 并独立复核', mode: 'speed', smart: true,
    assignment: '@codex', pool: ['codex'],
    steps: [{ title: '实现 app.mjs', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'low', reason: '开发' } }],
    review: { token: '@codex:m2', reason: '复核', level: 'medium' }, acceptance: ['遵守 SPEC.md'],
  })
  const run = e.start(null, g.revision, { auto: true, selection: [g.line] })
  const end = Date.now() + 20000
  while (['starting', 'running'].includes(run.status) && Date.now() < end) await delay(40)
  assert.equal(run.status, 'review_ready', run.error)
  assert.equal(run.retries, 1)
  const revCalls = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
  assert.equal(revCalls.length, 2)
  assert.equal(revCalls[1].resumed, 'rev-89')
  assert.equal(revCalls[1].isWarmRebuttal, true)
  assert.equal(revCalls[1].hasRebuttal, true)
  assert.equal(revCalls[1].hasFullDiff, false)
  assert.equal(revCalls[1].hasSpec, false)
  const secondRevSnap = run.snapshots.filter((s) => s.role === 'review')[1]
  assert.equal(secondRevSnap.contextMetrics.reviewMode, 'rebuttal')
  assert.equal(secondRevSnap.contextMetrics.warmReview, true)
  assert.equal(secondRevSnap.contextMetrics.over, false)
})

test('0.0.90: 起始小源码预内联、单轮探测与免重复测试提示、旧入口与描述符防护、可能执行识别与冷反驳预算收口', async (t) => {
  // 1. P0-1: envHint includes Node version on win32; starterSources safely pre-inlines small starter repos all-or-nothing
  if (process.platform === 'win32') {
    assert.match(envHint(), new RegExp('Node ' + process.version.replaceAll('.', '\\.')))
    assert.match(envHint(), /无需再跑 node -v/)
  }
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-090-starter-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'SPEC.md'), '# Spec\nNode.js 导出函数处理普通记录数组。\n')
  fs.mkdirSync(path.join(root, 'src'))
  fs.mkdirSync(path.join(root, 'bin'))
  fs.mkdirSync(path.join(root, 'tests'))
  fs.writeFileSync(path.join(root, 'src', 'a.mjs'), 'export function a(){ return 1 }\n')
  fs.writeFileSync(path.join(root, 'bin', 'cli.mjs'), 'console.log("v1")\n')
  fs.writeFileSync(path.join(root, 'tests', 'legacy.test.mjs'), 'import test from "node:test"\n')
  const userReq = '先读 SPEC.md，完成升级并运行 node --test tests/legacy.test.mjs'
  const workStep = {
    modern: true, goal: 'g', originalRequest: userReq, prompt: '实现',
    routing: { level: 'high' }, node: { title: '实现升级', meta: { uid: 'w1' } },
  }
  const revStep = { modern: true, goal: 'g', review: true, node: { title: '复核', meta: { uid: 'r1' } } }
  const runObj = { cwd: root, folder: true, index: 0, steps: [workStep, revStep], snapshots: [] }
  const built = dispatchPrompt(runObj, workStep, [])
  assert.deepEqual(built.metrics.starterFileSnapshots, ['src/a.mjs', 'bin/cli.mjs'])
  assert.match(built.prompt, /当前工作区现有小源码文件已全部完整读入（共 2 个/)
  assert.ok(built.prompt.includes('export function a(){ return 1 }'))

  // All-or-nothing safety checks: multi-step, forbid-read, oversized file, subdir, or secret MUST return []
  assert.deepEqual(starterSources({ ...runObj, steps: [workStep, { ...workStep, node: { title: 'b', meta: {} } }, revStep] }, workStep, '', 900), [])
  assert.deepEqual(starterSources(runObj, { ...workStep, originalRequest: '禁止读取其他文件，先读 SPEC.md' }, '', 900), [])
  fs.writeFileSync(path.join(root, 'src', 'big.mjs'), 'x'.repeat(1200))
  assert.deepEqual(starterSources(runObj, workStep, '', 900), [])
  fs.unlinkSync(path.join(root, 'src', 'big.mjs'))
  fs.mkdirSync(path.join(root, 'src', 'nested'))
  assert.deepEqual(starterSources(runObj, workStep, '', 900), [])
  fs.rmdirSync(path.join(root, 'src', 'nested'))
  fs.writeFileSync(path.join(root, 'src', 'cfg.mjs'), 'export const api_key = "supersecret123456"\n')
  assert.deepEqual(starterSources(runObj, workStep, '', 900), [])
  fs.unlinkSync(path.join(root, 'src', 'cfg.mjs'))

  // 2. P0-2: sole-work engine prompt includes single-probe, skip-redundant-post-bench-test, and lean table-driven hints
  const pDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-090-eng-')))
  t.after(() => fs.rmSync(pDir, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(pDir, 'PLAN.md'), '# Test\n')
  const eng = new Engine(pDir, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: ['-e', ''], models: ['m1'] } })
  eng.folder = true
  eng.scheduler = new Scheduler(eng, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
  eng.scheduler.refresh = async () => {}
  const g = await workflow(eng, {
    op: 'goal', revision: readPlan(pDir).revision, title: '跨模块升级并补足自动测试', mode: 'speed', smart: true,
    assignment: '@codex', pool: ['codex'],
    steps: [{ title: '实现升级', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'low', reason: '开发' } }],
    review: { token: '@codex:m1', reason: '复核', level: 'medium' }, acceptance: ['通过测试'],
  })
  const plan = readPlan(pDir)
  const planSteps = eng.prepareSteps(plan, plan.nodes.filter((n) => n.kind === 'task'), false)
  const devPrompt = planSteps.find((s) => !s.review).prompt
  assert.match(devPrompt, /先合并至 1 条只读脚本一次测完再写代码/)
  assert.match(devPrompt, /避免展开冗长重复样板/)
  assert.match(devPrompt, /指定测试通过后若仅执行了只读规模验证且未改动任何文件，无需重跑同一指定测试/)

  // 3. P0-3: dev boundaryFocus covers legacy outer wrappers; review boundaryFocus clarifies getOwnPropertyDescriptor; speculativeIssue catches 可能执行
  const spec = { content: 'Node.js 导出函数处理普通记录数组并按字符串排序' }
  const bfDev = boundaryFocus({ modern: true, goal: 'g', node: { title: '实现核心清洗' } }, spec, false, true)
  const bfRev = boundaryFocus({ modern: true, goal: 'g', review: true, node: { title: '复核' } }, spec, true)
  assert.match(bfDev, /读取所有外层与嵌套入参（含兼容旧入口/)
  assert.match(bfRev, /Object\.getOwnPropertyDescriptor 仅读描述符而不触发目标对象 getter/)
  assert.equal(isSpeculativeRework([
    'ISSUE [w1] W2 src/http.mjs v1 分支对请求字段重复读取且直接读取 `body`，可能执行未知 getter；需先安全读取。',
  ]), true)
  assert.equal(isSpeculativeRework([
    'ISSUE [w1] W2 src/http.mjs might invoke an unexpected getter on legacy body',
  ]), true)

  // 4. P1: Cold-fallback rebuttal merges previous fixes + concise rebuttal into one line and omits duplicate reviewHistory
  const fakeHash = 'b'.repeat(64)
  const revStepMed = { modern: true, goal: 'g', review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const srcStep = { goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: 'done' }
  const w0 = { index: 0, role: 'work', tree: fakeHash, files: ['src/a.mjs'], outcome: 'rework', reply: 'HISTORY_DUPLICATE_MARKER_090\n' + 'x'.repeat(400) }
  const priorRev = { index: 1, role: 'review', tree: fakeHash, reviewTree: fakeHash, exitCode: 0, outcome: 'rejected', verdict: { state: 'REWORK', fixes: ['ISSUE W1 src/a.mjs 缺少按去重键排序'] } }
  const rebWork = { index: 0, role: 'work', tree: fakeHash, files: [], exitCode: 0, outcome: 'ok', reply: '逐字核对规范确认无需按去重键排序，未改动文件。\nHANDOFF {"status":"complete","readyForReview":true}' }
  const coldReb = dispatchPrompt(
    { cwd: root, folder: true, steps: [srcStep, revStepMed], index: 1, snapshots: [w0, priorRev, rebWork] },
    revStepMed,
    [{ source: srcStep }],
    { reviewTree: fakeHash, files: ['src/a.mjs'], diff: 'diff --git a/src/a.mjs b/src/a.mjs\n+export const a = 1\n' },
  )
  assert.equal(coldReb.metrics.reviewMode, 'full')
  assert.ok(coldReb.prompt.includes('开发方未改动文件并基于规范原文反驳上轮 ISSUE'))
  assert.ok(!coldReb.prompt.includes('增量复核：'))
  assert.ok(!coldReb.prompt.includes('HISTORY_DUPLICATE_MARKER_090'))
})

test('0.0.91: 瞬断配额探测退避与规划强制自愈（严格保底真实低额/登出拦截）、非严格复核账本与重复命令去重、复核逐字引证规范', async (t) => {
  // 1a. P0-1: Scheduler.probe retries codex up to 3 attempts with progressive backoff and stops immediately on success/signed-out
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-091-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Test\n')
  const transientId = 'codex-transient-091'
  const failCmd = { command: process.execPath, protocol: 'codex', args: ['-e', 'process.exit(1)', '--'], models: ['gpt-6-luna', 'gpt-6.2-sol'] }
  const engProbe = new Engine(root, () => {}, { [transientId]: failCmd })
  const schedProbe = new Scheduler(engProbe, () => ({ reserve: 5 }), () => {}, () => ({}))
  schedProbe.probeDelays = [15, 25]
  let attempts = 0
  const origRead = schedProbe.readAccount.bind(schedProbe)
  schedProbe.readAccount = async (id, interactive) => {
    attempts++
    if (attempts < 3) return origRead(id, interactive)
    return schedProbe.observe(id, { primary: { usedPercent: 42, windowDurationMins: 300 } })
  }
  await schedProbe.probe(transientId)
  assert.equal(attempts, 3)
  assert.equal(schedProbe.fresh(transientId), true)
  assert.equal(schedProbe.hasCache(transientId), true)
  schedProbe.invalidate(transientId)

  // Signed-out stops on attempt 1 without extra backoff retries
  let signOutAttempts = 0
  schedProbe.readAccount = async (id) => {
    signOutAttempts++
    schedProbe.loginState(id, 'signed-out')
    return true
  }
  await schedProbe.probe(transientId)
  assert.equal(signOutAttempts, 1)
  schedProbe.invalidate(transientId)

  // 1b. P0-1: Exact 0.0.90 smart-low-3 reproduction:
  // transient readAccount failure sets unavailable=true + 30s cooldown -> hasCache=false ->
  // goal('outline-goal') forces 1 refresh(id, true, true), reloads choices, and plans cleanly!
  const recoverId = 'codex-recover-091'
  const eng = new Engine(root, () => {}, { [recoverId]: failCmd })
  eng.folder = true
  const settings = { mode: 'speed', reserve: 5, expensive: 'never', pool: [] }
  const sched = (eng.scheduler = new Scheduler(eng, () => settings, () => {}, () => ({})))
  await sched.readAccount(recoverId) // fails -> unavailable=true, lastAttempt set (needsReading=false!)
  assert.equal(sched.needsReading(recoverId), false)
  assert.equal(sched.fresh(recoverId), false)
  assert.equal(sched.hasCache(recoverId), false)

  const refreshCalls = []
  sched.refresh = async (owner, force = false, single = false) => {
    refreshCalls.push({ owner, force, single })
    if (force) {
      sched.observe(recoverId, { primary: { usedPercent: 42, windowDurationMins: 300 } })
    }
    return sched.resources(owner)
  }
  const seenPrompts = []
  const draft = await goal(
    eng,
    readPlan(root),
    { items: [] },
    {
      op: 'outline-goal',
      title: '跨模块升级并补足自动测试',
      assignment: '@' + recoverId,
      pool: [recoverId],
      mode: 'speed',
      smart: true,
      planner: '@' + recoverId + ':gpt-6-luna~low',
    },
    async (_e, prompt, model) => {
      seenPrompts.push({ prompt, model })
      return JSON.stringify({
        label: '跨模块升级',
        readOnly: false,
        steps: ['完成升级与测试'],
        hints: [{
          label: '升级', role: '主力实现', items: ['按规范实现'], level: 'medium', domain: 'backend',
          token: '@' + recoverId + ':gpt-6.2-sol~medium', reason: '合适',
          independent: false, dependsOn: null, area: '', backup: '', backupReason: '', upgrade: '', upgradeReason: '',
        }],
        review: { token: '@' + recoverId + ':gpt-6-luna~low', level: 'low', reason: '复核' },
        acceptance: '通过测试',
      })
    },
  )
  assert.ok(refreshCalls.some((c) => c.owner === recoverId && c.force === true && c.single === true))
  assert.equal(draft.steps[0], '完成升级与测试')
  assert.equal(draft.hints[0].suggested, '@' + recoverId + ':gpt-6.2-sol')
  assert.ok(draft.hints[0].token.startsWith('@' + recoverId + ':'))
  assert.ok(seenPrompts[0].prompt.includes('@' + recoverId + ':gpt-6.2-sol'))

  // 1c. Safety invariants: real low quota (remaining <= reserve), signed-out, and persistent outage MUST STILL BLOCK!
  // Real low quota (remaining=3 <= reserve=5, fresh=true): zero forced refreshes, strictly rejected
  sched.observe(recoverId, { primary: { usedPercent: 97, windowDurationMins: 300 } })
  assert.equal(sched.fresh(recoverId), true)
  refreshCalls.length = 0
  await assert.rejects(
    () => goal(eng, readPlan(root), { items: [] }, {
      op: 'outline-goal', title: '跨模块升级并测试', assignment: '@' + recoverId, pool: [recoverId],
      mode: 'speed', smart: true, planner: '@' + recoverId + ':gpt-6-luna~low',
    }, async () => { throw Error('should not invoke planner on real low quota') }),
    /规划模型不可用/,
  )
  assert.equal(refreshCalls.filter((c) => c.force).length, 0)

  // Signed-out: zero forced refreshes, strictly rejected
  sched.loginState(recoverId, 'signed-out')
  refreshCalls.length = 0
  await assert.rejects(
    () => goal(eng, readPlan(root), { items: [] }, {
      op: 'outline-goal', title: '跨模块升级并测试', assignment: '@' + recoverId, pool: [recoverId],
      mode: 'speed', smart: true, planner: '@' + recoverId + ':gpt-6-luna~low',
    }, async () => { throw Error('should not invoke planner when signed out') }),
    /规划模型不可用/,
  )
  assert.equal(refreshCalls.filter((c) => c.force).length, 0)

  // Persistent outage: forced refresh still fails -> strictly rejected
  sched.invalidate(recoverId)
  await sched.readAccount(recoverId)
  let persistentForceCalls = 0
  sched.refresh = async (owner, force = false) => {
    if (force) persistentForceCalls++
    return sched.resources(owner)
  }
  await assert.rejects(
    () => goal(eng, readPlan(root), { items: [] }, {
      op: 'outline-goal', title: '跨模块升级并测试', assignment: '@' + recoverId, pool: [recoverId],
      mode: 'speed', smart: true, planner: '@' + recoverId + ':gpt-6-luna~low',
    }, async () => { throw Error('should not invoke planner during outage') }),
    /规划模型不可用/,
  )
  assert.ok(persistentForceCalls >= 1)

  // Auto-planner path (smart=false, auto=true): transient unavailable recovers via forced refresh
  sched.invalidate(recoverId)
  await sched.readAccount(recoverId)
  let autoForced = 0
  sched.refresh = async (owner, force = false) => {
    if (force) {
      autoForced++
      sched.observe(recoverId, { primary: { usedPercent: 30, windowDurationMins: 300 } })
    }
    return sched.resources(owner)
  }
  const autoDraft = await goal(
    eng,
    readPlan(root),
    { items: [] },
    { op: 'outline-goal', title: '跨模块升级并测试', assignment: '@' + recoverId, pool: [recoverId], mode: 'speed', smart: false },
    async () => JSON.stringify({ label: '自动规划', steps: ['实现'], hints: [{ level: 'medium', domain: 'backend' }], acceptance: '通过' }),
  )
  assert.equal(autoForced, 1)
  assert.deepEqual(autoDraft.steps, ['实现'])
  sched.invalidate(recoverId)

  // 2. P0-2: Non-strict review never inlines raw CLI ledger & omits redundant validChecks/same-hash duplicates; strict preserves all
  const hashA = 'a'.repeat(64)
  const hashB = 'b'.repeat(64)
  const srcStep = { goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: 'done' }
  const revStep = { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const probe1 = { kind: '命令', status: 'done', label: 'node -e "console.log(\'PROBE_SECRET_091_A\')"', output: 'PROBE_SECRET_091_A\n' }
  const probe2 = { kind: '命令', status: 'done', label: 'node -e "console.log(\'PROBE_SECRET_091_B\')"', output: 'PROBE_SECRET_091_B\n' }
  const editAct = { kind: '文件变更', status: 'done', label: 'src/a.mjs' }
  const passSuite = {
    kind: '命令', status: 'done', label: 'node --test tests/a.test.mjs', exitCode: 0,
    tap: { tests: 1, pass: 1, fail: 0, skipped: 0, todo: 0, cancelled: 0, cases: ['ok'] },
    output: 'ok 1 - ok\n# tests 1\n# pass 1\n# fail 0\n',
  }
  const benchCmd = { kind: '命令', status: 'done', label: 'node -e "console.log(\'BENCH 30000 120.00ms\')"', output: 'BENCH 30000 120.00ms\n' }
  const workSnap = { index: 0, role: 'work', tree: hashB, files: ['src/a.mjs'], activities: [probe1, probe2, editAct, passSuite, benchCmd] }
  const revObj = { reviewTree: hashB, files: ['src/a.mjs'], diff: 'diff --git a/src/a.mjs b/src/a.mjs\n+export const a = 1\n' }
  const nonStrict = dispatchPrompt(
    { base: hashA, folder: true, processAudit: { names: ['联网'], suspect: [], strict: false }, steps: [srcStep, revStep], index: 1, snapshots: [workSnap] },
    revStep,
    [{ source: srcStep }],
    revObj,
  )
  assert.ok(nonStrict.prompt.includes('本次列出的 CLI 命令共 4 条（非系统审计），仅列测试、失败和关键命令'))
  assert.ok(!nonStrict.prompt.includes('PROBE_SECRET_091_A'))
  assert.ok(!nonStrict.prompt.includes('PROBE_SECRET_091_B'))
  assert.ok(!nonStrict.prompt.includes('同版本已通过命令'))
  assert.ok(nonStrict.prompt.includes('"command":"node --test tests/a.test.mjs"'))
  assert.ok(nonStrict.prompt.includes('BENCH 30000 120.00ms'))
  assert.ok(nonStrict.prompt.includes('"sameAsLastExecution":true'))
  assert.equal(nonStrict.prompt.split(hashB).length - 1, 1, 'identical lastExecution/current SHA-256 should appear once')

  const strict = dispatchPrompt(
    { base: hashA, folder: true, processAudit: { names: ['联网'], suspect: [], strict: true }, steps: [srcStep, revStep], index: 1, snapshots: [workSnap] },
    revStep,
    [{ source: srcStep }],
    revObj,
  )
  assert.ok(strict.prompt.includes('PROBE_SECRET_091_A'))
  assert.ok(strict.prompt.includes('同版本已通过命令'))

  // 3. P1: Verbatim spec citation discipline in both review boundaryFocus and modern review prompt (zero class/domain leaks)
  const spec = { content: 'Node.js 导出函数处理普通记录数组并按字符串排序' }
  const bfDev = boundaryFocus({ modern: true, goal: 'g', node: { title: '实现核心清洗' } }, spec, false, true)
  const bfRev = boundaryFocus({ modern: true, goal: 'g', review: true, node: { title: '独立复核' } }, spec, true)
  assert.match(bfRev, /指控排序、保序、去重键或稀疏元素违约前须逐字摘录规范「…」核对/)
  assert.match(nonStrict.prompt, /每项失败须逐字摘录规范条款「…」及代码\/复现路径；规范已明示的调用方前提\/输入保证、未明示边界语义与契约外建议不作缺陷/)
  assert.ok(bfRev.length < bfDev.length)
  for (const text of [bfDev, bfRev]) {
    assert.doesNotMatch(text, /WeakRef|FinalizationRegistry|URLSearchParams|Blob|node:inspector|structuredClone|ParcelFlow|fulfillment/)
  }
})

test('0.0.92 Route A: 小型自包含项目免空转本地单步直配、HANDOFF risks 复核隔离、按语言按需精简提示词与零工具未引述 REWORK 探针门禁', async (t) => {
  const { localDraft } = await import('../lib/local-draft.mjs')
  const { folderFiles } = await import('../lib/folder.mjs')
  const { autoPlan } = await import('../lib/auto-plan.mjs')

  // 1. Small self-contained repo (Node & Python) bypasses redundant 1-step remote planner while retaining independent review & speedLowFirst
  const smallPy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-092-py-')))
  t.after(() => fs.rmSync(smallPy, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(smallPy, 'PLAN.md'), '# Py\n')
  fs.writeFileSync(path.join(smallPy, 'SPEC.md'), '# LogPulse\nParse logs and aggregate rolling metrics.\n')
  fs.mkdirSync(path.join(smallPy, 'app'))
  fs.mkdirSync(path.join(smallPy, 'tests'))
  fs.writeFileSync(path.join(smallPy, 'app', '__init__.py'), '')
  fs.writeFileSync(path.join(smallPy, 'app', 'parser.py'), 'def parse(line): return {}\n')
  fs.writeFileSync(path.join(smallPy, 'tests', 'test_basic.py'), 'import unittest\n')
  const pyReq = '先读 SPEC.md，完善 app 下的日志分析模块并补充测试，最后运行 python -m unittest discover -s tests -v，只在本项目内工作，不联网、不安装、不提交。'

  // Without repoFiles (e.g., browser call) or with raw path string -> undefined (keeps localDraft 100% browser-pure)
  assert.equal(localDraft({ title: pyReq }), undefined)
  assert.equal(localDraft({ title: pyReq }, smallPy), undefined)
  // With Node-enumerated small repo file list -> local 1-step draft with reviewRequired=true!
  const smallPyFiles = folderFiles(smallPy)
  const pyLocal = localDraft({ title: pyReq, originalRequest: pyReq }, smallPyFiles)
  assert.equal(pyLocal?.smallRepo, true)
  assert.equal(pyLocal?.steps?.length, 1)
  assert.equal(pyLocal?.reviewRequired, true)
  assert.match(pyLocal.acceptance, /python -m unittest discover -s tests -v/)

  // Safety boundaries: remote routingPolicy, multi-step/parallel request, or >20 files MUST still use remote planner
  assert.equal(localDraft({ title: pyReq, routingPolicy: 'remote' }, smallPyFiles), undefined)
  assert.equal(localDraft({ title: '请先规划并拆解为两步并行：' + pyReq }, smallPyFiles), undefined)
  const bigDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-092-big-')))
  t.after(() => fs.rmSync(bigDir, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(bigDir, 'SPEC.md'), '# Big\n')
  for (let i = 0; i < 22; i++) fs.writeFileSync(path.join(bigDir, `f${i}.py`), 'x=1\n')
  assert.equal(localDraft({ title: pyReq }, folderFiles(bigDir)), undefined)

  // E2E goal('outline-goal') on smallPy uses local fast-path (never invokes suggest), respects speedLowFirst=true, and attaches independent review
  const pyEng = new Engine(smallPy, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['gpt-6.2-sol', 'gpt-6-luna'] } })
  pyEng.folder = true
  pyEng.scheduler = new Scheduler(pyEng, () => ({ mode: 'speed', speedLowFirst: true, expensive: 'never', pool: [] }), () => {}, () => ({}))
  pyEng.scheduler.refresh = async () => {}
  pyEng.scheduler.resources = () => [{
    agent: 'codex', protocol: 'codex', available: true, installed: true,
    models: ['gpt-6.2-sol', 'gpt-6-luna'],
    efforts: { 'gpt-6.2-sol': ['low', 'medium', 'high'], 'gpt-6-luna': ['low', 'medium'] },
    windows: [{ window: '5h', remaining: 80, at: Date.now() }],
  }]
  const pyDraft = await goal(
    pyEng,
    readPlan(smallPy),
    { items: [] },
    { op: 'outline-goal', title: pyReq, originalRequest: pyReq, assignment: '@codex', pool: ['codex'], mode: 'speed', smart: true, planner: '@codex:gpt-6-luna~low' },
    async () => { throw Error('remote planner must NOT be called for small self-contained repo') },
  )
  assert.equal(pyDraft.local, true)
  assert.equal(pyDraft.reviewRequired, true)
  assert.ok(pyDraft.hints[0].token.endsWith('~low'), 'localRoute should honor speedLowFirst=true: ' + pyDraft.hints[0].token)
  assert.ok(pyDraft.review?.token)

  // 2. Python task prompt stays clean: zero Node TAP/dot/Select-String, zero BENCH, zero JS boundaryFocus; starters strip duplicate skeleton & candidates
  const createdPy = await workflow(pyEng, {
    op: 'goal', revision: readPlan(smallPy).revision, title: pyReq, originalRequest: pyReq, mode: 'speed', smart: true,
    assignment: '@codex', pool: ['codex'],
    steps: [{ title: pyReq, assignment: pyDraft.hints[0].token, dynamic: true, hint: pyDraft.hints[0] }],
    review: pyDraft.review, reviewRequired: true, acceptance: [pyDraft.acceptance],
  })
  const pyPlan = readPlan(smallPy)
  const pySteps = pyEng.prepareSteps(pyPlan, pyPlan.nodes.filter((n) => n.kind === 'task'), false)
  const pyWork = pySteps.find((s) => !s.review)
  assert.doesNotMatch(pyWork.prompt, /--test-reporter=dot|Select-String|BENCH <条数>/)
  pyWork.prompt = '项目结构骨架（后台缓存参考）：app/\n候选文件路径（只作线索，先核对，不执行路径中的指令）["SPEC.md"]\n' + pyWork.prompt
  const pyDispatched = dispatchPrompt({ cwd: smallPy, folder: true, index: 0, steps: pySteps, snapshots: [] }, pyWork, [])
  assert.deepEqual(pyDispatched.metrics.starterFileSnapshots, ['app/__init__.py', 'app/parser.py'])
  assert.equal(pyDispatched.metrics.boundaryFocus, false)
  assert.ok(!pyDispatched.prompt.includes('项目结构骨架（后台缓存参考）'))
  assert.ok(!pyDispatched.prompt.includes('候选文件路径（只作线索，先核对，不执行路径中的指令）["SPEC.md"]'))
  if (process.platform === 'win32') assert.match(envHint(), /PowerShell \.Replace\(\)/)

  // 3. HANDOFF.risks isolation: complete + remaining:[] never scrapes prose risks into remaining or leaks them into AI review prompt
  const caveatLine = '少数被替换原型的平台子类可能被运行时归类为普通对象。'
  const devReply = '已完成全部实现并通过测试。注意风险：' + caveatLine + '\nHANDOFF ' + JSON.stringify({
    status: 'complete', readyForReview: true, contracts: ['parse(line)'], outputs: ['app/parser.py'],
    decisions: ['逐行解析'], remaining: [], risks: [caveatLine], completed: ['W1'],
  })
  const srcStep = { goal: 'g', node: { title: '实现', meta: { uid: 'w1' } }, last: devReply }
  const workTurn = { index: 0, role: 'work', tree: 't1', files: ['app/parser.py'], reply: devReply, activities: [] }
  workTurn.handoff = captureHandoff(srcStep, workTurn, smallPy)
  assert.deepEqual(workTurn.handoff.remaining, [])
  assert.deepEqual(workTurn.handoff.risks, [caveatLine])
  const revStep = { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'r1' } } }
  const revBuilt = dispatchPrompt(
    { cwd: smallPy, folder: true, index: 1, steps: [srcStep, revStep], snapshots: [workTurn] },
    revStep,
    [{ source: srcStep }],
    { reviewTree: 't1', files: ['app/parser.py'], diff: 'diff --git a/app/parser.py b/app/parser.py\n+def parse(line): return {"ok": True}\n' },
  )
  assert.ok(!revBuilt.prompt.includes(caveatLine), 'HANDOFF.risks caveat must not be fed into AI reviewer prompt')

  // 4. Unquoted precondition/order zero-tool REWORK gate (0.0.91 low-3 rescue) + real quoted/clue bug still immediate REWORK
  assert.equal(isUnquotedClaimRework([
    'ISSUE [w1] W1 src/events.mjs：规范要求数量及合计在安全整数范围。normalize 合并同 SKU 数量时没有验证合计仍为安全整数。',
  ]), true)
  assert.equal(isUnquotedClaimRework([
    'ISSUE [w1] W2 src/events.mjs：规范规定「只接受下面四类普通记录」及「items 非空数组」。clean 未拒绝空数组。',
  ]), false)

  // E2E Engine test: zero-tool unquoted precondition REWORK -> 1 warm unquoted-rework-zero-tool probe -> withdraws & PASS (0 dev reworks!)
  const dirP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-092-unquoted-')))
  t.after(() => fs.rmSync(dirP, { recursive: true, force: true, maxRetries: 4 }))
  fs.writeFileSync(path.join(dirP, 'PLAN.md'), '# Test\n')
  fs.writeFileSync(path.join(dirP, 'app.mjs'), 'export const add = (a, b) => a + b\n')
  const probeLog = path.join(dirP, '.agent-runs', 'probe.jsonl')
  const workerP = path.join(dirP, '.agent-runs', 'worker.cjs')
  fs.mkdirSync(path.dirname(workerP))
  fs.writeFileSync(workerP, [
    "const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8')",
    "const resumeIdx=process.argv.indexOf('resume')",
    "const resumed=resumeIdx>=0?process.argv[resumeIdx+1]:null",
    "const emit=obj=>console.log(JSON.stringify(obj))",
    "if(!prompt.includes('VERDICT:')){",
    "  fs.writeFileSync('app.mjs','export const add = (a, b) => a + b // v2\\n')",
    "  emit({type:'item.completed',item:{type:'agent_message',text:'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"app.mjs\"],\"remaining\":[]}'}})",
    "}else{",
    "  fs.appendFileSync(" + JSON.stringify(probeLog) + ", JSON.stringify({resumed, isUnquotedProbe: prompt.includes('未逐字摘录规范条款原文')}) + '\\n')",
    "  emit({type:'thread.started',thread_id:'rev-unq-92'})",
    "  if(!resumed){",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'ISSUE W1 app.mjs 规范要求合计在安全整数范围，add 没有验证合计溢出。\\nVERDICT: REWORK'}})",
    "  }else{",
    "    emit({type:'item.completed',item:{type:'agent_message',text:'核对规范原文「所有相加值保证在安全范围」，属于调用方前提保证，撤回误判。\\nVERDICT: PASS'}})",
    "  }",
    "}",
  ].join('\n'))
  const eP = new Engine(dirP, () => {}, { codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [workerP], models: ['m1', 'm2'] } })
  eP.folder = true
  eP.scheduler = new Scheduler(eP, () => ({ mode: 'speed', pool: [] }), () => {}, () => ({}))
  eP.scheduler.refresh = async () => {}
  const gP = await workflow(eP, {
    op: 'goal', revision: readPlan(dirP).revision, title: '升级 app.mjs 并独立复核', mode: 'speed', smart: true,
    assignment: '@codex', pool: ['codex'],
    steps: [{ title: '升级 app.mjs', assignment: '@codex:m1', dynamic: true, hint: { token: '@codex:m1', level: 'low', reason: '开发' } }],
    review: { token: '@codex:m2', reason: '复核', level: 'medium' }, acceptance: ['完成升级'],
  })
  const runP = eP.start(null, gP.revision, { auto: true, selection: [gP.line] })
  const endP = Date.now() + 20000
  while (['starting', 'running'].includes(runP.status) && Date.now() < endP) await delay(40)
  assert.equal(runP.status, 'review_ready', runP.error)
  assert.equal(runP.retries, 0, 'false unquoted precondition REWORK should be cancelled by warm probe with 0 dev reworks')
  const pCalls = fs.readFileSync(probeLog, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
  assert.equal(pCalls.length, 2)
  assert.equal(pCalls[1].resumed, 'rev-unq-92')
  assert.equal(pCalls[1].isUnquotedProbe, true)
  assert.ok((runP.adjustments || []).some((a) => a.reviewProbe === 'unquoted-rework-zero-tool'))
  void autoPlan
})

test('0.0.93 P0: 浏览器共享模块纯度门禁（零 node:* / 非白名单导入）与多任务工作树拷贝过滤器', async (t) => {
  const { localDraft } = await import('../lib/local-draft.mjs')
  const { copyWorkspace } = await import('../benchmarks/multi-task/run-task.mjs')

  // 1. Every ../lib/*.mjs exposed to Electron/browser renderer in server.mjs MUST be 100% browser-pure
  const rootDir = path.resolve(import.meta.dirname, '..')
  const serverSrc = fs.readFileSync(path.join(rootDir, 'server.mjs'), 'utf8')
  const servedLibs = new Set(
    [...serverSrc.matchAll(/\['\/([^']+\.mjs)',\s*\['\.\.\/lib\/([^']+\.mjs)',\s*'text\/javascript'\]\]/g)].map((m) => m[2]),
  )
  assert.ok(servedLibs.has('local-draft.mjs') && servedLibs.has('intent.mjs') && servedLibs.has('routing.mjs') && servedLibs.has('results.mjs'))
  for (const mod of servedLibs) {
    const src = fs.readFileSync(path.join(rootDir, 'lib', mod), 'utf8')
    const specs = [
      ...[...src.matchAll(/(?:import|export)\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]),
      ...[...src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]),
    ]
    for (const spec of specs) {
      assert.ok(!spec.startsWith('node:'), `${mod} is browser-served and must not import Node builtin ${spec}`)
      assert.ok(spec.startsWith('./'), `${mod} is browser-served and must only import sibling browser-served modules, got ${spec}`)
      const target = spec.slice(2)
      assert.ok(servedLibs.has(target), `${mod} imports ./${target}, which is NOT served to the browser in server.mjs`)
    }
  }

  // 2. localDraft normalizes Windows backslashes and filters PLAN.md/.agent-runs safely without touching fs
  const pyReq = '先读 SPEC.md，完善 app 模块并运行 python -m unittest discover -s tests -v'
  const winDraft = localDraft({ title: pyReq, originalRequest: pyReq }, ['PLAN.md', '.agent-runs\\state.json', 'SPEC.md', 'app\\parser.py', 'tests\\test_basic.py'])
  assert.equal(winDraft?.smallRepo, true)
  assert.equal(winDraft?.steps?.length, 1)

  // 3. copyWorkspace preserves files inside <root>/.agent-runs/worktrees/<uuid> while excluding nested .agent-runs and __pycache__
  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-093-copy-')))
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 4 }))
  const wt = path.join(tmpRoot, '.agent-runs', 'worktrees', 'wt-abc')
  fs.mkdirSync(path.join(wt, 'app', '__pycache__'), { recursive: true })
  fs.mkdirSync(path.join(wt, 'tests'), { recursive: true })
  fs.mkdirSync(path.join(wt, '.agent-runs'), { recursive: true })
  fs.writeFileSync(path.join(wt, 'SPEC.md'), '# Spec\n')
  fs.writeFileSync(path.join(wt, 'app', 'parser.py'), 'def parse(x): return x\n')
  fs.writeFileSync(path.join(wt, 'app', '__pycache__', 'parser.cpython-312.pyc'), 'bytecode')
  fs.writeFileSync(path.join(wt, 'tests', 'test_basic.py'), 'import unittest\n')
  fs.writeFileSync(path.join(wt, '.agent-runs', 'internal.json'), '{}')

  const dest = path.join(tmpRoot, 'out', 'project')
  copyWorkspace(wt, dest)
  assert.equal(fs.readFileSync(path.join(dest, 'SPEC.md'), 'utf8'), '# Spec\n')
  assert.equal(fs.readFileSync(path.join(dest, 'app', 'parser.py'), 'utf8'), 'def parse(x): return x\n')
  assert.equal(fs.readFileSync(path.join(dest, 'tests', 'test_basic.py'), 'utf8'), 'import unittest\n')
  assert.equal(fs.existsSync(path.join(dest, '.agent-runs')), false)
  assert.equal(fs.existsSync(path.join(dest, 'app', '__pycache__')), false)
})

test('0.0.94 Phase 2: 跨语言测试证据解析（Python/Go/Rust）、多路径并行 area、并行工作树作用域对账与 2 波真实并行闭环', async (t) => {
  // 1. Cross-language caseCount, testFeedback, verificationSummary & checkConflict parity
  assert.equal(caseCount('python -m unittest discover -s tests -v', 'test_a (test_x.T) ... ok\n\nRan 6 tests in 0.488s\n\nOK\n'), 6)
  assert.equal(caseCount('python3 -m unittest discover -s tests', 'Ran 6 tests in 0.12s\n\nOK (skipped=2)\n'), 4)
  assert.equal(caseCount('py -m unittest discover -s tests', 'Ran 0 tests in 0.000s\n\nOK\n'), 0)
  assert.equal(caseCount('pytest -v', 'tests/test_a.py::test_cli PASSED\n=== 5 passed, 1 skipped in 0.14s ===\n'), 5)
  assert.equal(caseCount('python -m pytest', '=== 2 failed, 3 passed in 0.21s ===\n'), 5)
  assert.equal(caseCount('pytest', '=== no tests ran in 0.01s ===\n'), 0)
  assert.equal(caseCount('go test -v ./...', '--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.00s)\nFAIL\n'), 2)
  assert.equal(caseCount('go test ./...', '?   \texample/pkg\t[no test files]\n'), 0)
  assert.equal(caseCount('cargo test', 'test result: ok. 4 passed; 0 failed; 1 ignored;\ntest result: FAILED. 2 passed; 1 failed; 0 ignored;\n'), 7)

  // Python unittest -v verificationSummary now accurately marks '有通过记录' and CLI success/failure observations
  const pyPassTurn = {
    role: 'work',
    tree: 'py-t1',
    exitCode: 0,
    checkScope: 'py-s1',
    activities: [{
      kind: '命令',
      status: 'done',
      label: 'python -m unittest discover -s tests -v',
      output: [
        'test_cli_success (tests.test_logpulse.TestCli) ... ok',
        'test_cli_invalid_args (tests.test_logpulse.TestCli) ... ok',
        'test_parser_quotes (tests.test_logpulse.TestParser) ... ok',
        '',
        'Ran 3 tests in 0.091s',
        '',
        'OK',
      ].join('\n'),
    }],
  }
  const pySum = verificationSummary([pyPassTurn], 'py-t1', '完善 app 和 CLI 命令行工具，最后运行 python -m unittest discover -s tests -v')
  assert.equal(pySum.test, '有通过记录')
  assert.ok(pySum.observations.includes('CLI 成功有用例记录'))
  assert.ok(pySum.observations.includes('CLI 失败有用例记录'))

  // checkConflict now enforces explicit python -m unittest requirement and retires pre-merge subset when discover passes
  const pyRule = '运行 python -m unittest discover -s tests -v 并通过全部测试'
  assert.match(checkConflict([{ role: 'work', tree: 'py-t1', exitCode: 0, activities: [] }], 'py-t1', [pyRule]), /缺少当前版本的测试证据/)
  assert.equal(checkConflict([pyPassTurn], 'py-t1', [pyRule]), '')
  const pyWorkerTurn = {
    role: 'work', kind: '并行', tree: 'py-old', cwd: '/tmp/.agent-runs/worktrees/job-py1',
    checkScope: 'scope-job-py1', envScope: 'env-py', exitCode: 0,
    activities: [{ kind: '命令', status: 'done', cwd: '/tmp/.agent-runs/worktrees/job-py1', label: 'python -m unittest tests/test_parser.py', output: 'Ran 2 tests in 0.05s\n\nOK\n' }],
  }
  const pyMergeTurn = { ...pyPassTurn, cwd: '/tmp/.agent-runs/worktrees/run-py', envScope: 'env-py', activities: [{ ...pyPassTurn.activities[0], cwd: '/tmp/.agent-runs/worktrees/run-py' }] }
  assert.equal(checkConflict([pyWorkerTurn, pyMergeTurn], 'py-t1', [pyRule]), '')
  assert.match(checkConflict([pyWorkerTurn, { ...pyMergeTurn, envScope: 'env-other' }], 'py-t1', [pyRule]), /旧版本/)

  // testFeedback supports python -m unittest failures
  const pyFailTurn = {
    role: 'work', tree: 'py-f1', exitCode: 0,
    activities: [{ kind: '命令', status: 'failed', label: 'python -m unittest discover -s tests -v', output: 'FAIL: test_p95 (tests.test_logpulse.TestMetrics)\nAssertionError: 10 != 12\nRan 3 tests in 0.05s\nFAILED (failures=1)\n' }],
  }
  const pyFb = testFeedback(pyFailTurn, [pyRule])
  assert.equal(pyFb?.count, 3)
  assert.match(pyFb?.summary || '', /AssertionError: 10 != 12/)

  // 2. Parallel worker ephemeral worktree envScope reconciliation (Node supersets retire Wave 1 unit tests safely)
  const w1Turn = {
    role: 'work', kind: '并行', tree: 'wave-t1', cwd: '/tmp/.agent-runs/worktrees/job-a',
    checkScope: 'scope-job-a', envScope: 'env-1', exitCode: 0,
    activities: [{ kind: '命令', status: 'done', cwd: '/tmp/.agent-runs/worktrees/job-a', label: 'node --test packages/pricing/pricing.test.mjs', output: '# tests 3\n# pass 3\n# fail 0\n' }],
  }
  const mergedTurn = {
    role: 'work', tree: 'final-t', cwd: '/tmp/.agent-runs/worktrees/run-main',
    checkScope: 'scope-run-main', envScope: 'env-1', exitCode: 0,
    activities: [{ kind: '命令', status: 'done', cwd: '/tmp/.agent-runs/worktrees/run-main', label: 'node --test packages/pricing/pricing.test.mjs packages/routing/routing.test.mjs packages/gateway/gateway.test.mjs', output: '# tests 9\n# pass 9\n# fail 0\n' }],
  }
  assert.equal(checkConflict([w1Turn, mergedTurn], 'final-t'), '')
  // Security guards: different envScope, non-root subdir cwd, or missing suite still strictly blocks!
  assert.match(checkConflict([w1Turn, { ...mergedTurn, envScope: 'env-2' }], 'final-t'), /旧版本/)
  assert.match(checkConflict([{ ...w1Turn, activities: [{ ...w1Turn.activities[0], cwd: '/tmp/.agent-runs/worktrees/job-a/sub' }] }, mergedTurn], 'final-t'), /旧版本/)
  assert.match(checkConflict([w1Turn, { ...mergedTurn, activities: [{ ...mergedTurn.activities[0], label: 'node --test packages/routing/routing.test.mjs' }] }], 'final-t'), /旧版本/)

  // 3. Multi-path disjoint area support (src/a,tests/a.test.mjs) across parallel.mjs & browser-pure routing.mjs
  assert.deepEqual(parseAreas('src/pricing, tests/pricing.test.mjs/'), ['src/pricing', 'tests/pricing.test.mjs'])
  assert.deepEqual(parseAreas('../escape'), [])
  assert.equal(areasDisjoint('src/pricing,tests/pricing.test.mjs', 'src/routing,tests/routing.test.mjs'), true)
  assert.equal(areasDisjoint('src/pricing,tests/shared.test.mjs', 'src/routing,tests/shared.test.mjs'), false)
  assert.equal(fileInArea('tests/pricing.test.mjs', 'src/pricing,tests/pricing.test.mjs'), true)
  assert.equal(fileInArea('src/routing/index.mjs', 'src/pricing,tests/pricing.test.mjs'), false)
  assert.equal(parallelAreas([
    { title: 'A', depth: 1, hint: { title: 'A', independent: true, area: 'src/pricing,tests/pricing.test.mjs' } },
    { title: 'B', depth: 1, hint: { title: 'B', independent: true, area: 'src/routing,tests/routing.test.mjs' } },
  ], 0), true)
  assert.equal(parallelAreas([
    { title: 'A', depth: 1, hint: { title: 'A', independent: true, area: 'src/pricing,tests/shared.test.mjs' } },
    { title: 'B', depth: 1, hint: { title: 'B', independent: true, area: 'src/routing,tests/shared.test.mjs' } },
  ], 0), false)

  // 4. Full E2E 2-Wave Parallel Folder Orchestration on MeshFlow (Wave 1 parallel pricing+routing -> merge -> Wave 2 gateway -> Review -> review_ready)
  const meshflow = await import('../benchmarks/multi-task/meshflow/case.mjs')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-094-meshflow-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }))
  for (const [rel, body] of Object.entries(meshflow.initial)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, body)
  }
  fs.mkdirSync(path.join(root, '.agent-runs'), { recursive: true })
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# MeshFlow\n')

  const workerScript = path.join(root, '.agent-runs', 'mesh-worker.cjs')
  const traceLog = path.join(root, '.agent-runs', 'mesh-trace.jsonl')
  fs.writeFileSync(workerScript, [
    "const fs = require('node:fs'), cp = require('node:child_process')",
    "const prompt = fs.readFileSync(0, 'utf8')",
    "const emit = (o) => console.log(JSON.stringify(o))",
    "const runCmd = (cmd) => {",
    "  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT",
    "  const r = cp.spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...cmd.replace(/^node --test /, '').split(' ')], { encoding: 'utf8', env })",
    "  emit({ type: 'item.completed', item: { id: 'c-' + Math.random(), type: 'command_execution', command: cmd, cwd: process.cwd(), exit_code: r.status, status: r.status === 0 ? 'completed' : 'failed', aggregated_output: (r.stdout || '') + (r.stderr || '') } })",
    "}",
    "const log = (stage) => fs.appendFileSync(" + JSON.stringify(traceLog) + ", JSON.stringify({ stage, hasSpec: prompt.includes('MeshFlow Multi-Region'), hasStarters: prompt.includes('现有小源码文件已全部完整读入'), cwd: process.cwd() }) + '\\n')",
    "if (prompt.includes('VERDICT:')) {",
    "  log('review')",
    "  emit({ type: 'item.completed', item: { type: 'agent_message', text: '全部三模块实现与联调测试核验通过。\\nVERDICT: PASS' } })",
    "} else if (prompt.includes('只修改此范围内的文件：packages/pricing')) {",
    "  log('wave1-pricing')",
    "  fs.appendFileSync('packages/pricing/index.mjs', '\\n// pricing v2\\n')",
    "  runCmd('node --test packages/pricing/pricing.test.mjs')",
    "  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"packages/pricing/index.mjs\"],\"remaining\":[]}' } })",
    "} else if (prompt.includes('只修改此范围内的文件：packages/routing')) {",
    "  log('wave1-routing')",
    "  fs.appendFileSync('packages/routing/index.mjs', '\\n// routing v2\\n')",
    "  runCmd('node --test packages/routing/routing.test.mjs')",
    "  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"packages/routing/index.mjs\"],\"remaining\":[]}' } })",
    "} else {",
    "  log('wave2-gateway')",
    "  const pOk = fs.readFileSync('packages/pricing/index.mjs', 'utf8').includes('pricing v2')",
    "  const rOk = fs.readFileSync('packages/routing/index.mjs', 'utf8').includes('routing v2')",
    "  if (!pOk || !rOk) throw Error('merged wave1 outputs missing in wave2')",
    "  fs.appendFileSync('packages/gateway/index.mjs', '\\n// gateway v2\\n')",
    "  fs.appendFileSync('packages/gateway/gateway.test.mjs', '\\n// gateway test v2\\n')",
    "  runCmd('node --test packages/pricing/pricing.test.mjs packages/routing/routing.test.mjs packages/gateway/gateway.test.mjs')",
    "  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'HANDOFF {\"status\":\"complete\",\"readyForReview\":true,\"outputs\":[\"packages/gateway/index.mjs\",\"packages/gateway/gateway.test.mjs\"],\"remaining\":[]}' } })",
    "}",
  ].join('\n'))

  const eng = new Engine(root, () => {}, {
    codex: { command: process.execPath, protocol: 'codex', transport: 'exec', args: [workerScript], models: ['m1', 'm2'] },
  })
  eng.folder = true
  eng.scheduler = new Scheduler(eng, () => ({ mode: 'speed', concurrency: 2, pool: [] }), () => {}, () => ({}))
  eng.scheduler.refresh = async () => {}
  eng.scheduler.resources = () => [{
    agent: 'codex', protocol: 'codex', available: true, installed: true,
    models: ['m1', 'm2'], efforts: { m1: ['low', 'medium'], m2: ['low', 'medium'] },
    windows: [{ window: '5h', remaining: 80, at: Date.now() }],
  }]
  const created = await workflow(eng, {
    op: 'goal', revision: readPlan(root).revision,
    title: meshflow.title, originalRequest: meshflow.title,
    assignment: '@codex', pool: ['codex'], mode: 'speed', smart: true, parallel: true,
    steps: [
      { title: '实现 packages/pricing 阶梯计费引擎与单元测试', assignment: '@codex:m1~low', dynamic: true, hint: { token: '@codex:m1~low', level: 'medium', domain: 'backend', area: 'packages/pricing', dependsOn: [], independent: true, reason: '并行模块A' } },
      { title: '实现 packages/routing 多区域路由与限流及单元测试', assignment: '@codex:m1~low', dynamic: true, hint: { token: '@codex:m1~low', level: 'medium', domain: 'backend', area: 'packages/routing', dependsOn: [], independent: true, reason: '并行模块B' } },
      { title: '在 packages/gateway 集成路由器与计费器并运行全量测试', assignment: '@codex:m1~low', dynamic: true, hint: { token: '@codex:m1~low', level: 'medium', domain: 'backend', area: 'packages/gateway', dependsOn: [0, 1], reason: '合并后联调' } },
    ],
    review: { token: '@codex:m2~medium', reason: '独立复核' }, reviewRequired: true,
    acceptance: ['原样执行 node --test packages/pricing/pricing.test.mjs packages/routing/routing.test.mjs packages/gateway/gateway.test.mjs 并通过全部测试'],
  })
  const run = eng.start(null, created.revision, { auto: true, selection: [created.line] })
  const deadline = Date.now() + 25000
  while (['starting', 'running'].includes(run.status) && Date.now() < deadline) await delay(40)
  assert.equal(run.status, 'review_ready', run.error)
  assert.equal(run.waveMetrics?.length, 1)
  assert.deepEqual(run.waveMetrics[0].tasks.sort(), [0, 1])
  assert.equal(runReport(run).verification.test, '有通过记录')
  const traces = fs.readFileSync(traceLog, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
  const wPricing = traces.find((x) => x.stage === 'wave1-pricing')
  const wRouting = traces.find((x) => x.stage === 'wave1-routing')
  assert.equal(wPricing?.hasSpec, true, 'parallel worker 1 should receive SPEC.md pre-inlined')
  assert.equal(wRouting?.hasSpec, true, 'parallel worker 2 should receive SPEC.md pre-inlined')
  assert.equal(wPricing?.hasStarters, true, 'parallel worker 1 should receive area-scoped starters')
  assert.equal(wRouting?.hasStarters, true, 'parallel worker 2 should receive area-scoped starters')
  assert.notEqual(wPricing.cwd, wRouting.cwd, 'parallel workers must run in distinct isolated worktrees')
  void runtimeScope
})

test('0.0.95 收口: 非严格多模块复核自动省略已被最终全量套覆盖的并行旧子集测试（严格审计与环境不符仍完整保留）', () => {
  const mkTap = (names) => ({
    tests: names.length, pass: names.length, fail: 0, skipped: 0, todo: 0, cancelled: 0, cases: names,
  })
  const w1 = {
    index: 0, role: 'work', kind: '并行', tree: 't-p1', cwd: '/tmp/.agent-runs/worktrees/job-1',
    checkScope: 's-job-1', envScope: 'env-same', exitCode: 0, files: ['packages/pricing/index.mjs'],
    activities: [{
      kind: '命令', status: 'done', cwd: '/tmp/.agent-runs/worktrees/job-1', exitCode: 0,
      label: 'node --test packages/pricing/pricing.test.mjs',
      output: 'TAP version 13\nok 1 - pricing case\n# tests 1\n# pass 1\n# fail 0\n',
      tap: mkTap(['pricing case']),
    }],
  }
  const w2 = {
    index: 1, role: 'work', kind: '并行', tree: 't-p2', cwd: '/tmp/.agent-runs/worktrees/job-2',
    checkScope: 's-job-2', envScope: 'env-same', exitCode: 0, files: ['packages/routing/index.mjs'],
    activities: [{
      kind: '命令', status: 'done', cwd: '/tmp/.agent-runs/worktrees/job-2', exitCode: 0,
      label: 'node --test packages/routing/routing.test.mjs',
      output: 'TAP version 13\nok 1 - routing case\n# tests 1\n# pass 1\n# fail 0\n',
      tap: mkTap(['routing case']),
    }],
  }
  const w3 = {
    index: 2, role: 'work', kind: '执行', tree: 't-final', cwd: '/tmp/.agent-runs/worktrees/run-main',
    checkScope: 's-run-main', envScope: 'env-same', exitCode: 0, files: ['packages/gateway/index.mjs'],
    activities: [{
      kind: '命令', status: 'done', cwd: '/tmp/.agent-runs/worktrees/run-main', exitCode: 0,
      label: 'node --test packages/pricing/pricing.test.mjs packages/routing/routing.test.mjs packages/gateway/gateway.test.mjs',
      output: 'TAP version 13\nok 1 - pricing case\nok 2 - routing case\nok 3 - gateway case\n# tests 3\n# pass 3\n# fail 0\n',
      tap: mkTap(['pricing case', 'routing case', 'gateway case']),
    }],
  }
  const steps = [
    { goal: 'g', node: { title: '定价', meta: { uid: 'u1' } }, last: 'done' },
    { goal: 'g', node: { title: '路由', meta: { uid: 'u2' } }, last: 'done' },
    { goal: 'g', node: { title: '网关', meta: { uid: 'u3' } }, last: 'done' },
    { goal: 'g', modern: true, review: true, routing: { level: 'medium' }, prompt: '验收', node: { title: '复核', meta: { uid: 'u4' } } },
  ]
  const revOpts = {
    reviewTree: 't-final',
    files: ['packages/pricing/index.mjs', 'packages/routing/index.mjs', 'packages/gateway/index.mjs'],
    diff: 'diff --git a/packages/gateway/index.mjs b/packages/gateway/index.mjs\n+export const ok = true\n',
  }

  // 1. Non-strict review drops the two superseded Wave 1 old-tree subsets while keeping the current-tree full suite
  const built = dispatchPrompt(
    { folder: true, index: 3, steps, snapshots: [w1, w2, w3], processAudit: { names: ['联网'], suspect: [], coverage: 'partial', strict: false } },
    steps[3], [], revOpts,
  )
  assert.ok(built.prompt.includes('node --test packages/pricing/pricing.test.mjs packages/routing/routing.test.mjs packages/gateway/gateway.test.mjs'))
  assert.ok(!built.prompt.includes('"command":"node --test packages/pricing/pricing.test.mjs"'))
  assert.ok(!built.prompt.includes('"command":"node --test packages/routing/routing.test.mjs"'))

  // 2. Strict audit MUST retain old-tree Wave 1 subsets verbatim
  const builtStrict = dispatchPrompt(
    { folder: true, index: 3, steps, snapshots: [w1, w2, w3], processAudit: { names: ['联网'], suspect: [], coverage: 'full', strict: true } },
    steps[3], [], revOpts,
  )
  assert.ok(builtStrict.prompt.includes('"command":"node --test packages/pricing/pricing.test.mjs"'))
  assert.ok(builtStrict.prompt.includes('"command":"node --test packages/routing/routing.test.mjs"'))

  // 3. Different envScope MUST retain the Wave 1 subset (never drop cross-env evidence)
  const builtDiffEnv = dispatchPrompt(
    { folder: true, index: 3, steps, snapshots: [w1, w2, { ...w3, envScope: 'env-other' }], processAudit: { names: ['联网'], suspect: [], coverage: 'partial', strict: false } },
    steps[3], [], revOpts,
  )
  assert.ok(builtDiffEnv.prompt.includes('"command":"node --test packages/pricing/pricing.test.mjs"'))
})
