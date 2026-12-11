import { spawn, spawnSync } from 'cross-spawn'
import * as pty from 'node-pty'
import { createInterface } from 'node:readline'

const defaults = { codex: 'codex', claude: 'claude', antigravity: 'agy' }
export const agentOf = (title) =>
  /^@(codex|claude|antigravity|agy)\b/
    .exec(title)?.[1]
    ?.replace(/^agy$/, 'antigravity')
export function launch(
  { agent, cwd, session, prompt, review, interactive, commands },
  event,
) {
  const config = commands[agent]
  const cmd =
    typeof config === 'string' ? config : config?.command || defaults[agent]
  const prefix = config?.args || []
  const env = { ...process.env }
  for (const key of [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
  ])
    delete env[key]
  if (!cmd) throw Error('未识别的 Agent')
  if (review && agent !== 'codex') throw Error('只读审阅请使用 @codex。')
  if (interactive) {
    if (review) throw Error('流水线审阅需要结构化模式。')
    const resume = session
      ? agent === 'codex'
        ? ['resume', session]
        : [agent === 'claude' ? '--resume' : '--conversation', session]
      : []
    const term = pty.spawn(
      cmd,
      [...prefix, ...resume, ...(prompt ? [prompt] : [])],
      { cwd, cols: 100, rows: 32, env },
    )
    term.onData((s) => {
      event('log', s)
      if (
        /\[y\/n\]|\(y\/n\)|do you (?:want to allow|approve)|是否允许/i.test(s)
      )
        event('approval', true)
    })
    term.onExit(({ exitCode }) => event('exit', exitCode))
    return { write: (s) => term.write(s), kill: () => term.kill(), pty: true }
  }
  let args
  if (agent === 'codex')
    args = [
      'exec',
      '--sandbox',
      review ? 'read-only' : 'workspace-write',
      ...(session ? ['resume', session] : []),
      '--json',
      '-',
    ]
  if (agent === 'claude')
    args = [
      '-p',
      '--verbose',
      '--output-format',
      'stream-json',
      ...(session ? ['--resume', session] : []),
    ]
  if (agent === 'antigravity')
    args = [
      '-p',
      prompt,
      '--output-format',
      'stream-json',
      ...(session ? ['--conversation', session] : []),
    ]
  const child = spawn(cmd, [...prefix, ...args], {
    cwd,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })
  child.stdin.on('error', () => {})
  child.stdin.end(agent === 'antigravity' ? '' : prompt)
  child.stderr.setEncoding('utf8').on('data', (s) => event('log', s))
  let recognized = false
  createInterface({ input: child.stdout }).on('line', (line) => {
    event('log', line + '\n')
    let j
    try {
      j = JSON.parse(line)
    } catch {
      return
    }
    if (j.type || j.event) recognized = true
    const sessionId =
      j.thread_id ||
      j.session_id ||
      j.conversation_id ||
      j.step_update?.conversation_id ||
      j.result?.conversation_id
    if (typeof sessionId === 'string') event('session', sessionId)
    const msg =
      j.item?.type === 'agent_message'
        ? j.item.text
        : j.result?.response ||
          j.result ||
          j.message?.content
            ?.filter?.((v) => v.type === 'text')
            .map((v) => v.text)
            .join('\n')
    if (typeof msg === 'string') event('message', msg)
    if (
      j.is_error ||
      j.type === 'turn.failed' ||
      (j.result?.status && j.result.status !== 'SUCCESS')
    )
      event('error', j.error?.message || 'Agent 返回失败')
  })
  child.on('error', (e) => event('error', e.message))
  child.on('close', (code) => {
    if (code === 0 && !recognized)
      event('unstructured', 'CLI 未返回结构化事件。')
    event('exit', code)
  })
  return {
    kill: () => {
      if (!child.pid) return
      if (process.platform === 'win32')
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
        })
      else {
        try {
          process.kill(-child.pid, 'SIGINT')
        } catch {}
      }
    },
  }
}
