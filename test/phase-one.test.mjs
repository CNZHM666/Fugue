import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {readPlan} from '../lib/outline.mjs'
import {pendingLeaves} from '../lib/parse.mjs'
import {criteriaFor} from '../lib/knowledge.mjs'
import {workflow} from '../lib/workflow.mjs'
import {goal} from '../lib/goals.mjs'
import {submitDraft,selectedLines,rememberDraft} from '../lib/draft-submit.mjs'
import {draftTitle,normalizeAcceptance,normalizeDraftSteps,buildSubmitSteps} from '../web/draft-graph.js'
import {failedChecks,checkConflict,unresolvedCheckItems} from '../lib/handoff.mjs'
import {tapSummary} from '../lib/activity.mjs'
import {Engine} from '../lib/engine.mjs'

function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fg-draft-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  fs.mkdirSync(path.join(root,'.agent-runs'))
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Project\n- Unrelated\n')
  const settings={mode:'balanced',planner:'@codex:mini~low',concurrency:2,autoExecute:true,maxSubtasks:2}
  const resource={agent:'codex',protocol:'codex',available:true,models:['mini','standard'],efforts:{default:['low']}}
  const scheduler={settings:()=>settings,ids:()=>['codex'],refresh:async()=>{},resources:()=>[resource]}
  const engine={root,commands:{},runs:new Map(),scheduler}
  const text='请现在直接执行，修改 README.md 的标题'
  const b={usageId:randomUUID(),version:randomUUID(),revision:readPlan(root).revision,sourceVersion:'head',
    assignment:'@codex',mode:settings.mode,title:draftTitle(text),originalRequest:text,
    steps:[{assignment:'@codex:mini~low',title:'修改文档',dynamic:false}],smart:false,checks:['检查文档']}
  const deps={workflow,checkSource:(_,req)=>assert.equal(req.sourceVersion,'head'),start:(e,out,access)=>{
    const plan=readPlan(root)
    assert.equal(out.revision,plan.revision)
    const steps=pendingLeaves(plan.nodes,[out.line])
    assert.equal(steps[0].title,b.steps[0].title)
    const result={id:randomUUID(),origin:access.origin,steps}
    e.runs.set(result.id,result)
    return result
  }}
  const send=(change={},custom={})=>submitDraft(engine,{...b,...change},{...deps,...custom})
  return {root,b,send,engine,resource,settings,deps}
}

test('仅显式批量可全选，独立任务重复提交只产生一个运行',async t=>{
  const {root,b,send,engine}=fixture(t)
  const plan=readPlan(root)
  for(const body of [{selection:[1]},{},{lines:[]},{lines:[99]},{lines:[1],all:true}])
    assert.throws(()=>selectedLines(plan,body),/范围/)
  assert.deepEqual(selectedLines(plan,{all:true}),[])
  assert.deepEqual(selectedLines(plan,{lines:[1]}),[1])
  const active=send()
  await assert.rejects(send(),/正在提交/)
  const first=await active
  assert.equal((await send()).id,first.id)
  assert.equal(engine.runs.size,1)
  assert.equal(engine.runs.get(first.id).steps.length,1)
  assert.equal(readPlan(root).nodes[0].meta.status,undefined)
  assert.equal(readPlan(root).nodes[1].meta.uid,b.usageId)
  await assert.rejects(send({title:'另一项'}),/已经保存/)
})

test('本次直写只绑定当前可写任务，保留来源校验，重试不能更换工作区',async t=>{
  const {engine,send,deps}=fixture(t)
  const direct={direct:true}
  for(const extra of [{readOnly:true},{taskPermission:'readonly'},{saveOnly:true},{local:true}])
    await assert.rejects(send({...direct,...extra}),/直写/)
  await assert.rejects(send({...direct,automatic:true}),/自主执行/)
  await assert.rejects(send({...direct,sourceVersion:null}),/源码版本/)
  engine.folder=true
  await assert.rejects(send(direct),/直写/)
  engine.folder=false
  const result=await send(direct,{start:(e,out,access)=>{
    assert.equal(access.direct,true)
    assert.equal(access.local,false)
    return deps.start(e,out,access)
  }})
  assert.equal((await send(direct)).id,result.id)
  await assert.rejects(send({direct:false}),/已经保存/)
  assert.equal(engine.runs.size,1)
})

test('启动失败重试沿用原目标，拒绝修改后的内容、来源与权限',async t=>{
  const {root,send,b}=fixture(t)
  await assert.rejects(send({sourceVersion:'stale'}))
  assert.equal(readPlan(root).nodes.length,1)
  await assert.rejects(send({},{start:()=>{throw Error('断开')}}),/断开/)
  assert.equal(readPlan(root).nodes.length,3)
  await assert.rejects(send({version:randomUUID()}),/已经保存/)
  await send({revision:readPlan(root).revision})
  assert.equal(readPlan(root).nodes.filter(n=>n.meta.uid===b.usageId).length,1)
})

