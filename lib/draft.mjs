import { randomUUID } from 'node:crypto'
import { describe,rankModels } from './routing.mjs'
import { permitted, resolveChoice } from './planning.mjs'

export function redistribution(b) {
  if (b.op === 'route-goal') return b.steps
}

export function ranked(rows, settings, info, read) {
  const eligible=rows.filter(r=>permitted(r,settings)&&(!read||r.read))
  const resources=eligible.map(row=>{
    const agent=row.token.split(':')[0].slice(1)
    const source=row.resource||{agent,protocol:row.protocol||agent,available:true,
      quota:row.remaining==null?undefined:{remaining:row.remaining,at:Date.now()}}
    return {...source,models:[row.model||'']}
  })
  const title=info.title||'任务'
  return rankModels({title,subject:info.subject,readOnly:read&&!info.review&&!info.planning,hint:{...info,title},suggested:info.suggested,delivery:info.delivery,demand:info.demand,review:info.review,planning:info.planning},resources)
    .map(pick=>{
      const row=eligible.find(r=>r.token===pick.token)
      return {row,reason:pick.reason,effort:pick.effort,history:row.history?.find(h=>h.domain===info.domain)}
    })
}

import {imageReason} from './vision.mjs'
export function localRoute(steps, defaults, settings, read, path={}) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 30) throw Error('请提供 1 至 30 项任务')
  const lead=path.lead||settings.planner
  return steps.map((s) => {
    const images=path.vision&&s.hint?.requiresImages!==false
    const rows=images?defaults:path.textRows||defaults
    const info = describe(s.title, s.hint)
    const candidates=ranked(rows,settings,{...info,title:s.title,suggested:s.hint?.token||lead},read)
    const pinned = !s.dynamic && s.assignment
    const fixed = pinned && (resolveChoice(rows, pinned)||resolveChoice(path.fixedRows||[],pinned))
    if(images&&fixed){
      const reason=imageReason(fixed.resource||fixed,fixed.model)
      if(reason)throw Error(reason)
    }
    if (pinned && (!permitted(fixed, settings, true) || (read && !fixed.read)))
      throw Error('固定模型不可用：' + s.assignment)
    const row = fixed || candidates[0]?.row
    if (!row) throw Error(settings.preferences?.excludedModels?.length?'无可用候选，请检查模型排除、当前账号和额度。':'没有满足额度和权限要求的模型')
    const requested=pinned||s.hint?.token||lead
    const token=requested?.split('~')[0]===row.token?requested:row.token
    const history=row.history?.find(x=>x.domain===info.domain)
    return {...s.hint,...info,title:s.title,token,cost:row.cost,history,
      reason:fixed?'保留手动固定模型':token===lead?'主 Agent 自己完成':candidates[0].reason}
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
