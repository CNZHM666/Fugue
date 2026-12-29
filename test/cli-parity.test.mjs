import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {launch,protocolCapabilities,effortArgs} from '../lib/agents.mjs'
import {approvalQueue,guardArgv,toolEvents} from '../lib/cli-events.mjs'
import {acpChannel} from '../lib/acp.mjs'
import {piChannel} from '../lib/pi-rpc.mjs'
import {claudeControl} from '../lib/claude-control.mjs'
import fuguePi from '../lib/pi-extension.mjs'
import {capability,rankModels} from '../lib/routing.mjs'
import {openCodeModels,piModels} from '../lib/models.mjs'
import {provider} from '../lib/capabilities.mjs'
import {modelInventory} from '../lib/planning.mjs'
import {invocation,decode} from '../lib/providers.mjs'

// Runs in a child process, exercising the same pipes, framing and close events
// as the installed clients, with no network or user-profile dependency.
function fixture(){
  const assert=require('node:assert/strict'),fs=require('node:fs')
  const [agent,...args]=process.argv.slice(2)
  const send=j=>console.log(JSON.stringify(j))
  const value=flag=>args[args.indexOf(flag)+1]
  const check=(text,img)=>{
    assert(text.includes('长'.repeat(77000)))
    assert.equal(img.type,'image')
    assert.equal(img.source?.data||img.data,'aW1hZ2U=')
  }
  const tap='TAP version 13\nnot ok 1 - fixture\n# tests 1\n# pass 0\n# fail 1\n'
  assert(!args.join(' ').includes('长'.repeat(100)))
  assert(!args.join(' ').includes('private-token'))
  const options=[{kind:'allow_once',optionId:'one'},{kind:'allow_always',optionId:'always'}]
  const input={command:'npm test',description:'test',timeout:500}
  function claude(j){
    assert.equal(value('--resume'),'existing')
    assert.equal(value('--permission-prompt-tool'),'stdio')
    const mcp=JSON.parse(fs.readFileSync(value('--mcp-config'),'utf8'))
    assert.equal(mcp.mcpServers.fugue.headers.Authorization,'Bearer private-token')
    if(j.type==='control_request'){
      assert.equal(j.request.subtype,'initialize')
      return send({type:'control_response',response:{request_id:j.request_id,subtype:'success',response:{}}})
    }
    if(j.type==='user'){
      const [text,image]=j.message.content
      check(text.text,image)
      send(j)
      return send({type:'control_request',request_id:'perm',request:{subtype:'can_use_tool',tool_name:'Bash',input}})
    }
    assert.equal(j.response.request_id,'perm')
    assert.deepEqual(j.response.response,{behavior:'allow',updatedInput:input})
    send({type:'result',subtype:'success',session_id:'existing',result:'complete',usage:{input_tokens:5,output_tokens:2}})
  }
  function pi(j){
    assert.equal(value('--mode'),'rpc')
    assert.equal(value('--session'),'existing')
    assert.equal(value('--thinking'),'low')
    assert(fs.existsSync(value('--extension')))
    assert.equal(JSON.parse(process.env.FUGUE_PI_BRIDGE).mcp.token,'private-token')
    if(j.type==='get_state'){
      send({type:'response',command:j.type,id:j.id,success:true,data:{sessionId:'existing',model:{id:'m',input:['text','image']}}})
      return send({type:'extension_ui_request',method:'notify',message:'fugue:ready'})
    }
    if(j.type==='prompt'){
      check(j.message,j.images[0])
      send({type:'response',command:'prompt',success:true,id:j.id})
      send({type:'tool_execution_start',toolCallId:'t',toolName:'bash',args:input})
      return send({type:'extension_ui_request',method:'confirm',title:'Fugue',id:'perm',message:JSON.stringify({command:input.command,label:'bash',singleUse:false})})
    }
    assert.deepEqual(j,{type:'extension_ui_response',id:'perm',confirmed:true})
    send({type:'tool_execution_end',toolCallId:'t',result:{content:[{type:'text',text:tap}],details:{exitCode:1}},isError:true})
    send({type:'message_end',message:{role:'assistant',model:'m',usage:{input:5,output:2},content:[{type:'text',text:'complete'}]}})
    send({type:'agent_end'})
  }
  const configOptions=[
    {id:'model',category:'model',currentValue:'other',options:[{value:'p/m'}]},
    {id:'effort',category:'thought_level',currentValue:'default',options:[{value:'low'}]},
    {id:'mode',category:'mode',currentValue:'plan',options:[{value:'build'}]},
  ]
  let turn
  const update=(update,sessionId='existing')=>send({method:'session/update',params:{sessionId,update}})
  const text={sessionUpdate:'agent_message_chunk',content:{type:'text',text:'complete'}}
  function acp(j){
    assert(args.includes('acp'))
    const reply=result=>send({id:j.id,jsonrpc:'2.0',result})
    if(j.method==='initialize')return reply({agentCapabilities:{loadSession:true,promptCapabilities:{image:true},mcpCapabilities:{http:true}}})
    if(j.method==='session/load'){
      assert.equal(j.params.sessionId,'existing')
      assert.equal(j.params.mcpServers[0].headers[0].value,'Bearer private-token')
      update(text)
      update({sessionUpdate:'tool_call',toolCallId:'old',kind:'edit',title:'stale'})
      return reply({configOptions})
    }
    if(j.method==='session/set_config_option'){
      const opt=configOptions.find(o=>o.id===j.params.configId)
      opt.currentValue=j.params.value
      return reply({configOptions})
    }
    if(j.method==='session/prompt'){
      turn=j.id
      assert.deepEqual(configOptions.map(o=>o.currentValue),['p/m','low','build'])
      assert.equal(JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).permission.bash,'ask')
      check(j.params.prompt[0].text,j.params.prompt[1])
      update(text,'another-session')
      const toolCall={toolCallId:'t',kind:'execute',rawInput:input,title:'shell'}
      update({sessionUpdate:'tool_call',...toolCall,status:'in_progress'})
      return send({method:'session/request_permission',id:'perm',params:{sessionId:'existing',toolCall,options}})
    }
    assert.equal(j.id,'perm')
    assert.equal(j.result.outcome.optionId,'one')
    update({sessionUpdate:'tool_call_update',toolCallId:'t',rawOutput:{metadata:{exit:1},output:tap},status:'completed'})
    update(text)
    send({id:turn,result:{stopReason:'end_turn',usage:{inputTokens:5,outputTokens:2}}})
  }
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const j=JSON.parse(line)
    if(agent==='claude')claude(j)
    else if(agent==='pi')pi(j)
    else acp(j)
  })
}

