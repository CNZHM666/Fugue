import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'

export const USER_PRESETS = [
  { id: 'zh-concise', label: '中文简洁给结论', text: '默认使用中文回复，先给清晰结论与关键依据，避免冗长铺垫。' },
  { id: 'plan-first', label: '先给方案再改代码', text: '涉及结构调整或多种实现方式时，先简明给出取舍和方案，确认后再改代码。' },
  { id: 'verify-tests', label: '修改后必跑验证', text: '完成代码修改后务必运行相关测试或语法检查，并如实报告结果。' },
  { id: 'no-git-commit', label: '不擅自提交 Git', text: '未经明确要求，不执行 git commit、git push 或回退已有改动。' },
  { id: 'minimal-diff', label: '最小改动、少引依赖', text: '优先做最小范围的清晰改动，不顺手重构无关代码，不随意引入新依赖。' },
  { id: 'win-ps', label: 'Windows PowerShell 环境', text: '开发环境为 Windows PowerShell，执行命令与处理路径注意兼容，不假设 Bash/GNU 工具。' },
]

export const PROJECT_PRESETS = [
  { id: 'keep-style', label: '沿用现有风格与目录', text: '遵循当前项目既有的代码风格、命名规范和目录结构，保持整体一致。' },
  { id: 'theme-both', label: '兼顾浅色与深色模式', text: '界面修改需同时兼顾浅色与深色模式，保证对比度与视觉一致。' },
  { id: 'compat', label: '保持配置与数据兼容', text: '调整配置项或数据结构时保持向后兼容，不破坏现有本地数据。' },
  { id: 'strict-scope', label: '仅修改任务相关文件', text: '只改动与当前任务直接相关的文件，避免误改无关模块。' },
]

export const USER_PREF_CHAR_BUDGET = 2000
export const PROJECT_CONV_CHAR_BUDGET = 4000
const FUGUE_MD_HEADER = '# Fugue 项目约定'

export function defaultHome() {
  return process.env.FUGUE_HOME || path.join(os.homedir(), '.fugue')
}

function cleanLine(text) {
  return String(text || '')
    .replace(/\r?\n/g, ' ')
    .replace(/^\s*(?:[-*+•]|\d+[.)、])\s+/, '')
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)
}

function normKey(text) {
  return cleanLine(text).toLowerCase().replace(/[。！!？?.,，；;：:\s]/g, '')
}

function parsePlainItems(raw) {
  const out = []
  const seen = new Set()
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || /^#+\s*/.test(trimmed) || /^<!--/.test(trimmed)) continue
    const text = cleanLine(trimmed)
    const key = normKey(text)
    if (!text || !key || seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= 30) break
  }
  return out
}

const userCache = new Map()

function cleanPlainBlock(raw, maxLen = USER_PREF_CHAR_BUDGET) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, maxLen)
}

export function readUserPreferences(home = defaultHome()) {
  const file = path.join(home, 'user-preferences.json')
  const mdFile = path.join(home, 'USER.md')
  try {
    const st = fs.statSync(file, { throwIfNoEntry: false })
    if (st?.isFile()) {
      const cacheKey = `${file}:${st.mtimeMs}:${st.size}`
      const hit = userCache.get(home)
      if (hit?.key === cacheKey) return hit.value
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      const items = sanitizeUserItems(parsed?.items || [])
      const text = typeof parsed?.text === 'string'
        ? cleanPlainBlock(parsed.text, USER_PREF_CHAR_BUDGET)
        : items.filter((x) => x.enabled !== false).map((x) => x.text).join('\n')
      const value = { text, items, updated: parsed?.updated || st.mtimeMs }
      userCache.set(home, { key: cacheKey, value })
      return value
    }
    const mdSt = fs.statSync(mdFile, { throwIfNoEntry: false })
    if (mdSt?.isFile()) {
      const raw = cleanPlainBlock(fs.readFileSync(mdFile, 'utf8'), USER_PREF_CHAR_BUDGET)
      const items = parsePlainItems(raw).map((t, i) => ({
        id: 'md-' + i,
        text: t,
        enabled: true,
        source: 'user.md',
        created: mdSt.mtimeMs,
      }))
      return { text: raw, items, updated: mdSt.mtimeMs }
    }
  } catch {}
  return { text: '', items: [], updated: 0 }
}

