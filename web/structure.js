// Plan edits are performed on complete branches, retaining stable links.
const annotation = /\s*<!--\s*(?:[\w-]+:[^\s<>]+\s*)+-->\s*$/
export function patch(raw, values = {}, body) {
  const tags = Object.fromEntries(
    (
      raw.match(annotation)?.[0].trim().slice(4, -3).trim().split(/\s+/) || []
    ).map((v) => [v.split(':')[0], v.slice(v.indexOf(':') + 1)]),
  )
  Object.assign(tags, values)
  const suffix = Object.entries(tags)
    .filter(([, v]) => v)
    .map(([k, v]) => k + ':' + v)
    .join(' ')
  const prefix =
    body === undefined
      ? raw.replace(annotation, '')
      : raw.match(/^ *[-*+] /)[0] + body
  return prefix + (suffix ? ' <!-- ' + suffix + ' -->' : '')
}
export function span(nodes, n) {
  const i = nodes.indexOf(n)
  let last = n
  for (let j = i + 1; j < nodes.length && nodes[j].indent > n.indent; j++)
    last = nodes[j]
  return last.line + 1
}
export function roots(nodes, selection) {
  const picked = new Set(selection)
  let end = -1
  return nodes.filter((n) => {
    if (!picked.has(n.line) || n.line < end) return false
    end = span(nodes, n)
    return true
  })
}
export function relocate(
  items,
  nodes,
  chosen,
  at,
  indent,
  locked,
  group = false,
) {
  const selected = roots(nodes, chosen)
  if (!selected.length || indent < 0) throw Error('无效的位置。')
  const blocks = selected.map((n) => {
    const end = span(nodes, n)
    if (at > n.line && at < end) throw Error('不能移入自身的子任务。')
    if (nodes.some((x) => x.line >= n.line && x.line < end && locked(x)))
      throw Error('分支中有受保护的任务。')
    const rows = items.slice(n.line, end)
    if (rows.some((value) => value.trim() && !/^ *[-*+] /.test(value)))
      throw Error('分支含有其他正文，请在整篇编辑中整理。')
    return { n, rows }
  })
  const rows = [],
    positions = []
  let dest = at
  for (const { n, rows: block } of blocks) {
    if (n.line < at) dest -= block.length
    positions.push(rows.length)
    rows.push(
      ...block.map((s) =>
        s.trim() ? ' '.repeat(indent + (group ? 2 : 0)) + s.slice(n.indent) : s,
      ),
    )
  }
  for (const { n, rows } of blocks.reverse()) items.splice(n.line, rows.length)
  if (group) rows.unshift(' '.repeat(indent) + '- 新分组 <!-- kind:group -->')
  items.splice(dest, 0, ...rows)
  return {
    items,
    dest,
    positions: positions.map((i) => i + dest + (group ? 1 : 0)),
  }
}
export function pasteRows(source, indent) {
  const values = source
    .trimEnd()
    .split('\n')
    .filter((s) => s.trim())
    .map((s) => /^(\s*)(?:[-*+]|\d+[.)、])\s+(.+)$/.exec(s))
  if (!values.length || values.some((x) => !x || x[2].includes('<!--'))) return
  const levels = []
  return values.map((m, i) => {
    const level = m[1].replaceAll('\t', '  ').length
    while (levels.length && levels.at(-1) >= level) levels.pop()
    levels.push(level)
    const title = m[2].trim()
    const parent = values[i + 1]?.[1].replaceAll('\t', '  ').length > level
    const kind = /^约束[：:]/.test(title)
      ? 'constraint'
      : parent && !title.startsWith('@')
        ? 'group'
        : 'task'
    return (
      ' '.repeat(indent + (levels.length - 1) * 2) +
      '- ' +
      title +
      ' <!-- kind:' +
      kind +
      ' uid:' +
      crypto.randomUUID() +
      ' -->'
    )
  })
}
export function description(meta) {
  try {
    return decodeURIComponent(meta.description || '')
  } catch {
    return ''
  }
}
