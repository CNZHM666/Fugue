import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { Engine } from '../lib/engine.mjs'
import { Scheduler } from '../lib/scheduler.mjs'
import { goal } from '../lib/goals.mjs'
import { readPlan } from '../lib/outline.mjs'
import { bindGraph } from '../lib/draft.mjs'
import { runReport } from '../lib/report.mjs'
import { dispatchPrompt, currentChecks, captureHandoff } from '../lib/handoff.mjs'
import { sources, criteriaFor } from '../lib/knowledge.mjs'
import { displayCriteria } from '../lib/parse.mjs'

test('卡片和日志只显示一次验收正文，原始约束与正文中的标签保持不变', () => {
  const stored = Object.freeze([
    '约束：验收标准 · 查看 README.md',
    '验收标准: 查看 README.md',
    '约束: 验收标准 · 约束：验收标准：不写文件',
    '约束：不要修改验收标准',
    '验收标准由项目组制定',
    '保留“约束：验收标准 · 示例”',
    '  ',
  ])
  assert.deepEqual(displayCriteria(stored), [
    '查看 README.md', '不写文件', '不要修改验收标准',
    '验收标准由项目组制定', '保留“约束：验收标准 · 示例”',
  ])
  assert.deepEqual(displayCriteria(), [])
})

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-lifecycle-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# Project\n')
  fs.mkdirSync(path.join(root, '.agent-runs'))
  const engine = {
    root,
    commands: {},
    runs: new Map(),
    scheduler: {
      ids: () => ['codex'],
      settings: () => ({}),
      planner: () => '@codex:mini',
      resources: () => [
        { agent: 'codex', available: true, protocol: 'codex', models: ['mini', 'standard'] },
      ],
    },
  }
  const spec = {
    assignment: '@codex',
    mode: 'balanced',
    smart: true,
    title: '开发两个模块',
    op: 'outline-goal',
  }
  const db = { items: [] }
  return {
    root,
    engine,
    db,
    spec,
    call: (b, fn, ticket) => goal(engine, readPlan(root), db, { ...spec, ...b }, fn, ticket),
  }
}

test('重排保留依赖，删除、循环、失效下标拒绝', () => {
  const [a, b] = bindGraph([{}, {}], [], true)
  const reordered = bindGraph([{ hint: b }, { hint: a }])
  assert.deepEqual(reordered[0].dependsOn, [1])
  assert.throws(() => bindGraph([{ hint: b }]), /缺失/)
  assert.throws(() => bindGraph([{ hint: { ...a, needs: [b.taskId] } }, { hint: b }]), /循环/)
  assert.throws(() => bindGraph([{ hint: { dependsOn: [5] } }]), /无效/)
})

test('简单目标和重新分配跳过规划，结构化验收和 UID 经磁盘往返保留', async (t) => {
  const { root, call, db } = fixture(t)
  const fail = () => assert.fail('不能发起模型调用')
  assert.equal((await call({ title: '修改 README.md 的文案' }, fail)).local, true)
  const first = await call({ op: 'route-goal', steps: [{ title: '接口' }, { title: '页面' }] }, fail)
  const steps = first.hints
    .map((hint) => ({ title: hint.title, hint, assignment: hint.token, dynamic: true }))
    .reverse()
  const rerouted = await call({ op: 'route-goal', steps }, fail)
  assert.equal(rerouted.hints[0].needs[0], steps[1].hint.taskId)
  await call({ op: 'goal', steps, acceptance: ['支持 A/B', '复查 #123'] }, fail)
  const plan = readPlan(root)
  assert.doesNotMatch(plan.diskText, /约束：/)
  assert.deepEqual(criteriaFor(plan.nodes[0]), ['支持 A/B', '复查 #123'])
  assert.equal(plan.nodes[1].meta.needs, plan.nodes[2].meta.uid)
  assert.match(sources(plan.nodes, plan.nodes[1], db).prompt, /支持 A\/B/)
})

