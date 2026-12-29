import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {accountFamily,relayCandidates} from '../lib/relay.mjs'
import {nativeRuntime} from '../lib/native-runtime.mjs'
import {runCursor} from '../lib/cursor-sdk.mjs'
import {runClaude} from '../lib/claude-sdk.mjs'
import {codexStream} from '../lib/codex-stream.mjs'
import {piChannel} from '../lib/pi-rpc.mjs'
import {launch,protocolCapabilities,checkAgent,agentConfig,effortArgs} from '../lib/agents.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {Engine} from '../lib/engine.mjs'
import {sessionBinding} from '../lib/model-sessions.mjs'
import {modelInventory} from '../lib/planning.mjs'
import {acpChannel,acpPreset} from '../lib/acp.mjs'

function temp(t){
  const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-sdk-')))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:5}))
  return cwd
}

test('Cursor SDK uses isolated local storage, scoped approvals, tools, images, steering and a completed checkpoint',async t=>{
  const cwd=temp(t),events=[],steered=[]
  let sent,config,closed=false
  const sdk={
    JsonlLocalAgentStore:class{
      constructor(root){
        assert(!root.includes('example-secret'))
        this.runs={get:async()=>({latestCheckpointRef:{rootBlobId:'ref'}})}
      }
    },
    Agent:{async create(options){
      config=options
      return {agentId:'native',close(){closed=true},async send(message,opts){
        assert(!sent)
        sent={message,opts}
        return {id:'run',async steer(text){steered.push(text);return 'complete_delivered'},
          async *stream(){
            assert(handle.steer('add tests'))
            const decision=await options.local.onToolApproval({kind:'shell',command:'npm test',workingDirectory:cwd})
            assert.equal(decision.kind,'approved')
            yield {type:'assistant',run_id:'stale',message:{content:[{type:'text',text:'stale'}]}}
            yield {type:'tool_call',call_id:'t',name:'shell',status:'running',args:{command:'npm test'}}
            yield {type:'tool_call',call_id:'t',name:'shell',status:'completed',result:{exitCode:0,stdout:'ok'}}
            yield {type:'task',status:'finished',text:'child done'}
            yield {type:'assistant',message:{content:[{type:'text',text:'done'}]}}
          },
          wait:async()=>({status:'finished',result:'done',usage:{inputTokens:4,outputTokens:1,totalTokens:5}})}
      }}
    }}
  }
  const handle=nativeRuntime({agent:'grok-2',cwd,protocol:'cursor-sdk',apiKey:'example-secret',interactiveApproval:true,
    model:'grok',prompt:'private',blocks:[{mimeType:'image/png',data:'Zm9v'}],mcp:{url:'http://localhost/',token:'mcp'}},
    (name,value)=>{events.push([name,value]);if(name==='approval'&&value)handle.decide(value.id,true)},ctx=>runCursor(ctx,sdk))
  await handle.result
  assert.deepEqual(events.filter(([n])=>n==='error'),[])
  assert.equal(config.cloud,undefined)
  assert.equal(config.local.cwd,cwd)
  assert.equal(config.local.enableAgentRetries,false)
  assert.equal(sent.opts.mcpServers.fugue.headers.Authorization,'Bearer mcp')
  assert.equal(sent.message.images[0].data,'Zm9v')
  assert.deepEqual(steered,['add tests'])
  assert(closed)
  assert.equal(events.find(([n])=>n==='meter')[1][0].total,5)
  assert(events.some(([n,v])=>n==='checkpoint'&&/^csdk\.s[0-9a-f-]{36}\.native\.run$/.test(v)))
  assert(events.some(([n,v])=>n==='activity'&&v.exitCode===0))
  assert.deepEqual(events.filter(([n])=>n==='message'),[['message','done']])
  assert(!JSON.stringify(events).includes('stale'))
  assert.deepEqual(events.at(-1),['exit',0])
})

