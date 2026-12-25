import { taskOverview } from './task-overview.js'
import { taskGroup } from './task-data.js'
import { displayCaption } from '/routing.mjs'
function compactTitle(n) {
  if (n.meta.role === 'review') return '复核'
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
import { translate } from './locale.js'
import { parse, assignments, pendingLeaves } from '/parse.mjs'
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
  api, report, retry, openRun, openPending, openDiscussion, manageGoals, referenceRun, archiveGoal, tagGoal, workspaceData, modal,
  openTask, workTools, openChat, labels, defaultAssignment, onScopeChange,onEntries,
}) {
  let root, text='', runs=[], reviews={}, failures={}, routineCount=0, projectToken, runKey
  let taskFilter='active',taskTagFilter='',saving
  const folded=new Map(), byAnchor=new Map()
  const foldKey=n=>n.meta.uid||n.meta.run||n.meta.chat||n.meta.dispatch||n.line
  const runFor=n=>byAnchor.get(n.meta.run)
  const finished=status=>['merged','completed'].includes(status)
  const outline=$('#outline')
  const overview=taskOverview({api,modal,workspaceData,draw,manageGoals,openRun,openDiscussion,report})
  const guard=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(report)
  const flush=async()=>{await saving}
  function load(state){
    const token=defaultAssignment()||'@'+state.agents[0]
    const key=JSON.stringify([state.routines?.length,token,state.runs,state.dispatchFailures,state.reviews,state.goals])
    if(root===state.root&&text===state.plan.text&&key===runKey)return
    const changed=root!==state.root||text!==state.plan.text
    if(root!==state.root){
      overview.reset(state.root)
      taskFilter='active'
      taskTagFilter=''
      resetArchive()
      folded.clear()
    }
    root=state.root
    runKey=key
    text=state.plan.text
    projectToken=token
    runs=state.runs
    reviews=state.reviews||{}
    routineCount=state.routines?.length||0
    failures=state.dispatchFailures||{}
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
  let archiveLimit=30,archiveObserver
  const resetArchive=()=>{
    archiveLimit=30
    overview.clearSearch()
  }
  function draw(changed=false){
    archiveObserver?.disconnect()
    const nodes=parse(text), list=outline, visible=[]
    let destination=visible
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
    const parts=new Map(goalNodes.map(n=>[n.line,[]]))
    for(const node of nodes)parts.get(goalOf.get(node.line))?.push(node)
    const byId=new Map(runs.map(run=>[run.id,run]))
    const entries=goalNodes.map(node=>{
      const groupNodes=parts.get(node.line)
      const p=progress.get(node.line)
      const related=groupNodes.map(runFor).filter(Boolean)
      const run=related.find(r=>r.status==='needs_approval')||
        related.find(r=>['blocked','failed','interrupted'].includes(r.status))||
        batchReviews.get(node.line)||related.find(r=>['review_ready','running','starting'].includes(r.status))||
        runFor(node)||byId.get(p?.runId)
      const complete=p?.total&&p.done===p.total
      const saved=groupNodes.filter(n=>n.kind==='task'&&!runFor(n)).map(n=>n.meta.status)
      const unresolved=saved.find(s=>['needs_approval','blocked','failed','interrupted','review_ready','starting','running'].includes(s))
      const status=run&&!finished(run.status)?run.status:unresolved||(!complete&&p?.total>1?'':run?.status||node.meta.status||saved[0])
      const group=taskGroup({archived:node.meta.archived==='1',status,
        complete,quotaWait:run?.quotaWait,needsReview:groupNodes.some(n=>reviews[n.meta.run]),
        failure:groupNodes.some(n=>failures[n.meta.dispatch])})
      return {node,run,group,status,tag:decodeTag(node.meta.tag)}
    })
    onEntries?.(entries)
    if(taskFilter!=='active'&&!entries.some(x=>x.group===taskFilter)&&!(taskFilter==='scheduled'&&routineCount))taskFilter='active'
    if(!entries.length&&routineCount)taskFilter='scheduled'
    const scheduled = taskFilter === 'scheduled'
    const inArchive=taskFilter==='archived'||(!activeGoals.length&&archivedGoals.length>0&&taskFilter==='active')
    $('#routines').classList.toggle('filteredOut', !scheduled)
    list.classList.toggle('filteredOut',scheduled)
    if(taskTagFilter&&!entries.some(row=>(row.group==='archived')===inArchive&&row.tag===taskTagFilter))taskTagFilter=''
    const {lanes,rows:matches,selecting,query}=overview.prepare({
      entries,filter:taskFilter,tag:taskTagFilter,archived:inArchive,
      hasArchive:archivedGoals.length>0,scheduled,routineCount,inline:!!inline?.dataset.pending,
      onFilter(s,t){taskFilter=s;taskTagFilter=t;resetArchive();draw()}
    })
    if(inArchive)lanes[0].items=matches.slice(0,archiveLimit)
    const showing=new Set(matches.map(x=>x.node.line))
    const eligible=new Set(pendingLeaves(nodes).map(n=>goalOf.get(n.line)))
    onScopeChange(inArchive||scheduled?[]:activeGoals.filter(n=>n.meta.goal&&eligible.has(n.line)&&showing.has(n.line)).map(n=>n.line),changed)
    const closed=new Set()
    function renderRow(entry,source){
      const owner=entry.node.line
      if(closed.has(owner))return
      const card=source.line===owner,directCard=directCards.has(source.line)
      if(!card&&(source.kind!=='task'||selecting||progress.get(owner)?.total<=1))return
      const n=directCard?{...source,meta:{...source.meta,goal:'1'}}:source
      if(card&&inline?.dataset.pending&&n.meta.uid===inline.dataset.pending){
        visible.push(inline)
        closed.add(owner)
        return
      }
      const key=inArchive?'archive:'+foldKey(n):foldKey(n),children=card&&progress.get(owner)?.total>1
      const collapsed=children&&(folded.get(key)??true)
      if(collapsed)closed.add(owner)
      const rootRun=entry.run?.id||progress.get(owner)?.runId
      const r=runFor(n)||(card&&rootRun?byId.get(rootRun):null)
      const failure=failures[n.meta.dispatch]
      const row=document.createElement('div')
      row.className='row taskView compactGoal '+(card?'root goalCardRow':'goalTaskRow goalStep')
      row.classList.toggle('goalExpanded',!!children&&!collapsed)
      row.classList.toggle('goalSingleStep',card&&!children)
      row.ondragstart=e=>e.preventDefault()
      row.dataset.line=n.line
      if(card)row.dataset.stateGroup=entry.group
      row.dataset.kind=n.kind
      row.dataset.status=(card?entry.status:r?.status||n.meta.status)||''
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
      if(batchReviews.has(n.line)&&entry.group==='review'){
        const review=batchReviews.get(n.line)
        row.dataset.phase='confirm'
        const confirm=button('待确认','查看本组交付',inspect,'badge batchConfirm')
        confirm.dataset.batch=review.id
        row.append(confirm)
      }
      if(failure)row.append(button('重试','重试此任务',guard(()=>retry(source,text,r?.canRetry?r:null)),'taskFailure'))
      if (progress.has(n.line)) {
        const { done, total, merged } = progress.get(n.line)
        const runId=rootRun,goalRun=entry.run
        const allDone = done === total && total > 0
        if(batchReviews.has(n.line)&&entry.group==='review'){
          const confirm=row.querySelector('.batchConfirm')
          confirm.classList.add('goalProgress','goalReady')
          confirm.textContent=goalRun?.files?.length?'待合并':'待确认'
        }else if (allDone && ['archived','done'].includes(entry.group)) {
          if (archiveGoal) {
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
              '引用本次交付成果到总览输入框',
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
        } else if (goalRun && entry.group==='running') {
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
        } else if (entry.group==='waiting' && n.meta.goal && !runId && !done && !directCard && n.meta.uid) {
          row.append(button('待开始','查看待处理任务',()=>openPending(n.meta.uid).catch(report),'goalProgress goalPending'))
        } else if (directCard || goalRun?.quotaWait || ['attention','review','running'].includes(entry.group)) {
          const label = goalRun?.quotaWait?'等待额度':entry.status === 'review_ready'
            ? (goalRun?.files?.length ? '待合并' : '待确认')
            : entry.group==='attention'&&finished(entry.status)?'需复核':labels[entry.status] || (entry.group==='waiting'?'待开始':'需处理')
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
          kindTag.textContent = goalRun?.status==='review_ready'&&goalRun.files?.length?goalRun.files.length+' 个文件待审阅':
            goalRun?.reviewing&&entry.group==='running'?'正在复核':kindLabel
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
              '按标签筛选 · ' + goalTag,
              (e) => {
                e?.stopPropagation?.()
                taskTagFilter = taskTagFilter === goalTag ? '' : goalTag
                taskFilter=inArchive?'archived':'active'
                resetArchive()
                draw()
              },
              'taskTagChip' + (taskTagFilter === goalTag ? ' active' : ''),
            )
            metaBar.append(gChip)
          }
          row.append(metaBar)
        }
      }
      if(card)overview.bind(row,entry,{
        editTag:()=>tagGoal(n.line,entry.tag,allTags),
        remove:!r||finished(r.status)||r.status==='discarded'?()=>remove(n.line):null
      })
      destination.push(row)
    }
    for(const lane of lanes){
      destination=lane.area?[]:visible
      for(const entry of lane.items){
        for(const source of parts.get(entry.node.line))renderRow(entry,source)
      }
      if(lane.area){
        lane.area.append(...destination)
        if(lane.more)lane.area.append(lane.more)
        visible.push(lane.area)
      }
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
            ? `没有带此标签的已归档任务。`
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
    if (!goalNodes.length&&!scheduled) {
      const card = document.createElement('div')
      card.className = 'emptyWorkspaceCard emptyOutlineHint'
      const chips = document.createElement('div')
      chips.className = 'emptyQuickChips'
      const starters = [
        ['searchLog', '只读审查', '只读审查当前项目核心问题与优化建议'],
        ['tree', '梳理结构', '梳理项目目录结构与核心入口'],
        ['shield', '排查隐患', '排查异常处理与测试覆盖盲区'],
      ]
      for (const [glyph, label, prompt] of starters) {
        const chip = document.createElement('button')
        chip.type = 'button'
        chip.className = 'emptyQuickChip'
        chip.title = prompt
        chip.append(icon(glyph, 16), document.createTextNode(label))
        chip.onclick = () => {
          const q = $('#quick')
          if (!q) return
          const preset = translate(prompt)
          const replace = !q.value.trim() || starters.some(([, , text]) => translate(text) === q.value)
          const draft = replace ? preset : q.value.trimEnd() + '\n' + preset
          if (draft.length <= q.maxLength && !q.value.endsWith(preset)) {
            q.value = draft
            q.dispatchEvent(new Event('input', { bubbles: true }))
          }
          q.focus()
        }
        chips.append(chip)
      }
      card.append(chips)
      list.append(card)

    }
  }
  return {
    load,draw,flush,snapshot:()=>text,busy:()=>!!saving,
    locateRoutine(id){
      overview.reveal()
      taskFilter='scheduled'
      taskTagFilter=''
      draw()
      const card=[...document.querySelectorAll('#routines .routineCard')].find(c=>c.dataset.id===id)
      card?.scrollIntoView({block:'center'})
      card?.focus({preventScroll:true})
    },
    locate(line,pending=false){
      overview.reveal()
      if(pending||!outline.querySelector('[data-line="'+line+'"]')){taskFilter='active';taskTagFilter='';resetArchive()}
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