for(const agent of ['opencode','pi','claude'])test(agent+' resumes, forwards long multiline prompts, images, scoped MCP and approvals',async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-cli-test-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  const script=path.join(cwd,'fixture.cjs'),image=path.join(cwd,'img.png')
  fs.writeFileSync(script,'('+fixture.toString()+')()')
  fs.writeFileSync(image,'image')
  const commands={[agent]:{command:process.execPath,args:[script,agent],transport:provider(agent).transport}}
  const events=[]
  await new Promise((resolve,reject)=>{
    const handle=launch({agent,commands,cwd,prompt:'first\n'+'长'.repeat(77000)+'\nlast',model:'p/m',
      permission:'default',effort:'low',interactiveApproval:true,session:'existing',materials:{images:[image]},
      mcp:{url:'http://127.0.0.1:1/',token:'private-token',names:['fugue_read_file'],readOnly:true,execution:true}},(type,value)=>{
      events.push({type,value})
      if(type==='approval'&&value)handle.decide(value.id,true)
      if(type==='exit'){clearTimeout(timer);resolve()}
    })
    const timer=setTimeout(()=>{handle.kill();reject(Error('CLI fixture stalled'))},15000)
  })
  const get=key=>events.filter(e=>e.type===key).map(e=>e.value)
  assert.deepEqual(get('error'),[])
  assert.deepEqual(get('exit'),[0])
  assert.deepEqual(get('message'),['complete'])
  assert.deepEqual(get('session'),['existing'])
  assert.equal(get('meter').at(-1)?.[0].total,7)
  assert.equal(get('approval')[0].command,'npm test')
  assert.equal(get('approval')[0].session,false)
  assert.equal(get('approval').at(-1),null)
  assert.doesNotMatch(get('log').join(''),/private-token|aW1hZ2U=|长{100}|can_use_tool/)
  if(agent!=='claude'){
    const activity=get('activity')
    assert.equal(activity.length,2)
    assert.equal(activity[1].label,'npm test')
    assert.equal(activity[1].exitCode,1)
    assert.equal(activity[1].tap.fail,1)
    assert.equal(activity[1].status,'failed')
  }
})

