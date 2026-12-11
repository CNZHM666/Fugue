import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export const revision = (text) =>
  createHash('sha256').update(text).digest('hex')
export function parse(text) {
  const nodes = [],
    stack = []
  let fence = null
  for (const [line, raw] of text.split(/\r?\n/).entries()) {
    const marker = raw.trimStart().match(/^(`{3,}|~{3,})/)
    if (marker) {
      if (!fence) fence = marker[1]
      else if (marker[1].startsWith(fence)) fence = null
      continue
    }
    if (fence) continue
    const match = /^( *)([-*+]) (.*)$/.exec(raw)
    if (!match) continue
    const indent = match[1].length
    while (stack.length && stack.at(-1).indent >= indent) stack.pop()
    const annotation = /\s*<!--\s*((?:[\w-]+:[^\s<>]+\s*)+)-->\s*$/.exec(
      match[3],
    )
    const meta = Object.fromEntries(
      (annotation?.[1].trim().split(/\s+/) || []).map((pair) => {
        const i = pair.indexOf(':')
        return [pair.slice(0, i), pair.slice(i + 1)]
      }),
    )
    const node = {
      line,
      indent,
      depth: stack.length,
      parent: stack.at(-1)?.line ?? null,
      title: match[3].slice(0, annotation?.index).trimEnd(),
      meta,
    }
    nodes.push(node)
    stack.push(node)
  }
  return nodes
}

export function readPlan(root) {
  const text = fs.readFileSync(path.join(root, 'PLAN.md'), 'utf8')
  return { text, revision: revision(text), nodes: parse(text) }
}
export function savePlan(root, before, text) {
  const target = path.join(root, 'PLAN.md')
  const temp = target + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temp, text)
  try {
    if (revision(fs.readFileSync(target, 'utf8')) !== before)
      throw Error('大纲已在其他位置更新，请刷新后重试。')
    fs.renameSync(temp, target)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}
export function annotate(root, node, meta, summary) {
  const plan = readPlan(root)
  const current = node.meta.run
    ? plan.nodes.find((n) => n.meta.run === node.meta.run)
    : plan.nodes.find((n) => n.line === node.line && n.title === node.title)
  if (!current) throw Error('任务节点已移动或删除，请检查 PLAN.md。')
  const lines = plan.text.split(/\r?\n/),
    eol = plan.text.includes('\r\n') ? '\r\n' : '\n'
  const tags = Object.entries({ ...current.meta, ...meta })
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
  if (summary) {
    const prefix = ' '.repeat(current.indent + 2) + '- 摘要：'
    lines.splice(
      current.line + 1,
      lines[current.line + 1]?.startsWith(prefix) ? 1 : 0,
      prefix + summary.replace(/\s+/g, ' '),
    )
  }
  savePlan(root, plan.revision, lines.join(eol))
}
export function context(nodes, node) {
  const parents = []
  let p = node
  while (p.parent !== null) {
    p = nodes.find((n) => n.line === p.parent)
    parents.unshift(p)
  }
  const constraints = nodes.filter(
    (n) =>
      [null, ...parents.map((p) => p.line)].includes(n.parent) &&
      /^约束[：:]/.test(n.title),
  )
  const prior = nodes.filter(
    (n) =>
      n.parent === node.parent &&
      n.line < node.line &&
      n.meta.status === 'merged',
  )
  const refs = nodes.filter(
    (n) => n !== node && node.title.includes('#' + n.title),
  )
  return [...parents, ...constraints, ...refs]
    .map((n) => n.title)
    .concat(
      prior.map((n) =>
        [
          n.title,
          n.meta.commit,
          nodes.find((s) => s.parent === n.line && s.title.startsWith('摘要：'))
            ?.title,
        ]
          .filter(Boolean)
          .join(' '),
      ),
      '任务：' + node.title,
    )
    .join('\n')
}
