import { capsuleSections, formatCapsulePrompt } from '/capsule.mjs'

const PERM_OPTIONS = [
  { key: 'readonly', label: '只读分析' },
  { key: 'default', label: '请求审查' },
  { key: 'auto', label: '自动' },
  { key: 'full', label: '完全访问' },
]

function cleanCheckText(raw) {
  return String(raw || '').replace(/^(?:约束\s*[:：]\s*)?(?:验收标准\s*[·:：]\s*)+/i, '').trim()
}

function shortModel(token, assignmentTitle) {
  if (!token) return '自动分配'
  const id = String(token).replace(/^@/, '').split(':')[0]
  if (typeof assignmentTitle === 'function') {
    try { return assignmentTitle(token, id) } catch {}
  }
  return String(token).replace(/^@/, '').replace(':', ' · ')
}

function attachCtrlEnter(container, handler) {
  const onKey = (e) => {
    if (!container.isConnected) {
      window.removeEventListener('keydown', onKey)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      const active = document.activeElement
      if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT') && active.value.trim()) return
      e.preventDefault()
      handler()
    }
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}

export function renderQuestionCard({ questions = [], onSubmit, onSkip, busy = false, el, icon }) {
  const list = Array.isArray(questions) ? questions.filter(q => q && q.question) : []
  const card = el('div', '', 'fgCard fgQuestionCard')
  if (!list.length) return card

  let step = 0
  const answers = list.map(() => null)

  function finish(skipped = false) {
    if (busy) return
    if (skipped) {
      onSkip?.()
      return
    }
    const collected = list.map((q, i) => ({
      id: q.id || ('q' + i),
      question: q.question,
      answer: answers[i]?.label || '',
      value: answers[i]?.value || answers[i]?.label || '',
    })).filter(a => a.answer)
    if (!collected.length) return
    const summaryText = collected.length === 1
      ? collected[0].answer
      : collected.map((a, i) => `${i + 1}. ${a.question}\n答：${a.answer}`).join('\n')
    onSubmit?.({
      text: summaryText,
      answers: collected,
      questionAnswer: {
        question: collected[0].question,
        answer: collected.length === 1 ? collected[0].answer : collected.map(a => a.answer).join('；'),
        value: collected.length === 1 ? collected[0].value : '',
        answers: collected,
      },
    })
  }

  function render() {
    card.replaceChildren()
    const q = list[step]
    const head = el('div', '', 'fgQHead')
    const titleWrap = el('div', '', 'fgQTitle')
    titleWrap.append(icon('ask', 15), el('span', '问题'))
    if (list.length > 1) {
      titleWrap.append(el('span', `${step + 1} / ${list.length}`, 'fgQStepBadge'))
    }
    head.append(titleWrap)

    const headRight = el('div', '', 'fgQHeadRight')
    if (list.length > 1 && step > 0) {
      const prevBtn = el('button', '上一题', 'fgGhostBtn')
      prevBtn.type = 'button'
      prevBtn.disabled = busy
      prevBtn.onclick = () => { step--; render() }
      headRight.append(prevBtn)
    }
    const closeBtn = el('button', '', 'fgIconClose')
    closeBtn.type = 'button'
    closeBtn.title = '跳过此问题'
    closeBtn.setAttribute('aria-label', '跳过此问题')
    closeBtn.disabled = busy
    closeBtn.append(icon('close', 14))
    closeBtn.onclick = () => finish(true)
    headRight.append(closeBtn)
    head.append(headRight)

    const prompt = el('div', q.question, 'fgQPrompt')
    const optList = el('div', '', 'fgQOptions')
    const currentAns = answers[step]

    const chooseOption = (opt) => {
      if (busy) return
      answers[step] = { label: opt.label, value: opt.value || opt.label }
      if (step < list.length - 1) {
        step++
        render()
      } else {
        finish(false)
      }
    }

    ;(q.options || []).forEach((opt, idx) => {
      const row = el('button', '', 'fgQOption')
      row.type = 'button'
      row.disabled = busy
      if (currentAns && currentAns.label === opt.label) row.classList.add('selected')
      if (opt.recommended) row.classList.add('recommended')
      const num = el('span', String(idx + 1), 'fgQNum')
      const copy = el('div', '', 'fgQOptCopy')
      const top = el('div', '', 'fgQOptTop')
      top.append(el('span', opt.label, 'fgQOptLabel'))
      if (opt.recommended) top.append(el('span', '推荐', 'fgRecPill'))
      copy.append(top)
      if (opt.desc) copy.append(el('small', opt.desc, 'fgQOptDesc'))
      const arrow = el('span', '', 'fgQArrow')
      arrow.append(icon('right', 14))
      row.append(num, copy, arrow)
      row.onclick = () => chooseOption(opt)
      optList.append(row)
    })

    const foot = el('div', '', 'fgQFoot')
    const inputWrap = el('div', '', 'fgQInputWrap')
    const input = el('input', '', 'fgQInput')
    input.type = 'text'
    input.placeholder = '或自行撰写回复…'
    input.disabled = busy || q.allowCustom === false
    if (currentAns && !(q.options || []).some(o => o.label === currentAns.label)) {
      input.value = currentAns.label
    }
    inputWrap.append(icon('edit', 14), input)

    const skipBtn = el('button', '跳过', 'fgPillBtn')
    skipBtn.type = 'button'
    skipBtn.disabled = busy
    skipBtn.onclick = () => {
      if (step < list.length - 1) {
        step++
        render()
      } else {
        finish(true)
      }
    }

    const sendBtn = el('button', step < list.length - 1 ? '下一题' : '发送', 'fgPillBtn primary')
    sendBtn.type = 'button'
    const updateSendState = () => {
      const hasVal = !!input.value.trim() || !!answers[step]
      sendBtn.disabled = busy || !hasVal
    }
    updateSendState()
    input.oninput = updateSendState
    const submitCustom = () => {
      const v = input.value.trim()
      if (v) {
        chooseOption({ label: v, value: v })
      } else if (answers[step]) {
        if (step < list.length - 1) { step++; render() }
        else finish(false)
      }
    }
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        submitCustom()
      }
    }
    sendBtn.onclick = submitCustom

    foot.append(inputWrap, skipBtn, sendBtn)
    card.append(head, prompt, optList, foot)
  }

  const onNumberKey = (e) => {
    if (!card.isConnected) {
      window.removeEventListener('keydown', onNumberKey)
      return
    }
    if (busy || e.ctrlKey || e.metaKey || e.altKey) return
    const tag = document.activeElement?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return
    const n = Number(e.key)
    const opts = list[step]?.options || []
    if (Number.isInteger(n) && n >= 1 && n <= opts.length) {
      e.preventDefault()
      const opt = opts[n - 1]
      answers[step] = { label: opt.label, value: opt.value || opt.label }
      if (step < list.length - 1) { step++; render() }
      else finish(false)
    }
  }
  window.addEventListener('keydown', onNumberKey)

  render()
  return card
}