export function sanitizeUserItems(rawItems) {
  if (!Array.isArray(rawItems)) return []
  const out = []
  const seen = new Set()
  for (const entry of rawItems) {
    const text = cleanLine(typeof entry === 'string' ? entry : entry?.text)
    const key = normKey(text)
    if (!text || !key || seen.has(key)) continue
    seen.add(key)
    out.push({
      id: typeof entry?.id === 'string' && entry.id.trim() ? entry.id.trim().slice(0, 64) : randomUUID().slice(0, 12),
      text,
      enabled: entry?.enabled !== false,
      ...(typeof entry?.presetId === 'string' && entry.presetId ? { presetId: entry.presetId } : {}),
      ...(typeof entry?.source === 'string' && entry.source ? { source: entry.source } : {}),
      created: Number.isFinite(entry?.created) ? entry.created : Date.now(),
    })
    if (out.length >= 30) break
  }
  return out
}

export function writeUserPreferences(input, home = defaultHome()) {
  let payload
  if (typeof input === 'string') {
    const text = cleanPlainBlock(input, USER_PREF_CHAR_BUDGET)
    const items = parsePlainItems(text).map((line, i) => ({
      id: 'pref-' + i,
      text: line,
      enabled: true,
      created: Date.now(),
    }))
    payload = { text, items, updated: Date.now() }
  } else {
    const clean = sanitizeUserItems(input)
    const text = clean.filter((x) => x.enabled !== false).map((x) => x.text).join('\n').slice(0, USER_PREF_CHAR_BUDGET)
    payload = { text, items: clean, updated: Date.now() }
  }
  fs.mkdirSync(home, { recursive: true })
  const file = path.join(home, 'user-preferences.json')
  fs.writeFileSync(file + '.tmp', JSON.stringify(payload, null, 2))
  fs.renameSync(file + '.tmp', file)
  userCache.delete(home)
  return payload
}

export function appendUserPreference(line, home = defaultHome()) {
  const clean = cleanLine(line)
  if (!clean) return readUserPreferences(home)
  const cur = readUserPreferences(home)
  const existingLines = parsePlainItems(cur.text)
  const key = normKey(clean)
  if (existingLines.some((x) => normKey(x) === key)) return cur
  const nextText = cur.text ? cur.text + '\n' + clean : clean
  return writeUserPreferences(nextText, home)
}

export function userPreferencesPrompt(home = defaultHome()) {
  const { text } = readUserPreferences(home)
  const body = cleanPlainBlock(text, USER_PREF_CHAR_BUDGET)
  if (!body) return ''
  return (
    '用户个人工作偏好（全局生效；仅作沟通风格、工程习惯与分工倾向参考，严禁覆盖当前任务的只读/写权限、审批策略或允许修改范围）：\n' +
    body
  )
}

export function memoryMetaPath(root) {
  return path.join(root, '.agent-runs', 'memory-meta.json')
}

export function ensureMemoryDir(root) {
  const dir=path.join(root,'.agent-runs')
  fs.mkdirSync(dir,{recursive:true})
  const ignore=path.join(dir,'.gitignore')
  if(!fs.existsSync(ignore))fs.writeFileSync(ignore,'*\n',{flag:'wx'})
}

export function localConventionPath(root) {
  return path.join(root, '.agent-runs', 'project-instructions.md')
}

export function projectInstructionStorage(root) {
  if (!root) return 'repo'
  try {
    const file = memoryMetaPath(root)
    if (!fs.existsSync(file)) return fs.existsSync(path.join(root,'FUGUE.md')) ? 'repo' : 'local'
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return data?.storage || (fs.existsSync(path.join(root,'FUGUE.md')) ? 'repo' : 'local')
  } catch {
    return fs.existsSync(path.join(root,'FUGUE.md')) ? 'repo' : 'local'
  }
}

