// A result is data. Only explicit, reviewable list items can become proposed steps.
export function priorityItems(text){
  const items=[]
  let group='',fence='',column=-1
  for(const raw of String(text||'').split(/\r?\n/)){
    const line=raw.trim().replaceAll('**','')
    const marker=/^(\x60{3,}|~{3,})/.exec(line)?.[1]
    if(marker){fence=fence===marker?'':fence||marker;continue}
    if(fence||line.startsWith('>'))continue
    if(/^#/.test(line)){group='';column=-1}
    const tag=line.match(/^(?:#{1,6}\s*)?(?:[-*]\s*)?\[?(P[0-2])\]?(?=$|[\s：:、—-])\s*([：:、.—-]?)\s*(.*)$/i)
    if(tag){
      group=tag[1].toUpperCase()
      if(!/^#/.test(line)&&tag[3]&&tag[2]&&!/到\s*P[0-2]/.test(tag[3]))add(group,tag[3])
      continue
    }
    if(line.startsWith('|')){
      const cells=line.replace(/^\||\|$/g,'').split('|').map(c=>c.trim())
      if(cells.every(c=>/^:?-+:?$/.test(c)))continue
      const header=cells.findIndex(c=>/^(?:优化内容|改进建议|优化项|建议|任务|改动|行动|事项|方案|优化建议)$/.test(c))
      if(header>=0){column=header;continue}
      const p=cells.find(c=>/^P[0-2]$/i.test(c))?.toUpperCase()||group
      if(column>=0&&p)add(p,cells[column])
      continue
    }
    const bullet=line.match(/^(?:[-*+]|\d+[.、)）])\s*(?:\[ \]\s*)?(.+)/)
    if(group&&bullet)add(group,bullet[1])
  }
  function add(priority,value){
    const title=value?.trim()
    if(!title||title.length>450||/^(?:@|#|\[x\])|<!--|[<>]{2}/i.test(title))return
    if(!items.some(i=>i.title===title))items.push({priority,title})
  }
  return items
}

export function requestedItems(reference,request){
  if(reference?.ids?.length!==1||!reference.items?.length||!/(?:按|先|只|完成|实施|执行|修改|优化|做|落实)/.test(request))return []
  if(/除了?|跳过|不做|不要|暂缓|仅限|排除|[?？]|分析一下/.test(request))return []
  const tags=[...request.toUpperCase().matchAll(/(P[0-2])(?![0-9])/g)].map(m=>m[1])
  if(/P0\s*(?:到|至|[-~—])\s*P2/i.test(request))tags.push('P1')
  if(!tags.length&&!/(?:按.{0,12}(?:方案|建议|计划)|全部|所有)/.test(request))return []
  if(tags.some(p=>!reference.items.some(i=>i.priority===p)))return []
  const items=reference.items.filter(i=>!tags.length||tags.includes(i.priority))
  return items.length<=30?items.map(i=>i.priority+' · '+i.title):[]
}

function clip(value,n){
  if(value.length<=n)return value
  const left=Math.floor((n-8)*0.55)
  return value.slice(0,left)+'\n…已节选…\n'+value.slice(-(n-left-8))
}
export function referenceBlock(run,limit=3800){
  if(!run||!['completed','merged'].includes(run.status)||run.restored||run.undone)
    throw Error('引用成果尚未交付或已撤销，请重新选择。')
  const steps=run.steps.filter(s=>!s.review&&s.last?.trim())
  const answer=steps.at(-1)?.last||run.snapshots?.findLast(t=>t.role!=='review'&&t.reply)?.reply
  if(!answer)throw Error('引用成果缺少正文，请检查原任务。')
  const items=priorityItems(answer)
  const handoffs=(run.snapshots||[]).flatMap(t=>t.handoff?[t.handoff]:[]).reverse()
  const group=(label,values,n)=>values.length?label+'：'+clip([...new Set(values)].join('、'),n):''
  const title=run.goalTitle||run.title
  const facts=[
    group('已完成',steps.slice(0,-1).map(s=>s.node.title),180),
    group('涉及文件',run.files||[],240),
    group('已确认决策',handoffs.flatMap(h=>h.decisions||[]),220),
    group('待处理或需核实',handoffs[0]?.remaining||[],300),
    group('最近检查',(handoffs[0]?.checks||[]).map(([name,state])=>name+' '+state),220),
    ...['P0','P1','P2'].map(p=>group(p,items.filter(i=>i.priority===p).map(i=>i.title),260))
  ].filter(Boolean)
  const prefix='### 前序任务：'+clip(title,120)+'\n'
  const brief=facts.map(s=>clip(s,Math.floor(limit*0.6/facts.length))).join('\n')
  const header=prefix+(brief?brief+'\n':'')+'结论摘要：\n'
  const last=steps.at(-1)
  const model=last?.agent&&last.model?'@'+last.agent+':'+encodeURIComponent(last.model):undefined
  return {id:run.id,title,updated:run.updated,model,block:header+clip(answer,limit-header.length),
    items:items.length<=30?items:[],partial:answer.length>limit-header.length}
}

export function referenceSet(runs,ids){
  if(!Array.isArray(ids)||!ids.length||ids.length>6)throw Error('请选择 1 到 6 项成果。')
  const rows=ids.map(id=>referenceBlock(runs.get(id),Math.min(6000,Math.floor(7980/ids.length))))
  const blocks=rows.map(r=>r.block)
  return {ids,titles:rows.map(r=>r.title),blocks,body:blocks.join('\n\n'),versions:rows.map(r=>r.updated),
    ...(rows.length===1&&rows[0].model?{model:rows[0].model}:{}),
    items:rows.length===1?rows[0].items:[],partial:rows.some(r=>r.partial)}
}
