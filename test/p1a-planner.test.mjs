import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { Engine } from '../lib/engine.mjs'
import { Scheduler } from '../lib/scheduler.mjs'
import { suggest } from '../lib/workflow.mjs'

function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-p1a-')))
  // Let the cancelled CLI's close event run while Windows releases its cwd.
  t.after(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  fs.writeFileSync(path.join(root, 'PLAN.md'), '# 清单\n')
  return root
}

test('P1-A: 规划模型透传思考强度并支持实时活动回调与取消', async (t) => {
  const root = project(t)
  const script = path.join(root, 'plan-mock.cjs')
  fs.writeFileSync(
    script,
    `const args = process.argv.slice(2)
    let input = ''
    process.stdin.on('data', s => input += s)
    process.stdin.on('end', () => {
      if (input.includes('HANG')) {
        console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: 'Read', input: { file_path: 'web/app.js' } }] } }))
        setTimeout(() => {}, 30000)
        return
      }
      console.log(JSON.stringify({ type: 'result', result: JSON.stringify({ args }) }))
    })`,
  )
  const engine = new Engine(root, () => {}, {
    claude: { command: process.execPath, protocol: 'claude', args: [script] },
    codex: { command: process.execPath, protocol: 'codex', args: [script], transport: 'exec' },
  })
  const settings = { planner: '@claude:sonnet~high' }
  const scheduler = (engine.scheduler = new Scheduler(engine, () => settings, () => {}, () => ({})))
  scheduler.resources = (id) => [
    { agent: id, available: true, protocol: id, models: ['sonnet'], efforts: { default: ['low', 'medium', 'high'] } },
  ]
  assert.equal(scheduler.planner('claude', 'balanced', ['claude']), '@claude:sonnet~high')

  const { args } = JSON.parse(await suggest(engine, 'plan', '@claude:sonnet~high', randomUUID()))
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet')
  assert.equal(args[args.indexOf('--effort') + 1], 'high')

  const events = []
  const ticket = {
    onActivity(a) {
      events.push(a)
      ticket.abort()
    },
  }
  await assert.rejects(
    suggest(engine, 'HANG', '@claude:sonnet~low', randomUUID(), undefined, ticket),
    /已取消规划/,
  )
  assert.equal(events.length, 1)
  assert.match(events[0].label, /web\/app\.js/)
})

test('P1-A: OpenCode 与 Pi 均使用官方 SVG 图标文件', () => {
  for (const name of ['opencode.svg', 'pi.svg', 'claude-color.svg', 'antigravity-color.svg']) {
    const file = path.join(process.cwd(), 'web', 'icons', name)
    assert.equal(fs.existsSync(file), true, `missing ${name}`)
    const content = fs.readFileSync(file, 'utf8')
    assert.match(content, /^<svg[\s>]/i)
  }
  const agentsJs = fs.readFileSync(path.join(process.cwd(), 'web', 'agents.js'), 'utf8')
  assert.match(agentsJs, /pi:\s*\['Pi',\s*'pi'\]/)
  assert.match(agentsJs, /opencode:\s*\['OpenCode',\s*'opencode'\]/)
  assert.doesNotMatch(agentsJs, /name==='pi'\?'π':'OC'/)
})

import {launchMode,explicitPlan} from '../web/launch.js'
import {normalizeDraftSteps,runnableSteps} from '../web/draft-graph.js'

test('流程由项目选择决定，需求复杂度和措辞不会隐式切换',()=>{
 for(const text of ['修改标题','重构登录并测试','分析项目先给建议']){
   assert.equal(launchMode({},text),'plan')
   assert.equal(launchMode({launchMode:'direct'},text),'direct')
 }
 assert.equal(launchMode({},'直接执行：优化项目'),'direct')
 assert.equal(launchMode({},'手动编排：优化项目'),'direct')
 assert.equal(launchMode({},'优化',true),'direct')
})
test('多行分工保留正文、模型锁定与强度，模糊提及不触发',()=>{
 const agents=['codex','claude']
 const p=explicitPlan('@codex:gpt-test~high\n优化页面\n保留导航\n@claude\n检查变更',agents)
 assert.equal(p.ready,true)
 assert.equal(p.steps[0].assignment,'@codex:gpt-test~high')
 assert.deepEqual(p.steps[0].hint.workItems,['保留导航'])
 assert.equal(p.steps[1].title,'检查变更')
 assert.equal(explicitPlan('对比 Codex 和 Claude',agents),undefined)
 assert.equal(explicitPlan('@codex 写代码\n@claude',agents).ready,false)
})
test('空分工不阻止有效工作，移除后桥接原有依赖且不改动编辑器',()=>{
 const steps=normalizeDraftSteps(['第一段','','最后一段'].map((title,i)=>({title,hint:{dependsOn:i?[i-1]:[]}})))
 const ready=runnableSteps(steps)
 assert.equal(ready.length,2)
 assert.deepEqual(ready[1].hint.needs,[steps[0].hint.taskId])
 assert.equal(steps.length,3)
 assert.equal(runnableSteps([steps[1]]).length,0)
})

test('后台编排只重试临时规划错误，创建和启动只提交一次',async t=>{
  const {autoPlan}=await import('../lib/auto-plan.mjs')
  const root=project(t)
  const engine={root,scheduler:{settings:()=>({planner:'@codex:test',autoExecute:true}),ids:()=>['codex'],hasCache:()=>true,refresh:async()=>{}}}
  const request={draft:{title:'改进布局',plannerChoice:'@codex:test',assignment:'@codex',steps:[],usageId:randomUUID(),checks:['测试']}}
  const calls=[]
  const services={notify(){},workflow:async(_,b)=>{
    calls.push(b.op)
    if(calls.length===1)throw Error('ECONNRESET')
    if(b.op==='outline-goal')return {steps:['修改布局'],hints:[{token:'@codex:test'}],planId:randomUUID()}
    assert.equal(b.steps[0].assignment,'@codex:test')
    return {line:1}
  },start:()=>{calls.push('start');throw Error('需要审批')}}
  const out=await autoPlan(engine,request,{},services)
  assert.equal(out.pending,true)
  assert.deepEqual(calls,['outline-goal','outline-goal','goal','start'])
  assert.ok(!fs.existsSync(path.join(root,'.agent-runs','goal-draft.json')))
})
test('后台规划取消后保留原需求，不产生执行任务',async t=>{
  const {autoPlan}=await import('../lib/auto-plan.mjs')
  const root=project(t),ticket={}
  const engine={root,scheduler:{settings:()=>({planner:'@codex:test',autoExecute:true}),ids:()=>['codex'],hasCache:()=>true,refresh:async()=>{}}}
  const draft={title:'修改样式',plannerChoice:'@codex:test',assignment:'@codex',steps:[],usageId:randomUUID()}
  const out=await autoPlan(engine,{draft},ticket,{notify(){},workflow:async()=>{ticket.cancelled=true;return {}},start:()=>assert.fail()})
  assert.match(out.error,/取消/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'.agent-runs','goal-draft.json'))).title,draft.title)
})
