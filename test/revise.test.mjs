import test from 'node:test'
import assert from 'node:assert/strict'
import { compileEdit, scopeForEdit } from '../lib/revise.mjs'
import { parse, pendingLeaves } from '../lib/parse.mjs'
import { sources } from '../lib/knowledge.mjs'
const plan = (text) => ({ text, nodes: parse(text) })
const sample = plan(
  '# 示例\r\n- 清单\r\n  - @codex 写文档 <!-- uid:a -->\r\n  - 已交付 <!-- kind:task run:done status:merged -->\r\n',
)
test('AI edits preserve assignment, IDs, line endings and history', () => {
  const result = compileEdit(
    sample,
    [2],
    [{ action: 'rename', line: 2, text: '整理说明' }],
  )
  assert.equal(result.text, sample.text.replace('写文档', '整理说明'))
  assert.deepEqual(
    scopeForEdit(sample, []).map((n) => n.line),
    [2],
  )
  for (const bad of [
    '@other 任务',
    '标题 <!-- run:fake -->',
    'a\n- b',
    '约束：改写',
  ])
    assert.throws(() =>
      compileEdit(sample, [2], [{ action: 'rename', line: 2, text: bad }]),
    )
  assert.throws(() => compileEdit(sample, [2], [{ action: 'remove', line: 3 }]))
  assert.throws(() =>
    compileEdit(
      sample,
      [2],
      [
        { action: 'remove', line: 2 },
        { action: 'rename', line: 2, text: 'x' },
      ],
    ),
  )
})
test('task requirements are passed to the right executor only', () => {
  const p = plan('- 组\n  - @codex 文档\n  - @codex 首页')
  const result = compileEdit(
    p,
    [1],
    [{ action: 'require', line: 1, text: '不得写入其他目录' }],
  )
  const nodes = parse(result.text)
  assert.match(sources(nodes, nodes[1]).prompt, /不得写入其他目录/)
  assert.doesNotMatch(sources(nodes, nodes[3]).prompt, /不得写入其他目录/)
  assert.equal(pendingLeaves(nodes).length, 2)
  assert.throws(() =>
    compileEdit(p, [1], [{ action: 'rename', line: 2, text: '越界' }]),
  )
})
test('split preserves dependencies and review identity', () => {
  const p = plan(
    '- 清单 <!-- goal:1 -->\n  - 前置 <!-- kind:task uid:a -->\n  - 开发 <!-- kind:task uid:b needs:a route_mode:economy -->\n  - 验收 <!-- kind:task uid:c role:review needs:a,b -->',
  )
  const ops = [{ action: 'split', line: 2, tasks: ['检查', '修复'] }]
  const nodes = parse(compileEdit(p, [2], ops).text)
  assert.equal(nodes[2].meta.needs, 'a')
  assert.equal(nodes[3].meta.needs, nodes[2].meta.uid)
  assert.equal(nodes[3].meta.uid, 'b')
  assert.equal(nodes[2].meta.route_mode, 'economy')
  assert.deepEqual(nodes[4].meta, p.nodes[3].meta)
  assert.throws(() => compileEdit(p, [2], [{ action: 'remove', line: 2 }]))
  assert.throws(() =>
    compileEdit(p, [3], [{ action: 'rename', line: 3, text: '不验收' }]),
  )
})

test('reorder keeps assignment with its task and rejects crossing groups', () => {
  const p = plan(
    '- A\n  - @codex 首项\n  - 次项 <!-- kind:task uid:b -->\n- B\n  - @codex 末项',
  )
  const order = (lines) =>
    compileEdit(p, [], [{ action: 'reorder', line: 1, lines }])
  const nodes = parse(order([2, 1]).text)
  assert.equal(nodes[1].meta.uid, 'b')
  assert.equal(nodes[2].title, '@codex 首项')
  assert.throws(() => order([4, 1]))
  assert.throws(() => order([1, 1]))
})
test('split and add acceptance criteria in one request without reparenting siblings', () => {
  const p = plan('- A\n    - @codex 处理\n    - @codex 其他')
  const nodes = parse(
    compileEdit(
      p,
      [1],
      [
        {
          action: 'split',
          line: 1,
          tasks: ['检查', '修改'],
          check: '测试通过',
        },
      ],
    ).text,
  )
  assert.equal(nodes.at(-1).parent, 0)
  assert.equal(nodes[4].kind, 'constraint')
  assert.match(sources(nodes, nodes[3]).prompt, /测试通过/)
})

test('精确改名不启动模型，不自动写盘',async()=>{
  const {proposeEdit}=await import('../lib/revise.mjs')
  const r=await proposeEdit({},sample,{lines:[2],instruction:'重命名为「补充项目说明」'},()=>assert.fail())
  assert.match(r.text,/@codex 补充项目说明/)
  assert.match(sample.text,/写文档/)
})

test('计划追加任务沿用已确认的调度范围，验收等待新步骤',()=>{
  const p=plan('- 目标 <!-- goal:1 -->\n  - 检查 <!-- kind:task uid:a route_mode:economy pool:codex -->\n  - 复核 <!-- kind:task role:review needs:a uid:b -->')
  const nodes=parse(compileEdit(p,[0],[{action:'append',line:0,tasks:['补齐测试','更新说明']}]).text)
  assert.equal(nodes[2].meta.pool,'codex')
  assert.equal(nodes[2].meta.needs,'a')
  assert.equal(nodes[3].meta.needs,nodes[2].meta.uid)
  assert.equal(nodes[4].meta.needs,['a',nodes[2].meta.uid,nodes[3].meta.uid].join(','))
  assert.equal(nodes[4].meta.role,'review')
})
