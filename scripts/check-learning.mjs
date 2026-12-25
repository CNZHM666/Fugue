import { _electron } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'

const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-test-learning-')))
const root=path.join(tmp,'Sample'),home=path.join(tmp,'home'),profileDir=path.join(tmp,'second')
for(const dir of [root,home,profileDir])fs.mkdirSync(dir)
const agent=path.join(tmp,'agent.cjs')
const save=(name,value)=>fs.writeFileSync(path.join(home,name+'.json'),JSON.stringify(value))
const load=name=>JSON.parse(fs.readFileSync(path.join(home,name+'.json'),'utf8'))
const cmd={command:process.execPath,args:[agent],protocol:'codex',transport:'exec',models:['mini','standard']}
save('agents',{codex:cmd,'codex-second':{...cmd,profileDir,label:'Codex · 工作账号'}})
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
  "let text='';process.stdin.on('data',b=>text+=b);process.stdin.on('end',()=>{",
  "if(!text.includes('待办'))return",
  "fs.appendFileSync("+JSON.stringify(path.join(tmp,'calls'))+",JSON.stringify({profile:process.env.CODEX_HOME,args:process.argv.slice(2)})+'\\n')",

  "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已经完成页面'}}))",
  "console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:500,output_tokens:80,total_tokens:580}}))})}"
].join('\n'))
const errors=[]
let app,page
const shot=async name=>{if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'delivery-'+name+'.png')})}
try{
  async function launch(){
    app=await _electron.launch({
      executablePath:process.env.FUGUE_CHECK_EXE||path.resolve('node_modules','electron','dist','electron.exe'),
      args:[...(process.env.FUGUE_CHECK_EXE?[]:[process.cwd()]),'--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--user-data-dir='+path.join(tmp,'profile')],
      env:{...process.env,FUGUE_HOME:home,FUGUE_PROJECT:root,FUGUE_DESKTOP_TEST:'1',CODEX_HOME:path.join(tmp,'default')}
    })
    page=await app.firstWindow()
    page.on('pageerror',e=>errors.push(e.stack))
    page.on('response',async r=>{if(!r.ok()&&r.status()>=400)console.error(new URL(r.url()).pathname,await r.text().catch(()=>''))})
    page.setDefaultTimeout(8000)
    await page.locator('#quick').waitFor()
  }
  await launch()
  const click=selector=>page.locator(selector).first().click()
  const dir=path.join(root,'.agent-runs','runs')
  const readRuns=()=>fs.existsSync(dir)?fs.readdirSync(dir).flatMap(id=>{
    const file=path.join(dir,id,'run.json')
    return fs.existsSync(file)?[JSON.parse(fs.readFileSync(file,'utf8'))]:[]
  }):[]
  const call=(endpoint,data={})=>page.evaluate(async ({root,endpoint,data})=>{
    const response=await fetch('/'+endpoint,{method:'POST',headers:{
      'Content-Type':'application/json','X-Fugue-Token':document.querySelector('meta[name=token]').content
    },body:JSON.stringify({root,...data})})
    const result=await response.json()
    if(!response.ok)throw Error(result.error)
    return result
  },{root,endpoint,data})
  async function finish(n){
    let run
    for(let i=0;i<130;i++){
      const runs=readRuns()
      if(runs.length===n){
        run=runs.sort((a,b)=>b.created-a.created)[0]
        if(run.status==='completed')return run
        if(run?.status==='review_ready'&&run.steps[0].modern)break
        if(['failed','blocked'].includes(run?.status))throw Error(run.error)
      }
      await page.waitForTimeout(120)
    }
    assert.equal(run?.status,'review_ready',JSON.stringify(readRuns().map(x=>[x.status,x.error])))
    const review=await call('detail',{id:run.id,diff:true})
    if(review.status==='completed')return readRuns().find(r=>r.id===run.id)
    assert.equal(review.status,'review_ready',JSON.stringify([review.error,readRuns().map(r=>[r.status,r.error])]))
    assert.equal(review.files.length,0)
    assert(review.reviewTree)
    await call('action',{id:run.id,action:'complete',revision:review.reviewTree})
    return run
  }
  await click('#chooseModel')
  await click('#dispatchOptions [data-launch=direct]')
  const manual=page.locator('#followupModelMenu:popover-open')
  await manual.locator('.modelPickBtn').filter({hasText:/mini/i}).first().click()
  await page.locator('#chooseModel').filter({hasText:/mini/i}).waitFor()
  await page.fill('#quick','优化待办页面按钮颜色')
  await click('#inbox .send')
  const first=await finish(1)
  assert.equal(first.learning.topic,'ui')
  assert.equal(first.snapshots[0].choice.model,'mini')
  assert(['manual','override'].includes(first.snapshots[0].choice.source))
  await click('#consoleTab')
  await page.fill('#quick','优化待办页面按钮圆角')
  await click('#inbox .send')
  const next=await finish(2)
  assert.equal(next.snapshots[0].choice,undefined)
  for(let i=3;i<=6;i++){
    await call('start',{task:'@codex:mini~high 优化待办页面侧边栏 '+i,choice:'explicit',requestId:crypto.randomUUID()})
    await finish(i)
    const state=await call('state')
    assert.equal(state.learningReport.examples,i-1)
    const rule=state.learning.find(x=>x.kind==='model')
    if(i===3)assert.equal(rule,undefined)
    else{assert.equal(rule.count,i-1);assert.equal(rule.strong,i===6)}
  }
  await app.close()
  await launch()
  assert.equal((await call('state')).learningReport.examples,5)
  const resources=(await call('scheduling',{owner:'codex'})).resources
  assert(resources.some(r=>r.learning.some(x=>x.kind==='model'&&x.strong)))
  const other=path.join(tmp,'Another')
  fs.mkdirSync(other)
  const secondProject=(await call('register',{path:other})).root
  const shared=async()=>((await call('state',{root:secondProject})).learning.find(x=>x.kind==='model'))
  assert.equal((await shared()).cross,true)
  const stateBefore=await call('state')
  const title='调整待办页面按钮样式'
  const route=()=>call('workflow',{op:'route-goal',title,steps:[{title}],smart:true,assignment:'@codex',mode:'balanced',pool:['codex'],revision:stateBefore.plan.revision})
  const plan=await route()
  assert.equal(plan.hints[0].habit,true)
  assert.match(plan.hints[0].reason,/同类任务手动选择/)
  await call('dispatch-preferences',{patch:{exclusion:{key:'codex:mini',exclude:true}}})
  assert.match((await route()).hints[0].token,/^@codex:standard/)
  await call('dispatch-preferences',{patch:{exclusion:{key:'codex:mini',exclude:false}}})
  const submitPlan=async manual=>{
    const hint={...plan.hints[0],...(manual?{choice:'override'}:{})}
    delete hint.taskId
    const created=await call('workflow',{op:'goal',title,assignment:'@codex',mode:'balanced',smart:true,
      pool:['codex'],steps:[{title,assignment:manual?'@codex:standard':hint.token,hint,dynamic:!manual}],
      acceptance:['说明本次结果'],revision:(await call('state')).plan.revision})
    await call('auto',{lines:[created.line],revision:created.revision})
    return finish(manual?8:7)
  }
  const automatic=await submitPlan(false)
  assert.equal(automatic.snapshots[0].selection,'automatic')
  assert.equal(automatic.snapshots[0].decision.habit,true)
  assert.equal((await call('state')).learningReport.used,1)
  const override=await submitPlan(true)
  assert.equal(override.snapshots[0].choice.source,'override')
  assert.equal(override.snapshots[0].choice.model,'standard')
  assert.equal((await call('state')).learningReport.examples,6)
  await click('#settingsToggle')
  await click('[data-tab=routing]')
  await click('#routingLearning summary')
  await page.locator('.habitRow').first().waitFor()
  const row=page.locator('.habitRow').filter({hasText:/mini/i}).first()
  await row.scrollIntoViewIfNeeded()
  await shot('learning')
  await row.locator('select').selectOption('pin')
  await row.getByText(/已固定/).waitFor()
  await row.locator('select').selectOption('local')
  await row.getByText(/仅当前项目/).waitFor()
  assert.equal(await shared(),undefined)
  await row.locator('select').selectOption('mute')
  await row.getByText(/已暂停/).waitFor()
  const rule=(await call('state')).learning.find(x=>x.kind==='model')
  assert(rule.muted&&rule.local&&rule.pinned)
  await row.locator('select').selectOption('forget')
  await page.waitForFunction(()=>!document.querySelector('.habitRow')?.innerText.includes('已固定'))
  assert(!(await call('state')).learning.some(x=>x.kind==='model'))
  await click('#learn-choices')
  await page.locator('#learn-choices[aria-checked=false]').waitFor()
  assert.equal((await call('state')).learning.length,0)
  await call('start',{task:'@codex:mini~high 调整待办界面布局',choice:'explicit',requestId:crypto.randomUUID()})
  const paused=await finish(9)
  assert.equal(paused.learning,undefined)
  assert.equal(paused.snapshots[0].choice,undefined)
  await click('#learn-choices')
  await page.locator('#learn-choices[aria-checked=true]').waitFor()
  await page.evaluate(()=>{window.confirm=()=>true})
  await click('#routingForget')
  await page.locator('.habitRow').first().waitFor({state:'hidden'})
  const state=await call('state')
  assert.equal(state.learningReport.examples,0)
  assert.equal(readRuns().length,9)
  assert.deepEqual(errors,[])
  console.log('Electron learning checks passed: real picker, reuse, 3/5, restart, smart routing, overrides, project scope, pause and reset')
}catch(e){
  console.error(errors)
  if(page){console.error((await page.locator('body').innerText()).slice(-700));await shot('learning-failure')}
  throw e
}finally{
  if(app)await app.close()
  if(path.dirname(tmp)===fs.realpathSync(os.tmpdir())&&path.basename(tmp).startsWith('fugue-test-learning-'))
    await fs.promises.rm(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100}).catch(e=>console.warn(e.message))
}
