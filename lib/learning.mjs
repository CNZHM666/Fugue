// Only categorical observations and counts are shared. Never export user text, paths or account ids.
export const topics={
  ui:['界面设计','Interface'],desktop:['桌面应用','Desktop'],build:['构建部署','Build & release'],
  test:['测试排错','Testing'],backend:['后端开发','Backend'],docs:['文档写作','Documentation'],
  design:['产品分析','Product analysis'],general:['通用任务','General'],
}
export const roles={work:['执行','Execution'],analysis:['分析','Analysis'],review:['复核','Review'],plan:['规划','Planning']}
export const workflows={
  single:['单步完成','Single step'],split:['分步执行','Multiple steps'],team:['分工协作','Multi-model'],
  verify:['运行测试','Run tests'],package:['构建交付','Package'],review:['独立复核','Independent review'],
}
export function topicOf(text='',fallback='general'){
  const s=String(text).replace(/^@[\w-]+(?::\S+)?\s+/,'').split('引用成果（仅供参考')[0]
  if(/(?:只|仅|先|帮我|请)?分析.{0,18}(设计|产品|权限|界面|方案|交互)|产品理念|设计方案|交互设计|product design/i.test(s))return 'design'
  if(/按钮|圆角|配色|侧栏|侧边栏|工具栏|欢迎页|选中态|下拉|导航栏|输入框|图标|布局|页面|界面|前端|字号|弹窗|样式|深色|浅色|css|react|vue|\bui\b/i.test(s))return 'ui'
  if(/打包|部署|安装包|发布版本|构建|pyinstaller|electron-forge|deploy|\bbuild\b/i.test(s))return 'build'
  if(/桌面|托盘|主窗口|任务栏|electron|webview|tauri|desktop/i.test(s))return 'desktop'
  if(/单元测试|回归|排查|报错|排错|测试|调试|debug|\btests?\b/i.test(s))return 'test'
  if(/服务端|后端|数据库|接口|鉴权|权限|调度|api\b|server\b/i.test(s))return 'backend'
  if(/文档|说明书|文案|readme|documentation/i.test(s))return 'docs'
  return Object.hasOwn(topics,fallback)?fallback:'general'
}

export function isCorrection(text=''){
  const s=String(text).trim()
  return /(?:还是|依旧|仍然|依然|又|根本).{0,12}(?:不行|错误|出错|报错|没[有生改]|无法|失败|不能|打不开|不对)|(?:你|上次|刚才|这次|之前).{0,14}(?:改错|做错|漏掉|搞错|没改|改坏|未解决)|^(?:不对|错了|重做|重新做|没解决|没有解决|回退刚才|撤销刚才)|\b(?:still (?:broken|fails?|doesn.t|not working)|you (?:missed|broke)|wrong fix|regression from)\b/i.test(s)
}
// Compare the final selection with the original recommendation, not each click.
export function selectionSource(before,after,profiles={}){
  if(!after||before===after)return ''
  const parse=token=>{
    const [agent,spec='']=(token||'').replace(/^@/,'').split(':')
    const [model,effort]=spec.split('~')
    return {protocol:profiles[agent]?.protocol||agent,model,effort}
  }
  const a=parse(before),b=parse(after)
  if(!b.model)return ''
  if(a.protocol===b.protocol&&a.model===b.model)return a.effort!==b.effort&&b.effort?'effort':''
  return a.model?'override':'manual'
}

