import {effortArgs,effortOf} from './agents.mjs'
import {inheritedAgent} from './routing.mjs'
import {permitted,resolveChoice} from './planning.mjs'
import {compactCatalog} from './planning.mjs'

export function selectionContext(rows,settings,question,current){
  const owner=inheritedAgent(settings)
  const pool=rows.filter(r=>(!owner||r.resource?.agent===owner)&&permitted(r,settings))
  return [
    '当前主 Agent '+(settings.planner||'使用当前会话')+'。工作事项和独立委派分开。默认自己执行，用 items 记录计划。需要独立工作时选择授权模型及支持的思考强度，用 executor 指定。候选顺序不代表性能。',
    '候选与实测历史（无数据时未知，可查 get_model_quota）：'+JSON.stringify(compactCatalog(pool)),
    current?'原分工 '+current+'，保留未撤销的要求。':''
  ].filter(Boolean).join('\n')
}
export function eligibleChoice(token,rows,settings,read,allowDefault=false){
  if(typeof token!=='string')return
  const row=resolveChoice(rows,token)
  const owner=inheritedAgent(settings)
  if(!permitted(row,settings)||read&&!row.read||owner&&row.resource.agent!==owner)return
  try{
    const effort=effortOf(token)
    if(effort?!row.efforts.includes(effort):!allowDefault&&row.efforts.length)return
    effortArgs(row.protocol,effort)
    if(token!==row.token+(effort?(row.model?'~':':~')+effort:''))return
    return row
  }catch{return}
}

export function applyChoice(step,token,rows,settings,read,reason,allowDefault=false){
  const hint=step.hint
  const row=eligibleChoice(token,rows,settings,read,allowDefault)
  if(!row)throw Error('候选模型或思考强度已不可用，请重新选择。')
  const history=row.history.find(h=>h.domain===hint.domain)
  const backup=rows.find(r=>r.token===hint.backup?.split('~')[0]&&r!==row)
  // Preserve the task graph and work items, never the previous model's metrics.
  for(const key of ['upgrade','upgradeReason','backup','backupReason','habit','suggested','deliveryCost'])delete hint[key]
  Object.assign(hint,{token,plannerSelected:true,defaultEffort:allowDefault&&!effortOf(token),reason,history,cost:row.cost,
    avgTokens:history?.avgTokens})
  if(backup&&permitted(backup,settings)&&backup.cost!=='高'&&(!read||backup.read)){
    hint.backup=backup.token
    hint.backupReason='主模型不可用时备用'
  }
}
