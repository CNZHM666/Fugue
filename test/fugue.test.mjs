import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../lib/engine.mjs'
import { git, changes } from '../lib/git.mjs'
import { readPlan, savePlan, parse, context } from '../lib/outline.mjs'

function fixture(t, plan) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-check-'))
  t.after(() =>
    fs.rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  )
  git(root, ['init', '-b', 'main'])
  git(root, ['config', 'user.name', 'Fugue Test'])
  git(root, ['config', 'user.email', 'test@localhost'])
  git(root, ['config', 'core.autocrlf', 'false'])
  fs.writeFileSync(path.join(root, 'PLAN.md'), plan)
  fs.writeFileSync(path.join(root, 'code.txt'), 'base\n')
  fs.writeFileSync(path.join(root, '.gitignore'), '.agent-runs/\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'seed'])
  const script = path.join(root, '.agent-runs', 'fixture.mjs')
  fs.mkdirSync(path.dirname(script))
  fs.writeFileSync(
    script,
    `import fs from 'node:fs'
let prompt=''; process.stdin.setEncoding('utf8'); for await(const c of process.stdin)prompt+=c
console.log(JSON.stringify({type:'thread.started',thread_id:'test-session'}))
const reviewer=process.argv.includes('read-only')
if(!reviewer){
 fs.writeFileSync('code.txt',prompt.includes('REJECT')?'revised':'edited')
 fs.writeFileSync('new.txt','new')
}
const result=reviewer?(fs.readFileSync('code.txt','utf8')==='revised'?'VERDICT: PASS':'VERDICT: REJECT'):'Updated code.'
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:result}}))
`,
  )
  const e = new Engine(root, () => {}, {
    codex: { command: process.execPath, args: [script] },
  })
  function start(line = 0, direct = false) {
    return e.start(line, readPlan(root).revision, { direct })
  }
  return { root, e, start }
}
async function wait(r) {
  for (let i = 0; i < 300 && r.status === 'running'; i++) await delay(40)
  assert.equal(r.status, 'review_ready', r.error)
}
test('Markdown 写回保留行尾和无关段落，失效版本被拒绝', (t) => {
  const { root } = fixture(
    t,
    '# Doc\r\n\r\n- module\r\n  - @codex task\r\n\r\n正文\r\n',
  )
  const p = readPlan(root)
  assert.equal(p.nodes[1].parent, p.nodes[0].line)
  assert.match(context(p.nodes, p.nodes[1]), /module\n任务/)
  savePlan(root, p.revision, p.text + '外部编辑')
  assert.throws(
    () => savePlan(root, p.revision, 'outdated'),
    /已在其他位置更新/,
  )
  assert.equal(parse('```md\n- fake\n```\n- real').length, 1)
})
test('串行开发、只读审阅、拒绝返工、人工合并与重启恢复', async (t) => {
  const { e, start, root } = fixture(
    t,
    '# Doc\n- Feature <!-- pipeline:sequential max_retries:2 -->\n  - @codex develop\n  - @codex review <!-- role:review -->\n\n保留原文\n',
  )
  fs.mkdirSync(path.join(root, 'node_modules'))
  fs.writeFileSync(path.join(root, 'node_modules', 'sentinel'), 'shared')
  const r = start(1)
  await wait(r)
  assert.equal(r.retries, 1)
  assert.equal(r.steps[0].session, 'test-session')
  assert.equal(fs.readFileSync(path.join(root, 'code.txt'), 'utf8'), 'base\n')
  assert.deepEqual(changes(r).files, ['code.txt', 'new.txt'])
  e.action(r.id, 'merge')
  assert.equal(r.status, 'merged', r.error)
  assert.equal(fs.readFileSync(path.join(root, 'code.txt'), 'utf8'), 'revised')
  assert.equal(git(root, ['rev-list', '--count', 'HEAD']), '2')
  assert.equal(fs.existsSync(r.cwd), false)
  assert.equal(
    fs.readFileSync(path.join(root, 'node_modules', 'sentinel'), 'utf8'),
    'shared',
  )
  assert.match(readPlan(root).text, /摘要：Updated code.*new.txt/)
  assert.match(readPlan(root).text, /保留原文/)
  assert.equal(new Engine(root, () => {}).runs.get(r.id).commit, r.commit)
})
test('合并冲突保持主工作区干净，Agent 可在隔离区给出方案', async (t) => {
  const { e, start, root } = fixture(t, '- @codex edit\n')
  const r = start()
  await wait(r)
  fs.writeFileSync(path.join(root, 'code.txt'), 'other')
  git(root, ['add', 'code.txt'])
  git(root, ['commit', '-m', 'other change'])
  e.action(r.id, 'merge')
  assert.equal(r.status, 'blocked')
  assert.equal(fs.readFileSync(path.join(root, 'code.txt'), 'utf8'), 'other')
  assert.equal(git(root, ['ls-files', '-u']), '')
  e.action(r.id, 'resolve')
  await wait(r)
  e.action(r.id, 'merge')
  assert.equal(r.status, 'merged', r.error)
})
test('直写任务需要干净起点并保留 PLAN 编辑', async (t) => {
  const { e, start, root } = fixture(t, '- @codex edit\n')
  fs.writeFileSync(path.join(root, 'scratch'), 'user')
  assert.throws(() => start(0, true), /干净/)
  fs.unlinkSync(path.join(root, 'scratch'))
  const r = start(0, true)
  await wait(r)
  assert.throws(() => e.action(r.id, 'reset'), /隔离工作区/)
  e.action(r.id, 'merge')
  assert.equal(r.status, 'merged')
  assert.equal(git(root, ['diff', '--cached', '--name-only']), '')
  assert.match(readPlan(root).text, /status:merged/)
})
