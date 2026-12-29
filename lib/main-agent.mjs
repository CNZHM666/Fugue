// A checklist is owned by the lead. Only an explicit assignment creates a worker.
// Dependencies are validated before we project a checklist into the execution plan.
import {bindGraph} from './draft.mjs'

export function leadChecklist(steps,title){
  const graph=bindGraph(steps)
  const seen=new Set(),items=[]
  function add(i){
    if(seen.has(i))return
    seen.add(i)
    for(const dep of graph[i].dependsOn||[])add(dep)
    const {title,hint}=steps[i]
    items.push(title,...(hint.workItems||hint.items||[]))
  }
  steps.forEach((_,i)=>add(i))
  return {title,hint:{items,workItems:items,requiresImages:steps.some(s=>s.hint.requiresImages!==false)}}
}

export function leadPlan(steps,{title,lead,overrides,limit,allow,readOnly}){
  if(!lead||overrides?.size)return steps
  if(steps.length===1)bindGraph(steps)
  const delegated=steps.filter(s=>s.hint.executor&&s.hint.executor!=='self'&&s.hint.executor!==lead)
  if(!delegated.length||!allow||!limit||readOnly){
    const own=steps.length>1?leadChecklist(steps,title):steps[0]
    return [{...own,hint:{...own.hint,executor:lead}}]
  }
  if(delegated.length>limit)throw Error('委派数量超过授权上限，请由主 Agent 合并工作后再安排。')
  const jobs=steps.map(s=>({...s,hint:{...s.hint,executor:!s.hint.executor||s.hint.executor==='self'?lead:s.hint.executor}}))
  if(jobs.length===30)throw Error('请为主 Agent 汇总验收保留一个步骤。')
  jobs.push({title:'整合并核对用户要求',hint:{executor:lead,dependsOn:jobs.map((_,i)=>i),
    items:['核对各执行者的实际结果、当前文件和验证证据，完成所有未撤销的要求，统一向用户交付。'],lead:true}})
  return jobs
}

export const leadInstruction='你是本任务的主 Agent。对原始目标和每条未撤销的补充要求负责。进度清单不等于独立委派。根据需要自行完成或使用可用的委派工具，选择执行模型和强度，核查返回结果。补问默认延续当前目标，只替换明确撤销的部分。保留用户限制与授权边界。交付前逐项核实并说明未完成的工作。'
