import { icon } from '/ui.js'
import { parseDiff, contextRows, contextStep } from '/diff.mjs'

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
import {fileIcon} from '/file-icons.js'
function fileExtBadge(path) {return fileIcon(path)}

export function reviewViewer(container, { reference, comment, loadFile, history, onQuickCommit, onRevertFile, onSelectionChange }) {
  let previous,
    historyId = null,
    selected = null,
    files = [],
    meta = {},
    railCollapsed = false,
    checkedFiles = new Set()
  const contexts = new WeakMap()

  const topBar = element('div', '', 'reviewTopBar')
  const contextPill = element('div', '', 'reviewTurnContext')
  const contextTag = element('span', '需求', 'reviewTurnTag')
  const contextText = element('span', '', 'reviewTurnText')
  contextPill.append(contextTag, contextText)
  const topRight = element('div', '', 'reviewTopActions')
  const mergeSlot = element('div', '', 'mergeSlot')
  const commitWrap = element('button','前往提交','reviewCommitTrigger')
  commitWrap.type='button'
  commitWrap.onclick=()=>onQuickCommit?.('',files.map(f=>f.path))
  commitWrap.hidden = true
  topRight.append(...(history ? [history] : []), mergeSlot, commitWrap)
  topBar.append(contextPill, topRight)

  const split = element('div', '', 'reviewSplit')
  const diffCanvas = element('div', '', 'reviewDiffCanvas')
  const filesRail = element('div', '', 'reviewFilesRail')
  const railHead = element('div', '', 'reviewRailHead')
  const railList = element('div', '', 'reviewRailList')
  filesRail.append(railHead, railList)
  split.append(diffCanvas, filesRail)
  const mobile=element('button','','mobileReview')
  mobile.type='button'
  topBar.prepend(mobile)
  function mobileView(view){
    split.dataset.mobile=view
    mobile.textContent=(view==='list'?'收起':'查看')+' '+files.length+' 个文件 · +'+files.reduce((n,f)=>n+f.adds,0)+' −'+files.reduce((n,f)=>n+f.removes,0)
  }
  mobile.onclick=()=>mobileView(split.dataset.mobile==='list'?'summary':'list')

  const empty = element('div', '', 'reviewEmptyState')
  container.replaceChildren(topBar, split, empty)

  const totals = (adds, removes) => {
    const count = element('span', '', 'reviewTotals')
    if (adds) count.append(element('span', '+' + adds, 'reviewAdded'))
    if (removes) count.append(element('span', '−' + removes, 'reviewRemoved'))
    return count
  }

  function selectFile(path) {
    selected = path
    mobileView('diff')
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

  function openInlineComment(rowNode, file, row) {
    const existing = rowNode.nextElementSibling
    if (existing?.classList.contains('diffCommentBox')) {
      existing.remove()
      return
    }
    rowNode.parentElement?.querySelectorAll('.diffCommentBox').forEach((n) => n.remove())
    const lineNum = row.next ?? row.old ?? 1
    const anchor = `${file.path}:${lineNum}`
    const box = element('form', '', 'diffCommentBox')
    const head = element('div', '', 'diffCommentHead')
    head.append(
      element('code', anchor, 'diffCommentAnchor'),
      element('span', '行内批注 · 将带入任务追问', 'diffCommentHint'),
    )
    const ta = document.createElement('textarea')
    ta.className = 'diffCommentInput'
    ta.rows = 2
    ta.placeholder = `对 ${anchor} 提出修改意见或问题…`
    const foot = element('div', '', 'diffCommentFoot')
    const cancel = button('取消', '取消批注', () => box.remove(), 'diffCommentCancel')
    const submit = element('button', '发送到追问', 'diffCommentSend')
    submit.type = 'submit'
    foot.append(cancel, submit)
    box.append(head, ta, foot)
    box.onsubmit = (e) => {
      e.preventDefault()
      const msg = ta.value.trim()
      if (!msg) return
      const snippet = String(row.text || '').trim().slice(0, 72)
      const payload = snippet
        ? `关于 \`${anchor}\`（\`${snippet}\`）：${msg}`
        : `关于 \`${anchor}\`：${msg}`
      if (comment) comment(payload)
      else reference(payload)
      box.remove()
    }
    ta.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        box.remove()
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey) && !e.isComposing) {
        e.preventDefault()
        box.requestSubmit()
      }
    }
    rowNode.after(box)
    ta.focus()
  }

  function renderPatch(file) {
    const area = element('div', '', 'reviewFileDetail')
    const head = element('div', '', 'reviewDiffFileHead')
    const slash = file.path.lastIndexOf('/')
    const nameWrap = element('div', '', 'reviewDiffFileName')
    nameWrap.title = file.path
    nameWrap.append(
      fileExtBadge(file.path),
      element('strong', file.path.slice(slash + 1), 'reviewDiffBase'),
      slash >= 0 ? element('span', file.path.slice(0, slash), 'reviewDiffDir') : '',
    )
    const headRight = element('div', '', 'reviewDiffHeadRight')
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
    headRight.append(totals(file.adds, file.removes))
    if (meta.selectable && onRevertFile) {
      const revertBtn = button(
        '丢弃此文件',
        '丢弃 ' + file.path + ' 的改动',
        async () => {
          revertBtn.disabled = true
          try {
            await onRevertFile(file.path)
          } finally {
            if (revertBtn.isConnected) revertBtn.disabled = false
          }
        },
        'reviewRevertFileBtn',
      )
      revertBtn.title = '从隔离工作区撤销此文件的改动'
      headRight.append(revertBtn)
    }
    headRight.append(toggleRail)
    head.append(nameWrap, headRight)

    const patch = element('div', '', 'reviewPatch')
    patch.setAttribute('role', 'region')
    patch.setAttribute('aria-label', '文件差异')
    patch.tabIndex = 0
    const rows = element('div', '', 'patchRows')
    patch.append(rows)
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
          const anchor = file.path + ':' + (row.next ?? row.old)
          const addComment = button(
            '+',
            '对 ' + anchor + ' 添加行内批注',
            (e) => {
              e.stopPropagation()
              openInlineComment(node, file, row)
            },
            'diffLineCommentBtn',
          )
          addComment.title = '对第 ' + (row.next ?? row.old) + ' 行写批注'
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
            addComment,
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

  function render() {
    const hasFiles = files.length > 0
    topBar.hidden = !hasFiles && !historyId
    split.hidden = !hasFiles
    split.classList.toggle('railCollapsed', railCollapsed)
    empty.hidden = hasFiles
    if (!hasFiles) {
      empty.replaceChildren(
        element('strong', '暂无待审阅的代码变更', 'gitEmptyTitle'),
        element('p', '当任务修改项目文件后，可在此逐文件查看红绿代码差异并一键应用或提交。', 'gitEmptyDesc'),
      )
      return
    }
    const promptText = String(meta.title || '当前任务变更').trim()
    contextText.textContent = promptText
    contextPill.title = promptText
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
          render()
          onSelectionChange?.(files.filter((f) => checkedFiles.has(f.path)).map((f) => f.path), files.length)
        },
        'reviewSelectToggle',
      )
      railHead.append(toggleAll)
    }

    if (!files.some((f) => f.path === selected)) selected = files[0]?.path || null
    const activeFile = files.find((f) => f.path === selected) || files[0]

    railList.replaceChildren(
      ...files.map((file) => {
        const isCurrent = file.path === activeFile?.path
        const slash = file.path.lastIndexOf('/')
        const item = button(
          '',
          file.path,
          () => selectFile(file.path),
          'reviewRailItem' + (isCurrent ? ' active' : '') + (meta.selectable && !checkedFiles.has(file.path) ? ' excluded' : ''),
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
            render()
            onSelectionChange?.(files.filter((f) => checkedFiles.has(f.path)).map((f) => f.path), files.length)
          }
          item.append(box)
        }
        item.append(fileExtBadge(file.path), info, totals(file.adds, file.removes))
        return item
      }),
    )

    if (activeFile) prepareContext(activeFile)
    diffCanvas.replaceChildren(activeFile ? renderPatch(activeFile) : '')
  }

  const update = (diff = '', paths = [], change = null, nextMeta = {}) => {
    const metaChanged =
      nextMeta.title !== meta.title ||
      nextMeta.isGit !== meta.isGit ||
      nextMeta.canCommit !== meta.canCommit ||
      nextMeta.selectable !== meta.selectable
    meta = nextMeta || {}
    if (previous === diff && historyId === change && !metaChanged) return

    const prevDiff = previous
    previous = diff
    historyId = change
    files = parseDiff(diff, paths)
    mobileView('summary')
    if (prevDiff !== diff) {
      checkedFiles = new Set(files.map((f) => f.path))
    } else {
      const valid = new Set(files.map((f) => f.path))
      checkedFiles = new Set([...checkedFiles].filter((p) => valid.has(p)))
      if (!checkedFiles.size && files.length) checkedFiles = new Set(files.map((f) => f.path))
    }
    if (!files.some((file) => file.path === selected)) selected = files[0]?.path || null
    render()
    if (meta.selectable) {
      onSelectionChange?.(files.filter((f) => checkedFiles.has(f.path)).map((f) => f.path), files.length)
    }
  }
  update.getSelectedFiles = () => files.filter((f) => checkedFiles.has(f.path)).map((f) => f.path)
  update.getTotals = () => ({
    files: files.length,
    adds: files.reduce((c, f) => c + f.adds, 0),
    removes: files.reduce((c, f) => c + f.removes, 0),
  })
  update.selectFile = selectFile
  return update
}
