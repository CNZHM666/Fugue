import {stripEncoding,withoutLogSinks} from './verification/powershell.mjs'
import {createHash} from 'node:crypto'

export const caseId = name => createHash('sha256').update(name).digest('hex').slice(0,24)

// CLI control channels and account credentials are not project test settings.
// Compare the remaining environment (including PATH, NODE_OPTIONS and all
// application variables) without storing its values.
export function testEnvironmentId(env){
  const entries=Object.entries(env).filter(([key])=>
    !/^(?:FUGUE_|CODEX_(?:HOME$|APP_|SESSION_|THREAD_|TOOL_CALL_|TASK_|INTERNAL_ORIGINATOR|WINDOWS_|PERMISSION_PROFILE|CI$|SAGE_|MCP_NODE_|APPLY_PATCH_|SHELL$|VERSION$|TECTONIC_)|(?:OPENAI|ANTHROPIC|GOOGLE|GEMINI|XAI)_API_KEY$|NODE_TEST_CONTEXT$|ELECTRON_RUN_AS_NODE$)/i.test(key))
  return caseId(JSON.stringify(entries.sort()))
}

// Retain only a relative test location and simple scalar assertion values.
// Full stack traces and arbitrary assertion payloads stay in the CLI log.
function assertionDetails(output){
  const details=[]
  for(const m of output.matchAll(/^not ok \d+ - ([^\r\n]+)\r?\n((?:[ \t]+[^\r\n]*\r?\n|\r?\n)*)/gm)){
    const block=m[2]
    const file=block.match(/^  location: ['"]?([^\r\n]+?)['"]?\r?$/m)?.[1].replace(/\\+/g,'/')
      .match(/(?:^|\/)((?:(?:tests?|__tests__)\/)?[\w.-]+\.[cm]?[jt]sx?:\d+(?::\d+)?)$/)?.[1]
    const expected=block.match(/^  expected: (-?\d{1,16}|true|false|null)\r?$/m)?.[1]
    const actual=block.match(/^  actual: (-?\d{1,16}|true|false|null)\r?$/m)?.[1]
    if(file&&expected!==undefined&&actual!==undefined)
      details.push({name:m[1].slice(0,100),file,expected,actual})
    if(details.length===8)break
  }
  return details
}

// Preserve top-level, non-skipped TAP names before clipping the tool output.
export function tapSummary(output){
  if(typeof output!=='string'||!/^TAP version 13\r?$/m.test(output)||!/^# tests \d+/m.test(output))return
  const cases=[],failed=[],names=[]
  let incomplete=output.match(/^TAP version 13\r?$/gm)?.length!==1
  const counts={}
  for(const [,key,count] of output.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/gm)){
    if(key in counts)incomplete=true
    counts[key]=Number(count)
  }
  for(const [,bad,num,name] of output.matchAll(/^(not )?ok (\d+) - ([^\r\n]+)/gm)){
    if(names.length>=32768){incomplete=true;break}
    if(+num!==names.length+1)incomplete=true
    if(/# (SKIP|TODO)\b/i.test(name))continue
    const list=bad?failed:cases
    if(list.length<200)list.push(name.slice(0,100))
    names.push(name)
  }
  // Display limits must never decide which cases can retire a failure.
  const ids=names.length>200||names.some(s=>s.length>=100)?names.map(caseId):undefined
  const assertions=failed.length?assertionDetails(output):[]
  return {cases,...(failed.length?{failed}:{}),...(assertions.length?{assertions}:{}),...(ids?{ids}:{}),...counts,
    ...(incomplete||names.length!==counts.tests?{incomplete:true}:{})}
}
// Only explicit tool events are rendered. Raw arguments and command output stay in the log.
export function activities(j) {
  const events = []
  const add = (kind, label, status = 'done', id) => {
    if (typeof label === 'string' && label.trim())
      events.push({ kind, label: label.trim(), status, id })
  }
  const update = j.step_update
  if (update?.step_type === 'tool' && update.tool_info) {
    const { parameters = {}, output } = update.tool_info
    const command = update.tool_name === 'run_command'
    const id = 'agy:' + update.conversation_id + ':' + update.step_index
    const code =
      typeof output === 'string' &&
      output.match(/^Command exited with code (-?\d+)\./i)?.[1]
    const status = ['FAILED', 'ERROR', 'CANCELLED'].includes(update.state)
      ? 'failed'
      : update.state !== 'DONE'
        ? 'running'
        : command
          ? code === '0'
            ? 'done'
            : code
              ? 'failed'
              : 'unknown'
          : 'done'
    add(
      command ? '命令' : ({read_file:'读取',view_file:'读取',write_to_file:'写入',replace_file_content:'编辑',multi_replace_file_content:'编辑',edit_file:'编辑',delete_file:'编辑'}[update.tool_name] || '工具'),
      command ? parameters.CommandLine : parameters.TargetFile || parameters.Path || update.tool_name,
      status,
      id,
    )
    if (command && events.length && typeof output === 'string') {
      events[0].output = output.slice(-4000)
      if(parameters.Cwd)events[0].cwd=parameters.Cwd
      const tap=tapSummary(output)
      if(tap)events[0].tap=tap
      if (code !== false && code !== undefined) events[0].exitCode = Number(code)
    }
  }
  const item = j.item
  if (item && ['item.started', 'item.completed'].includes(j.type)) {
    const status =
      j.type === 'item.started'
        ? 'running'
        : item.status === 'failed' || item.exit_code
          ? 'failed'
          : 'done'
    if (item.type === 'command_execution')
      add('命令', item.command, status, item.id)
    if (item.type === 'command_execution' && events.length && typeof item.cwd === 'string')
      events.at(-1).cwd = item.cwd
    if (item.type === 'command_execution' && events.length && j.type === 'item.completed' && Number.isInteger(item.exit_code))
      events.at(-1).exitCode = item.exit_code
    if (
      item.type === 'command_execution' &&
      events.length &&
      item.aggregated_output
    ) {
      events[0].output = String(item.aggregated_output).slice(-4000)
      const tap = tapSummary(item.aggregated_output)
      if (tap) events[0].tap = tap
    }
    if (item.type === 'file_change')
      for (const f of item.changes || [])
        add('文件变更', f.path, status, item.id && item.id + ':' + f.path)
    if (item.type === 'web_search') add('搜索', item.query, status, item.id)
    if (item.type === 'mcp_tool_call') add('工具', item.tool, status, item.id)
  }
  if (Array.isArray(j.message?.content))
    for (const b of j.message.content) {
      if (b?.type === 'tool_use') {
        const input = b.input || {}
        const kind = {
          Read: '读取',
          Edit: '编辑',
          Write: '写入',
          Bash: '命令',
          Grep: '搜索',
          Glob: '查找',
        }[b.name]
        add(
          typeof kind === 'string' ? kind : '工具',
          input.file_path || input.command || input.pattern || b.name,
          'running',
          b.id,
        )
      } else if (b?.type === 'tool_result' && b.tool_use_id) {
        const raw = typeof b.content === 'string'
          ? b.content
          : Array.isArray(b.content)
            ? b.content.filter(x => x?.type === 'text' && typeof x.text === 'string').map(x => x.text).join('\n')
            : ''
        const tap = raw ? tapSummary(raw) : undefined
        const code = Number.isInteger(b.exit_code) ? b.exit_code : Number.isInteger(b.exitCode) ? b.exitCode : undefined
        events.push({
          id: b.tool_use_id,
          status: b.is_error || code || tap?.fail ? 'failed' : 'done',
          ...(code==null?{toolResult:true}:{}),
          ...(raw ? { output: raw.slice(-4000) } : {}),
          ...(tap ? { tap } : {}),
          ...(code != null ? { exitCode: code } : {}),
        })
      }
    }
  return events
}
const timingByTurn = new WeakMap()
const isEditKind = (kind) => ['文件变更', '编辑', '写入'].includes(kind)
export const isTestCmd = (label = '') =>
  /(?:^|[;\s"'])(?:(?:npm|pnpm|yarn|bun)(?:\.cmd)?(?: run)? test|node (?:--test|(?:\.\/|\.\\)?(?:verify|check|test)\.[cm]?js)|pytest|vitest|jest|cargo test|go test|dotnet test|(?:python3?|py) -m (?:pytest|unittest))\b/i.test(label)

// Strip outer shell wrapper and here-string payloads before inspecting shell write patterns.
export function stripShellWrapper(label = '') {
  const raw = String(label || '').trim()
  const wrapped = raw.match(
    /^(?:"(?:[^"]+[\\/])?(?:pwsh|powershell|bash|sh|zsh)(?:\.exe)?"|(?:[^\s"']+[\\/])?(?:pwsh|powershell|bash|sh|zsh)(?:\.exe)?)\s+(?:(?:-no(?:profile|logo)|-noninteractive)\s+)*-(?:command|l?c)\s+(.+)$/is,
  )
  return stripEncoding((wrapped?.[1] || raw).replace(/^(["'])(.*)\1$/s, '$2').trim())
}

export function stripHereStrings(command = '') {
  return String(command || '')
    .replace(/@'[\s\S]*?\r?\n'@/g, "''")
    .replace(/@"[\s\S]*?\r?\n"@/g, '""')
}

export function isShellWrite(label = '') {
  const body = stripShellWrapper(label)
  if (!body) return false
  const skeleton = withoutLogSinks(stripHereStrings(body))
  const cmd=skeleton.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g,'_')
  if(/(?:^|[;|&\n])\s*(?:(?:cp|mv|rm|Copy-Item|Move-Item|Remove-Item|New-Item|git\s+apply)\s|sed\s+[^;|]*-i|python3?\s+-c\b)/i.test(cmd)||
     /(?:^|[^=>])>{1,2}\s*(?![&>\s])(?!(?:\/dev\/null|nul|\$null)(?:\s|$))[^\s]+/i.test(cmd))return true
  if (
    /\b(?:Set-Content|Add-Content|Out-File|Tee-Object)\b|(?:\bSystem\.IO\.|\bIO\.)File\]?::(?:WriteAll(?:Text|Bytes|Lines)|AppendAll(?:Text|Lines))\b/i.test(
      skeleton,
    )
  )
    return true
  if (
    /\b(?:writeFileSync|appendFileSync|writeFile)\s*\(/.test(skeleton) &&
    !/\b(?:mkdtempSync|tmpdir)\b/.test(skeleton)
  )
    return true
  if (
    /<<-?\s*['"]?[A-Za-z_]\w*['"]?\s*(?:>>?|\|\s*tee\b)|\btee\s+(?:-a\s+)?(?!\/dev\/null\b)[^\s|;&]+/i.test(
      skeleton,
    )
  )
    return true
  return false
}

export const isEditAction = (a) =>
  a.status === 'done' &&
  (isEditKind(a.kind) || (a.kind === '命令' && isShellWrite(a.label)))

export function unionMs(intervals) {
  const clean = (intervals || [])
    .filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]) && x[1] > x[0])
    .sort((a, b) => a[0] - b[0])
  if (!clean.length) return 0
  let ms = 0,
    [start, end] = clean[0]
  for (let i = 1; i < clean.length; i++) {
    const [s, e] = clean[i]
    if (s <= end) end = Math.max(end, e)
    else {
      ms += end - start
      start = s
      end = e
    }
  }
  return ms + (end - start)
}

function timingFor(turn) {
  let state = timingByTurn.get(turn)
  if (!state) {
    state = {
      turnStartedAt: null,
      firstResponseAt: null,
      firstToolAt: null,
      firstEditAt: null,
      lastEditAt: null,
      cmdCount: 0,
      editCount: 0,
      shellWriteCount: 0,
      testCount: 0,
      cmdIntervals: [],
      editIntervals: [],
      shellWriteIntervals: [],
      testIntervals: [],
      reasoningIntervals: [],
      open: new Map(),
      reasoningOpen: new Map(),
    }
    timingByTurn.set(turn, state)
  }
  return state
}

export function summarizeTiming(turn, end = turn.end ?? Date.now()) {
  const base = turn.time
  if (!Number.isFinite(base)) return null
  const state = timingByTurn.get(turn)
  const elapsedMs = Math.max(0, end - base)
  const rel = (at) => (Number.isFinite(at) ? Math.max(0, at - base) : null)
  const cmdIntervals = state ? [...state.cmdIntervals] : []
  const editIntervals = state ? [...state.editIntervals] : []
  const shellWriteIntervals = state ? [...state.shellWriteIntervals] : []
  const testIntervals = state ? [...state.testIntervals] : []
  const reasoningIntervals = state ? [...state.reasoningIntervals] : []
  if (state) {
    for (const item of state.open.values()) {
      if (end > item.start) {
        if (item.kind === '命令') {
          cmdIntervals.push([item.start, end])
          if (isTestCmd(item.label)) testIntervals.push([item.start, end])
          if (isShellWrite(item.label)) shellWriteIntervals.push([item.start, end])
        } else if (isEditKind(item.kind)) editIntervals.push([item.start, end])
      }
    }
    for (const start of state.reasoningOpen.values()) {
      if (end > start) reasoningIntervals.push([start, end])
    }
  }
  const startupMs = rel(state?.turnStartedAt)
  const cmdWallMs = unionMs(cmdIntervals)
  const editWallMs = unionMs(editIntervals)
  const shellWriteWallMs = unionMs(shellWriteIntervals)
  const testWallMs = unionMs(testIntervals)
  const toolWallMs = unionMs([...cmdIntervals, ...editIntervals])
  const reasoningWallMs = unionMs(reasoningIntervals)
  const startupInterval = startupMs ? [[base, base + startupMs]] : []
  const categorizedMs = unionMs([...startupInterval, ...cmdIntervals, ...editIntervals, ...reasoningIntervals])
  const m0 = Array.isArray(turn.meter) ? turn.meter[0] : null
  const promptTokens = Number.isFinite(turn.contextMetrics?.estimatedTokens)
    ? turn.contextMetrics.estimatedTokens
    : null
  const hasRead = m0 && Number.isSafeInteger(m0.read) && m0.read >= 0 && m0.read <= (m0.input ?? m0.total)
  const uncached = m0 && Number.isSafeInteger(m0.input) && hasRead ? m0.input - m0.read : null
  const firstCall = m0
    ? {
        input: Number.isSafeInteger(m0.input) ? m0.input : null,
        read: hasRead ? m0.read : null,
        uncached,
        output: Number.isSafeInteger(m0.output) ? m0.output : null,
        thought: Number.isSafeInteger(m0.thought) ? m0.thought : null,
        promptTokens,
        prefixGap: uncached != null && promptTokens != null ? uncached - promptTokens : null,
        reusedSession: !!turn.session,
      }
    : null
  return {
    elapsedMs,
    startupMs,
    firstResponseMs: rel(state?.firstResponseAt),
    firstToolMs: rel(state?.firstToolAt),
    firstEditMs: rel(state?.firstEditAt),
    lastEditMs: rel(state?.lastEditAt),
    cmdWallMs,
    cmdCount: state?.cmdCount || 0,
    editWallMs,
    editCount: state?.editCount || 0,
    shellWriteWallMs,
    shellWriteCount: state?.shellWriteCount || 0,
    testWallMs,
    testCount: state?.testCount || 0,
    toolWallMs,
    reasoningWallMs,
    unclassifiedMs: Math.max(0, elapsedMs - categorizedMs),
    firstCall,
  }
}

export function recordEvent(turn, type, value, now = Date.now()) {
  const state = Number.isFinite(turn.time) ? timingFor(turn) : null
  if (type === 'phase' && state && value && typeof value === 'object') {
    if(value.kind==='permissions'){
      const {requested,sandbox,approval}=value
      turn.runtimePermissions={requested,sandbox,approval}
    }
    const at = Number.isFinite(value.at) ? value.at : now
    if ((value.kind === 'turnStarted' || value.kind === 'userMessage') && state.turnStartedAt == null)
      state.turnStartedAt = at
    if (value.kind === 'reasoning') {
      if (state.firstResponseAt == null) state.firstResponseAt = at
      const key = value.id || 'default'
      if (value.status === 'running') state.reasoningOpen.set(key, at)
      else if (value.status === 'done') {
        const start = state.reasoningOpen.get(key)
        state.reasoningOpen.delete(key)
        if (start != null && at > start) state.reasoningIntervals.push([start, at])
      }
      turn.thinking = state.reasoningOpen.size > 0
    }
    return
  }
  if (type === 'session' && state && state.turnStartedAt == null) {
    state.turnStartedAt = now
  }
  if (type === 'meter') {
    turn.meter = value
    turn.tokens = value.reduce((sum, x) => sum + x.total, 0)
  }
  if (type === 'activity') {
    const list = (turn.activities ??= [])
    const prior = value.id && list.find((x) => x.id === value.id)
    if (state) {
      const kind = value.kind || prior?.kind
      const label = value.label || prior?.label || ''
      if (kind && state.firstToolAt == null) state.firstToolAt = now
      if (value.status === 'running') {
        if (value.id) state.open.set(value.id, { kind, label, start: now })
        if ((isEditKind(kind) || (kind === '命令' && isShellWrite(label))) && state.firstEditAt == null)
          state.firstEditAt = now
      } else if (value.status === 'done' || value.status === 'failed') {
        const open = value.id ? state.open.get(value.id) : null
        if (open) state.open.delete(value.id)
        const start = open
          ? open.start
          : Number.isFinite(value.durationMs) && value.durationMs > 0
            ? Math.max(turn.time, now - value.durationMs)
            : now
        if (kind === '命令') {
          state.cmdCount++
          if (now > start) state.cmdIntervals.push([start, now])
          if (isTestCmd(label)) {
            state.testCount++
            if (now > start) state.testIntervals.push([start, now])
          }
          if (isShellWrite(label)) {
            state.shellWriteCount++
            if (value.status === 'done') {
              if (state.firstEditAt == null) state.firstEditAt = start
              state.lastEditAt = Math.max(state.lastEditAt ?? 0, now)
            }
            if (now > start) state.shellWriteIntervals.push([start, now])
          }
        } else if (isEditKind(kind)) {
          state.editCount++
          if (state.firstEditAt == null) state.firstEditAt = start
          state.lastEditAt = Math.max(state.lastEditAt ?? 0, now)
          if (now > start) state.editIntervals.push([start, now])
        }
      }
    }
    if (prior && value.toolResult && prior.kind==='命令' && value.exitCode==null) {
      // Claude reports tool success, not a process exit code. Only infer a
      // test failure code when the test reporter also recorded a failure.
      if(value.status==='done')value.exitCode=0
      else if(value.tap?.fail)value.exitCode=1
    }
    if (prior) Object.assign(prior, value)
    else if (value.kind) {
      value.order = turn.order = (turn.order || 0) + 1
      list.push(value)
      if (list.length > 300){
        const removed=list.shift()
        if(removed.kind==='命令'&&isTestCmd(removed.label))turn.evidenceOverflow=true
      }
    }
  }
  if (type === 'message') delete turn.partial
  if (type === 'message' && value.trim() && turn.reply !== value) {
    if (state && state.firstResponseAt == null) state.firstResponseAt = now
    if (turn.reply && !value.startsWith(turn.reply)) {
      ;(turn.notes ??= []).push(turn.reply)
      ;(turn.noteOrder ??= []).push(turn.replyOrder || 0)
    }
    turn.replyOrder = turn.order = (turn.order || 0) + 1
    turn.reply = value
    delete turn.partial
  }
  if (type === 'partial') {
    if (state && value && state.firstResponseAt == null) state.firstResponseAt = now
    turn.partial = value
  }
  if (type === 'exit') {
    if (turn.reply) delete turn.partial
    turn.end = now
    if (Number.isFinite(turn.time)) {
      turn.timing = summarizeTiming(turn, now)
      timingByTurn.delete(turn)
    }
    for (const a of turn.activities || [])
      if (a.status === 'running') a.status = 'unknown'
  }
}
