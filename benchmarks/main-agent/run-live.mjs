// Real CLI benchmark. Each run consumes quota and uses a fresh disposable Git project.
import {verifyDocs,verifyDelegation} from './verify.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {readPlan} from '../../lib/outline.mjs'
import {Engine} from '../../lib/engine.mjs'
import {Scheduler} from '../../lib/scheduler.mjs'
import {ConductorBridge} from '../../lib/mcp.mjs'
import {modelAllowed} from '../../lib/agents.mjs'
import {readLimits} from '../../lib/models.mjs'
import {loopUsage} from '../../lib/loop-usage.mjs'
import {discussionService} from '../../lib/discussions.mjs'
import {workflow,suggest} from '../../lib/workflow.mjs'
import {buildId} from '../../lib/build-id.mjs'

const kind=process.argv[3]
if(process.argv[2]!=='--live'||!['inspect','auto','self','team','dynamic','relay-chat','relay-work','relay-plan'].includes(kind))
  throw Error('Usage: node benchmarks/main-agent/run-live.mjs --live inspect|auto|self|team|dynamic|relay-chat|relay-work|relay-plan [model]')
const project=fs.realpathSync(path.resolve(import.meta.dirname,'../..'))
const home=process.env.FUGUE_HOME||path.join(os.homedir(),'.fugue')
const load=(file,fallback={})=>{
  const p=path.join(home,file+'.json')
  return fs.existsSync(p)?JSON.parse(fs.readFileSync(p,'utf8')):fallback
}
const settings=load('scheduling')[project]
if(!settings?.planner)throw Error('Select a Fugue project main agent first')
const owner=settings.planner.split(':')[0].slice(1)
const account=load('agents')[owner]
if((account?.protocol||owner)!=='codex')throw Error('This fixture requires a Codex account')
const commands=account?{[owner]:account}:{}
const relayTrial=kind.startsWith('relay-')
const policy=load('relay-settings')
const backup=relayTrial&&Object.keys(load('agents')).find(id=>id!==owner&&policy.relay?.[id]===true&&load('agents')[id]?.protocol==='codex')
if(relayTrial){
  if(!backup||settings.lockAccount||!['auto','pool-wait'].includes(policy.failover))throw Error('Requires an authorized second Codex profile and account switching enabled')
  commands[backup]=load('agents')[backup]
}
const selected=process.argv[4]||settings.planner.split(':')[1]
const planner='@'+owner+':'+selected
const model=selected.split('~')[0]
const readOnly=kind==='inspect'||kind==='relay-chat'||kind==='relay-plan'
const prefs=load('dispatch-preferences')
const globalSettings=load('global-scheduling')
const mode=readOnly||relayTrial?(prefs.mode||settings.mode||'balanced'):'balanced'
const allow=[...new Set([model,'gpt-6-luna','gpt-6.2-sol'])].filter(modelAllowed)
if(!allow.includes(model)||kind==='team'&&allow.length<2)throw Error('Requested models unavailable under the current allowlist')
const scratch=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-live-')))
const root=path.join(scratch,'Fugue')
const stamp=new Date().toISOString().replace(/[.:]/g,'-')
const output=path.join(project,'out','benchmarks','main-agent',stamp+'-'+kind+'.json')
const record={kind,stamp,model,mode,build:buildId(project),tools:[],calls:[]}
fs.mkdirSync(root)
fs.mkdirSync(path.dirname(output),{recursive:true})
console.log('Scratch',scratch,'Report',output)
const git=(cwd,...args)=>execFileSync('git',args,{cwd,windowsHide:true,encoding:'utf8',stdio:'pipe'})
const tracked=git(project,'ls-files','-z','--cached','--others','--exclude-standard').split('\0')
for(const file of tracked){
  if(!/^(?:lib\/|web\/|desktop\/|test\/|scripts\/|docs\/|server\.mjs$|package(?:-lock)?\.json$|(?:PRODUCT|README(?:\.zh-CN)?)\.md$|\.gitignore$)/.test(file))continue
  const src=path.join(project,file)
  if(!fs.lstatSync(src,{throwIfNoEntry:false})?.isFile()||/(\.env|\.pem|\.key|\.db)$/i.test(file))continue
  fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true})
  fs.copyFileSync(src,path.join(root,file))
}
fs.writeFileSync(path.join(root,'PLAN.md'),'# Fugue\n')
git(root,'init','-q','-b','main')
git(root,'add','.')
git(root,'-c','user.name=Fugue Benchmark','-c','user.email=bench@localhost','commit','-qm','Fugue working source snapshot')
process.env.FUGUE_HOME=path.join(scratch,'home')
fs.mkdirSync(process.env.FUGUE_HOME)
process.env.FUGUE_ALLOWED_MODELS=allow.join(',')
const cfg={...globalSettings,...settings,planner,plannerOwner:owner,mode,preferences:{...prefs,mode},pool:[],relay:{},failover:'pause',
  autoExecute:!readOnly,maxSubtasks:readOnly||kind==='self'?0:1,concurrency:2,reserve:Math.max(5,settings.reserve||globalSettings.reserve||0)}
