// Old plans use both constraint rows and structured criteria. Strip their
// leading labels only for display, keeping the stored text and prompts intact.
export function displayCriteria(items = []) {
  const cleaned = items.map(item => {
    const text = item.trim()
    return text.replace(/^(?:(?:约束\s*[:：]|验收标准\s*[·:：])\s*)+/u, '') || text
  })
  return [...new Set(cleaned.filter(Boolean))]
}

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
    node.kind = ['group', 'task', 'constraint'].includes(meta.kind)
      ? meta.kind
      : /^约束[：:]/.test(node.title)
        ? 'constraint'
        : /^@[\w-]+(?=[:\s]|$)/.test(node.title)
          ? 'task'
          : /^(摘要[：:])/.test(node.title)
            ? 'summary'
            : 'group'
    nodes.push(node)
    stack.push(node)
  }
  if(/^\uFEFF?# 序曲工作台[ \t]*\r?\n/.test(text)&&(text.includes('example-dev')||text.includes('为这个项目编写一份简明的 README')))
    return withoutStarter(nodes)
  return nodes
}

// Retire the two untouched demo groups from the view and the runnable queue.
// Preserve the original Markdown, line numbers, user edits and real run anchors.
function withoutStarter(nodes){
  const sample=[
    ['准备工作',{}],
    ['约束：每次修改先检查差异，再合入当前分支',{}],
    ['为这个项目编写一份简明的 README',{kind:'task'}],
    ['开发与审阅',{pipeline:'sequential',max_retries:'2'}],
    ['为项目添加一个简单的命令行示例',{kind:'task',run:'example-dev',role:'dev'}],
    ['@codex 检查示例的可用性与错误处理',{run:'example-review',role:'review',after:'example-dev'}]
  ]
  const ignored=new Set()
  for(const start of [0,3]){
    const i=nodes.findIndex(n=>n.parent===null&&n.title===sample[start][0])
    if(i<0||nodes[i+3]?.depth>0)continue
    const group=nodes.slice(i,i+3)
    if(group.length===3&&group.every((n,k)=>{
      const [title,meta]=sample[start+k]
      return n.title===title&&(!k||n.parent===nodes[i].line)&&
        Object.keys(n.meta).every(key=>key==='uid'||Object.hasOwn(meta,key))&&
        Object.entries(meta).every(([key,value])=>n.meta[key]===value)
    }))group.forEach(n=>ignored.add(n))
  }
  const rest=nodes.filter(n=>!ignored.has(n))
  return ignored.size&&rest.length===1&&rest[0].title==='收件箱'&&!Object.keys(rest[0].meta).length?[]:rest
}

// Resolve once per outline, without writing inherited settings into child titles.
export function assignments(nodes, project = '@codex') {
  const result = new Map()
  for (const n of nodes) {
    const parent = result.get(n.parent)
    const inherited = parent?.token || project || '@codex'
    const explicit =
      (n.kind === 'task'
        ? n.title.match(/^@[\w-]+(?::\S+)?(?=\s|$)/)?.[0]
        : null) || n.meta.agent
    const source = (explicit || inherited).replace(
      /^@agy(?=:|$)/,
      '@antigravity',
    )
    const [name, spec = ''] = source.split(/:(.*)/s)
    const [model = '', effort = ''] = spec.split('~')
    const chosenModel = n.meta.model ?? model
    const chosenEffort =
      n.meta.effort === 'default'
        ? ''
        : (n.meta.effort ??
          (explicit &&
          model &&
          !effort &&
          explicit.split(':')[0] === inherited.split(':')[0]
            ? inherited.split('~')[1] || ''
            : effort))
    const token =
      name +
      (chosenModel || chosenEffort
        ? ':' + chosenModel + (chosenEffort ? '~' + chosenEffort : '')
        : '')
    result.set(n.line, {
      token,
      inherited,
      explicit,
      override: !!(explicit || n.meta.model || n.meta.effort),
      provider: name.slice(1),
      from: parent?.origin || '项目',
      origin:
        explicit || n.meta.model || n.meta.effort
          ? n.title.replace(/^@\S+\s*/, '')
          : parent?.origin,
    })
  }
  return result
}

export function pendingLeaves(nodes, lines) {
  const chosen = lines?.length ? new Set(lines) : null,
    groups = new Set(),
    included = new Set(),
    skip = new Set()
  for (const n of nodes) {
    if (!chosen || chosen.has(n.line) || included.has(n.parent))
      included.add(n.line)
    if (n.meta.chat || n.meta.archived==='1' || skip.has(n.parent)) skip.add(n.line)
  }
  for (const n of [...nodes].reverse())
    if (n.kind === 'task' || groups.has(n.line)) groups.add(n.parent)
  return nodes.filter(
    (n) =>
      included.has(n.line) &&
      !skip.has(n.line) &&
      n.kind === 'task' &&
      !groups.has(n.line) &&
      (!n.meta.status || n.meta.status === 'discarded') &&
      n.title.replace(/^@\S+\s*/, '').trim(),
  )
}
