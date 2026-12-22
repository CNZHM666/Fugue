import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {grokBinary,grokChannel,grokIdentity,unifiedVersion} from '../lib/grok.mjs'
import {profileSecret,profileKey} from '../lib/agents.mjs'
import {nativeSkills} from '../lib/skills.mjs'

function channel(options={}){
  const sent=[],events=[]
  let closed=false
  const stream=grokChannel({cwd:os.tmpdir(),prompt:'private text',event:(...e)=>events.push(e),close:()=>closed=true,send:m=>sent.push(m),...options})
  const respond=result=>stream.receive({id:sent.at(-1).id,result})
  return {sent,events,stream,respond,closed:()=>closed}
}
test('Unified Grok uses ACP session authentication and never includes prompts in discovery',async()=>{
  assert.equal(grokBinary('grok.exe'),true)
  assert.equal(grokBinary('cursor-agent'),false)
  assert.equal(unifiedVersion('grok 2.0.5-beta'),true)
  assert.equal(unifiedVersion('2.1.0'),true)
  assert.equal(unifiedVersion('1.22.0'),false)
  assert.equal(unifiedVersion('Other 2.0.1'),false)
  const fixture="require('node:readline').createInterface({input:process.stdin}).on('line',s=>{const {id,method}=JSON.parse(s);if(!['initialize','authenticate'].includes(method))process.exit(1);console.log(JSON.stringify({id,result:id===1?{authMethods:[{id:'cached_token'}]}:{}}))})"
  assert.deepEqual(await grokIdentity({cmd:process.execPath,prefix:['-e',fixture,'--'],cwd:os.tmpdir(),env:{...process.env,XAI_API_KEY:''}}),{status:'ready'})
  let result
  const p=channel({probe:value=>result=value})
  p.respond({authMethods:[]})
  assert.equal(result.status,'signed-out')
  assert.equal(p.sent.length,1)
  assert.ok(p.closed())
})
test('Grok authenticates, selects a model, handles approvals and reports only the final turn',()=>{
  const {stream,respond,sent,events,closed}=channel({model:'m',interactiveApproval:true})
  respond({authMethods:[{id:'cached_token'}]})
  assert.equal(sent.at(-1).params.methodId,'cached_token')
  respond({})
  assert.equal(sent.at(-1).method,'session/new')
  respond({sessionId:'a',configOptions:[{category:'model',id:'model'}]})
  assert.equal(sent.at(-1).method,'session/set_config_option')
  assert.equal(sent.at(-1).params.value,'m')
  respond({})
  const turn=sent.at(-1)
  assert.equal(turn.method,'session/prompt')
  assert.equal(turn.params.prompt[0].text,'private text')
  const permission={method:'session/request_permission',id:90,params:{sessionId:'a',options:[{kind:'allow_once',optionId:'x'}],toolCall:{title:'Edit'}}}
  stream.receive(permission)
  assert.equal(events.at(-1)[0],'approval')
  stream.decide(90,true)
  assert.equal(sent.at(-1).result.outcome.optionId,'x')
  assert.throws(()=>stream.decide(90,true))
  const message=(sessionId,text)=>stream.receive({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{text}}}})
  message('other','stale')
  message('a','first ')
  message('a','second')
  stream.receive({id:turn.id,result:{stopReason:'end_turn',usage:{inputTokens:7,outputTokens:2,totalTokens:9}}})
  stream.ended()
  assert.ok(closed())
  assert.deepEqual(events.filter(([k])=>k==='message'),[['message','first second']])
  assert.equal(events.find(([k])=>k==='meter')[1][0].total,9)
  assert.equal(events.some(([k])=>k==='error'),false)
})
test('Grok resumes only when supported, ignores replay, and never retries a failed turn',()=>{
  const a=channel({session:'old'})
  a.respond({authMethods:[{id:'cached_token'}]})
  assert.ok(a.closed())
  assert.equal(a.sent.length,1)
  const b=channel({session:'old',key:true})
  b.respond({authMethods:[{id:'xai.api_key'}],agentCapabilities:{loadSession:true}})
  assert.equal(b.sent.at(-1).params.methodId,'xai.api_key')
  b.respond({})
  assert.equal(b.sent.at(-1).method,'session/load')
  b.stream.receive({method:'session/update',params:{sessionId:'old',update:{sessionUpdate:'agent_message_chunk',content:{text:'old'}}}})
  b.respond({})
  b.respond({stopReason:'cancelled'})
  assert.equal(b.events.filter(([k])=>k==='message'||k==='partial').length,0)
  assert.ok(b.closed())
  assert.equal(b.events.at(-1)[0],'error')
})
test('Grok and legacy Cursor keep separate key and skill sources',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-grok-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  fs.writeFileSync(path.join(home,'.env'),'CURSOR_API_KEY=legacy-test\nXAI_API_KEY=new-test\n')
  assert.equal(profileSecret('cursoragent',home,'grok.exe'),'new-test')
  assert.equal(profileSecret('cursoragent',home,'cursor-agent.cmd'),'legacy-test')
  assert.equal(profileKey('cursoragent','grok'),'XAI_API_KEY')
  for(const name of ['cursor','grok','agents']){
    const dir=path.join(home,'.'+name,'skills',name)
    fs.mkdirSync(dir,{recursive:true})
    fs.writeFileSync(path.join(dir,'SKILL.md'),'test')
  }
  assert.deepEqual(nativeSkills('cursoragent',null,home,true,home),['agents','cursor'])
  assert.deepEqual(nativeSkills('grok',null,home,true,home),['agents','grok'])
})
