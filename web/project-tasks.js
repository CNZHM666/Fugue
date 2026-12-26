import {iconButton,sideEmpty} from './ui.js'

const groups=[
  ['attention','需要处理','clock'],
  ['running','进行中','play'],
  ['waiting','待办','clock'],
  ['done','已完成','taskDone']
]
export function projectTasks({$,el,btn,icon,open,manage,source,label,readable}){
  const pane=$('#sideTaskPane'),toggle=$('#taskListToggle')
  const list=el('div','','taskPaneRows')
  const expand=iconButton('expand','完整任务管理',()=>manage())
  expand.classList.add('taskManage')
  pane.append(expand,list)
  let project,allRows=[],rows=[],folded={},showAll=false,selected
  const key=()=> 'fugue.taskGroups:'+project
  const time=new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',hour12:false})
  function stamp(value){
    const date=new Date(value)
    if(!value||!Number.isFinite(date.getTime()))return ''
    return date.toDateString()===new Date().toDateString()?time.format(date):[date.getMonth()+1,date.getDate()].join('/')
  }
  const signal=el('span','','taskSignal')
  toggle.append(icon('taskBox',18),signal)
  function load(root,entries){
    if(project!==root){
      project=root
      folded={}
      try{Object.assign(folded,JSON.parse(localStorage.getItem(key())))}catch{}
      showAll=false
      pane.scrollTop=0
    }
    allRows=entries
    rows=entries.filter(e=>e.group!=='archived').map(e=>({...e,group:e.group==='review'?'attention':e.group}))
    const urgent=rows.filter(e=>e.group==='attention').length
    const live=rows.filter(e=>e.group==='running').length
    signal.hidden=!urgent
    signal.classList.toggle('urgent',!!urgent)
    signal.textContent=''
    toggle.title=['项目任务',urgent&&urgent+' 项需处理',live&&live+' 项进行中'].filter(Boolean).join(' · ')
    draw()
  }
  function draw(){
    const fragment=document.createDocumentFragment()
    const lanes=groups.filter(([id])=>rows.some(e=>e.group===id))
    for(const [id,name,mark] of lanes){
      const items=rows.filter(e=>e.group===id)
      const single=lanes.length===1
      const compact=single&&items.length<=5
      const collapsed=!compact&&(folded[id]??(id==='done'&&!single))
      if(!compact){
        const head=btn('',()=>{
          folded[id]=!collapsed
          localStorage.setItem(key(),JSON.stringify(folded))
          draw()
          list.querySelector('[data-lane="'+id+'"]')?.focus({preventScroll:true})
        },'taskLane')
        head.dataset.lane=id
        head.setAttribute('aria-expanded',String(!collapsed))
        head.append(el('span',name),el('small',items.length),icon(collapsed?'right':'down',14))
        fragment.append(head)
      }
      if(collapsed)continue
      if(id==='done')items.sort((a,b)=>(b.run?.updated||0)-(a.run?.updated||0))
      const limited=id==='done'&&items.length>5
      for(const {node,run,status} of limited&&!showAll?items.slice(0,5):items){
        const title=readable(node.title)
        const row=btn('',()=>open(node,run),'taskPaneRow')
        const hint=run?.pauseAfter?'即将暂停':run?.quotaWait?'等待额度':id==='running'&&run?.steps>1?
          Math.min(run.index+1,run.steps)+'/'+run.steps:id==='attention'?(label(run||{status})||'需处理'):id==='done'?stamp(run?.updated):compact?name:''
        row.dataset.group=id
        if(run){row.dataset.run=run.id;row.toggleAttribute('data-active',selected===run.id)}
        row.title=title+(hint?' · '+hint:'')
        row.append(icon(mark,15),el('span',title),el('small',hint))
        if(node.meta.discussion){
          const line=el('div','','taskSourceLine')
          line.append(row,iconButton('history','查看方案讨论',()=>source(node)))
          fragment.append(line)
        }else fragment.append(row)
      }
      if(limited)fragment.append(btn(showAll?'收起':'查看另外 '+(items.length-5)+' 项',()=>{
        showAll=!showAll
        draw()
        list.querySelector('.moreFinished')?.focus({preventScroll:true})
      },'moreFinished'))
    }
    if(!rows.length)fragment.append(sideEmpty('taskBox','暂无任务'))
    list.replaceChildren(fragment)
  }
  function select(id){
    selected=id
    for(const row of list.querySelectorAll('[data-run]'))row.toggleAttribute('data-active',row.dataset.run===id)
    for(const link of document.querySelectorAll('#discussion .conversationTask')){
      if(!link.dataset.run&&!link.dataset.uid)continue
      const entry=allRows.find(e=>link.dataset.run?e.run?.id===link.dataset.run:e.node?.meta?.uid===link.dataset.uid)
      const run=entry?.run
      const badge=link.querySelector('small')
      if(!run){
        badge.removeAttribute('data-running')
        if(link.dataset.run&&!badge.textContent)badge.textContent='暂不可用'
        continue
      }
      if(!link.dataset.run){
        link.title='查看任务'
        link.onclick=()=>open(null,run)
      }
      if(run.loop)badge.title=[run.loop.summary,run.loop.issue,run.loop.next].filter(Boolean).join(' · ')
      badge.toggleAttribute('data-running',entry.group!=='archived'&&!run.pauseAfter&&run.status==='running')
      badge.textContent=entry.group==='archived'?'已归档':run.pauseAfter?'即将暂停':(run.loop?.summary||label(run)||'')+
        (run.status==='running'&&run.steps>1?' · '+Math.min(run.index+1,run.steps)+'/'+run.steps:'')
    }
  }
  return {load,select}
}
