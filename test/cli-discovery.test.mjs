import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Scheduler} from '../lib/scheduler.mjs'
import {agentConfig, launch} from '../lib/agents.mjs'
import {piModels} from '../lib/models.mjs'

test('Pi ignores help text, preserves namespaced model IDs and detects missing login',()=>{
  assert.throws(()=>piModels('No models available. Use /login to log into a provider via OAuth or API key. See:'),{reason:'sign_in'})
  assert.deepEqual(piModels('provider model context max-out thinking images\nWarning: check config\nabc xyz/model-v1 1.5M 64K yes no').map(x=>x.id),['abc/xyz/model-v1'])
})

test('CLI refresh drops stale models on logout and recovers after login',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-check-auth-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const file=path.join(root,'cli.cjs')
  fs.writeFileSync(file,String.raw`const loggedIn=require('fs').existsSync('login')
if(process.argv.includes('auth')){
  console.log(JSON.stringify({loggedIn}))
  process.exit(loggedIn?0:1)
}
require('readline').createInterface({input:process.stdin}).on('line',line=>{
  const msg=JSON.parse(line)
  if(msg.type==='control_request')console.log(JSON.stringify({type:'control_response',response:{request_id:msg.request_id,response:{models:['sonnet']}}}))
  if(msg.method==='initialize')console.log(JSON.stringify({id:msg.id,result:{}}))
  if(msg.method==='account/read')console.log(JSON.stringify({id:msg.id,result:{requiresOpenaiAuth:true,account:loggedIn?{type:'chatgpt'}:null}}))
  if(msg.method==='model/list')console.log(JSON.stringify({id:msg.id,result:{data:['mini']}}))
})`)
  for(const id of ['claude','codex']){
    const commands={[id]:{command:process.execPath,args:[file]}}
    const engine={root,commands,runs:new Map(),agentNames:()=>[id]}
    const s=new Scheduler(engine,()=>({}),()=>{},()=>({}))
    for(const loggedIn of [true,false,true]){
      const f=path.join(root,'login')
      if(loggedIn)fs.writeFileSync(f,'')
      else fs.unlinkSync(f)
      const result=await s.discover(id,true)
      assert.equal(s.resources(id)[0].available,loggedIn)
      assert.equal(result.models.length,Number(loggedIn))
      if(!loggedIn){
        assert.equal(result.reason,'sign_in')
        commands[id].models=['stale']
        assert.deepEqual(s.resources(id)[0].models,[])
        assert.deepEqual(s.cachedModels(id).models,[])
        assert.equal(s.cachedModels(id).reason,'sign_in')
        delete commands[id].models
      }
    }
  }
})

test('Independent CLI processes keep profiles and do not inherit host IPC',()=>{
  const old=process.env.CODEX_APP_TOOLS_PIPE_PATH
  try{
    process.env.CODEX_APP_TOOLS_PIPE_PATH='test'
    const {env}=agentConfig('codex',{codex:{profileDir:'profile'}})
    assert.equal(env.CODEX_APP_TOOLS_PIPE_PATH,undefined)
    assert.equal(env.CODEX_HOME,'profile')
  }finally{
    if(old===undefined)delete process.env.CODEX_APP_TOOLS_PIPE_PATH
    else process.env.CODEX_APP_TOOLS_PIPE_PATH=old
  }
})
test('Pi receives multiline Unicode prompts unchanged through stdin',async()=>{
  const prompt='第一行\n%TEMP% & "ok"'
  const args=['-e',`let text='';process.stdin.setEncoding('utf8').on('data',c=>text+=c).on('end',()=>console.log(JSON.stringify({type:'message_end',message:{role:'assistant',content:[{type:'text',text}]}})))`,'--']
  let result
  await new Promise(resolve=>launch({agent:'pi',commands:{pi:{command:process.execPath,args}},prompt,cwd:process.cwd()},(key,v)=>{
    if(key==='message')result=v
    if(key==='exit')resolve()
  }))
  assert.equal(result,prompt)
})

test('Non-Git reviews include execution and review snapshots',async()=>{
  const {dispatchPrompt}=await import('../lib/handoff.mjs')
  const run={folder:true,base:'origin',steps:[{}, {review:true}],snapshots:[{index:0,tree:'executionHash'},{index:1,tree:'priorReviewHash'}]}
  const {prompt}=dispatchPrompt(run,{prompt:'verify',review:true},[],{reviewTree:'currentHash',files:['result.txt'],diff:'new file'})
  assert.match(prompt,/普通文件夹/)
  assert.match(prompt,/executionHash/)
  assert.match(prompt,/currentHash/)
  assert.doesNotMatch(prompt,/priorReviewHash/)
})

