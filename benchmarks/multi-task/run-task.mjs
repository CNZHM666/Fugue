import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { currentBuild } from '../../lib/build-id.mjs'
import { Engine } from '../../lib/engine.mjs'
import { Scheduler } from '../../lib/scheduler.mjs'
import { readPlan } from '../../lib/outline.mjs'
import { workflow } from '../../lib/workflow.mjs'
import { autoPlan } from '../../lib/auto-plan.mjs'
import { localDraft } from '../../lib/local-draft.mjs'
import { folderFiles } from '../../lib/folder.mjs'
import { dispatchPrompt } from '../../lib/handoff.mjs'
import { estimate } from '../../lib/context-budget.mjs'
import { catalog } from '../../lib/planning.mjs'
import { readLimits } from '../../lib/models.mjs'
import { runReport } from '../../lib/report.mjs'
import * as quickfix from './quickfix/case.mjs'
import * as taskflow from './taskflow/case.mjs'
import * as logpulse from './logpulse/case.mjs'
import * as meshflow from './meshflow/case.mjs'

const TASKS = { quickfix, taskflow, logpulse, meshflow }
const modeArg = process.argv[2]

function materialize(task) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `fugue-${task.name}-`)))
  for (const [rel, body] of Object.entries(task.initial)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, body)
  }
  fs.mkdirSync(path.join(root, '.agent-runs'), { recursive: true })
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Benchmark\n')
  return root
}

export function copyWorkspace(srcBase, destDir) {
  const resolvedBase = path.resolve(srcBase)
  fs.cpSync(resolvedBase, destDir, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(resolvedBase, src).replaceAll('\\', '/')
      if (!rel || rel === '.') return true
      const parts = rel.split('/')
      return !parts.includes('.agent-runs') && !parts.includes('__pycache__')
    },
  })
}

function parseJsonSafe(raw) {
  try {
    return JSON.parse(raw || '{}')
  } catch (err) {
    return { parseError: err.message, stdout: String(raw || '').slice(0, 1000) }
  }
}

function gradeTask(taskName, dir) {
  if (taskName === 'quickfix' || taskName === 'taskflow' || taskName === 'meshflow') {
    const r = spawnSync(process.execPath, [path.join(import.meta.dirname, taskName, 'grade.mjs'), dir], { encoding: 'utf8' })
    return { exitCode: r.status, report: parseJsonSafe(r.stdout), stderr: r.stderr }
  }
  const r = spawnSync('python', [path.join(import.meta.dirname, 'logpulse', 'grade.py'), dir], { encoding: 'utf8' })
  const out = parseJsonSafe(r.stdout)
  const allowed = new Set(logpulse.allowedFiles)
  const outOfScope = []
  for (const [rel, orig] of Object.entries(logpulse.initial)) {
    if (allowed.has(rel)) continue
    const full = path.join(dir, rel)
    if (!fs.existsSync(full) || fs.readFileSync(full, 'utf8') !== orig) outOfScope.push(rel)
  }
  return { exitCode: r.status || (outOfScope.length ? 1 : 0), report: { ...out, outOfScope }, stderr: r.stderr }
}

const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))

