// Only an explicit assignment at a line boundary can bind a model.
// Only bind a known, unambiguous name in a line-leading delegation.
function delegation(line, agents, options) {
  const match = /^((?:[-*+]\s+|\d+[.)、]\s*)?)(?:请)?(?:让|用|使用)?\s*([a-z\d][\w./:-]*(?:[ \t]+[\w./:-]+)??)(?:\s*(?:思考强度)?(极低|低|中|高|超高|最大|极致|high|medium|low|xhigh|max)(?:强度|思考)?)?\s*负责[：:\s]*(.+)$/i.exec(line)
  if (!match) return line
  const name = match[2].toLowerCase().trim()
  const level = match[3]?.toLowerCase()
  const effort = ({极低:'minimal',低:'low',中:'medium',高:'high',超高:'xhigh',最大:'max',极致:'ultra'})[level] || level
  const found = new Set()
  for (const agent of agents) {
    const aliases = [agent.toLowerCase()]
    if(agent==='claude') aliases.push('claude code')
    if(agent==='antigravity') aliases.push('agy')
    if(!effort && aliases.includes(name)) found.add('@'+agent)
    for (const m of options?.[agent]?.models || []) {
      if (!m.id) continue
      const id = m.id.toLowerCase()
      if (name!==id && !aliases.some(a=>name===a+' '+id || name===a+':'+id)) continue
      if (effort && !m.efforts?.includes(effort)) continue
      found.add('@'+agent+':'+encodeURIComponent(m.id)+(effort?'~'+effort:''))
    }
  }
  return found.size===1 ? match[1]+[...found][0]+' '+match[4] : line
}


// Keep model selection independent from workspace access and prompt length.
export function launchMode(settings, text='', workspaceWrite=false){
  if(workspaceWrite || /^(?:请|帮我)?(?:手动编排|直接执行|直接运行)(?:[：:\s]|$)/.test(text))return 'direct'
  return settings?.launchMode==='direct'?'direct':'plan'
}

export function explicitPlan(text,agents,options){
  const lines=text.trim().split(/\r?\n/)
  let heading='',current,fence
  const steps=[]
  if(/^#\s+/.test(lines[0]))heading=lines.shift().replace(/^#\s+/,'')
  for(const line of lines){
    const trimmed=line.trim()
    if(!trimmed)continue
    const marker=/^(`{3,}|~{3,})/.exec(trimmed)?.[1]
    if(marker)fence=fence===marker?null:fence||marker
    const m=!marker&&!fence&&/^(?:[-*+]\s+|\d+[.)、]\s*)?@([\w.-]+)(?::([^\s<>]+))?(?:\s+(.+))?$/u.exec(delegation(trimmed,agents,options))
    if(m){
      const alias=m[1]==='agy'?'antigravity':m[1]
      let token='@'+alias+(m[2]?':'+m[2]:'')
      let body=m[3]||''
      if(!agents.includes(alias)){
        const match=delegation(trimmed.slice(1)+' 负责 内容',agents,options)
        if(!match.startsWith('@'))throw Error('未找到唯一的模型或账号，请通过 @ 选择')
        token=match.split(' ')[0]
        body=''
      }
      current={assignment:token,lines:[]}
      steps.push(current)
      if(body)current.lines.push(body)
    }else{
      if(!current){
        current={assignment:'',lines:[]}
        steps.push(current)
      }
      current.lines.push(line)
    }
  }
  if(!steps.some(s=>s.assignment))return
  const entries=steps.map(({assignment,lines})=>{
    const body=lines.join('\n').trim()
    const parts=lines.flatMap(line=>line.trim().match(/[\s\S]{1,245}/gu)||[]).map(p=>p.trim().replace(/^@/,'＠').replaceAll('<!--','＜!--')).filter(Boolean)
    return {assignment,body,title:parts.shift()||'',depth:0,hint:{workItems:parts}}
  })
  return {steps:entries,title:heading||entries.map(s=>s.title).join('；').slice(0,320),
    ready:entries.every(s=>s.assignment&&s.title&&!/(?:^|\s)@[\w-]+(?::\S+)?\s/.test(s.title))}
}
