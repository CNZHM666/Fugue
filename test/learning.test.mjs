import test from 'node:test'
import assert from 'node:assert/strict'
import {changeRule,collectEvidence,consumeSelection,effortChoice,isCorrection,learnedPick,learnedRules,
  learningReport,observeRun,planningAdvice,recordSelection,sameSeries,selectionSource,taskPattern,topicOf} from '../lib/learning.mjs'
import {rankModels,statsFor,updatePreferences} from '../lib/routing.mjs'
import {localRoute} from '../lib/draft.mjs'
import {catalog} from '../lib/planning.mjs'

const now=Date.now(),day=86400000
function task(i,model='bravo',opts={}){
  const choice={source:'manual',topic:'ui',role:'work',protocol:'codex',model,effort:'high',level:'medium',...opts}
  const turn={choice,index:0,selection:choice.source,outcome:'ok',domain:'ui',model,agent:'codex-personal',effort:choice.effort}
  return {created:now-i,id:'case-'+i,status:'merged',learning:{topic:'ui',workflow:['single']},snapshots:[turn]}
}
const samples=(n,model,opts)=>Array.from({length:n},(_,i)=>task(i,model,opts))
const evidence=(n,model,opts)=>collectEvidence(samples(n,model,opts),{},now)
const habits=(n=5,model,opts)=>learnedRules(evidence(n,model,opts),[],{},{},now)
const resource=(learning,more={})=>({available:true,protocol:'codex',agent:'codex-work',models:['alpha','bravo'],
  efforts:{default:['low','medium','high']},learning,...more})
