// Both surfaces address the same run and snapshot revision. A task queue is
// owned by the engine. Only unsent discussion drafts live in the renderer.
export const isLive = run => ['running','needs_approval'].includes(run?.status)
export const inputAction = run => isLive(run) ? run.interactive ? 'input' : 'queue' : 'followup'

const memoryLabels={
  temporary:'临时要求',goal:'当前目标',decisions:'用户已确认',answers:'问题卡答复',
  reports:'执行者报告',unverified:'后续事项',recalls:'本轮召回',summary:'历史摘要'
}
const usageLabels={sent:'本轮已注入',partial:'部分注入',omitted:'仅保留',stored:'仅保留',tool:'工具返回'}

// The compact panel and the full dialog use the same ordered projection.
export function memorySections(view){
  const memory=view.memory||{}
  return Object.entries(memoryLabels).flatMap(([key,label])=>{
    const data=key==='recalls'?view.recalls:key==='summary'?memory.summary||view.summaryPreview:memory[key]
    if(!data?.length)return []
    const items=[data].flat().map((value,i)=>{
      const {source,state,model,time}=memory.details?.[key]?.[i]||{}
      const recall=key==='recalls'?value:{}
      const date=time?new Date(time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):''
      const meta=[source,model,date,recall.project,recall.position&&'第 '+recall.position+' 条',
        recall.at,recall.version&&'v'+String(recall.version).slice(0,10),
        key==='summary'&&memory.coverage?.turns&&'共 '+memory.coverage.turns+' 轮',
        key==='summary'&&view.summaryChars>value.length&&'前 '+value.length+' 字',
        key==='temporary'&&'仅当前对话'].filter(Boolean).join(' · ')
      const text=key==='recalls'?[recall.title||recall.id,recall.warning].filter(Boolean).join(' · '):value
      return {text,meta,state}
    })
    return [{key,label,items}]
  })
}

export function memoryDetails(view,el){
  const body=el('div','','ctxMemModal')
  for(const {key,label,items} of memorySections(view)){
    const section=el('section','','ctxMemModalSec')
    const head=el('div','','ctxMemModalHead')
    head.append(el('strong',label))
    if(items.length>1)head.append(el('span',String(items.length),'ctxMemBadge'))
    section.append(head)
    for(const {text,meta,state} of items){
      const item=el('div','','ctxMemEntry')
      const foot=el('div','','ctxMemMeta')
      const source=el('span',meta,'ctxMemSource')
      source.title='来源 · '+meta
      const status=el('span',usageLabels[state]||'仅保留','ctxMemStatus')
      status.dataset.state=state||''
      foot.append(source,status)
      if(key==='summary'&&text.length>240){
        const disclosure=el('details','','ctxMemSummary')
        disclosure.append(el('summary','查看摘要'),el('div',text,'ctxMemModalText'))
        item.append(disclosure)
      }else item.append(el('div',text,'ctxMemModalText'))
      item.append(foot)
      section.append(item)
    }
    body.append(section)
  }
  return body
}

export function submitOnEnter(event,mode,button){
  if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.key!=='Enter')return
  if(mode==='ctrl-enter'?!(event.ctrlKey||event.metaKey):event.shiftKey)return
  event.preventDefault()
  if(!event.repeat&&!button.disabled)button.click()
}

export function taskChannel({api}){
  const sending=new Set()
  return async payload=>{
    const key=JSON.stringify([payload.root,payload.id])
    if(sending.has(key))throw Error('上一条指令仍在提交，请稍后重试。')
    sending.add(key)
    try{
      if(['queue','steer','followup'].includes(payload.action)){
        if(!payload.input?.trim())throw Error('请先输入补充要求。')
        if(payload.action!=='followup'&&payload.files)throw Error('附件需要等到本轮完成后发送。')
      }
      return await api('action',payload)
    }finally{sending.delete(key)}
  }
}

export function queueControls(host,items,{el,btn,icon,edit,send}){
  host.hidden=!items.length
  host.replaceChildren()
  for(const [index,item] of items.entries()){
    const row=el('div','','messageQueueRow')
    const text=typeof item==='string'?item:item.text
    const summary=el('span',text,'queueSummary')
    summary.title=item.error||text
    if(item.error||item.held)row.append(el('span','未发送','queueTag'))
    row.append(summary)
    for(const [name,label,action] of [['send','立即发送',send],['edit','编辑',edit]]){
      if(!action)continue
      const button=btn('',()=>action(index),'iconButton',label)
      button.type='button'
      button.setAttribute('aria-label',label)
      button.append(icon(name,15))
      row.append(button)
    }
    host.append(row)
  }
}

