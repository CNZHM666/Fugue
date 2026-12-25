import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {_electron} from 'playwright-core'

const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-overview-')))
const [root,next,home,history]=['学习通','项目二','settings','历史项目'].map(name=>path.join(tmp,name))
for(const dir of [root,next,home,history])fs.mkdirSync(dir)
fs.writeFileSync(path.join(history,'PLAN.md'),[
  '# 任务',
  '- 统一工作区提示样式 <!-- kind:task status:merged -->',
  '- 调整主窗口的初始宽度 <!-- kind:task status:completed -->',
  '- 帮我完成打包 <!-- kind:task status:completed -->',
  '- 核对桌面布局 <!-- kind:task status:completed archived:1 tag:SSSS -->',
].join('\n'))
const save=(name,data)=>fs.writeFileSync(path.join(home,name+'.json'),JSON.stringify(data))
const agents={}
for(const id of ['codex','claude','antigravity','pi','opencode'])agents[id]={command:path.join(tmp,'absent.exe'),protocol:id}
agents.codex.models=['gpt-5.6-luna','gpt-6.1-sol']
save('agents',agents)
save('projects',{items:[{root},{root:next},{root:history}]})
save('selection',root)
const plan=['# 任务'],runs=[],goals=[]
const fixtures=[
  ['更新桌面端构建依赖','needs_approval'],
  ['优化首页布局与深色模式','review_ready'],
  ['补充登录流程和网络恢复的回归测试','running'],
  ['整理项目文档和本地运行指南',''],
  ['检查导出文件的中文编码','completed'],
  ['调整设置页的选中样式','merged'],
  ['优化窗口缩放体验','completed'],
  ['更新使用说明','completed'],
  ['统一底部操作区的提示','completed'],
  ['完成桌面程序打包','completed'],
]
for(const [title,status] of fixtures){
  const goalId=randomUUID(),anchor=randomUUID(),token='@codex:gpt-5.6-luna'
  plan.push('- '+title+' <!-- kind:group goal:1 uid:'+goalId+(['running','review_ready'].includes(status)?' tag:桌面端':'')+' -->',
    '  - '+token+' '+title+' <!-- kind:task uid:'+randomUUID()+(status?' run:'+anchor+' status:'+status:'')+' -->')
  goals.push({id:goalId,acceptance:status==='running'?['窗口窄屏布局正常','登录后恢复上次项目']:[]})
  if(status)runs.push({id:randomUUID(),status,files:['src/example.js'],updated:Date.now()+runs.length*1000,
    anchors:[anchor],actors:[token],agent:'codex',index:0,steps:1,title,goalTitle:title,goalId})
}
fs.writeFileSync(path.join(root,'PLAN.md'),plan.join('\n')+'\n')
fs.writeFileSync(path.join(next,'PLAN.md'),'# 任务\n')
const errors=[]
let app,page
const shot=async name=>{
  if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'tasks-'+name+'.png'),scale:'css',timeout:30000})
}
const click=selector=>page.locator(selector).first().click()
const measure=()=>page.evaluate(()=>{
  const box=document.querySelector('#inbox').getBoundingClientRect()
  return [box.height,document.querySelector('.workspace .bar').getBoundingClientRect().top-box.top].map(n=>Number(n.toFixed(3)))
})
try{
  const exe=process.env.FUGUE_CHECK_EXE
  app=await _electron.launch({
    executablePath:exe||path.resolve('node_modules/electron/dist/electron.exe'),
    args:[...(exe?[]:[process.cwd()]),'--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--user-data-dir='+path.join(tmp,'profile')],
    env:{...process.env,FUGUE_HOME:home,FUGUE_PROJECT:root,FUGUE_DESKTOP_TEST:'1',CODEX_HOME:path.join(tmp,'isolated-codex')}
  })
  page=await app.firstWindow()
  page.on('pageerror',e=>{errors.push(e.stack);console.error(e.stack)})
  page.setDefaultTimeout(13000)
  await page.setViewportSize({width:1480,height:960})
  await page.locator('#quick').waitFor()
  await page.addInitScript(({root,runs,goals})=>{
    const fetchOriginal=window.fetch
    window.fetch=async(...args)=>{
      const url=new URL(args[0],location.href)
      if(url.pathname==='/detail')return Response.json({diff:'diff --git a/src/example.js b/src/example.js\n+test'})
      const response=await fetchOriginal(...args)
      if(url.pathname!=='/state'||!response.ok)return response
      const json=await response.json()
      if(json.root===root)Object.assign(json,{runs,goals})
      return Response.json(json)
    }
  },{root,runs,goals})
  await page.reload()
  const openManager=async()=>{
    if(await page.locator('#outline').isVisible())return
    await page.click('#taskListToggle')
    await page.getByRole('button',{name:'完整任务管理'}).click()
  }
  await openManager()
  const lanes=page.locator('#outline .taskLane'),done='#outline [data-group=done]'
  await page.locator(done+' .laneMore').waitFor()
  assert.deepEqual(await lanes.evaluateAll(a=>a.map(x=>x.dataset.group)),['open','done'])
  assert.deepEqual(await page.locator('#outline [data-group=open] .goalCardRow').evaluateAll(a=>a.map(x=>x.dataset.stateGroup)),['attention','review','running','waiting'])
  assert.equal(await page.locator('#outline .laneHeading').count(),1)
  assert.equal(await page.locator('.taskControls .ui-more').count(),0)
  assert.equal(await page.locator(done+' .goalCardRow').count(),5)
  await page.mouse.click(350,160)
  await page.waitForTimeout(240)
  const base=await measure()
  assert(base[0]>=78&&base[0]<=86,'wide workspace uses the compact composer: '+base)
  await shot('list')
  await click('#quick')
  assert.deepEqual(await measure(),base)
  await page.fill('#quick','这是一行文字')
  assert.deepEqual(await measure(),base)
  await page.fill('#quick','第一行\n第二行')
  assert((await measure())[0]>base[0])
  await page.fill('#quick','')
  await page.locator('#quick').blur()
  assert.deepEqual(await measure(),base)
  await click(done+' .laneMore')
  assert.equal(await page.locator(done+' .goalCardRow').count(),6)
  await click(done+' .laneHeading')
  assert.equal(await page.locator(done+' .goalCardRow').count(),0)
  assert.deepEqual(await measure(),base)
  await click(done+' .laneHeading')
  await page.setViewportSize({width:1280,height:800})
  const laptop=await measure()
  assert(laptop[0]>=94&&laptop[0]<=99,'laptop composer size: '+laptop)
  assert.equal(Math.round((await page.locator('#inbox').boundingBox()).width),760)
  await click('#quick')
  await page.fill('#quick','继续当前项目')
  assert.deepEqual(await measure(),laptop)
  await page.fill('#quick','')
  await page.locator('#quick').blur()
  await page.waitForTimeout(200)
  await shot('laptop')
  await page.setViewportSize({width:850,height:800})
  await page.locator('.taskSwitch button[aria-label=看板]:disabled').waitFor()
  await page.setViewportSize({width:1480,height:960})
  await page.locator('.taskSwitch button[aria-label=看板]:enabled').waitFor()
  const saved=page.waitForResponse(r=>r.url().endsWith('/workbench')&&r.request().postDataJSON()?.kind==='tasks')
  await click('.taskSwitch [aria-label=看板]')
  assert((await saved).ok())
  await page.reload()
  await openManager()
  await page.locator('#outline.taskBoard').waitFor()
  assert.deepEqual(await lanes.evaluateAll(a=>a.map(x=>x.dataset.group)),['attention','running','review','done'])
  assert.equal(await page.locator('#outline [data-group=review] .goalCardRow').count(),1)
  assert.equal(await page.locator('#outline [data-group=attention] [data-state-group=review]').count(),0)
  assert.deepEqual(await measure(),base)
  await page.mouse.move(1,1)
  await shot('board')
  await click('#outline .taskTagChip')
  assert.deepEqual(await lanes.evaluateAll(a=>a.map(x=>x.dataset.group)),['running','review'])
  const pair=await lanes.evaluateAll(a=>a.map(n=>n.getBoundingClientRect().toJSON()))
  assert(pair[0].y===pair[1].y&&pair[0].width===pair[1].width&&pair[0].width>400)
  assert.deepEqual(await measure(),base)
  await page.mouse.move(1,1)
  await shot('two-columns')
  await click('#taskFilterBar .tagPill')
  assert.equal(await lanes.count(),4)
  await page.locator(done+' .goalCardRow').first().hover()
  await page.waitForTimeout(200)
  await shot('board-hover')
  await page.mouse.move(1,1)
  assert(await page.locator('#outline').evaluate(n=>n.scrollWidth<=n.clientWidth+1&&[...n.querySelectorAll('.goalCardRow')].every(c=>c.scrollWidth<=c.clientWidth+1)))
  await page.evaluate(()=>document.documentElement.dataset.theme='dark')
  await page.waitForTimeout(240)
  await shot('dark')
  await page.evaluate(()=>document.documentElement.dataset.theme='light')
  await page.setViewportSize({width:900,height:830})
  await page.locator('#outline:not(.taskBoard) .taskLane').first().waitFor()
  assert.equal(await lanes.count(),2)
  await shot('compact')
  await page.setViewportSize({width:1300,height:900})
  await page.locator('#outline.taskBoard').waitFor()
  await click('#toolsToggle')
  await page.locator('#outline:not(.taskBoard) .taskLane').first().waitFor()
  assert(await page.locator('#outline').evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  await click('#close')
  await page.setViewportSize({width:1480,height:960})
  await page.locator('#outline.taskBoard').waitFor()
  await click('#projectList button[title*="项目二"]')
  await page.locator('#projectList button[aria-current=true][title*="项目二"]').first().waitFor()
  await openManager()
  assert.equal(await lanes.count(),0)
  const starters=page.locator('#outline .emptyQuickChip')
  await starters.first().waitFor()
  const checkStarters=async()=>{
    assert.equal(await starters.count(),3)
    assert(await starters.evaluateAll(chips=>{
      const top=chips[0].getBoundingClientRect().top
      return chips.every(n=>Math.abs(n.getBoundingClientRect().top-top)<1&&n.scrollWidth<=n.clientWidth+1)
    }))
  }
  await checkStarters()
  await page.mouse.move(2,2)
  await page.waitForTimeout(220)
  await shot('welcome')
  await page.evaluate(()=>document.documentElement.dataset.theme='dark')
  await page.waitForTimeout(220)
  await shot('welcome-dark')
  await page.evaluate(()=>document.documentElement.dataset.theme='light')
  const narrow=await page.addStyleTag({content:'#consoleStage .workspace>section{width:300px!important;max-width:100%}'})
  await checkStarters()
  await narrow.evaluate(n=>n.remove())
  await starters.first().click()
  assert.equal(await page.inputValue('#quick'),'只读审查当前项目核心问题与优化建议')
  assert(await page.locator('#quick').evaluate(el=>el===document.activeElement))
  await starters.nth(1).click()
  assert.equal(await page.inputValue('#quick'),'梳理项目目录结构与核心入口')
  await page.fill('#quick','先看登录流程')
  await starters.last().click()
  assert.equal(await page.inputValue('#quick'),'先看登录流程\n排查异常处理与测试覆盖盲区')
  await page.fill('#quick','')
  await click('#projectList button[title*="历史项目"]')
  await page.locator('#projectList button[aria-current=true][title*="历史项目"]').first().waitFor()
  await openManager()
  await page.locator('#outline [data-group=done] .goalCardRow').first().waitFor()
  assert.equal(await page.locator('#outline .laneHeading').count(),0)
  assert.equal(await page.locator('#outline .goalCardRow').count(),3)
  assert.equal(await page.locator('.taskControls [aria-label=筛选任务]').count(),0)
  await click('.taskSwitch [aria-label=看板]')
  const aligned=async()=>{
    assert.equal(await lanes.count(),1)
    const a=await page.locator('#inbox').boundingBox(),b=await lanes.first().boundingBox()
    assert(Math.abs(a.x-b.x)<1&&Math.abs(a.width-b.width)<1,'single column lines up with the composer')
    assert.deepEqual(await measure(),base)
  }
  await aligned()
  await page.mouse.move(2,2)
  await page.waitForTimeout(200)
  assert.equal(Math.round((await page.locator('#inbox').boundingBox()).width),760)
  await shot('completed')
  await page.setViewportSize({width:2560,height:1080})
  await aligned()
  assert.equal(Math.round((await page.locator('#inbox').boundingBox()).width),880)
  await shot('ultrawide')
  await page.setViewportSize({width:1480,height:960})
  await click(done+' .laneHeading')
  assert.deepEqual(await measure(),base)
  await click('#taskFilterBar button:has-text("已归档")')
  await page.locator('#outline .taskTagChip:has-text("SSSS")').waitFor()
  assert.deepEqual(await measure(),base)
  await click('.taskControls [aria-label=筛选任务]')
  assert.equal(await page.locator('#taskViewMenu .taskMenuLabel').evaluate(n=>getComputedStyle(n).borderTopWidth),'0px')
  await shot('archived-filter')
  await page.keyboard.press('Escape')
  await click('#projectList button[title*="学习通"]')
  await page.locator('#projectList button[aria-current=true][title*="学习通"]').first().waitFor()
  await openManager()
  await page.locator('#outline.taskBoard').waitFor()
  await click('.taskSwitch [aria-label=列表]')
  await click('.taskControls [aria-label=筛选任务]')
  await click('#taskViewMenu button:has-text("待验收")')
  assert.equal(await page.locator('#outline .goalCardRow').count(),1)
  await click('#taskFilterBar .taskFilterPill.active')
  await click('.taskControls [aria-label=多选]')
  await page.setViewportSize({width:720,height:800})
  await page.mouse.move(1,1)
  await page.waitForTimeout(240)
  await shot('batch')
  assert.equal(await page.locator('#runPlan:visible').count(),0)
  assert(await page.locator('.workspace .bar').evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  await click('#outline [data-state-group=review] .archivePick')
  await click(done+' .archivePick')
  assert(await page.locator('.taskControls button:has-text("归档")').isDisabled())
  await click('.taskControls button:has-text("查看变更")')
  await page.locator('.batchDiff pre').filter({hasText:'diff --git'}).first().waitFor()
  assert.equal(await page.locator('.batchDiff').count(),2)
  await page.setViewportSize({width:1480,height:960})
  await page.keyboard.press('Escape')
  await click('#outline [data-state-group=review] .archivePick')
  await page.locator(done+' .archivePick').nth(1).click()
  await click('.taskControls button:has-text("归档")')
  await click('#taskFilterBar button:has-text("已归档")')
  assert.equal(await page.locator('#outline .goalCardRow').count(),2)
  assert.deepEqual(await measure(),base)
  const first=page.locator('#outline .goalCardRow').first()
  await first.click({button:'right'})
  await click('#taskViewMenu button:has-text("添加标签")')
  await page.locator('.tagPickerInput').fill('桌面')
  await click('.tagPickerForm button[type=submit]')
  await page.locator('.taskTagChip').waitFor()
  await click('.taskControls [aria-label=筛选任务]')
  const label=page.locator('#taskViewMenu .taskMenuLabel')
  assert.equal(await label.innerText(),'标签')
  assert.equal(await label.evaluate(n=>getComputedStyle(n).borderTopWidth),'0px')
  await click('#taskViewMenu button:has-text("桌面")')
  assert.equal(await page.locator('#outline .goalCardRow').count(),1)
  await click('#taskFilterBar .tagPill')
  await click('.archiveView .taskSelect')
  await page.fill('.archiveSearch','nothing-here')
  assert.equal(await page.locator('#outline .goalCardRow').count(),0)
  assert.deepEqual(await measure(),base)
  await page.fill('.archiveSearch','')
  await click('.taskControls [aria-label=全选]')
  await click('.taskControls [aria-label=删除]')
  await click('dialog button:has-text("取消")')
  await page.locator('.archivePick:checked').first().waitFor()
  assert.equal(await page.locator('.archivePick:checked').count(),2)
  await click('.taskControls [aria-label=恢复]')
  await page.locator('#outline [data-group=done] .goalCardRow').first().waitFor()
  await page.locator('#outline .taskTagChip').filter({hasText:/桌面$/}).first().waitFor()
  await click('#summaryToggle')
  await page.locator('#summaryPanel').waitFor()
  assert.equal(await page.locator('#summaryScope').inputValue(),'project')
  await click('#settingsToggle')
  await click('[data-tab=routing]')
  await click('.agentPolicy[data-provider=codex]')
  const heading=page.locator('.policyHeading')
  await heading.waitFor()
  assert.equal(await heading.innerText(),await page.locator('.policyItem[aria-pressed=true]').innerText())
  assert(await heading.getAttribute('title'))
  await page.locator('#settingsBack').hover()
  await page.waitForTimeout(240)
  await page.locator('#toast').waitFor({state:'hidden'})
  await shot('settings')
  assert.deepEqual(errors,[])
  console.log('List, board, split view, stable composer, tags, batch diff, archive, restore and summary passed',base)
}catch(error){
  if(page)await shot('failure').catch(()=>{})
  throw error
}finally{
  await app?.close()
  if(path.dirname(tmp)===fs.realpathSync(os.tmpdir())&&path.basename(tmp).startsWith('fugue-overview-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:250})
}
