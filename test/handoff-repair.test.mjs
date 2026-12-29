import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Engine,canCancelReview} from '../lib/engine.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {approvalRule,taskConsent} from '../lib/approval.mjs'
import {codexStream} from '../lib/codex-stream.mjs'
import {grokChannel} from '../lib/grok.mjs'
import {imageBlocks} from '../lib/vision.mjs'
import {launch,effortArgs} from '../lib/agents.mjs'
import {isShellWrite,isTestCmd} from '../lib/activity.mjs'
import {observeTestResult,testSpec,verificationHistory} from '../lib/test-evidence.mjs'
import {checkConflict,currentChecks,dispatchPrompt} from '../lib/handoff.mjs'
import {naturalCatalog,checkAssignments,requiredChoice} from '../lib/natural-routing.mjs'
import {modelInventory,catalog} from '../lib/planning.mjs'
import {quotaOf} from '../lib/routing.mjs'
import {quotaDecision} from '../lib/quota-wait.mjs'
import {fetchAccount,loginStatus} from '../lib/quotas.mjs'
import {estimateTurnUsd} from '../lib/ledger.mjs'
import {evaluateVerificationState} from '../lib/check-runner.mjs'
import {changes} from '../lib/git.mjs'
import {prepareDelivery} from '../lib/delivery.mjs'

function project(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-regress-')))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}))
  fs.mkdirSync(path.join(dir,'test'))
  fs.writeFileSync(path.join(dir,'PLAN.md'),'# test\n')
  return dir
}

test('审批按账号、项目子目录、精确调用和任务隔离，拒绝组合命令及高风险参数',t=>{
  const root=project(t),cwd=path.join(root,'test')
  const request=command=>({cwd,command})
  const rule=command=>approvalRule(request(command),root,'a','user')
  for(const cmd of ['git status --short','node --test','node --test test/a.test.mjs','npm run build','npm test','pnpm lint','cargo check','go test ./...'])
    assert.ok(rule(cmd),cmd)
  for(const cmd of ['git reset --hard','npm install','npm run deploy','node --test ../a.test.js','node --test --require=x.test.js',
    'npm test && echo x','npm test || pwd','npm test | cat','npm test > out','npm test; echo x','npm test $(pwd)','npm test\nnode -e x'])
    assert.equal(rule(cmd),undefined,cmd)
  assert.equal(approvalRule({command:'npm test',cwd:path.dirname(root)},root,'a','user'),undefined)
  const id='profile-consent',commands={[id]:{protocol:'antigravity',command:process.execPath}}
  const scheduler=new Scheduler({commands,runs:new Map(),agentNames:()=>[id]},()=>({}),()=>{})
  scheduler.observe(id,{email:'a@example.invalid',windows:[]})
  const before=scheduler.approvalIdentity(id)
  assert.ok(before&&!before.includes('example'))
  t.mock.method(Date,'now',()=>1e13)
  assert.equal(scheduler.approvalIdentity(id),before)
  const run={},local=()=>taskConsent(run,scheduler,id,root),cmd=request('npm test')
  local().remember(cmd)
  assert(local().allowed(cmd))
  assert(!local().allowed({...cmd,cwd:root}))
  assert(!local().allowed(request('npm run build')))
  assert(!taskConsent({},scheduler,id,root).allowed(cmd))
  scheduler.observe(id,{email:'b@example.invalid',windows:[]})
  assert(!local().allowed(cmd))
  scheduler.invalidate(id)
  scheduler.observe(id,{accountId:'provider-a'})
  const first=scheduler.approvalIdentity(id)
  assert(first&&!first.includes('provider-a'))
  scheduler.observe(id,{accountId:'provider-b'})
  assert.notEqual(scheduler.approvalIdentity(id),first)
  scheduler.loginState(id,'signed-out')
  assert.equal(scheduler.approvalIdentity(id),'')
  scheduler.invalidate(id)
})

test('Codex 新版决策及强制人工确认各自保持作用域',()=>{
  const sent=[],events=[]
  const rpc=codexStream({interactiveApproval:true,send:m=>sent.push(m),event:(...e)=>events.push(e),close(){}})
  rpc.receive({id:1,result:{}})
  rpc.receive({id:2,result:{thread:{id:'t'}}})
  rpc.receive({id:3,result:{turn:{id:'a'}}})
  const ask=params=>rpc.receive({id:9,method:'item/commandExecution/requestApproval',
    params:{command:'npm test',threadId:'t',turnId:'a',...params}})
  ask({decisions:[{type:'accept'},{type:'acceptForSession'}]})
  rpc.decide(9,'session')
  assert.equal(sent.at(-1).result.decision,'acceptForSession')
  ask({kind:'humanCommand'})
  assert.equal(events.at(-1)[1].singleUse,true)
  assert.throws(()=>rpc.decide(9,'session'))
  rpc.decide(9,true)
  ask({availableDecisions:['decline']})
  assert.equal(sent.at(-1).result.decision,'decline')
  rpc.ended()
})

