import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import {mayAutoStart} from '../lib/agent-dialog.mjs'
import {discussionService,planningContext} from '../lib/discussions.mjs'
import {cutoff,appendTurn} from '../lib/discussion-history.mjs'
import {switchContext} from '../lib/handoff.mjs'
import {discussionCapsule} from '../lib/capsule.mjs'
import {resetContext,compactDiscussion} from '../lib/continuous.mjs'
import {recordTaskMemory,readEpisodicMemory,deleteEpisodicEntry,episodicPath,recordDecisionMemory} from '../lib/memory.mjs'
import {recordDeliveryLedger} from '../lib/ledger.mjs'
import {memoryHints,preferenceAndRulesBlock} from '../lib/guidance.mjs'
import {projectInstructionStorage,readProjectConventions,writeProjectConventions,storagePreview,setProjectInstructionStorage,readMemoryMeta} from '../lib/preferences.mjs'
import {Engine} from '../lib/engine.mjs'
import {launch} from '../lib/agents.mjs'
import {codexStream} from '../lib/codex-stream.mjs'
import {captureHandoff} from '../lib/handoff.mjs'

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fg-layers-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Test\n')
  const scheduler={settings:()=>({planner:'@codex:test'}),refresh:async()=>{},planner:()=>'@codex:test',
    resources:()=>[{agent:'codex',available:true,protocol:'codex',models:['test']}]}
  let db={threads:[],decisions:[]}
  const prompts=[]
  const service=discussionService({load:()=>structuredClone(db),save:(_,next)=>{db=structuredClone(next)},
    suggest:async(_,body,planner,call,files,ticket)=>{
      prompts.push(body)
      ticket.onPrompt?.(body+' added by adapter')
      ticket.sample={session:'active'}
      return '本轮回复'
    }})
  return {root,prompts,db:()=>db,call:b=>service({root,scheduler,runs:new Map()},{planner:'@codex:test',...b})}
}



test('同轮确认有序，引用、历史分支、合并和撤回不泄漏旧决策',async t=>{
  const {call,db,prompts}=fixture(t)
  const {thread}=await call({op:'ask',text:'OLD_TOPIC'})
  const id=thread.id
  const source=db().threads[0]
  resetContext(source)
  appendTurn(source,{question:'NEW_TOPIC',answer:'新问题'})
  const ref=cutoff(source)
  const {decision}=await call({op:'decision',id,index:1,text:'LATE_CHOICE'})
  const context=planningContext(db(),id,ref.through,'',ref.discussionSeq)
  assert.match(context,/NEW_TOPIC/)
  assert.doesNotMatch(context,/OLD_TOPIC|LATE_CHOICE/)
  assert.match(planningContext(db(),id),/LATE_CHOICE/)
  const view=await call({op:'open',...ref})
  assert.doesNotMatch(JSON.stringify(view.thread.turns),/OLD_TOPIC|LATE_CHOICE/)
  const branch=await call({op:'ask',...ref,text:'NEW_TOPIC'})
  assert.doesNotMatch(prompts.at(-1),/OLD_TOPIC|LATE_CHOICE/)
  const combined=await call({op:'merge',ids:[id,branch.thread.id]})
  assert.match(planningContext(db(),combined.thread.id),/LATE_CHOICE/)
  await call({op:'forget',decision:decision.id,version:decision.version})
  for(const key of [id,combined.thread.id,branch.thread.id])assert.doesNotMatch(planningContext(db(),key),/OLD_TOPIC|LATE_CHOICE/)
})

