import { _electron } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import {withAuditPage} from '../lib/preview-sessions.mjs'

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-offline-'))
const main=path.join(dir,'main.cjs')
const controller=path.resolve(process.env.FUGUE_PREVIEW_MODULE||'desktop/preview.cjs')
fs.writeFileSync(main,"const {app}=require('electron');app.on('window-all-closed',()=>{});globalThis.preview=require("+JSON.stringify(controller)+")(()=>null)")
fs.writeFileSync(path.join(dir,'index.html'),`<meta charset="utf-8"><input id="task"><button id="add" onclick="localStorage.setItem('task',task.value);show()">添加</button><p></p><script>function show(){document.querySelector('p').textContent=localStorage.getItem('task')||''}show()</script>`)
const app=await _electron.launch({executablePath:path.resolve('node_modules/electron/dist/electron.exe'),args:[main,'--user-data-dir='+path.join(dir,'profile')]})
try{
  const check=async(widths,steps)=>withAuditPage(dir,['index.html'],url=>app.evaluate(async({app},msg)=>{
    await app.whenReady()
    return new Promise(resolve=>globalThis.preview.message(msg,{postMessage:({result,error})=>resolve({error,rows:result?.results.map(({png,...row})=>row)})}))
  },{type:'preview-audit',url,steps,widths,request:crypto.randomUUID()}))
  for(const widths of [[1280,375,320],[390,411,768,640,344,1280]]){
    const result=await check(widths,[{action:'read'},{action:'type',selector:'#task',text:'读书'},{action:'click',selector:'#add'},{action:'reload'},{action:'read'}])
    assert.ifError(result.error)
    assert.deepEqual(result.rows.map(row=>row.width),widths)
    for(const row of result.rows){
      assert.equal(row.ok,true)
      assert.doesNotMatch(row.observed.snapshots[0].text,/读书/)
      assert.match(row.observed.snapshots[1].text,/读书/)
    }
    console.log(widths,'isolated input, click and reload passed')
  }
}finally{
  await app.close()
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:5})
}
