import {copyButton,iconButton} from '/ui.js'

const structure=/[┌┐└┘├┤┬┴┼╭╮╰╯╔╗╚╝]|[─━═]{2}|\+[-=]{3,}\+|(?:--+>|==+>)/
export function isTextBlock(language,source){
  return /^(?:txt|text|plaintext|plain|ascii|asciiart|ansi|diagram|tree)$/i.test(language) ||
    !language && structure.test(source)
}

function isHierarchy(source){
  const lines=source.split(/\r?\n/).filter(line=>line.trim())
  return lines.length>1&&lines.length<=80&&
    /(?:├──|└──|├─|└─|\|--|\|__|`--|\+--)/.test(source)&&
    !/(?:───|═══|\+[-=]{5,}\+|<[-=]+>|[-=]+>)/.test(source)
}

// A CJK fallback font often has a different advance from two monospace cells.
// Reserve exactly two cells per wide character without changing copied text.
function alignGrid(node,source){
  if(!structure.test(source)||source.length>100000)return
  node.classList.add('drawing')
  const parts=document.createDocumentFragment()
  let pos=0
  for(const {0:word,index} of source.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]+/gu)){
    const span=document.createElement('span')
    span.textContent=word
    span.style.width=2*[...word].length+'ch'
    parts.append(source.slice(pos,index),span)
    pos=index+word.length
  }
  if(pos)node.replaceChildren(parts,source.slice(pos))
}

// Scale the entire grid as a unit. Reflowing individual lines breaks connectors.
// Clip the original layout bounds so the conversation owns vertical scrolling.
function size(canvas,width,height,scale){
  canvas.style.width=Math.ceil(width*scale)+'px'
  canvas.style.height=Math.ceil(height*scale)+'px'
  canvas.firstElementChild.style.transform='scale('+scale+')'
}

const inlineSizes=new ResizeObserver(entries=>{
  for(const {target,contentRect} of entries){
    if(contentRect.width>0&&target.width!==contentRect.width)target.fit(contentRect.width)
  }
})
class TextViewport extends HTMLElement{
  onResize=()=>this.fit()
  connectedCallback(){
    inlineSizes.observe(this)
    window.addEventListener('resize',this.onResize)
  }
  disconnectedCallback(){
    inlineSizes.unobserve(this)
    window.removeEventListener('resize',this.onResize)
  }
  fit(width=this.clientWidth){
    this.width=width
    const canvas=this.firstElementChild,code=canvas.firstElementChild
    if(code.classList.contains('hierarchy')){
      canvas.style.width=canvas.style.height=code.style.transform=''
      return
    }
    if(this.closest('pre').classList.contains('wrapped')){
      canvas.style.width=canvas.style.height=code.style.transform=''
      return
    }
    const w=code.offsetWidth,h=code.offsetHeight
    // Keep very large drawings legible in the thread. The viewer fits the entire drawing.
    const drawing=code.classList.contains('drawing')
    const height=drawing?Math.max(240,window.innerHeight-300):Infinity
    const scale=Math.max(drawing ? .56 : .78,Math.min(1,(width-1)/(w||1),height/(h||1)))
    size(canvas,w,h,scale)
  }
}
customElements.define('fugue-text-viewport',TextViewport)

export function textBlock(pre,actions,wrapButton,source,report){
  const code=pre.querySelector('code')
  const viewport=document.createElement('fugue-text-viewport')
  const canvas=document.createElement('span')
  pre.classList.add('textBlock')
  const hierarchy=isHierarchy(source)
  if(hierarchy){pre.classList.add('hierarchyBlock');code.classList.add('hierarchy')}
  else alignGrid(code,source)
  canvas.className='textGrid'
  code.replaceWith(viewport)
  viewport.append(canvas)
  viewport.ondblclick=()=>{if(!window.getSelection()?.toString())showText(source,report)}
  canvas.append(code)
  if(hierarchy)wrapButton.hidden=true
  else wrapButton.addEventListener('click',()=>viewport.fit())
  const open=iconButton('expand','查看全图',()=>showText(source,report))
  open.append(document.createTextNode('全图'))
  open.classList.add('openTextView')
  actions.prepend(open)
}

function showText(source,report){
  const dialog=document.createElement('dialog')
  const tools=document.createElement('div')
  const stage=document.createElement('div')
  const canvas=document.createElement('div')
  const content=document.createElement('pre')
  dialog.className='textViewer'
  dialog.setAttribute('aria-label','文本全图')
  tools.className='textViewTools'
  stage.className='textViewStage'
  stage.tabIndex=0
  canvas.className='textGrid'
  content.textContent=source
  alignGrid(content,source)
  canvas.append(content)
  stage.append(canvas)
  dialog.append(tools,stage)
  let scale=1,mode='fit',drag
  const fit=iconButton('shrink','适应窗口',()=>layout('fit'))
  const width=iconButton('fitWidth','适应宽度',()=>layout('width'))
  const decrease=iconButton('minus','缩小',()=>layout('custom',scale/1.25))
  const increase=iconButton('plus','放大',()=>layout('custom',scale*1.25))
  const reset=document.createElement('button')
  reset.type='button'
  reset.title='原始大小'
  reset.onclick=()=>layout('custom',1)
  const close=iconButton('close','关闭',()=>dialog.close())
  tools.append(fit,width,decrease,reset,increase,copyButton('复制代码',source,report),close)
  function layout(next,value=scale){
    const w=content.offsetWidth||1,h=content.offsetHeight||1
    const centerX=(stage.scrollLeft+stage.clientWidth/2-canvas.offsetLeft)/scale
    const centerY=(stage.scrollTop+stage.clientHeight/2-canvas.offsetTop)/scale
    const byWidth=(stage.clientWidth-2)/w
    const full=Math.min(byWidth,(stage.clientHeight-2)/h,2)
    mode=next
    scale=mode==='fit'?full:mode==='width'?Math.min(3,byWidth):Math.max(Math.min(full,.1),Math.min(6,value))
    size(canvas,w,h,scale)
    fit.setAttribute('aria-pressed',String(mode==='fit'))
    width.setAttribute('aria-pressed',String(mode==='width'))
    reset.textContent=Math.max(1,Math.round(100*scale))+'%'
    decrease.disabled=scale<=Math.min(full,.1)
    increase.disabled=scale>=6
    stage.classList.toggle('canPan',stage.scrollWidth>stage.clientWidth||stage.scrollHeight>stage.clientHeight)
    if(mode==='custom'){
      stage.scrollLeft=canvas.offsetLeft+centerX*scale-stage.clientWidth/2
      stage.scrollTop=canvas.offsetTop+centerY*scale-stage.clientHeight/2
    }else stage.scrollTo(0,0)
  }
  stage.onpointerdown=e=>{
    if(e.button!==0||!stage.classList.contains('canPan')||e.pointerType==='touch')return
    drag={x:e.clientX+stage.scrollLeft,y:e.clientY+stage.scrollTop}
    stage.setPointerCapture(e.pointerId)
  }
  stage.onpointermove=e=>{if(drag)stage.scrollTo(drag.x-e.clientX,drag.y-e.clientY)}
  stage.onlostpointercapture=()=>{drag=undefined}
  stage.ondblclick=()=>mode==='fit'?layout('custom',Math.max(1,scale*1.5)):layout('fit')
  stage.addEventListener('wheel',e=>{
    if(!e.ctrlKey&&!e.metaKey)return
    e.preventDefault()
    layout('custom',scale*Math.exp(-e.deltaY/400))
  },{passive:false})
  dialog.onkeydown=e=>{
    const key={'+':increase,'=':increase,'-':decrease,'0':reset,f:fit,w:width}[e.key]
    if(key instanceof HTMLButtonElement){e.preventDefault();e.stopPropagation();key.click()}
  }
  dialog.onclick=e=>{if(e.target===dialog)dialog.close()}
  const observer=new ResizeObserver(()=>layout(mode))
  dialog.onclose=()=>{observer.disconnect();dialog.remove()}
  document.body.append(dialog)
  dialog.showModal()
  layout('fit')
  observer.observe(stage)
  stage.focus({preventScroll:true})
}
