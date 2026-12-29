import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeDraftSteps,
  unitId,
  unitWorkItems,
  validateGraph,
  computePreview,
  findDependents,
  removeUnit,
  reorderUnits,
  setDependencies,
  mergeUnits,
  splitUnit,
  applyLocalRouteHints,
  applyPartialRewrite,
  buildSubmitSteps,
} from '../web/draft-graph.js'

test('稳定 taskId 迁移 legacy dependsOn 并准确计算并行波次与预览', () => {
  const steps = normalizeDraftSteps([
    { title: '统一任务数据结构', hint: { taskId: 'u1', items: ['定义 ID', '定义依赖'], area: 'lib/goals', history: { expected: 1200 } } },
    { title: '优化后端调度', hint: { taskId: 'u2', dependsOn: [0], items: ['模型选择', '失败恢复'], area: 'lib/scheduler', history: { expected: 1800 } } },
    { title: '优化前端展示', hint: { taskId: 'u3', dependsOn: [0], items: ['草稿展示'], area: 'web/goals', history: { expected: 1500 } } },
  ])
  assert.deepEqual(steps[1].hint.needs, ['u1'])
  assert.deepEqual(steps[2].hint.needs, ['u1'])
  const preview = computePreview(steps, { parallel: true, folder: false, reviewer: '@claude:sonnet' })
  assert.equal(preview.executionUnits, 3)
  assert.equal(preview.workItems, 5)
  assert.equal(preview.maxParallel, 2)
  assert.equal(preview.estimatedUncached, 4500)
  assert.equal(preview.graph.ok, true)
  assert.deepEqual(preview.graph.waves, [['u1'], ['u2', 'u3']])
})

test('删除被依赖任务正确提示受影响后继并桥接依赖', () => {
  const steps = normalizeDraftSteps([
    { title: '准备数据结构', hint: { taskId: 'a', needs: [] } },
    { title: '后端接口', hint: { taskId: 'b', needs: ['a'] } },
    { title: '前端接入', hint: { taskId: 'c', needs: ['b'] } },
  ])
  assert.deepEqual(findDependents(steps, 'b').map((s) => unitId(s)), ['c'])
  const { steps: after, affected } = removeUnit(steps, 'b', 'bridge')
  assert.equal(affected.length, 1)
  assert.equal(affected[0].taskId, 'c')
  assert.deepEqual(after.find((s) => unitId(s) === 'c').hint.needs, ['a'])
})

test('循环依赖检测、合并、拆分与拖拽排序保持 ID 与依赖完整', () => {
  let steps = normalizeDraftSteps([
    { title: '步骤一', assignment: '@codex:gpt', hint: { taskId: 't1', needs: [], items: ['子项 1', '子项 2', '子项 3'] } },
    { title: '步骤二', hint: { taskId: 't2', needs: ['t1'], items: ['子项 4'] } },
  ])
  // Cycle rejected
  const bad = setDependencies(steps, 't1', ['t2'])
  assert.equal(bad.ok, false)

  // Split t1 into two sequential units and rewire t2 -> newId
  const sp = splitUnit(steps, 't1', 2)
  assert.equal(sp.ok, true)
  assert.equal(sp.steps.length, 3)
  assert.deepEqual(unitWorkItems(sp.steps[0]), ['子项 1', '子项 2'])
  assert.deepEqual(unitWorkItems(sp.steps[1]), ['子项 3'])
  assert.deepEqual(sp.steps[1].hint.needs, ['t1'])
  assert.deepEqual(sp.steps[2].hint.needs, [sp.newId])

  // Merge middle back into t1 rewires t2 -> t1
  const mg = mergeUnits(sp.steps, 't1', sp.newId)
  assert.equal(mg.ok, true)
  assert.equal(mg.steps.length, 2)
  assert.deepEqual(unitWorkItems(mg.steps[0]), ['子项 1', '子项 2', '子项 3'])
  assert.deepEqual(mg.steps[1].hint.needs, ['t1'])

  // Reorder preserves taskId and needs
  const moved = reorderUnits(mg.steps, 't2', 't1')
  assert.equal(unitId(moved[0]), 't2')
  assert.deepEqual(moved[0].hint.needs, ['t1'])
})

test('本地 route-goal 保留固定模型、工作项与位置，局部重写保留外部依赖', () => {
  const steps = normalizeDraftSteps([
    { title: '基础层', assignment: '@claude:sonnet', hint: { taskId: 'x1', needs: [], items: ['保留项'], area: 'lib', locations: [{ path: 'lib/a.mjs', hash: 'abc' }] } },
    { title: '中间层', hint: { taskId: 'x2', needs: ['x1'], items: ['旧工作项'] } },
    { title: '展示层', hint: { taskId: 'x3', needs: ['x2'], items: ['渲染'] } },
  ])
  const routed = applyLocalRouteHints(steps, [
    { token: '@codex:gpt', reason: '推荐理由' },
    { token: '@antigravity:gemini', reason: '前端快' },
    { token: '@antigravity:gemini', reason: '前端快' },
  ])
  assert.equal(routed[0].assignment, '@claude:sonnet')
  assert.deepEqual(routed[0].hint.items, ['保留项'])
  assert.deepEqual(routed[0].hint.locations, [{ path: 'lib/a.mjs', hash: 'abc' }])
  assert.equal(routed[1].hint.token, '@antigravity:gemini')

  const rewritten = applyPartialRewrite(routed, ['x2'], ['新中间层 A', '新中间层 B'], [
    { items: ['新项 A'] },
    { items: ['新项 B'] },
  ])
  assert.equal(rewritten.length, 4)
  assert.deepEqual(rewritten[1].hint.needs, ['x1'])
  assert.deepEqual(rewritten[2].hint.needs, [unitId(rewritten[1])])
  assert.deepEqual(rewritten[3].hint.needs, [unitId(rewritten[2])])

  const submitted = buildSubmitSteps(rewritten, (s) => ({ token: s.assignment || s.hint.token || '@codex', dynamic: !s.assignment }))
  assert.equal(submitted.length, 4)
  assert.deepEqual(submitted[3].hint.dependsOn, [2])
})

