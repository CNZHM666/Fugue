import { sources } from './knowledge.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'

export const revision = (text) =>
  createHash('sha256').update(text).digest('hex')
import { parse } from './parse.mjs'
export { parse } from './parse.mjs'

const LIST_LINE = /^( *)([-*+]) (.*)$/
const META_TAIL = /\s*<!--\s*((?:[\w-]+:[^\s<>]+\s*)+)-->\s*$/

export const planMetaFile = (root) => path.join(root, '.agent-runs', 'plan-meta.json')

function loadMeta(root) {
  const file = planMetaFile(root)
  if (!fs.existsSync(file)) return {}
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return data && typeof data.nodes === 'object' && data.nodes ? data.nodes : {}
  } catch {
    return {}
  }
}

function writeMeta(root, nodes) {
  const file = planMetaFile(root)
  const hasEntries = Object.keys(nodes).length > 0
  if (!hasEntries) {
    if (fs.existsSync(file)) fs.rmSync(file, { force: true })
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temp, JSON.stringify({ version: 1, nodes }, null, 2))
  try {
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

function mapNonFencedLines(text, fn) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  let fence = null
  const out = text.split(/\r?\n/).map((raw) => {
    const marker = raw.trimStart().match(/^(`{3,}|~{3,})/)
    if (marker) {
      if (!fence) fence = marker[1]
      else if (marker[1].startsWith(fence)) fence = null
      return raw
    }
    if (fence) return raw
    return fn(raw)
  })
  return out.join(eol)
}

function hydrate(diskText, sidecar) {
  if (!sidecar || !Object.keys(sidecar).length) return diskText
  return mapNonFencedLines(diskText, (raw) => {
    const m = LIST_LINE.exec(raw)
    if (!m) return raw
    const ann = META_TAIL.exec(m[3])
    if (!ann) return raw
    const inlinePairs = ann[1].trim().split(/\s+/)
    const idPair = inlinePairs.find((p) => p.startsWith('id:'))
    if (!idPair) return raw
    const shortId = idPair.slice(3)
    const stored = sidecar[shortId]
    if (!stored?.tags?.length) return raw
    const merged = new Map(
      stored.tags.map((pair) => {
        const i = pair.indexOf(':')
        return [pair.slice(0, i), pair]
      }),
    )
    for (const pair of inlinePairs) {
      if (pair === idPair) continue
      const i = pair.indexOf(':')
      if (i > 0) merged.set(pair.slice(0, i), pair)
    }
    const base = raw.slice(0, raw.length - ann[0].length)
    return base + ' <!-- ' + [...merged.values()].join(' ') + ' -->'
  })
}

function dehydrate(text, prevSidecar = {}) {
  const nextNodes = {}
  const uidToShort = new Map()
  for (const [shortId, entry] of Object.entries(prevSidecar)) {
    if (entry?.uid && !uidToShort.has(entry.uid)) uidToShort.set(entry.uid, shortId)
  }
  const usedShort = new Set()
  const allocateShort = (uid) => {
    const existing = uidToShort.get(uid)
    if (existing && !usedShort.has(existing)) {
      usedShort.add(existing)
      return existing
    }
    const clean = uid.replace(/[^a-zA-Z0-9]/g, '')
    for (let len = 8; len <= clean.length; len += 4) {
      const candidate = clean.slice(0, len)
      if (candidate && !usedShort.has(candidate)) {
        usedShort.add(candidate)
        return candidate
      }
    }
    usedShort.add(uid)
    return uid
  }
  const diskText = mapNonFencedLines(text, (raw) => {
    const m = LIST_LINE.exec(raw)
    if (!m) return raw
    const ann = META_TAIL.exec(m[3])
    if (!ann) return raw
    const pairs = ann[1].trim().split(/\s+/)
    const uidPair = pairs.find((p) => p.startsWith('uid:'))
    if (!uidPair) return raw
    const uid = uidPair.slice(4)
    if (!uid) return raw
    const shortId = allocateShort(uid)
    nextNodes[shortId] = { uid, tags: pairs }
    const base = raw.slice(0, raw.length - ann[0].length)
    return base + ' <!-- id:' + shortId + ' -->'
  })
  return { diskText, nodes: nextNodes }
}

const privatePlan=root=>path.join(root,'.agent-runs','local-plan.md')
export function planPath(root){
  const file=privatePlan(root)
  return fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()?file:path.join(root,'PLAN.md')
}
// Store a baseline when detaching. Never overwrite an independently edited outline.
export function localPlan(root,enabled){
  const shared=path.join(root,'PLAN.md'),local=privatePlan(root),base=local+'.base'
  if(enabled===(planPath(root)===local))return
  if(!fs.lstatSync(shared).isFile())throw Error('请检查项目 PLAN.md，不能使用链接。')
  const disk=fs.readFileSync(shared)
  if(enabled){
    fs.mkdirSync(path.dirname(local),{recursive:true})
    fs.writeFileSync(base,revision(disk),{flag:'wx'})
    try{fs.writeFileSync(local,disk,{flag:'wx'})}catch(e){fs.unlinkSync(base);throw e}
  }else{
    const next=fs.readFileSync(local)
    if(!disk.equals(next)&&(!fs.lstatSync(base,{throwIfNoEntry:false})?.isFile()||fs.readFileSync(base,'utf8')!==revision(disk)))
      throw Error('项目 PLAN.md 已被外部修改，保留本地大纲。请比对 .agent-runs/local-plan.md 后再同步。')
    if(!disk.equals(next)){
      const tmp=shared+'.'+randomUUID()+'.tmp'
      fs.writeFileSync(tmp,next,{flag:'wx'})
      try{fs.renameSync(tmp,shared)}finally{fs.rmSync(tmp,{force:true})}
    }
    fs.unlinkSync(local)
    fs.rmSync(base,{force:true})
  }
}
export function readPlan(root) {
  const diskText = fs.readFileSync(planPath(root), 'utf8')
  const text = hydrate(diskText, loadMeta(root))
  return { text, diskText, revision: revision(text), nodes: parse(text) }
}
export function savePlan(root, before, text) {
  const ids = parse(text)
    .map((n) => n.meta.uid)
    .filter(Boolean)
  if (new Set(ids).size !== ids.length)
    throw Error('节点 ID 重复，请移除副本的 uid。')
  const currentSidecar = loadMeta(root)
  const target = planPath(root)
  const { diskText, nodes } = dehydrate(text, currentSidecar)
  const temp = target + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temp, diskText)
  try {
    const currentHydrated = hydrate(fs.readFileSync(target, 'utf8'), loadMeta(root))
    if (revision(currentHydrated) !== before)
      throw Error('大纲已在其他位置更新，请刷新后重试。')
    writeMeta(root, nodes)
    fs.renameSync(temp, target)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}
export function saveDraft(root, base, draft, protectedRuns) {
  const disk = readPlan(root)
  let text = draft
  if (base !== disk.text && draft !== disk.text) {
    const folder = fs.mkdtempSync(path.join(root, '.agent-runs', 'edit-'))
    try {
      const files = [draft, base, disk.text].map((value, i) => {
        const file = path.join(folder, String(i))
        fs.writeFileSync(file, value)
        return file
      })
      try {
        text = execFileSync('git', ['merge-file', '-p', ...files], {
          encoding: 'utf8',
          windowsHide: true,
          maxBuffer: 16 * 1024 * 1024,
        })
      } catch {
        throw Error('同一段大纲已在其他位置修改。你的草稿已保留。')
      }
    } finally {
      for (const name of fs.readdirSync(folder))
        fs.unlinkSync(path.join(folder, name))
      fs.rmdirSync(folder)
    }
  }
  if (protectedRuns) {
    const byAnchor = new Map()
    for (const node of parse(text))
      for (const key of ['run', 'chat']) {
        const value = node.meta[key]
        if (!value) continue
        const id = key + ':' + value
        const matches = byAnchor.get(id) || []
        matches.push(node)
        byAnchor.set(id, matches)
      }
    for (const node of disk.nodes)
      for (const key of ['run', 'chat']) {
        const value = node.meta[key]
        if (!value) continue
        const matches = byAnchor.get(key + ':' + value)
        if (matches?.length !== 1 || matches[0].kind !== node.kind)
          throw Error('「' + node.title + '」有关联记录，请保留这行。')
        if (
          (protectedRuns.has(node.meta.run) ||
            ['running', 'needs_approval', 'merged', 'completed'].includes(
              node.meta.status,
            )) &&
          matches[0].title !== node.title
        )
          throw Error('「' + node.title + '」已锁定。')
      }
  }
  savePlan(root, disk.revision, text)
  return readPlan(root)
}
export function annotate(root, node, meta, summary) {
  const plan = readPlan(root)
  const current = node.meta.run
    ? plan.nodes.find((n) => n.meta.run === node.meta.run)
    : plan.nodes.find((n) => n.line === node.line && n.title === node.title)
  if (!current) throw Error('任务节点已移动或删除，请检查 PLAN.md。')
  const lines = plan.text.split(/\r?\n/),
    eol = plan.text.includes('\r\n') ? '\r\n' : '\n'
  if(summary)meta={...meta,result64:Buffer.from(summary.replace(/\s+/g,' ').slice(0,1200)).toString('base64url')}
  const tags = Object.entries({ ...current.meta, ...meta })
    .filter(([, value]) => value != null)
    .map(([k, v]) => k + ':' + v)
    .join(' ')
  lines[current.line] =
    lines[current.line].replace(
      /\s*<!--\s*(?:[\w-]+:[^\s<>]+\s*)+-->\s*$/,
      '',
    ) +
    ' <!-- ' +
    tags +
    ' -->'
  savePlan(root, plan.revision, lines.join(eol))
}
export function context(nodes, node) {
  return sources(nodes, node).prompt
}
