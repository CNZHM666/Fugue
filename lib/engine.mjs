import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { annotate, context, readPlan } from './outline.mjs'
import { setup, changes, merge, reset, git, removeWorktree } from './git.mjs'
import { agentOf, launch } from './agents.mjs'

export class Engine {
  constructor(root, notify, commands = {}) {
    this.root = root
    this.notify = notify
    this.commands = commands
    this.runs = new Map()
    this.live = new Map()
    this.dir = path.join(root, '.agent-runs', 'runs')
    fs.mkdirSync(this.dir, { recursive: true })
    for (const id of fs.readdirSync(this.dir)) {
      const record = path.join(this.dir, id, 'run.json')
      if (!fs.existsSync(record)) continue
      const r = JSON.parse(fs.readFileSync(record, 'utf8'))
      if (r.id !== id || !/^[\da-f-]{36}$/i.test(id)) continue
      r.cwd = r.direct ? root : path.join(root, '.agent-runs', 'worktrees', id)
      r.record = record
      delete r.stopRequested
      delete r.steer
      this.runs.set(id, r)
      if (['running', 'needs_approval'].includes(r.status))
        this.status(r, 'interrupted', '服务上次退出，工作现场已保留。')
    }
  }
  persist(r) {
    fs.writeFileSync(r.record + '.tmp', JSON.stringify(r, null, 2))
    fs.renameSync(r.record + '.tmp', r.record)
    this.notify()
  }
  log(r, text) {
    fs.appendFileSync(path.join(path.dirname(r.record), 'terminal.log'), text)
    this.notify()
  }
  status(r, status, error = '') {
    Object.assign(r, { status, error })
    this.persist(r)
    for (const step of r.steps) {
      try {
        annotate(this.root, step.node, { status })
      } catch (e) {
        r.error = e.message
      }
    }
    this.persist(r)
  }
  start(line, rev, { direct = false, interactive = false } = {}) {
    const plan = readPlan(this.root)
    if (plan.revision !== rev) throw Error('大纲已更新，请刷新。')
    const node = plan.nodes.find((n) => n.line === line)
    if (!node) throw Error('节点不存在')
    const pipeline = node.meta.pipeline === 'sequential'
    const list = pipeline
      ? plan.nodes.filter((n) => n.parent === line && agentOf(n.title))
      : [node]
    if (!list.length || list.some((n) => !agentOf(n.title)))
      throw Error('请在任务开头填写 @codex、@claude 或 @antigravity。')
    const active = [...this.runs.values()].filter(
      (r) =>
        !['merged', 'discarded'].includes(r.status) &&
        r.cwd &&
        fs.existsSync(r.cwd),
    )
    if (
      active.some(
        (r) =>
          direct ||
          r.direct ||
          r.steps.some((s) =>
            list.some((n) => n.meta.run && s.node.meta.run === n.meta.run),
          ),
      )
    )
      throw Error('已有任务占用此节点或直写工作区。')
    if (interactive && pipeline) throw Error('串行流水线需要结构化模式。')
    const id = randomUUID(),
      folder = path.join(this.dir, id)
    const steps = list.map((n) => ({
      agent: agentOf(n.title),
      node: n,
      prompt: context(plan.nodes, n),
      review: n.meta.role === 'review',
    }))
    if (steps.some((s) => s.review && s.agent !== 'codex'))
      throw Error('此版本的只读审阅节点需要使用 @codex。')
    const r = {
      id,
      title: node.title,
      direct,
      interactive,
      steps,
      index: 0,
      retries: 0,
      maxRetries: Math.min(
        10,
        Math.max(0, Number(node.meta.max_retries ?? 2) || 0),
      ),
      status: 'starting',
      record: path.join(folder, 'run.json'),
      created: Date.now(),
    }
    fs.mkdirSync(folder)
    try {
      setup(this.root, r)
    } catch (e) {
      if (!r.direct && r.cwd && fs.existsSync(r.cwd))
        removeWorktree(this.root, r)
      fs.rmdirSync(folder)
      throw e
    }
    this.runs.set(id, r)
    this.persist(r)
    try {
      for (const [i, s] of steps.entries()) {
        const run = s.node.meta.run || id + '-' + i
        annotate(this.root, s.node, { run, status: 'running' })
        s.node.meta.run = run
      }
      this.execute(r)
    } catch (e) {
      this.status(r, 'failed', e.message)
    }
    return r
  }
  execute(r, extra = '', awaitInput = false) {
    const s = r.steps[r.index]
    const prompt = awaitInput
      ? ''
      : [
          s.prompt,
          s.review
            ? '审阅以下差异。最后一行写 VERDICT: PASS 或 VERDICT: REJECT。\n' +
              changes(r).diff
            : '',
          extra,
        ]
          .filter(Boolean)
          .join('\n\n')
    s.last = ''
    this.status(r, 'running')
    this.log(r, '\n▸ @' + s.agent + ' · ' + s.node.title + '\n')
    let failure = '',
      fallback = false
    try {
      const handle = launch(
        {
          agent: s.agent,
          cwd: r.cwd,
          session: s.session,
          prompt,
          review: s.review,
          interactive: r.interactive,
          commands: this.commands,
        },
        (type, value) => {
          fs.appendFileSync(
            path.join(path.dirname(r.record), 'events.jsonl'),
            JSON.stringify({ time: Date.now(), step: r.index, type, value }) +
              '\n',
          )
          if (type === 'log') this.log(r, value)
          if (type === 'session') {
            s.session = value
            this.persist(r)
          }
          if (type === 'message') {
            s.last = value
            this.persist(r)
          }
          if (type === 'error') {
            failure = value
            this.log(r, value + '\n')
          }
          if (type === 'approval' && r.status === 'running')
            this.status(r, 'needs_approval')
          if (type === 'unstructured') {
            failure = value
            fallback = !s.review && r.steps.length === 1
          }
          if (type === 'exit') {
            this.live.delete(r.id)
            try {
              if (r.stopRequested) {
                const steer = r.steer
                delete r.stopRequested
                delete r.steer
                if (steer) this.execute(r, steer)
                else this.status(r, 'interrupted')
              } else if (fallback) {
                r.interactive = true
                this.log(
                  r,
                  '结构化输出不可用，已切换交互终端。请检查改动后输入下一条指令。\n',
                )
                this.execute(r, '', true)
              } else if (value !== 0 || failure)
                this.status(r, 'failed', failure || 'CLI 退出码 ' + value)
              else if (s.review && !/VERDICT:\s*PASS\s*$/i.test(s.last)) {
                if (
                  /VERDICT:\s*REJECT\s*$/i.test(s.last) &&
                  r.retries < r.maxRetries &&
                  r.index > 0 &&
                  !r.steps[r.index - 1].review
                ) {
                  r.index--
                  r.retries++
                  this.execute(r, s.last)
                } else this.status(r, 'blocked', '审阅未通过，需要人工处理。')
              } else if (r.index + 1 < r.steps.length) {
                r.index++
                this.execute(r)
              } else this.status(r, 'review_ready')
            } catch (e) {
              this.status(r, 'failed', e.message)
            }
          }
        },
      )
      this.live.set(r.id, handle)
    } catch (e) {
      this.status(r, 'failed', e.message)
    }
  }
  action(id, action, input = '') {
    const r = this.runs.get(id)
    if (!r) throw Error('任务不存在')
    const live = this.live.get(id)
    if (live) {
      if (action === 'input' && live.pty) {
        live.write(input)
        if (r.status === 'needs_approval') this.status(r, 'running')
        return
      }
      if (action === 'stop' || action === 'steer') {
        r.stopRequested = true
        if (action === 'steer') r.steer = input
        live.kill()
        return
      }
      throw Error('请先停止当前执行。')
    }
    if (['discarded', 'merged'].includes(r.status)) throw Error('任务已归档。')
    if (action === 'resolve' && r.conflict && !r.direct) {
      const c = r.conflict
      git(r.cwd, ['read-tree', '--reset', '-u', c.tree])
      r.base = c.head
      delete r.conflict
      r.index = Math.max(
        0,
        r.steps.findIndex((s) => !s.review),
      )
      this.execute(
        r,
        '解决以下 Git 冲突，保留两侧意图并验证结果。\n' + c.details,
      )
      return
    }
    if (action === 'reset') {
      reset(this.root, r)
      delete r.conflict
      r.index = 0
      r.retries = 0
      for (const step of r.steps) {
        delete step.session
        delete step.last
      }
      this.status(r, 'interrupted')
      return
    }
    if (action === 'resume' || action === 'terminal') {
      r.interactive = action === 'terminal'
      this.execute(r, input)
      return
    }
    if (action === 'merge' && r.status === 'review_ready') {
      const { files, diff } = changes(r)
      fs.writeFileSync(path.join(path.dirname(r.record), 'final.diff'), diff)
      if (/^\+(<{7} |={7}$|>{7} )/m.test(diff))
        throw Error('差异中仍有 Git 冲突标记。')
      let commit
      try {
        commit = merge(this.root, r)
      } catch (e) {
        if (!e.conflict) throw e
        r.conflict = e.conflict
        this.status(r, 'blocked', e.message + '\n' + e.conflict.details)
        return
      }
      Object.assign(r, { commit, files, status: 'merged' })
      this.persist(r)
      for (const s of [...r.steps].reverse()) {
        try {
          annotate(
            this.root,
            s.node,
            { status: 'merged', commit: commit.slice(0, 8) },
            (s.last?.split('\n').find(Boolean) || s.node.title).slice(0, 140) +
              ' · ' +
              files.join(', ') +
              ' · ' +
              commit.slice(0, 8),
          )
        } catch (e) {
          r.error = e.message
        }
      }
    } else if (action === 'discard') this.status(r, 'discarded')
    else throw Error('当前状态不能执行此操作。')
    if (!r.direct) {
      try {
        removeWorktree(this.root, r)
      } catch (e) {
        r.error = e.message
      }
    }
    this.persist(r)
  }
}
