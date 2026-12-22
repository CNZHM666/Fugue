import test from 'node:test'
import assert from 'node:assert/strict'
import { deliveriesFor, lockedRead, readIntent, reworkTarget, sessionPlan } from '../lib/orchestration.mjs'
import { captureHandoff, auditRun, checkConflict, dispatchPrompt } from '../lib/handoff.mjs'
import { sources, excerpt } from '../lib/knowledge.mjs'
import { readyWave } from '../lib/parallel.mjs'
import { projectFacts } from '../lib/guidance.mjs'
import { statsFor, expectedTokens } from '../lib/routing.mjs'

function step(uid, needs) {
  const node = {title:uid, parent:null, meta:{uid,needs,inputs:'a'}}
  const units = ['A','B'].map(id=>({id,title:id,items:[id+'私有工作']}))
  const context = sources([],node,{items:[{id:'a',name:'报告',attachment:true,units,
    body:'共享资料'.repeat(80),referenceStart:0}]})
  return {node,context,prompt:context.prompt,goal:'g',agent:'codex',model:'m',effort:'high'}
}

test('明确只读权限优先，区分历史报告、局部路径限制和当前任务',()=>{
  assert(readIntent('分析优化方案，先别动代码'))
  assert(readIntent('仅分析如何实现重构'))
  assert(!readIntent('根据上次只读审查报告实现优化',true))
  assert(!readIntent('修复接口，不要修改 web/',true))
  assert(lockedRead({readOnlyRun:true},step('A')))
  assert(lockedRead({readOnlyDirect:true},step('B')))
})

test('相同附件仅重发私有工作，内容变更、强度变化和过长会话不能续接',()=>{
  const a=step('A'), b=step('B','A')
  a.session='native'
  a.last='约定：使用 cursor'
  const run={auto:true,steps:[a,b],snapshots:[{index:0}]}
  const reuse=sessionPlan(run,b,a)
  assert.equal(reuse.session,'native')
  b.session=reuse.session
  const {prompt,metrics}=dispatchPrompt(run,b,deliveriesFor(run,1),null,'',reuse)
  assert.match(prompt,/B私有工作/)
  assert.doesNotMatch(prompt,/A私有工作|共享资料|cursor/)
  assert(metrics.sharedSaved>200)
  delete b.session
  a.sessionSize=125000
  assert(sessionPlan(run,b,a).restart)
  delete a.sessionSize
  b.effort='low'
  assert(!sessionPlan(run,b,a))
  b.effort='high'
  b.context.rows.find(r=>r.role==='来源').fingerprint='changed'
  assert(!sessionPlan(run,b,a))
})

test('并行仅接收真实依赖，记录接口、文件、遗留风险与验证命令',()=>{
  const a=step('A'), b=step('B','A'), other=step('C')
  a.last='接口约定：cursor\n风险：待确认'
  other.last='无关工作'
  const turn={index:0,tree:'v',files:['app.js'],activities:[{kind:'命令',label:'npm test',status:'done'}]}
  turn.handoff=captureHandoff(a,turn)
  const run={steps:[a,other,b],index:2,snapshots:[turn]}
  const {prompt}=dispatchPrompt(run,b,deliveriesFor(run,2,true))
  assert.match(prompt,/cursor/)
  assert.match(prompt,/待确认/)
  assert.match(prompt,/npm test/)
  assert.doesNotMatch(prompt,/无关工作|A私有工作/)
  assert.equal(auditRun(run,'v').work[0].current,true)
  assert.equal(reworkTarget(run,{last:'失败 app.js',node:{meta:{}}}),0)
  assert.equal(reworkTarget(run,{last:'ISSUE [C] app.js',node:{meta:{}}}),1)
})

test('只压缩已交付的文件步骤，混合交接保留接口、状态、风险和非结构化答复',()=>{
  const a=step('A'),b=step('B'),c=step('C','A,B')
  a.node.title='整理接口文件'
  a.last='过程说明'.repeat(60)+'\n风险：空输入未验证\nHANDOFF '+JSON.stringify({
    status:'complete',outputs:['a.js','声称的清单'],contracts:['load(id)'],decisions:['保持 UTF-8'],remaining:['检查缺省值']})
  b.last='另一份只读报告，请留意索引'
  c.modern=true
  c.prompt='整理接口文件\n全局禁止发布\n任务：核对调用方'
  const t={index:0,tree:'v',outcome:'ok',files:['a.js'],activities:[
    {kind:'命令',label:'pwsh -Command "npm test"',status:'failed'},
    {kind:'命令',label:'npm test',status:'failed'}]}
  t.handoff=captureHandoff(a,t)
  const run={steps:[a,b,c],index:2,snapshots:[t]}
  const render=()=>dispatchPrompt(run,c,[{source:a},{source:b}])
  const {prompt,metrics}=render()
  assert.equal(prompt.split('整理接口文件').length,2)
  assert.equal(prompt.split('a.js').length,2)
  assert.equal(prompt.split('npm test').length,2)
  assert.doesNotMatch(prompt,/过程说明/)
  for(const value of ['全局禁止发布','风险：空输入未验证','load(id)','保持 UTF-8','声称的清单','检查缺省值','failed','另一份只读报告'])
    assert(prompt.includes(value),value)
  assert(prompt.indexOf('另一份只读报告')>prompt.indexOf('前置交付 · B'))
  assert.equal(metrics.sources,2)
  t.outcome='failed'
  assert.match(render().prompt,/过程说明/)
  t.outcome='ok'
  a.readOnly=true
  assert.match(render().prompt,/过程说明/)
})
test('同会话复用只去掉相同项目线索和已执行任务行，保留新路径和修改后的资料',()=>{
  const a=step('A'),b=step('B','A')
  a.session='native'
  a.guide='项目结构骨架\n旧路径'
  b.guide='项目结构骨架\n新路径'
  b.context.rows.push({role:'前置任务',key:'node:A',body:'A'})
  const render=()=>{
    b.context.prompt=b.context.rows.filter(r=>!r.excluded).map(r=>r.body).join('\n')+'\n任务：B'
    b.prompt='执行规则\n'+b.guide+'\n'+b.context.prompt
    const run={auto:true,steps:[a,b],snapshots:[{index:0,outcome:'ok'}],index:1}
    return dispatchPrompt(run,b,[],null,'',sessionPlan(run,b,a)).prompt
  }
  assert.doesNotMatch(render(),/项目结构骨架|\nA\n/)
  assert.match(render(),/新路径/)
  b.context.rows.at(-1).body='A\n新增内容'
  assert.match(render(),/新增内容/)
})
test('依赖就绪但目录重叠时自动串行',()=>{
  const a=step('A'), b=step('B')
  Object.assign(a.node.meta,{dag:'1',area:'lib'})
  Object.assign(b.node.meta,{dag:'1',area:'lib/api'})
  const run={steps:[a,b],index:0}
  assert.deepEqual(readyWave(run),[])
  b.node.meta.area='web'
  assert.deepEqual(readyWave(run),[0,1])
  run.readOnlyDirect=true
  assert.deepEqual(readyWave(run),[])
})

