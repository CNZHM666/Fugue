import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { defaultHome } from './preferences.mjs'
import { workspaceTree } from './git.mjs'

const MAX_CHECKS = 10
const MAX_OUTPUT = 6000
const DEFAULT_TIMEOUT_SEC = 300

function projectKey(root) {
  let real = String(root || '')
  try { real = fs.realpathSync(real) } catch {}
  return createHash('sha256').update(real.toLowerCase()).digest('hex').slice(0, 24)
}

function storeFile(home = defaultHome()) {
  return path.join(home, 'project-checks.json')
}

function readAll(home = defaultHome()) {
  const file = storeFile(home)
  try {
    if (!fs.existsSync(file)) return {}
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeAll(home, data) {
  fs.mkdirSync(home, { recursive: true })
  const file = storeFile(home)
  const tmp = file + '.' + randomUUID().slice(0, 8) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
  fs.renameSync(tmp, file)
}

export function sanitizeCheckItem(raw) {
  if (!raw || typeof raw !== 'object') return null
  const command = String(raw.command || '').replace(/[\r\n]+/g, ' ').trim()
  if (!command || command.length > 300) return null
  const name = String(raw.name || command).replace(/[\r\n]+/g, ' ').trim().slice(0, 80) || command.slice(0, 80)
  const rawId = typeof raw.id === 'string' ? raw.id.trim() : ''
  const id = /^[\w-]{4,48}$/.test(rawId) ? rawId : 'chk_' + createHash('sha256').update(command).digest('hex').slice(0, 12)
  const timeoutSec = Math.max(10, Math.min(900, Number.isFinite(Number(raw.timeoutSec)) ? Math.round(Number(raw.timeoutSec)) : DEFAULT_TIMEOUT_SEC))
  return {
    id,
    name,
    command,
    enabled: raw.enabled !== false,
    timeoutSec,
    approvedAt: Number.isFinite(raw.approvedAt) ? raw.approvedAt : Date.now(),
  }
}

export function readProjectChecks(root, home = defaultHome()) {
  if (!root) return []
  const db = readAll(home)
  const entry = db[projectKey(root)]
  if (!Array.isArray(entry?.checks)) return []
  return entry.checks.map(sanitizeCheckItem).filter(Boolean).slice(0, MAX_CHECKS)
}

export function saveProjectChecks(root, checks, home = defaultHome()) {
  if (!root) throw Error('请指定项目路径。')
  if (!Array.isArray(checks)) throw Error('检查配置格式无效。')
  const seen = new Set()
  const clean = []
  for (const item of checks) {
    const c = sanitizeCheckItem(item)
    if (!c || seen.has(c.id)) continue
    seen.add(c.id)
    clean.push(c)
    if (clean.length >= MAX_CHECKS) break
  }
  const db = readAll(home)
  db[projectKey(root)] = {
    root: String(root),
    updated: Date.now(),
    checks: clean,
  }
  writeAll(home, db)
  return clean
}

// Read-only suggestion scan. Never auto-approved or executed without explicit host confirmation.
export function detectProjectChecks(root) {
  if (!root || !fs.existsSync(root)) return []
  const suggestions = []
  const add = (name, command) => {
    if (suggestions.some((s) => s.command === command)) return
    suggestions.push({
      id: 'chk_' + createHash('sha256').update(command).digest('hex').slice(0, 12),
      name,
      command,
      enabled: true,
      timeoutSec: DEFAULT_TIMEOUT_SEC,
      suggested: true,
    })
  }
  try {
    const pkgPath = path.join(root, 'package.json')
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
      const pm = fs.existsSync(path.join(root, 'pnpm-lock.yaml'))
        ? 'pnpm'
        : fs.existsSync(path.join(root, 'yarn.lock'))
          ? 'yarn'
          : 'npm'
      const runCmd = (key) => (key === 'test' && pm === 'npm' ? 'npm test' : pm === 'npm' ? `npm run ${key}` : `${pm} ${key}`)
      const order = [
        ['typecheck', '类型检查'],
        ['check', '项目检查'],
        ['lint', '代码规范检查'],
        ['test', '自动化测试'],
        ['build', '构建检查'],
      ]
      for (const [key, label] of order) {
        if (typeof scripts[key] === 'string' && scripts[key].trim() && !/no test specified/i.test(scripts[key])) {
          add(label, runCmd(key))
        }
      }
    }
  } catch {}
  try {
    if (fs.existsSync(path.join(root, 'Cargo.toml'))) add('Cargo 测试', 'cargo test')
    if (fs.existsSync(path.join(root, 'go.mod'))) add('Go 测试', 'go test ./...')
    if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'pytest.ini'))) {
      add('Pytest 测试', 'pytest')
    }
  } catch {}
  return suggestions.slice(0, MAX_CHECKS)
}

