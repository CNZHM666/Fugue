import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sources } from '../lib/knowledge.mjs'
import { goal } from '../lib/goals.mjs'
import { readPlan } from '../lib/outline.mjs'

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-ref-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, '.agent-runs'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'PLAN.md'), '# Plan\n')
  const plan = readPlan(dir)
  const db = { items: [] }
  const engine = {
    root: dir,
    folder: true,
    commands: { codex: { cmd: 'codex', protocol: 'codex' } },
    runs: new Map(),
    materials: { load: () => undefined },
    scheduler: {
      ids: () => ['codex'],
      settings: () => ({ expensive: 'complex' }),
      resources: () => [
        {
          agent: 'codex',
          protocol: 'codex',
          available: true,
          models: ['gpt-5.4-mini'],
          efforts: { default: ['low', 'medium', 'high'] },
          stats: {},
        },
      ],
      planner: () => '@codex:gpt-5.4-mini',
      hasCache: () => true,
      refresh: async () => {},
    },
  }
  const request = {
    title: '帮我实现对应的优化', assignment: '@codex', smart: true,
    mode: 'balanced', pool: ['codex'],
  }
  return { dir, plan, db, engine, request }
}

test('implementation overrides a read-only reference and incorrect planner flag', async t => {
  const { dir, plan, db, engine } = fixture(t)

  const multiLineReport = [
    '### 前序任务：只读审查当前项目代码',
    '结论摘要：',
    '1. P1 | 成功判定过宽',
    '   - 依据：app.py:100',
    '   - 建议：改用明确状态字段',
    '2. P2 | 配置文件含敏感信息',
    '   - 依据：config.json:1',
    '   - 建议：启动时脱敏',
  ].join('\n')

  let capturedPrompt = ''
  const outline = await goal(
    engine,
    plan,
    db,
    {
      op: 'outline-goal',
      title: '帮我实现对应的优化',
      assignment: '@codex',
      smart: true,
      mode: 'balanced',
      pool: ['codex'],
      reference: {
        titles: ['只读审查当前项目代码'],
        body: multiLineReport,
      },
    },
    async (_eng, prompt) => {
      capturedPrompt = prompt
      return JSON.stringify({
        label: '落实代码审查优化',
        readOnly: true,
        steps: ['修复成功判定逻辑并脱敏配置加载'],
        hints: [
          {
            label: '修复核心判定与脱敏配置',
            level: 'medium',
            domain: 'backend',
            token: '@codex:gpt-5.4-mini',
            reason: '单模块逻辑修复与配置脱敏可合并完成',
          },
        ],
        review: { token: '', reason: '单步改动由人工复核即可' },
        acceptance: '成功判定不再误报；配置默认脱敏',
      })
    },
  )

  assert.equal(outline.readOnly, false)
  assert.equal(outline.steps.length, 1)
  assert.match(capturedPrompt, /引用前序已核实交付成果/)
  assert.match(capturedPrompt, /严禁把前序报告里的每条要点或每行文字/)
  assert.match(capturedPrompt, /P1 \| 成功判定过宽/)

  // Now persist the confirmed goal and verify attachment is stored cleanly in db.items
  const saved = await goal(engine, plan, db, {
    op: 'goal',
    title: '帮我实现对应的优化',
    assignment: '@codex',
    smart: true,
    mode: 'balanced',
    pool: ['codex'],
    reference: {
      titles: ['只读审查当前项目代码'],
      body: multiLineReport,
    },
    steps: [
      {
        title: outline.steps[0],
        assignment: '@codex:gpt-5.4-mini',
        dynamic: true,
        hint: outline.hints[0],
      },
    ],
    acceptance: ['成功判定不再误报', '配置默认脱敏'],
    reviewer: '',
    revision: plan.revision,
  })

  assert.equal(db.items.length, 1)
  assert.equal(db.items[0].attachment, true)
  assert.match(db.items[0].name, /只读审查当前项目代码/)
  assert.match(db.items[0].body, /P1 \| 成功判定过宽/)

  const updatedPlan = readPlan(dir)
  const taskNodes = updatedPlan.nodes.filter((n) => n.kind === 'task')
  assert.equal(taskNodes.length, 1)
  assert.equal(taskNodes[0].title, '修复成功判定逻辑并脱敏配置加载')
  assert.equal(taskNodes[0].meta.inputs, db.items[0].id)
  assert.ok(saved.uid)
})