if(relayTrial)Object.assign(cfg,{failover:policy.failover,relay:{[backup]:true},relayScope:'exact',maxSubtasks:0,autoExecute:false})
const engine=new Engine(root,()=>{},commands)
engine.selfCheck=true
engine.permission=()=> readOnly?'default':'auto'
record.permission=engine.permission()
record.maxSubtasks=cfg.maxSubtasks
record.effort=selected.split('~')[1]
engine.projectToken=()=> '@'+owner
const scheduler=engine.scheduler=new Scheduler(engine,()=>cfg,()=>{},()=>({}))
const bridge=engine.conductor=new ConductorBridge()
const limits=async(id=owner)=>{
  const data=await readLimits(id,commands,root)
  return [data?.primary,data?.secondary].map(w=>Number.isFinite(w?.usedPercent)?{minutes:w.windowDurationMins,remaining:100-w.usedPercent,reset:w.resetsAt}:null)
}
const server=http.createServer(async(req,res)=>{
  if(req.url!=='/mcp'||req.method!=='POST'){res.writeHead(404).end();return}
  const token=req.headers.authorization?.replace(/^Bearer /,'')
  if(!token||!bridge.sessions.has(token)){res.writeHead(401).end();return}
  try{
    let body=''
    for await(const chunk of req){body+=chunk;if(body.length>2e6)throw Error('Too large')}
    const msg=JSON.parse(body)
    const requestAt=Date.now()
    const result=await bridge.handleRpc(token,msg)
    if(msg.method==='tools/call'){
      const tool={ms:Date.now()-start,durationMs:Date.now()-requestAt,name:msg.params.name,file:msg.params.arguments?.path,ok:!!result?.result&&!result.result.isError}
      record.tools.push(tool)
      console.log('MCP',tool.name,tool.file||'',tool.ok)
    }
    if(!result)res.writeHead(202).end()
    else res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(result))
  }catch{res.writeHead(400).end()}
})
const question='Fugue 新项目里还没有任何任务和记忆，此时主 Agent 能了解项目现状吗？另外用户关闭动态委派后还能查询额度吗？给出当前实现的依据和关键行号，限 180 字。'
const task='请创建两个很短的中文说明文件，放在 docs/ 下。source-check.md 说明项目对话怎样了解当前实现，列出两个具体源码工具名。dispatch-check.md 说明项目设置中如何关闭执行中的动态委派，列出对应配置键和关闭值。每份引用一个实际的相对源码路径，每份控制在 120 字内。只新增这两个文件，完成后检查结果。'
const text=relayTrial?'':readOnly?question:task+({auto:'',dynamic:'请现在直接执行。由主 Agent 承接初始任务，允许动态委派。在隔离工作区内通过 fugue_dispatch_subtask 追加一次子任务负责 dispatch-check.md，主 Agent 负责编写 source-check.md 并验收两份文档。',self:'本轮请自己完成。',team:'本轮请将两项独立工作分别交给两个不同的可用模型，按可用额度安排。'}[kind])
record.text=text
let db,run,submitted
const discuss=discussionService({home:process.env.FUGUE_HOME,load:()=>structuredClone(db),save:(_,value)=>{db=structuredClone(value)},
  suggest,workflow,
  autoSource:(_,p)=>{
    if(readOnly||p.steps.length>3||p.taskPermission==='full'||p.readOnly)throw Error('Unexpected scope')
    submitted=p
    return {local:false}
  },
  start:(e,created,b,p)=>{
    if(readOnly||run)throw Error('Unexpected start')
    run=e.start(null,created.revision,{auto:true,selection:[created.line],origin:b.origin,submittedAt:Date.now(),local:false,taskPermission:engine.permission(),readOnly:p.readOnly===true})
    return run
  }})
