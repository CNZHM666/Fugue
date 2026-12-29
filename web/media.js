import {icon} from '/ui.js'
function control(name,label,action){
  const b=document.createElement('button')
  b.type='button'
  b.title=label
  b.setAttribute('aria-label',label)
  b.append(icon(name,16))
  b.onclick=action
  return b
}
function loadImageElement(src){
  return new Promise((resolve,reject)=>{
    const img=new Image()
    img.onload=()=>resolve(img)
    img.onerror=()=>reject(Error('无法加载图片'))
    img.src=src
  })
}
async function resolveImageElement(source){
  if(source instanceof HTMLImageElement){
    if(source.complete&&source.naturalWidth>0)return source
    if(source.src)return loadImageElement(source.src)
    throw Error('图片尚未加载完成')
  }
  const url=typeof source==='function'?await source():source
  if(!url)throw Error('图片不可用')
  return loadImageElement(url)
}
async function rasterizePng(img){
  const w=img.naturalWidth||img.width
  const h=img.naturalHeight||img.height
  if(!w||!h)throw Error('图片尺寸无效')
  const isSvg=/^data:image\/svg\+xml/i.test(img.src||'')||/\.svg(?:[?#]|$)/i.test(img.src||'')
  const scale=isSvg?Math.min(3,Math.max(1,2400/Math.max(w,h))):1
  const canvas=document.createElement('canvas')
  canvas.width=Math.max(1,Math.round(w*scale))
  canvas.height=Math.max(1,Math.round(h*scale))
  const ctx=canvas.getContext('2d')
  ctx.drawImage(img,0,0,canvas.width,canvas.height)
  const blob=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('导出图片失败')),'image/png'))
  const dataUrl=canvas.toDataURL('image/png')
  return {blob,dataUrl}
}
export async function copyImageSource(source){
  const img=await resolveImageElement(source)
  const {blob,dataUrl}=await rasterizePng(img)
  if(window.fugueDesktop?.copyImage){
    await window.fugueDesktop.copyImage(dataUrl)
    return true
  }
  if(!navigator.clipboard?.write||typeof ClipboardItem==='undefined')throw Error('当前浏览器不支持复制图片')
  await navigator.clipboard.write([new ClipboardItem({'image/png':blob})])
  return true
}
export async function saveImageSource(source,title='Fugue'){
  const img=await resolveImageElement(source)
  const {blob,dataUrl}=await rasterizePng(img)
  const base=String(title||'Fugue').replace(/[^\p{L}\p{N} _.-]/gu,'').replace(/\.(?:png|jpe?g|webp|gif|svg)$/i,'').trim().slice(0,80)||'Fugue'
  const filename=base+'.png'
  if(window.fugueDesktop?.saveImage){
    return await window.fugueDesktop.saveImage(dataUrl,filename)
  }
  const a=document.createElement('a')
  a.download=filename
  a.href=URL.createObjectURL(blob)
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
  return true
}
let imageMenuInstalled=false
export function installImageContextMenu({report}={}){
  if(imageMenuInstalled||typeof document==='undefined')return
  imageMenuInstalled=true
  const menu=document.createElement('div')
  menu.className='imageContextMenu'
  menu.setAttribute('popover','manual')
  menu.setAttribute('role','menu')
  menu.setAttribute('aria-label','图片操作')
  document.body.append(menu)
  const close=()=>{
    if(menu.matches(':popover-open'))menu.hidePopover()
  }
  document.addEventListener('pointerdown',e=>{
    if(menu.matches(':popover-open')&&!menu.contains(e.target))close()
  },true)
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&menu.matches(':popover-open')){e.preventDefault();close()}
  },true)
  window.addEventListener('blur',close)
  window.addEventListener('resize',close)
  document.addEventListener('scroll',close,true)

  function extractTarget(node){
    if(!(node instanceof Element))return null
    const img=node.closest('img')
    if(img){
      if(img.classList.contains('fileIcon')||img.classList.contains('fileLinkIcon')||img.classList.contains('agentIcon'))return null
      if(img.closest('.brandMark,.providerButton,.agentSummary,.actor,.composerModel,.modelPickBtn,.workTab'))return null
      const allowed=img.closest('.flowBody,#discussion,#controlResponse,#panel,#draftTaskStage,#sideChatPane,.mediaZoom,.docPage,.localPreview,.fileStrip,.deliveryChecks')
      if(!allowed)return null
      const rect=img.getBoundingClientRect()
      if(Math.max(rect.width,rect.height)<24&&(img.naturalWidth||0)<=24&&(img.naturalHeight||0)<=24)return null
      return {
        kind:'img',
        el:img,
        title:img.alt||img.title||'图片',
        inZoom:!!img.closest('.mediaZoom'),
        load:()=>img,
        openZoom:()=>{
          const group=img.closest('.sentImages,.fileStrip')
          if(group){
            const imgs=[...group.querySelectorAll('img')].filter(x=>x.src)
            const idx=Math.max(0,imgs.indexOf(img))
            zoom(img.src,img.alt||'图片',imgs.map(x=>({title:x.alt||'图片',load:()=>x.src})),idx)
          }else{
            zoom(img.src,img.alt||'图片')
          }
        },
      }
    }
    const refBtn=node.closest('[data-image-ref]')
    if(refBtn?.picture){
      return {
        kind:'ref',
        el:refBtn,
        title:refBtn.picture.title||refBtn.textContent?.trim()||'图片',
        inZoom:false,
        load:()=>refBtn.picture.load(),
        openZoom:()=>refBtn.click(),
      }
    }
    return null
  }

  document.addEventListener('contextmenu',e=>{
    const target=extractTarget(e.target)
    if(!target)return
    e.preventDefault()
    e.stopPropagation()
    const en=document.documentElement.lang==='en'
    const mkItem=(glyph,label,fn)=>{
      const b=document.createElement('button')
      b.type='button'
      b.className='imageCtxItem'
      b.setAttribute('role','menuitem')
      b.append(icon(glyph,14),document.createTextNode(label))
      b.onclick=async()=>{
        close()
        try{await fn()}catch(err){report?.(err)}
      }
      return b
    }
    const items=[
      mkItem('copy',en?'Copy image':'复制图片',async()=>{
        await copyImageSource(target.load)
        report?.(en?'Image copied':'已复制图片')
      }),
      mkItem('download',en?'Save image':'保存图片',async()=>{
        const saved=await saveImageSource(target.load,target.title)
        if(saved)report?.(en?'Image saved':'已保存图片')
      }),
    ]
    if(!target.inZoom){
      const sep=document.createElement('div')
      sep.className='imageCtxSep'
      items.push(sep,mkItem('expand',en?'View full size':'查看大图',()=>{target.openZoom()}))
    }
    menu.replaceChildren(...items)
    // Re-show so popover always sits on top of open <dialog> elements (e.g. .mediaZoom).
    if(menu.matches(':popover-open'))menu.hidePopover()
    menu.showPopover()
    const w=menu.offsetWidth||156
    const h=menu.offsetHeight||96
    const left=Math.max(8,Math.min(innerWidth-w-8,e.clientX))
    const top=Math.max(8,Math.min(innerHeight-h-8,e.clientY))
    menu.style.left=left+'px'
    menu.style.top=top+'px'
  },true)
}
export function zoom(src,title,pictures=[{title,load:()=>src}],start=0){
  const d=document.createElement('dialog'),img=new Image()
  const bar=document.createElement('div'),stage=document.createElement('div')
  const caption=document.createElement('span'),hint=document.createElement('span')
  d.className='mediaZoom'
  d.setAttribute('aria-label','图片预览')
  bar.className='imageTools'
  stage.className='imageStage'
  hint.setAttribute('role','status')
  let index=start,revision=0,scale=1,ready=false
  function resize(value){
    if(!ready)return
    scale=Math.min(6,Math.max(1,value))
    const ratio=Math.min(1,stage.clientWidth/img.naturalWidth,stage.clientHeight/img.naturalHeight)
    img.style.width=Math.floor(img.naturalWidth*ratio*scale)+'px'
    img.style.cursor=scale===1?'zoom-in':'zoom-out'
  }
  function fit(){
    if(!ready)return
    const padding=d.offsetWidth-stage.clientWidth
    const maxW=Math.min(960,innerWidth*(innerWidth<700 ? .94 : .76))-padding
    const maxH=Math.min(660,innerHeight*.62,innerHeight*.9-bar.offsetHeight-16)
    const ratio=Math.max(0,Math.min(1,maxW/img.naturalWidth,maxH/img.naturalHeight))
    d.style.width=Math.max(pictures.length>1?340:296,Math.ceil(img.naturalWidth*ratio)+padding)+'px'
    d.style.setProperty('--image-height',Math.max(60,Math.ceil(img.naturalHeight*ratio))+'px')
    if(pictures.length>1){
      const count=(index+1)+' / '+pictures.length
      caption.textContent=count+'  ·  '+caption.title
      if(caption.scrollWidth>caption.clientWidth)caption.textContent=count
    }
    resize(scale)
  }
  async function show(next){
    const request=++revision
    index=(next+pictures.length)%pictures.length
    const item=pictures[index]
    ready=false
    img.hidden=true
    img.alt=item.title
    caption.title=item.title
    caption.textContent=pictures.length>1?(index+1)+' / '+pictures.length:item.title
    hint.textContent='加载中…'
    try{
      const url=await item.load()
      if(request!==revision)return
      img.src=url
      await img.decode()
      if(request!==revision)return
      ready=true
      hint.textContent=''
      img.hidden=false
      scale=1
      fit()
      stage.scrollTo(0,0)
    }catch{if(request===revision)hint.textContent='图片不可用'}
  }
  img.onclick=()=>resize(scale===1?2:1)
  stage.onwheel=e=>{
    if(!ready||e.shiftKey)return
    e.preventDefault()
    const rect=img.getBoundingClientRect(),old=scale
    resize(scale*Math.exp(-e.deltaY*.002))
    stage.scrollBy((e.clientX-rect.left)*(scale/old-1),(e.clientY-rect.top)*(scale/old-1))
  }
  let drag
  img.draggable=false
  img.onpointerdown=e=>{
    if(scale===1)return
    drag=[e.clientX,e.clientY,stage.scrollLeft,stage.scrollTop]
    img.setPointerCapture(e.pointerId)
  }
  img.onpointermove=e=>{
    if(drag)stage.scrollTo(drag[2]+drag[0]-e.clientX,drag[3]+drag[1]-e.clientY)
  }
  img.onlostpointercapture=()=>{drag=null}
  img.onpointerup=e=>{
    if(drag&&Math.hypot(e.clientX-drag[0],e.clientY-drag[1])>4)
      img.addEventListener('click',ev=>ev.stopImmediatePropagation(),{capture:true,once:true})
  }
  bar.append(caption)
  if(pictures.length>1)bar.append(control('left','上一张',()=>show(index-1)),control('right','下一张',()=>show(index+1)))
  bar.append(control('copy','复制图片',async()=>{
    if(!ready)return
    try{
      await copyImageSource(img)
      hint.textContent='已复制'
    }catch{hint.textContent='无法复制图片'}
  }),control('download','保存图片',async()=>{
    if(!ready)return
    try{
      const saved=await saveImageSource(img,img.alt||'Fugue')
      if(saved)hint.textContent='已保存'
    }catch{hint.textContent='无法保存图片'}
  }),control('close','关闭',()=>d.close()))
  stage.append(img)
  d.append(bar,stage,hint)
  d.onkeydown=e=>{
    if(e.key==='Escape')e.stopPropagation()
    if(['ArrowLeft','ArrowRight'].includes(e.key)&&pictures.length>1){
      e.preventDefault()
      e.stopPropagation()
      show(index+(e.key==='ArrowLeft'?-1:1))
    }
  }
  window.addEventListener('resize',fit)
  d.onclose=()=>{revision++;window.removeEventListener('resize',fit);d.remove()}
  d.onclick=e=>{if(e.target===d||e.target===stage)d.close()}
  document.body.append(d)
  d.showModal()

  show(start)
}
function render(source){
  return new Promise((resolve,reject)=>{
    const frame=document.createElement('iframe')
    frame.setAttribute('sandbox','allow-scripts')
    frame.style.cssText='position:fixed;left:-10000px;top:0;width:1000px;border:0'
    const origin=location.origin
    frame.srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src '+origin+'; style-src \'unsafe-inline\'; img-src data:"><script src="'+origin+'/vendor/mermaid.min.js"></script><script src="'+origin+'/mermaid-frame.js"></script>'
    const timer=setTimeout(()=>finish(null),15000)
    function finish(svg){
      clearTimeout(timer)
      removeEventListener('message',receive)
      frame.remove()
      if(typeof svg!=='string'||!svg.startsWith('<svg'))return reject(Error('无法绘制图表'))
      resolve('data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg))
    }
    function receive(e){if(e.source===frame.contentWindow)finish(e.data)}
    addEventListener('message',receive)
    frame.onload=()=>frame.contentWindow?.postMessage({source,dark:getComputedStyle(document.documentElement).colorScheme==='dark'||document.documentElement.dataset.theme==='dark'},'*')
    document.body.append(frame)
  })
}
let queue=Promise.resolve()
export function diagram(pre,source,bar,report){
  queue=queue.then(async()=>{
    if(!pre.isConnected)return
    const src=await render(source)
    const img=new Image()
    img.alt='Mermaid 图表'
    img.src=src
    await img.decode()
    const code=pre.querySelector('code')
    img.onclick=()=>zoom(src,img.alt)
    const toggle=control('terminal','显示源码',()=>{
      img.hidden=!img.hidden
      code.hidden=!img.hidden
      toggle.title=img.hidden?'显示图表':'显示源码'
      toggle.setAttribute('aria-label',toggle.title)
    })
    const more=document.createElement('button')
    more.type='button'
    more.className='diagramMore'
    more.textContent='···'
    more.title='更多图表操作'
    more.setAttribute('aria-label','更多图表操作')
    const menu=document.createElement('div')
    menu.className='diagramMenu'
    menu.setAttribute('popover','auto')
    const item=(label,action)=>{
      const button=document.createElement('button')
      button.type='button';button.textContent=label
      button.onclick=async()=>{menu.hidePopover();try{await action()}catch(error){report(error)}}
      menu.append(button)
    }
    item('复制图像',async()=>{await copyImageSource(img);report('图表已复制')})
    item('下载 PNG',async()=>{await saveImageSource(img,'diagram');report('图表已保存')})
    more.onclick=()=>{
      if(menu.matches(':popover-open'))return menu.hidePopover()
      menu.showPopover()
      const rect=more.getBoundingClientRect()
      menu.style.left=Math.max(8,Math.min(innerWidth-150,rect.right-140))+'px'
      menu.style.top=Math.min(innerHeight-90,rect.bottom+4)+'px'
    }
    bar.append(toggle,control('expand','放大',img.onclick),more)
    pre.classList.add('diagram')
    code.hidden=true
    pre.append(img,menu)
  }).catch(()=>{bar.firstChild.textContent='Mermaid · 源码'})
}
export async function pdf(host,base64){
  if(host.busy)return
  host.busy=true
  host.replaceChildren()
  const lib=await import('/vendor/pdf.min.mjs')
  lib.GlobalWorkerOptions.workerSrc='/vendor/pdf.worker.min.mjs'
  const doc=await lib.getDocument({data:Uint8Array.fromBase64(base64),isEvalSupported:false,useWorkerFetch:false,isOffscreenCanvasSupported:false}).promise
  let n=1,rendering=false
  const label=document.createElement('span'),canvas=document.createElement('canvas'),tools=document.createElement('div')
  const prev=control('left','上一页',()=>draw(n-1)),next=control('right','下一页',()=>draw(n+1))
  tools.append(prev,label,next)
  host.append(tools,canvas)
  async function draw(page){
    if(rendering||page<1||page>doc.numPages)return
    rendering=true
    try{
      const p=await doc.getPage(page)
      const view=p.getViewport({scale:1})
      const viewport=p.getViewport({scale:Math.min(2.5,3000/Math.max(view.width,view.height))})
      canvas.width=viewport.width;canvas.height=viewport.height
      await p.render({canvas,viewport}).promise
      n=page
      label.textContent=n+' / '+doc.numPages
      prev.disabled=n===1;next.disabled=n===doc.numPages
    }finally{rendering=false}
  }
  await draw(1)
  const observer=new MutationObserver(()=>{
    if(!host.isConnected){
      observer.disconnect()
      host.busy=false
      doc.destroy()
    }
  })
  observer.observe(document.body,{childList:true,subtree:true})
}
