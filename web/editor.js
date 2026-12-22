import { displayCaption } from '/routing.mjs'
function compactTitle(n) {
  if (n.meta.role === 'review') return '核对验收标准'
  if (n.title.length < 23) return ''
  const caption = displayCaption(n.title, n.meta.caption)
  if (caption) return caption
  if (n.meta.goal) {
    const files = [...new Set(n.title.match(/[\w-]+\.[a-zA-Z]{1,6}\b/g) || [])]
    if (files.length && n.title.length > 75) return files.slice(0,2).join(' · ') + (files.length>2 ? ' …' : '')
  }
  return n.title.split(/[，。；：]/).find(x=>x.length>=9 && n.title.startsWith(x)) || n.title
}
import { icon } from '/ui.js'
import { parse, assignments, pendingLeaves, displayCriteria } from '/parse.mjs'
import { mark, effortLabel, assignmentInfo, agentLabel, formatModelName } from '/agents.js'
const $ = (s) => document.querySelector(s)
function button(label, tip, fn, cls = '') {
  const b = document.createElement('button')
  if (tip === '取消选择') b.append(icon('close'))
  else b.textContent = label
  b.title = tip
  b.setAttribute('aria-label', tip)
  b.className = cls
  b.onclick = fn
  return b
}
function modelChips(bar, models) {
  if (!models.length) return
  const label = m => (formatModelName(m.model) || agentLabel(m.agent)) + (m.effort ? ' · '+effortLabel(m.effort) : '')
  const list = document.createElement('div')
  list.className='cardModels'
  bar.append(list)
  function details(event){
    event.stopPropagation()
    const anchor=event.currentTarget
    const pop=document.createElement('div')
    pop.className='cardModelDetails'
    pop.popover='auto'
    for(const m of models){
      const row=document.createElement('div')
      const name=document.createElement('strong')
      name.append(mark(m.agent),label(m))
      row.append(name)
      for(const title of m.tasks){
        const desc=document.createElement('div')
        desc.textContent=title
        row.append(desc)
      }
      pop.append(row)
    }
    document.body.append(pop)
    pop.ontoggle=()=>{if(!pop.matches(':popover-open'))pop.remove()}
    pop.showPopover()
    const rect=anchor.getBoundingClientRect()
    pop.style.left=Math.max(8,Math.min(rect.left,innerWidth-pop.offsetWidth-8))+'px'
    pop.style.top=Math.max(8,rect.bottom+pop.offsetHeight+14>innerHeight?rect.top-pop.offsetHeight-6:rect.bottom+6)+'px'
  }
  for(const m of models.slice(0,2)){
    const chip=button('',label(m),details,'goalModelChip')
    const text=document.createElement('span')
    text.textContent=label(m)
    chip.append(mark(m.agent),text)
    list.append(chip)
  }
  for(const count of [1,2]){
    if(models.length>count)list.append(button('+'+(models.length-count),'查看模型分工',details,'cardModelMore moreAfter'+count))
  }
}
export function editor({
  api, report, retry, openRun, openPending, manageGoals, referenceRun, archiveGoal, tagGoal,
  openTask, workTools, openChat, labels, defaultAssignment, onScopeChange,
}) {
  let root, text='', runs=[], reviews={}, failures={}, routineCount=0, projectToken, runKey
  let taskFilter='active',taskTagFilter='',acceptanceByGoal=new Map(),saving
  const folded=new Map(), expandedCriteria=new Set(), byAnchor=new Map()
  const foldKey=n=>n.meta.uid||n.meta.run||n.meta.chat||n.meta.dispatch||n.line
  const runFor=n=>byAnchor.get(n.meta.run)
  const finished=status=>['merged','completed'].includes(status)
  const outline=$('#outline')
  const guard=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(report)
  const flush=async()=>{await saving}
  function load(state){
    const token=defaultAssignment()||'@'+state.agents[0]
    const key=JSON.stringify([state.routines?.length,token,state.runs,state.dispatchFailures,state.reviews,state.goals])
    if(root===state.root&&text===state.plan.text&&key===runKey)return
    const changed=root!==state.root||text!==state.plan.text
    if(root!==state.root){
      taskFilter='active'
      taskTagFilter=''
      resetArchive()
      folded.clear()
      expandedCriteria.clear()
    }
    root=state.root
    runKey=key
    text=state.plan.text
    projectToken=token
    runs=state.runs
    reviews=state.reviews||{}
    routineCount=state.routines?.length||0
    failures=state.dispatchFailures||{}
    acceptanceByGoal=new Map((state.goals||[]).map(g=>[g.id,displayCriteria(g.acceptance)]))
    byAnchor.clear()
    for(const run of runs)for(const anchor of run.anchors)
      if(anchor&&!byAnchor.has(anchor))byAnchor.set(anchor,run)
    draw(changed)
  }
  const endOf = (nodes, n) =>
    nodes.slice(nodes.indexOf(n) + 1).find((v) => v.indent <= n.indent)?.line
  async function replace(project,base,value){
    if(saving||project!==root||base!==text)throw Error('任务列表已变化，请重新操作。')
    saving=api('draft',{root:project,base,text:value})
    try{
      const saved=await saving
      if(root===project){text=saved.text;draw(true)}
      return saved.text
    }finally{saving=null}
  }
  async function remove(line){
    const project=root,before=text,nodes=parse(text),node=nodes.find(n=>n.line===line)
    if(!node||saving)return
    const items=before.split(/\r?\n/),end=endOf(nodes,node)??items.length
    const linked=new Set(nodes.filter(n=>n.line>=line&&n.line<end).map(runFor).filter(Boolean))
    if([...linked].some(r=>!finished(r.status)&&r.status!=='discarded'))
      throw Error('请先在任务详情处理未完成的运行。')
    items.splice(line,end-line)
    const saved=await replace(project,before,items.join(before.includes('\r\n')?'\r\n':'\n'))
    report('已删除任务',guard(async()=>{
      await replace(project,saved,before)
      report('已撤销删除')
    }))
  }
  let archiveLimit=30, archiveBatch=false, archiveObserver
  const archiveSelection=new Set()
  const tools=document.createElement('div')
  tools.className='archiveTools'
  const search=document.createElement('input')
  search.type='search'
  search.placeholder='搜索归档任务'
  search.setAttribute('aria-label',search.placeholder)
  search.className='archiveSearch'
  const resetArchive=()=>{
    archiveLimit=30
    archiveSelection.clear()
    search.value=''
    archiveBatch=false
  }
  const filter=()=>{archiveLimit=30;archiveSelection.clear();draw()}
  search.oninput=e=>{if(!e.isComposing)filter()}
  search.oncompositionend=filter
  const batch=button('管理','管理归档任务',()=>{
    if(archiveBatch)resetArchive()
    else archiveBatch=true
    draw()
    if(archiveBatch)search.focus()
  },'textButton')
  const act=async action=>{
    if(!archiveSelection.size)return
    await manageGoals([...archiveSelection],action)
    resetArchive()
    draw()
  }
  const restore=button('恢复','恢复所选',()=>act('restore').catch(report),'textButton')
  const drop=button('删除','删除所选',()=>act('drop').catch(report),'textButton dangerText')
  tools.append(search,restore,drop,batch)
  function archiveTools(enabled){
    if(!enabled){tools.remove();resetArchive();return}
    if(!tools.isConnected)$('#runPlan').before(tools)
    batch.textContent=archiveBatch?'取消':'管理'
    batch.setAttribute('aria-expanded',String(archiveBatch))
    restore.hidden=drop.hidden=search.hidden=!archiveBatch
    restore.disabled=drop.disabled=!archiveSelection.size
  }
  function draw(changed=false){
    archiveObserver?.disconnect()
    const nodes=parse(text), list=outline, visible=[]
    const inline=$('#planDesk')
    const decodeTag=raw=>{try{return decodeURIComponent(raw||'')}catch{return raw||''}}
    const config=assignments(nodes,projectToken)
    // Render old records without modifying PLAN.md. Only stored goals are runnable as a batch.
    const directCards=new Set(),goalOf=new Map(),goalNodes=[]
    const inbox=nodes.find(n=>n.kind==='group'&&!n.depth&&n.title==='收件箱')
    for(const n of nodes){
      const owner=goalOf.get(n.parent)
      if(n.meta.goal){
        goalOf.set(n.line,n.line)
        goalNodes.push(n)
      }else if(owner!=null&&!directCards.has(owner))goalOf.set(n.line,owner)
      else if(n.kind==='task'&&n.title.trim()&&(n.meta.dispatch||n.meta.chat||n.meta.status||runFor(n)||inbox&&n.parent===inbox.line)){
        directCards.add(n.line)
        goalOf.set(n.line,n.line)
        goalNodes.push(n)
      }
    }
    const activeGoals=goalNodes.filter(n=>n.meta.archived!=='1')
    const archivedGoals=goalNodes.filter(n=>n.meta.archived==='1')
    const allTags=[...new Set(goalNodes.map(n=>decodeTag(n.meta.tag)).filter(Boolean))]
    if(!allTags.includes(taskTagFilter))taskTagFilter=''
    const batchReviews=new Map(),delivered=new Set()
    for(const run of runs){
      if(!run.auto||run.status!=='review_ready')continue
      const parts=nodes.filter(n=>n.meta.run&&runFor(n)?.id===run.id)
      for(const part of parts){
        const owner=goalOf.get(part.line)
        if(owner!=null)batchReviews.set(owner,run)
        delivered.add(part.line)
      }
    }
    const progress = new Map()
    const stepNumber = new Map()
    for (const n of nodes) {
      if (n.kind !== 'task') continue
      if (goalOf.has(n.line)) {
        const p = progress.get(goalOf.get(n.line)) || { done: 0, total: 0, merged: 0, runId: null }
        const r = runFor(n)
        if (r && r.status !== 'discarded') p.runId = r.id
        if (n.meta.status === 'merged' || r?.status === 'merged') p.merged++
        p.total++
        stepNumber.set(n.line,p.total)
        if (finished(n.meta.status) || finished(r?.status) ||
            (r?.auto && r.status !== 'discarded' && (r.status === 'review_ready' ||
             r.integrated?.[r.anchors.indexOf(n.meta.run)] || r.anchors.indexOf(n.meta.run) < r.index))) p.done++
        progress.set(goalOf.get(n.line), p)
      }
    }
    const modelGroups=new Map(), readOnlyGroups=new Map()
    for(const task of nodes){
      const line=goalOf.get(task.line)
      if(task.kind!=='task'||line==null||task.meta.chat)continue
      readOnlyGroups.set(line, (readOnlyGroups.get(line)??true) && task.meta.readonly==='1')
      const run=runFor(task)
      const index=run?.anchors.indexOf(task.meta.run)
      const actual=run?.usedModels?.filter(m=>m.index===index) || []
      const token=run?.actors?.[index] || config.get(task.line)?.token || task.meta.assigned
      if(!token&&!actual.length)continue
      const [agent,spec='']=(token||'').slice(1).split(/:(.*)/s)
      const group=modelGroups.get(line)||new Map()
      for(const m of actual.length?actual:[{agent,...assignmentInfo(spec)}]){
        const key=JSON.stringify([m.agent,m.model||'',m.effort||''])
        if(!group.has(key))group.set(key,{agent:m.agent,model:m.model,effort:m.effort,tasks:[]})
        const tasks=group.get(key).tasks
        const title=task.title.replace(/^@\S+\s*/,'')
        if(title&&!tasks.includes(title))tasks.push(title)
      }
      modelGroups.set(line,group)
    }
    const structured = new Map()
    for (const goal of goalNodes) {
      const values = acceptanceByGoal.get(goal.meta.uid) || []
      if (goal.meta.uid && values.length) structured.set(goal.line, values)
    }
    function showRow(row, node) {
      visible.push(row)
      const checks = structured.get(node.line)
      if (!checks || !expandedCriteria.has(node.meta.uid)) return
      row.classList.add('goalHasCriteriaOpen')
      const panel = document.createElement('ol')
      panel.className = 'goalAcceptance'
      panel.id = 'acceptance-'+node.line
      panel.setAttribute('aria-label', '验收标准')
      for (const text of checks) {
        const item = document.createElement('li')
        item.textContent = text
        panel.append(item)
      }
      visible.push(panel)
    }
    const states = new Map()
    const filterItems=goalNodes
    for (const goal of filterItems) {
      const p = progress.get(goal.line)
      const run = runFor(goal) || runs.find(item => item.id === p?.runId)
      const status = run?.status || goal.meta.status
      states.set(goal.line, goal.meta.archived === '1' ? 'archived'
        : ['starting','running'].includes(status) ? 'running'
        : ['review_ready','needs_approval','blocked','interrupted','failed'].includes(status) ? 'pending'
        : (finished(status) || (p?.total && p.done === p.total)) ? 'done' : 'pending')
    }
    const showCriteria = line => !['archived','done'].includes(states.get(line))
    for (const goal of goalNodes) {
      if (!showCriteria(goal.line)) expandedCriteria.delete(goal.meta.uid || String(goal.line))
    }
    const present = new Set(states.values())
    if (routineCount) present.add('scheduled')
    const filters = [
      ['pending','待处理'],['running','进行中'],['done','已完成'],['scheduled','定时任务'],['archived','已归档'],
    ].filter(([id]) => present.has(id)).map(([id,label]) => ({id,label}))
    if (!present.has(taskFilter)) taskFilter = 'active'
    const archiveOnly=!activeGoals.length&&archivedGoals.length>0
    if (filters.length === 1) taskFilter = filters[0].id === 'scheduled' ? 'scheduled' : 'active'
    const scheduled = taskFilter === 'scheduled'
    $('#routines').classList.toggle('filteredOut', !scheduled)
    list.classList.toggle('filteredOut', scheduled)
    const filterBar = $('#taskFilterBar')
    if (filterBar) {
      filterBar.replaceChildren()
      const showBar = filters.length > 1 || allTags.length
      filterBar.hidden = !showBar
      if (showBar) {
        if (filters.length === 1) filters.length = 0
        for (const f of filters) {
          const pill = button(
            f.label,
            '筛选 ' + f.label,
            () => {
              taskFilter = taskFilter === f.id ? 'active' : f.id
              if (taskTagFilter && !goalNodes.some(g => decodeTag(g.meta.tag) === taskTagFilter &&
                (taskFilter === 'active' ? states.get(g.line) !== 'archived' : states.get(g.line) === taskFilter))) taskTagFilter = ''
              draw()
            },
            'taskFilterPill' + (taskFilter === f.id ? ' active' : ''),
          )
          pill.setAttribute('aria-pressed', String(taskFilter === f.id))
          filterBar.append(pill)
        }
        if (allTags.length) {
          const sep = document.createElement('span')
          sep.className = 'taskFilterSep'
          if (filters.length) filterBar.append(sep)
          for (const tag of allTags) {
            const pill = button(
              '# ' + tag,
              '按分组筛选：' + tag,
              () => {
                if (scheduled) taskFilter = 'active'
                archiveSelection.clear()
                taskTagFilter = taskTagFilter === tag ? '' : tag
                draw()
              },
              'taskFilterPill tagPill' + (taskTagFilter === tag ? ' active' : ''),
            )
            pill.setAttribute('aria-pressed', String(taskTagFilter === tag))
            filterBar.append(pill)
          }
        }
      }
    }
    const inArchive=taskFilter==='archived' || (archiveOnly && taskFilter==='active')
    archiveTools(inArchive)
    $('.workspaceBarTitle').textContent=inArchive && filters.length<2?'已归档':'任务'
    const query=search.value.trim().toLowerCase()
    const filteredOutGoals = new Set()
    for (const gn of filterItems) {
      const category = states.get(gn.line)
      const gTag = decodeTag(gn.meta.tag)
      let match = inArchive ? category === 'archived' : taskFilter === 'active' ? category !== 'archived' : category === taskFilter
      if (match && taskTagFilter) match = gTag === taskTagFilter
      if(match && query) match=(gn.title+' '+gTag).toLowerCase().includes(query)
      if (!match) filteredOutGoals.add(gn.line)
    }
    const count = scheduled ? routineCount : filterItems.length - filteredOutGoals.size
    $('#count').textContent = String(count)
    $('#count').title = count + (scheduled ? ' 项定时任务' : ' 项任务')
    const matches=archivedGoals.filter(n=>!filteredOutGoals.has(n.line))
    if(inArchive)for(const n of matches.slice(archiveLimit))filteredOutGoals.add(n.line)
    const eligible=new Set(pendingLeaves(nodes).map(n=>goalOf.get(n.line)))
    onScopeChange(inArchive||scheduled?[]:activeGoals.filter(n=>n.meta.goal&&eligible.has(n.line)&&!filteredOutGoals.has(n.line)).map(n=>n.line),changed)
    const closed=new Set()
    for(const source of nodes){
      const owner=goalOf.get(source.line)
      if(owner==null||closed.has(owner)||filteredOutGoals.has(owner))continue
      const card=source.line===owner,directCard=directCards.has(source.line)
      if(!card&&(source.kind!=='task'||archiveBatch||progress.get(owner)?.total<=1))continue
      const n=directCard?{...source,meta:{...source.meta,goal:'1'}}:source
      if(card&&inline?.dataset.pending&&n.meta.uid===inline.dataset.pending){
        visible.push(inline)
        closed.add(owner)
        continue
      }
      const key=inArchive?'archive:'+foldKey(n):foldKey(n),children=card&&progress.get(owner)?.total>1
      const collapsed=children&&(folded.get(key)??true)
      if(collapsed)closed.add(owner)
      const rootRun=batchReviews.get(owner)?.id||progress.get(owner)?.runId
      const r=runFor(n)||(card&&rootRun?runs.find(item=>item.id===rootRun):null)
      const failure=failures[n.meta.dispatch]
      const row=document.createElement('div')
      row.className='row taskView compactGoal '+(card?'root goalCardRow':'goalTaskRow goalStep')
      row.classList.toggle('goalExpanded',!!children&&!collapsed)
      row.classList.toggle('goalSingleStep',card&&!children)
      row.ondragstart=e=>e.preventDefault()
      row.dataset.line=n.line
      row.dataset.kind=n.kind
      row.dataset.status=r?.status||n.meta.status||''
      if(r)row.dataset.run=r.id
      row.style.setProperty('--depth',card?0:1)
      const inspect=guard(async()=>{
        if(source.meta.chat)return openChat(source.meta.chat)
        if(!card&&r)return openRun(r.id,source.meta.run)
        if(rootRun)return openRun(rootRun)
        if(source.meta.goal&&source.meta.uid)return openPending(source.meta.uid)
        return openTask(source,r,failure,text)
      })
      const marker=children?button('',collapsed?'展开步骤':'折叠步骤',event=>{
        folded.set(key,!collapsed)
        draw()
        if(!event.detail)outline.querySelector('[data-line="'+n.line+'"] .fold')?.focus({preventScroll:true})
      },'fold branchMarker'):button('','查看详情',inspect,'fold leafMarker')
      if(children){
        marker.setAttribute('aria-expanded',String(!collapsed))
        marker.append(icon(collapsed?'right':'down',16))
        if(finished(row.dataset.status))marker.append(icon('passed',16))
      }else if(delivered.has(n.line)||finished(row.dataset.status)){
        marker.append(icon('passed',16))
        marker.classList.add('stepDelivered')
        row.dataset.phase='done'
      }else if(!card){
        const index=r?.anchors.indexOf(n.meta.run)
        const done=r&&(index<r.index||r.integrated?.[index])
        const active=r&&['running','starting'].includes(r.status)&&(index===r.index||r.parallel&&index===r.index+1)
        row.dataset.phase=done?'done':active?'running':'waiting'
        if(done)marker.append(icon('passed',16))
        else if(active){
          const dot=document.createElement('i')
          dot.className='workTabDot'
          dot.dataset.state='running'
          marker.append(dot)
        }else marker.textContent=String(stepNumber.get(n.line))
      }
      const full=n.title.replace(/^@\S+\s*/,'')
      const preview=button(compactTitle({...n,title:full})||full,full,inspect,'goalCaption')
      if(children||!card)row.append(marker)
      row.append(preview)
      row.onclick=e=>{if(!e.target.closest('button,a,input,summary'))inspect()}
      if(reviews[n.meta.run])row.append(button('需复核','查看上游变化',guard(()=>workTools(source)),'reviewFlag'))
      if(batchReviews.has(n.line)){
        const review=batchReviews.get(n.line)
        row.dataset.phase='confirm'
        const confirm=button('待确认','查看本组交付',inspect,'badge batchConfirm')
        confirm.dataset.batch=review.id
        row.append(confirm)
      }
      if(failure)row.append(button('重试','重试此任务',guard(()=>retry(source,text,r?.canRetry?r:null)),'taskFailure'))
      if(card&&structured.has(n.line)&&showCriteria(n.line)){
        const open=expandedCriteria.has(n.meta.uid)
        const toggle=button('验收标准 · '+structured.get(n.line).length,open?'收起验收标准':'展开验收标准',event=>{
          if(open)expandedCriteria.delete(n.meta.uid)
          else expandedCriteria.add(n.meta.uid)
          draw()
          if(!event.detail)outline.querySelector('[data-line="'+n.line+'"] .criteriaFold')?.focus({preventScroll:true})
        },'criteriaFold')
        toggle.setAttribute('aria-expanded',String(open))
        if(open)toggle.setAttribute('aria-controls','acceptance-'+n.line)
        row.append(toggle)
      }
      if (progress.has(n.line)) {
        const { done, total, merged, runId } = progress.get(n.line)
        const goalRun = runId ? runs.find((x) => x.id === runId) : null
        const allDone = done === total && total > 0
        if(batchReviews.has(n.line)){
          const confirm=row.querySelector('.batchConfirm')
          confirm.classList.add('goalProgress','goalReady')
          confirm.textContent=goalRun?.files?.length?'待合并':'待确认'
        }else if (allDone) {
          if (n.meta.uid && tagGoal) {
            const curTag = decodeTag(n.meta.tag)
            const tagBtn = button(
              curTag ? '改分组' : '分组',
              curTag ? `修改分组（当前：${curTag}）` : '设置任务分组',
              (e) => {
                e?.stopPropagation?.()
                tagGoal(n.line, curTag, allTags).catch(report)
              },
              'goalRefBtn goalTagAction',
            )
            tagBtn.replaceChildren(icon('groupTag', 15))
            row.append(tagBtn)
          }
          if (n.meta.uid && archiveGoal) {
            const isArch = n.meta.archived === '1'
            const archBtn = button(
              isArch ? '取消归档' : '归档',
              isArch ? '恢复到活跃任务列表' : '归档此任务（仍可通过 @ 引用）',
              (e) => {
                e?.stopPropagation?.()
                archiveGoal(n.line, !isArch).catch(report)
              },
              'goalRefBtn goalArchiveAction',
            )
            archBtn.replaceChildren(icon(isArch ? 'undoAll' : 'archiveRun', 15))
            row.append(archBtn)
          }
          if (runId && referenceRun) {
            const refBtn = button(
              '',
              '引用本次交付成果到总控台输入框',
              (e) => {
                e?.stopPropagation?.()
                referenceRun(runId)
              },
              'goalRefBtn',
            )
            refBtn.append(icon('cite', 15))
            row.append(refBtn)
          }
          const deliveredBtn = button(
            '',
            '查看交付成果',
            () => (runId ? openRun(runId).catch(report) : inspect()),
            'goalProgress goalDelivered',
          )
          deliveredBtn.append(icon('passed', 14), document.createTextNode(merged === total ? '已合入' : '已交付'))
          row.append(deliveredBtn)
        } else if (goalRun && ['running', 'starting'].includes(goalRun.status)) {
          const runningBtn = button(
            '',
            '查看实时执行进展',
            () => openRun(runId).catch(report),
            'goalProgress goalRunning',
          )
          const dot = document.createElement('i')
          dot.className = 'workTabDot'
          dot.dataset.state = 'running'
          runningBtn.append(dot, document.createTextNode(total > 1 ? `运行中 · ${done}/${total}` : '运行中'))
          row.append(runningBtn)
        } else if (n.meta.goal && !runId && !done && !directCard && n.meta.uid) {
          row.append(button('待处理','查看待处理任务',()=>openPending(n.meta.uid).catch(report),'goalProgress goalPending'))
        } else if (directCard || goalRun&&['failed','blocked','needs_approval','interrupted'].includes(goalRun.status)) {
          const label = goalRun?.status === 'review_ready'
            ? (goalRun.files?.length ? '待合并' : '待确认')
            : labels[goalRun?.status||row.dataset.status] || '待处理'
          row.append(button(label, '查看执行详情', () => runId?openRun(runId).catch(report):inspect(), 'goalProgress'))
        } else {
          const meter = document.createElement('span')
          meter.className = 'goalProgress'
          meter.textContent = done + ' / ' + total
          meter.title = '已执行 ' + done + ' 项，共 ' + total + ' 项'
          meter.style.setProperty('--portion', (100 * done / total) + '%')
          row.append(meter)
        }
        if (n.meta.goal) {
          const metaBar = document.createElement('div')
          metaBar.className = 'goalCardMeta'
          const kindLabel = (goalRun?.readOnly ?? readOnlyGroups.get(n.line)) ? '只读审查' : '代码任务'
          const kindTag = document.createElement('span')
          kindTag.className = 'goalMetaChip'
          kindTag.textContent = kindLabel
          const summary=document.createElement('span')
          summary.className='goalMetaSummary'
          summary.append(kindTag)
          if(total>1){
            const steps=document.createElement('span')
            steps.className='goalMetaItem'
            steps.textContent=total+' 步'
            summary.append(steps)
          }
          metaBar.append(summary)
          modelChips(metaBar,[...(modelGroups.get(n.line)?.values()||[])])
          const goalTag = decodeTag(n.meta.tag)
          if (goalTag) {
            const gChip = button(
              '# ' + goalTag,
              '按分组筛选：' + goalTag,
              (e) => {
                e?.stopPropagation?.()
                taskTagFilter = taskTagFilter === goalTag ? '' : goalTag
                draw()
              },
              'goalGroupTagChip' + (taskTagFilter === goalTag ? ' active' : ''),
            )
            metaBar.append(gChip)
          }
          row.append(metaBar)
        }
      }
      if(card&&(!r||finished(r.status)||r.status==='discarded')){
        const actions=document.createElement('div')
        actions.className='nodeActions'
        const del=button('','删除任务',guard(()=>remove(n.line)),'rowAction directDelete')
        del.append(icon('trash',15))
        actions.append(del)
        row.append(actions)
      }
      if(archiveBatch && n.meta.goal){
        const check=document.createElement('input')
        check.type='checkbox'
        check.className='archivePick'
        check.checked=archiveSelection.has(n.meta.uid)
        check.setAttribute('aria-label','选择 '+n.title)
        check.onchange=()=>{
          if(check.checked)archiveSelection.add(n.meta.uid)
          else archiveSelection.delete(n.meta.uid)
          restore.disabled=drop.disabled=!archiveSelection.size
        }
        row.prepend(check)
        row.addEventListener('click',e=>{
          e.stopImmediatePropagation()
          if(e.target!==check)check.click()
        },true)
      }
      showRow(row, n)
    }
    if(inline?.dataset.pending && !visible.includes(inline)) inline.onfiltered?.()
    const keptRows = new Set(visible)
    for (const child of [...list.children])
      if (!keptRows.has(child)) child.remove()
    let before = list.firstElementChild
    for (const el of visible) {

      if (el !== before) list.insertBefore(el, before)
      before = el.nextElementSibling
    }
    if(inArchive&&matches.length>archiveLimit){
      const next=button('加载更多','加载更多',()=>{archiveLimit+=30;draw()},'textButton')
      list.append(next)
      archiveObserver=new IntersectionObserver(([entry])=>{if(entry.isIntersecting&&next.isConnected)next.click()})
      archiveObserver.observe(next)
    }
    if(!visible.length&&goalNodes.length){
      const emptyBox = document.createElement('div')
      emptyBox.className = 'filterEmptyHint'
      const msg = document.createElement('p')
      msg.textContent =
        taskFilter === 'archived'
          ? archivedGoals.length && taskTagFilter
            ? `分组「${taskTagFilter}」下暂无已归档任务。`
            : '暂无已归档的任务。'
          : archivedGoals.length && !activeGoals.length
            ? `所有 ${archivedGoals.length} 项任务均已归档，工作台已清空。`
            : '当前筛选条件下没有匹配的任务。'
      emptyBox.append(msg)
      if(query)msg.textContent='没有匹配的任务'
      else if (taskFilter === 'archived' && archivedGoals.length && taskTagFilter) {
        emptyBox.append(
          button(`查看全部 ${archivedGoals.length} 项已归档任务`, '查看全部已归档任务', () => {
            taskTagFilter = ''
            draw()
          }, 'textButton'),
        )
      } else if (taskFilter !== 'active' || taskTagFilter) {
        emptyBox.append(
          button('显示全部活跃任务', '重置筛选', () => {
            taskFilter = 'active'
            taskTagFilter = ''
            draw()
          }, 'textButton'),
        )
      } else if (archivedGoals.length) {
        emptyBox.append(
          button(`查看 ${archivedGoals.length} 项已归档任务`, '查看已归档任务', () => {
            taskFilter = 'archived'
            taskTagFilter = ''
            draw()
          }, 'textButton'),
        )
      }
      list.append(emptyBox)
    }
    const heroGreet = document.querySelector('#emptyProjectGreeting')
    if (!goalNodes.length&&!scheduled) {
      const card = document.createElement('div')
      card.className = 'emptyWorkspaceCard emptyOutlineHint'
      const h = new Date().getHours()
      const m = new Date().getMinutes()
      const hm = h * 60 + m
      const greeting =
        h >= 5 && h < 9
          ? '早上好，新的一天慢慢开始 ☀️'
          : hm >= 540 && hm < 690
            ? '上午好，今天想先推进哪一块？'
            : hm >= 690 && h < 14
              ? '中午好，喝杯咖啡让我们继续吧 ☕'
              : h >= 14 && h < 18
                ? '下午好，手头有什么新想法？'
                : h >= 18 && h < 22
                  ? '晚上好，今晚想搞定哪件事？'
                  : '夜深了，注意休息，我们慢慢来 🌙'
      if (heroGreet) {
        heroGreet.textContent = greeting
        heroGreet.hidden = false
      }
      const chips = document.createElement('div')
      chips.className = 'emptyQuickChips'
      for (const preset of [
        '只读审查当前项目核心问题与优化建议',
        '梳理项目目录结构与核心入口',
        '排查异常处理与测试覆盖盲区',
      ]) {
        const chip = document.createElement('button')
        chip.type = 'button'
        chip.className = 'emptyQuickChip'
        chip.textContent = preset
        chip.onclick = () => {
          const q = document.querySelector('#quick')
          if (!q) return
          q.value = preset
          q.dispatchEvent(new Event('input', { bubbles: true }))
          q.focus()
        }
        chips.append(chip)
      }
      const hint = document.createElement('small')
      hint.className = 'emptyShortcutHint'
      hint.textContent = 'Enter 发送 · @ 引用文件或成果 · + 切换 Plan / Goal / 定时任务'
      card.append(chips, hint)
      list.append(card)
    } else if (heroGreet) {
      heroGreet.hidden = true
    }
  }
  return {
    load,draw,flush,snapshot:()=>text,busy:()=>!!saving,
    locate(line,pending=false){
      if(pending){taskFilter='active';taskTagFilter='';resetArchive()}
      const nodes=parse(text)
      let item=nodes.find(n=>n.line===line)
      while(item?.parent!=null){
        item=nodes.find(n=>n.line===item.parent)
        if(item)folded.set(foldKey(item),false)
      }
      draw()
      outline.querySelector('[data-line="'+line+'"]')?.scrollIntoView({block:'nearest'})
    }
  }
}
