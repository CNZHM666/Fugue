const kinds = {
  编辑: ['编辑', '个文件', 'edit'],
  命令: ['运行', '条命令', 'terminal'],
  读取: ['读取', '个文件', 'file'],
  搜索: ['搜索', '次', 'searchLog'],
  工具: ['执行', '项操作', 'terminal'],
}

function category(event) {
  if (event.kind === '文件变更') return '编辑'
  if (event.kind === '查找') return '搜索'
  return Object.hasOwn(kinds, event.kind) ? event.kind : '工具'
}

export function summarize(events, live) {
  const running = live && events.some(e => e.status === 'running')
  const buckets = new Map()
  for (const e of events) {
    const key = category(e)
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(e.label)
  }
  const keys = [...buckets.keys()]
  const text = keys.slice(0, 2).map(key => {
    const [verb, unit] = kinds[key]
    const labels = buckets.get(key)
    const count = ['编辑', '读取'].includes(key) ? new Set(labels).size : labels.length
    if (count === 1 && key === '命令') return '运行命令'
    return verb + ' ' + count + ' ' + unit
  }).join('、')
  return {
    icon: kinds[keys[0]][2],
    label: (running ? '正在' : '已') + text + (keys.length > 2 ? '等 ' + events.length + ' 项操作' : ''),
  }
}

export function describe(event) {
  const kind = category(event)
  let label = String(event.label || event.kind)
  if (kind === '命令') {
    label = label.replace(/^.*?\.exe"?\s+-(?:Command|c)\s+/i, '').trim()
    if (/^@['"][\s\S]*?['"]@\s*\|\s*node(?:\.exe)?\b/i.test(label) || /^node(?:\.exe)?\s+-e\s/i.test(label))
      label = '运行 Node.js 脚本'
    else if (/^@['"][\s\S]*?['"]@\s*\|\s*python(?:3|\.exe)?\b/i.test(label))
      label = '运行 Python 脚本'
    else label = label.replace(/[\r\n]+/g, ' ')
  }
  return {label, icon: kinds[kind][2]}
}

export function segments(turn, live) {
  const events = [...(turn.activities || [])]
  for (const [i,note] of (turn.notes || []).entries()) {
    if (note.trim()) events.push({note, order: turn.noteOrder?.[i] ?? 0})
  }
  if (live && turn.reply && !turn.partial?.startsWith(turn.reply))
    events.push({note: turn.reply, order: turn.replyOrder ?? Infinity})
  events.sort((a,b) => (a.order ?? Infinity) - (b.order ?? Infinity))
  const blocks = []
  for (const event of events) {
    if (event.note) blocks.push({note:event.note, tools:[]})
    else {
      if (!blocks.length) blocks.push({tools:[]})
      blocks.at(-1).tools.push(event)
    }
  }
  return blocks
}

export function compactSegments(blocks) {
  const compact = []
  for (const block of blocks) {
    const last = compact.at(-1)
    if (last && (!block.note || last.note === block.note)) last.tools.push(...block.tools)
    else compact.push({...block, tools:[...block.tools]})
  }
  return compact
}
