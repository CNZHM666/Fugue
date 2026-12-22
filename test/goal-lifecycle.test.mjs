import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { Engine } from '../lib/engine.mjs'
import { Scheduler } from '../lib/scheduler.mjs'
import { goal } from '../lib/goals.mjs'
import { readPlan } from '../lib/outline.mjs'
import { bindGraph } from '../lib/draft.mjs'
import { runReport } from '../lib/report.mjs'
import { dispatchPrompt, currentChecks, captureHandoff } from '../lib/handoff.mjs'
import { sources, criteriaFor } from '../lib/knowledge.mjs'
import { displayCriteria } from '../lib/parse.mjs'

test('卡片和日志只显示一次验收正文，原始约束与正文中的标签保持不变', () => {
  const stored = Object.freeze([
    '约束：验收标准 · 查看 README.md',
    '验收标准: 查看 README.md',
    '约束: 验收标准 · 约束：验收标准：不写文件',
    '约束：不要修改验收标准',
    '验收标准由项目组制定',
    '保留“约束：验收标准 · 示例”',
    '  ',
  ])
  assert.deepEqual(displayCriteria(stored), [
    '查看 README.md', '不写文件', '不要修改验收标准',
    '验收标准由项目组制定', '保留“约束：验收标准 · 示例”',
  ])
  assert.deepEqual(displayCriteria(), [])
})

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-lifecycle-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Project\n')
  fs.mkdirSync(path.join(root, '.agent-runs'))
  const engine = {
    root,
    commands: {},
    runs: new Map(),
    scheduler: {
      ids: () => ['codex'],
      settings: () => ({}),
      planner: () => '@codex:mini',
      resources: () => [
        { agent: 'codex', available: true, protocol: 'codex', models: ['mini', 'standard'] },
      ],
    },
  }
  const spec = {
    assignment: '@codex',
    mode: 'balanced',
    smart: true,
    title: '开发两个模块',
    op: 'outline-goal',
  }
  const db = { items: [] }
  return {
    root,
    engine,
    db,
    spec,
    call: (b, fn, ticket) => goal(engine, readPlan(root), db, { ...spec, ...b }, fn, ticket),
  }
}

test('重排保留依赖，删除、循环、失效下标拒绝', () => {
  const [a, b] = bindGraph([{}, {}], [], true)
  const reordered = bindGraph([{ hint: b }, { hint: a }])
  assert.deepEqual(reordered[0].dependsOn, [1])
  assert.throws(() => bindGraph([{ hint: b }]), /缺失/)
  assert.throws(() => bindGraph([{ hint: { ...a, needs: [b.taskId] } }, { hint: b }]), /循环/)
  assert.throws(() => bindGraph([{ hint: { dependsOn: [5] } }]), /无效/)
})

test('简单目标和重新分配跳过规划，结构化验收和 UID 经磁盘往返保留', async (t) => {
  const { root, call, db } = fixture(t)
  const fail = () => assert.fail('不能发起模型调用')
  assert.equal((await call({ title: '修改 README.md 的文案' }, fail)).local, true)
  const first = await call({ op: 'route-goal', steps: [{ title: '接口' }, { title: '页面' }] }, fail)
  const steps = first.hints
    .map((hint) => ({ title: hint.title, hint, assignment: hint.token, dynamic: true }))
    .reverse()
  const rerouted = await call({ op: 'route-goal', steps }, fail)
  assert.equal(rerouted.hints[0].needs[0], steps[1].hint.taskId)
  await call({ op: 'goal', steps, acceptance: ['支持 A/B', '复查 #123'] }, fail)
  const plan = readPlan(root)
  assert.doesNotMatch(plan.diskText, /约束：/)
  assert.deepEqual(criteriaFor(plan.nodes[0]), ['支持 A/B', '复查 #123'])
  assert.equal(plan.nodes[1].meta.needs, plan.nodes[2].meta.uid)
  assert.match(sources(plan.nodes, plan.nodes[1], db).prompt, /支持 A\/B/)
})

test('规划定位按文件内容校验，变更后不再注入旧线索', async (t) => {
  const { root, call, db } = fixture(t)
  const file = path.join(root, 'index.js')
  fs.writeFileSync(file, 'initial')
  const draft = await call(
    {},
    async (e, p, m, id, materials, ticket) => {
      ticket.onActivity({ kind: '读取', status: 'done', label: file })
      return JSON.stringify({
        steps: ['实现模块'],
        hints: [{ reason: '常规实现', token: '@codex:mini' }],
        acceptance: '检查结果',
      })
    },
    {},
  )
  await call({
    op: 'goal',
    steps: [{ title: '实现模块', hint: draft.hints[0], assignment: '@codex:mini', dynamic: true }],
    acceptance: draft.acceptance,
  })
  const plan = readPlan(root),
    node = plan.nodes[1],
    context = sources(plan.nodes, node, db)
  const render = () => dispatchPrompt({ cwd: root }, { node, context, prompt: context.prompt }, [])
  assert.match(render().prompt, /规划已定位/)
  fs.writeFileSync(file, 'changed')
  assert.doesNotMatch(render().prompt, /规划已定位/)
  assert.equal(render().metrics.locations[0].current, false)
})

