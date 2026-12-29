import {rankMemories,knowledgeEntry} from './memory-search.mjs'
import {contextBudget,estimate} from './context-budget.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
export const hash = (s) => createHash('sha256').update(s).digest('hex')
export const split = (s) => (s ? s.split(',').filter(Boolean) : [])
export const done = (n) => ['completed', 'merged'].includes(n?.meta.status)
const location = (root) => path.join(root, '.agent-runs', 'knowledge.json')
export function library(root) {
  const file = location(root)
  return fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : { items: [], templates: [], seen: [] }
}
export function store(root, data) {
  const file = location(root)
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2))
  fs.renameSync(file + '.tmp', file)
}
export function patchLine(raw, changes) {
  const meta = /\s*<!--\s*((?:[\w-]+:[^\s<>]+\s*)+-->)\s*$/
  const tags = new Map(
    (raw.match(meta)?.[1].slice(0, -3).trim().split(/\s+/) || []).map((x) => [
      x.split(':')[0],
      x,
    ]),
  )
  for (const [key, val] of Object.entries(changes))
    if (val) tags.set(key, key + ':' + val)
    else tags.delete(key)
  return (
    raw.replace(meta, '') +
    (tags.size ? ' <!-- ' + [...tags.values()].join(' ') + ' -->' : '')
  )
}
export function identify(plan, nodes) {
  const lines = plan.text.split(/\r?\n/)
  for (const n of nodes)
    if (n && !n.meta.uid) {
      n.meta.uid = randomUUID()
      lines[n.line] = patchLine(lines[n.line], { uid: n.meta.uid })
    }
  return lines
}
export function scope(nodes, node) {
  const parents = []
  for (let n = node; n.parent !== null;) {
    n = nodes.find((x) => x.line === n.parent)
    parents.unshift(n)
  }
  return parents
}
export function label(nodes, n) {
  return [...scope(nodes, n), n].map((x) => x.title).join(' / ')
}
export function description(meta) {
  try {
    return decodeURIComponent(meta.description || '')
  } catch {
    return meta.description || ''
  }
}
// Rank optional reference material only. Constraints and assigned work bypass this budget.
export function excerpt(text, budget, title = '') {
  if (text.length <= budget) return text
  const terms = [...new Set(title.toLowerCase().match(/[a-z0-9_.\/-]{3,}|[\u4e00-\u9fff]{2}/g) || [])].slice(0, 24)
  const parts = text.split(/\r?\n|(?<=[。；])/u).flatMap(line => line.match(/.{1,400}/gu) || [])
  const ranked = parts.map((line,i) => {
    const lower = line.toLowerCase()
    const score = (/P[01]\b|风险|约束|结论|待办|未完成|必须|禁止|接口|失败|TODO/i.test(line) ? 12 : 0) +
      (/\.\w{1,6}:\d+/.test(line) ? 4 : 0) + terms.filter(t => lower.includes(t)).length
    return {line,i,score}
  }).sort((a,b) => b.score - a.score || a.i - b.i)
  let left = Math.max(0, budget - 6)
  const selected = []
  for (const part of ranked) {
    if (!left) break
    if (!part.line.trim()) continue
    selected.push({i:part.i,line:part.line.slice(0,left)})
    left = Math.max(0,left - part.line.length - 1)
  }
  return selected.sort((a,b) => a.i-b.i).map(x => x.line).join('\n') + '\n[节选]'
}

export function criteriaFor(node){
  if(!node.meta.criteria)return []
  try{
    const items=JSON.parse(decodeURIComponent(node.meta.criteria))
    if(Array.isArray(items)&&items.length<=20&&items.every(t=>typeof t==='string'&&t.trim()&&t.length<=500))return items
  }catch{}
  throw Error('验收条件损坏，请重新保存目标')
}

export function requestBlock(step) {
  const request=step.originalRequest
  return request && request.trim()!==step.node.title.trim()
    ? '用户原始要求（遵守限制，仅执行本步，以后续用户修订为准）：\n'+request
    : ''
}

