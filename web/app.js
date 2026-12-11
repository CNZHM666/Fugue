import { Terminal } from '/xterm.mjs'
const css = document.createElement('link')
css.rel = 'stylesheet'
css.href = '/xterm.css'
document.head.append(css)
const $ = (s) => document.querySelector(s)
let terminal,
  terminalText = '',
  inputQueue = Promise.resolve()
const labels = {
  starting: '准备中',
  running: '运行中',
  needs_approval: '需审批',
  interrupted: '已打断',
  blocked: '需处理',
  review_ready: '待合并',
  failed: '失败',
  merged: '已合并',
  discarded: '已归档',
}
let state,
  root,
  selected,
  tab = 'diff',
  zoom = null,
  editing = false,
  generation = 0,
  detailSeq = 0,
  timer
const folded = new Set()
function el(tag, txt = '', cls = '') {
  const n = document.createElement(tag)
  n.textContent = txt
  if (cls) n.className = cls
  return n
}
function btn(txt, fn, cls, title) {
  const b = el('button', txt, cls)
  if (title) b.title = title
  b.onclick = () => Promise.resolve().then(fn).catch(report)
  return b
}
function report(e) {
  const t = $('#toast')
  t.textContent = e.message || String(e)
  t.hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => (t.hidden = true), 5500)
}
async function api(endpoint, data = {}) {
  const res = await fetch('/' + endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Fugue-Token': $('meta[name=token]').content,
    },
    body: JSON.stringify({ root, ...data }),
  })
  const result = await res.json()
  if (!res.ok) throw Error(result.error)
  return result
}
async function sync() {
  const seq = ++generation
  const next = await api('state')
  if (seq !== generation) return
  const changed =
    !state ||
    state.root !== next.root ||
    state.plan.revision !== next.plan.revision ||
    JSON.stringify(state.runs) !== JSON.stringify(next.runs)
  state = next
  root = state.root
  $('#projectName').textContent = root.split(/[\\/]/).at(-1)
  $('#project').firstChild.textContent = $('#projectName').textContent + ' '
  $('#heading').textContent =
    /^# (.+)$/m.exec(state.plan.text)?.[1] || '开发大纲'
  const n = (status) => state.global.filter((r) => r.status === status).length
  $('#activity').textContent = state.global.length
    ? [
        n('running') + ' 运行中',
        n('review_ready') + ' 待合并',
        ...(n('blocked') ? [n('blocked') + ' 需处理'] : []),
        ...(n('needs_approval') ? [n('needs_approval') + ' 需审批'] : []),
      ].join(' · ')
    : '执行记录'
  if (changed && !editing) draw()
  if (selected && !$('aside').hidden) await detail()
}
function descendants(plan, node) {
  const out = []
  for (const n of plan.nodes.filter((n) => n.line > node.line)) {
    if (n.indent <= node.indent) break
    out.push(n)
  }
  return out
}
async function write(plan, lines) {
  await api('save', {
    revision: plan.revision,
    text: lines.join(plan.text.includes('\r\n') ? '\r\n' : '\n'),
  })
  await sync()
}
function modal(title, ...items) {
  $('#dialogTitle').textContent = title
  $('#modalBody').replaceChildren(...items)
  if (!$('dialog').open) $('dialog').showModal()
}
function draw() {
  const plan = state.plan,
    nodes = plan.nodes
  $('#count').textContent =
    nodes.filter((n) => !n.title.startsWith('摘要：')).length + ' 个节点'
  const list = $('#outline')
  list.replaceChildren()
  const active = nodes.find((n) => n.line === zoom)
  $('#zoom').replaceChildren(
    ...(active
      ? [
          btn('← 全部大纲', () => {
            zoom = null
            draw()
          }),
        ]
      : []),
  )
  const visible = active ? [active, ...descendants(plan, active)] : nodes
  const hidden = new Set()
  for (const n of visible) {
    if (hidden.has(n.parent)) {
      hidden.add(n.line)
      continue
    }
    const children = nodes.filter((x) => x.parent === n.line)
    const key = root + '|' + (n.meta.run || n.line)
    const collapsed = folded.has(key) !== Boolean(n.meta.status === 'merged')
    if (collapsed && children.length) hidden.add(n.line)
    const row = el(
      'div',
      '',
      'row' +
        (n.depth === 0 ? ' root' : '') +
        (n.title.startsWith('摘要：') ? ' summary' : ''),
    )
    row.style.setProperty(
      '--depth',
      Math.max(0, n.depth - (active?.depth || 0)),
    )
    row.tabIndex = 0
    row.dataset.line = n.line
    row.append(
      btn(
        children.length ? (collapsed ? '▸' : '▾') : '',
        () => {
          if (folded.has(key)) folded.delete(key)
          else folded.add(key)
          draw()
        },
        'fold',
        '折叠或展开',
      ),
      btn(
        '•',
        () => {
          zoom = n.line
          draw()
        },
        'dot',
        '聚焦分支',
      ),
    )
    const title = el('span', '', 'nodeTitle'),
      parts = /^(@\w+)\s*(.*)$/.exec(n.title)
    if (parts)
      title.append(
        el('span', parts[1], 'agent'),
        document.createTextNode(parts[2]),
      )
    else title.textContent = n.title
    const edit = () => editRow(row, n, plan)
    title.ondblclick = edit
    row.append(title)
    const run = state.runs.find((r) => r.anchors.includes(n.meta.run))
    if (run)
      row.append(
        btn(
          (run.overlap.length ? '⚠ ' : '') + labels[run.status],
          () => openRun(run.id),
          'badge',
          run.overlap.join(', '),
        ),
      )
    if (parts || n.meta.pipeline)
      row.append(btn('▷', () => start(n, plan), 'run', '派发任务'))
    row.onkeydown = async (e) => {
      if (e.target !== row) return
      try {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault()
          await start(n, plan)
        } else if (e.key === 'Tab' && !e.ctrlKey) {
          e.preventDefault()
          const lines = plan.text.split(/\r?\n/),
            end = descendants(plan, n).at(-1)?.line ?? n.line
          if (e.shiftKey && !n.indent) return
          if (
            !e.shiftKey &&
            !nodes.some((p) => p.line < n.line && p.parent === n.parent)
          )
            return
          for (let i = n.line; i <= end; i++)
            lines[i] = e.shiftKey
              ? lines[i].replace(/^ {1,2}/, '')
              : '  ' + lines[i]
          await write(plan, lines)
          list.querySelector('[data-line="' + n.line + '"]')?.focus()
        } else if (e.key === 'Enter') {
          e.preventDefault()
          edit()
        }
      } catch (err) {
        report(err)
      }
    }
    list.append(row)
  }
}
function editRow(row, n, plan) {
  editing = true
  const field = el('input', '', 'edit')
  field.value = n.title
  row.replaceChildren(field)
  field.focus()
  let done = false
  const finish = async (save) => {
    if (done) return
    done = true
    try {
      if (save && field.value.trim() && field.value !== n.title) {
        const lines = plan.text.split(/\r?\n/)
        lines[n.line] = lines[n.line].replace(n.title, () => field.value.trim())
        await write(plan, lines)
      }
    } catch (e) {
      report(e)
    } finally {
      editing = false
      await sync()
      draw()
    }
  }
  field.onblur = () => finish(true)
  field.onkeydown = (e) => {
    if (e.isComposing) return
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault()
      finish(e.key === 'Enter')
    }
  }
}
async function start(n, plan) {
  const r = await api('start', {
    line: n.line,
    revision: plan.revision,
    direct: $('#direct').checked,
  })
  tab = 'terminal'
  await sync()
  await openRun(r.id)
}
async function switchTo(dir) {
  selected = null
  root = dir
  zoom = null
  $('aside').hidden = true
  $('dialog').close()
  await sync()
  draw()
}
function projects() {
  const field = el('input')
  field.placeholder = 'Git 仓库的绝对路径'
  modal(
    '切换项目',
    ...state.projects.map((p) => btn(p, () => switchTo(p), 'entry')),
    field,
    btn('打开本地仓库', async () => {
      const x = await api('register', { path: field.value })
      await switchTo(x.root)
    }),
  )
}
$('#project').onclick = projects
document.onkeydown = (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    projects()
  }
  if (e.key === 'Escape' && !$('dialog').open) {
    selected = null
    $('aside').hidden = true
  }
}
$('#source').onclick = () => {
  const plan = state.plan,
    field = el('textarea')
  field.rows = 18
  field.value = plan.text
  modal(
    '编辑 PLAN.md',
    field,
    btn(
      '保存大纲',
      async () => {
        await api('save', { revision: plan.revision, text: field.value })
        $('dialog').close()
        await sync()
      },
      'primary',
    ),
  )
}
$('#add').onclick = () => {
  const plan = state.plan,
    field = el('input')
  field.placeholder = '节点标题或 @agent 任务'
  const save = btn(
    '添加节点',
    async () => {
      if (!field.value.trim()) return
      const lines = plan.text.split(/\r?\n/),
        parent = plan.nodes.find((n) => n.line === zoom)
      if (parent)
        lines.splice(
          (descendants(plan, parent).at(-1)?.line ?? parent.line) + 1,
          0,
          ' '.repeat(parent.indent + 2) + '- ' + field.value.trim(),
        )
      else {
        if (lines.at(-1) === '') lines.pop()
        lines.push('- ' + field.value.trim(), '')
      }
      await write(plan, lines)
      $('dialog').close()
    },
    'primary',
  )
  modal('添加大纲节点', field, save)
  field.focus()
  field.onkeydown = (e) => {
    if (!e.isComposing && e.key === 'Enter') save.click()
  }
}
$('#inbox').onsubmit = async (e) => {
  e.preventDefault()
  try {
    const field = $('#quick'),
      value = field.value.trim()
    if (!/^@(codex|claude|antigravity|agy)\b/.test(value))
      throw Error('任务需要以 @codex、@claude 或 @antigravity 开头。')
    const plan = state.plan,
      lines = plan.text.split(/\r?\n/)
    const inbox = plan.nodes.find((n) => !n.depth && n.title === '收件箱')
    const at = inbox
      ? (descendants(plan, inbox).at(-1)?.line ?? inbox.line) + 1
      : lines.push('- 收件箱')
    lines.splice(at, 0, '  - ' + value)
    await write(plan, lines)
    field.value = ''
    const n = state.plan.nodes.find((n) => n.line === at && n.title === value)
    if (n) await start(n, state.plan)
  } catch (err) {
    report(err)
  }
}
$('#activity').onclick = () => {
  const runs = [
    ...state.runs.map((r) => ({ ...r, root })),
    ...state.global.filter((r) => r.root !== root),
  ]
  modal(
    '执行记录',
    ...(runs.length
      ? runs.map((r) =>
          btn(
            labels[r.status] + ' · ' + r.title,
            async () => {
              await switchTo(r.root)
              tab = 'terminal'
              await openRun(r.id)
            },
            'entry',
          ),
        )
      : [el('p', '尚无执行记录。')]),
  )
}
$('#close').onclick = () => {
  selected = null
  $('aside').hidden = true
}
async function openRun(id) {
  terminal?.dispose()
  terminal = null
  terminalText = ''
  selected = id
  $('aside').hidden = false
  $('#drawerLabel').textContent = '执行详情'
  $('#panel').replaceChildren(
    el('h2'),
    el('p', '', 'meta'),
    el('div', '', 'tabs'),
    el('pre'),
    el('div', '', 'console'),
    el('p', '', 'error'),
    el('textarea'),
    el('div', '', 'controls'),
  )
  $('#panel textarea').placeholder = '输入追问、纠正指令或终端回复…'
  for (const [key, name] of [
    ['diff', '代码差异'],
    ['terminal', '终端日志'],
    ['context', '任务上下文'],
  ])
    $('#panel .tabs').append(
      btn(name, async () => {
        tab = key
        await detail()
      }),
    )
  await detail()
}
async function detail() {
  const seq = ++detailSeq,
    id = selected,
    currentTab = tab
  const r = await api('detail', { id, diff: currentTab === 'diff' })
  if (seq !== detailSeq || id !== selected || currentTab !== tab) return
  const p = $('#panel'),
    pre = p.querySelector('pre')
  const consoleView = p.querySelector('.console'),
    showTerminal = tab === 'terminal' && r.interactive
  consoleView.hidden = !showTerminal
  pre.hidden = showTerminal
  if (showTerminal) {
    if (!terminal) {
      terminal = new Terminal({
        cols: 100,
        rows: 24,
        fontSize: 11,
        convertEol: true,
        scrollback: 2000,
        theme: { background: '#1e2c25' },
      })
      terminal.open(consoleView)
      terminal.onData((input) => {
        const target = root
        inputQueue = inputQueue
          .then(() =>
            api('action', { root: target, id, action: 'input', input }),
          )
          .catch(report)
      })
    }
    if (!r.terminal.startsWith(terminalText)) {
      terminal.reset()
      terminalText = ''
    }
    terminal.write(r.terminal.slice(terminalText.length))
    terminalText = r.terminal
  }
  p.querySelector('h2').textContent = r.title
  p.querySelector('.meta').textContent = [
    labels[r.status],
    '@' + r.agent,
    r.direct ? '直写工作区' : '隔离工作区',
    r.steps > 1 ? r.index + 1 + ' / ' + r.steps : '',
    r.commit?.slice(0, 8),
  ]
    .filter(Boolean)
    .join('  ·  ')
  p.querySelectorAll('.tabs button').forEach((b, i) =>
    b.classList.toggle('active', ['diff', 'terminal', 'context'][i] === tab),
  )
  const content =
    tab === 'diff'
      ? r.diff || '暂无代码差异。'
      : tab === 'context'
        ? r.prompt
        : r.terminal || '等待 CLI 输出…'
  if (!showTerminal && pre.textContent !== content) {
    const bottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 12
    if (tab === 'diff')
      pre.replaceChildren(
        ...content
          .split(/(?<=\n)/)
          .map((l) =>
            el(
              'span',
              l,
              l.startsWith('+') ? 'added' : l.startsWith('-') ? 'removed' : '',
            ),
          ),
      )
    else pre.textContent = content
    if (bottom && tab === 'terminal') pre.scrollTop = pre.scrollHeight
  }
  p.querySelector('.error').textContent = [
    r.error,
    r.overlap.length ? '其他任务也在修改：' + r.overlap.join(', ') : '',
  ]
    .filter(Boolean)
    .join('\n')
  const controls = p.querySelector('.controls'),
    field = p.querySelector('textarea')
  controls.replaceChildren()
  field.hidden = ['merged', 'discarded'].includes(r.status)
  function action(label, key, confirmText) {
    controls.append(
      btn(
        label,
        async () => {
          if (confirmText && !confirm(confirmText)) return
          const input = field.value.trim()
          if (['steer', 'input'].includes(key) && !input)
            throw Error('请先输入内容。')
          await api('action', {
            id,
            action: key,
            input: key === 'input' ? input + '\r' : input,
          })
          field.value = ''
          if (key === 'merge') $('#close').click()
          await sync()
        },
        key === 'merge' ? 'primary' : '',
      ),
    )
  }
  if (r.status === 'running' || r.status === 'needs_approval') {
    action('打断', 'stop')
    if (r.interactive) action('发送到终端', 'input')
    else action('打断并纠正', 'steer')
  } else if (!field.hidden) {
    if (r.conflict) action('生成冲突修复方案', 'resolve')
    if (r.status === 'review_ready')
      action(r.direct ? '提交改动' : '确认合并', 'merge')
    action('继续执行', 'resume')
    if (r.steps === 1) action('打开交互终端', 'terminal')
    if (!r.direct)
      action('重置改动', 'reset', '重置该隔离工作区的更改和新增文件？')
    action(
      '归档任务',
      'discard',
      r.direct
        ? '归档执行记录并保留当前目录中的改动？'
        : '删除此任务的隔离工作区及未合并的改动？',
    )
  }
}
const stream = new EventSource('/events')
stream.onmessage = () => sync().catch(report)
stream.onerror = () => ($('#online').textContent = '重新连接中')
stream.onopen = () => {
  $('#online').textContent = '本地连接'
  sync().catch(report)
}
await sync().catch(report)
