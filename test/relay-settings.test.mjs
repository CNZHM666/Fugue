import test from 'node:test'
import assert from 'node:assert/strict'
import {migrateRelay,projectSettings,withRelay} from '../lib/relay-settings.mjs'

test('全局接力迁移保留拒绝，历史额度只用于待确认名单',()=>{
  const a={pool:['claude','key'],relay:{codex:true,claude:true},failover:'wait'}
  const b={pool:['old','key'],failover:'auto'}
  const c={relay:{claude:false},resumeHours:'20:00-06:00'}
  const commands={key:{profileDir:'key',label:'按量',keyProfile:true},extra:{profileDir:'dir',label:'备用'}}
  for(const projects of [{a,b,c},{c,b,a}]){
    const global=migrateRelay(projects,commands,['codex','claude','antigravity','key'])
    assert.deepEqual(global.relay,{codex:true,claude:false,key:false,old:true,extra:true})
    assert.deepEqual(global.pending,['antigravity'])
    assert.equal(global.failover,'pause')
    assert.equal(global.resumeHours,c.resumeHours)
  }
})
test('恢复时间冲突暂停自动继续，未指定时默认全天开启',()=>{
  const initial=migrateRelay({}, {})
  assert.deepEqual(initial,{relay:{},pending:[],resumeHours:'',hoursConflict:false,failover:'pool-wait'})
  const conflict=migrateRelay({a:{resumeHours:'09:00-10:00'},b:{resumeHours:'22:00-06:00'}},{})
  assert.equal(conflict.failover,'auto')
  assert.equal(conflict.hoursConflict,true)
})
test('新旧项目共用接力策略，项目的调度、默认模型与预留比例独立',()=>{
  const global=migrateRelay({a:{relay:{claude:true}}},{})
  const local={pool:['codex'],reserve:10,planner:'@codex'}
  const a=withRelay({...local,relay:{claude:false},failover:'pause'},global)
  const b=withRelay({},global)
  assert.deepEqual(projectSettings(a),local)
  assert.deepEqual(projectSettings(b),{})
  assert.equal(a.relay.claude,true)
  assert.equal(a.failover,b.failover)
  a.relay.claude=false
  assert.equal(b.relay.claude,true)
})
