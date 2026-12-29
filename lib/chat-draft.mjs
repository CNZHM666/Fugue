import {contract} from './verification/contract.mjs'
// A proposal lives only for one CLI response. Nothing here commits a plan,
// changes permissions or dispatches a task.
export const draftLimits={items:48,checks:20}
export function draftBuffer(plan,question){
  const step=plan?.steps?.length===1&&plan.steps[0]
  const base=step?.hint?.workItems?.length&&plan.checks?.length?
    {label:plan.title,single:true,work:step.title,items:step.hint.workItems,checks:plan.checks}:null
  const changes=args=>args&&['label','work','steps','items','checks','single','executor','addItems','addChecks','parallel','allowDelegation','reviewRequired','contract'].some(key=>Object.hasOwn(args,key))
  const saved='已暂存，未执行。直接回答用户，无需重复输出结构化方案。'
  let staged
  const line=v=>typeof v==='string'&&v.trim()&&v.length<=480
  return {
    update:!!base,
    reassign:!!plan?.steps?.length,
    stage(args){
      staged=undefined
      if(plan?.steps?.length&&!changes(args)&&(args?.models?.length||args?.review?.token)){
        staged={action:'update_plan',onlyModels:true,exclude:args.exclude,lockAccount:args.lockAccount,models:args.models,review:args.review}
        return saved
      }
      if(!changes(args))throw Error('请提供方案或改动')
      const value={...base}
      if(args.contract!==undefined)value.contract=contract(args.contract)
      for(const key of ['label','work','single','steps','items','checks','executor','models','review','exclude','lockAccount','parallel','allowDelegation','reviewRequired'])if(Object.hasOwn(args,key))value[key]=args[key]
      if(value.steps!==undefined){
        if(!Array.isArray(value.steps)||!value.steps.length||value.steps.length>30||value.steps.some(s=>!line(s?.title)||!Array.isArray(s.items)||!s.items.length||s.items.length>draftLimits.items||!s.items.every(line)))throw Error('多步方案内容不完整')
        value.work=value.label
        value.items=value.steps.map(s=>s.title)
        value.single=false
      }
      if(!line(value.label)||!line(value.work)||typeof value.single!=='boolean')throw Error('请补全 label、work 和 single')
      for(const [key,extra] of [['items','addItems'],['checks','addChecks']]){
        if(Object.hasOwn(args,extra)){
          if(!base||Object.hasOwn(args,key)||!Array.isArray(args[extra])||!args[extra].length)throw Error('请提供完整的 '+key)
          value[key]=[...new Set([...base[key],...args[extra]])]
        }
        const list=value[key]
        if(!Array.isArray(list)||!list.length||list.length>draftLimits[key]||!list.every(line))throw Error('请合并并精简 '+key)
      }
      for(const k of ['parallel','allowDelegation','reviewRequired'])if(k in value&&typeof value[k]!=='boolean')throw Error('无效的任务限制')
      const direct=!plan&&args.request===question
      staged={...value,action:direct?'execute_plan':plan?'update_plan':'prepare_plan',request:direct?question:undefined}
      return saved
    },
    resolve(answer){
      if(base&&answer.action==='update_plan'&&!answer.models?.length&&!answer.invalid&&changes(answer)){
        try{
          this.stage(answer)
          return {...answer,...staged}
        }catch{
          return {action:'clarify',invalid:true,reply:'调整内容不完整，请补充需要更改的部分。'}
        }
      }
      return staged&&answer.action==='reply'&&!answer.invalid&&answer.reply?.trim()?{...answer,...staged}:answer
    }
  }
}
