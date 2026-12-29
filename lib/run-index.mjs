import fs from 'node:fs'
import path from 'node:path'

// The run record is authoritative. A missing, old or damaged index is disposable.
export function runDirectory(root,id,run){
  return run.direct||run.readOnlyDirect?root:path.join(root,'.agent-runs','worktrees',id)
}
const cold=new WeakMap()
const finished=new Set(['merged','completed','discarded'])
export const overview=run=>cold.get(run)?.view
export const dependencyRows=run=>cold.get(run)?.dependencies
export const hydrate=run=>cold.get(run)?.load()||run
export class RunMap extends Map {
  get(id){return hydrate(super.get(id))}
}
export function indexRun(run,describe){
  if(!describe||!finished.has(run.status)||cold.has(run))return
  try{
    const {size,mtimeMs}=fs.statSync(run.record)
    const view=describe(run)
    const dependencies=run.steps.flatMap(s=>!s.context?.rows?[]:[{
      anchor:s.node.meta.run,
      rows:s.context.rows.map(row=>{
        const {key,name,role,fingerprint,excluded}=s.deliveredDependencies?.find(d=>d.key===row.key)||row
        return {key,name,role,fingerprint,excluded}
      })
    }])
    const file=run.record+'.idx'
    const data={version:3,size,mtimeMs,view,dependencies,hasLearning:!!run.learning,archived:!!run.archived,archivedAt:run.archivedAt||undefined,goal:run.steps[0]?.goal}
    fs.writeFileSync(file+'.tmp',JSON.stringify(data))
    fs.renameSync(file+'.tmp',file)
  }catch{/* The full record remains available even on a read-only volume. */}
}

export function indexedRun(record,id,root){
  try{
    const {size,mtimeMs}=fs.statSync(record)
    const data=JSON.parse(fs.readFileSync(record+'.idx','utf8'))
    const {view,dependencies}=data
    if(data.version!==3||data.size!==size||data.mtimeMs!==mtimeMs||view?.id!==id||
      !finished.has(view.status)||!Array.isArray(dependencies)||
      dependencies.some(s=>!Array.isArray(s?.rows)||s.rows.some(row=>!row||typeof row.key!=='string')))return
    const {status,created,updated,title,goalTitle,index,files,direct,folder}=view
    const run={id,record,status,created,updated,title,goalTitle,index,files,direct,folder,...(data.archived?{archived:true}:{}),...(data.archivedAt?{archivedAt:data.archivedAt}:{})}
    const fields=['steps','history','snapshots','dynamicSubtasks']
    if(data.hasLearning)fields.push('learning')
    function load(){
      const full=JSON.parse(fs.readFileSync(record,'utf8'))
      if(full.id!==id||!full.steps?.[full.index]?.node?.meta)throw Error('历史任务记录无法读取')
      for(const k of fields)delete run[k]
      cold.delete(run)
      Object.assign(run,full,{record,cwd:runDirectory(root,id,full)})
      return run
    }
    cold.set(run,{view,dependencies,load,goal:data.goal})
    for(const key of fields)Object.defineProperty(run,key,{configurable:true,
      get(){return load()[key]},set(value){load()[key]=value}})
    return run
  }catch{return undefined}
}
export const indexedGoal=r=>cold.get(r)?.goal
