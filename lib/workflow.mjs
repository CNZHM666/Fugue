import {updateMemoryMeta} from './preferences.mjs'
import {provider} from './capabilities.mjs'
import {meteredLaunch} from './quota-cost.mjs'
import { proposeEdit } from './revise.mjs'
import { assignments } from './parse.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { git } from './git.mjs'
import { readPlan, savePlan, revision } from './outline.mjs'
import {
  hash,
  split,
  done,
  library,
  store,
  patchLine,
  identify,
  scope,
  label,
  sources,
  changesSince,
  candidates,
} from './knowledge.mjs'
import { projectActions, planningReader } from './project-reader.mjs'
import { goal, parsePlanJson, maxSteps } from './goals.mjs'
import { recordEvent } from './activity.mjs'
import { estimate } from './context-budget.mjs'
import { agentConfig, modelOf, effortOf } from './agents.mjs'
import { supportsReadOnly } from './routing.mjs'

const batches = new WeakMap()
const queueFile = (engine) =>
  path.join(engine.root, '.agent-runs', 'queue.json')
const loaded = new WeakSet()
function checkpoint(engine, batch) {
  const file = queueFile(engine)
  if (!batch) {
    fs.rmSync(file, { force: true })
    batches.delete(engine)
    return
  }
  const contents = JSON.stringify({ ...batch, started: [...batch.started] })
  if (batch.serialized === contents) return
  fs.writeFileSync(file + '.tmp', contents)
  fs.renameSync(file + '.tmp', file)
  Object.defineProperty(batch, 'serialized', {
    value: contents,
    configurable: true,
  })
}
export function batchStatus(engine) {
  if (!loaded.has(engine)) {
    loaded.add(engine)
    const file = queueFile(engine)
    if (fs.existsSync(file)) {
      try {
        const batch = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (
          !Array.isArray(batch.list) ||
          !batch.list.length ||
          !batch.state?.pending ||
          !Array.isArray(batch.started)
        )
          throw Error()
        batch.started = new Set(batch.started)
        batch.state.paused = true
        batches.set(engine, batch)
      } catch {
        batches.set(engine, {
          state: { error: '队列记录损坏，请停止排队后重选' },
        })
      }
    }
  }
  return batches.get(engine)?.state
}
function areaOf(n) {
  if (n.meta.area) {
    try {
      return decodeURIComponent(n.meta.area)
    } catch {
      return ''
    }
  }
  const paths =
    n.title.match(/(?:^|\s|[\u4e00-\u9fff])([\w.-]+\/)+[\w.-]*/g) || []
  return paths.length === 1 ? paths[0].replace(/^[\s\u4e00-\u9fff]/, '') : ''
}
function advice(list) {
  const tasks = list.filter((n) => !n.meta.run && !done(n))
  const suggestions = []
  for (const [i, n] of tasks.entries()) {
    const area = areaOf(n)
    if (!area || /\.\.|^\./.test(area)) continue
    for (let j = i - 1; j >= 0; j--) {
      const earlier = tasks[j]
      const other = areaOf(earlier)
      if (!other || n.meta.needs || earlier.meta.needs) continue
      const xs = area.split(',').map((x) => x.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean)
      const ys = other.split(',').map((x) => x.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean)
      const overlap = xs.some((a) => ys.some((b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')))
      if (overlap) {
        suggestions.push({
          line: n.line,
          after: earlier.line,
          area: area.length <= other.length ? area : other,
        })
        break
      }
    }
  }
  return suggestions
}
export function schedule(engine, b) {
  const current = batchStatus(engine)
  if (b.stop) {
    checkpoint(engine, null)
    return {}
  }
  if (b.resume) {
    if (!current?.paused || current.error) throw Error('当前没有可恢复的队列。')
    delete current.paused
    advance(engine)
    return current
  }
  if (batches.has(engine)) throw Error('已有调度计划，请先停止排队。')
  const plan = readPlan(engine.root)
  if (plan.revision !== b.revision) throw Error('大纲已更新，请重新选择。')
  const parent = plan.nodes.find((x) => x.line === b.line)
  if (!parent || parent.meta.pipeline) throw Error('串行组请使用按顺序运行。')
  const list = plan.nodes.filter(
    (x) =>
      x.parent === b.line &&
      x.kind === 'task' &&
      !done(x) &&
      (!b.lines || b.lines.includes(x.line)),
  )
  if (
    !list.length ||
    list.some(
      (n) =>
        (n.meta.run && n.meta.status !== 'discarded') ||
        n.meta.after ||
        n.meta.resume ||
        n.meta.role === 'review',
    )
  )
    throw Error('请选择未执行、非串行且无需直写的任务。')
  const lines = identify(plan, list)
  for (const node of list) {
    if (!node.title.trim()) throw Error('请填写或取消选择空白任务。')
  }
  const tokens = assignments(
    plan.nodes,
    engine.projectToken?.() || b.assignment,
  )
  for (const x of list) x.queuedToken = tokens.get(x.line).token
  if (b.acceptAdvice) {
    for (const pair of advice(list)) {
      const next = list.find((x) => x.line === pair.line)
      const prev = list.find((x) => x.line === pair.after)
      next.meta.needs = [...split(next.meta.needs), prev.meta.uid].join(',')
      lines[next.line] = patchLine(lines[next.line], { needs: next.meta.needs })
    }
  }
  const visited = new Set()
  const visit = (n, trail = []) => {
    if (visited.has(n)) return
    if (trail.includes(n))
      throw Error('循环依赖：' + [...trail, n].map((x) => x.title).join(' → '))
    for (const id of split(n.meta.needs)) {
      const prior = plan.nodes.find((x) => x.meta.uid === id)
      if (!prior || (!done(prior) && !list.includes(prior)))
        throw Error('缺少前置任务：' + n.title)
      if (!done(prior)) visit(prior, [...trail, n])
    }
    visited.add(n)
  }
  list.forEach((x) => visit(x))
  savePlan(
    engine.root,
    plan.revision,
    lines.join(plan.text.includes('\r\n') ? '\r\n' : '\n'),
  )
  const batch = {
    branch: (engine.folder ? '本地文件夹' : git(engine.root, ['symbolic-ref', '--short', 'HEAD'])),
    list,
    state: { pending: list.length },
    started: new Set(),
  }
  checkpoint(engine, batch)
  batches.set(engine, batch)
  advance(engine)
  return batch.state
}
export function advance(engine) {
  const batch = batches.get(engine)
  if (!batch || batch.state.paused || batch.state.error) return
  try {
    const plan = readPlan(engine.root)
    if (batch.state.error) return
    if ((engine.folder ? '本地文件夹' : git(engine.root, ['symbolic-ref', '--short', 'HEAD'])) !== batch.branch)
      throw Error('分支已切换，请重新安排。')
    const byId = new Map(
      plan.nodes.filter((n) => n.meta.uid).map((n) => [n.meta.uid, n]),
    )
    const resolved = assignments(plan.nodes, engine.projectToken?.())
    const tasks = batch.list.map((orig) => {
      const x = byId.get(orig.meta.uid)
      if (
        !x ||
        x.kind !== 'task' ||
        x.meta.role === 'review' ||
        x.meta.resume ||
        x.meta.after ||
        x.title !== orig.title ||
        (orig.queuedToken && resolved.get(x.line).token !== orig.queuedToken) ||
        x.meta.needs !== orig.meta.needs ||
        x.meta.area !== orig.meta.area ||
        (!batch.started.has(x.meta.uid) &&
          [
            'role',
            'after',
            'refs',
            'inputs',
            'skip',
            'resume',
            'bound',
            'description',
          ].some((key) => x.meta[key] !== orig.meta[key]))
      )
        throw Error('计划已变化，请停止排队后重新选择。')
      return x
    })
    const blocked = tasks.find(
      (n) =>
        batch.started.has(n.meta.uid) &&
        ['failed', 'interrupted', 'discarded', 'blocked'].includes(
          n.meta.status,
        ),
    )
    batch.state.waiting = blocked
      ? blocked.title.replace(/^@\S+\s*/, '')
      : undefined
    batch.state.waitingAnchor = blocked?.meta.run
    const running = tasks.filter(
      (n) =>
        batch.started.has(n.meta.uid) &&
        !done(n) &&
        n.meta.status !== 'discarded',
    )
    const overlap = (a, b) => {
      if (!a || !b) return true
      const paths = [a, b].map((x) =>
        decodeURIComponent(x)
          .toLowerCase()
          .replaceAll('\\', '/')
          .replace(/^\.\//, ''),
      )
      return paths.some(
        (x, i) =>
          !x ||
          x.startsWith(paths[1 - i]) ||
          /(^|\/)\.\.?(\/|$)|[,*;:]/.test(x),
      )
    }
    for (const n of tasks) {
      if (running.length >= 2) break
      if (
        batch.started.has(n.meta.uid) ||
        done(n) ||
        running.some((x) => overlap(n.meta.area, x.meta.area))
      )
        continue
      if (
        !split(n.meta.needs).every((id) =>
          done(plan.nodes.find((x) => x.meta.uid === id)),
        )
      )
        continue
      if (n.meta.run && n.meta.status !== 'discarded')
        throw Error('任务已手动派发，请重新选择。')
      const currentPlan = readPlan(engine.root)
      const fresh = currentPlan.nodes.find((x) => x.line === n.line)
      if (
        !fresh ||
        n.meta.uid !== fresh.meta.uid ||
        fresh.title !== n.title ||
        fresh.meta.run !== n.meta.run
      )
        throw Error('计划已变化，请重新安排。')
      engine.start(n.line, currentPlan.revision)
      running.push(n)
      batch.started.add(n.meta.uid)
    }
    batch.state.pending = tasks.filter(
      (n) => !batch.started.has(n.meta.uid) && !done(n),
    ).length
    checkpoint(engine, batch.state.pending ? batch : null)
  } catch (e) {
    batch.state.error = e.message
    checkpoint(engine, batch)
  }
}

const clean = (x) => {
  if (
    typeof x !== 'string' ||
    !x.trim() ||
    /[\r\n]|<!--/.test(x) ||
    x.length > 500
  )
    throw Error('请填写有效的单行标题。')
  return x.trim()
}
const reviewCache = new WeakMap()
import {dependencyRows} from './run-index.mjs'
export function stale(engine, plan, db) {
  if (!db) {
    const file = fs.statSync(
      path.join(engine.root, '.agent-runs', 'knowledge.json'),
      { throwIfNoEntry: false },
    )
    const key = [
      plan.revision,
      engine.runs.size,
      file?.mtimeMs,
      file?.size,
    ].join('/')
    const cached = reviewCache.get(engine)
    if (cached?.key === key) return cached.result
    const result = stale(engine, plan, library(engine.root))
    reviewCache.set(engine, { key, result })
    return result
  }
  const latest = new Map()
  for (const r of engine.runs.values()){
    const indexed=dependencyRows(r)
    if(indexed){
      for(const {anchor,rows} of indexed){
        if(latest.has(anchor)&&latest.get(anchor).time>=r.created)continue
        const resolve=key=>{
          const step=r.steps.find(s=>s.node.meta.run===anchor)
          return (step?.deliveredDependencies?.find(d=>d.key===key)||step?.context?.rows.find(d=>d.key===key))?.body||''
        }
        latest.set(anchor,{time:r.created,rows:rows.map(row=>({...row,get body(){return resolve(row.key)}}))})
      }
      continue
    }
    for (const s of r.steps)
      if (
        s.context &&
        (!latest.has(s.node.meta.run) ||
          latest.get(s.node.meta.run).time < r.created)
      )
        latest.set(s.node.meta.run, {
          rows: s.context.rows.map(row =>
            s.deliveredDependencies?.find(d => d.key === row.key) || row),
          time: r.created,
        })
  }
  const result = {}
  for (const n of plan.nodes) {
    const old = latest.get(n.meta.run)
    if (!old || !done(n)) continue
    const diff = changesSince(plan, n, db, old.rows)
    const stamp = hash(JSON.stringify([n.meta.run, old.time, diff]))
    if (diff.length && !db.seen.includes(stamp))
      result[n.meta.run] = { diff, stamp }
  }
  return result
}
export function suggest(engine, prompt, assignment, planId, materials, ticket, usage) {
  if(ticket?.cancelled)throw Error('已停止规划')
  const preferred = /^@([\w-]+)/.exec(assignment || engine.projectToken?.())?.[1]
  const agents = engine.agentNames()
  if (preferred && agentConfig(preferred,engine.commands).protocol==='retired')throw Error('原执行工具已停用，请重新选择任务模型。')
  const canPlan=id=>supportsReadOnly(agentConfig(id,engine.commands))
  const selected=agents.includes(preferred)&&canPlan(preferred)
  if(assignment&&(usage?.discussion||usage?.planning)&&!selected)
    throw Error('指定的规划账号不可用，请重新选择支持只读规划的模型。')
  const agent=selected?preferred:agents.find(canPlan)
  const limitedPlan=!!planId&&!!assignment&&selected&&agentConfig(preferred,engine.commands).protocol==='claude'
  if (!agent) throw Error('请配置支持只读规划的账号。')
  let projectMcp
  if(usage?.planning&&engine.conductor?.url&&provider(agentConfig(agent,engine.commands)).mcp){
    const reader=planningReader(engine.root,ticket)
    projectMcp=engine.conductor.registerChat(projectActions,d=>reader(d.action,d),ticket)
  }
  return new Promise((resolve, reject) => {
    const { outputSchema, ...meta } = usage || {}
    const sample={planId,callId:randomUUID(),...meta,time:Date.now(),agent,model:assignment&&modelOf(assignment),effort:assignment&&effortOf(assignment)}
    const tracker={time:sample.time,contextMetrics:{estimatedTokens:estimate(prompt)}}
    const counts=ticket?.sourceCheckpoint?.stats===ticket?.sourceStats?ticket?.sourceCheckpoint?.counts:{}
    if(ticket)ticket.sample=sample
    let answer = '',
      error = '',
      job
    // The CLI owns timeout policy. Only the user can cancel a live turn here.
    try {
      job = meteredLaunch(engine.scheduler,sample,
        {
          agent,
          commands: engine.commands,
          cwd: ticket?.cwd || engine.root,
          mcp:usage?.discussion?ticket?.mcp:projectMcp,
          session:usage?.discussion?ticket?.resume:undefined,
          onPrompt:usage?.discussion?ticket?.onPrompt:undefined,
          manualModel:!!assignment,
          model: assignment && modelOf(assignment),
          effort: assignment && effortOf(assignment),
          fast: !!engine.scheduler?.settings?.().fastMode,
          review: true,
          limitedPlan,
          materials,
          prompt,
          ...(outputSchema ? { outputSchema } : {}),
        },
        (type, value) => {
          if(['phase','session','meter','activity','partial','message','exit'].includes(type))
            recordEvent(tracker, type, value)
          if(type==='phase')ticket?.onPhase?.(value)
          if(type==='partial'&&meta.discussion)ticket?.onPartial?.(value)
          if(type==='meter')sample.meter=value
          if(type==='session')sample.session=value
          if (type === 'activity' && ticket?.onActivity) ticket.onActivity(value)
          if (type === 'limits') engine.scheduler?.observe(agent,value)
          if (type === 'message') answer = value
          if (type === 'error') error = value
          if (type === 'exit') {
            if(ticket&&value===124)ticket.cliTimeout=true
            sample.elapsed=Date.now()-sample.time
            if(tracker.timing)sample.timing=tracker.timing
            if(tracker.runtimePermissions)sample.runtimePermissions=tracker.runtimePermissions
            if(planId&&meta?.planning&&!ticket?.cancelled){
              const { draft, recovered, suffix } = parsePlanJson(answer)
              sample.validPlan=!value&&Array.isArray(draft?.steps)&&draft.steps.length>0&&draft.steps.length<=maxSteps
              if(sample.validPlan&&recovered)sample.planRecovered=suffix
            }
            sample.contextMetrics={...tracker.contextMetrics,characters:prompt.length}
            if(ticket?.sourceStats){
              sample.contextMetrics.sourceStats=Object.fromEntries(
                Object.entries(ticket.sourceStats).map(([key,n])=>[key,n-(counts?.[key]||0)]))
              ticket.sourceCheckpoint={stats:ticket.sourceStats,counts:{...ticket.sourceStats}}
            }
            engine.scheduler?.recordPlan(sample)
            if (ticket?.cancelled) reject(Error('已取消规划'))
            else if (value || !answer)
              reject(Error(error || (value===124?'CLI 返回超时。':meta.discussion?'模型未返回完整回答。':'未获得规划结果，请检查规划账号或直接手写。')))
            else resolve(answer.trim())
          }
        },
      )
      if(ticket)ticket.abort=()=>{ticket.cancelled=true;job?.kill();reject(Error('已取消规划'))}
    } catch (e) {
      reject(e)
    }
  }).finally(()=>{if(projectMcp)engine.conductor.release(projectMcp.token)})
}
export async function workflow(engine, b, ticket) {
  const root = engine.root,
    plan = readPlan(root),
    { nodes } = plan,
    db = library(root)
  if (b.op === 'materials')
    return {
      items: db.items
        .filter((i) => !i.archived && i.type === '产物' && !i.attachment)
        .map(({ name, id, body }) => ({ name, id, body })),
    }
  if (b.op === 'history') {
    const r = engine.runs.get(b.id)
    if (!r) throw Error('记录不存在')
    return { snapshots: r.snapshots || [] }
  }
  if (plan.revision !== b.revision) throw Error('大纲已更新，请重新打开。')
  if (b.op==='revise-list') return proposeEdit(engine,plan,b,suggest)
  if (['goal', 'outline-goal', 'route-goal'].includes(b.op)) return goal(engine, plan, db, {...b,selfCheck:engine.selfCheck===true||b.selfCheck===true}, suggest, ticket)
  const n = nodes.find((x) => x.line === b.line)
  if (!n) throw Error('节点不存在')
  const group = n.kind === 'group',
    branch = [n]
  for (const x of nodes.slice(nodes.indexOf(n) + 1)) {
    if (x.depth <= n.depth) break
    branch.push(x)
  }
  const children = branch.filter(
    (x) => x.parent === n.line && x.kind === 'task',
  )
  const eol = plan.text.includes('\r\n') ? '\r\n' : '\n'
  const commit = (lines) => {
    const text = lines.join(eol)
    savePlan(root, plan.revision, text)
    return { revision: revision(text) }
  }
  const save = () => {
    reviewCache.delete(engine)
    store(root, db)
    return { saved: true }
  }
  const option = (x) => ({
    line: x.line,
    name: label(nodes, x),
    uid: x.meta.uid,
    kind: x.kind,
    status: x.meta.status,
  })
  if (b.op === 'inspect')
    return {
      context: sources(nodes, n, db),
      options: nodes.filter((x) => x !== n && x.kind !== 'summary').map(option),
      items: db.items,
      candidates: n.meta.run ? candidates(engine.runs.values(), n, db) : [],
      templates: db.templates.map(({ id, name }) => ({ id, name })),
      children: children.map(option),
      advice: b.scheduling ? advice(children) : [],
      review: stale(engine, plan, db)[n.meta.run],
    }
  if (b.op === 'ack') {
    const change = stale(engine, plan, db)[n.meta.run]
    if (!change || change.stamp !== b.stamp)
      throw Error('来源已有更新，请重新检查。')
    db.seen.push(change.stamp)
    return save()
  }
  if (b.op === 'capture') {
    const dest = nodes.find((x) => x.line === b.target)
    const source = engine.runs.get(b.id)
    if (
      !source ||
      !n.meta.run ||
      !source.steps.some((x) => x.node.meta.run === n.meta.run)
    )
      throw Error('来源已改变，请重新打开任务。')
    if (
      !dest ||
      !['task', 'group'].includes(dest.kind) ||
      (b.quote && (dest.kind !== 'task' || dest === n))
    )
      throw Error('请选择目标任务。')
    if (typeof b.body !== 'string' || !b.body.trim() || b.body.length > 1000000)
      throw Error('原文为空或超过 100 万字，未添加。')
    const lines = identify(plan, [n, dest])
    const added = []
    const attachment = {
      type: '产物',
      name:
        typeof b.document === 'string'
          ? clean(b.document)
          : n.title.replace(/^@\S+\s*/, '').slice(0, 70),
      body: b.body,
      attachment: true,
      id: randomUUID(),
      time: Date.now(),
      version: 1,
      scope: null,
      source: n.meta.uid,
      run: source.id,
      round:
        source.snapshots?.findIndex((t) => t.reply === b.body) + 1 || undefined,
    }
    if (b.quote) {
      lines[dest.line] = patchLine(lines[dest.line], {
        inputs: [...split(dest.meta.inputs), attachment.id].join(','),
      })
    } else {
      if (!Array.isArray(b.titles) || !b.titles.length || b.titles.length > 500)
        throw Error('一次可添加 1 至 500 项，请调整勾选范围。')
      const rows = b.titles.map((t) => {
        const title = clean(t)
        if (/^@|^(约束|决策|摘要)[:：]/.test(title))
          throw Error('请使用普通任务标题。')
        return patchLine(' '.repeat(dest.indent + 2) + '- ' + title, {
          kind: 'task',
          uid: randomUUID(),
          inputs: attachment.id,
        })
      })
      let last = dest
      for (const x of nodes.slice(nodes.indexOf(dest) + 1)) {
        if (x.depth <= dest.depth) break
        last = x
      }
      lines.splice(last.line + 1, 0, ...rows)
      rows.forEach((_, i) => added.push(last.line + 1 + i))
    }
    db.items.push(attachment)
    save()
    try {
      return { ...commit(lines), lines: added }
    } catch (e) {
      db.items.pop()
      save()
      throw e
    }
  }
  if (b.op === 'record') {
    const name = clean(b.name),
      body = String(b.body || '').trim(),
      type = b.type
    if (
      !['产物', '约束', '决策'].includes(type) ||
      !body ||
      body.length > 1000000
    )
      throw Error('请填写正文，最多 100 万字。')
    const run = engine.runs.get(b.id)
    if (b.id && !run?.steps.some((s) => s.node.meta.run === n.meta.run))
      throw Error('执行记录已变更。')
    const parent = group ? n : scope(nodes, n).at(-1)
    if (!b.global && !parent) throw Error('无上级分组，请选择项目范围。')
    const lines = identify(plan, [n, ...(!b.global ? [parent] : [])])
    const where = b.global ? null : parent.meta.uid
    const previous = db.items.find(
      (i) =>
        !i.attachment &&
        i.type === type &&
        i.scope === where &&
        i.name === name &&
        !i.archived,
    )
    if (
      previous &&
      (previous.id !== b.replace || previous.version !== b.version)
    )
      throw Error('已有同名记录，请确认替代旧版本。')
    const current = {
      type,
      name,
      body,
      scope: where,
      id: previous?.id || randomUUID(),
      version: (previous?.version || 0) + 1,
      source: n.meta.uid,
      run: run?.id,
      round: run?.snapshots?.length,
      time: Date.now(),
    }
    if (previous) {
      current.past = [
        ...(previous.past || []),
        { ...previous, past: undefined },
      ]
      db.items.splice(db.items.indexOf(previous), 1)
    }
    db.items.push(current)
    if(previous&&!current.scope&&type!=='产物')updateMemoryMeta(root,{memoryRevision:randomUUID()})
    commit(lines)
    return save()
  }
  if (b.op === 'archive') {
    const item = db.items.find(
      (i) => i.id === b.item && i.version === b.version,
    )
    if (!item) throw Error('记录已更新')
    if(!item.scope&&item.type!=='产物')updateMemoryMeta(root,{memoryRevision:randomUUID()})
    item.archived = true
    return save()
  }
  if (b.op === 'inputs' || b.op === 'preview') {
    const pick = (arr) =>
      arr.map((line) => {
        const x = nodes.find((x) => x.line === line)
        if (!x || x === n) throw Error('无效引用')
        return x
      })
    const refs = pick(b.refs),
      needs = pick(b.needs)
    if (needs.some((x) => x.kind !== 'task')) throw Error('前置项必须是任务。')
    const lines = identify(plan, [n, ...refs, ...needs])
    const ids = (list) => list.map((x) => x.meta.uid).join(',')
    for (const id of [...b.inputs, ...b.skip])
      if (!db.items.some((i) => i.id === id && !i.archived))
        throw Error('记录已失效')
    const fields = {
      bound: '1',
      unbound: null,
      refs: ids(refs),
      needs: ids(needs),
      inputs: b.inputs.join(','),
      skip: b.skip.join(','),
      area: b.area ? encodeURIComponent(clean(b.area)) : null,
    }
    if (b.op === 'preview') {
      Object.assign(n.meta, fields)
      return sources(nodes, n, db)
    }
    lines[n.line] = patchLine(lines[n.line], fields)
    return commit(lines)
  }
  if (b.op === 'template' && group) {
    const ids = new Map(branch.map((x, i) => [x.meta.uid, i])),
      anchors = new Map(branch.map((x, i) => [x.meta.run, i]))
    const rows = branch
      .filter((x) => x.kind !== 'summary')
      .map((x) => {
        const meta = {}
        for (const key of [
          'kind',
          'role',
          'agent',
          'model',
          'effort',
          'pipeline',
          'max_retries',
          'area',
          'description',
          'bound',
        ])
          if (x.meta[key]) meta[key] = x.meta[key]
        const links = [
          ...split(x.meta.needs).map((id) => ids.get(id)),
          ...split(x.meta.after).map((id) => anchors.get(id)),
        ]
        const refs = split(x.meta.refs).map((id) => ids.get(id))
        if ([...links, ...refs].includes(undefined) || x.meta.inputs)
          meta.unbound = '1'
        return {
          title: x.title,
          indent: x.indent - n.indent,
          index: branch.indexOf(x),
          links: links.filter(Number.isInteger),
          refs: refs.filter(Number.isInteger),
          meta,
        }
      })
    db.templates.push({ id: randomUUID(), name: clean(b.name), rows })
    return save()
  }
  if (b.op === 'reuse' && group) {
    const t = db.templates.find((x) => x.id === b.template)
    if (!t) throw Error('模板不存在')
    const ids = new Map(t.rows.map((r) => [r.index, randomUUID()]))
    const lines = plan.text.split(/\r?\n/)
    lines.splice(
      branch.at(-1).line + 1,
      0,
      ...t.rows.map((r) =>
        patchLine(' '.repeat(n.indent + 2 + r.indent) + '- ' + r.title, {
          ...r.meta,
          uid: ids.get(r.index),
          refs: r.refs.map((i) => ids.get(i)).join(','),
          needs: r.links.map((i) => ids.get(i)).join(','),
        }),
      ),
    )
    return commit(lines)
  }
  if (b.op === 'suggest') {
    if (!b.sort && sources(nodes, n, db).missing.length)
      throw Error('请先修复失效的输入引用。')
    const prompt = b.sort
      ? '为以下任务分类，严格每行输出编号、竖线和简短分组名，如 1|界面。每项一次。\n' +
        children.map((x, i) => i + 1 + ' ' + x.title).join('\n')
      : '将任务拆为 2 到 6 个执行步骤，每行仅输出一个标题。可在末尾加 |前置步骤编号，用逗号分隔。禁止操作文件。\n' +
        sources(nodes, n, db).prompt
    const owner = scope(nodes,n).find(x=>x.meta.goal) || n
    const usageId = owner.meta.usage_owner || owner.meta.uid || (/^[a-f0-9-]{36}$/.test(b.usageId) ? b.usageId : null)
    const usage = !b.sort && usageId ? {usageId,usageTitle:owner.title} : undefined
    return { text: await suggest(engine, prompt, undefined, undefined, undefined, ticket, usage) }
  }
  if (b.op === 'sort' && group) {
    const lines = plan.text.split(/\r?\n/),
      groups = new Map(),
      taken = new Set()
    if (
      n.meta.pipeline ||
      children.some(
        (x) =>
          x.meta.chat || ['running', 'needs_approval'].includes(x.meta.status),
      ) ||
      branch
        .slice(1)
        .some(
          (x) =>
            !children.includes(x) &&
            !(
              x.kind === 'summary' && children.some((c) => c.line === x.parent)
            ),
        )
    )
      throw Error('仅支持普通任务和已完成任务，请先结束运行。')
    for (const raw of b.text.trim().split('\n')) {
      const [num, title] = raw.split('|'),
        x = children[Number(num) - 1]
      if (!x || taken.has(x)) throw Error('请为每个编号指定一个分组。')
      taken.add(x)
      const name = clean(title)
      if (!groups.has(name)) groups.set(name, [])
      groups
        .get(name)
        .push(
          ...[x, ...branch.filter((y) => y.parent === x.line)].map(
            (y) => '  ' + lines[y.line],
          ),
        )
    }
    if (
      taken.size !== children.length ||
      !taken.size ||
      branch.at(-1).line - n.line !== branch.length - 1
    )
      throw Error('仅支持完整的普通任务列表。')
    lines.splice(
      n.line + 1,
      branch.length - 1,
      ...[...groups].flatMap(([name, rows]) => [
        ' '.repeat(n.indent + 2) + '- ' + name + ' <!-- kind:group -->',
        ...rows,
      ]),
    )
    return commit(lines)
  }
  if (b.op === 'append') {
    if (Array.isArray(b.steps)) {
      if (!b.steps.length || b.steps.length > 50 || n.kind !== 'task' || b.parentTitle !== n.title)
        throw Error('原任务或步骤已变化，请重新检查。')
      const ids = b.steps.map(() => randomUUID())
      const rows = b.steps.map((step,i) => {
        const token = step.assignment
        if (!/^@[\w-]+(?::[^\s<>]+)?$/.test(token) || !engine.agentNames().includes(token.slice(1).split(':')[0]))
          throw Error('请重新选择执行模型。')
        modelOf(token)
        const needs = step.hint.dependsOn.map(j => {
          if (!Number.isInteger(j) || j < 0 || j >= i) throw Error('前置步骤必须排在当前步骤之前。')
          return ids[j]
        })
        const body = clean([step.title,...step.hint.workItems].join('；'))
        return patchLine(' '.repeat(n.indent + 2) + '- ' + body, {
          kind:'task',uid:ids[i],needs:needs.join(','), agent:token,
          usage_owner:n.meta.usage_owner || n.meta.uid || (/^[a-f0-9-]{36}$/.test(b.usageId) ? b.usageId : null),
          readonly: b.readOnly || n.meta.readonly || step.permission==='readonly' ? '1' : null,
          restrict:n.meta.restrict || (step.permission==='workspace'?'workspace':null),
        })
      })
      const lines = plan.text.split(/\r?\n/)
      const at = branch.at(-1).line + 1
      lines.splice(at,0,...rows)
      return {...commit(lines),line:at,lines:rows.map((_,i)=>at+i)}
    }
    const lines = plan.text.split(/\r?\n/),
      titles = b.text.trim().split('\n').filter(Boolean)
    if (
      !titles.length ||
      titles.length > 50 ||
      !engine.agentNames().includes(b.agent)
    )
      throw Error('请检查任务数量和 Agent。')
    const parentAgent = /^@([\w-]+)(?::[^\s]+)?(?=\s|$)/.exec(n.title)
    let assignment =
      parentAgent?.[1] === b.agent ? parentAgent[0] : '@' + b.agent
    if (!parentAgent && b.assignment) {
      if (
        !/^@[\w-]+(?::[^\s<>]+)?$/.test(b.assignment) ||
        b.assignment.split(':')[0] !== assignment
      )
        throw Error('项目配置已失效。')
      modelOf(b.assignment)
      assignment = b.assignment
    }
    const ids = titles.map(() => randomUUID())
    const rows = titles.map((raw, i) => {
      const [title, links, extra] = raw.split('|')
      if (
        extra !== undefined ||
        (links !== undefined && !/^\s*\d+(?:\s*,\s*\d+)*\s*$/.test(links))
      )
        throw Error('请使用标题或标题 |1,2 的格式。')
      if (b.chain && links) throw Error('已填写前置编号，请关闭逐项依赖。')
      const after = b.chain && i ? String(i) : links
      const needs = split(after).map((num) => {
        if (!ids[Number(num) - 1] || Number(num) > i)
          throw Error('请引用之前的步骤编号。')
        return ids[Number(num) - 1]
      })
      const body = clean(title.replace(/^\s*(?:[-*]|\d+[.、])\s*/, ''))
      return patchLine(
        ' '.repeat(n.indent + 2) +
          '- ' +
          (b.inherit ? '' : assignment + ' ') +
          body,
        { kind: 'task', uid: ids[i], needs: needs.join(',') },
      )
    })
    const at = branch.at(-1).line + 1
    lines.splice(at, 0, ...rows)
    return { ...commit(lines), lines: rows.map((_, i) => at + i) }
  }
  throw Error('未知操作。')
}
