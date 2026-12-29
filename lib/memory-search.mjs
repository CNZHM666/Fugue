// Shared lexical matching for optional project context and on-demand recall.
const segmenter=new Intl.Segmenter('zh',{granularity:'word'})
export function tokenize(text) {
  const s = String(text || '').toLowerCase().replaceAll('\\','/').replace(/(^|\s)\.\//g,'$1')
  const tokens = new Set()
  for(const item of segmenter.segment(s)){
    if(item.isWordLike && item.segment.length>1 && /\p{Script=Han}/u.test(item.segment))tokens.add(item.segment)
  }
  for (const m of s.matchAll(/[a-z0-9_./-]{2,}/g)) {
    const term=m[0].replace(/[.]+$/,'')
    if(term.length<2)continue
    tokens.add(term)
    if(term.includes('/'))tokens.add(term.split('/').at(-1))
    for(const part of term.split(/[/_-]/))if(part.length>=3)tokens.add(part)
  }
  for (const seg of s.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const chunk = seg[0]
    tokens.add(chunk)
    for (let i = 0; i < chunk.length - 1; i++) tokens.add(chunk.slice(i, i + 2))
  }
  for(const tok of ['项目','修改','调整','一下','优化','使用','需要','当前','这个','之前','任务','实现','检查','功能','处理','问题','文件','代码','请帮','帮我','一下子','test','src'])tokens.delete(tok)
  return tokens
}

export function relevance(terms,title,body,files=[]){
  const words=tokenize([title,body,...files].join('\n'))
  const name=String(title||'').toLowerCase()
  let score=0
  for(const file of files){
    const path=file.toLowerCase().replaceAll('\\','/').replace(/^\.\//,'')
    score=Math.max(score,terms.has(path)?10:terms.has(path.split('/').at(-1))?6:0)
  }
  for(const term of terms){
    if(words.has(term))score+=(name.includes(term)?2.5:1)*(term.length>=4?1.5:1)
  }
  return score
}

export function knowledgeEntry(item){
  if(!item?.id||item.archived||item.attachment||!['决策','约束'].includes(item.type)||typeof item.body!=='string')return
  return {id:'knowledge:'+item.id,origin:'knowledge',source:item.source,kind:item.type==='决策'?'decision':'constraint',
    title:item.name,summary:item.body.slice(0,12000),status:'active',at:Number.isFinite(item.time)?item.time:0,
    version:String(item.version),verified:false}
}

const DAY_MS=86400000
export function rankMemories(filtered,query,limit=filtered.length){
  const now=Date.now()
  const q = String(query || '').trim()
  if (!q) {
    return filtered.slice().sort((a,b)=>b.at-a.at).slice(0, limit).map(e => ({ ...e, score: 1 }))
  }
  const qTokens = tokenize(q)
  const scored = []
  for (const e of filtered) {
    const titleText = e.title || ''
    const bodyText = [
      ...(e.reports || []),
      e.version,
      ...(e.decisions || []),
      ...(e.contracts || []),
      ...(e.rejected || []),
      ...(e.risks || []),
      e.summary || '',
    ].join('\n')
    const hits=relevance(qTokens,titleText,bodyText,e.files)
    if (!hits) continue
    const ageDays = Math.max(0, (now - (e.at || now)) / DAY_MS)
    const recency = Math.exp(-ageDays / 60)
    const kindWeight = e.kind === 'decision' ? 1.35 : e.status === 'merged' || e.status === 'completed' ? 1.2 : 1
    scored.push({ ...e, score: Number((hits * (0.65 + 0.35 * recency) * kindWeight).toFixed(2)) })
  }
  return scored.sort((a, b) => b.score - a.score || (b.at || 0) - (a.at || 0)).slice(0, limit)
}
