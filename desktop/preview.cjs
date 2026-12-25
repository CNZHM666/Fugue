const {WebContentsView,BrowserWindow,shell}=require('electron')

// Runs in Chromium's isolated world. Never interpolate model-supplied code.
function pageAction({action,selector,text,pickId,position}){
  function locate(node){
    const parts=[]
    for(let el=node;el&&el!==document.documentElement;el=el.parentElement){
      if(el.id&&document.querySelectorAll('#'+CSS.escape(el.id)).length===1){
        parts.unshift('#'+CSS.escape(el.id))
        break
      }
      const index=Array.prototype.indexOf.call(el.parentElement.children,el)+1
      parts.unshift(el.localName+':nth-child('+index+')')
    }
    return parts.join(' > ')
  }
  function describe(el){
    const rect=el.getBoundingClientRect()
    return {selector:locate(el),tag:el.localName,role:el.getAttribute('role')||'',
      label:(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.innerText||'').trim().slice(0,90),
      checked:el.checked,disabled:el.disabled,width:Math.round(rect.width),height:Math.round(rect.height)}
  }
  function target(el){
    const {x,y}=el.getBoundingClientRect(),style=getComputedStyle(el)
    const css=Object.fromEntries(['color','backgroundColor','fontSize','fontWeight','padding','margin','borderRadius','display','gap'].map(k=>[k,style[k]]))
    return {...describe(el),class:el.getAttribute('class')?.slice(0,120),css,path:location.pathname,x,y,
      viewport:{width:innerWidth,height:innerHeight},scroll:{x:scrollX,y:scrollY}}
  }
  if(action==='locate'){
    if(position&&Number.isFinite(position.x)&&Number.isFinite(position.y))scrollTo({left:position.x,top:position.y,behavior:'instant'})
    const el=document.querySelector(selector)
    return el&&el.getClientRects().length?target(el):null
  }
  if(action==='read'){
    const text=(document.body?.innerText||'').trim()
    const controls=Array.from(document.querySelectorAll('button,a[href],input:not([type=hidden]),textarea,select,[role=button]'))
      .filter(el=>el.getClientRects().length).slice(0,64).map(describe)
    return {title:document.title.slice(0,100),path:location.pathname,width:innerWidth,height:innerHeight,
      text:text.slice(0,3200),controls,blank:!text&&!controls.length&&!document.querySelector('canvas,svg,img,video'),
      overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),
      brokenImages:Array.from(document.images).filter(i=>i.complete&&!i.naturalWidth).length}
  }
  if(action==='cancelPick'){
    if(!pickId||globalThis.fuguePicker?.id===pickId)globalThis.fuguePicker?.cancel()
    return
  }
  if(action==='pick')return new Promise(resolve=>{
    globalThis.fuguePicker?.cancel()
    globalThis.fuguePicker={id:pickId,cancel:()=>finish(null)}
    const overlay=document.createElement('div')
    overlay.style.cssText='position:fixed;z-index:2147483647;pointer-events:none;outline:2px solid #ed7129;background:#ed712921;border-radius:4px'
    document.documentElement.appendChild(overlay)
    function move(e){
      const {x,y,width,height}=e.target.getBoundingClientRect()
      Object.assign(overlay.style,{left:x+'px',top:y+'px',width:width+'px',height:height+'px'})
    }
    function finish(value){
      delete globalThis.fuguePicker
      overlay.remove()
      clearTimeout(timer)
      window.removeEventListener('pointermove',move,true)
      window.removeEventListener('click',select,true)
      window.removeEventListener('keydown',cancel,true)
      window.removeEventListener('pagehide',leave,true)
      resolve(value)
    }
    function leave(){finish(null)}
    function cancel(e){if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();finish(null)}}
    function select(e){
      e.preventDefault()
      e.stopImmediatePropagation()
      finish(target(e.target))
    }
    const timer=setTimeout(()=>finish(null),30000)
    window.addEventListener('pointermove',move,true)
    window.addEventListener('click',select,true)
    window.addEventListener('keydown',cancel,true)
    window.addEventListener('pagehide',leave,true)
  })
  if(typeof selector!=='string'||!selector||selector.length>500)throw Error('请提供页面控件的 CSS 选择器。')
  const targets=document.querySelectorAll(selector)
  const el=targets[0]
  if(targets.length!==1||!el.getClientRects().length||el.disabled||el.matches('input[type=password],input[type=file],input[type=hidden]'))
    throw Error('请选择唯一、可见且可用的普通控件。')
  el.scrollIntoView({block:'nearest'})
  if(action==='press'){
    el.focus()
    if(document.activeElement!==el)throw Error('控件无法聚焦')
  }else if(action==='click')el.click()
  else if(action==='type'){
    if(!el.matches('textarea,input:not([type]),input:is([type=text],[type=search],[type=email],[type=url],[type=number])')||
      el.readOnly||typeof text!=='string'||text.length>2000)throw Error('此控件不允许输入。')
    el.focus()
    el.value=text
    el.dispatchEvent(new Event('input',{bubbles:true}))
    el.dispatchEvent(new Event('change',{bubbles:true}))
  }
  return {ok:true}
}