test('SDK resume forks a saved checkpoint on rewind and rejects foreign session IDs',async t=>{
  const cwd=temp(t)
  let created,resumed
  const sdk={JsonlLocalAgentStore:class{
    agents={get:async()=>({cwd}),create:async({agent})=>created=agent}
    runs={get:async()=>({status:'finished',latestCheckpointRef:{rootBlobId:'saved'}})}
  },Agent:{async resume(id){resumed=id;throw Error('stop before submission')}}}
  const ctx={cwd,agent:'g',apiKey:'x',signal:new AbortController().signal}
  await assert.rejects(runCursor({...ctx,session:'acp'},sdk),/其他后端/)
  await assert.rejects(runCursor({...ctx,session:'csdk.native.id'},sdk),/stop before submission/)
  assert.equal(created.latestCheckpoint.rootBlobId,'saved')
  assert.equal(created.agentId,resumed)
  assert.notEqual(resumed,'native')
})

test('Cursor SDK worker rejects an ACP session without a paid request, exposing a secret or falling back',async t=>{
  const cwd=temp(t),events=[]
  fs.writeFileSync(path.join(cwd,'.env'),'CURSOR_API_KEY=example-secret\nXAI_API_KEY=wrong-account')
  const commands={personal:{protocol:'cursor-sdk',profileDir:cwd,keyProfile:true}}
  const options={agent:'personal',cwd,commands,session:'acp-session',prompt:'test',interactiveApproval:true}
  assert.equal(checkAgent('personal',commands).available,true)
  assert.equal(agentConfig('personal',commands).env.XAI_API_KEY,undefined)
  assert.throws(()=>launch({...options,review:true},()=>{}),/只读/)
  assert.throws(()=>launch({...options,interactiveApproval:false},()=>{}),/审批/)
  await new Promise((resolve,reject)=>{
    const handle=launch(options,(n,v)=>{events.push([n,v]);if(n==='exit'){clearTimeout(timer);resolve()}})
    const timer=setTimeout(()=>{handle.kill();reject(Error('worker timeout'))},25000)
  })
  assert.equal(events.filter(([n])=>n==='exit').length,1)
  assert.match(JSON.stringify(events),/其他后端/)
  assert.doesNotMatch(JSON.stringify(events),/example-secret|wrong-account/)
  const scheduler=new Scheduler({commands},()=>({}))
  const key=scheduler.quotaKey('personal')
  assert(!key.includes('example-secret'))
  fs.writeFileSync(path.join(cwd,'.env'),'CURSOR_API_KEY=new-key')
  assert.notEqual(scheduler.quotaKey('personal'),key)
  assert(!protocolCapabilities('cursor-sdk').permissions.includes('readonly'))
})

test('Claude SDK uses the bound executable and structured tool approvals without accepting subagent results',async t=>{
  const cwd=temp(t),events=[]
  const sdk={async *query({options,prompt}){
    assert.equal(options.pathToClaudeCodeExecutable,'custom-claude')
    assert.equal(options.permissionMode,'default')
    assert.equal(options.resume,'a')
    for await(const item of prompt)assert.equal(item.message.content[0].text,'work')
    const result=await options.canUseTool('Bash',{command:'npm test'})
    assert.equal(result.behavior,'allow')
    yield {type:'system',session_id:'a',subtype:'init'}
    yield {type:'result',parent_tool_use_id:'nested',result:'wrong'}
    yield {type:'result',subtype:'success',result:'right',usage:{input_tokens:4,output_tokens:5}}
  }}
  const handle=nativeRuntime({protocol:'claude',session:'a',prompt:'work',file:'custom-claude',cwd,interactiveApproval:true},
    (n,v)=>{events.push([n,v]);if(n==='approval'&&v)handle.decide(v.id,true)},ctx=>runClaude(ctx,sdk))
  await handle.result
  assert.deepEqual(events.filter(([n])=>n==='message'),[['message','right']])
  assert.deepEqual(events.at(-1),['exit',0])
  assert.deepEqual(effortArgs('claude-sdk','high'),['--effort','high'])
  assert.deepEqual(effortArgs('opencode-server','low'),[])
})

