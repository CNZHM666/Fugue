import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createRemoteAuth,localMcp,permitted} from '../lib/remote-auth.mjs'
import {pairMatrix} from '../web/pair-qr.js'

function temporary(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-auth-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5}))
  return home
}
async function start(t,enabled){
  const home=temporary(t),root=path.join(home,'project')
  fs.mkdirSync(root)
  const child=spawn(process.execPath,['server.mjs',root],{windowsHide:true,env:{...process.env,
    FUGUE_REMOTE:enabled?'1':'0',FUGUE_HOST:'127.0.0.1',FUGUE_PORT:'0',FUGUE_HOME:home,
    FUGUE_REMOTE_PASSWORD:'only-in-fixture',FUGUE_TRUST_PROXY:'0',FUGUE_ALLOWED_HOSTS:'',FUGUE_REMOTE_READ_ONLY:undefined}})
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done}})
  let output=''
  child.stderr.on('data',chunk=>output+=chunk)
  const port=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Startup timeout')),30000)
    child.on('exit',()=>{clearTimeout(timer);reject(Error(output))})
    child.stdout.on('data',chunk=>{
      output+=chunk
      const match=output.match(/Fugue  http:\/\/127\.0\.0\.1:(\d+)/)
      if(match){clearTimeout(timer);resolve(+match[1])}
    })
  })
  return {home,port,request:(route,headers={},data)=>fetch('http://127.0.0.1:'+port+route,
    {redirect:'manual',headers,...(data===undefined?{}:{method:'POST',body:JSON.stringify(data)})})}
}
const meta=html=>html.match(/name="token" content="([a-f0-9]+)"/)?.[1]
test('default loopback requires only the existing page credential',async t=>{
  const {request,home}=await start(t,false)
  const token=meta(await (await request('/')).text())
  assert.ok(token)
  assert.equal((await request('/remote-settings',{'x-fugue-token':token},{})).status,200)
  assert.equal(fs.existsSync(path.join(home,'remote-auth.json')),false)
})
test('remote HTTP gate, CSRF, per-device sessions and live SSE revocation',async t=>{
  const {request,port,home}=await start(t,true)
  const saved=fs.readFileSync(path.join(home,'remote-auth.json'),'utf8')
  assert.doesNotMatch(saved,/only-in-fixture/)
  assert.equal(JSON.parse(saved).salt.length,32)
  for(const page of ['/','/index.html']){
    const html=await (await request(page)).text()
    assert.match(html,/登录/)
    assert.doesNotMatch(html,/token/i)
  }
  for(const path of ['/events','/preview-shot','/app.js','/auth/session'])assert.equal((await request(path)).status,401)
  for(const path of ['/state','/pr-hub','/remote-settings'])assert.equal((await request(path,{},{})).status,401)
  for(const path of ['/manifest.webmanifest','/icons/icon-192.png','/sw.js'])assert.equal((await request(path)).status,200)
  const badHost=await new Promise((resolve,reject)=>http.get({host:'127.0.0.1',port,headers:{Host:'evil.invalid'}},res=>{res.resume();resolve(res.statusCode)}).on('error',reject))
  assert.equal(badHost,403)
  for(const headers of [{Origin:'https://evil.invalid'},{'Sec-Fetch-Site':'cross-site'}])
    assert.equal((await request('/auth/login',headers,{})).status,403)
  assert.equal((await request('/mcp',{'x-forwarded-for':'127.0.0.1'},{})).status,403)
  assert.equal((await request('/mcp',{},{})).status,401)
  const login=await request('/auth/login',{'x-forwarded-proto':'https'},{password:'only-in-fixture'})
  const set=login.headers.get('set-cookie')
  assert.match(set,/HttpOnly/)
  assert.match(set,/SameSite=Lax/)
  assert.doesNotMatch(set,/Secure/)
  const cookie=set.split(';')[0]
  for(const token of ['', 'fake'])assert.equal((await request('/state',{cookie,'x-fugue-token':token},{})).status,403)
  const csrf=meta(await (await request('/',{cookie})).text())
  assert.ok(csrf)
  const headers={cookie,'x-fugue-token':csrf}
  assert.equal((await request('/local-files',headers,{})).status,403)
  const {code}=await (await request('/remote-settings',headers,{action:'pair'})).json()
  assert.match(code,/^\d{6}$/)
  const paired=await request('/pair?code='+code)
  assert.equal(paired.status,302)
  assert.equal(paired.headers.get('location'),'/')
  const other=paired.headers.get('set-cookie').split(';')[0]
  assert.notEqual(meta(await (await request('/',{cookie:other})).text()),csrf)
  assert.equal((await request('/auth/pair',{},{code})).status,401)
  assert.equal((await (await request('/remote-settings',headers,{})).json()).devices.length,2)
  const stream=await request('/events',{cookie:other})
  const reader=stream.body.getReader()
  assert.equal((await reader.read()).done,false)
  assert.equal((await request('/auth/logout-all',headers,{})).status,200)
  assert.equal((await reader.read()).done,true)
  for(const c of [cookie,other])assert.equal((await request('/auth/session',{cookie:c})).status,401)
})
test('socket identity, restricted operations and trusted proxy boundaries',t=>{
  const req={method:'POST',headers:{'x-forwarded-for':'127.0.0.1',host:'host.ts.net','x-forwarded-proto':'https'},socket:{remoteAddress:'192.0.2.10'}}
  assert.equal(localMcp(req),false)
  assert.equal(localMcp({...req,headers:{authorization:'Bearer test'}}),false)
  assert.equal(localMcp({headers:{},socket:{remoteAddress:'::1'}}),true)
  for(const route of ['/start','/permissions','/git-command','/auto','/pr-push','/save'])assert.equal(permitted(route,{},true),false)
  assert.ok(permitted('/action',{action:'approveOnce'},true))
  assert.ok(permitted('/pr-dispatch',{},true))
  assert.ok(!permitted('/action',{action:'merge'},true))
  const a=createRemoteAuth(temporary(t),{FUGUE_REMOTE:'1',FUGUE_TRUST_PROXY:'1'})
  assert.ok(a.allowed(req))
  let cookie
  assert.equal(a.login(req,{setHeader:(_,v)=>cookie=v},'pair',a.issue()),200)
  assert.match(cookie,/; Secure/)
})
test('fake clock expiry, one-shot pairing, spoof-resistant sliding failure window',t=>{
  let time=0
  const auth=createRemoteAuth(temporary(t),{FUGUE_REMOTE:'1'},()=>time)
  const req={headers:{},socket:{remoteAddress:'127.0.0.1'}}
  const login=code=>auth.login(req,{setHeader:(_,cookie)=>req.headers.cookie=cookie},'pair',code)
  const code=auth.issue()
  assert.equal(login(code),200)
  assert.ok(auth.lookup(req))
  assert.equal(login(code),401)
  const old=auth.issue()
  time+=300000
  assert.equal(login(old),401)
  for(let i=0;i<3;i++){
    req.headers['x-forwarded-for']='192.0.2.'+i
    assert.equal(login('invalid'),401)
  }
  assert.equal(login(auth.issue()),429)
  time+=900001
  assert.equal(login(auth.issue()),200)
  time+=14*86400000
  assert.equal(auth.lookup(req),undefined)
})
test('pairing QR matrix has no unassigned cells',()=>{
  const grid=pairMatrix('https://host.ts.net/pair?code=012345')
  assert.equal(grid.length,37)
  assert.ok(grid.flat().every(bit=>typeof bit==='boolean'))
})

