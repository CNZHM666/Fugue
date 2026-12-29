import { liveChat, appendTime, appendHistory } from './flow.js'

const CACHE_LABELS = {
  reused: '复用缓存',
  'delta-reused': '衔接缓存',
  'cross-agent': '跨智能体传递',
  rebuilt: '重建上下文',
}

export function createSideChatPanel({
  $,
  el,
  btn,
  icon,
  api,
  report,
  project,
  current,
  preferredModel,
  getContext,
  pickModel,
  renderComposerModel,
  prose,
  toNewTask,
}) {
  const host = $('#sideChatPane')
  if (!host) return { open() {}, sync() {}, reset() {} }

  let loadedRoot = null
  let modelMode = 'follow'
  let model = ''
  let followedModel = ''
  let lastModel = ''
  let warmModels = []
  let turns = []
  let pending = null
  let busy = false
  let attachContext = false
  let notice = null // { tone: 'ok' | 'warn' | 'info', text: string }
  let loadSeq = 0
  let draftByRoot = new Map()

  const newTopicBtn = btn('', () => clearChat(), 'sideChatHeadBtn', '新话题')
  newTopicBtn.type='button'
  newTopicBtn.setAttribute('aria-label','新话题')
  newTopicBtn.append(icon('edit',15))

  const noticeBar = el('div', '', 'sideChatNotice')
  noticeBar.hidden = true

  const feed = el('div', '', 'sideChatFeed')
  feed.setAttribute('role', 'log')
  feed.setAttribute('aria-label', '独立侧边聊天内容')

  const form = el('form', '', 'sideChatComposer')
  const input = el('textarea', '', 'sideChatInput')
  input.rows = 1
  input.maxLength = 12000
  input.placeholder = '想问点什么？'
  input.setAttribute('aria-label', '侧边聊天输入框')

  const foot = el('div', '', 'sideChatFoot')
  const modelBtn = btn('', () => openModelPicker(), 'composerModel sideChatModelBtn', '选择侧边聊天模型')
  modelBtn.type = 'button'
  modelBtn.setAttribute('aria-haspopup', 'true')
  modelBtn.setAttribute('aria-expanded', 'false')

  const ctxBtn = btn('', () => {
    attachContext = !attachContext
    paintControls()
  }, 'sideChatCtxBtn', '附带当前任务或文件参考上下文')
  ctxBtn.type = 'button'
  ctxBtn.append(icon('attachment', 15))

  const spacer = el('span', '', 'spacer')

  const sendBtn = btn('', () => {
    if (busy && pending) stopReply()
  }, 'sideChatSend', '发送 (Enter)')
  sendBtn.type = 'submit'
  sendBtn.append(icon('send', 15))

  foot.append(modelBtn, ctxBtn, spacer, newTopicBtn, sendBtn)
  form.append(input, foot)
  host.replaceChildren(noticeBar, feed, form)

  function agentIdOf(tok = '') {
    return String(tok || '').replace(/^@/, '').split(':')[0] || ''
  }

  function effectiveModel() {
    const preferred = preferredModel?.() || followedModel || ''
    if (modelMode === 'follow') return preferred || model || ''
    return model || preferred || ''
  }

  function autoResize() {
    input.style.height = 'auto'
    input.style.height = Math.min(132, Math.max(36, input.scrollHeight)) + 'px'
  }

  function paintNotice() {
    if (!notice || !turns.length) {
      noticeBar.hidden = true
      noticeBar.replaceChildren()
      return
    }
    noticeBar.hidden = false
    noticeBar.dataset.tone = notice.tone || 'info'
    const close = btn('', () => {
      notice = null
      paintNotice()
    }, 'sideChatNoticeClose', '关闭提示')
    close.type = 'button'
    close.append(icon('close', 12))
    noticeBar.replaceChildren(icon('info', 13), el('span', notice.text), close)
  }

  function paintModelButton() {
    const tok = effectiveModel()
    renderComposerModel(modelBtn, tok, '选择侧边聊天模型', false)
    if (modelMode === 'follow' && tok) {
      modelBtn.append(el('em', '跟随', 'sideChatFollowTag'))
    }
    modelBtn.disabled = busy
  }

  function paintControls() {
    const ctx = getContext?.()
    ctxBtn.classList.toggle('active', attachContext && !!ctx)
    ctxBtn.disabled = busy || !ctx
    ctxBtn.title = ctx
      ? (attachContext ? `已附带：${ctx.label}` : `点击附带当前参考：${ctx.label}`)
      : '当前无可附带的任务或文件上下文'
    ctxBtn.setAttribute('aria-label',ctxBtn.title)
    ctxBtn.setAttribute('aria-pressed',String(attachContext && !!ctx))
    newTopicBtn.hidden=!turns.length
    newTopicBtn.disabled = busy || !turns.length
    paintModelButton()

    if (busy) {
      sendBtn.type = 'button'
      sendBtn.disabled = false
      sendBtn.classList.add('isStop')
      sendBtn.title = '停止回复'
      sendBtn.setAttribute('aria-label', '停止回复')
      sendBtn.replaceChildren(icon('stop', 13))
    } else {
      sendBtn.type = 'submit'
      sendBtn.classList.remove('isStop')
      sendBtn.disabled = !input.value.trim() || !effectiveModel()
      sendBtn.title = '发送 (Enter)'
      sendBtn.setAttribute('aria-label', '发送')
      sendBtn.replaceChildren(icon('send', 15))
    }
  }

  function evaluateSwitchNotice(nextMode, nextTok) {
    if (!turns.length) {
      notice = null
      return
    }
    const target = nextMode === 'follow' ? (preferredModel?.() || followedModel || '') : nextTok
    if (!target) {
      notice = null
      return
    }
    const warmSet = new Set(warmModels || [])
    if (warmSet.has(target)) {
      if (lastModel && target !== lastModel) {
        notice = { tone: 'ok', text: '已切回原模型。' }
      } else {
        notice = null
      }
      return
    }
    const prevAgent = agentIdOf(lastModel || effectiveModel())
    const nextAgent = agentIdOf(target)
    if (prevAgent && nextAgent && prevAgent !== nextAgent) {
      notice = { tone: 'info', text: '已切换智能体，保留对话历史。' }
    } else if (lastModel && target !== lastModel) {
      notice = { tone: 'warn', text: '切换模型可能重建缓存。' }
    } else {
      notice = null
    }
  }

  function openModelPicker() {
    if (busy) return
    const st = current?.()
    if (!st) return
    const autoTok = preferredModel?.() || followedModel || ''
    pickModel({
      anchor: modelBtn,
      popoverEl: $('#followupModelMenu'),
      currentToken: effectiveModel(),
      automatic: autoTok,
      pinned: modelMode === 'manual',
      allowedAgents: st.plannerAgents,
      chat: true,
      title: '选择侧边聊天模型',
      onSelect: async (token) => {
        const dir = project()
        if (!dir) return
        const follow = !token
        const prevMode = modelMode
        const prevModel = model
        modelMode = follow ? 'follow' : 'manual'
        model = follow ? '' : token
        evaluateSwitchNotice(modelMode, token)
        paintNotice()
        paintControls()
        try {
          const res = await api('side-chat', {
            root: dir,
            op: 'set-model',
            follow,
            model: token,
            preferredModel: preferredModel?.() || '',
          })
          if (dir !== project()) return
          modelMode = res.modelMode || modelMode
          if (res.followedModel) followedModel = res.followedModel
          model = modelMode === 'manual' ? (res.model || token) : ''
          if (Array.isArray(res.warmModels)) warmModels = res.warmModels
          evaluateSwitchNotice(modelMode, model)
          paintNotice()
          paintControls()
        } catch (err) {
          modelMode = prevMode
          model = prevModel
          paintNotice()
          paintControls()
          report(err)
        }
      },
    })
  }

  function renderFeed(scrollBottom = true) {
    feed.replaceChildren()
    if (!turns.length && !pending) {
      return
    }
    for (const turn of turns) {
      const uWrap = el('div', '', 'sideChatTurn user')
      if (turn.contextLabel) {
        const ctxTag = el('div', '', 'sideChatTurnCtx')
        ctxTag.append(icon('attachment', 11), el('span', turn.contextLabel))
        uWrap.append(ctxTag)
      }
      uWrap.append(el('div', turn.question, 'sideChatBubble'))
      feed.append(uWrap)

      const aWrap = el('div', '', 'sideChatTurn assistant')
      const body = el('div', '', 'sideChatProse prose')
      const rendered = prose ? prose(turn.answer || '') : el('div', turn.answer || '')
      body.append(rendered)

      const meta = el('div', '', 'sideChatMeta')
      const steps = el('div', '', 'replySteps')
      if (turn.cacheState && CACHE_LABELS[turn.cacheState]) {
        const chip = el('span', CACHE_LABELS[turn.cacheState], 'sideChatCacheTag')
        chip.dataset.state = turn.cacheState
        steps.append(chip)
      }
      appendHistory(el, aWrap, steps, turn.sentAt, turn.time, turn.firstTokenAt)
      appendTime(el, meta, turn.time)
      const actions = el('div', '', 'sideChatMetaActions')
      const copyBtn = btn('', async () => {
        try {
          await navigator.clipboard.writeText(turn.answer || '')
          report('已复制回复')
        } catch (err) { report(err) }
      }, 'sideChatMiniBtn', '复制回复')
      copyBtn.type = 'button'
      copyBtn.append(icon('copy', 13))
      actions.append(copyBtn)
      if (toNewTask) {
        const taskBtn = btn('', () => {
          const seed = `${turn.question}\n\n参考讨论结论：\n${String(turn.answer || '').slice(0, 2400)}`
          toNewTask(seed)
        }, 'sideChatMiniBtn', '带入新任务')
        taskBtn.type = 'button'
        taskBtn.append(icon('launch', 13))
        actions.append(taskBtn)
      }
      meta.append(actions)
      aWrap.append(body, meta)
      feed.append(aWrap)
    }

    if (pending) {
      const uWrap = el('div', '', 'sideChatTurn user')
      if (pending.contextLabel) {
        const ctxTag = el('div', '', 'sideChatTurnCtx')
        ctxTag.append(icon('attachment', 11), el('span', pending.contextLabel))
        uWrap.append(ctxTag)
      }
      uWrap.append(el('div', pending.text, 'sideChatBubble'))
      feed.append(uWrap)

      const liveWrap = el('div', '', 'sideChatTurn assistant pending')
      const liveNode = liveChat(el, api, 'side-chat', { root: pending.root, key: pending.key }, prose)
      liveWrap.append(liveNode)
      feed.append(liveWrap)
    }

    if (scrollBottom) {
      requestAnimationFrame(() => {
        if (feed.isConnected) feed.scrollTop = feed.scrollHeight
      })
    }
  }

  async function clearChat() {
    const dir = project()
    if (!dir || busy || !turns.length) return
    try {
      const res = await api('side-chat', {
        root: dir,
        op: 'clear',
        preferredModel: preferredModel?.() || '',
      })
      if (dir !== project()) return
      turns = res.turns || []
      warmModels = res.warmModels || []
      lastModel = ''
      notice = null
      paintNotice()
      paintControls()
      renderFeed(false)
      input.focus()
      report('已开启侧聊新话题')
    } catch (err) { report(err) }
  }

  async function stopReply() {
    if (!pending) return
    try {
      await api('side-chat', { root: pending.root, op: 'stop', key: pending.key })
    } catch {}
  }

  async function sendQuestion() {
    const dir = project()
    const text = input.value.trim()
    if (!dir || !text || busy) return
    const ctx = attachContext ? getContext?.() : null
    const key = crypto.randomUUID()
    const useFollow = modelMode === 'follow'
    const chosen = effectiveModel()
    if (!chosen) return report('请先选择可用的侧边聊天模型')

    input.value = ''
    draftByRoot.delete(dir)
    autoResize()
    busy = true
    pending = { root: dir, key, text, contextLabel: ctx?.label || '' }
    paintControls()
    renderFeed(true)

    try {
      const res = await api('side-chat', {
        root: dir,
        op: 'ask',
        key,
        text,
        follow: useFollow,
        model: useFollow ? '' : chosen,
        preferredModel: preferredModel?.() || '',
        contextLabel: ctx?.label || '',
        contextText: ctx?.text || '',
      })
      if (dir !== project()) return
      if (!res?.cancelled && Array.isArray(res?.turns)) {
        turns = res.turns
        modelMode = res.modelMode || modelMode
        if (modelMode === 'manual' && res.model) model = res.model
        lastModel = res.lastModel || res.model || chosen
        if (Array.isArray(res.warmModels)) warmModels = res.warmModels
        notice = null
      }
    } catch (err) {
      if (dir === project()) {
        input.value = text
        autoResize()
        report(err)
      }
    } finally {
      if (pending?.key === key) {
        pending = null
        busy = false
      }
      if (dir === project()) {
        paintNotice()
        paintControls()
        renderFeed(true)
        input.focus()
      }
    }
  }

  form.onsubmit = (e) => {
    e.preventDefault()
    sendQuestion()
  }
  input.oninput = () => {
    const dir = project()
    if (dir) draftByRoot.set(dir, input.value)
    autoResize()
    paintControls()
  }
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      if (!busy && input.value.trim()) sendQuestion()
    }
  }

  async function load(force = false) {
    const dir = project()
    if (!dir) return
    if (!force && loadedRoot === dir) {
      paintNotice()
      paintControls()
      return
    }
    const seq = ++loadSeq
    loadedRoot = dir
    input.value = draftByRoot.get(dir) || ''
    autoResize()
    notice = null
    turns = []
    warmModels = []
    renderFeed(false)
    paintControls()
    try {
      const res = await api('side-chat', {
        root: dir,
        op: 'get',
        preferredModel: preferredModel?.() || '',
      })
      if (seq !== loadSeq || dir !== project()) return
      modelMode = res.modelMode === 'manual' ? 'manual' : 'follow'
      followedModel = res.followedModel || preferredModel?.() || ''
      model = modelMode === 'manual' ? (res.model || '') : ''
      lastModel = res.lastModel || ''
      warmModels = Array.isArray(res.warmModels) ? res.warmModels : []
      turns = Array.isArray(res.turns) ? res.turns : []
      paintNotice()
      paintControls()
      renderFeed(true)
    } catch (err) {
      if (seq === loadSeq && dir === project()) report(err)
    }
  }

  return {
    open() {
      load(false)
      requestAnimationFrame(() => input.focus())
    },
    sync() {
      const dir = project()
      if (!dir) return
      if (loadedRoot && loadedRoot !== dir) {
        pending = null
        busy = false
        if (!host.hidden) load(true)
        else loadedRoot = null
        return
      }
      // Keep followed model fresh if user switched task or project planner
      if (modelMode === 'follow') {
        const nextPreferred = preferredModel?.() || ''
        if (nextPreferred && nextPreferred !== followedModel) {
          followedModel = nextPreferred
          evaluateSwitchNotice('follow', followedModel)
          paintNotice()
        }
      }
      paintControls()
    },
    reset() {
      loadedRoot = null
      pending = null
      busy = false
      turns = []
      warmModels = []
      notice = null
    },
  }
}
