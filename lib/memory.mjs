import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  USER_PREF_CHAR_BUDGET,
  PROJECT_CONV_CHAR_BUDGET,
  readUserPreferences,
  appendUserPreference,
  readProjectConventions,
  appendProjectConvention,
  projectInstructionStorage,
  setProjectInstructionStorage,
  localConventionPath,
  ruleMatch,
} from './preferences.mjs'
import { projectRules, clearRulesCache } from './guidance.mjs'

const EPISODIC_MAX = 240
const DAY_MS = 86400000

const GLOBAL_CUE = /(?:所有项目|全局|跨项目|个人说明|以后所有|以后跟我|每次跟我|始终使用中文|默认使用中文|Windows PowerShell)/i
const PROJECT_CUE = /(?:当前项目|本项目|这个项目|此项目|记住项目决策|记录项目决策|项目约定|FUGUE\.md|仓库|目录|组件|接口|路由|弹窗|设置页|样式|图标|Electron|pnpm|npm|yarn|pytest)/i
const TURN_CUE = /^(?:仅限本次|仅本次|这次|本次|这轮|这一次|暂时)/i

export function episodicPath(root) {
  return path.join(root, '.agent-runs', 'episodic-memory.json')
}

export function readEpisodicMemory(root) {
  if (!root) return []
  const file = episodicPath(root)
  try {
    if (!fs.existsSync(file)) return []
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeEpisodicMemory(root, items) {
  if (!root) return []
  const dir = path.join(root, '.agent-runs')
  fs.mkdirSync(dir, { recursive: true })
  const file = episodicPath(root)
  const trimmed = items.slice(0, EPISODIC_MAX)
  const tmp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), 'utf8')
  fs.renameSync(tmp, file)
  return trimmed
}

export function upsertEpisodicEntry(root, entry) {
  if (!root || !entry?.title) return null
  const current = readEpisodicMemory(root)
  const id = entry.id || randomUUID()
  const next = {
    id,
    kind: ['task', 'decision', 'compaction'].includes(entry.kind) ? entry.kind : 'task',
    at: Number.isFinite(entry.at) ? entry.at : Date.now(),
    title: String(entry.title).trim().slice(0, 180),
    status: entry.status ? String(entry.status).slice(0, 32) : undefined,
    files: Array.isArray(entry.files) ? [...new Set(entry.files.filter(Boolean).map(f => String(f).slice(0, 160)))].slice(0, 16) : [],
    decisions: Array.isArray(entry.decisions) ? [...new Set(entry.decisions.filter(Boolean).map(s => String(s).trim().slice(0, 260)))].slice(0, 8) : [],
    rejected: Array.isArray(entry.rejected) ? [...new Set(entry.rejected.filter(Boolean).map(s => String(s).trim().slice(0, 220)))].slice(0, 6) : [],
    contracts: Array.isArray(entry.contracts) ? [...new Set(entry.contracts.filter(Boolean).map(s => String(s).trim().slice(0, 260)))].slice(0, 8) : [],
    risks: Array.isArray(entry.risks) ? [...new Set(entry.risks.filter(Boolean).map(s => String(s).trim().slice(0, 220)))].slice(0, 6) : [],
    checks: Array.isArray(entry.checks) ? entry.checks.slice(-6) : [],
    summary: String(entry.summary || '').trim().slice(0, 700),
    source: entry.source ? String(entry.source).slice(0, 120) : undefined,
    verified: !!entry.verified,
  }
  const rest = current.filter(x => x.id !== id)
  writeEpisodicMemory(root, [next, ...rest])
  return next
}

export function deleteEpisodicEntry(root, id) {
  if (!root || !id) return []
  const current = readEpisodicMemory(root)
  return writeEpisodicMemory(root, current.filter(x => x.id !== id))
}

export function clearEpisodicMemory(root) {
  if (!root) return []
  return writeEpisodicMemory(root, [])
}

