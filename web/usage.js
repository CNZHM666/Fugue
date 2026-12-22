import { agentLabel, mark, formatModelName } from '/agents.js'
import { icon, actionMenu, decorate } from '/ui.js'
import { statisticsPanel } from './statistics.js'
import {
  isMeasurable,
  quotaState,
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
  updateClientQuotaSnapshots,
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
    document.querySelector('#planDesk').onresources?.()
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
          agentLabel(item.agent) +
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
      if (!models.has(k)) models.set(k, { model: r.model, agent: r.agent, total: 0, confirmed: true })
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
      const updated = data.resources?.find((x) => x.agent === r.agent)
      if (updated && manager) {
        if (updated.login === 'unknown' && r.login !== 'unknown') updated.login = r.login
        Object.assign(r, updated, {
          cached: !!updated.cached,
          unavailable: !!updated.unavailable,
        })
        updateClientQuotaSnapshots([r])
      }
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
    const targets = group.filter((r) => r.available && isMeasurable(r))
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
      const msg = !isMeasurable(r)
        ? '仅统计 Token 用量（该 CLI 不提供额度接口）'
        : r.login === 'signed-out'
          ? '账号未登录，登录后可查看额度'
          : syncingIds.has(r.agent)
            ? '正在读取实时额度…'
            : '暂无额度读数，点击同步刷新'
      wrap.append(el('div', msg, 'accQuotaEmpty'))
      return wrap
    }

    const groups = new Map()
    for (const w of list) {
      const gName = cleanGroupName(w.group)
      if (!groups.has(gName)) groups.set(gName, [])
      groups.get(gName).push(w)
    }

    for (const [gName, wins] of groups) {
      const block = el('div', '', 'accQuotaGroup')
      if (gName && (groups.size > 1 || r.protocol === 'antigravity')) {
        block.append(el('div', gName, 'accQuotaGroupTitle'))
      }
      const grid = el('div', '', 'accBarGrid' + (wins.length === 1 ? ' single' : ''))
      for (const w of wins.slice(0, 2)) {
        const item = el('div', '', 'accBarItem')
        const state = quotaState(w.remaining)
        const head = el('div', '', 'accBarHead')
        head.append(el('span', shortWindowLabel(w), 'accBarLabel'))
        const valText = Number.isFinite(w.remaining)
          ? Math.round(w.remaining) + '%'
          : fmt(w.count) + ' 次'
        const valEl = el('strong', valText, 'accBarVal')
        valEl.dataset.state = state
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
          ? formatResetRelative(w.reset) + '重置'
          : w.resetLabel
            ? w.resetLabel
            : Number.isFinite(w.remaining) && w.remaining >= 99.9
              ? '已满额'
              : ''
        if (resetStr) {
          const sub = el('small', resetStr, 'accBarReset')
          if (w.reset) sub.title = `${windowLabel(w)} · ${formatDateTime(w.reset)} 重置`
          item.append(sub)
        }
        grid.append(item)
      }
      block.append(grid)
      wrap.append(block)
    }
    return wrap
  }

  function buildMoreMenu(r, group) {
    const id = r.agent
    const proto = r.protocol || id
    const en = document.documentElement.lang === 'en'
    const nativeLogin = ['codebuddy', 'cursoragent'].includes(proto) && !accounts.profile(id)?.keyProfile
    const actions = []

    if (canManage(r) && group.length > 1) {
      const isDefault = manager.settings.accountPolicy?.[r.family]?.default === id
      const included = manager.settings.pool?.includes(id) || manager.owner === id
      if (included || isDefault) {
        actions.push([
          isDefault ? 'passed' : 'pin',
          isDefault ? '取消默认账号' : '设为默认账号',
          () => changeAccount('account-policy', id, { preferred: !isDefault }),
        ])
      }
    }

    const relay = manager.settings.relay?.[id] === true
    if (relay || canManage(r)) {
      actions.push([
        relay ? 'passed' : 'plus',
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
      actions.push([
        'accountLogin',
        '重新登录',
        async () => {
          await accounts.login(id, el('button'))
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

    if (accounts.profile(id) && id !== proto) {
      actions.push(['edit', '修改昵称', () => accounts.rename(id)])
    }
    actions.push(['refresh', '重新检测 CLI', () => accounts.detect(id, 'refresh')])
    if (window.fugueDesktop?.chooseCLI) {
      actions.push(['reveal', '选择 CLI 位置', () => accounts.detect(proto, 'choose')])
    }
    if (accounts.profile(id) && id !== proto) {
      actions.push(['trash', '移除账号', () => accounts.remove(id)])
    }

    return actions.length ? actionMenu('更多操作', actions, report) : null
  }

  // Render an account card (used for both Level 1 single-account CLI and Level 2 multi-account grid).
  function renderAccountCard(r, group, { isGrid = false } = {}) {
    const id = r.agent
    const proto = r.protocol || id
    const isActive = id === accounts.active()
    const isDefault = group.length > 1 && manager.settings.accountPolicy?.[r.family]?.default === id
    const isRelay = manager.settings.relay?.[id] === true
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
    const nameEl = el('strong', shortAccountName(r, agentLabel), 'accCardName')
    nameEl.title = agentLabel(id)
    titleBox.append(nameEl)

    let statusText = '就绪'
    let statusTone = 'ready'
    if (!r.available) {
      statusText = '未安装'
      statusTone = 'muted'
    } else if (r.login === 'signed-out') {
      statusText = '未登录'
      statusTone = 'warn'
    } else if (r.waiting?.length) {
      statusText = '等待额度'
      statusTone = 'warn'
    } else if (isActive) {
      statusText = '当前使用'
      statusTone = 'active'
    }
    const statusPill = el('span', statusText, 'accStatusPill')
    statusPill.dataset.tone = statusTone
    head.append(titleBox, statusPill)
    card.append(head)

    // 2. Identity (Email) + Tags (Plan, Region, Default, Relay, Shared)
    const meta = el('div', '', 'accCardMeta')
    if (email && canManage(r)) {
      const emailBtn = btn('', () => copyIdentity(email), 'accEmailBtn', '点击复制邮箱')
      emailBtn.append(el('span', email), icon('copy', 12))
      meta.append(emailBtn)
    } else if (r.available && r.login === 'signed-out' && !canLogin(r)) {
      meta.append(el('small', '请检查账号凭据配置', 'accMetaNote'))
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
    if (isRelay) tags.append(el('span', '自动接力', 'accPill relay'))
    if (r.sharedWith?.length) {
      const peers = r.sharedWith.map((x) => agentLabel(x)).join('、')
      const sharedPill = el('span', '共享额度', 'accPill warn')
      sharedPill.title = `与 ${peers} 为同一账号，共享额度上限`
      tags.append(sharedPill)
    }
    if (tags.childElementCount) meta.append(tags)
    if (meta.childElementCount) card.append(meta)

    // 3. Quota Progress Bars
    card.append(renderQuotaBars(r))

    // 4. Inset Info Bar (7-day tokens + waiting runs + reminder bell)
    const infoBar = el('div', '', 'accInfoBar')
    const leftInfo = el('div', '', 'accInfoLeft')
    const weekTokens = r.week != null ? `近 7 天 ${fmtCompact(r.week)} Tokens` : '近 7 天暂无用量'
    const weekSpan = el('span', weekTokens, 'accWeekStat')
    if (r.week != null) weekSpan.title = `近 7 天消耗 ${fmt(r.week)} Tokens`
    leftInfo.append(weekSpan)
    infoBar.append(leftInfo)

    const rightInfo = el('div', '', 'accInfoRight')
    if (canManage(r)) {
      const reset = earliestReset(r)
      const reminder = manager.reminders?.[id]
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
        rightInfo.append(bell)
      }
    }
    infoBar.append(rightInfo)
    card.append(infoBar)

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
    const syncLabel = syncTs
      ? (stale ? '缓存 · ' : '') + formatSyncTime(syncTs)
      : r.login === 'signed-out'
        ? '需登录'
        : isMeasurable(r)
          ? '未同步'
          : '已连接'
    const syncNote = el('span', syncLabel, 'accSyncNote' + (stale ? ' stale' : ''))
    if (syncTs) syncNote.title = '上次读数：' + formatDateTime(syncTs)
    foot.append(syncNote)

    const actions = el('div', '', 'accFootActions')
    if (canManage(r) && withSkills(r)) {
      const skillsBtn = btn('', () => openSkillsModal(r), 'accFootBtn', '管理插件与技能')
      skillsBtn.append(icon('skills', 14), el('span', '技能'))
      actions.append(skillsBtn)
    }
    if (r.available && r.login !== 'signed-out' && isMeasurable(r)) {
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

    const menu = buildMoreMenu(r, group)
    if (menu) actions.append(menu)
    foot.append(actions)
    card.append(foot)

    // Silent native login identity check (e.g. codebuddy / cursoragent)
    const nativeLogin = ['codebuddy', 'cursoragent'].includes(proto) && !accounts.profile(id)?.keyProfile
    if (
      r.available &&
      canLogin(r) &&
      !r._identityChecked &&
      (nativeLogin || (repair.detect && ['codex', 'claude'].includes(proto)) || r.login === 'unknown')
    ) {
      r._identityChecked = true
      api('login-status', { root: project, agent: id })
        .then(({ status, name, email: mail, plan }) =>
          afterMenu(card, () => {
            if (!card.isConnected) return
            if (mail || name) r.email = mail || name
            if (plan) r.plan = plan
            if (['ready', 'signed-out'].includes(status)) r.login = status
            drawAccounts()
          }),
        )
        .catch(() => {})
    }

    return card
  }

  // Render Level 1 collapsed CLI summary card for a multi-account CLI.
  function renderFamilySummaryCard(family, group) {
    const activeId = accounts.active()
    const activeItem = group.find((r) => r.agent === activeId)
    const defaultId = manager.settings.accountPolicy?.[family]?.default
    const primary = activeItem || group.find((r) => r.agent === defaultId) || group[0]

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
    const leadTag = activeItem ? '当前使用' : defaultId === primary.agent ? '默认账号' : '主账号'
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
    if (!statsApi) {
      statsApi = statisticsPanel(
        statsView,
        api,
        () => document.documentElement.lang === 'en',
        breakdown,
      )
      statsApi.load({ agent: agentId || '' })
    } else if (agentId !== undefined) {
      statsApi.setFilters?.({ agent: agentId || '' })
    }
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

  // Draw Level 1 or Level 2 inside #prefs-accounts without rebuilding the outer shell.
  function drawAccounts() {
    const section = page.querySelector('#prefs-accounts')
    if (!section || !manager) return
    const main = page.querySelector('.prefsMain')
    const prevScroll = main?.scrollTop || 0
    const { resources, settings } = manager
    const brands = groupBrands(resources)

    if (selectedFamily && !brands.has(selectedFamily)) selectedFamily = null

    section.classList.toggle('wideWorkspace', !!selectedFamily)
    section.replaceChildren()

    if (selectedFamily) {
      const group = brands.get(selectedFamily)
      const proto = group[0]?.protocol || selectedFamily

      // Level 2 Header
      const header = el('div', '', 'level2Header')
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
      backBtn.append(icon('back', 16), el('span', '账号管理'))
      const titleBadge = el('div', '', 'level2CliHeading')
      titleBadge.append(
        mark(group[0].agent),
        el('h2', familyTitle(selectedFamily, group)),
        el('span', String(group.length), 'cliCountPill'),
      )
      left.append(backBtn, titleBadge)

      const right = el('div', '', 'level2Actions')
      if (group.length > 1) {
        const readyIds = group.filter((r) => canManage(r)).map((r) => r.agent)
        if (readyIds.length >= 2) {
          const allRelayed = readyIds.every((aid) => manager.settings.relay?.[aid] === true)
          const batchRelay = btn(
            allRelayed ? '关闭全部接力' : '全部设为接力',
            async () => {
              batchRelay.disabled = true
              try {
                for (const aid of readyIds) {
                  await api('relay-member', { root: project, agent: aid, enabled: !allRelayed })
                }
                report(allRelayed ? '已关闭该平台全部自动接力' : '已为该平台可用账号开启自动接力')
                await render()
              } catch (err) {
                report(err)
              } finally {
                if (batchRelay.isConnected) batchRelay.disabled = false
              }
            },
            'accHeaderBtn',
            allRelayed ? '关闭同平台所有可用账号的自动接力' : '为同平台所有可用账号开启自动接力',
          )
          right.append(batchRelay)
        }
        const autoLabel = el('label', '', 'policySwitch')
        autoLabel.title = '自动编排时优先选用剩余额度更高的同平台账号'
        const autoToggle = el('input')
        autoToggle.type = 'checkbox'
        autoToggle.checked = !!settings.accountPolicy?.[selectedFamily]?.auto
        autoToggle.onchange = async () => {
          autoToggle.disabled = true
          try {
            await changeAccount('account-policy', group[0].agent, { auto: autoToggle.checked })
          } catch (err) {
            autoToggle.checked = !autoToggle.checked
            report(err)
          } finally {
            autoToggle.disabled = false
          }
        }
        autoLabel.append(el('span', '优先高额度'), autoToggle)
        right.append(autoLabel)
      }

      if (group.some((r) => r.available && isMeasurable(r))) {
        const syncAllBtn = btn('', () => syncFamilyAccounts(group, syncAllBtn), 'accHeaderBtn', '同步全部账号额度')
        syncAllBtn.append(icon('refresh', 15), el('span', '全部同步'))
        right.append(syncAllBtn)
      }

      const addBtn = btn('添加账号', () => accounts.add(proto), 'addAccount')
      addBtn.prepend(icon('plus', 15))
      right.append(addBtn)
      header.append(left, right)
      section.append(header)
      if (group.length > 1) {
        section.append(
          el(
            'p',
            '调度规则：开启「优先高额度」时自动选择剩余额度更高的账号；关闭时优先默认账号，耗尽后按已开启「自动接力」的账号顺延。',
            'level2PolicyHint',
          ),
        )
      }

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
      section.append(toolbar)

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
              shortAccountName(r, agentLabel),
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
          if (filterStatus === 'relay') return manager.settings.relay?.[r.agent] === true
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
    const review = resources.filter(
      (r) => manager.relayReview?.includes(r.agent) && r.available && r.login !== 'signed-out',
    )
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
      main.append(section, statsView)

      const back = btn('', close, 'prefsBack usageBack', '返回工作区')
      back.setAttribute('aria-label', '返回工作区')
      back.append(icon('back', 20), el('span', '返回工作区'))
      side.append(back, el('h1', '用量与额度'))

      const positions = new Map()
      function selectTab(isStats) {
        activeTab = isStats ? 'stats' : 'accounts'
        if (isStats) clearTimeout(expiry)
        else scheduleExpiry()
        positions.set(section.hidden, main.scrollTop)
        section.hidden = isStats
        statsView.hidden = !isStats
        const active = isStats ? trendsTab : quotaTab
        const inactive = isStats ? quotaTab : trendsTab
        inactive.removeAttribute('aria-current')
        active.setAttribute('aria-current', 'page')
        main.scrollTop = positions.get(isStats) || 0
        if (!isStats) drawAccounts()
      }

      const quotaTab = btn('账号管理', () => selectTab(false), 'prefsTab')
      quotaTab.dataset.tab = 'accounts'
      quotaTab.prepend(icon('usage', 17))
      quotaTab.setAttribute('aria-current', 'page')
      side.append(quotaTab)

      const trendsTab = btn(
        document.documentElement.lang === 'en' ? 'Usage trends' : '使用趋势',
        () => {
          selectTab(true)
          if (!statsApi) {
            statsApi = statisticsPanel(
              statsView,
              api,
              () => document.documentElement.lang === 'en',
              breakdown,
            )
            statsApi.load()
          }
        },
        'prefsTab',
      )
      trendsTab.dataset.tab = 'stats'
      trendsTab.prepend(icon('trend', 17))
      side.append(trendsTab)

      page.append(side, main)
    }

    if (activeTab === 'stats') {
      openTrendsFor(options.agent)
    } else {
      drawAccounts()
    }

    // Background refresh for measurable accounts needing fresh readings
    const pool = new Set([data.owner, ...(data.settings.pool || [])])
    const toRefresh = data.resources.filter(
      (r) =>
        (options.manual || r.autoRefresh) &&
        !options.refresh &&
        r.available &&
        isMeasurable(r) &&
        (pool.has(r.agent) || data.settings.relay?.[r.agent] || !r.custom || options.manual),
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
            const updated = res.resources?.find((x) => x.agent === r.agent)
            if (updated) {
              if (updated.login === 'unknown' && r.login !== 'unknown') updated.login = r.login
              Object.assign(r, updated, {
                cached: !!updated.cached,
                unavailable: !!updated.unavailable,
              })
              updateClientQuotaSnapshots([r])
            }
          } catch {
            /* keep cached reading on background refresh failure */
          } finally {
            syncingIds.delete(r.agent)
          }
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

    if (options.initial) {
      const missing = data.resources.filter((r) => !r.available).map((r) => r.protocol || r.agent)
      if (missing.length) {
        api('discover-cli', { agents: [...new Set(missing)] })
          .then(({ found }) => {
            if (found.length) {
              afterMenu(page, () => {
                if (seq === version && activeTab === 'accounts' && !page.hidden)
                  render().catch(report)
              })
            }
          })
          .catch(report)
      }
    }
  }

  entry.prepend(icon('usage', 17))

  const open = async (options = {}) => {
    repair = options
    project = root()
    showMore = false
    selectedFamily = options.family || null
    activeTab = options.tab === 'stats' ? 'stats' : 'accounts'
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
    refresh: () => {
      if (!page.hidden && activeTab === 'accounts') return render().catch(report)
    },
  }
}
