const note = /\s*<!--\s*(?:[\w-]+:[^\s<>]+\s*)+-->\s*$/
const heading = /^##(?:\s+|$)/

export function projectDraft(source, nodes) {
  const rows = []
  let inGroup = false
  for (const node of nodes) {
    if (node.depth === 0) {
      if (rows.length && (inGroup || node.kind === 'group'))
        rows.push({ value: '' })
      if (inGroup && node.kind !== 'group') rows.push({ value: '---' })
      inGroup = node.kind === 'group'
    }
    const depth = Math.max(0, node.depth - Number(inGroup))
    const label =
      node.depth === 0 && node.kind === 'group'
        ? '## ' + node.title
        : node.kind === 'constraint'
          ? '> ' + node.title.replace(/^约束[：:]\s*/, '')
          : /^(?:##(?:\s|$)|>|---$|[-*+]\s)/.test(node.title)
            ? '- ' + node.title
            : node.title
    rows.push({ value: '  '.repeat(depth) + label, node })
  }
  const value = rows.map((row) => row.value).join('\n')
  const original = new Map(
    rows.filter((row) => row.node).map((row) => [row.node, row.value]),
  )
  return {
    source,
    nodes,
    rows,
    value,
    initialValue: value,
    original,
    known: new Map(original),
  }
}

// Use the input range so duplicate titles keep their identity across ordinary edits.
// If text was cut and pasted, recover its identity by the last known line text.
export function trackDraft(draft, value, selection) {
  const previous = draft.value
  let from = 0
  let oldTo = previous.length
  let newTo = value.length
  if (
    selection &&
    value.startsWith(previous.slice(0, selection.start)) &&
    value.length >= selection.start + previous.length - selection.end &&
    value.endsWith(previous.slice(selection.end))
  ) {
    from = selection.start
    oldTo = selection.end
    newTo = value.length - (previous.length - oldTo)
  } else {
    while (from < oldTo && from < newTo && previous[from] === value[from])
      from++
    while (
      from < oldTo &&
      from < newTo &&
      previous[oldTo - 1] === value[newTo - 1]
    ) {
      oldTo--
      newTo--
    }
  }
  const rows = value.split('\n').map((line) => ({ value: line }))
  const positions = [0]
  for (const row of rows)
    positions.push(positions.at(-1) + row.value.length + 1)
  const used = new Set()
  const at = (position) => {
    let left = 0,
      right = rows.length
    while (left + 1 < right) {
      const mid = (left + right) >>> 1
      if (positions[mid] <= position) left = mid
      else right = mid
    }
    return rows[left]
  }
  function assign(row, node) {
    if (!row.node && row.value.trim() && !used.has(node)) {
      row.node = node
      used.add(node)
    }
  }
  let start = 0
  const touched = []
  for (const { value: line, node } of draft.rows) {
    const end = start + line.length
    if (node) {
      if (end <= from) assign(at(start), node)
      else if (start >= oldTo) assign(at(start + newTo - oldTo), node)
      else touched.push({ node, start, end })
    }
    start = end + 1
  }
  for (const { node, start, end } of touched) {
    if (
      start < from ||
      (start === from && end === oldTo && touched.length === 1)
    )
      assign(at(start), node)
    else if (end > oldTo) assign(at(newTo), node)
  }
  const candidates = new Map()
  for (const [node, line] of draft.known) {
    if (used.has(node)) continue
    const list = candidates.get(line) || []
    list.push(node)
    candidates.set(line, list)
  }
  const unassigned = new Map()
  for (const row of rows) {
    if (row.node || !candidates.has(row.value)) continue
    const matches = unassigned.get(row.value) || []
    matches.push(row)
    unassigned.set(row.value, matches)
  }
  for (const [label, matches] of unassigned) {
    const sources = candidates.get(label)
    if (sources.length !== matches.length) continue
    matches.forEach((row, index) => assign(row, sources[index]))
  }
  return rows
}

export function serializeDraft(draft, locked = () => false) {
  if (draft.value === draft.initialValue) return draft.source
  const source = draft.source.split(/\r?\n/)
  const eol = draft.source.includes('\r\n') ? '\r\n' : '\n'
  const kept = new Set(
    draft.rows.filter((row) => row.value.trim()).map((row) => row.node),
  )
  const gaps = new Map(),
    pending = []
  let cursor = 0
  for (const node of draft.nodes) {
    pending.push(...source.slice(cursor, node.line))
    if (kept.has(node)) gaps.set(node, pending.splice(0))
    if (!kept.has(node) && (locked(node) || node.meta.chat || node.meta.run))
      throw Error('「' + node.title + '」有关联记录，请保留这行。')
    cursor = node.line + 1
  }
  const before = draft.nodes.length
    ? source.slice(0, draft.nodes[0].line)
    : source.slice(0, source.at(-1) === '' ? -1 : source.length)
  for (const parts of gaps.values()) {
    parts.splice(0, before.length)
    break
  }
  if (!gaps.size && draft.nodes.length) pending.splice(0, before.length)
  const result = [...before]
  const parents = []
  let group = false
  let blank = false
  for (const { value, node } of draft.rows) {
    const body = value.trim()
    if (!body) {
      blank = true
      continue
    }
    if (body === '---') {
      parents.length = 0
      group = false
      continue
    }
    const indent = value.length - value.trimStart().length
    const startsGroup = !indent && heading.test(body)
    const marker = heading.exec(body)?.[0] || (body.startsWith('>') ? '>' : '')
    const title = marker
      ? body.slice(marker.length).trim()
      : body.replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, '')
    if (!title) continue
    if (startsGroup) {
      group = true
      parents.length = 0
    }
    const depth = startsGroup
      ? 0
      : Math.min(parents.length, Number(group) + Math.floor(indent / 2))
    const kind =
      marker === '>'
        ? 'constraint'
        : marker
          ? 'group'
          : node?.kind === 'summary'
            ? 'summary'
            : node?.kind === 'group' && node.depth > 0
              ? 'group'
              : 'task'
    if (node && locked(node) && value !== draft.original.get(node))
      throw Error('「' + node.title + '」已锁定。')
    if (node && (node.meta.chat || node.meta.run) && kind !== node.kind)
      throw Error('「' + node.title + '」有关联记录，请保留原节点类型。')
    const gap = gaps.get(node)
    if (gap?.length) result.push(...gap)
    else if (blank && result.length && result.at(-1)?.trim()) result.push('')
    blank = false
    const parent = parents[depth - 1]
    const originalParent = depth === 0 ? null : parent?.node?.line
    const sameParent =
      node && node.parent === originalParent && depth === node.depth
    const spacing =
      sameParent && (!parent || node.indent > parent.indent)
        ? node.indent
        : parent
          ? parent.indent + 2
          : 0
    const label =
      kind === 'constraint' && /^约束[：:]/.test(node?.title || '')
        ? (node.title.match(/^约束[：:]\s*/)?.[0] || '') + title
        : title
    if (note.test(label)) throw Error('请移除节点末尾的内部标记。')
    if (
      sameParent &&
      spacing === node.indent &&
      kind === node.kind &&
      label === node.title
    )
      result.push(source[node.line])
    else {
      const tags = { ...node?.meta }
      if (kind !== 'summary') tags.kind = kind
      result.push(
        ' '.repeat(spacing) +
          '- ' +
          label +
          (Object.keys(tags).length
            ? ' <!-- ' +
              Object.entries(tags)
                .map(([key, val]) => key + ':' + val)
                .join(' ') +
              ' -->'
            : ''),
      )
    }
    parents.length = depth
    parents.push({ indent: spacing, node })
  }
  result.push(...pending, ...source.slice(cursor))
  return result.join(eol)
}
