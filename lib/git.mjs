import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

export function git(cwd, args, options = {}) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      ...options,
    }).trimEnd()
  } catch (e) {
    throw Object.assign(
      Error(
        e.stderr?.toString().trim() || e.stdout?.toString().trim() || e.message,
      ),
      { stdout: e.stdout?.toString(), code: e.status },
    )
  }
}
export function setup(root, r) {
  r.base = git(root, ['rev-parse', 'HEAD'])
  r.branch = git(root, ['symbolic-ref', '--short', 'HEAD'])
  r.cwd = r.direct ? root : path.join(root, '.agent-runs', 'worktrees', r.id)
  if (!r.direct) {
    git(root, ['worktree', 'add', '--detach', r.cwd, r.base])
    for (const dir of ['node_modules', '.venv']) {
      const source = path.join(root, dir),
        target = path.join(r.cwd, dir)
      if (fs.existsSync(source) && !fs.existsSync(target))
        fs.symlinkSync(
          source,
          target,
          process.platform === 'win32' ? 'junction' : 'dir',
        )
    }
  } else if (git(root, ['status', '--porcelain', '--', ...scope]))
    throw Error('直写模式需要干净的代码工作区。')
}
const scope = [
  '.',
  ':(exclude)PLAN.md',
  ':(exclude).agent-runs',
  ':(exclude)node_modules',
  ':(exclude).venv',
]
function snapshot(r, fn) {
  const index = path.join(path.dirname(r.record), 'index-' + randomUUID())
  const options = { env: { ...process.env, GIT_INDEX_FILE: index } }
  try {
    git(r.cwd, ['read-tree', r.base], options)
    const names = git(
      r.cwd,
      [
        'ls-files',
        '--modified',
        '--others',
        '--exclude-standard',
        '--deduplicate',
        '-z',
        '--',
        ...scope,
      ],
      options,
    )
    if (names)
      git(
        r.cwd,
        [
          '--literal-pathspecs',
          'add',
          '-A',
          '--pathspec-from-file=-',
          '--pathspec-file-nul',
        ],
        { ...options, input: names },
      )
    return fn(options)
  } finally {
    fs.rmSync(index, { force: true })
  }
}
export function changes(r) {
  return snapshot(r, (o) => ({
    diff: git(r.cwd, ['diff', '--cached', '--no-ext-diff', r.base], o),
    files: git(r.cwd, ['diff', '--cached', '--name-only', '-z', r.base], o)
      .split('\0')
      .filter(Boolean),
  }))
}
export function merge(root, r) {
  if (git(root, ['symbolic-ref', '--short', 'HEAD']) !== r.branch)
    throw Error('请先切回任务启动时的分支 ' + r.branch)
  if (git(root, ['diff', '--cached', '--name-only']))
    throw Error('请先处理主工作区已暂存的改动。')
  if (r.direct && git(root, ['rev-parse', 'HEAD']) !== r.base)
    throw Error('直写期间 HEAD 已变化，请手动审查。')
  const head = git(root, ['rev-parse', 'HEAD'])
  const tree = snapshot(r, (o) => git(r.cwd, ['write-tree'], o))
  const message = 'Fugue: ' + r.title.replace(/\s+/g, ' ').slice(0, 120)
  const delivery = git(root, ['commit-tree', tree, '-p', r.base, '-m', message])
  let mergedTree
  try {
    mergedTree = git(root, [
      'merge-tree',
      '--write-tree',
      head,
      delivery,
    ]).split('\n')[0]
  } catch (e) {
    const markerTree = e.stdout?.split('\n')[0].trim()
    if (e.code !== 1 || !/^[a-f0-9]{40,64}$/.test(markerTree)) throw e
    throw Object.assign(Error('合并冲突，请审阅冲突文件或生成修复方案。'), {
      conflict: { head, tree: markerTree, details: e.stdout },
    })
  }
  const commit = git(root, [
    'commit-tree',
    mergedTree,
    '-p',
    head,
    '-m',
    message,
  ])
  if (r.direct) {
    git(root, ['update-ref', 'HEAD', commit, head])
    git(root, ['reset', '-q', 'HEAD', '--', ...scope])
  } else git(root, ['merge', '--ff-only', commit])
  return commit
}
export function removeWorktree(root, r) {
  const expected = path.join(root, '.agent-runs', 'worktrees', r.id)
  if (r.direct || r.cwd !== expected) throw Error('工作区路径不匹配。')
  for (const name of ['node_modules', '.venv']) {
    const link = path.join(expected, name)
    if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink())
      fs.unlinkSync(link)
  }
  git(root, ['worktree', 'remove', '--force', expected])
}
export function reset(root, r) {
  const expected = path.join(root, '.agent-runs', 'worktrees', r.id)
  if (
    r.direct ||
    r.cwd !== expected ||
    fs.realpathSync.native(expected) !==
      path.join(fs.realpathSync.native(root), '.agent-runs', 'worktrees', r.id)
  )
    throw Error('只可重置隔离工作区。')
  git(r.cwd, ['reset', '--hard', r.base])
  git(r.cwd, ['clean', '-fd', '-e', 'node_modules', '-e', '.venv'])
}
