import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {launch,checkAgent,protocolCapabilities} from '../lib/agents.mjs'
import {discoverModels} from '../lib/models.mjs'
import {invocation,decode,meter} from '../lib/providers.mjs'
import {toolEvents} from '../lib/cli-events.mjs'
import {modelInventory} from '../lib/planning.mjs'
import {piChannel} from '../lib/pi-rpc.mjs'
import {acpChannel} from '../lib/acp.mjs'
import {naturalCatalog,requiredChoice} from '../lib/natural-routing.mjs'
import {Scheduler} from '../lib/scheduler.mjs'

function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-drivers-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return dir
}
function setup(dir,agent,fixture,transport){
  const file=path.join(dir,agent+'.cjs')
  fs.writeFileSync(file,'('+fixture.toString()+')()')
  return {[agent]:{command:process.execPath,protocol:agent==='localtest'?'acp':agent,args:[file,agent],transport}}
}
async function exercise(args){
  const out={}
  await new Promise((resolve,reject)=>{
    const child=launch(args,(type,v)=>{
      ;(out[type]??=[]).push(v)
      if(type==='approval'&&v)child.decide(v.id,true)
      if(type==='exit'){clearTimeout(timer);resolve()}
    })
    const timer=setTimeout(()=>{child.kill();reject(Error('fixture timeout'))},12000)
  })
  assert.deepEqual(out.error??[],[])
  assert.deepEqual(out.exit,[0])
  return out
}
function acpFixture(){
  const assert=require('node:assert/strict')
  const send=j=>console.log(JSON.stringify(j))
  assert.deepEqual(process.argv.slice(2),['localtest'])
  let turn,session
  const model={id:'model',category:'model',currentValue:'fast',options:[{options:[{value:'fast',name:'Fast'},{value:'pro',name:'Pro'}]}]}
  const thought={id:'effort',category:'thought_level',currentValue:'low',options:[{value:'high'},{value:'low'}]}
  const capabilities={sessionCapabilities:{resume:{}},promptCapabilities:{image:true},mcpCapabilities:{http:true}}
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const j=JSON.parse(line)
    const reply=result=>send({id:j.id,result})
    if(j.method==='initialize')return reply({agentCapabilities:capabilities})
    if(j.method==='session/new'){
      assert.deepEqual(j.params.mcpServers,[])
      return reply({sessionId:'probe',configOptions:[model,thought]})
    }
    if(j.method==='session/resume'){
      session=j.params.sessionId
      assert.equal(session,'existing')
      assert.equal(j.params.mcpServers[0].headers[0].value,'Bearer local')
      send({method:'session/update',params:{sessionId:session,update:{sessionUpdate:'agent_message_chunk',content:{text:'replay'}}}})
      return reply({configOptions:[model]})
    }
    if(j.method==='session/set_config_option'){
      if(j.params.configId==='model'){
        model.currentValue=j.params.value
        send({method:'session/update',params:{sessionId:session,update:{sessionUpdate:'config_option_update',configOptions:[model,thought]}}})
      }else thought.currentValue=j.params.value
      return reply({})
    }
    if(j.method==='session/prompt'){
      assert.equal(model.currentValue,'pro')
      assert.equal(thought.currentValue,'high')
      assert.equal(j.params.prompt[0].text.length,77000)
      assert.equal(j.params.prompt[1].type,'image')
      turn=j.id
      return send({method:'session/request_permission',id:0,params:{sessionId:session,
        toolCall:{kind:'execute',title:'run',rawInput:{command:'npm test'}},
        options:[{kind:'allow_once',optionId:'one'},{kind:'allow_always',optionId:'forever'}]}})
    }
    assert.equal(j.id,0)
    assert.equal(j.result.outcome.optionId,'one')
    send({method:'session/update',params:{sessionId:session,update:{sessionUpdate:'agent_message_chunk',content:{text:'ok'}}}})
    send({id:turn,result:{stopReason:'end_turn',usage:{inputTokens:4,outputTokens:2}}})
  })
}

