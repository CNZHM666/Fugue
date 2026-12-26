import test from 'node:test'
import assert from 'node:assert/strict'
import {permissionArgs} from '../lib/agents.mjs'
import {codexStream} from '../lib/codex-stream.mjs'
import {recordEvent} from '../lib/activity.mjs'

test('文件交付只在确定只读且禁止审批时提前阻塞，不影响按需审批和只读调查',()=>{
  for(const [requireWrite,approvalPolicy,sandbox,blocked] of [
    [true,'never','readOnly',true],[true,'on-request','readOnly',false],
    [true,'never','workspaceWrite',false],[false,'never','readOnly',false],[true,undefined,'readOnly',false]
  ]){
    const calls=[],events=[]
    const rpc=codexStream({send:x=>calls.push(x),event:(...a)=>events.push(a),close(){},requireWrite,
      permission:requireWrite?'auto':'readonly',interactiveApproval:true})
    rpc.receive({id:1,result:{}})
    if(!requireWrite)assert.equal(calls.at(-1).params.sandbox,'read-only')
    rpc.receive({id:2,result:{thread:{id:'t'},sandbox:{type:sandbox},approvalPolicy}})
    assert.equal(calls.some(c=>c.method==='turn/start'),!blocked)
    assert.equal(events.some(([kind])=>kind==='permissionDenied'),blocked)
    rpc.ended()
  }
})

test('只记录 Codex 回报的权限摘要，不将工作区写请求当成已获授权',()=>{
  const turn={time:Date.now()}
  const rpc=codexStream({send(){},event(){},close(){},permission:'auto',onPhase:p=>recordEvent(turn,'phase',p)})
  rpc.receive({id:1,result:{}})
  rpc.receive({id:2,result:{thread:{id:'t'},sandbox:{type:'readOnly',roots:['private']},approvalPolicy:'on-request'}})
  assert.deepEqual(turn.runtimePermissions,{requested:'workspace-write',sandbox:'read-only',approval:'on-request'})
  rpc.ended()
})

test('Codex native permissions apply to both new and resumed threads, never review',()=>{
 for(const session of [undefined,'existing']){
  for(const permission of ['default','auto','full']){
   for(const review of [false,true]){
    const calls=[]
    const rpc=codexStream({send:v=>calls.push(v),event:()=>{},close:()=>{},permission,review,session})
    rpc.receive({id:1,result:{}})
    const {method,params}=calls.at(-1)
    assert.equal(method,session?'thread/resume':'thread/start')
    assert.equal(params.sandbox,review?'read-only':permission==='full'?'danger-full-access':'workspace-write')
    const auto=!review&&permission==='auto'
    assert.equal(params.approvalPolicy,auto?'on-request':'never')
    assert.equal(params.approvalsReviewer,auto?'auto_review':undefined)
    rpc.ended()
   }
  }
 }
})

test('CLI permission arguments respect adapter support and read-only overrides',()=>{
 for(const [protocol,auto,full] of [
   ['codex',['--approve-for-me'],['--sandbox','danger-full-access']],
   ['claude',['--permission-mode','auto'],['--permission-mode','bypassPermissions']],
   ['antigravity',['--mode','auto'],['--dangerously-skip-permissions']],
   ['text',[],[]]
 ]){
   assert.deepEqual(permissionArgs(protocol,'auto'),auto)
   assert.deepEqual(permissionArgs(protocol,'full'),full)
   for(const mode of ['full','auto','default']){
     assert.deepEqual(permissionArgs(protocol,mode,true),protocol==='codex'?['--sandbox','read-only']:[])
   }
   assert.deepEqual(permissionArgs(protocol,'invalid'),protocol==='codex'?['--sandbox','workspace-write']:[])
 }
 assert.deepEqual(permissionArgs('claude','default'),['--permission-mode','acceptEdits'])
 assert.deepEqual(permissionArgs('claude','default',true),[])
})