test('跨两层依赖只传递约定，工作项声明和验证分开', () => {
  const steps = ['A', 'B', 'C'].map((uid, i) => ({
    node: { title: uid, meta: { uid, needs: ['', 'A', 'B'][i] } },
    goal: 'g',
    last: '私有说明' + uid,
    prompt: '执行' + uid,
  }))
  const [a, b, c] = steps
  a.context = { rows: [{ workIds: ['A/W1'] }] }
  a.last += '\nHANDOFF {"contracts":["use session.user"],"completed":["W1","W8"]}'
  const handoff = captureHandoff(a, {})
  assert.deepEqual(handoff.claimedComplete, ['A/W1'])
  const { prompt } = dispatchPrompt({ steps, snapshots: [{ index: 0, handoff }] }, c, [{ source: b }])
  assert.match(prompt, /session.user/)
  assert.doesNotMatch(prompt, /私有说明A/)
})

test('报告合并并行耗时，未知计量不当成零，版本漂移使证据过期', () => {
  const activity = { kind: '命令', label: 'npm test', status: 'done' }
  const turns = [
    { index: 0, time: 10, elapsed: 100, activities: [activity], tree: 'v1' },
    { index: 1, time: 20, elapsed: 110 },
  ]
  assert.deepEqual(currentChecks(turns, 'v1'), ['npm test'])
  assert.deepEqual(currentChecks(turns, 'v2'), [])
  const report = runReport(
    { steps: [{ planIds: ['p'] }, {}], snapshots: turns, dynamicSubtasks: [{ time: 50 }] },
    [{ planId: 'p', time: 1, elapsed: 3 }],
  )
  assert.equal(report.executionMs, 120)
  assert.equal(report.calls, 4)
  assert.equal(report.usage.total, null)
  assert.equal(report.usage.uncached, null)
})

test('节省模式只向规划器请求任务结构，本地分配实施和复核', async (t) => {
  const { call } = fixture(t)
  const draft = await call({ mode: 'economy' }, async (_, prompt) => {
    assert.doesNotMatch(prompt, /@codex:mini/)
    return JSON.stringify({
      steps: ['实现后端接口'],
      hints: [{ items: ['兼容存量用户'], domain: 'backend' }],
      reviewRequired: true,
      acceptance: '自动测试',
    })
  })
  assert.equal(draft.hints[0].token, '@codex:mini')
  assert.equal(draft.review.token, '@codex:mini')
  assert.equal(draft.preview.workItems, 1)
  assert.equal(draft.preview.estimatedUncached, null)
})

test('现有客户端重新分配不再走模型，固定项与手动复核保留', async (t) => {
  const { call } = fixture(t)
  const draft = await call(
    {
      refine: {
        steps:
          '# 标题\n\n- [ ] @codex:standard 修复接口\n- [ ] 回归测试\n\n## 验收\n- 可运行\n调整要求：仅重新分配模型，逐字保留每一步和顺序。',
        acceptance: '可运行',
      },
      review: { token: '@codex:standard' },
    },
    () => assert.fail(),
  )
  assert.equal(draft.review.token, '@codex:standard')
  assert.equal(draft.hints[0].token, '@codex:standard')
  assert.deepEqual(draft.hints[1].needs, [draft.hints[0].taskId])
})

test('滚动并行：慢任务等待下游信号，下游必须先看到前置合入', async (t) => {
  const { root, db } = fixture(t)
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('add', 'PLAN.md')
  git('commit', '-m', 'init')
  const worker = path.join(root, '.agent-runs', 'worker.cjs')
  fs.writeFileSync(
    worker,
    [
      "const fs=require('fs'), flag=require('path').join(__dirname,'flag')",
      "const p=fs.readFileSync(0,'utf8')",
      "if(p.includes('任务：慢模块')){",
      'const end=Date.now()+14000',
      'while(!fs.existsSync(flag)&&Date.now()<end)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50)',
      'if(!fs.existsSync(flag))process.exit(2)',
      "fs.writeFileSync('slow.txt','done')",
      "}else if(p.includes('任务：快模块'))fs.writeFileSync('fast.txt','ready')",
      "else {if(fs.readFileSync('fast.txt','utf8')!=='ready')process.exit(3);fs.writeFileSync('next.txt','done');fs.writeFileSync(flag,'ok')}",
      "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'完成'}}))",
    ].join('\n'),
  )
  const engine = new Engine(root, () => {}, {
    codex: {
      command: process.execPath,
      protocol: 'codex',
      args: [worker],
      transport: 'exec',
      models: [],
    },
  })
  engine.scheduler = new Scheduler(
    engine,
    () => ({ concurrency: 2 }),
    () => {},
    () => ({}),
  )
  const steps = ['慢模块', '快模块', '后续'].map((title, i) => ({
    title,
    assignment: '@codex',
    hint: { title, dependsOn: i === 2 ? [1] : [], area: ['slow.txt', 'fast.txt', 'next.txt'][i] },
  }))
  const saved = await goal(engine, readPlan(root), db, {
    op: 'goal',
    title: '并发',
    assignment: '@codex',
    steps,
    parallel: true,
    acceptance: '检查三个文件',
  })
  const run = engine.start(null, saved.revision, { auto: true, selection: [saved.line] })
  const end = Date.now() + 30000
  while (run.status === 'running' && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(run.status, 'review_ready', run.error)
  for (const name of ['slow.txt', 'fast.txt', 'next.txt'])
    assert(fs.existsSync(path.join(run.cwd, name)))
  assert.equal(run.snapshots.length, 3)
})
