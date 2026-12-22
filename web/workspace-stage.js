import { icon } from '/ui.js'
import { agentLabel, mark } from '/agents.js'
import {
  isMeasurable,
  quotaState,
  classifyWindow,
  sortWindows,
  windowLabel,
  cleanGroupName,
  freshWindows,
  worstRemaining,
  windowRemaining,
  formatResetRelative,
  formatPlanLabel,
  accountIdentity,
  shortAccountName,
  updateClientQuotaSnapshots,
} from '/quota-ui.js'

function ringSvg(percent, state) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 22 22')
  svg.setAttribute('width', '20')
  svg.setAttribute('height', '20')
  svg.setAttribute('aria-hidden', 'true')
  svg.classList.add('quotaSvg', state || 'unknown')
  const r = 8
  const c = 2 * Math.PI * r
  const track = document.createElementNS(ns, 'circle')
  track.setAttribute('cx', '11')
  track.setAttribute('cy', '11')
  track.setAttribute('r', String(r))
  track.setAttribute('class', 'quotaTrack')
  svg.append(track)
  if (Number.isFinite(percent)) {
    const pct = Math.max(0, Math.min(100, percent))
    const arc = document.createElementNS(ns, 'circle')
    arc.setAttribute('cx', '11')
    arc.setAttribute('cy', '11')
    arc.setAttribute('r', String(r))
    arc.setAttribute('class', 'quotaArc')
    arc.setAttribute('stroke-dasharray', `${c.toFixed(2)} ${c.toFixed(2)}`)
    arc.setAttribute('stroke-dashoffset', (c * (1 - pct / 100)).toFixed(2))
    svg.append(arc)
  }
  const dot = document.createElementNS(ns, 'circle')
  dot.setAttribute('cx', '11')
  dot.setAttribute('cy', '11')
  dot.setAttribute('r', '2.2')
  dot.setAttribute('class', 'quotaCenterDot')
  svg.append(dot)
  return svg
}

