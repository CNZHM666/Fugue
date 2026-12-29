import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import {setup,changes,merge,removeWorktree,reset} from '../lib/git.mjs'
import {applyFolder} from '../lib/folder.mjs'
import {goal} from '../lib/goals.mjs'
import {Engine} from '../lib/engine.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {readPlan} from '../lib/outline.mjs'
function project(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-planner-')))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 fs.writeFileSync(path.join(root,'PLAN.md'),'# 清单\n')
 return root
}
test('本地文件夹隔离、冲突、应用与恢复均无需 Git',t=>{
 const root=project(t),id=randomUUID(),record=path.join(root,'.agent-runs','runs',id,'run.json')
 const r={id,folder:true,record}
 const name=path.join(root,'a.txt'),added=path.join(root,'new.txt')
 fs.writeFileSync(name,'原文')
 fs.writeFileSync(path.join(root,'.env'),'private')
 setup(root,r)
 assert(!fs.existsSync(path.join(r.cwd,'.env')))
 fs.unlinkSync(path.join(r.cwd,'a.txt'))
 reset(root,r)
 fs.writeFileSync(path.join(r.cwd,'a.txt'),'新版')
 fs.writeFileSync(path.join(r.cwd,'new.txt'),'新增')
 const {reviewTree,files,diff}=changes(r,true)
 assert.deepEqual(files,['a.txt','new.txt'])
 assert.match(diff,/\+新版/)
 fs.writeFileSync(name,'用户修改')
 assert.throws(()=>merge(root,r,reviewTree),/变化/)
 assert(!fs.existsSync(added))
 fs.writeFileSync(name,'原文')
 merge(root,r,reviewTree)
 removeWorktree(root,r)
 assert.equal(fs.readFileSync(name,'utf8'),'新版')
 applyFolder(root,r,r.deliveredTree,r.base)
 assert.equal(fs.readFileSync(name,'utf8'),'原文')
 assert(!fs.existsSync(added))
 assert(!fs.existsSync(path.join(root,'.git')))
})
test('规划独立、执行与预览一致、额度变化和高消耗限制',async t=>{
 const root=project(t),engine=new Engine(root,()=>{})
 engine.folder=true
 const settings={expensive:'complex'}
 const scheduler=engine.scheduler=new Scheduler(engine,()=>settings,()=>{},()=>({}))
 const rows=[{agent:'codex',available:true,protocol:'codex',models:['gpt-6.3-astra','mini','standard']}]
 scheduler.refresh=async()=>{}
 scheduler.resources=()=>rows
 const spec={op:'outline-goal',assignment:'@codex',mode:'balanced',smart:true,title:'分析项目',planner:'@codex:mini'}
 const plan=readPlan(root),h={token:'@codex:standard',level:'medium',reason:'需对比页面内容和交互。',backup:'@codex:mini',backupReason:'可以处理小文件。'}
 const request=()=>goal(engine,plan,{items:[]},spec,async(_,prompt,model)=>{
  assert.equal(model,spec.planner)
  assert.match(prompt,/@codex:standard/)
  return JSON.stringify({label:'项目分析',readOnly:true,steps:['分析 HTML'],hints:[h],acceptance:'给出证据'})
 })
 const draft=await request()
 h.token='@codex:gpt-6.3-astra'
 await assert.rejects(request,/分工不可用/)
 h.token='@codex:fiction'
 await assert.rejects(request,/分工不可用/)
 await goal(engine,plan,{items:[]},{...spec,op:'goal',readOnly:true,steps:[{title:draft.steps[0],hint:draft.hints[0],dynamic:true,assignment:draft.hints[0].token}],acceptance:draft.acceptance})
 const saved=readPlan(root),node=saved.nodes.find(n=>n.kind==='task')
 const [step]=engine.prepareSteps(saved,[node],false)
 assert.equal(step.model,'standard')
 assert.equal(step.decision.reason,h.reason)
 assert.equal(step.node.meta.readonly,'1')
 rows[0].models=['mini']
 scheduler.select(step)
 assert.equal(step.model,'mini')
 rows[0].available=false
 assert.throws(()=>scheduler.select(step),/不可用/)
})
test('独立规划账号不加入执行池，并遵守模型能力和高消耗限制',async t=>{
 const root=project(t),engine=new Engine(root,()=>{})
 const settings={expensive:'never'}
 const scheduler=engine.scheduler=new Scheduler(engine,()=>settings,()=>{},()=>({}))
 scheduler.refresh=async()=>{}
 scheduler.resources=id=>[{agent:id,available:true,protocol:id,models:id==='codex'?['mini']:['flash','pro']}]
 const plan=readPlan(root)
 const request=planner=>goal(engine,plan,{items:[]},{title:'整理文档',op:'outline-goal',assignment:'@codex',mode:'balanced',smart:true,planner},async(_,prompt,model)=>{
   assert.equal(model,planner)
   assert.match(prompt,/@codex:mini/)
   assert(!prompt.includes(planner))
   return JSON.stringify({steps:['整理文档'],hints:[{token:'@codex:mini',reason:'简单编辑'}],acceptance:'检查文档'})
 })
 for(const id of ['claude','antigravity','opencode','pi']){
   const token='@'+id+':flash'
   assert.equal((await request(token)).planner,token)
   settings.planner=token
   assert.equal(scheduler.planner('codex',['codex']),token)
   assert.deepEqual(scheduler.ids('codex'),['codex'])
   await assert.rejects(request('@'+id+':pro'),/主 Agent不可用/)
 }
 await assert.rejects(request('@codebuddy:flash'),/主 Agent不可用/)
})

test('外部规划服务商通过只读 CLI 获取任务，不改变默认执行服务商',async t=>{
 const {suggest}=await import('../lib/workflow.mjs')
 const root=project(t)
 const script=path.join(root,'mock.cjs')
 fs.writeFileSync(script,`const args=process.argv.slice(2)
 if(args.includes("acp")){
   let model,mode
   require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
     const {id,method,params}=JSON.parse(line)
     let result={}
     if(method==='session/new')result={sessionId:'a'}
     if(method==='session/set_model')model=params.modelId
     if(method==='session/set_mode')mode=params.modeId
     if(method==='session/prompt'){
       const text=JSON.stringify({args,input:params.prompt[0].text,model,mode})
       console.log(JSON.stringify({method:'session/update',params:{sessionId:'a',update:{sessionUpdate:'agent_message_chunk',content:{text}}}}))
       result={stopReason:'end_turn'}
     }
     console.log(JSON.stringify({id,result}))
   })
 }else{
   let input=''
   process.stdin.on('data',s=>input+=s)
   process.stdin.on('end',()=>console.log(JSON.stringify({type:"result",result:JSON.stringify({args,input})})))
 }`)
 for(const agent of ['claude','antigravity']){
   const engine=new Engine(root,()=>{},{[agent]:{command:process.execPath,args:[script]}})
   const {args,input,model,mode}=JSON.parse(await suggest(engine,'check-plan','@'+agent+':light',randomUUID()))
   assert.equal(model||args[args.indexOf('--model')+1],'light')
   if(agent==='claude'){
     assert.equal(args[args.indexOf('--tools')+1],'Read,Glob,Grep')
     assert.equal(args[args.indexOf('--permission-mode')+1],'dontAsk')
     assert.equal(input,'check-plan')
   }else{
     assert.equal(mode,'plan')
     assert(input.includes('check-plan'))
     assert.deepEqual(args,['acp'])
   }
 }
})