import { stageProgress, stageStateMeta, formatDuration, formatTok } from '../web/run-inspector.js'
import { stageInfo } from '../lib/report.mjs'

test('手动大纲以本步骤实际复核结论显示通过，保留失败与待核实状态',()=>{
  const step={review:true,node:{meta:{}}}
  const run={index:0,status:'review_ready',steps:[step],snapshots:[{index:0,outcome:'ok',verdict:{state:'PASS'}}]}
  const render=()=>stageStateMeta({...step,...stageInfo(run,step,0)},run,0)
  assert.equal(render().tone,'ok')
  run.verification={review:'交付复核通过，过程限制未完全核实'}
  assert.notEqual(render().tone,'ok')
  delete run.verification
  run.snapshots.push({index:0,outcome:'unverified'})
  assert.notEqual(render().tone,'ok')
})

test('run-inspector 状态识别与耗时/Token 格式化严格准确', () => {
  assert.equal(formatDuration(850), '< 1 秒')
  assert.equal(formatDuration(125000), '2 分 5 秒')
  assert.equal(formatTok(4520), '4.5k')
  const r = {
    status: 'running',
    index: 1,
    stages: [
      { taskId: 'u1', state: 'finished', elapsed: 4200 },
      { taskId: 'u2', state: 'running', current: true },
      { taskId: 'u3', state: 'running' },
      { taskId: 'u4', state: 'waiting', waitingFor: ['u2', 'u3'] },
    ],
  }
  assert.equal(stageStateMeta(r.stages[0], r, 0).label, '步骤结束')
  assert.equal(stageStateMeta(r.stages[1], r, 1).label, '并行执行')
  assert.equal(stageStateMeta(r.stages[3], r, 3).label, '等待依赖')
  assert.match(stageStateMeta(r.stages[3], r, 3).sub, /02、03/)
})


test('新增步骤将自动分配的实际模型和理由一起提交',()=>{
  const steps=normalizeDraftSteps([{title:'验证布局'}])
  const [result]=buildSubmitSteps(steps,()=>({token:'@codex:small',dynamic:true,reason:'可用',level:'low',domain:'docs'}))
  assert.equal(result.hint.level,'low')
  assert.equal(result.hint.domain,'docs')
  assert.equal(result.assignment,'@codex:small')
  assert.equal(result.hint.token,result.assignment)
  assert.equal(result.hint.reason,'可用')
})

test('指定模型和只读权限经拆分、恢复及提交后保持不变',()=>{
 const steps=normalizeDraftSteps([{title:'核对',assignment:'@codex:model~high',permission:'readonly',hint:{taskId:'a',items:['检查文档','验证配置']}}])
 const result=splitUnit(steps,'a')
 assert(result.ok)
 const sent=buildSubmitSteps(normalizeDraftSteps(result.steps),s=>({token:s.assignment,dynamic:false}))
 assert.equal(sent.length,2)
 assert(sent.every(s=>s.permission==='readonly'&&s.assignment==='@codex:model~high'&&!s.dynamic))
 assert.deepEqual(sent[1].hint.dependsOn,[0])
 assert.throws(()=>applyPartialRewrite(steps,['a'],['替换'],[]),/权限/)
})

test('任务步骤在运行中显示真实进度，完成后并入用时，异常时优先指出对应步骤',()=>{
  assert.equal(stageProgress({status:'running',stages:[{current:true}]}),null)
  const run={index:1,status:'running',stages:[{state:'finished'},{current:true,state:'running'},{state:'pending'}]}
  const {state,done,total,index}=stageProgress(run)
  assert.deepEqual({state,done,total,index},{state:'active',done:1,total:3,index:1})
  run.stages[2]={state:'running',current:true}
  assert.deepEqual(stageProgress(run).current,[1,2])
  assert.equal(stageProgress(run).label,'并行执行')
  for(const status of ['blocked','interrupted','needs_approval','failed']){
    run.status=status
    run.stages[1]={state:status,current:true}
    const progress=stageProgress(run)
    assert.equal(progress.state,'attention')
    assert.equal(progress.index,1)
  }
  run.quotaWait={next:123}
  assert.equal(stageProgress(run).label,'等待额度恢复')
  delete run.quotaWait
  run.stages.forEach(s=>Object.assign(s,{state:'finished',current:false}))
  for(const status of ['completed','merged','review_ready']){
    run.status=status
    assert.equal(stageProgress(run).state,'finished')
    assert.equal(stageProgress(run).done,3)
  }
  run.verificationSummary={state:'failed'}
  assert.equal(stageProgress(run).label,'验收未通过')
  delete run.verificationSummary
  run.stages[2].review=true
  run.verification={review:'复核失败'}
  assert.equal(stageProgress(run).state,'attention')
  assert.equal(stageProgress(run).index,2)
})