const tap=(count,fail=0)=>['TAP version 13',...Array.from({length:count},(_,i)=>(i<fail?'not ':'')+'ok '+(i+1)+' - case '+i),
  '# tests '+count,'# pass '+(count-fail),'# fail '+fail,'# skipped 0','# cancelled 0','# todo 0'].join('\r\n')
const prefix='[Console]::OutputEncoding=[Text.Encoding]::UTF8;'
const ps=body=>'"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command "'+prefix+' '+body+'"'
const pipe=" 2>&1 | Out-File -Encoding utf8 .vision-test.log; Get-Content .vision-test.log -Encoding UTF8 | Select-String 'not ok|# fail|# pass|error:'"
const one='node --test test/a.test.mjs',all=one+' test/b.test.mjs'
test('PowerShell 同版本 203 项全绿覆盖早期失败，过期日志、筛选输出和改后未测不能通过',t=>{
  const cwd=project(t),log=path.join(cwd,'.vision-test.log')
  for(const f of ['a','b'])fs.writeFileSync(path.join(cwd,'test',f+'.test.mjs'),'// '+f)
  const action=(cmd,output)=>({label:ps(cmd+pipe),kind:'命令',status:'done',exitCode:0,cwd,output})
  const first=action(one,'# pass 1\n# fail 1'),last=action(all,'# pass 203\n# fail 0')
  assert.equal(isShellWrite(first.label),false)
  assert.equal(isShellWrite(first.label.replace('.vision-test.log','src.js')),true)
  assert(isTestCmd(prefix+one))
  assert.equal(testSpec(last.label).cmd,all)
  assert.equal(testSpec(ps(one+" | Tee-Object -FilePath .\\out.log | Select-String '# pass'")).log,'out.log')
  assert(!testSpec(ps(one+pipe+'; Set-Content x y')))
  const time=Date.now()-5000
  fs.writeFileSync(log,tap(2,1))
  const old={...first}
  observeTestResult(cwd,old,time)
  assert.equal(old.tap.fail,1)
  fs.writeFileSync(log,'\uFEFF'+tap(203),'utf16le')
  const current={...last}
  observeTestResult(cwd,current,time)
  assert.equal(current.tap.ids.length,203)
  const change={kind:'编辑',label:'src.js',status:'done'}
  const turn={time,end:Date.now(),cwd,index:0,tree:'T',exitCode:0,checkScope:'x',role:'work',activities:[old,change,current]}
  assert.equal(checkConflict([turn],'T'),'')
  assert.deepEqual(currentChecks([turn],'T'),[all])
  assert(checkConflict([{...turn,activities:[old,current,change]}],'T'))
  const stale={...last}
  observeTestResult(cwd,stale,Date.now()+60000)
  assert(stale.unproven&&!stale.suite)
  const partial={...first,label:ps(one+" | Select-String '# pass'"),output:'# pass 203'}
  observeTestResult(cwd,partial,time)
  assert(partial.unproven&&!partial.suite)
  const review={review:true,ephemeral:true,node:{meta:{},title:'复核'},prompt:'核对'}
  const work={node:{meta:{},title:'实现'}}
  const run={cwd,index:1,steps:[work,review],snapshots:[{...turn,activities:[first,change,last]}]}
  const recovered=verificationHistory(run,'T')
  assert.equal(checkConflict(recovered,'T'),'')
  assert.equal(last.suite,undefined)
  assert.equal(verificationHistory(run,'other')[0].activities.at(-1).suite,undefined)
  const {prompt}=dispatchPrompt(run,review,[],{reviewTree:'T',files:['src.js'],diff:'+update'})
  assert.match(prompt,/203/)
  assert.doesNotMatch(prompt,/复验仍有失败/)
})