function capture(role,t){
  const meter=Array.isArray(t.meter)?t.meter:[t.meter].filter(Boolean)
  const sum=k=>meter.length&&meter.every(m=>Number.isFinite(m[k]))?meter.reduce((n,m)=>n+m[k],0):null
  return {role,rounds:meter.length,peakInput:meter.length?Math.max(...meter.map(m=>m.input||0)):null,
    sourceStats:t.contextMetrics?.sourceStats,promptChars:t.contextMetrics?.characters,evidenceLines:t.contextMetrics?.evidenceLines,
    evidencePaths:t.contextMetrics?.locations?.filter(l=>l.current).map(l=>l.file),
    runtimePermissions:t.runtimePermissions,effort:t.effort,setupMs:t.setupMs,timing:t.timing,
    increments:meter.map(({input,read,output,total})=>({input,cached:read,output,total})),
    traceWaits:meter.some(m=>m.trace?.tools?.length)?meter.flatMap(m=>m.trace?.tools||[]).filter(t=>/wait/.test(t.tool||'')).length:null,
    ...(relayTrial?{profile:t.agent===owner?'A':t.agent===backup?'B':'unknown'}:{}),model:meter[0]?.model||t.model,elapsed:t.elapsed??t.duration,total:sum('total'),input:sum('input'),cached:sum('read'),output:sum('output'),
    usage:t.quotaCost?.windows,activities:t.activities?.map(a=>[a.kind,String(a.label||'').slice(0,120),a.status]).slice(0,50)}
}
let start
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  bridge.setPort(server.address().port)
  await scheduler.probe(owner)
  record.before=await limits()
  console.log('Before',record.before,'Mode',mode,'Model',model,'available',scheduler.resources(owner).find(r=>r.agent===owner)?.models)
  if(record.before.some(w=>!w||w.remaining<=cfg.reserve))throw Error('Insufficient measured headroom')
  if(relayTrial){
    await Promise.all([owner,backup].map(id=>scheduler.refresh(id,true,true)))
    record.backupBefore=await limits(backup)
    if(!scheduler.accountKey(owner)||!scheduler.accountKey(backup)||scheduler.accountKey(owner)===scheduler.accountKey(backup)||
        record.backupBefore.some(w=>!w||w.remaining<=cfg.reserve))throw Error('Requires independent, metered accounts')
    record.injection='quota limit simulated locally, model responses real'
    const code='LARK-'+randomUUID().slice(0,8)
    start=Date.now()
    if(kind==='relay-plan'){
      const title='为 Fugue 写一份中文的自动接力说明文档，核实 lib/relay.mjs 的接力范围，并列出用户可以配置的选项。只需规划此单项任务。'
      scheduler.block(owner,model)
      const ticket={}
      const result=await workflow(engine,{op:'outline-goal',revision:readPlan(root).revision,title,mode,
        assignment:'@'+owner,smart:true,planner,pool:[owner],modelDriven:true},ticket)
      record.steps=result.steps
      record.verified=!!result.steps?.length&&ticket.sample?.agent===backup&&ticket.sample.model===model&&
        ticket.sample.effort===record.effort&&!!ticket.relays?.length&&!git(root,'status','--porcelain').trim()
    }else if(readOnly){
      const ask=(text,id)=>discuss(engine,{op:'message',key:randomUUID(),planner,text,id,continuous:true})
      const first=await ask('本轮测试标记是 '+code+'。请只回复“收到”，不重复标记。')
      record.firstMs=Date.now()-start
      scheduler.block(owner,model)
      const second=await ask('上条消息里的测试标记是什么？另请核对源码，给出 lib/relay.mjs 中可选接力范围的常量名。只回答标记和常量名。',first.thread.id)
      const turn=second.thread.turns.at(-1)
      record.answer=turn.answer
      record.verified=turn.planner==='@'+backup+':'+selected&&turn.answer.includes(code)&&turn.answer.includes('relayScopes')&&
        !!turn.relays?.length&&!second.thread.plan&&!git(root,'status','--porcelain').trim()
    }else{
      const target='relay-probe.txt'
      fs.appendFileSync(path.join(root,'PLAN.md'),'- '+planner+' 创建 '+target+'，文件内容只有一行 FIRST。完成后仅在答复中附上测试编号 '+code+'。仅修改此文件。\n')
      const p=readPlan(root)
      run=engine.start(p.nodes.at(-1).line,p.revision,{local:false,taskPermission:'auto'})
      const wait=async()=>{
        while(['running','starting','queued'].includes(run.status)){
          if(Date.now()-start>240000)throw Error('Execution timeout')
          await delay(250)
        }
        if(run.status!=='review_ready')throw Error('Unexpected status '+run.status+' '+(run.error||''))
      }
      const read=()=>fs.readFileSync(path.join(run.cwd,target),'utf8').trim()
      await wait()
      if(read()!=='FIRST'||!run.steps[0].last.includes(code))throw Error('First step missing artifact or number')
      record.firstMs=Date.now()-start
      scheduler.block(owner,model)
      engine.action(run.id,'followup','保留原有第一行，在同一文件第二行写入上次答复中的测试编号。只修改这个文件，读回检查后简短回复。')
      await wait()
      const last=run.snapshots.at(-1)
      record.contents=read()
      record.verified=last.agent===backup&&last.effort===record.effort&&last.model===model&&!!last.failover&&
        read().replaceAll('\r','')==='FIRST\n'+code&&run.files.length===1&&run.files[0]===target
      record.status=run.status
    }
    if(!record.verified)throw Error('Relay check failed')
  }else{
  const data={op:'message',key:randomUUID(),planner,text,continuous:true}
  start=Date.now()
  const proposal=await discuss(engine,data)
  record.planMs=Date.now()-start
  const thread=proposal.thread,p=thread.plan||submitted
  record.answer=thread.turns.at(-1).answer
  record.activities=thread.turns.at(-1).activities?.map(a=>[a.kind,a.label,a.status])
  record.autoStart=!!(proposal.automatic||proposal.autoVersion)
  record.plan=p?.steps?.map(s=>({title:s.title,model:(s.assignment||s.hint?.token)?.split(':')[1],reason:s.hint?.reason}))
  console.log('Proposal',record.planMs,record.autoStart,record.plan,record.answer?.slice(0,390))
  if(readOnly){
    record.verified=!p&&!run&&record.tools.some(t=>t.ok&&/^fugue_(search_code|read_file)$/.test(t.name))&&
      /lib\/[\w-]+\.mjs:\d+/.test(record.answer)&&!git(root,'status','--porcelain').trim()
    if(!record.verified)throw Error('Expected a source-grounded answer and no workspace changes')
  }
  // Optionally exercise the ordinary confirmation path for a two-file fixture
  // if the main agent elects to propose only. Keep this out of auto-start counts.
  const confirm=process.argv.includes('--confirm-docs')&&!record.autoStart&&p?.steps?.length&&
    !p.blocked&&!p.operation&&!p.schedule&&!p.fullAccess&&
    (kind==='team'&&p.steps.length===2||kind==='dynamic'&&p.steps.length===1&&p.allowDelegation!==false)&&
    ['source','dispatch'].every(name=>p.steps.some(s=>s.title.includes(name+'-check.md')))
  if(!readOnly&&(record.autoStart||confirm)){
    if(!p||p.steps.length>3||p.taskPermission==='full'||p.readOnly)throw Error('Unexpected scope')
    record.confirmed=!!confirm
    const confirmationKey=randomUUID()
    const result=proposal.automatic?proposal:await discuss(engine,confirm?
      {...data,key:confirmationKey,text:'确认执行',id:thread.id,version:p.version}:
      {...data,id:thread.id,version:proposal.autoVersion,autoVersion:proposal.autoVersion})
    if(!run)throw Error(result.thread.turns.at(-1).answer)
    let previous
    while(['starting','running','queued'].includes(run.status)){
      const label=[run.status,run.index,run.steps[run.index]?.model,run.snapshots.length].join(' ')
      if(label!==previous){console.log(label);previous=label}
      if(Date.now()-start>360000){engine.action(run.id,'stop');break}
      await delay(400)
    }
    record.status=run.status
    const restored=await discuss(engine,{op:'resume',continuous:true})
    record.feedback=restored.thread.turns.at(-1).link?.result
    if(record.feedback?.id!==run.id||record.feedback.status!==run.status)throw Error('Run feedback missing or stale')
    const again=await discuss(engine,confirm?{...data,key:confirmationKey,text:'确认执行',id:thread.id,version:p.version}:data)
    if(!again.existing||again.link?.run!==run.id)throw Error('Duplicate launch not suppressed')
    record.duplicateStarts=0
    record.waves=run.waveMetrics?.map(({tasks,overlapMs,overheadMs})=>({tasks,overlapMs,overheadMs}))
    record.dynamicSubtasks=run.dynamicSubtasks?.length||0
    record.deliveries=(run.dynamicSubtasks||[]).map(({status,delivery,readonly,expectedFiles,files,mergedFiles,missingFiles,relayAttempt})=>
      ({status,delivery,readonly,expectedFiles,files,mergedFiles,missingFiles,relayAttempt}))
    record.runError=run.error?.slice(0,440)
    record.steps=run.steps.map(s=>({model:s.model,effort:s.effort,review:!!s.review,answer:s.last?.slice(0,360)}))
    if(run.status==='needs_approval'){
      record.approvalNeeded=true
      engine.action(run.id,'stop')
    }
    if(run.cwd&&fs.existsSync(run.cwd)&&['review_ready','done','completed'].includes(run.status)){
      const read=name=>{
        const file=path.join(run.cwd,'docs',name+'-check.md')
        return fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()&&fs.realpathSync(file)===file?fs.readFileSync(file,'utf8').trim():''
      }
      record.changes=[...new Set([git(run.cwd,'diff','--name-only',run.base||'HEAD'),git(run.cwd,'ls-files','--others','--exclude-standard')].join('\n').split('\n').filter(Boolean))]
      const source=read('source'),dispatch=read('dispatch')
      record.files={source,dispatch}
      record.verified=record.finalVerified=!!verifyDocs(root,record)
      if(kind==='dynamic')record.delegationVerified=verifyDelegation(run.dynamicSubtasks||[],
        (tree,file)=>git(root,'show',tree+':'+file),dispatch)
    }
  }
  if(kind==='dynamic'&&!record.delegationVerified)record.verified=false
  if(kind==='team')record.distinctModels=new Set((run?.steps||[]).filter(s=>!s.review).map(s=>s.model)).size
  if(!readOnly&&(!record.verified||record.distinctModels<2))process.exitCode=1
  }
}catch(error){
  if(run&&engine.live.has(run.id))engine.action(run.id,'stop')
  record.error=String(error.message).slice(0,600);process.exitCode=1}
