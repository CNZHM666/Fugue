export function createTaskId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return 't-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

function cleanStringList(list) {
  if (!Array.isArray(list)) return []
  return list.map((x) => String(x || '').trim()).filter(Boolean)
}

export function normalizeUnit(step, fallbackIndex = 0) {
  const rawHint = step?.hint && typeof step.hint === 'object' ? { ...step.hint } : {}
  const taskId = String(rawHint.taskId || step?.taskId || createTaskId()).trim()
  const workItems = cleanStringList(rawHint.workItems?.length ? rawHint.workItems : rawHint.items)
  const items = cleanStringList(rawHint.items?.length ? rawHint.items : workItems)
  const hint = {
    ...rawHint,
    taskId,
    title: String(step?.title ?? rawHint.title ?? '').trim(),
    needs: Array.isArray(rawHint.needs) ? [...new Set(rawHint.needs.map(String).filter(Boolean))] : null,
    items,
    workItems,
  }
  return {
    title: String(step?.title ?? rawHint.title ?? '').trim(),
    depth: 0,
    assignment: String(step?.assignment || '').trim(),
    skip: !!step?.skip,
    dynamic: step?.dynamic,
    ...(['readonly','workspace'].includes(step?.permission) ? {permission:step.permission} : {}),
    hint,
    _legacyIdx: fallbackIndex,
  }
}

export function normalizeDraftSteps(rawSteps = []) {
  const units = (Array.isArray(rawSteps) ? rawSteps : []).map((s, idx) => normalizeUnit(s, idx))
  const idByIndex = units.map((u) => u.hint.taskId)
  const validIds = new Set(idByIndex)
  for (const u of units) {
    if (u.hint.needs === null) {
      const legacy = Array.isArray(u.hint.dependsOn) ? u.hint.dependsOn : []
      u.hint.needs = [
        ...new Set(
          legacy
            .map((idx) => (Number.isInteger(idx) ? idByIndex[idx] : null))
            .filter((id) => id && id !== u.hint.taskId && validIds.has(id)),
        ),
      ]
    } else {
      u.hint.needs = u.hint.needs.filter((id) => id !== u.hint.taskId && validIds.has(id))
    }
    delete u._legacyIdx
  }
  return units
}

export function unitId(step) {
  return step?.hint?.taskId || ''
}

export function unitWorkItems(step) {
  const w = cleanStringList(step?.hint?.workItems)
  if (w.length) return w
  return cleanStringList(step?.hint?.items)
}

export function setUnitWorkItems(step, list) {
  const clean = cleanStringList(list)
  if (!step.hint) step.hint = { taskId: createTaskId(), needs: [], items: [], workItems: [] }
  step.hint.workItems = clean
  step.hint.items = clean.slice()
}

export function findDependents(steps, targetId) {
  if (!targetId) return []
  return steps.filter((s) => !s.skip && unitId(s) !== targetId && (s.hint?.needs || []).includes(targetId))
}

function separateAreas(steps){
  const areas=[]
  for(const step of steps){
    const area=typeof step.hint?.area==='string'?step.hint.area.trim().toLowerCase().replace(/\/$/,''):''
    if(!area||!area.split('/').every(p=>/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(p))||
       areas.some(other=>other===area||area.startsWith(other+'/')||other.startsWith(area+'/')))continue
    areas.push(area)
  }
  return areas.length
}

