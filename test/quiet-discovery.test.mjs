import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import cp from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'

test('Windows discovery uses cached misses and manual PATH refresh without PowerShell',{skip:process.platform!=='win32'},async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-discovery-'))
  const bin=path.join(home,'新安装','bin')
  const pkg='OpenAI.Codex_26.1.2.0_x64__2p2nqsd0c76g0'
  const store=path.join(home,'WindowsApps',pkg,'app','resources','codex.exe')
  const calls=[]
  const overrides={PATH:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,ProgramFiles:home}
  const prior={...process.env}
  Object.assign(process.env,overrides)
  t.after(()=>{
    t.mock.restoreAll()
    syncBuiltinESMExports()
    for(const k of Object.keys(overrides))if(prior[k]===undefined)delete process.env[k];else process.env[k]=prior[k]
    fs.rmSync(home,{recursive:true,force:true})
  })
  t.mock.method(os,'homedir',()=>home)
  const list=fs.readdirSync
  t.mock.method(fs,'readdirSync',(dir,...args)=>{
    if(dir===path.join(home,'WindowsApps'))throw Error('EPERM')
    return list(dir,...args)
  })
  t.mock.method(cp,'spawnSync',(file,args,options)=>{
    calls.push({file,args,options})
    return {status:0,stdout:Buffer.from('HKCU\\Packages\\'+pkg+'\r\n')}
  })
  t.mock.method(cp,'execFile',(file,args,options,cb)=>{
    calls.push({file,args,options})
    queueMicrotask(()=>cb(null,Buffer.from('    Path    REG_EXPAND_SZ    '+bin+'\r\n')))
  })
  syncBuiltinESMExports()
  const {refreshSearchPath,checkAgent}=await import('../lib/agents.mjs?quiet')
  fs.mkdirSync(path.dirname(store),{recursive:true})
  fs.writeFileSync(store,'')
  fs.mkdirSync(bin,{recursive:true})
  for(let i=0;i<10;i++){
    await refreshSearchPath()
    assert.equal(checkAgent('codex',{}).file,store)
  }
  assert.equal(calls.length,1)
  assert.equal(checkAgent('claude',{}).available,false)
  const cli=path.join(bin,'claude.exe')
  fs.writeFileSync(cli,'')
  assert.equal(checkAgent('claude',{}).available,false)
  await Promise.all([refreshSearchPath(true),refreshSearchPath(true)])
  assert.equal(checkAgent('claude',{}).file,cli)
  assert.equal(calls.length,3)
  for(const {file,args,options} of calls){
    assert.equal(path.basename(file),'reg.exe')
    assert.equal(args[0],'query')
    assert.equal(options.windowsHide,true)
  }
})