test('custom ACP discovery negotiates only the current model, resumes without replay and scopes approvals',async t=>{
  const cwd=temp(t),agent='localtest',commands=setup(cwd,agent,acpFixture)
  const pic=path.join(cwd,'example.png')
  fs.writeFileSync(pic,'image')
  const result=await discoverModels(agent,commands,cwd,true)
  assert.equal(result.source,'cli')
  assert.deepEqual(result.models.map(m=>m.id),['fast','pro'])
  assert.deepEqual(result.models[0].efforts,['high','low'])
  assert.equal(result.models[1].efforts,undefined)
  assert(result.models.every(m=>m.vision&&m.resumable&&m.mcp))
  const out=await exercise({agent,commands,cwd,model:'pro',effort:'high',interactiveApproval:true,session:'existing',
    materials:{images:[pic]},prompt:'文'.repeat(77000),mcp:{url:'http://127.0.0.1:1/',token:'local',execution:true}})
  assert.deepEqual(out.message,['ok'])
  assert.deepEqual(out.session,['existing'])
  assert.equal(out.meter.at(-1)[0].total,6)
  assert.equal(out.approval[0].session,false)
  assert.throws(()=>launch({agent,commands,cwd,review:true,prompt:'x'},()=>{}),/只读/)
  const inventory=modelInventory([{agent,protocol:'acp',available:true,models:['p'],modelMeta:[{id:'p',mcp:false,vision:false,resumable:false}]}])
  assert(!inventory[0].mcp&&!inventory[0].vision&&!inventory[0].resumable)
})

test('local ACP rejects prompt substitutions, never guesses a resume method or accepts persistent grants',()=>{
  assert.equal(checkAgent('custom',{custom:{protocol:'acp',command:process.execPath,args:['{prompt}']}}).available,false)
  for(const session of ['missing',undefined]){
    const sent=[],events=[]
    const rpc=acpChannel({session,protocol:'acp',prompt:'ok',send:v=>sent.push(v),event:k=>events.push(k),close(){}})
    rpc.receive({id:1,result:{agentCapabilities:{}}})
    if(session){
      assert.deepEqual(events,['error'])
      assert.equal(sent.length,1)
    }else{
      rpc.receive({id:2,result:{sessionId:'unresumable'}})
      assert(!events.includes('session'))
      rpc.receive({method:'session/request_permission',id:8,params:{sessionId:'unresumable',toolCall:{kind:'edit'},options:[{kind:'allow_always',optionId:'always'}]}})
      assert.equal(sent.at(-1).result.outcome.outcome,'cancelled')
      rpc.ended()
    }
  }
})

test('Pi waits for the outcome of native retries and never resends the prompt',()=>{
  const frames=[],events=[]
  const rpc=piChannel({prompt:'x',send:j=>frames.push(j),event:(k,v)=>events.push([k,v]),close(){}})
  rpc.receive({type:'response',id:'state',command:'get_state',success:true,data:{sessionId:'pi',model:{id:'m'}}})
  rpc.receive({type:'extension_ui_request',method:'notify',message:'fugue:ready'})
  rpc.receive({type:'message_end',message:{role:'assistant',stopReason:'error',errorMessage:'temporary'}})
  rpc.receive({type:'agent_end',willRetry:true})
  rpc.receive({type:'auto_retry_start'})
  rpc.receive({type:'message_start',message:{role:'assistant'}})
  rpc.receive({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'final'}]}})
  rpc.receive({type:'auto_retry_end',success:true})
  rpc.receive({type:'agent_end',willRetry:false})
  assert(!events.some(([k])=>k==='message'||k==='error'))
  rpc.receive({type:'agent_settled'})
  rpc.ended()
  assert.deepEqual(events.filter(([k])=>k==='message'||k==='error'),[['message','final']])
  assert.equal(frames.filter(j=>j.type==='prompt').length,1)
})

