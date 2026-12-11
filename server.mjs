import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Engine } from './lib/engine.mjs'
import { changes, git } from './lib/git.mjs'
import { readPlan, savePlan } from './lib/outline.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const home = process.env.FUGUE_HOME || path.join(os.homedir(), '.fugue')
fs.mkdirSync(home, { recursive: true })
const config = (name) => path.join(home, name + '.json')
const json = (file, otherwise) =>
  fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : otherwise
const engines = new Map(),
  listeners = new Set(),
  locks = []
const token = randomBytes(32).toString('hex')
let pending = false
function notify() {
  if (pending) return
  pending = true
  setTimeout(() => {
    pending = false
    for (const res of listeners) res.write('data: update\n\n')
  }, 140)
}
function register(dir) {
  const root = fs.realpathSync(dir)
  if (engines.has(root)) return root
  const top = fs.realpathSync(git(root, ['rev-parse', '--show-toplevel']))
  if (root !== top) throw Error('请选择 Git 仓库根目录。')
  const hidden = path.join(root, '.agent-runs')
  fs.mkdirSync(hidden, { recursive: true })
  const lock = path.join(hidden, 'server.lock')
  if (fs.existsSync(lock)) {
    const pid = Number(fs.readFileSync(lock, 'utf8'))
    try {
      process.kill(pid, 0)
      throw Error('其他 Fugue 实例正在管理此项目。')
    } catch (e) {
      if (e.code !== 'ESRCH') throw e
    }
    fs.unlinkSync(lock)
  }
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx' })
  locks.push(lock)
  const exclude = git(root, [
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'info/exclude',
  ])
  fs.mkdirSync(path.dirname(exclude), { recursive: true })
  if (
    !fs.existsSync(exclude) ||
    !/^\/\.agent-runs\/$/m.test(fs.readFileSync(exclude, 'utf8'))
  )
    fs.appendFileSync(exclude, '\n/.agent-runs/\n')
  if (!fs.existsSync(path.join(root, 'PLAN.md')))
    fs.writeFileSync(
      path.join(root, 'PLAN.md'),
      '# ' + path.basename(root) + '\n\n- 收件箱\n',
    )
  engines.set(root, new Engine(root, notify, json(config('agents'), {})))
  return root
}
process.on('exit', () => {
  for (const lock of locks)
    try {
      fs.unlinkSync(lock)
    } catch {}
})
const first = register(path.resolve(process.argv[2] || process.cwd()))
const known = new Set(json(config('projects'), []))
known.add(first)
for (const root of known) {
  try {
    register(root)
  } catch {}
}
function publicRun(r) {
  const {
    id,
    title,
    status,
    error,
    direct,
    interactive,
    index,
    retries,
    created,
    commit,
    files,
  } = r
  return {
    id,
    title,
    status,
    error,
    direct,
    interactive,
    index,
    retries,
    created,
    commit,
    files,
    conflict: !!r.conflict,
    overlap: r.overlap || [],
    agent: r.steps[index].agent,
    anchors: r.steps.map((s) => s.node.meta.run),
    steps: r.steps.length,
  }
}
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
])
assets.set('/xterm.mjs', [
  '../node_modules/@xterm/xterm/lib/xterm.mjs',
  'text/javascript',
])
assets.set('/xterm.css', [
  '../node_modules/@xterm/xterm/css/xterm.css',
  'text/css',
])
const server = http.createServer(async (req, res) => {
  try {
    const host = '127.0.0.1:' + server.address().port
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== 'http://' + host)
    )
      throw Error('请求来源无效。')
    const url = new URL(req.url, 'http://' + host)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'",
    )
    if (req.method === 'GET' && assets.has(url.pathname)) {
      const [file, type] = assets.get(url.pathname)
      res.setHeader('Content-Type', type + '; charset=utf-8')
      res.end(
        fs
          .readFileSync(path.join(here, 'web', file), 'utf8')
          .replace('__FUGUE_TOKEN__', token),
      )
      return
    }
    if (url.pathname === '/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
      })
      res.write(': connected\n\n')
      listeners.add(res)
      req.on('close', () => listeners.delete(res))
      return
    }
    if (req.method !== 'POST' || req.headers['x-fugue-token'] !== token)
      throw Error('请重新打开本地 Fugue 页面。')
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      body += chunk
      if (body.length > 4e6) throw Error('请求过大。')
    }
    const b = JSON.parse(body || '{}'),
      root = b.root || first,
      engine = engines.get(root)
    if (!engine) throw Error('项目未注册。')
    let out = {}
    if (url.pathname === '/state') {
      out = {
        root,
        projects: [...engines.keys()],
        plan: readPlan(root),
        runs: [...engine.runs.values()].reverse().map(publicRun),
        global: [...engines].flatMap(([root, e]) =>
          [...e.runs.values()]
            .filter((r) =>
              ['running', 'needs_approval', 'blocked', 'review_ready'].includes(
                r.status,
              ),
            )
            .map((r) => ({ ...publicRun(r), root })),
        ),
      }
    } else if (url.pathname === '/register') {
      out.root = register(b.path)
      known.add(out.root)
      fs.writeFileSync(config('projects') + '.tmp', JSON.stringify([...known]))
      fs.renameSync(config('projects') + '.tmp', config('projects'))
    } else if (url.pathname === '/save') {
      savePlan(root, b.revision, b.text)
      notify()
    } else if (url.pathname === '/start') {
      out = publicRun(engine.start(b.line, b.revision, b))
    } else if (url.pathname === '/action') {
      engine.action(b.id, b.action, b.input)
    } else if (url.pathname === '/detail') {
      const r = engine.runs.get(b.id)
      if (!r) throw Error('未找到执行记录。')
      const dir = path.dirname(r.record),
        log = path.join(dir, 'terminal.log')
      let terminal = ''
      if (fs.existsSync(log)) {
        const length = Math.min(fs.statSync(log).size, 150000),
          buf = Buffer.alloc(length),
          fd = fs.openSync(log, 'r')
        try {
          fs.readSync(
            fd,
            buf,
            0,
            length,
            Math.max(0, fs.fstatSync(fd).size - length),
          )
          terminal = buf.toString()
        } finally {
          fs.closeSync(fd)
        }
      }
      out = { ...publicRun(r), terminal, prompt: r.steps[r.index].prompt }
      if (b.diff) {
        if (r.status === 'merged')
          out.diff = fs.readFileSync(path.join(dir, 'final.diff'), 'utf8')
        else if (r.status !== 'discarded') Object.assign(out, changes(r))
      }
    } else throw Error('未知请求。')
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(out))
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: e.message }))
  }
})
const watcher = setInterval(() => {
  for (const [root, e] of engines) {
    const stamp = fs.statSync(path.join(root, 'PLAN.md'), {
      throwIfNoEntry: false,
    })?.mtimeMs
    if (stamp !== e.stamp) {
      e.stamp = stamp
      notify()
    }
  }
}, 1000)
const exec = promisify(execFile)
let scanning = false
const overlapTimer = setInterval(async () => {
  if (scanning) return
  scanning = true
  try {
    for (const e of engines.values()) {
      const runs = [...e.runs.values()].filter(
        (r) => !['merged', 'discarded'].includes(r.status),
      )
      const owners = new Map()
      if (runs.length > 1)
        await Promise.all(
          runs.map(async (r) => {
            const opts = {
              cwd: r.cwd,
              windowsHide: true,
              maxBuffer: 8 * 1024 * 1024,
            }
            try {
              const args = [
                '--',
                '.',
                ':(exclude)PLAN.md',
                ':(exclude).agent-runs',
                ':(exclude)node_modules',
                ':(exclude).venv',
              ]
              const [tracked, untracked] = await Promise.all([
                exec(
                  'git',
                  ['diff', '--name-only', '-z', r.base, ...args],
                  opts,
                ),
                exec(
                  'git',
                  ['ls-files', '--others', '--exclude-standard', '-z', ...args],
                  opts,
                ),
              ])
              for (const file of new Set(
                (tracked.stdout + untracked.stdout).split('\0').filter(Boolean),
              )) {
                if (!owners.has(file)) owners.set(file, [])
                owners.get(file).push(r)
              }
            } catch {}
          }),
        )
      for (const r of e.runs.values()) {
        const files = [...owners]
          .filter(([, list]) => list.length > 1 && list.includes(r))
          .map(([f]) => f)
          .sort()
        if (JSON.stringify(files) !== JSON.stringify(r.overlap || [])) {
          r.overlap = files
          notify()
        }
      }
    }
  } finally {
    scanning = false
  }
}, 5000)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    clearInterval(watcher)
    clearInterval(overlapTimer)
    for (const e of engines.values())
      for (const [id] of e.live) e.action(id, 'stop')
    for (const res of listeners) res.end()
    server.close(() => process.exit())
  })
server.listen(Number(process.env.FUGUE_PORT ?? 4317), '127.0.0.1', () =>
  console.log('Fugue  http://127.0.0.1:' + server.address().port),
)
