// Plan A: Centered Ctrl+K Quick Search Command Palette (zero-flicker, multi-scope, keyboard-first)

const SCOPES = [
  { id: 'all', label: '全部' },
  { id: 'projects', label: '项目' },
  { id: 'tasks', label: '任务' },
  { id: 'chats', label: '对话' },
  { id: 'files', label: '文件' },
  { id: 'memory', label: '记忆' },
]

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function renderHighlighted(text, query) {
  const frag = document.createDocumentFragment()
  const raw = String(text || '')
  const q = String(query || '').trim()
  if (!q) {
    frag.append(document.createTextNode(raw))
    return frag
  }
  const re = new RegExp(escapeRegex(q), 'ig')
  let last = 0
  let m
  while ((m = re.exec(raw)) && m[0].length) {
    if (m.index > last) frag.append(document.createTextNode(raw.slice(last, m.index)))
    const mark = document.createElement('mark')
    mark.className = 'qsMatch'
    mark.textContent = m[0]
    frag.append(mark)
    last = m.index + m[0].length
  }
  if (last < raw.length) frag.append(document.createTextNode(raw.slice(last)))
  return frag
}

function formatAge(ts) {
  if (!ts) return ''
  const diff = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins} 分钟前`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs} 小时前`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days} 天前`
  return new Date(ts).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })
}

export function createQuickSearch({
  dialog,
  el,
  icon,
  api,
  getState,
  getRoot,
  projectLabel,
  ensureProjectFiles,
  runTabState,
  readable,
  onSelectProject,
  onSelectTask,
  onSelectDiscussion,
  onSelectOverview,
  onSelectFile,
  onSelectMemory,
  onQuickAction,
}) {
  if (!dialog) return { open() {}, close() {}, isOpen: () => false }

  let scope = 'all'
  let query = ''
  let seq = 0
  let debounceTimer = null
  let activeIndex = 0
  let flatItems = []
  let cachedBuckets = { projects: [], tasks: [], chats: [], files: [], memory: [] }
  let hasRemote = false

  const inputBar = el('div', '', 'qsInputBar')
  const searchGlyph = icon('searchLog', 16)
  const input = el('input', '', 'qsInput')
  input.type = 'text'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.placeholder = '搜索项目、任务、对话、文件、记忆或操作…'
  input.setAttribute('aria-label', '快速搜索项目、任务、对话、文件、记忆或操作')

  const clearBtn = el('button', '', 'qsClearBtn')
  clearBtn.type = 'button'
  clearBtn.hidden = true
  clearBtn.title = '清空输入'
  clearBtn.setAttribute('aria-label', '清空输入')
  clearBtn.append(icon('close', 14))

  const closeBtn = el('button', '', 'qsCloseBtn')
  closeBtn.type = 'button'
  closeBtn.title = '关闭 (Esc)'
  closeBtn.setAttribute('aria-label', '关闭搜索')
  closeBtn.append(icon('close', 16))
  closeBtn.onclick = () => close()

  const progress = el('div', '', 'qsProgress')
  progress.dataset.busy = 'false'

  inputBar.append(searchGlyph, input, clearBtn, closeBtn, progress)

  const scopesBar = el('div', '', 'qsScopes')
  scopesBar.setAttribute('role', 'tablist')
  scopesBar.setAttribute('aria-label', '搜索范围')
  const scopeButtons = new Map()
  for (const s of SCOPES) {
    const b = el('button', '', 'qsScopeBtn')
    b.type = 'button'
    b.setAttribute('role', 'tab')
    b.setAttribute('aria-selected', String(s.id === scope))
    b.append(el('span', s.label))
    const cnt = el('span', '', 'qsScopeCount')
    cnt.hidden = true
    b.append(cnt)
    b.onclick = () => {
      scope = s.id
      syncScopes()
      renderResults()
      input.focus()
    }
    scopesBar.append(b)
    scopeButtons.set(s.id, { btn: b, cnt })
  }

  const body = el('div', '', 'qsBody')
  body.setAttribute('role', 'listbox')

  const foot = el('div', '', 'qsFoot')
  foot.hidden = true
  const footCount = el('span', '', 'qsFootCount')
  const footHint = el('span', 'Tab 切换分类 · Esc 关闭', 'qsFootHint')
  foot.append(footCount, footHint)

  dialog.replaceChildren(inputBar, scopesBar, body, foot)

  function syncScopes() {
    const q = query.trim()
    for (const s of SCOPES) {
      const entry = scopeButtons.get(s.id)
      entry.btn.setAttribute('aria-selected', String(s.id === scope))
      if (!q) {
        entry.cnt.hidden = true
        continue
      }
      const n =
        s.id === 'all'
          ? cachedBuckets.projects.length +
            cachedBuckets.tasks.length +
            cachedBuckets.chats.length +
            cachedBuckets.files.length +
            cachedBuckets.memory.length
          : (cachedBuckets[s.id]?.length || 0)
      entry.cnt.hidden = n === 0
      entry.cnt.textContent = String(n)
    }
  }

  function buildRow(item, idx, q) {
    const row = el('button', '', 'qsRow')
    row.type = 'button'
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', String(idx === activeIndex))
    row.dataset.index = String(idx)
    row.dataset.kind = item.kind || ''

    const ico = el('span', '', 'qsRowIcon')
    if (item.kind === 'task') {
      const dot = el('span', '', 'qsStatusDot')
      dot.dataset.state = item.statusState || 'done'
      ico.append(dot)
    } else if (item.kind === 'project') {
      ico.append(icon(item.pinned ? 'pin' : 'project', 15))
    } else if (item.kind === 'chat') {
      ico.append(icon('history', 14))
    } else if (item.kind === 'file') {
      ico.append(icon('file', 14))
    } else if (item.kind === 'memory') {
      ico.append(icon('sparkle', 14))
    } else {
      ico.append(icon(item.icon || 'plus', 15))
    }

    const main = el('span', '', 'qsRowMain')
    const title = el('span', '', 'qsRowTitle')
    title.append(renderHighlighted(item.title, q))
    main.append(title)
    if (item.subtitle) {
      const sub = el('span', '', 'qsRowSub')
      sub.append(renderHighlighted(item.subtitle, q))
      main.append(sub)
    }

    const meta = el('span', '', 'qsRowMeta')
    if (item.badge) meta.append(el('span', item.badge, 'qsBadge'))
    if (item.time) meta.append(el('span', item.time))

    if (item.tooltip) row.title = item.tooltip
    row.append(ico, main, meta)
    row.onmouseenter = () => highlight(idx, false)
    row.onclick = () => executeItem(item)
    return row
  }

  function highlight(next, scroll = true) {
    if (!flatItems.length) {
      activeIndex = -1
      return
    }
    activeIndex = ((next % flatItems.length) + flatItems.length) % flatItems.length
    const rows = body.querySelectorAll('.qsRow')
    rows.forEach((r, i) => {
      const active = i === activeIndex
      r.setAttribute('aria-selected', String(active))
      if (active && scroll) r.scrollIntoView({ block: 'nearest' })
    })
  }

  function executeItem(item) {
    if (!item) return
    close()
    Promise.resolve(item.run?.()).catch(() => {})
  }

  function buildQuickActions() {
    const st = getState()
    const root = getRoot()
    const name = st?.listed ? projectLabel(root) : ''
    return [
      ...(st?.listed
        ? [{ kind: 'action', icon: 'plus', title: '新建独立任务', keywords: 'new task 新建 任务', tooltip: `在 ${name} 中开启新任务`, badge: 'Ctrl T', run: () => onQuickAction('newTask') }]
        : []),
      { kind: 'action', icon: 'hub', title: '总览主 Agent', keywords: 'hub overview 总览 全局', tooltip: '跨项目统筹、汇总与本机诊断', run: () => onQuickAction('overview') },
      { kind: 'action', icon: 'taskList', title: '跨项目全部任务', keywords: 'activity tasks 全部任务 跨项目', tooltip: '按状态和项目查看全部任务', run: () => onQuickAction('activity') },
      { kind: 'action', icon: 'project', title: '新建或导入项目', keywords: 'new project 新建 导入 项目', tooltip: '创建空白项目或打开已有目录', run: () => onQuickAction('newProject') },
      ...(st?.listed
        ? [{ kind: 'action', icon: 'settings', title: `项目设置 · ${name}`, keywords: 'project settings memory rules 项目设置 记忆 规则', tooltip: '管理项目说明、记忆、账号与权限', run: () => onQuickAction('projectSettings') }]
        : []),
      { kind: 'action', icon: 'usage', title: '用量与额度', keywords: 'usage quota accounts 用量 额度 账号 技能', tooltip: '查看各 CLI 账号额度与技能', run: () => onQuickAction('usage') },
      { kind: 'action', icon: 'terminal', title: '检查本机开发环境', keywords: 'env diagnostic 环境 检测 cli git node', tooltip: '检测 Git、Node、Python 与各 CLI 安装状态', run: () => onQuickAction('env') },
      { kind: 'action', icon: 'sliders', title: '偏好设置', keywords: 'preferences settings 偏好 设置 主题', tooltip: '个人说明、模型路由与界面设置', run: () => onQuickAction('settings') },
    ]
  }

  function buildEmptyGroups() {
    const st = getState()
    const root = getRoot()
    const groups = []

    const recents = (st?.globalRecent || []).slice(0, 4).map((r) => ({
      kind: 'task',
      statusState: runTabState(r),
      title: readable(r.goalTitle || r.title || '任务'),
      subtitle: '',
      badge: projectLabel(r.root),
      time: formatAge(r.updated),
      run: () => onSelectTask(r.root, r.id),
    }))
    if (recents.length && (scope === 'all' || scope === 'tasks')) {
      groups.push({ title: '最近任务', items: recents })
    }

    if (scope === 'projects') {
      const projects = [...(st?.projects || [])]
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(b.root === root) - Number(a.root === root))
        .slice(0, 8)
        .map((p) => ({
          kind: 'project',
          pinned: !!p.pinned,
          title: p.name || projectLabel(p.root),
          tooltip: p.root,
          badge: p.root === root ? '当前项目' : p.pinned ? '置顶' : '',
          run: () => onSelectProject(p.root),
        }))
      if (projects.length) groups.push({ title: '项目', items: projects })
    }

    if (scope === 'all') {
      groups.push({ title: '快捷操作', items: buildQuickActions() })
    }
    return groups
  }

  function renderResults() {
    const q = query.trim()
    const lower = q.toLocaleLowerCase()
    const groups = []

    if (!q) {
      groups.push(...buildEmptyGroups())
    } else {
      const addGroup = (id, title, maxAll) => {
        if (scope !== 'all' && scope !== id) return
        const items = cachedBuckets[id] || []
        if (!items.length) return
        groups.push({ title, items: scope === 'all' ? items.slice(0, maxAll) : items })
      }
      addGroup('projects', '项目', 5)
      addGroup('tasks', '任务', 8)
      addGroup('chats', '对话记录', 6)
      addGroup('files', '当前项目文件', 8)
      addGroup('memory', '项目记忆与决策', 6)
      if (scope === 'all') {
        const actions = buildQuickActions().filter((a) =>
          (a.title + ' ' + (a.keywords || '') + ' ' + (a.tooltip || '')).toLocaleLowerCase().includes(lower),
        )
        if (actions.length) groups.push({ title: '快捷操作', items: actions.slice(0, 5) })
      }
    }

    flatItems = []
    const frag = document.createDocumentFragment()
    for (const g of groups) {
      frag.append(el('div', g.title, 'qsGroupTitle'))
      for (const item of g.items) {
        const idx = flatItems.length
        flatItems.push(item)
        frag.append(buildRow(item, idx, q))
      }
    }

    if (!flatItems.length) {
      const emptyMsg = !q
        ? '输入关键词搜索项目、任务、对话、文件或记忆'
        : hasRemote
          ? `未找到与「${q}」匹配的结果`
          : '正在搜索…'
      frag.append(el('div', emptyMsg, 'qsEmpty'))
      activeIndex = -1
    } else {
      activeIndex = Math.min(Math.max(0, activeIndex), flatItems.length - 1)
    }

    body.replaceChildren(frag)
    if (flatItems.length) highlight(activeIndex, false)
    foot.hidden = !q || !flatItems.length
    footCount.textContent = flatItems.length ? `${flatItems.length} 项匹配` : ''
  }

  function computeLocalBuckets(q) {
    const st = getState()
    const root = getRoot()
    const lower = q.toLocaleLowerCase()
    const projects = [...(st?.projects || [])]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned))
      .filter((p) => (p.root + ' ' + (p.name || '')).toLocaleLowerCase().includes(lower))
      .map((p) => ({
        kind: 'project',
        pinned: !!p.pinned,
        title: p.name || projectLabel(p.root),
        tooltip: p.root,
        badge: p.root === root ? '当前项目' : '',
        run: () => onSelectProject(p.root),
      }))
    return { projects }
  }

  async function runSearch(q, ticket) {
    const st = getState()
    const root = getRoot()
    const lower = q.toLocaleLowerCase()
    progress.dataset.busy = 'true'
    try {
      const [tasksRes, files, projChat, hubChat, memRes] = await Promise.all([
        api('sidebar-tasks', { root, query: lower }).catch(() => ({ rows: [] })),
        ensureProjectFiles().catch(() => []),
        st?.listed ? api('discussion', { root, op: 'timeline', query: lower }).catch(() => null) : Promise.resolve(null),
        api('control', { op: 'timeline', query: lower }).catch(() => null),
        api('search-memory', { root, query: q, all: true }).catch(() => ({ rows: [] })),
      ])
      if (ticket !== seq || !dialog.open) return

      const local = computeLocalBuckets(q)
      const tasks = (tasksRes?.rows || []).slice(0, 30).map((r) => ({
        kind: 'task',
        statusState: runTabState(r),
        title: readable(r.title || '任务'),
        subtitle: '',
        badge: r.archived ? `${projectLabel(r.root)} · 已归档` : projectLabel(r.root),
        time: formatAge(r.updated),
        run: () => onSelectTask(r.root, r.id),
      }))

      const chats = []
      for (const hit of projChat?.hits || []) {
        chats.push({
          kind: 'chat',
          title: hit.title || '项目对话',
          subtitle: hit.snippet || '',
          badge: `${projectLabel(root)} · 项目对话`,
          run: () => onSelectDiscussion(hit),
        })
      }
      for (const hit of hubChat?.hits || []) {
        chats.push({
          kind: 'chat',
          title: hit.title || '总览对话',
          subtitle: hit.snippet || '',
          badge: '总览',
          run: () => onSelectOverview(hit),
        })
      }

      const fileMatches = (files || [])
        .filter((f) => f.toLocaleLowerCase().includes(lower))
        .slice(0, 25)
        .map((f) => ({
          kind: 'file',
          title: f.split('/').pop() || f,
          subtitle: f,
          badge: projectLabel(root),
          run: () => onSelectFile(f, root),
        }))

      const kindLabel = { decision: '决策', constraint: '约束', task: '交付' }
      const memory = (memRes?.rows || []).slice(0, 20).map((m) => ({
        kind: 'memory',
        title: m.title || m.summary?.slice(0, 48) || '项目记忆',
        subtitle: m.summary || '',
        badge: `${projectLabel(m.root)} · ${kindLabel[m.kind] || '记忆'}`,
        time: formatAge(m.updated),
        run: () => onSelectMemory(m),
      }))

      cachedBuckets = {
        projects: local.projects,
        tasks,
        chats,
        files: fileMatches,
        memory,
      }
      hasRemote = true
      activeIndex = 0
      syncScopes()
      renderResults()
    } finally {
      if (ticket === seq) progress.dataset.busy = 'false'
    }
  }

  function scheduleSearch() {
    clearTimeout(debounceTimer)
    const q = input.value
    query = q
    clearBtn.hidden = !q.length
    const trimmed = q.trim()
    const ticket = ++seq
    if (!trimmed) {
      hasRemote = false
      cachedBuckets = { projects: [], tasks: [], chats: [], files: [], memory: [] }
      progress.dataset.busy = 'false'
      activeIndex = 0
      syncScopes()
      renderResults()
      return
    }
    // Keep previous rendered rows stable while debouncing (zero visual collapse/jump)
    debounceTimer = setTimeout(() => {
      runSearch(trimmed, ticket).catch(() => {})
    }, 130)
  }

  input.oninput = scheduleSearch
  clearBtn.onclick = () => {
    input.value = ''
    scheduleSearch()
    input.focus()
  }

  dialog.onkeydown = (e) => {
    if (e.isComposing) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      highlight(activeIndex + 1, true)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      highlight(activeIndex - 1, true)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      const idx = SCOPES.findIndex((s) => s.id === scope)
      const next = (idx + (e.shiftKey ? -1 : 1) + SCOPES.length) % SCOPES.length
      scope = SCOPES[next].id
      activeIndex = 0
      syncScopes()
      renderResults()
    } else if (e.key === 'Enter') {
      if (flatItems[activeIndex]) {
        e.preventDefault()
        executeItem(flatItems[activeIndex])
      }
    }
  }

  dialog.onclick = (e) => {
    if (e.target === dialog) close()
  }

  function open(initial = '') {
    scope = 'all'
    query = initial || ''
    input.value = query
    clearBtn.hidden = !query.length
    activeIndex = 0
    hasRemote = false
    cachedBuckets = { projects: [], tasks: [], chats: [], files: [], memory: [] }
    if (!dialog.open) dialog.showModal()
    syncScopes()
    renderResults()
    if (query.trim()) scheduleSearch()
    requestAnimationFrame(() => {
      input.focus()
      input.select()
    })
  }

  function close() {
    clearTimeout(debounceTimer)
    ++seq
    progress.dataset.busy = 'false'
    if (dialog.open) dialog.close()
  }

  return {
    open,
    close,
    isOpen: () => dialog.open,
  }
}