function secondaryFixture(){
  const [agent,...args]=process.argv.slice(2)
  const assert=require('node:assert/strict')
  const emit=j=>console.log(JSON.stringify(j))
  const test='TAP version 13\nnot ok 1 - regression\n# tests 1\n# pass 0\n# fail 1\n'
  let input=''
  process.stdin.on('data',data=>input+=data)
  process.stdin.on('end',()=>{
    if(agent!=='zcode'){
      assert(input.includes('a'.repeat(77000)))
      assert(!args.join(' ').includes('aaaaa'))
    }
    assert(args.includes('session-old'))
    assert(!args.includes('--yolo'))
    if(agent==='deepseek'){
      emit({type:'session',sessionId:'session-old'})
      emit({type:'thinking',text:'private'})
      emit({type:'tool_call',callId:'x',tool:'bash',input:{command:'npm test'}})
      emit({type:'tool_result',callId:'x',status:'error',result:test})
      for(const n of [1,2])emit({type:'status',phase:'step_end',usage:{inputTokens:n,outputTokens:2}})
      return emit({type:'final',sessionId:'session-old',reason:{kind:'completed'},text:'ok'})
    }
    if(agent==='trae'){
      assert(args.includes('--json')&&args.includes('--sandbox')&&args.includes('read-only'))
      assert(args.includes('--image')&&args.at(-1)==='-')
      emit({type:'thread.started',thread_id:'session-old'})
      emit({type:'item.started',item:{id:'t',type:'command_execution',command:'npm test'}})
      emit({type:'item.completed',item:{id:'t',type:'command_execution',exit_code:1,aggregated_output:test}})
      emit({type:'item.completed',item:{id:'msg',type:'agent_message',text:'ok'}})
      return emit({type:'turn.completed',usage:{input_tokens:4,output_tokens:3}})
    }
    assert(args.includes('stream-json'))
    if(agent==='zcode'){
      assert.equal(args[args.indexOf('-p')+1].split('\n')[0],'测a'.repeat(38500))
      assert(args.includes('--mode')&&args.includes('build')&&!args.includes('yolo'))
      assert(args.includes('--attach'))
      emit({type:'tool.updated',payload:{kind:'scheduled',toolCallId:'z',toolName:'Bash',input:{command:'npm test'}}})
      emit({type:'tool.updated',payload:{kind:'result',toolCallId:'z',result:{success:false,content:test}}})
      emit({type:'permission.resolved',payload:{decision:'deny'}})
      return emit({type:'result',response:'ok',sessionId:'session-old',usage:{inputTokens:3,outputTokens:4}})
    }
    if(agent!=='codebuddy')assert(args.includes('--attachment')&&args.includes('accept_edits'))
    emit({type:'system',session_id:'session-old'})
    emit({type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'npm test'},id:'x'}]}})
    emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:'x',is_error:true,content:test}]}})
    emit({type:'user',message:{content:[{type:'image',data:'private'}]}})
    emit({type:'stream_event',event:{delta:{type:'text_delta',text:'o'}}})
    emit({type:'result',subtype:'success',result:'ok',session_id:'session-old',usage:{input_tokens:4,output_tokens:3}})
  })
}

for(const agent of ['qoder','qodercn','trae','deepseek','zcode','codebuddy'])
  test(agent+' native subprocess emits a scoped session, failed tool, usage and one final answer',async t=>{
    const cwd=temp(t),pic=path.join(cwd,'input.png')
    fs.writeFileSync(pic,'test')
    const commands=setup(cwd,agent,secondaryFixture,['trae','deepseek'].includes(agent)?'json':'stream-json')
    const permission=agent==='trae'?'readonly':agent.startsWith('qoder')?'auto':'default'
    const out=await exercise({agent,cwd,commands,session:'session-old',prompt:agent==='zcode'?'测a'.repeat(38500):'a'.repeat(77000),
      permission,materials:!['deepseek','codebuddy'].includes(agent)?{images:[pic]}:undefined})
    assert.deepEqual(out.message,['ok'])
    assert.deepEqual(out.session,['session-old'])
    assert.equal(out.activity.at(-1).label,'npm test')
    assert.equal(out.activity.at(-1).status,'failed')
    assert.equal(out.activity.at(-1).tap.fail,1)
    assert.equal(out.meter.at(-1).reduce((sum,row)=>sum+row.total,0),7)
    assert(!JSON.stringify(out.log??[]).includes('private'))
    if(agent==='zcode')assert(out.permissionDenied[0])
    if(agent==='trae')assert.equal(out.activity.at(-1).exitCode,1)
  })