test('Codex and Pi bind live corrections to one active turn and never replay uncertain delivery',()=>{
  const frames=[],events=[],opts={send:x=>frames.push(x),event:(...e)=>events.push(e),close(){},prompt:'work',cwd:'d'}
  const codex=codexStream({...opts,interactiveApproval:true})
  assert.equal(codex.steer('before'),false)
  codex.receive({id:1,result:{}})
  codex.receive({id:2,result:{thread:{id:'t'}}})
  codex.receive({id:3,result:{turn:{id:'r'}}})
  assert(codex.steer('more'))
  assert.equal(frames.at(-1).method,'turn/steer')
  assert.equal(frames.at(-1).params.expectedTurnId,'r')
  assert.equal(codex.steer('duplicate'),false)
  codex.receive({id:frames.at(-1).id,result:{turnId:'r'}})
  assert.deepEqual(events.at(-1),['steerAccepted','more'])
  codex.receive({method:'item/fileChange/requestApproval',id:99,params:{threadId:'t',turnId:'r',itemId:'i'}})
  assert.equal(events.at(-1)[1].singleUse,true)
  codex.decide(99,false)
  assert.equal(frames.at(-1).result.decision,'decline')
  assert(codex.steer('uncertain'))
  codex.receive({method:'turn/completed',params:{threadId:'t',turn:{id:'r',status:'completed'}}})
  assert.deepEqual(events.at(-1),['steerUnknown','uncertain'])
  assert(!codex.steer('late'))
  const pi=piChannel(opts)
  pi.receive({type:'extension_ui_request',method:'notify',message:'fugue:ready'})
  pi.receive({type:'response',id:'state',success:true,command:'get_state',data:{sessionId:'a',model:{id:'m'}}})
  assert(pi.steer('test'))
  assert.equal(frames.at(-1).type,'steer')
  pi.receive({type:'response',id:frames.at(-1).id,success:false})
  assert.deepEqual(events.at(-1),['steerRejected','test'])
  pi.interrupt()
})

test('engine prefers live steering, queues resumable turns, and keeps same-account SDK model switches native',t=>{
  const engine=new Engine(temp(t),()=>{},{g:{protocol:'cursor-sdk'}})
  engine.persist=()=>{}
  const step={agent:'g',session:'csdk.native',model:'a',node:{title:'work',meta:{}}}
  const turn={queue:['earlier']}
  const run={id:'id',status:'running',index:0,steps:[step],snapshots:[turn]}
  step.sessionKey=sessionBinding(engine,'g',run,step)
  engine.runs.set(run.id,run)
  engine.live.set(run.id,{steer:()=>true,kill:()=>assert.fail()})
  engine.action(run.id,'steer','live',1)
  assert.equal(turn.liveCorrection,'live')
  assert.throws(()=>engine.action(run.id,'steer','again',1),/回执/)
  delete turn.liveCorrection
  engine.live.set(run.id,{kill:()=>assert.fail()})
  engine.action(run.id,'steer','later',1)
  assert.deepEqual(turn.queue,['earlier','later'])
  engine.switchStep(run,step,{agent:'g',model:'b'},'next')
  assert.equal(step.session,'csdk.native')
  assert.equal(step.model,'b')
})

test('Grok ACP honors probed limits and never turns a task approval into a permanent grant',()=>{
  const frames=[],events=[]
  const rpc=acpChannel({protocol:'grok',prompt:'work',interactiveApproval:true,send:v=>frames.push(v),event:(...e)=>events.push(e),close(){}})
  rpc.receive({id:1,result:{authMethods:[{id:'cached_token'}],agentCapabilities:{loadSession:false}}})
  rpc.receive({id:2,result:{}})
  rpc.receive({id:3,result:{sessionId:'a'}})
  rpc.receive({id:4,method:'session/request_permission',params:{sessionId:'a',toolCall:{title:'Edit'},options:[
    {kind:'allow_once',optionId:'once'},{kind:'allow_always',optionId:'always'}]}})
  assert.equal(events.at(-1)[1].session,false)
  rpc.decide(4,true)
  assert.equal(frames.at(-1).result.outcome.optionId,'once')
  assert(!events.some(([k])=>k==='session'))
  rpc.interrupt()
  const [row]=modelInventory([{available:true,agent:'g',protocol:'cursoragent',adapter:'grok',models:['m'],
    modelMeta:[{id:'m',vision:false,mcp:false,resumable:false}]}])
  assert(!row.read&&!row.vision&&!row.resumable&&!row.mcp)
})

