import assert from 'node:assert/strict'
import test from 'node:test'
import {Engine} from '../lib/engine.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {projectApprovalScope} from '../lib/approval.mjs'
import {redactDiagnostic,usageCsv} from '../web/diagnostics.js'

test('project consent requires a live identity and cannot follow a profile login change',()=>{
  const id='p0-profile'
  const commands={[id]:{command:process.execPath,protocol:'codex'}}
  const scheduler=new Scheduler({commands,runs:new Map(),agentNames:()=>[id]},()=>({}),()=>{})
  const read=accountId=>scheduler.observe(id,{accountId,email:'sample@example.invalid',primary:{usedPercent:10}})
  const request={command:'git --version',cwd:'A'}
  const capture=()=>projectApprovalScope(scheduler,id,'A')
  const unknown=capture()
  read('test-first')
  assert.equal(unknown(request),undefined)
  const active=capture()
  const rule=active(request)
  assert.ok(rule)
  assert.doesNotMatch(rule,/test-first|example\.invalid/)
  assert.equal(active({...request,cwd:'B'}),undefined)
  assert.equal(capture()(request),rule)
  read('test-second')
  assert.equal(active(request),undefined)
  assert.notEqual(capture()(request),rule)
  const next=capture()
  scheduler.loginState(id,'signed-out')
  assert.equal(next(request),undefined)
  assert.equal(capture()(request),undefined)
  scheduler.invalidate(id)
})

test('approval actions reject stale requests and never persist one-off or session decisions',()=>{
  const decisions=[],saved=[]
  const engine=Object.create(Engine.prototype)
  const run={status:'needs_approval',approval:{id:17,nonce:'fresh',rule:'current'}}
  engine.runs=new Map([['task',run]])
  const live={decide:(id,choice)=>decisions.push([id,choice]),projectRule:()=> 'current'}
  engine.live=new Map([['task',live]])
  engine.remember=key=>saved.push(key)
  assert.throws(()=>engine.action('task','approveOnce','stale'),/失效/)
  for(const action of ['declineOnce','approveOnce','approveSession'])engine.action('task',action,'fresh')
  assert.deepEqual(decisions,[[17,false],[17,true],[17,'session']])
  assert.deepEqual(saved,[])
  live.projectRule=()=> 'changed'
  assert.throws(()=>engine.action('task','approveProject','fresh'),/账号已变化/)
  assert.equal(decisions.length,3)
  assert.deepEqual(saved,[])
  live.projectRule=()=> 'current'
  engine.action('task','approveProject','fresh')
  assert.deepEqual(saved,['current'])
  assert.deepEqual(decisions.at(-1),[17,true])
})

test('diagnostic copies mask credentials, email and home paths including JSON logs',()=>{
  const text='Authorization: Bearer dummy1234\nOPENAI_API_KEY="private string"\n--token sample456 tester@example.invalid C:\\Users\\Personal\\Test /home/demo/docs https://user:pass@example.org'
  const raw=JSON.stringify({type:'message',text,auth:{access_token:'example-secret'},tokens:10})
  const cleaned=redactDiagnostic(raw)
  for(const output of [redactDiagnostic(text),cleaned]){
    assert.doesNotMatch(output,/dummy1234|private string|sample456|tester@|Personal|\/home\/demo|user:pass|example-secret/)
    assert.match(output,/\[redacted\]/)
  }
  assert.equal(JSON.parse(cleaned).tokens,10)
  assert.equal(JSON.parse(raw).text,text)
})

test('usage export distinguishes projects without revealing parents or allowing formulas',()=>{
  const record={time:1,agent:'codex',model:' =BAD("test")\nnext',tokens:22,output:10,fresh:12}
  const rows=usageCsv(['C:\\Users\\Sample\\demo','/home/Other/demo','C:\\Users\\Sample\\demo','/home/Other/@formula'].map(project=>({...record,project})))
  assert.doesNotMatch(rows,/Sample|Other|Users|\/home\//)
  assert.equal(rows.split('\r\n').length,5)
  assert.equal(rows.match(/"demo"/g).length,2)
  assert.match(rows,/"demo \(2\)"/)
  assert.match(rows,/"'@formula"/)
  assert.match(rows,/"' =BAD\(""test""\) next"/)
})