export function recordTaskMemory(root, run) {
  if (!root || !run?.id || run.archived || run.status === 'discarded') return null
  if (!['completed', 'merged', 'review_ready', 'failed', 'blocked'].includes(run.status)) return null
  const turns = (run.snapshots || []).filter(t => t.kind !== 'compaction' && t.kind !== 'rewind')
  const handoffs = turns.map(t => t.handoff).filter(Boolean)
  const lastReply = turns.findLast(t => t.reply)?.reply || run.steps?.findLast(s => s.last)?.last || ''
  const cleanReply = String(lastReply)
    .replace(/(?:^|\n)[ \t]*(?:HANDOFF|VERDICT_JSON)[ \t]+\{[^\n]*\}(?=\r?\n|$)/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  const checks = []
  for (const h of handoffs) {
    for (const pair of h.checks || []) checks.push(pair)
  }
  for (const nc of run.nativeChecks?.results || []) {
    checks.push([nc.name || nc.command || '原生检查', nc.ok ? 'done' : 'failed'])
  }
  const decisions = handoffs.flatMap(h => h.decisions || [])
  const contracts = handoffs.flatMap(h => h.contracts || [])
  const risks = [...handoffs.flatMap(h => h.risks || []), ...(run.verificationIssue ? [run.verificationIssue] : [])]
  const verified = !['failed', 'blocked'].includes(run.status) && (
    run.status === 'merged' || run.status === 'completed' ||
    run.nativeChecks?.ok === true ||
    checks.some(([, st]) => st === 'done')
  )
  return upsertEpisodicEntry(root, {
    id: 'task:' + run.id,
    kind: 'task',
    at: run.updated || run.created || Date.now(),
    title: run.goalTitle || run.title || '任务',
    status: run.status,
    files: run.files || [],
    decisions,
    contracts,
    risks,
    checks: checks.slice(-6),
    summary: cleanReply.slice(0, 650),
    source: run.id,
    verified,
  })
}

export function recordDecisionMemory(root, { question, answer, source, threadId }) {
  if (!root || !question || !answer) return null
  return upsertEpisodicEntry(root, {
    id: 'decision:' + randomUUID(),
    kind: 'decision',
    at: Date.now(),
    title: String(question).trim().slice(0, 140),
    status: 'confirmed',
    decisions: [`${String(question).trim().slice(0, 140)} → ${String(answer).trim().slice(0, 160)}`],
    summary: String(answer).trim().slice(0, 500),
    source: source || threadId || 'question-card',
    verified: true,
  })
}

export function recordCompactionMemory(root, { title, summary, decisions = [], rejected = [], source }) {
  if (!root || !summary) return null
  return upsertEpisodicEntry(root, {
    id: 'compaction:' + randomUUID(),
    kind: 'compaction',
    at: Date.now(),
    title: title || '持续对话压缩摘要',
    status: 'compacted',
    decisions,
    rejected,
    summary,
    source: source || 'continuous',
    verified: false,
  })
}

function tokenize(text) {
  const s = String(text || '').toLowerCase()
  const tokens = new Set()
  for (const m of s.matchAll(/[a-z0-9_./-]{2,}/g)) tokens.add(m[0])
  for (const seg of s.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const chunk = seg[0]
    tokens.add(chunk)
    for (let i = 0; i < chunk.length - 1; i++) tokens.add(chunk.slice(i, i + 2))
  }
  return tokens
}

export function searchEpisodicMemory(root, query = '', { limit = 6, days = 180, kinds } = {}) {
  const entries = readEpisodicMemory(root)
  if (!entries.length) return []
  const now = Date.now()
  const cutoff = days > 0 ? now - days * DAY_MS : 0
  const filtered = entries.filter(e =>
    (!cutoff || (e.at || 0) >= cutoff) &&
    (!Array.isArray(kinds) || !kinds.length || kinds.includes(e.kind)),
  )
  const q = String(query || '').trim()
  if (!q) {
    return filtered.slice(0, limit).map(e => ({ ...e, score: 1 }))
  }
  const qTokens = tokenize(q)
  const scored = []
  for (const e of filtered) {
    const titleText = e.title || ''
    const bodyText = [
      titleText,
      ...(e.files || []),
      ...(e.decisions || []),
      ...(e.contracts || []),
      ...(e.rejected || []),
      ...(e.risks || []),
      e.summary || '',
    ].join('\n')
    const bTokens = tokenize(bodyText)
    let hits = 0
    for (const tok of qTokens) {
      if (bTokens.has(tok)) hits += titleText.toLowerCase().includes(tok) ? 2.5 : 1
    }
    if (!hits) continue
    const ageDays = Math.max(0, (now - (e.at || now)) / DAY_MS)
    const recency = Math.exp(-ageDays / 60)
    const kindWeight = e.kind === 'decision' ? 1.35 : e.status === 'merged' || e.status === 'completed' ? 1.2 : 1
    scored.push({ ...e, score: Number((hits * (0.65 + 0.35 * recency) * kindWeight).toFixed(2)) })
  }
  return scored.sort((a, b) => b.score - a.score || (b.at || 0) - (a.at || 0)).slice(0, limit)
}

export function classifyMemoryScope(text, surface = 'project') {
  const raw = String(text || '').trim()
  if (!raw) return { scope: 'ambiguous', text: '' }
  if (TURN_CUE.test(raw)) return { scope: 'turn', text: raw, reason: '明确标注仅本次生效' }
  if (GLOBAL_CUE.test(raw) && !PROJECT_CUE.test(raw)) return { scope: 'global', text: raw, reason: '属于跨项目通用习惯' }
  if (PROJECT_CUE.test(raw) && !GLOBAL_CUE.test(raw)) return { scope: 'project', text: raw, reason: '涉及当前项目约定或代码结构' }
  if (surface === 'overview') return { scope: 'global', text: raw, reason: '总览默认保存至个人说明' }
  return { scope: 'project', text: raw, reason: '项目内默认保存至项目说明' }
}

export function memoryScopeQuestion(text, { surface = 'project', projects = [], projectName = '' } = {}) {
  const rec = classifyMemoryScope(text, surface)
  if (surface === 'overview') {
    return {
      id: 'memory-scope',
      question: `「${text}」希望记住到哪个范围？`,
      options: [
        ...projects.slice(0, 4).map((p, i) => ({
          label: `写入项目「${p.name}」说明`,
          desc: '仅在该项目生效',
          value: `memory:project:${p.root}:${text}`,
          recommended: rec.scope === 'project' && i === 0,
        })),
        {
          label: '所有项目 · 个人说明',
          desc: '跨全部项目长期生效',
          value: `memory:global:${text}`,
          recommended: rec.scope === 'global',
        },
      ],
      allowCustom: true,
    }
  }
  return {
    id: 'memory-scope',
    question: `「${text}」希望记住到哪个范围？`,
    options: [
      {
        label: `当前项目说明${projectName ? '（' + projectName + '）' : ''}`,
        desc: '对该项目所有对话和任务长期生效',
        value: `memory:project:${text}`,
        recommended: rec.scope === 'project',
      },
      {
        label: '所有项目 · 个人说明',
        desc: '跨全部项目长期生效',
        value: `memory:global:${text}`,
        recommended: rec.scope === 'global',
      },
      {
        label: '仅当前对话',
        desc: '不写入长期说明，重置话题后失效',
        value: `memory:turn:${text}`,
        recommended: rec.scope === 'turn',
      },
    ],
    allowCustom: true,
  }
}

export function saveScopedMemory({ root, home, scope, text }) {
  const clean = String(text || '').trim()
  if (!clean || clean.length > 600 || /[\r\n]/.test(clean)) {
    throw Error('请提供 600 字以内的单条记忆。')
  }
  if (scope === 'global') {
    const before = readUserPreferences(home).text || ''
    if (ruleMatch(before, clean) === 'same') return { scope, saved: false, answer: '个人说明中已有这条偏好。' }
    appendUserPreference(clean, home)
    return { scope, saved: true, answer: '已写入个人说明（所有项目生效）。' }
  }
  if (scope === 'project') {
    if (!root) throw Error('请先选择目标项目。')
    const cur = readProjectConventions(root)
    const match = ruleMatch(cur.text || '', clean)
    if (match === 'same') return { scope, saved: false, answer: `${cur.file} 中已有这条说明。` }
    if (match === 'conflict') throw Error(`与已有${cur.file}可能冲突，请先在项目设置中核对。`)
    appendProjectConvention(root, clean)
    clearRulesCache(root)
    return { scope, saved: true, file: cur.file, answer: `已写入${cur.file}。` }
  }
  return { scope: 'turn', saved: true, temporary: clean, answer: '仅用于当前对话，未修改长期说明。' }
}

export function memoryOverview(root, home, legacyDecisions = []) {
  const user = readUserPreferences(home)
  const userChars = (user.text || '').length
  const proj = root ? readProjectConventions(root) : null
  const rules = root ? projectRules(root) : { files: [], totalBudget: 4800, usedChars: 0, anyTruncated: false }
  const storage = root ? projectInstructionStorage(root) : 'repo'
  const repoFile = root ? path.join(root, 'FUGUE.md') : ''
  const localFile = root ? localConventionPath(root) : ''
  const episodic = root ? readEpisodicMemory(root) : []
  return {
    userPreferences: {
      text: user.text || '',
      usedChars: userChars,
      budget: USER_PREF_CHAR_BUDGET,
      truncated: userChars >= USER_PREF_CHAR_BUDGET,
      count: user.items?.length || 0,
    },
    projectInstructions: proj ? {
      storage,
      file: proj.file,
      text: proj.text || '',
      usedChars: (proj.text || '').length,
      budget: PROJECT_CONV_CHAR_BUDGET,
      truncated: !!proj.truncated,
      repoExists: !!(repoFile && fs.existsSync(repoFile)),
      localExists: !!(localFile && fs.existsSync(localFile)),
    } : null,
    externalRules: rules.files || [],
    ruleBudget: {
      usedChars: rules.usedChars || 0,
      totalBudget: rules.totalBudget || 4800,
      anyTruncated: !!rules.anyTruncated,
    },
    episodic: {
      total: episodic.length,
      recent: episodic.slice(0, 20),
    },
    legacyNotesCount: Array.isArray(legacyDecisions) ? legacyDecisions.length : 0,
  }
}

export { projectInstructionStorage, setProjectInstructionStorage }