test('独立任务默认允许带附件自动启动，凭证绑定本轮方案、权限、附件并重验额度',async t=>{
  const {engine,b,settings,send,resource}=fixture(t)
  delete settings.autoExecute
  engine.materials={load:id=>{assert.equal(id,b.files);return {images:[]}}}
  const plan={startable:true,steps:['修改文档'],checks:b.checks,hints:[{token:'@codex:mini~low',taskId:randomUUID(),title:'修改文档'}]}
  Object.assign(b,{planner:settings.planner,smart:true,independent:true,automatic:true,parallel:true,reviewRequired:false,files:randomUUID(),taskPermission:'default',
    steps:buildSubmitSteps(normalizeDraftSteps([{title:plan.steps[0],hint:plan.hints[0],assignment:''}]),s=>({token:s.hint.token,dynamic:true}))})
  await assert.rejects(send(),/自主执行/)
  for(const extra of [{readOnly:true},{taskPermission:'readonly'},{taskPermission:'full'},{fullAccess:true},{direct:true},{refine:{}}]){
    assert.equal(rememberDraft(engine,{...b,...extra},plan),false)
  }
  for(const extra of [{startable:false},{startable:undefined},{budget:{low:true}},{readOnly:true}]){
    assert.equal(rememberDraft(engine,b,{...plan,...extra}),false)
  }
  assert.equal(rememberDraft(engine,b,plan),true)
  await assert.rejects(send({checks:['替换']}),/自主执行/)
  for(const change of [{files:randomUUID()},{files:undefined},{direct:true},{fullAccess:true},{taskPermission:'full'},{taskPermission:'readonly'},{readOnly:true}])
    await assert.rejects(send(change),/自主执行/)
  resource.quota={remaining:4,at:Date.now()}
  await assert.rejects(send(),/额度偏低/)
  resource.quota.remaining=80
  settings.autoExecute=false
  await assert.rejects(send(),/自主执行/)
  assert.equal(rememberDraft(engine,b,plan),false)
  delete settings.autoExecute
  await assert.rejects(send(),/自主执行/)
  assert.equal(rememberDraft(engine,b,plan),true)
  await send()
  assert.equal(readPlan(engine.root).nodes[1].meta.files,b.files)
})

test('手选不追加委派，强制复核只接受不同只读模型，硬性禁令和强度有效',async t=>{
  const {root,resource,settings,send,b}=fixture(t)
  resource.models=['mini']
  await assert.rejects(send({distinctReviewer:true,originalRequest:'实现鉴权'}),/不同模型/)
  await assert.rejects(send({distinctReviewer:true,steps:[{...b.steps[0],title:'新增支付接口'}]}),/不同模型/)
  await assert.rejects(send({steps:[{...b.steps[0],assignment:'@codex:mini~high'}]}),/强度/)
  await assert.rejects(send({steps:[{...b.steps[0],assignment:'@other:mini'}]}),/账号/)
  settings.mode='quality'
  b.mode='quality'
  await assert.rejects(send({distinctReviewer:true,reviewer:'@codex:mini~low'}),/不同模型/)
  resource.models.push('standard')
  await send({distinctReviewer:true})
  const [,group,step,review]=readPlan(root).nodes
  assert.equal(group.meta.conductor,undefined)
  assert.equal(step.meta.planned,'manual')
  assert.equal(review.meta.distinct,'1')
  assert.equal(review.meta.agent,'@codex:standard')
  assert.equal(review.meta.review_required,'1')
})

test('高风险可仅保存，缺少复核时不可从待办直接启动',async t=>{
  const {root,resource,send,engine}=fixture(t)
  resource.models=['mini']
  await send({saveOnly:true,sourceVersion:null,distinctReviewer:true,originalRequest:'鉴权调整'})
  assert.equal(engine.runs.size,0)
  const plan=readPlan(root)
  assert.equal(plan.nodes[1].meta.review_pending,'1')
  const e=new Engine(root,()=>{},{})
  assert.throws(()=>e.prepareSteps(plan,plan.nodes.slice(-1),false),/复核模型/)
})

test('按规格实现和文案编辑分开处理，原始多行需求无损',async t=>{
  const {root,send}=fixture(t)
  fs.writeFileSync(path.join(root,'design.md'),'鉴权要求')
  const text='@codex:mini~low 修改标题\n'+ '说明'.repeat(400)
  const title=draftTitle(text)
  assert.ok(title.length<=48&&!/[\n@]/.test(title))
  await send({title,originalRequest:text})
  assert.equal(decodeURIComponent(readPlan(root).nodes[1].meta.original),text)
})

