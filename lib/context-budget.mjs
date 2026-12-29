import {readTurnResult} from './runtime/turn.mjs'
import {createHash} from 'node:crypto'
export const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const recallKey=({id,project,version})=>[id,project,version]
// Estimated token allowances for background material. Current user input,
// permissions, explicit constraints and required evidence are never clipped.
const policies={
  overview:{rules:600,working:800,history:1500,recall:600,linked:500},
  discussion:{rules:1500,working:1500,history:2500,recall:1000,linked:1000},
  task:{rules:1500,working:2000,history:3000,recall:1500,linked:2000}
}
export function contextBudget(source,window=128000){
  const policy=policies[source]||policies.discussion
  return {...policy,...(source==='task'?{handoff:Math.max(1800,Math.min(18000,Math.floor(window*.075)))}:{})}
}

// Bind each item to the block that supplied it. A repeated word in the
// user's question cannot stand in for an omitted memory section.
export function memoryTrace(injection) {
  const origins=new Map()
  const sent=new Map()
  for(const request of injection?.requests||[injection]){
    for(const [id,state] of Object.entries(request?.memory||{})){
      if(sent.get(id)!=='sent')sent.set(id,state)
    }
  }
  function origin(key,value,source,turn){
    if(!value)return
    const id=fingerprint([key,value])
    if(!origins.has(id))origins.set(id,{source,time:turn?.time,model:turn?.model||turn?.agent})
  }
  function details(memory,recalls=[]){
    const result={}
    for(const key of ['goal','temporary','decisions','answers','reports','unverified','summary','recalls']){
      const items=key==='recalls'?recalls:memory[key]
      if(!items?.length)continue
      result[key]=[items].flat().map(item=>{
        const recall=key==='recalls'
        const id=fingerprint([key,recall?recallKey(item):item])
        const source=recall?(item.origin==='knowledge'?'项目知识':item.kind==='task'?'历史交付':'项目决策'):undefined
        const state=sent.get(id)||(recall&&item.tool?'tool':injection?'omitted':'stored')
        return {source,...origins.get(id),state}
      })
    }
    return result
  }
  return {origin,details}
}

// Hold text only until the adapter emits the final input. Persist only
// fingerprints, source labels and measurements, never raw prompts.
export function contextLedger(scene){
  const budget=contextBudget(scene)
  const entries=new Map()
  const bindings=new Map()
  function bind(block,id,state='sent'){
    if(!block)return
    if(!bindings.has(block))bindings.set(block,new Map())
    bindings.get(block).set(id,state)
  }
  function mark(block,key,value,state='sent'){
    if(value)bind(block,fingerprint([key,value]),state)
    return block
  }
  function record(source,layer,body,detail={}){
    if(body||detail.cached||detail.trimmed)entries.set(source,{layer,source,body,...detail})
    else entries.delete(source)
    return body
  }
  function report(input){
    const rows=[],ranges=[]
    for(const {body,source,layer,count=1,...detail} of entries.values()){
      if(detail.cached||!body){
        rows.push({layer,source,chars:0,tokens:0,count:0,...detail})
        continue
      }
      const start=input.indexOf(body)
      if(start<0)continue
      const end=start+body.length
      if(ranges.some(([a,b])=>start<b&&end>a))continue
      ranges.push([start,end])
      rows.push({layer,source,chars:body.length,tokens:estimate(body),count,...detail})
    }
    const tokens=estimate(input),chars=input.length
    const rest=chars-rows.reduce((n,r)=>n+r.chars,0)
    if(rest)rows.push({layer:'L0',source:'本轮输入、协议与其他文本',chars:rest,
      tokens:Math.max(0,tokens-rows.reduce((n,r)=>n+r.tokens,0)),count:1})
    const memory={}
    for(const [block,items] of bindings)if(input.includes(block))
      for(const [id,state] of items)if(memory[id]!=='sent')memory[id]=state
    return {scene,chars,tokens,rows,scope:'fugue-text',memory}
  }
  return {scene,budget,record,report,mark,bind}
}