test('规划定位按文件内容校验，变更后不再注入旧线索', async (t) => {
  const { root, call, db } = fixture(t)
  const file = path.join(root, 'index.js')
  fs.writeFileSync(file, 'initial')
  const draft = await call(
    {},
    async (e, p, m, id, materials, ticket) => {
      ticket.onActivity({ kind: '读取', status: 'done', label: file })
      return JSON.stringify({
        steps: ['实现模块'],
        hints: [{ reason: '常规实现', token: '@codex:mini' }],
        acceptance: '检查结果',
      })
    },
    {},
  )
  await call({
    op: 'goal',
    steps: [{ title: '实现模块', hint: draft.hints[0], assignment: '@codex:mini', dynamic: true }],
    acceptance: draft.acceptance,
  })
  const plan = readPlan(root),
    node = plan.nodes[1],
    context = sources(plan.nodes, node, db)
  const render = () => dispatchPrompt({ cwd: root }, { node, context, prompt: context.prompt }, [])
  assert.match(render().prompt, /规划已定位/)
  fs.writeFileSync(file, 'changed')
  assert.doesNotMatch(render().prompt, /规划已定位/)
  assert.equal(render().metrics.locations[0].current, false)
})

test('跨两层依赖只传递约定，工作项声明和验证分开', () => {
  const steps = ['A', 'B', 'C'].map((uid, i) => ({
    node: { title: uid, meta: { uid, needs: ['', 'A', 'B'][i] } },
    goal: 'g',
    last: '私有说明' + uid,
    prompt: '执行' + uid,
  }))
  const [a, b, c] = steps
  a.context = { rows: [{ workIds: ['A/W1'] }] }
  a.last += '\nHANDOFF {"contracts":["use session.user"],"completed":["W1","W8"]}'
  const handoff = captureHandoff(a, {})
  assert.deepEqual(handoff.claimedComplete, ['A/W1'])
  const { prompt } = dispatchPrompt({ steps, snapshots: [{ index: 0, handoff }] }, c, [{ source: b }])
  assert.match(prompt, /session.user/)
  assert.doesNotMatch(prompt, /私有说明A/)
})

test('报告合并并行耗时，未知计量不当成零，版本漂移使证据过期', () => {
  const activity = { kind: '命令', label: 'npm test', status: 'done' }
  const turns = [
    { index: 0, time: 10, elapsed: 100, activities: [activity], tree: 'v1' },
    { index: 1, time: 20, elapsed: 110 },
  ]
  assert.deepEqual(currentChecks(turns, 'v1'), ['npm test'])
  assert.deepEqual(currentChecks(turns, 'v2'), [])
  const report = runReport(
    { steps: [{ planIds: ['p'] }, {}], snapshots: turns, dynamicSubtasks: [{ time: 50 }] },
    [{ planId: 'p', time: 1, elapsed: 3 }],
  )
  assert.equal(report.executionMs, 120)
  assert.equal(report.calls, 4)
  assert.equal(report.usage.total, null)
  assert.equal(report.usage.uncached, null)
})

test('节省模式只向规划器请求任务结构，本地分配实施和复核', async (t) => {
  const { call } = fixture(t)
  const draft = await call({ mode: 'economy' }, async (_, prompt) => {
    assert.doesNotMatch(prompt, /@codex:mini/)
    return JSON.stringify({
      steps: ['实现后端接口'],
      hints: [{ items: ['兼容存量用户'], domain: 'backend' }],
      reviewRequired: true,
      acceptance: '自动测试',
    })
  })
  assert.equal(draft.hints[0].token, '@codex:mini')
  assert.equal(draft.review.token, '@codex:mini')
  assert.equal(draft.preview.workItems, 1)
  assert.equal(draft.preview.estimatedUncached, null)
})