export function renderAnsweredBubble({ questionAnswer, canEdit = false, onEdit, el, icon }) {
  const wrap = el('div', '', 'fgAnsweredBubble')
  const pairs = Array.isArray(questionAnswer?.answers) && questionAnswer.answers.length
    ? questionAnswer.answers
    : [{ question: questionAnswer?.question || '', answer: questionAnswer?.answer || '' }]
  for (const pair of pairs) {
    const row = el('div', '', 'fgAnsweredRow')
    if (pair.question) row.append(el('div', pair.question, 'fgAnsweredQ'))
    row.append(el('div', pair.answer, 'fgAnsweredA'))
    wrap.append(row)
  }
  if (canEdit && typeof onEdit === 'function') {
    const editBtn = el('button', '修改回答', 'fgAnsweredEdit')
    editBtn.type = 'button'
    editBtn.prepend(icon('edit', 12))
    editBtn.onclick = onEdit
    wrap.append(editBtn)
  }
  return wrap
}

export function renderPlanConfirmCard({
  plan,
  onConfirm,
  onSave,
  onCancel,
  onPatch,
  onPickModel,
  busy = false,
  el,
  icon,
  assignmentTitle,
}) {
  const card = el('div', '', 'fgCard fgPlanCard')
  if (!plan) return card

  const steps = Array.isArray(plan.steps) ? plan.steps : []
  const head = el('div', '', 'fgPlanHead')
  const titleLine = el('div', '', 'fgPlanTitleRow')
  titleLine.append(icon('criteria', 16), el('strong', plan.title || '执行方案'))
  head.append(titleLine)

  const chips = el('div', '', 'fgPlanMeta')
  const leadModels = [...new Set(steps.map(s => shortModel(s.assignment || s.hint?.token, assignmentTitle)).filter(Boolean))]
  if (leadModels.length) chips.append(el('span', leadModels.slice(0, 2).join(' / '), 'fgMetaChip'))
  chips.append(el('span', `${steps.length} 个步骤`, 'fgMetaChip'))
  if (steps.length > 1 && plan.parallel !== false) chips.append(el('span', '支持并行', 'fgMetaChip'))
  if (plan.reviewer || plan.review?.token) chips.append(el('span', '独立复核', 'fgMetaChip'))
  if (plan.readOnly || plan.taskPermission === 'readonly') chips.append(el('span', '只读分析', 'fgMetaChip accent'))
  else if (plan.fullAccess || plan.taskPermission === 'full') chips.append(el('span', '完全访问', 'fgMetaChip warn'))
  if (plan.modeKind === 'goal' && !plan.readOnly && plan.taskPermission !== 'readonly') chips.append(el('span', '自动验证与修复', 'fgMetaChip accent'))
  if (plan.budget?.low) chips.append(el('span', '额度偏低，请核对后确认', 'fgMetaChip warn'))
  head.append(chips)
  card.append(head)

  const summaryItems = steps.slice(0, 2).map(s => s.title).filter(Boolean)
  if (summaryItems.length) {
    card.append(el('p', summaryItems.join('；') + (steps.length > 2 ? ` 等 ${steps.length} 项` : ''), 'fgPlanSummary'))
  }

  const details = el('details', '', 'fgPlanDetails')
  const sum = el('summary')
  sum.append(icon('right', 12), el('span', '查看分工与验收要求'))
  details.append(sum)

  const detailBody = el('div', '', 'fgPlanDetailBody')
  if (steps.length) {
    const stepList = el('div', '', 'fgPlanSteps')
    steps.forEach((s, idx) => {
      const row = el('div', '', 'fgPlanStepRow')
      const idxEl = el('span', String(idx + 1), 'fgStepIndex')
      const titleEl = el('span', s.title, 'fgStepTitle')
      const token = s.assignment || s.hint?.token || ''
      const modelBtn = el('button', shortModel(token, assignmentTitle), 'fgModelPill')
      modelBtn.type = 'button'
      modelBtn.disabled = busy || !onPickModel
      modelBtn.title = '点击快速更换本步执行模型（不消耗额外规划额度）'
      modelBtn.onclick = () => onPickModel?.(idx, s, modelBtn)
      row.append(idxEl, titleEl, modelBtn)
      stepList.append(row)
    })
    const revToken = plan.reviewer || plan.review?.token
    if (revToken) {
      const revRow = el('div', '', 'fgPlanStepRow reviewRow')
      revRow.append(el('span', '检', 'fgStepIndex review'), el('span', '独立只读复核', 'fgStepTitle'))
      const revBtn = el('button', shortModel(revToken, assignmentTitle), 'fgModelPill')
      revBtn.type = 'button'
      revBtn.disabled = busy || !onPickModel
      revBtn.onclick = () => onPickModel?.(-1, { token: revToken, review: true }, revBtn)
      revRow.append(revBtn)
      stepList.append(revRow)
    }
    detailBody.append(stepList)
  }

  if (plan.contractIssue) detailBody.append(el('div', plan.contractIssue, 'fgPlanChecks'))
  for (const [title, paths] of [['允许修改范围', plan.contract?.allowedPaths], ['必交文件', plan.contract?.files]]) {
    if (!paths?.length) continue
    const box = el('div', '', 'fgPlanChecks')
    box.append(el('div', title, 'fgPlanSubLabel'), el('div', paths.join('、')))
    detailBody.append(box)
  }

  if (Array.isArray(plan.checks) && plan.checks.length) {
    const checkBox = el('div', '', 'fgPlanChecks')
    checkBox.append(el('div', '验收标准', 'fgPlanSubLabel'))
    const ul = el('ul')
    for (const c of plan.checks) {
      const clean = cleanCheckText(c)
      if (clean) ul.append(el('li', clean))
    }
    checkBox.append(ul)
    detailBody.append(checkBox)
  }

  const activePerm = plan.readOnly ? 'readonly' : plan.taskPermission || (plan.fullAccess ? 'full' : 'default')
  if (typeof onPatch === 'function') {
    const controls = el('div', '', 'fgPlanControls')
    const permRow=el('label','','fgSwitchRow')
    const select=el('select')
    select.setAttribute('aria-label','本次任务权限')
    for(const {key,label} of PERM_OPTIONS){
      const opt=el('option',label)
      opt.value=key
      select.append(opt)
    }
    select.value=activePerm
    select.disabled=busy
    select.onchange=()=>onPatch({permission:select.value})
    permRow.append(el('strong','本次任务权限'),select)
    controls.append(permRow)
    const verifyRow = el('div', '', 'fgSwitchRow')
    const verifyCopy = el('div', '', 'fgSwitchCopy')
    verifyCopy.append(el('strong', '自动验证与修复'), el('small', '完成后按结果自动返工（最多 3 轮）'))
    const verifySwitch = el('button', '', 'fastSwitch')
    verifySwitch.type = 'button'
    verifySwitch.setAttribute('role', 'switch')
    const isOn = plan.modeKind === 'goal'
    verifySwitch.setAttribute('aria-checked', String(isOn))
    verifySwitch.setAttribute('aria-label', '自动验证与修复')
    verifySwitch.disabled = busy
    const toggleVerify = () => {
      if (verifySwitch.disabled) return
      onPatch({ autoVerify: !isOn })
    }
    verifySwitch.onclick = (e) => { e.stopPropagation(); toggleVerify() }
    verifyRow.onclick = toggleVerify
    verifyRow.append(verifyCopy, verifySwitch)
    if(activePerm!=='readonly')controls.append(verifyRow)
    detailBody.append(controls)
  }

  details.append(detailBody)
  card.append(details)

  const actions = el('div', '', 'fgPlanActions')
  const startBtn = el('button', '开始执行', 'fgPrimaryCta')
  startBtn.type = 'button'
  startBtn.title = '开始执行 (Ctrl+Enter)'
  startBtn.disabled = busy || !!plan.blocked
  startBtn.onclick = () => onConfirm?.()
  actions.append(startBtn)

  if (onSave) {
    const saveBtn = el('button', '存为待办', 'fgSecondaryCta')
    saveBtn.type = 'button'
    saveBtn.disabled = busy || !!plan.blocked
    saveBtn.onclick = () => onSave()
    actions.append(saveBtn)
  }
  if (onCancel) {
    const cancelBtn = el('button', '取消', 'fgGhostBtn')
    cancelBtn.type = 'button'
    cancelBtn.disabled = busy
    cancelBtn.onclick = () => onCancel()
    actions.append(cancelBtn)
  }
  card.append(actions)

  if (!busy && !plan.blocked && onConfirm) {
    attachCtrlEnter(card, () => onConfirm())
  }
  return card
}

