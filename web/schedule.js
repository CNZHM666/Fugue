export const units='日一二三四五六'
export const weekOrder=[1,2,3,4,5,6,0]
export const WORKDAYS=[1,2,3,4,5]

export const INTERVAL_HOURS=[2,4,6,12]

export function parseRoutine(text){
  const intervalMatch=/^(?:请|帮我|请帮我)?(?:设置)?每隔?\s*(2|4|6|12)\s*小时[\s，,:：]*(.*)$/s.exec(text.trim())
  if(intervalMatch){
    return {hour:0,minute:0,day:null,intervalHours:Number(intervalMatch[1]),goal:intervalMatch[2].trim(),continuous:false}
  }
  const m=/^(?:请|帮我|请帮我)?(?:设置)?(持续目标|工作日|每天|每日|每周[一二三四五六日天])(?:\s*(上午|早上|晚上|下午|中午)?\s*([0-9]{1,2}|[零一二三四五六七八九十两]{1,3})(?:[点时:：])(?:(\d{1,2})分?|半)?)?[\s，,:：]*(.*)$/s.exec(text.trim())
  if(!m)return null
  let hour=9
  if(m[3]){
    const t=m[3].replace('两','二'),digit=c=>Math.max(0,'零一二三四五六七八九'.indexOf(c))
    hour=/^\d+$/.test(t)?Number(t):t.includes('十')?(digit(t.split('十')[0])||1)*10+digit(t.split('十')[1]):digit(t)
    if(['晚上','下午','中午'].includes(m[2])&&hour<12)hour+=12
  }
  return {hour,minute:m[4]?+m[4]:m[0].includes('点半')?30:0,day:m[1].startsWith('每周')?units.indexOf(m[1].at(-1).replace('天','日')):null,...(m[1]==='工作日'?{days:[...WORKDAYS]}:{}),goal:m[5].trim(),continuous:m[1]==='持续目标'}
}

export function formatRoutineCycle(item){
  if(Number.isInteger(item.intervalHours)&&item.intervalHours>0)return `每 ${item.intervalHours} 小时`
  const timeStr=[item.hour??9,item.minute??0].map(n=>String(n).padStart(2,'0')).join(':')
  if(Array.isArray(item.days)&&item.days.length){
    const s=[...new Set(item.days)].sort((a,b)=>a-b)
    if(s.length===7)return '每天 '+timeStr
    if(s.length===5&&WORKDAYS.every((d,i)=>s[i]===d))return '工作日 '+timeStr
    if(s.length===2&&s[0]===0&&s[1]===6)return '周末 '+timeStr
    if(s.length===1)return '每周'+units[s[0]]+' '+timeStr
    const ordered=weekOrder.filter(d=>s.includes(d))
    return '周'+ordered.map(d=>units[d]).join('、')+' '+timeStr
  }
  if(item.day!==null&&item.day!==undefined)return '每周'+units[item.day]+' '+timeStr
  return '每天 '+timeStr
}



const AI_GOAL_RE=/(?:pr\b|pull\s*request|issue|议题|更新日志|changelog|release|周报|回顾|早报|早间|漏洞|依赖|audit|outdated|安全|体检|分析|总结|梳理|复核|审查|排查|隐患|代码|\bai\b)/i
export function scheduleRequest(value,previous){
  const text=value.trim()
  if(/[?？]$/.test(text))return
  const raw=previous?text.replace(/^(?:请|帮我)?(?:时间)?(?:改成|改为|调整为|换成|调到|改到)\s*/,''):text
  const timeOnly=previous&&/^(上午|早上|晚上|下午|中午)?[0-9零一二三四五六七八九十两]+[点时:：]/.test(raw)
  const spec=parseRoutine(timeOnly?'每天'+raw:raw)
  if(!spec)return
  if(timeOnly){
    spec.day=previous.day
    spec.days=previous.days
  }
  if(previous&&!/[点时:：]/.test(raw.split(/\s*检查/)[0])){
    spec.hour=previous.hour
    spec.minute=previous.minute
  }
  spec.goal=spec.goal||previous?.goal||''
  spec.continuous=spec.continuous||!!previous?.continuous
  const forceLocal=/仅本地|不调用模型|关闭\s*ai/i.test(text)
  const ai=forceLocal?false:(previous?.ai ?? (spec.continuous || AI_GOAL_RE.test(spec.goal)))
  return {...spec,ai,limit:previous?.limit||7,budget:previous?.budget||30000,compareLast:previous?.compareLast!==false}
}

export function scheduleDescription(spec){
  return ['**'+formatRoutineCycle(spec)+' · 定时巡检**',spec.goal,
    (spec.ai?'使用 AI 只读复核（按额度自动择优），预算 '+spec.budget.toLocaleString()+' tokens':'仅检查项目状态，不调用模型')+'，最多 '+spec.limit+' 次。',
    '可点击下方按钮创建，或告诉我新的时间和目标。'].join('\n\n')
}
