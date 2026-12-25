import {icon} from './ui.js'
import {groups,orderedGroups} from './task-data.js'

const $=selector=>document.querySelector(selector)
function element(tag,cls='',text=''){
  const el=document.createElement(tag)
  el.className=cls
  el.textContent=text
  return el
}
function action(label,handle,glyph,cls='taskAction'){
  const button=element('button',cls,glyph?'':label)
  button.type='button'
  button.title=label
  button.setAttribute('aria-label',label)
  if(glyph)button.append(icon(glyph,16))
  button.onclick=handle
  return button
}

export function taskOverview({api,modal,workspaceData,draw,manageGoals,openRun,openDiscussion,report}){
  const outline=$('#outline'),bar=$('#taskFilterBar'),section=outline.closest('section')
  const controls=element('div','taskControls')
  section.querySelector('.bar .spacer').after(controls)
  const menu=element('div','taskMenu')
  menu.popover='auto'
  menu.id='taskViewMenu'
  document.body.append(menu)
  let project,view='list',wide=false,expanded=false,selecting=null,writing=false,updateSelection
  const search=element('input','archiveSearch')
  search.type='search'
  search.placeholder='搜索归档任务'
  search.setAttribute('aria-label',search.placeholder)
  search.hidden=true
  controls.before(search)
  function searchArchive(){
    selected.clear()
    draw()
  }
  search.oninput=e=>{if(!e.isComposing)searchArchive()}
  search.oncompositionend=searchArchive
  const collapsed=new Set(),selected=new Set()
  const keyFor=row=>row.node.meta.uid||row.node.meta.run||[row.node.line,row.node.title].join(':')
  const resetSelection=()=>{selecting=null;selected.clear();updateSelection=null}
  function cancelSelection(){
    resetSelection()
    draw()
    controls.querySelector('.taskSelect')?.focus({preventScroll:true})
  }
  section.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||!selecting||writing||e.isComposing||e.target===search&&search.value)return
    e.stopPropagation()
    e.preventDefault()
    cancelSelection()
  })
  function reset(root){
    project=root
    search.value=''
    resetSelection()
    collapsed.clear()
    expanded=false
    view='list'
    if(menu.matches(':popover-open'))menu.hidePopover()
    workspaceData.ready().then(()=>{
      if(project!==root)return
      const saved=workspaceData.get('tasks')[0]?.type
      if(saved&&saved!==view){view=saved;draw()}
    }).catch(report)
  }
  function reveal(){
    search.value=''
    expanded=true
    collapsed.clear()
    resetSelection()
  }
  function resize(){
    const area=$('.workArea')
    const next=area.clientWidth>=932
    if(next!==wide){
      wide=next
      if(project)draw()
    }
  }
  new ResizeObserver(resize).observe($('.workArea'))
  function choose(next){
    view=next
    collapsed.clear()
    draw()
    workspaceData.save('tasks',{type:next}).catch(report)
    controls.querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
  }
  let menuOwner
  function showMenu(anchor,items,point){
    if(menu.matches(':popover-open')){
      menu.hidePopover()
      if(menuOwner===anchor&&!point)return
    }
    menuOwner=anchor
    menu.replaceChildren()
    for(const item of items){
      if(typeof item==='string'){
        menu.append(element('div','taskMenuLabel',item))
        continue
      }
      const [title,onClick,active,glyph]=item
      const b=action(title,()=>{
        menu.hidePopover()
        anchor.focus({preventScroll:true})
        Promise.resolve().then(onClick).catch(report)
      },null,'taskMenuItem')
      if(glyph)b.prepend(icon(glyph,15))
      if(glyph==='trash')b.classList.add('dangerText')
      if(active){
        const mark=icon('check',14)
        mark.classList.add('taskMenuMark')
        b.append(mark)
      }
      menu.append(b)
    }
    const rect=point||anchor.getBoundingClientRect()
    menu.showPopover({source:anchor})
    const left=point?rect.left:rect.right-menu.offsetWidth
    menu.style.left=Math.max(8,Math.min(innerWidth-8-menu.offsetWidth,left))+'px'
    menu.style.top=Math.max(8,rect.bottom+menu.offsetHeight+8>innerHeight?rect.top-6-menu.offsetHeight:rect.bottom+6)+'px'
    menu.querySelector('button')?.focus({preventScroll:true})
    menu.ontoggle=()=>anchor.setAttribute('aria-expanded',String(menu.matches(':popover-open')))
  }
  menu.onkeydown=e=>{
    if(e.key==='Escape'){
      e.preventDefault()
      e.stopPropagation()
      menu.hidePopover()
      menuOwner?.focus({preventScroll:true})
      return
    }
    if(!['ArrowDown','ArrowUp'].includes(e.key))return
    e.preventDefault()
    const btns=[...menu.querySelectorAll('button')]
    btns[(btns.indexOf(e.target)+btns.length+(e.key==='ArrowDown'?1:-1))%btns.length]?.focus()
  }
  function diffList(rows){
    const root=project
    const wrap=element('div','batchChanges')
    const seen=new Set()
    for(const {node,run} of rows){
      if(!run||seen.has(run.id))continue
      seen.add(run.id)
      const box=element('details','batchDiff')
      const summary=element('summary','',node.title.replace(/^@\S+\s*/,''))
      summary.append(element('small','',run.files.length+' 个文件'))
      const pre=element('pre','inspectPre','读取变更…')
      box.append(summary,pre,action('打开任务',async()=>{
        if(root!==project)return
        wrap.closest('dialog')?.close()
        await openRun(run.id).catch(report)
      },null,'textButton'))
      let loaded=false
      box.ontoggle=async()=>{
        if(!box.open||loaded)return
        loaded=true
        try{
          const data=await api('detail',{root,id:run.id,diff:true})
          pre.textContent=data.diff||data.files?.join('\n')||'暂无可显示的变更'
        }catch(error){pre.textContent=error.message;loaded=false}
      }
      wrap.append(box)
    }
    modal('查看变更 · '+seen.size+' 项',wrap)
    if(wrap.firstElementChild)wrap.firstElementChild.open=true
  }
  const canDiff=row=>!!row.run?.files?.length&&['review_ready','merged','completed','blocked','failed','interrupted'].includes(row.run.status)
  const eligible=row=>row.group==='archived'||row.group==='done'||canDiff(row)
  function selectionBar(rows,title,archived){
    const keys=new Set(rows.filter(eligible).map(keyFor))
    for(const key of selected)if(!keys.has(key))selected.delete(key)
    const all=action('全选',()=>{
      const clear=keys.size===selected.size
      selected.clear()
      if(!clear)for(const key of keys)selected.add(key)
      for(const input of outline.querySelectorAll('.archivePick:enabled'))input.checked=!clear
      updateSelection()
    },null,'textButton')
    const chooseRows=()=>rows.filter(row=>selected.has(keyFor(row)))
    const submit=async op=>{
      if(writing||!selected.size)return
      const scope=project
      writing=true
      updateSelection()
      try{
        const changed=await manageGoals(chooseRows().map(item=>item.node.line),op)
        if(scope===project&&changed){
          resetSelection()
          search.value=''
        }
      }catch(error){report(error)}
      finally{writing=false;draw()}
    }
    const first=archived
      ?action('恢复',()=>submit('restore'),null,'textButton batchApply')
      :action('查看变更',()=>diffList(chooseRows()),null,'textButton')
    const second=archived
      ?action('删除',()=>submit('drop'),null,'textButton dangerText')
      :action('归档',()=>submit('archive'),null,'textButton batchApply')
    const cancel=action('取消',cancelSelection,null,'textButton')
    controls.append(all,first,second,cancel)
    updateSelection=()=>{
      const chosen=chooseRows(),none=writing||!chosen.length
      title.textContent='已选择 '+chosen.length+' 项'
      all.disabled=writing||!keys.size
      all.textContent=keys.size&&selected.size===keys.size?'取消全选':'全选'
      all.title=all.textContent
      all.setAttribute('aria-label',all.title)
      first.disabled=none||!archived&&!chosen.every(canDiff)
      second.disabled=none||!archived&&!chosen.every(x=>x.group==='done')
      first.title=!archived&&first.disabled?'请选择有文件变更的任务':first.getAttribute('aria-label')
      second.title=!archived&&second.disabled?'仅可归档已完成的任务':second.getAttribute('aria-label')
      cancel.disabled=writing
      search.disabled=writing
    }
    updateSelection()
  }
  function prepare({entries,filter,tag,archived,scheduled,hasArchive,routineCount,onFilter,inline}){
    if(menu.matches(':popover-open'))menu.hidePopover()
    const current=entries.filter(x=>(x.group==='archived')===archived)
    const tags=[...new Set(current.map(row=>row.tag).filter(Boolean))]
    search.hidden=!archived
    search.disabled=writing
    if(!archived)search.value=''
    const query=search.value.trim().toLowerCase()
    const matching=scheduled?[]:current.filter(row=>(!tag||row.tag===tag)&&
      (!query||(row.node.title+' '+row.tag).toLowerCase().includes(query))&&
      (archived||filter==='active'||filter===row.group))
    const mode=archived?'archive':'active'
    if(selecting!==mode||scheduled||inline||!current.some(eligible))resetSelection()
    const canGroup=!archived&&!scheduled&&!inline&&current.length>0
    const board=canGroup&&view==='board'&&wide
    const lanes=canGroup?orderedGroups(matching,board):[{key:'flat',items:matching}]
    const count=scheduled?routineCount:matching.length
    section.classList.toggle('archiveView',archived)
    // Count populated columns before collapse. Urgent work always spans the top row.
    if(board)outline.dataset.columns=String(Math.max(1,lanes.filter(lane=>lane.key!=='attention').length))
    else delete outline.dataset.columns
    outline.classList.toggle('taskBoard',board)
    outline.classList.toggle('taskSelecting',!!selecting)
    section.classList.toggle('selectingTasks',!!selecting)
    const title=$('.workspaceBarTitle')
    title.textContent='任务'
    $('#count').hidden=!!selecting
    $('#count').textContent=String(count)
    $('#count').title=scheduled?'定时任务':archived?'已归档任务':'当前列表任务总数'
    const resetTo=(s='active',t='')=>{
      resetSelection()
      expanded=false
      collapsed.clear()
      search.value=''
      onFilter(s,t)
    }
    bar.replaceChildren()
    controls.replaceChildren()
    bar.hidden=!!selecting||!entries.length&&!routineCount
    if(selecting)selectionBar(matching,title,archived)
    else if(entries.length||routineCount){
      if(filter!=='active'&&!archived&&!scheduled){
        const name=groups.find(([key])=>key===filter)?.[1]
        if(name)bar.append(action(name+' ×',()=>resetTo('active',tag),null,'taskFilterPill active'))
      }
      if(tag)bar.append(action('# '+tag+' ×',()=>resetTo(filter),null,'taskFilterPill tagPill active'))
      const archiveOnly=archived&&entries.length===current.length&&!routineCount
      if(archiveOnly)title.textContent='已归档'
      if(scheduled&&!entries.length)title.textContent='定时任务'
      for(const [name,key,exists] of [['定时任务','scheduled',routineCount&&entries.length],['已归档','archived',hasArchive&&!archiveOnly]]){
        if(!exists)continue
        const active=key==='archived'?archived:scheduled
        const b=action(name,()=>resetTo(active?'active':key),null,'taskFilterPill'+(active?' active':''))
        b.setAttribute('aria-pressed',String(active))
        bar.append(b)
      }
      if(!scheduled&&!inline){
        const items=[]
        if(!archived){
          const available=groups.filter(([key])=>current.some(row=>row.group===key))
          if(available.length>1||filter!=='active'){
            items.push(['全部任务',()=>resetTo(),!tag&&filter==='active'])
            for(const [key,label] of available){
              const n=current.filter(x=>x.group===key).length
              items.push([label+' · '+n,()=>resetTo(key),filter===key])
            }
          }
        }
        if(tags.length){
          items.push('标签')
          for(const t of tags)items.push(['# '+t,()=>resetTo(archived?'archived':'active',tag===t?'':t),tag===t])
        }
        if(items.length){
          const trigger=action('筛选任务',()=>showMenu(trigger,items),'filter')
          trigger.setAttribute('aria-haspopup','true')
          controls.append(trigger)
        }
        if(canGroup){
          const toggle=element('div','taskSwitch')
          for(const [id,name,glyph] of [['list','列表','taskList'],['board','看板','taskBoard']]){
            const b=action(name,()=>choose(id),glyph)
            b.setAttribute('aria-pressed',String(id==='board'?board:!board))
            if(id==='board'&&!wide){
              b.disabled=true
              b.title='扩大工作区后可使用看板'
            }
            toggle.append(b)
          }
          controls.append(toggle)
        }
        if(matching.some(eligible)){
          const select=action('多选',()=>{
            selecting=mode
            draw()
            controls.querySelector('button')?.focus({preventScroll:true})
          },'taskSelect','taskAction taskSelect')
          controls.append(select)
        }
      }
    }
    for(const lane of lanes){
      if(lane.key==='flat')continue
      const total=lane.items.length,closed=!!lane.label&&!selecting&&collapsed.has(lane.key)
      const area=lane.area=element('section','taskLane')
      area.dataset.group=lane.key
      if(lane.label){
        const header=action(lane.label,()=>{
          if(closed)collapsed.delete(lane.key)
          else collapsed.add(lane.key)
          draw()
          outline.querySelector('[data-group="'+lane.key+'"] .laneHeading')?.focus({preventScroll:true})
        },null,'laneHeading')
        if(!selecting){
          header.prepend(icon(closed?'right':'down',14))
          header.setAttribute('aria-expanded',String(!closed))
        }
        header.append(element('span','',String(total)))
        header.disabled=!!selecting
        area.append(header)
      }
      if(closed)lane.items=[]
      else if(lane.key==='done'&&total>5&&!selecting){
        if(!expanded)lane.items=lane.items.slice(0,5)
        lane.more=action(expanded?'收起':'查看全部 '+total+' 项',()=>{expanded=!expanded;draw()},null,'laneMore')
      }
    }
    return {lanes,rows:matching,selecting:!!selecting,query}
  }
  function bind(row,entry,{editTag,remove}){
    if(!selecting){
      const actions=element('div','nodeActions')
      const items=[[entry.tag?'编辑标签':'添加标签',editTag,false,'groupTag']]
      if(entry.node.meta.discussion)items.unshift(['查看方案讨论',()=>openDiscussion(entry.node.meta.discussion,entry.node.meta.uid),false,'history'])
      if(remove)items.push(['删除任务',remove,false,'trash'])
      const trigger=action('任务操作',()=>showMenu(trigger,items),'more','rowAction taskOptions')
      trigger.setAttribute('aria-haspopup','true')
      row.oncontextmenu=e=>{
        e.preventDefault()
        showMenu(trigger,items,e.clientX||e.clientY?{left:e.clientX,top:e.clientY,bottom:e.clientY}:null)
      }
      actions.append(trigger)
      row.append(actions)
      return
    }
    for(const child of row.querySelectorAll('button'))child.disabled=true
    const check=element('input','archivePick')
    check.type='checkbox'
    check.setAttribute('aria-label','选择 '+entry.node.title)
    check.disabled=!eligible(entry)||writing
    const key=keyFor(entry)
    check.checked=selected.has(key)
    check.onchange=()=>{
      if(check.checked)selected.add(key)
      else selected.delete(key)
      updateSelection()
    }
    row.prepend(check)
    row.addEventListener('click',e=>{
      e.stopImmediatePropagation()
      if(writing){e.preventDefault();return}
      if(e.target!==check)check.click()
    },true)
  }
  return {prepare,bind,reset,reveal,clearSearch:()=>{search.value=''}}
}