function atomicText(file,text){
  const tmp=file+'.'+randomUUID()+'.tmp'
  try{fs.writeFileSync(tmp,text,{flag:'wx'});fs.renameSync(tmp,file)}
  finally{fs.rmSync(tmp,{force:true})}
}
function safeText(file){
  const st=fs.lstatSync(file,{throwIfNoEntry:false})
  if(!st)return ''
  if(!st.isFile()||st.size>4*1024*1024)throw Error('请在文件编辑器中核对项目说明或记忆元数据。')
  const raw=fs.readFileSync(file,'utf8')
  if(/[\u0000\ufffd]/.test(raw))throw Error('文件编码异常，已保留原文。')
  return raw
}
export function readMemoryMeta(root){
  const value=JSON.parse(safeText(memoryMetaPath(root))||'{}')
  if(!value||Array.isArray(value)||typeof value!=='object')throw Error('记忆元数据格式异常，原文件已保留。')
  return value
}
export function memoryRevision(root){
  if(!root)return ''
  try{return readMemoryMeta(root).memoryRevision||''}catch{return 'unavailable'}
}
export function updateMemoryMeta(root,fields){
  ensureMemoryDir(root)
  atomicText(memoryMetaPath(root),JSON.stringify({...readMemoryMeta(root),storage:projectInstructionStorage(root),...fields,updated:Date.now()},null,2))
}
export function storagePreview(root,mode){
  if(!root||!['local','repo'].includes(mode))throw Error('无效的项目或存储方式。')
  const local=safeText(localConventionPath(root)),repo=safeText(path.join(root,'FUGUE.md'))
  const current=projectInstructionStorage(root)
  const target=(mode==='repo'?repo:local).trim()
  const source=(mode==='repo'?local:repo).trim()
  const signature=createHash('sha256').update(JSON.stringify([mode,current,local,repo])).digest('hex')
  const changes=source.split(/\r?\n/).filter(s=>s.trim()&&ruleMatch(target,s)!=='same')
  const conflicts=changes.filter(s=>ruleMatch(target,s)==='conflict')
  const merged=[target,...changes].filter(Boolean).join('\n')
  return {signature,current,target,changes,conflicts,overLimit:merged.length>PROJECT_CONV_CHAR_BUDGET}
}
export function setProjectInstructionStorage(root,mode,{signature,selected,migrate}={}){
  const view=storagePreview(root,mode)
  if(mode===view.current)return readProjectConventions(root)
  if(signature&&signature!==view.signature)throw Error('项目说明已变化，请重新预览。')
  if(selected===undefined&&mode==='local'&&!view.target&&migrate!==false)selected=view.changes
  if(!signature&&view.changes.length&&(mode==='repo'||view.target))throw Error('请先预览差异，选择要合并的说明。')
  if(!Array.isArray(selected??[])||(selected||[]).some(s=>!view.changes.includes(s)))throw Error('请选择有效的说明。')
  let merged=view.target
  for(const line of selected||[]){
    if(ruleMatch(merged,line)==='conflict')throw Error('所选说明存在冲突，请先核对。')
    if(ruleMatch(merged,line)!=='same')merged=[merged,line].filter(Boolean).join('\n')
  }
  const file=mode==='repo'?path.join(root,'FUGUE.md'):localConventionPath(root)
  const original=safeText(file),exists=fs.existsSync(file),write=merged!==view.target
  if(write&&merged.length>PROJECT_CONV_CHAR_BUDGET)throw Error('合并超过 4000 字，请减少所选内容。')
  ensureMemoryDir(root)
  readMemoryMeta(root)
  if(write){
    if(exists)atomicText(path.join(root,'.agent-runs','instructions-'+randomUUID()+'.bak'),original)
    if(view.signature!==storagePreview(root,mode).signature)throw Error('项目说明已变化，请重新预览。')
    atomicText(file,merged+'\n')
  }
  try{updateMemoryMeta(root,{storage:mode})}
  catch(error){
    if(write&&safeText(file)===merged+'\n'){
      if(exists)atomicText(file,original)
      else fs.unlinkSync(file)
    }
    throw error
  }
  return readProjectConventions(root)
}

export function publishProjectRule(root,line){
  if(projectInstructionStorage(root)==='local')updateMemoryMeta(root,{storage:'local'})
  return appendProjectConvention(root,line,'repo')
}