if (isMain && modeArg === '--dry-run') {
  const summary = []
  const pfPath = path.resolve(import.meta.dirname, '../../out/benchmarks/0.0.91/fulfillment/shipping/case.mjs')
  const allTasks = { ...TASKS }
  if (fs.existsSync(pfPath)) {
    const pf = await import('file:///' + pfPath.replaceAll('\\', '/'))
    allTasks.parcelflow = { name: 'parcelflow', title: pf.title, initial: pf.initial }
  }
  for (const [key, task] of Object.entries(allTasks)) {
    const root = materialize(task)
    try {
      // 1. Starter tests pass, external grade fails (proves non-trivial benchmark)
      const baseCmd = key === 'logpulse'
        ? spawnSync('python', ['-m', 'unittest', 'discover', '-s', 'tests', '-v'], { cwd: root, encoding: 'utf8' })
        : key === 'quickfix' || key === 'taskflow'
          ? spawnSync(process.execPath, ['--test', 'tests/existing.test.mjs'], { cwd: root, encoding: 'utf8' })
          : key === 'meshflow'
            ? spawnSync(process.execPath, ['--test', 'packages/pricing/pricing.test.mjs', 'packages/routing/routing.test.mjs', 'packages/gateway/gateway.test.mjs'], { cwd: root, encoding: 'utf8' })
            : spawnSync(process.execPath, ['--test', 'tests/legacy.test.mjs'], { cwd: root, encoding: 'utf8' })
      const preGrade = key === 'parcelflow' ? { report: { passed: 6, total: 684 } } : gradeTask(key, root)

      // 2. Check localDraft + prompt metrics (zero model quota!)
      const local = localDraft({ title: task.title, originalRequest: task.title }, folderFiles(root))
      if (key === 'meshflow') {
        // Multi-module parallel task MUST NOT collapse to local 1-step fast-path
        const { readyWave } = await import('../../lib/parallel.mjs')
        const eng = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['gpt-6.2-sol', 'gpt-6-luna'] } })
        eng.folder = true
        eng.scheduler = new Scheduler(eng, () => ({ mode: 'speed', speedLowFirst: true, expensive: 'never', pool: [], concurrency: 2 }), () => {}, () => ({}))
        eng.scheduler.refresh = async () => {}
        eng.scheduler.resources = () => [{
          agent: 'codex', protocol: 'codex', available: true, installed: true,
          models: ['gpt-6.2-sol', 'gpt-6-luna'],
          efforts: { 'gpt-6.2-sol': ['low', 'medium', 'high'], 'gpt-6-luna': ['low', 'medium'] },
          windows: [{ window: '5h', remaining: 80, at: Date.now() }],
        }]
        await workflow(eng, {
          op: 'goal', revision: readPlan(root).revision,
          title: task.title, originalRequest: task.title,
          assignment: '@codex', pool: ['codex'], mode: 'speed', smart: true, parallel: true,
          steps: [
            { title: '实现 packages/pricing 阶梯计费引擎与单元测试', assignment: '@codex:gpt-6.2-sol~low', dynamic: true, hint: { token: '@codex:gpt-6.2-sol~low', level: 'medium', domain: 'backend', area: 'packages/pricing', dependsOn: [], independent: true } },
            { title: '实现 packages/routing 权重路由、熔断器与令牌桶及单元测试', assignment: '@codex:gpt-6.2-sol~low', dynamic: true, hint: { token: '@codex:gpt-6.2-sol~low', level: 'medium', domain: 'backend', area: 'packages/routing', dependsOn: [], independent: true } },
            { title: '在 packages/gateway 集成路由器、计费器与 HTTP 服务并运行全量测试', assignment: '@codex:gpt-6.2-sol~low', dynamic: true, hint: { token: '@codex:gpt-6.2-sol~low', level: 'medium', domain: 'backend', area: 'packages/gateway', dependsOn: [0, 1] } },
          ],
          review: { token: '@codex:gpt-6-luna~medium', reason: '独立复核' }, reviewRequired: true,
          acceptance: ['原样执行 node --test packages/pricing/pricing.test.mjs packages/routing/routing.test.mjs packages/gateway/gateway.test.mjs 并全部通过'],
        })
        const plan = readPlan(root)
        const steps = eng.prepareSteps(plan, plan.nodes.filter((n) => n.kind === 'task'), false)
        const wave = readyWave({ folder: true, index: 0, steps }, 2)
        const p0 = dispatchPrompt({ cwd: root, folder: true, index: 0, steps, snapshots: [] }, steps[0], [])
        const p1 = dispatchPrompt({ cwd: root, folder: true, index: 1, steps, snapshots: [] }, steps[1], [])
        summary.push({
          task: key,
          starterTestsPass: baseCmd.status === 0,
          preGradePassed: `${preGrade.report.passed}/${preGrade.report.total}`,
          localFastPath: !!local?.smallRepo,
          parallelWave0: wave,
          wave0Contracts: [p0.metrics.contractFile, p1.metrics.contractFile],
          wave0Starters: [p0.metrics.starterFileSnapshots || [], p1.metrics.starterFileSnapshots || []],
          wave0PromptTokens: [p0.metrics.estimatedTokens, p1.metrics.estimatedTokens],
        })
        continue
      }
      const eng = new Engine(root, () => {}, { codex: { protocol: 'codex', command: process.execPath, models: ['gpt-6.2-sol', 'gpt-6-luna'] } })
      eng.folder = true
      eng.scheduler = new Scheduler(eng, () => ({ mode: 'speed', speedLowFirst: true, expensive: 'never', pool: [] }), () => {}, () => ({}))
      eng.scheduler.refresh = async () => {}
      eng.scheduler.resources = () => [{
        agent: 'codex', protocol: 'codex', available: true, installed: true,
        models: ['gpt-6.2-sol', 'gpt-6-luna'],
        efforts: { 'gpt-6.2-sol': ['low', 'medium', 'high'], 'gpt-6-luna': ['low', 'medium'] },
        windows: [{ window: '5h', remaining: 80, at: Date.now() }],
      }]
      const draft = await workflow(eng, {
        op: 'outline-goal', revision: readPlan(root).revision,
        title: task.title, originalRequest: task.title,
        assignment: '@codex', pool: ['codex'], mode: 'speed', smart: true, planner: '@codex:gpt-6-luna~low',
      })
      await workflow(eng, {
        op: 'goal', revision: readPlan(root).revision,
        title: task.title, originalRequest: task.title,
        assignment: '@codex', pool: ['codex'], mode: 'speed', smart: true,
        steps: [{ title: draft.steps[0], assignment: draft.hints[0].token, dynamic: true, hint: draft.hints[0] }],
        review: draft.review, reviewRequired: draft.reviewRequired, acceptance: [draft.acceptance],
      })
      const plan = readPlan(root)
      const steps = eng.prepareSteps(plan, plan.nodes.filter((n) => n.kind === 'task'), false)
      const workStep = steps.find((s) => !s.review)
      const built = dispatchPrompt({ cwd: root, folder: true, index: 0, steps, snapshots: [] }, workStep, [])
      const stripped = built.prompt
        .replace(/\{"file":"SPEC\.md"[^\n]*\}/g, '<SPEC>')
        .replace(/当前工作区现有小源码文件已全部完整读入[^\n]*\n\[\{[^\n]*\}\]/g, '<STARTERS>')
        .replace(/\{"file":"tests\/[^\n]*\}/g, '<TEST>')
      const prohibitions = (stripped.match(/不得|禁止|严禁|不要|勿|不可|切勿|避免/g) || []).length
      summary.push({
        task: key,
        starterTestsPass: baseCmd.status === 0,
        preGradePassed: `${preGrade.report.passed}/${preGrade.report.total}`,
        localFastPath: !!local?.smallRepo && !!draft.local,
        reviewRequired: !!draft.reviewRequired,
        workToken: draft.hints[0].token,
        starterFilesInlined: built.metrics.starterFileSnapshots || [],
        boundaryFocus: built.metrics.boundaryFocus,
        hasNodeTapNoise: /--test-reporter=dot|Select-String/.test(built.prompt),
        hasBenchNoise: /BENCH <条数>/.test(built.prompt),
        totalPromptTokens: built.metrics.estimatedTokens,
        orchestrationRuleTokens: estimate(stripped),
        prohibitions,
      })
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 })
    }
  }
  console.log(JSON.stringify(summary, null, 2))
  process.exit(0)
}

