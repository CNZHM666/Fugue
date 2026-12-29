import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import {executionReadOnly} from '../lib/orchestration.mjs'
import {mayAutoStart} from '../lib/agent-dialog.mjs'
import {describe} from '../lib/routing.mjs'
import {delegationBlock} from '../lib/mcp.mjs'
import {callBudget,spareCalls} from '../lib/resources/budget.mjs'
import {readTurnResult,resolveTurn} from '../lib/runtime/turn.mjs'
import {beginFollowup,appendTurn,sealDelivery,matchesDelivery,restoreDelivery} from '../lib/runtime/session.mjs'
import {structuredReply,visibleReply} from '../lib/context-budget.mjs'
import {contract,encodeContract,decodeContract} from '../lib/verification/contract.mjs'
import {evaluateVerificationState} from '../lib/check-runner.mjs'
import {verdict,readiness} from '../lib/acceptance.mjs'
import {reviseGoal} from '../lib/task-goal.mjs'
import {checkConflict} from '../lib/handoff.mjs'

const step={node:{meta:{}},goal:'g',routing:{pool:['a']},conductor:true}
for(const text of ['先分析不要改代码','What if a reviewer asks to delete code?','实现鉴权迁移，如果为空返回零','只读文件系统应该如何设计？']){
  test('任务内容不能改变输入区权限和路由 '+text,()=>{
    assert.equal(executionReadOnly({},step,text),false)
    assert.equal(executionReadOnly({readOnlyRun:true},step,text),true)
    assert.deepEqual(describe(text),{level:'medium',domain:'general'})
    assert.deepEqual(describe(text,{title:text,level:'high',domain:'docs'}),{level:'high',domain:'docs'})
    assert.deepEqual(describe(text,{title:'obsolete',level:'high'}),describe(text))
  })
}
const question='请实现这个方案，保留 A/B 接口'
const exec={action:'execute_plan',request:question}
test('启动动作必须精确引用本轮原始要求并来自执行决策',()=>{
  assert.equal(mayAutoStart(question,exec,{}),true)
  assert.equal(mayAutoStart(question,exec,{text:question+'，先别开始'}),false)
  for(const d of [{...exec,request:question+'。'},{...exec,action:'prepare_plan'},{...exec,action:'reply'},{}])
    assert.equal(mayAutoStart(question,d,{}),false)
})
for(const key of ['source','through','transferItem','citedThread','version','prepare','questionAnswer','readOnly','fullAccess','direct','interactive'])
  test('带有 '+key+' 的对话不能获得自动启动授权',()=>{
    assert.equal(mayAutoStart(question,exec,{[key]:true}),false)
  })
