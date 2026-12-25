import test from 'node:test'
import assert from 'node:assert/strict'
import {rememberShots,taskResult,hasShot} from '../lib/chat-assets.mjs'
import {compactPageResult} from '../lib/mcp.mjs'
test('验收截图跨宽度留存，旧版只供历史引用，工具不返回认证信息',()=>{
  const turn={},r={id:'a'.repeat(36),snapshots:[turn],files:['index.html','.env']}
  function add(width,char,tree){
    const file=char.repeat(36)+'.png'
    const result={results:[{width,screenshotFile:file,observed:{text:'demo'},ok:true}]}
    rememberShots(turn,r,result,tree,'index.html')
    const row=compactPageResult(result).results[0]
    assert.equal(row.image,'/fugue-shot/'+r.id+'/'+file)
    assert.equal(row.screenshotFile,undefined)
    return file
  }
  const old=add(320,'b','1')
  add(1280,'c','2')
  add(390,'d','2')
  add(390,'e','2')
  assert.deepEqual(taskResult(r).images.map(v=>v.width),[1280,390])
  assert.ok(hasShot(r,old))
  assert.ok(!hasShot(r,'../'+old))
  assert.equal(taskResult(r).files.length,1)
  turn.tree='3'
  assert.deepEqual(taskResult(r).images,[])
})

test('跨宽度和步骤无损压缩，保留不同尺寸、失败和原始证据',()=>{
  const text='长文本'.repeat(60)
  const snapshots=Array.from({length:5},(_,i)=>({step:i+1,text,checked:[],overflow:false}))
  const result={results:[320,1280].map(width=>({width,ok:false,failed:['overflow'],observed:{snapshots,text,controls:[{width}]}}))}
  const saved=JSON.stringify(result),wire=compactPageResult(result)
  assert.equal(JSON.stringify(result),saved)
  assert.ok(JSON.stringify(wire).length<saved.length/2)
  const [a,b]=wire.results
  assert.equal(a.observed.snapshots.rows[0][1],text)
  assert.deepEqual(a.observed.snapshots.rows[1][1],{textAtStep:1})
  assert.deepEqual(b.observed.snapshots,{sameAsWidth:320})
  assert.equal(b.observed.controls[0].width,1280)
  assert.deepEqual(b.failed,['overflow'])
})

test('相同验收仍真实执行，重复观测可按需取回，变化和失败始终展示',async()=>{
  const {ConductorBridge}=await import('../lib/mcp.mjs')
  const bridge=new ConductorBridge()
  bridge.setPort(51001)
  let count=0,text='原始',ok=true
  const {token}=bridge.register({}, {}, {}, {readOnly:true,testPage:()=>({ok,results:[{ok,width:320,image:String(++count),observed:{text}}]})})
  const call=async(full=false)=>JSON.parse((await bridge.handleRpc(token,{method:'tools/call',params:{name:'fugue_test_page',arguments:{full}}})).result.content[0].text)
  assert.equal((await call()).results[0].observed.text,text)
  const next=await call()
  assert.equal(next.sameObservationsAs,'1')
  assert.equal(next.results[0].image,'2')
  assert.equal((await call(true)).results[0].observed.text,text)
  text='有变化'
  assert.equal((await call()).results[0].observed.text,text)
  ok=false
  assert.equal((await call()).results[0].observed.text,text)
  assert.equal(count,5)
  bridge.release(token)
})