export function recordSelection(step,source,protocol,info){
  if(!step.model||!['manual','override','explicit','effort','switch'].includes(source))return
  step.learningChoice={source,protocol,model:step.model,effort:step.effort,
    topic:topicOf(step.review?step.originalRequest||step.goalTitle:step.node.title,info.domain),level:info.level,
    role:step.review?'review':step.readOnly?'analysis':'work'}
}
export function consumeSelection(step){
  const pick=step.learningChoice
  delete step.learningChoice
  if(step.relayed||step.reassigned&&!step.manualModel||step.lastFailover)return {selection:'relay'}
  if(pick&&pick.model===step.model&&pick.effort===step.effort)return {choice:pick,selection:pick.source}
  return {selection:step.routing&&!step.routing.manual?'automatic':'inherited'}
}
export function taskPattern(title,steps){
  const text=String(title).split('引用成果（仅供参考')[0]
  const topic=topicOf(text),workflow=[]
  const work=steps.filter(s=>!s.review)
  const manual=work.filter(s=>s.learningChoice&&s.learningChoice.source!=='effort')
  if(manual.length===work.length&&work.length){
    workflow.push(work.length===1?'single':'split')
    if(new Set(manual.map(({learningChoice:c})=>keyOf(c.protocol,c.model))).size>1)workflow.push('team')
  }
  // Derive workflow hints only from user requests, never from generated plans or logs.
  if(!work.every(s=>s.readOnly)){
    const positive=text.split(/[。；\n.!?]/).filter(s=>!/(?:别|勿|不要|仅分析|只读|无需|不必|不用|禁止|不需要|\b(?:skip|without|never|no|don.t)\b)/i.test(s)).join('\n')
    if(/(?:帮我|执行|进行|完成后|运行|跑|再|并|并且|需要|记得|重新|做|补充).{0,6}(?:测试|回归)|run (?:the )?tests?/i.test(positive))workflow.push('verify')
    if(/打包|构建.{0,8}(?:exe|安装包|应用)|build (?:an? )?(?:exe|installer)/i.test(positive))workflow.push('package')
    if(/独立复核|独立审查|交叉检查|independent review/i.test(positive)||steps.some(s=>s.review&&s.learningChoice))workflow.push('review')
  }
  return {topic,workflow}
}

const day=86400000
const eligibleModel=value=>typeof value==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} ._:/+()@-]{0,159}$/u.test(value)
const keyOf=(...parts)=>JSON.stringify(parts)
const choiceKey=(kind,topic,role,level='',protocol='',model='')=>keyOf(kind,topic,role,level,protocol,model)

// One final vote per task and subject. A session retry or repeated click cannot add evidence.
export function observeRun(run,now=Date.now()){
  if(!['completed','merged'].includes(run.status)||!run.learning||run.restored||run.undone)return []
  const turns=run.snapshots||[],time=run.created
  if(!Number.isFinite(time)||time>now||time<now-180*day)return []
  const {topic,workflow=[],planner}=run.learning
  if(!Object.hasOwn(topics,topic)||!Array.isArray(workflow)||!turns.some(t=>t.outcome==='ok'))return []
  const rows=new Map()
  function add(kind,topic,role,value,level='',protocol='',model=''){
    const group=choiceKey(kind,topic,role,level,protocol,model)
    // Ambiguous multi-model choices in a single category aren't votes for either candidate.
    if(rows.has(group)&&rows.get(group)?.value!==value){rows.set(group,null);return}
    rows.set(group,{group,kind,topic,role,value,level,protocol,model,time})
  }
  function vote(pick){
    const {model,protocol,topic,role,level,effort}=pick
    if(!eligibleModel(model)||typeof protocol!=='string'||!/^[-\w]{1,64}$/.test(protocol)||!Object.hasOwn(topics,topic)||!Object.hasOwn(roles,role))return
    if(pick.source!=='effort')add('model',topic,role,keyOf(protocol,model))
    if(['low','medium','high'].includes(level)&&['low','medium','high','xhigh','max','ultra','minimal','none'].includes(effort))
      add('effort',topic,role,effort,level,protocol,model)
  }
  const bad=t=>t.selection==='relay'||t.failureSource||t.validationCorrection||t.rework||t.sessionExpired||t.outcome!=='ok'||
    t.failover||t.kind==='failover'||t.kind==='recovery'||t.adjustment||t.reassigned
  for(const [i,t] of turns.entries()){
    const pick=t.choice
    if(!pick||!['manual','override','effort','explicit','switch'].includes(pick.source)||bad(t))continue
    if(t.model!==pick.model||pick.effort&&t.effort!==pick.effort)continue
    if(turns.slice(i+1).some(next=>next.index===t.index&&(bad(next)||next.choice||next.modelSwitch||isCorrection(next.user))))continue
    vote(pick)
  }
  if(!turns.some(t=>bad(t)||isCorrection(t.user))){
    if(planner)vote({...planner,topic,role:'plan'})
    for(const action of workflow)if(Object.hasOwn(workflows,action))
      add('workflow',topic,['split','single'].includes(action)?'steps':action,action)
  }
  return [...rows.values()].filter(Boolean)
}

