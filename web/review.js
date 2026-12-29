import { icon } from '/ui.js'
import { parseDiff, contextRows, contextStep } from '/diff.mjs'
import { fileIcon } from '/file-icons.js'

function element(tag, text = '', className = '') {
  const node = document.createElement(tag)
  node.textContent = text
  if (className) node.className = className
  return node
}
function button(text, label, click, className) {
  const node = element('button', text, className)
  node.type = 'button'
  node.setAttribute('aria-label', label)
  node.onclick = click
  return node
}

function editsWithinLines(rows) {
  const highlights = new Map()
  for (let index = 0; index < rows.length; index++) {
    if (rows[index].kind !== 'remove') continue
    let added = index
    while (rows[added]?.kind === 'remove') added++
    let end = added
    while (rows[end]?.kind === 'add') end++
    let next = added
    for (let old = index; old < added && next < end; old++) {
      const before = rows[old].text
      let best
      for (
        let candidate = next;
        candidate < Math.min(next + 6, end);
        candidate++
      ) {
        const after = rows[candidate].text
        const length = Math.min(before.length, after.length)
        let start = 0,
          suffix = 0
        while (start < length && before[start] === after[start]) start++
        while (
          suffix < length - start &&
          before.at(-1 - suffix) === after.at(-1 - suffix)
        )
          suffix++
        const shared =
          before.slice(0, start).trim().length +
          (suffix ? before.slice(-suffix).trim().length : 0)
        if (shared < 3 || (best && best.shared >= shared)) continue
        best = { candidate, start, suffix, shared }
      }
      if (!best) continue
      highlights.set(old, [best.start, before.length - best.suffix])
      highlights.set(best.candidate, [
        best.start,
        rows[best.candidate].text.length - best.suffix,
      ])
      next = best.candidate + 1
    }
    index = end - 1
  }
  return highlights
}

function highlightCode(text, language, change) {
  const code = element('code', text)
  if (
    language &&
    text.length <= 3000 &&
    globalThis.hljs?.getLanguage(language)
  ) {
    code.className = 'language-' + language
    globalThis.hljs.highlightElement(code)
  }
  if (!change || change[0] === change[1]) return code
  const [start, end] = change
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let offset = 0
  while (walker.nextNode()) {
    const token = walker.currentNode
    const after = offset + token.length
    if (start >= offset && start < after) range.setStart(token, start - offset)
    if (end > offset && end <= after) {
      range.setEnd(token, end - offset)
      const mark = element('mark', '', 'patchInlineChange')
      mark.append(range.extractContents())
      range.insertNode(mark)
      break
    }
    offset = after
  }
  return code
}

function fileExtBadge(path) {
  return fileIcon(path)
}

function formatCommentEntry(item) {
  const loc = item.endLine && item.endLine !== item.startLine
    ? `${item.file}:${item.startLine}-${item.endLine}`
    : `${item.file}:${item.startLine}`
  const snippet = String(item.snippet || '').trim().slice(0, 80)
  return snippet ? `关于 \`${loc}\`（\`${snippet}\`）：${item.text}` : `关于 \`${loc}\`：${item.text}`
}

