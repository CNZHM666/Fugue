import {rankMemories,knowledgeEntry} from './memory-search.mjs'
import {library} from './knowledge.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  readMemoryMeta,updateMemoryMeta,ensureMemoryDir, USER_PREF_CHAR_BUDGET,
  PROJECT_CONV_CHAR_BUDGET,
  readUserPreferences,
  userPreferencesPrompt,
  appendUserPreference,
  readProjectConventions,
  appendProjectConvention,publishProjectRule,writeProjectConventions,
  projectInstructionStorage,
  setProjectInstructionStorage,
  localConventionPath,
  ruleMatch,
} from './preferences.mjs'
import { projectRules, clearRulesCache, projectAllowance, L1_CHAR_BUDGET } from './guidance.mjs'
import {verificationHistory} from './test-evidence.mjs'
import {checkConflict,currentChecks} from './handoff.mjs'
import { readDeliveryLedger } from './ledger.mjs'

const EPISODIC_MAX = 240
const DAY_MS = 86400000

export function episodicPath(root) {
  return path.join(root, '.agent-runs', 'episodic-memory.json')
}

function rawEntries(root) {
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

function eligible(e) {
  if (!e || e.undone || e.reverted || e.restored) return false
  if (e.kind === 'decision') return e.status === 'confirmed' && e.verified !== false
  if (e.kind !== 'task') return false
  if (e.status === 'merged') return true
  return ['completed','review_ready'].includes(e.status) && e.verified === true &&
    (e.deliveryVerified || (Array.isArray(e.checks) && e.checks.length > 0)) &&
    (!e.checks || (Array.isArray(e.checks) && e.checks.every(pair => pair?.[1] === 'done')))
}

const revokedOutcomes = new Set(['failed', 'blocked', 'discarded', 'undone', 'abandoned', 'interrupted'])
export function readEpisodicMemory(root) {
  if(!root)return []
  let meta
  try{meta=readMemoryMeta(root)}catch{return []}
  const deleted=new Set(meta.deletedMemories||[])
  const entries=rawEntries(root).filter(e=>eligible(e)&&!deleted.has(e.id))
  const revoked=new Set(meta.revokedTasks||[])
  const undone=new Set(meta.undoneTasks||[])
  const initial=revoked.size+undone.size
  const tasks=new Set(entries.filter(e=>e.kind==='task').map(e=>e.source||e.id?.slice(5)))
  if(tasks.size)for(const row of readDeliveryLedger(root)){
    if(tasks.has(row.runId)&&revokedOutcomes.has(row.finalOutcome))revoked.add(row.runId)
    if(tasks.has(row.runId)&&row.finalOutcome==='undone')undone.add(row.runId)
  }
  if(initial!==revoked.size+undone.size)updateMemoryMeta(root,{memoryRevision:randomUUID(),revokedTasks:[...revoked],undoneTasks:[...undone]})
  return entries.filter(e=>e.kind!=='task'||!revoked.has(e.source||e.id?.slice(5)))
}

function writeEpisodicMemory(root, items) {
  if (!root) return []
  ensureMemoryDir(root)
  const file = episodicPath(root)
  const {revokedTasks=[],deletedMemories=[]}=readMemoryMeta(root)
  const valid=e=>eligible(e)&&!revokedTasks.includes(e.source)&&!deletedMemories.includes(e.id)
  const trimmed=[...items.filter(valid),...items.filter(e=>!valid(e))].slice(0,EPISODIC_MAX)
  const tmp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), 'utf8')
  fs.renameSync(tmp, file)
  return trimmed
}

