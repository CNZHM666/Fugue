import test from 'node:test'
import assert from 'node:assert/strict'
import {discussionService} from '../lib/discussions.mjs'
import {createControl} from '../lib/control.mjs'
import {Engine} from '../lib/engine.mjs'
import {discussionCapsule,buildCapsule,formatCapsulePrompt} from '../lib/capsule.mjs'
import {composeContext,taskContextView} from '../lib/context.mjs'
import {compactDiscussion,conversationContext,editWorkingNote} from '../lib/continuous.mjs'
import {appendTurn} from '../lib/discussion-history.mjs'
import {recallMemory,recordDecisionMemory,recordTaskMemory,deleteEpisodicEntry,upsertEpisodicEntry} from '../lib/memory.mjs'
import {writeProjectConventions} from '../lib/preferences.mjs'
import {captureHandoff} from '../lib/handoff.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'fugue-context-'))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  const scheduler={settings:()=>({planner:'@codex:test'}),refresh:async()=>{},planner:()=>'@codex:test',
    resources:()=>[{agent:'codex',available:true,protocol:'codex',models:['test']}]}
  const engine={root,scheduler,runs:new Map()}
  const requests=[]
  let db={threads:[]}
  const service=discussionService({load:()=>structuredClone(db),save:(_,value)=>db=structuredClone(value),
    suggest:async(_,prompt,planner,id,files,ticket)=>{
      requests.push(prompt)
      ticket.onPrompt?.(prompt)
      ticket.sample={session:'active'}
      return '模拟答复'
    }})
  const send=(text,fields={})=>service(engine,{op:'message',continuous:true,planner:'@codex:test',text,...fields})
  return {engine,send,requests,thread:()=>db.threads[0]}
}

test('总览交接按用户勾选发送一次，取消的字段不写入后续上下文',async t=>{
  for(const include of [{},{temporary:true},{excerpt:false},{excerpt:false,summary:false,goal:false}]){
    const {send,requests,thread}=fixture(t)
    const capsule=buildCapsule({source:'overview',goal:'ORIGIN',excerpt:'MASK_ME',summary:'NOTE',temporary:'TEMP_ONLY'})
    const preview=formatCapsulePrompt(capsule,{temporary:false,...include})
    await send('分析',{transferItem:{capsule,include}})
    for(const key of ['ORIGIN','MASK_ME','NOTE','TEMP_ONLY']){
      assert.equal(requests[0].split(key).length-1,Number(preview.includes(key)))
      assert.equal(thread().turns[0].reference.includes(key),preview.includes(key))
    }
  }
})

test('总览记忆命令和问题卡遵守相同的只读设置，临时要求属于对话',async()=>{
  const state={'control-policy':{hubAccess:'readonly'}}
  const read=(key,d={})=>structuredClone(state[key]??d)
  let preferences=''
  const hub=createControl({read,write:(k,v)=>state[k]=structuredClone(v),preferences:()=>preferences,
    savePreferences:text=>preferences=text,visible:()=>[]})
  const call=(text,extra={})=>hub({op:'ask',continuous:true,text,...extra},{root:'sample'})
  await assert.rejects(call('记住全局偏好，保持格式'),/只读/)
  await assert.rejects(call('记住项目要求，保持格式'),/只读/)
  await assert.rejects(call('存为全局偏好',{questionAnswer:{value:'memory:global:保持格式'}}),/只读/)
  assert.equal(preferences,'')
  const {thread}=await call('记住，这次使用暖白色')
  assert.match(thread.turns.at(-1).temporary,/暖白色/)
  assert.match(discussionCapsule(state['overview-chats'][0]).temporary,/暖白色/)
  await call('',{op:'reset'})
  assert.equal(discussionCapsule(state['overview-chats'][0]).temporary,'')
})

