import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {agentNames} from '../lib/agents.mjs'
import os from 'node:os'
import path from 'node:path'
const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-accounts-')))
const [home,project,first,second,third]=['home','project','primary','second','third'].map(n=>path.join(tmp,n))
for(const dir of [home,project,first,second,third])fs.mkdirSync(dir)
const script=path.join(tmp,'mock.cjs')
fs.writeFileSync(script,`
const fs=require('node:fs'),path=require('node:path')
if(process.argv.includes('login')){console.log('Logged in');process.exit(0)}
if(!process.argv.includes('app-server'))process.exit(0)
const home=process.env.CODEX_HOME, label=path.basename(home)
const accountId=fs.existsSync(path.join(home,'changed'))?'changed':label==='third'?'other':'original'
const email=accountId+'@example.invalid'
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method}=JSON.parse(line)
 if(id==null)return
 const result=({'account/read':{account:{email,planType:'plus',type:'chatgpt'}},
 'account/rateLimits/read':{accountId,rateLimits:{primary:{usedPercent:accountId==='other'?99:90,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+3600},secondary:{usedPercent:70,windowDurationMins:10080,resetsAt:Math.floor(Date.now()/1000)+86400}}},
 'model/list':{data:[{model:'mini',displayName:'Mini'}]}})[method]||{}
 console.log(JSON.stringify({id,result}))
})
`)
const cmd={command:process.execPath,args:[script],protocol:'codex',transport:'exec',models:['mini']}
const names=['codex','codex-second','codex-third']
const file=k=>path.join(home,k+'.json')
const save=(key,v)=>fs.writeFileSync(file(key),JSON.stringify(v))
const read=k=>JSON.parse(fs.readFileSync(file(k),'utf8'))
const absent=Object.fromEntries(agentNames().map(name=>[name,path.join(tmp,'missing',name+'.exe')]))
save('agents',{...absent,codex:cmd,'codex-second':{...cmd,profileDir:second,label:'Codex · Codex 2'},'codex-third':{...cmd,profileDir:third,label:'Codex · Codex 3'}})
const profileCount=()=>Object.entries(read('agents')).filter(([name,config])=>name==='codex'||config.protocol==='codex').length
save('scheduling',{[project]:{planner:'@codex:mini',executor:'@codex:mini',pool:names}})
save('relay-settings',{relay:Object.fromEntries(names.map(n=>[n,true])),pending:[],failover:'pool-wait'})
save('quota-reminders',{'codex-second':Date.now()+3600000})
fs.writeFileSync(path.join(project,'PLAN.md'),'# 任务\n')
const errors=[]
let app,page
const shot=async name=>{if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'identity-'+name+'.png')})}
const click=s=>page.locator(s).first().click()
async function start(checkCount=true){
 app=await _electron.launch({
   executablePath:process.env.FUGUE_CHECK_EXE||path.resolve('node_modules/electron/dist/electron.exe'),
   args:[...(process.env.FUGUE_CHECK_EXE?[]:[process.cwd()]),'--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--user-data-dir='+path.join(tmp,'profile')],
   env:{...process.env,FUGUE_HOME:home,FUGUE_PROJECT:project,FUGUE_DESKTOP_TEST:'1',CODEX_HOME:first}
 })
 page=await app.firstWindow()
 page.setDefaultTimeout(16000)
 page.on('pageerror',e=>errors.push(e.stack))
 page.on('response',async r=>{if(r.status()>=400)console.error(new URL(r.url()).pathname,await r.text().catch(()=>''))})
 await page.waitForSelector('#quick:visible')
 await page.waitForFunction(()=>document.querySelector('#usageEntry').onclick!==null)
 await click('#usageEntry')
 await page.locator('#usagePage:not([hidden])').waitFor()
 if(checkCount)await page.locator('.cliSummaryCard:has-text("Codex") .cliCountPill:has-text("2 个账号")').waitFor()
 await click('.cliSummaryCard:has-text("Codex")')
}
try{
 await start()
 const row='.accCard[data-agent=codex]'
 await page.locator(row).waitFor()
 assert.equal(await page.locator('.profileCount,.loginProfiles').count(),0)
 assert.equal(await page.locator('.accCard.gridCard').count(),2)
 assert.equal(await page.locator(row+' .quotaBell').getAttribute('aria-pressed'),'true')
 const geometry=await page.locator('.accCardTitleBox .accEmailBtn span').evaluateAll(nodes=>nodes.map(n=>({
   visible:n.clientWidth,needed:n.scrollWidth,room: Math.round(n.closest('.accCardHead').getBoundingClientRect().right-n.closest('button').getBoundingClientRect().right)
 })))
 assert.equal(geometry.length,2)
 assert.ok(geometry.every(n=>n.needed<=n.visible+1||n.room<24),JSON.stringify(geometry))
 await shot('cards')
 await click(row+' .quotaBell')
 await page.locator(row+' .quotaBell[aria-pressed=false]').waitFor()
 assert.deepEqual(read('quota-reminders'),{})
 await click(row+' .uiMenu>button')
 await click('.uiPopup:popover-open button:has-text("关闭自动接力")')
 await page.locator(row+' .relay').waitFor({state:'hidden'})
 assert.deepEqual(names.map(n=>read('relay-settings').relay[n]),[false,false,true])
 await click(row+' .uiMenu>button')
 if(await page.locator('.uiPopup:popover-open button:has-text("账号设置")').count())
   await click('.uiPopup:popover-open button:has-text("账号设置")')
 await click('.uiPopup:popover-open button:has-text("添加账号备注")')
 await page.locator('#modalBody input').fill('工作')
 await click('#modalBody .primary')
 await page.locator(row+' .accCardName:has-text("工作")').waitFor()
 await app.close()
 app=null
 await start()
 await page.locator(row+' .accCardName:has-text("工作")').waitFor()
 assert.equal(await page.locator('.accCard.gridCard').count(),2)
 assert.equal(await page.locator(row+' .relay').count(),0)
 await click('.level2Actions .addAccount')
 await click('.addProfileForm .primary')
 await page.locator('dialog.duplicateAccount').waitFor()
 await shot('duplicate')
 assert.equal(profileCount(),3)
 await click('.duplicateAccount .primary')
 await page.locator('dialog[open]').first().waitFor({state:'hidden'})
 assert.equal(profileCount(),3)
 await click('.level2Actions .addAccount')
 await click('.addProfileForm .primary')
 await page.locator('dialog.duplicateAccount').waitFor()
 assert.equal(await page.locator('dialog.duplicateAccount .textButton').count(),0)
 await click('.duplicateAccount .primary')
 await page.locator('dialog[open]').first().waitFor({state:'hidden'})
 assert.equal(profileCount(),3)
 assert.equal(await page.locator('.accCard.gridCard').count(),2)
 await click('.usageBack')
 await click('#chooseModel')
 await click('#dispatchOptions .modelAccount')
 await page.locator('.accountChoices:popover-open [role=option]:visible').first().waitFor()
 assert.equal(await page.locator('.accountChoices:popover-open [role=option]:visible').count(),2)
 await page.keyboard.press('Escape')
 await page.keyboard.press('Escape')
 await click('#usageEntry')
 await click('.cliSummaryCard:has-text("Codex")')
 fs.writeFileSync(path.join(first,'changed'),'yes')
 await click(row+' .uiMenu>button')
 await click('.uiPopup:popover-open button:has-text("同步额度")')
 await page.locator(row+' .accEmailBtn:has-text("changed@example.invalid")').waitFor()
 assert.equal(await page.locator('.accCard.gridCard').count(),3)
 const list=page.locator('#prefs-accounts')
 const crop=async name=>{if(process.env.FUGUE_JOURNEY_DIR)await page.locator('#prefs-accounts').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'accounts-'+name+'.png'),scale:'css'})}
 await page.mouse.move(2,2)
 await crop('three')
 await click('.level2Actions .uiMenu>button')
 await page.locator('.level2Actions .uiPopup:popover-open').waitFor()
 const menu=page.locator('.level2Actions .uiPopup:popover-open')
 assert.equal(await menu.evaluate(n=>parseInt(getComputedStyle(n.firstChild).paddingLeft)>=10),true)
 await shot('policies')
 await click('.level2Actions .uiPopup:popover-open button:has-text("CLI 设置")')
 await menu.getByText('重新检测 CLI').waitFor()
 await page.keyboard.press('ArrowLeft')
 await click('.level2Actions .uiPopup:popover-open button:has-text("优先高额度")')
 await page.locator('.level2Actions .preferQuota').waitFor()
 await click('.level2Actions .uiMenu>button')
 await click('.level2Actions .uiPopup:popover-open button:has-text("取消优先高额度")')
 await page.locator('.level2Actions .preferQuota').waitFor({state:'detached'})
 await click('.level2Actions .uiMenu>button')
 await click('.level2Actions .uiPopup:popover-open button:has-text("开启全部接力")')
 await page.locator('.accCard.gridCard .relay').nth(2).waitFor()
 assert.deepEqual(names.map(n=>read('relay-settings').relay[n]),[true,true,true])
 await click(row+' .uiMenu>button')
 assert.ok(await page.locator('.uiPopup:popover-open button').count()<=5)
 await shot('actions')
 await click('.uiPopup:popover-open button:has-text("账号设置")')
 await page.locator('.uiPopup:popover-open button:has-text("重新登录")').waitFor()
 await click('.uiPopup:popover-open .menuReturn')
 await click('.uiPopup:popover-open button:has-text("查看使用趋势")')
 await page.locator('.accountPickerBtn').filter({hasText:'changed@example.invalid'}).waitFor()
 await page.locator('.statNoUsage').waitFor()
 await click('.agentPicker')
 await click('.usageOptions button[data-value="codex"]')
 await click('.accountPickerBtn')
 const opts=page.locator('.usageOptions:popover-open button:not([data-value=""])')
 assert.equal(await opts.count(),3)
 const labels=(await opts.allTextContents()).join(' ')
 assert.match(labels,/工作/)
 assert.match(labels,/other@example.invalid/)
 assert.doesNotMatch(labels,/Codex 2|Codex 3/)
 await shot('trend-options')
 await click('.usageOptions button[data-value="codex-third"]')
 await page.locator('.statNoUsage').waitFor()
 assert.match(await page.locator('.accountPickerBtn').innerText(),/other@example.invalid/)
 await click('[data-tab=accounts]')
 await page.evaluate(()=>document.documentElement.dataset.theme='dark')
 await crop('dark')
 await page.setViewportSize({width:455,height:800})
 assert(await list.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
 await crop('narrow')
 assert.equal(await page.locator('.accCardName:has-text("工作")').count(),1)
 await app.close()
 app=null
 const stale=read('agents')
 stale['codex-second'].command=absent.codex
 stale['codex-third'].command=absent.codex
 save('agents',stale)
 await start(false)
 const missing=page.locator('.gridCard[data-agent="codex-third"]')
 await missing.getByText('未找到本地 CLI').waitFor()
 await page.locator('.gridCard[data-agent="codex-second"] .accQuotaEmpty').waitFor()
 assert.equal(await page.locator('.gridCard[data-missing="codex"]').count(),2)
 assert.doesNotMatch(await missing.innerText(),/自动接力|未同步|未安装|暂无额度/)
 assert.equal(await missing.getByText('重新检测').count(),1)
 await crop('missing')
 await missing.getByText('重新检测').click()
 await page.locator('#toast:has-text("未找到 CLI")').waitFor()
 assert.deepEqual(errors,[])
 console.log('Account grouping, restart persistence, reminders, relay opt-out, aliases, picker, duplicate login and identity change passed')
}catch(error){
 console.error(error,errors)
 if(page){await shot('failure');console.error((await page.locator('body').innerText()).slice(-800))}
 throw error
}finally{
 if(app)await app.close()
 if(path.dirname(tmp)===fs.realpathSync(os.tmpdir())&&path.basename(tmp).startsWith('fugue-accounts-'))
   await fs.promises.rm(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:200}).catch(e=>console.warn(e.message))
}