export function upsertEpisodicEntry(root, entry) {
  if (!root || !entry?.title) return null
  const current = rawEntries(root)
  const id = entry.id || randomUUID()
  if(readMemoryMeta(root).deletedMemories?.includes(id))return null
  const next = {
    id,
    kind: entry.kind,
    origin:entry.origin,position:entry.position,
    at: Number.isFinite(entry.at) ? entry.at : Date.now(),
    title: String(entry.title).trim().slice(0, 180),
    version:entry.version?String(entry.version).slice(0,80):undefined,
    reports:Array.isArray(entry.reports)?[...new Set(entry.reports.filter(Boolean).map(v=>String(v).slice(0,260)))].slice(0,8):[],
    status: entry.status ? String(entry.status).slice(0, 32) : undefined,
    files: Array.isArray(entry.files) ? [...new Set(entry.files.filter(Boolean).map(f => String(f).slice(0, 160)))].slice(0, 16) : [],
    decisions: Array.isArray(entry.decisions) ? [...new Set(entry.decisions.filter(Boolean).map(s => String(s).trim().slice(0, 260)))].slice(0, 8) : [],
    rejected: Array.isArray(entry.rejected) ? [...new Set(entry.rejected.filter(Boolean).map(s => String(s).trim().slice(0, 220)))].slice(0, 6) : [],
    contracts: Array.isArray(entry.contracts) ? [...new Set(entry.contracts.filter(Boolean).map(s => String(s).trim().slice(0, 260)))].slice(0, 8) : [],
    risks: Array.isArray(entry.risks) ? [...new Set(entry.risks.filter(Boolean).map(s => String(s).trim().slice(0, 220)))].slice(0, 6) : [],
    checks: Array.isArray(entry.checks) ? entry.checks.slice(-6) : [],
    summary: String(entry.summary || '').trim().slice(0, 700),
    source: entry.source ? String(entry.source).slice(0, 120) : undefined,
    verified: !!entry.verified, deliveryVerified: !!entry.deliveryVerified,
  }
  if (!eligible(next)) return null
  const rest = current.filter(x => x?.id !== id)
  writeEpisodicMemory(root, [next, ...rest])
  return next
}

export function deleteEpisodicEntry(root, id) {
  if (!root || !id) return []
  const current = rawEntries(root)
  if(!current.some(e=>e.id===id))return readEpisodicMemory(root)
  updateMemoryMeta(root,{memoryRevision:randomUUID(),deletedMemories:[...new Set([...(readMemoryMeta(root).deletedMemories||[]),id])]})
  writeEpisodicMemory(root, current.filter(x => x?.id !== id))
  return readEpisodicMemory(root)
}

export function clearEpisodicMemory(root) {
  if (!root) return []
  const meta=readMemoryMeta(root)
  updateMemoryMeta(root,{memoryRevision:randomUUID(),deletedMemories:[...new Set([...(meta.deletedMemories||[]),...rawEntries(root).map(e=>e.id)])]})
  return writeEpisodicMemory(root, [])
}