export function readProjectConventions(root) {
  const storage = projectInstructionStorage(root)
  const label = storage === 'local' ? '本地项目说明' : 'FUGUE.md'
  if (!root) return { text: '', items: [], file: label, storage, exists: false, charBudget: PROJECT_CONV_CHAR_BUDGET }
  const full = storage === 'local' ? localConventionPath(root) : path.join(root, 'FUGUE.md')
  try {
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return { text: '', items: [], file: label, storage, exists: false, charBudget: PROJECT_CONV_CHAR_BUDGET }
    }
    const raw = fs.readFileSync(full, 'utf8').replace(/\r\n?/g, '\n')
    const stripped = raw
      .replace(/^#\s*Fugue\s*项目约定\s*\n+/, '')
      .trim()
    const items = parsePlainItems(stripped).map((t, idx) => ({ id: 'proj-' + idx, text: t }))
    return { truncated:stripped.length>PROJECT_CONV_CHAR_BUDGET, text: stripped.slice(0, PROJECT_CONV_CHAR_BUDGET), items, file: label, storage, exists: true, charBudget: PROJECT_CONV_CHAR_BUDGET }
  } catch {
    return { text: '', items: [], file: label, storage, exists: false, charBudget: PROJECT_CONV_CHAR_BUDGET }
  }
}

export function writeProjectConventions(root, input) {
  if (!root) throw Error('无效的项目路径')
  const storage = projectInstructionStorage(root)
  const label = storage === 'local' ? '本地项目说明' : 'FUGUE.md'
  const full = storage === 'local' ? localConventionPath(root) : path.join(root, 'FUGUE.md')
  if (storage === 'local') ensureMemoryDir(root)
  if(readProjectConventions(root).truncated)throw Error(`${label} 超出编辑上限，请在文件编辑器中修改，原文已保留。`)
  let text = ''
  let items = []
  if (typeof input === 'string') {
    if(input.trim().length>PROJECT_CONV_CHAR_BUDGET)throw Error('项目说明最多 4000 字。')
    text = cleanPlainBlock(input, PROJECT_CONV_CHAR_BUDGET)
    items = parsePlainItems(text).map((t, idx) => ({ id: 'proj-' + idx, text: t }))
  } else {
    const seen = new Set()
    for (const entry of Array.isArray(input) ? input : []) {
      const t = cleanLine(typeof entry === 'string' ? entry : entry?.text)
      const key = normKey(t)
      if (!t || !key || seen.has(key)) continue
      seen.add(key)
      items.push({ id: 'proj-' + items.length, text: t })
      if (items.length >= 30) break
    }
    text = items.map((x) => x.text).join('\n')
  }
  if (!text) {
    try {
      if (fs.existsSync(full)) fs.unlinkSync(full)
    } catch {}
    return { text: '', items: [], file: label, storage, exists: false, charBudget: PROJECT_CONV_CHAR_BUDGET }
  }
  fs.writeFileSync(full + '.tmp', text + '\n', 'utf8')
  fs.renameSync(full + '.tmp', full)
  return { text, items, file: label, storage, exists: true, charBudget: PROJECT_CONV_CHAR_BUDGET }
}

export function appendProjectConvention(root, line, storage=projectInstructionStorage(root)) {
  const clean=String(line||'').trim()
  if(!clean)return readProjectConventions(root)
  if(/[\r\n]/.test(clean))throw Error('请一次添加一条项目说明。')
  const label = storage === 'local' ? '本地项目说明' : 'FUGUE.md'
  const file = storage === 'local' ? localConventionPath(root) : path.join(root,'FUGUE.md')
  if (storage === 'local') ensureMemoryDir(root)
  const stat=fs.lstatSync(file,{throwIfNoEntry:false})
  if(stat&&!stat.isFile())throw Error('请直接编辑项目说明文件。')
  const raw=stat?fs.readFileSync(file,'utf8'):''
  if(raw.includes('\ufffd')||raw.includes('\0'))throw Error(`无法安全读取 ${label}，请在文件编辑器中检查。`)
  if(ruleMatch(raw,clean)==='same')return readProjectConventions(root)
  if(ruleMatch(raw,clean)==='conflict')throw Error('与已有项目说明可能冲突，请先在项目设置中核对。')
  const newline=raw.includes('\r\n')?'\r\n':'\n'
  const next=raw+(raw&&!raw.endsWith('\n')?newline:'')+clean+newline
  if(next.replace(/\r\n/g,'\n').trim().length>PROJECT_CONV_CHAR_BUDGET)throw Error('项目说明超过 4000 字，原文和本地记忆均已保留。')
  const tmp=file+'.'+randomUUID()+'.tmp'
  try{
    fs.writeFileSync(tmp,next,{flag:'wx'})
    if((fs.existsSync(file)?fs.readFileSync(file,'utf8'):'')!==raw)throw Error('项目说明已更新，请重试。')
    fs.renameSync(tmp,file)
  }finally{fs.rmSync(tmp,{force:true})}
  return readProjectConventions(root)
}