test('restricted remote gate still permits boot reads and blocks privilege changes',async t=>{
  const {request}=await start(t,true)
  async function signIn(){
    const res=await request('/auth/login',{},{password:'only-in-fixture'})
    const cookie=res.headers.get('set-cookie').split(';')[0]
    return {cookie,'x-fugue-token':meta(await (await request('/',{cookie})).text())}
  }
  const first=await signIn()
  assert.equal((await request('/remote-settings',first,{action:'save',enabled:true,remoteReadOnly:true})).status,200)
  assert.equal((await request('/auth/session',first)).status,401)
  const limited=await signIn()
  for(const [route,body] of [['/goal-draft',{draft:null}],['/action',{action:'approveProject'}],['/permissions',{mode:'full'}],['/remote-settings',{action:'save'}],['/start',{direct:true}]]){
    assert.equal((await request(route,limited,body)).status,403)
  }
  for(const route of ['/remote-settings','/goal-draft','/workbench'])assert.equal((await request(route,limited,{})).status,200)
})

test('settings deliver only the test message to a loopback mock and hide the endpoint',async t=>{
  const received=[]
  const mock=http.createServer(async(req,res)=>{
    let raw=''
    for await(const chunk of req)raw+=chunk
    received.push(JSON.parse(raw))
    res.end('ok')
  })
  mock.listen(0,'127.0.0.1')
  await once(mock,'listening')
  t.after(()=>mock.close())
  const {request}=await start(t,false)
  const headers={'x-fugue-token':meta(await (await request('/')).text())}
  const channel={type:'webhook',url:'http://127.0.0.1:'+mock.address().port+'/mock-secret'}
  const saved=await request('/remote-settings',headers,{action:'save',channel})
  assert.equal(saved.status,200)
  assert.doesNotMatch(await saved.text(),/mock-secret/)
  const response=await request('/remote-settings',headers,{action:'test'})
  assert.deepEqual(await response.json(),{ok:true})
  assert.deepEqual(received,[{title:'Fugue 测试通知',body:'通知通道已连接',url:''}])
})
test('trusted forwarding partitions limits and password rotation survives restart',t=>{
  const home=temporary(t),env={FUGUE_REMOTE:'1',FUGUE_TRUST_PROXY:'1'}
  const a=createRemoteAuth(home,env)
  a.save({},'a new long password')
  const b=createRemoteAuth(home,env)
  const req={headers:{'x-forwarded-for':'192.0.2.2, 127.0.0.1'},socket:{remoteAddress:'127.0.0.1'}}
  const res={setHeader(){}}
  for(let i=0;i<5;i++)assert.equal(b.login(req,res,'pair','bad'),401)
  assert.equal(b.login(req,res,'password','a new long password'),429)
  req.headers['x-forwarded-for']='192.0.2.3, 127.0.0.1'
  assert.equal(b.login(req,res,'password','a new long password'),200)
  if(process.platform!=='win32')assert.equal(fs.statSync(path.join(home,'remote-auth.json')).mode&0o777,0o600)
})
