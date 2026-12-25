import {webAddress} from './workbench-data.js'
import {icon,iconButton,actionMenu,sideEmpty} from '/ui.js'

const textFile=name=>!/(?:^|\/)(?:\.git|\.env[^/]*|\.ssh|\.aws|node_modules|\.agent-runs|id_rsa|id_ed25519)(?:\/|$)|[\x00-\x1f<>]/i.test(name)&&
  /\.(?:mdx?|txt|rst|css|scss|html?|[cm]?[jt]sx?|py|rs|rb|php|go|java|c|cpp|h|json|toml|ya?ml|csv|vue|svelte|sql|xml)$/i.test(name)

export function summarySources({el,btn,api,report,project,sourceContext,openFile,dialog,data,runs,openRun,openWebsite,projectView}){
  const related=el('section','','summaryRelated')
  const section=el('section','','summarySources')
  let files=[],target,root,loaded=false,expanded=false,prior,historyKey,history=[]
  const current=()=>project()===root&&sourceContext()?.attachments===target
  const names=()=>new Set([...target.refs,...target.items.map(item=>item.name)])
  function label(path,kind='file'){
    const copy=el('span','','summaryFile')
    copy.translate=false
    const parts=path.split('/')
    copy.append(icon(kind,16),el('span',parts.pop()))
    if(parts.length)copy.append(el('small',parts.join('/')))
    copy.title=path
    return copy
  }
  function preview(row){
    const sheet=dialog(row.name,'document','已添加的附件快照')
    if(row.preview){
      const image=el('img')
      image.src=row.preview
      image.alt=row.name
      sheet.append(image)
    }else if(typeof row.text==='string')sheet.append(el('pre',row.text,'summaryText'))
    else row.file.text().then(text=>sheet.append(el('pre',text,'summaryText'))).catch(report)
  }
  async function attach(path,control,sheet,fromProject=false){
    const ctx=sourceContext(),original=target,projectRoot=root
    if(!current()||!ctx||ctx.locked||names().has(path)||!textFile(path))return
    control.disabled=true
    try{
      const data=await api('preview',{root,id:fromProject?null:ctx.id,path})
      if(target!==original||root!==projectRoot||!current()||sourceContext()?.locked||!control.isConnected)return
      if(typeof data.text!=='string'||data.text.includes('\uFFFD'))throw Error('请选择 UTF-8 文本文件')
      const valid=()=>current()&&target===original&&root===projectRoot&&!sourceContext()?.locked
      const result=await original.addProjectText(path,data.text,()=>valid()&&control.isConnected)
      if(result==='tooLarge'&&valid()&&control.isConnected){
        if(fromProject&&ctx.id)throw Error('项目资料超过文本附件上限，请选择更小的文件。')
        const panel=dialog('引用较大的文件','document','文本附件合计上限为 16000 字。可以只发送路径，模型需要在运行时从工作区读取文件。')
        const use=btn('仅引用路径',()=>{
          if(!valid())return panel.close()
          original.addRef(path)
          panel.close()
          ctx.focus()
        },'gitCommitBtn')
        panel.append(label(path),use)
      }else if(result===true){
        sheet?.close()
        if(current())ctx.focus()
      }
    }catch(error){
      if(sheet?.open)sheet.querySelector('[role=alert]').textContent=error.message
      else report(error)
    }finally{control.disabled=false}
  }
  async function addWebsite(raw,screenshot){
    const ctx=sourceContext(),url=webAddress(raw)
    if(!url)throw Error('请输入有效的 HTTP 或 HTTPS 网址')
    if(!ctx||ctx.locked)throw Error('当前无法添加来源，请打开可输入的对话')
    const original=ctx.attachments,root=project()
    if(screenshot){
      await original.addElement(screenshot,{来源:url,说明:'用户主动分享的网页截图'})
    }else{
      const label=new URL(url).hostname
      let name=label+'.txt',i=1
      while(original.items.some(x=>x.name===name))name=label+' ('+(++i)+').txt'
      const result=await original.addProjectText(name,'网页来源（仅供参考）\n'+url,()=>sourceContext()?.attachments===original&&project()===root)
      if(result!=='tooLarge'&&!result)return
      if(result==='tooLarge')throw Error('已超过文本附件上限')
    }
    if(sourceContext()?.attachments===original&&project()===root){ctx.focus();report('已添加到下一条消息')}
  }
  function website(){
    const ctx=sourceContext()
    const sheet=dialog('添加网页','globe','仅添加链接，不自动读取网页内容。')
    const input=el('input','','gitCommitInput')
    input.type='url'
    input.placeholder='https://'
    const save=btn('添加到消息',async()=>{
      if(sourceContext()?.attachments!==ctx.attachments)return sheet.close()
      await addWebsite(input.value)
      sheet.close()
    },'gitCommitBtn')
    const pin=btn('固定到项目',()=>{
      if(sourceContext()?.attachments!==ctx.attachments)return sheet.close()
      data.save('source',{type:'url',value:webAddress(input.value)})
      sheet.close()
    },'summaryMore')
    input.oninput=()=>{pin.disabled=!webAddress(input.value);save.disabled=pin.disabled||ctx.locked}
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)save.click()}
    sheet.append(input,pin,save)
    input.oninput()
    input.focus()
  }
  function tasks(){
    const ctx=sourceContext()
    const sheet=dialog('引用其他任务','cite','选择一项已完成的任务成果。')
    const list=el('div','','summaryOptions')
    for(const run of runs().filter(r=>r.id!==ctx.id&&!r.restored&&['completed','merged'].includes(r.status))){
      list.append(btn(run.goalTitle||run.title,async()=>{
        if(sourceContext()?.attachments!==ctx.attachments)return sheet.close()
        await ctx.addTask(run.id)
        sheet.close()
        sync()
      },'summaryOption'))
    }
    if(!list.childElementCount)list.append(el('p','暂无可引用的任务','sideEmptyNote'))
    sheet.append(list)
  }
  function picker(){
    const ctx=sourceContext()
    if(!ctx||ctx.locked||!current())return
    const sheet=dialog('添加来源','plus','所选文件的内容将随下一条消息发送给模型。')
    const search=el('input','','gitCommitInput')
    search.type='search'
    search.placeholder='搜索文件名或路径'
    search.setAttribute('aria-label',search.placeholder)
    const list=el('div','','summaryOptions')
    const notice=el('small','','summaryError')
    notice.setAttribute('role','alert')
    const local=btn('从电脑添加文件或图片',()=>{
      sheet.close()
      if(current()&&ctx.attachments===target&&!sourceContext()?.locked)ctx.attachments.pick()
    },'summaryOption')
    local.prepend(icon('upload',16))
    const draw=()=>{
      if(!current()||ctx.attachments!==target)return sheet.close()
      const q=search.value.trim().toLowerCase(),added=names()
      list.replaceChildren()
      for(const path of files){
        if(!path.toLowerCase().includes(q))continue
        const line=el('div','','briefRow')
        const row=btn('',()=>attach(path,row,sheet),'summaryOption','添加 '+path)
        row.disabled=added.has(path)
        row.append(label(path),icon(row.disabled?'check':'plus',15))
        const fixed=data.get('source').some(x=>x.type==='file'&&x.value===path)
        const pin=iconButton('pin',fixed?'取消固定':'固定到项目',async()=>{
          pin.disabled=true
          await data.save('source',{type:'file',value:path},fixed)
          if(sheet.open)draw()
        })
        pin.setAttribute('aria-pressed',String(fixed))
        line.append(row,pin)
        list.append(line)
        if(list.childElementCount===60)break
      }
      if(!list.childElementCount)list.append(el('p',loaded?'没有匹配的文本文件':'正在读取文件…','sideEmptyNote'))
    }
    sheet.append(search,list,notice,local)
    search.oninput=draw
    search.onkeydown=e=>{
      if(e.key==='Enter'&&!e.isComposing&&list.childElementCount===1)list.querySelector('button:enabled')?.click()
    }
    draw()
    search.focus()
    if(!loaded)ready?.then(()=>{if(sheet.open&&current())draw()})
  }
  function render(){
    const ctx=sourceContext()
    if(!current())return
    const header=el('div','','summaryHead')
    const pins=data.get('source')
    const menu=actionMenu('添加来源',[
      ['upload','上传文件或图片',()=>ctx.attachments.pick(),ctx?.locked?'当前不能添加附件':''],
      ['document','选择项目文件',picker,ctx?.locked?'当前不能添加附件':''],
      ['globe','添加网页',website],
      ['cite','引用其他任务',tasks,ctx?.locked?'当前不能引用任务':''],
      ...(pins.length?[['pin','从项目资料中选择',()=>{expanded=true;render();section.querySelector('.fixedSource')?.scrollIntoView({block:'nearest'})}]]:[]),
    ],report,'plus')
    menu.firstChild.disabled=!ctx
    header.append(el('span','来源'),menu)
    section.replaceChildren(header)
    related.replaceChildren()
    if(!ctx){
      section.append(sideEmpty('attachment','打开任务后可添加来源'))
      return
    }
    const ids=new Set([ctx.run?.handoffFrom,...runs().filter(r=>ctx.id&&r.handoffFrom===ctx.id).map(x=>x.id),...ctx.tasks.map(x=>x.id)])
    const links=runs().filter(r=>ids.has(r.id))
    if(links.length&&!projectView()){
      related.append(el('div','关联任务','summaryHead'))
      for(const r of links){
        const b=btn('',()=>openRun(r.id),'summaryOption')
        b.append(icon('cite',16),el('span',r.goalTitle||r.title))
        related.append(b)
      }
    }
    const added=names()
    const rows=[
      ...target.items.map(item=>({name:item.name,preview:item.preview,kind:'document',open:()=>preview(item),
        remove:()=>target.removeItem(item),hint:'随消息发送'})),
      ...target.refs.map(path=>({name:path,open:()=>openFile(path,ctx.id),
        remove:()=>target.removeRef(path),hint:'路径引用'})),
      ...ctx.tasks.map(task=>({name:task.title,kind:'cite',remove:()=>ctx.removeTask(task),hint:'任务成果'})),
      ...pins.map(item=>({name:item.value,kind:item.type==='url'?'globe':'document',
        fixed:item,hint:'项目固定',open:()=>item.type==='url'?openWebsite(item.value):openFile(item.value,null)})),
      ...(!projectView()?history:[]).filter(item=>!added.has(item.name)).map(item=>({
        name:item.name,kind:'document',hint:'已使用',preview:item.preview,
        open:async()=>{
          if(item.preview||item.text!==undefined)return preview(item)
          const files=await api('summary-attachments',{root,id:ctx.id,snapshotIndex:item.snapshotIndex})
          const file=files.find(x=>x.name===item.name)
          if(file&&current()&&ctx.attachments===target)preview(file)
          else report('附件快照已不可用')
        }
      })),
    ]
    let imageNumber=0
    for(const entry of rows.slice(0,expanded?rows.length:4)){
      const row=el('div','','summarySource')
      const name=entry.open?btn('',entry.open,'summaryOption'):el('div','','summaryOption')
      const file=label(entry.name,entry.kind)
      if(entry.fixed?.type==='url'){
        file.children[1].textContent=new URL(entry.name).host
        file.querySelector('small')?.remove()
      }
      if(/^codex-clipboard-.*\.(png|jpg|webp)$/i.test(entry.name))file.children[1].textContent='参考图片 '+(++imageNumber)
      if(entry.preview){
        const img=el('img','','sourceThumb')
        img.alt=''
        img.src=entry.preview
        file.firstChild.replaceWith(img)
      }
      name.append(file,el('small',entry.hint))
      row.append(name)
      if(entry.fixed){
        row.classList.add('fixedSource')
        const pin=iconButton('pin','取消固定 '+entry.name,()=>data.save('source',entry.fixed,true))
        const use=iconButton('plus','加入下一条消息',()=>{
          if(entry.fixed.type==='url')addWebsite(entry.name).catch(report)
          else attach(entry.name,use,null,true)
        })
        use.disabled=ctx.locked||added.has(entry.name)
        row.append(use,pin)
      }
      if(entry.remove){
        const remove=iconButton('close','移除来源 '+entry.name,()=>{if(current()&&!sourceContext()?.locked)entry.remove()})
        remove.disabled=!!ctx.locked
        row.append(remove)
      }
      section.append(row)
    }
    if(rows.length>4)section.append(btn(expanded?'收起':'查看全部 '+rows.length+' 项',()=>{expanded=!expanded;render()},'summaryMore'))
    if(!rows.length)section.append(sideEmpty('attachment','暂无来源'))
  }
  let ready
  function sync(force=false){
    const ctx=sourceContext(),next=ctx?.attachments
    const changed=root!==project()||target!==next
    if(changed){
      target=next;root=project();files=[];loaded=false;expanded=false
    }
    const snapshotIndex=ctx?.sourceTurn?.snapshotIndex
    const key=JSON.stringify([root,ctx?.id,snapshotIndex,ctx?.sourceTurn?.time])
    if(historyKey!==key){
      historyKey=key
      history=[]
      for(const t of [...(ctx?.run?.turns||[])].reverse()){
        for(const name of t.attachmentNames||[])history.push({name,snapshotIndex:t.snapshotIndex})
      }
      if(ctx?.id&&Number.isInteger(snapshotIndex)){
        api('summary-attachments',{root,id:ctx.id,snapshotIndex}).then(rows=>{
          if(historyKey!==key||!current())return
          if(rows.length)history=[...rows,...history.filter(x=>x.snapshotIndex!==snapshotIndex)]
          render()
        }).catch(()=>{})
      }
    }
    const state=[key,projectView(),target?.items,target?.refs,ctx?.locked,JSON.stringify(ctx?.tasks),JSON.stringify(ctx?.used)]
    if(!force&&!changed&&prior&&prior.every((v,i)=>v===state[i]))return
    prior=state
    render()
    if((changed||force)&&ctx&&root){
      const request=api('references',{root,id:ctx.id}).then(result=>{
        if(request!==ready||!current())return
        files=result.files.filter(textFile)
        loaded=true
        render()
      }).catch(error=>{
        if(request===ready&&current()){loaded=true;report(error)}
      })
      ready=request
    }
  }
  return {section,related,sync,addWebsite,reset(){related.replaceChildren();target=root=ready=prior=historyKey=undefined;files=[];history=[];section.replaceChildren()}}
}