function mockOpenCode(){
  const http=require('node:http')
  const fs=require('node:fs')
  let sse,answer
  const server=http.createServer(async(req,res)=>{
    if(req.headers.authorization!=='Basic '+Buffer.from('opencode:'+process.env.OPENCODE_SERVER_PASSWORD).toString('base64')){
      res.writeHead(401);return res.end()
    }
    const url=req.url.split('?')[0]
    let body=''
    req.setEncoding('utf8')
    for await(const chunk of req)body+=chunk
    const emit=v=>sse.write('data: '+JSON.stringify(v)+'\n\n')
    const json=(dest,data)=>{dest.writeHead(200,{'Content-Type':'application/json'});dest.end(JSON.stringify(data))}
    if(url==='/session')return json(res,{id:'s1',directory:process.cwd()})
    if(url==='/event'){
      sse=res
      res.writeHead(200,{'Content-Type':'text/event-stream'})
      emit({type:'server.connected',properties:{}})
      return
    }
    if(url==='/session/s1/message'){
      answer=res
      fs.appendFileSync('request.json',body)
      emit({type:'message.part.updated',properties:{part:{sessionID:'stale',type:'text',id:'m',text:'stale'}}})
      emit({type:'message.part.updated',properties:{part:{sessionID:'s1',messageID:'user',type:'text',id:'u',text:'stale'}}})
      emit({type:'message.updated',properties:{info:{sessionID:'s1',role:'assistant',id:'a'}}})
      emit({type:'message.part.updated',properties:{part:{sessionID:'s1',messageID:'a',type:'text',id:'m',text:'hel'}}})
      emit({type:'message.part.delta',properties:{sessionID:'s1',messageID:'a',field:'text',partID:'m',delta:'lo'}})
      emit({type:'permission.asked',properties:{sessionID:'s1',id:'perm',permission:'bash',metadata:{command:'npm test'}}})
      return
    }
    if(url==='/permission/perm/reply'){
      json(res,true)
      json(answer,{info:{sessionID:'s1'},parts:[{type:'text',text:JSON.parse(body).reply}]})
      return
    }
    res.writeHead(400);res.end()
  })
  server.listen(0,'127.0.0.1',()=>console.log('opencode server listening on http://127.0.0.1:'+server.address().port))
}

test('OpenCode Server uses loopback auth, SSE, exactly one POST, correct model and per-call approvals',async t=>{
  const cwd=temp(t),events=[],file=path.join(cwd,'mock.cjs')
  fs.writeFileSync(file,'('+mockOpenCode.toString()+')()')
  const commands={oc:{protocol:'opencode',command:process.execPath,args:[file],transport:'server'}}
  await new Promise((resolve,reject)=>{
    const handle=launch({agent:'oc',commands,cwd,model:'provider/id/with-path',effort:'high',prompt:'长'.repeat(78000),interactiveApproval:true},
      (n,v)=>{events.push([n,v]);if(n==='approval'&&v)handle.decide(v.id,true)
        if(n==='exit'){clearTimeout(timer);resolve()}})
    const timer=setTimeout(()=>{handle.kill();reject(Error('Server timeout'))},25000)
  })
  assert.deepEqual(events.filter(([n])=>n==='error'),[])
  assert.deepEqual(events.filter(([n])=>n==='message'),[['message','once']])
  assert.deepEqual(events.filter(([n])=>n==='partial'),[['partial','hel'],['partial','hello']])
  const req=JSON.parse(fs.readFileSync(path.join(cwd,'request.json'),'utf8'))
  assert.equal(req.parts[0].text.length,78000)
  assert.equal(req.variant,'high')
  assert.deepEqual(req.model,{modelID:'id/with-path',providerID:'provider'})
  assert.deepEqual(events.at(-1),['exit',0])
})

test('ACP profiles only use known presets and never share launch arguments',()=>{
  const gh=acpPreset('copilot-acp')
  assert.equal(gh.command,'copilot')
  assert.equal(gh.protocol,'acp')
  gh.args.push('--unsafe')
  assert.deepEqual(acpPreset('copilot-acp').args,['--acp'])
  const kiro=acpPreset('kiro-acp')
  assert.equal(kiro.command,'kiro-cli')
  assert.deepEqual(kiro.args,['acp'])
  for(const id of ['__proto__','arbitrary.exe','constructor','copilot'])assert.throws(()=>acpPreset(id))
})