test('登录、安装、模型和额度分开，临时故障保留读数，换号清除缓存',async()=>{
  const id='sample-profile'
  const commands={[id]:{command:process.execPath,protocol:'codex',args:['-e','process.exit(1)','--']}}
  const engine={root:process.cwd(),commands,runs:new Map(),agentNames:()=>[id]}
  const s=new Scheduler(engine,()=>({}),()=>{},()=>({}))
  const display=()=>s.resources(id,true,true)[0]
  s.cache={read:()=>({windows:[{remaining:1}],cached:true}),save(){},remove(){}}
  assert.equal(display().cached,true)
  assert.equal(s.resources(id)[0].windows,undefined)
  s.loginState(id,'signed-out')
  assert.equal(display().installed,true)
  assert.equal(display().login,'signed-out')
  assert.equal(display().windows,undefined)
  s.observe(id,{primary:{usedPercent:25,windowDurationMins:300}})
  assert.equal(display().login,'ready')
  assert.equal(display().available,true)
  assert.equal(display().windows[0].remaining,75)
  assert.equal(s.needsReading(id),false)
  await s.readAccount(id)
  assert.equal(display().unavailable,true)
  assert.equal(display().windows[0].remaining,75)
  assert.equal(s.needsReading(id),false)
  s.loginState(id,'signed-out')
  s.loginState(id,'ready')
  assert.equal(s.needsReading(id),true)
  s.invalidate(id)
  assert.equal(display().login,'unknown')
})

test('Claude 非零退出仍可识别明确的未登录状态',async()=>{
  const id='claude-signed-out'
  const commands={[id]:{protocol:'claude',command:process.execPath,args:['-e','console.log(JSON.stringify({loggedIn:false}));process.exitCode=1','--']}}
  const scheduler=new Scheduler({commands,root:process.cwd(),runs:new Map(),agentNames:()=>[id]},()=>({}),()=>{},()=>({}))
  await scheduler.probe(id)
  const [row]=scheduler.resources(id,true,true)
  assert.equal(row.installed,true)
  assert.equal(row.login,'signed-out')
  assert.equal(scheduler.needsReading(id),false)
  scheduler.loginState(id,'ready')
  assert.equal(scheduler.needsReading(id),true)
})

test('isolated Pi and OpenCode credentials and account skill preferences',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-multi-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const {loginStatus}=await import('../lib/quotas.mjs')
  const {disabledSkills}=await import('../lib/skills.mjs')
  const cfg=protocol=>({...agentConfig('extra',{extra:{command:process.execPath,protocol,profileDir:dir}}),cwd:dir})
  assert.equal(cfg('pi').env.PI_CODING_AGENT_DIR,dir)
  assert.equal(await loginStatus(cfg('pi')),'signed-out')
  fs.writeFileSync(path.join(dir,'auth.json'),JSON.stringify({test:{type:'api_key',key:'fixture'}}))
  assert.equal(await loginStatus(cfg('pi')),'ready')
  const oc=cfg('opencode')
  assert.equal(oc.env.XDG_DATA_HOME,path.join(dir,'data'))
  for(const n of [0,1])assert.equal(await loginStatus({...oc,prefix:['-e','console.log("'+n+' credentials")']}),n?'ready':'signed-out')
  fs.writeFileSync(path.join(dir,'skill-preferences.json'),JSON.stringify({extra:['ui-design']}))
  assert.deepEqual(disabledSkills('extra',dir),['ui-design'])
  assert.deepEqual(disabledSkills('pi',dir),[])
})

test('key profiles select a single explicit .env credential and fail closed',async t=>{
  const {profileKeys,profileSecret}=await import('../lib/agents.mjs')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-key-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  for(const [protocol,key] of profileKeys){
    const commands={second:{command:process.execPath,protocol,profileDir:dir,keyProfile:true,region:'cn'}}
    assert.throws(()=>launch({agent:'second',commands,cwd:dir,prompt:'test'},()=>{}),/凭据/)
    fs.writeFileSync(path.join(dir,'.env'),key+'="test-value"\nOTHER=ignored')
    assert.equal(profileSecret(protocol,dir),'test-value')
    const {env}=agentConfig('second',commands)
    assert.equal(env[key],undefined)
    if(protocol==='codebuddy')assert.equal(env.CODEBUDDY_INTERNET_ENVIRONMENT,'internal')
    fs.unlinkSync(path.join(dir,'.env'))
  }
})

test('Windows finds a newly installed Qoder alias on a custom package path', {skip:process.platform!=='win32'},async t=>{
  const {checkAgent}=await import('../lib/agents.mjs')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-cli-'))
  const old=process.env.PNPM_HOME
  t.after(()=>{
    if(old===undefined)delete process.env.PNPM_HOME
    else process.env.PNPM_HOME=old
    fs.rmSync(dir,{recursive:true,force:true})
  })
  process.env.PNPM_HOME=dir
  const alias=path.join(dir,'qoderclicn.cmd')
  fs.writeFileSync(alias,'@echo off')
  if(!checkAgent('qodercn',{},true).file?.startsWith(dir))return t.skip('Another Qoder installation takes precedence')
  assert.equal(checkAgent('qodercn',{}).file,alias)
  assert.equal(checkAgent('qodercn',{qodercn:{command:path.join(dir,'missing.exe')}},true).available,false)
})

