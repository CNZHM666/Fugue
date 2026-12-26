import { _electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {agentNames} from '../lib/agents.mjs'
import {Engine} from '../lib/engine.mjs'
import {workflow} from '../lib/workflow.mjs'
import {readPlan} from '../lib/outline.mjs'

const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-merge-ui-')))
const root=path.join(tmp,'sample'),home=path.join(tmp,'home'),cli=path.join(tmp,'mock.cjs')
const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8',stdio:'pipe'}).trim()
const commands={...Object.fromEntries(agentNames().map(a=>[a,path.join(tmp,'missing.exe')])),
  codex:{command:process.execPath,args:[cli],protocol:'codex',transport:'exec',models:['gpt-6.3-astra']}}
const partial=process.argv.includes('--partial'), empty=process.argv.includes('--empty')
let app,page
try{
  fs.mkdirSync(root)
  fs.mkdirSync(home)
  fs.writeFileSync(path.join(home,'agents.json'),JSON.stringify(commands))
  fs.writeFileSync(cli,[
    "if(process.argv.includes('login')){console.log('Logged in');process.exit(0)}",
    "if(process.argv.includes('app-server'))process.exit(0)",
    "process.stdin.resume().on('end',()=>{",
    empty?"": "for(const name of ['first.txt','second.txt'])require('node:fs').writeFileSync(name,'example')",
    empty?"console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'目标内容已符合要求。'}}))":"console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已生成两个文件'}}))",
    "console.log(JSON.stringify({type:'turn.completed'}))})"
  ].join('\n'))
  git('init','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  fs.writeFileSync(path.join(root,'.gitignore'),'.agent-runs/\nPLAN.md\n')
  git('add','.gitignore')
  git('commit','-m','fixture')
  fs.writeFileSync(path.join(root,'PLAN.md'),'# 示例\n')
  const engine=new Engine(root,()=>{},commands)
  const title=empty?'将示例内容调整为预期值':'生成两个文本文件',assignment='@codex:gpt-6.3-astra~medium'
  const spec=await workflow(engine,{op:'goal',title,assignment,smart:false,retry:false,steps:[{title,assignment}],acceptance:['检查文件'],revision:readPlan(root).revision})
  const run=engine.start(null,spec.revision,{auto:true,selection:[spec.line]})
  for(let i=0;i<500&&run.status==='running';i++)await new Promise(r=>setTimeout(r,40))
  assert.equal(run.status,'review_ready',run.error)
  assert(!run.folder&&!run.direct)
  app=await _electron.launch({
    executablePath:process.env.FUGUE_CHECK_EXE||path.resolve('node_modules','electron','dist',process.platform==='win32'?'electron.exe':'electron'),
    args:[...(process.env.FUGUE_CHECK_EXE?[]:[process.cwd()]),'--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--user-data-dir='+path.join(tmp,'profile')],
    env:{...process.env,FUGUE_HOME:home,FUGUE_PROJECT:root,FUGUE_DESKTOP_TEST:'1',CODEX_HOME:path.join(tmp,'account')}
  })
  page=await app.firstWindow()
  const errors=[]
  page.on('pageerror',err=>errors.push(err.stack))
  page.setDefaultTimeout(12000)
  await page.locator('.recentTask[data-run="'+run.id+'"]').first().click()
  const buttons=page.locator('[data-merge-base-label]:visible')
  const quick=page.locator('#panel .changeMergeBtn')
  const side=page.locator('#sideReviewPane .mergeSlot button')
  if(empty){
    const complete=page.locator('#panel [aria-label="确认完成"]')
    await complete.waitFor()
    assert.equal(await buttons.count(),0)
    assert.equal(await complete.innerText(),'保存结果并完成')
    await complete.click()
    await complete.waitFor({state:'detached'})
    assert.equal(git('rev-list','--count','HEAD'),'1')
    console.log('Electron completion without a commit passed')
  }else{
    await quick.waitFor()
    assert.equal(await buttons.count(),1)
    assert.equal(await quick.innerText(),'合并到 main 并完成')
    assert.equal(await page.locator('#panel .composerModel').innerText(),'GPT-6.3-Astra')
    if(process.env.FUGUE_JOURNEY_DIR){
      await page.locator('#panel .drawerFollowup').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'composer-astra.png'),scale:'css'})
    }
    if(partial){
      await page.locator('.changeReviewBtn').click()
      await side.waitFor()
      assert.equal(await buttons.count(),1)
      await page.locator('.reviewSelectToggle').click()
      assert(await side.isDisabled()&&await quick.isDisabled())
      await page.locator('.reviewFileCheck[aria-label="选择合并 first.txt"]').check()
      assert.equal(await side.textContent(),'合并所选 1/2 个文件')
      await side.click()
      await page.locator('dialog[open]').getByText('取消',{exact:true}).click()
      assert.equal(git('rev-list','--count','HEAD'),'1')
      await page.locator('#close').click()
      await quick.waitFor()
      assert.equal(await quick.innerText(),'合并所选 1/2 个文件')
    }
    await quick.click()
    if(partial)await page.locator('dialog[open]').getByText('合并所选并完成',{exact:true}).click()
    await page.locator('.changeSummaryInfo').filter({hasText:'已完成'}).waitFor()
    assert.equal(await buttons.count(),0)
    assert.equal(await page.locator('#panel [aria-label="确认完成"]').count(),0)
    assert.equal(git('rev-list','--count','HEAD'),'2')
    assert.equal(git('diff','--name-only','HEAD~1','HEAD'),partial?'first.txt':'first.txt\nsecond.txt')
    console.log('Electron merge passed',partial?'selected only':'all')
  }
  assert.deepEqual(errors,[])
}catch(error){
  if(page)console.error((await page.locator('body').innerText()).slice(-520))
  throw error
}finally{
  if(app)await app.close()
  if(path.dirname(tmp)===fs.realpathSync(os.tmpdir())&&path.basename(tmp).startsWith('fugue-merge-ui-'))
    await fs.promises.rm(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:150})
}
