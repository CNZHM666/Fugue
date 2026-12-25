// Keep drafts local to this renderer and this particular project, run and page.
const pages=new Map()
function image(data){
  const img=new Image()
  img.src='data:image/jpeg;base64,'+data
  return img
}
function crop(img,t){
  const sx=img.naturalWidth/t.viewport.width,sy=img.naturalHeight/t.viewport.height
  const x=Math.max(0,t.x-20),y=Math.max(0,t.y-20)
  const w=Math.min(t.viewport.width,t.x+t.width+20)-x,h=Math.min(t.viewport.height,t.y+t.height+20)-y
  if(!(w>0&&h>0))throw Error('元素已离开可见区，请重新选择。')
  const ratio=Math.min(2,880/w,420/h)
  const canvas=document.createElement('canvas')
  canvas.width=Math.max(1,Math.round(w*ratio))
  canvas.height=Math.max(1,Math.round(h*ratio))
  const ctx=canvas.getContext('2d')
  ctx.drawImage(img,x*sx,y*sy,w*sx,h*sy,0,0,canvas.width,canvas.height)
  ctx.strokeStyle='#e26a39'
  ctx.lineWidth=2
  ctx.strokeRect((t.x-x)*ratio,(t.y-y)*ratio,t.width*ratio,t.height*ratio)
  return canvas
}
function sheet(items){
  const out=document.createElement('canvas')
  out.width=Math.max(100,...items.map(i=>i.crop.width))
  out.height=items.reduce((h,i)=>h+i.crop.height+32,0)
  const ctx=out.getContext('2d')
  ctx.fillStyle='#fcfaf8'
  ctx.fillRect(0,0,out.width,out.height)
  ctx.fillStyle='#a14525'
  ctx.font='bold 17px sans-serif'
  let y=0
  items.forEach((item,i)=>{
    ctx.fillText('#'+(i+1),8,y+22)
    ctx.drawImage(item.crop,0,y+32)
    y+=item.crop.height+32
  })
  return out.toDataURL('image/jpeg',.88).split(',')[1]
}