function cleanEnv() {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(?:FUGUE_|ELECTRON_RUN_AS_NODE$)/i.test(k)) continue
    env[k] = v
  }
  return env
}

function runOneCommand(command, cwd, timeoutSec = DEFAULT_TIMEOUT_SEC, signal) {
  return new Promise((resolve) => {
    const started = Date.now()
    const isWin = process.platform === 'win32'
    const exe = isWin
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : '/bin/sh'
    const args = isWin
      ? ['-NoLogo', '-NoProfile', '-Command', `${command}; if ($LASTEXITCODE -ne $null) { exit $LASTEXITCODE }`]
      : ['-c', command]
    let output = ''
    let timedOut = false
    let settled = false
    const append = (chunk) => {
      output += String(chunk || '')
      if (output.length > MAX_OUTPUT * 2) output = output.slice(-MAX_OUTPUT)
    }
    const child = spawn(exe, args, { cwd, env: cleanEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const finish = (exitCode) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      const trimmed = output.trim()
      const outputTail = trimmed.length > MAX_OUTPUT ? '…' + trimmed.slice(-(MAX_OUTPUT - 1)) : trimmed
      resolve({
        ok: !timedOut && exitCode === 0,
        exitCode: Number.isInteger(exitCode) ? exitCode : -1,
        durationMs: Math.max(0, Date.now() - started),
        timedOut,
        outputTail,
      })
    }
    const killTree = () => {
      try {
        if (isWin && child.pid) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        } else {
          child.kill('SIGTERM')
        }
      } catch {}
    }
    const onAbort = () => {
      timedOut = true
      killTree()
    }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree()
    }, Math.max(10, timeoutSec) * 1000)
    timer.unref?.()
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('error', (err) => {
      append('\n' + (err?.message || String(err)))
      finish(-1)
    })
    child.on('close', (code) => finish(code))
  })
}

export async function runNativeChecks(root, run, { checkIds, home = defaultHome(), signal, runner = runOneCommand } = {}) {
  const approved = readProjectChecks(root, home)
  if (!approved.length) {
    throw Error('当前项目尚未配置已批准的检查命令。请在本机项目设置中确认检查命令后再运行。')
  }
  let selected
  if (Array.isArray(checkIds) && checkIds.length) {
    const byId = new Map(approved.map((c) => [c.id, c]))
    selected = []
    for (const id of [...new Set(checkIds)]) {
      const item = byId.get(id)
      if (!item) throw Error('包含未在本机批准的检查项，已拒绝执行。')
      selected.push(item)
    }
  } else {
    selected = approved.filter((c) => c.enabled !== false)
  }
  if (!selected.length) throw Error('当前项目没有已启用的检查命令。')
  const cwd = run?.cwd && fs.existsSync(run.cwd) ? run.cwd : root
  if (!cwd || !fs.existsSync(cwd)) throw Error('任务工作区不可用，无法运行检查。')

  const startedAt = Date.now()
  const safeTree = () => {
    if (!run?.cwd || !run?.record) return ''
    try { return workspaceTree(run) || '' } catch { return '' }
  }
  const beforeTree = safeTree()
  const results = []
  for (const item of selected) {
    const res = await runner(item.command, cwd, item.timeoutSec, signal)
    results.push({
      id: item.id,
      name: item.name,
      command: item.command,
      ...res,
    })
  }
  const afterTree = safeTree()
  const treeChanged = !!(beforeTree && afterTree && beforeTree !== afterTree)
  const passed = results.filter((r) => r.ok).length
  const failed = results.length - passed
  return {
    ranAt: Date.now(),
    durationMs: Math.max(0, Date.now() - startedAt),
    tree: afterTree || beforeTree || '',
    treeChanged,
    ok: failed === 0 && !treeChanged,
    passed,
    failed,
    total: results.length,
    results,
  }
}