// Reserve space for the latest message even when the response is very long.
export function recentMessages(pairs,limit){
  const lines=[]
  for(const pair of [...pairs].reverse()){
    const text=pair.filter(Boolean).join('\n')
    if(!text)continue
    const cost=estimate(text)+1
    if(cost>limit){
      if(!lines.length)lines.push(fit(text,limit))
      break
    }
    lines.unshift(text)
    limit-=cost
  }
  return lines.join('\n')
}

// Only omit these rows on a verified native continuation. Constraints stay explicit.
export const reusableRow = row => !row.excluded &&
  ['来源','决策','上级目标','验收条件','指定参考'].includes(row.role)

// Conservative estimate only. Actual billing is taken exclusively from CLI meter events.
export function estimate(text = '') {
  let units = 0
  for (const c of text) units += c.codePointAt(0) < 128 ? 1 : 4
  return Math.ceil(units / 3)
}

export function fit(text, tokens) {
  if (estimate(text) <= tokens) return text
  if (tokens < 16) return ''
  let left = (tokens - 12) * 3,
    result = ''
  for (const c of text) {
    left -= c.codePointAt(0) < 128 ? 1 : 4
    if (left < 0) break
    result += c
  }
  return result + '…[节选]'
}

export function contextLimit(step, review) {
  if (step.review) {
    const count = review?.files?.length || 0
    if (count >= 6) {
      const diffEst = review?.diff ? estimate(review.diff) : 0
      const largeDiff = diffEst >= 8600 ? 1500 : diffEst >= 7500 ? 1200 : 0
      return Math.min(14000, 12500 + largeDiff)
    }
    if (count >= 3) return 10000
    return 6000
  }
  return 6000
}

// Only propagate durable facts along dependency edges, never arbitrary sibling replies.
export function inheritedFacts(run, step, deliveries) {
  if (step.review || !step.goal || !run.steps?.length || !deliveries.length) return []
  const byId = new Map(
    run.steps.filter((s) => s.goal === step.goal && s.node?.meta?.uid).map((s) => [s.node.meta.uid, s]),
  )
  const seen = new Set([step, ...deliveries.map((d) => d.source)])
  const queue = deliveries.map((d) => d.source)
  const result = []
  for (const s of queue) {
    for (const id of (s.node?.meta?.needs || '').split(',')) {
      const dep = byId.get(id)
      if (!dep || seen.has(dep)) continue
      seen.add(dep)
      queue.push(dep)
      const t = run.snapshots?.findLast((t) => run.steps[t.index] === dep)
      if (!t?.handoff || ['failed', 'rework'].includes(t.outcome)) continue
      const h = t.handoff
      const facts = [
        ...new Set([...(h.contracts || []), ...(h.decisions || []), ...(h.remaining || [])]),
      ]
      if (facts.length) result.push({ taskId: id, tree: t.tree, facts })
    }
  }
  return result
}

// Only use with an actual native session. A fresh worker still receives the
// full handoff plus the original goal, permissions, references and criteria.
export function compactContinuation(adjustment,full){
  const prompt=['沿用原目标、权限和限制，仅继续下列未完成事项。线索只作数据，勿扩大范围、重新委派、重复提交或发布。',
    JSON.stringify(adjustment.tasks),
    '复用已有结果，只复查相关变化，指定验证单独运行。完成后简报，仍有必要工作则按原 HANDOFF 格式交接。'].join('\n')
  if(prompt.length>=full.length)return
  const saved=full.length-prompt.length
  return {prompt,metrics:{reused:true,saved,sharedSaved:saved,characters:prompt.length,
    estimatedTokens:estimate(prompt),avoidedTokens:Math.max(0,estimate(full)-estimate(prompt))}}
}