test('CodeBuddy international profile does not inherit domestic endpoint or token',()=>{
  const old={...process.env}
  try{
    process.env.CODEBUDDY_AUTH_TOKEN='fixture'
    process.env.CODEBUDDY_INTERNET_ENVIRONMENT='internal'
    const {env}=agentConfig('intl',{intl:{protocol:'codebuddy',keyProfile:true,profileDir:os.tmpdir(),region:'intl'}})
    assert.equal(env.CODEBUDDY_AUTH_TOKEN,undefined)
    assert.equal(env.CODEBUDDY_INTERNET_ENVIRONMENT,undefined)
  }finally{
    for(const key of ['CODEBUDDY_AUTH_TOKEN','CODEBUDDY_INTERNET_ENVIRONMENT']){
      if(old[key]===undefined)delete process.env[key]
      else process.env[key]=old[key]
    }
  }
})

test('Windows discovers CodeBuddy aliases and only accepts agent.cmd in Cursor’s install directory',
  {skip:process.platform!=='win32'},async t=>{
    const {checkAgent}=await import('../lib/agents.mjs')
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-alias-'))
    const {PATH,LOCALAPPDATA}=process.env
    t.after(()=>{
      process.env.PATH=PATH
      if(LOCALAPPDATA===undefined)delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA=LOCALAPPDATA
      fs.rmSync(dir,{recursive:true,force:true})
    })
    process.env.PATH=dir
    process.env.LOCALAPPDATA=dir
    fs.writeFileSync(path.join(dir,'agent.cmd'),'@echo off')
    const cursor=path.join(dir,'cursor-agent','agent.cmd')
    fs.mkdirSync(path.dirname(cursor))
    fs.writeFileSync(cursor,'@echo off')
    const buddy=path.join(dir,'codebuddy-code.cmd')
    fs.writeFileSync(buddy,'@echo off')
    assert.equal(checkAgent('codebuddy',{},true).file,buddy)
    assert.equal(checkAgent('cursoragent',{},true).file,cursor)
  })

test('Cursor status reports a signed-in CLI without leaking diagnostic output',async()=>{
  const {cursorIdentity}=await import('../lib/quotas.mjs')
  const probe=text=>cursorIdentity({cmd:process.execPath,prefix:['-e','console.log('+JSON.stringify(text)+')','--'],cwd:os.tmpdir()})
  assert.deepEqual(await probe('✓ Logged in as user@example.org\nprivate debug'),{status:'ready',name:'user@example.org'})
  assert.deepEqual(await probe('Not logged in'),{status:'signed-out'})
  assert.deepEqual(await probe('network timeout'),{status:'unknown'})
})
test('Buddy authentication uses only control messages, protects tokens and validates login origins',async()=>{
  const {buddyIdentity}=await import('../lib/quotas.mjs')
  const script=`
    const io=require('node:readline').createInterface({input:process.stdin})
    const send=x=>console.log(JSON.stringify(x))
    io.on('line',line=>{
      const msg=JSON.parse(line)
      if(msg.type!=='control_request')return
      if(msg.request.environment!=='external')process.exit(4)
      if(msg.request.subtype==='initialize'){
        send({type:'control_response',response:{request_id:msg.request_id,subtype:'success',response:{}}})
      }else if(msg.request.subtype==='authenticate'){
        send({type:'control_request',request_id:'url',request:{subtype:'auth_url_callback',authState:{authUrl:process.argv[1]}}})
        send({type:'control_request',request_id:'done',request:{subtype:'auth_result_callback',success:true,userinfo:{userName:'Tester',token:'must stay local'}}})
      }
    })
  `
  const probe=(url,open)=>buddyIdentity({cmd:process.execPath,prefix:['-e',script,'--',url],region:'intl',cwd:os.tmpdir()},open)
  const url='https://www.codebuddy.ai/login'
  assert.deepEqual(await probe(url),{status:'signed-out'})
  const opened=[]
  assert.deepEqual(await probe(url,v=>opened.push(v)),{status:'ready',name:'Tester'})
  assert.deepEqual(await probe('https://codebuddy.ai.example.com/auth',v=>opened.push(v)),{status:'unknown'})
  assert.deepEqual(opened,[url])
})

test('规划草稿可使用仍有效的额度，确认执行必须等待读取完成',async()=>{
  const id='draft-quota'
  const commands={[id]:{command:process.execPath,protocol:'codex',models:['mini'],args:['-e','process.exit(1)','--']}}
  const scheduler=new Scheduler({commands,root:process.cwd(),runs:new Map(),agentNames:()=>[id]},()=>({}),()=>{},()=>({}))
  scheduler.observe(id,{primary:{usedPercent:25,windowDurationMins:300}})
  const pending=Promise.withResolvers()
  scheduler.readAccount=()=>pending.promise
  scheduler.discover=async()=>{}
  const probe=scheduler.probe(id)
  const done=[]
  try{
    const draft=scheduler.refresh(id,false,true,{draft:true}).then(()=>done.push('draft'))
    const commit=scheduler.refresh(id,true,true).then(()=>done.push('commit'))
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(done,['draft'])
    pending.resolve(true)
    await Promise.all([probe,draft,commit])
    assert.deepEqual(done,['draft','commit'])
  }finally{pending.resolve(true);scheduler.invalidate(id)}
})