test('临时要求压缩后只出现一次，提问和助手猜测不得成为确认或否决',async t=>{
  const {send,requests}=fixture(t)
  await send('记住，这次使用暖白色')
  await send('确认一下这个方案的风险')
  await send('',{op:'compact'})
  await send('继续')
  assert.equal(requests.at(-1).split('暖白色').length-1,1)
  const capsule=discussionCapsule({turns:[{question:'确认一下这个方案的风险',answer:'已否决 X'},{question:'不要误会，我还在比较'}]})
  assert.deepEqual(capsule.decisions,[])
  assert.deepEqual(capsule.rejected,[])
  const step={node:{meta:{},title:'A'},last:'接口有三种可能，还需讨论。'}
  assert.deepEqual(captureHandoff(step,{outcome:'ok',activities:[]},process.cwd()).decisions,[])
})

test('任务冷启动、增量切模和手动交接均隔离其他目标、复核和过时版本',t=>{
  const {engine:{root}}=fixture(t)
  const e=new Engine(root,()=>{})
  const step={agent:'codex',model:'test',goal:'a',goalVersion:2,node:{title:'当前任务',meta:{}}}
  const run={id:'test',steps:[step,{goal:'b'},{goal:'a',review:true}],index:0,readOnlyDirect:true,
    snapshots:[{index:0,user:'OLD_VERSION',goalVersion:1},{index:1,user:'FOREIGN',handoff:{decisions:['OTHER_GOAL']},outcome:'ok'},
      {index:2,goalVersion:2,reply:'REVIEW_ONLY'},{index:0,goalVersion:2,user:'NEW_USER',reply:'NEW_RESULT'}]}
  for(const text of [e.transferContext(run,step,'codex','test','继续'),e.transferContext(run,step,'codex','test','继续',1),e.buildHandoffSummary(run,step,0).summary]){
    assert.match(text,/NEW_USER/)
    assert.doesNotMatch(text,/OLD_VERSION|FOREIGN|OTHER_GOAL|REVIEW_ONLY/)
  }
})

test('十个关联任务按 id 发送变化，恢复失败时全量重建',async t=>{
  const thread={turns:[]}
  const rows=Array.from({length:10},(_,i)=>({id:String(i),title:'task-'+i,status:'pending',updates:[{user:'补充'.repeat(400)}]}))
  const cold=composeContext(thread,'discussion')
  assert.ok(cold.tasks(false,rows).length<3000)
  const warm=composeContext(thread,'discussion',{context:cold.context,after:0})
  assert.equal(warm.tasks(true,rows),'')
  rows[8].updates[0].reply='只更新回答'
  const delta=warm.tasks(true,rows.reverse())
  assert.match(delta,/task-8.*只更新回答/)
  assert.doesNotMatch(delta,/task-[079]/)
  assert.equal(warm.context.linkedUpdates,1)
  assert.equal(warm.tasks(false,rows).split('task-').length,11)

  // Attaching ten cards must not consume ten dialogue turns and trigger
  // compaction before the first real update reaches the cached session.
  const api=fixture(t)
  for(const row of rows){
    api.engine.runs.set(row.id,{...row,steps:[],snapshots:[{kind:'followup',user:'原话',reply:'答复',end:1}]})
    await api.send('',{op:'attach-task',id:api.thread()?.id,run:row.id})
  }
  await api.send('有几项任务？')
  await api.send('检查进度')
  api.engine.runs.get('8').snapshots[0].reply='唯一变更'
  await api.send('最新结果')
  assert.equal(api.thread().capsule,undefined)
  assert.deepEqual(api.requests.map(body=>body.split('\n').filter(line=>line.startsWith('{"id":')).length),[10,0,1])
  assert.match(api.requests.at(-1),/唯一变更/)
})