test('ZCode npm launcher preserves a multi-byte prompt beyond the POSIX argument limit',{skip:process.platform==='win32'},async t=>{
  const cwd=temp(t),script=path.join(cwd,'cli.cjs'),file=path.join(cwd,'zcode')
  fs.writeFileSync(script,'#!/usr/bin/env node\n'+
    'const args=process.argv;require("node:assert/strict").equal(args[args.indexOf("-p")+1],"测a".repeat(40000));\n'+
    'console.log(JSON.stringify({type:"result",response:"complete",sessionId:"test"}))\n',{mode:0o755})
  fs.symlinkSync(script,file)
  const commands={zcode:{command:file,protocol:'zcode',transport:'stream-json'}}
  const out=await exercise({agent:'zcode',cwd,commands,prompt:'测a'.repeat(40000)})
  assert.deepEqual(out.message,['complete'])
})

test('DeepSeek Harness preserves nested errors, scoped denials and clipped evidence',()=>{
  const events=[]
  const tools=toolEvents((k,v)=>events.push([k,v]),'.')
  const send=j=>tools.json('deepseek',j)
  send({type:'tool_call',callId:'a',tool:'bash',input:{command:'npm test'},truncated:true})
  send({type:'tool_result',callId:'a',status:'completed',result:'TAP version 13\n# tests 1\n# fail 0\n'})
  assert.equal(events.at(-1)[1].tap,undefined)
  assert.equal(events.at(-1)[1].status,'unknown')
  assert(events.at(-1)[1].unproven)
  send({type:'tool_call',callId:'b',tool:'edit',input:{file_path:'example.txt'}})
  send({type:'tool_result',callId:'b',status:'error',error:{code:'AUTO_REVIEW_DENIED'}})
  assert.deepEqual(events.at(-2),['permissionDenied',true])
  assert.equal(events.at(-1)[1].status,'failed')
  assert.equal(decode('deepseek',{type:'final',reason:{kind:'error',error:{message:'offline'}},text:'ignore'}).error,'offline')
  assert(decode('deepseek',{type:'final',reason:{kind:'aborted'}}).error)
  const track=meter('deepseek',(_,rows)=>events.push(rows))
  track({type:'status',phase:'step_end',usage:{inputTokens:5,outputTokens:1}})
  track({type:'final',usage:{totalTokens:7}})
  assert.deepEqual(events.at(-1).map(x=>x.total),[7])
})

test('legacy text launchers retain their format and cannot claim structured-only capabilities',()=>{
  for(const protocol of ['trae','zcode','qoder','qodercn']){
    const config={command:process.execPath,args:['wrapper.js']}
    const info=protocolCapabilities(protocol,config.command,config)
    assert(!info.activity&&!info.vision&&!info.resumable&&!info.permissions.includes('readonly'))
    assert.equal(info.transport,'text')
    assert.throws(()=>launch({agent:protocol,commands:{[protocol]:config},cwd:process.cwd(),prompt:'hello',session:'s'},()=>{}),/会话/)
    assert.throws(()=>launch({agent:protocol,commands:{[protocol]:config},cwd:process.cwd(),prompt:'hello',review:true},()=>{}),/只读/)
  }
  assert(invocation('zcode',undefined,'task').includes('build'))
  assert(invocation('zcode',undefined,'task',undefined,[],{permission:'auto'}).includes('edit'))
  assert(!invocation('zcode',undefined,'task').includes('yolo'))
})