export function sources(nodes, node, db = { items: [] }, budget = 6000, request = '') {
  const parents = scope(nodes, node),
    branch = [null, node.line, ...parents.map((n) => n.line)]
  const rows = [],
    missing = [],
    used = new Set()
  function add(key, role, name, body, optional = false, excluded = false) {
    if (used.has(key)) return
    used.add(key)
    const row = {
      key,
      role,
      name,
      body,
      optional,
      excluded,
      fingerprint: hash(body),
    }
    rows.push(row)
  }
  const addNode = (n, role, text = n.title) =>
    add(
      'node:' + (n.meta.uid || n.meta.run || 'line' + n.line),
      role,
      label(nodes, n),
      text,
    )
  // Deduplicate whole planning fields only. Never edit the user's wording,
  // acceptance criteria, references or the numbered work items.
  const titles=new Set([node.title.trim(),request.trim(),''])
  const distinct=text=>{
    if(titles.has(text.trim()))return ''
    titles.add(text.trim())
    return text
  }
  const detail=distinct(description(node.meta))
  for(const n of parents){
    const body=[distinct(n.title),distinct(description(n.meta))].filter(Boolean).join('\n')
    if(body)addNode(n,'上级目标',body)
  }
  for(const parent of parents) {
    for(const [i,text] of criteriaFor(parent).entries())
      add('accept:'+parent.meta.uid+':'+i,'验收条件','验收条件','验收条件：'+text)
  }
  for (const n of nodes)
    if (n.kind === 'constraint' && branch.includes(n.parent))
      addNode(
        n,
        '约束',
        /^约束[：:]/.test(n.title) ? n.title : '约束：' + n.title,
      )
  if (node.meta.unbound) missing.push('模板存在外部输入，请确认上下文。')
  const deps = split(node.meta.needs)
  const refs = split(node.meta.refs)
  const old =
    parents.some(n=>n.meta.goal) || node.meta.bound || !node.title.includes('#')
      ? []
      : nodes.filter(
          (n) =>
            n !== node &&
            n.kind !== 'summary' &&
            node.title.includes('#' + n.title),
        )
  const matches = old.filter(
    (n) => !old.some((x) => x !== n && x.title.startsWith(n.title)),
  )
  for (const n of matches) {
    if (old.some((x) => x !== n && x.title === n.title))
      missing.push('同名引用，请在上下文中选择：' + n.title)
    else {
      const summary = nodes.find(
        (x) => x.parent === n.line && x.kind === 'summary',
      )
      addNode(
        n,
        '标题引用',
        [n.title, n.meta.result64?Buffer.from(n.meta.result64,'base64url').toString():summary?.title, n.meta.commit].filter(Boolean).join('\n'),
      )
    }
  }
  for (const id of [...deps, ...refs]) {
    const n = nodes.find((x) => x.meta.uid === id)
    if (!n || n === node) {
      missing.push('失效引用 ' + id)
      continue
    }
    const dep = deps.includes(id)
    const summary = nodes.find(
      (x) => x.parent === n.line && x.kind === 'summary',
    )
    addNode(
      n,
      dep ? '前置任务' : '指定参考',
      [n.title, n.meta.result64?Buffer.from(n.meta.result64,'base64url').toString():summary?.title, n.meta.commit].filter(Boolean).join('\n'),
    )
  }
  const locations=[]
  const picks = split(node.meta.inputs),
    skip = split(node.meta.skip)
  for (const id of picks)
    if (!db.items.some((i) => i.id === id)) missing.push('缺少产物 ' + id)
  const items = db.items.filter(
    (i) =>
      picks.includes(i.id) ||
      (!i.archived &&
        i.type !== '产物' &&
        (!i.scope || parents.some((n) => n.meta.uid === i.scope))),
  )
  const query=[node.title,...rows.map(r=>r.body),...items.filter(i=>i.type==='约束').map(i=>i.body)].join('\n')
  const decisions=items.filter(i=>i.type==='决策').map(knowledgeEntry).filter(Boolean)
  const scores=new Map(rankMemories(decisions,query).map(e=>[e.id,e.score]))
  const score=i=>scores.get('knowledge:'+i.id)||0
  for (const i of items.sort((a, b) => score(b) - score(a))) {
    const pinned = picks.includes(i.id),
      optional = !pinned && i.type === '决策'
    if (i.archived) {
      missing.push('引用已停用：' + i.name)
      continue
    }
    if (i.attachment) {
      const prefix = '来源资料（仅供参考） · ' + i.name + '\n'
      let reference = i.body
      if (i.units && Array.isArray(i.units) && Number.isInteger(i.referenceStart)) {
        const review = node.meta.role === 'review'
        const assigned = i.units.filter(unit => review || unit.id === node.meta.uid)
        for (const unit of assigned) {
          if(!review && Array.isArray(unit.locations))locations.push(...unit.locations)
          if (!unit.items.length) continue
          const heading = review ? '验收清单' : '本步工作（遵守用户限制）'
          add('work:' + unit.id, '本步工作', unit.title, [
            [heading, '[' + unit.id + ']', unit.role, review || unit.title!==node.title ? unit.title : ''].filter(Boolean).join(' '),
            ...unit.items.map((item,k) => 'W' + (k+1) + ' ' + item),
          ].join('\n'))
          rows.at(-1).workIds = unit.items.map((_,k) => unit.id + '/W' + (k+1))
        }
        reference = i.body.slice(i.referenceStart)
      }
      if (!reference) continue
      const allowance = Math.max(256, budget - rows.reduce((n,r) => n + (r.optional ? 0 : r.body.length),0))
      const text = excerpt(reference, allowance, node.title)
      add('item:' + i.id, '来源', i.name, prefix + text)
      if (text !== reference) rows.at(-1).reason = '已节选，可在上下文中查看原文'
      continue
    }
    add(
      'item:' + i.id,
      i.type,
      i.name + ' · v' + i.version,
      i.type + ' · ' + i.name + '\n' + i.body,
      optional,
      optional && (skip.includes(i.id)||!score(i)),
    )
    if(optional&&!score(i)&&!skip.includes(i.id))rows.at(-1).reason='与当前目标和约束无匹配，可指定为输入'
  }
  const included = new Set()
  for (const row of [...rows].sort((a,b)=>Number(a.optional)-Number(b.optional))) {
    if (row.excluded) continue
    if (included.has(row.body)) {
      row.excluded = true
      row.reason = '相同内容已包含'
    } else included.add(row.body)
  }
  let left =
    budget -
    rows.filter((r) => !r.optional && !r.excluded).reduce((a, r) => a + r.body.length, 0)
  let recall=contextBudget('task').recall
  for (const r of rows.filter((r) => r.optional && !r.excluded)) {
    if (left < 100) {
      r.excluded = true
      r.reason = '超出背景预算'
      continue
    }
    const tokens=estimate(r.body)
    if (r.body.length > left||tokens>recall) {
      r.excluded = true
      r.reason = '超出背景预算，指定为输入可保留全文'
      continue
    }
    recall-=tokens
    left -= r.body.length
  }
  // Keep selection and budget priority intact, put step-specific material last.
  const privateRow = r => Number(['本步工作','前置任务'].includes(r.role))
  rows.sort((a,b)=>privateRow(a)-privateRow(b))
  const alerts = memoryAlerts(rows, db)
  const prompt = [
    ...rows.filter((r) => !r.excluded).map((r) => r.body),
    alerts.length && '历史背景需复核，以当前要求及文件为准：' + alerts.join(' '),
    '任务：' + node.title,
    detail,
  ]
    .filter(Boolean)
    .join('\n')
  return {
    rows,
    locations,
    missing,
    prompt,
    over: left < 0,
    alerts,
    estimate: estimate(prompt),
    matchedLines: matches
      .filter((n) => !matches.some((x) => x !== n && x.title === n.title))
      .map((n) => n.line),
  }
}
export function changesSince(plan, node, db, before) {
  if (!before) return []
  const now = sources(plan.nodes, node, db)
  const map = (rows) =>
    new Map(rows.filter((r) => !r.excluded).map((r) => [r.key, r]))
  const a = map(before),
    b = map(now.rows)
  return [...new Set([...a.keys(), ...b.keys()])].flatMap((k) => {
    const x = a.get(k),
      y = b.get(k)
    if (x?.fingerprint === y?.fingerprint || (x || y).role === '上级目标')
      return []
    if (
      x &&
      y &&
      ['前置任务', '指定参考', '标题引用'].includes(x.role) &&
      x.body.split('\n').slice(1).join() === y.body.split('\n').slice(1).join()
    )
      return []
    return [{ name: (x || y).name, old: x?.body, new: y?.body }]
  })
}