export function renderScheduleConfirmCard({ schedule, onConfirm, onCancel, onPatch, busy = false, el, icon }) {
  const card = el('div', '', 'fgCard fgPlanCard fgScheduleCard')
  if (!schedule) return card
  const head = el('div', '', 'fgPlanHead')
  const titleLine = el('div', '', 'fgPlanTitleRow')
  titleLine.append(icon('schedule', 16), el('strong', '定时巡检安排'))
  head.append(titleLine)
  const chips = el('div', '', 'fgPlanMeta')
  chips.append(el('span', schedule.ai ? 'AI 只读复核' : '仅本地状态', 'fgMetaChip accent'))
  if (schedule.limit) chips.append(el('span', `最多 ${schedule.limit} 次`, 'fgMetaChip'))
  head.append(chips)
  card.append(head)

  card.append(el('p', schedule.goal || '', 'fgPlanSummary'))

  if (typeof onPatch === 'function') {
    const toggleRow = el('div', '', 'fgSegRow')
    const aiBtn = el('button', 'AI 只读复核', 'fgSegBtn' + (schedule.ai ? ' active' : ''))
    const localBtn = el('button', '仅本地状态（不耗额度）', 'fgSegBtn' + (!schedule.ai ? ' active' : ''))
    aiBtn.type = localBtn.type = 'button'
    aiBtn.disabled = localBtn.disabled = busy
    aiBtn.onclick = () => onPatch({ scheduleAi: true })
    localBtn.onclick = () => onPatch({ scheduleAi: false })
    toggleRow.append(aiBtn, localBtn)
    card.append(toggleRow)
  }

  const actions = el('div', '', 'fgPlanActions')
  const confirmBtn = el('button', '确认创建', 'fgPrimaryCta')
  confirmBtn.type = 'button'
  confirmBtn.title = '确认创建 (Ctrl+Enter)'
  confirmBtn.disabled = busy
  confirmBtn.onclick = () => onConfirm?.()
  const cancelBtn = el('button', '取消', 'fgGhostBtn')
  cancelBtn.type = 'button'
  cancelBtn.disabled = busy
  cancelBtn.onclick = () => onCancel?.()
  actions.append(confirmBtn, cancelBtn)
  card.append(actions)

  if (!busy && onConfirm) attachCtrlEnter(card, () => onConfirm())
  return card
}

