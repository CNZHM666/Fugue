import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {git} from '../lib/git.mjs'
import {gitCommand,gitPanel,gitSelection} from '../lib/side-git.mjs'
import {Scheduler,preferredAccount,accountFamily} from '../lib/scheduler.mjs'
test('selected git paths, partial staging, history, local sync',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fg-test-'))
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
  const root=path.join(tmp,'repo')
  fs.mkdirSync(root)
  const run=(...args)=>git(root,args)
  run('init','-b','main')
  run('config','user.email','local@example.invalid')
  run('config','user.name','Test')
  const write=(file,text)=>fs.writeFileSync(path.join(root,file),text)
  const a='文件 [1].txt'
  write(a,'one')
  write('other','two')
  run('add','other')
  const b={paths:[a],sha:'',message:'first'}
  const before=run('count-objects','-v')
  assert.match(gitSelection(root,b),/\+one/)
  assert.equal(run('count-objects','-v'),before)
  gitSelection(root,b,true)
  assert.equal(run('ls-tree','--name-only','HEAD'),a)
  assert.equal(run('diff','--cached','--name-only'),'other')
  write('other','third')
  write(a,'new')
  const panel=gitPanel(root)
  assert.deepEqual(panel.lines,{add:2,del:1,partial:false})
  assert.deepEqual(panel.changes.find(f=>f.path===a).lines,{add:1,del:1})
  b.sha=panel.sha
  assert.match(gitSelection(root,{...b,branch:'main'}),/\+new/)
  assert.throws(()=>gitSelection(root,{...b,branch:'other'},true))
  assert.throws(()=>gitSelection(root,{...b,paths:['other']},true))
  assert.throws(()=>gitSelection(root,{...b,paths:[]},true))
  gitSelection(root,{...b,message:'new subject'},true)
  assert.equal(run('show',':other'),'two')
  assert.equal(gitPanel(root,{query:'first'}).commits.length,1)
  const act=(action,name)=>gitCommand(root,{...gitPanel(root),action,name})
  await assert.rejects(act('create','feature'))
  run('add','other')
  run('commit','-m','third')
  await act('create','feature')
  assert.equal(gitPanel(root).branch,'feature')
  await act('switch','main')
  const remote=path.join(tmp,'remote.git')
  run('init','--bare',remote)
  run('remote','add','origin',remote)
  run('push','-u','origin','main')
  fs.unlinkSync(path.join(root,a))
  gitSelection(root,{...b,sha:gitPanel(root).sha},true)
  assert.equal(gitPanel(root).ahead,1)
  for(const action of ['push','fetch','pull'])await act(action)
  assert.equal(gitPanel(root).ahead,0)
})
test('account preference respects region, model, effort, shared limits and opt-in',()=>{
  const commands={a:{protocol:'codex'},b:{protocol:'codex'},c:{protocol:'codebuddy',region:'intl'}}
  assert.notEqual(accountFamily('c',commands),accountFamily('codebuddy',commands))
  const rows=['a','b','c'].map((id,i)=>({token:'@'+id+':m',model:'m',remaining:10+40*i,efforts:['high']}))
  const pick=(prefs,fail)=>preferredAccount('@a:m~high',rows,{accountPolicy:{codex:prefs}},commands,fail)
  assert.equal(pick(),'@a:m~high')
  assert.equal(pick({default:'b'}),'@b:m~high')
  assert.equal(pick({auto:true}),'@b:m~high')
  assert.equal(pick(undefined,true),'@b:m~high')
  rows[1].shared=['a']
  assert.equal(pick({auto:true}),'@a:m~high')
  rows[1].shared=[]
  rows[1].efforts=[]
  assert.equal(pick({auto:true}),'@a:m~high')
})

test('scheduler keeps a warm session and respects locked assignments and the confirmed pool',()=>{
  const engine={commands:{a:{protocol:'codex'},b:{protocol:'codex'}}}
  const scheduler=new Scheduler(engine,()=>({accountPolicy:{codex:{auto:true}}}))
  scheduler.resources=()=>['a','b'].map((agent,index)=>({
    agent,protocol:'codex',available:true,models:['m'],efforts:{m:['high']},
    windows:[{remaining:index?91:20,at:Date.now()}]
  }))
  const step={node:{title:'任务',meta:{}},agent:'a',model:'m',effort:'high',
    routing:{confirmed:'@a:m~high',pool:['a','b'],mode:'balanced',level:'medium'}}
  assert.equal(scheduler.select(structuredClone(step)),'@b:m~high')
  assert.equal(scheduler.select({...step,session:'warm'}),'@a:m~high')
  assert.equal(scheduler.select({...step,routing:{...step.routing,manual:true}}),'@a:m~high')
  assert.equal(scheduler.select({...step,routing:{...step.routing,pool:['a']}}),'@a:m~high')
})
