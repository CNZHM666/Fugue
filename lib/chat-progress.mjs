const queries={
  list_files:'查看项目文件',search_code:'搜索源码',read_file:'读取源码',git_status:'查看本地状态',git_diff:'核对本地变更',recall_memory:'查询项目记忆',get_task_results:'批量查询成果',
  get_plan:'查看当前执行安排',list_tasks:'查询任务进度',list_projects:'查看项目列表',get_model_quota:'查询模型额度',
  recommend_dispatch:'评估任务分工',read_discussion:'查阅项目讨论',get_task_result:'查看任务结果',
  prepare_plan:'查询可用项目'
}

// Stream Markdown before the delimiter or the public reply in legacy JSON. Other fields may
// describe tool requests, private summaries, or an unvalidated plan.
export function replyPrefix(raw){
  const text=String(raw).trimStart()
  if(!/^(?:\{|\[\s*(?:\{|$)|`{1,3}(?:json)?\s*(?:\{|$))/i.test(text)){
    const visible=text.split(/^:::fugue/m,1)[0]
    const last=visible.slice(visible.lastIndexOf('\n')+1)
    return (':::fugue'.startsWith(last)?visible.slice(0,visible.length-last.length):visible).trimEnd()
  }
  const match=/^\s*(?:\x60{3}(?:json)?\s*)?\{\s*"action"\s*:\s*"(?:reply|clarify|prepare_plan|update_plan|execute_plan|explain_plan)"\s*,\s*"reply"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(String(raw).slice(0,48000))
  if(!match)return ''
  try{return JSON.parse('"'+match[1].replace(/\\u[\da-f]{0,3}$/i,'')+'"')}catch{return ''}
}

function previewBody(text){
  // A proposed model is not final until routing has validated it.
  const start=text.indexOf('{{executor}}')
  if(start>=0)return text.slice(0,start).replace(/[^。！？\n]*$/u,'').trimEnd()
  const at=text.lastIndexOf('{')
  if(at>=0&&('{{executor}}'.startsWith(text.slice(at))||'{executor}}'.startsWith(text.slice(at))))return text.slice(0,at).replace(/\{$/,'')
  return text
}
export function chatProgress(key){
  const entries=new Map()
  let status='正在处理…',preview='',revision=0,firstTokenAt
  const startedAt=Date.now()
  const reasoning=new Set()
  const progress={
    key,
    get preview(){return preview},
    get firstTokenAt(){return firstTokenAt},
    onPhase(value){
      if(value?.kind!=='reasoning')return
      if(value.status==='running')reasoning.add(value.id)
      else reasoning.delete(value.id)
      revision++
    },
    stage(label,body=''){reasoning.clear();status=label;preview=previewBody(body);revision++},
    onPartial(raw){
      const part=previewBody(replyPrefix(raw))
      if(part&&part!==preview){firstTokenAt??=Date.now();preview=part;revision++}
    },
    recordLookup(action){
      if(Object.hasOwn(queries,action))progress.onActivity({kind:'查询',label:queries[action],status:'done'})
    },
    onActivity(a){
      if(!a?.label)return
      // The bridge reports the same query with a user-facing label.
      if(a.kind==='工具'&&Object.hasOwn(queries,String(a.label).replace(/^(?:mcp__fugue__)?fugue_/,''))&&String(a.label).includes('fugue_'))return
      const id=a.id||Symbol()
      if(entries.size>=80&&!entries.has(id))return
      entries.set(id,{kind:a.kind,label:String(a.label).slice(0,240),status:a.status||'done'})
      revision++
    },
    history(){return entries.size?{activities:[...entries.values()]}:{}},
    read(b){
      if(!key||b.key!==key||b.revision===revision)return {}
      const running=[...entries.values()].some(a=>a.status==='running')
      return {revision,preview,startedAt,firstTokenAt,status:running?'正在执行…':reasoning.size?'正在思考…':preview&&status==='等待模型响应…'?'正在生成…':status,...progress.history()}
    }
  }
  return progress
}