export function duration(ms){
  const seconds=Math.max(0,Math.round(ms/1000))
  if(!seconds)return '不到 1 秒'
  const hours=Math.floor(seconds/3600),minutes=Math.floor(seconds/60)%60
  return [hours&&hours+' 小时',minutes&&minutes+' 分钟',seconds%60&&seconds%60+' 秒'].filter(Boolean).join(' ')
}

export function historyDialog({el,btn,icon,api,root,change,report}){
  const wrap=el('dialog','','quickSearchDialog threadHistory')
  wrap.setAttribute('aria-label','对话历史')
  wrap.onclose=()=>wrap.remove()
  wrap.onkeydown=e=>e.stopPropagation()
  const tool=(glyph,label,fn,cls='')=>{
    const b=btn('',fn,'qsCloseBtn '+cls,label)
    b.setAttribute('aria-label',label)
    b.append(icon(glyph,16))
    return b
  }
  const bar=el('div','','qsInputBar'),filters=el('div','','qsScopes historyFilters')
  const search=el('input','','qsInput')
  search.type='search'
  search.placeholder='搜索对话标题和消息…'
  search.setAttribute('aria-label','搜索对话标题和消息')
  bar.append(icon('searchLog',16),search,tool('close','关闭',()=>wrap.close()))
  const list=el('div','','threadRows qsBody')
  let archived=false,seq=0
  const all=btn('全部',()=>show(false),'qsScopeBtn')
  const archive=btn('已归档',()=>show(true),'qsScopeBtn')
  function show(next){
    archived=next
    all.setAttribute('aria-selected',String(!next))
    archive.setAttribute('aria-selected',String(next))
    return refresh()
  }
  const clear=tool('trash','清空全部对话',async()=>{
    if(confirm('永久删除此项目全部主 Agent 对话（含已归档）？保留任务、工作区和独立保存的记忆。'))await select('clear')
  },'clearThreads')
  filters.append(all,archive)
  const footer=el('div','','qsFoot')
  footer.append(el('span','对话历史','qsFootCount'),clear)
  wrap.append(bar,filters,list,footer)
  const select=async(op,id)=>{
    await change(op,{id})
    wrap.close()
  }
  async function refresh(){
    const n=++seq
    const data=await api('discussion',{op:'list',root,query:search.value.trim()})
    if(seq!==n||!wrap.isConnected)return
    list.replaceChildren()
    for(const t of data.threads.filter(t=>!!t.archived===archived)){
      const row=el('div','','threadRow qsRow')
      const open=btn('',()=>select('select',t.id),'threadOpen')
      const copy=el('span','','qsRowMain')
      copy.append(el('span',t.title,'qsRowTitle'),el('span',
        [new Date(t.updated).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}),t.count+' 轮',t.waiting?'有待处理方案':''].filter(Boolean).join(' · '),'qsRowSub'))
      open.title=t.title
      open.append(icon(t.pinned?'pin':'history',16),copy)
      open.setAttribute('aria-current',String(t.id===data.current))
      const update=async(op,options={})=>{
        await api('discussion',{root,op,id:t.id,...options})
        await refresh()
      }
      const rename=tool('edit','改名',()=>{
        const input=el('input')
        input.value=t.title
        input.maxLength=100
        input.setAttribute('aria-label','对话名称')
        const save=tool('check','保存',()=>input.value.trim()&&update('rename',{title:input.value.trim()}))
        input.onkeydown=e=>{
          if(e.isComposing)return
          if(e.key==='Enter')save.click()
          if(e.key==='Escape'){e.preventDefault();refresh().catch(report)}
        }
        row.replaceChildren(input,save,tool('close','取消',refresh))
        input.select()
      })
      const pin=tool('pin',t.pinned?'取消置顶':'置顶',()=>update('pin',{pinned:!t.pinned}))
      pin.setAttribute('aria-pressed',String(!!t.pinned))
      row.append(open,pin,rename,
        tool(archived?'restoreModel':'archiveRun',archived?'恢复':'归档',()=>t.id===data.current?select('archive',t.id):update('archive',{archived:!archived})),
        tool('trash','删除',async()=>{
          if(!confirm('永久删除对话「'+t.title+'」和会话摘要？保留关联任务、工作区和独立保存的记忆。'))return
          if(t.id===data.current)return select('delete',t.id)
          await update('delete')
        },'deleteThread'))
      list.append(row)
    }
    if(!list.childElementCount)list.append(el('p',search.value?'没有匹配的对话':archived?'暂无归档':'暂无历史对话','muted'))
  }
  search.oninput=()=>refresh().catch(report)
  document.body.append(wrap)
  wrap.showModal()
  search.focus()
  return show(false)
}