test('总览和项目共享三次压缩的确认、临时要求、问题卡答复及编辑边界',()=>{
  for(const source of ['overview','discussion']){
    const thread={turns:[]}
    appendTurn(thread,{memory:true,temporary:'NOTE_1'})
    appendTurn(thread,{question:'FIRST_GOAL',answer:'提议 A',confirmed:[{text:'排除方案 B',seq:2}]})
    for(let i=0;i<3;i++){
      appendTurn(thread,{question:'最新目标'+i,questionAnswer:{question:'颜色',answer:'蓝色'}})
      compactDiscussion(thread,true,source)
      const prompt=conversationContext(thread,source)
      for(const s of ['FIRST_GOAL','NOTE_1','排除方案 B','颜色 → 蓝色','最新目标'+i])assert.equal(prompt.split(s).length,2,s)
    }
    thread.sessionsByModel=[{id:'stale'}]
    editWorkingNote(thread,'NOTE_2','NOTE_1')
    assert.equal(thread.sessionsByModel,undefined)
    assert.doesNotMatch(conversationContext(thread,source),/NOTE_1/)
    assert.throws(()=>editWorkingNote(thread,'','NOTE_1'),/已变更/)
    editWorkingNote(thread,'','NOTE_2')
    assert.doesNotMatch(conversationContext(thread,source),/NOTE_/)
    const after=thread.turns.length
    appendTurn(thread,{memory:true,temporary:'NOTE_3'})
    assert.match(conversationContext(thread,source,after),/NOTE_3/)
  }
})

test('工作记忆编辑后关闭任务原会话和缓存，过时或执行中的写入被拒绝',t=>{
  const {engine:{root}}=fixture(t)
  const engine=new Engine(root,()=>{})
  engine.persist=()=>{}
  const step={agent:'codex',node:{title:'demo',meta:{}},session:'old',sessionsByModel:[{id:'stale'}]}
  const run={id:'test',direct:true,status:'review_ready',index:0,steps:[step],snapshots:[{index:0,user:'ANCHOR',agent:'codex'}]}
  engine.runs.set(run.id,run)
  const view=()=>taskContextView(engine,run,step,'codex')
  const args={id:run.id,before:'',text:'临时规则',revision:view().revision}
  engine.editTaskNote(args)
  assert.equal(step.session,undefined)
  assert.equal(step.sessionsByModel,undefined)
  assert.match(step.handoffSummary,/ANCHOR/)
  assert.equal(view().memory.temporary,'临时规则')
  assert.throws(()=>engine.editTaskNote(args),/变化/)
  const remove={id:run.id,before:'临时规则',text:'',revision:view().revision}
  run.status='running'
  assert.throws(()=>engine.editTaskNote(remove),/执行/)
  run.status='review_ready'
  engine.editTaskNote(remove)
  assert.equal(view().memory.temporary,'')
})

test('按中文、版本、文件路径召回，记录来源和过期冲突提示，撤销后停止返回',t=>{
  const {engine:{root}}=fixture(t)
  writeProjectConventions(root,'禁止使用中文')
  const decision=recordDecisionMemory(root,{question:'导航栏默认语言',answer:'使用中文',threadId:'chat'})
  upsertEpisodicEntry(root,{...decision,at:Date.now()-91*86400000})
  const trace=[]
  const hits=recallMemory(root,'重做导航栏',{trace})
  assert.equal(hits[0].id,decision.id)
  assert.match(trace[0].warning,/90 天.*冲突/)
  deleteEpisodicEntry(root,decision.id)
  assert.deepEqual(recallMemory(root,'导航栏'),[])
  const run={id:'a',title:'目标',goalVersion:2,commit:'rev-781',status:'merged',files:['src/ui/color-box.ts'],
    snapshots:[{goalVersion:1,handoff:{decisions:['OBSOLETE']}},{goalVersion:2,handoff:{decisions:['MODEL_ONLY']}}]}
  recordTaskMemory(root,run)
  for(const query of ['rev-781','src\\ui\\color-box.ts','color-box.ts']){
    const [hit]=recallMemory(root,query)
    assert.equal(hit.id,'task:a')
    assert.deepEqual(hit.decisions,[])
    assert.deepEqual(hit.reports,['MODEL_ONLY'])
  }
  assert.deepEqual(recallMemory(root,'OBSOLETE'),[])
  recordTaskMemory(root,{...run,status:'failed'})
  assert.deepEqual(recallMemory(root,'rev-781'),[])
})
