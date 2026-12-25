import { critical, normalizeCorrection, readIntent } from './intent.mjs'
import { randomUUID } from 'node:crypto'
import { describe,rankModels,plannedDemand,deliveryClass } from './routing.mjs'
import { permitted, resolveChoice } from './planning.mjs'

export function simpleEdit(b) {
  return (
    !b.refine &&
    !b.modeKind &&
    !b.files &&
    !b.origin &&
    !b.reference &&
    !b.locks?.length &&
    !readIntent(b.title)&&
    /^(?:请|帮我|请帮我)?(?:修改|修复|调整|更新)\s*[-\p{L}\p{N}_./]+\.(?:md|txt|css|html|[jt]sx?)\s*(?:中|里)?(?:的)?\s*(?:一处|一个)?\s*(?:标题|文案|注释|拼写|间距|字号|颜色)[。！]?$/iu.test(normalizeCorrection(b.title))
  )
}

// Legacy clients send the entire markdown draft with a fixed suffix.
export function redistribution(b) {
  if (b.op === 'route-goal') return b.steps
  const suffix = '\n调整要求：仅重新分配模型，逐字保留每一步和顺序。'
  const md = b.refine?.steps
  if (!b.smart || typeof md !== 'string' || !md.endsWith(suffix)) return
  const body = md.slice(0, -suffix.length).split('\n## 验收\n')[0]
  const steps = body.split('\n').flatMap((line) => {
    const m = line.match(/^\s*- \[ \] (?:(@\S+) )?(.+)$/)
    return m ? [{ title: m[2], assignment: m[1] }] : []
  })
  return steps.map((s, i) => (b.savedSteps?.[i]?.title === s.title ? { ...b.savedSteps[i], ...s } : s))
}

export function ranked(rows, settings, mode, info, read, prior = '') {
  const eligible=rows.filter(r=>permitted(r,settings,mode,info.level)&&(!read||r.read))
  const resources=eligible.map(row=>{
    const agent=row.token.split(':')[0].slice(1)
    const source=row.resource||{agent,protocol:row.protocol||agent,available:true,
      quota:row.remaining==null?undefined:{remaining:row.remaining,at:Date.now()}}
    return {...source,models:[row.model||'']}
  })
  const title=info.title||'任务'
  return rankModels({title,subject:info.subject,readOnly:read&&!info.review&&!info.planning,hint:{...info,title},suggested:info.suggested,delivery:info.delivery,demand:info.demand,review:info.review,planning:info.planning},resources,mode,prior)
    .map(pick=>{
      const row=eligible.find(r=>r.token===pick.token)
      return {row,habit:pick.habit,learnedStrength:pick.learnedStrength,score:pick.score,deliveryCost:pick.deliveryCost,reason:pick.reason,effort:pick.effort,history:row.history?.find(h=>h.domain===info.domain)}
    })
}

