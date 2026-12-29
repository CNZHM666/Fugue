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

function windowsThread(options={},configReply={result:{config:{windows:null}}},policyReply={result:{requirements:null}}){
  const calls=[]
  const rpc=codexStream({windows:true,cwd:'C:/test',interactiveApproval:true,permission:'default',
    send:x=>calls.push(x),event(){},close(){},...options})
  rpc.receive({id:1,result:{}})
  if(calls.at(-1).method==='config/read'){
    assert.deepEqual(calls.at(-1).params,{cwd:'C:/test',includeLayers:false})
    rpc.receive({id:calls.at(-1).id,...configReply})
  }
  if(calls.at(-1).method==='configRequirements/read')rpc.receive({id:calls.at(-1).id,...policyReply})
  const thread=calls.at(-1)
  assert.equal(thread.method,options.session?'thread/resume':'thread/start')
  assert.equal(thread.params.threadId,options.session)
  rpc.receive({id:thread.id,result:{thread:{id:'existing'}}})
  assert.equal(calls.filter(x=>x.method==='turn/start').length,1)
  rpc.ended()
  return {params:thread.params,requests:calls.map(x=>x.method)}
}

test('Windows 未配置沙箱时仅在当前可写线程优先选择 MXC，恢复会话和审批策略保持不变',()=>{
  for(const session of [undefined,'existing']){
    for(const [options,approval,reviewer] of [
      [{},'on-request','user'],[{permission:'auto'},'on-request','auto_review'],[{interactiveApproval:false},'never',undefined]
    ]){
      const {params}=windowsThread({session,...options})
      assert.equal(params.sandbox,'workspace-write')
      assert.deepEqual(params.config,{'features.prefer_mxc':true})
      assert.equal(params.approvalPolicy,approval)
      assert.equal(params.approvalsReviewer,reviewer)
    }
  }
  const requirements={allowedWindowsSandboxImplementations:['mxc'],allowedSandboxModes:['workspace-write']}
  assert.deepEqual(windowsThread({},undefined,{result:{requirements}}).params.config,{'features.prefer_mxc':true})
})

test('Windows 尊重已有沙箱、权限配置和受管限制，查询失败时沿用原请求',()=>{
  const unsupported={error:{code:-32601,message:'Method not found'}}
  const configs=[
    null,[],{windows:{sandbox:'elevated'}},{windows:{sandbox:'unelevated'}},{windows:{sandbox:'mxc'}},
    {windows:{allow_mxc:false}},{features:{prefer_mxc:false}},{features:{prefer_mxc:true}},
    {sandbox_mode:'read-only'},{default_permissions:'restricted'}
  ]
  for(const reply of [unsupported,{result:{}},...configs.map(config=>({result:{config}}))]){
    const {params,requests}=windowsThread({},reply)
    assert.ok(!requests.includes('configRequirements/read'))
    assert.equal(params.config,undefined)
  }
  const policies=[
    false,[],{allowedWindowsSandboxImplementations:['elevated']},
    {allowedSandboxModes:['read-only']},{allowedSandboxModes:{}},{featureRequirements:{prefer_mxc:false}},
    {allowedPermissionProfiles:{restricted:true}},{defaultPermissions:'restricted'}
  ]
  for(const reply of [unsupported,{result:{}},...policies.map(requirements=>({result:{requirements}}))]){
    const {params,requests}=windowsThread({},undefined,reply)
    assert.ok(requests.includes('configRequirements/read'))
    assert.equal(params.config,undefined)
    assert.equal(params.approvalPolicy,'on-request')
  }
})

test('Windows 规划、审核和完全访问不探测或改写沙箱',()=>{
  for(const [options,sandbox] of [[{permission:'readonly'},'read-only'],[{review:true,permission:'auto'},'read-only'],
    [{review:true,permission:'full'},'read-only'],[{permission:'full'},'danger-full-access']]){
    const {params,requests}=windowsThread(options)
    assert.ok(!requests.includes('config/read'))
    assert.equal(params.config,undefined)
    assert.equal(params.sandbox,sandbox)
    assert.equal(params.approvalPolicy,'never')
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
     assert.deepEqual(permissionArgs(protocol,mode,true),protocol==='codex'?['--sandbox','read-only']:protocol==='antigravity'?['--mode','plan']:[])
   }
   assert.deepEqual(permissionArgs(protocol,'invalid'),protocol==='codex'?['--sandbox','workspace-write']:[])
 }
 assert.deepEqual(permissionArgs('claude','default'),['--permission-mode','acceptEdits'])
 assert.deepEqual(permissionArgs('claude','default',true),[])
})