export function renderLocalConfirmCard({ title, detail, onConfirm, onCancel, busy = false, el, icon }) {
  const card = el('div', '', 'fgCard fgPlanCard fgLocalCard')
  const head = el('div', '', 'fgPlanHead')
  const titleLine = el('div', '', 'fgPlanTitleRow')
  titleLine.append(icon('shield', 16), el('strong', title || '确认应用更改'))
  head.append(titleLine)
  card.append(head)
  if (detail) card.append(el('p', detail, 'fgPlanSummary'))
  const actions = el('div', '', 'fgPlanActions')
  const ok = el('button', '确认应用', 'fgPrimaryCta')
  ok.type = 'button'
  ok.title = '确认应用 (Ctrl+Enter)'
  ok.disabled = busy
  ok.onclick = () => onConfirm?.()
  const cancel = el('button', '取消', 'fgGhostBtn')
  cancel.type = 'button'
  cancel.disabled = busy
  cancel.onclick = () => onCancel?.()
  actions.append(ok, cancel)
  card.append(actions)
  if (!busy && onConfirm) attachCtrlEnter(card, () => onConfirm())
  return card
}

export function renderCapsuleInspector({ capsule, include = {}, onChange, el }) {
  const box = el('div', '', 'fgCapsuleModal')
  const sections = capsuleSections(capsule)
  const state = { ...include }
  const preview = el('pre', formatCapsulePrompt(capsule, state), 'fgCapsulePreview')
  const list = el('div', '', 'fgCapsuleChecks')
  for (const sec of sections) {
    const label = el('label', '', 'fgCapsuleRow')
    const cb = el('input')
    cb.type = 'checkbox'
    cb.checked = state[sec.key] !== false
    cb.onchange = () => {
      state[sec.key] = cb.checked
      preview.textContent = formatCapsulePrompt(capsule, state) || '（已取消所有交接字段）'
      onChange?.({ ...state })
    }
    const textWrap = el('div', '', 'fgCapsuleRowText')
    textWrap.append(el('strong', sec.label), el('small', sec.preview.slice(0, 140)))
    label.append(cb, textWrap)
    list.append(label)
  }
  box.append(list, el('div', '将带入目标对话的结构化内容', 'fgPlanSubLabel'), preview)
  return box
}

