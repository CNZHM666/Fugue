import { agentLabel, mark, formatModelName } from '/agents.js'
import { icon, actionMenu, decorate } from '/ui.js'
import { statisticsPanel } from './statistics.js'
import {
  isMeasurable,
  quotaState,
  classifyWindow,
  sortWindows,
  windowLabel,
  shortWindowLabel,
  cleanGroupName,
  freshWindows,
  worstRemaining,
  windowRemaining,
  earliestReset,
  lastSyncAt,
  isStaleReading,
  formatDateTime,
  formatSyncTime,
  formatResetRelative,
  formatPlanLabel,
  accountIdentity,
  shortAccountName,
  updateClientQuotaSnapshots, accountRows, mergeReadings,
} from '/quota-ui.js'

const fmt = (n) => (n == null ? '—' : n.toLocaleString('zh-CN'))
const fmtCompact = (n) => {
  if (n == null) return '—'
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K'
  return String(n)
}

export function taskBreakdown(el, group, periodTotal) {
  const body = el('div', '', 'taskBreakdown')
  if (group.planningMissing) body.append(el('small', '规划用量未完整上报', 'taskEmpty'))
  if (!group.models?.length) {
    body.append(el('small', '暂无用量记录', 'taskEmpty'))
    return body
  }
  if (periodTotal !== undefined && periodTotal !== group.total) {
    const total = el('div', '', 'taskLifetime')
    total.append(el('span', '任务总用量'), el('strong', fmt(group.total) + ' Tokens'))
    if (group.missing) total.title = '仅含已上报的 Token'
    body.append(total)
  }
  const items = group.models
    .flatMap((model) => {
      if (model.planning == null) return [model]
      const plan = { ...model, total: model.planning, isPlan: true }
      return model.total > model.planning
        ? [{ ...model, total: model.total - model.planning }, plan]
        : [plan]
    })
    .sort((a, b) => b.total - a.total)
  for (const model of items) {
    const row = el('div', '', 'taskModel')
    const name = el(
      'span',
      (formatModelName(model.model) || '未知模型') + (model.isPlan ? '（规划）' : ''),
    )
    name.title =
      name.textContent + (!model.confirmed && model.model ? ' · 按指定模型归类' : '')
    const share = group.total ? (model.total / group.total) * 100 : 0
    const bar = el('span', '', 'tokenBar')
    bar.style.setProperty('--portion', share + '%')
    const pct = share > 0 && share < 0.1 ? '<0.1%' : Number(share.toFixed(1)) + '%'
    let label = name
    if (periodTotal === undefined) {
      const brand = /(?:^|[/:])(?:gpt[-.]?|o[134](?:-|$)|codex)/i.test(model.model)
        ? 'codex'
        : /claude/i.test(model.model)
          ? 'claude'
          : model.agent
      label = el('span', '', 'taskModelLabel')
      label.append(mark(brand), name)
    }
    row.append(label, bar, el('span', pct), el('span', fmt(model.total)))
    body.append(row)
  }
  return body
}

