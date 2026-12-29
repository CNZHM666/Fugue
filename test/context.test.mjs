import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {dispatchPrompt,failedCheck,extract,checkConflict} from '../lib/handoff.mjs'
import {displayCaption,titleKey,choose} from '../lib/routing.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {sources} from '../lib/knowledge.mjs'

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-meter-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  fs.mkdirSync(path.join(root,'.agent-runs'))
  return root
}
test('标题变更后过期的展示名不覆盖新任务',()=>{
  const label=titleKey('原文')+'.'+encodeURIComponent('重写README')
  assert.equal(displayCaption('原文',label),'重写 README')
  assert.equal(displayCaption('新版',label),'')
})
test('交接保留风险、全量约束与差异，并区分旧证据',()=>{
  const diff='x'.repeat(15000),instruction='禁止变更其他文件'
  const source={node:{title:'A'},last:'未验证移动端。'+'过时消息'.repeat(1600)+'。风险：超时'}
  const turn={index:0,tree:'old',files:['a.md'],activities:[{kind:'命令',label:'node verify.cjs',status:'done'}]}
  const {prompt,metrics}=dispatchPrompt({steps:[source],snapshots:[turn]},{goal:'g',prompt:instruction},[{source}],{diff,reviewTree:'new'},'补充内容')
  for(const word of [instruction,diff,'补充内容','旧版本','未验证移动端','风险','a.md'])assert(prompt.includes(word))
  assert(metrics.saved>3000 && metrics.over)
  assert.equal(extract('a',12),'a')
})
test('后续其他命令成功不能覆盖失败的验证',()=>{
  const cmd=(label,status)=>({activities:[{kind:'命令',label,status}]})
  const turns=[cmd('npm test','failed'),cmd('node verify.cjs','done')]
  assert(failedCheck(turns))
  assert(!failedCheck([...turns,cmd('npm test','done')]))
})
test('快照只限目标与本步均明确授权的小文档，按实际内容刷新',t=>{
  const cwd=fixture(t),file=path.join(cwd,'About.md')
  const step={node:{title:'改 About.md'},goal:'g',goalTitle:'改 About.md',routing:{level:'low'},prompt:'work'}
  const render=()=>dispatchPrompt({cwd},step,[]).prompt
  fs.writeFileSync(file,'old'); assert.match(render(),/old/)
  fs.writeFileSync(file,'new'); assert.match(render(),/new/)
  step.node.title='改 ../About.md';assert.equal(render(),'work')
  step.node.title='改 About.md';step.goalTitle='其他';assert.equal(render(),'work')
})
test('可选决策超出预算不截断成半句，必要约束去重',()=>{
  const n={title:'目标',line:3,parent:null,meta:{}}
  const c={title:'约束：只读',kind:'constraint',parent:null,meta:{}}
  const context=sources([{...c,line:1},{...c,line:2}],n,{items:[{id:'a',name:'过长',type:'决策',body:'a'.repeat(3000)}]},200)
  assert.equal(context.prompt,'约束：只读\n任务：目标')
})
test('项目用量含历史未关联规划与返工，缺失保留为空',t=>{
  const root=fixture(t)
  const turn={time:3,index:0,kind:'执行',meter:[{model:'m',total:7}]}
  const run={id:'a',steps:[{goal:'g',planIds:['p'],goalTitle:'A'}],snapshots:[turn,{...turn,meter:undefined}]}
  const scheduler=new Scheduler({root,runs:new Map([['a',run]])})
  scheduler.recordPlan({...turn,planId:'p'})
  scheduler.recordPlan({...turn,time:2})
  const all=scheduler.summary(2,true)
  assert.equal(all.total,21)
  assert.equal(all.groups.length,2)
  assert.equal(all.missing,1)
  assert.equal(all.groups[0].calls.find(x=>x.retry).total,null)
  assert.equal(scheduler.summary(3).total,14)
})
test('任务按模型合并规划、执行、重试与子任务的全部读数',t=>{
  const root=fixture(t)
  const turn={time:3,index:0,kind:'执行',meter:[{model:'a',total:7},{model:'b',total:5}]}
  const run={id:'r',steps:[{goal:'g',planIds:['p'],goalTitle:'A'}],snapshots:[turn,turn],
    dynamicSubtasks:[{...turn,meter:[{model:'b',total:11}]}]}
  const scheduler=new Scheduler({root,runs:new Map([['r',run]])})
  scheduler.recordPlan({...turn,planId:'p'})
  const all=scheduler.summary(2,true)
  assert.equal(all.groups.length,1)
  assert.equal(all.groups[0].total,47)
  assert.equal(all.total,47)
  assert.deepEqual(all.groups[0].models.map(m=>[m.model,m.total]),[['b',26],['a',21]])
})
test('耗时与 Token 供参考，预留额度优先',()=>{
  const models=['a-mini','b-mini']
  const stats=Object.fromEntries(models.map((id,i)=>[JSON.stringify(['codex',id,'docs']),{count:8,metered:8,wins:8,tokens:i?8000:240000,ms:i?80000:700000,accepted:8}]))
  const resource={agent:'codex',available:true,protocol:'codex',stats,models}
  assert.equal(choose({title:'README 文案',level:'low',domain:'docs'},[resource]).model,models[0])
  assert.equal(choose({title:'README 文案',level:'low',domain:'docs'},[{...resource,reserve:10}]),undefined)
})

test('旧版测试无法为新变更背书',()=>{
  const checked=tree=>({tree,activities:[{kind:'命令',label:'node verify.cjs',status:'done'}]})
  assert.match(checkConflict([checked('a')],'b'),/旧版本/)
  assert.equal(checkConflict([checked('a'),checked('b')],'b'),'')
})