/** Candidate text stays local until explicitly saved by the user. */
export function candidates(runs, node, db) {
  const output = [],
    seen = new Set(db.items.map((i) => i.body))
  for (const run of [...runs]
    .filter((r) => ['merged', 'completed'].includes(r.status))
    .sort((a, b) => b.updated - a.updated)) {
    for (const step of run.steps) {
      if (step.review || !step.last || step.node.meta.run !== node.meta.run)
        continue
      const add = (name, body, type) => {
        if (!body || seen.has(body) || output.length >= 6) return
        seen.add(body)
        output.push({ name, body, type, id: run.id })
      }
      const title = step.node.title.replace(/^@\S+\s*/, '').slice(0, 110)
      const index=run.steps.indexOf(step)
      const records=run.snapshots?.filter(t=>t.index===index&&(t.goalVersion||1)===(step.goalVersion||1)&&t.outcome==='ok')
      for(const record of (records||[]).reverse()){
        for(const text of record.handoff?.decisions||[])add(text.slice(0,40),text,'决策')
      }
      const files = run.files?.slice(0, 80).join('\n')
      add(
        title,
        [
          step.last.slice(0, 12000),
          files && '关联文件\n' + files,
          run.commit && '提交 ' + run.commit,
        ]
          .filter(Boolean)
          .join('\n\n'),
        '产物',
      )
      return output
    }
  }
  return output
}
export function memoryAlerts(rows, db, now = Date.now()) {
  const alerts = new Set(),
    rules = new Map()
  const used = new Set(rows.filter((x) => !x.excluded).map((x) => x.key))
  for (const item of db.items) {
    if (
      item.type === '决策' &&
      used.has('item:' + item.id) &&
      now - item.time > 90 * 86400000
    )
      alerts.add('「' + item.name + '」超过 90 天未更新，建议复核。')
  }
  for (const row of rows) {
    if (row.excluded || !['约束', '决策'].includes(row.role)) continue
    const content = row.key.startsWith('item:')
      ? row.body.split('\n').slice(1).join('\n')
      : row.body
    for (const part of content.split(/[。；;\n]/)) {
      const match = part.match(
        /(禁止|不得|不要|不允许|避免|不再|不可|必须|统一|仅|应当|允许|决定)?\s*(?:使用|采用|引入|启用)\s*([\w.+-]+|[\u4e00-\u9fff]{2,})/i,
      )
      if (!match) continue
      const target = match[2].toLowerCase(),
        negative = /^(禁止|不得|不要|不允许|避免|不再|不可)$/.test(match[1])
      if (rules.has(target) && rules.get(target) !== negative)
        alerts.add('关于 ' + match[2] + ' 的要求可能冲突，请检查约束和决策。')
      rules.set(target, negative)
    }
  }
  return [...alerts]
}
