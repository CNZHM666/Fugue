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
export function zoom(src,title){
  const d=document.createElement('dialog'),img=new Image()
  d.className='mediaZoom'
  img.src=src
  img.alt=title
  img.onclick=()=>img.classList.toggle('natural')
  d.append(img,control('close','关闭',()=>d.close()))
  d.onkeydown=e=>{if(e.key==='Escape')e.stopPropagation()}
  d.onclose=()=>d.remove()
  d.onclick=e=>{if(e.target===d)d.close()}
  document.body.append(d)
  d.showModal()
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