export function createQuotaRing({ el, btn, api, project, activeAgent, switchAccount, openUsage, report }) {
  const trigger = document.querySelector('#quotaRingBtn')
  const popover = document.querySelector('#quotaRingPopover')
  let resources = []
  let loadedRoot = null
  let loading = false
  let switching = false
  let generation = 0
  let timer
  let activeTabFamily = null

  const familyOf = (r) => r?.family || r?.protocol || r?.agent
  const shortCliName = (proto) =>
    ({ codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity' })[proto] || agentLabel(proto)

  function groupByFamily(list) {
    const map = new Map()
    for (const r of list) {
      const f = familyOf(r)
      if (!map.has(f)) map.set(f, [])
      map.get(f).push(r)
    }
    for (const grp of map.values()) {
      for (const r of grp) r.multiple = grp.length > 1
    }
    return map
  }

  function byAccountPriority() {
    const active = activeAgent()
    const protocol = resources.find((r) => r.agent === active)?.protocol
    const rank = (r) => (r.agent === active ? 0 : r.protocol === protocol ? 1 : isMeasurable(r) ? 2 : 3)
    return (a, b) => rank(a) - rank(b)
  }

  async function doSwitch(r, hideAfter) {
    if (switching || loadedRoot !== project()) return
    switching = true
    try {
      await switchAccount(r.agent)
      if (r.autoRefresh) {
        api('usage', { root: project(), refresh: r.agent, background: true, readingsOnly: true })
          .then(() => {
            if (!loading) load('cache')
          })
          .catch(() => {})
      }
      paintButton()
      hideAfter?.()
    } catch (err) {
      report(err)
    } finally {
      switching = false
    }
  }

  // Sidebar hover peek: Level 1 aggregated by CLI + Level 2 right-side cascading flyout.
  // Hover must never start a login or quota probe.
  const peek = document.querySelector('#quotaPeek')
  const entry = document.querySelector('#usageEntry')
  if (peek && entry) {
    let sub = document.querySelector('#quotaPeekSub')
    if (!sub) {
      sub = el('div', '', 'quotaPeekSub')
      sub.id = 'quotaPeekSub'
      sub.setAttribute('popover', 'manual')
      sub.setAttribute('role', 'menu')
      peek.after(sub)
    }
    let delay
    let subDelay
    let openSubFamily = null

    const hideSub = () => {
      clearTimeout(subDelay)
      openSubFamily = null
      if (sub.matches(':popover-open')) sub.hidePopover()
      for (const row of peek.querySelectorAll('.peekRow.active')) row.classList.remove('active')
    }
    const hide = () => {
      clearTimeout(delay)
      hideSub()
      if (peek.matches(':popover-open')) peek.hidePopover()
    }

    function openFlyout(family, group, anchorRow) {
      openSubFamily = family
      for (const row of peek.querySelectorAll('.peekRow')) {
        row.classList.toggle('active', row === anchorRow)
      }
      const activeId = activeAgent()
      const head = el('div', '', 'peekSubHead')
      head.append(
        mark(group[0].agent),
        el('strong', agentLabel(group[0].protocol || family)),
        el('span', `${group.length} 个账号`, 'peekCountPill'),
      )
      sub.replaceChildren(head)

      const sorted = [...group].sort((a, b) => {
        if (a.agent === activeId) return -1
        if (b.agent === activeId) return 1
        return (worstRemaining(b) ?? -1) - (worstRemaining(a) ?? -1)
      })

      const body = el('div', '', 'peekSubList')
      if (group.length > 1) {
        for (const r of sorted) {
          const isCur = r.agent === activeId
          const item = btn(
            '',
            () => {
              if (isCur) {
                hide()
                openUsage({ family })
              } else {
                doSwitch(r, hide)
              }
            },
            'peekSubRow' + (isCur ? ' current' : ''),
            isCur ? '当前使用中 · 点击进入管理' : '点击切换至 ' + agentLabel(r.agent),
          )
          const left = el('div', '', 'peekSubInfo')
          const titleLine = el('div', '', 'peekSubTitle')
          titleLine.append(el('strong', shortAccountName(r, agentLabel)))
          const plan = formatPlanLabel(r.plan)
          if (plan) titleLine.append(el('span', plan, 'peekMiniPill'))
          if (isCur) titleLine.append(el('span', '当前', 'peekCurPill'))
          left.append(titleLine)
          const email = accountIdentity(r)
          if (email) left.append(el('small', email))

          const h5 = windowRemaining(r, '5h')
          const wk = windowRemaining(r, 'weekly')
          const vals = el('div', '', 'peekSubVals')
          for (const [lbl, val] of [
            ['5H', h5],
            ['周', wk],
          ]) {
            const v = el('span', Number.isFinite(val) ? Math.round(val) + '%' : '—')
            v.dataset.state = quotaState(val)
            v.title = lbl + ' 剩余额度'
            vals.append(v)
          }
          item.append(left, vals)
          body.append(item)
        }
      } else {
        // Single-account multi-group CLI (e.g. Antigravity Gemini vs Claude/GPT)
        const r = group[0]
        const groups = new Map()
        for (const w of freshWindows(r)) {
          if (!Number.isFinite(w.remaining)) continue
          const g = cleanGroupName(w.group) || '额度'
          if (!groups.has(g)) groups.set(g, new Map())
          groups.get(g).set(classifyWindow(w), w)
        }
        for (const [gName, wins] of groups) {
          const row = el('div', '', 'peekSubRow static')
          const left = el('div', '', 'peekSubInfo')
          left.append(el('strong', gName))
          const vals = el('div', '', 'peekSubVals')
          for (const key of ['5h', 'weekly']) {
            const w = wins.get(key)
            const v = el('span', w ? Math.round(w.remaining) + '%' : '—')
            v.dataset.state = quotaState(w?.remaining)
            vals.append(v)
          }
          row.append(left, vals)
          body.append(row)
        }
      }
      sub.append(body)

      const foot = btn(
        '管理 ' + shortCliName(group[0].protocol || family) + ' 账号',
        () => {
          hide()
          openUsage({ family })
        },
        'peekSubFoot',
      )
      foot.append(icon('right', 13))
      sub.append(foot)

      if (!sub.matches(':popover-open')) sub.showPopover()
      const pRect = peek.getBoundingClientRect()
      const rRect = anchorRow.getBoundingClientRect()
      const left =
        pRect.right + sub.offsetWidth + 12 <= innerWidth
          ? pRect.right + 6
          : Math.max(8, pRect.left - sub.offsetWidth - 6)
      const top = Math.max(8, Math.min(innerHeight - sub.offsetHeight - 8, rRect.top - 8))
      sub.style.left = left + 'px'
      sub.style.top = top + 'px'
    }

    function show() {
      if (!entry.getClientRects().length) return
      hideSub()
      const head = el('div', '', 'peekHead')
      head.append(el('strong', '剩余额度'), el('span', '5H'), el('span', '每周'))
      peek.replaceChildren(head)

      const candidates =
        loadedRoot === project()
          ? resources.filter((r) => r.available && r.login !== 'signed-out' && isMeasurable(r))
          : []
      const activeId = activeAgent()
      const families = groupByFamily(candidates)
      const orderedFamilies = [...families.entries()].sort(([, a], [, b]) => {
        const aHas = a.some((r) => r.agent === activeId) ? 0 : 1
        const bHas = b.some((r) => r.agent === activeId) ? 0 : 1
        return aHas - bHas
      })

      for (const [family, group] of orderedFamilies) {
        const activeInGroup = group.find((r) => r.agent === activeId)
        const bestInGroup = [...group].sort(
          (a, b) => (worstRemaining(b) ?? -1) - (worstRemaining(a) ?? -1),
        )[0]
        const rep = activeInGroup || bestInGroup
        const modelGroups = new Set(freshWindows(rep).map((w) => cleanGroupName(w.group)).filter(Boolean))
        const hasFlyout = group.length > 1 || modelGroups.size > 1

        const row = el('button', '', 'peekRow' + (activeInGroup ? ' isActive' : ''))
        row.type = 'button'
        const label = el('span', '', 'peekLabel')
        label.append(mark(rep.agent), el('span', shortCliName(rep.protocol || family), 'peekCliName'))
        if (group.length > 1) {
          label.append(el('span', String(group.length), 'peekCountPill'))
        }

        const h5 = windowRemaining(rep, '5h')
        const wk = windowRemaining(rep, 'weekly')
        const v5 = el('span', Number.isFinite(h5) ? Math.round(h5) + '%' : '—', 'peekVal')
        v5.dataset.state = quotaState(h5)
        const vw = el('span', Number.isFinite(wk) ? Math.round(wk) + '%' : '—', 'peekVal')
        vw.dataset.state = quotaState(wk)

        const caret = el('span', '', 'peekCaret')
        if (hasFlyout) caret.append(icon('right', 12))

        row.append(label, v5, vw, caret)
        row.title =
          group.length > 1
            ? `${agentLabel(rep.protocol || family)}（${group.length} 个账号）· 悬停查看各账号，点击管理`
            : `${agentLabel(rep.agent)} · 点击查看详情`

        row.addEventListener('mouseenter', () => {
          clearTimeout(subDelay)
          if (hasFlyout) {
            openFlyout(family, group, row)
          } else {
            hideSub()
          }
        })
        row.onclick = () => {
          hide()
          if (group.length > 1) openUsage({ family })
          else openUsage()
        }
        peek.append(row)
      }

      if (!orderedFamilies.length) {
        peek.append(el('small', '暂无可用额度读数', 'peekEmpty'))
      } else {
        peek.append(el('small', '点击进入账号管理 · 悬停多账号展开切换', 'peekHint'))
      }

      if (!peek.matches(':popover-open')) peek.showPopover()
      const bounds = entry.getBoundingClientRect()
      peek.style.left = Math.max(6, Math.min(innerWidth - peek.offsetWidth - 6, bounds.left)) + 'px'
      peek.style.top = Math.max(6, bounds.top - peek.offsetHeight - 6) + 'px'
    }

    const defer = () => {
      clearTimeout(delay)
      delay = setTimeout(hide, 220)
    }
    entry.addEventListener('mouseenter', () => {
      clearTimeout(delay)
      delay = setTimeout(show, 260)
    })
    entry.addEventListener('focus', () => {
      if (entry.matches(':focus-visible')) show()
    })
    entry.addEventListener('mouseleave', defer)
    peek.addEventListener('mouseenter', () => clearTimeout(delay))
    peek.addEventListener('mouseleave', defer)
    sub.addEventListener('mouseenter', () => {
      clearTimeout(delay)
      clearTimeout(subDelay)
    })
    sub.addEventListener('mouseleave', defer)
    for (const event of ['blur', 'click']) entry.addEventListener(event, hide)
    window.addEventListener('resize', hide)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') hide()
    })
  }

  function paintButton() {
    if (!trigger) return
    const agent = activeAgent()
    const current = resources.find((r) => r.agent === agent)
    const pct = worstRemaining(current)
    const state = quotaState(pct)
    trigger.dataset.state = state
    trigger.replaceChildren(ringSvg(pct, state))
    const name = agent ? agentLabel(agent) : 'CLI'
    const email = accountIdentity(current)
    const who = email ? `${name} (${email})` : name
    trigger.title =
      pct != null
        ? `${who} · 最低剩余 ${Math.round(pct)}%（点击查看与切换账号）`
        : `${who} 额度（点击查看与切换账号）`
    trigger.setAttribute('aria-label', trigger.title)
  }

  function buildWindowCell(w) {
    const kind = classifyWindow(w)
    const cell = el('div', '', 'qrWinCell')
    const head = el('div', '', 'qrWindowHead')
    const label = windowLabel(kind)
    const val = Number.isFinite(w.remaining)
      ? Math.round(w.remaining) + '%'
      : Number.isFinite(w.count)
        ? w.count + ' 次'
        : '—'
    const valEl = el('strong', val, 'qrWinVal')
    valEl.dataset.state = quotaState(w.remaining)
    head.append(el('span', label, 'qrWinName'), valEl)
    cell.append(head)
    if (Number.isFinite(w.remaining)) {
      const track = el('div', '', 'qrTrack')
      const fill = el('div', '', 'qrFill')
      const pct = Math.max(0, Math.min(100, w.remaining))
      fill.style.width = pct + '%'
      fill.dataset.state = quotaState(pct)
      track.append(fill)
      cell.append(track)
    }
    const resetText = w.reset
      ? formatResetRelative(w.reset) + '重置'
      : w.resetLabel
        ? w.resetLabel
        : Number.isFinite(w.remaining) && w.remaining >= 99.9
          ? '已满额'
          : '—'
    cell.append(el('small', resetText, 'qrReset'))
    return cell
  }

  function createHeader() {
    const head = el('div', '', 'qrHead')
    head.append(el('strong', 'CLI 额度'))
    const actions = el('div', '', 'qrHeadActions')
    const refreshBtn = btn('', () => load('manual'), 'qrIconBtn', '刷新全部额度')
    refreshBtn.append(icon('refresh', 14))
    const moreBtn = btn(
      '账号管理',
      () => {
        popover.hidePopover()
        openUsage()
      },
      'qrLinkBtn',
    )
    actions.append(refreshBtn, moreBtn)
    head.append(actions)
    return head
  }

  const pending = new Set()

  function renderPopover() {
    if (!popover) return
    if (!popover.firstElementChild) popover.append(createHeader())
    const refresh = popover.querySelector('.qrIconBtn')
    if (refresh) {
      refresh.disabled = loading
      refresh.classList.toggle('spinning', loading)
    }

    const available = resources.filter((r) => (r.installed ?? r.available) && isMeasurable(r))
    const allAvailable = resources.filter((r) => r.installed ?? r.available)

    // Remove old body nodes (keep header)
    while (popover.children.length > 1) popover.lastChild.remove()

    if (!available.length) {
      const msg = loading
        ? '正在读取额度…'
        : allAvailable.length
          ? '当前已接入 CLI 仅统计用量，暂不提供额度查询'
          : '未检测到可用 CLI 账号'
      popover.append(el('p', msg, 'qrEmpty'))
      position()
      return
    }

    const currentAgent = activeAgent()
    const currentResource = available.find((r) => r.agent === currentAgent)
    const families = groupByFamily(available)
    const familyKeys = [...families.keys()]

    if (!activeTabFamily || !families.has(activeTabFamily)) {
      activeTabFamily = currentResource ? familyOf(currentResource) : familyKeys[0]
    }

    // Level 1: CLI Tab Strip (when 2+ measurable CLIs exist)
    if (familyKeys.length > 1) {
      const tabBar = el('div', '', 'qrCliTabs')
      for (const fam of familyKeys) {
        const grp = families.get(fam)
        const best = grp
          .map((r) => worstRemaining(r))
          .filter(Number.isFinite)
          .sort((a, b) => b - a)[0]
        const state = quotaState(best)
        const tab = btn(
          '',
          () => {
            activeTabFamily = fam
            renderPopover()
          },
          'qrCliTab' + (fam === activeTabFamily ? ' active' : ''),
        )
        tab.setAttribute('aria-pressed', String(fam === activeTabFamily))
        tab.append(mark(grp[0].agent), el('span', shortCliName(grp[0].protocol || fam)))
        if (grp.length > 1) tab.append(el('small', String(grp.length), 'qrCliCount'))
        if (state !== 'unknown') {
          const dot = el('i', '', 'qrHealthDot')
          dot.dataset.state = state
          tab.append(dot)
        }
        tabBar.append(tab)
      }
      popover.append(tabBar)
    }

    // Level 2: Accounts in selected CLI family
    const group = families.get(activeTabFamily) || []
    const sorted = [...group].sort((a, b) => {
      if (a.agent === currentAgent) return -1
      if (b.agent === currentAgent) return 1
      const aReady = a.login !== 'signed-out' ? 0 : 1
      const bReady = b.login !== 'signed-out' ? 0 : 1
      if (aReady !== bReady) return aReady - bReady
      return (worstRemaining(b) ?? -1) - (worstRemaining(a) ?? -1)
    })

    // Determine recommended best-quota alternate account when multiple accounts exist
    const bestAlt =
      sorted.length > 1
        ? sorted
            .filter((r) => r.agent !== currentAgent && r.login !== 'signed-out' && Number.isFinite(worstRemaining(r)))
            .sort((a, b) => worstRemaining(b) - worstRemaining(a))[0]
        : null
    const curWorst = currentResource ? worstRemaining(currentResource) : null

    const list = el('div', '', 'qrList')
    for (const r of sorted) {
      const isCur = r.agent === currentAgent
      const wins = freshWindows(r)
      const email = accountIdentity(r)
      const plan = formatPlanLabel(r.plan)
      const canPick = r.login !== 'signed-out' && !isCur
      const isRecommended =
        bestAlt === r &&
        sorted.length > 1 &&
        (curWorst == null || worstRemaining(r) > curWorst + 10 || !group.some((x) => x.agent === currentAgent))

      const card = el('div', '', 'qrCard' + (isCur ? ' current' : ''))
      const top = el('div', '', 'qrCardTop')
      const nameWrap = el('div', '', 'qrNameWrap')
      const titleRow = el('div', '', 'qrTitleLine')
      const name = el('strong', shortAccountName(r, agentLabel))
      name.title = agentLabel(r.agent)
      titleRow.append(name)
      if (plan) {
        const badge = el('span', plan, 'qrPlanPill')
        badge.title = '当前套餐'
        titleRow.append(badge)
      }
      if (isCur) titleRow.append(el('span', '当前', 'qrCurPill'))
      else if (isRecommended) titleRow.append(el('span', '推荐', 'qrRecPill'))
      nameWrap.append(titleRow)
      if (email) {
        const em = el('small', email, 'qrEmail')
        em.title = email
        nameWrap.append(em)
      }
      top.append(mark(r.agent), nameWrap)

      if (canPick) {
        const label = '切换到 ' + agentLabel(r.agent)
        const pick = btn(
          '切换',
          async () => {
            pick.disabled = true
            await doSwitch(r, () => {
              if (popover.matches(':popover-open')) popover.hidePopover()
            })
            if (pick.isConnected) pick.disabled = false
          },
          'qrSwitch',
          label,
        )
        pick.dataset.account = r.agent
        pick.setAttribute('aria-label', label)
        pick.disabled = switching
        top.append(pick)
      } else if (!wins.length) {
        top.append(
          el(
            'span',
            r.login === 'signed-out' ? '未登录' : pending.has(r.agent) ? '读取中…' : '暂无读数',
            'qrMutedTag',
          ),
        )
      }
      card.append(top)

      if (wins.length) {
        const groupNames = [...new Set(wins.map((w) => w.group).filter(Boolean))]
        if (groupNames.length) {
          const groupList = el('div', '', 'qrGroupList')
          for (const gName of groupNames) {
            const gBox = el('div', '', 'qrGroupBox')
            gBox.append(el('div', cleanGroupName(gName), 'qrGroupTitle'))
            const gWins = sortWindows(wins.filter((w) => w.group === gName))
            const grid = el('div', '', 'qrWinGrid')
            for (const w of gWins.slice(0, 2)) grid.append(buildWindowCell(w))
            gBox.append(grid)
            groupList.append(gBox)
          }
          card.append(groupList)
        } else {
          const ordered = sortWindows(wins)
          const grid = el('div', '', 'qrWinGrid')
          for (const w of ordered.slice(0, 2)) grid.append(buildWindowCell(w))
          card.append(grid)
        }
      }
      list.append(card)
    }
    popover.append(list)

    if (group.length > 1) {
      const manageLink = btn(
        `管理全部 ${group.length} 个 ${shortCliName(group[0].protocol || activeTabFamily)} 账号`,
        () => {
          popover.hidePopover()
          openUsage({ family: activeTabFamily })
        },
        'qrFooterLink',
      )
      manageLink.append(icon('right', 13))
      popover.append(manageLink)
    }

    position()
  }

  function position() {
    if (!popover.matches(':popover-open')) return
    const rect = trigger.getBoundingClientRect()
    const top =
      rect.bottom + popover.offsetHeight + 10 <= innerHeight
        ? rect.bottom + 6
        : Math.max(8, rect.top - popover.offsetHeight - 6)
    popover.style.top = top + 'px'
    popover.style.left = Math.max(8, Math.min(innerWidth - popover.offsetWidth - 8, rect.left)) + 'px'
  }

  async function load(mode = 'cache') {
    const root = project()
    if (!root) return
    if (mode === 'auto' && loading && loadedRoot === root && pending.size) return
    const seq = ++generation
    const live = () => seq === generation && root === project()
    const paint = () => {
      paintButton()
      if (popover?.matches(':popover-open')) renderPopover()
    }
    loading = true
    pending.clear()
    loadedRoot = root
    const manual = mode === 'manual'
    if (manual) paint()
    try {
      const data = await api('usage', { root, readingsOnly: true })
      if (!live()) return
      resources = data.resources || []
      updateClientQuotaSnapshots(resources)
      if (mode === 'cache') return
      const queue = resources
        .filter((r) => r.available && isMeasurable(r) && (manual || r.autoRefresh))
        .sort(byAccountPriority())
      if (!queue.length) return
      for (const target of queue) pending.add(target.agent)
      paint()
      async function worker() {
        while (live() && queue.length && (manual || popover.matches(':popover-open'))) {
          const target = queue.shift()
          try {
            const result = await api('usage', {
              root,
              refresh: target.agent,
              background: !manual,
              readingsOnly: true,
            })
            if (!live()) return
            const reading = result.resources.find((item) => item.agent === target.agent)
            if (reading) {
              Object.assign(target, reading, {
                cached: !!reading.cached,
                unavailable: !!reading.unavailable,
              })
              updateClientQuotaSnapshots([target])
            }
          } catch (err) {
            if (!live()) return
            target.unavailable = true
            if (manual) report(err)
          }
          pending.delete(target.agent)
          paint()
        }
      }
      await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker))
    } catch (err) {
      if (live()) {
        loadedRoot = null
        if (manual) report(err)
      }
    } finally {
      if (live()) {
        pending.clear()
        loading = false
        paint()
      }
    }
  }

  if (trigger && popover) {
    popover.ontoggle = () => {
      const open = popover.matches(':popover-open')
      trigger.setAttribute('aria-expanded', String(open))
      clearInterval(timer)
      if (open) {
        timer = setInterval(() => {
          if (!loading && !document.hidden) load('auto')
        }, 60000)
      }
    }
    trigger.onclick = () => {
      if (popover.matches(':popover-open')) return popover.hidePopover()
      // Default to currently active CLI tab on open
      const cur = resources.find((r) => r.agent === activeAgent())
      activeTabFamily = cur && isMeasurable(cur) ? familyOf(cur) : null
      load('auto')
      renderPopover()
      popover.showPopover()
      position()
    }
  }

  paintButton()
  return {
    sync(force = false) {
      const root = project()
      if (root !== loadedRoot) {
        ++generation
        resources = []
        loading = false
        activeTabFamily = null
        if (popover?.matches(':popover-open')) popover.hidePopover()
      }
      paintButton()
      if (root && (force || loadedRoot !== root))
        load(popover?.matches(':popover-open') ? 'auto' : 'cache')
    },
    refreshCache: () => {
      if (!loading && loadedRoot === project()) load('cache')
    },
    paint: paintButton,
  }
}