finally{
  if(start)record.elapsedMs=Date.now()-start
  await delay(1500)
  record.after=await limits().catch(()=>null)
  if(relayTrial)record.backupAfter=await limits(backup).catch(()=>null)
  if(run)record.loopUsage=loopUsage(run,scheduler.planSamples())
  for(const s of scheduler.planSamples())record.calls.push(capture(s.discussion?'discussion':'outline',s))
  for(const s of run?.snapshots||[])record.calls.push(capture(run.steps[s.index]?.review?'review':'work',s))
  for(const s of run?.dynamicSubtasks||[])record.calls.push(capture('subtask',s))
  console.log('Result',record.status,record.verified,record.elapsedMs,record.error||record.runError,record.after)
  console.log(record.calls.map(({model,role,input,cached,output,total})=>({role,model,input,cached,output,total})))
  fs.writeFileSync(output,JSON.stringify(record,null,2))
  for(const key of bridge.sessions.keys())bridge.release(key)
  server.close()
  if(!engine.live.size&&path.dirname(scratch)===fs.realpathSync(os.tmpdir())&&
     /^fugue-live-[a-zA-Z0-9]{6}$/.test(path.basename(scratch))&&fs.realpathSync(scratch)===scratch&&!process.exitCode){
    // Windows may hold the CLI's working directory briefly after the last
    // response. Keep cleanup outside timing and report failures separately.
    try{await fs.promises.rm(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:300})}
    catch(e){
      record.cleanupError=e.code||'unknown'
      fs.writeFileSync(output,JSON.stringify(record,null,2))
      console.warn('Benchmark scratch retained',scratch,record.cleanupError)
    }
  }
}
