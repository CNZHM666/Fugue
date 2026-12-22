import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import { readPlan, savePlan } from './outline.mjs'

function cleanChatText(value) {
  if (typeof value !== 'string') return ''
  return stripVTControlCharacters(value)
    .replace(/<(?:system-reminder|environment_context|permissions instructions|user_instructions|ide_opened_file|local-command-caveat|command-name|command-message|command-args)[^>]*>[\s\S]*?<\/(?:system-reminder|environment_context|permissions instructions|user_instructions|ide_opened_file|local-command-caveat|command-name|command-message|command-args)>/gi, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const digest = (value) => createHash('sha256').update(value).digest('hex')
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

const INTERNAL_PROMPT_RE = /^(?:只读规划。|规划阶段本身只读。|当前是\s*Fugue\s*已分配的执行步骤|当前仅负责最终只读验收|【增量复核续接】|【独立只读复核追问】|沿用原目标、权限和限制，仅继续下列未完成事项|继续同一工作区里的未完成任务|定时只读检查。|只改写下列清单|请根据以下\s*Git\s*差异生成|按以下\s*Git\s*差异生成)/u

export function isFugueInternalPrompt(text = '') {
  return INTERNAL_PROMPT_RE.test(String(text || '').trimStart())
}

function fugueSessionIds(root) {
  const ids = new Set()
  if (!root) return ids
  const runsDir = path.join(root, '.agent-runs', 'runs')
  let files
  try {
    files = fs.readdirSync(runsDir)
  } catch {
    return ids
  }
  for (const name of files) {
    if (!name.endsWith('.json')) continue
    try {
      const data = JSON.parse(fs.readFileSync(path.join(runsDir, name), 'utf8'))
      for (const s of data?.steps || []) {
        if (typeof s?.session === 'string' && s.session) ids.add(s.session)
        if (s?.sessionsByAgent && typeof s.sessionsByAgent === 'object') {
          for (const v of Object.values(s.sessionsByAgent)) {
            if (typeof v === 'string' && v) ids.add(v)
          }
        }
      }
      for (const t of data?.snapshots || []) {
        if (typeof t?.session === 'string' && t.session) ids.add(t.session)
      }
    } catch {}
  }
  return ids
}

export function localSessions(provider, root) {
  const roots = {
    pi:
      process.env.PI_CODING_AGENT_SESSION_DIR ||
      path.join(
        process.env.PI_CODING_AGENT_DIR ||
          path.join(os.homedir(), '.pi', 'agent'),
        'sessions',
      ),
    codex: path.join(
      process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
      'sessions',
    ),
    claude: path.join(
      process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
      'projects',
    ),
  }
  if (!Object.hasOwn(roots, provider))
    throw Error('请选择 Codex、Claude Code 或 Pi。')
  const found = []
  const titles = new Map()
  const index = path.join(path.dirname(roots.codex), 'session_index.jsonl')
  if (provider === 'codex' && fs.existsSync(index)) {
    for (const line of fs.readFileSync(index, 'utf8').split('\n')) {
      try {
        const j = JSON.parse(line)
        if (j.thread_name) titles.set(j.id, j.thread_name)
      } catch {}
    }
  }
  const internalIds = root ? fugueSessionIds(root) : new Set()
  function walk(dir, archived = false) {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const file = path.join(dir, e.name)
      if (
        e.isDirectory() &&
        !['subagents', 'tool-results', '.git'].includes(e.name)
      )
        walk(file, archived)
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const stat = fs.statSync(file, { throwIfNoEntry: false })
        if (!stat?.size) continue
        const id = e.name.match(
          /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i,
        )?.[0]
        const head = sessionHeader(file, stat)
        if (root && !matchesProject(root, head.cwd)) continue
        const sid = head.session || id
        if (sid && internalIds.has(sid)) continue
        if (isFugueInternalPrompt(head.firstUser || head.title)) continue
        found.push({
          key: digest(file),
          session: sid,
          name:
            titles.get(id) ||
            head.title ||
            '会话 ' + (id || e.name).slice(0, 8),
          project: head.project,
          cwd: head.cwd,
          rounds: head.rounds,
          archived,
          date: stat.mtimeMs,
          file,
          provider,
        })
      }
    }
  }
  if (fs.existsSync(roots[provider])) walk(roots[provider])
  if (provider === 'codex')
    walk(path.join(path.dirname(roots.codex), 'archived_sessions'), true)
  return found.sort((a, b) => b.date - a.date)
}
const headers = new Map()
function sessionHeader(file, stat) {
  if (headers.get(file)?.stamp === stat.mtimeMs) return headers.get(file)
  const header = {
    title: '',
    firstUser: '',
    project: '',
    cwd: '',
    session: '',
    rounds: null,
    stamp: stat.mtimeMs,
  }
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(Math.min(stat.size, 384 * 1024))
    fs.readSync(fd, buf, 0, buf.length, 0)
    let directTurns = 0,
      events = 0
    const rawChunk = buf.toString('utf8')
    const safeChunk = stat.size > buf.length
      ? rawChunk.slice(0, Math.max(0, rawChunk.lastIndexOf('\n')))
      : rawChunk
    for (const line of safeChunk.split('\n')) {
      let j
      try {
        j = JSON.parse(line)
      } catch {
        continue
      }
      const cwd = j.cwd || j.payload?.cwd
      if (typeof cwd === 'string' && !header.cwd) {
        header.cwd = cwd
        header.project = path.basename(cwd)
      }
      header.session ||=
        j.sessionId ||
        (j.type === 'session' ? j.id : null) ||
        (j.type === 'session_meta' ? j.payload?.id : '')
      const msg =
        (j.type === 'user' ||
          (j.type === 'message' && j.message?.role === 'user')) &&
        !j.isMeta
          ? body(j.message?.content)
          : j.payload?.type === 'user_message'
            ? j.payload.message
            : j.type === 'response_item' && j.payload?.role === 'user'
              ? body(j.payload.content)
              : null
      if (
        typeof msg === 'string' &&
        msg.trim() &&
        !msg.trim().startsWith('<')
      ) {
        if (j.payload?.type === 'user_message') events++
        else directTurns++
      }
      if (
        typeof msg === 'string' &&
        msg.trim() &&
        !msg.trim().startsWith('<') &&
        !header.title
      ) {
        const cleaned = cleanChatText(msg).replace(/\s+/g, ' ').trim()
        header.firstUser = cleaned.slice(0, 200)
        header.title = cleaned.slice(0, 80)
      }
    }
    if (stat.size <= buf.length) header.rounds = directTurns || events
  } catch {
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
  headers.set(file, header)
  return header
}
export async function readSession(entry) {
  const stream = fs.createReadStream(entry.file, { encoding: 'utf8' })
  try {
    return await readRecords(stream, entry)
  } finally {
    stream.destroy()
  }
}
export async function readRecords(stream, entry = {}) {
  const reader = chatReader(entry.name, entry.provider)
  let count = 0
  for await (const line of createInterface({
    input: stream,
    crlfDelay: Infinity,
  })) {
    if (!line.trim()) continue
    let item
    try {
      item = JSON.parse(line.replace(/^\uFEFF/, ''))
    } catch {
      continue
    }
    reader.accept(item)
    count++
  }
  if (!count) throw Error('未找到完整的会话记录。')
  return { ...reader.finish(), ...(entry.key ? { sourceKey: entry.key } : {}) }
}
function body(content) {
  if (typeof content === 'string') return cleanChatText(content)
  if (!Array.isArray(content)) return ''
  return cleanChatText(
    content
      .filter((v) => ['text', 'input_text', 'output_text'].includes(v?.type))
      .map((v) => v.text)
      .filter((v) => typeof v === 'string')
      .join('\n'),
  )
}
function chatReader(name, preferred) {
  const messages = [],
    fallback = []
  let provider = preferred || 'unknown',
    session = '',
    cwd = '',
    title = ''
  const push = (list, role, content) => {
    const text = body(content)
    if (
      role === 'user' &&
      /^<(?:environment_context|permissions instructions|user_instructions|turn_aborted|system-reminder)\b/i.test(
        text,
      )
    )
      return
    if (text && ['user', 'assistant'].includes(role)) list.push({ role, text })
  }
  const branch = new Map()
  let leaf
  function accept(j) {
    if (!j || typeof j !== 'object') return
    if (j.type === 'session' && j.id && j.cwd) {
      provider = 'pi'
      session = j.id
      cwd = j.cwd
      return
    }
    if (
      provider === 'pi' &&
      j.id &&
      (j.type === 'message' || 'parentId' in j)
    ) {
      // Pi logs are trees. Follow the active leaf, never concatenate discarded branches.
      branch.set(j.id, {
        parent: j.parentId,
        role: j.message?.role,
        text: body(j.message?.content),
      })
      leaf = j.id
      if (j.type === 'session_info' && typeof j.name === 'string')
        title = j.name
      return
    }
    if (j.info?.role && Array.isArray(j.parts)) {
      provider = 'opencode'
      push(
        messages,
        j.info.role,
        j.parts.filter((p) => !p.synthetic && !p.ignored),
      )
      return
    }
    if (j.type === 'custom-title' && typeof j.customTitle === 'string')
      title = j.customTitle
    if (j.type === 'session_meta') {
      provider = 'codex'
      session = j.payload?.id
      cwd = j.payload?.cwd
      return
    }
    if (j.type === 'response_item' && j.payload?.type === 'message') {
      provider = 'codex'
      push(messages, j.payload.role, j.payload.content)
      return
    }
    if (j.type === 'event_msg') {
      const role = { user_message: 'user', agent_message: 'assistant' }[
        j.payload?.type
      ]
      push(fallback, role, j.payload?.message)
      return
    }
    if (j.sessionId && ['user', 'assistant'].includes(j.type)) {
      provider = 'claude'
      session = j.sessionId
      cwd = j.cwd || cwd
      if (!j.isMeta && !j.isSidechain)
        push(messages, j.message?.role, j.message?.content)
      return
    }
    push(messages, j.role, j.content ?? j.text)
  }
  return {
    accept,
    push,
    messages,
    title: (v) => (title = v),
    provider: (v) => (provider = v),
    finish() {
      if (branch.size) {
        const timeline = []
        while (branch.has(leaf)) {
          const item = branch.get(leaf)
          branch.delete(leaf)
          timeline.push(item)
          leaf = item.parent
        }
        for (const item of timeline.reverse())
          push(messages, item.role, item.text)
      }
      if (!messages.length) messages.push(...fallback)
      if (!messages.length)
        throw Error(
          '没有识别到用户或助手消息。请使用 JSON、JSONL，或用“用户：”“助手：”区分发言的文本。',
        )
      title = (
        title ||
        messages.find((m) => m.role === 'user')?.text ||
        name ||
        '导入的对话'
      )
        .replace(/\s+/g, ' ')
        .replace(/<!--/g, '‹')
        .slice(0, 72)
      return {
        provider,
        session: uuid.test(session || '') ? session : null,
        cwd: typeof cwd === 'string' ? cwd : '',
        title,
        messages,
      }
    },
  }
}
export function parseChat(raw, name = '', preferred) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 24 * 1024 * 1024)
    throw Error('导出文件上限为 24 MB，大型本机会话请从历史列表导入。')
  raw = raw.replace(/^\uFEFF/, '').trim()
  const reader = chatReader(name, preferred),
    { accept, messages, push } = reader
  if (/^[\[{]/.test(raw)) {
    let data
    try {
      data = JSON.parse(raw)
    } catch {
      for (const line of raw.split(/\r?\n/).filter((s) => s.trim())) {
        try {
          accept(JSON.parse(line))
        } catch {
          throw Error('对话文件含有无效的 JSONL 记录。')
        }
      }
    }
    if (data) {
      if (typeof data.info?.title === 'string') reader.title(data.info.title)
      if (typeof data.title === 'string') reader.title(data.title)
      if (
        [
          'codex',
          'claude',
          'antigravity',
          'pi',
          'opencode',
          'gemini',
          'cursor',
          'copilot',
          'qwen','codebuddy','amp','droid',
        ].includes(data.provider)
      )
        reader.provider(data.provider)
      for (const item of Array.isArray(data)
        ? data
        : Array.isArray(data.messages)
          ? data.messages
          : [data])
        accept(item)
    }
  } else {
    let role,
      parts = []
    for (const line of raw.split(/\r?\n/)) {
      const h =
        /^(?:#{1,6}\s+)?(用户|助手|user|assistant|human|claude|codex)(?:\s*[:：]\s*(.*)|\s*)$/i.exec(
          line,
        )
      if (h) {
        push(messages, role, parts.join('\n'))
        role = /^(用户|user|human)$/i.test(h[1]) ? 'user' : 'assistant'
        parts = [h[2] || '']
      } else if (role) parts.push(line)
    }
    push(messages, role, parts.join('\n'))
  }
  return reader.finish()
}
export function getChat(root, id) {
  if (!/^[a-f0-9]{64}$/.test(id || '')) throw Error('无效的对话标识。')
  return JSON.parse(
    fs.readFileSync(
      path.join(root, '.agent-runs', 'chats', id + '.json'),
      'utf8',
    ),
  )
}
export function importChats(root, entries) {
  const plan = readPlan(root)
  const previous = new Map()
  for (const node of plan.nodes.filter((n) => n.meta.chat)) {
    try {
      const chat = getChat(root, node.meta.chat)
      if (chat.session)
        previous.set(chat.provider + ':' + chat.session, node.meta.chat)
    } catch {}
  }
  const dir = path.join(root, '.agent-runs', 'chats')
  fs.mkdirSync(dir, { recursive: true })
  const known = new Set(plan.nodes.map((n) => n.meta.chat))
  const ids = [],
    added = [],
    additions = []
  const inbox = plan.nodes.find((n) => n.depth === 0 && n.title === '收件箱')
  const indent =
    plan.nodes.find((n) => inbox && n.parent === inbox.line)?.indent ?? 2
  for (const { chat, local = false } of entries) {
    const identity = chat.provider + ':' + chat.session
    const id =
      (chat.session && previous.get(identity)) ||
      digest(
        JSON.stringify(
          chat.session
            ? [chat.provider, chat.session]
            : [chat.provider, chat.messages],
        ),
      )
    if (chat.session) previous.set(identity, id)
    ids.push(id)
    const file = path.join(dir, id + '.json')
    if (!fs.existsSync(file) || local) {
      const tmp = file + randomUUID() + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify({ ...chat, id, local }))
      fs.renameSync(tmp, file)
    }
    if (!known.has(id)) {
      known.add(id)
      added.push(id)
      const title = (
        chat.messages.find((m) => m.role === 'user')?.text || chat.title
      )
        .replace(/\s+/g, ' ')
        .replace(/<!--/g, '‹')
        .slice(0, 92)
      additions.push(
        ' '.repeat(indent) +
          '- ' +
          title +
          ' <!-- kind:group chat:' +
          id +
          ' -->',
      )
    }
  }
  if (additions.length) {
    const lines = plan.text.split(/\r?\n/)
    if (inbox) lines.splice(inbox.line + 1, 0, ...additions)
    else {
      if (!lines.at(-1)) lines.pop()
      lines.push('- 收件箱 <!-- kind:group -->', ...additions, '')
    }
    savePlan(
      root,
      plan.revision,
      lines.join(plan.text.includes('\r\n') ? '\r\n' : '\n'),
    )
  }
  return { ids, added }
}
export function importChat(root, chat, local = false) {
  return importChats(root, [{ chat, local }]).ids[0]
}
export function saveChatRecord(root, chat, local = false) {
  const dir = path.join(root, '.agent-runs', 'chats')
  fs.mkdirSync(dir, { recursive: true })
  const id = digest(
    JSON.stringify(
      chat.session
        ? [chat.provider, chat.session]
        : [chat.provider, chat.messages],
    ),
  )
  const file = path.join(dir, id + '.json')
  if (!fs.existsSync(file) || local) {
    const tmp = file + randomUUID() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify({ ...chat, id, local }))
    fs.renameSync(tmp, file)
  }
  return id
}
export function sessionBrief(chat, root = '') {
  const msgs = Array.isArray(chat?.messages) ? chat.messages : []
  const users = msgs.filter((m) => m.role === 'user' && m.text?.trim())
  const assistants = msgs.filter((m) => m.role === 'assistant' && m.text?.trim())
  const goal = (users[0]?.text || chat?.title || '').replace(/\s+/g, ' ').trim().slice(0, 420)
  const followups = [...new Set(
    users
      .slice(1)
      .slice(-4)
      .map((m) => m.text.replace(/\s+/g, ' ').trim().slice(0, 260))
      .filter((t) => t && t !== goal),
  )].slice(-3)
  const lastAssistant = assistants.at(-1)?.text || ''
  const conclusion = lastAssistant.trim().slice(0, 1400)
  const fileHits = new Set()
  const fileRe = /\b([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+\.(?:[cm]?js|tsx?|jsx|py|go|rs|css|html|json|md|yml|yaml|sql|sh|ps1))\b/g
  for (const m of msgs.slice(-16)) {
    for (const hit of String(m.text || '').matchAll(fileRe)) {
      const rel = hit[1].replace(/^\.\//, '')
      if (fileHits.size >= 12) break
      if (!root || fs.existsSync(path.join(root, rel))) fileHits.add(rel)
    }
    if (fileHits.size >= 12) break
  }
  const files = [...fileHits]
  const parts = [
    goal ? '最初目标：' + goal : '',
    followups.length ? '近期补充与调整：\n' + followups.map((x) => '- ' + x).join('\n') : '',
    files.length ? '涉及项目文件：' + files.join('、') : '',
    conclusion ? '最新进展与结论：\n' + conclusion : '',
  ].filter(Boolean)
  const text = parts.join('\n\n')
  return {
    goal,
    followups,
    files,
    conclusion,
    rounds: users.length,
    messageCount: msgs.length,
    text,
  }
}
export function chatReferenceBlock(chat, root = '', limit = 3800) {
  const brief = sessionBrief(chat, root)
  const title = String(chat?.title || brief.goal || '外部对话').slice(0, 120)
  const header = `### 外部 Agent 会话承接（${chat?.provider || 'chat'} · ${brief.rounds} 轮）：${title}\n`
  const body = (brief.text || handoffText(chat, root)).slice(0, Math.max(400, limit - header.length - 48))
  const note = chat?.id ? `\n（完整只读记录已存档于 .agent-runs/chats/${chat.id}.json，按需查证）` : ''
  return {
    id: chat?.id,
    title,
    provider: chat?.provider || 'unknown',
    block: header + body + note,
    partial: (brief.text || '').length > limit - header.length,
  }
}
export function followChat(root, id, agentOrToken, input, resume) {
  const chat = getChat(root, id),
    p = readPlan(root),
    parent = p.nodes.find((n) => n.meta.chat === id)
  if (!parent) throw Error('此对话的大纲节点已删除。')
  if (!input?.trim()) throw Error('请输入接下来的任务。')
  const rawToken = String(agentOrToken || '').trim().replace(/^@/, '')
  const agent = rawToken.split(':')[0]
  const native = canResume(root, chat) && agent === chat.provider
  if (resume && !native) throw Error('此会话无法在当前仓库原生恢复。')
  const lines = p.text.split(/\r?\n/)
  const at = parent.line + 1
  lines.splice(
    at,
    0,
    ' '.repeat(parent.indent + 2) +
      '- @' +
      rawToken +
      ' ' +
      input.trim().replace(/\s+/g, ' ').replace(/<!--/g, '‹') +
      ' <!-- source:' +
      id +
      (resume ? ' resume:native' : '') +
      ' -->',
  )
  savePlan(
    root,
    p.revision,
    lines.join(p.text.includes('\r\n') ? '\r\n' : '\n'),
  )
  return { line: at, revision: readPlan(root).revision }
}
export function piSource(root, chat) {
  if (!chat.local || !chat.sourceKey || !chat.session || chat.provider !== 'pi')
    return
  return localSessions('pi', root).find(
    (e) =>
      e.key === chat.sourceKey &&
      e.session === chat.session &&
      e.cwd === chat.cwd,
  )?.file
}
export function handoffText(chat, root = '') {
  const text = chat.messages.map((m) => m.role + '：' + m.text).join('\n\n')
  if (text.length <= 3600) {
    const brief = sessionBrief(chat, root)
    return brief.files.length ? '涉及项目文件：' + brief.files.join('、') + '\n\n' + text : text
  }
  const brief = sessionBrief(chat, root)
  const tail = text.slice(-2600)
  const combined = brief.text + '\n\n最近记录节选：\n' + tail
  return combined.length < 15000 ? combined : combined.slice(0, 14800)
}
export function canResume(root, chat) {
  if (chat.provider === 'pi') return !!piSource(root, chat)
  if (
    !chat.local ||
    !chat.cwd ||
    !chat.session ||
    !['codex', 'claude'].includes(chat.provider)
  )
    return false
  return matchesProject(root, chat.cwd)
}
export function matchesProject(root, cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false
  try {
    const normalize = (value) => {
      const canonical = fs.realpathSync.native(value)
      return process.platform === 'win32' ? canonical.toLowerCase() : canonical
    }
    const project = normalize(root)
    let current = normalize(cwd)
    while (current !== project) {
      const relative = path.relative(project, current)
      const firstSeg = relative.split(/[\\/]/)[0]
      if (
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative) ||
        firstSeg === '.agent-runs' ||
        fs.existsSync(path.join(current, '.git'))
      )
        return false
      current = path.dirname(current)
    }
    return true
  } catch {
    return false
  }
}
