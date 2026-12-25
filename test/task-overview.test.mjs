import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {taskGroup,orderedGroups,logRecords,filterLog} from '../web/task-data.js'
import {archiveCompleted,manageGoals} from '../lib/task-actions.mjs'
import {readPlan} from '../lib/outline.mjs'
import {updateWorkbench} from '../lib/workbench.mjs'

test('the overview keeps actionable work visible, including when steps finished',()=>{
  for(const [group,props] of [
    ['archived',{archived:true,status:'failed'}],
    ['attention',{status:'needs_approval',complete:true}],
    ['attention',{status:'interrupted'}],
    ['attention',{status:'blocked'}],
    ['attention',{status:'completed',needsReview:true}],
    ['attention',{failure:true}],
    ['waiting',{status:'blocked',quotaWait:{next:123}}],
    ['waiting',{}],
    ['running',{status:'starting'}],
    ['running',{status:'running',complete:true}],
    ['review',{status:'review_ready',complete:true}],
    ['done',{status:'completed'}],
    ['done',{status:'merged'}],
  ])assert.equal(taskGroup(props),group)
})
test('board combines the same rows exactly once, with newest deliveries first',()=>{
  const rows=['done','waiting','review','running','done','attention','archived'].map((group,i)=>({group,run:{updated:i}}))
  const list=orderedGroups(rows,false),board=orderedGroups(rows,true)
  const ids=lane=>lane.items.map(x=>x.run.updated)
  assert.deepEqual(list.map(ids),[[5,2,3,1],[4,0]])
  assert.deepEqual(board.map(ids),[[5],[3,1],[2],[4,0]])
  assert.deepEqual(board.map(lane=>lane.label),['需要处理','进行中','待验收','已完成'])
  const recent=[...rows,{group:'running',run:{updated:8}},{group:'waiting',run:{updated:12}}]
  assert.deepEqual(orderedGroups(recent,false).map(ids),[[5,2,8,3,12,1],[4,0]])
  assert.equal(orderedGroups([rows[0]],false)[0].label,'')
  assert.deepEqual(orderedGroups([rows[2]],true).map(ids),[[2]])
  assert.equal(rows[0].run.updated,0)
  assert.equal(orderedGroups([rows[0]],false).length,1)
  assert.deepEqual(orderedGroups([rows[0]],true).map(ids),[[0]])
  assert.deepEqual(orderedGroups([rows[5]],true).map(ids),[[5]])
  assert.deepEqual(orderedGroups([rows[0],rows[2]],true).map(ids),[[2],[0]])
  assert.deepEqual(orderedGroups([],true),[])
  const view=type=>({kind:'tasks',entry:{type}})
  const original={source:[{type:'file',value:'main.js'}]}
  const saved=updateWorkbench(original,view('board'))
  assert.deepEqual(saved,{...original,tasks:[{type:'board'}]})
  assert.deepEqual(updateWorkbench(saved,view('list')).tasks,[{type:'list'}])
  assert.throws(()=>updateWorkbench(saved,view('bad')))
})
test('readable logs skip transport-only markers while preserving nested command output and raw events',()=>{
  const command=JSON.stringify({method:'item/completed',params:{item:{type:'commandExecution',command:'npm test',exitCode:1,aggregatedOutput:'missing dependency'}}})
  const message=JSON.stringify({method:'item/completed',params:{item:{type:'agentMessage',text:'任务结束'}}})
  const input=JSON.stringify({method:'item/completed',params:{item:{type:'userMessage',text:'private'}}})
  const raw=['item/completed','item.started','{"type":"turn.completed"}','thread.started','{"method":"item/completed","params":{"item":{"status":"completed"}}}',command,input,message].join('\n')
  const records=logRecords(raw)
  assert.equal(filterLog(raw,records),'› npm test\nmissing dependency\n命令失败 · 退出码 1\n任务结束')
  assert.equal(filterLog(raw,records,{errors:true,original:true}),command)
  assert.equal(filterLog(raw,records,{original:true}),raw)
})
test('structured logs hide prompts, preserve the original and support intersection of search and errors',()=>{
  const prompt=JSON.stringify({type:'response_item',payload:{role:'user',content:[{text:'prompt text'}]}})
  const command=JSON.stringify({type:'item.completed',item:{type:'command_execution',command:'npm test',aggregated_output:'check code',exit_code:2}})
  const error=JSON.stringify({type:'error',error:{message:'bad input'}})
  const raw=['\x1b[32mready\x1b[0m',prompt,command,error,'data: {"type":"message","text":"Hello"}','plain output'].join('\r\n')
  const rows=logRecords(raw)
  assert.equal(filterLog(raw,rows,{original:true}),raw)
  assert.equal(filterLog(raw,rows,{original:true,query:'prompt text'}),prompt)
  assert.equal(filterLog(raw,rows,{original:true,errors:true,query:'npm TEST'}),command)
  assert.equal(filterLog(raw,rows,{errors:true,query:'bad input'}),'错误 · bad input')
  const text=filterLog(raw,rows)
  assert.doesNotMatch(text,/prompt text|response_item|\x1b/)
  assert.match(text,/ready\n› npm test\ncheck code\n命令失败 · 退出码 2/)
  assert.match(text,/Hello\nplain output/)
  assert.deepEqual(logRecords('truncated partial\nok',true).map(x=>x.value),['ok'])
})
test('bulk archive is atomic across legacy cards and goals, respects current runs and rejects stale selections',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-archive-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const text=[
    '# 任务',
    '- 一组 <!-- goal:1 kind:group -->',
    '  - 子任务 <!-- kind:task run:one status:completed -->',
    '- 旧任务 <!-- kind:task run:two status:merged -->',
    '- 未完成 <!-- kind:task run:three status:running -->',
  ].join('\r\n')
  fs.writeFileSync(path.join(root,'PLAN.md'),text)
  const {revision}=readPlan(root)
  const runs=new Map([['run',{status:'review_ready',steps:[{node:{meta:{run:'one'}}}]}]])
  const archive=(...lines)=>archiveCompleted(root,{lines,revision},runs)
  assert.throws(()=>archive(3,1),/已完成/)
  runs.get('run').status='completed'
  assert.throws(()=>archive(3,4),/已完成/)
  assert.throws(()=>archive(2),/整个任务/)
  assert.throws(()=>archive(1,23),/变化/)
  assert.equal(readPlan(root).revision,revision)
  archive(1,3,3)
  assert.deepEqual(readPlan(root).nodes.filter(n=>n.meta.archived==='1').map(n=>n.line),[1,3])
  assert.throws(()=>archive(4),/已更新/)
  const current=readPlan(root).revision
  assert.throws(()=>manageGoals(root,{lines:[3,4],revision:current,action:'drop'}),/变化/)
  assert.equal(readPlan(root).revision,current)
  manageGoals(root,{lines:[1],revision:current,action:'restore'})
  manageGoals(root,{lines:[3],revision:readPlan(root).revision,action:'drop'})
  assert.deepEqual(readPlan(root).nodes.map(n=>n.title),['一组','子任务','未完成'])
  assert.equal(readPlan(root).nodes[0].meta.archived,undefined)
})