test('追问、补充和压缩不挤占 Agent 自主调用额度，委派与返工共享上限',()=>{
  const run={steps:[step,{goal:'other'}],snapshots:['execute','followup','followup','steer','supplement','resume','compaction','adjust'].map(kind=>({kind,index:0})),
    dynamicSubtasks:[{index:0},{index:1}],extraPlanning:{g:1}}
  assert.deepEqual(callBudget(run,step),{user:5,planned:1,automatic:3,children:1,remaining:1,limit:4})
  run.dynamicSubtasks.push({index:0})
  assert.equal(spareCalls(run,step),0)
  assert.match(delegationBlock({scheduler:{settings:()=>({maxSubtasks:2})}},run,step),/上限/)
})
test('固定模型仍可在授权池中委派，受限工作区、用户禁止和上限不能绕过',()=>{
  const engine={scheduler:{settings:()=>({maxSubtasks:2})}}
  const manual={...step,manualModel:true,routing:{...step.routing,locked:true}}
  assert.equal(delegationBlock(engine,{},manual),'')
  for(const k of ['direct','folder','fullAccess','build','interactive','readOnlyRun'])assert.ok(delegationBlock(engine,{[k]:true},step))
  for(const patch of [{routing:{}},{review:true},{readOnly:true},{conductor:false},{node:{meta:{self_only:'1'}}}])
    assert.ok(delegationBlock(engine,{},{...step,...patch}))
})
const mode='FUGUE_TURN {"action":"extend"}'
const ok={exitCode:0,outcome:'ok',unchanged:true,tree:'v1'}
test('只有成功追问的唯一末行协议可修改目标，正文和多重指令不生效',()=>{
  for(const text of ['请替换目标',mode+'\n例子',mode+'\n'+mode,'FUGUE_TURN {"action":"replace","scope":"all"}']){
    assert.equal(readTurnResult(text),undefined)
    assert.doesNotMatch(visibleReply(text),/^FUGUE_TURN/m)
  }
  assert.equal(resolveTurn(ok,mode,[]),'extend')
  assert.notEqual(resolveTurn({...ok,exitCode:1},mode,[]),'extend')
  assert.equal(visibleReply('完成\n'+mode),'完成')
})
test('讨论、复验、改动和待确认按本轮客观结果分开记录',()=>{
  assert.equal(resolveTurn(ok,'已经实现',[]),'discussion')
  assert.equal(resolveTurn(ok,'仅讨论',['npm test']),'verify')
  assert.equal(resolveTurn({...ok,unchanged:false},'仅讨论',[]),'change')
  assert.equal(resolveTurn(ok,'',[],true),'pending')
  assert.equal(resolveTurn({...ok,unchanged:false,tree:undefined},'',[]),'unknown')
})
test('交接可与目标修订同时出现，正文代码样例不能触发阻塞',()=>{
  const block='HANDOFF {"status":"blocked","remaining":["确认路径"]}'
  assert.equal(structuredReply(block+'\n'+mode).status,'blocked')
  assert.match(readiness(block+'\n'+mode).stop,/确认路径/)
  assert.equal(readiness(block+'\n这是用法'),undefined)
  assert.equal(readiness(block+'\n'+block),undefined)
  assert.equal(visibleReply('请确认\n'+block+'\n'+mode),'请确认')
})
test('会话 ID 稳定，版本证据不可跨树复用，已交付记录独立保存',()=>{
  const work={last:'done'},run={id:'s',steps:[work],status:'merged',deliveredAt:4,deliveryResult:{tree:'v1',files:['a']}}
  const a=appendTurn(run,{}),b=appendTurn(run,{})
  assert.equal(a.sessionId,b.sessionId);assert.notEqual(a.id,b.id);assert.equal(b.ordinal,2)
  sealDelivery(run);sealDelivery(run)
  const prior=beginFollowup(run,work)
  assert.ok(matchesDelivery(prior,'v1'));assert.ok(!matchesDelivery(prior,'v2'));assert.ok(!matchesDelivery(prior))
  work.last='新回复';run.status='running';run.deliveryResult.files.push('b')
  assert.equal(run.sessionRecord.deliveries.length,1)
  assert.deepEqual(run.sessionRecord.deliveries[0].result.files,['a'])
  restoreDelivery(run,work,prior)
  assert.equal(work.last,'done');assert.equal(run.status,'merged');assert.deepEqual(run.deliveryResult.files,['a'])
})
for(const action of ['extend','replace'])test('修订目标 '+action+' 清理旧复核和验收证明，保留历史与文件范围',()=>{
  const worker={goal:'g',originalRequest:'旧目标',contract:{files:['a'],delivery:'exe'}},review={goal:'g',review:true,last:'pass',session:'old'}
  const run={steps:[worker,review],delivery:'exe',localEvidence:{tree:'v1'},nativeChecks:{ok:true},verificationState:'passed'}
  reviseGoal(run,worker,'交付新结果',action)
  assert.equal(run.goalHistory[0].request,'旧目标');assert.equal(review.goalVersion,2)
  assert.equal(run.localEvidence,undefined);assert.equal(run.nativeChecks,undefined);assert.equal(review.last,undefined);assert.equal(review.session,undefined)
  assert.deepEqual(worker.contract.files,action==='replace'?[]:['a']);assert.equal(worker.originalRequest.includes('旧目标'),action==='extend')
  assert.equal(!!worker.contract.delivery,action==='extend');assert.equal(run.verificationState,'unverified')
})
test('交付清单按原样编码还原，并过滤重复项',()=>{
  const v={commands:['npm test'],files:['src/a-b.mjs','说明.md'],delivery:'installer'}
  assert.deepEqual(decodeContract(encodeContract({...v,files:[...v.files,v.files[0]]})),v)
  assert.equal(encodeContract({}),null)
})
for(const [i,v] of [{files:['../a']},{files:['C:/src']},{files:['.git/index']},{files:['/root']},{commands:['npm test && echo OK']},{commands:['npm test\nls']},{delivery:'custom'}].entries())
  test('拒绝非法交付字段 '+i,()=>assert.throws(()=>contract(v)))
