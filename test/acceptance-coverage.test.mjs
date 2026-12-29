import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {localEvidence} from '../lib/acceptance.mjs'




import {describe,compareRoutes,rankModels} from '../lib/routing.mjs'

function fixture(t){
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-outputs-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  const evidence=(originalRequest,files)=>localEvidence({cwd,steps:[]},{originalRequest,contract:{files}})
  const write=(name,body='ok')=>fs.writeFileSync(path.join(cwd,name),body)
  return {cwd,evidence,write}
}
test('要求列出多个交付文件时逐个检查，保留中文、子目录和引用的空格',t=>{
  const {cwd,evidence,write}=fixture(t)
  const request='生成 report.txt 和 summary.md、汇总报告.md，以及「说明目录/使用 指南.md」。再创建 report.txt'
  write('report.txt')
  assert.deepEqual(evidence(request,['report.txt','summary.md','汇总报告.md','说明目录/使用 指南.md']).issues,['缺少指定交付文件 summary.md','缺少指定交付文件 汇总报告.md','缺少指定交付文件 说明目录/使用 指南.md'])
  fs.mkdirSync(path.join(cwd,'说明目录'))
  for(const name of ['summary.md','汇总报告.md','说明目录/使用 指南.md'])write(name)
  assert.equal(evidence(request,['report.txt','summary.md','汇总报告.md','说明目录/使用 指南.md']).coverage,'existence')
})

test('中文文件名支持交付文件存在性与通用 JSON 语法校验',t=>{
  const {write,evidence}=fixture(t)
  const req='生成 汇总报告.txt 和 配置.json'
  assert.equal(evidence(req,['汇总报告.txt','配置.json']).coverage,'failed')
  write('汇总报告.txt','ok\n')
  write('配置.json','{broken')
  assert.equal(evidence(req,['汇总报告.txt','配置.json']).coverage,'failed')
  write('配置.json','{"ok":true}')
  const ev=evidence(req,['汇总报告.txt','配置.json'])
  assert.equal(ev.coverage,'checked')
  assert.equal(ev.checks.some(c=>c.label==='配置.json JSON 格式'&&c.ok),true)
})



test('用量明细解释历史样本量和可信度，不改变排序，不合并窗口或重复统计',()=>{
  const title='修复 README 一处错字'
  const r={agent:'codex',protocol:'codex',available:true,models:['m'],windows:[{window:'5h',remaining:50,at:Date.now()}]}
  const samples={count:3,wins:3,positive:3,points:1}
  r.costs={'["codex","m","work","low",""]':{'5h':samples}}
  const inspect=(extra={})=>{
    const item={title,level:'low',...extra}
    const c=compareRoutes(item,[r],{}).ranked[0]
    assert.equal(c.token,'@codex:m')
    assert.equal(c.token,rankModels(item,[r])[0].token)
    assert(!('score' in c))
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

import {contract,decodeContract,encodeContract,withinScope} from '../lib/verification/contract.mjs'

test('旧方案中的目录和模式仅限定改动范围，新方案独立检查必交文件',t=>{
  const {cwd,write}=fixture(t)
  fs.mkdirSync(path.join(cwd,'src'))
  write('cli.mjs')
  const scope=['cli.mjs','src/','test/*.test.mjs']
  const step={goal:'g'},other={goal:'other'}
  const run={cwd,steps:[step,other],snapshots:[{index:0,files:['src/db/store.mjs','test/x.test.mjs']},{index:1,files:['outside.md']}]}
  for(const name of ['src/','src','test/*.test.mjs']){
    const item=contract({files:[name]},cwd)
    assert.deepEqual(item.files,[])
    assert.deepEqual(localEvidence({cwd,steps:[]},{contract:item}).issues,[])
    assert.deepEqual(decodeContract(encodeContract(item)),item)
  }
  step.contract=decodeContract(encodeContract({files:scope}))
  assert.deepEqual(step.contract.allowedPaths,scope)
  assert.deepEqual(localEvidence(run,step).issues,[])
  step.contract=contract({files:['src/store.mjs'],allowedPaths:scope},cwd)
  assert.deepEqual(localEvidence(run,step).issues,['缺少指定交付文件 src/store.mjs'])
  write('src/store.mjs')
  assert.deepEqual(localEvidence(run,step).issues,[])
  assert.deepEqual(localEvidence(run,step,['src2/o','test/sub/n.test.mjs','test/old.js']).issues,
    ['改动超出允许范围 src2/o','改动超出允许范围 test/sub/n.test.mjs','改动超出允许范围 test/old.js'])
  assert.equal(withinScope('src/.env',['src/']),false)
  assert.deepEqual(localEvidence(run,{...step,contract:{files:['src'],allowedPaths:scope}}).issues,['缺少指定交付文件 src'])
  for(const name of ['../src/','src//','/src/','.git/','C:/src/','src/../a','src\\.env','.env*'])
    for(const key of ['files','allowedPaths'])assert.throws(()=>contract({[key]:[name]}))
})
