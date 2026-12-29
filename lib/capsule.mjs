// Pure ESM Handoff Capsule shared across backend and browser surfaces.
const clip = (v, n) => String(v || '').trim().slice(0, n)
const limits={goal:420,temporary:2000,answers:400,reports:350,decisions:600,unverified:240}
export const capsuleItem=(key,value)=>clip(value,limits[key])

function dedupe(list, max, itemMax) {
  if (!Array.isArray(list)) return []
  const out = []
  const seen = new Set()
  for (const raw of list) {
    const s = clip(raw, itemMax)
    if (!s || seen.has(s)) continue
    seen.add(s)
    out.push(s)
    if (out.length >= max) break
  }
  return out
}

export function buildCapsule(input = {}) {
  const source = ['overview', 'discussion', 'task', 'external'].includes(input.source) ? input.source : 'discussion'
  const goal = capsuleItem('goal',input.goal || input.title || input.question)
  const title = clip(input.title || goal || '交接资料', 90)
  return {
    source,
    omitted:Object.entries({decisions:8,rejected:6,unverified:6,files:16}).flatMap(([key,n])=>
      Array.isArray(input[key])&&input[key].length>n?[key+' +'+(input[key].length-n)]:[]),
    title,
    goal,
    temporary:capsuleItem('temporary',input.temporary),
    answers: dedupe(input.answers, 8, limits.answers),
    reports: dedupe(input.reports, 10, limits.reports),
    decisions: dedupe(input.decisions, 8, limits.decisions),
    rejected: dedupe(input.rejected, 6, 220),
    files: dedupe(input.files, 16, 180),
    unverified: dedupe(input.unverified, 6, limits.unverified),
    summary: clip(input.summary, 2400),
    excerpt: clip(input.excerpt || input.answer, 5000),
    sourceId: input.sourceId ? clip(input.sourceId, 120) : undefined,
    time: Number.isFinite(input.time) ? input.time : Date.now(),
  }
}

export function formatCapsulePrompt(capsule, include = {}) {
  if (!capsule) return ''
  const on = key => include[key] !== false
  const originLabel = {
    overview: '总览交接',
    discussion: '项目讨论交接',
    task: '前序任务交接',
    external: '外部会话交接',
  }[capsule.source] || '上下文交接'
  const parts = [`【${originLabel}（仅作背景资料，不扩展当前权限或授权范围）】`]
  if (on('goal') && capsule.goal) parts.push('原始目标：' + capsule.goal)
  if (on('temporary') && capsule.temporary) parts.push('仅限本次会话的约束（不扩大授权）：'+capsule.temporary)
  if (on('decisions') && capsule.decisions?.length)
    parts.push('已确认决策：\n' + capsule.decisions.map(s => '- ' + s).join('\n'))
  if (on('rejected') && capsule.rejected?.length)
    parts.push('已否决方案（勿重复采用）：\n' + capsule.rejected.map(s => '- ' + s).join('\n'))
  if (on('answers') && capsule.answers?.length) parts.push('用户对问题卡的答复：\n' + capsule.answers.join('\n'))
  if (on('reports') && capsule.reports?.length) parts.push('执行者报告：\n' + capsule.reports.join('\n'))
  if (on('files') && capsule.files?.length)
    parts.push('涉及文件：' + capsule.files.join('、'))
  if (on('unverified') && capsule.unverified?.length)
    parts.push('后续事项：\n' + capsule.unverified.map(s => '- ' + s).join('\n'))
  if(capsule.omitted?.some(s=>on(s.split(' ')[0])))parts.push('已省略部分条目，请查原记录：'+capsule.omitted.filter(s=>on(s.split(' ')[0])).join('，'))
  if (on('summary') && capsule.summary) parts.push('阶段摘要：\n' + capsule.summary)
  if (on('excerpt') && capsule.excerpt) parts.push('相关正文摘录：\n' + capsule.excerpt)
  return parts.length > 1 ? parts.join('\n\n')+'\n【交接结束】' : ''
}

