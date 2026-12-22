import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { compactCatalog, planInstructions } from '../lib/planning.mjs'
import { buildRepoMap, projectScaleHint, dispatchPrompt } from '../lib/handoff.mjs'
import { setup, changes, workspaceTree, treeChanges, removeWorktree, reset } from '../lib/git.mjs'

function makeProject(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-eff-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, '.tmp'), { recursive: true })
  fs.writeFileSync(path.join(root, 'README.md'), '# Demo\n')
  fs.writeFileSync(path.join(root, 'src', 'app.js'), 'export const x = 1\n')
  fs.writeFileSync(path.join(root, '.tmp', 'ignore.txt'), 'skip\n')
  return root
}

test('compactCatalog shrinks planner payload and planInstructions enforces cache-aware stickiness', () => {
  const rows = [
    {
      token: '@codex:gpt-5',
      model: 'gpt-5',
      protocol: 'codex',
      read: true,
      efforts: ['low', 'medium', 'high'],
      cost: '中',
      costSource: 'name',
      remaining: 82.4,
      shared: undefined,
      history: [],
    },
    {
      token: '@pi:fast',
      model: 'fast',
      protocol: 'pi',
      read: false,
      efforts: [],
      cost: '低',
      costSource: 'name',
      remaining: undefined,
      history: [
        { domain: 'ui', count: 5, wins: 5, rework: 0, seconds: 12, avgTokens: 9000 },
      ],
    },
  ]
  const compact = compactCatalog(rows)
  assert.equal(compact.length, 2)
  assert.equal('history' in compact[0], false)
  assert.equal('costSource' in compact[0], false)
  assert.equal('read' in compact[0], false)
  assert.equal(compact[0].remaining, 82)
  assert.equal(compact[1].read, false)
  assert.equal(compact[1].history[0].wins, '5/5')
  const prompt = planInstructions(rows, { mode: 'balanced' }, {})
  assert.match(prompt, /同一范围.*一个合适的模型/)
  assert.match(prompt, /不同权限/)
  assert.ok(JSON.stringify(compact).length < JSON.stringify(rows).length)
})

test('buildRepoMap and projectScaleHint summarize small repos compactly and filter ignored dirs', (t) => {
  const root = makeProject(t)
  const scale = projectScaleHint(root)
  assert.match(scale, /约 2 个文件/)
  assert.match(scale, /默认合并为 1 步/)
  const map = buildRepoMap(root)
  assert.match(map, /README\.md/)
  assert.match(map, /src\/: app\.js/)
  assert.equal(map.includes('ignore.txt'), false)
})

test('dispatchPrompt injects repoMap only on fresh sessions and carries inspected files in cross-step handoff', (t) => {
  const root = makeProject(t)
  const repoMap = buildRepoMap(root)
  const source = { node: { title: '分析入口' }, last: '已定位关键逻辑在 src/app.js:1' }
  const turn = {
    index: 0,
    files: [],
    activities: [
      { kind: '读取', label: path.join(root, 'src', 'app.js'), status: 'done' },
      { kind: '读取', label: path.join(root, 'README.md'), status: 'done' },
    ],
  }
  const fresh = dispatchPrompt(
    { cwd: root, repoMap, steps: [source], snapshots: [turn] },
    { goal: 'g', prompt: '继续下一步' },
    [{ source }],
  )
  assert.match(fresh.prompt, /项目文件概览/)
  assert.match(fresh.prompt, /已查阅\/定位文件/)
  assert.match(fresh.prompt, /src\/app\.js/)

  const resumed = dispatchPrompt(
    { cwd: root, repoMap, steps: [source], snapshots: [turn] },
    { goal: 'g', session: 'sess-1', prompt: '同会话继续' },
    [{ source }],
  )
  assert.equal(resumed.prompt.includes('项目文件概览'), false)
  assert.equal(resumed.prompt.includes('已查阅/定位文件'), false)
})

