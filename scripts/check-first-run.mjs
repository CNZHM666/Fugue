// Start the packaged app with an isolated profile and no developer tools on PATH.
import {agentNames} from '../lib/agents.mjs'
import {_electron} from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'

assert.equal(process.platform,'win32')
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-first-')))
const root=path.join(dir,'中文 项目 A'),profile=path.join(dir,'用户 甲')
const system=process.env.SystemRoot
const env={SystemRoot:system,windir:system,ComSpec:process.env.ComSpec,PATHEXT:process.env.PATHEXT,
  Path:path.join(system,'System32')+';'+system,TMP:dir,TEMP:dir,USERPROFILE:profile,HOME:profile,
  APPDATA:path.join(profile,'Roaming'),LOCALAPPDATA:path.join(profile,'Local'),
  FUGUE_HOME:path.join(profile,'Fugue'),CODEX_HOME:path.join(profile,'agent'),FUGUE_PROJECT:root,FUGUE_DESKTOP_TEST:'1'}
for(const folder of [root,env.APPDATA,env.LOCALAPPDATA,env.FUGUE_HOME,env.CODEX_HOME])fs.mkdirSync(folder,{recursive:true})
// Windows can discover Store apps even without PATH. Keep all probes inside the fixture.
fs.writeFileSync(path.join(env.FUGUE_HOME,'agents.json'),JSON.stringify(
  Object.fromEntries(agentNames().map(name=>[name,path.join(dir,'missing',name+'.exe')]))))
const files={'.env':'PRIVATE_MARKER=private-fixture','保留 文件.txt':'未跟踪的文本','FUGUE.md':'保留项目说明'}
for(const [file,body] of Object.entries(files))fs.writeFileSync(path.join(root,file),body)
const errors=[]
try{
  for(const command of ['node','git','codex','claude','agy','pi','opencode']){
    assert.equal(spawnSync(path.join(system,'System32','where.exe'),[command],{cwd:dir,env,windowsHide:true}).status,1,command)
  }
  for(const pass of ['first launch','restart']){
    const app=await _electron.launch({executablePath:process.env.FUGUE_CHECK_EXE||path.resolve('out/Fugue/Fugue.exe'),
      cwd:dir,args:['--user-data-dir='+path.join(profile,'electron')],env})
    try{
      const page=await app.firstWindow()
      page.setDefaultTimeout(15000)
      page.on('pageerror',e=>errors.push(e.message))
      await page.locator('#quick:visible').waitFor()
      assert.match(await page.locator('body').innerText(),/中文 项目 A/)
      assert.doesNotMatch(await page.locator('body').innerText(),/private-fixture/)
      await page.locator('#usageEntry').click()
      await page.locator('#usagePage:not([hidden])').waitFor()
      const row=page.locator('.catalogRow[data-missing=codex]')
      await row.waitFor({state:'attached'})
      if(!await row.isVisible())await page.locator('.accountCatalog summary').click()
      await row.locator('button').first().waitFor()
      assert.match(await row.innerText(),/未检测到本地 CLI/)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      assert.deepEqual(errors,[])
      console.log(pass,'passed, missing CLI guidance visible')
    }catch(error){console.error(error);throw error}finally{await app.close()}
    for(const [file,body] of Object.entries(files))assert.equal(fs.readFileSync(path.join(root,file),'utf8'),body)
  }
}finally{await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:12,retryDelay:350})}
