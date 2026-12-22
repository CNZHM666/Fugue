const $=s=>document.querySelector(s)
document.documentElement.lang=new URLSearchParams(location.search).get('lang')
const en=document.documentElement.lang==='en'
document.title=en?'Add files and folders':'添加文件和文件夹'
const selected=new Set(),add=$('#add'),statusLine=$('#status'),field=$('#location')
const main=$('main')
let current,last=-1,loading=false
$('#up').title=en?'Parent folder':'上一级'
$('#go').title=en?'Go':'前往'
field.setAttribute('aria-label',en?'Folder path':'文件夹路径')
$('#cancel').textContent=en?'Cancel':'取消'
$('#cancel').onclick=()=>window.close()
function paint(){
  add.disabled=!selected.size
  add.textContent=(en?'Add':'添加')+(selected.size?' ('+selected.size+')':'')
  statusLine.textContent=selected.size?(en?'Selected ':'已选 ')+selected.size+(en?' items':' 项'):(en?'Click to select, double-click a folder to open it':'单击可多选，双击打开文件夹')
}
function row(entry,i){
  const b=document.createElement('button')
  const name=document.createElement('span')
  name.textContent=b.title=entry.name
  b.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="'+(entry.folder?'M3 5h7l2 2h9v12H3zM3 10h18':'M6 3h8l5 5v13H6zM14 3v6h5')+'"/></svg>'
  b.append(name)
  b.setAttribute('aria-pressed','false')
  function toggle(value){
    if(value)selected.add(entry.path)
    else selected.delete(entry.path)
    b.setAttribute('aria-pressed',String(value))
  }
  b.onclick=e=>{
    if(e.shiftKey&&last>=0){
      for(let j=Math.min(last,i);j<=Math.max(last,i);j++){
        selected.add(current.entries[j].path)
        main.children[j].setAttribute('aria-pressed','true')
      }
    }else toggle(!selected.has(entry.path))
    last=i
    paint()
  }
  b.ondblclick=()=>{
    if(entry.folder)openDir(entry.path)
    else{toggle(true);paint();add.click()}
  }
  b.onkeydown=e=>{
    if(e.key==='Enter'&&entry.folder){e.preventDefault();openDir(entry.path)}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault()
      main.children[i+(e.key==='ArrowDown'?1:-1)]?.focus()
    }
  }
  return b
}
async function openDir(path){
  if(loading)return
  loading=true
  const result=await window.picker.list(path)
  loading=false
  if(result.error){statusLine.textContent=result.error;return}
  current=result
  field.value=result.dir
  field.scrollLeft=field.scrollWidth
  selected.clear();last=-1
  $('#up').disabled=result.up===result.dir
  const labels=en?['Project','Home','Desktop','Documents','Downloads','Pictures']:['当前项目','主目录','桌面','文档','下载','图片']
  $('nav').replaceChildren(...result.shortcuts.map((dir,i)=>{
    const link=document.createElement('button')
    link.textContent=labels[i]
    link.title=dir
    link.onclick=()=>openDir(dir)
    return link
  }))
  main.replaceChildren(...result.entries.map(row))
  main.scrollTop=0
  if(!result.entries.length)main.textContent=en?'No supported files':'没有可添加的文件'
  paint()
}
$('#up').onclick=()=>openDir(current.up)
$('#go').onclick=()=>openDir(field.value)
field.onkeydown=e=>{if(e.key==='Enter')openDir(field.value)}
window.onkeydown=e=>{
  if(e.key==='Escape')window.close()
  if(e.altKey&&e.key==='ArrowUp')$('#up').click()
  if(e.ctrlKey&&e.key==='Enter')add.click()
}
add.onclick=async()=>{
  if(loading||!selected.size)return
  loading=true
  add.disabled=true
  const result=await window.picker.submit([...selected])
  if(result?.error){statusLine.textContent=result.error;loading=false;add.disabled=false}
}
openDir()
