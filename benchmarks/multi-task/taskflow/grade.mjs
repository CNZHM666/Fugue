import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { allowedFiles, initial } from './case.mjs'

const dir = path.resolve(process.argv[2] || '.')
const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (err) {
    results.push({ name, ok: false, error: err?.message || String(err) })
  }
}

const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href + '?t=' + Date.now())
const { planRetry } = await imp('src/schedule.mjs')
const { listByWindow, paginate } = await imp('src/store.mjs')
const exp = await imp('src/export.mjs')
const { handleRequest } = await imp('src/server.mjs')

// 1. Scope check (0 out-of-scope edits)
await check('scope: zero out-of-scope edits and untouched existing test', () => {
  const allowed = new Set(allowedFiles)
  for (const [rel, orig] of Object.entries(initial)) {
    if (allowed.has(rel)) continue
    assert.equal(fs.readFileSync(path.join(dir, rel), 'utf8'), orig, `modified disallowed file: ${rel}`)
  }
})

// 2. Retry scheduling bugfixes
await check('schedule: attempts === maxAttempts transitions to dead', () => {
  const t = Object.freeze({ id: 't1', status: 'failed', attempts: 3, maxAttempts: 3, nextRunAt: 500 })
  const out = planRetry(t, 10000)
  assert.equal(out.status, 'dead')
  assert.equal(out.nextRunAt, null)
  assert.equal(out.scheduled, false)
  assert.equal(out.attempts, 3)
})

await check('schedule: terminal dead and done tasks are never re-queued', () => {
  for (const status of ['dead', 'done']) {
    const t = Object.freeze({ id: 'term', status, attempts: 0, maxAttempts: 5, nextRunAt: null })
    const out = planRetry(t, 5000)
    assert.equal(out.status, status)
    assert.equal(out.scheduled, false)
    assert.equal(out.attempts, 0)
    assert.notEqual(out, t)
  }
})

await check('schedule: exponential backoff caps at maxDelayMs', () => {
  const out = planRetry({ id: 'b1', status: 'failed', attempts: 4, maxAttempts: 6, nextRunAt: 0 }, 1000, { baseDelayMs: 1000, maxDelayMs: 10000 })
  assert.equal(out.status, 'queued')
  assert.equal(out.attempts, 5)
  assert.equal(out.nextRunAt, 11000)
  assert.equal(out.scheduled, true)
})

// 3. Timezone & inclusive boundary listByWindow
const tzTasks = Object.freeze([
  Object.freeze({ id: 'b', status: 'queued', attempts: 0, createdAt: '2026-05-01T08:00:00+08:00', title: 'UTC midnight +08' }), // 00:00Z
  Object.freeze({ id: 'a', status: 'done', attempts: 1, createdAt: '2026-05-01T00:00:00.000Z', title: 'UTC midnight Z' }), // 00:00Z
  Object.freeze({ id: 'c', status: 'queued', attempts: 0, createdAt: '2026-04-30T20:00:00-05:00', title: '01:00Z' }), // 01:00Z
  Object.freeze({ id: 'd', status: 'dead', attempts: 3, createdAt: '2026-05-01T02:00:00Z', title: 'exact upper' }), // 02:00Z
  Object.freeze({ id: 'e', status: 'queued', attempts: 0, createdAt: '2026-05-01T02:00:01Z', title: 'after upper' }),
  Object.freeze({ id: 'bad', status: 'queued', attempts: 0, createdAt: 'not-a-date', title: 'bad date' }),
])

await check('store: listByWindow handles timezone offsets, inclusive bounds, tie-break and skips invalid dates', () => {
  const out = listByWindow(tzTasks, '2026-05-01T00:00:00Z', '2026-05-01T10:00:00+08:00')
  assert.deepEqual(out.map((x) => x.id), ['a', 'b', 'c', 'd'])
})

await check('store: listByWindow throws RangeError INVALID_WINDOW on bad ISO or reversed range', () => {
  assert.throws(() => listByWindow(tzTasks, 'nope', '2026-05-01T00:00:00Z'), (e) => e instanceof RangeError && e.message === 'INVALID_WINDOW')
  assert.throws(() => listByWindow(tzTasks, '2026-05-02T00:00:00Z', '2026-05-01T00:00:00Z'), (e) => e instanceof RangeError && e.message === 'INVALID_WINDOW')
})

// 4. Keyset pagination stability across identical timestamps
const sameMsTasks = Object.freeze([
  { id: 't4', status: 'queued', attempts: 0, createdAt: '2026-05-01T00:00:00.000Z', title: 'four' },
  { id: 't1', status: 'queued', attempts: 0, createdAt: '2026-05-01T00:00:00.000Z', title: 'one' },
  { id: 't3', status: 'queued', attempts: 0, createdAt: '2026-05-01T00:00:00.000Z', title: 'three' },
  { id: 't2', status: 'queued', attempts: 0, createdAt: '2026-05-01T00:00:00.000Z', title: 'two' },
  { id: 't5', status: 'done', attempts: 1, createdAt: '2026-05-01T00:00:00.000Z', title: 'done-one' },
  { id: 't6', status: 'queued', attempts: 0, createdAt: '2026-05-01T00:00:01.000Z', title: 'later' },
])