// No saved prompts or derived history file. Reconstruct from retained runs so undo and deletion take effect.
export function collectEvidence(runs,prefs={},now=Date.now()){
  if(prefs.choices===false)return []
  const out=[],ids=new Set()
  for(const run of [...runs].sort((a,b)=>b.created-a.created).slice(0,180)){
    if(!run.id||ids.has(run.id)||run.created<(prefs.since||0))continue
    ids.add(run.id)
    out.push(...observeRun(run,now))
  }
  return out
}

export function learnedRules(local,shared=[],controls={},prefs={},now=Date.now()){
  if(prefs.choices===false)return []
  const grouped=new Map(),rules=[]
  for(const [rows,project] of [[local,true],[shared,false]])for(const row of rows){
    const {group,time}=row
    const control=controls[group]
    if(time<=(control?.since||0)||time<(prefs.since||0)||time<now-180*day||time>now||(!project&&control?.local))continue
    if(!grouped.has(group))grouped.set(group,[])
    grouped.get(group).push({...row,project})
  }
  for(const [group,all] of grouped){
    const here=all.filter(x=>x.project)
    const samples=(prefs.projectFirst!==false&&here.length>=3?here:all).sort((a,b)=>b.time-a.time).slice(0,36)
    const tally=new Map()
    let total=0
    for(const {value,time,project} of samples){
      const weight=Math.pow(.5,(now-time)/(45*day))*(project||prefs.projectFirst===false?1:.5)
      total+=weight
      const bin=tally.get(value)||{count:0,weight:0}
      bin.count++
      bin.weight+=weight
      tally.set(value,bin)
    }
    const [value,winner]=[...tally].sort((a,b)=>b[1].weight-a[1].weight)[0]
    const first=samples[0],share=winner.weight/total
    const cross=samples.some(r=>!r.project)
    if(winner.count<(cross?5:3)||share<.6||winner.weight<1.1)continue
    const strong=winner.count>=5&&share>=.7
    rules.push({...first,value,count:winner.count,total:samples.length,cross,strong,
      score:Math.round((strong?10:4)*(cross ? .6 : 1)*Math.min(1,winner.weight/(strong?4:2))*10)/10})
  }
  for(const [group,c] of Object.entries(controls)){
    if(!c.pin&&!c.seed)continue
    const i=rules.findIndex(r=>r.group===group)
    const fixed=c.pin?{...c.pin,pinned:true,score:14,strong:true}:c.seed
    if(!c.pin){if(i<0&&fixed.time>=now-180*day)rules.push(fixed);continue}
    if(i<0)rules.push(fixed)
    else rules[i]=rules[i].value===fixed.value?{...rules[i],pinned:true,score:14,strong:true}:fixed
  }
  return rules.map(row=>({...row,muted:!!controls[row.group]?.muted,local:!!controls[row.group]?.local}))
}

export function changeRule(controls,rules,group,action,now=Date.now()){
  const rule=rules.find(x=>x.group===group)
  if(!rule)throw Error('偏好已变化，请刷新后重试。')
  const c={...controls[group]}
  switch(action){
    case 'mute':c.muted=!c.muted;break
    case 'local':
      c.local=!c.local
      if(c.local&&rule.cross)c.seed={...rule,cross:false,pinned:false}
      else delete c.seed
      break
    case 'pin':
      if(c.pin)delete c.pin
      else{c.pin=rule;c.muted=false}
      break
    case 'forget':return {...controls,[group]:{since:now}}
    default:throw Error('未知偏好操作。')
  }
  return {...controls,[group]:c}
}

