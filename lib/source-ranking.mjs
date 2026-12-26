// Rank only within the bounded, access-checked window supplied by projectReader.
// Keep pagination deterministic even when the caller has already seen some hits.
const implementation=/\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rs|java|kt|c|cc|cpp|h|cs|rb|php|swift|sql|dart|scala|sh|ps1|toml|ya?ml|json)$/i
const example=/(?:^|\/)(?:__tests__|tests?|fixtures?|examples?|benchmarks?)(?:\/|$)|\.(?:test|spec)\./i
const declaration=/^\s*(?:(?:export|default|public|private|static|async|pub|abstract|final|declare)\s+)*(?:function|def|fn|func|class|interface|enum|type|const|let|var|struct|trait|import|module)\s+|^\s*["']?[\w.-]+["']?\s*[:=]/
const weight=file=>example.test(file)?0:implementation.test(file)?5:1
const compare=(a,b)=>b.score-a.score||a.order-b.order||a.line-b.line

// Follow a named control from its declaration to the labelled call that
// contains it, then up to two enclosing declarations in this same file.
// Only accept unambiguous bindings. Never chase imports or evaluate code.
const binding=/^\s*(?:export\s+)?(?:const|let|var)\s+([a-zA-Z_]\w*)\s*=\s*[\w.]+\(\s*/
const label=/['"][^'"\r\n]{2,64}['"]/
const invocation=/^\s*[\w.]+\(\s*([a-zA-Z_]\w*)\s*,/
export function relatedLines(lines,n){
  const anchor=lines[n-1]
  const name=anchor?.match(binding)?.[1]
  if(!name||!label.test(anchor)||anchor.length>700||lines.length>20000)return []
  const declarations=new Map()
  let use,save
  for(let i=0;i<lines.length;i++){
    const row=lines[i]
    if(row.length>700)continue
    const id=row.match(binding)?.[1]
    if(id)declarations.set(id,declarations.has(id)?0:i+1)
    if(i<n||i>n+80||!row.includes(name))continue
    const match=row.match(invocation)
    if(!use&&match&&label.test(row)&&row.slice(match[0].length).split(',').some(a=>a.trim()===name)){
      use={line:i+1,parent:match[1]}
    }
    if(!save&&row.includes(name+':')&&row.split(name).length>2)save=i+1
  }
  if(!use||declarations.get(name)!==n)return []
  const result=[use.line]
  let id=use.parent
  for(let depth=0;depth<2;depth++){
    const line=declarations.get(id)
    if(!line||line>=n||result.includes(line)||!label.test(lines[line-1]))break
    result.push(line)
    id=lines[line-1].replace(binding,'').match(/^([a-zA-Z_]\w*)\s*,/)?.[1]
  }
  if(save&&save!==use.line)result.push(save)
  return result
}

export function rankedSearch(files,terms){
  const buckets=terms.map(()=>[])
  let order=0
  for(const {file,data} of files){
    const local=terms.map(()=>[])
    const base=weight(file)
    order++
    for(const [i,line] of data.text.split(/\r?\n/).entries()){
      const lower=line.toLowerCase()
      for(const [t,term] of terms.entries()){
        const j=lower.indexOf(term)
        if(j<0)continue
        const exact=!/[\w$]/.test(line[j-1]||'')&&!/[\w$]/.test(line[j+term.length]||'')
        const defines=lower.match(binding)?.[1]===term
        const score=base+(exact?3:0)+(defines?8:declaration.test(line)&&j<100?4:0)+
          (line.trim().toLowerCase()===term?3:0)+(line.length<250?1:0)
        const list=local[t]
        if(list.length===5&&list[4].score>=score)continue
        list.push({file,data,line:i+1,text:line.slice(Math.max(0,j-70),j+Math.max(160,term.length)),score,order})
        list.sort(compare)
        if(list.length>5)list.pop()
      }
    }
    local.forEach((list,t)=>buckets[t].push(...list))
  }
  const hits=[],seen=new Set()
  for(const bucket of buckets)bucket.sort(compare)
  for(let i=0;i<Math.max(...buckets.map(b=>b.length));i++){
    for(const bucket of buckets){
      const hit=bucket[i]
      if(!hit)continue
      const id=hit.order+':'+hit.line
      if(!seen.has(id)){seen.add(id);hits.push(hit)}
    }
  }
  return hits
}

// A task can contain quoted labels, identifiers, or phrases without word
// boundaries. Match literals only. A single short fragment is too ambiguous.
function signals(text){
  const phrases=new Set(),pairs=new Set(),symbols=new Set()
  for(const [word] of text.slice(0,2400).matchAll(/[\p{Script=Han}]{2,}|[a-zA-Z_$][\w$]{3,79}/gu)){
    if(/^[a-zA-Z_$]/.test(word)){
      if(/[_$]|[a-z][A-Z]/.test(word))symbols.add(word.toLowerCase())
      continue
    }
    for(let i=0;i+1<word.length;i++){
      pairs.add(word.slice(i,i+2))
      if(i+4<=word.length)phrases.add(word.slice(i,i+4))
    }
  }
  for(const m of text.slice(0,2400).matchAll(/[\x60“「"]([^“”「」"\x60\r\n]{4,64})[\x60”」"]/g))symbols.add(m[1].toLowerCase())
  return {phrases,pairs,symbols:[...symbols].slice(0,12)}
}

// Keep references, never cached excerpts, outside the reader. Prefer different
// parts of the task over multiple mentions of the same label in the same file.
export function evidenceCandidates(text,scan){
  const {symbols,phrases,pairs}=signals(text)
  if(!symbols.length&&!phrases.size)return []
  const candidates=[],frequency=new Map()
  for(const {file,data,previous} of scan(file=>implementation.test(file)&&!example.test(file)&&!/^scripts\//.test(file))){
    const best=[],vocabulary=new Set()
    for(const [i,raw] of data.text.split(/\r?\n/).entries()){
      const line=raw.trim()
      if(line.length<4||line.length>700||/^\/[/*]/.test(line))continue
      const inherited=!!previous?.includes(i+1)
      if(previous&&!inherited)continue
      const lower=line.toLowerCase()
      const words=symbols.filter(t=>lower.includes(t))
      const strong=new Set(words),weak=new Set()
      for(const [span] of line.matchAll(/[\p{Script=Han}]{2,}/gu)){
        for(let k=0;k+1<span.length;k++){
          const short=span.slice(k,k+2)
          if(pairs.has(short))weak.add(short)
          const long=span.slice(k,k+4)
          if(phrases.has(long))strong.add(long)
        }
      }
      for(const word of weak)vocabulary.add(word)
      const definition=declaration.test(line)
      const names=new Set(line.match(/\b[a-z]\w*_[a-z]\w+\b/g)||[])
      // Prefer a literal UI label bound to a setting, or a list of named
      // symbols, over incidental phrases inside prose and error messages.
      const label=definition&&/['"][\p{Script=Han}]{2,20}(?:\s|\(|['"])/u.test(line)
      const boundLabel=label&&/^\s*(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*\w+\(/.test(line)
      if(!words.length&&!label&&!inherited&&names.size<2&&(!strong.size||!definition))continue
      if(!strong.size&&(weak.size<4||names.size<2)||!words.length&&line.length>300)continue
      const score=words.length*8+Number(!!strong.size)*2+
        (definition?2:0)+(boundLabel?8:label?2:0)+(inherited?4:0)+(text.includes(file)?5:0)+Math.min(6,names.size*2)
      best.push({file,data,line:i+1,score,weak,keys:words.length?words:strong.size?[...strong]:[...weak]})
    }
    for(const key of vocabulary)frequency.set(key,(frequency.get(key)||0)+1)
    candidates.push(...best.sort((a,b)=>b.score-a.score).slice(0,8))
  }
  for(const hit of candidates){
    for(const key of hit.weak)hit.score+=4/Math.sqrt(frequency.get(key))
  }
  const picked=[],covered=new Set()
  for(const hit of candidates.sort((a,b)=>b.score-a.score)){
    if(hit.score<10||hit.keys.every(k=>covered.has(k))||picked.some(h=>h.file===hit.file))continue
    picked.push(hit)
    for(const key of hit.keys)covered.add(key)
    if(picked.length===3)break
  }
  return picked
}
