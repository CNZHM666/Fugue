import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { readPlan, savePlan, planMetaFile } from '../lib/outline.mjs'
import { Engine } from '../lib/engine.mjs'
import { Scheduler } from '../lib/scheduler.mjs'
import { goal } from '../lib/goals.mjs'

function gitProject(t, planText = '# P1B\n- 收件箱\n') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p1b-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }))
  const run = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  run('init', '-b', 'main')
  run('config', 'user.email', 'test@fugue.local')
  run('config', 'user.name', 'Fugue Test')
  fs.writeFileSync(path.join(root, 'PLAN.md'), planText)
  fs.writeFileSync(path.join(root, 'shared.txt'), 'line1\nline2\n')
  run('add', '.')
  run('commit', '-m', 'init')
  return root
}

function waitForStatus(run, target = 'review_ready', timeout = 20000) {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const check = () => {
      if (run.status === target) return resolve(run)
      if (['failed', 'blocked', 'interrupted', 'review_ready', 'completed'].includes(run.status) && run.status !== target)
        return reject(Error(`expected ${target}, got ${run.status}: ${run.error || ''}`))
      if (Date.now() - start > timeout)
        return reject(Error(`timeout waiting for ${target}, current ${run.status}`))
      setTimeout(check, 25)
    }
    check()
  })
}

test('P1-B: PLAN.md 侧车净化，磁盘只留短 id，外改标题保留元数据且兼容旧格式', async (t) => {
  const root = gitProject(t)
  const engine = new Engine(root, () => {})
  const settings = { pool: ['claude'], mode: 'balanced' }
  engine.scheduler = new Scheduler(engine, () => settings, () => {}, () => ({}))
  engine.scheduler.resources = () => [
    { agent: 'codex', available: true, protocol: 'codex', models: ['mini'], efforts: { default: ['low', 'medium', 'high'] } },
    { agent: 'claude', available: true, protocol: 'claude', models: ['sonnet'], efforts: { default: ['low', 'medium', 'high'] } },
  ]
  const saved = await goal(engine, readPlan(root), { items: [] }, {
    op: 'goal',
    title: '净化大纲测试',
    assignment: '@codex',
    mode: 'balanced',
    smart: true,
    pool: ['codex', 'claude'],
    steps: [{
      title: '编写模块 A',
      dynamic: true,
      assignment: '@codex:mini',
      hint: { title: '编写模块 A', token: '@codex:mini', level: 'low', domain: 'backend', reason: '轻量任务。', backup: '@claude:sonnet', backupReason: '备用。' },
    }],
    acceptance: '通过测试',
  })

  // 1. 磁盘 PLAN.md 干净，不含冗长元数据
  const disk = fs.readFileSync(path.join(root, 'PLAN.md'), 'utf8')
  assert.match(disk, /<!-- id:[a-f0-9]{8} -->/)
  assert.doesNotMatch(disk, /route_mode:|backup_reason:|why:|pool:/)
  assert.equal(fs.existsSync(planMetaFile(root)), true)

  // 2. readPlan 透明水合回全部元数据
  const hydrated = readPlan(root)
  assert.equal(hydrated.revision, saved.revision)
  const taskNode = hydrated.nodes.find((n) => n.kind === 'task')
  assert.equal(taskNode.meta.route_mode, 'balanced')
  assert.equal(taskNode.meta.assigned, '@codex:mini')
  assert.equal(taskNode.meta.backup, '@claude:sonnet')

  // 3. 用户在外部编辑器直接修改 PLAN.md 标题，元数据不丢失
  fs.writeFileSync(path.join(root, 'PLAN.md'), disk.replace('编写模块 A', '编写核心模块 A'))
  const afterExternal = readPlan(root)
  const renamed = afterExternal.nodes.find((n) => n.title === '编写核心模块 A')
  assert(renamed, 'renamed node should exist')
  assert.equal(renamed.meta.uid, taskNode.meta.uid)
  assert.equal(renamed.meta.backup, '@claude:sonnet')

  // 4. 向后兼容旧版内联长注释，并在下次 savePlan 时自动迁移
  const legacyRoot = gitProject(t, '# 旧项目\n- 旧任务 <!-- kind:task uid:11111111-2222-3333-4444-555555555555 route_mode:economy -->\n')
  const legacyPlan = readPlan(legacyRoot)
  assert.equal(legacyPlan.nodes[0].meta.route_mode, 'economy')
  savePlan(legacyRoot, legacyPlan.revision, legacyPlan.text + '\n')
  const migratedDisk = fs.readFileSync(path.join(legacyRoot, 'PLAN.md'), 'utf8')
  assert.match(migratedDisk, /<!-- id:11111111 -->/)
  assert.doesNotMatch(migratedDisk, /route_mode:/)
  assert.equal(readPlan(legacyRoot).nodes[0].meta.route_mode, 'economy')
})