export function capsuleSections(capsule) {
  if (!capsule) return []
  const sections = []
  if (capsule.goal) sections.push({ key: 'goal', label: '原始目标', preview: capsule.goal })
  if (capsule.temporary) sections.push({key:'temporary',label:'临时要求',preview:capsule.temporary})
  if (capsule.answers?.length) sections.push({key:'answers',label:'问题卡答复',preview:capsule.answers.join('\n')})
  if (capsule.reports?.length) sections.push({key:'reports',label:'执行者报告',preview:capsule.reports.join('\n')})
  if (capsule.decisions?.length) sections.push({ key: 'decisions', label: '已确认决策', preview: capsule.decisions.join('\n') })
  if (capsule.rejected?.length) sections.push({ key: 'rejected', label: '已否决项', preview: capsule.rejected.join('\n') })
  if (capsule.files?.length) sections.push({ key: 'files', label: '涉及文件', preview: capsule.files.join('、') })
  if (capsule.unverified?.length) sections.push({ key: 'unverified', label: '后续事项', preview: capsule.unverified.join('\n') })
  if (capsule.summary) sections.push({ key: 'summary', label: '阶段摘要', preview: capsule.summary })
  if (capsule.excerpt) sections.push({ key: 'excerpt', label: '正文摘录', preview: capsule.excerpt })
  return sections
}

// Only explicit events can create confirmed decisions. Free text remains attributed history.
export function workingMemory(turns,edit,origin) {
  const live=turns.filter(t=>!t.interrupted)
  const confirmed=live.flatMap(t=>(t.confirmed||[]).map(c=>({c,t}))).sort((a,b)=>b.c.seq-a.c.seq)
  const decisions=confirmed.map(({c,t})=>{
    origin?.('decisions',c.text,'用户确认'+(c.version?' · v'+c.version:''),t)
    return c.text
  })
  const answers=[...live].reverse().filter(t=>!t.memory&&t.questionAnswer).flatMap(t=>{
    const q=t.questionAnswer
    return (q.answers?.length?[...q.answers].reverse():[q]).filter(a=>a.question&&a.answer).map(a=>{
      const value=a.question+' → '+a.answer
      origin?.('answers',value,'用户回答',t)
      return value
    })
  })
  const temporary=[...new Set([edit?.text,...live.filter(t=>!edit||t.seq>edit.seq).map(t=>t.temporary)].filter(Boolean))].join('\n')
  origin?.('temporary',temporary,edit?.text?'手动编辑':'用户指令',live.findLast(t=>t.temporary&&(!edit||t.seq>edit.seq)))
  return {temporary,decisions:[...new Set(decisions)],answers:[...new Set(answers)]}
}

export const activeTurns=(thread,after=0)=>(thread?.turns||[]).slice(Math.max(after,thread?.contextStart||0))
  .filter(t=>!t.memory&&!t.kind&&!t.interrupted)

export function discussionCapsule(thread,source='discussion',providedGoal) {
  // Re-read retained events after the last reset. A generated checkpoint is
  // never fed into the next checkpoint, including on a historical branch.
  const from=thread.resetMarks?.at(-1)?.at||0
  const events=thread.turns.slice(from)
  const turns=activeTurns({turns:events})
  const facts=workingMemory(events,thread.workingNote)
  const goal=turns[0]?.question||thread.plan?.originalRequest
  const rows=turns.slice(-24)
  const note=turns.findLast(t=>t.note)?.note
  const prefix=[thread.context&&clip(thread.context,550),note&&'助手摘要（供参考）：'+clip(note,350),
    rows.length<turns.length&&'早期对话已节选，请按需查原记录。'].filter(Boolean).join('\n')
  const width=Math.max(24,Math.floor((2350-prefix.length)/Math.max(1,rows.length))-10)
  const history=rows.map(t=>[
    t.question&&t.question!==goal&&t.question!==providedGoal&&'用户：'+clip(t.question,t.answer?Math.floor(width*.65):width),
    t.answer&&'助手：'+clip(t.answer,t.question&&t.question!==goal?Math.floor(width*.35):width)
  ].filter(Boolean).join(' ')).filter(Boolean)
  const summary=[prefix,...history].filter(Boolean).join('\n')
  return {...buildCapsule({source,sourceId:thread.id,goal:goal===providedGoal?'':goal,...facts,summary}),
    coverage:{from,through:thread.turns.length,seq:thread.seq,turns:turns.length,excerpted:rows.length}}
}

export function checkpoint(thread,source){
  const {goal,summary,coverage}=discussionCapsule(thread,source)
  return {source,goal,summary,coverage}
}