export function validateGraph(steps, { parallel = true } = {}) {
  const active = steps.filter((s) => !s.skip)
  const byId = new Map(active.map((s) => [unitId(s), s]))
  const indexById = new Map(active.map((s, i) => [unitId(s), i]))
  const missingDeps = []
  const adj = new Map()
  const indeg = new Map()
  for (const s of active) {
    const id = unitId(s)
    adj.set(id, [])
    indeg.set(id, 0)
  }
  for (const s of active) {
    const id = unitId(s)
    const needs = Array.isArray(s.hint?.needs) ? s.hint.needs : []
    for (const needId of needs) {
      if (needId === id || !byId.has(needId)) {
        missingDeps.push({ taskId: id, title: s.title, missingId: needId })
      } else {
        adj.get(needId).push(id)
        indeg.set(id, (indeg.get(id) || 0) + 1)
      }
    }
  }
  const waves = []
  const remaining = new Map(indeg)
  const visited = new Set()
  while (visited.size < active.length) {
    const wave = active
      .map((s) => unitId(s))
      .filter((id) => !visited.has(id) && (remaining.get(id) || 0) === 0)
    if (!wave.length) break
    waves.push(wave)
    for (const id of wave) {
      visited.add(id)
      for (const nextId of adj.get(id) || []) {
        remaining.set(nextId, (remaining.get(nextId) || 1) - 1)
      }
    }
  }
  const cycles = active
    .filter((s) => !visited.has(unitId(s)))
    .map((s) => ({ taskId: unitId(s), index: indexById.get(unitId(s)), title: s.title }))

  const warnings = []
  const canParallel = parallel
  if (canParallel && !cycles.length) {
    for (const wave of waves) {
      if (wave.length < 2) continue
      const missingArea = wave.filter((id) => !byId.get(id)?.hint?.area)
      if (missingArea.length) {
        warnings.push({
          type: 'missing-area',
          taskIds: wave,
          message: '部分并行单元未标注修改范围，执行时将自动按顺序保护',
        })
      } else {
        const areas = wave.map((id) => ({ id, area: String(byId.get(id).hint.area).trim().toLowerCase() }))
        for (let i = 0; i < areas.length; i++) {
          for (let j = i + 1; j < areas.length; j++) {
            const a = areas[i].area, b = areas[j].area
            if (a && b && (a === b || a.startsWith(b + '/') || b.startsWith(a + '/'))) {
              warnings.push({
                type: 'area-overlap',
                taskIds: [areas[i].id, areas[j].id],
                message: `并行单元修改范围重叠（${byId.get(areas[i].id).hint.area}），执行时会自动串行保护`,
              })
            }
          }
        }
      }
    }
  }

  const maxParallel = !canParallel
    ? 1
    : Math.max(1, ...waves.map(w=>separateAreas(w.map(id=>byId.get(id)))))

  return {
    ok: !missingDeps.length && !cycles.length,
    missingDeps,
    cycles,
    warnings,
    waves,
    maxParallel,
  }
}

export function parallelPeers(steps, targetId, { parallel = true, folder = false } = {}) {
  if (!parallel) return []
  const { waves, ok } = validateGraph(steps, { parallel, folder })
  if (!ok) return []
  const wave = waves.find((w) => w.includes(targetId))
  if (!wave || wave.length < 2) return []
  const byId=new Map(steps.map(s=>[unitId(s),s]))
  return wave.filter(id=>id!==targetId&&separateAreas([byId.get(id),byId.get(targetId)])===2)
}

export function computePreview(steps, { parallel = true, folder = false, reviewer = '', reviewAuto = false, defaultAssignment = '' } = {}) {
  const active = steps.filter((s) => !s.skip)
  const graph = validateGraph(steps, { parallel, folder })
  const workItemCount = active.reduce((sum, s) => {
    const items = unitWorkItems(s)
    return sum + Math.max(1, items.length)
  }, 0)
  const models = new Set()
  for (const s of active) {
    const tok = s.assignment || s.hint?.token || defaultAssignment
    if (tok) models.add(String(tok).split('~')[0])
  }
  if (reviewer) models.add(String(reviewer).split('~')[0])
  const allHaveExpected =
    active.length > 0 &&
    active.every((s) => Number.isFinite(s.hint?.history?.expected) && s.hint.history.expected > 0)
  const estimatedUncached = allHaveExpected
    ? Math.round(active.reduce((sum, s) => sum + s.hint.history.expected, 0))
    : null
  return {
    executionUnits: active.length,
    workItems: workItemCount,
    modelCount: models.size,
    maxParallel: graph.maxParallel,
    hasReview: !!(reviewer || reviewAuto),
    estimatedUncached,
    graph,
  }
}

export function addUnit(steps, afterId = null, seed = {}) {
  const next = steps.map((s) => structuredClone(s))
  const id = createTaskId()
  const workItems = cleanStringList(seed.workItems || seed.items)
  const created = {
    title: String(seed.title || '').trim(),
    depth: 0,
    assignment: String(seed.assignment || '').trim(),
    skip: false,
    hint: {
      taskId: id,
      title: String(seed.title || '').trim(),
      needs: Array.isArray(seed.needs) ? [...seed.needs] : [],
      items: workItems.slice(),
      workItems,
      area: seed.area || '',
      role: seed.role || '',
      level: seed.level || '',
      domain: seed.domain || '',
    },
  }
  const idx = afterId ? next.findIndex((s) => unitId(s) === afterId) : -1
  if (idx >= 0) next.splice(idx + 1, 0, created)
  else next.push(created)
  return { steps: next, taskId: id }
}