const rank=(learning,more={},item={},mode='balanced')=>rankModels({title:'修改侧栏按钮',...item},[resource(learning,more)],mode,'',now)
const byModel=rules=>rules.find(r=>r.kind==='model')
test('改选只比较原选择与最终项，账号接力、取消和沿用默认不投票',()=>{
  const profiles={second:{protocol:'codex'}}
  assert.equal(selectionSource('@codex:a','@second:a',profiles),'')
  assert.equal(selectionSource('@codex:a','@second:a~low',profiles),'effort')
  assert.equal(selectionSource('@codex:a','@codex:b'),'override')
  assert.equal(selectionSource('@codex:a','@codex:a'),'')
  assert.equal(selectionSource('@codex:a',''),'')
  assert.equal(selectionSource('','@codex:a'),'manual')
  const s={model:'a',node:{title:'优化侧边栏'}}
  recordSelection(s,'manual','codex',{level:'medium'})
  assert.equal(consumeSelection(s).choice.topic,'ui')
  assert.equal(consumeSelection(s).selection,'inherited')
  recordSelection(s,'manual','codex',{level:'medium'})
  s.relayed=true
  assert.deepEqual(consumeSelection(s),{selection:'relay'})
})
test('有效样本按独立任务去重，待验收、失败、重试、撤销与被中途替换的选择不计',()=>{
  const a=task(0)
  for(const status of ['review_ready','discarded','interrupted','failed','blocked','running'])
    assert.equal(observeRun({...a,status}).length,0)
  for(const prop of ['restored','undone'])assert.equal(observeRun({...a,[prop]:true}).length,0)
  for(const change of [{selection:'relay'},{outcome:'failed'},{rework:true},{model:'other'},{failover:true},{choice:undefined}])
    assert(!byModel(observeRun({...a,snapshots:[{...a.snapshots[0],...change}]})))
  assert.equal(collectEvidence([a,a,a]).filter(x=>x.kind==='model').length,1)
  const final=task(1,'alternate',{source:'switch'}).snapshots[0]
  a.snapshots.push({...final,kind:'followup',modelSwitch:{automatic:false}})
  assert.equal(byModel(observeRun(a)).value,JSON.stringify(['codex','alternate']))
  assert(!JSON.stringify(observeRun(a)).includes('personal'))
  assert(!byModel(observeRun(task(1,'a',{source:'effort'}))))
})
test('普通追问不扣分，纠错只扣前一模型且不作为成功偏好',()=>{
  const a=task(0)
  const next={index:0,kind:'followup',user:'同时调整配色',agent:'other',model:'alpha',outcome:'ok',domain:'ui'}
  a.snapshots.push(next)
  assert(byModel(observeRun(a)))
  assert(!isCorrection(next.user))
  const original=JSON.stringify(['codex-personal','bravo','ui'])
  assert.equal(statsFor([a])[original].followups,1)
  assert(!statsFor([a])[original].corrections)
  next.user='你刚才改错了，按钮还是无法点击'
  assert.equal(statsFor([a])[original].corrections,1)
  assert(!byModel(observeRun(a)))
})
test('三次弱推荐，五次稳定后调整同模型同难度的强度，保留用户明确设置',()=>{
  assert.equal(habits(2).length,0)
  assert.equal(byModel(habits(3)).score,4)
  assert(!byModel(habits(3)).strong)
  assert.equal(rank(habits(3))[0].effort,'medium')
  const rules=habits(),first=rank(rules)[0]
  assert.equal(first.model,'bravo')
  assert.equal(first.effort,'high')
  assert.match(first.reason,/手动选择 5\/5/)
  assert.equal(first.factors['使用习惯'],10)
  const rows=catalog([resource(rules)])
  const [auto,fixed]=localRoute([{title:'调整侧栏按钮'},{title:'调整页面颜色',assignment:'@codex-work:alpha~low'}],rows,{},'balanced',false)
  assert.equal(auto.token,'@codex-work:bravo~high')
  assert.equal(fixed.token,'@codex-work:alpha~low')
  for(const params of [[['medium'],'medium','balanced'],[['high'],'high','balanced'],[['high'],'medium','economy'],[['high'],'medium','balanced',true]])
    assert.equal(effortChoice('medium',{effort:'high'},...params),'medium')
  assert(!rank(rules,{}, {title:'升级 API 服务'})[0].habit)
  assert(!rank(rules,{}, {review:true})[0].habit)
  assert(!rank(rules,{}, {readOnly:true})[0].habit)
})
test('偏好不能突破硬排除、能力和额度限制，失败率高时停用加分',()=>{
  const rules=habits()
  assert.deepEqual(rank(rules,{preferences:{excludedModels:['codex:bravo']}}).map(x=>x.model),['alpha'])
  assert.equal(rank(rules,{textOnly:['bravo']},{vision:true})[0].model,'alpha')
  assert.equal(rank(rules,{reserve:20,quota:{remaining:5,at:now}}).length,0)
  assert(!rank(rules,{preferences:{choices:false}}).some(x=>x.habit))
  const modelStats={'["codex","bravo","ui"]':{count:5,wins:1}}
  assert(!rank(rules,{modelStats}).some(x=>x.habit))
  assert.equal(rank(rules,{modelStats})[0].model,'alpha')
})
test('同协议多个账号共用能力样本，各自额度仍独立',()=>{
  const runs=samples(5)
  runs[0].snapshots[0].agent='work'
  assert.equal(Object.keys(statsFor(runs)).length,2)
  const pooled=statsFor(runs,now,()=> 'codex')
  assert.equal(pooled['["codex","bravo","ui"]'].wins,5)
  const resources=['work','personal'].map(agent=>resource(habits(),{agent,modelStats:pooled,reserve:10,
    quota:{at:now,remaining:agent==='work'?3:80}}))
  const picks=rankModels({title:'优化侧边栏'},resources)
  assert.equal(picks[0].agent,'personal')
  assert.equal(picks[0].model,'bravo')
  assert.equal(picks.length,2)
})
test('本项目优先，跨项目起步保守、按时间衰减，不导出输入或目录',()=>{
  const local=evidence(3),shared=evidence(12,'alpha')
  assert.equal(learnedRules([],evidence(4)).length,0)
  assert.deepEqual(JSON.parse(byModel(learnedRules(local,shared)).value),['codex','bravo'])
  const merged=byModel(learnedRules(local,shared,{}, {projectFirst:false}))
  assert(merged.cross&&merged.score<10)
  assert.equal(JSON.parse(merged.value)[1],'alpha')
  assert(!byModel(learnedRules([...local,...evidence(3,'other')])))
  assert(byModel(learnedRules(local,[],{},{},now+45*day)).score<4)
  assert.equal(learnedRules(local,[],{},{},now+182*day).length,0)
  const record=task(0)
  record.title='private prompt'
  record.snapshots[0].prompt='private prompt'
  record.snapshots[0].cwd='private path'
  assert(!JSON.stringify(collectEvidence([record])).includes('private'))
})
test('单项固定、暂停、项目范围和忘记可撤回，重新学习保留任务',()=>{
  const rules=habits(),pick=byModel(rules),local=evidence(5)
  let controls={}
  const list=()=>learnedRules(local,[],controls)
  const edit=action=>{controls=changeRule(controls,list(),pick.group,action,now)}
  edit('pin')
  assert(byModel(list()).pinned)
  edit('local')
  assert(byModel(list()).local)
  edit('mute')
  assert.equal(learnedPick(resource(list()),'bravo','ui','work','medium').score,0)
  edit('mute');edit('pin')
  assert(!byModel(list()).pinned)
  edit('forget')
  assert(!byModel(list()))
  assert.throws(()=>edit('pin'),/偏好已变化/)
  const prefs=updatePreferences({}, {forget:true,choices:true,projectFirst:true},[],now+1)
  assert.equal(collectEvidence(samples(5),prefs).length,0)
  assert.equal(learnedRules(local,[],{},prefs).length,0)
  assert.deepEqual(collectEvidence(samples(5),{choices:false}),[])
  const shared=learnedRules([],local)
  const limited=changeRule({},shared,pick.group,'local')
  assert(byModel(learnedRules([],local,limited)).local)
})
test('新版本只获得弱参考，不跨系列也不绕过旧型号排除',()=>{
  const rules=habits(5,'gpt-5.5-luna')
  assert(sameSeries('gpt-5.6-luna','gpt-5.5-luna'))
  assert(!sameSeries('gpt-5.6-astra','gpt-5.5-luna'))
  assert(!sameSeries('gpt-5.4-luna','gpt-5.5-luna'))
  const pick=more=>learnedPick(resource(rules,more),'gpt-5.6-luna','ui','work','medium')
  assert.equal(pick().score,1.5)
  assert.equal(pick({knownModels:['gpt-5.5-luna']}).score,0)
  assert.equal(pick({preferences:{excludedModels:['codex:gpt-5.5-luna']}}).score,0)
  assert.equal(pick({protocol:'other'}).score,0)
  assert(!pick().effort)
})
test('项目流程仅给出当前目标范围内的规划建议，手动分工、独立复核和测试构建分开',()=>{
  const step=model=>({learningChoice:{model,source:'explicit',protocol:'codex'}})
  const pattern=taskPattern('优化按钮，完成后帮我测试并重新构建 exe，独立复核',[step('a'),step('b')])
  assert.deepEqual(pattern,{topic:'ui',workflow:['split','team','verify','package','review']})
  const r=samples(5).map(x=>({...x,learning:pattern}))
  const hints=planningAdvice(learnedRules(collectEvidence(r)),'改进选中态')
  assert.match(hints,/按依赖拆分/)
  assert.match(hints,/多模型协作/)
  assert.match(hints,/若用户要求构建/)
  assert.match(hints,/禁止额外增加操作/)
  assert.equal(planningAdvice(learnedRules(collectEvidence(r)),'写文档'),'')
  assert.equal(planningAdvice(habits(3),'优化界面'),'')
  assert.equal(taskPattern('只读分析，不需要打包',[{}]).workflow.length,0)
  assert.equal(taskPattern('优化按钮，不要测试，不要打包',[{}]).workflow.length,0)
  assert.equal(topicOf('分析产品设计'),'design')
  assert.equal(topicOf('打包当前项目'),'build')
  assert.equal(topicOf('桌面托盘'),'desktop')
  assert.equal(topicOf('排查报错'),'test')
})
test('自动推荐只统计交付结果，不作为新的手动选票',()=>{
  const runs=samples(4)
  for(const run of runs){
    const t=run.snapshots[0]
    delete t.choice
    t.selection='automatic'
    t.decision={habit:true}
    run.learning.workflow=[]
  }
  runs[1].undone=true
  runs[2].snapshots[0].rework=true
  runs[3].status='failed'
  assert.deepEqual(learningReport(runs),{examples:0,used:4,delivered:2,clean:1})
  assert.deepEqual(collectEvidence(runs),[])
})