export const VERIFICATION_STATES = {
  passed: { state: 'passed', icon: '🟢', label: '验证通过' },
  unverified: { state: 'unverified', icon: '🟡', label: '待验证' },
  failed: { state: 'failed', icon: '🔴', label: '验证失败' },
  needs_review: { state: 'needs_review', icon: '🔵', label: '待复核' },
}

// Unified 4-state verification view for desktop, mobile, and delivery ledger.
export function evaluateVerificationState(run, { currentTree = '', approvedChecks = [] } = {}) {
  const hasApprovedChecks = Array.isArray(approvedChecks) && approvedChecks.some((c) => c.enabled !== false)
  const tree = currentTree || run?.undoTree || run?.reviewTree || run?.localEvidence?.tree || run?.snapshots?.at(-1)?.tree || ''
  const nc = run?.nativeChecks
  const ncCurrent = !!(nc && (!tree || !nc.tree || nc.tree === tree))
  const reviewer = run?.steps?.at(-1)?.review ? run.steps.at(-1) : null
  const reviewPending = !!(
    reviewer &&
    !reviewer.localReview &&
    !reviewer.skippedReview &&
    !/VERDICT:\s*PASS\s*$/i.test(reviewer.last || '') &&
    run?.status !== 'merged' &&
    run?.status !== 'completed'
  )

  if (ncCurrent && !nc.ok) {
    const failedNames = (nc.results || []).filter((r) => !r.ok).map((r) => r.name)
    return {
      ...VERIFICATION_STATES.failed,
      detail: nc.treeChanged
        ? '检查期间工作区文件发生变化，请重新运行检查'
        : '原生检查未通过：' + (failedNames.join('、') || `${nc.failed}/${nc.total} 项失败`),
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc,
    }
  }

  if (ncCurrent && nc.ok) {
    if (reviewPending && run?.steps?.at(-1)?.node?.meta?.review_required === '1') {
      return {
        ...VERIFICATION_STATES.needs_review,
        detail: `原生检查已通过 (${nc.passed}/${nc.total})，等待独立复核`,
        hasApprovedChecks,
        canRunChecks: hasApprovedChecks,
        nativeChecks: nc,
      }
    }
    return {
      ...VERIFICATION_STATES.passed,
      detail: `原生检查通过 (${nc.passed}/${nc.total})`,
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc,
    }
  }

  const issueText = String(run?.verificationIssue || run?.error || '')
  if (run?.status === 'failed' || (run?.status === 'blocked' && /存在未通过的测试命令|测试失败|未通过/.test(issueText))) {
    return {
      ...VERIFICATION_STATES.failed,
      detail: issueText || '存在未解决的验证失败',
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc || null,
    }
  }

  if (run?.verificationState === 'unverified' || (run?.status === 'blocked' && /缺少当前版本的测试证据|测试.*来自旧版本|文件已变更/.test(issueText))) {
    return {
      ...VERIFICATION_STATES.unverified,
      detail: issueText || '代码修改后缺少当前版本的检查通过记录',
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc || null,
    }
  }

  if (reviewPending) {
    return {
      ...VERIFICATION_STATES.needs_review,
      detail: '等待独立模型复核',
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc || null,
    }
  }

  if (run?.status === 'merged' || run?.status === 'completed' || reviewer?.localReview || /VERDICT:\s*PASS\s*$/i.test(reviewer?.last || '')) {
    return {
      ...VERIFICATION_STATES.passed,
      detail: reviewer?.localReview ? '实测通过' : '已通过验证',
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc || null,
    }
  }

  if (run?.readOnlyRun || run?.steps?.every((s) => s.readOnly)) {
    return {
      ...VERIFICATION_STATES.passed,
      detail: '只读任务',
      hasApprovedChecks,
      canRunChecks: false,
      nativeChecks: null,
    }
  }

  const hasCurrentGreenAgentCheck = (run?.snapshots || []).some(
    (t) => (!tree || t.tree === tree) && (t.handoff?.checks || []).some(([, st]) => st === 'done'),
  )
  if (hasCurrentGreenAgentCheck && !issueText) {
    return {
      ...VERIFICATION_STATES.passed,
      detail: '执行期测试在当前版本已通过',
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc || null,
    }
  }

  return {
    ...VERIFICATION_STATES.unverified,
    detail: hasApprovedChecks ? '尚未对当前版本运行项目检查' : '未配置项目原生检查命令，待人工核对',
    hasApprovedChecks,
    canRunChecks: hasApprovedChecks,
    nativeChecks: nc || null,
  }
}
