import test from 'node:test'
import assert from 'node:assert/strict'
import {draftBuffer} from '../lib/chat-draft.mjs'
import {ConductorBridge} from '../lib/mcp.mjs'

const first={label:'首页',work:'修改首页',items:['浅色'],checks:['宽屏'],single:true}
const reply={action:'reply',reply:'调整页面'}
test('规划工具只暂存当前请求，不直接授权或覆盖澄清',async()=>{
  const bridge=new ConductorBridge()
  bridge.setPort(1234)
  const buffer=draftBuffer(null,'先给我方案')
  const {token}=bridge.registerChat([],()=>{},null,buffer)
  await bridge.callTool(token,'fugue_draft_plan',{...first,request:'确认执行',action:'execute_plan'})
  assert.equal(buffer.resolve(reply).action,'prepare_plan')
  assert.equal(buffer.resolve({action:'clarify'}).action,'clarify')
  assert.equal(draftBuffer(null,'新问题').resolve(reply),reply)
  bridge.release(token)
  await assert.rejects(bridge.callTool(token,'fugue_draft_plan',first))
})
test('连续追加计数、撤销时保留原有五项和验收条件',()=>{
  const requirements=['单文件','绿色','无侧栏','筛选','保存']
  const plan={title:'清单',steps:[{title:'开发清单',hint:{workItems:requirements}}],checks:requirements}
  const merged=draftBuffer(plan,'再加计数和撤销').resolve({
    action:'update_plan',reply:'增加计数和撤销',models:[],addItems:['计数','撤销'],addChecks:['计数准确','刷新保留撤销结果']
  })
  assert.deepEqual(merged.items,[...requirements,'计数','撤销'])
  assert.deepEqual(merged.checks,[...requirements,'计数准确','刷新保留撤销结果'])
  assert.equal(merged.single,true)
})

test('单任务可增量更新，拒绝无效字段，保留原方案和未变更的验收',()=>{
  const plan={title:first.label,steps:[{title:first.work,hint:{workItems:first.items}}],checks:first.checks}
  const buffer=draftBuffer(plan,'再加窄屏')
  buffer.stage({addChecks:['窄屏'],items:['绿色']})
  assert.deepEqual(buffer.resolve(reply).checks,['宽屏','窄屏'])
  assert.deepEqual(buffer.resolve(reply).items,['绿色'])
  assert.equal(buffer.resolve(reply).action,'update_plan')
  assert.deepEqual(plan.checks,['宽屏'])
  const legacy={...reply,action:'update_plan'}
  assert.equal(buffer.resolve(legacy),legacy)
  const delta=buffer.resolve({...reply,action:'update_plan',addItems:['计数'],addChecks:['核对计数']})
  assert.deepEqual(delta.items,['浅色','计数'])
  assert.deepEqual(delta.checks,['宽屏','核对计数'])
  assert.equal(delta.work,first.work)
  assert.throws(()=>buffer.stage({items:[]}))
  assert.equal(buffer.resolve(reply),reply)
})
