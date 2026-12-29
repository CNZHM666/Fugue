import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Engine } from '../lib/engine.mjs'
import { readPlan } from '../lib/outline.mjs'
import { createSideChat } from '../lib/side-chat.mjs'

function makeRun(root, engine, { status = 'completed', title = '任务', goalId = randomUUID(), runAnchor = 'anchor-1', archived = false, quotaWait = null } = {}) {
  const id = randomUUID()
  const dir = path.join(root, '.agent-runs', 'runs', id)
  fs.mkdirSync(dir, { recursive: true })
  const record = path.join(dir, 'run.json')
  const now = Date.now()
  const run = {
    schema: 3,
    id,
    record,
    cwd: root,
    direct: true,
    title,
    goalTitle: title,
    status,
    index: 0,
    created: now - 10000,
    updated: now - 5000,
    files: [],
    steps: [
      {
        goal: goalId,
        agent: 'codex',
        model: 'test-model',
        node: { title, meta: { uid: randomUUID(), run: runAnchor, status } },
      },
    ],
    ...(archived ? { archived: true, archivedAt: now - 2000 } : {}),
    ...(quotaWait ? { quotaWait } : {}),
  }
  fs.writeFileSync(record, JSON.stringify(run))
  engine.runs.set(id, run)
  return run
}

test('archive, unarchive, and delete stay synchronized between runs and PLAN.md with no zombie resurrection', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-lifecycle-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const goalA = randomUUID()
  const goalB = randomUUID()
  fs.writeFileSync(
    path.join(root, 'PLAN.md'),
    [
      '# 项目',
      `- 已完成任务 A <!-- kind:group goal:1 uid:${goalA} -->`,
      `  - 子步骤 A <!-- kind:task uid:${randomUUID()} run:run-a status:completed -->`,
      `- 失败任务 B <!-- kind:group goal:1 uid:${goalB} -->`,
      `  - 子步骤 B <!-- kind:task uid:${randomUUID()} run:run-b status:failed -->`,
      '',
    ].join('\n'),
  )
  const engine = new Engine(root, () => {}, {})
  const runA = makeRun(root, engine, { status: 'completed', title: '已完成任务 A', goalId: goalA, runAnchor: 'run-a' })
  const runB = makeRun(root, engine, { status: 'failed', title: '失败任务 B', goalId: goalB, runAnchor: 'run-b' })

  // 1. Archive delivered run A -> sets run.archived, run.archivedAt, AND PLAN.md archived=1
  engine.action(runA.id, 'archive')
  assert.equal(engine.runs.get(runA.id).archived, true)
  assert.ok(engine.runs.get(runA.id).archivedAt > 0)
  assert.equal(readPlan(root).nodes.find((n) => n.meta.uid === goalA)?.meta.archived, '1')

  // 2. Unarchive delivered run A -> clears both run.archived and PLAN.md archived=1
  engine.action(runA.id, 'unarchive')
  assert.equal(engine.runs.get(runA.id).archived, undefined)
  assert.equal(readPlan(root).nodes.find((n) => n.meta.uid === goalA)?.meta.archived, undefined)

  // 3. Archive failed run B -> becomes discarded + archived + synced to PLAN.md; unarchive rejected
  engine.action(runB.id, 'archive')
  assert.equal(engine.runs.get(runB.id).status, 'discarded')
  assert.equal(engine.runs.get(runB.id).archived, true)
  assert.equal(readPlan(root).nodes.find((n) => n.meta.uid === goalB)?.meta.archived, '1')
  assert.throws(() => engine.action(runB.id, 'unarchive'), /仅已交付/)

  // 4. Permanently delete run B -> removed from memory, disk, AND PLAN.md (no zombie resurrection)
  const dirB = path.join(root, '.agent-runs', 'runs', runB.id)
  assert.equal(fs.existsSync(dirB), true)
  engine.action(runB.id, 'delete')
  assert.equal(engine.runs.has(runB.id), false)
  assert.equal(fs.existsSync(dirB), false)
  assert.equal(readPlan(root).nodes.find((n) => n.meta.uid === goalB), undefined)

  // 5. Reloading Engine from disk does NOT resurrect deleted run B
  const reloaded = new Engine(root, () => {}, {})
  assert.equal(reloaded.runs.has(runB.id), false)
  assert.equal(reloaded.runs.has(runA.id), true)
})

test('deleteRun rejects active/running runs and cleanupTasks preserves live & review_ready work', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-cleanup-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# 清理测试\n\n')
  const engine = new Engine(root, () => {}, {})

  const liveRun = makeRun(root, engine, { status: 'running', title: '运行中' })
  const reviewRun = makeRun(root, engine, { status: 'review_ready', title: '待合并' })
  const waitRun = makeRun(root, engine, { status: 'blocked', title: '等待额度', quotaWait: { next: Date.now() + 60000 } })
  const doneRun = makeRun(root, engine, { status: 'completed', title: '已完成' })
  const failedRun = makeRun(root, engine, { status: 'failed', title: '失败旧任务' })
  const archivedRun = makeRun(root, engine, { status: 'merged', title: '已归档任务', archived: true })

  assert.throws(() => engine.deleteRun(liveRun.id), /请先停止/)

  // archive-done archives only unarchived completed/merged
  const r1 = engine.cleanupTasks('archive-done')
  assert.equal(r1.count, 1)
  assert.equal(engine.runs.get(doneRun.id).archived, true)
  assert.equal(engine.runs.get(reviewRun.id).archived, undefined)

  // clear-archived deletes archived runs only
  const r2 = engine.cleanupTasks('clear-archived')
  assert.equal(r2.count, 2)
  assert.equal(engine.runs.has(doneRun.id), false)
  assert.equal(engine.runs.has(archivedRun.id), false)
  assert.equal(engine.runs.has(failedRun.id), true)

  // clear-inactive deletes failed/completed/archived while preserving running, review_ready, quotaWait
  const r3 = engine.cleanupTasks('clear-inactive')
  assert.equal(r3.count, 1)
  assert.equal(engine.runs.has(failedRun.id), false)
  assert.equal(engine.runs.has(liveRun.id), true)
  assert.equal(engine.runs.has(reviewRun.id), true)
  assert.equal(engine.runs.has(waitRun.id), true)
})

