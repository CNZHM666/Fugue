import test from 'node:test'
import assert from 'node:assert/strict'
import {recordTransition,projectResults,linkedRuns,continueLinked} from '../lib/agent-loop.mjs'
import {mayAutoStart} from '../lib/agent-dialog.mjs'
import {readIntent,noDelegation,critical,exclusiveFile} from '../lib/intent.mjs'
import {canResumeWave} from '../lib/parallel.mjs'
import {permitted} from '../lib/routing.mjs'

const consent=(text,b={})=>mayAutoStart(text,{action:'execute_plan',request:text},b)
test('主 Agent · 单独的分工、文件与编号限制不会撤销用户明确的编辑请求',()=>{
  for(const text of ['请修改 README.md 的标题，自己完成','请修改 README.md 的标题，不要委派',
    '请修改 README.md 的标题，其他文件保持不变','请修改 README.md 的标题，不要改其他文件',
    '请创建 notes.txt 并写入 FIRST，编号不得写入文件','请创建 notes.txt 并写入 FIRST，编号只放在答复里']){
    assert.equal(readIntent(text),false,text)
    assert.equal(consent(text),true,text)
    assert.equal(consent(text,{reference:'样例'}),false)
  }
  assert.equal(noDelegation('请修改 README.md 的标题，不要委派'),true)
  assert.equal(exclusiveFile('请修改 docs/README.md，不要改其他文件'),'docs/README.md')
  assert.equal(critical('请把并发上限的按钮文字改为「运行数量」'),false)
  assert.equal(critical('请把并发上限改为 4，更新按钮文字'),true)
  for(const text of ['请修改 README.md 的标题，不要委派，先不要执行','请修改 README.md，不要修改文件',
    '请修改 README.md，不要改其他文件，只读','请修改 README.md 可以吗？','引用：“请修改 README.md”',
    '请修改 README.md，不要委派也不要执行','请创建 notes.txt，禁止写入文件'])
    assert.equal(consent(text),false,text)
})

test('主 Agent · 默认允许选型，保留节省、手动、禁用与旧的明确高消耗策略',()=>{
  const row={cost:'高',model:'big'}
  assert.equal(permitted(row,{},'balanced','low'),true)
  assert.equal(permitted(row,{},'economy','high'),false)
  for(const expensive of ['manual','never','complex'])assert.equal(permitted(row,{expensive},'balanced','low'),false)
  assert.equal(permitted(row,{expensive:'never'},'balanced','high',true),false)
})

function fixture(){
  const r={id:'a',index:0,title:'修改标题',status:'running',updated:10,origin:{thread:'t',uid:'goal',key:'key'},
    steps:[{goal:'goal',node:{meta:{uid:'one'}}}],snapshots:[]}
  const calls=[]
  const engine={scheduler:{settings:()=>({autoExecute:true})},runs:new Map([['a',r]]),action:(...args)=>calls.push(args)}
  const thread={id:'t',turns:[{link:{uid:'goal',run:'a'}}]}
  return {engine,r,calls,thread}
}
test('主 Agent · 同版本结果去重、跨重启回读、部分交付不继承原版本检查',()=>{
  const {engine,r,thread}=fixture()
  recordTransition(r)
  recordTransition(r)
  assert.equal(r.loop.length,1)
  r.snapshots.push({tree:'old',handoff:{checks:[['old test','done']]}},{tree:'new',handoff:{checks:[['check','done']]}})
  r.status='review_ready'
  r.files=['one.md','two.md']
  recordTransition(r)
  assert.equal(r.loop.at(-1).passed,1)
  const stored=JSON.parse(JSON.stringify(r))
  engine.runs.set(r.id,stored)
  let result=projectResults(engine,{thread})
  assert.equal(result.thread.turns[0].link.result.version,'new')
  assert.equal(thread.turns[0].link.result,undefined)
  stored.status='merged'
  stored.deliveryResult={kind:'exported',tree:'selected',verification:'unverified',recoveryFile:'other.patch'}
  recordTransition(stored)
  result=projectResults(engine,{thread})
  assert.match(result.thread.turns[0].link.result.summary,/已导出分支.*未验证.*补丁/)
  assert.equal(result.thread.turns[0].link.result.passed,0)
  assert.equal(linkedRuns(engine,thread).length,1)
})
test('主 Agent · 继续只恢复唯一且可安全恢复的原运行，审批、额度和交付不被重放',()=>{
  const {engine,r,calls,thread}=fixture()
  r.status='interrupted'
  r.checkpoint={cause:'stop'}
  const next=()=>{recordTransition(r);return continueLinked(engine,thread,{text:'继续'})}
  for(const key of ['direct','fullAccess','interactive','quotaWait','conflict','pendingQuestion','approval']){
    r[key]=true
    next()
    delete r[key]
  }
  r.status='review_ready'
  next()
  r.status='interrupted'
  engine.runs.set('b',{id:'b',title:'另一个',status:'running',steps:[{goal:'goal'}]})
  assert.match(next(),/多个/)
  engine.runs.delete('b')
  assert.deepEqual(calls,[])
  assert.match(next(),/已继续原任务/)
  assert.deepEqual(calls,[['a','resume']])
  r.status='merged'
  next()
  assert.equal(calls.length,1)
})
test('主 Agent · 同时限额的并行分工必须有明确、不重叠且未越界的检查点',()=>{
  const first={area:'src/a',files:['src/a/main.js']}
  assert.equal(canResumeWave([first,{area:'docs',files:['docs/manual.md']}]),true)
  for(const other of [{area:'src',files:[]},{area:'',files:[]},{area:'docs',files:['secret.txt']}])
    assert.equal(canResumeWave([first,other]),false)
})
