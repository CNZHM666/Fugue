import test from 'node:test'
import assert from 'node:assert/strict'
import {Scheduler} from '../lib/scheduler.mjs'
import {readRelay,accountPinned,quotaFailure} from '../lib/relay.mjs'
import {agentTurn} from '../lib/agent-dialog.mjs'
import {projectSettings,withRelay} from '../lib/relay-settings.mjs'

const model='gpt-6.3-astra',effort='medium',token='@first:'+model+'~medium'
function fixture(){
  const ids=['first','alias','spare','other','outside']
  const commands=Object.fromEntries(ids.map(id=>[id,{protocol:'codex'}]))
  const engine={commands,agentNames:()=>ids,runs:new Map()}
  const cfg={planner:token,mode:'quality',reserve:5,relay:{alias:true,spare:true,other:true,outside:true},pool:[]}
  const scheduler=engine.scheduler=new Scheduler(engine,()=>cfg)
  const rows=ids.map((agent,index)=>({agent,protocol:'codex',available:true,models:[model],
    efforts:{default:index===3?['high']:['medium','high']},sharedWith:index===1?['first']:[],
    windows:[{at:Date.now(),window:'5h',remaining:[0,100,31,97,100][index]}]}))
  scheduler.resources=()=>rows
  scheduler.refresh=async()=>{}
  scheduler.block=()=>{}
  const step=()=>({agent:'first',model,effort,node:{title:'核对接力说明',meta:{}},
    routing:{owner:'first',mode:'quality',level:'high',pool:['first'],relay:['first','alias','spare','other'],
      confirmed:'@first:'+model}})
  return {engine,cfg,scheduler,rows,step}
}

test('已选强度优先于历史强度、备用账号额度与原始确认 token，切换后保持同一账号',()=>{
  const {scheduler,step,cfg}=fixture()
  for(const flags of [{},{locked:true},{manual:true}]){
    const s=step()
    Object.assign(s.routing,flags)
    scheduler.select(s)
    assert.equal(s.agent,'spare')
    assert.equal(s.effort,'medium')
    assert.equal(s.model,model)
    assert.ok(s.relayed)
    assert.equal(scheduler.select(s),'@spare:'+model+'~medium')
  }
  const s=step()
  scheduler.select(s)
  cfg.relay.spare=false
  assert.throws(()=>scheduler.select(s),/撤回|不可用/)
})

test('接力拒绝未授权、共享额度、过期、未知余额、低于预留、排除及不匹配强度的账号',()=>{
  for(const modify of [
    ({cfg})=>cfg.relay.spare=false,({cfg})=>cfg.reserve=31,
    ({rows})=>rows[2].cached=true,({rows})=>rows[2].unavailable=true,
    ({rows})=>rows[2].windows=[],({cfg})=>cfg.expensive='never',
    ({cfg})=>cfg.preferences={excludedModels:['codex:'+model]},
    ({cfg})=>cfg.lockAccount=true,({cfg})=>cfg.failover='wait',({cfg})=>cfg.failover='pause',
    ({rows})=>rows[2].efforts.default=['low'],({rows})=>rows[2].models=['other']
  ]){
    const f=fixture()
    modify(f)
    assert.throws(()=>f.scheduler.selectRelay(f.step(),['first']),/接力/,String(modify))
  }
  assert.ok(accountPinned({lockAccount:true}))
  assert.equal(accountPinned('解释一下不要自动切换账号是什么意思'),false)
  assert.equal(accountPinned('自己完成，不要委派'),false)
  assert.equal(quotaFailure('insufficient_quota, billing'),false)
  assert.equal(quotaFailure('401 unauthorized'),false)
  assert.equal(quotaFailure('usage limit reached'),true)
})

test('放宽强度需用户设置，自己完成、手动指定和独立复核仍锁定模型与强度',()=>{
  const {step,cfg,scheduler}=fixture()
  cfg.relay.spare=false
  cfg.relayScope='effort'
  const s=step()
  assert.equal(scheduler.selectRelay(s,['first']),'@other:'+model)
  for(const flag of ['locked','manual','review','accountLocked']){
    const locked=step()
    if(flag==='review')locked.review=true
    else locked.routing[flag]=true
    assert.throws(()=>scheduler.selectRelay(locked,['first']),/接力/)
  }
  cfg.relay.spare=true
  const review={...step(),review:true}
  assert.equal(scheduler.selectRelay(review,['first']),'@spare:'+model+'~medium')
  assert.equal(withRelay({},cfg).relayScope,'effort')
  assert.equal(projectSettings(cfg).relayScope,undefined)
  assert.equal(withRelay({},{relay:{}}).relayScope,'exact')
})

test('讨论会话中途限额后携带用户原文和已核实工具结果，清除原账号会话',async()=>{
  const {engine,cfg}=fixture()
  cfg.relay.outside=false
  const ticket={resume:'native-a'}
  const relay=readRelay(engine,token,{ticket,mode:'quality'})
  let calls=0
  const result=await agentTurn({prompt:resume=>resume?'delta':'原始目标',session:'native-a',
    request:(text,session,rebuild)=>relay.run(async (active,changed)=>{
      if(++calls===1)return {message:{action:'list_files'},session}
      if(calls===2)throw Error('quota exceeded')
      assert.equal(changed,true)
      assert.equal(ticket.resume,undefined)
      assert.equal(active,'@spare:'+model+'~medium')
      assert.match(rebuild(),/原始目标[\s\S]*lib\/relay.mjs/)
      return {message:{action:'reply'},session:'native-b'}
    }),parse:v=>v,lookup:()=>['lib/relay.mjs']})
  assert.equal(result.session,'native-b')
  assert.equal(ticket.relays.length,1)
})

test('接力资格在探测后重新核对，取消、撤回授权和非配额错误均不可重试',async()=>{
  for(const type of ['cancel','revoke','other']){
    const {engine,scheduler,cfg}=fixture()
    cfg.relay.outside=false
    const ticket={}
    scheduler.refresh=async()=>{if(type==='cancel')ticket.cancelled=true;else cfg.relay.spare=false}
    const relay=readRelay(engine,token,{ticket})
    let calls=0
    await assert.rejects(relay.run(async()=>{calls++;throw Error(type==='other'?'permission denied':'429 limit')}))
    assert.equal(calls,1)
  }
})