test('P1-B: 非前两步的 DAG 节点可自动并发，越出软目录提示无冲突时经 merge-tree 自动合入', async (t) => {
  const root = gitProject(t)
  const script = path.join(root, '.agent-runs', 'dag-worker.cjs')
  fs.mkdirSync(path.dirname(script), { recursive: true })
  fs.writeFileSync(
    script,
    `const fs=require('fs')
    let input='';process.stdin.on('data',c=>input+=c)
    process.stdin.on('end',()=>{
      if(input.includes('任务：准备基线')) {
        fs.writeFileSync('base.txt','ready\\n')
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'基线就绪'}}))
      } else if(input.includes('任务：模块甲')) {
        // 故意修改软提示范围外的 extra.txt，验证不再被硬报错丢弃
        fs.writeFileSync('a.txt','from-a\\n')
        fs.writeFileSync('extra.txt','touched-outside-area\\n')
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'交付甲'}}))
      } else if(input.includes('任务：模块乙')) {
        fs.writeFileSync('b.txt','from-b\\n')
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'交付乙'}}))
      } else {
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'汇总完成'}}))
      }
    })`,
  )
  const engine = new Engine(root, () => {}, {
    codex: { command: process.execPath, protocol: 'codex', args: [script], transport: 'exec', models: [] },
  })
  engine.scheduler = new Scheduler(engine, () => ({ concurrency: 3 }), () => {}, () => ({}))

  const saved = await goal(engine, readPlan(root), { items: [] }, {
    op: 'goal',
    title: '中段 DAG 并行测试',
    assignment: '@codex',
    mode: 'balanced',
    parallel: true,
    steps: [
      { title: '准备基线', depth: 0, assignment: '@codex', dynamic: true, hint: { title: '准备基线', dependsOn: [] } },
      { title: '模块甲', depth: 0, assignment: '@codex', dynamic: true, hint: { title: '模块甲', dependsOn: [0], area: 'a.txt' } },
      { title: '模块乙', depth: 0, assignment: '@codex', dynamic: true, hint: { title: '模块乙', dependsOn: [0], area: 'b.txt' } },
      { title: '汇总检查', depth: 0, assignment: '@codex', dynamic: true, hint: { title: '汇总检查', dependsOn: [1, 2] } },
    ],
    acceptance: '检查所有产物',
  })
  const run = engine.start(null, saved.revision, { auto: true, selection: [saved.line] })
  await waitForStatus(run, 'review_ready')

  // 验证第 2、3 步以并行波次运行，且越出软目录的 extra.txt 也通过 merge-tree 成功合入
  const parallelTurns = run.snapshots.filter((s) => s.kind === '并行')
  assert.equal(parallelTurns.length, 2)
  for (const turn of parallelTurns) {
    assert.match(turn.prompt, /基线就绪/)
    assert.equal(turn.contextMetrics.sources, 1)
    assert.ok(turn.handoff.files.length)
  }
  assert.deepEqual(parallelTurns.map((s) => s.index).sort(), [1, 2])
  assert.equal(fs.readFileSync(path.join(run.cwd, 'base.txt'), 'utf8').replace(/\r\n/g, '\n'), 'ready\n')
  assert.equal(fs.readFileSync(path.join(run.cwd, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'from-a\n')
  assert.equal(fs.readFileSync(path.join(run.cwd, 'extra.txt'), 'utf8').replace(/\r\n/g, '\n'), 'touched-outside-area\n')
  assert.ok(fs.existsSync(path.join(run.cwd, 'b.txt')), 'missing b.txt; files=' + JSON.stringify(fs.readdirSync(run.cwd)) + ' steps=' + JSON.stringify(run.steps.map(s => ({ t: s.node.title, last: s.last, int: s.integrated, prompt: s.lastPrompt.slice(0, 120) }))))
  assert.equal(fs.readFileSync(path.join(run.cwd, 'b.txt'), 'utf8').replace(/\r\n/g, '\n'), 'from-b\n')
  assert.match(run.steps[3].lastPrompt, /交付甲/)
  assert.match(run.steps[3].lastPrompt, /交付乙/)
})

test('P1-B: 并行步骤修改同一文件同一行产生真实冲突时，停在 blocked 并保留冲突差异', async (t) => {
  const root = gitProject(t)
  const script = path.join(root, '.agent-runs', 'conflict-worker.cjs')
  fs.mkdirSync(path.dirname(script), { recursive: true })
  fs.writeFileSync(
    script,
    `const fs=require('fs')
    let input='';process.stdin.on('data',c=>input+=c)
    process.stdin.on('end',()=>{
      if(input.includes('改动一')) {
        fs.writeFileSync('shared.txt','from-one\\nline2\\n')
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'一完成'}}))
      } else {
        setTimeout(()=>{
          fs.writeFileSync('shared.txt','from-two\\nline2\\n')
          console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'二完成'}}))
        },120)
      }
    })`,
  )
  const engine = new Engine(root, () => {}, {
    codex: { command: process.execPath, protocol: 'codex', args: [script], transport: 'exec', models: [] },
  })
  engine.scheduler = new Scheduler(engine, () => ({ concurrency: 2 }), () => {}, () => ({}))

  const saved = await goal(engine, readPlan(root), { items: [] }, {
    op: 'goal',
    title: '并行冲突检测',
    assignment: '@codex',
    mode: 'balanced',
    parallel: true,
    steps: [
      { title: '改动一', depth: 0, assignment: '@codex', dynamic: true, hint: { title: '改动一', dependsOn: [] } },
      { title: '改动二', depth: 0, assignment: '@codex', dynamic: true, hint: { title: '改动二', dependsOn: [] } },
    ],
    acceptance: '无冲突',
  })
  const run = engine.start(null, saved.revision, { auto: true, selection: [saved.line] })
  await waitForStatus(run, 'blocked')

  assert.match(run.error, /冲突/)
  assert.match(run.error, /shared\.txt/)
  const content = fs.readFileSync(path.join(run.cwd, 'shared.txt'), 'utf8').replace(/\r\n/g, '\n')
  assert.ok(content === 'from-one\nline2\n' || content === 'from-two\nline2\n', 'one conflicting branch must remain cleanly applied')
  const loser = content === 'from-one\nline2\n' ? { idx: 1, text: 'from-two' } : { idx: 0, text: 'from-one' }
  const conflictDiff = path.join(path.dirname(run.record), `conflict-step-${loser.idx}.diff`)
  assert.equal(fs.existsSync(conflictDiff), true)
  assert.match(fs.readFileSync(conflictDiff, 'utf8'), new RegExp(loser.text))
})
