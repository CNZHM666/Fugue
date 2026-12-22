// Exercise the installed updater without a GitHub upload, user projects or real CLIs.
import { _electron } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
const version=JSON.parse(fs.readFileSync('package.json')).version
const asset='Fugue-'+version+'-full.nupkg'
const file=path.resolve('out','updates',asset)
const url='https://github.com/CNZHM666/Fugue/releases/download/v'+version+'/'+asset
const release={tag_name:'v'+version,assets:[{name:asset,browser_download_url:url,size:fs.statSync(file).size,
  digest:'sha256:'+createHash('sha256').update(fs.readFileSync(file)).digest('hex')}]}
const [maj,min,pat]=version.split('.').map(Number)
const previous=pat>0?`${maj}.${min}.${pat-1}`:min>0?`${maj}.${min-1}.99`:`${Math.max(0,maj-1)}.99.99`
async function scenario(fail){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-upgrade-test-'))
  const old=path.join(dir,'app-'+previous)
  const home=path.join(dir,'settings'),root=path.join(dir,'project'),profile=path.join(dir,'electron')
  const result=path.join(dir,'result')
  for(const folder of [home,root,profile,path.join(root,'.agent-runs')])fs.mkdirSync(folder)
  fs.writeFileSync(path.join(dir,'Update.exe'),'test fixture')
  const files=[
    [path.join(root,'PLAN.md'),'- preserve project\n'],
    [path.join(root,'.agent-runs','goal-draft.json'),JSON.stringify({title:'preserve',assignment:'@codex',steps:[{title:'test step'}]})],
    [path.join(home,'appearance.json'),'{"theme":"dark"}'],
    [path.join(home,'agents.json'),JSON.stringify(Object.fromEntries(['codex','claude','antigravity','pi','opencode'].map(a=>[a,path.join(dir,'absent.exe')])))]
  ]
  for(const [p,body] of files)fs.writeFileSync(p,body)
  fs.cpSync(path.resolve('out/Fugue'),old,{recursive:true})
  const pkg=path.join(old,'resources','app','package.json')
  fs.writeFileSync(pkg,JSON.stringify({...JSON.parse(fs.readFileSync(pkg)),version:previous}))
  const main='resources/app/desktop/main.cjs'
  const add=(file,prefix)=>fs.writeFileSync(file,prefix+'\n'+fs.readFileSync(file,'utf8'))
  const isolated="require('electron').app.setPath('userData',"+JSON.stringify(profile)+");"
  add(path.join(old,main),isolated+
    "if(process.env.FUGUE_ROLLED_BACK){require('fs').writeFileSync("+JSON.stringify(result)+",'rollback');process.exit(0)};"+
    "global.fetch=async url=>{if(url==="+JSON.stringify(url)+")return {ok:true,url,body:require('fs').createReadStream("+JSON.stringify(file)+")};"+
    "if(url==='https://api.github.com/repos/CNZHM666/Fugue/releases/latest')return {ok:true,json:async()=>("+JSON.stringify(release)+")};throw Error('Unexpected fetch')};")
  const app=await _electron.launch({executablePath:path.join(old,'Fugue.exe'),args:['--user-data-dir='+profile],
    env:{...process.env,FUGUE_HOME:home,FUGUE_PROJECT:root},timeout:20000})
  try{
    const page=await app.firstWindow()
    await page.locator('#planDesk').getByText('test step',{exact:true}).first().waitFor({timeout:20000})
    await page.locator('#settingsToggle').click({timeout:15000})
    await page.locator('#preferences [data-tab=general]').click({timeout:10000})
    // Opening a legacy draft normalizes missing IDs and defaults before update.
    // Check its user content, then require a byte-for-byte match across restart.
    const draft=files.find(([name])=>name.endsWith('goal-draft.json'))
    const expected=JSON.parse(draft[1])
    const saved=fs.readFileSync(draft[0],'utf8')
    const loaded=JSON.parse(saved)
    assert.equal(loaded.title,expected.title)
    assert.equal(loaded.assignment,expected.assignment)
    assert.deepEqual(loaded.steps.map(s=>s.title),expected.steps.map(s=>s.title))
    draft[1]=saved
    const btn=page.locator('#checkUpdates')
    await btn.click()
    await page.locator('#checkUpdates').filter({hasText:'重启并更新'}).waitFor({timeout:60000}).catch(async e=>{
      console.error(await page.locator('#toast').textContent());throw e
    })
    const txn=path.join(dir,fs.readdirSync(dir).find(n=>n.startsWith('.fugue-update-')))
    const next=path.join(txn,'next',main)
    // Test-only profile isolation and exit hooks, applied after download verification.
    add(next,isolated+(fail?"process.exit(1);":
      "const finished=setInterval(()=>{if(require('fs').existsSync(process.env.TEST_HEALTH||"+JSON.stringify(path.join(txn,'healthy'))+")){clearInterval(finished);setTimeout(()=>{require('fs').writeFileSync("+JSON.stringify(result)+",'success');require('electron').app.quit()},1500)}},200);"))
    await btn.click().catch(()=>{})
    for(let i=0;i<180&&!fs.existsSync(result);i++)await delay(250)
    if(!fs.existsSync(result))console.error(fs.readdirSync(txn),fs.existsSync(path.join(txn,'update.log'))?fs.readFileSync(path.join(txn,'update.log'),'utf8'):'no log')
    assert.equal(fs.readFileSync(result,'utf8'),fail?'rollback':'success')
    assert.equal(JSON.parse(fs.readFileSync(pkg)).version,fail?previous:version)
    for(const [p,body] of files)assert.equal(fs.readFileSync(p,'utf8'),body)
    const backupRoot=path.join(home,'backups')
    assert.ok(fs.existsSync(path.join(backupRoot,fs.readdirSync(backupRoot)[0],'manifest.json')))
    console.log(fail?'Startup failure rolled back':'Upgrade passed',previous,version,'configuration, project and draft intact')
    await delay(1200)
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:300})
  }catch(e){
    console.error('Retained isolated test folder',dir)
    await app.windows()[0]?.screenshot({path:path.join(dir,'failure.png')}).catch(()=>{})
    await app.close().catch(()=>{})
    throw e
  }
}
await scenario(true)
await scenario(false)
