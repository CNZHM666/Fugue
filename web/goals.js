import {pickPlanAttachment} from '/materials.js'
import { icon,runAction } from '/ui.js'
import {localDraft} from '/local-draft.mjs'
import {readIntent,requiresReview,differentReviewer} from '/intent.mjs'
import { modelExcluded,describe,compareRoutes,modes,observedCost,plannedDemand,forecast,deliveryClass } from '/routing.mjs'
import { agentSummary, assignmentInfo, mark } from '/agents.js'
import {
  normalizeDraftSteps,
  unitId,
  unitWorkItems,
  setUnitWorkItems,
  validateGraph,runnableSteps,
  addUnit,
  removeUnit,
  buildSubmitSteps, normalizeAcceptance,
} from '/draft-graph.js'

export {explicitPlan} from '/launch.js'

import { selectionSource } from '/learning.mjs'

function label(token) {
  const [agent, spec] = String(token || '').slice(1).split(':')
  const { model, effort } = assignmentInfo(spec)
  return agentSummary(agent, model, effort) + (model ? '' : ' · 默认')
}

function parseList(text, agents) {
  const steps = [],
    checks = []
  let title = '',
    checking = false
  for (let line of text.replaceAll('\t', '  ').split(/\r?\n/)) {
    if (!line.trim()) continue
    if (/^#+\s*验收(?:标准)?\s*$/.test(line)) {
      checking = true
      continue
    }
    if (!steps.length && !checking && /^#+\s+/.test(line)) {
      title = line.replace(/^#+\s+/, '')
      continue
    }
    line = line.trim().replace(/^(?:[-*+]|\d+[.)、])\s*/, '')
    if (/^\[[xX]\]\s*/.test(line)) continue
    line = line.replace(/^\[ \]\s*/, '')
    if (checking) {
      checks.push(line)
      continue
    }
    const item = { title: line, depth: 0, assignment: '' }
    const agent = /^@([\w-]+)(?::\S+)?\s+/.exec(line)
    if (agent && agents.includes(agent[1])) {
      item.assignment = agent[0].trim()
      item.title = line.slice(agent[0].length)
    }
    steps.push(item)
  }
  return { title, steps: normalizeDraftSteps(steps), checks }
}

function summarizeDraftForRefine(d) {
  return [
    '# ' + d.title,
    '',
    ...d.steps.map((s, idx) => {
      const work = unitWorkItems(s)
      const head = `${String(idx + 1).padStart(2, '0')} ${s.assignment ? s.assignment + ' ' : ''}${s.title}`
      return work.length ? head + '\n' + work.map((w) => '  - ' + w).join('\n') : head
    }),
    '',
    '## 验收',
    ...d.checks.map((s) => '- ' + s),
  ].join('\n')
}

function classifyPlanPhase(rawText, hasRef) {
  const t = String(rawText || '')
  if (!t) return hasRef ? '正在复用历史成果并梳理需求' : '正在理解需求'
  if (/搜索|grep|glob|定位|目录|结构|list|find|扫描/i.test(t)) return '正在定位相关文件'
  if (/读|read|查看|检查|open|inspect|cat|file/i.test(t)) return '正在读取相关文件'
  if (/依赖|并发|并行|拆分|步骤|顺序|depend/i.test(t)) return '正在分析任务依赖'
  if (/模型|额度|路由|分配|quota|route|model/i.test(t)) return '正在选择执行模型'
  if (/清单|草稿|输出|生成|整理|outline|draft/i.test(t)) return '正在生成草稿清单'
  return t.length > 36 ? t.slice(0, 35) + '…' : t
}