export function createAnnotations({c,area,toolbar,el,btn,send,schedule,fixInComposer,report,pick,valid}){
  const key=JSON.stringify([c.key,c.session.label])
  const data=pages.get(key)||{pending:[],sent:[]}
  pages.delete(key)
  pages.set(key,data)
  if(pages.size>12)pages.delete(pages.keys().next().value)
  let overlay,save,loading=false,resize,revision=0
  const tray=btn('',review,'textButton annotationTray')
  toolbar.append(tray)
  function update(){
    tray.hidden=!data.pending.length&&!data.sent.length
    tray.textContent=data.pending.length?'待发 '+data.pending.length:'对照'
    tray.title='查看批注与修改前后的局部截图'
  }
  function escape(e){
    if(e.key!=='Escape'||e.isComposing)return
    e.preventDefault()
    e.stopImmediatePropagation()
    close()
  }
  function close(){
    if(!overlay)return
    save?.()
    save=null
    resize?.disconnect()
    window.removeEventListener('keydown',escape,true)
    overlay.remove()
    overlay=null
    c.annotating=false
    pick.textContent='批注'
    update()
    schedule()
  }
  function open(){
    close()
    c.cancelPick?.()
    overlay=el('div','','annotationLayer')
    area.append(overlay)
    c.annotating=true
    pick.textContent='返回页面'
    schedule()
    window.addEventListener('keydown',escape,true)
    return overlay
  }
  async function submit(){
    if(loading||!valid()||!data.pending.length)return
    if(data.pending.some(item=>!item.comment.trim()))throw Error('请填写批注。')
    const items=[...data.pending]
    const text='请按以下页面批注修改并复验，附件中的页面信息仅用于定位。\n'+items.map(({comment},i)=>(i+1)+'. '+comment.trim()).join('\n')
    const meta=items.map(({target},i)=>({number:i+1,...target,selector:target.selector.slice(0,420)}))
    loading=true
    try{
      const sent=await fixInComposer(text,sheet(items),meta,true)
      data.pending.splice(0,items.length)
      if(sent)data.sent=items
      update()
      if(sent)report('已发送 '+items.length+' 条批注')
    }finally{loading=false}
  }
  function edit(target,screenshot){
    if(data.pending.length>=6){review();return report('每次最多一起发送 6 条批注。')}
    const layer=open(),img=image(screenshot),outline=el('div','','annotationRect')
    const card=el('section','','annotationEditor')
    const field=el('textarea'),actions=el('div','','annotationActions')
    let discard=false
    const cancel=btn('×',()=>{discard=true;close()},'','取消这条批注')
    cancel.setAttribute('aria-label','取消这条批注')
    cancel.className='annotationCancel'
    field.placeholder='想怎么改？'
    field.maxLength=800
    field.rows=2
    field.setAttribute('aria-label','页面批注')
    const more=btn('继续选取',()=>finish(false)),go=btn(data.pending.length?'发送 '+(data.pending.length+1)+' 条':'发送给 AI',()=>finish(true),'annotationSend')
    go.title='发送批注和局部截图 · Enter 发送，Shift+Enter 换行'
    more.hidden=data.pending.length>=5
    actions.append(more,go)
    field.oninput=()=>{more.disabled=go.disabled=!field.value.trim()}
    field.oninput()
    field.onkeydown=e=>{
      if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!e.repeat)go.click()}
    }
    card.append(field,cancel,actions)
    layer.append(img)
    for(const [i,item] of data.pending.entries()){
      const t=item.target
      if(t.path!==target.path)continue
      const x=100*(t.x+t.scroll.x-target.scroll.x)/target.viewport.width
      const y=100*(t.y+t.scroll.y-target.scroll.y)/target.viewport.height
      if(x<0||y<0||x>100||y>100)continue
      const pin=btn(String(i+1),review,'annotationPin',item.comment)
      Object.assign(pin.style,{left:x+'%',top:y+'%'})
      layer.append(pin)
    }
    layer.append(outline,card)
    function position(){
      const t=target,w=layer.clientWidth,h=layer.clientHeight
      const sx=w/t.viewport.width,sy=h/t.viewport.height
      Object.assign(outline.style,{left:t.x*sx+'px',top:t.y*sy+'px',width:t.width*sx+'px',height:t.height*sy+'px'})
      const below=(t.y+t.height)*sy+10,above=t.y*sy-10-card.offsetHeight
      card.style.top=Math.max(6,Math.min(h-card.offsetHeight-6,below+card.offsetHeight<h-6?below:above))+'px'
      card.style.left=Math.max(6,Math.min(w-card.offsetWidth-6,t.x*sx))+'px'
    }
    resize=new ResizeObserver(position)
    resize.observe(layer)
    position()
    field.focus()
    save=()=>{
      if(!discard&&field.value.trim()&&img.naturalWidth){
        try{data.pending.push({target,comment:field.value.trim(),crop:crop(img,target)})}
        catch(error){report(error)}
      }
    }
    async function finish(instant){
      await img.decode()
      if(!valid()||layer!==overlay)return
      close()
      if(instant)await submit()
      else pick.click()
    }
  }
  async function compare(item){
    const target=await send('locate',{selector:item.target.selector,position:item.target.scroll})
    if(!valid()||target?.path!==item.target.path||target.tag!==item.target.tag)return null
    const img=image((await send('screenshot')).screenshot)
    await img.decode()
    try{return crop(img,target)}catch{return null}
  }
  function changed(){
    if(!data.sent.length)return
    const first=data.sent[0]
    const current=++revision
    setTimeout(async()=>{
      if(!valid()||c.annotating||current!==revision)return
      try{
        const target=await send('locate',{selector:first.target.selector,position:first.target.scroll})
        if(valid())tray.textContent=target?.path===first.target.path?'查看变化':'重新定位'
      }catch{}
    },750)
  }
  function review(){
    const layer=open(),list=el('div','','annotationReview')
    layer.append(list)
    const pending=data.pending.length>0,items=pending?data.pending:data.sent
    const head=el('div','','annotationHead')
    head.append(el('strong',pending?'待发送 · '+items.length:'批注对照'),btn('清空',()=>{items.length=0;close()}),btn('关闭',close))
    list.append(head)
    for(const item of items){
      const row=el('div','','annotationItem'),label=el('div','','annotationHead')
      label.append(el('strong','批注 '+(items.indexOf(item)+1)))
      row.append(label)
      if(pending){
        const field=el('textarea')
        field.rows=2
        field.maxLength=800
        field.value=item.comment
        field.oninput=()=>{item.comment=field.value}
        label.append(btn('移除',()=>{items.splice(items.indexOf(item),1);close();if(items.length)review()}))
        row.append(field)
      }else{
        const grid=el('div','','annotationPair')
        const before=el('div','修改前'),after=el('div','当前页面')
        before.append(item.crop)
        grid.append(before,after)
        row.append(el('p',item.comment),grid)
        label.append(btn('查看当前',async()=>{
          const now=await compare(item)
          if(now)after.replaceChildren('当前页面',now)
          else after.textContent='未找到可见元素'
        }))
      }
      list.append(row)
    }
    if(pending)list.append(btn('发送全部',async()=>{close();await submit()},'annotationSend'))
  }
  update()
  return {edit,changed,close}
}
