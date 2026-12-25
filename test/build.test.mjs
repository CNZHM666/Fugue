import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {prepareBuild,collectBuild,saveArtifact,legacyBuild} from '../lib/build.mjs'
import {hideGeneratedDiff} from '../lib/build-files.mjs'
import {setupFolder,folderChanges} from '../lib/folder.mjs'
import {changes} from '../lib/git.mjs'
import {codexStream} from '../lib/codex-stream.mjs'

function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-build-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const record=path.join(root,'.agent-runs','runs','demo','run.json')
  fs.mkdirSync(path.dirname(record),{recursive:true})
  fs.writeFileSync(path.join(root,'main.py'),'source')
  return {root,r:{record,id:'demo',cwd:root}}
}
function noise(cwd){
  for(const name of ['.venv-build/lib/module.py','app/node_modules/npm/file.js','sandbox/pyvenv.cfg','sandbox/bin/pip','__pycache__/foo.pyc','build/app/PYZ-00.pyz']){
    fs.mkdirSync(path.dirname(path.join(cwd,name)),{recursive:true})
    fs.writeFileSync(path.join(cwd,name),'ignore')
  }
  fs.writeFileSync(path.join(cwd,'main.py'),'edited')
}
test('Git 隔离构建依赖并保留已跟踪文件',t=>{
  const {root,r}=fixture(t)
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  git('init','-q')
  git('add','main.py')
  r.base=git('write-tree')
  noise(root)
  assert.deepEqual(changes(r).files,['main.py'])
})
test('普通文件夹隔离依赖并验证、导出新产物',t=>{
  const {root,r}=fixture(t)
  r.folder=true
  setupFolder(root,r)
  noise(r.cwd)
  assert.deepEqual(folderChanges(r).files,['main.py'])
  assert.equal(prepareBuild(r,{},'优化打包脚本'),undefined)
  assert.equal(prepareBuild(r,{readOnly:true},'完成打包'),undefined)
  const env=prepareBuild(r,{},'帮我完成 exe 打包')
  assert.deepEqual(prepareBuild(r,{},'继续'),env)
  assert.match(collectBuild(r),/EXE/)
  const file=path.join(env.FUGUE_OUTPUT_DIR,'app.exe')
  fs.writeFileSync(file,'broken')
  assert.match(collectBuild(r),/EXE/)
  const pe=Buffer.alloc(256)
  pe.write('MZ')
  pe.writeUInt32LE(80,60)
  pe.write('PE',80)
  fs.writeFileSync(file,pe)
  assert.equal(collectBuild(r),undefined)
  assert.deepEqual(folderChanges(r).files,['main.py'])
  const sha=r.artifacts[0].sha
  assert.equal(saveArtifact(root,r,sha),'app.exe')
  assert.equal(saveArtifact(root,r,sha),'app.exe')
  fs.writeFileSync(path.join(root,'out','app.exe'),'prior')
  assert.throws(()=>saveArtifact(root,r,sha),/同名/)
  assert.match(saveArtifact(root,r,sha,true),/^app-[a-f0-9]+\.exe$/)
  assert.equal(fs.readFileSync(path.join(root,'out','app.exe'),'utf8'),'prior')
  fs.writeFileSync(path.join(path.dirname(r.record),'artifacts',sha),'changed')
  assert.throws(()=>saveArtifact(root,r,sha),/变化/)
})
test('未生成产物的旧任务可恢复，保留真实源文件差异',()=>{
  const r={folder:true,title:'帮我完成打包',status:'review_ready',files:['.venv-build/lib/a.py'],steps:[{last:'新 exe 尚未生成'}]}
  assert.ok(legacyBuild(r))
  const src='diff --git a/main.py b/main.py\n+added\n'
  assert.equal(hideGeneratedDiff('diff --git a/.venv-build/a b/.venv-build/a\n+ignore\n'+src),src)
  r.files.push('main.py')
  assert.ok(!legacyBuild(r))
})
test('Codex 仅允许本轮单次审批，拒绝跨会话和过期请求',()=>{
  const sent=[],events=[]
  const rpc=codexStream({interactiveApproval:true,send:x=>sent.push(x),event:(k,v)=>events.push([k,v]),close(){}})
  rpc.receive({id:1,result:{}})
  assert.equal(sent.at(-1).params.approvalPolicy,'on-request')
  rpc.receive({id:2,result:{thread:{id:'t'}}})
  rpc.receive({id:3,result:{turn:{id:'a'}}})
  const request=(id,threadId)=>rpc.receive({method:'item/commandExecution/requestApproval',id,params:{command:'pip install -r requirements.txt',threadId,turnId:'a'}})
  request(4,'wrong')
  assert.equal(sent.at(-1).result.decision,'decline')
  request(5,'t')
  request(6,'t')
  assert.equal(events.at(-1)[1].id,5)
  rpc.decide(5,true)
  assert.equal(sent.at(-1).result.decision,'accept')
  assert.throws(()=>rpc.decide(5,true))
  rpc.decide(6,false)
  assert.deepEqual(events.at(-1),['approval',null])
  rpc.ended()
})

import {approvalRule} from '../lib/approval.mjs'
test('会话授权只在工具提供此选项时可用，项目规则不能模糊匹配',()=>{
  const sent=[]
  const rpc=codexStream({interactiveApproval:true,send:x=>sent.push(x),event(){},close(){}})
  rpc.receive({id:1,result:{}})
  rpc.receive({id:2,result:{thread:{id:'t'}}})
  rpc.receive({id:3,result:{turn:{id:'a'}}})
  const params={threadId:'t',turnId:'a',command:'python --version',availableDecisions:['accept','acceptForSession']}
  rpc.receive({id:4,method:'item/commandExecution/requestApproval',params})
  rpc.decide(4,'session')
  assert.equal(sent.at(-1).result.decision,'acceptForSession')
  rpc.ended()
  const a={host:'pypi.org',protocol:'https'}
  const rule=approvalRule(a,'cwd','codex','first')
  assert.ok(rule)
  assert.equal(approvalRule(a,'cwd','codex'),undefined)
  assert.notEqual(rule,approvalRule(a,'cwd','codex','second'))
  assert.notEqual(rule,approvalRule(a,'cwd','other','first'))
  assert.notEqual(rule,JSON.stringify(['codex','https','pypi.org']))
  assert.notEqual(rule,approvalRule({...a,host:'pypi.org.example'},'cwd','codex','first'))
  assert.equal(approvalRule({command:'python --version && other',cwd:'cwd'},'cwd','codex','first'),undefined)
})