test('Grok backends and unrelated ACP profiles require an explicit relay decision even with identical model ids',()=>{
  const commands={grok:{protocol:'cursoragent'},native:{protocol:'cursor-sdk'},github:acpPreset('copilot-acp'),kiro:acpPreset('kiro-acp')}
  const settings={failover:'auto',relayScope:'any',relay:{grok:true,native:true,github:true,kiro:true}}
  for(const [agent,target] of [['grok','native'],['native','grok'],['github','kiro'],['kiro','github']]){
    assert.notEqual(accountFamily(agent,commands),accountFamily(target,commands))
    const resources=[{agent:target,protocol:commands[target].protocol,available:true,models:['m']}]
    const args=[{agent,model:'m',routing:{relay:[target]}},resources,settings,commands]
    assert.deepEqual(relayCandidates(...args),[])
    const [manual]=relayCandidates(...args,[],{interactive:true})
    assert.equal(manual.agent,target)
    assert.equal(manual.autoEligible,false)
    assert.equal(manual.crossVendor,true)
  }
})

test('补问按当前版本立即送达，保留其他队列项，并行和复核补充统一交还主 Agent',t=>{
  const engine=new Engine(temp(t),()=>{},{g:{protocol:'cursor-sdk'}})
  engine.persist=()=>{}
  const work={goal:'goal',agent:'g',node:{title:'worker',meta:{}}}
  const lead={goal:'goal',agent:'g',originalRequest:'原任务',node:{title:'lead',meta:{lead:'1'}}}
  const review={goal:'goal',review:true,agent:'g',node:{title:'review',meta:{}}}
  const turn={index:1}
  const run={id:'test',index:1,status:'running',steps:[work,lead,review],snapshots:[turn]}
  engine.runs.set(run.id,run)
  const steered=[]
  engine.live.set(run.id,{steer:text=>steered.push(text),kill:()=>assert.fail()})
  const send=(action,input)=>engine.action(run.id,action,input,run.snapshots.length)
  send('queue','A')
  send('queue','B')
  assert.throws(()=>send('promote',{index:1,text:'C'}),/变化/)
  send('promote',{index:1,text:'B'})
  assert.deepEqual(steered,['B'])
  assert.deepEqual(turn.queue,['A'])
  send('unqueue',{index:0,text:'A'})
  assert.equal(turn.queue,undefined)
  run.index=0
  run.parallel=true
  send('queue','并行补充')
  run.snapshots.push({index:0})
  send('queue','复核重点')
  send('promote',{index:1,text:'复核重点'})
  assert.deepEqual(run.inbox,['复核重点','并行补充'])
  assert.deepEqual(steered,['B'])
  run.parallel=false
  const calls=[]
  engine.execute=(r,text,wait,kind)=>calls.push({index:r.index,text,kind})
  run.index=1
  engine.consumeInbox(run)
  assert.deepEqual(calls,[{index:1,text:'复核重点\n\n并行补充',kind:'supplement'}])
  run.index=2
  send('queue','还有界面')
  engine.consumeInbox(run)
  assert.equal(calls.at(-1).index,1)
  assert.match(lead.originalRequest,/原任务[\s\S]*并行补充[\s\S]*还有界面/)
  assert.equal(run.inbox,undefined)
})

test('暂停后追加要求保留原有队列，冷启动立即发送仅取走所选一条',t=>{
  const engine=new Engine(temp(t),()=>{},{g:{protocol:'cursor-sdk'}})
  engine.persist=()=>{}
  const lead={agent:'g',goal:'goal',originalRequest:'原任务',node:{title:'执行',meta:{lead:'1'}}}
  const turn={index:0,queue:['A','B']}
  const run={id:'paused',index:0,steps:[lead],snapshots:[turn],status:'interrupted'}
  engine.runs.set(run.id,run)
  engine.execute=(r,text,wait,kind)=>{
    if(!kind)return engine.consumeInbox(r)
    assert.equal(kind,'supplement')
    assert.equal(text,'A\n\nB\n\nC')
  }
  engine.action(run.id,'resume','C',1)
  assert.equal(lead.originalRequest,'原任务\nA\n\nB\n\nC')
  assert.equal(turn.queue,undefined)
  assert.equal(run.inbox,undefined)
  let stopped=0
  engine.live.set(run.id,{kill:()=>{stopped++}})
  run.status='running'
  turn.queue=['D','E']
  engine.action(run.id,'promote',{index:1,text:'E'},1)
  assert.equal(stopped,1)
  assert.equal(run.steer,'E')
  assert.deepEqual(turn.queue,['D'])
})