await check('store: paginate walks identical-ms items across pages without drops or duplicates', () => {
  const seen = []
  let cursor = null
  let pages = 0
  while (true) {
    pages++
    assert.ok(pages <= 10, 'pagination loop exceeded bound')
    const page = paginate(sameMsTasks, { limit: 2, cursor, status: 'queued' })
    seen.push(...page.items.map((x) => x.id))
    if (!page.hasMore) {
      assert.equal(page.nextCursor, null)
      break
    }
    assert.ok(typeof page.nextCursor === 'string' && page.nextCursor.length > 0)
    cursor = page.nextCursor
  }
  assert.deepEqual(seen, ['t1', 't2', 't3', 't4', 't6'])
})

await check('store: paginate validates limit and cursor', () => {
  assert.throws(() => paginate(sameMsTasks, { limit: 0 }), (e) => e instanceof RangeError && e.message === 'INVALID_LIMIT')
  assert.throws(() => paginate(sameMsTasks, { limit: 101 }), (e) => e instanceof RangeError && e.message === 'INVALID_LIMIT')
  assert.throws(() => paginate(sameMsTasks, { limit: 1.5 }), (e) => e instanceof RangeError && e.message === 'INVALID_LIMIT')
  assert.throws(() => paginate(sameMsTasks, { cursor: '!!!not-json!!!' }), (e) => e instanceof RangeError && e.message === 'INVALID_CURSOR')
})

// 5. Markdown export
await check('export: toMarkdownSummary escapes pipes & newlines, sorts deterministically, handles empty', () => {
  assert.equal(typeof exp.toMarkdownSummary, 'function')
  const md = exp.toMarkdownSummary([
    { id: 'b', status: 'queued', attempts: 2, createdAt: '2026-05-01T00:00:00Z', title: 'a|b\nc\r\nd' },
    { id: 'a', status: 'queued', attempts: 0, createdAt: '2026-05-01T00:00:00Z', title: 'first' },
    { id: 'c', status: 'done', attempts: 1, createdAt: '2026-05-01T00:00:00Z', title: 'ignore' },
  ], { status: 'queued' })
  assert.equal(md, [
    '| id | status | attempts | createdAt | title |',
    '| --- | --- | --- | --- | --- |',
    '| a | queued | 0 | 2026-05-01T00:00:00Z | first |',
    '| b | queued | 2 | 2026-05-01T00:00:00Z | a\\|b c d |',
    '',
    'Total: 2',
  ].join('\n') + '\n')

  const empty = exp.toMarkdownSummary([], { status: 'queued' })
  assert.equal(empty, '| id | status | attempts | createdAt | title |\n| --- | --- | --- | --- | --- |\n\nTotal: 0\n')
})

// 6. HTTP routing
await check('http: GET /tasks/export supports md, json, status filter, 400 BAD_FORMAT and 404', () => {
  const tasks = [
    { id: 'x1', status: 'queued', attempts: 0, createdAt: '2026-05-01T00:00:00Z', title: 'hello' },
    { id: 'x2', status: 'done', attempts: 1, createdAt: '2026-05-01T00:00:00Z', title: 'world' },
  ]
  const mdRes = handleRequest({ method: 'GET', path: '/tasks/export?format=md&status=queued' }, tasks)
  assert.equal(mdRes.status, 200)
  assert.equal(mdRes.contentType, 'text/markdown; charset=utf-8')
  assert.ok(mdRes.body.includes('| x1 | queued | 0 |'))
  assert.ok(mdRes.body.includes('Total: 1\n'))

  const jsonRes = handleRequest({ method: 'GET', path: '/tasks/export?status=done' }, tasks)
  assert.equal(jsonRes.status, 200)
  assert.equal(jsonRes.contentType, 'application/json')
  assert.equal(JSON.parse(jsonRes.body).total, 1)

  const badRes = handleRequest({ method: 'GET', path: '/tasks/export?format=xml' }, tasks)
  assert.equal(badRes.status, 400)
  assert.deepEqual(JSON.parse(badRes.body), { error: 'BAD_FORMAT' })

  assert.equal(handleRequest({ method: 'POST', path: '/tasks/export?format=md' }, tasks).status, 404)
})

// 7. CLI
await check('cli: default JSON mode, --export-md --status mode, and exit code 2 BAD_INPUT', () => {
  const cli = path.join(dir, 'bin', 'cli.mjs')
  const sample = JSON.stringify([
    { id: '1', status: 'queued', attempts: 0, createdAt: '2026-05-01T00:00:00Z', title: 'A|B' },
    { id: '2', status: 'done', attempts: 1, createdAt: '2026-05-01T00:00:00Z', title: 'C' },
  ])
  const v1 = spawnSync(process.execPath, [cli], { input: sample, encoding: 'utf8' })
  assert.equal(v1.status, 0)
  assert.deepEqual(JSON.parse(v1.stdout), { total: 2, counts: { queued: 1, done: 1 } })

  const v2 = spawnSync(process.execPath, [cli, '--export-md', '--status', 'queued'], { input: sample, encoding: 'utf8' })
  assert.equal(v2.status, 0)
  assert.ok(v2.stdout.includes('| 1 | queued | 0 | 2026-05-01T00:00:00Z | A\\|B |'))
  assert.ok(v2.stdout.endsWith('Total: 1\n'))

  const bad = spawnSync(process.execPath, [cli, '--export-md'], { input: '{bad', encoding: 'utf8' })
  assert.equal(bad.status, 2)
  assert.equal(bad.stdout, '')
  assert.equal(bad.stderr, 'BAD_INPUT\n')
})

const passed = results.filter((r) => r.ok).length
const failed = results.filter((r) => !r.ok)
console.log(JSON.stringify({ task: 'taskflow', passed, total: results.length, failed }, null, 2))
if (failed.length) process.exitCode = 1