test('readOnlyDirect skips worktree/folder copying and never deletes project root on cleanup', (t) => {
  const root = makeProject(t)
  const r = { id: '11111111-1111-1111-1111-111111111111', folder: true, readOnlyDirect: true, record: path.join(root, '.agent-runs', 'run.json') }
  setup(root, r)
  assert.equal(r.cwd, root)
  assert.equal(fs.existsSync(path.join(root, '.agent-runs', 'worktrees', r.id)), false)
  assert.deepEqual(changes(r, true), { reviewTree: 'readonly', diff: '', files: [] })
  assert.equal(workspaceTree(r), 'readonly')
  assert.deepEqual(treeChanges(r, 'readonly'), { after: 'readonly', diff: '', files: [] })
  reset(root, r)
  removeWorktree(root, r)
  assert.equal(fs.existsSync(path.join(root, 'README.md')), true)
  assert.equal(fs.existsSync(path.join(root, 'src', 'app.js')), true)
})

import { coalesce } from '../lib/goals.mjs'
import { compactHistory, planningFacts, previousLocations } from '../lib/handoff.mjs'
import { latestUsage } from '../lib/providers.mjs'
import { choose } from '../lib/routing.mjs'

test('实时窗口按提示词计量，不重复计算缓存，区分未上报与零命中',()=>{
  const read = 90000
  const usage = latestUsage({items:[{input:100000,output:1000,total:101000,read}]})
  assert.deepEqual(usage,{tokens:100000,inputTokens:10000,outputTokens:1000,cacheReadTokens:read,cacheWriteTokens:0,cacheHitRate:90})
  assert.equal(latestUsage([{input:8000,read,write:2000,output:1000,total:101000}]).cacheHitRate,90)
  assert.equal(latestUsage({total:50,input:50,read:0}).cacheHitRate,0)
  assert.equal(latestUsage({total:50,input:50}).cacheHitRate,null)
  assert.equal(latestUsage({total:50,output:10,read:45}).cacheHitRate,null)
})

test('同模块聚合保留测试、依赖、强度和手动锁定',()=>{
  const hints=()=>['修改界面','测试布局','打包'].map((title,i)=>({title,area:i<2?'web':'build',token:'@codex:m~'+(i?'high':'low'),dependsOn:i?[i-1]:[],items:['检查'+i]}))
  const merged=coalesce(hints(),[])
  assert.equal(merged.length,2)
  assert.deepEqual(merged[0].workItems,['修改界面','检查0','测试布局','检查1'])
  assert.equal(merged[0].token,'@codex:m~high')
  assert.deepEqual(merged[1].dependsOn,[0])
  assert.equal(coalesce(hints(),[['测试布局']]).length,3)
  for(const change of [{independent:true},{title:'只读检查'},{dependsOn:[]},{token:'@claude:m'}]){
    const plan=hints()
    Object.assign(plan[1],change)
    assert.equal(coalesce(plan,[]).length,3)
  }
})

test('规划历史线索按内容校验，文件改变或任务无关就不用',t=>{
  const root=makeProject(t)
  const locations=planningFacts(root,[{label:'src/app.js'}])
  assert.equal(locations.length,1)
  const runs=[{status:'merged',steps:[{context:{locations},node:{title:'优化首页'}}]}]
  assert.deepEqual(previousLocations(root,'处理 app.js',runs),locations)
  assert.deepEqual(previousLocations(root,'处理另一个文件',runs),[])
  fs.appendFileSync(path.join(root,'src/app.js'),'// changed')
  assert.deepEqual(previousLocations(root,'处理 app.js',runs),[])
})

test('上下文压缩保留历史约定与风险，去重且不复述工具输出',()=>{
  const turn={outcome:'ok',handoff:{remaining:['待验证'],contracts:['API v2'],decisions:['已有结论']},activities:[{output:'大段日志'}]}
  assert.deepEqual(compactHistory([turn,turn],'已有结论'),['待验证','API v2'])
})

test('复用加权不覆盖质量模式、额度保护或独立验收',()=>{
  const pool=[{agent:'codex',protocol:'codex',available:true,models:['a','b'],windows:[{remaining:80,at:Date.now()}]}]
  const item={title:'更新说明',reuse:{sharedChars:8000,effort:'medium'}}
  assert.match(choose(item,pool,'balanced','@codex:a').reason,/复用/)
  assert.doesNotMatch(choose(item,pool,'quality','@codex:a').reason,/复用/)
  assert.equal(choose({...item,review:true},pool,'balanced','@codex:a').model,'b')
  assert.equal(choose(item,[{...pool[0],reserve:85}],'balanced','@codex:a'),undefined)
})