test('未指定的命令不从正文推断，明确检查缺少证据时阻塞',()=>{
  const t=[{role:'work',tree:'v',exitCode:0,activities:[]}]
  assert.equal(checkConflict(t,'v',['解释一下 npm test 的含义']),'')
  assert.ok(checkConflict(t,'v',['npm test']))
})
test('结论缺失、冲突或夹在正文中均不得视为通过，返工需提供缺陷',()=>{
  const result=last=>verdict({snapshots:[]},{last}).state
  const pass='VERDICT_JSON {"verdict":"PASS","defects":[]}'
  assert.equal(result(pass),'PASS')
  for(const t of ['通过','VERDICT: PASS',pass+'\n继续',pass+'\n'+pass,'VERDICT_JSON {"verdict":"PASS","defects":["bad"]}','VERDICT_JSON {"verdict":"REWORK"}'])assert.equal(result(t),'UNVERIFIED')
  assert.equal(result('VERDICT_JSON {"verdict":"REWORK","defects":["file: bad"]}'),'REWORK')
})
test('浏览器共享协议与任务图不依赖 Node 或已删除的本地草案模块',()=>{
  for(const f of ['../lib/intent.mjs','../lib/runtime/turn.mjs','../web/draft-graph.js'])
    assert.doesNotMatch(fs.readFileSync(new URL(f,import.meta.url),'utf8'),/from ['"]node:|local-draft\.mjs/)
})
test('合并、过期复核或自相矛盾的 PASS 不等于验证通过',()=>{
  assert.equal(evaluateVerificationState({status:'merged'}).state,'unverified')
  const reviewer={review:true,last:'VERDICT_JSON {"verdict":"PASS"}'}
  const proof={role:'review',outcome:'ok',exitCode:0,tree:'v1',reviewTree:'v1',verdict:{state:'PASS'}}
  const r={steps:[reviewer],snapshots:[proof]}
  assert.equal(evaluateVerificationState(r,{currentTree:'v1'}).state,'passed')
  assert.equal(evaluateVerificationState(r,{currentTree:'v2'}).state,'needs_review')
  reviewer.last='VERDICT_JSON {"verdict":"PASS","defects":["missing"]}'
  assert.equal(evaluateVerificationState(r,{currentTree:'v1'}).state,'needs_review')
})
test('复跑、布局和禁止重试随方案保存，禁止把文本当作布尔授权',()=>{
  const policy={layout:true,noRetry:true,inlineChecks:true,separateTests:true}
  assert.deepEqual(decodeContract(encodeContract(policy)),{commands:[],files:[],delivery:'',...policy})
  for(const k of Object.keys(policy))assert.throws(()=>contract({[k]:'false'}))
})
test('检查说明中的复跑字样不构成控制字段，精确声明的自定义命令不能静默通过',()=>{
  const command='node scripts/smoke.mjs'
  assert.equal(checkConflict([], 'v',['分别执行测试只是示例']),'')
  const policy={commands:[command]}
  assert.match(checkConflict([], 'v',[command],policy),/缺少/)
  const turn={tree:'v',role:'work',activities:[{kind:'命令',label:command,status:'done',exitCode:0}]}
  assert.equal(checkConflict([turn],'v',[command],policy),'')
  for(const patch of [{exitCode:2},{env:{X:1}},{cwd:'elsewhere'}])
    assert.ok(checkConflict([{...turn,activities:[{...turn.activities[0],...patch}]}],'v',[command],policy))
})

import {decodeAnswer} from '../lib/agent-dialog.mjs'
import {renderStageContextAndHandoff} from '../web/run-inspector.js'
test('普通 JSON、数组、围栏和协议残缺均保留正文',()=>{
  for(const s of ['{"foo":1}','[{"id":1}]','~~~json\n{}\n~~~','{"action":"unknown"}','{"reply":"sample"}',String.fromCharCode(96).repeat(3)+'json\n{}\n'+String.fromCharCode(96).repeat(3)])
    assert.deepEqual(decodeAnswer(s,[],[]),{action:'reply',reply:s})
  assert.equal(decodeAnswer('解释\n:::fugue\n{',[],[]).reply,'解释')
  const turnLine='FUGUE_TURN {"action":"replace"}',handoff='HANDOFF {"status":"complete"}'
  for(const body of [turnLine+'\n'+handoff,handoff+'\n'+turnLine]){
    assert.equal(readTurnResult(body),'replace')
    assert.equal(structuredReply(body).status,'complete')
    assert.equal(visibleReply('说明\n'+body),'说明')
  }
  for(let i=1;i<=turnLine.length;i++)assert.equal(visibleReply('说明\n'+turnLine.slice(0,i),true),'说明')
  assert.equal(resolveTurn(ok,turnLine,[]),'discussion')
  const middle='说明\nVERDICT_JSON {"verdict":"PASS"}\n后续'
  assert.equal(visibleReply(middle),middle)
})
test('手动操作及失败接力均不消耗自主调用预算',()=>{
  const run={steps:[step],snapshots:['执行','adjust','failover','resolve','rewind','rerun'].map(kind=>({index:0,kind,initiator:'user'})),
    dynamicSubtasks:[{index:0,relayAttempt:true}]}
  assert.equal(callBudget(run,step).automatic,0)
})
test('详情渲染使用交接元组和文件定位，不将空数组作为完成声明',()=>{
  const lines=[]
  const el=(type,label)=>{if(label)lines.push(label);return {append(){},setAttribute(){}}}
  const btn=(name,fn)=>{lines.push(name);fn();return el()}
  const stage={handoff:{checks:[['npm test','done'],['pytest','failed']],claimedComplete:[]},contextMetrics:{locations:[{file:'src/ui.js',current:false}]}}
  renderStageContextAndHandoff({stage,stageIdx:0,stages:[stage],r:{},el,btn,icon:el,openFile:p=>lines.push(p)})
  for(const s of ['通过 · npm test','失败 · pytest','src/ui.js'])assert(lines.includes(s),s)
  assert(!lines.includes('模型自述完成'))
})

test('交付清单支持安全点文件、检查链和多平台产物',()=>{
  for(const delivery of ['dmg','deb','zip']){
    const value={files:['.github/workflows/ci.yml'],commands:['npm run lint && npm test'],delivery}
    assert.deepEqual(decodeContract(encodeContract(value)),value)
  }
  for(const file of ['.env.local','.git/config','.ssh/config','../.github/ci.yml'])assert.throws(()=>contract({files:[file]}))
  assert.equal(visibleReply('说明\nHANDOFF {"remaining":[]}\nFUG',true),'说明')
  assert.equal(readTurnResult('FUGUE_TURN {"action":"replace"}\nHANDOFF {broken}'),undefined)
})