test('旧验收逐条校验，数组内分号无损，修订后重开仍保留全部内容',async t=>{
  const {root,b,engine,send}=fixture(t)
  const items=Array.from({length:15},(_,i)=>'条件'+i+'甲'.repeat(45))
  const flat=items.join('；')
  assert.deepEqual(normalizeAcceptance(flat),items)
  for(const n of [480,500])assert.equal(normalizeAcceptance(['甲'.repeat(n)])[0].length,n)
  for(const [val,limit] of [[['a'.repeat(481)],480],[['a'.repeat(501)]],[Array(21).fill('a')],[['@bad']],[['']],[['a\nb']]])
    assert.throws(()=>normalizeAcceptance(val,limit))
  const checks=['原有条件；内容;仍同一项']
  const result=await goal(engine,readPlan(root),{items:[]},{...b,smart:true,op:'outline-goal',modelDriven:true,
    planner:'@codex:mini~low',refine:{steps:'保留条件',checks}},async()=>JSON.stringify({
      label:'修改文档',steps:['修改文档'],hints:[{token:'@codex:mini~low'}],acceptance:flat
    }),{})
  assert.deepEqual(result.checks,checks.concat(items))
  await send({checks:result.checks})
  assert.deepEqual(criteriaFor(readPlan(root).nodes[1]),result.checks)
})

test('失败后相同命令跳过、取消、零用例和旧版本都不是完整通过',()=>{
  const cmd='node --test ./test/a.test.mjs'
  const act=(result,label=cmd)=>{
    const fail=+(result==='fail'),skip=+(result==='skipped')
    const output=['TAP version 13','ok 1 - first',(fail?'not ':'')+'ok 2 - second'+(skip?' # SKIP':''),
      '# tests '+(result==='empty'?0:2),'# pass '+(2-fail-skip),'# fail '+fail,'# cancelled '+ +(result==='cancelled'),
      '# skipped '+skip,'# todo 0'].join('\n')
    return {label,kind:'命令',status:fail?'failed':'done',exitCode:fail,output,tap:tapSummary(output)}
  }
  const turn=(result,label)=>({role:'work',index:1,tree:'now',exitCode:0,checkScope:'private',activities:[act(result,label)]})
  for(const result of ['skipped','cancelled','empty']){
    const turns=[turn('fail'),turn(result)]
    assert.match(checkConflict(turns,'now'),/未通过/)
    const [item]=unresolvedCheckItems(turns,'now')
    assert.equal(item.step,2)
    assert.doesNotMatch(JSON.stringify(item),/private|node --test/)
  }
  assert.equal(failedChecks([turn('fail'),turn('pass')]).length,0)
  assert.equal(failedChecks([turn('fail'),turn('pass',cmd.replace('./',''))]).length,1)
  assert.match(checkConflict([turn('fail'),turn('pass')],'new'),/旧版本/)
})


test('自检无复核也必须执行本地文件验证，旧的空证据不能证明交付',t=>{
  const {root}=fixture(t)
  const step={modern:true,selfCheck:true,goal:'g',contract:{files:['result.json']},node:{title:'生成 result.json',meta:{}},last:'工作完成'}
  const run={cwd:root,steps:[step],index:0,readOnlyDirect:true,base:'test-tree',localEvidence:{issues:[],tree:'test-tree'},
    snapshots:[{index:0,tree:'test-tree',outcome:'ok',files:[]}]}
  Engine.prototype.next.call({status(r,status,reason){Object.assign(r,{status,reason})}},run)
  assert.equal(run.status,'blocked')
  assert.match(run.reason,/result.json/)
  assert.equal(run.localEvidence.coverage,'failed')
})

test('独立任务关联本次真实规划，未授权的计划 ID 不落盘，重试遇到修改后的待办停止',async t=>{
  const {root,engine,send,b}=fixture(t)
  const planId=randomUUID()
  engine.scheduler.planSamples=()=>[{usageId:b.usageId,planId},{usageId:randomUUID(),planId:randomUUID()}]
  await assert.rejects(send({planIds:[randomUUID()]},{start:()=>{throw Error('中断')}}),/中断/)
  assert.equal(readPlan(root).nodes[1].meta.plans,planId)
  const file=path.join(root,'PLAN.md')
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('修改文档','其他要求'))
  await assert.rejects(send(),/待办或复核策略/)
})

test('测试证据提示隐藏复合命令、路径和环境值，不改变失败判定',()=>{
  const label='$env:EXAMPLE="private-value"\nnode --test test/remote-auth.test.mjs'
  const command={kind:'命令',label,status:'failed',exitCode:1,output:"failureType: 'hookFailed'\nerror: EBUSY"}
  const turn={index:0,activities:[command],tree:'old'}
  const [entry]=unresolvedCheckItems([turn],'now')
  assert.equal(entry.label,'remote-auth.test.mjs')
  assert.match(entry.reason,/EBUSY/)
  command.status='done'
  command.exitCode=0
  const issue=checkConflict([turn],'now')
  assert.match(issue,/旧版本|缺少当前版本/)
  assert.doesNotMatch(issue,/EXAMPLE|env:|private-value|test\//)
})