test('复核包含实际 HEAD、完整短命令清单和实际变更范围',()=>{
  const activities=Array.from({length:6},(_,i)=>({kind:'命令',label:'read '+i,status:'done'}))
  const run={base:'old',snapshots:[{activities}]}
  const {prompt}=dispatchPrompt(run,{goal:'x',prompt:'检查'},[],{head:'new',files:['changed.js'],diff:'diff'})
  assert(prompt.includes('read 0') && prompt.includes('read 5'))
  for(const s of ['old','new','changed.js','非系统审计'])assert(prompt.includes(s))
})

test('切换到高难度或独立复核时不因上一轮模型而降低质量',()=>{
  const at=Date.now()
  const models=['gemini-4-neon-low','claude-sonnet-5-5-low']
  const pool=[{agent:'antigravity',protocol:'antigravity',models,available:true,windows:[
    {group:'Gemini Models',window:'5h',remaining:96.37,at},
    {group:'Claude and GPT models',window:'5h',remaining:87.82,at}
  ]}]
  const first=choose({title:'README 文案',level:'low',domain:'docs'},pool)
  assert.equal(first.model,models[0])
  for(const review of [false,true])
    assert.equal(choose({title:'重构队列',level:'high',review},pool).model,models[0])
  pool[0].reserve=10
  pool[0].windows[1].remaining=5
  assert.equal(choose({title:'重构队列'},pool).model,models[0])
})

test('每条必需测试都要有对应版本的成功记录',()=>{
  const cmd=(label,tree,status='done')=>({tree,activities:[{kind:'命令',label,status}]})
  const a=cmd('npm test','old'), b=cmd('node verify.cjs','new')
  assert.match(checkConflict([a,b],'new'),/旧版本/)
  assert.match(checkConflict([b],'new',['npm test']),/缺少/)
  assert.match(checkConflict([cmd('node verify.cjs','new','unknown')],'new'),/缺少/)
  assert.equal(checkConflict([a,b,cmd('npm test','new')],'new',['npm test']),'')
  assert.equal(checkConflict([],'new',['禁止运行 npm test']),'')
})

test('同一账号一个额度组触顶后还能改派到另一个额度组',()=>{
  const id='groupfallback',models=['gemini-4-neon-low','claude-sonnet-5-5-low']
  const commands={[id]:{protocol:'antigravity',command:process.execPath,models}}
  const scheduler=new Scheduler({commands,runs:new Map(),agentNames:()=>[id]},()=>({pool:[id],reserve:5}),()=>{},()=>({}))
  const windows=['Gemini Models','Claude and GPT models'].map(group=>({group,window:'5h',remaining:80}))
  scheduler.observe(id,{windows})
  const step={agent:id,node:{title:'README 文案',level:'low',domain:'docs'},routing:{owner:id,pool:[id],mode:'balanced'}}
  scheduler.select(step)
  assert.equal(step.model,models[0])
  assert.equal(scheduler.block(id,models[0]),windows[0].group)
  scheduler.select(step)
  assert.equal(step.model,models[1])
  scheduler.block(id,models[1])
  assert.throws(()=>scheduler.select(step),/限额/)
})
test('显式要求不同模型复核时排除执行者，预留额度优先',()=>{
  const pool=[{agent:'codex',protocol:'codex',models:['a','b'],available:true}]
  assert.equal(choose({title:'审阅',review:true,excludeModels:['a']},pool).model,'b')
  assert.equal(choose({title:'审阅',review:true},[{...pool[0],reserve:5}]),undefined)
})

test('历史任务按计划、草稿和未执行步骤的 ID 关联，冲突不按同名任务猜测',t=>{
  const root=fixture(t)
  fs.writeFileSync(path.join(root,'PLAN.md'),'- 同名 <!-- kind:group uid:a goal:1 plans:p,dup -->\n- 同名 <!-- kind:group uid:b goal:1 plans:dup -->')
  fs.writeFileSync(path.join(root,'.agent-runs','goal-draft.json'),JSON.stringify({title:'草稿',planIds:['draft']}))
  const scheduler=new Scheduler({root,runs:new Map([['r',{id:'r',steps:[{goal:'b',planIds:['q']}]}]])})
  for(const planId of ['p','q','dup','draft'])scheduler.recordPlan({planId,time:2,meter:[{model:'m',total:5}]})
  const groups=scheduler.summary(0,'compact').groups
  assert.deepEqual(groups.map(g=>[g.id,g.total]),[['a',5],['b',5],['plans',5],['draft-draft',5]])
  assert.equal(groups[2].title,'其他用量')
})
test('时段列表和完整任务分开统计，跨运行合并规划、复核与重试，隔离同名任务',t=>{
  const root=fixture(t)
  const turn={time:50,index:0,meter:[{model:'x',total:7}]}
  const run=(id,goal,time)=>({id,steps:[{goal,goalTitle:'A',planIds:goal==='g'?['p']:[],review:true}],snapshots:[{...turn,time}]})
  const scheduler=new Scheduler({root,runs:new Map([['r',run('r','g',50)],['old',run('old','g',5)],['other',run('other','h',7)]])})
  scheduler.recordPlan({...turn,planId:'p',time:2,usageId:'g'})
  scheduler.recordPlan({...turn,planId:'p2',time:3,usageId:'g',meter:[{model:'y',total:6}]})
  const period=scheduler.summary(40,'compact').groups
  assert.equal(period.length,1)
  assert.equal(period[0].total,7)
  assert.equal(period[0].models,undefined)
  const full=scheduler.summary(0,'compact',null,{id:'g'}).groups
  assert.deepEqual(full,scheduler.summary(0,'compact',null,{runId:'r'}).groups)
  assert.equal(full[0].total,27)
  assert.deepEqual(full[0].models.map(m=>[m.model,m.total]),[['x',21],['y',6]])
})