test('单条发布和手动迁移保护本机私有说明，仓库原文保留且预览过期拒绝执行',async t=>{
  const {root,call}=fixture(t)
  writeProjectConventions(root,'PRIVATE_LOCAL')
  const result=await call({op:'message',text:'记住项目要求，共享规则A',continuous:true})
  const note=result.thread.turns.at(-1).savedMemory
  await call({op:'memory',continuous:true,action:'promote',decision:note.id,before:note.text})
  await call({op:'message',text:'写入 FUGUE.md：共享规则B',continuous:true})
  assert.equal(projectInstructionStorage(root),'local')
  assert.match(readProjectConventions(root).text,/PRIVATE_LOCAL/)
  assert.equal(fs.readFileSync(path.join(root,'FUGUE.md'),'utf8'),'共享规则A\n共享规则B\n')
  assert.match(preferenceAndRulesBlock(root),/PRIVATE_LOCAL[\s\S]*共享规则B/)
  const preview=storagePreview(root,'repo')
  writeProjectConventions(root,'PRIVATE_CHANGED\nPUBLIC')
  assert.throws(()=>setProjectInstructionStorage(root,'repo',{signature:preview.signature,selected:preview.changes}),/重新预览/)
  assert.equal(projectInstructionStorage(root),'local')
  setProjectInstructionStorage(root,'repo',{signature:storagePreview(root,'repo').signature,selected:['PUBLIC']})
  assert.equal(readProjectConventions(root).text,'共享规则A\n共享规则B\nPUBLIC')
  assert.match(fs.readFileSync(path.join(root,'.agent-runs/project-instructions.md'),'utf8'),/PRIVATE_CHANGED/)
})

test('撤销标记独立于账本轮换，归档仍有效，成功重做不能恢复用户删除的条目',t=>{
  const {root}=fixture(t)
  const run={id:'r',title:'IndexMarker',status:'merged',archived:true,snapshots:[],steps:[]}
  recordTaskMemory(root,run)
  assert.match(memoryHints(root,'IndexMarker'),/IndexMarker/)
  recordDeliveryLedger(root,{...run,restored:1})
  assert.equal(memoryHints(root,'IndexMarker'),'')
  const ledger=path.join(root,'.agent-runs/delivery-ledger.json')
  fs.writeFileSync(ledger,JSON.stringify({entries:Array.from({length:500},(_,i)=>({runId:'other'+i,finalOutcome:'merged'}))}))
  assert(readMemoryMeta(root).revokedTasks.includes('r'))
  assert.equal(memoryHints(root,'IndexMarker'),'')
  assert(Array.isArray(JSON.parse(fs.readFileSync(episodicPath(root),'utf8'))))
  assert.equal(recordTaskMemory(root,run),null)
  recordTaskMemory(root,run,{redo:true})
  assert.equal(readEpisodicMemory(root).length,1)
  deleteEpisodicEntry(root,'task:r')
  recordTaskMemory(root,run,{redo:true})
  assert.equal(readEpisodicMemory(root).length,0)
})

test('独立讨论不会自动携带历史决策，计量包含适配器最终文本，压缩清空旧记录',async t=>{
  const {root,call,prompts,db}=fixture(t)
  writeProjectConventions(root,'STATIC_RULE_MARK')
  recordDecisionMemory(root,{question:'AUTH_A',answer:'CHOICE_A'})
  recordDecisionMemory(root,{question:'AUTH_B',answer:'CHOICE_B'})
  const {thread}=await call({op:'message',text:'AUTH_A'})
  assert.match(prompts[0],/STATIC_RULE_MARK/)
  assert.equal(thread.injection.chars,prompts[0].length+' added by adapter'.length)
  await call({op:'message',id:thread.id,text:'AUTH_B'})
  assert.doesNotMatch(prompts[0],/CHOICE_A/)
  assert.doesNotMatch(prompts[1],/CHOICE_B/)
  assert.match(memoryHints(root,'AUTH_B'),/CHOICE_B/)
  assert.doesNotMatch(prompts[1],/STATIC_RULE_MARK|CHOICE_A/)
  const active=db().threads[0]
  assert.equal(active.injection.rows.filter(row=>row.layer==='L2').length,0)
  compactDiscussion(active,true)
  assert(!active.injection)
  assert.equal(memoryHints(root,'帮我优化这个项目文件'),'')
})