export function usageView({
  openRun,
  api,
  el,
  btn,
  root,
  accounts,
  report,
  hideSidebar,
}) {
  const entry = document.querySelector('#usageEntry')
  const page = document.querySelector('#usagePage')

  let expiry
  let manager = null
  let version = 0
  let repair = {}
  let showMore = false
  let project = ''
  let activeTab = 'accounts'
  let selectedFamily = null
  let filterQuery = ''
  let filterStatus = 'all'
  let sortBy = 'default'
  let syncingIds = new Set()
  let statsApi = null

  async function changeAccount(endpoint, agent, values) {
    const target = project
    await api(endpoint, { root: target, agent, ...values })
    if (project === target && !page.hidden) await render()
  }

  const close = () => {
    if (page.hidden) return
    clearTimeout(expiry)
    version++
    selectedFamily = null
    activeTab = 'accounts'
    filterQuery = ''
    filterStatus = 'all'
    sortBy = 'default'
    statsApi = null
    page.hidden = true
    document.querySelector('.workPlace').textContent = '总览'
    page.replaceChildren()
    entry.removeAttribute('aria-current')
  }

  const canLogin = (r) =>
    ['codex', 'claude', 'pi', 'opencode', 'codebuddy', 'cursoragent'].includes(
      r.protocol || r.agent,
    ) && !accounts.profile(r.agent)?.keyProfile

  const verified = (r) =>
    r.login === 'ready' ||
    (r.login !== 'signed-out' &&
      freshWindows(r).some((w) => Number.isFinite(w.remaining) || Number.isFinite(w.count)))

  const canManage = (r) => r.available && r.login !== 'signed-out' && (verified(r) || !canLogin(r))

  const withSkills = (r) =>
    r.login === 'ready'
      ? ['codex', 'claude', 'opencode', 'pi', 'antigravity', 'cursoragent'].includes(
          r.protocol || r.agent,
        )
      : r.protocol === 'antigravity' &&
        verified(r) &&
        !r.cached &&
        !r.unavailable &&
        freshWindows(r).some((w) => Date.now() - w.at <= 180000)

  const familyTitle = (family, group) => {
    const proto = group[0]?.protocol || family
    if (family === 'codebuddy-intl') return 'CodeBuddy 国际版'
    if (family === 'codebuddy-cn') return 'WorkBuddy / CodeBuddy'
    return agentLabel(proto)
  }

  function afterMenu(element, apply) {
    const openMenu = element?.querySelector?.('.uiPopup:popover-open')
    if (!openMenu) return apply()
    const onClose = () => {
      if (openMenu.matches(':popover-open')) return
      openMenu.removeEventListener('toggle', onClose)
      if (element.isConnected) apply()
    }
    openMenu.addEventListener('toggle', onClose)
  }

  function accountAction(cls, appearance, run) {
    const button = btn(
      '',
      async () => {
        button.disabled = true
        button.setAttribute('aria-busy', 'true')
        decorate(button, 'running', button.title)
        try {
          await run(button)
        } finally {
          button.disabled = false
          button.removeAttribute('aria-busy')
          decorate(button, ...appearance())
        }
      },
      cls + ' uiIconButton',
    )
    return decorate(button, ...appearance())
  }

  function copyIdentity(text) {
    if (!text) return
    navigator.clipboard
      ?.writeText(text)
      .then(() => report('已复制邮箱：' + text))
      .catch(() => report('复制失败，请手动选中复制'))
  }

  function usageRows(data) {
    const block = el('section', '', 'modelTotals')
    block.append(el('h3', '模型用量'))
    if (!data.rows.length) block.append(el('p', '本时段暂无用量', 'usageEmpty'))
    for (const item of data.rows) {
      const d = el('details')
      const s = el('summary')
      const bar = el('span', '', 'tokenBar')
      const name = el('span', formatModelName(item.model) || '未报告模型')
      name.append(
        el(
          'small',
          (item.accountLabel || agentLabel(item.agent)) +
            (item.model && !item.confirmed ? ' · 按指定模型归类' : ''),
        ),
      )
      bar.style.setProperty('--portion', (data.total ? (item.total / data.total) * 100 : 0) + '%')
      s.append(name, bar, el('span', fmt(item.total)), icon('down', 14))
      d.append(s)
      const breakdown = el('div', '', 'breakdown')
      for (const [key, title] of Object.entries({
        input: '输入',
        output: '输出',
        read: '缓存读取',
        write: '缓存写入',
        thought: '推理',
      })) {
        const cell = el('span', title)
        cell.append(el('strong', fmt(item[key])))
        breakdown.append(cell)
      }
      d.append(breakdown)
      block.append(d)
    }
    return block
  }

  function usageEntry(name, total, base) {
    const d = el('details')
    const s = el('summary')
    const title = el('span', name)
    const bar = el('span', '', 'tokenBar')
    title.title = name
    bar.style.setProperty('--portion', (base && total ? Math.min(100, (100 * total) / base) : 0) + '%')
    s.append(title, bar, el('span', fmt(total)), icon('down', 14))
    d.append(s)
    return d
  }

  function projectRows(projects, total, filters) {
    const block = el('section', '', 'modelTotals usageBlock projectUsage')
    block.dataset.section = 'projects'
    block.append(el('h3', '项目用量'))
    if (!projects.length) block.append(el('p', '本时段暂无用量', 'usageEmpty'))
    for (const item of projects) {
      const duplicate = projects.some((p) => p !== item && p.name === item.name)
      const d = usageEntry(duplicate ? item.root : item.name, item.total, total)
      const tasks = el('div', '', 'taskUsage')
      d.append(tasks)
      block.append(d)
      let loaded = false
      d.ontoggle = async () => {
        if (!d.open || loaded) return
        loaded = true
        tasks.textContent = '读取中…'
        try {
          const { groups } = await api('project-usage', { root: item.root, ...filters })
          if (!d.isConnected) return
          tasks.replaceChildren()
          for (const group of groups.sort((a, b) => b.total - a.total)) {
            const task = el('details')
            const header = el('summary')
            const title = el('span', group.title)
            title.title = group.title
            const count = el('span', fmt(group.total))
            count.title = group.missing ? '仅含已上报的 Token' : 'Tokens'
            header.append(icon('right', 14), title, count)
            task.append(header)
            task.ontoggle = async () => {
              if (!task.open || task.childElementCount > 1) return
              const pending = el('small', '读取中…', 'taskEmpty')
              task.append(pending)
              try {
                const full = group.models
                  ? group
                  : await api('task-usage', { root: item.root, id: group.id })
                pending.replaceWith(taskBreakdown(el, full, group.total))
              } catch (error) {
                pending.remove()
                task.open = false
                report(error)
              }
            }
            tasks.append(task)
          }
        } catch (error) {
          tasks.textContent = error.message
          loaded = false
        }
      }
    }
    return block
  }

  function breakdown(range, total, projects, filters) {
    const models = new Map()
    const byProject = new Map()
    for (const r of range) {
      const k = JSON.stringify([r.agent, r.model])
      if (!models.has(k)) models.set(k, { model: r.model, agent: r.agent, accountLabel:r.accountLabel, total: 0, confirmed: true })
      const item = models.get(k)
      item.total += r.tokens
      for (const field of ['input', 'output', 'read', 'write', 'thought'])
        if (r[field] != null) item[field] = (item[field] || 0) + r[field]
      byProject.set(r.project, (byProject.get(r.project) || 0) + r.tokens)
    }
    const rows = [...models.values()].sort((a, b) => b.total - a.total)
    const list = projects
      .filter((p) => byProject.has(p.root))
      .map((p) => ({ ...p, total: byProject.get(p.root) }))
      .sort((a, b) => b.total - a.total)
    return [usageRows({ rows, total }), projectRows(list, total, filters)]
  }

  // Dedicated Skills / Plugins management modal (replaces inline cramped accordion).
  function openSkillsModal(r) {
    page.querySelector('.skillsDialog')?.remove()
    const dialog = el('dialog', '', 'skillsDialog')
    const id = r.agent
    const displayName = shortAccountName(r, agentLabel)
    let allSkills = []
    let disabledSet = new Set()
    let query = ''
    let stateFilter = 'all'
    let busy = false

    const head = el('div', '', 'skillsModalHead')
    const titleWrap = el('div', '', 'skillsModalTitle')
    titleWrap.append(mark(id))
    const titleText = el('div', '', 'skillsModalTitleCopy')
    const countBadge = el('span', '读取中…', 'skillsCountBadge')
    const headingRow = el('div', '', 'skillsHeadingRow')
    headingRow.append(el('strong', displayName + ' · 插件与技能'), countBadge)
    titleText.append(headingRow, el('small', '启用后，Fugue 会在相关任务中自动推荐对应本地技能'))
    titleWrap.append(titleText)

    const headActions = el('div', '', 'skillsModalActions')
    const rescanBtn = btn('', () => scan(true), 'skillsIconBtn', '重新扫描本地技能')
    rescanBtn.append(icon('refresh', 16))
    const closeBtn = btn('', () => dialog.close(), 'skillsIconBtn', '关闭')
    closeBtn.append(icon('close', 16))
    headActions.append(rescanBtn, closeBtn)
    head.append(titleWrap, headActions)

    const toolbar = el('div', '', 'skillsModalToolbar')
    const searchWrap = el('label', '', 'skillsSearchBox')
    searchWrap.append(icon('searchLog', 14))
    const searchInput = el('input')
    searchInput.type = 'search'
    searchInput.placeholder = '搜索插件或技能名称…'
    searchInput.oninput = () => {
      query = searchInput.value.trim().toLowerCase()
      renderGrid()
    }
    searchWrap.append(searchInput)

    const filterGroup = el('div', '', 'skillsFilterPills')
    const filterButtons = []
    for (const [key, label] of [
      ['all', '全部'],
      ['enabled', '已启用'],
      ['disabled', '未启用'],
    ]) {
      const fb = btn(
        label,
        () => {
          stateFilter = key
          for (const [k, b] of filterButtons) b.setAttribute('aria-pressed', String(k === key))
          renderGrid()
        },
        'skillsFilterPill',
      )
      fb.setAttribute('aria-pressed', String(key === stateFilter))
      filterButtons.push([key, fb])
      filterGroup.append(fb)
    }

    const batchGroup = el('div', '', 'skillsBatchGroup')
    const enableAllBtn = btn('全部开启', () => setBatch(true), 'skillsTextBtn')
    const disableAllBtn = btn('全部关闭', () => setBatch(false), 'skillsTextBtn')
    batchGroup.append(enableAllBtn, disableAllBtn)

    toolbar.append(searchWrap, filterGroup, batchGroup)

    const body = el('div', '', 'skillsModalBody')
    const grid = el('div', '', 'skillsCardGrid')
    const empty = el('div', '', 'skillsEmptyState')
    body.append(grid, empty)

    dialog.append(head, toolbar, body)
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close()
    })
    dialog.addEventListener('close', () => dialog.remove())
    page.append(dialog)
    dialog.showModal()

    function updateHeader() {
      const enabledCount = allSkills.filter((n) => !disabledSet.has(n)).length
      countBadge.textContent = allSkills.length
        ? `已启用 ${enabledCount} / ${allSkills.length}`
        : '暂无技能'
      batchGroup.hidden = allSkills.length < 2
      enableAllBtn.disabled = busy || enabledCount === allSkills.length
      disableAllBtn.disabled = busy || enabledCount === 0
    }

    async function toggleSkill(name, enabled) {
      if (busy) return
      if (enabled) disabledSet.delete(name)
      else disabledSet.add(name)
      renderGrid()
      try {
        await api('skill-preference', { root: project, agent: id, skill: name, enabled })
      } catch (error) {
        if (enabled) disabledSet.add(name)
        else disabledSet.delete(name)
        report(error)
        if (dialog.isConnected) renderGrid()
      }
    }

    async function setBatch(enabled) {
      if (busy || !allSkills.length) return
      const targets = allSkills.filter((n) => (enabled ? disabledSet.has(n) : !disabledSet.has(n)))
      if (!targets.length) return
      busy = true
      updateHeader()
      try {
        for (const name of targets) {
          await api('skill-preference', { root: project, agent: id, skill: name, enabled })
          if (enabled) disabledSet.delete(name)
          else disabledSet.add(name)
        }
        report(enabled ? `已启用全部 ${allSkills.length} 个技能` : '已关闭全部技能')
      } catch (error) {
        report(error)
      } finally {
        busy = false
        if (dialog.isConnected) renderGrid()
      }
    }

    function renderGrid() {
      updateHeader()
      const filtered = allSkills.filter((name) => {
        if (query && !name.toLowerCase().includes(query)) return false
        const on = !disabledSet.has(name)
        if (stateFilter === 'enabled' && !on) return false
        if (stateFilter === 'disabled' && on) return false
        return true
      })
      grid.replaceChildren()
      empty.hidden = filtered.length > 0
      if (!filtered.length) {
        empty.replaceChildren(
          icon('skills', 24),
          el('strong', allSkills.length ? '没有匹配的技能' : '暂未检测到本地技能'),
          el(
            'small',
            allSkills.length
              ? '尝试调整搜索词或切换状态筛选'
              : '将含 SKILL.md 的技能目录放到该 CLI 配置目录或 ~/.agents/skills 下后点击重新扫描',
          ),
        )
        return
      }
      for (const name of filtered) {
        const enabled = !disabledSet.has(name)
        const card = el('label', '', 'skillCard' + (enabled ? ' enabled' : ''))
        const badge = el('span', '', 'skillCardIcon')
        badge.append(icon('skills', 15))
        const info = el('span', '', 'skillCardInfo')
        const title = el('strong', name)
        title.title = name
        info.append(title, el('small', enabled ? '已启用推荐' : '已关闭'))
        const toggle = el('input')
        toggle.type = 'checkbox'
        toggle.checked = enabled
        toggle.disabled = busy
        toggle.onchange = () => toggleSkill(name, toggle.checked)
        card.append(badge, info, toggle)
        grid.append(card)
      }
    }

    async function scan(force) {
      rescanBtn.disabled = true
      rescanBtn.classList.add('spinning')
      if (!allSkills.length) {
        grid.replaceChildren()
        empty.hidden = false
        empty.replaceChildren(el('small', '正在扫描本地技能…'))
      }
      try {
        const result = await api('agent-check', { root: project, agent: id, refresh: force })
        if (!dialog.isConnected) return
        allSkills = result.skills || []
        disabledSet = new Set(result.disabledSkills || [])
        renderGrid()
      } catch (error) {
        if (!dialog.isConnected) return
        if (!allSkills.length) {
          empty.hidden = false
          empty.replaceChildren(el('strong', '扫描失败'), el('small', error.message || '请稍后重试'))
        }
        report(error)
      } finally {
        rescanBtn.disabled = false
        rescanBtn.classList.remove('spinning')
      }
    }

    scan(false)
  }

  // Refresh a single account's quota & email in-place.
  async function syncSingleAccount(r, buttonEl) {
    if (syncingIds.has(r.agent)) return
    const seq=version
    syncingIds.add(r.agent)
    if (buttonEl) {
      buttonEl.disabled = true
      buttonEl.classList.add('spinning')
    }
    try {
      const data = await api('usage', {
        root: project,
        readingsOnly: true,
        refresh: r.agent,
        background: false,
      })
      syncingIds.delete(r.agent)
      if(seq!==version || page.hidden)return
      if(manager && manager.bindingRevision!==data.bindingRevision)return render()
      if(manager)mergeReadings(manager.resources,data.resources)
      if (!page.hidden && activeTab === 'accounts') drawAccounts()
    } catch (err) {
      report(err)
    } finally {
      syncingIds.delete(r.agent)
      if (buttonEl && buttonEl.isConnected) {
        buttonEl.disabled = false
        buttonEl.classList.remove('spinning')
      }
    }
  }

  // Refresh all measurable accounts in a specific CLI family.
  async function syncFamilyAccounts(group, buttonEl) {
    const targets = group.flatMap(r=>r.profiles||[r]).filter((r) => r.available && isMeasurable(r))
    if (!targets.length) return
    if (buttonEl) {
      buttonEl.disabled = true
      buttonEl.classList.add('spinning')
    }
    try {
      const queue = [...targets]
      const worker = async () => {
        while (queue.length && !page.hidden) {
          const item = queue.shift()
          await syncSingleAccount(item)
        }
      }
      await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker))
      report('已完成额度同步')
    } finally {
      if (buttonEl && buttonEl.isConnected) {
        buttonEl.disabled = false
        buttonEl.classList.remove('spinning')
      }
    }
  }

  // Build clean horizontal progress bars for an account's quota windows.
  function renderQuotaBars(r) {
    const wrap = el('div', '', 'accQuotaWrap')
    const list = canManage(r) ? sortWindows(freshWindows(r)) : []
    if (!list.length) {
      const msg = !r.available
        ? '未找到本地 CLI'
        : r.login === 'signed-out'
          ? canLogin(r) ? '需要登录' : '请检查账号凭据'
          : !isMeasurable(r)
            ? '仅统计 Token 用量'
            : syncingIds.has(r.agent) ? '正在读取额度…' : '暂未获取额度'
      wrap.append(el('div', msg, 'accQuotaEmpty'))
      return wrap
    }

    const groups = new Map()
    for (const w of list) {
      const gName = cleanGroupName(w.group)
      if (!groups.has(gName)) groups.set(gName, [])
      groups.get(gName).push(w)
    }

    // Compact rows compare the same periods without repeating headings.
    const periods = ['5h', 'weekly']
    const comparable = groups.size > 1 && [...groups].every(([name, wins]) =>
      name && wins.every(w => periods.includes(classifyWindow(w))) &&
      new Set(wins.map(classifyWindow)).size === wins.length)
    if (comparable) wrap.classList.add('quotaRows')
    for (const [gName, wins] of groups) {
      const block = el('div', '', 'accQuotaGroup')
      if (gName && (groups.size > 1 || r.protocol === 'antigravity')) {
        block.append(el('div', gName, 'accQuotaGroupTitle'))
      }
      const grid = el('div', '', 'accBarGrid' + (!comparable && wins.length === 1 ? ' single' : ''))
      const cells = comparable ? periods.map(kind => wins.find(w => classifyWindow(w) === kind) || {window:kind, missing:true}) : wins
      for (const w of cells) {
        const item = el('div', '', 'accBarItem')
        item.dataset.period = classifyWindow(w)
        const state = quotaState(w.remaining)
        const head = el('div', '', 'accBarHead')
        head.append(el('span', comparable ? windowLabel(w) : shortWindowLabel(w), 'accBarLabel'))
        if (w.missing) {
          const missing = el('span', '—', 'accMissingWindow')
          missing.title = '暂无额度读数'
          head.append(missing)
          item.append(head)
          grid.append(item)
          continue
        }
        const valText = Number.isFinite(w.remaining)
          ? Math.round(w.remaining) + '%'
          : fmt(w.count) + ' 次'
        const valEl = el('strong', valText, 'accBarVal')
        valEl.dataset.state = state
        if (comparable) {
          item.setAttribute('role','group')
          item.setAttribute('aria-label', `${gName}，${windowLabel(w)}剩余 ${valText}`)
        }
        head.append(valEl)
        item.append(head)

        if (Number.isFinite(w.remaining)) {
          const track = el('div', '', 'accBarTrack')
          const fill = el('div', '', 'accBarFill')
          fill.style.width = Math.max(0, Math.min(100, w.remaining)) + '%'
          fill.dataset.state = state
          track.append(fill)
          item.append(track)
        }

        const resetStr = w.reset
          ? formatResetRelative(w.reset).replace(/重置$/, '') + '重置'
          : w.resetLabel
            ? w.resetLabel
            : !comparable && Number.isFinite(w.remaining) && w.remaining >= 99.9
              ? '已满额'
              : ''
        if (resetStr) {
          const detail = w.reset ? formatDateTime(w.reset) + ' 重置' : resetStr
          const sub = el('span', resetStr, 'accBarReset')
          if (comparable) {
            item.tabIndex = 0
            item.setAttribute('aria-description', detail)
            if (w.reset) sub.append(el('span', formatDateTime(w.reset)))
          } else if (w.reset) sub.title = windowLabel(w) + ' · ' + detail
          item.append(sub)
        }
        grid.append(item)
      }
      block.append(grid)
      wrap.append(block)
    }
    return wrap
  }

  const hasRelay = r => (r.profiles||[r]).some(p=>manager.settings.relay?.[p.agent]===true)
  const isPreferred = r => (r.profiles||[r]).some(p=>manager.settings.accountPolicy?.[p.family]?.default===p.agent)
  function cliOptions(r) {
    const items = [['refresh', '重新检测 CLI', () => accounts.detect(r.agent, 'refresh')]]
    if (window.fugueDesktop?.chooseCLI)
      items.push(['reveal', '选择 CLI 位置', () => accounts.detect(r.protocol || r.agent, 'choose')])
    return ['terminal', 'CLI 设置', items]
  }

  function buildMoreMenu(r, group, compact, empty) {
    const id = r.agent
    const proto = r.protocol || id
    const settings = []
    const nativeLogin = ['codebuddy', 'cursoragent'].includes(proto) && !accounts.profile(id)?.keyProfile
    const actions = []
    if (compact && !empty && r.available && r.login !== 'signed-out' && isMeasurable(r))
      actions.push(['refresh','同步额度',()=>syncSingleAccount(r)])
    if (compact && canManage(r) && withSkills(r))
      actions.push(['skills','插件与技能',()=>openSkillsModal(r)])

    if (canManage(r) && group.length > 1) {
      const isDefault = isPreferred(r)
      const eligible=(r.profiles||[r]).filter(p=>manager.settings.pool?.includes(p.agent)||manager.owner===p.agent)
      const included=eligible.length>0
      if (included || isDefault) {
        settings.push([
          isDefault ? 'passed' : 'pin',
          isDefault ? '取消默认账号' : '设为默认账号',
          () => changeAccount('account-policy', eligible.some(p=>p.agent===id)?id:eligible[0]?.agent||id, { preferred: !isDefault }),
        ])
      }
    }

    const relay = hasRelay(r)
    if (relay || canManage(r)) {
      actions.push([
        'accountSwitch',
        relay ? '关闭自动接力' : '开启自动接力',
        async () => {
          await changeAccount('relay-member', id, { enabled: !relay })
          report(agentLabel(id) + (relay ? ' 已退出自动接力' : ' 已加入自动接力名单'))
        },
      ])
    }

    if (canManage(r)) {
      actions.push([
        'trend',
        '查看使用趋势',
        () => openTrendsFor(id),
      ])
    }

    if (
      canManage(r) &&
      (nativeLogin || ['codex', 'claude', 'pi', 'opencode'].includes(proto)) &&
      r.login === 'ready'
    ) {
      settings.push([
        'accountLogin',
        '重新登录',
        async () => {
          await accounts.login(id, entry)
        },
      ])
    }

    if (canManage(r) && ['codebuddy', 'cursoragent'].includes(proto)) {
      const link =
        proto === 'cursoragent'
          ? 'https://grok.com/dashboard/usage'
          : accounts.profile(id)?.region === 'intl'
            ? 'https://www.codebuddy.ai/profile'
            : 'https://www.workbuddy.cn/docs/workbuddy/Usage'
      actions.push([
        'external',
        '查看官方用量',
        () =>
          window.fugueDesktop?.openLink
            ? window.fugueDesktop.openLink(link)
            : window.open(link, '_blank', 'noopener'),
      ])
    }

    if (r.verifiedAccount) settings.unshift(['edit',r.nickname?'修改账号备注':'添加账号备注',()=>accounts.note(id,r.nickname)])
    if (!r.profiles && accounts.profile(id) && id !== proto) {
      if (!r.verifiedAccount) settings.unshift(['edit', '修改昵称', () => accounts.rename(id)])
      settings.push(['trash', '移除账号', () => accounts.remove(id)])
    }
    if (settings.length === 1) actions.push(settings[0])
    else if (settings.length) actions.push(['sliders', '账号设置', settings])
    if (!compact) actions.push(cliOptions(r))

    return actions.length ? actionMenu('更多操作', actions, report) : null
  }

  // Render an account card (used for both Level 1 single-account CLI and Level 2 multi-account grid).
  function renderAccountCard(r, group, { isGrid = false } = {}) {
    const id = r.agent
    const proto = r.protocol || id
    const isActive = id === accounts.active()
    const isDefault = group.length > 1 && isPreferred(r)
    const isRelay = hasRelay(r)
    const email = accountIdentity(r)
    const planLabel = formatPlanLabel(r.plan)
    const syncTs = lastSyncAt(r)
    const stale = isStaleReading(r)

    const card = el(
      'article',
      '',
      'accCard' + (isGrid ? ' gridCard' : ' singleCard') + (isActive ? ' active' : ''),
    )
    card.dataset.agent = id
    if (!r.available) card.dataset.missing = proto

    // 1. Header: Icon (on Level 1 single card) + Nickname + Right Status Badge
    const head = el('div', '', 'accCardHead')
    const titleBox = el('div', '', 'accCardTitleBox')
    if (!isGrid) titleBox.append(mark(id))
    const label=shortAccountName(r,agentLabel)
    const useEmail=isGrid && email && canManage(r) && !r.nickname && /^Codex(?:\s*\d+)?$/i.test(label)
    if(!useEmail){
      const nameEl=el('strong',label,'accCardName')
      nameEl.title=agentLabel(id)
      titleBox.append(nameEl)
    }

    let statusText = '就绪'
    let statusTone = 'ready'
    if (r.waiting?.length) {
      statusText = '等待额度'
      statusTone = 'warn'
    } else if (isActive) {
      statusText = '当前使用'
      statusTone = 'active'
    }
    const statusPill = el('span', statusText, 'accStatusPill')
    statusPill.dataset.tone = statusTone
    head.append(titleBox)
    const disconnected=!r.available||r.login==='signed-out'
    if (!disconnected && (!isGrid || statusTone==='warn')) head.append(statusPill)
    const identity = isGrid ? el('div','','accountIdentity') : card
    if (isGrid) card.append(identity)
    identity.append(head)

    // 2. Identity (Email) + Tags (Plan, Region, Default, Relay, Shared)
    const meta = el('div', '', 'accCardMeta')
    if (email && canManage(r)) {
      const emailBtn = btn('', () => copyIdentity(email), 'accEmailBtn', email+' · 点击复制邮箱')
      emailBtn.append(el('span', email), icon('copy', 12))
      if(useEmail)titleBox.append(emailBtn)
      else meta.append(emailBtn)
    }

    const tags = el('div', '', 'accTagRow')
    if (planLabel && r.available && r.login !== 'signed-out') {
      const planPill = el('span', planLabel, 'accPill plan')
      planPill.title = '当前订阅套餐 / 认证方式'
      tags.append(planPill)
    }
    if (proto === 'codebuddy' && r.region) {
      tags.append(el('span', r.region === 'intl' ? '国际版' : '国内版', 'accPill subtle'))
    }
    if (isDefault) tags.append(el('span', '默认', 'accPill subtle'))
    if (isRelay && !disconnected) tags.append(el('span', '自动接力', 'accPill relay'))
    if (!r.profiles && r.sharedWith?.length) {
      const peers = r.sharedWith.map((x) => agentLabel(x)).join('、')
      const sharedPill = el('span', '共享额度', 'accPill warn')
      sharedPill.title = `与 ${peers} 共用额度上限`
      tags.append(sharedPill)
    }
    if (isGrid && !disconnected && r.week > 0) {
      const recent = el('span', '7 天 ' + fmtCompact(r.week), 'accWeekStat')
      recent.title = '近 7 天消耗 ' + fmt(r.week) + ' Tokens'
      tags.append(recent)
    }
    if (tags.childElementCount) {
      if (!isGrid && tags.childElementCount === 1 && tags.firstChild.classList.contains('relay') && !meta.childElementCount) titleBox.append(tags)
      else meta.append(tags)
    }
    if (meta.childElementCount) identity.append(meta)

    // 3. Quota Progress Bars
    const quota=renderQuotaBars(r)
    const empty=!!quota.querySelector('.accQuotaEmpty')
    if(isGrid && empty){
      card.classList.add('noReading')
      identity.append(quota)
    }else card.append(quota)

    // Standalone cards share one footer for recent usage and sync information.
    const infoBar = el('div', '', 'accFootStats')
    const actions = el('div', '', 'accFootActions')
    const weekTokens = r.week != null ? `近 7 天 ${fmtCompact(r.week)} Tokens` : '近 7 天暂无用量'
    const weekSpan = el('span', weekTokens, 'accWeekStat')
    if (r.week != null) weekSpan.title = `近 7 天消耗 ${fmt(r.week)} Tokens`
    if (!isGrid) infoBar.append(weekSpan)
    if (canManage(r)) {
      const reset = earliestReset(r)
      const reminder = (r.profiles||[r]).map(p=>p.reminder).filter(Boolean).sort((a,b)=>a-b)[0]
      if (reset || reminder) {
        const title = reminder ? '取消重置提醒' : '开启重置提醒'
        const bell = btn(
          '',
          () => changeAccount('quota-reminder', id, { at: reminder ? null : reset }),
          'accMiniIconBtn quotaBell',
          title + ' · ' + formatDateTime(reminder || reset),
        )
        bell.setAttribute('aria-pressed', String(!!reminder))
        bell.setAttribute('aria-label', title)
        bell.append(icon('bell', 14))
        if (isGrid) actions.append(bell)
        else head.append(bell)
      }
    }

    if (r.waiting?.length) {
      const waitBox = el('details', '', 'accWaitBox')
      waitBox.append(el('summary', `${r.waiting.length} 个任务等待额度恢复`))
      for (const task of r.waiting) {
        const line = el('div', '', 'waitingRun')
        line.append(btn(task.title, () => openRun(task.id), 'textButton'))
        if (r.waiting.length > 1) {
          line.append(
            btn(
              task.priority ? '取消优先' : '优先恢复',
              async () => {
                await api('quota-wait', { id: task.id, op: 'priority' })
                await render()
              },
              'textButton',
            ),
          )
        }
        waitBox.append(line)
      }
      card.append(waitBox)
    }

    // 5. Footer: Sync timestamp + Direct Actions
    const foot = el('div', '', 'accCardFoot')
    if (!empty && syncTs) {
      const syncLabel=(stale?'缓存 · ':'')+formatSyncTime(syncTs)
      const syncNote=el('span',syncLabel,'accSyncNote'+(stale?' stale':''))
      syncNote.title='上次读数：'+formatDateTime(syncTs)
      if (!isGrid) infoBar.append(syncNote)
      else if (stale) identity.append(syncNote)
      else quota.title=syncNote.title
    }
    if (!isGrid) foot.append(infoBar)

    if (!isGrid && canManage(r) && withSkills(r)) {
      const skillsBtn = btn('', () => openSkillsModal(r), 'accFootBtn', '管理插件与技能')
      skillsBtn.append(icon('skills', 14), el('span', '技能'))
      actions.append(skillsBtn)
    }
    if (!r.available) {
      const detect=btn('',async()=>{
        detect.disabled=true
        try{await accounts.detect(id,'refresh')}finally{detect.disabled=false}
      },'accFootBtn','重新检测 '+label+' 的 CLI')
      detect.append(icon('refresh',14),el('span','重新检测'))
      actions.append(detect)
    }
    if ((!isGrid || empty) && !disconnected && isMeasurable(r)) {
      const syncBtn = btn('', () => syncSingleAccount(r, syncBtn), 'accFootBtn', '刷新此账号额度')
      syncBtn.append(icon('refresh', 14), el('span', '同步'))
      if (syncingIds.has(id)) {
        syncBtn.disabled = true
        syncBtn.classList.add('spinning')
      }
      actions.append(syncBtn)
    }
    if (r.available && r.login === 'signed-out' && canLogin(r)) {
      const loginBtn = accountAction('accSwitchBtn warnLogin', () => ['accountLogin', '重新登录'], (b) =>
        accounts.login(id, b),
      )
      loginBtn.classList.remove('uiIconButton')
      loginBtn.textContent = '重新登录'
      actions.append(loginBtn)
    } else if (canManage(r) && !isActive) {
      const switchBtn = btn(
        '切换',
        async () => {
          switchBtn.disabled = true
          try {
            await accounts.switch(id)
            if (!page.hidden) drawAccounts()
          } finally {
            if (switchBtn.isConnected) switchBtn.disabled = false
          }
        },
        'accSwitchBtn',
        '切换工作区至 ' + agentLabel(id),
      )
      actions.append(switchBtn)
    }
    if (repair.name === id && typeof repair.retry === 'function') {
      actions.append(
        btn(
          '重试',
          () => {
            close()
            return repair.retry()
          },
          'accSwitchBtn',
        ),
      )
    }

    if (isGrid && statusTone === 'active' && !empty) {
      statusPill.prepend(icon('check', 14))
      actions.append(statusPill)
    }
    const menu = buildMoreMenu(r, group, isGrid, empty)
    if (menu) actions.append(menu)
    foot.append(actions)
    card.append(foot)

    return card
  }

  // Render Level 1 collapsed CLI summary card for a multi-account CLI.
  function renderFamilySummaryCard(family, group) {
    const activeId = accounts.active()
    const activeItem = group.find((r) => r.agent === activeId)
    const primary = activeItem || group.find((r) => isPreferred(r)) || group[0]

    const readyList = group.filter((r) => canManage(r))
    const signedOutCount = group.filter((r) => r.available && r.login === 'signed-out').length
    const waitingCount = group.reduce((n, r) => n + (r.waiting?.length || 0), 0)
    const bestH5 = readyList
      .map((r) => windowRemaining(r, '5h'))
      .filter(Number.isFinite)
      .sort((a, b) => b - a)[0]
    const bestWeekly = readyList
      .map((r) => windowRemaining(r, 'weekly'))
      .filter(Number.isFinite)
      .sort((a, b) => b - a)[0]
    const plans = [...new Set(readyList.map((r) => formatPlanLabel(r.plan)).filter(Boolean))]
    const totalWeek = group.reduce((sum, r) => sum + (r.week || 0), 0)

    const card = el(
      'button',
      '',
      'cliSummaryCard' + (activeItem ? ' hasActive' : ''),
    )
    card.type = 'button'
    card.onclick = () => {
      selectedFamily = family
      filterQuery = ''
      filterStatus = 'all'
      sortBy = 'default'
      drawAccounts()
      page.querySelector('.prefsMain')?.scrollTo({ top: 0 })
    }

    // Header row
    const top = el('div', '', 'cliSummaryHead')
    const left = el('div', '', 'cliSummaryTitle')
    left.append(mark(primary.agent), el('strong', familyTitle(family, group)))
    left.append(el('span', `${group.length} 个账号`, 'cliCountPill'))
    for (const p of plans.slice(0, 2)) {
      left.append(el('span', p, 'accPill plan'))
    }
    const right = el('span', '', 'cliSummaryEnter')
    right.append(el('span', '管理账号'), icon('right', 15))
    top.append(left, right)
    card.append(top)

    // Active / primary preview line
    const sub = el('div', '', 'cliSummarySub')
    const leadTag = activeItem ? '当前使用' : isPreferred(primary) ? '默认账号' : '主账号'
    const leadEmail = accountIdentity(primary)
    sub.append(
      el('span', leadTag, 'cliLeadTag' + (activeItem ? ' active' : '')),
      el('strong', shortAccountName(primary, agentLabel)),
    )
    if (leadEmail) sub.append(el('span', leadEmail, 'cliLeadEmail'))
    card.append(sub)

    // Quota & Health summary strip
    const metrics = el('div', '', 'cliSummaryMetrics')
    const availChip = el('span', `可用 ${readyList.length} / ${group.length}`, 'cliMetricChip')
    metrics.append(availChip)

    if (Number.isFinite(bestH5)) {
      const chip = el('span', `最高 5H ${Math.round(bestH5)}%`, 'cliMetricChip')
      chip.dataset.state = quotaState(bestH5)
      metrics.append(chip)
    }
    if (Number.isFinite(bestWeekly)) {
      const chip = el('span', `最高每周 ${Math.round(bestWeekly)}%`, 'cliMetricChip')
      chip.dataset.state = quotaState(bestWeekly)
      metrics.append(chip)
    }
    if (totalWeek > 0) {
      metrics.append(el('span', `近 7 天 ${fmtCompact(totalWeek)} Tokens`, 'cliMetricChip muted'))
    }
    if (waitingCount > 0) {
      const wChip = el('span', `${waitingCount} 个任务等待额度`, 'cliMetricChip warn')
      metrics.append(wChip)
    }
    if (signedOutCount > 0) {
      const sChip = el('span', `${signedOutCount} 个未登录`, 'cliMetricChip warn')
      metrics.append(sChip)
    }
    card.append(metrics)

    return card
  }

  // Render an uninstalled / unconnected CLI row inside the collapsible catalog.
  function renderCatalogRow(r) {
    const id = r.agent
    const proto = r.protocol || id
    const en = document.documentElement.lang === 'en'
    const row = el('div', '', 'catalogRow')
    if (!r.available) row.dataset.missing = proto

    const left = el('div', '', 'catalogLeft')
    left.append(mark(id))
    const copy = el('div', '', 'catalogCopy')
    copy.append(el('strong', agentLabel(id)))
    copy.append(
      el(
        'small',
        !r.available ? '未检测到本地 CLI' : r.login === 'signed-out' ? '已安装，需登录' : '未配置',
      ),
    )
    left.append(copy)

    const tools = el('div', '', 'catalogActions')
    let manual = false
    if (!r.available) {
      const installable =
        window.fugueDesktop?.installCLI &&
        ['codex', 'claude', 'antigravity', 'cursoragent', 'codebuddy'].includes(proto)
      const connectBtn = btn(
        installable ? '检测并接入' : '连接',
        async () => {
          connectBtn.disabled = true
          try {
            if (manual) return await accounts.detect(proto, 'choose', connectBtn)
            connectBtn.textContent = en ? 'Detecting…' : '检测中…'
            const { found } = await api('discover-cli', { agents: [proto], force: true })
            if (!row.isConnected) return
            if (found.includes(proto)) return await accounts.detect(proto, 'connect', connectBtn)
            if (installable) {
              if (!confirm('未检测到 ' + agentLabel(proto) + ' CLI，是否安装后继续接入？')) return
              connectBtn.textContent = en ? 'Installing…' : '安装中…'
              return await accounts.detect(proto, 'install', connectBtn)
            }
            manual = !!window.fugueDesktop?.chooseCLI
            if (!manual) throw Error('未检测到 CLI，请安装后重试。')
            connectBtn.textContent = '选择位置'
          } finally {
            if (connectBtn.isConnected) {
              connectBtn.disabled = false
              if (!manual) connectBtn.textContent = installable ? '检测并接入' : '连接'
            }
          }
        },
        'accFootBtn',
      )
      tools.append(connectBtn)
      if (window.fugueDesktop?.chooseCLI) {
        tools.append(
          btn('选择路径', () => accounts.detect(proto, 'choose'), 'accTextLink'),
        )
      }
    } else if (canLogin(r)) {
      const loginBtn = btn(
        '登录',
        async () => {
          loginBtn.disabled = true
          try {
            await accounts.login(id, loginBtn)
          } finally {
            if (loginBtn.isConnected) loginBtn.disabled = false
          }
        },
        'accSwitchBtn',
      )
      tools.append(loginBtn)
    }
    row.append(left, tools)
    return row
  }

  function statsController(view) {
    if (!statsApi) statsApi = statisticsPanel(view, api, () => document.documentElement.lang === 'en', breakdown,
      () => accountRows(manager.resources, accounts.active(), manager.settings))
    return statsApi
  }

  function openTrendsFor(agentId) {
    activeTab = 'stats'
    const main = page.querySelector('.prefsMain')
    const section = page.querySelector('#prefs-accounts')
    const statsView = page.querySelector('#prefs-stats')
    const quotaTab = page.querySelector('[data-tab="accounts"]')
    const trendsTab = page.querySelector('[data-tab="stats"]')
    if (!section || !statsView) return
    clearTimeout(expiry)
    section.hidden = true
    statsView.hidden = false
    quotaTab?.removeAttribute('aria-current')
    trendsTab?.setAttribute('aria-current', 'page')
    if (main) main.scrollTop = 0
    statsController(statsView).load(agentId ? {agent:agentId,scope:'',model:''} : undefined)
  }

  function groupBrands(resources) {
    const brands = new Map()
    for (const item of resources) {
      const key = item.family || item.protocol || item.agent
      if (!brands.has(key)) brands.set(key, [])
      brands.get(key).push(item)
    }
    for (const group of brands.values()) {
      for (const r of group) r.multiple = group.length > 1
    }
    return brands
  }

  // A login probe must not depend on the card being rendered. Unknown logins
  // start in the catalog, and a native account may also be inside a family.
  function checkLogins(data) {
    for (const r of data.resources) {
      const proto = r.protocol || r.agent
      if (!r.available || !r.canCheckLogin || !canLogin(r) || r._identityChecked) continue
      const native = ['codebuddy', 'cursoragent'].includes(proto)
      if (!native && r.login !== 'unknown' && !(repair.detect && ['codex','claude'].includes(proto))) continue
      r._identityChecked = true
      const previous = r.login
      api('login-status', {root: project, agent: r.agent}).then(({status,name,email,plan})=>{
        if (manager !== data || root() !== project || page.hidden || r.login !== previous) return
        if (email || name) r.email = email || name
        if (plan) r.plan = plan
        if (['ready','signed-out'].includes(status)) r.login = status
        if (r.login === previous && !email && !name && !plan) return
        afterMenu(page, ()=>{
          if (manager === data && !page.hidden && activeTab === 'accounts') drawAccounts()
        })
      }).catch(()=>{})
    }
  }

  // Draw Level 1 or Level 2 inside #prefs-accounts without rebuilding the outer shell.
  function drawAccounts() {
    const section = page.querySelector('#prefs-accounts')
    if (!section || !manager) return
    const main = page.querySelector('.prefsMain')
    const prevScroll = main?.scrollTop || 0
    const { resources, settings } = manager
    checkLogins(manager)
    const brands = groupBrands(accountRows(resources,accounts.active(),settings))

    if (selectedFamily && !brands.has(selectedFamily)) selectedFamily = null

    section.replaceChildren()

    if (selectedFamily) {
      const group = brands.get(selectedFamily)
      const proto = group[0]?.protocol || selectedFamily

      // Level 2 Header
      const header = el('div', '', 'usageHeaderRow level2Header')
      const left = el('div', '', 'level2TitleGroup')
      const backBtn = btn(
        '',
        () => {
          selectedFamily = null
          drawAccounts()
          if (main) main.scrollTop = 0
        },
        'level2BackBtn',
        '返回账号管理',
      )
      backBtn.setAttribute('aria-label',backBtn.title)
      backBtn.append(icon('back', 17))
      const titleBadge = el('div', '', 'level2CliHeading')
      titleBadge.append(
        mark(group[0].agent),
        el('h2', familyTitle(selectedFamily, group)),
        el('span', String(group.length), 'cliCountPill'),
      )
      left.append(backBtn, titleBadge)

      const right = el('div', '', 'level2Actions')
      if (group.length > 1) {
        const ready = group.filter(canManage)
        const policy = !!settings.accountPolicy?.[selectedFamily]?.auto
        const options = [[policy ? 'check' : 'sliders', policy ? '取消优先高额度' : '优先高额度', () =>
          changeAccount('account-policy', group[0].agent, { auto: !policy })]]
        if (ready.length >= 2) {
          const enabled = ready.every(hasRelay)
          const target = project
          options.push(['accountSwitch', enabled ? '关闭全部接力' : '开启全部接力', async () => {
            try {
              for (const row of ready) {
                if (hasRelay(row) !== enabled) continue
                await api('relay-member', {root:target, agent:row.agent, enabled:!enabled})
              }
              report(enabled ? '已关闭全部接力' : '已开启全部接力')
            } finally {
              if (!page.hidden && target===project) await render()
            }
          }])
        }
        options.push(cliOptions(group[0]))
        const policies = actionMenu('账号与 CLI 设置', options, report, 'sliders')
        if (policy) policies.classList.add('preferQuota')
        right.append(policies)
      }

      if (group.some((r) => r.available && isMeasurable(r))) {
        const syncAllBtn = btn('', () => syncFamilyAccounts(group, syncAllBtn), 'accHeaderBtn', '同步全部账号额度')
        syncAllBtn.setAttribute('aria-label',syncAllBtn.title)
        syncAllBtn.append(icon('refresh', 16))
        right.append(syncAllBtn)
      }

      const addBtn = btn('添加账号', () => accounts.add(proto), 'addAccount')
      addBtn.prepend(icon('plus', 15))
      right.append(addBtn)
      header.append(left, right)
      section.append(header)
      // Compact Toolbar: Search + Simple Filter Pills + Sort
      const toolbar = el('div', '', 'level2Toolbar')
      const searchBox = el('label', '', 'level2Search')
      searchBox.append(icon('searchLog', 14))
      const searchInput = el('input')
      searchInput.type = 'search'
      searchInput.placeholder = '搜索邮箱、昵称或套餐…'
      searchInput.value = filterQuery
      searchInput.oninput = () => {
        filterQuery = searchInput.value
        renderCards()
      }
      searchBox.append(searchInput)

      const filterBar = el('div', '', 'level2FilterBar')
      const filterBtns = []
      for (const [k, text] of [
        ['all', '全部'],
        ['ready', '可用'],
        ['low', '偏低'],
        ['relay', '接力'],
      ]) {
        const fb = btn(
          text,
          () => {
            filterStatus = k
            for (const [key, b] of filterBtns) b.setAttribute('aria-pressed', String(key === k))
            renderCards()
          },
          'level2FilterPill',
        )
        fb.setAttribute('aria-pressed', String(k === filterStatus))
        filterBtns.push([k, fb])
        filterBar.append(fb)
      }

      const sortSelect = el('select', '', 'level2Sort')
      sortSelect.setAttribute('aria-label', '排序方式')
      for (const [val, label] of [
        ['default', '排序：默认'],
        ['h5', '排序：5H 剩余最高'],
        ['weekly', '排序：每周剩余最高'],
        ['reset', '排序：最快重置'],
      ]) {
        sortSelect.add(new Option(label, val))
      }
      sortSelect.value = sortBy
      sortSelect.onchange = () => {
        sortBy = sortSelect.value
        renderCards()
      }

      toolbar.append(searchBox, filterBar, sortSelect)
      if(group.length>3 || filterQuery || filterStatus!=='all' || sortBy!=='default')section.append(toolbar)

      const activeChips = el('div', '', 'level2ActiveChips')
      const grid = el('div', '', 'accountCardGrid')
      section.append(activeChips, grid)

      function renderCards() {
        activeChips.replaceChildren()
        const q = filterQuery.trim().toLowerCase()
        if (q) {
          const chip = btn('', () => {
            filterQuery = ''
            searchInput.value = ''
            renderCards()
          }, 'filterChip')
          chip.append(el('span', '搜索：' + filterQuery.trim()), icon('close', 12))
          activeChips.append(chip)
        }
        activeChips.hidden = !activeChips.childElementCount

        let list = group.filter((r) => {
          if (q) {
            const hay = [
              agentLabel(r.agent),
              shortAccountName(r, agentLabel), ...(r.profiles||[]).map(p=>agentLabel(p.agent)),
              accountIdentity(r),
              formatPlanLabel(r.plan),
            ]
              .join(' ')
              .toLowerCase()
            if (!hay.includes(q)) return false
          }
          if (filterStatus === 'ready') return canManage(r)
          if (filterStatus === 'low') {
            const worst = worstRemaining(r)
            return r.login === 'signed-out' || (worst != null && worst <= 35)
          }
          if (filterStatus === 'relay') return hasRelay(r)
          return true
        })

        if (sortBy === 'h5') {
          list = [...list].sort(
            (a, b) => (windowRemaining(b, '5h') ?? -1) - (windowRemaining(a, '5h') ?? -1),
          )
        } else if (sortBy === 'weekly') {
          list = [...list].sort(
            (a, b) => (windowRemaining(b, 'weekly') ?? -1) - (windowRemaining(a, 'weekly') ?? -1),
          )
        } else if (sortBy === 'reset') {
          list = [...list].sort(
            (a, b) => (earliestReset(a) ?? Infinity) - (earliestReset(b) ?? Infinity),
          )
        }

        grid.replaceChildren()
        if (!list.length) {
          const empty = el('div', '', 'gridEmptyState')
          empty.append(
            el('strong', '没有匹配的账号'),
            el('small', '尝试清除搜索词或切换状态筛选'),
          )
          grid.append(empty)
          return
        }
        for (const r of list) {
          grid.append(renderAccountCard(r, group, { isGrid: true }))
        }
      }

      renderCards()
      if (main) main.scrollTop = prevScroll
      return
    }

    // Level 1: Overview
    const top = el('div', '', 'usageTop usageHeaderRow')
    top.append(el('h2', '账号管理'))
    const headerActions = el('div', '', 'accountControls')
    const refreshBtn = btn(
      '',
      async () => {
        refreshBtn.disabled = true
        try {
          await render({ manual: true })
        } finally {
          if (refreshBtn.isConnected) refreshBtn.disabled = false
        }
      },
      'refreshControl',
      '重新检测并刷新全部额度',
    )
    refreshBtn.setAttribute('aria-label', refreshBtn.title)
    refreshBtn.append(icon('refresh', 17))
    const addBtn = btn('添加账号', () => accounts.add(), 'addAccount')
    addBtn.prepend(icon('plus', 15))
    headerActions.append(refreshBtn, addBtn)
    top.append(headerActions)
    section.append(top)

    // Relay onboarding review prompt (if pending)
    const review = accountRows(resources.filter(
      (r) => manager.relayReview?.includes(r.agent) && r.available && r.login !== 'signed-out',
    ),accounts.active())
    if (review.length) {
      const box = el('div', '', 'relayReview')
      const choices = el('div')
      const selected = new Set()
      for (const { agent } of review) {
        const check = el('input')
        check.type = 'checkbox'
        const label = el('label', agentLabel(agent))
        label.prepend(check)
        check.onchange = () => {
          if (check.checked) selected.add(agent)
          else selected.delete(agent)
          save.disabled = !selected.size
        }
        choices.append(label)
      }
      const finish = async (enabled) => {
        box.inert = true
        try {
          await api('relay-review', { root: project, enabled })
          if (box.isConnected) await render()
        } finally {
          box.inert = false
        }
      }
      const save = btn('启用所选', () => finish([...selected]), 'primary')
      save.disabled = true
      const actions = el('div')
      actions.append(btn('暂不开启', () => finish([])), save)
      box.append(
        el('strong', '哪些已有账号可以自动接力？'),
        el('span', '额度不足时，所选账号可接收所有项目的任务上下文和代码。之后可在账号菜单中更改。'),
        choices,
        actions,
      )
      section.append(box)
    }

    const connectedList = el('div', '', 'connectedCliList')
    const catalog = el('details', '', 'accountCatalog')
    const summary = el('summary')
    const moreCount = el('span')
    summary.append(icon('right', 15), el('strong', '接入更多 Agent'), moreCount)
    const moreBody = el('div', '', 'catalogGrid')
    catalog.append(summary, moreBody)

    let missingCount = 0
    for (const [family, group] of brands) {
      const isConnected = group.some((r) => canManage(r) || r.waiting?.length)
      if (isConnected) {
        if (group.length > 1) {
          connectedList.append(renderFamilySummaryCard(family, group))
        } else {
          connectedList.append(renderAccountCard(group[0], group, { isGrid: false }))
        }
      } else {
        for (const r of group) {
          moreBody.append(renderCatalogRow(r))
          missingCount++
        }
      }
    }

    connectedList.hidden = !connectedList.childElementCount
    catalog.hidden = !missingCount
    moreCount.textContent = String(missingCount)
    catalog.open =
      showMore ||
      connectedList.hidden ||
      !!repair.detect ||
      (repair.name && moreBody.querySelector(`[data-missing="${repair.name}"]`) != null)
    catalog.ontoggle = () => {
      if (catalog.isConnected) showMore = catalog.open
    }

    section.append(connectedList, catalog)
    if (main) main.scrollTop = prevScroll
  }

  function scheduleExpiry() {
    clearTimeout(expiry)
    if (!manager?.resources) return
    const times = manager.resources.flatMap((r) =>
      freshWindows(r).map((w) => Math.min(w.at + 86400000, w.reset || Infinity)),
    )
    if (times.length) {
      expiry = setTimeout(() => {
        if (!page.hidden && activeTab === 'accounts') render().catch(report)
      }, Math.max(50, Math.min(...times) - Date.now() + 50))
    }
  }

  async function render(options = {}) {
    clearTimeout(expiry)
    const seq = ++version
    if (options.manual) {
      const missingAgents = [...page.querySelectorAll('[data-missing]')].map(
        (e) => e.dataset.missing,
      )
      if (missingAgents.length) {
        await api('discover-cli', { agents: [...new Set(missingAgents)], force: true })
      }
    }
    const data = await api('usage', { root: project, ...options })
    if (root() !== project || seq !== version || page.hidden) return
    manager = data
    updateClientQuotaSnapshots(data.resources)
    scheduleExpiry()

    // Build outer shell once per open()
    if (!page.querySelector('.prefsSide')) {
      const side = el('nav', '', 'prefsSide')
      const main = el('div', '', 'prefsMain')
      const section = el('div', '', 'prefsSection')
      section.id = 'prefs-accounts'
      const statsView = el('section', '', 'prefsSection')
      statsView.id = 'prefs-stats'
      statsView.hidden = true
      const ledgerView = el('section', '', 'prefsSection')
      ledgerView.id = 'prefs-ledger'
      ledgerView.hidden = true
      main.append(section, statsView, ledgerView)

      const back = btn('', close, 'prefsBack usageBack', '返回工作区')
      back.setAttribute('aria-label', '返回工作区')
      back.append(icon('back', 17), el('span', '返回工作区'))
      side.append(back, el('h1', '用量与额度'))

      const positions = new Map()
      let ledgerScope = 'project'
      let ledgerFilter = 'all'
      const fmtDuration = (ms) => {
        if (!Number.isFinite(ms) || ms <= 0) return '—'
        const sec = Math.round(ms / 1000)
        if (sec < 60) return `${sec}秒`
        const totalMin = Math.floor(sec / 60), remSec = sec % 60
        if (totalMin < 60) return remSec ? `${totalMin}分${remSec}秒` : `${totalMin}分`
        const totalHr = Math.floor(totalMin / 60), remMin = totalMin % 60
        if (totalHr < 24) return remMin ? `${totalHr}小时${remMin}分` : `${totalHr}小时`
        const days = Math.floor(totalHr / 24), remHr = totalHr % 24
        return remHr ? `${days}天${remHr}小时` : `${days}天`
      }
      const fmtLedgerDate = (ts) => {
        if (!Number.isFinite(ts) || ts <= 0) return ''
        const d = new Date(ts), now = new Date()
        const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
        const pad = (n) => String(n).padStart(2, '0')
        if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`
        if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`
        return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
      }
      const cleanLedgerTitle = (raw) => {
        const s = String(raw || '').replace(/^\s*@[a-z0-9_.-]+(?::[^\s]+)?\s+/i, '').replace(/\s+/g, ' ').trim()
        return s || String(raw || '未命名任务').trim()
      }
      const projectBaseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''
      const outcomeLabel = {
        merged: ['直接合并', 'ok'],
        merged_after_edit: ['修改后合并', 'ok'],
        completed: ['已完成', 'ok'],
        completed_after_edit: ['修改后完成', 'ok'],
        review_ready: ['待验收', 'warn'],
        undone: ['已撤销', 'muted'],
        discarded: ['已放弃', 'muted'],
        failed: ['执行失败', 'bad'],
        blocked: ['已阻塞', 'bad'],
        in_progress: ['进行中', 'muted'],
      }
      const verifMeta = {
        passed: ['已验证通过', 'ok'],
        unverified: ['待验证', 'warn'],
        failed: ['验证失败', 'bad'],
        needs_review: ['待复核', 'info'],
      }
      const matchFilter = (e, fid) => {
        if (fid === 'all') return true
        if (fid === 'merged') return ['merged', 'merged_after_edit', 'completed', 'completed_after_edit'].includes(e.finalOutcome)
        if (fid === 'review_ready') return e.finalOutcome === 'review_ready'
        if (fid === 'problem') return ['failed', 'blocked'].includes(e.finalOutcome)
        if (fid === 'dropped') return ['undone', 'discarded'].includes(e.finalOutcome)
        return true
      }
      async function drawLedger() {
        ledgerView.replaceChildren(el('div', '正在加载交付账本…', 'ledgerLoading'))
        try {
          const res = await api('delivery-ledger', { root: project, scope: ledgerScope })
          const entries = Array.isArray(res?.entries) ? res.entries : []
          const summary = res?.summary || {}

          const head = el('div', '', 'usageHeaderRow ledgerHead')
          const scopeBar = el('div', '', 'level2FilterBar ledgerScopeBar')
          const mkScope = (val, text) => {
            const b = btn(text, () => {
              if (ledgerScope === val) return
              ledgerScope = val
              drawLedger()
            }, 'level2FilterPill')
            b.setAttribute('aria-pressed', String(ledgerScope === val))
            return b
          }
          scopeBar.append(mkScope('project', '当前项目'), mkScope('all', '全部项目'))
          head.append(el('h2', '交付账本'), scopeBar)

          const kpis = el('div', '', 'ledgerKpis')
          const firstPassNum = summary.merged ? Math.round((summary.cleanFirstPass / summary.merged) * 100) : null
          const firstPassPct = firstPassNum != null ? firstPassNum + '%' : '—'
          const problemCount = (summary.failed || 0) + (summary.blocked || 0)
          const quota5h = Number(summary.measured5hPoints || 0)
          const apiTotal = Number(summary.totalApiEstimateUsd || 0)
          const deliveredSub = [
            `已交付 ${summary.merged || 0}`,
            problemCount ? `失败 ${problemCount}` : (summary.reviewReady ? `待验收 ${summary.reviewReady}` : '失败 0'),
          ].join(' · ')
          const cards = [
            { label: '交付任务', value: String(summary.total || 0), sub: deliveredSub },
            { label: '一次通过', value: firstPassPct, sub: `零返工 ${summary.cleanFirstPass || 0} 次`, tone: firstPassNum != null && firstPassNum >= 80 ? 'good' : '' },
            { label: '5h 额度消耗', value: quota5h > 0 ? `−${quota5h}%` : '0%', sub: summary.overlapCount ? `含 ${summary.overlapCount} 单并发` : '实测差值', tone: quota5h > 0 ? 'warm' : '' },
            { label: 'API 参考估算', value: '$' + apiTotal.toFixed(2), sub: '公开单价折算', tip: '按参考公开 API 单价折算，仅供横向对比，非订阅账单' },
          ]
          for (const card of cards) {
            const c = el('div', '', 'ledgerKpiCard' + (card.tone ? ' ' + card.tone : ''))
            if (card.tip) c.title = card.tip
            c.append(el('small', card.label), el('strong', card.value), el('span', card.sub))
            kpis.append(c)
          }

          const toolbar = el('div', '', 'ledgerToolbar')
          const filters = el('div', '', 'level2FilterBar ledgerFilters')
          const filterDefs = [
            ['all', '全部'],
            ['merged', '已交付'],
            ['review_ready', '待验收'],
            ['problem', '失败'],
            ['dropped', '已撤销'],
          ]
          for (const [fid, label] of filterDefs) {
            const count = entries.filter((e) => matchFilter(e, fid)).length
            const b = btn('', () => {
              if (ledgerFilter === fid) return
              ledgerFilter = fid
              drawLedger()
            }, 'level2FilterPill ledgerFilterPill')
            b.setAttribute('aria-pressed', String(ledgerFilter === fid))
            b.append(el('span', label))
            if (count > 0 || fid === 'all') b.append(el('em', String(count), 'ledgerFilterCount'))
            filters.append(b)
          }
          toolbar.append(filters)

          const filtered = entries.filter((e) => matchFilter(e, ledgerFilter))
          const list = el('div', '', 'ledgerList')
          if (!filtered.length) {
            list.append(el('div', '暂无符合条件的交付记录', 'ledgerEmpty'))
          } else {
            for (const item of filtered.slice(0, 120)) {
              const rowEl = el('div', '', 'ledgerRow')
              const openItem = () => {
                close()
                openRun?.(item.runId)
              }
              rowEl.onclick = (ev) => {
                if (ev.target.closest('button')) return
                openItem()
              }

              const top = el('div', '', 'ledgerRowTop')
              const cleanTitle = cleanLedgerTitle(item.title)
              const titleBtn = btn(cleanTitle, openItem, 'ledgerRowTitle')
              titleBtn.title = item.title || cleanTitle

              const badges = el('div', '', 'ledgerRowBadges')
              const [outText, outTone] = outcomeLabel[item.finalOutcome] || [item.finalOutcome || '已完成', 'muted']
              const [verText, verTone] = verifMeta[item.verificationState] || []
              const showExtraVerif = verText && (
                item.verificationState === 'unverified' ||
                item.verificationState === 'needs_review' ||
                (item.verificationState === 'failed' && outTone !== 'bad')
              )
              if (showExtraVerif) {
                const vPill = el('span', verText, 'ledgerVerifPill ' + verTone)
                if (item.verificationDetail) vPill.title = item.verificationDetail
                badges.append(vPill)
              }
              const dotTone = item.verificationState === 'passed' && outTone === 'ok' ? 'ok' : outTone
              const outTag = el('span', outText, 'ledgerOutcome ' + dotTone)
              if (verText) outTag.title = item.verificationDetail || verText
              badges.append(outTag)

              const chev = el('span', '', 'ledgerRowArrow')
              chev.append(icon('right', 14))
              top.append(titleBtn, badges, chev)

              const metaRow = el('div', '', 'ledgerRowMeta')
              const metaMain = el('div', '', 'ledgerMetaMain')
              const primaryAgent = item.models?.[0]?.agent || item.accounts?.[0] || ''
              const modelNames = (item.models || []).map((m) => formatModelName(m.model) || m.agent).filter(Boolean)
              const uniqueModels = modelNames.filter((name, idx) => idx === 0 || name !== modelNames[idx - 1])
              const modelChip = el('span', '', 'ledgerModel')
              if (primaryAgent) {
                const mIcon = mark(primaryAgent)
                if (mIcon) modelChip.append(mIcon)
              }
              modelChip.append(el('span', uniqueModels.join(' → ') || '—'))
              metaMain.append(modelChip)

              const infoBits = []
              if (ledgerScope === 'all') {
                const projName = projectBaseName(item.project)
                if (projName) infoBits.push(projName)
              }
              if (item.execMs > 0) infoBits.push(`执行 ${fmtDuration(item.execMs)}`)
              if (item.waitMs >= 60000) infoBits.push(`等待 ${fmtDuration(item.waitMs)}`)
              if (item.filesChanged > 0) infoBits.push(`${item.filesChanged} 文件`)
              if (infoBits.length) {
                metaMain.append(el('span', infoBits.join(' · '), 'ledgerMetaBits'))
              }

              const metaTags = el('div', '', 'ledgerMetaTags')
              if (item.quota?.measured?.['5h'] > 0) {
                const qText = `5h −${item.quota.measured['5h']}%`
                const qChip = el('span', qText, 'ledgerChip warm')
                if (item.quota.overlapTurns) qChip.title = '含并发重叠轮次'
                metaTags.append(qChip)
              }
              if (Number.isFinite(item.apiEstimateUsd) && item.apiEstimateUsd > 0) {
                metaTags.append(el('span', `~$${item.apiEstimateUsd.toFixed(2)}`, 'ledgerChip'))
              }
              if (item.reworkCount > 0) {
                metaTags.append(el('span', `返工 ${item.reworkCount}`, 'ledgerChip warn'))
              }
              if (item.relayCount > 0) {
                metaTags.append(el('span', `接力 ${item.relayCount}`, 'ledgerChip accent'))
              }
              const stamp = fmtLedgerDate(item.updated || item.created)
              if (stamp) metaTags.append(el('span', stamp, 'ledgerDate'))

              metaRow.append(metaMain, metaTags)
              rowEl.append(top, metaRow)
              list.append(rowEl)
            }
          }
          ledgerView.replaceChildren(head, kpis, toolbar, list)
        } catch (err) {
          ledgerView.replaceChildren(el('div', '加载交付账本失败：' + (err?.message || err), 'ledgerEmpty'))
        }
      }

      function selectTab(nextTab) {
        const target = typeof nextTab === 'boolean' ? (nextTab ? 'stats' : 'accounts') : nextTab
        positions.set(activeTab, main.scrollTop)
        activeTab = target
        if (target === 'accounts') scheduleExpiry()
        else clearTimeout(expiry)
        section.hidden = target !== 'accounts'
        statsView.hidden = target !== 'stats'
        ledgerView.hidden = target !== 'ledger'
        for (const [key, tabEl] of [['accounts', quotaTab], ['stats', trendsTab], ['ledger', ledgerTab]]) {
          if (key === target) tabEl.setAttribute('aria-current', 'page')
          else tabEl.removeAttribute('aria-current')
        }
        main.scrollTop = positions.get(target) || 0
        if (target === 'accounts') drawAccounts()
        if (target === 'ledger') drawLedger()
      }

      const quotaTab = btn('账号管理', () => selectTab('accounts'), 'prefsTab')
      quotaTab.dataset.tab = 'accounts'
      quotaTab.prepend(icon('usage', 17))
      quotaTab.setAttribute('aria-current', 'page')
      side.append(quotaTab)

      const trendsTab = btn(
        document.documentElement.lang === 'en' ? 'Usage trends' : '使用趋势',
        () => {
          selectTab('stats')
          statsController(statsView).resume()
        },
        'prefsTab',
      )
      trendsTab.dataset.tab = 'stats'
      trendsTab.prepend(icon('trend', 17))
      side.append(trendsTab)

      const ledgerTab = btn(
        document.documentElement.lang === 'en' ? 'Delivery ledger' : '交付账本',
        () => selectTab('ledger'),
        'prefsTab',
      )
      ledgerTab.dataset.tab = 'ledger'
      ledgerTab.prepend(icon('check', 17))
      side.append(ledgerTab)

      page.append(side, main)
    }

    if (activeTab === 'stats') {
      openTrendsFor(options.agent)
    } else if (activeTab === 'ledger') {
      page.querySelector('[data-tab="ledger"]')?.click()
    } else {
      drawAccounts()
    }

    // Background refresh for measurable accounts needing fresh readings
    const toRefresh = data.resources.filter(
      (r) =>
        (options.manual || r.autoRefresh) &&
        !options.refresh &&
        r.available &&
        isMeasurable(r),
    )
    if (toRefresh.length) {
      const queue = [...toRefresh]
      const worker = async () => {
        while (queue.length && seq === version && !page.hidden) {
          const r = queue.shift()
          syncingIds.add(r.agent)
          try {
            const res = await api('usage', {
              root: project,
              readingsOnly: true,
              refresh: r.agent,
              background: !options.manual,
            })
            if (seq !== version || page.hidden) return
            mergeReadings(manager.resources,res.resources)
          } catch {
            /* keep cached reading on background refresh failure */
          } finally {
            syncingIds.delete(r.agent)
          }
          if (seq === version && !page.hidden && activeTab === 'stats')
            afterMenu(page, () => statsApi?.updateAccounts())
          if (seq === version && !page.hidden && activeTab === 'accounts') {
            afterMenu(page, () => {
              if (seq === version && !page.hidden && activeTab === 'accounts') drawAccounts()
            })
          }
        }
      }
      Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker)).then(() => {
        if (seq === version && !page.hidden) scheduleExpiry()
      })
    }

  }

  entry.prepend(icon('usage', 17))

  const open = async (options = {}) => {
    repair = options
    project = root()
    showMore = false
    selectedFamily = options.family || null
    activeTab = options.tab === 'stats' ? 'stats' : options.tab === 'ledger' ? 'ledger' : 'accounts'
    filterQuery = ''
    filterStatus = 'all'
    sortBy = 'default'
    statsApi = null

    hideSidebar()
    entry.setAttribute('aria-current', 'page')
    page.hidden = false
    document.querySelector('.workPlace').textContent = '用量与额度'
    page.scrollIntoView({ block: 'start' })
    page.replaceChildren()

    try {
      await render({ initial: true, agent: options.agent })
      if (options.tab && options.tab !== 'accounts') {
        page.querySelector(`[data-tab="${options.tab}"]`)?.click()
      }
    } catch (e) {
      page.textContent = '读取失败，请重新打开用量。'
      report(e)
    }
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (
        page.hidden ||
        document.querySelector('dialog[open], #usagePage :popover-open') ||
        e.key !== 'Escape'
      )
        return
      e.stopPropagation()
      if (activeTab === 'accounts' && selectedFamily) {
        selectedFamily = null
        drawAccounts()
        return
      }
      close()
    },
    true,
  )

  return {
    close,
    open,
    async refreshReadings() {
      if(page.hidden||activeTab!=='accounts'||!manager)return
      const seq=version
      try {
        const {resources,bindingRevision}=await api('usage',{root:project,readingsOnly:true})
        if(page.hidden||seq!==version||activeTab!=='accounts')return
        if(bindingRevision!==manager.bindingRevision)return render()
        mergeReadings(manager.resources,resources)
        scheduleExpiry()
        afterMenu(page,()=>{if(!page.hidden&&seq===version&&activeTab==='accounts')drawAccounts()})
      }catch{/* retain last valid readings */}
    },
    refresh: () => {
      if (!page.hidden && activeTab === 'accounts') return render().catch(report)
    },
  }
}