test('Antigravity ACP 文本和图片均按模型、思考强度、权限发送，工具更新产生真实证据',()=>{
  for(const blocks of [[],[{type:'image',mimeType:'image/png',data:'AQ=='}]]){
    const sent=[],events=[],prompt='abc'.repeat(30000)
    const rpc=grokChannel({agy:true,blocks,model:'gemini-4-neon-medium',prompt,cwd:'p',interactiveApproval:true,
      send:m=>sent.push(m),event:(...e)=>events.push(e),close(){}})
    const reply=(method,result)=>{
      assert.equal(sent.at(-1).method,method)
      rpc.receive({id:sent.at(-1).id,result})
    }
    reply('initialize',{agentCapabilities:{promptCapabilities:{image:true}}})
    reply('session/new',{sessionId:'s',configOptions:[
      {id:'model',category:'model',options:[{value:'gemini-4-neon'}]},
      {id:'thought_level',category:'thought_level',options:[{value:'medium'}]}]})
    assert.equal(sent.at(-1).params.value,'gemini-4-neon')
    reply('session/set_config_option',{})
    assert.equal(sent.at(-1).params.value,'medium')
    reply('session/set_config_option',{})
    const turn=sent.at(-1)
    assert.equal(turn.method,'session/prompt')
    assert.deepEqual(turn.params.prompt,[{type:'text',text:prompt},...blocks])
    const tool={kind:'execute',toolCallId:'t',title:'Run',rawInput:{CommandLine:'npm test'}}
    rpc.receive({method:'session/request_permission',id:100,params:{sessionId:'s',toolCall:tool,
      options:[{kind:'allow_once',optionId:'x'},{kind:'allow_always',optionId:'y'}]}})
    assert.equal(events.at(-1)[1].session,true)
    rpc.decide(100,'session')
    assert.equal(sent.at(-1).result.outcome.optionId,'y')
    const update=u=>rpc.receive({method:'session/update',params:{sessionId:'s',update:u}})
    update({...tool,sessionUpdate:'tool_call',status:'in_progress'})
    update({toolCallId:'t',sessionUpdate:'tool_call_update',status:'completed',rawOutput:{exitCode:0,stdout:tap(2)}})
    const a=events.at(-1)[1]
    assert.equal(a.label,'npm test')
    assert.equal(a.exitCode,0)
    assert.equal(a.tap.pass,2)
    assert(!events.some(([k])=>k==='permissionDenied'))
    update({sessionUpdate:'agent_message_chunk',content:{text:'ok'}})
    rpc.receive({id:turn.id,result:{stopReason:'end_turn'}})
    assert.deepEqual(events.at(-1),['message','ok'])
  }
})

test('独立复核为建议型，返回 UNVERIFIED 时保持 review_ready 不锁死交付',async t=>{
  const root=project(t),file=path.join(root,'mock.cjs')
  fs.writeFileSync(path.join(root,'app.txt'),'old')
  fs.writeFileSync(file,[
    'const fs=require("node:fs"),prompt=fs.readFileSync(0,"utf8")',
    'const review=prompt.includes("最终只读验收")||prompt.includes("只读复核")',
    'if(!review)fs.writeFileSync("app.txt","new")',
    'console.log(JSON.stringify({type:"thread.started",thread_id:"sid"}))',
    'const text=review?\'VERDICT_JSON {"verdict":"UNVERIFIED","defects":[],"unverified":["需要证据"]}\':"已修改"',
    'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}))',
  ].join('\n'))
  const engine=new Engine(root,()=>{},{codex:{protocol:'codex',command:process.execPath,transport:'exec',args:[file],models:['work','rev']}})
  engine.folder=true
  const {run}=engine.dispatch({task:'@codex:work 修改 app.txt',requestId:crypto.randomUUID()})
  async function wait(status){
    const deadline=Date.now()+12000
    while(['starting','running'].includes(run.status)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,30))
    assert.equal(run.status,status,run.error)
  }
  await wait('review_ready')
  const {reviewTree}=changes(run,true)
  engine.action(run.id,'review','',reviewTree,'@codex:rev')
  await wait('review_ready')
  assert.doesNotMatch(run.error||'',/任务已移除/)
  assert.equal(run.steps.at(-1).session,'sid')
  assert.equal(run.snapshots.at(-1).verdict.state,'UNVERIFIED')
  assert.equal(prepareDelivery(engine,run,reviewTree).reviewTree,reviewTree)
  assert.throws(()=>prepareDelivery(engine,run,'old'),/工作区已有新改动/)
})

test('大纲同步失败保留任务的实际阻塞原因',t=>{
  const root=project(t),engine=new Engine(root,()=>{},{})
  const run={auto:true,status:'blocked',error:'实际错误',steps:[{node:{meta:{uid:'removed'}}},{ephemeral:true}]}
  t.mock.method(engine,'persist',()=>{})
  const warning=t.mock.method(console,'warn',()=>{})
  engine.syncOutline(run,'running')
  assert.equal(warning.mock.callCount(),1)
  assert.equal(run.error,'实际错误')
})