test('approval queue serializes concurrent tools and rejects late decisions',()=>{
  const cards=[],replies=[]
  const q=approvalQueue((type,v)=>cards.push(v?.id))
  for(const id of [1,2,2,3])q.ask({id,session:id===3},v=>replies.push([id,v]))
  assert.deepEqual(cards,[1])
  assert.throws(()=>q.decide(1,'session'))
  assert.throws(()=>q.decide(2,true))
  q.cancel(1)
  assert.throws(()=>q.decide(1,true))
  q.decide(2,false)
  q.decide(3,'session')
  assert.deepEqual(cards,[1,2,3,undefined])
  assert.deepEqual(replies,[[2,false],[3,'session']])
})

test('Claude cancellation and single-use edits cannot leak into future permits',()=>{
  const frames=[],cards=[]
  const ctl=claudeControl({prompt:'hello',event:(_,v)=>cards.push(v),send:j=>frames.push(j),close(){}})
  ctl.receive({type:'control_response',response:{request_id:'fugue-init',subtype:'success'}})
  ctl.receive({type:'control_request',request_id:'x',request:{subtype:'can_use_tool',tool_name:'Edit',input:{file_path:'a',new_string:'private content'}}})
  assert(cards[0].singleUse)
  assert(!JSON.stringify(cards).includes('private content'))
  ctl.receive({type:'control_cancel_request',request_id:'x'})
  assert.equal(cards.at(-1),null)
  assert.throws(()=>ctl.decide('x',true))
  assert.equal(frames.length,2)
  ctl.receive({type:'result'})
})

test('Pi requires the guard and matching session before sending the prompt',()=>{
  for(const model of [{id:'unknown'},{id:'m',input:['text']},{id:'m',input:['image']}]){
    const frames=[],events=[]
    const rpc=piChannel({session:'requested',blocks:[{}],event:(k,v)=>events.push(k),send:j=>frames.push(j),close(){}})
    rpc.receive({type:'response',id:'state',command:'get_state',success:true,data:{sessionId:model.input?.includes('image')?'other':'requested',model}})
    assert.equal(frames.length,1)
    rpc.receive({type:'extension_ui_request',method:'notify',message:'fugue:ready'})
    assert.deepEqual(events,['error'])
    assert.equal(frames.length,1)
  }
})

test('Pi read-only extension limits MCP discovery and calls to the session allowlist',async t=>{
  const calls=[]
  const server=http.createServer(async(req,res)=>{
    let raw=''
    for await(const chunk of req)raw+=chunk
    const {method,params,id}=JSON.parse(raw)
    calls.push({method,params,authorization:req.headers.authorization})
    const result=method==='tools/list'?{tools:['fugue_read_file','fugue_dispatch_subtask','bash'].map(name=>({name,inputSchema:{type:'object'}}))}:
      {content:[{type:'text',text:'example'}]}
    res.end(JSON.stringify({id,jsonrpc:'2.0',result}))
  })
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>server.close())
  const hooks={},tools=[],notices=[]
  const ctx={ui:{notify:s=>notices.push(s)}}
  const prev=process.env.FUGUE_PI_BRIDGE
  try{
    process.env.FUGUE_PI_BRIDGE=JSON.stringify({readonly:true,ask:true,permission:'full',
      mcp:{url:'http://127.0.0.1:'+server.address().port,token:'test',names:['fugue_read_file']}})
    await fuguePi({on:(k,fn)=>{hooks[k]=fn},registerTool:tool=>tools.push(tool)})
    assert.equal(process.env.FUGUE_PI_BRIDGE,undefined)
  }finally{
    if(prev!=null)process.env.FUGUE_PI_BRIDGE=prev
    else delete process.env.FUGUE_PI_BRIDGE
  }
  assert.deepEqual(tools.map(t=>t.name),['fugue_read_file'])
  const result=await tools[0].execute('t',{path:'test'})
  assert.equal(result.content[0].text,'example')
  assert.equal(calls[1].params.name,'fugue_read_file')
  assert(calls.every(c=>c.authorization==='Bearer test'))
  assert.equal(await hooks.tool_call({toolName:'read'},ctx),undefined)
  assert((await hooks.tool_call({toolName:'bash'},ctx)).block)
  assert.deepEqual(notices,['fugue:denied'])
})