export function ruleMatch(rules,text){
  const key=s=>s.trim().replace(/^([-*+•]|\d+[.)、])\s+/,'').replace(/[。.]$/,'').replace(/\s+/g,' ')
  const target=key(text)
  const lines=rules.split(/\r?\n/).map(key).filter(Boolean)
  if(lines.includes(target))return 'same'
  const neg=/^(?:请)?(?:不要|不允许|禁止|不得|不可|避免|不使用(?=.)|never |do not )/i
  const core=s=>s.replace(/^不使用/,'禁止使用').replace(neg,'').replace(/^(?:必须|始终|务必|请|允许|优先|always |must )/i,'')
  const pair=s=>/^([^:=：]{1,36})\s*[:=：]\s*(.+)$/.exec(s)
  const p=pair(target)
  if(lines.some(line=>core(line)===core(target)&&neg.test(line)!==neg.test(target)||
    p&&pair(line)?.[1].trim()===p[1].trim()&&pair(line)?.[2]!==p[2]))return 'conflict'
  return ''
}

const HABIT_SIGNAL =
  /(?:以后|每次|记住|统一|不要再|别再|别用|不要用|禁止|必须|一律|始终|默认|偏好|优先用|优先使用|尽量用|不要擅自|先给我?方案|别动代码|不要动代码|保持.*?(?:风格|兼容|克制|简洁)|兼顾.*?(?:深色|浅色))/i
const PROJECT_SCOPE_HINT =
  /(?:当前项目|本项目|这个项目|仓库|组件|接口|目录|样式|图标|路由|主题|弹窗|设置页|Fugue|PLAN\.md|FUGUE\.md)/i
const EPHEMERAL_NOISE =
  /(?:https?:\/\/|C:\\|\/Users\/|line\s+\d+|第\s*\d+\s*行|stack|AssertionError|Exit code)/i

export function extractHabitSuggestions(run, existingUser = [], existingProject = []) {
  if (!run || !['completed', 'merged', 'review_ready'].includes(run.status)) return []
  const existingKeys = new Set([
    ...existingUser.map((x) => normKey(typeof x === 'string' ? x : x?.text)),
    ...existingProject.map((x) => normKey(typeof x === 'string' ? x : x?.text)),
  ])
  const sources = []
  for (const snap of run.snapshots || []) {
    if (['followup', 'supplement', 'steer'].includes(snap?.kind)) {
      const txt = String(snap.user || snap.prompt || '').trim()
      if (txt) sources.push({ text: txt, source: 'followup' })
    }
  }
  const initial = String(run.goalTitle || run.title || '').trim()
  if (initial && HABIT_SIGNAL.test(initial)) {
    sources.push({ text: initial, source: 'request' })
  }
  if (!sources.length) return []

  const results = []
  const seen = new Set(existingKeys)
  for (const src of sources) {
    const clauses = src.text
      .split(/[\r\n。！？；;]+/)
      .map((c) => c.trim())
      .filter(Boolean)
    for (const rawClause of clauses) {
      if (!HABIT_SIGNAL.test(rawClause) || EPHEMERAL_NOISE.test(rawClause)) continue
      const cleaned = rawClause
        .replace(/^(?:请|帮我|帮忙|麻烦|同时|另外|还有|而且|顺便|记住[，,：:]?|注意[，,：:]?)+/g, '')
        .replace(/^[，,、：:\s]+|[，,、：:\s]+$/g, '')
        .trim()
      if (cleaned.length < 8 || cleaned.length > 120) continue
      const key = normKey(cleaned)
      if (!key || seen.has(key)) continue
      seen.add(key)
      results.push({
        text: cleaned,
        scope: PROJECT_SCOPE_HINT.test(cleaned) ? 'project' : 'user',
        source: src.source,
      })
      if (results.length >= 2) return results
    }
  }
  return results
}