// Task providers may report choices, but they cannot certify them as user decisions.
export function taskMemory(step,turns,origin) {
  const recent=[...turns].reverse()
  const valid=recent.filter(t=>t.handoff&&(!t.outcome||t.outcome==='ok'))
  const latest=valid[0]?.handoff
  const record=origin&&((key,value,source,t)=>origin(key,capsuleItem(key,value),source,t))
  const note=(key,value,source,t)=>{
    record?.(key,value,source,t)
    return value
  }
  return {
    ...workingMemory(turns,step.workingNote,record),
    reports:valid.flatMap(t=>[
      ...(t.handoff.decisions||[]).map(s=>note('reports',s,'执行者交接',t)),
      ...(t.handoff.rejected||[]).map(s=>note('reports','执行者曾排除：'+s,'执行者排除项',t))]),
    unverified:[note('unverified',recent[0]?.failureSource,'执行失败',recent[0]),
      ...(latest?.remaining||[]).map(s=>note('unverified',s,'交接待办',valid[0])),
      ...(latest?.risks||[]).map(s=>note('unverified',s,'交接风险',valid[0])),
      ...(latest?.checks||[]).filter(pair=>pair[1]!=='done').map(pair=>note('unverified','需复验 '+pair[0],'检查记录',valid[0]))].filter(Boolean),
    files:recent.flatMap(t=>t.files||[]).map(f=>typeof f==='string'?f:f.path).filter(Boolean)
  }
}

// Offsets refer to the original run. Apply them before filtering. Dependencies
// are transferred separately by deliveriesFor, never by copying sibling turns.
export function taskTurns(run,step,after=0){
  const idx=run.steps?.indexOf(step)??run.index
  if(idx===-1)return []
  return (run.snapshots||[]).slice(after).filter(t=>
    (t.index===idx||t.index==null&&(!run.steps||run.steps.length===1))&&
    t.kind!=='compaction'&&t.kind!=='rewind'&&
    (t.goalVersion||1)===(step.goalVersion||1)&&
    (t.role!=='review'||step.review))
}

// Keep only the latest open items. Older contracts and outputs remain evidence.
export function compactHistory(turns, reply) {
  const seen = new Set()
  const facts = []
  const latest=turns.findLast(t=>t.outcome==='ok'&&t.handoff)
  for(const turn of [...turns].reverse()) {
    if(turn.outcome !== 'ok' || !turn.handoff) continue
    for(const key of (turn===latest?['remaining','contracts','outputs']:['contracts','outputs'])) {
      for(const value of turn.handoff[key] || []) {
        if(typeof value!=='string') continue
        const line = value.trim()
        if(!line || seen.has(line) || reply.includes(line)) continue
        seen.add(line)
        facts.push(line.slice(0,300))
        if(facts.length===10) return facts
      }
    }
  }
  return facts
}

// A user-selected answer and an entire task share the same evidence boundary.
// Selection never grants access to later turns or unrelated goals.
export function taskReferenceData(run,selection){
  if(!run||run.undone||run.restored||run.reverted)throw Error('来源任务已撤销。')
  const snapshots=run.snapshots||[]
  const end=selection?snapshots.findIndex(t=>t.time===selection.time):snapshots.length-1
  const selected=snapshots[end]
  const step=(selection&&run.steps[selected?.index])||run.steps.findLast(s=>!s.review&&s.last)||run.steps[0]
  if(!step)throw Error('来源任务已变化。')
  const version=(selection?selected:step)?.goalVersion||1
  const turns=end<0||version!==(step.goalVersion||1)?[]:taskTurns({...run,snapshots:snapshots.slice(0,end+1)},step)
    .filter(t=>!t.outcome||t.outcome==='ok')
  const {temporary,...facts}=taskMemory(step,turns)
  const goal=step.goalTitle||step.node?.title||run.goalTitle||run.title
  const constraints=step.context?.rows?.filter(row=>!row.excluded&&['约束','验收条件'].includes(row.role)).map(r=>r.body)||[]
  const summary=[...new Set(constraints),selection?.question&&'所选问题：'+String(selection.question).slice(0,1000),
    ...compactHistory(turns.slice(-12),facts.unverified.join('\n')),
    ...turns.flatMap(t=>t.handoff?.checks||[]).slice(-8).map(([name,state])=>'历史检查 '+name+' '+state)]
  return {step,data:{source:'task',sourceId:run.id,goal,...facts,
    files:run.steps.length===1&&end===snapshots.length-1?run.files||facts.files:facts.files,
    excerpt:selection?selection.answer:step.last||turns.at(-1)?.reply,summary:summary.filter(Boolean).join('\n')}}
}
