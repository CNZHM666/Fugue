import {icon} from '/ui.js'
import { agentLabel, agentSummary, assignmentInfo, mark } from '/agents.js'
export async function importDialog(ui) {
  const { api, modal, btn, el, flush } = ui
  await flush()
  const chosen = new Set()
  const sheet = el('div', '', 'importSheet'),
    search = el('input'),
    filter = el('label', '', 'filterBox')
  search.type = 'search'
  search.placeholder = '搜索当前项目的对话…'
  search.setAttribute('aria-label', '搜索本机会话')
  filter.append(el('i', '', 'searchGlass'), search)
  const list = el('div', '', 'sessionList projectSessions'),
    status = el('div', '', 'listCaption')
  status.setAttribute('role', 'status')
  const actions = el('div', '', 'importFooter'),
    file = el('input')
  file.type = 'file'
  file.accept = '.json,.jsonl,.txt,.md'
  file.hidden = true
  file.setAttribute('aria-label', '选择对话文件')
  const confirm = btn(
    '引用外部对话',
    async () => {
      confirm.disabled=true
      try{
        const selected=sessions.filter(s=>chosen.has(s.key))
        if(selected.length>ui.referenceSlots())throw Error('引用总数不能超过 6 项。')
        const refs=await Promise.all(selected.map(stage))
        if(visible())attach(refs)
      }finally{tally()}
    },
    'primary',
  )
  const fallback = btn('选择对话文件', () => file.click(), 'importFile')
  fallback.prepend(icon('upload',15))
  actions.append(fallback, file, confirm)
  const tabs = el('div', '', 'historyTabs')
  sheet.append(filter, tabs, status, list, actions)
  const title = '引用外部对话 · ' + ui.root.split(/[\\/]/).at(-1)
  const dock = ui.chatPane
  if (ui.currentRoot() !== ui.root) return
  if (dock) dock.replaceChildren(sheet)
  else modal(title, sheet)
  function backButton(){const b=btn('返回',back,'usageBack');b.prepend(icon('back',20));return b}
  const back = () => dock ? document.querySelector('dialog').close() : modal(title, sheet)
  const visible = () => sheet.isConnected && (dock ? !dock.hidden : document.querySelector('dialog').open)
  let sessions = [],
    source = ''
  function renderBriefCard(brief, provider, compact = false) {
    if (!brief || (!brief.goal && !brief.conclusion && !brief.files?.length)) return null
    const card = el('section', '', 'chatBriefCard' + (compact ? ' compact' : ''))
    const head = el('div', '', 'chatBriefHead')
    head.append(
      icon('sparkle', 14),
      el('strong', '交接简报'),
      el('small', `${agentLabel(provider)} · ${brief.rounds || 0} 轮`),
    )
    card.append(head)
    if (brief.goal) {
      const row = el('div', '', 'chatBriefRow')
      row.append(el('span', '原目标', 'chatBriefKey'), el('p', brief.goal, 'chatBriefVal'))
      card.append(row)
    }
    const classified=Object.values(brief.signals||{}).flat()
    const recent=brief.followups?.filter(value=>!classified.includes(value))
    if (recent?.length) {
      const row = el('div', '', 'chatBriefRow')
      const list = el('ul', '', 'chatBriefList')
      for (const item of recent) list.append(el('li', item))
      row.append(el('span', '近期调整', 'chatBriefKey'), list)
      card.append(row)
    }
    for(const [key,label] of Object.entries({constraints:'明确要求',rejected:'方案调整',done:'已报告进展',pending:'待处理'})){
      const lines=brief.signals?.[key]
      if(!lines?.length)continue
      const row=el('div','','chatBriefRow')
      row.append(el('span',label,'chatBriefKey'),el('p',lines.join('\n'),'chatBriefVal pre'))
      card.append(row)
    }
    if (brief.files?.length) {
      const row = el('div', '', 'chatBriefRow')
      const chips = el('div', '', 'chatBriefFiles')
      for (const f of brief.files.slice(0, compact ? 6 : 12)) chips.append(el('code', f))
      row.append(el('span', '涉及文件', 'chatBriefKey'), chips)
      card.append(row)
    }
    if (brief.conclusion&&!classified.includes(brief.conclusion)) {
      const row = el('div', '', 'chatBriefRow')
      const text = brief.conclusion
      const clipped = text.length > (compact ? 220 : 420)
      const val = el('p', clipped ? text.slice(0, compact ? 220 : 420) + '…' : text, 'chatBriefVal pre')
      row.append(el('span', '最新结论', 'chatBriefKey'), val)
      if (clipped && !compact) {
        let expanded = false
        const more = btn('展开完整结论', () => {
          expanded = !expanded
          val.textContent = expanded ? text : text.slice(0, 420) + '…'
          more.textContent = expanded ? '收起结论' : '展开完整结论'
        }, 'chatExpandBtn')
        more.type = 'button'
        row.append(more)
      }
      card.append(row)
    }
    return card
  }
  const requestFor=s=>s.archive?{root:ui.root,archive:s.archive}:{root:ui.root,provider:s.provider,key:s.key}
  const stage=s=>api('chat-stage',requestFor(s))
  function attach(ref){
    if(ui.currentRoot()!==ui.root)throw Error('项目已切换，请重新选择。')
    ui.attachChatRef(ref)
    document.querySelector('dialog')?.close()
    ui.closeTools?.()
  }
  function showPreview(data,save){
    const controls=el('div','','sheetActions')
    const submit=async scope=>{
      const ref=await save()
      if(controls.isConnected&&document.querySelector('dialog').open)attach({...ref,scope})
    }
    controls.append(backButton())
    if(data.canResume&&ui.canNative&&ui.available?.includes(data.provider)){
      const native=btn('原生续接',()=>{
        const field=el('textarea','','chatBridgeInput')
        field.placeholder='接下来希望原 Agent 做什么？'
        const launch=btn('确认直写并续接',async()=>{
          if(!field.value.trim()||launch.disabled)return
          launch.disabled=true
          try{
            await flush()
            const ref=await save()
            if(!field.isConnected||!document.querySelector('dialog').open||ui.currentRoot()!==ui.root)return
            const run=await api('chat-follow',{root:ui.root,id:ref.id,agent:data.provider,input:field.value.trim(),resume:true})
            document.querySelector('dialog').close()
            await ui.sync()
            if(ui.currentRoot()===ui.root)await ui.openRun(run.id)
          }finally{launch.disabled=false}
        },'primary')
        modal('原生续接',el('strong',data.title),el('p',agentLabel(data.provider)+' 将在当前项目目录直接继续原会话，修改不会经过隔离工作区。'),field,launch)
        field.focus()
      },'textButton')
      controls.append(native)
    }
    if(data.rounds>1)controls.append(btn('仅最后一轮',()=>submit('last'),'textButton'))
    controls.append(btn('引用摘要',()=>submit('brief'),'primary'))
    const details=el('details','','chatHistoryDrawer')
    details.append(el('summary','最近消息 · '+Math.min(data.count,6)+' / '+data.count),messages(el,data.messages))
    modal(data.title,renderBriefCard(data.brief,data.provider,true)||el('span'),details,controls)
  }
  async function preview(session){
    const data=await api('chat-preview',requestFor(session))
    if(visible())showPreview(data,()=>stage(session))
  }
  function drawTabs() {
    tabs.replaceChildren()
    for (const id of ['', ...new Set(sessions.map((x) => x.provider))]) {
      const b = btn(id ? agentLabel(id) : '全部', () => {
        source = id
        draw()
      })
      b.setAttribute('aria-pressed', String(id === source))
      tabs.append(b)
    }
    tabs.hidden = tabs.children.length < 3
  }
  function tally() {
    confirm.textContent = chosen.size
      ? '引用 ' + chosen.size + ' 条'
      : '引用外部对话'
    confirm.disabled = chosen.size === 0
  }
  function draw() {
    drawTabs()
    const term = search.value.trim().toLowerCase()
    const matches = sessions.filter(
      (session) =>
        (!source || session.provider === source) &&
        (session.name + ' ' + agentLabel(session.provider))
          .toLowerCase()
          .includes(term),
    )
    status.textContent = matches.length + ' 条本机会话'
    list.replaceChildren()
    for (const session of matches) {
      const row = el('div', '', 'sessionRow')
      const box = el('input')
      box.type = 'checkbox'
      box.setAttribute('aria-label', '选择 ' + session.name)
      box.checked = chosen.has(session.key)
      box.onchange = () => {
        if (box.checked && chosen.size >= 6) {
          box.checked = false
          status.textContent = '一次最多引用 6 条。'
          return
        }
        if (box.checked) chosen.add(session.key)
        else chosen.delete(session.key)
        tally()
      }
      const title = btn('', () => preview(session), 'sessionCopy')
      title.title = '预览并继续对话'
      row.onclick = (e) => {
        if (!e.target.closest('button,input')) title.click()
      }
      const info = [
        agentLabel(session.provider),
        session.rounds == null ? '' : session.rounds + ' 轮',
        session.archive?'已保存':session.archived ? '已归档' : '',
      ].filter(Boolean)
      const headLine = el('div', '', 'sessionTitleRow')
      headLine.append(mark(session.provider), el('strong', session.name))
      title.append(headLine, el('small', info.join(' · ')))
      const quickAttach = btn('引用', async (e) => {
        e?.stopPropagation?.()
        quickAttach.disabled = true
        try {
          await flush()
          const ref=await stage(session)
          if(visible())attach(ref)
        } catch (err) {
          ui.report?.(err)
        } finally {
          if (quickAttach.isConnected) quickAttach.disabled = false
        }
      }, 'sessionAttachBtn', '引用摘要到输入框')
      quickAttach.type = 'button'
      const time = new Date(session.date)
      row.append(
        box,
        title,
        quickAttach,
        el(
          'time',
          time.toLocaleDateString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
          }),
        ),
      )
      list.append(row)
    }
    filter.hidden = status.hidden = !sessions.length
    actions.hidden = !sessions.length
    if (!sessions.length) {
      const empty = el('div', '', 'importEmptyCard')
      const badge = el('div', '', 'importEmptyIcon')
      badge.append(icon('history', 24))
      const drop = el('button', '', 'importDropZone')
      drop.type = 'button'
      drop.onclick = () => file.click()
      drop.append(
        icon('upload', 18),
        el('strong', '拖入对话文件，或点击选择'),
        el('small', '支持 JSONL、JSON、Markdown 和文本'),
      )
      empty.append(
        badge,
        el('h3', '还没有可引用的对话'),
        el('p', '只显示当前项目的本机会话和已保存记录。'),
        drop,
      )
      list.append(empty)
    } else {
      if (!actions.contains(fallback)) actions.prepend(fallback)
      if (!matches.length)
        list.append(
          el(
            'p',
            term ? '没有匹配的会话。' : '当前筛选下没有可引用的对话。',
            'emptyState',
          ),
        )
    }
    tally()
  }
  search.oninput = draw
  async function readFile(f, action) {
    if (/\.jsonl$/i.test(f.name)) {
      const req = await fetch('/log-' + action, {
        method: 'POST',
        headers: {
          'X-Fugue-Token': document.querySelector('meta[name=token]').content,
          'X-Fugue-Project': encodeURIComponent(ui.root),
        },
        body: f,
      })
      const data = await req.json()
      if (!req.ok) throw Error(data.error)
      return data
    }
    if (f.size > 24 * 1024 * 1024)
      throw Error('请选择 24 MB 以内的文件，或使用 JSONL。')
    return api('chat-' + action, {
      root: ui.root,
      raw: await f.text(),
      name: f.name,
    })
  }
  sheet.ondragover = e => { if(e.dataTransfer.types.includes('Files'))e.preventDefault() }
  sheet.ondrop = e => {
    if(!e.dataTransfer.files.length)return
    e.preventDefault()
    e.stopPropagation()
    previewFile(e.dataTransfer.files[0])
  }
  file.onchange = () => previewFile(file.files[0])
  async function previewFile(f) {
    if (!f) return
    try {
      const data = await readFile(f, 'preview')
      if (!visible()) return
      showPreview(data,()=>readFile(f,'stage'))
    } catch (error) {
      status.hidden=false
      status.textContent = error.message
    } finally {
      file.value = ''
    }
  }
  tally()
  status.textContent = '正在扫描当前项目…'
  try {
    const found = await api('chat-list', { root: ui.root })
    if (!sheet.isConnected) return
    sessions = found.sessions
    draw()
  } catch (error) {
    status.textContent = error.message
  }
}
let chatMd
function renderChatProse(el, text) {
  const wrap = el('div', '', 'chatMsgBody')
  if (window.markdownit) {
    chatMd ??= window.markdownit({ html: false, breaks: true, linkify: false })
    try {
      wrap.innerHTML = chatMd.render(text || '')
      return wrap
    } catch {}
  }
  wrap.append(el('p', text || ''))
  return wrap
}
function messages(el, items, collapsible = true) {
  const log = el('div', '', 'transcript')
  for (const m of items) {
    const isUser = m.role === 'user'
    const entry = el('article', '', isUser ? 'chatBubble user' : 'chatBubble assistant')
    entry.append(el('strong', isUser ? '你' : '助手', 'chatRole'))
    const text = String(m.text || '')
    const isLong = collapsible && text.length > 460
    const bodyWrap = isUser
      ? el('p', isLong ? text.slice(0, 420) + '…' : text, 'chatUserText')
      : renderChatProse(el, isLong ? text.slice(0, 460) + '\n\n…' : text)
    entry.append(bodyWrap)
    if (isLong) {
      let open = false
      const toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.className = 'chatExpandBtn'
      toggle.textContent = `展开全文（${text.length.toLocaleString()} 字）`
      toggle.onclick = () => {
        open = !open
        if (isUser) {
          bodyWrap.textContent = open ? text : text.slice(0, 420) + '…'
        } else {
          const next = renderChatProse(el, open ? text : text.slice(0, 460) + '\n\n…')
          bodyWrap.replaceChildren(...next.childNodes)
        }
        toggle.textContent = open ? '收起' : `展开全文（${text.length.toLocaleString()} 字）`
      }
      entry.append(toggle)
    }
    log.append(entry)
  }
  return log
}
export async function conversation(id, ui) {
  const { api, el, btn, flush, agents, sync, openRun, report } = ui
  const chat = await api('chat-read', { id, root: ui.root })
  if (ui.currentRoot && ui.currentRoot() !== ui.root) return
  document.querySelector('dialog').close()
  ui.clearRun?.()
  ui.showStage?.('外部会话承接')

  const available = ui.available?.length ? ui.available : agents
  const defaultAgent = available.includes(chat.provider) ? chat.provider : available[0]
  let selectedToken = '@' + defaultAgent
  let handoffMode = 'task' // 'task' | 'plan' | 'native'

  const tokenAgent = (tok) => String(tok || '').replace(/^@/, '').split(':')[0]
  const canUseNative = () => !!chat.canResume && tokenAgent(selectedToken) === chat.provider

  const wrap = el('div', '', 'chatBridge')

  // 1. Clean Header Card
  const head = el('header', '', 'chatBridgeHead')
  const headInfo = el('div', '', 'chatBridgeHeadInfo')
  const titleRow = el('div', '', 'chatBridgeTitleRow')
  titleRow.append(mark(chat.provider), el('h2', chat.title || '外部会话', 'chatBridgeTitle'))
  const pills = el('div', '', 'chatBridgeMetaPills')
  pills.append(
    el('span', agentLabel(chat.provider), 'chatMetaPill'),
    el('span', `${chat.brief?.rounds || 0} 轮 · ${chat.messages.length} 条消息`, 'chatMetaPill'),
  )
  if (chat.brief?.files?.length) {
    pills.append(el('span', `涉及 ${chat.brief.files.length} 个文件`, 'chatMetaPill'))
  }
  if (chat.canResume) {
    pills.append(el('span', '可原生续接', 'chatMetaPill accent'))
  }
  headInfo.append(titleRow, pills)

  const toConsoleBtn = btn('', () => {
    ui.attachChatRef?.({
      id: chat.id || id,
      title: chat.title,
      provider: chat.provider,
      rounds: chat.brief?.rounds || 0,
    }, field.value.trim())
  }, 'chatBridgeTopBtn', '把此会话挂载到主任务输入框，结合规划/多模型继续')
  toConsoleBtn.type = 'button'
  toConsoleBtn.append(icon('sparkle', 14), el('span', '带入主输入框'))
  head.append(headInfo, toConsoleBtn)
  wrap.append(head)

  // 2. Structured Session Brief Card (Session -> Task Bridge)
  if (chat.brief && (chat.brief.goal || chat.brief.conclusion || chat.brief.files?.length)) {
    const briefCard = el('section', '', 'chatBriefCard')
    const bHead = el('div', '', 'chatBriefHead')
    bHead.append(
      icon('criteria', 14),
      el('strong', '结构化交接简报'),
      el('small', '默认以高信噪比简报承接为 Fugue 任务，完整原记录保留为按需只读存档'),
    )
    briefCard.append(bHead)
    if (chat.brief.goal) {
      const row = el('div', '', 'chatBriefRow')
      row.append(el('span', '原目标', 'chatBriefKey'), el('p', chat.brief.goal, 'chatBriefVal'))
      briefCard.append(row)
    }
    if (chat.brief.followups?.length) {
      const row = el('div', '', 'chatBriefRow')
      const ul = el('ul', '', 'chatBriefList')
      for (const f of chat.brief.followups) ul.append(el('li', f))
      row.append(el('span', '近期调整', 'chatBriefKey'), ul)
      briefCard.append(row)
    }
    if (chat.brief.files?.length) {
      const row = el('div', '', 'chatBriefRow')
      const filesBox = el('div', '', 'chatBriefFiles')
      for (const f of chat.brief.files) filesBox.append(el('code', f))
      row.append(el('span', '涉及文件', 'chatBriefKey'), filesBox)
      briefCard.append(row)
    }
    if (chat.brief.conclusion) {
      const row = el('div', '', 'chatBriefRow')
      const text = chat.brief.conclusion
      const clipped = text.length > 420
      const p = el('p', clipped ? text.slice(0, 420) + '…' : text, 'chatBriefVal pre')
      row.append(el('span', '最新结论', 'chatBriefKey'), p)
      if (clipped) {
        let open = false
        const more = btn('展开完整结论', () => {
          open = !open
          p.textContent = open ? text : text.slice(0, 420) + '…'
          more.textContent = open ? '收起结论' : '展开完整结论'
        }, 'chatExpandBtn')
        more.type = 'button'
        row.append(more)
      }
      briefCard.append(row)
    }
    wrap.append(briefCard)
  }

  // 3. Collapsible Full Transcript Drawer
  const historyDrawer = el('details', '', 'chatHistoryDrawer')
  if (!chat.brief?.conclusion) historyDrawer.open = true
  const historySum = el('summary', '', 'chatHistorySummary')
  historySum.append(
    icon('right', 14),
    el('span', `完整对话记录（${chat.messages.length} 条）`),
    el('small', '长消息已自动折叠'),
  )
  historyDrawer.append(historySum, messages(el, chat.messages, true))
  wrap.append(historyDrawer)

  // 4. Modern Fugue Handoff Composer Dock
  const composer = el('section', '', 'chatBridgeComposer')
  const modeBar = el('div', '', 'chatBridgeModes')
  const modeDefs = [
    { id: 'task', label: '隔离任务执行', desc: '在隔离工作区以结构化简报承接并可独立审阅' },
    { id: 'plan', label: '带入智能规划', desc: '挂为上下文来源进入大纲规划与多步骤拆解' },
    { id: 'native', label: '原生续聊（直写）', desc: '仅同平台：直接续接原 CLI 会话并直写当前目录' },
  ]
  const modeBtns = new Map()
  for (const m of modeDefs) {
    const b = btn(m.label, () => {
      handoffMode = m.id
      syncComposer()
    }, 'chatModeBtn', m.desc)
    b.type = 'button'
    modeBtns.set(m.id, b)
    modeBar.append(b)
  }

  const modeNotice = el('div', '', 'chatModeNotice')
  const field = el('textarea', '', 'chatBridgeInput')
  field.rows = 3
  field.placeholder = '描述接下来希望 Fugue 完成的目标或改动…'

  const foot = el('div', '', 'chatBridgeFoot')
  const modelBtn = el('button', '', 'chatBridgeModelBtn')
  modelBtn.type = 'button'
  const paintModelBtn = () => {
    const clean = selectedToken.replace(/^@/, '')
    const [ag, spec] = clean.split(':')
    const { model, effort } = assignmentInfo(spec)
    modelBtn.replaceChildren(
      mark(ag),
      el('span', agentSummary(ag, model, effort) + (model ? '' : ' · 默认')),
      icon('down', 13),
    )
  }
  modelBtn.onclick = () => {
    if (ui.pickModel) {
      ui.pickModel({
        anchor: modelBtn,
        popoverEl: document.querySelector('#followupModelMenu'),
        currentToken: selectedToken,
        title: '选择承接执行模型',
        onSelect: (tok) => {
          selectedToken = tok
          if (handoffMode === 'native' && !canUseNative()) handoffMode = 'task'
          syncComposer()
        },
      })
    }
  }

  const launch = btn('', async () => {
    const promptText = field.value.trim()
    if (!promptText && handoffMode !== 'plan') {
      field.focus()
      return report?.('请输入接下来希望完成的任务目标。')
    }
    if (handoffMode === 'plan') {
      ui.attachChatRef?.({
        id: chat.id || id,
        title: chat.title,
        provider: chat.provider,
        rounds: chat.brief?.rounds || 0,
      }, promptText)
      return
    }
    launch.disabled = true
    try {
      await flush()
      if (ui.currentRoot && ui.currentRoot() !== ui.root) return
      const isNative = handoffMode === 'native' && canUseNative()
      const local = !isNative && (await ui.chooseLocal?.(ui.root))
      const run = await api('chat-follow', {
        root: ui.root,
        ...local,
        id,
        assignment: selectedToken,
        agent: tokenAgent(selectedToken),
        input: promptText,
        resume: isNative,
      })
      await sync()
      await openRun(run.id)
    } catch (err) {
      report?.(err)
    } finally {
      if (launch.isConnected) launch.disabled = false
    }
  }, 'primary chatBridgeSubmit')
  launch.type = 'button'

  field.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault()
      launch.click()
    }
  }

  function syncComposer() {
    paintModelBtn()
    const nativeAllowed = canUseNative()
    modeBtns.get('native').hidden = !nativeAllowed
    if (handoffMode === 'native' && !nativeAllowed) handoffMode = 'task'
    for (const [key, b] of modeBtns) {
      b.setAttribute('aria-pressed', String(key === handoffMode))
    }
    if (handoffMode === 'native') {
      modeNotice.className = 'chatModeNotice warn'
      modeNotice.textContent = '原生续聊 · 直接在当前项目目录继续原 CLI 会话，改动不经隔离工作区。'
      launch.textContent = '在当前目录直写续聊'
      modelBtn.hidden = false
    } else if (handoffMode === 'plan') {
      modeNotice.className = 'chatModeNotice'
      modeNotice.textContent = '规划承接 · 将此会话的精简交接简报挂载到主任务输入框，可使用多模型智能规划与独立复核。'
      launch.textContent = '带入主输入框规划'
      modelBtn.hidden = true
    } else {
      modeNotice.className = 'chatModeNotice'
      modeNotice.textContent = '隔离任务 · 在独立工作区承接此会话交接简报，完成后审阅 Diff 再决定合并。'
      launch.textContent = '派发隔离任务'
      modelBtn.hidden = false
    }
  }

  foot.append(modelBtn, el('span', '', 'spacer'), launch)
  composer.append(modeBar, modeNotice, field, foot)
  wrap.append(composer)
  syncComposer()

  document.querySelector('#panel').replaceChildren(wrap)
}
