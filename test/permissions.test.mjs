import test from 'node:test'
import assert from 'node:assert/strict'
import {permissionArgs} from '../lib/agents.mjs'
import {codexStream} from '../lib/codex-stream.mjs'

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