test('现有客户端重新分配不再走模型，固定项与手动复核保留', async (t) => {
  const { call } = fixture(t)
  const draft = await call(
    {
      refine: {
        steps:
          '# 标题\n\n- [ ] @codex:standard 修复接口\n- [ ] 回归测试\n\n## 验收\n- 可运行\n调整要求：仅重新分配模型，逐字保留每一步和顺序。',
        acceptance: '可运行',
      },
      review: { token: '@codex:standard' },
    },
    () => assert.fail(),
  )
  assert.equal(draft.review.token, '@codex:standard')
  assert.equal(draft.hints[0].token, '@codex:standard')
  assert.deepEqual(draft.hints[1].needs, [draft.hints[0].taskId])
})

test('滚动并行：慢任务等待下游信号，下游必须先看到前置合入', async (t) => {
  const { root, db } = fixture(t)
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('add', 'PLAN.md')
  git('commit', '-m', 'init')
  const worker = path.join(root, '.agent-runs', 'worker.cjs')
  fs.writeFileSync(
    worker,
    [
      "const fs=require('fs'), flag=require('path').join(__dirname,'flag')",
      "const p=fs.readFileSync(0,'utf8')",
      "if(p.includes('任务：慢模块')){",
      'const end=Date.now()+14000',
      'while(!fs.existsSync(flag)&&Date.now()<end)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50)',
      'if(!fs.existsSync(flag))process.exit(2)',
      "fs.writeFileSync('slow.txt','done')",
      "}else if(p.includes('任务：快模块'))fs.writeFileSync('fast.txt','ready')",
      "else {if(fs.readFileSync('fast.txt','utf8')!=='ready')process.exit(3);fs.writeFileSync('next.txt','done');fs.writeFileSync(flag,'ok')}",
      "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'完成'}}))",
    ].join('\n'),
  )
  const engine = new Engine(root, () => {}, {
    codex: {
      command: process.execPath,
      protocol: 'codex',
      args: [worker],
      transport: 'exec',
      models: [],
    },
  })
  engine.scheduler = new Scheduler(
    engine,
    () => ({ concurrency: 2 }),
    () => {},
    () => ({}),
  )
  const steps = ['慢模块', '快模块', '后续'].map((title, i) => ({
    title,
    assignment: '@codex',
    hint: { title, dependsOn: i === 2 ? [1] : [], area: ['slow.txt', 'fast.txt', 'next.txt'][i] },
  }))
  const saved = await goal(engine, readPlan(root), db, {
    op: 'goal',
    title: '并发',
    assignment: '@codex',
    steps,
    parallel: true,
    acceptance: '检查三个文件',
  })
  const run = engine.start(null, saved.revision, { auto: true, selection: [saved.line] })
  const end = Date.now() + 30000
  while (run.status === 'running' && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(run.status, 'review_ready', run.error)
  for (const name of ['slow.txt', 'fast.txt', 'next.txt'])
    assert(fs.existsSync(path.join(run.cwd, name)))
  assert.equal(run.snapshots.length, 3)
})

test('单任务修订使用模型给出的完整要点，执行者自主验收，无强制交接模板',async t=>{
  const {root,call}=fixture(t)
  const opts={selfCheck:true,title:'制作网页',originalRequest:'制作一份 HTML 清单'}
  const brief={work:'在 index.html 中实现单栏待办',items:['本地保存','支持撤销'],checks:['刷新保留'],change:'增加撤销，其他要求不变'}
  const draft=await call({...opts,brief,discussionId:'discussion',refine:{steps:'旧方案'}},assert.fail)
  assert.equal(draft.fromBrief,true)
  assert.equal(draft.review?.token,undefined)
  const steps=draft.hints.map(hint=>({title:brief.work,hint:{...hint,workItems:brief.items},assignment:hint.token,dynamic:true}))
  await call({...opts,op:'goal',steps,acceptance:brief.checks},assert.fail)
  const plan=readPlan(root)
  assert.equal(plan.nodes[0].meta.self_check,'1')
  const engine=new Engine(root,()=>{},{codex:{protocol:'codex',command:process.execPath,models:['mini','standard']}})
  const [step]=engine.prepareSteps(plan,plan.nodes.filter(n=>n.kind==='task'),false)
  assert.equal(step.selfCheck,true)
  assert.match(step.prompt,/自主完成/)
  assert.match(step.prompt,/支持撤销/)
  assert.doesNotMatch(step.prompt,/HANDOFF|TAP 输出|readyForReview/)
})

test('自主验收默认不增派复核，明确要求的独立复核仍生效',async t=>{
  const {call}=fixture(t)
  const options={op:'route-goal',selfCheck:true,title:'跨模块联调',steps:[{title:'更新页面'}]}
  const base=await call(options,assert.fail)
  assert.ok(!base.review?.token)
  const strict=await call({...options,title:'跨模块联调后独立复核'},assert.fail)
  assert.ok(strict.review?.token)
})

test('离线页面工具仅在授权任务开放，拒绝越界文件和任意脚本，结束即释放',async()=>{
  const {ConductorBridge}=await import('../lib/mcp.mjs')
  const bridge=new ConductorBridge()
  bridge.setPort(51001)
  const {token,names,readOnly}=bridge.register({}, {}, {}, {readOnly:true,browser:assert.fail,testPage:(file,steps)=>({file,steps})})
  assert.equal(readOnly,true)
  assert.deepEqual(names,['fugue_test_page'])
  await assert.rejects(bridge.callTool(token,'fugue_browser',{}))
  const list=await bridge.handleRpc(token,{id:1,method:'tools/list'})
  assert.deepEqual(list.result.tools.map(x=>x.name),['fugue_test_page'])
  assert.equal(list.result.tools[0].annotations.readOnlyHint,true)
  const run=args=>bridge.callTool(token,'fugue_test_page',args)
  for(const file of ['../private.html','C:/project/index.html','/index.html','.agent-runs/index.html','example.js'])await assert.rejects(run({file}))
  await assert.rejects(run({mode:'external'}))
  await assert.rejects(run({mode:'file',file:'../private.html'}))
  await assert.rejects(run({widths:[10]}))
  await assert.rejects(run({steps:[{action:'evaluate'}]}))
  await assert.rejects(run({steps:[{action:'press',text:'Enter'}]}))
  await assert.rejects(run({steps:[{action:'press',selector:'input',text:'F12'}]}))
  const steps=[{action:'type',selector:'input',text:'阅读'},{action:'press',selector:'input',text:'Enter'},{action:'click',selector:'button'},{action:'reload'},{action:'read'}]
  assert.deepEqual(await run({steps}),{file:'index.html',steps})
  await assert.rejects(bridge.callTool(token,'fugue_dispatch_subtask',{}))
  bridge.release(token)
  await assert.rejects(run({}))
})

test('批量验收支持四档宽度和 34 步，并发请求依次执行，前一项失败不影响下一项',async()=>{
  const {ConductorBridge}=await import('../lib/mcp.mjs')
  const bridge=new ConductorBridge()
  bridge.setPort(51001)
  const pending=Promise.withResolvers(),started=[]
  const {token}=bridge.register({}, {}, {}, {readOnly:true,testPage:async(file,steps,signal,widths,mode)=>{
    started.push(file)
    if(file==='a.html')await pending.promise
    return [steps.length,widths,mode]
  }})
  const run=file=>bridge.callTool(token,'fugue_test_page',{mode:'file',file,widths:[1280,430,390,320],steps:Array.from({length:34},()=>({action:'read'}))})
  const a=assert.rejects(run('a.html'),/未找到控件/)
  const b=run('b.html')
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(started,['a.html'])
  pending.reject(Error('未找到控件'))
  await a
  assert.deepEqual(await b,[34,[1280,430,390,320],'file'])
  assert.deepEqual(started,['a.html','b.html'])
  const c=assert.rejects(run('c.html'),/失效/)
  bridge.release(token)
  await c
  assert.equal(started.length,2)
})
