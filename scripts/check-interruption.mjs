// Force-stop only the Electron instance launched here. Never send a task to a real CLI.
import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { agentNames } from '../lib/agents.mjs'

const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-interruption-')))
const root=path.join(dir,'中断 演练'),home=path.join(dir,'settings')
const runs=path.join(root,'.agent-runs','runs')
const fixture=path.join(dir,'fixture.cjs'),calls=path.join(dir,'calls')
const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,stdio:'pipe'}).toString()
const env={...process.env,FUGUE_HOME:home,FUGUE_PROJECT:root,CODEX_HOME:path.join(dir,'agent'),FUGUE_DESKTOP_TEST:'1'}
const composer=process.argv.includes('--composer')
async function open(){
  const app=await _electron.launch({executablePath:process.env.FUGUE_CHECK_EXE||path.resolve('out/Fugue/Fugue.exe'),
    args:[...(process.env.FUGUE_CHECK_SOURCE?[process.cwd()]:[]),'--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--user-data-dir='+path.join(dir,'profile')],env})
  try{
    const page=await app.firstWindow()
    await page.locator('#quick').waitFor({timeout:20000})
    return {app,page}
  }catch(error){await app.close();throw error}
}
const original={'tracked.txt':'unsaved edit','untracked.txt':'new text','.env':'SECRET=secret-marker-6680'}
let current
try{
  for(const folder of [root,home])fs.mkdirSync(folder)
  fs.writeFileSync(path.join(root,'PLAN.md'),'# 任务\n')
  fs.writeFileSync(path.join(root,'tracked.txt'),'initial')
  git('init','-b','main')
  git('config','user.name','Fixture')
  git('config','user.email','fixture@example.invalid')
  git('add','tracked.txt')
  git('-c','user.email=fixture@example.invalid','-c','user.name=Fixture','-c','commit.gpgSign=false','commit','-m','base')
  const head=git('rev-parse','HEAD')
  for(const [file,text] of Object.entries(original))fs.writeFileSync(path.join(root,file),text)
  fs.writeFileSync(fixture,[
    "if(process.argv.includes('login')){console.log('Logged in');process.exit(0)}",
    "if(process.argv.includes('app-server')){",
    " require('node:readline').createInterface({input:process.stdin}).on('line',line=>{",
    " const {method,id}=JSON.parse(line);if(id==null)return",
    " const result=({'account/read':{account:{type:'chatgpt'}},'account/rateLimits/read':{rateLimits:{primary:{usedPercent:10}}},'model/list':{data:[{model:'mini',displayName:'Mini'}]}})[method]||{}",
    " console.log(JSON.stringify({id,result}))})",
    "}else if(process.argv.includes('exec')){",
    "let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{",
    " const fs=require('node:fs'),path=require('node:path')",
    " fs.appendFileSync("+JSON.stringify(calls)+",JSON.stringify({cwd:process.cwd(),leak:input.includes('secret-marker-6680'),envFile:fs.existsSync('.env')})+'\\n')",
    " setTimeout(()=>process.exit(0),"+(composer?60000:6000)+")",
    "})}",
  ].join('\n'))
  const commands=Object.fromEntries(agentNames().map(id=>[id,path.join(dir,id+'-absent.exe')]))
  commands.codex={command:process.execPath,args:[fixture],transport:'exec',protocol:'codex',models:['mini']}
  fs.writeFileSync(path.join(home,'agents.json'),JSON.stringify(commands))
  fs.writeFileSync(path.join(home,'scheduling.json'),JSON.stringify({[root]:{pool:['codex'],executor:'@codex:mini',launchMode:'direct'}}))
  current=await open()
  const page=current.page
  const errors=[]
  if(composer){
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(15000)
    await page.setViewportSize({width:1340,height:830})
    // Return the same run and actual turn revision. Exercise the renderer's
    // parallel and review presentations with a single fake CLI.
    await page.route('**/detail',async route=>{
      const response=await route.fetch()
      const data=await response.json()
      if(data.status==='running'){
        data.parallel=true
        data.reviewing=true
        data.steps=4
        data.stages=Array.from({length:4},(_,i)=>({...data.stages[0],title:'联调并验证完整使用流程'+i,state:i?'finished':'running',
          current:i===0,reassigned:'@codex-test-account:gpt-6-luna → @codex-other-account:'+('long-model-'.repeat(6))}))
      }
      await route.fulfill({response,json:data})
    })
  }
  await page.locator('#projectMainTab[aria-selected=true]').waitFor()
  await page.keyboard.press('Control+t')
  await page.locator('#draftTaskStage:visible').waitFor()
  await page.fill('#quick','调整界面标题')
  await current.page.click('#inbox .send')
  const confirm=current.page.locator('dialog[open]').filter({hasText:'隔离运行使用哪些文件'})
  await confirm.waitFor({timeout:6000}).catch(async error=>{console.error((await page.locator('body').innerText()).slice(-400));throw error})
  assert.doesNotMatch(await confirm.textContent(),/\.env/)
  await confirm.getByRole('button',{name:'使用本地快照'}).click()
  for(let i=0;i<200&&!fs.existsSync(calls);i++)await sleep(100)
  if(!fs.existsSync(calls)){
    console.log((await current.page.locator('body').innerText()).slice(-450))
    console.log('No mock execution after snapshot selection')
    throw Error('mock turn did not start')
  }
  const sample=JSON.parse(fs.readFileSync(calls,'utf8'))
  assert.equal(sample.leak,false)
  assert.equal(sample.envFile,false)
  assert.ok(sample.cwd.startsWith(path.join(root,'.agent-runs','worktrees')+path.sep))
  const id=path.basename(sample.cwd)
  const record=()=>JSON.parse(fs.readFileSync(path.join(runs,id,'run.json'),'utf8'))
  assert.equal(record().status,'running')
  if(composer){
    const box=page.locator('#panel .drawerFollowup')
    const field=box.locator('.followupInput')
    const button=box.locator('.flowSend')
    const pause=box.locator('[aria-label="暂停任务"]')
    await pause.waitFor()
    assert.equal(await field.isEditable(),true)
    assert.ok(await box.locator('.flowModel').isVisible())
    await page.locator('#panel .stepPill').first().hover()
    const card=page.locator('#panel .stageDotCard')
    await card.waitFor()
    const metrics=await card.evaluate(c=>{
      const pos=c.querySelector('.stageDotCardPos')
      return {overflow:c.scrollWidth>c.clientWidth+1,pos:pos.offsetHeight,text:c.innerText}
    })
    assert.ok(!metrics.overflow&&metrics.pos<=18,JSON.stringify(metrics))
    assert.doesNotMatch(metrics.text,/@codex-/)
    await field.fill('补充检查窄屏')
    assert.equal(await button.getAttribute('aria-label'),'发送补充')
    await field.press('Enter')
    const row=box.locator('.messageQueueRow')
    await row.waitFor()
    assert.equal(await row.locator('button').count(),2)
    assert.equal(await row.locator('[aria-label="立即发送"] path').first().getAttribute('d'),'M12 20V4M5 11l7-7 7 7')
    await row.locator('[aria-label="编辑"]').click()
    await row.waitFor({state:'hidden'})
    assert.equal(await field.inputValue(),'补充检查窄屏')
    await field.fill('')
    await pause.click()
    const play=box.locator('[aria-label="继续执行"]')
    await play.waitFor()
    assert.equal(record().status,'interrupted')
    assert.equal(await page.locator('#panel .drawerFeedback .controls button:visible').count(),0)
    assert.ok(await field.isVisible())
    await play.click()
    await pause.waitFor()
    assert.equal(record().status,'running')
    await pause.click()
    await play.waitFor()
    await page.unrouteAll({behavior:'wait'})
    assert.deepEqual(errors,[])
    console.log('Task composer, queue icons, stage card, pause and resume passed')
  }else{
  // On Windows Playwright may return a launcher process. Verify the exact
  // Electron profile before stopping the actual test main process.
  const main=await current.app.evaluate(({app})=>({pid:process.pid,profile:app.getPath('userData')}))
  assert.equal(path.resolve(main.profile),path.join(dir,'profile'))
  const stopped=once(current.app.process(),'exit')
  process.kill(main.pid,'SIGKILL')
  await stopped
  current=null
  await sleep(1200)
  current=await open()
  await sleep(6500)
  assert.equal(record().status,'interrupted')
  assert.equal(fs.readFileSync(calls,'utf8').trim().split('\n').length,1)
  assert.equal(git('rev-parse','HEAD'),head)
  assert.equal(git('diff','--cached','--name-only'),'')
  for(const [file,text] of Object.entries(original))assert.equal(fs.readFileSync(path.join(root,file),'utf8'),text)
  console.log('Interrupted turn restored once, worktree isolated, original Git edits and untracked files intact')
  }
}finally{
  if(current)await current.app.close().catch(()=>{})
  await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:12,retryDelay:300})
}