module.exports=function previewController(getWindow){
  const sessions=new Map()
  function remove(id){
    const p=sessions.get(id)
    sessions.delete(id)
    if(p?.view&&!p.view.webContents.isDestroyed()){
      const win=getWindow()
      if(win&&!win.isDestroyed())win.contentView.removeChildView(p.view)
      p.view.webContents.close()
    }
  }
  function cancelPick(p){
    if(!p?.pickId||p.view?.webContents.isDestroyed())return
    const pickId=p.pickId
    p.pickId=null
    const code='('+pageAction.toString()+')('+JSON.stringify({action:'cancelPick',pickId})+')'
    return p.view.webContents.executeJavaScriptInIsolatedWorld(1001,[{code}]).catch(()=>{})
  }
  function hide(p){cancelPick(p);p?.view?.setVisible(false)}
  function valid(p,url){
    try{
      const u=new URL(url,p.url)
      if(p.fileBytes)return u.protocol==='file:'&&u.href.split('#')[0]===p.url
      if(p.web)return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&u.origin!==new URL(getWindow().webContents.getURL()).origin
      return u.origin===p.origin&&!u.username&&!u.password&&u.protocol==='http:'
    }catch{return false}
  }
  function attach(p){
    const webPreferences={
      sandbox:true,contextIsolation:true,nodeIntegration:false,partition:'preview-'+p.id,
      webSecurity:true,disableDialogs:true,backgroundThrottling:!p.audit
    }
    const view=p.view=p.audit
      ?new BrowserWindow({show:false,skipTaskbar:true,icon:require('./brand.cjs').brand().window,useContentSize:true,width:p.width,height:p.width===390?844:800,webPreferences})
      :new WebContentsView({webPreferences})
    const wc=view.webContents, session=wc.session
    if(p.fileBytes){
      session.protocol.handle('file',req=>{
        if(req.url!==p.url||req.method!=='GET')return new Response(null,{status:403})
        return new Response(p.fileBytes,{headers:{
          'Content-Type':'text/html',
          'Cache-Control':'no-store',
          'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
        }})
      })
    }
    const error=msg=>{p.errors=[...new Set([...p.errors,String(msg).slice(0,280)])].slice(-16)}
    session.setPermissionRequestHandler((_wc,_perm,allow)=>allow(false))
    session.setPermissionCheckHandler(()=>false)
    if(!session.listenerCount('will-download'))session.on('will-download',event=>event.preventDefault())
    if(!p.audit)wc.on('before-input-event',(event,input)=>{
      const key=input.key.toLowerCase()
      if(input.type==='keyDown'&&key==='escape'&&p.pickId){
        event.preventDefault()
        cancelPick(p)
        return
      }
      if(input.type==='keyDown'&&key==='escape'&&!input.isAutoRepeat&&p.view.getVisible()){
        getWindow().webContents.send('fugue:preview-key',key)
        return
      }
      if(input.type!=='keyDown'||!p.view.getVisible()||!['w','t'].includes(key)||!(input.control||input.meta)||input.alt||input.shift)return
      event.preventDefault()
      getWindow().webContents.send('fugue:preview-key',key)
    })
    wc.setWindowOpenHandler(()=>({action:'deny'}))
    session.webRequest.onBeforeRequest((details,respond)=>{
      const url=new URL(details.url)
      const local=valid(p,url.href)||!p.web&&!p.audit&&url.protocol==='ws:'&&url.host===new URL(p.url).host
      const resource=details.resourceType!=='mainFrame'&&(['data:','blob:'].includes(url.protocol)||!p.audit&&!p.web&&url.protocol==='https:')
      respond({cancel:!local&&!resource})
    })
    session.webRequest.onCompleted(d=>{if(d.statusCode>=400)error(d.statusCode+' '+new URL(d.url).pathname)})
    session.webRequest.onErrorOccurred(d=>{if(d.error!=='net::ERR_ABORTED')error(d.error+' '+new URL(d.url).pathname)})
    wc.on('will-navigate',(e,url)=>{if(!valid(p,url))e.preventDefault()})
    wc.on('console-message',e=>{if(e.level==='error')error(e.message)})
    wc.on('did-start-navigation',(_e,_url,inPlace,main)=>{if(main&&!inPlace)p.errors=[]})
    wc.on('did-fail-load',(_e,code,description,_url,main)=>{if(main&&code!==-3)error(description)})
    if(p.audit){wc.setAudioMuted(true);return}
    view.setVisible(false)
    getWindow().contentView.addChildView(view)
    wc.loadURL(p.url).catch(err=>error(err.message))
  }
  async function act(id,args={},agent=false){
    const {action}=args
    if(agent&&!['read','click','type','navigate','reload','screenshot'].includes(action))throw Error('不支持此操作。')
    if(action==='openWeb'&&!agent){
      if(!/^web-[a-f0-9-]{36}$/.test(id)||sessions.has(id)||typeof args.url!=='string'||args.url.length>2048)throw Error('无效网页')
      const target={web:true,id,url:args.url,origin:new URL(args.url).origin,errors:[]}
      if(!valid(target,args.url))throw Error('仅支持普通 HTTP 或 HTTPS 网页。')
      sessions.set(id,target)
      return
    }
    const p=sessions.get(id)
    if(action==='closeWeb'&&p?.web&&!agent)return remove(id)
    if(action==='hide'){hide(p);return}
    if(action==='cancelPick'&&!agent)return cancelPick(p)
    if(!p)throw Error('页面已关闭，请重新打开应用。')
    if(action==='bounds'){
      const win=getWindow()
      if(!win||win.isDestroyed())return
      if(!p.view)attach(p)
      for(const other of sessions.values())if(other!==p)hide(other)
      const [width,height]=win.getContentSize()
      const z=win.webContents.getZoomFactor()
      const [x,y,w,h]=['x','y','width','height'].map(k=>Math.round(args[k]*z))
      if(![x,y,w,h].every(Number.isFinite)||x<0||y<0||w<1||h<1||x>=width||y>=height)return hide(p)
      p.view.setBounds({x,y,width:Math.min(w,width-x),height:Math.min(h,height-y)})
      p.view.setVisible(true)
      return
    }
    const wc=p.view?.webContents
    if(!wc||wc.isDestroyed()||agent&&!p.view.getVisible())throw Error('请先打开此任务的应用预览。')
    const history=wc.navigationHistory
    if(action==='status')return {url:wc.getURL(),back:history.canGoBack(),forward:history.canGoForward(),errors:p.errors,loading:wc.isLoading()}
    if(action==='navigate'){
      if(typeof args.path!=='string'||args.path.length>2048||!valid(p,args.path))throw Error('只能访问当前任务的服务地址。')
      await wc.loadURL(new URL(args.path,p.url).href)
      return {ok:true}
    }
    if(action==='reload'){wc.reload();return {ok:true}}
    if(action==='back'){if(history.canGoBack())history.goBack();return}
    if(action==='forward'){if(history.canGoForward())history.goForward();return}
    if(!valid(p,wc.getURL()))throw Error('页面尚未就绪。')
    if(action==='external')return shell.openExternal(wc.getURL())
    if(action==='screenshot'){
      const image=await wc.capturePage()
      return {screenshot:(image.getSize().width>1400?image.resize({width:1400}):image).toJPEG(80).toString('base64')}
    }
    if(action==='locate'&&(p.web||agent||typeof args.selector!=='string'||args.selector.length>2048))throw Error('无法重新定位。')
    if(!['locate','pick','read','click','type'].includes(action))throw Error('未知页面操作。')
    const code='('+pageAction.toString()+')('+JSON.stringify(args)+')'
    if(action==='pick'){
      if(p.web||agent||!args.pickId||typeof args.pickId!=='string')throw Error('无效的选取请求')
      p.pickId=args.pickId
      try{return await wc.executeJavaScriptInIsolatedWorld(1001,[{code}])}
      finally{if(p.pickId===args.pickId)p.pickId=null}
    }
    const result=await wc.executeJavaScriptInIsolatedWorld(1001,[{code}])
    if(action==='read')return {...result,errors:p.errors}
    return result
  }
  async function audit(msg){
    async function inspectWidth(width){
      const p={audit:true,width,fileBytes:msg.fileBytes,url:msg.url,origin:new URL(msg.url).origin,id:msg.request+width,errors:[]}
      attach(p)
      const wc=p.view.webContents,protocol=wc.session.protocol
      let timer
      try{
        wc.setZoomFactor(1)
        const inspect=async()=>{
          await wc.loadURL(p.url)
          await new Promise(resolve=>setTimeout(resolve,300))
          if(!valid(p,wc.getURL()))throw Error('页面跳转到其他地址')
          // Windows may round an odd DIP width at fractional display scaling.
          // Set the page viewport independently of the native window frame.
          if(await wc.executeJavaScriptInIsolatedWorld(1001,[{code:'innerWidth'}])!==width){
            const size={width,height:width<=480?844:800}
            wc.debugger.attach()
            await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{...size,deviceScaleFactor:1,mobile:false})
            await new Promise(resolve=>setTimeout(resolve,120))
          }
          const perform=async args=>{
            if(!valid(p,wc.getURL()))throw Error('页面已跳转')
            return wc.executeJavaScriptInIsolatedWorld(1001,[{code:'('+pageAction.toString()+')('+JSON.stringify(args)+')'}])
          }
          const snapshots=[]
          for(const [i,step] of (msg.steps||[]).entries()){
            try{
              if(step.action==='reload')await wc.loadURL(p.url)
              else if(step.action==='read'){
                const state=await perform(step)
                snapshots.push({step:i+1,text:state.text.slice(0,600),checked:state.controls.filter(c=>c.checked).map(c=>c.selector).slice(0,12),overflow:state.overflow})
              }else if(step.action==='press'){
                const code=step.text
                const vk={Enter:13,Escape:27,Tab:9,Space:32,ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40}[code]
                if(!Number.isInteger(vk))throw Error('不支持此按键')
                await perform(step)
                if(!wc.debugger.isAttached())wc.debugger.attach()
                const key={code,key:code==='Space'?' ':code,windowsVirtualKeyCode:vk}
                const text=code==='Enter'?'\r':code==='Space'?' ':''
                await wc.debugger.sendCommand('Input.dispatchKeyEvent',{...key,type:text?'keyDown':'rawKeyDown',text})
                await wc.debugger.sendCommand('Input.dispatchKeyEvent',{...key,type:'keyUp'})
              }else await perform(step)
              if(step.action!=='read')await new Promise(resolve=>setTimeout(resolve,65))
            }catch(e){throw Error(width+'px 第 '+(i+1)+' 步：'+e.message)}
          }
          const data=await perform({action:'read'})
          if(msg.steps)data.observed={snapshots,text:data.text,controls:data.controls.slice(0,24),overflow:data.overflow}

          const image=await wc.capturePage()
          if(!image.isEmpty())data.png=image.toPNG().toString('base64')
          return data
        }
        const data=await Promise.race([inspect(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('页面检查超时')),msg.steps?.length>32?10000:7500)})])
        if(data.width!==width)throw Error('请求视口 '+width+'px，实际 '+data.width+'px')
        const failed=[data.blank&&'页面为空',data.overflow>4&&'横向溢出 '+data.overflow+'px'].filter(Boolean)
        const png=data.png
        if(data.brokenImages)failed.push('图片未加载')
        if(p.errors.length)failed.push('页面资源或运行异常')
        return {width,ok:!failed.length,failed,png,...(data.observed?{observed:data.observed}:{})}
      }finally{
        clearTimeout(timer)
        if(!p.view.isDestroyed())p.view.destroy()
        if(p.fileBytes)protocol.unhandle('file')
      }
    }
    // Every width has a fresh partition. Drain each batch before the next audit.
    const widths=msg.widths||[1280,390],results=[]
    for(let i=0;i<widths.length;i+=3){
      const batch=await Promise.allSettled(widths.slice(i,i+3).map(inspectWidth))
      for(const item of batch){
        if(item.status==='rejected')throw item.reason
        results.push(item.value)
      }
    }
    return {browser:'内置浏览器',mode:msg.fileBytes?'file':'http',results,ok:results.every(r=>r.ok)}
  }
  return {
    act,
    reset(){for(const id of sessions.keys())remove(id)},
    async message(msg,worker){
      if(msg.type==='preview-ready')sessions.set(msg.id,{...msg,origin:new URL(msg.url).origin,errors:[]})
      if(msg.type==='preview-closed')remove(msg.id)
      if(msg.type==='preview-action'||msg.type==='preview-audit'){
        const response={type:'preview-result',request:msg.request}
        try{response.result=msg.type==='preview-audit'?await audit(msg):await act(msg.id,msg.args,true)}
        catch(e){response.error=e.message}
        worker.postMessage(response)
      }
    }
  }
}