export function goalPlanner({
  api,
  el,
  btn,
  report,
  notebook,
  sync,
  current,
  chooseLocal,
  openRun,
  clear,
  converse,launchAuto,planning,grant,refreshComposer, pickModel, openReference, openFile, openMention,closeMention,mentionKey,getReference,modal,
}) {
  const desk = document.querySelector('#planDesk')
  const home=desk.parentNode,after=document.querySelector('#revisionDesk')
  function unmount(){
    session?.dispose?.()
    desk.onfiltered=null
    if(desk.dataset.pending){
      delete desk.dataset.pending
      home.insertBefore(desk,after)
    }
    desk.replaceChildren()
  }
  let session,
    writing = Promise.resolve()
  const write = (root, draft, id=draft?.pendingId) => {
    const payload = structuredClone(draft)
    writing = writing
      .catch(() => {})
      .then(() => api(id?'pending':'goal-draft', { root, id, draft: payload }))
    return writing
  }

  function resume(root, d) {
    if (current().root !== root) return
    const inline=!!desk.dataset.pending
    unmount()
    session = null
    if(inline)notebook.draw()
    refreshComposer?.()
    if(d)return open({saved:d})
  }

  async function open({
    submittedAt=Date.now(),
    title,
    assignment,
    initial,
    quick,
    origin,
    reference,
    saved,
    parent,
    explicit,
    fixed = false,
    files,
    planner,plannerPicked,
    discussionId,discussionThrough,
    modeKind = '',
  }) {
    const state = current(),
      { root, agents, reviewAgents } = state
    if(planning(root))return report('当前项目正在自动规划')
    if(!saved&&session?.root===root&&!session.busy?.())await open.leave()
    if (!saved && session?.root === root) {
      desk.scrollIntoView({ block: 'nearest' })
      return report('请先运行、收起或放弃当前草稿。')
    }
    await notebook.flush()

    if (current().root !== root) return
    assignment = saved?.assignment || assignment
    const stale = (token) => token && !agents.includes(token.slice(1).split(':')[0])
    function clearModel(step) {
      if (!step.hint) return
      const { taskId, title, sharedTitle, markdown, needs, items, workItems, role, dependsOn, area, independent, locations, history, level, domain } = step.hint
      step.hint = { taskId, title, sharedTitle, markdown, needs, items, workItems, role, dependsOn, area, independent, locations, history, level, domain }
    }
    const orphaned = saved && stale(assignment)
    const staleExecution=saved?.executionAccount&&!agents.includes(saved.executionAccount)
    if(orphaned||staleExecution){
      const cfg=state.scheduling
      const linked=cfg.inheritAccount!==false&&cfg.planner?.split(':')[0]==='@'+cfg.plannerOwner&&cfg.plannerOwner
      const replacement=orphaned?(linked||state.routingOwner):assignment.slice(1).split(':')[0]
      if(!agents.includes(replacement))throw Error('原账号已移除，请在当前项目中选择可用模型。')
      if(!confirm('草稿原账号已移除。使用「'+agentSummary(replacement)+'」重新分配自动步骤？手动指定的步骤仍需单独确认。'))return
      if(orphaned)saved.assignment=assignment='@'+replacement
      if(staleExecution)delete saved.executionAccount
      for(const s of saved.steps)if(!s.assignment)clearModel(s)
    }
    let provider = assignment.slice(1).split(':')[0]
    let canPlan = reviewAgents.includes(provider),
      resources = []
    const parsed = parseList(title || '', agents)
    const manual = !discussionId&&(!!explicit || !!parsed.title || /(?:^|\n)\s*[-*] \[.\]/.test(title || ''))
    const initialSteps = explicit ? normalizeDraftSteps(explicit.steps) : initial?.length
      ? normalizeDraftSteps(initial.map((s) => ({ title: s, depth: 0, assignment: '' })))
      : manual
        ? parsed.steps
        : title?.split('\n').slice(1).filter(Boolean).length
          ? parsed.steps.slice(1)
          : normalizeDraftSteps([{ title: title || '', depth: 0, assignment: '' }])
    if(explicit) initialSteps.forEach((step,i)=>{
      if(step.assignment)step.hint.choice='explicit'
      if(i)step.hint.needs=[unitId(initialSteps[i-1])]
    })
    if(initial&&reference)initialSteps.forEach((step,i)=>{
      if(i)step.hint.needs=[unitId(initialSteps[i-1])]
    })
    if(explicit && !explicit.ready) assignment = "@"+provider
    const d = saved || {
      submittedAt,
      title: explicit?.title || (manual ? parsed.title || '新任务' : (title || '').split('\n')[0]),
      assignment,
      origin,
      parent,
      reference,
      files,
      plannerChoice: planner,plannerPicked,
      discussionId,discussionThrough,
      modeKind: modeKind || '',
      readOnly: modeKind === 'plan' ? true : undefined,
      auto: explicit && !explicit.ready ? true : !fixed && !assignment.includes(':'),
      mode: state.scheduling?.mode || 'balanced',
      pool: [provider],
      parallel: !explicit,
      retry: modeKind === 'plan' ? false : true,
      reviewer: '',
      steps: initialSteps,
      checks: parsed.checks.length
        ? parsed.checks
        : ['核对目标要求，列出实际结果和未验证项'],
    }
    d.usageId ??= crypto.randomUUID()
    d.steps = normalizeDraftSteps(d.steps)
    if(saved&&d.steps.some(s=>!s.skip&&s.title.trim()))d.steps=runnableSteps(d.steps)
    if (saved) {
      const cfg=state.scheduling
      if(d.auto&&cfg.planner&&agents.includes(cfg.plannerOwner)&&cfg.inheritAccount!==false&&cfg.planner===d.plannerChoice&&cfg.plannerOwner!==provider){
        d.assignment=assignment='@'+cfg.plannerOwner
        provider=cfg.plannerOwner
        for(const s of d.steps)if(!s.assignment)clearModel(s)
      }
      if (stale(d.plannerChoice)) d.plannerChoice = ''
      if (stale(d.reviewer) || stale(d.review?.token)) {
        d.reviewChosen = false
        d.reviewer = ''
        delete d.review
        d.reviewRequired = true
      }
      for (const s of d.steps) {
        if (stale(s.hint?.token)) clearModel(s)
        if (stale(s.assignment)) report('指定账号不可用，请重新选择执行模型。')
      }
    }
    if (!d.reviewChosen) d.reviewer = ''
    d.checks = d.checks?.filter(c => c.trim()) || []
    if (!d.checks.length) d.checks.push('按用户要求验证本次修改，说明验证结果及未验证项')
    d.mode ??= 'balanced'
    d.pool ??= [provider]
    if (!d.steps.length) d.steps = normalizeDraftSteps([{ title: '', depth: 0, assignment: '' }])

    d.originalRequest??=title||d.title
    if(readIntent(d.originalRequest))d.readOnly=true
    const inline=(!d.plannerChoice||d.mode==='economy')&&!d.discussionId&&d.auto&&localDraft({...d,files:d.files?.id})
    if(!d.discussionId && quick && !saved && !manual && !initial && !parent && !origin && d.auto &&
       (inline||d.plannerChoice) && (state.scheduling.autoExecute || d.modeKind==='plan')){
      const local=await chooseLocal(root)
      if(current().root!==root)return
      const refine=String(title).includes('\n')?{steps:summarizeDraftForRefine(d),checks:d.checks}:undefined
      return launchAuto({root,draft:d,revision:state.plan.revision,...local,refine,
        language:document.documentElement.lang},clear)
    }
    if(!d.parent){
      const ok=await converse(d,{saved:!!saved,quick,manual:manual||!!initial||!!origin})
      if(ok&&saved&&!d.pendingId)await write(root,null)
      return
    }
    const {Editor,Markdown,StarterKit}=await import('/plan-kit.js')
    if(current().root!==root)return
    if (!document.querySelector('#taskStage')?.hidden)
      document.querySelector('#consoleTab')?.click()

    const box = el('section', '', 'goalDraft'),
      list = el('div', '', 'goalList')
    const heading = el('textarea'),
      note = el('small', '', 'goalNote')
    const header = el('div', '', 'goalHeading')
    let preparing = !saved && !manual && !initial && !(origin && !reference),
      busy = false,
      timer


    // Planning live progress block (only visible while preparing / busy)
    const liveBox = el('div', '', 'planLiveBox')
    const liveHead = el('div', '', 'planLiveHead')
    const liveSpinner = el('span', '', 'planLiveSpinner')
    const livePhase = el('strong', '正在理解需求', 'planLivePhase')

    const cancelPlan = btn('', async () => {
      cancelPlan.disabled = true
      try {
        await api('plan-cancel', { root })
      } catch (e) {
        report(e)
      } finally {
        cancelPlan.disabled = false
      }
    }, 'planStopBtn planCancelBtn', '停止规划')
    cancelPlan.append(icon('stop', 11), el('span', '停止'))
    cancelPlan.hidden = true
    liveHead.append(liveSpinner, livePhase, cancelPlan)
    liveBox.append(liveHead)

    function pushPlanStatus(rawText) {
      const clean = String(rawText || '').trim()
      livePhase.textContent = classifyPlanPhase(clean, !!d.reference)
    }

    unmount()
    session = {
      root,
      d,
      box,
      busy:()=>busy,
      setStatus(text) {
        if (!busy || !active()) return
        pushPlanStatus(text)
      },
    }

    const active = () => session?.box === box && current().root === root
    const persist = () => {
      clearTimeout(timer)
      if (session?.box !== box) return
      const job = write(root, d)
      job.catch(report)
      timer = null
      return job
    }
    const changed = () => {
      clearTimeout(timer)
      timer = setTimeout(persist, 300)
      update()
    }
    session.persist = persist
    session.linkDiscussion=async (id,through)=>{
      if(!active()||busy)return
      d.discussionId=id
      d.discussionThrough=through
      await persist()
    }
    session.refine=async (instruction,id,planner)=>{
      if(!active()||busy||checkingAccounts)throw Error('请等待当前规划完成。')
      if(!canPlan&&!(d.auto&&planner))throw Error('当前草稿不支持模型规划。')
      await generate(false,instruction,{id,planner})
    }
    let leaving, saveWhenReady=false
    function leave(commit=false){
      if(leaving)return leaving
      if(!active())return
      if(!commit&&!d.pendingId&&!d.parent)return persist()||writing
      if(preparing)saveWhenReady=true
      if(busy&&!preparing)return writing
      if(preparing||start.disabled)return persist()
      leaving=submit(false).finally(()=>{leaving=null})
      return leaving
    }
    session.leave=leave
    const collapse = btn('', async () => {
        if(!preparing&&start.disabled){
          note.textContent='请先补全执行计划'
          return
        }
        await leave(true)
      },
      'textButton planCollapseBtn',
    )
    collapse.prepend(icon('up', 14))
    collapse.title = d.parent?'保存拆解':d.pendingId?'保存并收起':'保存为待办并收起'
    collapse.setAttribute('aria-label', collapse.title)

    const discard = btn(
      d.pendingId?'删除待办':'放弃草稿',
      async () => {
        busy = true
        update()
        clearTimeout(timer)
        try {
          if(d.pendingId){
            if(!confirm('删除此待办任务？'))return
            await api('manage-goals',{root,action:'drop',revision:current().plan.revision,ids:[d.pendingId]})
          }else await write(root,null)
          if (active()) {
            const nextDraft = d.pendingId ? (await api('goal-draft', { root })).draft : null
            await sync()
            if (active()) await resume(root, nextDraft)
          }
        } finally {
          busy = false
          update()
        }
      },
      'planMenuBtn dangerText',
    )

    const start = btn('', () => submit(true), 'executePlan pillPrimary')
    const resetStart = () => runAction(start,'运行')
    resetStart()
    function setPickerDisplay(button, token, fallbackText, pinned = false) {
      button.replaceChildren()
      if (token) {
        const agent = token.slice(1).split(':')[0]
        button.append(mark(agent), el('span', label(token), 'stepModelText'))
        if (pinned) button.append(icon('lock', 11))
        button.append(icon('down', 13))
        button.title = (pinned ? '已固定 · ' : '') + label(token)
      } else {
        button.append(el('span', fallbackText, 'stepModelText'), icon('down', 13))
        button.title = fallbackText
      }
    }

    let reserve = 0, checkingAccounts = false

    desk.onresources = () => {
      if (active()) loadResources()
    }

    async function loadResources(force = false, save = false, fast = false, background = false) {
      if (!active() || busy || checkingAccounts) return
      checkingAccounts = true
      busy = !background
      update()
      try {
        const result = await api('scheduling', {
          root,
          owner: provider,
          refresh: force,
          fast,
          ...(save ? { pool: d.pool, mode: d.mode, reserve } : {}),
        })
        if (!active()) return
        resources = d.files?.vision
          ? result.resources
              .filter((r) => ['codex','claude'].includes(r.protocol))
              .map((r) => {
                const models = r.models.filter((m) => !r.textOnly?.includes(m))
                return { ...r, models, available: r.available && (!r.models.length || !!models.length) }
              })
          : result.resources
        state.scheduling = result.settings
        // Re-opened drafts may refer to a signed-out account or an exhausted group.
        for(const unit of d.steps){
          if(unit.assignment||unit.skip||!unit.hint?.token)continue
          const {exclusions}=compare(unit)
          const id=unit.hint.token.split('~')[0]
          if(routeAccount()&&id.split(':')[0]!=='@'+routeAccount())clearModel(unit)
          else if(exclusions.has(id)&&!['仅作备用','优先明确型号','复杂任务优先能力匹配'].includes(exclusions.get(id)))clearModel(unit)
        }
        reserve = result.settings.reserve || 0
        d.pool = resources.map((r) => r.agent)
        canPlan =
          (d.auto && !!d.plannerChoice) ||
          reviewAgents.includes(provider) ||
          (d.auto && resources.some((r) => state.plannerAgents.includes(r.agent) && r.available))

        changed()
      } catch (e) {
        report(e)
        d.pool = resources.map((r) => r.agent)
      } finally {
        checkingAccounts = false
        busy = false
        if(active()){if(!background)drawRoutes();update()}
      }
    }

    heading.rows = 1
    heading.maxLength = 500
    heading.setAttribute('aria-label', '目标')
    heading.placeholder = '写下目标'
    heading.oninput = () => {
      d.title = heading.value = heading.value.replace(/[\r\n]+/g, ' ')
      for(const u of d.steps)if(u.hint.sharedTitle){u.title=u.hint.title=d.title;reassess(u)}
      changed()
    }

    const menu = el('details', '', 'planMenu'),
      trigger = el('summary')
    trigger.setAttribute('aria-label', '计划操作')
    trigger.append(icon('more', 18))
    menu.append(trigger)

    function parentNode() {
      const plan = current().plan
      const node = plan.nodes.find(n => d.parent.uid ? n.meta.uid === d.parent.uid :
        plan.revision === d.parent.revision && n.line === d.parent.line)
      if (!node || node.title !== d.parent.title || !!node.meta.pipeline !== d.parent.pipeline)
        throw Error('原任务已改变，请重新打开拆解。')
      return node
    }
    async function splitParent() {
      if (busy || !active()) return
      busy = true
      update()
      try {
        const result = await api('workflow',{root,op:'suggest',usageId:d.usageId,line:parentNode().line,revision:current().plan.revision})
        if (!active()) return
        const rows = result.text.trim().split(/\r?\n/).filter(Boolean)
        const next = normalizeDraftSteps(rows.map(line=>({title:line.split('|')[0].replace(/^\s*(?:[-*]|\d+[.、])\s*/,''),assignment:'',depth:0})))
        rows.forEach((line,i)=>{
          const links = line.split('|')[1]
          if (links) next[i].hint.needs = links.split(',').map(num=>{
            if(!next[+num-1] || +num>i) throw Error('拆解返回了无效依赖，请重试。')
            return unitId(next[+num-1])
          })
        })
        if (!next.length) throw Error('没有生成步骤。')
        d.steps = next
        render()
      } finally { busy=false;update() }
    }
    const replanItem=btn('重新规划',()=>{
      const prompt=el('textarea','','replanPrompt')
      prompt.placeholder='希望怎样调整计划？'
      prompt.rows=3
      const original=el('details','','originalRequest')
      original.append(el('summary','原始需求'),el('div',d.originalRequest))
      const controls=el('div','','replanActions')
      controls.append(btn('取消',()=>document.querySelector('dialog').close(),'textButton'),
        btn('重新规划',()=>{
          document.querySelector('dialog').close()
          if(active())return generate(false,prompt.value.trim())
        },'pillPrimary'))
      modal('重新规划',original,prompt,controls)
    },'planMenuBtn')
    let expandedGoal=false
    let undoDraft
    const undoAdjustment=btn('撤销上次调整',async()=>{
      if(!active()||busy||!undoDraft)return
      if(undoDraft.after!==JSON.stringify(d)&&!confirm('草稿又有更改，恢复调整前的版本会覆盖这些更改。继续吗？'))return
      restoreDraft(undoDraft.before)
      undoDraft=null
      undoAdjustment.hidden=true
      menu.open=false
      await persist()
    },'planMenuBtn')
    undoAdjustment.hidden=true
    const menuItems=el('div','','planMenuItems')
    menuItems.append(replanItem,undoAdjustment,discard)
    menu.append(menuItems)
    menuItems.onclick = (e) => {
      if (e.target.closest('button')) menu.open = false
    }
    document.querySelector('#planBack').replaceChildren()
    if (d.parent) {
      heading.readOnly = true
      header.append(btn('智能拆解',splitParent,'textButton'))
      replanItem.remove()
    }
    header.append(menu, collapse)

    box.addEventListener('pointerdown', (e) => {
      if (!menu.contains(e.target)) menu.open = false
    })
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menu.open) {
        menu.open = false
        e.stopImmediatePropagation()
      }
    })

    note.setAttribute('role', 'status')
    const statusRow = el('div', '', 'planStatusRow')
    statusRow.append(note)

    const actionBar = el('div', '', 'planActionBar')

    const modelSlot=el('div','','planModelSlot')
    const plus=btn('',()=>{
      const unit=lastPane||[...panes.keys()].at(-1)
      if(unit)mention(unit,panes.get(unit),null,'',plus)
    },'textButton planInsert','添加分工、附件或引用成果')
    plus.append(icon('plus',17))
    const inherited=grant?.()||state.permission||'default'
    actionBar.append(plus,modelSlot,start)

    const readOnlyPill = el('span', '只读', 'planReadOnlyPill')
    readOnlyPill.hidden = true
    const lead=el('div','','goalLead')
    const shortName=btn('',()=>{
      expandedGoal=true
      update()
      heading.focus()
    },'draftShortTitle',d.title)
    lead.append(shortName)
    heading.onblur=()=>{expandedGoal=false;update()}
    heading.spellcheck=false
    const titleBar = el('div', '', 'planTitleBar')
    titleBar.append(readOnlyPill, lead, heading, header)

    const graphAlert = el('div', '', 'draftGraphAlert')
    graphAlert.dataset.tone='error'
    graphAlert.hidden = true
    const metaStrip = el('div', '', 'planMetaStrip')
    function drawRefs(){
      metaStrip.replaceChildren()
      const chip=(title,read,remove)=>{
        const wrap=el('span','','planRef')
        const link=btn('',read,'draftOrigin',title)
        link.append(icon('cite',14),el('span',title))
        const clear=btn('',()=>{remove();drawRefs();changed()},'planRefClear','移除引用')
        clear.append(icon('close',12))
        wrap.append(link,clear)
        metaStrip.append(wrap)
      }
      const ref=d.reference
      if(ref?.body){
        const titles=ref.blocks?ref.titles:[ref.titles?.join('、')||'引用成果']
        titles.forEach((title,i)=>chip(title,()=>openReference(d,i),()=>{
          if(!ref.blocks||ref.blocks.length===1)delete d.reference
          else{
            for(const arr of [ref.blocks,ref.titles,ref.ids,ref.versions])arr?.splice(i,1)
            delete ref.items
            ref.body=ref.blocks.join('\n\n')
          }
        }))
      }
      if(d.origin?.id)chip(d.origin.title||'前序成果',()=>openReference({origin:d.origin}),()=>delete d.origin)
      for(const path of d.fileRefs||[])chip(path,()=>openFile(path),()=>d.fileRefs=d.fileRefs.filter(p=>p!==path))
      if(d.files?.id)metaStrip.append(btn((d.files.vision?'已附图片':'已附参考文件')+' ×',()=>{delete d.files;drawRefs();changed()},'planOriginPill','移除附件'))
    }
    function executionReference(){
      if(!d.fileRefs?.length)return d.reference
      return {...d.reference,titles:[...(d.reference?.titles||[]),...d.fileRefs],body:[d.reference?.body,...d.fileRefs.map(f=>'参考文件：'+f)].filter(Boolean).join('\n')}
    }
    drawRefs()
    const rationale=el('details','','planRationale')
    const summary=el('summary','编排依据')
    let policyChanges=[]
    const reasons=el('div','','routeBreakdown')
    rationale.append(summary,reasons)
    modelSlot.after(rationale)
    box.append(titleBar,metaStrip,liveBox,graphAlert,list,actionBar,statusRow)
    document.querySelector('#toast').hidden = true
    desk.replaceChildren(box)
    if(d.pendingId){
      desk.dataset.pending=d.pendingId
      desk.onfiltered=()=>{
        persist()
        unmount()
        session=null
        restoreMain(root).catch(report)
      }
      notebook.draw()
    }
    if (quick) clear()

    box.addEventListener('keydown', (e) => {
      if(e.key==='Escape'&&document.querySelector(':popover-open'))return
      if (e.key === 'Escape' && !e.isComposing && (!busy || preparing)) {
        e.stopPropagation()
        collapse.click()
      }
    })

    function routeAccount(){
      if(d.executionAccount)return d.executionAccount
      return following()?provider:''
    }
    function following(){
      return d.auto&&d.plannerChoice&&d.plannerChoice===state.scheduling.planner&&state.scheduling.inheritAccount!==false&&d.plannerChoice.split(':')[0]==='@'+provider
    }
    function compare(item,review=false,prior='',units=[]){
      const title=review?'独立验收':item.hint?.suggested?item.title:[item.title,...unitWorkItems(item)].join(' ')
      const hint=review?{title,level:d.review?.level||'medium',domain:'test'}:item.hint
      const info=describe(title,hint)
      const readOnly=review||d.readOnly||inherited==='readonly'||item.permission==='readonly'
      const work=d.steps.filter(s=>!s.skip)
      const checking=!!(d.reviewer||!d.reviewChosen&&(d.review?.token||d.reviewRequired||requiresReview(d.originalRequest)))
      const delivery=!units.length&&!readOnly&&deliveryClass(title,info.domain,info.level,work.length,checking,!!d.planIds?.length)
      const excludeModels=review&&differentReviewer(d.originalRequest)?['',...units.map(u=>assignmentInfo(u.token?.split(':')[1]||'').model)]:[]
      const suggested=review?d.review?.suggested:item.hint?.suggested
      return compareRoutes({title,subject:review?d.originalRequest||d.title:undefined,hint,readOnly,review,delivery,excludeModels,suggested,demand:plannedDemand(units,resources),
        referenceModel:d.reference?.ids?.length===1?d.reference.model:undefined,vision:!!d.files?.vision},
        routeAccount()?resources.filter(r=>r.agent===routeAccount()):resources,state.scheduling,d.mode,!review&&suggested?'':prior)
    }
    function recommended(item) {
      if(!d.auto||item.assignment)return null
      if(item.hint?.token){
        const [prefix,spec]=item.hint.token.split(/:(.*)/s)
        const resource=resources.find(r=>r.agent===prefix.slice(1))
        if(resource&&(!routeAccount()||resource.agent===routeAccount())&&
           !modelExcluded(state.scheduling,resource.protocol,assignmentInfo(spec).model))return item.hint
      }
      if(!resources.length)return null
      return compare(item).ranked[0]
    }
    function rerank(mode,background=false){
      if(busy||!active())return
      const before=d.steps.filter(u=>!u.skip).map(tokenFor)
      d.mode=mode
      const units=[]
      let prior=''
      for(const u of d.steps.filter(x=>!x.skip)){
        if(!u.assignment){
          clearModel(u)
          const {ranked}=compare(u,false,prior,units)
          const pick=ranked[0]
          const backup=ranked.find(c=>c!==pick&&c.model&&observedCost(resources.find(r=>r.agent===c.agent)?.stats,c.agent,c.model).cost!=='高')
          if(pick)Object.assign(u.hint,{token:pick.token,habit:!!pick.habit,reason:pick.reason,level:pick.level,domain:pick.domain,
            recommendedEffort:pick.effort,backup:backup?.token,backupReason:backup?'本次策略的备用候选':undefined})
        }
        prior=tokenFor(u)||''
        units.push({token:prior,level:u.hint?.level})
      }
      if(!d.reviewChosen&&!d.readOnly&&(d.review?.token||d.reviewRequired||requiresReview(d.originalRequest))){
        const pick=compare({},true,prior,units).ranked[0]
        d.reviewRequired=true
        d.review=pick?{token:pick.token,habit:!!pick.habit,reason:pick.reason,level:pick.level}:undefined
      }
      policyChanges=units.flatMap((u,i)=>u.token&&before[i]&&u.token!==before[i]?
        ['步骤 '+(i+1)+' · '+label(before[i])+' → '+label(u.token)]:[])
      const focused=background&&[...panes.values()].find(editor=>editor.isFocused)
      if(focused){
        // Never replace an editor during typing or IME composition.
        focused.once('blur',()=>setTimeout(()=>{
          if(active()&&!busy&&!list.contains(document.activeElement))drawRoutes()
        },0))
        changed()
      }else render()
    }
    function reassess(unit){
      if(!d.auto||unit.assignment)return
      const info=describe([unit.title,...unitWorkItems(unit)].join(' '))
      clearModel(unit)
      Object.assign(unit.hint,info)
      const pick=recommended(unit)
      if(pick)Object.assign(unit.hint,{token:pick.token,habit:!!pick.habit,reason:pick.reason,recommendedEffort:pick.effort})
      const picker=panes.get(unit)?.picker
      if(picker)setPickerDisplay(picker,pick?.token||'','选择模型',false)
    }

    const tokenFor=u=>u.assignment || recommended(u)?.token || (d.auto?'':assignment)
    const panes=new Map()
    let lastPane
    function dispose(){
      closeMention()
      for(const e of panes.values())e.destroy()
      panes.clear()
      lastPane=null
    }
    session.dispose=dispose
    function saveText(unit,editor){
      unit.hint.markdown=editor.getMarkdown()
      const lines=editor.getText({blockSeparator:'\n'}).split(/\r?\n/).map(x=>x.trim()).filter(Boolean)
      const rows=lines.flatMap(line=>(line.match(/[\s\S]{1,470}/gu)||[]).map(part=>part.trim().replace(/^@/,'＠').replaceAll('<!--','＜!--'))).filter(Boolean)
      unit.title=unit.hint.title=unit.hint.sharedTitle?d.title:rows.shift()||''
      setUnitWorkItems(unit,rows)
      reassess(unit)
      changed()
    }
    function mention(unit,editor,range,query,anchor){
      const allowedAgents=d.readOnly||inherited==='readonly'||unit.permission==='readonly'?reviewAgents:null
      const insert=token=>{
        if(editor.isDestroyed||!active()||busy)return
        if(range)editor.commands.deleteRange(range)
        const tail=editor.state.selection.$from
        if(range&&(!unit.title||!unit.hint.sharedTitle&&tail.index(0)===0&&tail.parentOffset===0)){
          unit.hint.choice='explicit'
          unit.assignment=token
          render()
          panes.get(unit)?.commands.focus('start')
          return
        }
        if(range&&tail.parent.isTextblock&&!tail.parent.content.size&&tail.depth===1&&tail.index(0)>0){
          editor.commands.deleteRange({from:tail.before(),to:tail.after()})
        }
        const prev=unitId(unit)
        const extra=addUnit(d.steps,prev,{assignment:token,needs:[prev]})
        const added=extra.steps.find(x=>unitId(x)===extra.taskId)
        added.permission=unit.permission
        added.hint.choice='explicit'
        added.hint.separate=true
        for(const s of extra.steps)if(s!==added)s.hint.needs=s.hint.needs.map(id=>id===prev?extra.taskId:id)
        d.steps=extra.steps
        render()
        panes.get(added).commands.focus()
      }
      openMention(anchor,{query,allowedAgents,noModels:!range,onPick:async item=>{
        if(!active()||editor.isDestroyed||busy)return
        if(item.kind==='attach'||item.kind==='folder'){
          return pickPlanAttachment(item.kind==='folder',async files=>{
            if(!active()||busy)return
            busy=true;update()
            try{
              d.files=await api('materials',{root,files,previous:d.files?.id})
              drawRefs()
              changed()
            }finally{busy=false;update()}
          },report)
        }
        if(item.kind==='unit'){
          const empty=[...panes].find(([u])=>!u.title.trim())
          if(empty)return empty[1].commands.focus()
          insert(tokenFor(unit)||'')
          return
        }
        if(item.kind==='model'){
          if(item.token)insert(item.token)
          else pickModel({anchor,currentToken:tokenFor(unit),title:'指定模型',allowedAgents,resources,onSelect:insert})
          return
        }
        if(item.kind==='task'){
          if(d.reference?.ids?.includes(item.id))return
          try{
            const previous=d.reference?.ids?.every(Boolean)?d.reference.ids:[]
            const ref=await getReference(item,previous)
            if(!ref||!active()||editor.isDestroyed||busy)return
            if(!d.reference||previous.length)d.reference=ref
            else{
              const old=d.reference
              const blocks=[...(old.blocks||[old.body]),ref.body]
              if(blocks.join('\n\n').length>8000)return report('引用内容过长，请先移除部分引用。')
              d.reference={blocks,body:blocks.join('\n\n'),titles:[...(old.blocks?old.titles:[old.titles.join('、')]),item.title],ids:[...(old.ids||['']),item.id]}
            }
          }catch(e){return report(e)}
        }
        if(range)editor.commands.deleteRange(range)
        drawRefs()
        changed()
        editor.commands.focus()
      }}).catch(report)
    }
    function drawRoutes() {
      if(!active())return
      dispose()
      list.replaceChildren()
      modelSlot.replaceChildren()
      const units=d.steps.filter(u=>!u.skip)
      const groups=[]
      for(const u of units){
        const key=JSON.stringify([tokenFor(u),!!u.assignment,u.permission,u.hint.separate?unitId(u):null])
        if(groups.at(-1)?.key!==key)groups.push({key,members:[]})
        groups.at(-1).members.push(u)
      }
      for(const {members} of groups){
        const first=members[0],token=tokenFor(first),pinned=!!first.assignment
        const section=el('section','','planSection')
        const picker=el('button','','stepModelBtn modelAllocPicker')
        picker.type='button'
        picker.setAttribute('aria-label','选择执行模型')
        setPickerDisplay(picker,token,'选择模型',pinned)
        picker.onclick=()=>pickModel({anchor:picker,currentToken:tokenFor(first),resources,pinned:!!first.assignment,
          automatic:recommended({...first,assignment:''})?.token,
          allowedAgents:d.readOnly||inherited==='readonly'||first.permission==='readonly'?reviewAgents:null,
          onSelect:val=>{
            if(!active()||busy)return
            policyChanges=[]
            for(const u of members){
              u.hint.beforeChoice??=tokenFor(u)||''
              u.hint.choice=selectionSource(u.hint.beforeChoice,val,state.profiles)
              u.assignment=val
            }
            if(d.auto&&first===units[0]&&units.length>members.length){
              const next=val?val.slice(1).split(':')[0]:''
              const prev=routeAccount()
              d.executionAccount=next
              if(routeAccount()!==prev){
                rerank(d.mode)
                return
              }
            }
            setPickerDisplay(picker,tokenFor(first),'选择模型',!!val)
            changed()
          }
        })
        if(groups.length===1)modelSlot.append(picker)
        else section.append(picker)
        list.append(section)
        for(const unit of members){
          const host=el('div','','planText')
          host.dataset.taskId=unitId(unit)
          section.append(host)
          if(units.length===1&&unit.title&&unit.title===d.title&&!unit.hint.markdown&&!d.parent&&!d.caption?.label)unit.hint.sharedTitle=true
          const body=unitWorkItems(unit).filter(t=>t.trim()!==unit.title.trim()).map(t=>'- '+t)
          if(!unit.hint.sharedTitle)body.unshift(unit.title)
          const content=unit.hint.markdown ?? body.join('\n')
          host.classList.toggle('supplement',!!unit.hint.sharedTitle)
          const editor=new Editor({
            element:host,injectCSS:false,
            extensions:[StarterKit.configure({link:false,dropcursor:false}),Markdown.configure({markedOptions:{breaks:true}})],
            content,contentType:'markdown',
            editorProps:{
              attributes:{class:'planBody','aria-label':'执行计划',role:'textbox','aria-multiline':'true',spellcheck:'false'},
              handlePaste(view,event){
                const md=event.clipboardData?.getData('text/plain')
                if(!md||view.state.selection.$from.parent.type.name==='codeBlock')return false
                return editor.commands.insertContent(md,{contentType:'markdown'})
              },
              handleKeyDown(view,event){
                if(event.isComposing)return false
                if(event.key==='Backspace'&&editor.isEmpty&&units.length>1){
                  const index=units.indexOf(unit)
                  d.steps=removeUnit(d.steps,unitId(unit)).steps
                  render()
                  ;[...panes.values()][Math.max(0,index-1)]?.commands.focus('end')
                  return true
                }
                return false
              }
            },
            onFocus(){lastPane=unit},
            onUpdate({editor}){
              saveText(unit,editor)
              const {from,$from}=editor.state.selection
              const match=/(?:^|\s)@([^\s@]{0,100})$/.exec($from.parent.textBetween(0,$from.parentOffset))
              if(match&&editor.isFocused&&!editor.view.composing)mention(unit,editor,{from:from-match[1].length-1,to:from},match[1],host)
              else closeMention()
            }
          })
          editor.view.dom.addEventListener('keydown',mentionKey,true)
          editor.picker=picker
          editor.on('blur',()=>{if(active()&&members.some(u=>tokenFor(u)!==tokenFor(first)))setTimeout(()=>{
            if(active()&&!busy&&panes.get(unit)===editor&&!list.contains(document.activeElement))drawRoutes()
          },100)})
          panes.set(unit,editor)
        }
      }
    }

    function update() {
      heading.classList.toggle('longGoal', d.title.length > 42)
      const isParallelOn = d.parallel !== false && state.scheduling?.concurrency!==1
      const ready=runnableSteps(d.steps)
      const graph = validateGraph(ready, { parallel: isParallelOn, folder: state.folder })
      const activeSteps = ready.filter((s) => !s.skip)
      rationale.hidden=preparing||!d.auto||!activeSteps.length
      if(!rationale.hidden){
        const review=d.reviewer||(!d.reviewChosen&&!d.readOnly&&d.modeKind!=='plan'&&(d.review?.token||d.reviewRequired||requiresReview(d.originalRequest)))
        summary.title=review?'编排依据 · 含独立复核':'查看模型分工与预计调用次数'
        summary.replaceChildren(el('span','编排依据'),icon('down',13))
        rationale.ontoggle=drawReasons
        if(rationale.open)drawReasons()
        function drawReasons(){
          if(!rationale.open)return
          const expanded=reasons.querySelector('.routeChoices:not([hidden])')!=null
          reasons.replaceChildren()
          const bar=el('div','','routePolicy')
          const strategy=el('select')
          strategy.setAttribute('aria-label','本次任务的调度策略')
          strategy.disabled=busy
          for(const [key,name] of Object.entries(modes))strategy.add(new Option(name,key))
          strategy.value=d.mode
          strategy.onchange=()=>rerank(strategy.value)
          const description={balanced:'兼顾质量、速度与用量',quality:'侧重复杂任务的可靠交付',economy:'优先降低交付用量',speed:'优先缩短交付时间'}
          bar.append(el('span','本次任务'),strategy,el('span',description[d.mode]||''))
          reasons.append(bar)
          for(const change of policyChanges)reasons.append(el('div',change,'routeDelta'))
          const details=el('div','','routeChoices')
          details.hidden=!expanded
          const toggle=btn(expanded?'收起候选模型':'查看候选模型',()=>{
            details.hidden=!details.hidden
            toggle.textContent=details.hidden?'查看候选模型':'收起候选模型'
            toggle.setAttribute('aria-expanded',String(!details.hidden))
            drawChoices()
          },'routeCompare')
          toggle.setAttribute('aria-expanded',String(expanded))
          const comparisons=[]
          const units=[]
          const inspect=(stage,token,unit,reviewing=false)=>{
            const previous=units.at(-1)?.token||''
            const snapshot=units.slice()
            comparisons.push(()=>{
              const {ranked,exclusions}=compare(unit,reviewing,previous,snapshot)
              details.append(el('strong',stage+' · '+ranked.length+' 个可选'))
              const add=(id,reason,selected,more,evidence)=>{
                const line=el('div','',selected?'routeOption selected':'routeOption')
                line.append(el('span',label(id)),el('span',reason))
                if(more){
                  const info=el('div',more,'routeMath')
                  if(evidence){
                    const basis=el('div',evidence.label,'routeCostEvidence')
                    if(evidence.detail)basis.title=evidence.detail
                    info.append(basis)
                    if(evidence.summary)info.append(el('div',evidence.summary,'routeCostEvidence'))
                  }
                  info.hidden=true
                  const disclosure=btn('',()=>{
                    info.hidden=!info.hidden
                    disclosure.setAttribute('aria-expanded',String(!info.hidden))
                  },'routeScore','查看分数明细')
                  disclosure.setAttribute('aria-expanded','false')
                  disclosure.setAttribute('aria-label',label(id)+' 的分数明细')
                  disclosure.append(icon('down',13))
                  line.append(disclosure,info)
                }
                details.append(line)
              }
              for(const c of ranked){
                const chosen=token?.split?.('~')[0]===c.token
                const factors=Object.entries(c.factors).filter(([,n])=>Math.abs(n)>=0.05)
                  .sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).map(([name,n])=>name+' '+(n>0?'+':'')+Number(n.toFixed(1)))
                const important=c.reason.split(' · ').filter(x=>!/^(思考强度|简单$|常规$|复杂$)/.test(x))
                const status=chosen?(unit.assignment?'手动指定':'草稿已选'):''
                const score=Number(c.score.toFixed(1))+' 分'
                add(c.token,[status,score,...important.slice(0,2)].filter(Boolean).join(' · '),chosen,
                  [factors.join('，')||'各项均为 0',important.slice(2).join(' · ')].filter(Boolean).join('。'),c.costEvidence)
              }
              for(const [id,why] of exclusions)add(id,why,false)
            })
          }
          function drawChoices(){
            if(details.hidden||details.childElementCount)return
            details.append(el('small','按当前调度池与额度重新计算。分数仅用于排序，手动指定、规划建议和执行时额度变化可能影响最终选择。'))
            for(const draw of comparisons)draw()
            const outside=(state.availableAgents||[]).filter(id=>!resources.some(r=>r.agent===id))
            if(outside.length)details.append(el('small','未参与本次调度：'+outside.map(id=>state.profiles?.[id]?.label||id).join('、')))
          }
          const addRoute=(stage,token,effort,why,needs=[])=>{
            const row=el('p','','routeRow')
            const name=token&&token!==true?label(token.split('~')[0]):token?'自动选择':'待分配'
            const model=el('span',name,'routeName')
            const strength=({minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'极高'})[token?.split?.('~')[1]||effort]
            const level=el('span',strength?'推理 '+strength:'','routeEffort')
            if(strength)level.title='推理强度 '+strength
            const note=el('span','','routeNote')
            const parts=(why||'').split(' · ').filter(x=>x&&(!strength||!x.startsWith('思考强度')))
            const text=parts.join(' · ').replace(/。$/,'')
            if(text)note.append(el('span',text))
            if(needs.length)note.append(el('span','依赖第 '+needs.join('、')+' 步','routeNeeds'))
            row.append(el('span',stage,'routeIndex'),model,level,note)
            reasons.append(row)
          }
          for(const [i,unit] of activeSteps.entries()){
            const pick=recommended(unit)
            const token=unit.assignment||pick?.token
            const need=(unit.hint?.needs||[]).map(id=>activeSteps.findIndex(s=>unitId(s)===id)+1).filter(Boolean)
            const effort=pick?.recommendedEffort||pick?.effort
            const stage='步骤 '+(i+1)
            inspect(stage,token,unit)
            units.push({token,level:pick?.level||unit.hint?.level})
            const factors=(pick?.reason||'').split(' · ').filter(x=>x&&!x.startsWith('思考强度'))
            const key=factors.slice(1).find(x=>/同类任务|同系列|沿用|复用|优先账号|偏好模型|备用账号|每次交付|历史每次|优先消化|保护周/.test(x))
            addRoute(stage,token,effort,unit.assignment?'手动指定':[factors[0],key||factors.find(x=>x.startsWith('剩余'))].filter(Boolean).join(' · '),need)
          }
          if(review){
            inspect('复核',review,{},true)
            const model=t=>typeof t==='string'?t.split(':')[1]?.split('~')[0]:null
            const same=model(review)&&units.some(u=>model(u.token)===model(review))
            addRoute('复核',review,null,same?'同模型 · 独立只读会话':model(review)&&units.every(u=>model(u.token))?'不同模型 · 只读核对':'独立核对验收条件')
          }
          const calls=activeSteps.map(unit=>({token:tokenFor(unit),role:'work',level:unit.hint?.level}))
          if(review)calls.push({token:review===true?'':review,role:'review',level:d.review?.level})
          const plans=new Set(d.planIds||[]).size
          for(let i=0;i<plans;i++)calls.unshift({token:d.plannerChoice,role:'plan'})
          const estimate=forecast(calls,resources)
          const totals=el('div','','routeTotals')
          totals.append(el('span','预计调用 '+estimate.calls+' 次'))
          if(plans)totals.append(el('span','含 '+plans+' 次规划'))
          if(estimate.estimatedTokens)totals.append(el('span','约 '+estimate.estimatedTokens.toLocaleString()+' Token（历史均值）'))
          if(estimate.low)totals.append(el('span','部分账号额度偏低','routeWarning'))
          totals.title='基础调用包含已完成的规划。接力、补充执行或返工可能增加调用。'
          if(d.retry!==false)totals.append(el('span','不含重试'))
          totals.append(toggle)
          reasons.append(totals,details)
          drawChoices()
        }
      }
      const invalid =
        !activeSteps.length || (d.auto && activeSteps.some(s => !s.assignment && !recommended(s))) ||
        !d.checks.length ||
        !d.title.trim() ||
        !activeSteps.every((s) => s.title.trim() && !stale(s.assignment)) ||
        !d.checks.every((s) => s.trim()) ||
        !graph.ok

      start.disabled = busy || checkingAccounts || invalid
      replanItem.hidden=!canPlan||preparing||checkingAccounts
      cancelPlan.hidden=!busy
      actionBar.hidden=preparing
      start.hidden = !!d.parent?.pipeline
      graphAlert.hidden=preparing||graph.ok
      graphAlert.textContent=graph.ok?'':'任务依赖存在冲突，请重新规划。'
      readOnlyPill.hidden = (!d.readOnly && inherited!=='readonly') || preparing
      metaStrip.hidden = preparing || !metaStrip.childElementCount
      liveBox.hidden = !preparing && !busy

      for(const editor of panes.values())if(editor.isEditable===busy)editor.setEditable(!busy,false)
      if(active()&&box.isConnected)refreshComposer?.()

      const hasCaption = d.caption?.title === d.title && !!d.caption?.label && (expandedGoal || document.activeElement !== heading)
      lead.hidden = !hasCaption || preparing || expandedGoal
      shortName.textContent =
        d.caption?.title === d.title && typeof d.caption.label === 'string'
          ? d.caption.label.replace(/([一-鿿])([a-zA-Z0-9])/g, '$1 $2').replace(/([a-zA-Z0-9])([一-鿿])/g, '$1 $2')
          : '任务清单'
      heading.hidden = hasCaption && !preparing && !expandedGoal
      list.hidden = preparing
      box.classList.toggle('preparing', preparing)
      collapse.disabled = busy && !preparing
      for (const control of box.querySelectorAll('input,textarea,select,button')) {
        if (![collapse, start, cancelPlan].includes(control))
          control.disabled = busy
      }
    }

    function render() {
      heading.value = d.title
      drawRoutes()
      changed()
    }

    function restoreDraft(snapshot){
      for(const key of Object.keys(d))delete d[key]
      Object.assign(d,snapshot)
      drawRefs()
      render()
    }
    async function generate(first, instruction = '', fromDiscussion=false) {
      if (busy || !active()) return
      busy = true
      pushPlanStatus(first ? (d.reference ? '正在复用历史成果并梳理需求' : '正在理解需求') : '正在调整任务结构')
      note.textContent = ''
      const previous=first?null:structuredClone(d)
      if(fromDiscussion){
        d.discussionId=fromDiscussion.id
        if(d.auto&&fromDiscussion.planner)d.plannerChoice=fromDiscussion.planner
      }
      update()
      try {
        await notebook.flush()
        if (!active()) return
        const result = await api('workflow', {
          root,
          selfCheck:!!d.plannerChoice,allowDelegation:d.allowDelegation,parallel:d.parallel,
          op: 'outline-goal',originalRequest:d.originalRequest,initialDraft:first,localOnly:first&&!!inline,
          discussionId:d.discussionId,discussionThrough:d.discussionThrough,
          usageId: d.usageId,
          language: document.documentElement.lang,
          smart: d.auto,
          planner: d.plannerChoice,
          modeKind: d.modeKind || undefined,
          locks: d.steps.filter((s) => s.assignment).map((s) => [s.title, s.assignment]),
          mode: d.auto ? d.mode : null,
          pool: d.pool,executionAccount:d.executionAccount,
          title: d.title,
          assignment,
          origin: d.origin,
          reference: executionReference(),
          files: d.files?.id,
          revision: current().plan.revision,
          refine:
            first && !String(title || '').includes('\n')
              ? undefined
              : {
                  steps: summarizeDraftForRefine(d) + '\n调整要求：' + instruction,
                  checks: d.checks,

                },
        })
        if (!active()) return
        d.planner = result.planner
        d.local = result.local === true
        {
          if(result.allowDelegation===false)d.allowDelegation=false
          if(result.parallel===false)d.parallel=false
          d.readOnly = result.readOnly === true
          d.review = result.review
          d.reviewRequired = result.reviewRequired===true
          policyChanges=[]
          if (!d.reviewChosen) d.reviewer = ''
          if(first&&d.discussionId&&result.label){
            d.title=result.label.replace(/[\r\n]+/g,' ').trim()||d.title
          }
          d.caption = { title: d.title, label: result.label }
        }
        if (result.planId && !result.local) (d.planIds ??= []).push(result.planId)

        {
          const incoming = (result.steps || []).map((t, i) => {
            const rawHint = result.hints?.[i]
            const match =
              (rawHint?.taskId && d.steps.find((s) => unitId(s) === rawHint.taskId)) ||
              (d.steps[i]?.title === t ? d.steps[i] : d.steps.find((s) => s.title === t))
            return {
              title: t,
              depth: 0,
              permission: match?.permission,
              assignment: match?.assignment || '',
              skip: false,
              hint: rawHint,
            }
          })
          const retained = new Set(incoming.map(s=>s.hint?.taskId).filter(Boolean))
          for(const previous of d.steps){
            if(!(previous.assignment || previous.permission) || previous.skip)continue
            if(!retained.has(unitId(previous)) && !incoming.some(s=>s.title===previous.title && s.assignment===previous.assignment)){
              throw Error('重新规划未保留指定分工，已保留原草稿。')
            }
          }
          d.steps = normalizeDraftSteps(incoming)
          if (result.checks || result.acceptance) d.checks = normalizeAcceptance(result.checks ?? result.acceptance)
        }

        preparing = false
        note.textContent = ''
        render()
        await persist()
        if(previous&&active()){
          undoDraft={before:previous,after:JSON.stringify(d)}
          undoAdjustment.hidden=false
        }

      } catch (e) {
        if(previous&&active())restoreDraft(previous)
        note.textContent = e.message + ' 可直接编辑草稿。'
        if(fromDiscussion)throw e
      } finally {
        preparing = false
        busy = false
        update()
        if(saveWhenReady&&active()&&!start.disabled)await leave(true)
      }
    }

    async function submit(run) {
      if (!active() || busy || checkingAccounts || (run && d.parent?.pipeline)) return
      saveWhenReady=false
      const ready=runnableSteps(d.steps)
      if (ready.some(s=>!s.skip && stale(s.assignment))) return report('请重新选择不可用的执行账号')
      if (!d.title.trim() || !ready.some(s => !s.skip) ||
          !d.checks.length || d.checks.some(s => !s.trim())) return update()
      const isParallelOn = d.parallel !== false && state.scheduling?.concurrency!==1
      const graph = validateGraph(ready, { parallel: isParallelOn, folder: state.folder })
      if (!graph.ok) return report('任务依赖存在循环或缺失，请先修正后再执行。')
      busy = true
      update()
      let submitted = false
      try {
        await persist()
        await notebook.flush()
        if (!active()) return
        const smart = d.auto && (run || !!d.planner)
        const steps = buildSubmitSteps(ready, (s) => {
          const pick = recommended(s)
          if (d.auto && !s.assignment && !pick)
            throw Error('请为未分配的工作选择模型。')
          const token = s.assignment || pick?.token || assignment
          return { token, dynamic: !s.assignment && !!pick, reason: pick?.reason, level:pick?.level, domain:pick?.domain }
        })
        session.persist = null
        const local = run ? await chooseLocal(root) : false
        if (!active()) return
        const out = d.parent ? await api('workflow', {
          root, op:'append', usageId:d.usageId, line:parentNode().line, parentTitle:d.parent.title,
          revision:current().plan.revision, steps, readOnly:d.readOnly,
        }) : await api('workflow', {
          root,
          op: 'goal', pendingId:d.pendingId,stamp:d.stamp,originalRequest:d.originalRequest,reviewChosen:d.reviewChosen,reviewRequired:d.reviewRequired,
          discussionId:d.discussionId,
          smart,
          readOnly: d.readOnly,
          review: d.review,planner:d.plannerChoice,plannerPicked:d.plannerPicked,
          modeKind: d.modeKind || undefined,
          label: d.caption?.title === d.title ? d.caption.label : undefined,
          usageId: d.usageId,
          planIds: d.planIds,
          mode: d.auto ? d.mode : null,
          pool: d.pool,executionAccount:d.executionAccount,
          parallel: isParallelOn,
          selfCheck: !!d.plannerChoice,
          allowDelegation: d.allowDelegation,
          autoReview: false,
          retry: d.retry !== false,
          title: d.title,
          assignment,
          origin: d.origin,
          reference: executionReference(),
          files: d.files?.id,
          steps,
          acceptance: d.checks,
          reviewer: d.reviewer,
          revision: current().plan.revision,
        })
        submitted = true
        if(!run&&!d.parent) {
          const record=await api('pending',{root,id:out.uid})
          await write(root,{...d,steps:ready,usageId:out.uid,pendingId:out.uid,stamp:record.draft.stamp})
        }
        if(!d.pendingId)await write(root,null)
        if (!run) {
          if (!active()) return
          const nextDraft = d.pendingId ? (await api('goal-draft', { root })).draft : null
          await sync()
          if (!active()) return
          await resume(root, nextDraft)
          if (current().root === root) notebook.locate(out.line,!d.parent)
          return
        }
        runAction(start,'启动中…',true)
        const result = await api('auto', {
          root,submittedAt:d.submittedAt,
          lines: d.parent ? out.lines : [out.line],
          revision: out.revision,
          ...local,
        })
        if (!active()) return
        const nextDraft = d.pendingId ? (await api('goal-draft', { root })).draft : null
        await sync()
        if (!active()) return
        await resume(root, nextDraft)
        if (current().root === root) await openRun(result.id)
      } catch (e) {
        if (submitted && active()) { resume(root, null); await sync().catch(report) }
        report(submitted ? Error('计划已保存。' + e.message) : e)
      } finally {
        if (active()) session.persist = persist
        resetStart()
        busy = false
        update()
      }
    }

    heading.value=d.title
    update()
    desk.scrollIntoView({ block: 'nearest' })
    // Populate the editor immediately. Only assign models once the quota
    // check finishes, keeping any edits and explicit pins made in the meantime.
    const freshLocal=preparing&&inline&&!parent&&!origin&&!reference
    if (freshLocal || (initial?.length && d.auto && !saved && !parent)) {
      if(freshLocal){
        d.local = true
        d.steps = normalizeDraftSteps(inline.steps.map((s,i)=>({...s,depth:0,assignment:'',
          hint:{...s.hint,dependsOn:i?[i-1]:[]}})))
        d.checks = normalizeAcceptance(inline.checks ?? inline.acceptance)
      }
      preparing = false
      render()
      await loadResources(false, false, false, true)
      if(!active())return
      d.planner = d.plannerChoice || assignment
      rerank(d.mode,true)
      if(saveWhenReady&&!start.disabled)await leave(true)
      return
    }
    await loadResources(false, false, true)
    if (!active()) return
    if(d.auto&&resources.some(r=>r.installed&&!r.signedOut)&&
       !d.steps.some(s=>s.assignment)&&!recommended({title:d.title})){
      await loadResources(true)
      if(!active())return
    }
    if (!saved && !manual && !initial && !(origin && !reference) && (canPlan||inline))
      await generate(true)
    else {
      preparing = false
      note.textContent = ''
      update()
    }
  }

  async function restoreMain(root){
    const {draft}=await api('goal-draft',{root})
    if(current().root===root)await resume(root,draft)
  }
  let opening=0
  open.pending=async id=>{
    const ticket=++opening,root=current().root
    if(session?.busy?.())return report('请等待当前规划完成')
    await open.leave()
    if(session?.root===root)resume(root,null)
    await notebook.flush()
    const {draft}=await api('pending',{root,id})
    if(ticket===opening&&current().root===root)await open({saved:draft})
  }
  open.status = (projectRoot, text) => {
    if (session?.root === projectRoot) session.setStatus?.(text)
  }
  open.currentDraft=()=>session?.root===current()?.root&&session?.box?.isConnected&&!session.d.parent?session:null
  open.leave = async (save=false) => { await session?.leave?.(save) }
  open.flush = async () => {
    await open.leave()
    await writing
  }
  open.readDraft = async root=>{
    await writing.catch(()=>{})
    return api('goal-draft',{root})
  }
  open.restore = async (root,prepared) => {
    if (session?.root === root) return
    session?.persist?.()
    unmount()
    session = null
    if (!root || planning(root)) return
    const { draft } = prepared || await open.readDraft(root)
    if (current().root === root && !session) await resume(root, draft)
  }
  return open
}
