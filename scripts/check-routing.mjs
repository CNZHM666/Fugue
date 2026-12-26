import { _electron } from 'playwright-core'
import fs from 'node:fs'
import {agentNames} from '../lib/agents.mjs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'

const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-test-routing-')))
const root=path.join(tmp,'Sample'),home=path.join(tmp,'home'),profileDir=path.join(tmp,'second')
for(const dir of [root,home,profileDir])fs.mkdirSync(dir)
const agent=path.join(tmp,'agent.cjs')
const save=(name,value)=>fs.writeFileSync(path.join(home,name+'.json'),JSON.stringify(value))
const load=name=>JSON.parse(fs.readFileSync(path.join(home,name+'.json'),'utf8'))
const cmd={command:process.execPath,args:[agent],protocol:'codex',transport:'exec',models:['mini','standard']}
const absent=Object.fromEntries(agentNames().map(name=>[name,path.join(tmp,'missing',name+'.exe')]))
save('agents',{...absent,codex:cmd,'codex-second':{...cmd,profileDir,label:'Codex · 工作账号'}})
save('scheduling',{[root]:{planner:'@codex:mini~high',executor:'@codex:standard',pool:['codex','codex-second'],autoExecute:true}})
fs.writeFileSync(path.join(root,'PLAN.md'),'# 示例\n')
fs.writeFileSync(agent,[
  "const fs=require('node:fs')",
  "if(process.argv.includes('login')){console.log('Logged in');process.exit(0)}",
  "if(process.argv.includes('app-server')){",
  "const lines=require('node:readline').createInterface({input:process.stdin})",
  "lines.on('line',line=>{const {method,id}=JSON.parse(line);if(id==null)return",
  "const result=({'account/read':{account:{type:'chatgpt'}},'account/rateLimits/read':{rateLimits:{primary:{usedPercent:17,resetsAt:Math.floor(Date.now()/1000)+3600}}},'model/list':{data:['mini','standard'].map(model=>({model,displayName:model,supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]}))}})[method]||{}",
  "console.log(JSON.stringify({id,result}))})}else{",
  "let text='';process.stdin.on('data',b=>text+=b);process.stdin.on('end',async()=>{",
  "if(text.includes('当前项目的主 Agent')){",
  "const question=text.split('用户本轮问题：').at(-1).trim()",
  "const value=question.includes('待办的html')?{action:'execute_plan',single:true,executor:'self',request:question,reply:'建议用简洁的任务列表和柔和的蓝色强调色，手机上采用单栏布局。',work:'实现待办任务列表和移动布局',items:['蓝色强调色','窄屏单栏布局'],checks:['核对任务列表']}:{action:'reply',reply:'先讨论页面布局'}",
  "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(value)}}));console.log(JSON.stringify({type:'turn.completed'}));return}",
  "if(!text.includes('待办'))return",
  "fs.appendFileSync("+JSON.stringify(path.join(tmp,'calls'))+",JSON.stringify({profile:process.env.CODEX_HOME,args:process.argv.slice(2)})+'\\n')",
  "fs.writeFileSync('index.html','<meta charset=utf-8><h1>待办</h1><form><input></form><script>document.querySelector(`h1`).textContent=localStorage.result||location.protocol;document.onkeydown=e=>document.body.dataset.trusted=Number(e.isTrusted);document.onsubmit=e=>{e.preventDefault();document.querySelector(`h1`).textContent=localStorage.result=location.protocol+document.body.dataset.trusted+document.querySelector(`input`).value}</script>')",
  "if(!text.includes('fugue_test_page')||text.includes('HANDOFF'))throw Error('expected autonomous execution')",
  "const url=JSON.parse(process.argv.find(arg=>arg.startsWith('mcp_servers.fugue.url=')).split('=')[1])",
  "const res=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+process.env.FUGUE_MCP_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'fugue_test_page',arguments:{mode:'file',steps:[{action:'type',selector:'input',text:'typed'},{action:'press',selector:'input',text:'Enter'},{action:'reload'},{action:'read'}]}}})})",
  "const {result}=await res.json();const audit=JSON.parse(result.content[0].text);if(result.isError||!audit.ok||audit.mode!=='file'||audit.results.some(r=>r.observed.text!=='file:1typed')||audit.results[1].observed.snapshots.sameAsWidth!==1280)throw Error(result.content[0].text)",
  "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已经完成页面 [index.html](index.html)。\\n\\n![桌面端截图，1280 像素宽]('+audit.results[0].image+')\\n\\n[查看手机端截图（390 像素宽）]('+audit.results[1].image+')'}}))",
  "console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:500,output_tokens:80,total_tokens:580}}))})}"
].join('\n'))
const errors=[]
let app,page
const shot=async name=>{if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'delivery-'+name+'.png')})}
try{
  app=await _electron.launch({
    executablePath:process.env.FUGUE_CHECK_EXE||path.resolve('node_modules','electron','dist','electron.exe'),
    args:[...(process.env.FUGUE_CHECK_EXE?[]:[process.cwd()]),'--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--user-data-dir='+path.join(tmp,'profile')],
    env:{...process.env,FUGUE_HOME:home,FUGUE_PROJECT:root,FUGUE_DESKTOP_TEST:'1',CODEX_HOME:path.join(tmp,'default')}
  })
  page=await app.firstWindow()
  page.on('pageerror',e=>errors.push(e.stack))
  page.on('response',async r=>{if(!r.ok()&&r.status()>=400)console.error(new URL(r.url()).pathname,await r.text().catch(()=>''))})
  page.setDefaultTimeout(8000)
  const click=selector=>page.locator(selector).first().click()
  await page.locator('#quick').waitFor()
  const crop=async (locator,key)=>{
    if(process.env.FUGUE_JOURNEY_DIR)await locator.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'delivery-'+key+'.png')})
  }
  const checkComposer=async (key,selector)=>{
    const box=page.locator(selector)
    await box.locator('.composerModel:visible .agentMark img').waitFor()
    await box.locator('.quotaSvg').waitFor()
    const layout=await box.evaluate(node=>{
      const rect=node.getBoundingClientRect()
      const model=node.querySelector('.composerModel:not([hidden])')
      const metrics=item=>{
        const b=item.getBoundingClientRect()
        return [b.x+b.width/2-rect.x,rect.bottom-(b.y+b.height/2),b.width,b.height].map(Math.round)
      }
      const add=node.querySelector('.composerAdd'),quota=node.querySelector('.quotaRingBtn')
      const items=[add,quota,model,add.querySelector('svg'),quota.querySelector('svg'),model.querySelector('.agentMark img'),model.querySelector('.composerModelLabel'),model.querySelector('.ui-down')]
      return {positions:items.map(metrics),name:model.innerText,icon:items[5].getAttribute('src'),title:model.title}
    })
    const {positions}=layout
    assert(positions.every(p=>p[1]===positions[0][1]),'同一栏内的图标、模型名和箭头垂直居中')
    assert.deepEqual(positions.slice(0,2).map(p=>p.slice(2)),[[30,30],[30,30]])
    assert.deepEqual(positions.slice(3,6).map(p=>p.slice(2)),[[18,18],[18,18],[18,18]])
    assert.equal(positions[4][0]-positions[3][0],positions[5][0]-positions[4][0])
    assert.equal(await box.evaluate(b=>b.scrollWidth<=b.clientWidth+1),true)
    console.log('Composer',key,layout.name,JSON.stringify(positions))
    await crop(box,'composer-'+key)
    return layout
  }
  const switchAccount=async (selector,id)=>{
    const box=page.locator(selector)
    await box.locator('.quotaRingBtn').click()
    await page.locator('#quotaRingPopover:popover-open .qrSwitch[data-account="'+id+'"]').click()
    const button=box.locator('.composerModel:visible')
    assert.equal(await button.innerText(),'Mini')
    const title=await button.getAttribute('title')
    assert.equal(title.includes('工作账号'),id==='codex-second')
    assert.match(title,/思考强度 高/)
  }
  const greeting=page.locator('.discussionEmpty')
  await greeting.waitFor()
  assert.match(await greeting.innerText(),/今天想做点什么/)
  await crop(greeting,'project-empty')
  const mainComposer=await checkComposer('main','#inbox')
  const glyphs=await page.evaluate(async ()=>{
    const node=document.createElement('div')
    const {renderGreeting}=await import('/ui.js')
    return [6,10,11.5,14,22,12].map(hour=>{
      renderGreeting(node,false,new Date(2026,0,1,0,hour*60))
      return node.querySelector('svg')?.getAttribute('class')||''
    })
  })
  assert.deepEqual(glyphs,['uiIcon ui-sunrise','','uiIcon ui-sun','','uiIcon ui-moon','uiIcon ui-sun'])
  // Resolve the first model request while the user is choosing an account.
  const models=Promise.withResolvers()
  await page.route('**/planner-models',async route=>{
    await models.promise
    await route.continue()
  },{times:1})
  await click('#chooseModel')
  assert.deepEqual(await page.locator('#dispatchOptions [data-launch]').allInnerTexts(),['指定分工'])
  await click('#dispatchOptions .modelAccount')
  assert.equal(await page.locator('.accountChoices:popover-open [aria-selected=true]').count(),1)
  assert(await page.locator('#dispatchOptions .modelAccount').evaluate(button=>{
    const label=button.querySelector('.accountName')
    const full=label.textContent
    label.textContent='a-long-account-name-for-testing-truncation@example.com'
    const fits=label.scrollWidth>label.clientWidth&&button.scrollWidth<=button.clientWidth+1
    label.textContent=full
    return fits
  }))
  const picker=await page.locator('.accountChoices:popover-open').elementHandle()
  models.resolve()
  await page.locator('#dispatchOptions .modelPickBtn').first().waitFor()
  assert(await picker.evaluate(n=>n.matches(':popover-open')&&n.contains(document.activeElement)))
  await page.locator('#dispatchOptions').evaluate(p=>p.updateModels('codex'))
  assert(await picker.evaluate(n=>n.matches(':popover-open')&&n.contains(document.activeElement)))
  await shot('accounts')
  const readings=await page.locator('#dispatchOptions .modelAccount').evaluate(async button=>{
    const {updateClientQuotaSnapshots}=await import('/quota-ui.js')
    const agent=button.dataset.account
    const read=()=>[button,document.querySelector('.accountChoices:popover-open [aria-selected=true]')].map(n=>n.querySelector('.accountRemaining').textContent)
    const windows=[{window:'5h',at:Date.now(),remaining:26}]
    updateClientQuotaSnapshots([{agent,login:'ready',windows}])
    const ready=read()
    updateClientQuotaSnapshots([{agent,login:'signed-out',windows}])
    const signedOut=read()
    updateClientQuotaSnapshots([{agent,login:'ready',windows}])
    return {ready,signedOut}
  })
  assert.deepEqual(readings,{ready:['26%','26%'],signedOut:['','']})
  await click('.accountChoices:popover-open [role=option]:has-text("工作账号")')
  await page.locator('#dispatchOptions .modelPickBtn[aria-pressed=true]').waitFor()
  const selectedRow=page.locator('#dispatchOptions .modelRow:has(.modelPickBtn[aria-pressed=true])')
  await selectedRow.hover()
  assert(await selectedRow.evaluate(row=>{
    const [star,exclude,check]=['.modelFavBtn svg','.modelExclude svg','.modelSelection svg'].map(selector=>{
      const rect=row.querySelector(selector).getBoundingClientRect()
      return rect.left+rect.width/2
    })
    return star<exclude&&exclude<check&&Math.abs(2*exclude-star-check)<1
  }))
  async function checkPickerSize(popup){
    const metrics=await popup.evaluate(p=>{
      const list=p.querySelector('.modelList')||p.querySelector('.plannerModels')
      const row=list.querySelector('.modelRow')
      const short=p.offsetHeight
      const extra=Array.from({length:16},()=>row.cloneNode(true))
      list.append(...extra)
      const tall=p.offsetHeight, scrollable=list.scrollHeight>list.clientHeight
      const fits=p.scrollWidth<=p.clientWidth+1&&p.getBoundingClientRect().bottom<=innerHeight
      extra.forEach(n=>n.remove())
      return {short,tall,scrollable,fits,width:p.offsetWidth}
    })
    assert(metrics.tall>metrics.short&&metrics.scrollable&&metrics.fits,JSON.stringify(metrics))
    return metrics.width
  }
  const pickerWidth=await checkPickerSize(page.locator('#dispatchOptions'))
  await crop(page.locator('#dispatchOptions'),'compact-plan')
  await shot('picker')
  assert.equal(load('scheduling')[root].planner,'@codex-second:mini~high')
  await click('#dispatchOptions .modelExclude[aria-label*="standard"]')
  await page.locator('.excludedModels').waitFor()
  assert.deepEqual(load('dispatch-preferences').excludedModels,['codex:standard'])
  await page.keyboard.press('Escape')
  await click('#projectOptions')
  await click('#projectMenu button:first-child')
  await click('#prefs-project [data-section=models]>summary')
  await click('.projectPool summary')
  await page.locator('.projectPoolMember').first().waitFor()
  assert.equal(await page.locator('.projectPoolMember input').first().evaluate(n=>getComputedStyle(n).appearance),'none')
  assert.equal(await page.locator('#accountInheritance').evaluate(n=>getComputedStyle(n).appearance),'base-select')
  await shot('pool')
  await click('#consoleTab')
  await click('#settingsToggle')
  await click('[data-tab=routing]')
  const relayScope=page.locator('#settingsRelayScope')
  assert.equal(await relayScope.inputValue(),'exact')
  async function setAndCheck(id,value,endpoint,check){
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/'+endpoint&&r.request().method()==='POST')
    await page.locator('#'+id).evaluate((el,value)=>{
      el.value=value
      el.dispatchEvent(new Event('change',{bubbles:true}))
    },value)
    assert.ok((await response).ok())
    await page.waitForFunction(id=>!document.getElementById(id).disabled,id)
    check()
  }
  for(const scope of ['effort','exact'])await setAndCheck('settingsRelayScope',scope,'planning-policy',()=>{
    assert.equal(load('relay-settings').relayScope,scope)
    assert.equal(load('scheduling')[root].relayScope,undefined)
  })
  await click('#settingsStrategy')
  await page.waitForTimeout(160)
  await shot('dropdown')
  await page.keyboard.press('Escape')
  if(!await page.locator('#preferences').isVisible())await click('#settingsToggle')
  assert.equal(await page.locator('.agentPolicy[data-provider=codex]').count(),1)
  await shot('model-agents')
  await click('.agentPolicy[data-provider=codex]')
  assert.equal(await page.locator('.policyItem').count(),2)
  await page.selectOption('#modelFilter','excluded')
  assert.equal(await page.locator('.policyItem').count(),1)
  await click('.policyInclude [aria-checked=false]')
  await page.locator('.policiesEmpty').waitFor()
  await page.selectOption('#modelFilter','all')
  await click('.policyName:has-text("Mini")')
  await click('.policyDomain:has-text("规划") button:has-text("优先")')
  await page.locator('.policyDomain:has-text("规划") button[aria-pressed=true]:has-text("优先")').waitFor()
  await shot('preferences')
  await click('.policyName:has-text("Standard")')
  await click('.policyInclude [aria-checked=true]')
  await page.locator('.policyInclude [aria-checked=false]').waitFor()
  assert.deepEqual(load('dispatch-preferences').excludedModels,['codex:standard'])
  assert.deepEqual(load('dispatch-preferences').modelStrengths['codex:mini'].prefer,['plan'])
  await click('.modelBack')
  await click('#settingsBack')
  for(const question of ['帮我完成一个页面需要注意什么？','想聊一下首页','先讨论，不要动代码']){
    await page.fill('#quick',question)
    assert.equal(await page.locator('#inbox .send').getAttribute('aria-label'),'发送消息')
  }
  await page.fill('#quick','帮我完成一个待办的html要求界面美观符合主流设计')
  await click('#inbox .send')
  await page.locator('.runOutput').getByText('已经完成页面',{exact:false}).first().waitFor({timeout:30000})
  await page.locator('.inlinePreviewChip').waitFor({timeout:25000})
  const calls=fs.readFileSync(path.join(tmp,'calls'),'utf8').trim().split('\n').map(x=>JSON.parse(x))
  assert.equal(calls.length,1)
  assert.equal(calls[0].profile,profileDir)
  assert(calls[0].args.includes('mini'))
  const dir=path.join(root,'.agent-runs','runs')
  const run=JSON.parse(fs.readFileSync(path.join(dir,fs.readdirSync(dir)[0],'run.json'),'utf8'))
  console.log('Selected profile, model, call count, layout',run.steps[0].agent,run.steps[0].model,calls.length,run.layoutAudit)
  assert.equal(run.status,'review_ready')
  assert.equal(run.steps[0].effort,'high')
  const taskComposer=await checkComposer('task','#panel .drawerFollowup')
  await switchAccount('#panel .drawerFollowup','codex')
  await switchAccount('#panel .drawerFollowup','codex-second')
  assert.deepEqual(run.steps[0].routing.pool,['codex-second'])
  assert.equal(run.layoutAudit.browser,'内置浏览器')
  const answer=page.locator('.runOutput .prose').filter({hasText:'已经完成页面'}).last()
  const links=answer.locator('button[data-image-ref]')
  await links.last().waitFor({timeout:8000})
  assert.equal(await answer.locator('img:not(.readerIcon)').count(),0)
  assert.equal(await links.count(),2)
  assert.deepEqual(await links.allTextContents(),['桌面端截图','手机端截图'])
  assert(await links.evaluateAll(nodes=>nodes.every(n=>n.offsetTop===nodes[0].offsetTop&&n.querySelector('img.readerIcon')?.naturalWidth>0)))
  const offset=await answer.getByRole('button',{name:'index.html'}).evaluate(button=>{
    const marker=()=>Object.assign(document.createElement('i'),{style:'display:inline-block;vertical-align:baseline;width:0;height:0;margin:0;padding:0;border:0'})
    const a=marker(),b=marker();button.before(a);button.querySelector('.fileLinkText').prepend(b)
    const delta=b.getBoundingClientRect().top-a.getBoundingClientRect().top
    a.remove();b.remove();return delta
})
  assert(Math.abs(offset)<0.5)
  await answer.getByRole('button',{name:'手机端截图'}).click()
  await page.waitForFunction(()=>document.querySelector('.mediaZoom img')?.alt==='查看手机端截图（390 像素宽）'&&document.querySelector('.mediaZoom img').naturalWidth>0&&document.querySelector('.mediaZoom img').naturalHeight>document.querySelector('.mediaZoom img').naturalWidth)
  assert(await page.locator('.mediaZoom').evaluate(d=>d.clientWidth<innerWidth*.7&&d.clientHeight<innerHeight*.85))
  await page.keyboard.press('ArrowLeft')
  await page.waitForFunction(()=>document.querySelector('.mediaZoom img')?.naturalWidth>document.querySelector('.mediaZoom img')?.naturalHeight)
  await page.keyboard.press('Escape')
  await links.first().click()
  await page.locator('.mediaZoom img:visible').waitFor()
  await page.keyboard.press('Escape')
  await shot('chat-media')
  assert.deepEqual(run.layoutAudit.results.map(r=>r.width),[1280,390])
  for(const row of run.layoutAudit.results)assert(fs.statSync(path.join(root,'.agent-runs','previews',row.screenshotFile)).size>100)
  await page.locator('.inlinePreviewChip').filter({hasText:'打开应用'}).first().waitFor()
  assert.ok(await page.locator('#auxAside').isHidden())
  await click('.inlinePreviewChip')
  await page.locator('#auxAside:not([hidden])').waitFor()
  await click('#close')
  await click('#summaryToggle')
  await page.locator('#summaryPanel:not(.floating) .outputLink').waitFor()
  assert.equal(await page.locator('#summaryScope').inputValue(),'task')
  assert.equal(await page.locator('.summaryOutputs .summaryHead button').count(),0)
  assert.equal(await page.locator('.summarySources .summaryHead button[aria-label="添加来源"]').count(),1)
  await crop(page.locator('#sideSummaryPane'),'summary-outputs')
  await shot('task-sidebar')
  const row=page.locator('.sideProject:has(.projectRow[aria-current])')
  const reminder=row.locator('.projectPending')
  await reminder.waitFor()
  assert.equal(await reminder.innerText(),'1')
  const projectName=row.locator('.projectLabel')
  assert.equal(await page.locator('#sideNew').innerText(),'总览')
  assert.equal(await page.locator('#sideNew .ui-hub').count(),1)
  const projectButton=row.locator('.projectRow')
  const beforeFold=await projectButton.getAttribute('aria-expanded')
  await projectButton.locator(':scope > svg').first().click()
  assert.notEqual(await projectButton.getAttribute('aria-expanded'),beforeFold)
  await projectButton.locator(':scope > svg').first().click()
  assert.equal(await projectButton.getAttribute('aria-expanded'),beforeFold)
  await page.mouse.move(350,230)
  await page.waitForTimeout(200)
  const titleBounds=await projectName.boundingBox()
  const badge=await reminder.boundingBox()
  const more=await row.locator('.projectMore').boundingBox()
  assert(Math.abs(badge.x+badge.width/2-more.x-more.width/2)<2)
  const group=page.locator('#sidebar .sideGroup').first()
  await crop(group,'reminder')
  const theme=await page.locator('html').getAttribute('data-theme')
  await page.evaluate(()=>document.documentElement.dataset.theme='dark')
  await crop(group,'reminder-dark')
  await page.evaluate(t=>{if(t==null)delete document.documentElement.dataset.theme;else document.documentElement.dataset.theme=t},theme)
  await projectName.hover()
  assert.deepEqual(await projectName.boundingBox(),titleBounds)
  assert.equal(await row.locator('.projectSignals').evaluate(s=>getComputedStyle(s).opacity),'0')
  await crop(group,'reminder-hover')
  await page.mouse.move(350,230)
  await page.selectOption('#summaryScope','project')
  await page.locator('.summaryOutputs .sideEmptyNote').waitFor()
  await page.selectOption('#summaryScope','task')
  await page.locator('.summaryOutputs .outputLink').first().waitFor()
  await click('#toolsToggle')
  await page.locator('#summaryPanel.floating').waitFor()
  await page.keyboard.press('Escape')
  assert(await page.locator('#auxAside').isVisible())
  await click('#newSideTab')
  const launchers=page.locator('#sideNewPane .dockActions')
  await launchers.waitFor()
  const launchStyle=await launchers.locator('button').first().evaluate(node=>({
    text:getComputedStyle(node).color,weight:getComputedStyle(node).fontWeight,
    icon:getComputedStyle(node.querySelector('svg')).color
  }))
  assert.notEqual(launchStyle.icon,launchStyle.text)
  assert.equal(launchStyle.weight,'400')
  await crop(launchers,'launcher')
  const compact=await page.locator('#auxAside').boundingBox()
  await click('#expandReview')
  await page.locator('#dockOrigin').waitFor()
  assert.equal(await page.locator('#dockOrigin span').count(),2)
  assert.equal(await page.locator('#expandReview').innerText(),'退出全屏视图')
  assert.equal((await page.locator('#auxAside').boundingBox()).x,0)
  await page.mouse.move(0,0)
  await shot('fullscreen')
  await page.locator('.dockTab.current').click({button:'right'})
  await page.keyboard.press('Escape')
  assert(await page.locator('#dockOrigin').isVisible())
  await click('#sideNewPane [data-open-tab=review]')
  const review=page.locator('#sideReviewPane')
  await review.waitFor()
  assert(await review.evaluate(n=>n.offsetWidth>innerWidth*.96))
  assert(await page.locator('#dockOrigin').isVisible())
  await shot('full-review')
  await click('#newSideTab')
  await launchers.waitFor()
  await click('#expandReview')
  assert.deepEqual(await page.locator('#auxAside').boundingBox(),compact)
  await page.evaluate(()=>document.documentElement.dataset.theme='dark')
  await crop(launchers,'launcher-dark')
  await page.evaluate(t=>{if(t==null)delete document.documentElement.dataset.theme;else document.documentElement.dataset.theme=t},theme)
  await click('[data-open-tab=preferences]')
  const quick=page.locator('#sidePreferencesPane .plainNoteArea:visible')
  assert.equal(await page.locator('#sidePreferencesPane .quickExpand, #sidePreferencesPane .prefsProjectBanner:visible').count(),0)
  assert.equal(await page.locator('#sidePreferencesPane #projectPlanner').count(),1)
  for(const mode of ['locked','follow'])await setAndCheck('accountInheritance',mode,'planner-choice',()=>{
    assert.equal(load('scheduling')[root].lockAccount,mode==='locked')
    assert.equal(load('scheduling')[root].planner,'@codex-second:mini~high')
  })
  assert.equal(await page.locator('#sidePreferencesPane #agentPermission').count(),1)
  await quick.fill('以简体中文回答')
  await crop(page.locator('#sidePreferencesPane .prefsFold').first(),'project-instructions')
  await shot('quick-note')
  await click('#sidePreferencesPane .plainNoteSave:visible')
  await page.locator('#toast:visible').filter({hasText:'已保存'}).waitFor()
  await click('#settingsToggle')
  await click('[data-tab=general]')
  await click('#prefs-general .prefsFold summary')
  assert.equal(await page.locator('#prefs-general textarea').inputValue(),'')
  assert.match(fs.readFileSync(path.join(root,'FUGUE.md'),'utf8'),/以简体中文回答/)
  await shot('general')
  await click('#settingsBack')
  assert.equal(await quick.inputValue(),'以简体中文回答')
  await click('#newSideTab')
  await page.locator('#auxAside .flowHandle').focus()
  for(let i=0;i<8;i++)await page.keyboard.press('ArrowRight')
  assert(await page.locator('#sideNewPane .dockActions').evaluate(n=>getComputedStyle(n).gridTemplateColumns.split(' ').length===2))
  await shot('narrow')
  await click('#close')
  await click('#consoleTab')
  await click('#chooseModel')
  await click('#dispatchOptions [data-launch=direct]')
  const manual=page.locator('#followupModelMenu:popover-open')
  await manual.locator('.modelPickBtn').first().waitFor()
  assert.equal(await checkPickerSize(manual),pickerWidth)
  await crop(manual,'compact-manual')
  await manual.locator('.modelAccount').click()
  const accounts=await manual.locator('.accountChoices:popover-open').elementHandle()
  await manual.evaluate(p=>p.updateModels(p.querySelector('.modelAccount').dataset.account))
  assert(await accounts.evaluate(n=>n.matches(':popover-open')&&n.contains(document.activeElement)))
  assert.equal(await manual.locator('.plannerAgentHead').count(),1)
  await page.keyboard.press('Escape')
  await click('#sideNew')
  const overviewComposer=await checkComposer('overview','#inbox')
  await switchAccount('#inbox','codex')
  await page.setViewportSize({width:620,height:670})
  const narrow=await checkComposer('overview-narrow','#inbox')
  assert.deepEqual(narrow.positions.slice(3,6),mainComposer.positions.slice(3,6))
  for(const layout of [mainComposer,taskComposer,overviewComposer]){
    assert.equal(layout.name,'Mini')
    assert.match(layout.icon,/codex\.svg$/)
    assert.match(layout.title,/思考强度 高/)
    assert.deepEqual(layout.positions,mainComposer.positions)
  }
  assert.deepEqual(errors,[])
  console.log('Electron routing checks passed')
}catch(e){
  console.error(errors)
  if(page){console.error((await page.locator('body').innerText()).slice(-700));await shot('routing-failure')}
  throw e
}finally{
  if(app)await app.close()
  if(path.dirname(tmp)===fs.realpathSync(os.tmpdir())&&path.basename(tmp).startsWith('fugue-test-routing-'))
    await fs.promises.rm(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100}).catch(e=>console.warn(e.message))
}