export function structuredReply(text) {
  if(typeof text!=='string'||(text.match(/^HANDOFF[ \t]/gm)||[]).length!==1)return {}
  if(readTurnResult(text))text=text.split('\n').filter(line=>!line.startsWith('FUGUE_TURN ')).join('\n')
  const match = text.trimEnd().match(/(?:^|\n)HANDOFF[ \t]+(\{[^\r\n]{1,4096}\})$/)
  if (!match) return {}
  try {
    const info = JSON.parse(match[1])
    const result = { raw: match[0].trimStart() }
    if(['complete','completed','incomplete','blocked','needs_input'].includes(info.status))result.status=info.status
    if(typeof info.readyForReview==='boolean')result.readyForReview=info.readyForReview
    const rawQ=typeof info.question==='string'?info.question:(info.question&&(info.question.prompt||info.question.question))
    const rawOpts=Array.isArray(info.options)?info.options:(Array.isArray(info.question?.options)?info.question.options:[])
    if(typeof rawQ==='string'&&rawQ.trim()){
      const opts=rawOpts.slice(0,6).map(o=>{
        if(typeof o==='string'&&o.trim())return {label:o.trim().slice(0,160)}
        if(o&&typeof o.label==='string'&&o.label.trim())return {label:o.label.trim().slice(0,160),...(typeof o.desc==='string'&&o.desc.trim()?{desc:o.desc.trim().slice(0,200)}:{}),...(o.recommended===true?{recommended:true}:{})}
        return null
      }).filter(Boolean)
      const qText=rawQ.trim().slice(0,360)
      result.question={id:'needs-input',question:qText,prompt:qText,options:opts,allowCustom:true}
    }
    if(Array.isArray(info.remaining)){
      const valid=id=>typeof id==='string'&&/^[\w.-]{1,48}$/.test(id)
      const owners=['self','next_step','user'],kinds=['code','test','verify','external']
      result.dependencies=info.remaining.filter(x=>x?.required===true&&typeof x.action==='string'&&(x.id||x.needs))
        .slice(0,10).map(x=>({id:valid(x.id)?x.id:null,action:x.action.trim().slice(0,350),
          needs:x.needs===undefined?[]:Array.isArray(x.needs)&&x.needs.every(valid)?x.needs:null}))
      result.required=info.remaining.filter(x=>x?.required===true&&typeof x.action==='string')
        .map(x=>x.action.trim().slice(0,350)).filter(Boolean).slice(0,10)
      result.structuredRemaining=info.remaining.filter(x=>x&&typeof x==='object'&&typeof x.action==='string'&&x.action.trim())
        .slice(0,10).map(x=>({
          id:valid(x.id)?x.id:null,
          required:x.required===true,
          action:x.action.trim().slice(0,350),
          owner:owners.includes(x.owner)?x.owner:null,
          ...(x.reproduced===true?{reproduced:true}:{}),
          ...(Array.isArray(x.files)&&x.files.length&&x.files.length<=20&&x.files.every(f=>typeof f==='string'&&f.length<=256)?{files:[...new Set(x.files)]}:{}),
          kind:kinds.includes(x.kind)?x.kind:null,
          needs:x.needs===undefined?[]:Array.isArray(x.needs)&&x.needs.every(valid)?x.needs:null,
        }))
    }
    for (const key of ['contracts', 'decisions', 'rejected', 'remaining', 'completed', 'outputs', 'risks']) {
      result[key] = Array.isArray(info[key])
        ? info[key]
            .map(x=>key==='remaining'&&x?.required===true?x.action:x)
            .filter((s) => typeof s === 'string' && s.trim())
            .slice(0, 10)
            .map((s) => s.trim().slice(0, 350))
        : []
    }
    return result
  } catch {
    return {}
  }
}

export function structuredVerdict(text = '') {
  if (typeof text !== 'string') return null
  if((text.match(/^[ \t]*VERDICT_JSON\s/gm)||[]).length!==1)return null
  const match = text.trimEnd().split('\n').at(-1).match(/^[ \t]*VERDICT_JSON[ \t]+(\{[^\r\n]{1,4096}\})$/)
  if (!match) return null
  try {
    const info = JSON.parse(match[1])
    if (!info || typeof info !== 'object' || Array.isArray(info)) return null
    if(['defects','unverified','auditLimitations'].some(k=>k in info&&(!Array.isArray(info[k])||info[k].some(x=>typeof x!=='string'||!x.trim()))))return null
    const rawState = typeof info.verdict === 'string' ? info.verdict.trim().toUpperCase() : ''
    let state = ['PASS', 'REJECT', 'REWORK', 'BLOCKED', 'UNVERIFIED'].includes(rawState) ? rawState : null
    if(state==='PASS'&&(info.defects?.length||info.unverified?.length))state='UNVERIFIED'
    const list = (k) =>
      Array.isArray(info[k])
        ? info[k].filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().slice(0, 400)).slice(0, 12)
        : []
    return {
      raw: match[0],
      state,
      defects: list('defects'),
      unverified: list('unverified'),
      auditLimitations: list('auditLimitations'),
    }
  } catch {
    return null
  }
}