export function renderTimelineDivider({ kind = 'compaction', label, detail, preview, el, icon }) {
  const text = label || (kind === 'reset' ? '从此处开始新话题' : '已压缩对话为摘要')
  const body = String(preview || '').trim()
  if (!body) {
    const row = el('div', '', 'fgTimelineDivider ' + kind)
    row.setAttribute('role', 'separator')
    const pill = el('span', '', 'fgDividerPill')
    pill.append(icon(kind === 'reset' ? 'refresh' : 'compact', 13), el('span', text))
    if (detail) pill.title = detail
    row.append(pill)
    return row
  }
  const wrap = el('div', '', 'fgTimelineDividerWrap ' + kind)
  const row = el('div', '', 'fgTimelineDivider ' + kind)
  row.setAttribute('role', 'separator')
  const pill = document.createElement('button')
  pill.type = 'button'
  pill.className = 'fgDividerPill expandable'
  pill.setAttribute('aria-expanded', 'false')
  pill.title = detail ? detail + ' · 点击预览摘要内容' : '点击预览压缩保留的对话摘要'
  const arrow = icon('down', 12)
  arrow.classList.add('fgDividerArrow')
  pill.append(icon(kind === 'reset' ? 'refresh' : 'compact', 13), el('span', text), arrow)
  const panel = el('pre', body, 'fgDividerPreview')
  panel.hidden = true
  pill.onclick = () => {
    const nextOpen = panel.hidden
    panel.hidden = !nextOpen
    pill.setAttribute('aria-expanded', String(nextOpen))
  }
  row.append(pill)
  wrap.append(row, panel)
  return wrap
}