export function removeUnit(steps, targetId, mode = 'bridge') {
  const idx = steps.findIndex((s) => unitId(s) === targetId)
  if (idx < 0) return { steps: steps.map((s) => structuredClone(s)), affected: [] }
  const target = steps[idx]
  const inherited = Array.isArray(target.hint?.needs) ? target.hint.needs.filter((id) => id !== targetId) : []
  const affected = []
  const next = []
  for (const s of steps) {
    if (unitId(s) === targetId) continue
    const copy = structuredClone(s)
    const needs = Array.isArray(copy.hint?.needs) ? copy.hint.needs : []
    if (needs.includes(targetId)) {
      affected.push({ taskId: unitId(copy), title: copy.title })
      const filtered = needs.filter((id) => id !== targetId)
      copy.hint.needs = mode === 'bridge'
        ? [...new Set([...filtered, ...inherited])].filter((id) => id !== unitId(copy))
        : filtered
    }
    next.push(copy)
  }
  return { steps: next, affected }
}

export function reorderUnits(steps, fromId, toId) {
  const fromIdx = steps.findIndex((s) => unitId(s) === fromId)
  const toIdx = steps.findIndex((s) => unitId(s) === toId)
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return steps
  const next = steps.map((s) => structuredClone(s))
  const [moved] = next.splice(fromIdx, 1)
  next.splice(toIdx, 0, moved)
  return next
}

export function setDependencies(steps, targetId, nextNeeds) {
  const next = steps.map((s) => structuredClone(s))
  const target = next.find((s) => unitId(s) === targetId)
  if (!target) return { ok: false, error: '未找到目标执行单元', steps }
  const validIds = new Set(next.filter((s) => !s.skip).map((s) => unitId(s)))
  target.hint.needs = [...new Set((nextNeeds || []).map(String))].filter((id) => id !== targetId && validIds.has(id))
  const check = validateGraph(next)
  if (!check.ok) {
    return { ok: false, error: '该依赖设置会导致循环依赖，请检查顺序。', steps, check }
  }
  return { ok: true, steps: next, check }
}

