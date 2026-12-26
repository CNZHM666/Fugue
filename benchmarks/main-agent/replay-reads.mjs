// Replays only project queries from the December 26 baseline. No model calls.
// Both modes read the same current checkout. Run when the source is stable.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {projectReader} from '../../lib/project-reader.mjs'
const qq=a=>typeof a==='string'?{query:a}:Array.isArray(a)?{query:a[0],path:a[1]}:a
const samples={
 auto:['dynamicDelegation','fugue_search_code','动态委派',['maxSubtasks','web/settings.js'],"name:'fugue_read_file'",['maxSubtasks','lib/mcp.mjs'],['fugue_read_file','lib/goals.mjs'],{path:'web/settings.js',start:1013,count:20},['globalAdvanced','web/settings.js'],{query:'fugue_search_code',offset:287}],
 dynamic:['fugue_dispatch_subtask','fugue_search_code','dynamicDelegation','动态委派','allowDelegation',{query:'fugue_search_code',offset:287},['maxSubtasks','web/settings.js'],['fugue_search_code','lib/mcp.mjs'],['execute_plan','lib/discussions.mjs'],['singleTask','lib/chat-plan.mjs']]
}

const root=fileURLToPath(new URL('../../',import.meta.url))
function replay(queries,shared){
  const readers=[]
  const create=()=>{
    const reader=projectReader(root,undefined,{compact:shared})
    readers.push(reader)
    return reader
  }
  const session=shared&&create()
  const rows=[]
  let chars=0
  for(const raw of queries){
    const args=qq(raw)
    const result=(session||create())(args.query?'search_code':'read_file',args)
    assert.ok(!result.error,result.error)
    chars+=JSON.stringify(result).length
    rows.push({next:result.nextOffset??result.nextLine,rows:result.matches?.map(m=>[m.path,m.line])||result.lines})
  }
  const stats={chars}
  for(const {stats:s} of readers)for(const [k,n] of Object.entries(s))stats[k]=(stats[k]||0)+n
  return {rows,stats}
}
const report={}
for(const [name,queries] of Object.entries(samples)){
  const cold=replay(queries,false)
  const shared=replay(queries,true)
  assert.deepEqual(shared.rows,cold.rows)
  report[name]={cold:cold.stats,shared:shared.stats,sameLocations:true}
}
console.log(JSON.stringify(report,null,2))
