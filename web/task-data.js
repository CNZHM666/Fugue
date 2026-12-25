// The grouping is derived from the run. A change of view never mutates task status.
export const groups = [
  ['attention','需要处理'], ['review','待验收'], ['running','进行中'],
  ['waiting','待开始'], ['done','已完成'],
]
export function taskGroup({archived, status, quotaWait, complete, failure, needsReview}) {
  if (archived) return 'archived'
  if (status==='needs_approval'||needsReview) return 'attention'
  if (quotaWait) return 'waiting'
  if (['failed','interrupted','blocked'].includes(status)) return 'attention'
  if (status==='review_ready') return 'review'
  if (['starting','running'].includes(status)) return 'running'
  if (failure) return 'attention'
  return complete||['completed','merged'].includes(status)?'done':'waiting'
}
// Sort copies within status buckets. The execution order still comes from the plan.
export function orderedGroups(entries,board) {
  const buckets=new Map(groups.map(([key])=>[key,[]]))
  for(const row of entries)buckets.get(row.group)?.push(row)
  const time=row=>row.run?.updated??row.run?.created??0
  for(const items of buckets.values())items.sort((a,b)=>time(b)-time(a))
  const lane=(key,label,...kinds)=>({key,label,items:kinds.flatMap(kind=>buckets.get(kind))})
  const done=lane('done','已完成','done')
  if(!board){
    const open=lane('open','','attention','review','running','waiting')
    if(!open.items.length)done.label=''
    return [open,done].filter(group=>group.items.length)
  }
  return [
    lane('attention','需要处理','attention'),
    lane('running','进行中','running','waiting'),
    lane('review','待验收','review'),
    done,
  ].filter(group=>group.items.length)
}

const errorPattern=/(?:\b(?:errors?|failed|failure|fatal|exception|panic|denied|traceback)\b|失败|错误|异常|中断|权限不足|被拒绝|未通过)/i
const emptyEvent=/^(?:item|thread|turn)[./](?:started|completed)$/
function eventText(data,depth=0) {
  if (typeof data==='string') return data
  if (!data || typeof data!=='object'||depth>5) return ''
  if (Array.isArray(data)) return data.map(item=>eventText(item,depth+1)).filter(Boolean).join('\n')
  const kind=String(data.type||data.event||data.method||'')
  const body=data.item||data.params?.item||data.params||data
  const role=body.role||body.message?.role||data.params?.role||data.payload?.role||data.role
  if (['user','developer','system'].includes(role)||/^(?:user|system|developer|input|prompt|user_message|turn\/start|userMessage)$/.test(kind)||/^(user_message|userMessage)$/.test(body.type)||/^(user_message|userMessage)$/.test(data.payload?.type)) return ''
  const parts=[]
  const command=body.command||body.cmd||body.input?.command
  if(typeof command==='string'||Array.isArray(command))parts.push('› '+(Array.isArray(command)?command.join(' '):command))
  const error=body.error||data.params?.error||data.error
  const text=eventText(error||body.aggregated_output||body.aggregatedOutput||body.output||body.text||body.message||body.content||body.delta||body.result||body.payload||body.data,depth+1)
  if(!text&&error)parts.push('错误 · '+kind)
  if (text)parts.push((error||errorPattern.test(kind)||['failed','error'].includes(body.status)?'错误 · ':'')+text)
  const code=body.exit_code??body.exitCode
  if(Number.isInteger(code))parts.push(code?'命令失败 · 退出码 '+code:'退出码 0')
  else if(body.status&&typeof body.status==='string'&&!text&&body.status!=='completed')parts.push(body.status)
  if(!parts.length&&emptyEvent.test(kind))return ''
  if(!parts.length&&!kind)return JSON.stringify(data,null,2)
  return parts.join('\n')||kind
}
export function logRecords(raw,truncated=false) {
  const clean=raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r\n?/g,'\n')
  const records=[]
  const lines=clean.split('\n')
  if (truncated&&lines.length>1)lines.shift()
  for(const line of lines) {
    if(!line.trim())continue
    let value=line
    if(/^\s*(?:data:\s*)?[\[{]/.test(line)) {
      try{value=eventText(JSON.parse(line.replace(/^\s*data:\s*/,'')))}catch{/* Preserve non-JSON terminal output. */}
    }
    if(value.trim()&&!emptyEvent.test(value.trim()))records.push({raw:line,value,error:errorPattern.test(value)})
  }
  return records
}
export function filterLog(raw,records,{query='',errors=false,original=false}={}) {
  const needle=query.trim().toLowerCase()
  if(original&&!errors&&!needle)return raw
  if(original&&!errors)return raw.split(/\r?\n/).filter(line=>line.toLowerCase().includes(needle)).join('\n')
  return records.filter(row=>!errors||row.error).map(row=>original?row.raw:row.value)
    .filter(line=>!needle||line.toLowerCase().includes(needle)).join('\n')
}
