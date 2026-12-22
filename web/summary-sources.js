import {icon,iconButton} from '/ui.js'

const textFile=name=>!/(?:^|\/)(?:\.git|\.env[^/]*|\.ssh|\.aws|node_modules|\.agent-runs|id_rsa|id_ed25519)(?:\/|$)|[\x00-\x1f<>]/i.test(name)&&
  /\.(?:mdx?|txt|rst|css|scss|html?|[cm]?[jt]sx?|py|rs|rb|php|go|java|c|cpp|h|json|toml|ya?ml|csv|vue|svelte|sql|xml)$/i.test(name)

export function summarySources({el,btn,api,report,project,sourceContext,openFile,dialog}){
  const section=el('section','','summarySources')
  let files=[],target,root,loaded=false,expanded=false,prior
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
    }else row.file.text().then(text=>sheet.append(el('pre',text,'summaryText'))).catch(report)
  }
  async function attach(path,control,sheet){
    const ctx=sourceContext(),original=target,projectRoot=root
    if(!current()||!ctx||ctx.locked||names().has(path)||!textFile(path))return
    control.disabled=true
    try{
      const data=await api('preview',{root,id:ctx.id,path})
      if(target!==original||root!==projectRoot||!current()||sourceContext()?.locked||!control.isConnected)return
      if(typeof data.text!=='string'||data.text.includes('\uFFFD'))throw Error('请选择 UTF-8 文本文件')
      const valid=()=>current()&&target===original&&root===projectRoot&&!sourceContext()?.locked
      const result=await original.addProjectText(path,data.text,()=>valid()&&control.isConnected)
      if(result==='tooLarge'&&valid()&&control.isConnected){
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
        const row=btn('',()=>attach(path,row,sheet),'summaryOption','添加 '+path)
        row.disabled=added.has(path)
        row.append(label(path),icon(row.disabled?'check':'plus',15))
        list.append(row)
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
    const add=iconButton('plus','添加来源',picker)
    add.disabled=!ctx||ctx.locked
    header.append(el('span','来源'),add)
    section.replaceChildren(header)
    if(!ctx){
      section.append(el('p','打开任务或新建对话后可添加来源','sideEmptyNote'))
      return
    }
    const added=names()
    const rows=[
      ...target.items.map(item=>({name:item.name,kind:'document',open:()=>preview(item),
        remove:()=>target.removeItem(item),hint:'随消息发送'})),
      ...target.refs.map(path=>({name:path,open:()=>openFile(path,ctx.id),
        remove:()=>target.removeRef(path),hint:'路径引用'})),
      ...ctx.tasks.map(task=>({name:task.title,kind:'cite',remove:()=>ctx.removeTask(task),hint:'任务成果'})),
      ...(ctx.used||[]).filter(name=>!added.has(name)).map(name=>({name,kind:'document',hint:'最近一轮附件'})),
    ]
    for(const entry of rows.slice(0,expanded?rows.length:4)){
      const row=el('div','','summarySource')
      const name=entry.open?btn('',entry.open,'summaryOption'):el('div','','summaryOption')
      name.append(label(entry.name,entry.kind),el('small',entry.hint))
      row.append(name)
      if(entry.remove){
        const remove=iconButton('close','移除来源 '+entry.name,()=>{if(current()&&!sourceContext()?.locked)entry.remove()})
        remove.disabled=!!ctx.locked
        row.append(remove)
      }
      section.append(row)
    }
    if(rows.length>4)section.append(btn(expanded?'收起':'查看全部 '+rows.length+' 项',()=>{expanded=!expanded;render()},'summaryMore'))
    const readme=files.find(p=>/^readme\.md$/i.test(p))
    if(readme&&!added.has(readme)&&!ctx.used?.includes(readme)){
      const row=el('div','','summarySource')
      const view=btn('',()=>openFile(readme,ctx.id),'summaryOption','预览 '+readme)
      view.append(label(readme,'document'))
      const use=btn('添加',()=>attach(readme,use),'summaryMore','将 '+readme+' 作为附件发送给模型')
      use.disabled=ctx.locked
      row.append(view,use)
      section.append(row)
    }
    if(ctx.locked||!rows.length&&!readme)
      section.append(el('p',ctx.locked?'输入框可用时再添加来源':'添加文件，让模型随消息读取内容','sideEmptyNote'))
  }
  let ready
  function sync(force=false){
    const ctx=sourceContext(),next=ctx?.attachments
    const changed=root!==project()||target!==next
    if(changed){
      target=next;root=project();files=[];loaded=false;expanded=false
    }
    const state=[target?.items,target?.refs,ctx?.locked,JSON.stringify(ctx?.tasks),JSON.stringify(ctx?.used)]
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
  return {section,sync,reset(){target=root=ready=prior=undefined;files=[];section.replaceChildren()}}
}