test('scheduler exposes configured ACP and preserves separate providers with the same transport',async t=>{
  const cwd=temp(t),commands=setup(cwd,'localtest',acpFixture)
  const scheduler=new Scheduler({root:cwd,commands,runs:new Map(),agentNames:()=>['localtest']},()=>({pool:['localtest']}),()=>{},()=>({}))
  await scheduler.discover('localtest',true)
  const [resource]=scheduler.resources('localtest',true)
  assert(resource.available)
  assert.deepEqual(resource.models,['fast','pro'])
  assert.deepEqual(resource.efforts.fast,['high','low'])
  const rows=[resource,{...resource,agent:'unrelated',available:false},
    {agent:'legacy',protocol:'cursoragent',available:true,models:[]},
    {agent:'modern',protocol:'cursoragent',adapter:'grok',available:true,models:[]},
    ...['qodercn','qoder','deepseek'].map(agent=>({agent,protocol:agent,available:true,models:[]}))]
  const engine={scheduler:{ids:()=>['legacy'],resources:()=>rows,settings:()=>({})}}
  const limited=await naturalCatalog(engine,'legacy')
  assert.deepEqual(limited.rows.map(r=>r.resource.agent),['legacy'])
  assert.throws(()=>requiredChoice(limited,'@modern'),/授权池/)
  engine.scheduler.ids=()=>rows.map(r=>r.agent)
  const full=await naturalCatalog(engine,'legacy')
  assert(!full.prompt.includes('unrelated'))
  for(const row of full.rows)assert.equal(requiredChoice(full,row.token).token,row.token)
})

test('ACP approval can refer to the active tool by ID but cannot replay it later',()=>{
  const sent=[],cards=[]
  const rpc=acpChannel({protocol:'opencode',interactiveApproval:true,send:j=>sent.push(j),close(){},prompt:'test',
    event:(k,v)=>{if(k==='approval')cards.push(v)}})
  rpc.receive({id:1,result:{agentCapabilities:{}}})
  rpc.receive({id:2,result:{sessionId:'now'}})
  const update=u=>rpc.receive({method:'session/update',params:{sessionId:'now',update:{toolCallId:'active',...u}}})
  update({sessionUpdate:'tool_call',kind:'execute',title:'Shell',rawInput:{command:'npm test'}})
  const ask=id=>rpc.receive({method:'session/request_permission',id,params:{sessionId:'now',toolCall:{toolCallId:'active'},
    options:[{kind:'allow_once',optionId:'one'}]}})
  ask(21)
  assert.equal(cards[0].command,'npm test')
  assert(cards[0].singleUse)
  rpc.receive({method:'$/cancelRequest',params:{id:21}})
  assert.equal(cards.at(-1),null)
  assert.throws(()=>rpc.decide(21,true))
  update({sessionUpdate:'tool_call_update',status:'failed'})
  ask(22)
  assert.equal(sent.at(-1).result.outcome.outcome,'cancelled')
  rpc.ended()
})

test('stopping a live ACP process sends one native cancellation, discards late text and returns a non-success exit',async t=>{
  const cwd=temp(t)
  function fixture(){
    const send=j=>console.log(JSON.stringify(j))
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const j=JSON.parse(line)
      if(j.method==='initialize')send({id:j.id,result:{agentCapabilities:{}}})
      if(j.method==='session/new')send({id:j.id,result:{sessionId:'active'}})
      if(j.method==='session/prompt')send({method:'session/update',params:{sessionId:'active',
        update:{sessionUpdate:'agent_message_chunk',content:{text:'in progress'}}}})
      if(j.method==='session/cancel'){
        require('node:fs').appendFileSync('stopped',j.params.sessionId)
        send({id:3,result:{stopReason:'end_turn'}})
      }
    })
  }
  const commands=setup(cwd,'localtest',fixture)
  const events=[]
  await new Promise((resolve,reject)=>{
    const handle=launch({agent:'localtest',commands,cwd,prompt:'test'},(k,v)=>{
      events.push([k,v])
      if(k==='partial'){handle.kill();handle.kill()}
      if(k==='exit'){clearTimeout(timer);resolve()}
    })
    const timer=setTimeout(()=>{handle.kill();reject(Error('cancel timed out'))},10000)
  })
  assert.equal(fs.readFileSync(path.join(cwd,'stopped'),'utf8'),'active')
  assert.deepEqual(events,[['partial','in progress'],['exit',130]])
})
