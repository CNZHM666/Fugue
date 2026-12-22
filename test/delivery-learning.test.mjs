import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deliveryHistory} from '../lib/delivery-cost.mjs'
import {localDraft} from '../lib/local-draft.mjs'
import {costHistory,difference,watchQuota} from '../lib/quota-cost.mjs'
import {rankModels,deliveryClass,forecast} from '../lib/routing.mjs'
import {localRoute} from '../lib/draft.mjs'
import {catalog} from '../lib/planning.mjs'
import {runReport} from '../lib/report.mjs'

test('单文件和有序清单在本地成稿，明确的验收保留',()=>{
  assert.equal(localDraft({title:'将 styles.css 中按钮的圆角改为 12px'}).steps[0].hint.level,'low')
  const title='按顺序修改：'
  const d=localDraft({title,originalRequest:title+'\n1. 修改 README.md 标题\n2. 执行 npm test\n验收：全部通过',
    initialDraft:true,refine:{steps:'初始输入'}})
  assert.deepEqual(d.steps.map(s=>s.title),['修改 README.md 标题','执行 npm test'])
  assert.equal(d.acceptance,'全部通过')
  assert.equal(localDraft({title:'第一步：修改文案；第二步：运行测试'}).steps.length,2)
})
test('保留复杂规划、引用、权限、锁定项和草稿修订',()=>{
  const title='修改 README.md 的标题'
  for(const extra of [{files:'x'},{modeKind:'plan'},{refine:{steps:'修改'}},{origin:{}},{locks:[['a']]},{reference:{}},
    {originalRequest:'修改 README.md 标题并部署到生产环境'},{originalRequest:'只读检查文案'},
    {originalRequest:'1. 修改文案\n3. 运行测试'},{originalRequest:'调整 a.txt 和 b.txt 的文案'}]){
    assert.equal(localDraft({title,...extra}),undefined)
  }
})

const resource=(models=['a','b'])=>({agent:'codex',protocol:'codex',available:true,models,reserve:5,
  windows:[{window:'weekly',at:Date.now(),remaining:45},{window:'5h',at:Date.now(),remaining:38}]})
const observation=(model,points,status='review_ready')=>({
  status,steps:[{goal:'g',node:{title:'修改 a.md 文案'},routing:{domain:'docs',level:'low'}}],
  snapshots:[{index:0,agent:'codex',model,outcome:'ok'},
    {index:0,agent:'codex',model,kind:'adjust',outcome:status==='failed'?'failed':'ok',
      quotaCost:{calls:2,windows:{weekly:{points},'5h':{points:0.1}}}}]})
test('整项任务按领域、成本、返工和交付结果学习，合并样本不当作单次',()=>{
  const runs=Array.from({length:5},(_,i)=>[observation('a',9,i===1?'failed':'merged'),observation('b',1)]).flat()
  const r={...resource(),deliveries:deliveryHistory(runs)}
  assert.deepEqual(costHistory(runs),{})
  const shape=deliveryClass('修改 a.md 文案','docs','low',1,false,false)
  const record=r.deliveries[JSON.stringify(['codex','a',shape,''])]
  assert.deepEqual(record.weekly,{count:5,wins:4,positive:5,points:45,calls:10})
  const pick=localRoute([{title:'修改 a.md 文案'}],catalog([r]),{},'economy',false)[0]
  assert.equal(pick.token,'@codex:b')
  assert.match(pick.reason,/同类任务/)
  assert.equal(localRoute([{title:'修改 a.md 文案',assignment:'@codex:a'}],catalog([r]),{},'economy',false)[0].token,'@codex:a')
  assert.equal(rankModels({title:'修改 a.md 文案',delivery:shape+'/wrong'},[r],'economy')[0].model,'a')
  assert.equal(runReport(runs[0]).observedUsage[0].windows.weekly.calls,2)
})
test('不从跨模型、部分采样和未结束任务推断整个模型成本',()=>{
  const mixed=observation('m',3),partial=observation('m',4)
  mixed.snapshots[0].model='other'
  partial.snapshots[1].quotaCost.calls=1
  assert.deepEqual(deliveryHistory([mixed,partial,observation('m',5,'running')]),{})
  const one=observation('m',3)
  one.steps[0].planIds=['p']
  assert.deepEqual(deliveryHistory([one]),{})
  const plan={planning:true,planId:'p',model:'m',agent:'codex',quotaCost:{windows:{weekly:{points:1}}}}
  const history=Object.values(deliveryHistory([one],[plan]))[0]
  assert.equal(history.weekly.points,4)
  assert.equal(history.weekly.calls,3)
  assert.equal(history['5h'],undefined)
})
test('同时检查两个窗口，周额度可能先耗尽，不把百分比相加',()=>{
  const r=resource()
  const samples=(model,points)=>Array.from({length:5},()=>({agent:'codex',model,outcome:'ok',
    quotaCost:{windows:{weekly:{points},'5h':{points:0.5}}}}))
  r.costs=costHistory([{snapshots:[...samples('a',21),...samples('b',1)]}])
  assert.equal(rankModels({title:'更新代码'},[r],'economy')[0].model,'b')
  const unit={token:'@codex:a',role:'work'}
  assert.equal(forecast([unit],[r]).low,false)
  assert.equal(forecast([unit,unit],[r]).low,true)
  const snap=(at,reset)=>({windows:{weekly:{at,remaining:10-at,reset:99},'5h':{at,remaining:10-at,reset}}})
  assert.deepEqual(Object.keys(difference(snap(1,9),snap(3,20),2).windows),['weekly'])
})
test('自然间隙的即时读数可拆开连续调用，慢查询返回不重复入账',async()=>{
  let release
  const pending=new Promise(resolve=>{release=resolve})
  const s={probe:()=>pending,costReading:()=>({protocol:'codex',key:'split',reading:{windows:{weekly:{...state}}}})}
  const state={at:Date.now(),reset:Date.now()+200000,remaining:45}
  const a={usageId:'g'},b={usageId:'g'}
  const first=watchQuota(s,a,'m','codex')()
  state.remaining=44
  state.at=Date.now()+3
  const second=watchQuota(s,b,'m','codex')
  assert.equal(a.quotaCost.windows.weekly.points,1)
  state.remaining=42
  state.at+=4
  await second()
  release()
  await first
  assert.equal(b.quotaCost.windows.weekly.points,2)
  assert.equal(a.quotaCost.kind,'single')
})