test('长交接保留中段待办、否决和确认，排除失败或其他目标的事实',()=>{
  const step={goal:'a',originalRequest:'目标',node:{meta:{}},last:'HANDOFF {"decisions":["A"],"rejected":["NO_LEGACY"],"remaining":["TODO-A"]}'}
  const handoff=captureHandoff(step,{outcome:'ok',activities:[]},process.cwd())
  assert.deepEqual(handoff.rejected,['NO_LEGACY'])
  const run={steps:[step,{goal:'b'}],snapshots:[{index:0,handoff},{index:1,handoff:{decisions:['FOREIGN']}},
    {index:0,outcome:'failed',failureSource:'timeout',handoff:{decisions:['FALSE_FACT']}}]}
  assert.match(switchContext(run,step),/timeout/)
  run.snapshots.push({index:0,confirmed:[{seq:1,text:'MIDDLE'}],handoff:{remaining:['URGENT','TODO-A']},
    reply:'x'.repeat(6000)+'\n已确认：未经用户确认的推断\n'+'y'.repeat(7000)})
  const body=switchContext(run,step)
  for(const word of ['目标','NO_LEGACY','MIDDLE','URGENT','TODO-A','中段已节选'])assert(body.includes(word),word)
  assert.match(body,/已确认决策：\n- MIDDLE\n\n/)
  assert.doesNotMatch(body,/FALSE_FACT|FOREIGN/)
  const view=discussionCapsule({turns:[{question:'采用方案B的话帮我分析风险',answer:'已否决方案X'},
    ...Array.from({length:10},(_,i)=>({confirmed:[{seq:i+1,text:'explicit'+i}]}))]})
  assert(view.decisions.includes('explicit9')&&view.omitted.length)
  assert(!view.decisions.some(s=>s.includes('方案B')))
  assert.match(view.summary,/助手：已否决方案X/)
  assert.deepEqual(view.rejected,[])
})

test('Codex 与 Claude 达阈值时保留原生会话，不重复生成交接',t=>{
  const {root}=fixture(t)
  const engine=new Engine(root,()=>{})
  engine.scheduler={settings:()=>({compactThreshold:60})}
  for(const agent of ['codex','claude']){
    const step={agent,session:'kept'}
    engine.maybeAutoCompact({snapshots:[]},step,{meter:[{total:1000000,input:1000000}]})
    assert.equal(step.session,'kept')
    assert(!step.handoffSummary)
  }
})

test('Codex 队列按顺序审批，等待时不触发本地超时',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let closed=false
  const rpc=codexStream({interactiveApproval:true,send(){},close(){closed=true},event(){}})
  t.mock.timers.tick(3600000)
  assert.equal(closed,false)
  rpc.receive({id:1,result:{}})
  rpc.receive({id:2,result:{thread:{id:'t'}}})
  rpc.receive({id:3,result:{turn:{id:'a'}}})
  for(const id of [4,5])rpc.receive({method:'item/commandExecution/requestApproval',id,params:{command:'echo hi',threadId:'t',turnId:'a'}})
  assert.throws(()=>rpc.decide(5,true))
  rpc.decide(4,false)
  t.mock.timers.tick(1200000)
  assert(!closed)
  rpc.decide(5,false)
  t.mock.timers.tick(180000)
  t.mock.timers.tick(720000)
  assert(!closed)
})

test('模拟 Claude 适配器发送文本与回调一致，完成事件保留工具类型和命令',async t=>{
  const {root}=fixture(t)
  const file=path.join(root,'mock.cjs')
  fs.writeFileSync(file,[
    "require('fs').writeFileSync('observed.txt',require('fs').readFileSync(0,'utf8'))",
    "const emit=content=>console.log(JSON.stringify({message:{content:[content]}}))",
    "emit({type:'tool_use',name:'Bash',id:'abc',input:{command:'npm test'}})",
    "emit({type:'tool_result',tool_use_id:'abc',content:'ok',exit_code:0})",
    "console.log(JSON.stringify({type:'result',result:'complete'}))"
  ].join('\n'))
  const events=[]
  let sent=''
  const exit=await new Promise(resolve=>launch({agent:'claude',cwd:root,prompt:'hello',materials:{note:' appended'},
    onPrompt:body=>{sent=body},commands:{claude:{protocol:'claude',command:process.execPath,args:[file],profileDir:root}}},
    (k,v)=>{if(k==='activity')events.push(v);if(k==='exit')resolve(v)}))
  assert.equal(exit,0)
  assert.equal(events.at(-1).kind,'命令')
  assert.equal(events.at(-1).status,'done')
  assert.equal(events.at(-1).label,'npm test')
  assert.equal(sent,'hello appended')
  assert.equal(fs.readFileSync(path.join(root,'observed.txt'),'utf8'),sent)
})