export function sameSeries(model,previous){
  // Transfer a small hint only to a newer numbered release in the same named series.
  const parts=s=>/^([a-z][a-z-]*?)(\d+)(?:[.-](\d+))?(-[a-z][\w-]*)?$/i.exec(s)
  const a=parts(model),b=parts(previous)
  return !!(a&&b&&a[1]===b[1]&&a[4]===b[4]&&(+a[2]>+b[2]||+a[2]===+b[2]&&+(a[3]||0)>+(b[3]||0)))
}
export function learnedPick(resource,model,topic,role,level){
  const result={score:0,reason:''}
  if(resource.preferences?.choices===false||!model)return result
  for(const row of resource.learning||[]){
    if(row.muted||row.topic!==topic||row.role!==role)continue
    const origin=row.pinned?'已固定':row.cross?'跨项目':'本项目'
    if(row.kind==='model'){
      const [protocol,id]=JSON.parse(row.value)
      if(resource.protocol!==protocol||resource.preferences?.excludedModels?.includes((protocol+':'+id).toLowerCase()))continue
      if(id===model){
        result.score=row.score
        result.reason=origin+'同类任务手动选择 '+row.count+'/'+row.total
      }else if(row.strong&&!row.pinned&&!(resource.knownModels||resource.models)?.includes(id)&&sameSeries(model,id)){
        result.score=1.5
        result.reason='参考同系列旧版偏好'
      }
    }else if(row.kind==='effort'&&row.strong&&row.level===level&&row.model===model&&row.protocol===resource.protocol){
      result.effort=row.value
      result.effortReason=origin+'同类任务常用强度 '+row.count+'/'+row.total
    }
  }
  return result
}
export function effortChoice(base,pick,supported,level,mode,escalate){
  if(!pick?.effort||!supported?.includes(pick.effort)||level==='high'||escalate||
    mode!=='balanced'||(typeof process!=='undefined'&&process.env?.FUGUE_LOW_COST_TEST==='1'))return base
  return pick.effort
}
export function planningAdvice(rules,title){
  const topic=topicOf(title)
  const hints=[]
  for(const r of rules||[]){
    if(r.kind!=='workflow'||r.muted||r.topic!==topic||!r.strong)continue
    hints.push({
      single:'同类小任务倾向一步交付',
      split:'较复杂的同类任务倾向按依赖拆分',
      team:'有独立职责时倾向多模型协作',
      verify:'若用户要求验证，列出测试与结果',
      package:'若用户要求构建，列出产物及启动验证',
      review:'若需要复核，倾向独立复核',
    }[r.value])
  }
  return hints.length?'仅在当前要求范围内参考以下习惯。禁止额外增加操作、扩大授权或省略必要验证。'+hints.join('。'):''
}

// Closed tasks only. This reports outcomes alongside recommendations, not causal uplift.
export function learningReport(runs,prefs={},now=Date.now()){
  const report={examples:0,used:0,delivered:0,clean:0}
  if(prefs.choices===false)return report
  for(const run of [...runs].sort((a,b)=>b.created-a.created).slice(0,180)){
    if(run.created<(prefs.since||0)||run.created<now-180*day||!run.learning)continue
    const turns=run.snapshots||[]
    if(observeRun(run,now).some(r=>r.kind!=='workflow'))report.examples++
    if(!['completed','merged','failed','discarded'].includes(run.status)||
      !turns.some(t=>t.selection==='automatic'&&t.decision?.habit))continue
    report.used++
    if(run.undone||run.restored||!['completed','merged'].includes(run.status))continue
    report.delivered++
    if(!turns.some(t=>t.rework||t.adjustment||t.outcome!=='ok'||isCorrection(t.user)))report.clean++
  }
  return report
}
