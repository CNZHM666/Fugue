import {icon,iconButton,sideEmpty} from './ui.js'
import {enableResize} from './flow.js'
import {summarySources} from './summary-sources.js'

const isPage=path=>/\.html?$/i.test(path)
const deliverable=path=>/\.(?:html?|md|pdf|docx?|xlsx?|pptx?|csv|png|webp|jpe?g|gif|svg|mp[34]|webm|wav|zip)$/i.test(path)

export function summaryPanel(options){
  const {el,btn,api,report,project,sourceContext,openFile,openPage,openRun,runs,data}=options
  const panel=document.querySelector('#summaryPanel')
  const host=document.querySelector('#sideSummaryHost')
  const body=document.querySelector('#sideSummaryPane')
  const hubToggle=document.querySelector('#hubTasksToggle')
  hubToggle?.append(icon('taskBox',18))
  const aside=document.querySelector('#auxAside')
  const outputs=el('section','','summaryOutputs')
  // Always default cleanly to the active task's summary (fallback to project when no task is selected).
  const taskId=()=>sourceContext()?.id||null
  const projectView=()=>!taskId()
  const sources=summarySources({...options,projectView})
  body?.append(outputs,sources.related,sources.section)
  if(panel)enableResize(panel,true)
  let key,stamp,revision=0,expanded=false,projectFiles=[],artifacts=[],available
  function close(){
    options.control.unmountTasks()
    hubToggle?.setAttribute('aria-expanded','false')
    if(panel)panel.hidden=true
    document.dispatchEvent(new Event('workbench-layer'))
  }
  const exit=iconButton('close','关闭跨项目任务',close)
  panel?.querySelector('.briefTitle')?.append(exit)
  document.addEventListener('keydown',e=>{
    if(!panel||panel.hidden||e.key!=='Escape'||e.isComposing||e.defaultPrevented||document.querySelector('dialog[open],:popover-open,select:open,#preferences:not([hidden]),#usagePage:not([hidden])'))return
    close()
    hubToggle?.focus()
    e.preventDefault()
    e.stopImmediatePropagation()
  },true)
  function showHub(){
    if(!panel)return
    if(!panel.hidden&&panel.dataset.sideTab==='hubTasks')return close()
    options.control.unmountTasks()
    panel.dataset.sideTab='hubTasks'
    panel.hidden=false
    const title=panel.querySelector('.briefTitle strong')
    if(title)title.hidden=true
    hubToggle?.setAttribute('aria-expanded','true')
    options.control.mountTasks(panel,exit)
    panel.setAttribute('aria-label','跨项目任务')
    panel.querySelector('.flowHandle')?.setAttribute('aria-label','调整跨项目任务面板宽度')
    document.dispatchEvent(new Event('workbench-layer'))
  }
  if(hubToggle)hubToggle.onclick=()=>showHub()
  function summaryVisible(){
    return !!(host&&!host.hidden&&aside&&!aside.hidden)
  }
  function draw(){
    const ctx=sourceContext(),r=ctx?.run,task=taskId(),global=projectView()
    const title=el('div','','summaryHead')
    title.append(el('span','输出内容'))
    outputs.replaceChildren(title)
    const rows=[]
    function row(name,glyph,hint,open,pinned){
      const line=el('div','','briefRow')
      const link=btn('',()=>{if(open)return open()},'summaryOption outputLink',name)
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
    if(!summaryVisible())return
    const ctx=sourceContext(),root=project(),next=JSON.stringify([root,ctx?.id])
    if(key!==next){
      key=next
      expanded=false
      if(host)host.scrollTop=0
      force=true
    }
    const task=taskId(),r=ctx?.run
    const state=JSON.stringify([key,r?.status,r?.files,r?.artifacts,r?.buildBlocked,r?.restored,runs().slice(0,8).map(x=>[x.id,x.updated,x.status])])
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
    if(!summaryVisible())return
    if(!kind||kind==='output')draw()
    if(!kind||kind==='source')sources.sync(true)
  })
  return {sync,close,addWebsite:sources.addWebsite,reset(){
    close();revision++;key=stamp=null;sources.reset();outputs.replaceChildren()
  }}
}
