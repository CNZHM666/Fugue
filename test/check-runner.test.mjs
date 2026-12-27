import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  readProjectChecks,
  saveProjectChecks,
  detectProjectChecks,
  runNativeChecks,
  evaluateVerificationState,
} from '../lib/check-runner.mjs'
import { permitted } from '../lib/remote-auth.mjs'
import { visibleReply } from '../lib/context-budget.mjs'
import { captureHandoff } from '../lib/handoff.mjs'

function makeProject(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-checks-')))
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-home-')))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 4 })
  })
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, windowsHide: true, stdio: 'pipe', encoding: 'utf8' }).trim()
  git('init', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@localhost')
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'demo', scripts: { test: 'node -e "process.exit(0)"', lint: 'node -e "process.exit(0)"' } }),
  )
  git('add', '.')
  git('commit', '-m', 'init')
  return { dir, home }
}

test('check-runner: 仅执行本机已批准检查项，拒绝未知 ID 与远程保存修改', async (t) => {
  const { dir, home } = makeProject(t)
  // Remote client cannot save check commands even when not restricted
  assert.equal(permitted('/project-checks', { op: 'save', checks: [] }, false), false)
  assert.equal(permitted('/project-checks', { op: 'save', checks: [] }, true), false)
  assert.equal(permitted('/project-checks', { op: 'list' }, true), true)
  assert.equal(permitted('/delivery-ledger', {}, true), true)

  const detected = detectProjectChecks(dir)
  assert.ok(detected.some((c) => c.command === 'npm test'))
  assert.ok(detected.some((c) => c.command === 'npm run lint'))
  assert.equal(readProjectChecks(dir, home).length, 0)

  // Unapproved project refuses to run
  await assert.rejects(() => runNativeChecks(dir, { cwd: dir }, { home }), /尚未配置已批准/)

  const approved = saveProjectChecks(
    dir,
    [
      { name: '通过测试', command: `node -e "console.log('PASS_OK')"`, enabled: true },
      { name: '失败测试', command: `node -e "console.error('BOOM'); process.exit(2)"`, enabled: false },
    ],
    home,
  )
  assert.equal(approved.length, 2)

  // Unknown checkId is rejected
  await assert.rejects(
    () => runNativeChecks(dir, { cwd: dir }, { home, checkIds: ['chk_injected_evil'] }),
    /未在本机批准/,
  )

  // Default run executes only enabled host-approved checks
  const okRes = await runNativeChecks(dir, { cwd: dir }, { home })
  assert.equal(okRes.ok, true)
  assert.equal(okRes.passed, 1)
  assert.equal(okRes.total, 1)
  assert.match(okRes.results[0].outputTail, /PASS_OK/)

  // Explicit run of approved failing check records exitCode and fails cleanly
  const failRes = await runNativeChecks(dir, { cwd: dir }, { home, checkIds: [approved[1].id] })
  assert.equal(failRes.ok, false)
  assert.equal(failRes.failed, 1)
  assert.equal(failRes.results[0].exitCode, 2)
  assert.match(failRes.results[0].outputTail, /BOOM/)
})

test('evaluateVerificationState: 四态（通过/待验证/失败/待复核）准确反映树版本与原生检查结果', () => {
  const approvedChecks = [{ id: 'c1', name: 'npm test', command: 'npm test', enabled: true }]
  // 1. Native checks passed on current tree -> passed
  const passed = evaluateVerificationState(
    {
      status: 'review_ready',
      undoTree: 'treeA',
      nativeChecks: { tree: 'treeA', ok: true, passed: 1, failed: 0, total: 1, results: [{ name: 'npm test', ok: true }] },
    },
    { approvedChecks },
  )
  assert.equal(passed.state, 'passed')

  // 2. Native checks ran on OLD tree -> unverified
  const stale = evaluateVerificationState(
    {
      status: 'review_ready',
      undoTree: 'treeB',
      verificationState: 'unverified',
      nativeChecks: { tree: 'treeA', ok: true, passed: 1, failed: 0, total: 1, results: [] },
    },
    { approvedChecks },
  )
  assert.equal(stale.state, 'unverified')
  assert.equal(stale.canRunChecks, true)

  // 3. Native checks failed on current tree -> failed
  const failed = evaluateVerificationState(
    {
      status: 'review_ready',
      undoTree: 'treeB',
      nativeChecks: { tree: 'treeB', ok: false, passed: 0, failed: 1, total: 1, results: [{ name: 'npm test', ok: false }] },
    },
    { approvedChecks },
  )
  assert.equal(failed.state, 'failed')

  // 4. Native checks passed but mandatory independent review still pending -> needs_review
  const review = evaluateVerificationState(
    {
      status: 'review_ready',
      undoTree: 'treeC',
      steps: [{ review: false }, { review: true, node: { meta: { review_required: '1' } }, last: '' }],
      nativeChecks: { tree: 'treeC', ok: true, passed: 1, failed: 0, total: 1, results: [] },
    },
    { approvedChecks },
  )
  assert.equal(review.state, 'needs_review')
})

test('visibleReply 隐藏带 question/options 的 HANDOFF，且 selfCheck 正常完成不靠正则硬刮 remaining', () => {
  const raw = '需要确认发布策略。\nHANDOFF {"status":"needs_input","question":"是否覆盖旧文件？","options":["覆盖","保留"]}'
  assert.equal(visibleReply(raw), '需要确认发布策略。')

  const step = {
    selfCheck: true,
    node: { meta: { uid: 'u1' } },
    last: '已完成全部开发。修复了未验证接口返回 401、禁止越权访问和防止失败重试的逻辑。',
  }
  const turn = { outcome: 'ok', tree: 't1', files: ['server.mjs'], activities: [] }
  const h = captureHandoff(step, turn, process.cwd())
  assert.deepEqual(h.remaining, [])
})