export function renderApprovalCard({ approval, onDecide, onDeclineWithNote, el, icon }) {
  const card = el('div', '', 'fgApprovalCard taskApproval')
  card.setAttribute('role', 'alert')
  if (!approval) return card

  const isHost = !!approval.host
  const targetLabel = isHost
    ? [approval.protocol, approval.host].filter(Boolean).join(' · ')
    : String(approval.command || '').trim()

  const head = el('div', '', 'fgApprovalHead')
  head.append(
    icon(isHost ? 'globe' : 'terminal', 16),
    el('span', isHost ? `允许访问 ${approval.host}？` : '允许在沙箱外执行此命令？'),
  )
  card.append(head)

  const subText = [approval.reason, approval.cwd].filter(Boolean).join(' · ')
  if (subText) card.append(el('p', subText, 'fgApprovalSub'))
  if (targetLabel) card.append(el('pre', targetLabel, 'fgApprovalCmd'))

  const ruleTarget = String(approval.ruleLabel || targetLabel || '').trim()
  const options = [
    { key: 'approveOnce', label: '是，仅允许这一次' },
  ]
  if (approval.session) {
    options.push({ key: 'approveSession', label: `是，本次会话内不再提醒「${ruleTarget.slice(0, 48)}」` })
  }
  if (approval.rule) {
    options.push({
      key: 'approveProject',
      label: isHost
        ? `是，本项目以后不再提醒域名「${approval.host}」`
        : `是，本项目以后不再提醒「${ruleTarget.slice(0, 48)}」`,
    })
  }
  const declineIndex = options.length
  let selected = 0
  let busy = false

  const optList = el('div', '', 'fgQOptions')
  const rowEls = []
  const declineInput = el('input')
  declineInput.type = 'text'
  declineInput.placeholder = '否（告诉智能体接下来该做什么，可选）…'

  const submit = async () => {
    if (busy) return
    busy = true
    updateVisual()
    try {
      if (selected === declineIndex) {
        const note = declineInput.value.trim()
        if (note && typeof onDeclineWithNote === 'function') await onDeclineWithNote(note)
        else await onDecide('declineOnce')
      } else {
        await onDecide(options[selected].key)
      }
    } finally {
      busy = false
      if (card.isConnected) updateVisual()
    }
  }

  options.forEach((opt, i) => {
    const row = el('button', '', 'fgQOption')
    row.type = 'button'
    row.append(el('span', String(i + 1), 'fgQNum'), el('span', opt.label, 'fgQOptLabel'))
    row.onclick = () => {
      selected = i
      updateVisual()
    }
    row.ondblclick = () => { selected = i; submit() }
    rowEls.push(row)
    optList.append(row)
  })

  const declineRow = el('div', '', 'fgApprovalDeclineRow')
  declineRow.append(el('span', String(declineIndex + 1), 'fgQNum'), declineInput)
  declineRow.onclick = () => {
    selected = declineIndex
    updateVisual()
    declineInput.focus()
  }
  declineInput.onfocus = () => {
    selected = declineIndex
    updateVisual()
  }
  declineInput.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      selected = declineIndex
      submit()
    }
  }
  rowEls.push(declineRow)
  optList.append(declineRow)
  card.append(optList)

  const foot = el('div', '', 'fgApprovalFoot')
  const hint = el('small', !approval.rule && !approval.session ? '此请求仅支持单次授权 · 数字键 1–2 快选' : `按数字键 1–${declineIndex + 1} 选择，回车提交`)
  const submitBtn = el('button', '提交', 'fgPrimaryCta')
  submitBtn.type = 'button'
  submitBtn.onclick = submit
  foot.append(hint, submitBtn)
  card.append(foot)

  function updateVisual() {
    rowEls.forEach((r, idx) => r.classList.toggle('selected', idx === selected))
    submitBtn.disabled = busy
    for (const r of rowEls) if (r.tagName === 'BUTTON') r.disabled = busy
    declineInput.disabled = busy
  }
  updateVisual()

  const onKey = (e) => {
    if (!card.isConnected) {
      window.removeEventListener('keydown', onKey)
      return
    }
    if (busy || e.ctrlKey || e.metaKey || e.altKey) return
    const tag = document.activeElement?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return
    const n = Number(e.key)
    if (Number.isInteger(n) && n >= 1 && n <= declineIndex + 1) {
      e.preventDefault()
      selected = n - 1
      updateVisual()
      if (selected === declineIndex) declineInput.focus()
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      selected = (selected + 1) % (declineIndex + 1)
      updateVisual()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      selected = (selected + declineIndex) % (declineIndex + 1)
      updateVisual()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      submit()
    }
  }
  window.addEventListener('keydown', onKey)
  return card
}

