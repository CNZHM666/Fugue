import { _electron } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {agentNames} from '../lib/agents.mjs'
import {Engine} from '../lib/engine.mjs'
import {workflow} from '../lib/workflow.mjs'
import {readPlan} from '../lib/outline.mjs'
import {buildTools} from '../lib/build.mjs'

const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-test-preview-')))
const root=path.join(temp,'Markdown'),home=path.join(temp,'home'),runs=path.join(root,'.agent-runs','runs')
fs.mkdirSync(runs,{recursive:true})
fs.mkdirSync(home)
const agent=path.join(root,'.agent-runs','mock.cjs')
const command={...Object.fromEntries(agentNames().map(id=>[id,path.join(home,'absent.exe')])),codex:{command:process.execPath,args:[agent],protocol:'codex',transport:'exec',models:['mini']}}
fs.writeFileSync(path.join(home,'agents.json'),JSON.stringify(command))
const webTitle='制作可交互的待办页面'
const csc=process.platform==='win32'&&buildTools().csc
async function exerciseBrowser(){
  const url=JSON.parse(process.argv.find(a=>a.startsWith('mcp_servers.fugue.url=')).split('=')[1])
  async function call(action,args={}){
    const response=await fetch(url,{method:'POST',
      headers:{Authorization:'Bearer '+process.env.FUGUE_MCP_TOKEN,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'fugue_browser',arguments:{action,...args}}})})
    return (await response.json()).result
  }
  if(!(await call('navigate',{path:'https://example.org'})).isError)throw Error('cross-origin navigation')
  if(!(await call('read')).content[0].text.includes('#task'))throw Error('no input')
  if((await call('type',{selector:'#task',text:'整理书架'})).isError)throw Error('type')
  if((await call('click',{selector:'#add'})).isError)throw Error('click')
  if((await call('screenshot')).content[0].type!=='image')throw Error('screenshot')
  return '已通过浏览器交互验证'
}
const markup='<meta charset=utf-8><h1>待办清单</h1><input id="task"><button id="add" onclick="document.querySelector(\'p\').textContent=task.value">添加</button><p></p>'
const fixture='class App { static void Main() { System.IO.File.AppendAllText(System.IO.Path.Combine(System.AppDomain.CurrentDomain.BaseDirectory,"sample-launch.txt"),"ok"); } }'
fs.writeFileSync(agent,[
  exerciseBrowser.toString(),
  "let text='';process.stdin.on('data',b=>text+=b);process.stdin.on('end',async()=>{",
  "const web=!process.env.FUGUE_OUTPUT_DIR",
  "if(web&&!process.env.FUGUE_MCP_TOKEN&&!require('node:fs').existsSync('index.html'))require('node:fs').writeFileSync('index.html',"+JSON.stringify(markup)+")",
  "const done=text.includes('上轮状态数据')",
  csc?"if(!web&&done){require('node:fs').writeFileSync('App.cs',"+JSON.stringify(fixture)+");require('node:child_process').execFileSync("+JSON.stringify(csc)+",['/nologo','/target:winexe','/out:'+require('node:path').join(process.env.FUGUE_OUTPUT_DIR,'Example.exe'),'App.cs'],{windowsHide:true})}":'',
  "const msg=process.env.FUGUE_MCP_TOKEN?await exerciseBrowser():web?(text.includes('确认独立批注')?'已收到独立批注':'完成'):done?'已收到继续请求"+(process.argv.includes('--linked')?' [下载桌面程序](out/Example.exe)':'')+"':'HANDOFF '+JSON.stringify({status:'incomplete',remaining:['实现原生桌面界面和 EXE 打包']})",
  "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:msg}}))",
  "console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:900,cached_input_tokens:891,output_tokens:100,total_tokens:1000}}))})"
].join('\n'))
fs.writeFileSync(path.join(root,'PLAN.md'),'# Markdown\n')
const engine=new Engine(root,()=>{},command)
engine.folder=true
const initial=await workflow(engine,{op:'goal',assignment:'@codex',title:webTitle,smart:false,retry:false,
  steps:[{title:webTitle,assignment:'@codex'}],acceptance:['待办页面可用'],revision:readPlan(root).revision})
