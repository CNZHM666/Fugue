import test from 'node:test'
import assert from 'node:assert/strict'
import {createNotifier,channels} from '../lib/notify.mjs'
const event={id:'run-1',project:'Demo',status:'needs_approval',command:'git commit -m private',env:{SECRET:'private'},source:'private',title:'private'}
const config={type:'webhook',url:'http://127.0.0.1/mock',base:'https://fugue.invalid'}
test('mock all adapters, only safe fields and task deep links',async()=>{
  for(const type of channels){
    let body
    const notify=createNotifier(()=>({...config,type,chat:'123'}),{send:async(_,options)=>{
      body=JSON.stringify([options.headers,options.body])
      return Response.json({ok:true})
    }})
    assert.ok(await notify(event),type)
    assert.match(body,/需审批/)
    assert.match(body,/#run=run-1/)
    assert.doesNotMatch(body,/private|SECRET|commit/)
  }
})
test('five minute deduplication, overnight quiet hours and status filtering',async()=>{
  let time=+new Date(2026,0,1,23,30),calls=0
  const notify=createNotifier(()=>({...config,quiet:'23:00-08:00'}),{now:()=>time,send:async()=>{calls++;return Response.json({})}})
  assert.equal(await notify(event),false)
  time+=8*3600000
  assert.equal(await notify(event),false)
  time+=1800000
  assert.equal(await notify({...event,status:'running'}),false)
  assert.ok(await notify(event))
  time+=299999
  assert.equal(await notify(event),false)
  time++
  assert.ok(await notify(event))
  for(const status of ['needs_input','review_ready','blocked','failed'])assert.ok(await notify({...event,status}))
  assert.equal(calls,6)
})
test('transport refusal, five second abort and HTTP failure resolve safely',async()=>{
  const logs=[]
  for(const mode of ['abort','refused','http']){
    const controller=new AbortController()
    let ms
    const notify=createNotifier(()=>config,{warn:s=>logs.push(s),timeout:n=>{ms=n;return controller.signal},send:async(_,options)=>{
      if(mode==='http')return new Response('',{status:503})
      if(mode==='refused')throw Error('private')
      controller.abort()
      options.signal.throwIfAborted()
    }})
    assert.equal(await notify(event),false)
    assert.equal(ms,5000)
  }
  assert.equal(logs.length,3)
  assert.doesNotMatch(logs.join(''),/private/)
})