export function renderPrCard({
  pr,
  projectName = '',
  busy = false,
  readOnlyHub = false,
  el,
  icon,
  onDispatch,
  onReview,
  onSnooze,
  onOpenUrl,
}) {
  const card = el('div', '', 'fgCard fgPlanCard fgPrCard')
  if (!pr) return card

  const head = el('div', '', 'fgPlanHead')
  const titleLine = el('div', '', 'fgPlanTitleRow')
  titleLine.append(icon('pullRequest', 16), el('strong', `#${pr.number} ${pr.title || ''}`))
  if (pr.url && onOpenUrl) {
    titleLine.classList.add('fgPrClickable')
    titleLine.title = `在 GitHub 查看 PR #${pr.number}`
    titleLine.onclick = () => onOpenUrl(pr.url)
  }
  head.append(titleLine)

  const chips = el('div', '', 'fgPlanMeta')
  if (projectName) chips.append(el('span', projectName, 'fgMetaChip'))
  if (pr.headRefName) {
    const br = el('span', `${pr.headRefName} → ${pr.baseRefName || 'main'}`, 'fgMetaChip fgPrBranchChip')
    br.translate = false
    chips.append(br)
  }
  for (const tag of pr.reasonTags || []) {
    const warn = ['CI 失败', '合并冲突', '需修改', 'Fork'].includes(tag)
    const accent = ['CI 通过', '可合并'].includes(tag)
    chips.append(el('span', tag, 'fgMetaChip' + (warn ? ' warn' : accent ? ' accent' : '')))
  }
  head.append(chips)
  card.append(head)

  if (pr.summary) {
    card.append(el('p', pr.summary, 'fgPlanSummary'))
  }

  const details = el('details', '', 'fgPlanDetails')
  const sum = el('summary')
  sum.append(icon('right', 12), el('span', '查看 PR 详情与检查项'))
  details.append(sum)

  const detailBody = el('div', '', 'fgPlanDetailBody')
  const metaLine = [
    pr.repo,
    pr.author && '@' + pr.author,
    pr.commentCount ? `${pr.commentCount} 条评论` : '',
    pr.updatedAt ? `更新于 ${new Date(pr.updatedAt).toLocaleString()}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  if (metaLine) detailBody.append(el('div', metaLine, 'fgPrDetailMeta'))

  if (Array.isArray(pr.failedChecks) && pr.failedChecks.length) {
    const checkBox = el('div', '', 'fgPlanChecks')
    checkBox.append(el('div', '失败检查', 'fgPlanSubLabel'))
    const ul = el('ul')
    for (const c of pr.failedChecks) {
      ul.append(el('li', `${c.name} (${c.state})`))
    }
    checkBox.append(ul)
    detailBody.append(checkBox)
  }

  if (pr.bodyExcerpt) {
    const descBox = el('div', '', 'fgPlanChecks')
    descBox.append(el('div', 'PR 摘要', 'fgPlanSubLabel'), el('p', pr.bodyExcerpt, 'fgPrExcerpt'))
    detailBody.append(descBox)
  }

  if (pr.url && onOpenUrl) {
    const extBtn = el('button', '在 GitHub 查看', 'fgGhostBtn fgPrExtLink')
    extBtn.type = 'button'
    extBtn.prepend(icon('external', 13))
    extBtn.onclick = () => onOpenUrl(pr.url)
    detailBody.append(extBtn)
  }

  details.append(detailBody)
  card.append(details)

  const actions = el('div', '', 'fgPlanActions')
  if (!readOnlyHub) {
    if (pr.isCrossRepository) {
      const reviewBtn = el('button', '只读复核', 'fgPrimaryCta')
      reviewBtn.type = 'button'
      reviewBtn.disabled = busy
      reviewBtn.title = '外部 Fork PR：以该项目主 Agent 启动隔离只读审查并跳转'
      reviewBtn.onclick = () => onReview?.()
      actions.append(reviewBtn)

      if (onDispatch) {
        const fixBtn = el('button', '隔离区修改', 'fgSecondaryCta')
        fixBtn.type = 'button'
        fixBtn.disabled = busy
        fixBtn.title = '在隔离工作区基于此 PR 修改并导出为本地分支（不会推送到 origin）'
        fixBtn.onclick = () => onDispatch()
        actions.append(fixBtn)
      }
    } else {
      const startBtn = el('button', '派给主 Agent', 'fgPrimaryCta')
      startBtn.type = 'button'
      startBtn.disabled = busy
      startBtn.title = '以该项目主 Agent 基于此 PR 最新提交启动隔离任务并跳转'
      startBtn.onclick = () => onDispatch?.()
      actions.append(startBtn)

      if (onReview) {
        const reviewBtn = el('button', '仅只读复核', 'fgSecondaryCta')
        reviewBtn.type = 'button'
        reviewBtn.disabled = busy
        reviewBtn.title = '不改代码，仅启动只读 PR 审查并跳转'
        reviewBtn.onclick = () => onReview()
        actions.append(reviewBtn)
      }
    }
  } else if (pr.url && onOpenUrl) {
    const viewBtn = el('button', '在 GitHub 查看', 'fgSecondaryCta')
    viewBtn.type = 'button'
    viewBtn.onclick = () => onOpenUrl(pr.url)
    actions.append(viewBtn)
  }

  if (onSnooze) {
    const ignoreBtn = el('button', '忽略', 'fgGhostBtn')
    ignoreBtn.type = 'button'
    ignoreBtn.disabled = busy
    ignoreBtn.title = '暂不提醒此 PR（有新提交、评论或 CI 变化时将自动重新提醒）'
    ignoreBtn.onclick = () => onSnooze()
    actions.append(ignoreBtn)
  }

  card.append(actions)
  return card
}
