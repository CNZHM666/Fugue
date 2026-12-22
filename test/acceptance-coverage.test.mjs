import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {localEvidence} from '../lib/acceptance.mjs'
import {declaredOutputs,tierFor} from '../lib/validation.mjs'
import {readIntent} from '../lib/intent.mjs'
import {localDraft} from '../lib/local-draft.mjs'
import {simpleEdit} from '../lib/draft.mjs'
import {describe,compareRoutes,rankModels} from '../lib/routing.mjs'

function fixture(t){
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-outputs-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  const evidence=originalRequest=>localEvidence({cwd,steps:[]},{originalRequest})
  const write=(name,body='ok')=>fs.writeFileSync(path.join(cwd,name),body)
  return {cwd,evidence,write}
}
test('要求列出多个交付文件时逐个检查，保留中文、子目录和引用的空格',t=>{
  const {cwd,evidence,write}=fixture(t)
  const request='生成 report.txt 和 summary.md、汇总报告.md，以及「说明目录/使用 指南.md」。再创建 report.txt'
  write('report.txt')
  assert.deepEqual(evidence(request).issues,['缺少指定交付文件 summary.md','缺少指定交付文件 汇总报告.md','缺少指定交付文件 说明目录/使用 指南.md'])
  fs.mkdirSync(path.join(cwd,'说明目录'))
  for(const name of ['summary.md','汇总报告.md','说明目录/使用 指南.md'])write(name)
  assert.equal(evidence(request).coverage,'existence')
  assert.deepEqual(declaredOutputs('生成a.txt和b.md，写入 c.json，d.css'),['a.txt','b.md','c.json','d.css'])
  assert.deepEqual(declaredOutputs('输出到 .\\目录\\结果.csv 并生成 新表格.tsv'),['目录/结果.csv','新表格.tsv'])
})
test('交付清单不将输入、否定要求、备选方案和目录外路径当作输出',()=>{
  for(const request of ['读取 a.csv 并检查 a.json','不要生成 x.md 和 y.md','不需要生成 foo.md','例如生成 a.txt、b.txt','生成 a.txt 或 b.txt','生成 ../bad.txt','生成 C:\\tmp\\a.txt','生成 file.md.bak','生成 a.txt/dir','生成 /a.txt','禁止创建 out.md'])assert.deepEqual(declaredOutputs(request),[],request)
  assert.deepEqual(declaredOutputs('生成 report.txt，读取 source.txt，禁止创建 x.md，生成 b.json'),['report.txt','b.json'])
  assert.deepEqual(declaredOutputs('生成 a.txt 和 b.md。生成 a.txt，参考 c.json'),['a.txt','b.md'])
})
test('中文文件名也验证报表内容、JSON 字段及文字替换',t=>{
  const {write,evidence}=fixture(t)
  write('订单.csv','item,amount\npear,3\napple,2')
  write('汇总报告.txt','apple=2\npear=3\nTOTAL=8')
  const report='读取订单.csv 按品名升序汇总生成汇总报告.txt，末行 TOTAL=总数'
  assert.equal(evidence(report).coverage,'failed')
  write('汇总报告.txt','apple=2\npear=3\nTOTAL=5')
  assert.equal(evidence(report).checks[0].proof.total,5)
  write('orders.csv','item,amount\npear,3')
  write('report.txt','pear=3\nTOTAL=3')
  assert.equal(evidence('使用orders.csv 按品名升序汇总生成report.txt，末行 TOTAL=总数').checks[0].proof.total,3)
  write('配置.json','{"ok":false}')
  assert.equal(evidence('将 配置.json 的 ok 设为 true').coverage,'failed')
  write('文档.md','旧文案')
  assert.equal(evidence('在 文档.md 中将“旧文案”改为“新文案”').coverage,'failed')
})

test('纠错的等价表达在识别、草稿、选模和验收中保持一致',()=>{
  for(const word of ['错字','错别字','拼写','笔误','打字错误','拼写错误','typo']){
    const title='更正 说明.md 中的一处'+word
    assert.equal(readIntent(title,true),false,title)
    assert.equal(simpleEdit({title}),true,title)
    assert.equal(describe(title).level,'low')
    assert.equal(localDraft({title}).steps[0].hint.level,'low')
    assert.equal(tierFor(title),'local')
    assert.equal(localDraft({title:'修复 README 一处'+word}).steps[0].hint.level,'low')
  }
  for(const title of ['只检查错字，先别动代码','README 有错别字吗？','如何修正 README.md 中的错字？','不要修复 README.md 错字','不要修正 README.md 的错别字','只查一下 README.md 的拼写错误','帮我看看 README.md 有没有拼写错误']){
    assert.ok(readIntent(title),title)
    assert.equal(localDraft({title}),undefined)
  }
  assert.equal(readIntent('先检查 README.md 有哪些错别字，然后直接修正'),false)
  assert.equal(readIntent('修正 说明.md 的错字，别修改 README.md'),false)
  assert.equal(describe('批量修正多个文件的错字').level,'medium')
  assert.equal(tierFor('修正页面错字'),'visual')
  assert.equal(describe('权限系统重构并修正错字').level,'high')
  assert.equal(tierFor('修改鉴权提示错字'),'critical')
  assert.equal(localDraft({title:'修复 README.md 拼写并解决 TypeError'}).steps[0].hint.level,'medium')
})

test('分数明细解释历史样本量和可信度，不改变排序，不合并窗口或重复统计',()=>{
  const title='修复 README 一处错字'
  const r={agent:'codex',protocol:'codex',available:true,models:['m'],windows:[{window:'5h',remaining:50,at:Date.now()}]}
  const samples={count:3,wins:3,positive:3,points:1}
  r.costs={'["codex","m","work","low",""]':{'5h':samples}}
  const inspect=(extra={})=>{
    const item={title,...extra}
    const c=compareRoutes(item,[r],{},'balanced').ranked[0]
    assert.equal(c.score,rankModels(item,[r])[0].score)
    return c.costEvidence
  }
  assert.match(inspect().label,/3 次.*未用于估算/)
  Object.assign(samples,{count:4,positive:2})
  assert.equal(inspect().confidence,'有限')
  Object.assign(samples,{count:8,positive:5,wins:4})
  assert.equal(inspect().confidence,'中等')
  Object.assign(samples,{count:16,positive:12,wins:12})
  assert.equal(inspect().confidence,'较高')
  Object.assign(samples,{positive:1})
  assert.match(inspect().label,/下降不足/)
  r.deliveries={'["codex","m","group",""]':{'5h':{count:10,pending:10,positive:10,wins:0,points:10}}}
  assert.equal(inspect({delivery:'group'}).confidence,'待确认')
  r.preferences={history:false}
  assert.match(inspect().label,/已关闭/)
})
