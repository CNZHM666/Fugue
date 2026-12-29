import {webAddress} from './workbench-data.js'
import {icon,iconButton,sideEmpty,previewBounds,previewBlocked,actionMenu} from './ui.js'

const labels={inbox:'待办与 PR',chat:'聊天',pages:'页面',files:'文件',git:'Git',terminal:'终端',preview:'页面',review:'审查',new:'新标签页',url:'网页'}
const icons={inbox:'clock',chat:'chat',pages:'globe',files:'project',git:'branch',terminal:'terminal',preview:'globe',review:'eye',new:'document',url:'globe'}

export function sideTabs({el,btn,api,openGeneral,project,task,isTask,inboxCount,show,read,onEmpty,report,exitDockFull,closePreview,data,addWebsite,listArtifacts}){
  const aside=document.querySelector('#auxAside')
  const bar=aside.querySelector('#sideTabBar'),pane=aside.querySelector('#sideNewPane')
  const native=window.fugueDesktop?.preview
  let tabs=[],savedProject,hub=false
  let current,drag,canReview=false,revision=0
  const add=iconButton('plus','新建标签页',()=>show('new'))
  add.id='newSideTab'
  bar.after(add)
  bar.onwheel=e=>{
    if(e.deltaY&&bar.scrollWidth>bar.clientWidth){bar.scrollLeft+=e.deltaY;e.preventDefault()}
  }
  bar.onkeydown=e=>{
    const at=tabs.indexOf(current)
    const i=({ArrowLeft:at-1,ArrowRight:at+1,Home:0,End:tabs.length-1})[e.key]
    if(i===undefined||!tabs.length)return
    e.preventDefault()
    activate(tabs[(i+tabs.length)%tabs.length])
    requestAnimationFrame(()=>bar.querySelector('[aria-selected=true]')?.focus())
  }
  const menu=el('div','','previewActions')
  menu.popover='auto'
  aside.append(menu)
  function draw(){
    bar.replaceChildren()
    for(const t of tabs){
      const node=el('div','','dockTab')
      node.classList.toggle('current',t===current)
      node.draggable=true
      node.ondragstart=e=>{drag=t;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',t.title)}
      node.ondragend=()=>{drag=null}
      node.ondragover=e=>{if(drag&&!!drag.pin===!!t.pin)e.preventDefault()}
      node.ondrop=e=>{
        if(!drag||!!drag.pin!==!!t.pin)return
        e.preventDefault()
        const index=tabs.indexOf(t)
        tabs.splice(tabs.indexOf(drag),1)
        tabs.splice(index,0,drag)
        drag=null
        draw()
      }
      node.onauxclick=e=>{if(e.button===1&&!t.pin)close(t)}
      node.oncontextmenu=e=>{
        e.preventDefault()
        const pin=btn(t.pin?'取消固定':'固定标签页',()=>{
          menu.hidePopover()
          t.pin=!t.pin
          tabs.sort((a,b)=>Number(!!b.pin)-Number(!!a.pin))
          draw()
        })
        menu.replaceChildren(pin,btn('关闭标签页',()=>{menu.hidePopover();close(t)}))
        menu.showPopover()
        menu.style.left=Math.min(innerWidth-menu.offsetWidth-6,e.clientX)+'px'
        menu.style.top=Math.min(innerHeight-menu.offsetHeight-6,e.clientY)+'px'
      }
      const b=btn('',()=>activate(t),'sideTab',t.path||t.url||t.title)
      b.dataset.sideTab=t.type
      b.setAttribute('role','tab')
      b.setAttribute('aria-selected',String(t===current))
      b.tabIndex=t===current?0:-1
      if(t.pin||t.type!=='new')b.append(icon(t.pin?'pin':t.path?'document':icons[t.type],15))
      b.append(el('span',t.title))
      node.append(b)
      if(!t.pin)node.append(iconButton('close','关闭 '+t.title,()=>close(t)))
      bar.append(node)
      if(t===current)requestAnimationFrame(()=>{
        if(!node.isConnected)return
        const r=node.getBoundingClientRect(),view=bar.getBoundingClientRect()
        if(r.left<view.left)bar.scrollLeft+=r.left-view.left
        if(r.right>view.right)bar.scrollLeft+=r.right-view.right
      })
    }
  }
  function activate(t){
    if(!t)return show('new')
    if(t.path)return read(t.path,t.task)
    show(t.type,true,t.entry,t)
  }
  function track(type,entry,existing){
    const path=type==='files'?entry?.path:null
    const url=type==='url'?entry:null
    const global=!!existing?.global
    const key=existing?.key||(type==='new'?crypto.randomUUID():path?entry.key:type+':'+(global?'project:':'')+(entry||''))
    let next=tabs.find(t=>t.key===key)
    if(!next){
      const opener=type==='url'&&current?.type==='preview'?current.key:null
      next={key,type,global,opener,title:path?path.split('/').pop():url?new URL(url).host:entry?entry.split('/').pop():labels[type],
        path,task:path?entry.id:task(),entry,url}
      if((current?.type==='new'&&type!=='new'||current?.type==='pages'&&['url','preview'].includes(type))&&!current.pin)tabs.splice(tabs.indexOf(current),1,next)
      else tabs.push(next)
    }else if(current?.type==='new'&&next!==current&&!current.pin&&type!=='new')tabs.splice(tabs.indexOf(current),1)
    if(path)next.dispose=entry.dispose
    if(type==='preview')next.dispose=()=>closePreview(entry,global).catch(report)
    if(path||url||type==='preview'&&entry){
      data.save('recent',{type:path?'file':type,value:path||url||entry,task:global||url?undefined:next.task})
    }
    if(current!==next)current?.hide?.()
    current=next
    draw()
    if(type==='new'||type==='pages')start(next)
    if(type==='url')openWebsite(next).catch(report)
  }
  function close(t=current){
    if(!t)return
    const index=tabs.indexOf(t)
    if(index<0)return
    tabs.splice(index,1)
    t.hide?.()
    t.dispose?.()
    if(current===t){
      current=null
      if(!tabs.length)onEmpty()
      else activate(tabs.find(x=>x.key===t.opener)||tabs[index]||tabs.at(-1))
    }
    draw()
  }
  function file(path){
    if(/\.html?$/i.test(path))show('preview',false,path)
    else return read(path,task())
  }
  let localFiles=[]
  function recentHeading(clear){
    const head=el('div','','recentHead')
    const remove=iconButton('trash','清空最近打开记录',clear)
    head.append(el('small','最近打开'),remove)
    return head
  }
  async function localPreview(file,t,host){
    const panel=el('div','','localPreview')
    const back=iconButton('left','返回工具',()=>{t.file=null;t.title=labels.new;draw();start(t)})
    const head=el('div','','localPreviewHead')
    head.append(back,el('strong',file.name))
    panel.append(head)
    host.replaceChildren(panel)
    if(file.size>16*1024*1024)return panel.append(sideEmpty('document','文件过大，无法预览'))
    if(/^image\/(png|jpeg|gif|webp|bmp)$/.test(file.type)){
      const img=el('img')
      img.alt=file.name
      const reader=new FileReader()
      reader.onload=()=>{img.src=reader.result}
      reader.onerror=()=>report(reader.error)
      reader.readAsDataURL(file)
      panel.append(img)
    }else{
      const text=await file.slice(0,512*1024).text()
      if(text.includes('\0')||file.type==='application/pdf')panel.append(sideEmpty('document','暂不支持预览此格式'))
      else{
        if(file.size>512*1024)panel.append(el('small','仅显示前 512 KB'))
        panel.append(el('pre',text))
      }
    }
  }
  function start(t){
    const version=++revision,pages=t.type==='pages'
    const host=document.querySelector(pages?'#sidePagesPane':'#sideNewPane')
    if(hub&&t.file)return localPreview(t.file,t,host).catch(report)
    const box=el('div','','dockStart'),search=el('div','','dockSearch')
    const input=el('input')
    input.type='search'
    input.placeholder=hub?'搜索最近文件或输入 URL':pages?'输入网址或搜索项目页面':'搜索文件或输入 URL'
    input.setAttribute('aria-label',input.placeholder)
    input.value=t.query||''
    search.append(icon('searchLog',17),input)
    const links=el('div','','dockActions')
    const openLocal=file=>{
      if(!active())return
      localFiles=[file,...localFiles.filter(f=>f!==file)].slice(0,6)
      t.file=file
      t.title=file.name
      t.query=''
      t.render=null
      draw()
      start(t)
    }
    if(hub){
      links.classList.add('hubActions')
      const picker=el('input')
      picker.type='file'
      picker.hidden=true
      picker.onchange=()=>{if(picker.files[0])openLocal(picker.files[0])}
      const count=typeof inboxCount==='function'?Number(inboxCount()||0):0
      for(const [type,label,action,badge] of [
        ['inbox','待办与 PR',()=>show('inbox',true),count?String(count):''],
        ['terminal','终端',()=>show('terminal'),''],
        ['files','本地文件',()=>picker.click(),''],
      ]){
        if(type==='terminal'&&!window.fugueDesktop?.projectShell)continue
        const b=btn('',action,'',label)
        b.dataset.openTab=type
        const top=el('span','','dockActionHead')
        top.append(icon(icons[type]||type,18))
        if(badge)top.append(el('em',badge,'dockActionBadge'))
        b.append(top,el('span',label))
        links.append(b)
      }
      box.append(picker)
    }else if(!pages){
      const inTask=typeof isTask==='function'?!!isTask():!!task()
      const order=inTask
        ?(canReview?['review','files','chat','terminal','preview','git']:['files','chat','terminal','preview','git'])
        :['files','git','terminal','preview','chat']
      for(const type of order){
        if(type==='terminal'&&!window.fugueDesktop?.projectShell)continue
        const b=btn('',()=>show(type==='preview'?'pages':type,true),'',labels[type])
        b.dataset.openTab=type
        b.append(icon(icons[type],18),el('span',labels[type]))
        links.append(b)
      }
    }
    const results=el('div','','dockResults')
    box.append(search,links,results)
    host.replaceChildren(box)
    let files=[],info,artifacts=[],artifactsLoaded=false,chosen=-1
    const active=()=>version===revision&&current===t
    function render(){
      if(!active())return
      results.replaceChildren()
      chosen=-1
      const q=input.value.trim()
      t.query=q
      links.hidden=pages||!!q
      function item(label,kind,fn,hint){
        const b=btn('',fn,'dockResult',label)
        b.append(icon(kind,16),el('span',label))
        if(hint)b.append(el('small',hint))
        results.append(b)
      }
      if(hub){
        const matches=localFiles.filter(f=>f.name.toLowerCase().includes(q.toLowerCase()))
        const url=webAddress(q,!matches.length)
        if(url)item(url,'globe',()=>window.fugueDesktop?.openLink?window.fugueDesktop.openLink(url):window.open(url,'_blank','noopener,noreferrer'),'浏览器')
        if(!q&&matches.length)results.append(recentHeading(()=>{localFiles=[];render()}))
        for(const f of matches)item(f.name,'document',()=>openLocal(f),'文件')
        if(q&&!results.children.length)results.append(sideEmpty('searchLog','没有匹配结果'))
        return
      }
      if(!q){
        if(pages){
          results.append(el('small','当前项目'))
          if(info?.scripts?.length||info?.session)item(info.session?'返回应用':'启动项目服务','play',()=>show('preview',false),'本地应用')
          for(const path of info?.htmlEntries||[])item(path,'globe',()=>file(path),'本地预览')
          if(info&&!info.htmlEntries.length&&!info.scripts.length&&!info.session)results.append(sideEmpty('globe','暂无项目页面'))
          return
        }
        const head=el('div','','dockArtifactsHead')
        head.append(el('span','产物'),el('em',String(artifacts.length),'dockArtifactsCount'))
        results.append(head)
        if(artifacts.length){
          for(const a of artifacts.slice(0,12)){
            item(a.label,a.glyph||'document',()=>a.open(),a.hint||'')
          }
        }else if(artifactsLoaded){
          results.append(el('p','暂无产物','dockArtifactsEmpty'))
        }
        return
      }
      const found=files.filter(p=>p.toLowerCase().includes(q.toLowerCase())).slice(0,30)
      const url=webAddress(q,!found.length)
      if(url)item(url,'globe',()=>show('url',true,url),'打开网站')
      for(const path of found)item(path,'document',()=>file(path),/\.html?$/i.test(path)?'本地预览':'文件')
      if(!results.children.length)results.append(sideEmpty('searchLog','没有匹配结果'))
    }
    t.render=render
    input.oninput=render
    input.onkeydown=e=>{
      if(e.isComposing)return
      const items=[...results.querySelectorAll('.dockResult')]
      if(!items.length)return
      if(e.key==='Enter'){e.preventDefault();items[Math.max(chosen,0)].click()}
      if(['ArrowUp','ArrowDown'].includes(e.key)){
        e.preventDefault()
        items[chosen]?.classList.remove('chosen')
        chosen=chosen<0?(e.key==='ArrowUp'?items.length-1:0):(chosen+(e.key==='ArrowUp'?-1:1)+items.length)%items.length
        items[chosen].classList.add('chosen')
        items[chosen].scrollIntoView({block:'nearest'})
      }
    }
    render()
    input.focus()
    if(hub)return
    data.ready().then(render)
    api(pages?'preview-info':'references',{root:project(),id:task()}).then(res=>{
      if(!active())return
      if(pages)info=res
      files=pages?res.htmlEntries:res.files
      render()
    }).catch(report)
    if(!pages&&typeof listArtifacts==='function'){
      listArtifacts().then(list=>{
        if(!active())return
        artifacts=Array.isArray(list)?list:[]
        artifactsLoaded=true
        render()
      }).catch(()=>{if(active()){artifactsLoaded=true;render()}})
    }
  }
  data.onUpdate(kind=>{if(kind==='output'||!kind)current?.render?.()})
  async function openWebsite(t){
    if(!native){
      document.querySelector('#sideWebPane').replaceChildren(btn('在浏览器中打开网页',()=>window.open(t.url,'_blank','noopener,noreferrer')))
      return
    }
    const host=document.querySelector('#sideWebPane')
    if(!t.id){
      t.id='web-'+crypto.randomUUID()
      const send=(action,data={})=>native(t.id,{action,...data})
      t.dispose=()=>send('closeWeb').catch(()=>{})
      t.hide=()=>{t.observer?.disconnect();clearInterval(t.timer);send('hide').catch(()=>{})}
      const chrome=el('div','','browserChromeBar')
      const input=el('input','','browserAddrInput')
      input.value=t.url
      input.setAttribute('aria-label','网页地址')
      input.onkeydown=e=>{
        if(e.key!=='Enter'||e.isComposing)return
        const url=webAddress(input.value)
        if(!url)return report('请输入有效的 HTTP 或 HTTPS 网址')
        input.value=url
        send('navigate',{path:url}).catch(report)
      }
      const source=actionMenu('网页来源',[
        ['globe','添加链接到消息',async()=>addWebsite((await send('status')).url)],
        ['capture','分享当前截图和网址',async()=>{
          const scope=task(),root=project(),url=(await send('status')).url
          const result=await send('screenshot')
          if(scope!==task()||root!==project()||current!==t||(await send('status')).url!==url)throw Error('页面已切换，请重新分享')
          return addWebsite(url,result.screenshot)
        }],
        ['pin','固定网址到项目',async()=>{
          const url=(await send('status')).url
          if(current===t&&webAddress(url))await data.save('source',{type:'url',value:url})
        }]
      ],report,'plus')
      chrome.append(btn('←',()=>send('back'),'browserIconBtn','后退'),btn('→',()=>send('forward'),'browserIconBtn','前进'),
        btn('↻',()=>send('reload'),'browserIconBtn','刷新'),input,source,btn('↗',()=>send('external'),'browserIconBtn','在浏览器中打开'))
      const area=el('div','','dockSurface')
      t.nodes=[chrome,area]
      t.position=()=>{
        if(t!==current)return
        const r=previewBounds(area)
        const visible=!aside.hidden&&!host.hidden&&r.width>0&&r.height>0&&!previewBlocked(r)
        send(visible?'bounds':'hide',{x:r.x,y:r.y,width:r.width,height:r.height}).catch(report)
      }
      t.poll=()=>send('status').then(info=>{
        if(t!==current||!info.url||!webAddress(info.url))return
        if(document.activeElement!==input)input.value=info.url
        if(t.url!==info.url){
          t.url=t.entry=info.url
          t.title=new URL(t.url).host
          t.key='url:'+t.url
          draw()
          data.save('recent',{type:'url',value:t.url})
        }
        chrome.children[0].disabled=!info.back
        chrome.children[1].disabled=!info.forward
      }).catch(()=>{})
      t.observer=new ResizeObserver(t.position)
      await send('openWeb',{url:t.url})
    }
    if(t!==current||aside.hidden)return
    host.replaceChildren(...t.nodes)
    t.observer.observe(t.nodes[1])
    clearInterval(t.timer)
    t.timer=setInterval(t.poll,1000)
    t.position()
  }
  document.addEventListener('workbench-layer',()=>current?.position?.())
  document.addEventListener('toggle',()=>current?.position?.(),true)
  new ResizeObserver(()=>current?.position?.()).observe(document.getElementById('toast'))
  const watch=new MutationObserver(()=>current?.position?.())
  for(const n of [aside,document.querySelector('#usagePage'),document.querySelector('#preferences')])watch.observe(n,{attributes:true,attributeFilter:['hidden','class']})
  function shortcut(key){
    if(key==='escape'&&!aside.hidden&&!document.querySelector('dialog[open],:popover-open,select:open'))exitDockFull()
    if(key==='t')show('new')
    else if(key==='w'&&!aside.hidden)close()
  }
  window.fugueDesktop?.onPreviewShortcut?.(shortcut)
  return {track,close,shortcut,
    setHub(open){
      if(hub===open)return
      revision++
      current?.hide?.()
      if(open){
        savedProject={tabs,current}
        tabs=[]
        current=null
      }else{
        tabs=savedProject.tabs
        current=savedProject.current
        savedProject=null
      }
      hub=open
      drag=null
      draw()
    },
    hide:()=>current?.hide?.(),async resume(){
      // Only a live tab may be resumed. Recent items are explicit launchers.
      return activate(current||tabs.at(-1))
    },
    review(enabled,count){
      const changed=canReview!==enabled
      canReview=enabled
      const t=tabs.find(x=>x.type==='review')
      if(t&&!enabled){tabs.splice(tabs.indexOf(t),1);if(t===current)current=null;draw()}
      if(t&&enabled&&t.count!==count){t.title='审查 ('+count+')';t.count=count;draw()}
      if(changed&&current?.type==='new')start(current)
    },
    refreshLauncher(){
      if(current?.type==='new')start(current)
    },
    changeTask(){
      revision++
      for(const t of tabs.filter(t=>['review','preview'].includes(t.type))){
        tabs.splice(tabs.indexOf(t),1)
        if(t===current)current=null
      }
      canReview=false
      if(['new','pages'].includes(current?.type))start(current)
      draw()
    },
    reset(){
      revision++
      for(const t of [...tabs,...(savedProject?.tabs||[])]){t.hide?.();if(t.url)t.dispose?.()}
      if(savedProject)savedProject={tabs:[],current:null}
      drag=null
      canReview=false
      tabs.length=0
      current=null
      draw()
    }
  }
}