export function createSidePreview({ el, btn, api, report, project, fixInComposer }) {
  const host = document.querySelector('#sidePreviewPane')
  let currentUrl = ''
  let viewport = 'desktop'
  let previewInfo = null
  let verifyResult = null
  let verifyBusy = false
  let diagOpen = false
  let frameVersion = 0

  function buildIssuePrompt(v) {
    const issues = [
      ...(v.consoleErrors || []).map((x) => '控制台报错：' + x),
      ...(v.pageErrors || []).map((x) => '运行时异常：' + x),
      ...(v.failedRequests || []).map((x) => '请求失败：' + x),
      ...(v.blankScreen ? ['页面渲染白屏'] : []),
      ...(v.overflow ? [`${v.width}px 宽度存在横向溢出`] : []),
    ]
    return `修复页面验收发现的问题（${v.url}）：\n- ` + (issues.length ? issues.join('\n- ') : '页面存在渲染异常，请检查。')
  }

  async function runVerify(silent = false) {
    const r = project()
    if (!currentUrl || !r || verifyBusy) return
    const targetUrl = currentUrl
    verifyBusy = true
    render()
    try {
      const res = await api('browser-verify', {
        root: r,
        url: targetUrl,
        width: viewport === 'mobile' ? 390 : 1280,
        height: viewport === 'mobile' ? 844 : 800,
      })
      if (currentUrl === targetUrl && project() === r) {
        verifyResult = res
        if (!res.ok) diagOpen = true
      }
    } catch (err) {
      if (!silent) report(err)
    } finally {
      verifyBusy = false
      render()
    }
  }

  function navigateTo(nextUrl) {
    const clean = (nextUrl || '').trim()
    if (!clean) return
    currentUrl = clean
    verifyResult = null
    diagOpen = false
    frameVersion++
    render()
    runVerify(true).catch(() => {})
  }

  function render() {
    if (!host) return
    const pane = el('div', '', 'sidePreviewWrap')

    // Modern mini-browser chrome bar
    const chrome = el('div', '', 'browserChromeBar')
    const reloadBtn = btn('', () => {
      if (!currentUrl) return
      frameVersion++
      verifyResult = null
      render()
      runVerify(true).catch(() => {})
    }, 'browserIconBtn', '刷新预览')
    reloadBtn.append(icon('refresh', 14))
    reloadBtn.disabled = !currentUrl

    const addrForm = el('form', '', 'browserAddrForm')
    const addrInput = el('input', '', 'browserAddrInput')
    addrInput.type = 'text'
    addrInput.spellcheck = false
    addrInput.placeholder = 'http://127.0.0.1:5173/ 或静态入口'
    addrInput.value = currentUrl
    addrInput.setAttribute('aria-label', '预览地址')
    addrForm.append(addrInput)
    addrForm.onsubmit = (e) => {
      e.preventDefault()
      let val = addrInput.value.trim()
      if (!val) return
      if (val.startsWith('/') && currentUrl.startsWith('http')) {
        try {
          val = new URL(val, currentUrl).toString()
        } catch {}
      }
      navigateTo(val)
    }

    const vpToggle = el('div', '', 'browserVpGroup')
    const vpD = btn('桌面', () => {
      if (viewport === 'desktop') return
      viewport = 'desktop'
      verifyResult = null
      render()
      runVerify(true).catch(() => {})
    }, 'vpBtn' + (viewport === 'desktop' ? ' active' : ''))
    const vpM = btn('移动', () => {
      if (viewport === 'mobile') return
      viewport = 'mobile'
      verifyResult = null
      render()
      runVerify(true).catch(() => {})
    }, 'vpBtn' + (viewport === 'mobile' ? ' active' : ''))
    vpToggle.append(vpD, vpM)

    const extBtn = btn('', () => {
      if (currentUrl) window.open(currentUrl, '_blank', 'noopener')
    }, 'browserIconBtn', '在外部浏览器打开')
    extBtn.append(icon('expand', 14))
    extBtn.disabled = !currentUrl

    chrome.append(reloadBtn, addrForm, vpToggle, extBtn)
    pane.append(chrome)

    // Quick discovered entry chips (only when multiple or switching)
    const chips = el('div', '', 'previewQuickChips')
    for (const port of previewInfo?.activePorts || []) {
      const u = `http://127.0.0.1:${port}/`
      chips.append(btn(`:${port}`, () => navigateTo(u), 'previewChip' + (currentUrl === u ? ' active' : '')))
    }
    for (const entry of previewInfo?.staticUrls || []) {
      chips.append(btn(entry.path, () => navigateTo(entry.url), 'previewChip' + (currentUrl === entry.url ? ' active' : '')))
    }
    if (chips.childElementCount > 1) pane.append(chips)

    // Agent health check bar (auto-updated, minimal noise)
    if (currentUrl) {
      const healthBar = el('div', '', 'browserHealthBar')
      const badgeState = verifyBusy ? 'busy' : !verifyResult ? 'idle' : verifyResult.ok ? 'pass' : 'fail'
      const issueCount = verifyResult
        ? (verifyResult.consoleErrors?.length || 0) +
          (verifyResult.pageErrors?.length || 0) +
          (verifyResult.failedRequests?.length || 0) +
          (verifyResult.blankScreen ? 1 : 0) +
          (verifyResult.overflow ? 1 : 0)
        : 0
      const healthText = verifyBusy
        ? '自动检测页面健康…'
        : !verifyResult
          ? '点击检测页面健康'
          : verifyResult.ok
            ? `页面正常 · ${verifyResult.width}×${verifyResult.height} · ${verifyResult.loadMs}ms`
            : `发现 ${issueCount || 1} 项页面异常`
      const badgeBtn = btn('', () => {
        if (!verifyResult) return runVerify(false)
        diagOpen = !diagOpen
        render()
      }, 'browserHealthBadge ' + badgeState, '点击展开或收起页面诊断')
      badgeBtn.append(
        icon(badgeState === 'pass' ? 'passed' : badgeState === 'fail' ? 'failed' : 'sparkle', 13),
        el('span', healthText),
      )
      healthBar.append(badgeBtn)
      if (verifyResult && !verifyResult.ok) {
        healthBar.append(
          btn('交给 Agent 修复', () => fixInComposer(buildIssuePrompt(verifyResult)), 'browserFixBtn'),
        )
      } else {
        const recheck = btn(verifyBusy ? '检测中…' : '重新检测', () => runVerify(false), 'browserRecheckBtn')
        recheck.disabled = verifyBusy
        healthBar.append(recheck)
      }
      pane.append(healthBar)
    }

    if (verifyResult && diagOpen) {
      const v = verifyResult
      const vCard = el('div', '', 'verifyCard ' + (v.ok ? 'pass' : 'fail'))
      const checks = el('div', '', 'verifyChecks')
      for (const c of v.checks || []) {
        const item = el('div', '', 'verifyCheckItem ' + (c.ok ? 'ok' : 'bad'))
        item.append(icon(c.ok ? 'passed' : 'failed', 13), el('span', c.label), el('small', c.detail))
        checks.append(item)
      }
      vCard.append(checks)
      const errs = [...(v.consoleErrors || []), ...(v.pageErrors || []), ...(v.failedRequests || [])]
      if (errs.length) {
        vCard.append(el('pre', errs.slice(0, 6).join('\n'), 'verifyErrors'))
      }
      if (v.screenshotUrl) {
        const shotWrap = el('div', '', 'verifyShotWrap')
        const img = el('img', '', 'verifyShot')
        img.src = v.screenshotUrl
        img.alt = '页面验收截图'
        shotWrap.append(img)
        vCard.append(shotWrap)
      }
      pane.append(vCard)
    }

    if (currentUrl) {
      const frameWrap = el('div', '', 'previewFrameWrap sidePreviewFrame ' + viewport)
      const frame = el('iframe', '', 'previewFrame')
      const sep = currentUrl.includes('?') ? '&' : '?'
      frame.src = currentUrl + (frameVersion ? `${sep}_fg=${frameVersion}` : '')
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin allow-modals')
      frame.title = '侧栏页面预览'
      frameWrap.append(frame)
      pane.append(frameWrap)
    } else {
      const empty = el('div', '', 'previewEmpty')
      empty.append(
        el('strong', '暂无运行中的 Web 页面'),
        el('p', '启动本地开发服务（如 Vite / Next.js）或生成 HTML 文件后，这里会自动发现并提供实时预览与异常检测。'),
      )
      pane.append(empty)
    }
    host.replaceChildren(pane)
  }

  return {
    async open(url = '', files = []) {
      const r = project()
      if (!r) return
      verifyResult = null
      diagOpen = false
      if (url) currentUrl = url
      render()
      try {
        previewInfo = await api('preview-info', { root: r, files })
        if (!currentUrl) {
          currentUrl =
            previewInfo.activePorts?.length
              ? `http://127.0.0.1:${previewInfo.activePorts[0]}/`
              : previewInfo.staticUrls?.[0]?.url || ''
        }
        render()
        if (currentUrl) runVerify(true).catch(() => {})
      } catch {}
    },
    async probe(files = []) {
      const r = project()
      if (!r) return null
      try {
        previewInfo = await api('preview-info', { root: r, files })
        return previewInfo
      } catch {
        return null
      }
    },
    reset() {
      currentUrl = ''
      previewInfo = null
      verifyResult = null
      diagOpen = false
      if (host) host.replaceChildren()
    },
  }
}
