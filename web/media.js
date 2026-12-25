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
  function png(){
    const canvas=document.createElement('canvas')
    canvas.width=img.naturalWidth
    canvas.height=img.naturalHeight
    canvas.getContext('2d').drawImage(img,0,0)
    return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error())))
  }
  bar.append(caption)
  if(pictures.length>1)bar.append(control('left','上一张',()=>show(index-1)),control('right','下一张',()=>show(index+1)))
  bar.append(control('copy','复制图片',async()=>{
    if(!ready)return
    try{
      await navigator.clipboard.write([new ClipboardItem({'image/png':png()})])
      hint.textContent='已复制'
    }catch{hint.textContent='无法复制图片'}
  }),control('download','保存图片',async()=>{
    if(!ready)return
    try{
      const a=document.createElement('a')
      a.download=(img.alt.replace(/[^\p{L}\p{N} _-]/gu,'').trim().slice(0,80)||'Fugue')+'.png'
      a.href=URL.createObjectURL(await png())
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),30000)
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
    const save=control('download','导出 PNG',()=>{
      const c=document.createElement('canvas')
      const scale=Math.min(3,6000/Math.max(img.naturalWidth,img.naturalHeight))
      c.width=img.naturalWidth*scale;c.height=img.naturalHeight*scale
      c.getContext('2d').drawImage(img,0,0,c.width,c.height)
      const a=document.createElement('a')
      a.download='diagram.png';a.href=c.toDataURL();a.click()
    })
    bar.append(toggle,control('expand','放大',img.onclick),save)
    pre.classList.add('diagram')
    code.hidden=true
    pre.append(img)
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