const web=engine.start(null,initial.revision,{auto:true,selection:[initial.line]})
for(let i=0;i<400&&web.status==='running';i++)await new Promise(r=>setTimeout(r,30))
assert.equal(web.status,'review_ready',web.error)
const webId=web.id
// Keep the review on disk for desktop restoration while preparing the second fixture.
engine.runs.delete(webId)
const title='帮我改成exe的不要是html确保美观精致一点，在桌面窗口中增加带有日期和打勾的列表'
const spec=await workflow(engine,{op:'goal',assignment:'@codex',title,smart:false,retry:false,
  steps:[{title:'迁移 Windows 桌面工具',assignment:'@codex'}],acceptance:['交付可双击的 EXE'],revision:readPlan(root).revision})
const run=engine.start(null,spec.revision,{auto:true,selection:[spec.line]})
for(let i=0;i<300&&run.status==='running';i++)await new Promise(r=>setTimeout(r,30))
assert.equal(run.status,'blocked')
// Simulate a persisted task from before typed deliveries were introduced.
delete run.delivery
delete run.steps[0].delivery
delete run.build
delete run.buildBlocked
// Historical runs included both the previous answer and the saved checklist.
const legacyNote='### 前序任务 · 历史资料\n[example.py](C:/demo/.agent-runs/worktrees/example.py)'
const legacyStep=run.steps[run.index]
legacyStep.lastPrompt=legacyNote+'\nOPENAI_API_KEY=private-fixture tester@example.invalid C:/Users/Sample/project\n'+(legacyStep.lastPrompt||legacyStep.prompt)
// Keep historical layout evidence available in logs without changing the command history.
run.layoutAudit={ok:true,results:[{width:390,ok:true}]}
const legacyContext=run.snapshots?.findLast(x=>x.index===run.index)||legacyStep.context
legacyContext.rows=[...(legacyContext.rows||[]),{role:'来源',body:legacyNote}]
engine.persist(run)
let app,page
const errors=[]
const shot=async name=>{
  if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'delivery-'+name+'.png')})
}
try{
  app=await _electron.launch({
    executablePath:process.env.FUGUE_CHECK_EXE||path.resolve('node_modules','electron','dist',process.platform==='win32'?'electron.exe':'electron'),
    args:[...(process.env.FUGUE_CHECK_EXE?[]:[process.cwd()]),...(process.env.FUGUE_SOFTWARE_TEST?['--disable-gpu']:[]),'--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-features=CalculateNativeWinOcclusion','--user-data-dir='+path.join(temp,'profile')],
    env:{...process.env,FUGUE_HOME:home,FUGUE_PROJECT:root,FUGUE_DESKTOP_TEST:'1',CODEX_HOME:path.join(temp,'profile-agent')}
  })
  page=await app.firstWindow()
  page.on('pageerror',e=>errors.push(e.stack))
  page.on('response',async r=>{if(!r.ok()&&r.url().endsWith('/detail'))console.error(await r.text())})
  page.setDefaultTimeout(12500)
  const click=selector=>page.locator(selector).first().click()
  const recent=id=>click('.recentTask[data-run="'+id+'"]')
  await page.locator('#quick').waitFor()
  await click('#settingsToggle')
  await click('[data-tab=routing]')
  await click('.agentPolicy[data-provider=codex]')
  await page.locator('.modelSearch').waitFor()
  await shot('routing')
  await click('#settingsBack')
  await click('#projectOptions')
  await click('#projectMenu button:first-child')
  await page.locator('#projectSettings').waitFor()
  await shot('project')
  await click('#consoleTab')
  await click('#permissionTrigger')
  await shot('permissions')
  await page.keyboard.press('Escape')
  await recent(run.id)
  await page.locator('.recoveryCard').waitFor()
  await page.evaluate(()=>document.documentElement.dataset.theme='dark')
  const cleanTask=async()=>{
    assert.equal(await page.locator('#panel .executionContext,#panel .executionPrompt,#panel .deliveryChecks').count(),0)
    assert.doesNotMatch(await page.locator('#panel .flowBody').textContent(),/参考资料 ·|### 前序任务|验收标准|交付可双击的 EXE/)
  }
  await cleanTask()
  await page.waitForTimeout(250)
  await shot('restored-task-dark')
  await click('#panel .flowModel')
  const taskMenu=page.locator('#followupModelMenu:popover-open')
  await taskMenu.locator('.modelPickBtn').first().waitFor()
  assert.equal(await taskMenu.locator('.launchHeader,.launchAuto,.modelExclude').count(),0)
  assert.equal((await taskMenu.boundingBox()).width,372)
  assert(await taskMenu.evaluate(menu=>menu.getBoundingClientRect().bottom<=document.querySelector('#panel .drawerFollowup').getBoundingClientRect().top-5))
  await shot('task-picker')
  await page.keyboard.press('Escape')
  await click('#panel .deliveryKind')
  const checks=page.locator('dialog[open] .deliveryChecks')
  await checks.locator('summary').first().click()
  assert.match(await checks.innerText(),/390 px 布局/)
  assert.doesNotMatch(await checks.innerText(),/验收标准|交付可双击的 EXE|前序任务/)
  await shot('check-log')
  await page.keyboard.press('Escape')
  await click('#panel .ctxMeterBtn')
  await click('#contextPopover .showInput')
  const input=page.locator('dialog .inspectPre')
  await input.waitFor()
  const displayed=await input.innerText()
  assert.ok(displayed.includes(legacyNote))
  assert.doesNotMatch(displayed,/private-fixture|tester@example|Users\/Sample/)
  // Intercept the renderer copy without changing the user's clipboard.
  await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async text=>{window.testCopy=text}}))
  await page.getByLabel('复制脱敏输入').click()
  assert.equal(await page.evaluate(()=>{delete navigator.clipboard.writeText;return window.testCopy}),await input.textContent())
  await page.keyboard.press('Escape')
  await page.evaluate(()=>document.documentElement.dataset.theme='light')
  const usage=page.locator('.usageMeterPill')
  assert.match(await usage.innerText(),/ tok$/)
  assert.match(await usage.getAttribute('title'),/缓存命中 99%/)
  const tokenStyle=()=>usage.evaluate(b=>{
    const s=getComputedStyle(b)
    return [b.offsetWidth,b.offsetHeight,s.textDecorationLine,s.paddingLeft,s.paddingRight]
  })
  const resting=await tokenStyle()
  assert.deepEqual(resting.slice(2),['none','8px','8px'])
  await usage.hover()
  assert.deepEqual(await tokenStyle(),resting)
  await usage.click()
  await page.locator('.metricsPane .taskModel').first().waitFor()
  const details=await page.locator('.metricsPane').innerText()
  assert.match(details,/本次任务全流程/)
  assert.match(details,/缓存输入 .+ · 非缓存输入 .+ · 输出/)
  assert.match(details,/单条计量输入峰值/)
  assert.equal(await usage.getAttribute('aria-pressed'),'true')
  assert.deepEqual(await tokenStyle(),resting)
  const capture=async (node,name)=>{
    if(process.env.FUGUE_JOURNEY_DIR){
      // An async refresh may replace the card while Chromium waits for fonts.
      for(let attempt=0;;attempt++){
        try{await node.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,name+'.png')});break}
        catch(error){if(attempt>=2||!error.message.includes('not attached'))throw error}
      }
    }
  }
  await capture(page.locator('#panel>.meta'),'task-meter')
  await usage.click()
  assert.equal(await usage.getAttribute('aria-pressed'),'false')
  await page.locator('.recoveryCard').waitFor()
  await shot('blocked')
  assert.equal(await page.locator('.inlinePreviewChip').count(),0)
  await click('#toolsToggle')
  const bar=page.locator('#auxAside .flowHandle')
  const box=await bar.boundingBox()
  assert.ok(box)
  await page.mouse.move(box.x+3,box.y+60)
  await page.mouse.down()
  await page.mouse.move(10,box.y+60,{steps:8})
  await page.mouse.up()
  await page.waitForTimeout(300)
  await shot('resized')
  const sizes=await page.evaluate(()=>{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect()
    return [rect('.taskStageTop h2').right,rect('.taskStageActions').left,rect('#toolsToggle').width,rect('#toolsToggle').height,rect('.workArea').width]
  })
  console.log('Title edge, actions, button, work area',sizes)
  assert(sizes[0]<=sizes[1]&&sizes[2]===sizes[3]&&sizes[2]>=30&&sizes[4]>=379)
  await click('#close')
  const opened=page.waitForRequest(r=>r.url().endsWith('/preview-start')&&r.postDataJSON().id===webId)
  await recent(webId)
  await page.locator('.inlinePreviewChip').waitFor()
  if(!await page.locator('.appTools').isVisible())await click('.inlinePreviewChip')
  await page.locator('.appTools').waitFor()
  const native=(script)=>app.evaluate(async({BrowserWindow},code)=>{
    const child=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.webContents?.getURL().includes('127.0.0.1')&&v.getVisible())
    return child?.webContents.executeJavaScript(code)
  },script)
  for(let n=0;n<120&&!await native("!!document.querySelector('#task')");n++)await page.waitForTimeout(100)
  if(!await native("!!document.querySelector('#task')"))console.log('preview state',await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>w.contentView.children.map(v=>[v.webContents?.getURL(),v.getVisible(),v.getBounds()]))),await page.locator('.appTools').innerText())
  assert.equal(await native("document.title+'|'+document.querySelector('h1').innerText"),'|待办清单')
  assert.equal(await native("typeof window.fugueDesktop"),'undefined')
  const surface=await app.evaluate(async({BrowserWindow})=>{
    const child=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.webContents?.getURL().includes('127.0.0.1')&&v.getVisible())
    return {visible:child.getVisible(),bounds:child.getBounds(),png:(await child.webContents.capturePage()).toPNG().toString('base64')}
  })
  assert.ok(surface.visible&&surface.bounds.width>300&&surface.bounds.height>150)
  if(process.env.FUGUE_JOURNEY_DIR)fs.writeFileSync(path.join(process.env.FUGUE_JOURNEY_DIR,'delivery-surface.png'),Buffer.from(surface.png,'base64'))
  await native("document.querySelector('#task').value='买牛奶'")
  await click('.appTools button:has-text("检查")')
  await page.locator('.appIssues:visible').waitFor()
  await page.locator('.checkHeading').filter({hasText:'未发现加载或布局异常'}).waitFor()
  await shot('inspection')
  await click('.appIssues [aria-label="关闭检查结果"]')
  await click('.appTools button:has-text("批注")')
  await page.locator('.elementPicker[aria-pressed=true]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.elementPicker[aria-pressed=false]').waitFor()
  assert(await page.locator('#auxAside').isVisible())
  await click('.elementPicker')
  await click('.elementPicker:has-text("取消选取")')
  await page.locator('.elementPicker[aria-pressed=false]').waitFor()
  await click('#expandReview')
  await page.locator('#dockOrigin').waitFor()
  assert.equal(await native("document.querySelector('#task').value"),'买牛奶')
  await click('.elementPicker')
  await page.waitForTimeout(150)
  await app.evaluate(({BrowserWindow})=>{
    const child=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.webContents&&v.getVisible())
    child.webContents.focus()
    child.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'})
    child.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'})
  })
  await page.locator('.elementPicker[aria-pressed=false]').waitFor()
  assert(await page.locator('#dockOrigin').isVisible())
  await app.evaluate(({BrowserWindow})=>{
    const child=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.webContents&&v.getVisible())
    child.webContents.focus()
    child.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'})
    child.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'})
  })
  await page.locator('#dockOrigin').waitFor({state:'hidden'})
  assert.equal(await page.locator('.followupInput').inputValue(),'')
  await click('.appTools button:has-text("移动")')
  assert.equal(await native("document.querySelector('#task').value"),'买牛奶')
  await click('.appTools button:has-text("批注")')
  await page.waitForTimeout(300)
  await native("document.querySelector('#add').click()")
  await page.locator('.annotationEditor').waitFor()
  await page.locator('.annotationEditor textarea').fill('检查添加按钮')
  assert.equal(await page.locator('.annotationEditor .annotationHead').count(),0)
  assert.doesNotMatch(await page.locator('.annotationEditor').innerText(),/父级|nth-child|#add/)
  await shot('annotation')
  await page.keyboard.press('Escape')
  await page.locator('.annotationEditor').waitFor({state:'hidden'})
  await page.locator('.annotationTray:has-text("待发 1")').waitFor()
  assert.equal(await page.locator('.followupInput').inputValue(),'')
  await page.waitForTimeout(180)
  assert.equal(await native("document.querySelector('p').textContent"),'')
  assert.doesNotMatch(await page.locator('.appTools').innerText(),/共享|更多/)
  await shot('preview')
  // Exercise the separate opt-in browser bridge only in this isolated mock profile.
  const {slot}= (await opened).postDataJSON()
  const bridge=shared=>page.evaluate(async data=>{
    const call=async(endpoint,body)=>{
      const res=await fetch('/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json',
        'X-Fugue-Token':document.querySelector('meta[name=token]').content},body:JSON.stringify(body)})
      const value=await res.json()
      if(!res.ok)throw Error(value.error)
      return value
    }
    const {shared,...scope}=data
    const {session}=await call('preview-info',scope)
    if(shared===undefined)return session.shared
    return (await call('preview-share',{...scope,session:session.id,shared})).shared
  },{slot,root,id:webId,shared})
  assert.equal(await bridge(),false)
  assert.equal(await bridge(true),true)
  await click('.elementPicker')
  await page.waitForTimeout(300)
  await native("document.querySelector('#task').click()")
  await page.locator('.annotationEditor textarea').fill('使用共享的应用页面测试交互。')
  await page.keyboard.press('Enter')
  const toastPosition=()=>page.locator('#toast').evaluate(n=>{
    const rect=n.getBoundingClientRect()
    return [Math.round(innerHeight-rect.bottom),Math.round(rect.left+rect.width/2-innerWidth/2)]
  })
  await page.locator('#toast:visible').waitFor()
  const before=await toastPosition()
  assert.deepEqual(before,[22,0])
  await page.waitForTimeout(180)
  const notice=await page.locator('#toast').boundingBox()
  const visibleBounds=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.webContents&&v.getVisible())?.getBounds())
  assert(visibleBounds&&(visibleBounds.x>=notice.x+notice.width||visibleBounds.y+visibleBounds.height<=notice.y))
  await shot('bottom-toast')
  await click('#close')
  await page.waitForTimeout(250)
  assert.deepEqual(await toastPosition(),before)
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children.some(v=>v.webContents&&v.getVisible())),false)
  await click('.inlinePreviewChip')
  await page.locator('.elementPicker').waitFor()
  await page.locator('.runOutput').getByText('已通过浏览器交互验证',{exact:false}).first().waitFor({timeout:15000})
  assert.equal(await native("document.querySelector('#task').value"),'整理书架')
  assert.equal(await native("document.querySelector('p').textContent"),'整理书架')
  await click('.annotationTray')
  await page.locator('.annotationPair').first().waitFor()
  assert.equal(await page.locator('.annotationPair').count(),2)
  await click('.annotationItem button:has-text("查看当前")')
  await page.waitForFunction(()=>document.querySelector('.annotationPair')?.querySelectorAll('canvas').length===2)
  assert.doesNotMatch(await page.locator('.annotationReview').innerText(),/父级|nth-child|#add|#task/)
  await shot('comparison')
  await page.keyboard.press('Escape')
  assert.equal(await bridge(false),false)
  // The normal annotation path must work without exposing any browser tools.
  await click('.elementPicker')
  await page.waitForTimeout(250)
  await native("document.querySelector('#add').click()")
  await page.locator('.annotationEditor textarea').fill('确认独立批注')
  await page.keyboard.press('Enter')
  await page.locator('.runOutput').getByText('已收到独立批注',{exact:false}).first().waitFor({timeout:15000})
  assert.equal(await bridge(),false)
  assert.equal(await native("document.querySelector('p').textContent"),'整理书架')
  assert.equal(await page.locator('.appTools button').filter({hasText:/^停止$/}).count(),0)
  await click('#summaryToggle')
  await page.locator('#summaryPanel.floating').waitFor()
  assert.equal(await native("document.querySelector('#task').value"),'整理书架')
  await page.locator('.summaryOutputs .outputLink').filter({hasText:'index.html'}).waitFor()
  await page.locator('.summarySources .sourceThumb').waitFor()
  await page.waitForTimeout(200)
  await shot('summary')
  await click('.summarySources .sourceThumb')
  await page.locator('dialog.summaryDialog img').waitFor()
  await page.keyboard.press('Escape')
  await click('.summarySources .summaryOption:has-text("元素定位")')
  await page.locator('dialog.summaryDialog pre:has-text("#add")').waitFor()
  await page.keyboard.press('Escape')
  await click('#newSideTab')
  await page.locator('.dockSearch input:visible').waitFor()
  await shot('new-tab')
  await click('[data-open-tab=git]')
  await page.locator('#sideGitPane .summaryChanges').waitFor()
  assert.equal(await page.locator('#sideGitPane .summarySources').count(),0)
  await page.keyboard.press('Control+t')
  await page.locator('.dockSearch input:visible').fill('index.html')
  await click('.dockResult:has-text("index.html")')
  await page.locator('.appTools').waitFor()
  await click('#close')
  await recent(run.id)
  await page.locator('.followupInput').fill('保留草稿')
  await click('.recoveryCard button:has-text("继续解决")')
  await page.locator('.runOutput').getByText('已收到继续请求',{exact:false}).first().waitFor()
  assert.doesNotMatch(await page.locator('.runOutput').innerText(),/上轮状态数据/)
  assert.equal(await page.locator('.habitSuggestBar').count(),0)
  assert.equal(await page.locator('.followupInput').inputValue(),'保留草稿')
  if(csc){
    const linked=process.argv.includes('--linked')
    const entry=page.locator(linked?'.runOutput .fileLink[data-target="out/Example.exe"]':'.artifactRow .artifactName').first()
    await entry.waitFor()
    assert.equal(await page.locator('.artifactRow').count(),linked?0:1)
    const binary=fs.readFileSync(path.join(root,'out','Example.exe'))
    assert.equal(binary.toString('ascii',0,2),'MZ')
    assert.equal(await page.locator('.inlinePreviewChip').count(),0)
    const artifact=linked?entry:page.locator('.artifactRow').first()
    assert.equal(await artifact.locator('button').count(),linked?0:1)
    assert.equal(await artifact.locator('small').count(),0)
    assert.match(await entry.getAttribute('title'),/打开所在位置.*Example\.exe.*[KM]B/)
    assert.equal(await artifact.evaluate(n=>n.scrollWidth<=n.clientWidth+1),true)
    await cleanTask()
    await capture(artifact,'exe-card')
    await shot('delivered')
    // Only the locally compiled fixture may be executed in this isolated project.
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async(_window,options)=>{
      globalThis.testDialog=options
      return {response:0}
    }})
    const destination=path.join(temp,'sample-copy.exe')
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({filePath})},destination)
    await entry.click({button:'right'})
    await page.locator('.artifactMenu button').filter({hasText:'另存为'}).click()
    for(let i=0;i<80&&!fs.existsSync(destination);i++)await page.waitForTimeout(50)
    assert.deepEqual(fs.readFileSync(destination),binary)
    await entry.click({button:'right'})
    await click('.launchArtifact')
    for(let i=0;i<50&&!await app.evaluate(()=>!!globalThis.testDialog);i++)await page.waitForTimeout(60)
    const dialog=await app.evaluate(()=>globalThis.testDialog)
    assert.match(dialog?.message,/Example\.exe/)
    assert.equal(dialog.buttons[dialog.defaultId],'取消')
    const file=path.join(root,'out','Example.exe'),marker=path.join(root,'out','sample-launch.txt')
    assert.ok(!fs.existsSync(marker))
    const sha=createHash('sha256').update(binary).digest('hex')
    const launch=()=>page.evaluate(([dir,digest])=>window.fugueDesktop.runOutput(dir,'Example.exe',digest),[root,sha])
    await app.evaluate(({dialog})=>{dialog.showMessageBox=()=>new Promise(resolve=>{globalThis.allowSample=()=>resolve({response:1})})})
    const pending=assert.rejects(launch(),/产物已变化/)
    for(let i=0;i<60&&!await app.evaluate(()=>!!globalThis.allowSample);i++)await page.waitForTimeout(50)
    fs.appendFileSync(file,'changed')
    await app.evaluate(()=>globalThis.allowSample())
    await pending
    assert.ok(!fs.existsSync(marker))
    fs.writeFileSync(file,binary)
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1})})
    for(const expected of ['ok','okok']){
      assert.equal(await launch(),true)
      for(let i=0;i<120&&(!fs.existsSync(marker)||fs.statSync(marker).size<expected.length);i++)await page.waitForTimeout(100)
      assert.equal(fs.readFileSync(marker,'utf8'),expected)
    }
    console.log('Verified EXE cancellation, hash recheck, launch and relaunch')
  }
  fs.writeFileSync(path.join(root,'server.js'),[
    "const http=require('node:http')",
    "http.createServer((q,s)=>{s.setHeader('Content-Type','text/html; charset=utf-8');",
    "if(q.url==='/api/tasks')return s.end('已连接本地接口');",
    "s.end('<h1></h1><script>fetch(\"/api/tasks\").then(r=>r.text()).then(t=>document.querySelector(\"h1\").textContent=t)</script>')",
    "}).listen(+process.env.PORT,'127.0.0.1')"
  ].join('\n'))
  await click('#consoleTab')
  if(!await page.locator('#auxAside').isVisible())await click('#toolsToggle')
  await click('#newSideTab')
  await click('[data-open-tab=preview]')
  await click('#sidePagesPane .dockResult:has-text("启动项目服务")')
  await page.locator('.appLaunch code').filter({hasText:'node server.js'}).first().waitFor()
  await click('.appLaunch button:has-text("启动并打开")')
  await page.locator('.appTools').waitFor()
  await expectHeading('已连接本地接口')
  assert.equal(await page.locator('.appTools button:has-text("共享给 Agent")').count(),0)
  const url=await page.locator('#sidePreviewPane .browserAddrInput').inputValue()
  async function findTab(query){
    await click('#newSideTab')
    await page.locator('.dockSearch input:visible').fill(query)
    await click('.dockResult:visible')
  }
  async function expectHeading(value){
    const heading="document.querySelector('h1')?.innerText"
    for(let i=0;i<120;i++){
      if(await native(heading)===value)return
      await page.waitForTimeout(100)
    }
    console.error(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>w.contentView.children.filter(v=>v.webContents).map(v=>[v.getVisible(),v.webContents.getURL(),v.getBounds()]))))
    assert.equal(await native(heading),value)
  }
  await findTab(url)
  await page.locator('#sideWebPane .dockSurface').waitFor()
  await expectHeading('已连接本地接口')
  assert.equal(await native('typeof window.fugueDesktop'),'undefined')
  await click('#sideWebPane [aria-label="网页来源"]')
  await click('#sideWebPane button:has-text("固定网址到项目")')
  await click('#summaryToggle')
  await page.locator('#summaryPanel .fixedSource').waitFor()
  assert.equal(await page.locator('#inbox .fileStrip button').count(),0)
  await click('#summaryPanel .fixedSource [aria-label="加入下一条消息"]')
  await page.locator('#inbox .fileStrip button').first().waitFor()
  await click('#summaryPanel [aria-label^="移除来源"]')
  await click('#summaryToggle')
  await click('#sideTabBar .current .uiIconButton')
  await page.locator('.appTools').waitFor()
  await expectHeading('已连接本地接口')
  assert.equal(await page.locator('.appTools [aria-label="更多页面操作"]').count(),0)
  const stopped=page.waitForResponse(r=>r.url().endsWith('/preview-stop'))
  await click('#sideTabBar .current .uiIconButton')
  assert((await stopped).ok())
  await page.waitForTimeout(350)
  await assert.rejects(fetch(url,{signal:AbortSignal.timeout(1000)}))
  console.log('Verified web tab, project service and API lifecycle')
  fs.writeFileSync(path.join(root,'first.html'),'<h1>First</h1>')
  fs.writeFileSync(path.join(root,'second.html'),'<h1>Second</h1>')
  await findTab('first.html')
  await expectHeading('First')
  assert.equal(await page.locator('.appTools .previewActions, .appTools [aria-label="更多页面操作"]').count(),0)
  assert.doesNotMatch(await page.locator('.appTools').innerText(),/记住此页面|保留数据/)
  await native("localStorage.setItem('note','ok')")
  await findTab('second.html')
  await expectHeading('Second')
  assert.equal(await native("localStorage.getItem('note')"),null)
  await click('.sideTab:has-text("first.html")')
  await expectHeading('First')
  assert.equal(await native("localStorage.getItem('note')"),'ok')
  await click('#sideTabBar .current .uiIconButton')
  await expectHeading('Second')
  await page.waitForTimeout(300)
  await findTab('first.html')
  await expectHeading('First')
  assert.equal(await native("localStorage.getItem('note')"),null)
  console.log('Verified independent temporary previews and fresh storage on reopen')
  const address=page.locator('#sidePreviewPane .browserAddrInput')
  const other=await address.inputValue()
  await findTab('second.html')
  await expectHeading('Second')
  await address.fill(other)
  await address.press('Enter')
  await page.locator('#sideWebPane .dockSurface').waitFor()
  await expectHeading('First')
  await click('#sideTabBar .current .uiIconButton')
  await expectHeading('Second')
  await click('#close')
  await click('#summaryToggle')
  assert.equal(await page.locator('.summaryOutputs .summaryHead button').count(),0)
  await page.locator('.summaryOutputs .outputLink').filter({hasText:'first.html'}).waitFor()
  await page.reload()
  await page.locator('#summaryToggle:enabled').waitFor()
  await click('#summaryToggle')
  await page.locator('.summaryOutputs .outputLink').filter({hasText:'first.html'}).waitFor()
  await page.locator('#summaryPanel .fixedSource').waitFor()
  await click('#summaryPanel .fixedSource [aria-label^="取消固定"]')
  await page.locator('#summaryPanel .fixedSource').waitFor({state:'detached'})
  await click('#toolsToggle')
  await page.locator('#sideNewPane').waitFor()
  await click('#sideNewPane [data-open-tab=preview]')
  await page.locator('#sidePagesPane .recentHead').waitFor()
  console.log('Verified cross-origin navigation, explicit source sharing and persisted workbench state')
  assert.deepEqual(errors,[])
  console.log('Electron delivery and browser checks passed')
}catch(e){
  console.error(e.stack)
  if(page){
    console.error(errors,await page.locator('body').innerText().then(s=>s.slice(-1000)))
    await shot('failure').catch(err=>console.error(err.message))
  }
  throw e
}finally{
  if(app)await app.close()
  if(path.dirname(temp)===fs.realpathSync(os.tmpdir())&&path.basename(temp).startsWith('fugue-test-preview-'))
    await fs.promises.rm(temp,{recursive:true,force:true,maxRetries:15,retryDelay:100}).catch(e=>console.warn(e.message))
}