test('OpenCode read-only refuses shell and does not persist native permissions',()=>{
  const frames=[],events=[]
  const acp=acpChannel({protocol:'opencode',review:true,permission:'full',interactiveApproval:true,
    event:(k,v)=>events.push(k),send:j=>frames.push(j),close(){},prompt:'check'})
  acp.receive({id:1,result:{agentCapabilities:{}}})
  acp.receive({id:2,result:{sessionId:'x',configOptions:[{id:'mode',currentValue:'build',options:[{value:'plan'}]}]}})
  assert.equal(frames.at(-1).params.value,'plan')
  acp.receive({id:3,result:{}})
  assert.equal(frames.at(-1).method,'session/prompt')
  acp.receive({id:42,method:'session/request_permission',params:{sessionId:'x',toolCall:{kind:'read',rawInput:{command:'npm test'}},
    options:[{kind:'allow_once',optionId:'one'},{kind:'allow_always',optionId:'always'}]}})
  assert.equal(frames.at(-1).result.outcome.outcome,'cancelled')
  assert(events.includes('permissionDenied'))
  assert(!events.includes('approval'))
  acp.ended()
})

test('ACP missing vision or thought levels fails before a paid prompt',()=>{
  for(const blocks of [[],[{}]]){
    const frames=[],errors=[]
    const acp=acpChannel({protocol:'opencode',blocks,effort:'high',event:(k,v)=>{if(k==='error')errors.push(v)},send:j=>frames.push(j),close(){}})
    acp.receive({id:1,result:{agentCapabilities:{}}})
    acp.receive({id:2,result:{sessionId:'x'}})
    assert.equal(errors.length,1)
    assert(!frames.some(j=>j.method==='session/prompt'))
  }
})

test('dynamic model catalog preserves supported efforts without guessing one',()=>{
  const pi=piModels('provider model context max-out thinking images\nlocal a 32K 4K no yes\nlocal b 32K 4K yes no')
  const oc=openCodeModels('p/a\n{"capabilities":{"reasoning":false}}\np/b\n{"variants":{"high":{},"ultra":{"disabled":true},"custom":{}}}')
  assert.deepEqual(pi[0].efforts,[])
  assert(pi[1].efforts.includes('high'))
  assert.deepEqual(oc.map(m=>m.efforts),[[],['high']])
  for(const p of ['pi','opencode']){
    const resource={protocol:p,efforts:{default:provider(p).defaults,'p/b':['high']}}
    assert.deepEqual(capability(resource,'p/a').efforts,[])
    assert.deepEqual(capability(resource,'p/b').efforts,['high'])
    const [row]=rankModels({title:'heavy',level:'high'},[{...resource,available:true,agent:p,models:['p/b']}])
    assert.equal(row.effort,undefined)
    assert.throws(()=>launch({commands:{[p]:{command:process.execPath}},agent:p,cwd:process.cwd(),model:'p/m',
      resource:{textOnly:['p/m']},materials:{images:['missing.png']},prompt:'test'},()=>{}),/不支持图片/)
  }
  assert.deepEqual(effortArgs('pi','none'),['--thinking','off'])
  assert(invocation('opencode','p/m','hi','saved').includes('saved'))
})