export function reviewViewer(container, {
  reference,
  comment,
  loadFile,
  history,
  onQuickCommit,
  onRevertFile,
  onOpenFile,
  onSelectionChange,
  onCopy,
}) {
  let previous,
    historyId = null,
    selected = null,
    files = [],
    meta = {},
    railCollapsed = true,
    wrapLines = localStorage.getItem('fugue.reviewWrap') === '1',
    checkedFiles = new Set(),
    viewedFiles = new Set(),
    draftComments = [],
    activeHunkIdx = -1,
    selBubble = null
  const contexts = new WeakMap()

  const topBar = element('div', '', 'reviewTopBar')
  const topLeft = element('div', '', 'reviewTopLeft')
  const viewedBadge = element('span', '', 'reviewViewedProgress')
  viewedBadge.hidden = true
  topLeft.append(...(history ? [history] : []), viewedBadge)

  const topRight = element('div', '', 'reviewTopActions')
  const draftTrayBtn = button('', '查看并发送已暂存批注', () => openDraftTray(), 'reviewDraftTrayBtn')
  draftTrayBtn.hidden = true
  const draftTrayMenu = element('div', '', 'uiPopup reviewDraftTrayMenu')
  draftTrayMenu.popover = 'auto'
  const mergeSlot = element('div', '', 'mergeSlot')
  const commitWrap = element('button', '前往提交', 'reviewCommitTrigger')
  commitWrap.type = 'button'
  commitWrap.onclick = () => onQuickCommit?.('', files.map(f => f.path))
  commitWrap.hidden = true
  topRight.append(draftTrayBtn, mergeSlot, commitWrap)
  topBar.append(topLeft, topRight, draftTrayMenu)

  const split = element('div', '', 'reviewSplit railCollapsed')
  const diffCanvas = element('div', '', 'reviewDiffCanvas')
  const filesRail = element('div', '', 'reviewFilesRail')
  const railHead = element('div', '', 'reviewRailHead')
  const railList = element('div', '', 'reviewRailList')
  filesRail.append(railHead, railList)
  split.append(diffCanvas, filesRail)

  const fileSwitchMenu = element('div', '', 'uiPopup reviewFileSwitchMenu')
  fileSwitchMenu.popover = 'auto'
  const fileMoreMenu = element('div', '', 'uiPopup reviewFileMoreMenu')
  fileMoreMenu.popover = 'auto'

  const empty = element('div', '', 'reviewEmptyState')
  container.replaceChildren(topBar, split, empty, fileSwitchMenu, fileMoreMenu)

  const totals = (adds, removes) => {
    const count = element('span', '', 'reviewTotals')
    if (adds) count.append(element('span', '+' + adds, 'reviewAdded'))
    if (removes) count.append(element('span', '−' + removes, 'reviewRemoved'))
    return count
  }

  function clearSelBubble() {
    if (selBubble) {
      selBubble.remove()
      selBubble = null
    }
  }

  function updateDraftTrayBtn() {
    const n = draftComments.length
    draftTrayBtn.hidden = n === 0
    if (n > 0) {
      draftTrayBtn.replaceChildren(icon('chat', 13), element('span', `发送 ${n} 条批注`))
      draftTrayBtn.title = `已暂存 ${n} 条代码批注，点击预览或一键发给 AI`
    } else if (draftTrayMenu.matches(':popover-open')) {
      draftTrayMenu.hidePopover()
    }
  }

  function sendCommentsNow(list, autoSend = true) {
    if (!list.length) return
    const payload = list.length === 1
      ? formatCommentEntry(list[0])
      : '请按以下审查批注修改代码：\n' + list.map((c, i) => `${i + 1}. ${formatCommentEntry(c)}`).join('\n')
    if (comment) comment(payload, { autoSend })
    else reference(payload)
  }

  function openDraftTray() {
    if (draftTrayMenu.matches(':popover-open')) return draftTrayMenu.hidePopover()
    if (!draftComments.length) return
    renderDraftTrayMenu()
    draftTrayMenu.showPopover()
    const r = draftTrayBtn.getBoundingClientRect()
    const w = draftTrayMenu.offsetWidth || 320
    draftTrayMenu.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px'
    draftTrayMenu.style.top = Math.min(innerHeight - draftTrayMenu.offsetHeight - 8, r.bottom + 6) + 'px'
  }

  function renderDraftTrayMenu() {
    draftTrayMenu.replaceChildren()
    const head = element('div', '', 'reviewTrayHead')
    head.append(
      element('strong', `待发批注 (${draftComments.length})`),
      button('清空', '清空全部批注', () => {
        draftComments = []
        updateDraftTrayBtn()
        render()
      }, 'reviewTrayClear'),
    )
    draftTrayMenu.append(head)
    const list = element('div', '', 'reviewTrayList')
    for (const item of draftComments) {
      const row = element('div', '', 'reviewTrayItem')
      const loc = item.endLine && item.endLine !== item.startLine
        ? `${item.file}:${item.startLine}-${item.endLine}`
        : `${item.file}:${item.startLine}`
      const jump = button('', '跳转到 ' + loc, () => {
        draftTrayMenu.hidePopover()
        selectFile(item.file)
        requestAnimationFrame(() => scrollToLine(item.startLine))
      }, 'reviewTrayJump')
      jump.append(element('code', loc), element('span', item.text))
      const del = button('', '删除此批注', () => {
        draftComments = draftComments.filter(c => c.id !== item.id)
        updateDraftTrayBtn()
        if (draftComments.length) renderDraftTrayMenu()
        render()
      }, 'reviewTrayDel')
      del.append(icon('close', 12))
      row.append(jump, del)
      list.append(row)
    }
    draftTrayMenu.append(list)
    const foot = element('div', '', 'reviewTrayFoot')
    const insertBtn = button('填入追问框', '填入追问框稍后编辑', () => {
      const items = [...draftComments]
      draftComments = []
      draftTrayMenu.hidePopover()
      updateDraftTrayBtn()
      sendCommentsNow(items, false)
      render()
    }, 'diffCommentCancel')
    const sendAllBtn = button('全部发送给 AI', '立即发送全部批注给 AI', () => {
      const items = [...draftComments]
      draftComments = []
      draftTrayMenu.hidePopover()
      updateDraftTrayBtn()
      sendCommentsNow(items, true)
      render()
    }, 'diffCommentSend')
    foot.append(insertBtn, sendAllBtn)
    draftTrayMenu.append(foot)
  }

  function scrollToLine(lineNum) {
    const target = diffCanvas.querySelector(`.patchRow[data-line="${lineNum}"]`)
    if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  function getHunkAnchors() {
    const rows = [...diffCanvas.querySelectorAll('.patchRows > .patchRow')]
    const hunks = []
    let inChange = false
    for (const node of rows) {
      const isChange = node.classList.contains('add') || node.classList.contains('remove')
      if (isChange && !inChange) hunks.push(node)
      inChange = isChange
    }
    return hunks
  }

  function jumpHunk(delta) {
    const hunks = getHunkAnchors()
    if (!hunks.length) return
    if (activeHunkIdx < 0) {
      activeHunkIdx = delta > 0 ? 0 : hunks.length - 1
    } else {
      activeHunkIdx = (activeHunkIdx + delta + hunks.length) % hunks.length
    }
    const target = hunks[activeHunkIdx]
    diffCanvas.querySelectorAll('.patchRow.hunkFlash').forEach(n => n.classList.remove('hunkFlash'))
    target.classList.add('hunkFlash')
    target.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setTimeout(() => target.classList.remove('hunkFlash'), 900)
  }

  function stepFile(delta) {
    if (files.length < 2) return
    const idx = files.findIndex(f => f.path === selected)
    const nextIdx = (idx + delta + files.length) % files.length
    selectFile(files[nextIdx].path)
  }

  function selectFile(path) {
    selected = path
    activeHunkIdx = -1
    clearSelBubble()
    render()
  }

  async function prepareContext(file) {
    if (!loadFile || contexts.has(file) || !file.rows.some(row => row.kind === 'omitted')) return
    contexts.set(file, 'loading')
    const lines = await loadFile(file.path, true)
    if (!files.includes(file)) return
    contexts.set(file, lines)
    if (lines) {
      file.rows = file.rows.flatMap(row =>
        row.kind === 'omitted' ? contextRows(row, lines) : [row])
    }
    if (selected === file.path) render()
  }

  async function expandOmitted(file, row, limit) {
    const lines = contexts.get(file) || await loadFile(file.path)
    if (!lines || !files.includes(file) || !file.rows.includes(row)) return
    contexts.set(file, lines)
    file.rows = file.rows.flatMap(item =>
      item === row ? contextRows(row, lines, limit) : [item])
    if (selected === file.path) render()
  }

  function buildSavedCommentCard(item, file) {
    const card = element('div', '', 'diffSavedComment')
    const loc = item.endLine && item.endLine !== item.startLine
      ? `${item.file}:${item.startLine}-${item.endLine}`
      : `${item.file}:${item.startLine}`
    const head = element('div', '', 'diffSavedCommentHead')
    head.append(element('code', loc, 'diffCommentAnchor'), element('span', '已暂存批注', 'diffSavedBadge'))
    const acts = element('div', '', 'diffSavedCommentActs')
    const editBtn = button('', '编辑批注', () => {
      const anchorRow = card.previousElementSibling
      card.remove()
      if (anchorRow) openInlineComment(anchorRow, file, { next: item.startLine, text: item.snippet }, { endLine: item.endLine, existing: item })
    }, 'diffSavedActBtn')
    editBtn.append(icon('edit', 13))
    const delBtn = button('', '删除批注', () => {
      draftComments = draftComments.filter(c => c.id !== item.id)
      updateDraftTrayBtn()
      card.remove()
      renderFileSwitcherState()
    }, 'diffSavedActBtn danger')
    delBtn.append(icon('trash', 13))
    acts.append(editBtn, delBtn)
    head.append(acts)
    const body = element('p', item.text, 'diffSavedCommentText')
    card.append(head, body)
    return card
  }

  function openInlineComment(rowNode, file, row, opts = {}) {
    clearSelBubble()
    const existingBox = rowNode.nextElementSibling
    if (!opts.existing && existingBox?.classList.contains('diffCommentBox')) {
      existingBox.remove()
      return
    }
    rowNode.parentElement?.querySelectorAll('.diffCommentBox').forEach((n) => n.remove())
    const startLine = opts.startLine ?? row.next ?? row.old ?? 1
    const endLine = opts.endLine ?? startLine
    const anchor = endLine !== startLine ? `${file.path}:${startLine}-${endLine}` : `${file.path}:${startLine}`
    const snippet = opts.snippet ?? String(row.text || '').trim().slice(0, 80)

    const box = element('form', '', 'diffCommentBox')
    const head = element('div', '', 'diffCommentHead')
    head.append(
      element('code', anchor, 'diffCommentAnchor'),
      element('span', 'Ctrl+Enter 立即发送', 'diffCommentHint'),
    )
    const ta = document.createElement('textarea')
    ta.className = 'diffCommentInput'
    ta.rows = 2
    ta.placeholder = `对 ${anchor} 提出修改意见或问题…`
    if (opts.existing) ta.value = opts.existing.text

    const foot = element('div', '', 'diffCommentFoot')
    const cancel = button('取消', '取消批注', () => {
      box.remove()
      if (opts.existing) render()
    }, 'diffCommentCancel')
    const stageBtn = button(opts.existing ? '保存修改' : '加入批注清单', '暂存到批注清单，继续审查其他文件', () => {
      const msg = ta.value.trim()
      if (!msg) return ta.focus()
      if (opts.existing) {
        opts.existing.text = msg
      } else {
        draftComments.push({
          id: crypto.randomUUID(),
          file: file.path,
          startLine,
          endLine,
          snippet,
          text: msg,
        })
      }
      box.remove()
      updateDraftTrayBtn()
      render()
    }, 'diffCommentStage')
    const submit = element('button', '立即发送', 'diffCommentSend')
    submit.type = 'submit'
    foot.append(cancel, stageBtn, submit)
    box.append(head, ta, foot)

    box.onsubmit = (e) => {
      e.preventDefault()
      const msg = ta.value.trim()
      if (!msg) return ta.focus()
      if (opts.existing) {
        draftComments = draftComments.filter(c => c.id !== opts.existing.id)
        updateDraftTrayBtn()
      }
      sendCommentsNow([{ file: file.path, startLine, endLine, snippet, text: msg }], true)
      box.remove()
      if (opts.existing) render()
    }
    ta.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        box.remove()
        if (opts.existing) render()
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
        e.preventDefault()
        box.requestSubmit()
      }
    }
    rowNode.after(box)
    ta.focus()
  }

  function openFileSwitchPopover(anchorBtn) {
    if (fileSwitchMenu.matches(':popover-open')) return fileSwitchMenu.hidePopover()
    fileSwitchMenu.replaceChildren()
    let query = ''
    const head = element('div', '', 'reviewFileMenuHead')
    const allChecked = files.length > 0 && files.every(f => checkedFiles.has(f.path))
    head.append(element('span', `变更文件 (${files.length})`, 'reviewFileMenuTitle'))
    if (meta.selectable && files.length > 1) {
      head.append(button(
        allChecked ? '全不选' : '全选',
        allChecked ? '取消勾选全部文件' : '勾选全部文件',
        () => {
          if (allChecked) checkedFiles.clear()
          else checkedFiles = new Set(files.map(f => f.path))
          userUncheckedAll = checkedFiles.size === 0
          render()
          onSelectionChange?.(files.filter(f => checkedFiles.has(f.path)).map(f => f.path), files.length)
          if (fileSwitchMenu.matches(':popover-open')) {
            fileSwitchMenu.hidePopover()
            openFileSwitchPopover(anchorBtn)
          }
        },
        'reviewSelectToggle',
      ))
    }
    fileSwitchMenu.append(head)
    const list = element('div', '', 'reviewFileMenuList')
    const paintList = () => {
      list.replaceChildren()
      const q = query.trim().toLowerCase()
      const matched = q ? files.filter(f => f.path.toLowerCase().includes(q)) : files
      if (!matched.length) {
        list.append(element('p', '无匹配文件', 'reviewFileMenuEmpty'))
        return
      }
      for (const file of matched) {
        const isCurrent = file.path === selected
        const isViewed = viewedFiles.has(file.path)
        const slash = file.path.lastIndexOf('/')
        const commentCount = draftComments.filter(c => c.file === file.path).length
        const item = button(
          '',
          file.path,
          () => {
            fileSwitchMenu.hidePopover()
            selectFile(file.path)
          },
          'reviewRailItem' + (isCurrent ? ' active' : '') + (isViewed ? ' viewed' : '') + (meta.selectable && !checkedFiles.has(file.path) ? ' excluded' : ''),
        )
        item.title = file.path
        if (meta.selectable) {
          const box = document.createElement('input')
          box.type = 'checkbox'
          box.className = 'reviewFileCheck'
          box.checked = checkedFiles.has(file.path)
          box.setAttribute('aria-label', '选择合并 ' + file.path)
          box.onclick = (e) => e.stopPropagation()
          box.onchange = () => {
            if (box.checked) checkedFiles.add(file.path)
            else checkedFiles.delete(file.path)
            userUncheckedAll = checkedFiles.size === 0
            render()
            onSelectionChange?.(files.filter(f => checkedFiles.has(f.path)).map(f => f.path), files.length)
          }
          item.append(box)
        }
        const info = element('span', '', 'reviewRailInfo')
        info.append(
          element('span', file.path.slice(slash + 1), 'reviewRailName'),
          slash >= 0 ? element('small', file.path.slice(0, slash), 'reviewRailDir') : '',
        )
        item.append(fileExtBadge(file.path), info)
        if (commentCount) item.append(element('span', String(commentCount), 'reviewFileCommentDot'))
        if (isViewed) {
          const ck = icon('check', 13)
          ck.classList.add('reviewViewedTick')
          item.append(ck)
        }
        item.append(totals(file.adds, file.removes))
        list.append(item)
      }
    }
    if (files.length >= 6) {
      const search = document.createElement('input')
      search.type = 'search'
      search.className = 'reviewFileSearch'
      search.placeholder = '筛选文件…'
      search.oninput = () => { query = search.value; paintList() }
      fileSwitchMenu.append(search)
      requestAnimationFrame(() => search.focus())
    }
    paintList()
    fileSwitchMenu.append(list)
    fileSwitchMenu.showPopover()
    const r = anchorBtn.getBoundingClientRect()
    const w = fileSwitchMenu.offsetWidth || 320
    fileSwitchMenu.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left)) + 'px'
    fileSwitchMenu.style.top = Math.min(innerHeight - fileSwitchMenu.offsetHeight - 8, r.bottom + 6) + 'px'
  }

  function openFileMorePopover(anchorBtn, file) {
    if (fileMoreMenu.matches(':popover-open')) return fileMoreMenu.hidePopover()
    fileMoreMenu.replaceChildren()
    if (onOpenFile) {
      const openBtn = button('', '打开原文件', () => {
        fileMoreMenu.hidePopover()
        onOpenFile(file.path)
      }, 'reviewMoreOpt')
      openBtn.append(icon('external', 14), element('span', '打开原文件'))
      fileMoreMenu.append(openBtn)
    }
    const copyBtn = button('', '复制相对路径', () => {
      fileMoreMenu.hidePopover()
      navigator.clipboard.writeText(file.path).then(() => onCopy?.('已复制文件路径')).catch(() => {})
    }, 'reviewMoreOpt')
    copyBtn.append(icon('copy', 14), element('span', '复制路径'))
    fileMoreMenu.append(copyBtn)
    if (meta.selectable && onRevertFile) {
      const revertBtn = button('', '丢弃此文件改动', async () => {
        fileMoreMenu.hidePopover()
        await onRevertFile(file.path)
      }, 'reviewMoreOpt danger')
      revertBtn.append(icon('undoAll', 14), element('span', '丢弃此文件改动'))
      fileMoreMenu.append(revertBtn)
    }
    fileMoreMenu.showPopover()
    const r = anchorBtn.getBoundingClientRect()
    const w = fileMoreMenu.offsetWidth || 168
    fileMoreMenu.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px'
    fileMoreMenu.style.top = Math.min(innerHeight - fileMoreMenu.offsetHeight - 8, r.bottom + 6) + 'px'
  }

  function renderFileSwitcherState() {
    if (files.length > 1) {
      viewedBadge.hidden = false
      viewedBadge.textContent = `已审 ${viewedFiles.size}/${files.length}`
    } else {
      viewedBadge.hidden = true
    }
  }

  function renderPatch(file) {
    const area = element('div', '', 'reviewFileDetail')
    const head = element('div', '', 'reviewDiffFileHead')
    const slash = file.path.lastIndexOf('/')
    const fileIdx = files.findIndex(f => f.path === file.path)

    const switcher = button('', '切换变更文件', () => openFileSwitchPopover(switcher), 'reviewFileSwitchBtn')
    switcher.title = file.path
    switcher.append(
      fileExtBadge(file.path),
      element('strong', file.path.slice(slash + 1), 'reviewDiffBase'),
      ...(slash >= 0 ? [element('span', file.path.slice(0, slash), 'reviewDiffDir')] : []),
      ...(files.length > 1 ? [element('span', `${fileIdx + 1}/${files.length}`, 'reviewFileIndex')] : []),
      icon('down', 12),
    )

    const headRight = element('div', '', 'reviewDiffHeadRight')
    headRight.append(totals(file.adds, file.removes))

    const navGroup = element('div', '', 'reviewToolGroup')
    if (files.length > 1) {
      const prevF = button('', '上一个文件 (Alt+[)', () => stepFile(-1), 'reviewMiniIconBtn')
      prevF.title = '上一个文件 (Alt+[)'
      prevF.append(icon('left', 13))
      const nextF = button('', '下一个文件 (Alt+])', () => stepFile(1), 'reviewMiniIconBtn')
      nextF.title = '下一个文件 (Alt+])'
      nextF.append(icon('right', 13))
      navGroup.append(prevF, nextF)
    }
    const prevH = button('', '上一处改动 (Alt+↑)', () => jumpHunk(-1), 'reviewMiniIconBtn')
    prevH.title = '上一处改动 (Alt+↑)'
    prevH.append(icon('up', 13))
    const nextH = button('', '下一处改动 (Alt+↓)', () => jumpHunk(1), 'reviewMiniIconBtn')
    nextH.title = '下一处改动 (Alt+↓)'
    nextH.append(icon('down', 13))
    navGroup.append(prevH, nextH)
    headRight.append(navGroup)

    const isViewed = viewedFiles.has(file.path)
    const viewedBtn = button('', isViewed ? '取消已审标记' : '标记为已审', () => {
      if (viewedFiles.has(file.path)) viewedFiles.delete(file.path)
      else viewedFiles.add(file.path)
      render()
    }, 'reviewViewedBtn' + (isViewed ? ' active' : ''))
    viewedBtn.setAttribute('aria-pressed', String(isViewed))
    viewedBtn.title = isViewed ? '已审阅（点击取消）' : '标记此文件为已审阅'
    viewedBtn.append(icon('check', 13), element('span', '已审'))
    headRight.append(viewedBtn)

    const wrapBtn = button('换行', '切换自动换行', () => {
      wrapLines = !wrapLines
      localStorage.setItem('fugue.reviewWrap', wrapLines ? '1' : '0')
      patch.classList.toggle('wrapLines', wrapLines)
      wrapBtn.setAttribute('aria-pressed', String(wrapLines))
    }, 'reviewWrapBtn')
    wrapBtn.setAttribute('aria-pressed', String(wrapLines))
    wrapBtn.title = wrapLines ? '关闭自动换行' : '开启自动换行'
    headRight.append(wrapBtn)

    const moreBtn = button('', '更多文件操作', () => openFileMorePopover(moreBtn, file), 'reviewMiniIconBtn')
    moreBtn.title = '更多文件操作'
    moreBtn.append(icon('more', 14))
    headRight.append(moreBtn)

    const toggleRail = button(
      '',
      railCollapsed ? '展开变更文件侧栏' : '收起变更文件侧栏',
      () => {
        railCollapsed = !railCollapsed
        split.classList.toggle('railCollapsed', railCollapsed)
        toggleRail.setAttribute('aria-pressed', String(!railCollapsed))
        toggleRail.title = railCollapsed ? '展开变更文件侧栏' : '收起变更文件侧栏'
      },
      'reviewRailToggleBtn',
    )
    toggleRail.setAttribute('aria-pressed', String(!railCollapsed))
    toggleRail.title = railCollapsed ? '展开变更文件侧栏' : '收起变更文件侧栏'
    toggleRail.append(icon('dock', 14))
    headRight.append(toggleRail)

    head.append(switcher, headRight)

    const patch = element('div', '', 'reviewPatch' + (wrapLines ? ' wrapLines' : ''))
    patch.setAttribute('role', 'region')
    patch.setAttribute('aria-label', '文件差异')
    patch.tabIndex = 0
    const rows = element('div', '', 'patchRows')
    patch.append(rows)

    patch.onmouseup = () => {
      clearSelBubble()
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.rangeCount) return
      const range = sel.getRangeAt(0)
      if (!rows.contains(range.commonAncestorContainer)) return
      const startRow = (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement)?.closest('.patchRow[data-line]')
      const endRow = (range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement)?.closest('.patchRow[data-line]')
      if (!startRow || !endRow) return
      const l1 = Number(startRow.dataset.line), l2 = Number(endRow.dataset.line)
      if (!Number.isFinite(l1) || !Number.isFinite(l2)) return
      const startLine = Math.min(l1, l2), endLine = Math.max(l1, l2)
      const anchorRow = l2 >= l1 ? endRow : startRow
      const selectedText = sel.toString().trim().replace(/\s+/g, ' ').slice(0, 80)
      if (!selectedText) return
      const rect = range.getBoundingClientRect()
      const bubble = button(
        startLine === endLine ? `批注 L${startLine}` : `批注 L${startLine}–L${endLine}`,
        '对所选代码添加批注',
        (e) => {
          e.stopPropagation()
          clearSelBubble()
          sel.removeAllRanges()
          openInlineComment(anchorRow, file, { next: startLine, text: selectedText }, { startLine, endLine, snippet: selectedText })
        },
        'diffSelCommentBubble',
      )
      bubble.prepend(icon('plus', 12))
      bubble.onmousedown = (e) => e.preventDefault()
      document.body.append(bubble)
      const bw = bubble.offsetWidth || 116
      const bh = bubble.offsetHeight || 28
      bubble.style.left = Math.max(8, Math.min(innerWidth - bw - 8, rect.left + rect.width / 2 - bw / 2)) + 'px'
      bubble.style.top = Math.max(8, rect.top - bh - 6) + 'px'
      selBubble = bubble
    }
    patch.onscroll = () => clearSelBubble()

    const extension = file.path.split('.').at(-1).toLowerCase()
    const aliases = {
      mjs: 'javascript',
      cjs: 'javascript',
      jsx: 'javascript',
      tsx: 'typescript',
      yml: 'yaml',
      sh: 'bash',
      rs: 'rust',
      rb: 'ruby',
    }
    const language = Object.hasOwn(aliases, extension)
      ? aliases[extension]
      : extension
    const changes = editsWithinLines(file.rows)
    const fileComments = draftComments.filter(c => c.file === file.path)
    area.append(head, patch)
    let index = 0
    function appendRows() {
      const block = document.createDocumentFragment()
      for (const [offset, row] of file.rows
        .slice(index, index + 800)
        .entries()) {
        const absIndex = index + offset
        const node = element('div', '', 'patchRow ' + row.kind)
        if (row.kind === 'omitted') {
          if (contexts.get(file) === 'loading') continue
          const bar = element('div', '', 'diffExpandBar')
          bar.append(element('span', row.text, 'diffExpandLabel'))
          if (loadFile && row.newStart) {
            if (row.count > 2 * contextStep) {
              bar.append(button(
                '+' + contextStep + ' 行', '展开未改动上下文行',
                () => expandOmitted(file, row, contextStep), 'diffExpandBtn',
              ))
            }
            bar.append(button(
              '展开全部', '展开该段全部未改动行',
              () => expandOmitted(file, row, Infinity), 'diffExpandBtn subtle',
            ))
          }
          node.append(bar)
        } else if (row.kind === 'range') {
          node.append(element('span', row.text))
        } else {
          const lineNum = row.next ?? row.old ?? 1
          node.dataset.line = String(lineNum)
          const anchor = file.path + ':' + lineNum
          const addCell = element('span', '', 'diffCommentCell')
          const addComment = button(
            '+',
            '对 ' + anchor + ' 添加行内批注',
            (e) => {
              e.stopPropagation()
              openInlineComment(node, file, row)
            },
            'diffLineCommentBtn',
          )
          addComment.title = '对第 ' + lineNum + ' 行写批注'
          addCell.append(addComment)
          const gutter = button(
            '',
            '引用或复制 ' + anchor,
            () => reference(anchor),
            'patchGutter',
          )
          gutter.title = '点击引用 ' + anchor + ' 到追问'
          gutter.append(
            element('span', row.old ?? ''),
            element('span', row.next ?? ''),
          )
          const code = highlightCode(
            row.text,
            language,
            changes.get(absIndex),
          )
          node.append(
            addCell,
            gutter,
            element(
              'span',
              { add: '+', remove: '−' }[row.kind] || ' ',
              'patchSign',
            ),
            code,
          )
        }
        block.append(node)
        if (row.kind !== 'omitted' && row.kind !== 'range') {
          const lineNum = row.next ?? row.old ?? 1
          for (const c of fileComments) {
            if ((c.endLine ?? c.startLine) === lineNum) {
              block.append(buildSavedCommentCard(c, file))
            }
          }
        }
      }
      index += 800
      rows.append(block)
      if (index < file.rows.length) {
        const more = button(
          '显示更多改动',
          '显示更多改动',
          () => {
            more.remove()
            appendRows()
          },
          'reviewMore',
        )
        patch.append(more)
      }
    }
    if (file.rows.length) appendRows()
    else patch.append(element('p', '此文件只有路径或属性变更。', 'reviewEmpty'))
    return area
  }

  container.onkeydown = (e) => {
    if (!files.length || !e.altKey || e.ctrlKey || e.metaKey) return
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return
    if (e.key === 'ArrowDown') { e.preventDefault(); jumpHunk(1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); jumpHunk(-1) }
    else if (e.key === '[') { e.preventDefault(); stepFile(-1) }
    else if (e.key === ']') { e.preventDefault(); stepFile(1) }
  }
  const isNarrowRailOverlay = () => !railCollapsed && split.isConnected && split.clientWidth > 0 && split.clientWidth < 720
  function syncRailToggleUi() {
    split.classList.toggle('railCollapsed', railCollapsed)
    const toggleBtn = diffCanvas.querySelector('.reviewRailToggleBtn')
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', String(!railCollapsed))
      toggleBtn.title = railCollapsed ? '展开变更文件侧栏' : '收起变更文件侧栏'
    }
  }

  document.addEventListener('pointerdown', (e) => {
    if (selBubble && !selBubble.contains(e.target)) clearSelBubble()
    if (isNarrowRailOverlay() && !filesRail.contains(e.target) && !e.target.closest?.('.reviewRailToggleBtn')) {
      railCollapsed = true
      syncRailToggleUi()
    }
  })

  function render() {
    clearSelBubble()
    const hasFiles = files.length > 0
    topBar.hidden = !hasFiles && !historyId
    split.hidden = !hasFiles
    split.classList.toggle('railCollapsed', railCollapsed)
    empty.hidden = hasFiles
    updateDraftTrayBtn()
    renderFileSwitcherState()
    if (!hasFiles) {
      empty.replaceChildren(
        element('strong', '暂无待审阅的代码变更', 'gitEmptyTitle'),
        element('p', '当任务修改项目文件后，可在此逐文件查看红绿代码差异并一键应用或提交。', 'gitEmptyDesc'),
      )
      return
    }
    commitWrap.hidden = !(meta.isGit && meta.canCommit && onQuickCommit)
    const totalAdds = files.reduce((c, f) => c + f.adds, 0)
    const totalRemoves = files.reduce((c, f) => c + f.removes, 0)
    const allChecked = files.length > 0 && files.every((f) => checkedFiles.has(f.path))
    const checkedCount = files.filter((f) => checkedFiles.has(f.path)).length
    railHead.replaceChildren(
      element('span', '变更文件', 'reviewRailTitle'),
      element('span', meta.selectable ? `${checkedCount}/${files.length}` : String(files.length), 'sideCountPill'),
      totals(totalAdds, totalRemoves),
    )
    if (meta.selectable && files.length > 1) {
      const toggleAll = button(
        allChecked ? '全不选' : '全选',
        allChecked ? '取消勾选全部文件' : '勾选全部文件',
        () => {
          if (allChecked) checkedFiles.clear()
          else checkedFiles = new Set(files.map((f) => f.path))
          userUncheckedAll = checkedFiles.size === 0
          render()
          onSelectionChange?.(files.filter((f) => checkedFiles.has(f.path)).map((f) => f.path), files.length)
        },
        'reviewSelectToggle',
      )
      railHead.append(toggleAll)
    }
    const closeRailBtn = button('', '收起文件侧栏', () => {
      railCollapsed = true
      syncRailToggleUi()
    }, 'reviewRailCloseBtn')
    closeRailBtn.title = '收起文件侧栏'
    closeRailBtn.append(icon('close', 13))
    railHead.append(closeRailBtn)

    if (!files.some((f) => f.path === selected)) selected = files[0]?.path || null
    const activeFile = files.find((f) => f.path === selected) || files[0]

    railList.replaceChildren(
      ...files.map((file) => {
        const isCurrent = file.path === activeFile?.path
        const isViewed = viewedFiles.has(file.path)
        const slash = file.path.lastIndexOf('/')
        const commentCount = draftComments.filter(c => c.file === file.path).length
        const item = button(
          '',
          file.path,
          () => {
            if (isNarrowRailOverlay()) railCollapsed = true
            selectFile(file.path)
          },
          'reviewRailItem' + (isCurrent ? ' active' : '') + (isViewed ? ' viewed' : '') + (meta.selectable && !checkedFiles.has(file.path) ? ' excluded' : ''),
        )
        item.title = file.path
        item.setAttribute('aria-current', isCurrent ? 'true' : 'false')
        const info = element('span', '', 'reviewRailInfo')
        info.append(
          element('span', file.path.slice(slash + 1), 'reviewRailName'),
          slash >= 0 ? element('small', file.path.slice(0, slash), 'reviewRailDir') : '',
        )
        if (meta.selectable) {
          const box = document.createElement('input')
          box.type = 'checkbox'
          box.className = 'reviewFileCheck'
          box.checked = checkedFiles.has(file.path)
          box.setAttribute('aria-label', '选择合并 ' + file.path)
          box.onclick = (e) => e.stopPropagation()
          box.onchange = () => {
            if (box.checked) checkedFiles.add(file.path)
            else checkedFiles.delete(file.path)
            userUncheckedAll = checkedFiles.size === 0
            render()
            onSelectionChange?.(files.filter((f) => checkedFiles.has(f.path)).map((f) => f.path), files.length)
          }
          item.append(box)
        }
        item.append(fileExtBadge(file.path), info)
        if (commentCount) item.append(element('span', String(commentCount), 'reviewFileCommentDot'))
        if (isViewed) {
          const ck = icon('check', 12)
          ck.classList.add('reviewViewedTick')
          item.append(ck)
        }
        item.append(totals(file.adds, file.removes))
        return item
      }),
    )

    if (activeFile) prepareContext(activeFile)
    diffCanvas.replaceChildren(activeFile ? renderPatch(activeFile) : '')
  }

  let userUncheckedAll = false
  const update = (diff = '', paths = [], change = null, nextMeta = {}) => {
    const metaChanged =
      nextMeta.title !== meta.title ||
      nextMeta.isGit !== meta.isGit ||
      nextMeta.canCommit !== meta.canCommit ||
      nextMeta.selectable !== meta.selectable
    const pathsKey = JSON.stringify(paths || [])
    const sameInputs = previous === diff && historyId === change && !metaChanged && update._lastPaths === pathsKey
    meta = nextMeta || {}
    if (sameInputs) return

    const diffChanged = previous !== diff || update._lastPaths !== pathsKey
    previous = diff
    historyId = change
    update._lastPaths = pathsKey
    files = parseDiff(diff, paths)
    if (diffChanged) {
      checkedFiles = new Set(files.map((f) => f.path))
      viewedFiles = new Set()
      userUncheckedAll = false
      const validPaths = new Set(files.map(f => f.path))
      draftComments = draftComments.filter(c => validPaths.has(c.file))
    } else {
      const valid = new Set(files.map((f) => f.path))
      checkedFiles = new Set([...checkedFiles].filter((p) => valid.has(p)))
      if (!checkedFiles.size && files.length && !userUncheckedAll) {
        checkedFiles = new Set(files.map((f) => f.path))
      }
    }
    if (!files.some((file) => file.path === selected)) selected = files[0]?.path || null
    render()
    if (meta.selectable) {
      onSelectionChange?.(files.filter((f) => checkedFiles.has(f.path)).map((f) => f.path), files.length)
    }
  }
  update.getSelectedFiles = () => {
    const picked = files.filter((f) => checkedFiles.has(f.path)).map((f) => f.path)
    if (!picked.length && files.length && !userUncheckedAll) {
      checkedFiles = new Set(files.map((f) => f.path))
      return files.map((f) => f.path)
    }
    return picked
  }
  update.getTotals = () => ({
    files: files.length,
    adds: files.reduce((c, f) => c + f.adds, 0),
    removes: files.reduce((c, f) => c + f.removes, 0),
  })
  update.getFiles = () => files.map((f) => ({ path: f.path, adds: f.adds, removes: f.removes }))
  update.selectFile = selectFile
  update.clearDraftComments = () => {
    draftComments = []
    updateDraftTrayBtn()
    render()
  }
  return update
}