test('规划目录提供标签与强度供模型理解，模型列表保留未知额度、未登录及纯文本型号',async()=>{
  const id='gemini-4-neon-medium'
  const cfg={preferences:{excludedModels:['antigravity:'+id]}}
  const r={agent:'ag',protocol:'antigravity',available:true,login:'unknown',reserve:20,
    models:[id,'gemini-4-neon-high','gemini-4-carbon-low','gemini-4-helium-xhigh','gpt-6-luna'],
    windows:[{at:Date.now(),group:'A',description:'Other',remaining:0}],
    modelMeta:[{id,label:'Gemini Neon (Medium)',vision:true},{id:'gpt-6-luna',vision:false}]}
  assert.equal(quotaOf(r,Date.now(),id).blocked,false)
  const narrowed={...r,windows:[{group:'A',description:'Models: Gemini Neon',remaining:81,at:Date.now()},
    {group:'B',description:'Models: Gemini Carbon',remaining:0,at:Date.now()}]}
  assert.equal(quotaOf(narrowed,Date.now(),id).remaining,81)
  assert.equal(quotaOf(narrowed,Date.now(),r.models[2]).blocked,true)
  assert.equal(quotaOf(narrowed,Date.now(),r.models[3]).unknown,true)
  assert.equal(catalog([r]).length,0)
  const inventory=modelInventory([r],cfg,true)
  assert.equal(inventory.length,5)
  assert.equal(inventory[0].available,true)
  assert.equal(inventory[0].automatic,false)
  assert.match(inventory.at(-1).reason,/不支持图片/)
  assert.equal(modelInventory([{...r,login:'signed-out'}],cfg)[0].available,false)
  const engine={scheduler:{settings:()=>cfg,ids:()=>['owner','ag'],resources:()=>[r]}}
  for(const [name,index] of [['Gemini Neon (Medium)',0],['Neno 中',0],['Neon高',1],['低强度Carbon',2],['Helium超高',3],['Luna',4]]){
    const result=await naturalCatalog(engine,'owner')
    assert.ok(result.prompt.includes('Gemini Neon (Medium)'))
    const token=inventory[index].token
    const intent={models:[{step:1,token}]}
    assert.equal(requiredChoice(result,token).token,token,name)
    assert.throws(()=>checkAssignments(intent,[{assignment:'@other'}]),/分工不一致/)
    checkAssignments(intent,[{assignment:token}])
  }
})

test('Antigravity 登录、额度、失败缓存过期、按模型限流及零预留线',async t=>{
  const root=project(t)
  const query=message=>({cmd:process.execPath,prefix:['-e','console.log('+JSON.stringify(message)+')','--'],cwd:root,protocol:'antigravity',env:process.env})
  assert.equal(await loginStatus(query('Not signed in')),'signed-out')
  const signed=await fetchAccount(query('Signed in as a@example.invalid'))
  assert.equal(signed.login,'ready')
  assert.equal(signed.email,'a@example.invalid')
  const id='quota-ttl'
  const commands={[id]:{protocol:'antigravity',command:process.execPath,args:['-e','process.exit(1)','--'],models:['A','B']}}
  const s=new Scheduler({root,commands,runs:new Map(),agentNames:()=>[id]},()=>({}),()=>{})
  const account=()=>s.resources(id,true,true).find(r=>r.agent===id)
  await s.readAccount(id)
  assert(account().unavailable)
  const now=Date.now()+61000
  t.mock.method(Date,'now',()=>now)
  assert(!account().unavailable)
  s.block(id,'A','429')
  assert(quotaOf(account(),now,'A').blocked)
  assert(!quotaOf(account(),now,'B').blocked)
  assert.equal(account().blockedUntil,undefined)
  const a={available:true,windows:[{window:'5h',at:now,remaining:1}]}
  assert(quotaDecision(a,{}, {required:[]},now,now,0).ready)
  assert(quotaDecision(a,{}, {required:[]},now,now,1).low)
  s.invalidate(id)
})

test('传图前限制大小，校验 OpenCode 和 Pi 的文本模型，强度后缀共享计价',t=>{
  const cwd=project(t),file=path.join(cwd,'big.png')
  fs.writeFileSync(file,'')
  fs.truncateSync(file,9*1024*1024)
  assert.throws(()=>imageBlocks([file]),/8 MiB/)
  fs.truncateSync(file,7*1024*1024)
  assert.throws(()=>imageBlocks([file,file,file]),/20 MiB/)
  for(const agent of ['opencode','pi']){
    const commands={[agent]:{protocol:agent,command:process.execPath,models:['txt']}}
    assert.throws(()=>launch({agent,commands,model:'txt',cwd,resource:{textOnly:['txt']},materials:{images:[file]}},()=>{}),/不支持图片/)
  }
  assert.deepEqual(effortArgs('antigravity','medium'),['--effort','medium'])
  for(const suffix of ['','-low','-medium','-high','-xhigh'])
    assert.equal(estimateTurnUsd([{input:10000,output:1000}],'gemini-4-neon'+suffix),.045)
})
