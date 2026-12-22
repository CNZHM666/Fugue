import {Terminal} from '/xterm.mjs'
import {FitAddon} from '/terminal-fit.js'
import {icon} from '/ui.js'

export function shells({el,btn,project,task,report}){
  const bridge=window.fugueDesktop, pane=document.querySelector('#sideTerminalPane')
  const tabs=el('div','','shellTabs'),list=el('div','','shellList'),bodies=el('div','','shellBodies')
  const sessions=new Map(), chosen=new Map()
  const action=(title,name,fn)=>{
    const b=btn('',fn,'iconButton',title)
    b.setAttribute('aria-label',title)
    b.append(icon(name,15))
    return b
  }
  const current=()=>sessions.get(chosen.get(project()))
  const failure=e=>report(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''))
  const send=(op,id,data)=>bridge.projectShell(op,id,data).catch(failure)
  const clear=btn('清屏',()=>{current()?.term.clear();current()?.term.focus()})
  let available=null,probe=0
  const isolate=btn('任务目录',()=>{
    if(available&&available===task())return start(available)
    syncTask()
  },'','在隔离工作区新建终端')
  isolate.hidden=true
  async function syncTask(){
    const ticket=++probe,root=project(),id=task()
    if(!id||id!==available){available=null;isolate.hidden=true}
    if(!root||!id||!bridge?.projectShell)return
    const ok=await bridge.projectShell('available',null,{root,task:id}).catch(()=>false)
    if(ticket!==probe||root!==project()||id!==task())return
    available=ok?id:null
    isolate.hidden=!ok
  }
  tabs.append(list,action('新建项目终端','plus',()=>start()),isolate,clear)
  pane.append(tabs,bodies)
  const theme=()=>getComputedStyle(document.documentElement).colorScheme==='dark'||(document.documentElement.dataset.theme==='system'&&matchMedia('(prefers-color-scheme:dark)').matches)
    ?{background:'#191a1d',foreground:'#e9e7e4',cursor:'#eeeeee'}:{background:'#fffcf9',foreground:'#312e2a',cursor:'#3b3530',blue:'#2553a0',yellow:'#926019',green:'#167042',cyan:'#106478',brightWhite:'#555555',white:'#474747'}
  function fit(){
    const s=current()
    if(!s||!s.box.clientWidth||!s.box.clientHeight)return
    s.term.options.theme=theme()
    s.fit.fit()
  }
  new ResizeObserver(fit).observe(bodies)
  new MutationObserver(fit).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']})
  function draw(){
    list.replaceChildren()
    syncTask()
    clear.hidden=!current()
    for(const s of sessions.values()){
      s.box.hidden=s!==current()
      if(s.root!==project())continue
      const row=el('div','',s===current()?'chosen':'')
      row.append(btn(s.label,()=>{chosen.set(s.root,s.id);draw()}),action('关闭终端','close',()=>{
        send('close',s.id)
        sessions.delete(s.id)
        s.term.dispose()
        s.box.remove()
        if(!current())chosen.set(project(),[...sessions.values()].find(t=>t.root===project())?.id)
        draw()
      }))
      list.append(row)
    }
    list.querySelector('.chosen')?.scrollIntoView({inline:'nearest',block:'nearest'})
    requestAnimationFrame(()=>{fit();current()?.term.focus()})
  }
  let n=0
  async function start(idTask=null){
    const root=project()
    if(!root)return
    const id=crypto.randomUUID(),term=new Terminal({fontSize:13,lineHeight:1.26,fontFamily:'Consolas, monospace',theme:theme(),scrollback:5000})
    const box=el('div','','shellBody'),fit=new FitAddon()
    box.hidden=true
    term.loadAddon(fit)
    bodies.append(box)
    term.open(box)
    const session={term,box,fit,root,id,label:(idTask?'任务 ':'PowerShell ')+ ++n}
    sessions.set(id,session)
    try{
      await bridge.projectShell('open',id,{root,task:idTask})
      term.onData(data=>send('write',id,data))
      term.onResize(size=>send('resize',id,size))
      term.attachCustomKeyEventHandler(e=>{
        if(e.ctrlKey&&e.key.toLowerCase()==='v'){
          if(e.type==='keydown'){
            e.preventDefault()
            navigator.clipboard.readText().then(text=>term.paste(text)).catch(report)
          }
          return false
        }
        if(e.ctrlKey&&e.key.toLowerCase()==='c'&&term.hasSelection()){
          if(e.type==='keydown')navigator.clipboard.writeText(term.getSelection()).catch(report)
          return false
        }
        return true
      })
      chosen.set(root,id)
    }catch(e){
      sessions.delete(id);term.dispose();box.remove();failure(e)
    }
    draw()
  }
  bridge?.onShellData?.((id,chunk)=>{
    const s=sessions.get(id)
    if(!s)return
    if(chunk===null){s.term.options.disableStdin=true;s.term.writeln('\r\n进程已退出')}
    else s.term.write(chunk)
  })
  const open=()=>current()?draw():start()
  open.syncTask=syncTask
  return open
}
