import test from 'node:test'
import assert from 'node:assert/strict'
import releases from '../desktop/releases.cjs'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import services from '../desktop/services.cjs'
import guardLogStream from '../desktop/log-stream.cjs'
import {Writable} from 'node:stream'

test('桌面日志管道断开不抛出未处理异常，其他错误仍上报',async()=>{
  const stream=new Writable({write(chunk,enc,cb){cb(Object.assign(Error('pipe closed'),{code:'EPIPE'}))}})
  guardLogStream(stream)
  const done=new Promise(resolve=>stream.once('close',resolve))
  stream.write('warning')
  await done
  assert.throws(()=>stream.emit('error',Object.assign(Error('disk full'),{code:'ENOSPC'})),/disk full/)
})
import {loginStatus} from '../lib/quotas.mjs'

test('GitHub release must be newer, stable, match the pinned repository, size and SHA256', async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-update-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const bytes=Buffer.from('simulated package')
  const name='Fugue-0.1.10-full.nupkg'
  const url='https://github.com/CNZHM666/Fugue/releases/download/v0.1.10/'+name
  const asset={name,browser_download_url:url,size:bytes.length,digest:'sha256:'+createHash('sha256').update(bytes).digest('hex')}
  const release={tag_name:'v0.1.10',assets:[asset]}
  const info=releases.releaseInfo(release,'0.1.9')
  assert.equal(info.url,url)
  assert.equal(releases.releaseInfo(release,'0.1.11'),null)
  assert.throws(()=>releases.releaseInfo({...release,prerelease:true},'0.1.9'))
  assert.throws(()=>releases.releaseInfo({...release,assets:[{...asset,browser_download_url:'https://example.org/'}]},'0.1.9'))
  const get=async()=>({ok:true,url,body:[bytes]})
  await releases.download(info,path.join(dir,'valid'),get)
  await assert.rejects(releases.download({...info,sha:'wrong'},path.join(dir,'invalid'),get))
  let busy=true,checks=0,installed=false
  const ipc={},executable=path.join(dir,'app-0.1.9','Fugue.exe')
  services.desktopServices({app:{getVersion:()=> '0.1.9'},handle:(k,f)=>ipc[k]=f,executable,platform:'win32',
    install:async pkg=>installed=pkg===info,active:()=>busy,prepare:async()=>{checks++;return info}})
  await assert.rejects(ipc.update('check'))
  busy=false
  await assert.rejects(ipc.update('check'),/Setup/)
  fs.writeFileSync(path.join(dir,'Update.exe'),'')
  await assert.rejects(ipc.update('install'))
  assert.deepEqual(await Promise.all([ipc.update('check'),ipc.update('check')]),['ready','ready'])
  assert.equal(checks,1)
  await ipc.update('install')
  assert.ok(installed)
  await assert.rejects(ipc['install-cli']('unlisted'))
})

test('CLI login probes distinguish ready, signed out and unsupported',async()=>{
  const probe=(protocol,script)=>loginStatus({cmd:process.execPath,prefix:['-e',script,'--'],protocol})
  assert.equal(await probe('codex','console.error("Logged in using ChatGPT")'),'ready')
  assert.equal(await probe('codex','console.error("Not logged in");process.exitCode=1'),'signed-out')
  assert.equal(await probe('claude','console.log(JSON.stringify({loggedIn:false}))'),'signed-out')
  assert.equal(await probe('claude','console.log("invalid")'),'unknown')
  assert.equal(await probe('unknown',''),'unknown')
})

test('worker backs up user settings and project draft without changing the original files',async t=>{
  const {execFileSync}=await import('node:child_process')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-backup-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const home=path.join(dir,'home'),root=path.join(dir,'workspace')
  fs.mkdirSync(home)
  fs.mkdirSync(path.join(root,'.agent-runs'),{recursive:true})
  const originals=[
    [path.join(home,'appearance.json'),'{"theme":"dark"}','appearance.json'],
    [path.join(root,'PLAN.md'),'- keep this task\n','0-PLAN.md'],
    [path.join(root,'.agent-runs','goal-draft.json'),'{"steps":[]}','0-goal-draft.json'],
  ]
  for(const [file,content] of originals)fs.writeFileSync(file,content)
  const script=`
    import {EventEmitter} from 'node:events'
    process.argv[2]=process.env.FUGUE_PROJECT
    const port=process.parentPort=new EventEmitter()
    port.postMessage=msg=>{
      if(msg.type==='ready')setImmediate(()=>port.emit('message',{data:{type:'prepare-update'}}))
      if(msg.type==='update-blocked')throw Error(msg.reason)
    }
    await import('./server.mjs')
  `
  execFileSync(process.execPath,['--input-type=module','-e',script],{windowsHide:true,timeout:12000,
    env:{...process.env,FUGUE_PORT:'0',FUGUE_PROJECT:root,FUGUE_HOME:home}})
  const backups=path.join(home,'backups')
  const backup=path.join(backups,fs.readdirSync(backups)[0])
  for(const [file,content,name] of originals){
    assert.equal(fs.readFileSync(file,'utf8'),content)
    assert.equal(fs.readFileSync(path.join(backup,name),'utf8'),content)
  }
})
