// Offline, synthetic startup probe. Never touches a project or launches an agent.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {Engine} from '../lib/engine.mjs'
import {indexRun,overview} from '../lib/run-index.mjs'

const tmp=fs.realpathSync(os.tmpdir())
const root=fs.realpathSync(fs.mkdtempSync(path.join(tmp,'fugue-index-trial-')))
if(path.dirname(root)!==tmp||!path.basename(root).startsWith('fugue-index-trial-'))throw Error('无效测试路径')
const describe=({id,status,title,index,created})=>({id,status,title,index,created})
const runs=500
try{
  for(let i=0;i<runs;i++){
    const id=randomUUID()
    const dir=path.join(root,'.agent-runs','runs',id)
    fs.mkdirSync(dir,{recursive:true})
    const text='Synthetic transcript '.repeat(1600)
    const r={id,title:'任务 '+i,index:0,status:'completed',created:i+1,
      steps:[{node:{meta:{run:id}},last:text,context:{rows:[]}}],
      snapshots:[{index:0,prompt:text,reply:text}]}
    const record=path.join(dir,'run.json')
    fs.writeFileSync(record,JSON.stringify(r))
    indexRun({...r,record},describe)
  }
  const sample=indexed=>{
    global.gc?.()
    const mem=process.memoryUsage().heapUsed
    const start=performance.now()
    const engine=new Engine(root,()=>{},{},indexed?describe:undefined)
    const list=Array.from(engine.runs.values(),r=>overview(r)||describe(r))
    if(list.length!==runs)throw Error('缺少测试任务')
    const startupMs=performance.now()-start
    const heapMiB=(process.memoryUsage().heapUsed-mem)/1048576
    const then=performance.now()
    if(!engine.runs.get(list[0].id).snapshots[0].reply)throw Error('详情异常')
    return {runs,indexed,startupMs:Math.round(startupMs),heapMiB:+heapMiB.toFixed(1),detailMs:+(performance.now()-then).toFixed(2)}
  }
  console.table([sample(false),sample(true),sample(true),sample(false)])
}finally{
  if(fs.realpathSync(root)===root&&path.dirname(root)===tmp&&path.basename(root).startsWith('fugue-index-trial-'))
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5})
}
