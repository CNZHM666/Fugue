import test from 'node:test'
import assert from 'node:assert/strict'
import {updateWorkbench} from '../lib/workbench.mjs'
import {workbenchData,webAddress} from '../web/workbench-data.js'

test('workbench pins are scoped, deduplicated, removable and never included in recent history',()=>{
  const runs=new Map([['run',{}]])
  let data={}
  const patch=(kind,entry,remove=false)=>data=updateWorkbench(data,{kind,entry,remove},runs)
  const file={type:'file',value:'web/index.html'}
  patch('output',{...file,task:'run'})
  patch('output',file)
  patch('output',file)
  assert.equal(data.output.length,2)
  patch('source',file)
  assert.equal(data.recent,undefined)
  patch('output',file,true)
  assert.equal(data.output[0].task,'run')
  assert.deepEqual(data.source,[file])
  for(const value of ['../escape','C:/etc','a/../b','/tmp/file','a\\file'])assert.throws(()=>patch('output',{...file,value}))
  assert.throws(()=>patch('output',{...file,task:'other'}))
  assert.throws(()=>patch('__proto__',file))
  assert.throws(()=>patch('source',{type:'url',value:'file:///etc'}))
  assert.throws(()=>patch('recent',{type:'url',value:'https://a:b@example.com/'}))
})
test('recent sites discard search and fragment, stay bounded, clear without losing pins',()=>{
  let state={source:[{type:'file',value:'doc.md'}]}
  for(let i=0;i<22;i++)state=updateWorkbench(state,{kind:'recent',entry:{type:'url',value:'https://example.com/'+i+'?q=1#token'}})
  assert.equal(state.recent.length,16)
  assert.equal(state.recent[0].value,'https://example.com/21')
  state=updateWorkbench(state,{kind:'recent',clear:true})
  assert.deepEqual(state.recent,[])
  assert.equal(state.source.length,1)
})
test('navigation separates site URLs from files and rejects embedded credentials and the UI origin',()=>{
  globalThis.location=new URL('http://127.0.0.1:44331/')
  try{
    for(const q of ['file:///x','javascript:alert(1)','index.html','server.js','http://a:b@test.com','127.0.0.1:44331/foo'])assert.equal(webAddress(q),undefined)
    assert.equal(webAddress('localhost:3456/test'),'http://localhost:3456/test')
    assert.equal(webAddress('example.com'),'https://example.com/')
    assert.equal(webAddress('https://example.com/a.html'),'https://example.com/a.html')
  }finally{delete globalThis.location}
})
test('slow workspace metadata requests do not leak into another project',async()=>{
  let root='a'
  const data=workbenchData(async(_,{root})=>({last:[{type:root}]}),()=>root,assert.fail)
  const first=data.ready()
  root='b'
  await first
  assert.deepEqual(data.get('last'),[])
  await data.ready()
  assert.equal(data.get('last')[0].type,'b')
})
