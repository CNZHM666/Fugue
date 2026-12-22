import {structuredReply} from './context-budget.mjs'
import {currentChecks,nodeFiles} from './handoff.mjs'

// Expand only a step's own required work. Never renumber persisted plan nodes.
// A dependency may point to another pending item or a completed local work ID.
export function remainingGraph(reply,actions){
  const facts=structuredReply(reply)
  const nodes=new Map()
  const byText=new Map()
  const complete=new Set(facts.completed||[])
  for(const item of facts.dependencies||[]){
    if(!actions.includes(item.action))continue
    if(!item.id||nodes.has(item.id)||!item.needs)return {stop:'交接中的依赖标识重复或无效。'}
    nodes.set(item.id,item)
    byText.set(item.action,item.id)
  }
  for(const [i,action] of actions.entries()){
    if(byText.has(action))continue
    const id='local:'+i
    nodes.set(id,{id,action,needs:[]})
  }
  const ordered=[],visiting=new Set(),seen=new Set()
  function visit(id){
    if(seen.has(id))return true
    if(!nodes.has(id))return complete.has(id)
    if(visiting.has(id))return false
    visiting.add(id)
    const node=nodes.get(id)
    if(!node.needs.every(visit))return false
    visiting.delete(id)
    seen.add(id)
    ordered.push(node)
    return true
  }
  for(const id of nodes.keys())if(!visit(id))return {stop:'交接存在循环或缺失依赖，已保留原计划。'}
  return {ordered}
}

export function updateGraph(run,step,tasks){
  const graph=remainingGraph(step.last,tasks)
  if(graph.stop)return graph
  const prev=step.runtimeWork||[]
  const ordered=graph.ordered
  const closed=prev.filter(x=>!ordered.some(y=>y.action===x.action))
  step.runtimeWork=ordered
  return {tasks:[...new Set(ordered.map(n=>n.action))],closed:closed.map(n=>n.id)}
}

// Only add forward edges to pending automatic steps. A generated file named in
// a later step is a concrete input; keep it visible even across independent lanes.
export function attachOutputs(run,producer,turn){
  if(!producer.modern||!producer.goal||producer.review||!producer.node.meta.uid||
    !producer.routing||producer.routing.manual||!turn.files?.length)return
  const outputs=structuredReply(turn.reply||producer.last||'').outputs||[]
  const files=outputs.filter(name=>turn.files.includes(name)&&name.length<=180)
  if(!files.length)return
  const source=run.steps.indexOf(producer)
  if(source<0)return
  for(const child of run.steps.slice(source+1)){
    const meta=child.node.meta
    if(child.goal!==producer.goal||!meta.dag||child.review||child.integrated||child.last||
       !child.routing||child.routing.manual||child.routing.locked||child.session||child.lastPrompt)continue
    const matches=files.filter(name=>child.node.title.includes(name))
    if(!matches.length)continue
    const deps=(meta.needs||'').split(',').filter(Boolean)
    if(deps.includes(producer.node.meta.uid))continue
    child.previousNeeds??={value:meta.needs}
    meta.needs=[...deps,producer.node.meta.uid].join(',')
    ;(run.adjustments??=[]).push({kind:'补充依赖',index:run.steps.indexOf(child),time:Date.now(),
      reason:'使用上游实际交付文件',tasks:matches})
  }
}

// A machine-only, exact command is the only planned step that can be elided.
// Free-form work, user-pinned models and reviews always execute.
export function reusableCheck(run,step,tree,scope){
  if(!step.modern||!step.goal||!step.routing||step.routing.manual||step.routing.locked||
    step.review||step.last||step.session||step.files||step.node.meta.inputs||step.node.meta.source||
    step.node.meta.resume||!step.node.meta.dag||step.rework)return false
  const command=step.node.title.trim().replace(/^(?:运行|执行)\s*/,'')
  if(!nodeFiles(command)&&!/^(?:(?:npm|pnpm|yarn|bun)(?: run)? (?:test|check|lint)|node --test|pytest|cargo test|go test)$/.test(command))return false
  if(/(?:再跑|重跑|再次|重新|单独|独立|重复|每步|逐步|每轮|每次|rerun|again|twice).{0,14}(?:测试|检查|test|验证|执行|运行)/i.test(
    [step.originalRequest,step.goalTitle,...(step.criteria||[])].join('\n')))return false
  for(const row of step.context?.rows||[]){
    if(row.excluded||row.role!=='本步工作'||row.body?.trim()===command)continue
    const lines=row.body?.split('\n')||[]
    if(lines.length<2||!lines[0].startsWith('本步工作')||
      !lines.slice(1).every(line=>line.replace(/^W\d+ /,'').replace(/^(?:运行|执行)\s*/,'').trim()===command))return false
  }
  const turns=run.snapshots.slice(run.budgetStart||0).filter(t=>run.steps[t.index]?.goal===step.goal)
  return currentChecks(turns,tree,scope,step.resumeCwd||run.cwd).includes(command)
}