if (isMain && modeArg === '--live') {
  process.env.FUGUE_ALLOWED_MODELS = 'gpt-6-luna,gpt-6.1-sol,gpt-6.2-sol'
  delete process.env.FUGUE_LOW_COST_TEST
  const taskName = process.argv[3]
  const tier = process.argv[4] || 'low'
  const outDir = path.resolve(process.argv[5] || path.join(import.meta.dirname, 'out', `${taskName}-${tier}`))
  const policyArg = process.argv.find((a) => a.startsWith('--policy='))?.split('=')[1] || 'adaptive'
  const task = TASKS[taskName]
  if (!task || !/^(?:low|med)$/.test(tier)) throw Error('Usage: node run-task.mjs --live <quickfix|taskflow|logpulse|meshflow> <low|med> <outDir> [--policy=adaptive|strict]')
  if (fs.existsSync(outDir)) throw Error('Output dir already exists: ' + outDir)
  const speedLowFirst = tier === 'low'
  const planner = '@codex:gpt-6-luna~low'
  const devToken = '@codex:gpt-6.2-sol~' + (speedLowFirst ? 'low' : 'medium')
  const root = materialize(task)
  fs.mkdirSync(outDir, { recursive: true })
  const available = async () => {
    const v = await readLimits('codex', {}, root)
    const raw = [v?.primary, v?.secondary]
    return { time: Date.now(), remaining: raw.map((w) => (Number.isFinite(w?.usedPercent) ? 100 - w.usedPercent : null)) }
  }
  const before = await available()
  const result = { buildId: currentBuild(), task: taskName, tier, speedLowFirst, before: before.remaining, start: Date.now(), turns: [] }
  let run
  const engine = new Engine(root, () => {}, {})
  engine.folder = true
  engine.projectToken = () => devToken
  engine.scheduler = new Scheduler(engine, () => ({
    planner, mode: 'speed', speedLowFirst, expensive: 'never', pool: [], autoExecute: true, concurrency: 2, reserve: 5, failover: 'pause', relay: {},
  }))
  try {
    await engine.scheduler.probe('codex')
    result.available = catalog(engine.scheduler.resources('codex')).map((x) => x.token)
    result.start = Date.now()
    const revision = readPlan(root).revision
    const start = (created) => {
      run = engine.start(null, created.revision, { auto: true, selection: [created.line], submittedAt: result.start })
      return run
    }
    const pinnedWorkflow = (e, req, ticket) => {
      if (req.op !== 'goal') return workflow(e, req, ticket)
      const steps = req.steps.map((s) => ({ ...s, assignment: devToken, hint: { ...s.hint, token: devToken, backup: undefined, upgrade: undefined } }))
      const review = { token: planner, reason: req.review?.reason || '按规则独立复核' }
      const { reviewChosen, reviewer, ...rest } = req
      return workflow(e, { ...rest, steps, review, reviewRequired: policyArg === 'strict' }, ticket)
    }
    const draft = { title: task.title, originalRequest: task.title, assignment: '@codex', plannerChoice: planner, mode: 'speed', retry: true, usageId: randomUUID() }
    const res = await autoPlan(engine, { draft, revision }, { auto: true }, { workflow: pinnedWorkflow, start, notify: (p) => console.log('[phase]', p) })
    if (res.error) throw Error(res.error)
    const until = Date.now() + 900000
    while (['running', 'starting', 'needs_approval'].includes(run.status)) {
      if (run.status === 'needs_approval' || Date.now() > until) {
        engine.action(run.id, 'stop')
        await delay(1000)
        break
      }
      await delay(350)
    }
    result.status = run.status
    result.error = run.verificationIssue || run.error || undefined
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  } finally {
    result.elapsed = Date.now() - result.start
    result.plannerTurns = engine.scheduler.planSamples().length
    if (run) {
      const snaps = run.snapshots || []
      const meters = [...engine.scheduler.planSamples(), ...snaps].flatMap((t) => t.meter || [])
      result.totalTokens = meters.reduce((s, m) => s + (m.total || 0), 0)
      result.uncachedPlusOutput = meters.reduce((s, m) => s + ((m.input || 0) - (m.read || 0)) + (m.output || 0), 0)
      result.retries = run.retries || 0
      result.adjustments = run.adjustments || []
      result.waves = run.waveMetrics || []
      result.parallelOverlapMs = (run.waveMetrics || []).reduce((s, w) => s + (w.overlapMs || 0), 0)
      result.verification = runReport(run).verification
      result.turns = snaps.map((t) => ({
        index: t.index, kind: t.kind, role: t.role, model: t.model, effort: t.effort, elapsed: t.elapsed, outcome: t.outcome,
        tools: t.activities?.length || 0, verdict: t.verdict?.state, context: t.contextMetrics,
      }))
    }
    result.after = (await available().catch(() => ({ remaining: [] }))).remaining
    const resultFile = path.join(outDir, 'result.json')
    // Persist raw timing & metering BEFORE copying/grading so grading issues never lose raw telemetry.
    fs.writeFileSync(resultFile, JSON.stringify(result, null, 2))
    if (run) {
      const projDir = path.join(outDir, 'project')
      try {
        copyWorkspace(run.cwd || root, projDir)
        result.grade = gradeTask(taskName, projDir)
      } catch (gradeErr) {
        result.gradeError = gradeErr.message
      }
      fs.writeFileSync(resultFile, JSON.stringify(result, null, 2))
    }
    console.log(JSON.stringify({ task: taskName, tier, status: result.status, elapsedSec: +(result.elapsed / 1000).toFixed(1), plannerTurns: result.plannerTurns, uncachedPlusOutput: result.uncachedPlusOutput, grade: result.grade?.report, gradeError: result.gradeError }, null, 2))
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
    } catch (cleanupErr) {
      console.error('[cleanup-warning]', cleanupErr.message)
    }
  }
  process.exit(0)
}

if (isMain) console.log('Usage: node run-task.mjs --dry-run | --live <quickfix|taskflow|logpulse|meshflow> <low|med> <outDir> [--policy=adaptive|strict]')
