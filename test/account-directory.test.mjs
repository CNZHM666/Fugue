import test from 'node:test'
import assert from 'node:assert/strict'
import {accountKey,recordBinding,attribution} from '../lib/account-directory.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {rankModels} from '../lib/routing.mjs'
import {catalog,compactCatalog} from '../lib/planning.mjs'
import {accountRows,mergeReadings,getClientQuotaSnapshot,shortAccountName} from '../web/quota-ui.js'
import {accountCaption} from '../lib/account-label.mjs'

test('账号提醒与模型选择按备注和账号名显示，不重复拼接平台',()=>{
  const id='codex-3'
  const label='Codex · Codex 3'
  assert.equal(accountCaption({label}),'Codex 3')
  assert.equal(accountCaption({label:'Codex · 工作 · A',email:'a@example.com'}),'工作 · A')
  assert.equal(accountCaption({label:'Claude · 审阅'}),'审阅')
  const user={agent:id,protocol:'codex',email:'a@example.com'}
  assert.equal(shortAccountName(user,()=>label),'a@example.com')
  assert.equal(shortAccountName({...user,nickname:'开发'},()=>label),'开发')
  assert.equal(shortAccountName({...user,login:'signed-out'},()=>label),'Codex 3')
})

test('account matching requires a provider ID and respects workspace and user scope',()=>{
  const base={accountId:'acct-private-a',email:'test@example.invalid',workspaceName:'org'}
  assert.equal(accountKey({email:base.email}),'')
  assert.equal(accountKey(base),accountKey({...base,email:'TEST@example.invalid '}))
  assert.notEqual(accountKey(base),accountKey({...base,workspaceName:'other'}))
  assert.notEqual(accountKey(base),accountKey({...base,accountId:'acct-private-b'}))
  assert.notEqual(accountKey(base),accountKey({...base,email:'two@example.invalid'}))
  const directory={bindings:{}}
  const now=Date.now()
  assert.ok(recordBinding(directory,'test',accountKey(base),now))
  assert.ok(!recordBinding(directory,'test',accountKey(base),now+1))
  recordBinding(directory,'test','',now+2)
  recordBinding(directory,'test','new',now+3)
  assert.equal(attribution(directory,'test',now+1),accountKey(base))
  assert.equal(attribution(directory,'test',now+2),'')
  assert.equal(attribution(directory,'test',now+3),'new')
  assert.doesNotMatch(JSON.stringify(directory),/acct-private|example.invalid/)
})

test('aliases preserve explicit permissions, opt out together and separate on login change',()=>{
  const names=['profile-one','profile-two','profile-three']
  const commands=Object.fromEntries(names.map(id=>[id,{command:process.execPath,protocol:'codex'}]))
  let settings={pool:names,relay:{'profile-one':true,'profile-two':true}}
  const s=new Scheduler({commands,runs:new Map(),agentNames:()=>names},()=>settings,v=>settings=v)
  const read=(id,accountId,usedPercent)=>s.observe(id,{accountId,email:'sample@example.invalid',primary:{usedPercent}})
  read(names[0],'one',90);read(names[1],'one',90);read(names[2],'two',70)
  assert.deepEqual(s.members(names[0]),names.slice(0,2))
  assert.deepEqual(s.resources(names[0],true,true)[0].sharedWith,[names[1]])
  s.setRelay(names[1],false)
  assert.deepEqual(s.relayIds(),[])
  s.setRelay(names[0],true)
  assert.deepEqual(s.relayIds(),[names[0]])
  read(names[0],'three',40)
  assert.deepEqual(s.members(names[0]),[names[0]])
  assert.equal(s.resources(names[0],true,true)[1].windows[0].remaining,10)
  s.loginState(names[1],'signed-out')
  assert.equal(s.accountKey(names[1]),'')
})

test('quota grouping is stable with asynchronous readings, active aliases and sign-out',()=>{
  const rows=['a','b','c'].map((agent,i)=>({agent,protocol:'codex',email:'same',week:i+1,waiting:[{id:i}]}))
  assert.equal(accountRows(rows).length,3)
  const fresh=rows.map(r=>({...r,login:'ready',aliases:r.agent==='a'?['b']:r.agent==='b'?['a']:[]}))
  mergeReadings(rows,fresh)
  const grouped=accountRows(rows,'b')
  assert.equal(grouped.length,2)
  assert.equal(grouped[0].agent,'b')
  assert.equal(grouped[0].week,3)
  assert.equal(grouped[0].waiting.length,2)
  assert.equal(accountRows(rows,'b')[0].week,3)
  assert.deepEqual(getClientQuotaSnapshot('a').aliases,['b'])
  mergeReadings(rows,[{agent:'a',login:'signed-out'}])
  assert.equal(accountRows(rows).length,3)
  assert.deepEqual(getClientQuotaSnapshot('a').aliases,[])
})

test('planning and backup ranking remove duplicate quota/model choices after applying scope',()=>{
  const resources=['one','two','three'].map(agent=>({agent,available:true,protocol:'codex',models:['mini','medium'],
    sharedWith:agent==='one'?['two']:agent==='two'?['one']:[]}))
  assert.equal(compactCatalog(catalog(resources)).length,4)
  assert.equal(rankModels({title:'修复界面'},resources).length,4)
  assert.ok(rankModels({title:'修复界面'},resources.slice(1,2)).every(r=>r.agent==='two'))
  assert.equal(catalog(resources).length,6)
})

test('cached Codex plan and both reset windows identify a shared display row only',()=>{
  const row=(agent,at)=>({agent,protocol:'codex',login:'ready',email:'name@example.invalid',plan:'Plus',cached:true,
    windows:['5h','weekly'].map((window,i)=>({window,at,reset:2000000000000+i*86400000+at}))})
  const a=row('a',1),b=row('b',2)
  b.email=' NAME@example.invalid '
  assert.equal(accountRows([a,b]).length,1)
  mergeReadings([a,b],[])
  assert.deepEqual(getClientQuotaSnapshot('a').aliases,['b'])
  assert.equal(accountRows([a,b],'a')[0].windows[0].at,2)
  assert.equal(accountRows([a,{...b,windows:b.windows.slice(1)}]).length,2)
  assert.equal(accountRows([a,{...b,workspaceName:'other'}]).length,2)
  assert.equal(accountRows([{...a,verifiedAccount:true},{...b,verifiedAccount:true}]).length,2)
  assert.equal(accountRows([a,{...b,login:'signed-out'}]).length,2)
  assert.equal(accountRows([a,row('b',90000)]).length,2)
})