test('Grok Build and Cursor retain the account ID with separate transport capabilities',()=>{
  const grok=protocolCapabilities('cursoragent','C:\\bin\\grok.exe')
  const cursor=protocolCapabilities('cursoragent','C:\\bin\\cursor-agent.exe')
  assert.equal(grok.transport,'acp')
  assert(grok.interactiveApproval&&grok.vision&&grok.mcp)
  assert(!cursor.interactiveApproval&&!cursor.vision&&!cursor.mcp)
  const r={agent:'cursoragent',protocol:'cursoragent',available:true,models:['m']}
  const [row,legacy]=modelInventory([{...r,adapter:'grok'},r],{},true)
  assert(row.available&&!row.read&&row.mcp&&row.activity&&row.resumable&&row.approval)
  assert(!legacy.available&&legacy.reason)
})

test('missing exit status never creates passing evidence, including JSON launcher fallbacks',()=>{
  const activity=[]
  const tools=toolEvents((_,v)=>activity.push(v),'.')
  tools.json('opencode',{part:{type:'tool',callID:'t',tool:'bash',state:{input:{command:'npm test'},output:'OK',status:'completed'}}})
  assert.equal(activity[0].status,'unknown')
  assert.equal(activity[0].exitCode,undefined)
  tools.json('pi',{type:'tool_execution_start',toolCallId:'t',toolName:'bash',args:{command:'npm test'}})
  tools.json('pi',{type:'tool_execution_end',toolCallId:'t',result:{content:[{type:'text',text:'TAP version 13\n# tests 1\n# fail 1'}]}})
  assert.equal(activity.at(-1).status,'failed')
  assert.equal(activity.at(-1).exitCode,undefined)
  assert.throws(()=>guardArgv('test.exe',['x'.repeat(16000),'x'.repeat(17000)],'win32'),/过长/)
  assert.throws(()=>guardArgv('test.cmd',['x'.repeat(8100)],'win32'),/过长/)
  guardArgv('test',['x'.repeat(77000)],'linux')
})

test('Grok discovers grouped and legacy model catalogs without user data or a prompt',()=>{
  const options=[{name:'models',options:[{value:'fast',name:'Fast'},{value:'deep',name:'Deep'}]}]
  for(const metadata of [
    {configOptions:[{category:'model',id:'model',options,currentValue:'fast'}]},
    {models:{currentModelId:'fast',availableModels:[{modelId:'fast',name:'Fast'},{modelId:'deep',name:'Deep'}]}}
  ]){
    const frames=[]
    let result
    const channel=acpChannel({protocol:'grok',catalog:true,probe:r=>{result=r},prompt:'private data',
      cwd:os.tmpdir(),send:j=>frames.push(j),close(){},event(){assert.fail('no turn events during discovery')}})
    channel.receive({id:1,result:{authMethods:[{id:'cached_token'}]}})
    channel.receive({id:2,result:{}})
    channel.receive({id:3,result:{sessionId:'test',...metadata}})
    assert.deepEqual(result,{status:'ready',models:[{id:'fast',label:'Fast',isDefault:true,supportedEffortLevels:[],vision:false,mcp:false,resumable:false},{id:'deep',label:'Deep',vision:false,mcp:false,resumable:false}]})
    assert.deepEqual(frames.map(j=>j.method),['initialize','authenticate','session/new'])
    assert(!JSON.stringify(frames).includes('private data'))
  }
})

test('secondary CLI adapters preserve partial text, native errors and resume arguments',()=>{
  assert.deepEqual(decode('codebuddy',{type:'stream_event',event:{delta:{type:'text_delta',text:'working'}}}),{delta:'working'})
  for(const protocol of ['codebuddy','deepseek','cursoragent']){
    assert.equal(decode(protocol,{type:'error',error:'provider offline'}).error,'provider offline')
    assert(invocation(protocol,undefined,'prompt','previous').includes('previous'))
  }
})
