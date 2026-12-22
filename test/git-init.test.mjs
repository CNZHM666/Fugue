import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {git} from '../lib/git.mjs'
import {initRepository,initState,gitPanel,quickCommit} from '../lib/side-git.mjs'

test('普通文件夹可主动初始化，保留本地文件和忽略规则，不自动暂存、提交、推送或嵌套建仓',async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'init-folder-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}))
  const run=(...args)=>git(root,args)
  for(const dir of ['.agent-runs','node_modules','子目录'])fs.mkdirSync(path.join(root,dir))
  for(const file of ['.env','.env.local','.agent-runs/history.json','node_modules/a.js','PLAN.md','guide.md','子目录/a.md'])
    fs.writeFileSync(path.join(root,file),'unchanged')
  fs.writeFileSync(path.join(root,'.gitignore'),'ignored.txt\n')
  assert.equal(initState(root).canInit,true)
  assert(!fs.existsSync(path.join(root,'.git')))
  initRepository(root)
  assert.equal(run('remote'),'')
  assert.equal(run('ls-files'),'')
  assert.throws(()=>initRepository(root),/已有/)
  assert.throws(()=>initRepository(path.join(root,'子目录')),/已有仓库/)
  assert.equal(fs.readFileSync(path.join(root,'.gitignore'),'utf8'),'ignored.txt\n')
  const panel=gitPanel(root)
  assert.equal(panel.sha,'')
  assert.equal(panel.branch,'main')
  const paths=panel.changes.map(f=>f.path)
  assert.deepEqual(paths.sort(),['.gitignore','guide.md','子目录/a.md'])
  run('config','user.name','Test')
  run('config','user.email','test@example.invalid')
  const r=await quickCommit(root,{...panel,paths,scope:'all'})
  assert.equal(r.sha,run('rev-parse','HEAD'))
  assert.equal(run('remote'),'')
  assert.equal(run('show','HEAD:guide.md'),'unchanged')
})