test('长引用保留末尾关键结论，测试证据精确到文件和后续编辑',()=>{
  assert.match(excerpt('普通段落\n'.repeat(5000)+'P0 风险：接口未完成',120),/接口未完成/)
  const t={tree:'v',activities:[{kind:'命令',label:'node --test a.mjs',status:'done'}]}
  assert.match(checkConflict([t],'v',['node --test a.mjs b.mjs']),/b.mjs/)
  t.activities.push({kind:'编辑',status:'done'})
  assert.match(checkConflict([t],'v'),/缺少/)
})

test('只从已交付且仍存在的文件获取历史线索，成本反馈区分缓存与返工',()=>{
  const turn={index:0,agent:'a',model:'m',domain:'backend',tree:'v',outcome:'ok',
    files:['api.js'],meter:[{total:100,read:50}],decision:{level:'high'}}
  const run={created:Date.now(),status:'merged',steps:[step('A')],snapshots:[turn]}
  assert.match(projectFacts([run],'修复 api.js',['api.js']),/api.js/)
  assert.equal(projectFacts([run],'修复 api.js',[]),'')
  run.status='discarded'
  assert.equal(projectFacts([run],'修复 api.js',['api.js']),'')
  const stats=()=>Object.values(statsFor([run]))[0]
  assert.equal(expectedTokens(stats()),50)
  run.snapshots.push({...turn,outcome:'rework'})
  assert(expectedTokens(stats())>50)
  assert.equal(stats().levels.high.wins,1)
})

test('同附件同权限可复用，分工权限或附件变化必须隔离',()=>{
 const a=step('A'),b=step('B','A')
 a.session='native'
 a.files=b.files='same'
 const run={auto:true,steps:[a,b],snapshots:[{index:0}]}
 assert.equal(sessionPlan(run,b,a)?.session,'native')
 b.node.meta.restrict='workspace'
 assert.equal(sessionPlan(run,b,a),undefined)
 a.node.meta.restrict='workspace'
 b.files='different'
 assert.equal(sessionPlan(run,b,a),undefined)
})

test('续接以最近一次请求为准，工具调用总量不会触发提前压缩',()=>{
  const a=step('A'), b=step('B','A')
  a.session='native'
  a.sessionSize=50000
  const turn={index:0,outcome:'ok',meter:[{total:100000,input:99000,read:95000},{total:1000,input:950,read:500}]}
  const run={auto:true,steps:[a,b],snapshots:[turn]}
  assert.equal(sessionPlan(run,b,a).session,'native')
  turn.meter.push({total:40000,input:39000,read:0})
  assert.equal(sessionPlan(run,b,a).restart,true)
  turn.outcome='failed'
  assert.equal(sessionPlan(run,b,a),undefined)
})

test('相同引用仅首次传入，保留显式约束，引用变化或独立验收不得续接',()=>{
  const a=step('A'),b=step('B','A')
  const run={auto:true,index:1,steps:[a,b],snapshots:[{index:0,outcome:'ok'}]}
  a.session='native'
  for(const s of [a,b]){
    s.node.meta.refs='r1'
    s.context.rows.unshift({key:'r1',role:'指定参考',fingerprint:'v1',body:'已有参考内容'},
      {key:'rule',role:'约束',fingerprint:'r',body:'禁止发布'})
    s.context.prompt='已有参考内容\n禁止发布\n'+s.context.prompt
    s.guide='项目结构骨架'
    s.prompt='执行规则\n'+s.guide+'\n'+s.context.prompt
  }
  const reuse=sessionPlan(run,b,a)
  assert.equal(reuse.session,'native')
  const {prompt}=dispatchPrompt(run,b,[],null,'',reuse)
  assert.match(prompt,/禁止发布/)
  assert.match(prompt,/B私有工作/)
  assert.doesNotMatch(prompt,/已有参考内容|项目结构骨架/)
  b.context.rows[0].fingerprint='v2'
  assert.equal(sessionPlan(run,b,a),undefined)
  b.context.rows[0].fingerprint='v1'
  b.node.meta.refs='r2'
  assert.equal(sessionPlan(run,b,a),undefined)
  b.node.meta.refs='r1'
  b.review=true
  assert.equal(sessionPlan(run,b,a),undefined)
})