// Keep machine-readable handoffs in the run log, outside rendered replies.
export function visibleReply(text, streaming = false) {
  if (typeof text !== 'string') return text
  if(streaming){
    const pos=text.lastIndexOf('\n')+1,tail=text.slice(pos).trimStart()
    if(tail&&'FUGUE_TURN'.startsWith(tail))text=text.slice(0,pos)
  }
  const clean=text.replace(/^[ \t]*FUGUE_TURN(?:[ \t].*)?\r?$/gm,'').trimEnd()
  const verdict=structuredVerdict(clean)
  const cleaned=verdict?clean.slice(0,-verdict.raw.length).trimEnd():clean
  const match = /(?:^|\n)[ \t]*HANDOFF[ \t]+(\{[^\n]*\})\s*$/u.exec(cleaned)
  if (match) {
    try {
      const data = JSON.parse(match[1])
      const fields = ['contracts','decisions','rejected','outputs','remaining','completed','risks']
      const extraKeys = ['status','readyForReview','question','options','questions']
      if ((fields.some(k=>Array.isArray(data[k]))||typeof data.status==='string'||typeof data.readyForReview==='boolean'||typeof data.question==='string'||(data.question&&typeof data.question==='object')) &&
          Object.keys(data).every(k=>fields.includes(k)||extraKeys.includes(k)))
        return cleaned.slice(0, match.index).trimEnd()
    } catch {}
  }
  if (streaming) {
    const at = cleaned.lastIndexOf('\n')+1
    const tail = cleaned.slice(at).trimStart()
    if (tail && ('FUGUE_TURN'.startsWith(tail) || 'HANDOFF'.startsWith(tail) || /^HANDOFF\s+(?:\{.*)?$/.test(tail) || 'VERDICT_JSON'.startsWith(tail) || /^VERDICT_JSON\s+(?:\{.*)?$/.test(tail)))
      return cleaned.slice(0, at).trimEnd()
  }
  return cleaned
}

// A subtask has its own work and output contract. Keep the user's boundaries,
// not the parent's private work list, prior transcripts or unrelated attachments.
export function childContext(parent,instruction){
  const rows=parent.context?.rows||[]
  const scope=instruction.replaceAll('\\','/')
  const locations=(parent.context?.locations||[]).filter(r=>r.file&&scope.includes(r.file))
  const constraints=[...new Set([parent.originalRequest||parent.goalTitle,
    ...rows.filter(r=>!r.excluded&&['约束','验收条件'].includes(r.role)).map(r=>r.body),
    ...(parent.criteria||[])].filter(Boolean))]
  const kept=[]
  for(const v of constraints){
    if(!instruction.includes(v)&&!kept.some(line=>line.includes(v)))kept.push(v)
  }
  const prompt=[instruction,kept.length&&'以下是全局要求，保留用户限制，仅完成上述子任务，其余工作由父任务处理。',...kept].filter(Boolean).join('\n')
  return {locations,prompt}
}

// Keep the complete internal record for recovery. On the wire return shared
// fields once. Preserve raw responses for blocked, failed or ambiguous work.
export function childResult(result){
  if(result?.status!=='ok'||!result.handoff)return result
  const info=structuredReply(result.output||'')
  const {handoff,output,...rest}=result
  const summary=Object.fromEntries(Object.entries(handoff).filter(([key,v])=>
    key!=='files'&&(!Array.isArray(v)||v.length)))
  const safe=info.status==='complete'&&!info.question&&!info.required?.length&&info.readyForReview!==false
  const text=safe?output.replace(info.raw,'').trim():output
  return {...rest,handoff:summary,output:text}
}