export function recordTaskMemory(root, run, {redo=false}={}) {
  if (!root || !run?.id) return null
  const meta=readMemoryMeta(root)
  const revoked=new Set(meta.revokedTasks||[])
  const revoke = () => {
    const undone=new Set(meta.undoneTasks||[])
    const markUndone=(run.undone||run.restored||run.reverted)&&!undone.has(run.id)
    if(markUndone)undone.add(run.id)
    const newlyRevoked=!revoked.has(run.id)&&rawEntries(root).some(e=>e.id==='task:'+run.id)
    if(markUndone||newlyRevoked){
      revoked.add(run.id)
      updateMemoryMeta(root,{memoryRevision:randomUUID(),revokedTasks:[...revoked],undoneTasks:[...undone]})
    }
    return null
  }
  if (run.reverted || run.restored || run.undone || !['completed','merged','review_ready'].includes(run.status)) return revoke()
  const current=t=>(t.goalVersion||1)===(run.steps?.[t.index]?.goalVersion||run.goalVersion||1)
  const turns = (run.snapshots || []).filter(t => current(t) && t.phase !== 'discussion' && t.kind !== 'compaction' && t.kind !== 'rewind' && !['failed','blocked'].includes(t.outcome))
  const handoffs = turns.map(t => t.handoff).filter(Boolean)
  const lastReply = turns.findLast(t => t.reply)?.reply || (!run.snapshots?.length&&run.steps?.findLast(s => s.last)?.last) || ''
  const cleanReply = String(lastReply)
    .replace(/(?:^|\n)[ \t]*(?:HANDOFF|VERDICT_JSON|FUGUE_TURN)[ \t]+\{[^\n]*\}(?=\r?\n|$)/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  const checks = []
  for (const h of handoffs) {
    for (const pair of h.checks || []) checks.push(pair)
  }
  for (const nc of run.nativeChecks?.results || []) {
    checks.push([nc.name || nc.command || '原生检查', nc.ok ? 'done' : 'failed'])
  }
  const reports = handoffs.flatMap(h => h.decisions || [])
  const contracts = handoffs.flatMap(h => h.contracts || [])
  const risks = [...handoffs.flatMap(h => h.risks || []), ...(run.verificationIssue ? [run.verificationIssue] : [])]
  const tree=run.undoTree||run.reviewTree||run.snapshots?.at(-1)?.tree
  const history=verificationHistory(run,tree)
  const native=run.nativeChecks
  const commands=run.steps?.flatMap(s=>s.contract?.commands||[])||[]
  const criteria=run.steps?.flatMap(s=>s.criteria||[]).filter(s=>typeof s==='string')||[]
  const policy={commands,separateTests:run.steps?.some(s=>s.contract?.separateTests)}
  const proven=tree?currentChecks(history,tree,undefined,undefined,policy):[]
  const verified=!run.verificationIssue&&!checkConflict(history,tree,[...commands,...criteria],policy)&&
    !history.some(t=>t.permissionDenied)&&!['failed','unverified'].includes(run.deliveryResult?.verification)&&
    !['failed','needs_review'].includes(run.verificationState)&&native?.ok!==false&&
    (!native||(!tree||native.tree===tree)&&!native.treeChanged&&!native.pending?.length)&&
    (run.status==='merged'||run.verificationState!=='unverified'&&(run.verified===true||native?.ok===true||proven.length>0))
  if(!verified)return revoke()
  if(meta.deletedMemories?.includes('task:'+run.id))return null
  if(revoked.has(run.id)){
    if(!redo&&(meta.undoneTasks?.includes(run.id)||readDeliveryLedger(root).some(r=>r.runId===run.id&&r.finalOutcome==='undone')))return null
    revoked.delete(run.id)
    updateMemoryMeta(root,{revokedTasks:[...revoked],undoneTasks:(meta.undoneTasks||[]).filter(id=>id!==run.id)})
  }
  return upsertEpisodicEntry(root, {
    id: 'task:' + run.id,
    kind: 'task',
    at: run.updated || run.created || Date.now(),
    title: run.goalTitle || run.title || '任务',
    status: run.status,
    files: run.files || [],
    reports,
    version:run.commit||tree||run.goalVersion,
    contracts,
    risks,
    checks: [...checks.filter(pair=>pair?.[1]==='done'),...proven.map(cmd=>[cmd,'done'])].slice(-6),
    summary: cleanReply.slice(0, 650),
    source: run.id,
    verified, deliveryVerified: true,
  })
}

export function recordDecisionMemory(root,{question,answer,source,threadId,origin='discussion',position,replace,version}){
  const text=String(answer||'').trim()
  if(!root||!text||text.length>600)return null
  const previous=replace&&readEpisodicMemory(root).find(e=>e.id===replace&&e.kind==='decision')
  if(replace&&(!previous||previous.version!==version))throw Error('决策已更新或撤销，请刷新。')
  const title=previous&&previous.title!==previous.summary.slice(0,140)?previous.title:
    String(question||text).trim().slice(0,140)
  if(previous)updateMemoryMeta(root,{memoryRevision:randomUUID()})
  return upsertEpisodicEntry(root,{
    id:previous?.id||'decision:'+randomUUID(),kind:'decision',at:Date.now(),title,
    version:String(Number(previous?.version||0)+1),status:'confirmed',summary:text,
    source:previous?.source||source||threadId,position:previous?.position??position,
    origin:previous?.origin||origin,verified:true
  })
}

export function searchMemory(root,query='',{limit=6,days=180,kinds,allow}={}){
  if(!root)return []
  const entries=readEpisodicMemory(root)
  // Explicitly bound inputs stay on their branch. Only public project-wide
  // decisions and constraints participate in general recall.
  let items=[]
  try{items=library(root).items||[]}catch{ /* Keep the independent history available. */ }
  for(const item of items){
    if(!item?.scope&&!item?.private&&!item?.pinned){
      const entry=knowledgeEntry(item)
      if(entry)entries.push(entry)
    }
  }
  const cutoff=days>0?Date.now()-days*DAY_MS:0
  const visible=entries.filter(e=>(!allow||allow(e))&&(!kinds?.length||kinds.includes(e.kind))&&
    (e.origin==='knowledge'||!cutoff||e.at>=cutoff))
  return rankMemories(visible,query,limit)
}

export function decisionReferences(root,refs){
  const current=searchMemory(root,'',{days:0,limit:Infinity,kinds:['decision']})
  return refs.map(({id,version})=>{
    const entry=current.find(e=>e.id===id&&e.version===version)
    if(!entry)throw Error('引用决策已更新或撤销，请重新选择。')
    const label=entry.origin==='knowledge'?'项目知识':'已确认决策'
    const title=entry.summary.startsWith(entry.title)?'':'「'+entry.title+'」'
    return {title:entry.title,block:label+title+' v'+version+'（仅供参考）：'+entry.summary.slice(0,700)}
  })
}

function memoryWarning(e,rules){
  const warnings=[]
  if(Date.now()-e.at>90*DAY_MS)warnings.push('超过 90 天，请复核')
  if(e.kind==='decision'&&ruleMatch(rules,e.summary||'')==='conflict')warnings.push('可能与当前项目说明冲突，请核实')
  if(e.kind==='task'&&e.status==='review_ready')warnings.push('尚未合并')
  return warnings.join('，')||undefined
}

// All surfaces return the same fields. Keep only provenance in the UI trace.
export function trackRecall(trace,rows,tool=false){
  if(!trace)return
  for(const {id,kind,title,project,warning,version,at,origin,position} of rows){
    const entry=trace.find(r=>r.id===id&&r.project===project&&r.version===version)
    if(entry){
      if(tool)entry.tool=true
    }else if(trace.length<12)trace.push({id,kind,title,project,warning,version,at,origin,position,...(tool?{tool:true}:{})})
  }
}
export function recallMemory(root,query,{limit=6,allow,trace,project,tool}={}){
  const hits=searchMemory(root,query,{limit,allow})
  if(!hits.length)return []
  const rules=readProjectConventions(root).text||''
  const rows=hits.map(e=>{
    const warning=memoryWarning(e,rules)
    const {id,kind,title,status,files,decisions,reports,risks,summary,version,verified,score}=e
    return {id,kind,project,title,at:e.at?new Date(e.at).toISOString().slice(0,10):undefined,status,version,verified,
      origin:e.origin,source:e.source,position:e.position,files,decisions,reports,risks,summary:summary.slice(0,700),score,warning}
  })
  trackRecall(trace,rows,tool)
  return rows
}

// Local listing and exact-match removals share the same command semantics.
export function removeSaved(root,note){
  const pc=readProjectConventions(root)
  const lines=pc.text.split('\n')
  if(pc.truncated||pc.file!==note.file||lines.filter(l=>l.trim()===note.text).length!==1)throw Error('项目说明已变化，请重新查看。')
  writeProjectConventions(root,lines.filter(l=>l.trim()!==note.text).join('\n'))
  clearRulesCache(root)
}

export function manageMemory({root,preferences,command,temporary}){
  const pc=root&&readProjectConventions(root)
  const label=root?'项目说明':'个人说明'
  const lines=(pc?.text||preferences?.preferences?.()||'').split('\n')
  if(command.op==='show'&&command.scope==='project'){
    if(!pc)return {answer:'请打开目标项目查看项目说明。'}
    return {answer:pc.text?'**'+pc.file+'**\n\n'+pc.text+(pc.truncated?'\n\n仅显示前 4000 字。':''):'还没有项目说明。'}
  }
  const items=lines.map(s=>s.trim()).filter(Boolean)
  if(command.op==='show'){
    const saved=items.length?'**'+label+'**\n\n'+items.map(s=>'- '+s).join('\n'):'还没有保存'+label+'。'
    return {answer:[saved,temporary&&'**当前对话临时要求**\n\n'+temporary].filter(Boolean).join('\n\n')}
  }
  if(command.op!=='remove')throw Error('无效的记忆操作。')
  if(items.filter(s=>s===command.text).length!==1)return {answer:'没有找到完全匹配的记忆。可在设置中查看和删除，或回复“查看记忆”。'}
  if(root)removeSaved(root,{file:pc.file,text:command.text})
  else preferences.savePreferences(lines.filter(s=>s.trim()!==command.text).join('\n'))
  return {changed:true,answer:'已从'+label+'中移除。历史消息仍会保留。'}
}

export function saveScopedMemory({ root, home, scope, text, preferences, threadId, position, origin, question, replace, version, publish }) {
  const clean = String(text || '').trim()
  if (!clean || clean.length > 600 || /[\r\n]/.test(clean)) {
    throw Error('请提供 600 字以内的单条记忆。')
  }
  if(scope==='decision'){
    if(!root)throw Error('请先选择目标项目。')
    const entry=recordDecisionMemory(root,{question,answer:clean,threadId,position,origin,replace,version})
    if(!entry)throw Error('无法记录决策。')
    return {scope,saved:true,id:entry.id,entry,answer:'已记入项目决策。'}
  }
  if (scope === 'global') {
    const before = preferences?.preferences?.() ?? readUserPreferences(home).text ?? ''
    if (ruleMatch(before, clean) === 'same') return { scope, saved: false, answer: '个人说明中已有这条偏好。' }
    if(preferences)preferences.savePreferences([before,clean].filter(Boolean).join('\n'))
    else appendUserPreference(clean, home)
    return { scope, saved: true, answer: '已写入个人说明（所有项目生效）。' }
  }
  if (scope === 'project') {
    if (!root) throw Error('请先选择目标项目。')
    const cur = readProjectConventions(root)
    if(publish&&cur.storage==='local'){
      publishProjectRule(root,clean)
      clearRulesCache(root)
      return {scope,saved:true,answer:'已将这一条写入 FUGUE.md，项目说明仍保存在本机。'}
    }
    const match = ruleMatch(cur.text || '', clean)
    if (match === 'same') return { scope, saved: false, answer: `${cur.file} 中已有这条说明。` }
    if (match === 'conflict') return {scope,saved:false,answer:'与已有项目说明可能冲突，未写入。请先在项目设置中核对。'}
    appendProjectConvention(root, clean)
    clearRulesCache(root)
    return { scope, saved: true, file: cur.file, answer: `已写入${cur.file}。` }
  }
  if(scope!=='turn')throw Error('请选择记忆范围。')
  return { scope: 'turn', saved: true, temporary: clean, answer: '仅用于当前对话，未修改长期说明。' }
}

export function memoryOverview(root, home) {
  const user = readUserPreferences(home)
  const userChars = (user.text || '').length
  const proj = root ? readProjectConventions(root) : null
  const personal = userPreferencesPrompt(home)
  const rules = root ? projectRules(root, projectAllowance(personal)) : { files: [], usedChars: 0 }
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
      usedChars: personal.length + (personal && rules.usedChars ? 1 : 0) + (rules.usedChars || 0),
      totalBudget: L1_CHAR_BUDGET,
      anyTruncated: !!rules.anyTruncated,
    },
    episodic: {
      total: episodic.length,
      recent: episodic.slice(0,20).map(e=>({...e,warning:memoryWarning(e,proj?.text||'')})),
    },
  }
}

export { projectInstructionStorage, setProjectInstructionStorage }
