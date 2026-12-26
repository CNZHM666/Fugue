import {effortArgs,effortOf} from './agents.mjs'
import {describe,inheritedAgent} from './routing.mjs'
import {permitted,resolveChoice} from './planning.mjs'
import {ranked} from './draft.mjs'

export function selectionContext(rows,settings,question,current){
  const info=describe(question)
  const mode=settings.mode||'balanced'
  const owner=inheritedAgent(settings)
  const picks=ranked(rows.filter(r=>!owner||r.resource?.agent===owner),settings,mode,{...info,title:question},false).filter(p=>p.row)
  const shortlist=picks.slice(0,6)
  const planner=settings.planner?.split('~')[0]
  const active=picks.find(p=>p.row.token===planner)
  if(active&&!shortlist.includes(active))shortlist.push(active)
  const previous=picks.find(p=>p.row.token===current?.split('~')[0])
  if(previous&&!shortlist.includes(previous))shortlist.push(previous)
  if(!shortlist.length)return ''
  const offers=shortlist.map(({row,history})=>{
    const h=history?.count?history:null
    return [row.token,row.efforts.join('/'),row.remaining==null?null:Math.floor(row.remaining),
      h?[h.wins,h.count,h.rework||0,h.seconds,h.avgTokens]:null,
      ...(h?.metered?['扣除缓存后均值',h.avgNonCached,h.metered]:[]),
      ...(row.token===planner?['当前主 Agent']:[]),
      ...(row.prefer?.includes(info.domain)?['偏好']:row.avoid?.includes(info.domain)?['慎用']:[])]
  })
  return [
    '仅提交执行方案时自主选型。策略 '+mode+'，候选按调度匹配排序，前两项可作对照，非性能排名，自主权衡。每行依次为 token、可用强度、剩余额度%、'+info.domain+' 历史[成功,样本,返工,平均秒,平均Token]，可选扣缓存均值及计量样本数、标记。null 未知，同账号相同额度不能区分模型，少量历史不代表普遍表现。需要其他候选时查 get_model_quota。',
    JSON.stringify(offers),
    current?'原分工 '+current+'。范围未实质改变可沿用，省略 executor 和重复推荐。变化时解释取舍。':'',
    '单任务可以用 executor:"self" 选择符合执行策略的当前主 Agent。委派时用 executor 提交完整 token，支持强度时必须在 token 后拼 ~ 和选用的强度（如 @账号:模型~medium），不要把思考强度写入模型名。用户指定分工优先。多步骤由分步规划选型。'
  ].filter(Boolean).join('\n')
}

export function eligibleChoice(token,rows,settings,mode,level,read,allowDefault=false){
  if(typeof token!=='string')return
  const row=resolveChoice(rows,token)
  const owner=inheritedAgent(settings)
  if(!permitted(row,settings,mode,level)||read&&!row.read||owner&&row.resource.agent!==owner)return
  try{
    const effort=effortOf(token)
    if(effort?!row.efforts.includes(effort):!allowDefault&&row.efforts.length)return
    effortArgs(row.protocol,effort)
    if(token!==row.token+(effort?(row.model?'~':':~')+effort:''))return
    return row
  }catch{return}
}

export function applyChoice(step,token,rows,settings,mode,read,reason,allowDefault=false){
  const hint=step.hint
  const row=eligibleChoice(token,rows,settings,mode,hint.level||'medium',read,allowDefault)
  if(!row)throw Error('候选模型或思考强度已不可用，请重新选择。')
  const history=row.history.find(h=>h.domain===hint.domain)
  const backup=rows.find(r=>r.token===hint.backup?.split('~')[0]&&r!==row)
  // Preserve the task graph and work items, never the previous model's metrics.
  for(const key of ['upgrade','upgradeReason','backup','backupReason','habit','suggested','deliveryCost'])delete hint[key]
  Object.assign(hint,{token,plannerSelected:true,defaultEffort:allowDefault&&!effortOf(token),reason,history,cost:row.cost,
    avgTokens:history?.avgTokens,recommendedEffort:effortOf(token)})
  if(backup&&permitted(backup,settings,mode,hint.level)&&backup.cost!=='高'&&(!read||backup.read)){
    hint.backup=backup.token
    hint.backupReason='主模型不可用时备用'
  }
}