export function mergeUnits(steps, idA, idB) {
  const idxA = steps.findIndex((s) => unitId(s) === idA)
  const idxB = steps.findIndex((s) => unitId(s) === idB)
  if (idxA < 0 || idxB < 0 || idxA === idxB) return { ok: false, steps }
  const next = steps.map((s) => structuredClone(s))
  const a = next[idxA]
  const b = next[idxB]
  if(a.permission!==b.permission || a.assignment && b.assignment && a.assignment!==b.assignment)
    return {ok:false,error:'请先统一分工的模型和权限',steps}
  const itemsA = unitWorkItems(a)
  const itemsB = unitWorkItems(b)
  const mergedWork = [
    ...(itemsA.length ? itemsA : a.title ? [a.title] : []),
    ...(itemsB.length ? itemsB : b.title ? [b.title] : []),
  ]
  setUnitWorkItems(a, mergedWork)
  const mergedNeeds = [
    ...new Set([...(a.hint?.needs || []), ...(b.hint?.needs || [])]),
  ].filter((id) => id !== idA && id !== idB)
  a.hint.needs = mergedNeeds
  if (b.hint?.requiresImages !== false) delete a.hint.requiresImages
  const locs = [...(a.hint?.locations || []), ...(b.hint?.locations || [])]
  if (locs.length) {
    const seen = new Set()
    a.hint.locations = locs.filter((l) => {
      const key = typeof l === 'string' ? l : l?.path || JSON.stringify(l)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }
  if (!a.hint.area && b.hint?.area) a.hint.area = b.hint.area
  if (!a.assignment && b.assignment) a.assignment = b.assignment
  for (const s of next) {
    if (unitId(s) === idA || unitId(s) === idB) continue
    if (Array.isArray(s.hint?.needs) && s.hint.needs.includes(idB)) {
      s.hint.needs = [...new Set(s.hint.needs.map((id) => (id === idB ? idA : id)))].filter((id) => id !== unitId(s))
    }
  }
  next.splice(idxB, 1)
  const check = validateGraph(next)
  if (!check.ok) return { ok: false, error: '合并这两个单元会形成循环依赖', steps }
  return { ok: true, steps: next }
}

export function splitUnit(steps, targetId, splitAt) {
  const idx = steps.findIndex((s) => unitId(s) === targetId)
  if (idx < 0) return { ok: false, steps }
  const next = steps.map((s) => structuredClone(s))
  const orig = next[idx]
  const items = unitWorkItems(orig)
  if (items.length < 2) return { ok: false, error: '至少需要 2 个工作要点才能拆分执行单元', steps }
  const pivot = Number.isInteger(splitAt) && splitAt > 0 && splitAt < items.length
    ? splitAt
    : Math.ceil(items.length / 2)
  const firstItems = items.slice(0, pivot)
  const secondItems = items.slice(pivot)
  setUnitWorkItems(orig, firstItems)
  const newId = createTaskId()
  const secondTitle = secondItems[0].slice(0, 48)
  const second = {
    title: secondTitle,
    depth: 0,
    assignment: orig.assignment,
    permission: orig.permission,
    skip: false,
    hint: {
      ...structuredClone(orig.hint),
      taskId: newId,
      title: secondTitle,
      needs: [targetId],
      items: secondItems.slice(),
      workItems: secondItems.slice(),
    },
  }
  for (const s of next) {
    if (unitId(s) === targetId) continue
    if (Array.isArray(s.hint?.needs) && s.hint.needs.includes(targetId)) {
      s.hint.needs = s.hint.needs.map((id) => (id === targetId ? newId : id))
    }
  }
  next.splice(idx + 1, 0, second)
  return { ok: true, steps: next, newId }
}

export function applyLocalRouteHints(steps, returnedHints = []) {
  return steps.map((s, i) => {
    const incoming = returnedHints?.[i]
    if (!incoming) return s
    const prevHint = s.hint || {}
    const keepWork = unitWorkItems(s)
    const nextHint = {
      ...incoming,
      taskId: prevHint.taskId || incoming.taskId || createTaskId(),
      title: s.title,
      needs: Array.isArray(prevHint.needs) ? [...prevHint.needs] : (Array.isArray(incoming.needs) ? [...incoming.needs] : []),
      items: keepWork.length ? keepWork.slice() : cleanStringList(incoming.items),
      workItems: keepWork.length ? keepWork.slice() : cleanStringList(incoming.workItems || incoming.items),
      area: prevHint.area || incoming.area || '',
      locations: prevHint.locations?.length ? prevHint.locations : incoming.locations,
    }
    return {
      ...s,
      hint: nextHint,
    }
  })
}

export function applyPartialRewrite(steps, selectedIds, resultSteps = [], resultHints = []) {
  const selSet = new Set(selectedIds)
  const firstIdx = steps.findIndex((s) => selSet.has(unitId(s)))
  if (firstIdx < 0) return normalizeDraftSteps(steps)
  const oldSlice = steps.filter((s) => selSet.has(unitId(s)))
  const externalIncoming = [
    ...new Set(
      oldSlice.flatMap((s) => (s.hint?.needs || []).filter((id) => !selSet.has(id))),
    ),
  ]
  const replaced = resultSteps.map((title, i) => {
    const rawHint = resultHints?.[i] || {}
    const match =
      (rawHint.taskId && oldSlice.find((o) => unitId(o) === rawHint.taskId)) ||
      (oldSlice[i]?.title === title ? oldSlice[i] : oldSlice.find((o) => o.title === title))
    const id = match ? unitId(match) : (rawHint.taskId || createTaskId())
    const workItems = cleanStringList(rawHint.workItems?.length ? rawHint.workItems : rawHint.items)
    return {
      title: String(title || '').trim(),
      depth: 0,
      permission: match?.permission,
      assignment: match?.assignment || '',
      skip: false,
      hint: {
        ...rawHint,
        taskId: id,
        title: String(title || '').trim(),
        needs: i === 0 ? [...externalIncoming] : [],
        items: workItems.slice(),
        workItems,
      },
    }
  })
  for(const prior of oldSlice){
    if((prior.permission || prior.assignment) && !replaced.some(s=>unitId(s)===unitId(prior)))
      throw Error('调整会丢失指定模型或权限，请单独修改该项。')
  }
  // Wire internal needs within replacement slice using returned needs or sequential fallback
  const sliceIds = new Set(replaced.map((u) => unitId(u)))
  for (let i = 0; i < replaced.length; i++) {
    const rawNeeds = Array.isArray(resultHints?.[i]?.needs) ? resultHints[i].needs : null
    if (rawNeeds) {
      const kept = rawNeeds.filter((id) => sliceIds.has(id) && id !== unitId(replaced[i]))
      replaced[i].hint.needs = [...new Set([...(i === 0 ? externalIncoming : []), ...kept])]
    } else if (i > 0) {
      replaced[i].hint.needs = [unitId(replaced[i - 1])]
    }
  }
  const next = steps.map((s) => structuredClone(s))
  next.splice(firstIdx, oldSlice.length, ...replaced)
  const newTailId = replaced.length ? unitId(replaced[replaced.length - 1]) : null
  const survivingIds = new Set(next.map((s) => unitId(s)))
  for (const s of next) {
    if (sliceIds.has(unitId(s))) continue
    if (Array.isArray(s.hint?.needs)) {
      const mapped = []
      for (const id of s.hint.needs) {
        if (survivingIds.has(id)) mapped.push(id)
        else if (selSet.has(id) && newTailId) mapped.push(newTailId)
      }
      s.hint.needs = [...new Set(mapped)].filter((id) => id !== unitId(s))
    }
  }
  return normalizeDraftSteps(next)
}

export function buildRoutePayloadSteps(steps) {
  return steps.map((s) => {
    const work = unitWorkItems(s)
    return {
      title: s.title,
      depth: 0,
      assignment: s.assignment || '',
      dynamic: !s.assignment,
      hint: {
        ...(s.hint || {}),
        taskId: unitId(s) || createTaskId(),
        title: s.title,
        needs: Array.isArray(s.hint?.needs) ? [...s.hint.needs] : [],
        items: work.slice(),
        workItems: work.slice(),
        area: s.hint?.area || '',
      },
    }
  })
}

export function runnableSteps(steps) {
  let result=steps
  for(const step of steps){
    if(!step.skip && !step.title.trim())result=removeUnit(result,unitId(step)).steps
  }
  return result
}

export function buildSubmitSteps(steps, resolveToken) {
  const active = steps.filter((s) => !s.skip)
  const activeIdToIdx = new Map(active.map((s, i) => [unitId(s), i]))
  return active.map((s, i) => {
    const work = unitWorkItems(s)
    const { token, dynamic, reason, level, domain } = resolveToken(s, i)
    const cleanNeeds = (s.hint?.needs || []).filter((id) => activeIdToIdx.has(id) && id !== unitId(s))
    const legacyDeps = cleanNeeds.map((id) => activeIdToIdx.get(id))
    return {
      title: s.title,
      depth: 0,
      assignment: token,
      ...(s.permission ? {permission:s.permission} : {}),
      dynamic: !!dynamic,
      hint: {
        ...(s.hint || {}),
        taskId: unitId(s) || createTaskId(),
        title: s.title,
        ...(dynamic && !s.hint?.token ? {token,reason,...(level&&{level}),...(domain&&{domain})} : {}),
        needs: cleanNeeds,
        dependsOn: legacyDeps,
        items: work.slice(),
        workItems: work.slice(),
      },
    }
  })
}

// Only the legacy text format uses delimiters. A structured item may contain e.g. a shell command.
export function normalizeAcceptance(value, limit = 500) {
  const items = Array.isArray(value) ? value :
    typeof value === 'string' ? value.split(/[；;]/).map(s => s.trim()).filter(Boolean) : []
  if (!items.length || items.length > 20)
    throw Error('请填写 1 到 20 条验收标准，当前 ' + items.length + ' 条。')
  return items.map((item, i) => {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > limit || /[\r\n]|<!--|^\s*@/.test(item))
      throw Error('验收标准第 ' + (i+1) + ' 条应为 1 至 ' + limit + ' 字单行文本，不含执行配置。')
    return item.trim()
  })
}

export function draftTitle(text, limit = 48) {
  const line = text.replace(/^@[\w-]+(?::\S+)?\s+/, '').replace(/\s+/g, ' ').trim()
  return Array.from(line).slice(0, limit).join('')
}