test('side-chat follows main model by default, reuses cache on return, and passes compatible context across agents', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-sidechat-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const fixture = path.join(root, 'fake-cli.cjs')
  fs.writeFileSync(
    fixture,
    `const args = process.argv.slice(2)
let input = ''
process.stdin.on('data', c => input += c)
process.stdin.on('end', () => {
  const isClaude = args.includes('--include-partial-messages')
  const resumeIdx = isClaude ? args.indexOf('--resume') : args.indexOf('resume')
  const resumed = resumeIdx >= 0 ? args[resumeIdx + 1] : ''
  const modelIdx = args.indexOf('--model')
  const model = modelIdx >= 0 ? args[modelIdx + 1] : 'default'
  const sid = resumed || (isClaude ? 'claude-sess-1' : 'codex-sess-' + model)
  if (isClaude) {
    console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: sid }))
    console.log(JSON.stringify({ type: 'result', session_id: sid, result: 'CLAUDE:' + model + '|resumed=' + resumed + '|hasHistory=' + input.includes('此前') }))
  } else {
    console.log(JSON.stringify({ type: 'thread.started', thread_id: sid }))
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'CODEX:' + model + '|resumed=' + resumed + '|hasDelta=' + input.includes('补充对话') + '|hasHistory=' + input.includes('此前') } }))
  }
})`,
  )

  const store = new Map()
  const sideChat = createSideChat({
    load: (dir) => store.get(dir) || null,
    save: (dir, data) => store.set(dir, structuredClone(data)),
  })
  const engine = {
    root,
    commands: {
      codex: { command: process.execPath, args: [fixture], protocol: 'codex' },
      claude: { command: process.execPath, args: [fixture], protocol: 'claude' },
    },
    agentNames: () => ['codex', 'claude'],
    scheduler: { settings: () => ({ planner: '@codex:alpha' }), cachedModels: () => ({}), recordPlan() {} },
  }

  // 1. Default open follows main session model
  const initial = await sideChat(engine, { op: 'get', preferredModel: '@codex:alpha' })
  assert.equal(initial.modelMode, 'follow')
  assert.equal(initial.model, '@codex:alpha')

  // 2. Turn 1 on @codex:alpha -> fresh session cached
  const t1 = await sideChat(engine, { op: 'ask', text: '第一问', follow: true, preferredModel: '@codex:alpha' })
  assert.equal(t1.cacheState, 'fresh')
  assert.ok(t1.warmModels.includes('@codex:alpha'))

  // 3. Turn 2 on same model -> pure cache hit via native session resume
  const t2 = await sideChat(engine, { op: 'ask', text: '第二问', follow: true, preferredModel: '@codex:alpha' })
  assert.equal(t2.cacheState, 'reused')
  assert.match(t2.turn.answer, /resumed=codex-sess-alpha/)

  // 4. Manual switch to another model (@codex:beta) -> rebuilds with history, keeps @codex:alpha cached
  await sideChat(engine, { op: 'set-model', model: '@codex:beta' })
  const t3 = await sideChat(engine, { op: 'ask', text: '换模型第三问', model: '@codex:beta' })
  assert.equal(t3.cacheState, 'rebuilt')
  assert.match(t3.turn.answer, /CODEX:beta\|resumed=\|.*hasHistory=true/)
  assert.ok(t3.warmModels.includes('@codex:alpha'))
  assert.ok(t3.warmModels.includes('@codex:beta'))

  // 5. Switch to another agent (@claude:sonnet) -> cross-agent compatible handoff
  const t4 = await sideChat(engine, { op: 'ask', text: '换智能体第四问', model: '@claude:sonnet' })
  assert.equal(t4.cacheState, 'cross-agent')
  assert.match(t4.turn.answer, /CLAUDE:sonnet\|resumed=\|hasHistory=true/)

  // 6. Switch back to original model (@codex:alpha) -> reuses warm session with delta handoff!
  const t5 = await sideChat(engine, { op: 'ask', text: '切回原模型第五问', model: '@codex:alpha' })
  assert.equal(t5.cacheState, 'delta-reused')
  assert.match(t5.turn.answer, /resumed=codex-sess-alpha\|hasDelta=true/)

  // 7. Clear resets turns & sessions but keeps selected model preference
  const cleared = await sideChat(engine, { op: 'clear', preferredModel: '@codex:alpha' })
  assert.equal(cleared.turns.length, 0)
  assert.equal(cleared.warmModels.length, 0)
})