test('preserve same-model tasks, effort and dependency graph', async t => {
  const { engine, plan, db, request } = fixture(t)
  const steps = ['修复判定', '脱敏配置', '补充验证']
  const hints = ['low', 'high', 'medium'].map((effort, i) => ({
    token: '@codex:gpt-5.4-mini~' + effort, reason: '复用上下文',
    role: '主力实现', dependsOn: i ? [i - 1] : [],
  }))
  const outline = (options = {}) => goal(engine, plan, db,
    { ...request, op: 'outline-goal', ...options },
    async () => JSON.stringify({ steps, hints, acceptance: '测试通过' }))
  const result = await outline()
  assert.deepEqual(result.steps, steps)
  assert.equal(result.hints.length,3)
  assert.deepEqual(result.hints.map(h=>h.token), hints.map(h=>h.token))
  assert.equal(result.hints[0].role, '主力实现')
  assert.deepEqual(result.hints.map(h=>h.dependsOn),hints.map(h=>h.dependsOn))
  assert.deepEqual(result.hints[0].dependsOn, [])
  assert.deepEqual((await outline({ refine: { selection: '修复判定' } })).steps, steps)
  assert.deepEqual((await outline({ locks: [[steps[1], hints[1].token]] })).steps, steps)
  assert.deepEqual((await outline({ locks: [[steps[0], hints[0].token]] })).steps, steps)
  hints[2].independent = true
  hints[2].items = ['回归检查', '回归检查', null]
  const parallel = await outline({ title: '仅分析优化方案，不修改文件' })
  assert.equal(parallel.readOnly, false)
  assert.deepEqual(parallel.steps, steps)
  assert.deepEqual(parallel.hints[2].dependsOn, [1])
  assert.deepEqual(parallel.hints[2].items, ['回归检查'])
})

test('goal stores bounded single-line items only in the attachment', async t => {
  for (const body of ['', '前序只读审查报告']) {
    const { engine, plan, db, request, dir } = fixture(t)
    const items = ['检测状态\n- 防止误报', '检测状态 - 防止误报', '脱敏'.repeat(80), '甲', '乙', '丙', '丁', '超限']
    await goal(engine, plan, db, {
      ...request, op: 'goal', reference: { body }, revision: plan.revision,
      steps: [{ title: '修复判定', assignment: '@codex:gpt-5.4-mini', hint: { items } }],
      acceptance: ['测试通过'],
    })
    assert.equal(db.items.length, 1)
    const [attachment] = db.items
    assert.equal(attachment.attachment, true)
    assert.match(attachment.body, /本次执行要点清单/)
    assert.ok(attachment.body.endsWith(body))
    assert.deepEqual(attachment.body.split('\n').filter(x => x.startsWith('- ')),
      ['检测状态 - 防止误报', '脱敏'.repeat(60), '甲', '乙', '丙', '丁'].map(x => '- ' + x))
    const tasks = readPlan(dir).nodes.filter(n => n.kind === 'task')
    assert.deepEqual(tasks.map(n => n.title), ['修复判定'])
    assert.equal(tasks[0].meta.inputs, attachment.id)
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'PLAN.md'), 'utf8'), /检测状态|防止误报|脱敏|执行要点清单/)
  }
})

test('separate outline keeps every original item beyond display limits, review sees all work', async t => {
  const {engine, plan, db, dir, request} = fixture(t)
  const steps = ['实现接口','完善验证']
  const hints = steps.map((title,i)=>({
    token:'@codex:gpt-5.4-mini',reason:'同仓库',
    items:Array.from({length:5},(_,k)=>title + k + (k===4?'详细'.repeat(80):'')),
  }))
  const draft = await goal(engine,plan,db,{...request,op:'outline-goal'},
    async()=>JSON.stringify({steps,hints,acceptance:'可运行'}))
  assert.equal(draft.hints.length,2)
  assert.deepEqual(draft.hints.map(h=>h.workItems),hints.map(h=>h.items))
  assert.ok(draft.hints.every(h=>h.items[4].length<h.workItems[4].length))

  await goal(engine,plan,db,{...request,op:'goal',revision:plan.revision,
    steps:draft.hints.map(hint=>({title:hint.title,hint,assignment:hint.token,dynamic:true})),
    reviewer:'@codex:gpt-5.4-mini',acceptance:draft.acceptance})
  const {nodes} = readPlan(dir)
  for (const n of nodes.filter(n=>n.kind==='task')) {
    const {prompt} = sources(nodes,n,db,100)
    const i=steps.indexOf(n.title)
    for (const h of i===-1?hints:[hints[i]]) for (const item of h.items) assert(prompt.includes(item))
  }
})
