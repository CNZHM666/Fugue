import {icon,iconButton,sideEmpty} from './ui.js'
import {enableResize} from './flow.js'
import {summarySources} from './summary-sources.js'

const isPage=path=>/\.html?$/i.test(path)
const deliverable=path=>/\.(?:html?|md|pdf|docx?|xlsx?|pptx?|csv|png|webp|jpe?g|gif|svg|mp[34]|webm|wav|zip)$/i.test(path)

export function summaryPanel(options){
  const {el,btn,api,report,project,sourceContext,openFile,openPage,openRun,runs,data}=options
  const panel=document.querySelector('#summaryPanel'),body=panel.querySelector('#sideSummaryPane')
  const toggle=document.querySelector('#summaryToggle'),scope=panel.querySelector('select')
  const tasks=document.querySelector('#sideTaskPane'),taskToggle=document.querySelector('#taskListToggle')
  const hubToggle=document.querySelector('#hubTasksToggle')
  hubToggle.append(icon('taskBox',18))
  const title=panel.querySelector('.briefTitle strong')
  const manage=tasks.querySelector('.taskManage')
  manage.hidden=true
  scope.after(manage)
  const aside=document.querySelector('#auxAside'),header=toggle.parentElement
  const outputs=el('section','','summaryOutputs')
  const projectView=()=>scope.value==='project'
  const sources=summarySources({...options,projectView})
  body.append(outputs,sources.related,sources.section)
  toggle.append(icon('summary',18))
  enableResize(panel,true)
  let key,stamp,revision=0,expanded=false,projectFiles=[],artifacts=[],available
  const taskId=()=>projectView()?null:sourceContext()?.id
  function close(){
    options.control.unmountTasks()
    hubToggle.setAttribute('aria-expanded','false')
    panel.hidden=true
    taskToggle.setAttribute('aria-expanded','false')
    toggle.setAttribute('aria-expanded','false')
    compact.setAttribute('aria-expanded','false')
    document.dispatchEvent(new Event('workbench-layer'))
  }
  const exit=iconButton('close','关闭摘要',close)
  panel.querySelector('.briefTitle').append(exit)
  const compact=iconButton('summary','摘要',()=>toggle.click())
  compact.id='compactSummary'
  aside.querySelector('.drawerHeadActions').prepend(compact)
  function position(){
    if(panel.hidden)return
    const floating=!aside.hidden
    panel.classList.toggle('floating',floating)
    compact.setAttribute('aria-expanded',String(!body.hidden))
    if(floating){
      const r=aside.getBoundingClientRect()
      const space=r.left>302?r.left:innerWidth
      panel.style.setProperty('--brief-right',Math.max(8,innerWidth-space+10)+'px')
      panel.style.setProperty('--brief-max',Math.max(200,space-20)+'px')
    }
    document.dispatchEvent(new Event('workbench-layer'))
  }
  new MutationObserver(position).observe(aside,{attributes:true,attributeFilter:['hidden','class']})
  const resize=new ResizeObserver(position)
  for(const n of [header,aside,panel])resize.observe(n)
  window.addEventListener('resize',position)
  document.addEventListener('pointerdown',e=>{
    if(panel.hidden||!panel.classList.contains('floating')||panel.contains(e.target)
       ||e.target.closest('#hubTasksToggle,#summaryToggle,#taskListToggle,#compactSummary,#toolsToggle,dialog,:popover-open'))return
    close()
  },true)
  document.addEventListener('keydown',e=>{
    if(panel.hidden||e.key!=='Escape'||e.isComposing||e.defaultPrevented||document.querySelector('dialog[open],:popover-open,select:open,#preferences:not([hidden]),#usagePage:not([hidden])'))return
    close()
    const trigger=panel.dataset.sideTab==='hubTasks'?hubToggle:!tasks.hidden?taskToggle:compact.offsetWidth?compact:toggle
    trigger.focus()
    e.preventDefault()
    e.stopImmediatePropagation()
  },true)
  function show(showTasks,hub=false){
    const mode=hub?'hubTasks':showTasks?'tasks':'summary'
    if(!panel.hidden&&mode===panel.dataset.sideTab)return close()
    options.control.unmountTasks()
    panel.dataset.sideTab=mode
    panel.hidden=false
    title.hidden=hub
    scope.hidden=body.hidden=showTasks||hub
    manage.hidden=tasks.hidden=!showTasks
    hubToggle.setAttribute('aria-expanded',String(hub))
    if(hub)options.control.mountTasks(panel,exit)
    const name=hub?'跨项目任务':showTasks?'任务':'摘要'
    title.textContent=name
    panel.setAttribute('aria-label',name)
    exit.title='关闭'+name
    exit.setAttribute('aria-label',exit.title)
    panel.querySelector('.flowHandle').setAttribute('aria-label','调整'+name+'面板宽度')
    toggle.setAttribute('aria-expanded',String(!body.hidden))
    taskToggle.setAttribute('aria-expanded',String(showTasks))
    position()
    if(!body.hidden)sync(true)
  }
  toggle.onclick=()=>show(false)
  taskToggle.onclick=()=>show(true)
  hubToggle.onclick=()=>show(false,true)
  scope.onchange=()=>{expanded=false;body.scrollTop=0;sync(true)}
  function draw(){
    const ctx=sourceContext(),r=ctx?.run,task=taskId(),global=projectView()
    const title=el('div','','summaryHead')
    title.append(el('span','输出内容'))
    outputs.replaceChildren(title)
    const rows=[]
    function row(name,glyph,hint,open,pinned){
      const line=el('div','','briefRow')
      const link=btn('',()=>{if(open){close();return open()}},'summaryOption outputLink',name)
      const parts=name.split('/')
      const title=el('span',parts.pop())
      if(parts.length)title.append(el('small',' · '+parts.join('/'),'briefPath'))
      link.append(icon(glyph,16),title,el('small',hint))
      link.disabled=!open
      line.append(link)
      if(pinned)line.append(iconButton('pin','取消固定 '+name,()=>data.save('output',pinned,true)))
      rows.push(line)
    }
    const valid=!r?.buildBlocked&&!r?.restored&&['completed','merged','review_ready'].includes(r?.status)
    for(const a of global?artifacts:r?.artifacts||[]){
      const name=a.outputName||a.name
      const expired=global?a.state==='expired':!valid
      const saved=a.state==='saved'
      const hint=expired?'已失效':saved?'已保存':a.state==='conflict'?'同名冲突':'待保存'
      row(name,'launch',hint,expired?null:async()=>{
        if(saved&&window.fugueDesktop?.revealOutput)return window.fugueDesktop.revealOutput(project(),name)
        if(global&&ctx?.id!==a.id)await openRun(a.id)
        const target=[...document.querySelectorAll('.artifactRow')].find(n=>n.textContent.includes(a.name))
        target?.scrollIntoView({block:'center'})
        target?.querySelector('button')?.focus()
      })
    }
    // Preserve outputs pinned by older versions until their owner removes them.
    const pins=data.get('output').filter(x=>(x.task||null)===(task||null))
    const changed=global?projectFiles:r?.restored?[]:(r?.files||[]).filter(deliverable)
    const paths=new Set([...pins.map(x=>x.value),...changed.toSorted((a,b)=>Number(isPage(b))-Number(isPage(a)))])
    for(const path of paths){
      const pinned=pins.find(x=>x.value===path),page=isPage(path)
      if(!pinned&&available&&!available.has(path))continue
      const missing=available&&!available.has(path)
      const hint=missing?'已失效':!global&&r?.status==='review_ready'?'待应用':!global&&['completed','merged'].includes(r?.status)?'已应用':page?'预览':''
      row(path,page?'globe':'document',hint,missing?null:()=>page?openPage(path,global):openFile(path,task),pinned)
    }
    outputs.append(...rows.slice(0,expanded?rows.length:5))
    if(!rows.length)outputs.append(sideEmpty('document','暂无输出内容'))
    if(rows.length>5)outputs.append(btn(expanded?'收起':'查看全部 '+rows.length+' 项',()=>{expanded=!expanded;draw()},'summaryMore'))
  }
  function sync(force=false){
    if(panel.hidden||body.hidden)return
    const ctx=sourceContext(),root=project(),next=JSON.stringify([root,ctx?.id])
    if(key!==next){
      key=next
      scope.value=ctx?.id?'task':'project'
      scope.disabled=!ctx?.id
      expanded=false
      body.scrollTop=0
      force=true
    }
    const task=taskId(),r=ctx?.run
    const state=JSON.stringify([key,scope.value,r?.status,r?.files,r?.artifacts,r?.buildBlocked,r?.restored,runs().slice(0,8).map(x=>[x.id,x.updated,x.status])])
    sources.sync(force)
    if(!force&&stamp===state)return
    stamp=state
    const ticket=++revision
    available=undefined
    projectFiles=artifacts=[]
    draw()
    data.ready()
    api('references',{root,id:task}).then(result=>{
      if(ticket!==revision)return
      available=new Set(result.files)
      if(!task){
        const delivered=runs().filter(x=>['completed','merged'].includes(x.status)&&!x.restored)
        projectFiles=[...new Set([...result.files.filter(isPage),...delivered.flatMap(x=>x.files||[]).filter(deliverable)])]
      }
      draw()
    }).catch(report)
    if(!task)api('project-outputs',{root}).then(list=>{
      if(ticket===revision){artifacts=list;draw()}
    }).catch(report)
  }
  data.onUpdate(kind=>{
    if(panel.hidden||body.hidden)return
    if(!kind||kind==='output')draw()
    if(!kind||kind==='source')sources.sync(true)
  })
  return {sync,close,addWebsite:sources.addWebsite,reset(){
    close();revision++;key=stamp=null;sources.reset();outputs.replaceChildren()
  }}
}
