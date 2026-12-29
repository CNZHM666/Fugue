import {taskReferenceData} from './capsule.mjs'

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

function clip(value,n){
  if(value.length<=n)return value
  const left=Math.floor((n-8)*0.55)
  return value.slice(0,left)+'\n…已节选…\n'+value.slice(-(n-left-8))
}
export function referenceBlock(run,limit=3800){
  if(!run||!['completed','merged'].includes(run.status)||run.restored||run.undone)
    throw Error('引用成果尚未交付或已撤销，请重新选择。')
  const {step,data}=taskReferenceData(run)
  const answer=data.excerpt
  if(!answer)throw Error('引用成果缺少正文，请检查原任务。')
  const items=priorityItems(answer)
  const group=(label,values,n)=>values.length?label+'：'+clip([...new Set(values)].join('、'),n):''
  const title=run.goalTitle||run.title
  const facts=[
    group('涉及文件',data.files,240),
    group('用户确认',data.decisions,220),
    group('执行者报告',data.reports,220),
    group('后续事项',data.unverified,300),
    data.summary&&clip(data.summary,280),
    ...['P0','P1','P2'].map(p=>group(p,items.filter(i=>i.priority===p).map(i=>i.title),260))
  ].filter(Boolean)
  const prefix='### 前序任务：'+clip(title,120)+'\n'
  const brief=facts.map(s=>clip(s,Math.floor(limit*0.6/facts.length))).join('\n')
  const header=prefix+(brief?brief+'\n':'')+'结论摘要：\n'
  const model=step.agent&&step.model?'@'+step.agent+':'+encodeURIComponent(step.model):undefined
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
