import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {_electron} from 'playwright-core'
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-repro-'))
const root=path.join(tmp,'启动项目'),home=path.join(tmp,'settings'),target=path.join(tmp,'测试2')
for(const dir of [home,root])fs.mkdirSync(dir)
const source=process.argv.includes('--source')
const app=await _electron.launch({executablePath:path.resolve(source?'node_modules/electron/dist/electron.exe':'out/Fugue/Fugue.exe'),args:[...(source?[process.cwd()]:[]),'--user-data-dir='+path.join(tmp,'profile')],env:{...process.env,FUGUE_HOME:home,FUGUE_PROJECT:root,FUGUE_DESKTOP_TEST:'1'}})
try{
 const page=await app.firstWindow()
 await page.locator('#quick').waitFor()
 const post=(endpoint,data)=>page.evaluate(async({endpoint,data})=>{
    const res=await fetch('/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Fugue-Token':document.querySelector('meta[name=token]').content},body:JSON.stringify(data)})
    const out=await res.json()
    return {status:res.status,root:out.root,error:out.error}
 },{endpoint,data})
 const create=()=>post('new-project',{root,parent:tmp,name:'测试2'})
 assert.equal((await create()).status,200)
 const file=path.join(target,'PLAN.md')
 fs.writeFileSync(file,'# 原有任务\n')
 assert.equal((await post('register',{root,path:target})).status,200)
 assert.equal(fs.readFileSync(file,'utf8'),'# 原有任务\n')
 assert.equal((await post('project-list',{root,target,operation:'remove'})).status,200)
 fs.renameSync(target,path.join(tmp,'旧目录'))
 assert.equal((await create()).status,200)
 assert.equal(fs.readFileSync(file,'utf8'),'# 测试2\n\n')
 assert.ok(fs.existsSync(path.join(target,'.agent-runs','runs')))
 assert.ok(fs.existsSync(path.join(target,'.agent-runs','server.lock')))
 assert.equal((await post('state',{root:target})).status,200)
 assert.equal(fs.readFileSync(path.join(tmp,'旧目录','PLAN.md'),'utf8'),'# 原有任务\n')
 console.log('Same-path project recreation, state and existing plan preservation passed.')
}finally{
 await app.close()
 if(path.dirname(tmp)===fs.realpathSync(os.tmpdir())&&path.basename(tmp).startsWith('fugue-repro-'))
   fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:300})
}