export function localRoute(steps, rows, settings, mode, read, path={}) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 30) throw Error('请提供 1 至 30 项任务')
  let prior = ''
  const units=[],resources=rows.map(r=>r.resource).filter(Boolean)
  return steps.map((s) => {
    const info = describe(s.title, s.hint)
    const delivery=!units.length&&!read&&deliveryClass(s.title,info.domain,info.level,steps.length,path.review,path.planning)
    const candidates = ranked(rows, settings, mode, {...info,delivery,title:s.title,suggested:s.hint?.token,demand:plannedDemand(units,resources)}, read, prior)
    const pinned = !s.dynamic && s.assignment
    const fixed = pinned && resolveChoice(rows, pinned)
    if (pinned && (!permitted(fixed, settings, mode, info.level, true) || (read && !fixed.read)))
      throw Error('固定模型不可用：' + s.assignment)
    const row = fixed || candidates[0]?.row
    if (!row) throw Error(settings.preferences?.excludedModels?.length?'无可用候选，请检查模型排除、当前账号和额度。':'没有满足额度和权限要求的模型')
    units.push({token:row.token,level:info.level})
    const backup = candidates.find((x) => x.row !== row && x.row.cost !== '高')?.row
    prior = row.token
    const history = row.history.find((x) => x.domain === info.domain && x.count >= 3)
    const lowFirst = !fixed && !read && mode === 'speed' && settings?.speedLowFirst === true &&
      info.level !== 'high' && !critical(s.title) && row.efforts?.includes('low')
    const effort=lowFirst?'low':candidates[0]?.learnedStrength?candidates[0].effort:''
    const token=pinned||(effort?row.token+(row.token.includes(':')?'~':':~')+effort:row.token)
    return {
      ...s.hint,
      ...info,
      title: s.title,
      token,
      habit:!fixed&&!!candidates[0]?.habit,
      recommendedEffort:candidates[0]?.effort,
      cost: row.cost,
      reason: fixed
        ? '保留手动固定模型'
        : candidates[0].reason,
      history,
      backup: !fixed ? backup?.token : undefined,
      backupReason: !fixed && backup ? '当前可用的低消耗候选' : undefined,
      upgrade: undefined,
      upgradeReason: undefined,
    }
  })
}

// Both APIs expose UUIDs. Numeric dependencies are accepted only at the boundary.
export function bindGraph(steps, existing = [], infer = false) {
  const ids = steps.map((s) => s.taskId ?? s.hint?.taskId ?? randomUUID())
  const used = new Set(existing.map((n) => n.meta.uid?.slice(0, 8)))
  for (const id of ids) {
    if (
      typeof id !== 'string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) ||
      used.has(id.slice(0, 8))
    )
      throw Error('无效或重复的任务 ID')
    used.add(id.slice(0, 8))
  }
  const group = (i) => (steps[i + 1]?.depth ?? 0) > (steps[i]?.depth ?? 0)
  let barrier = [],
    parallel = []
  const graph = steps.map((s, i) => {
    const h = s.hint || {}
    const deps = s.needs ?? h.needs ?? h.dependsOn
    if (deps !== undefined && !Array.isArray(deps)) throw Error('任务依赖格式错误')
    const edges = deps?.map((d) => (typeof d === 'string' ? ids.indexOf(d) : d))
    if (edges?.some((k) => !Number.isInteger(k) || k < 0 || k >= steps.length || k === i || group(k)))
      throw Error('前置任务缺失或无效，请检查依赖')
    let dependsOn = edges ? [...new Set(edges)] : undefined
    if (infer && !group(i)) {
      if (!edges && h.independent) {
        dependsOn = [...barrier]
        parallel.push(i)
      } else {
        dependsOn ??= [...(parallel.length ? parallel : barrier)]
        barrier = [i]
        parallel = []
      }
    }
    return { ...h, taskId: ids[i], dependsOn, needs: dependsOn?.map((k) => ids[k]) }
  })
  const visiting = new Set(),
    seen = new Set()
  function visit(i) {
    if (visiting.has(i)) throw Error('任务存在循环依赖')
    if (seen.has(i)) return
    visiting.add(i)
    graph[i].dependsOn?.forEach(visit)
    visiting.delete(i)
    seen.add(i)
  }
  graph.forEach((_, i) => visit(i))
  return graph
}

export function preview(hints, steps, review) {
  const leaves = hints.filter(
    (h, i) => !steps[i]?.skip && !((steps[i + 1]?.depth || 0) > (steps[i]?.depth || 0)),
  )
  const complete = leaves.length && leaves.every((h) => Number.isFinite(h.history?.expected))
  return {
    executionUnits: leaves.length,
    workItems: leaves.reduce((n, h) => n + (h.workItems?.length || h.items?.length || 0), 0),
    assignments: new Set(leaves.map((h) => h.token).filter(Boolean)).size,
    review: !!review?.token,
    estimatedUncached: complete ? leaves.reduce((n, h) => n + h.history.expected, 0) : null,
  }
}
