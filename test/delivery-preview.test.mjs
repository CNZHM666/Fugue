import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {buildIntent,deliveryType,buildTools} from '../lib/build.mjs'
import {readiness} from '../lib/acceptance.mjs'
import {Engine} from '../lib/engine.mjs'
import {workflow} from '../lib/workflow.mjs'
import {readPlan} from '../lib/outline.mjs'
import {PreviewSessions} from '../lib/preview-sessions.mjs'
import {ConductorBridge} from '../lib/mcp.mjs'
import {recoveryContext,recoveryPrompt} from '../lib/recovery.mjs'

function project(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-delivery-')))
  fs.mkdirSync(path.join(root,'.agent-runs'))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# 示例\n')
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  return root
}
const request='帮我改成exe的不要是html确保美观精致一点'
const tasks=['实现原生 Windows 桌面界面和 EXE 打包','构建并双击验证新增、勾选、重启恢复及既有 tasks.md 读取']
const incomplete='HANDOFF '+JSON.stringify({status:'incomplete',readyForReview:false,remaining:tasks})
test('识别任务交付意图、排除否定与教程并接收中文未完成项',()=>{
  for(const text of [request,'请构建 Windows EXE','将工具改为原生 Windows 桌面应用并交付可双击运行的 EXE','帮我打包成 EXE，补齐打包配置','build app.exe'])
    assert.equal(deliveryType(text),'exe',text)
  for(const text of ['只分析如何打包 exe','不要生成 exe','无需打包','优化打包脚本','排查 app.exe 闪退','不要编译 EXE','how to build an EXE','先帮我分析构建 exe 的问题，别动代码','不用生成 Windows EXE','不要生成可执行文件'])assert.equal(buildIntent(text),false,text)
  assert.equal(deliveryType('无需打包',['构建 exe']),undefined)
  assert.deepEqual(readiness(incomplete).tasks,tasks)
  assert.ok(readiness('HANDOFF {"status":"incomplete","remaining":["需要用户授权"]}').stop)
})
test('恢复时只带当前步骤的诊断、遗漏项和验收风险',()=>{
  const run={index:1,steps:[{}, {node:{title:'完成桌面交付'}}],snapshots:[
    {index:0,activities:[{status:'failed',output:'旧问题'}]},
    {index:1,reply:incomplete,activities:[{status:'failed',label:'csc App.cs',exitCode:1,
      output:'无关内容'.repeat(800)+'\nerror CS0006: Missing reference\n其他输出'}]},
    {index:1,kind:'compaction',reply:'压缩摘要'}]}
  const context=recoveryContext(run)
  assert.deepEqual(context.remaining,tasks)
  assert.equal(context.diagnostics[0].message,'error CS0006: Missing reference')
  assert.doesNotMatch(recoveryPrompt(run),/旧问题|无关内容|压缩摘要/)
})
for(const mode of ['retry','disabled','manual','missing','unspecified','cancel'])test('普通文件夹 EXE 交付 '+mode,async t=>{
  const root=project(t)
  fs.writeFileSync(path.join(root,'index.html'),'old')
  const script=path.join(root,'.agent-runs','fake.cjs')
  const csc=process.platform==='win32'?buildTools().csc:null
  fs.writeFileSync(script,[
    "const fs=require('node:fs'), p=require('node:path'),out=process.env.FUGUE_OUTPUT_DIR",
    "const msg=text=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))",
    "if(!out){msg('跳过构建');process.exit(0)}",
    "if(!fs.existsSync('first.txt')){fs.writeFileSync('first.txt','1');msg("+JSON.stringify(mode==='manual'?'HANDOFF {"status":"blocked","remaining":["需要用户授权"]}':mode==='unspecified'?'HANDOFF {"status":"incomplete"}':incomplete)+")}",
    "else{const file=p.join(out,'demo.exe')",
    mode==='missing'?"void 0":csc?
    "fs.writeFileSync('App.cs','class Example { static void Main() {} }');require('node:child_process').execFileSync("+JSON.stringify(csc)+",['/nologo','/target:winexe','/out:'+file,'App.cs'],{windowsHide:true})":
    "const buf=Buffer.alloc(256);buf.write('MZ');buf.writeUInt32LE(80,60);buf.write('PE',80);fs.writeFileSync(file,buf)",
    "msg('完成')}"
  ].join('\n'))
  const engine=new Engine(root,()=>{},{codex:{command:process.execPath,protocol:'codex',transport:'exec',args:[script],models:['mini']}})
  engine.folder=true
  const spec=await workflow(engine,{op:'goal',title:request,assignment:'@codex',smart:false,retry:!['disabled','cancel'].includes(mode),
    steps:[{title:'迁移界面',assignment:'@codex'}],acceptance:['可双击运行 EXE'],revision:readPlan(root).revision})
  const run=engine.start(null,spec.revision,{auto:true,selection:[spec.line]})
  const deadline=Date.now()+20000
  while(['starting','running'].includes(run.status)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,35))
  assert.equal(run.status,['retry','unspecified'].includes(mode)?'review_ready':'blocked',run.error)
  assert.equal(run.snapshots.length,['retry','missing','unspecified'].includes(mode)?2:1)
  assert.equal(run.delivery,'exe')
  if(mode==='retry')assert.equal(run.artifacts[0].name,'demo.exe')
  if(mode==='cancel'){
    engine.action(run.id,'followup','先只改界面，不要打包')
    while(['starting','running'].includes(run.status)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,35))
    assert.equal(run.build,undefined)
    assert.equal(run.delivery,null)
    assert.equal(run.steps[0].last,'跳过构建')
  }
})
test('静态页面隔离、来源限制、版本归属和会话回收',async t=>{
  const root=project(t)
  const run={id:'a'.repeat(36),status:'review_ready'}
  run.cwd=path.join(root,'.agent-runs','worktrees',run.id)
  fs.mkdirSync(run.cwd,{recursive:true})
  fs.writeFileSync(path.join(root,'index.html'),'old')
  fs.writeFileSync(path.join(run.cwd,'index.html'),'new')
  fs.writeFileSync(path.join(run.cwd,'.env'),'secret')
  const manager=new PreviewSessions()
  t.after(()=>manager.close())
  const origin='http://127.0.0.1:4317'
  const [a,b]=await Promise.all([1,2].map(()=>manager.open(root,run,{entry:'index.html'},origin)))
  assert.equal(a.id,b.id)
  assert.equal((await manager.info(root,run)).canShare,true)
  const res=await fetch(a.url)
  assert.equal(await res.text(),'new')
  assert.equal(res.headers.get('content-security-policy').includes(origin),true)
  assert.equal((await fetch(new URL('/.env',a.url))).status,404)
  assert.doesNotMatch(a.url,/preview-static|token/)
  run.status='merged'
  assert.equal((await manager.info(root,run)).session,null)
  assert.equal((await manager.info(root,run)).canShare,false)
  assert.equal(manager.sessions.size,0)
  await assert.rejects(manager.open(root,run,{entry:'../index.html'},origin),/不可用/)
  await manager.open(root,run,{entry:'index.html'},origin)
  manager.sessions.get(manager.key(root,run)).touched=0
  manager.sweep()
  assert.equal(manager.sessions.size,0)
})
test('动态服务由本任务明确启动并在停止时回收',async t=>{
  const root=project(t)
  fs.writeFileSync(path.join(root,'server.js'),"require('node:http').createServer((q,s)=>s.end(q.url)).listen(+process.env.PORT,'127.0.0.1')")
  const manager=new PreviewSessions()
  t.after(()=>manager.close())
  const opts={script:'node',command:'node server.js'}
  await assert.rejects(manager.open(root,null,opts,''),/确认/)
  const live=await manager.open(root,null,{...opts,confirm:true},'')
  assert.equal(await (await fetch(live.url+'api/tasks')).text(),'/api/tasks')
  manager.close()
  await assert.rejects(fetch(live.url,{signal:AbortSignal.timeout(1000)}))
})
test('页面共享会话只提供浏览器工具，不能委派任务',async()=>{
  const bridge=new ConductorBridge()
  bridge.setPort(4321)
  const {token}=bridge.register({}, {}, {}, {browserOnly:true,browser:a=>a.action})
  const list=await bridge.handleRpc(token,{method:'tools/list'})
  assert.deepEqual(list.result.tools.map(t=>t.name),['fugue_browser'])
  assert.equal(await bridge.callTool(token,'fugue_browser',{action:'read'}),'read')
  await assert.rejects(bridge.callTool(token,'fugue_dispatch_subtask'))
  bridge.release(token)
  await assert.rejects(bridge.callTool(token,'fugue_browser'))
})
