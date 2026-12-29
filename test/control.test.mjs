import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createControl,resolveAccess} from '../lib/control.mjs'

function fixture(t){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-hub-'))
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
  const store={},read=(k,d={})=>store[k]??d,write=(k,v)=>{store[k]=v}
  const calls=[],engines=new Map(),visible=()=>[...engines.keys()].map(root=>({root}))
  const commands={codex:{protocol:'codex',command:process.execPath}}
  const appearance=()=>read('appearance',{theme:'light'})
  const control=createControl({read,write,visible,engines,appearance,notifyAppearance(){},skillHome:()=>tmp})
  for(const root of ['A','B']){
    engines.set(root,{root,commands,agentNames:()=>['codex'],runs:new Map(),
      dispatch(input){calls.push({root,...input});return {run:{}}}})
  }
  const api=data=>control(data,engines.get('A'))
  return {tmp,store,read,calls,api,commands,engines,ask:text=>api({op:'ask',text}),apply:ticket=>api({op:'apply',ticket})}
}

test('hub questions use one explicitly selected model and profile without a planner',async t=>{
  const {tmp,api,calls,commands}=fixture(t)
  const mock=path.join(tmp,'mock.cjs')
  fs.writeFileSync(mock,`
    const fs=require('node:fs')
    process.stdin.resume()
    process.stdin.on('end',()=>{
      fs.appendFileSync(__filename+'.log',JSON.stringify({args:process.argv.slice(2),home:process.env.CODEX_HOME})+'\\n')
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'答复'}}))
      console.log(JSON.stringify({type:'turn.completed'}))
    })
  `)
  commands['codex-two']={...commands.codex,transport:'exec',args:[mock],profileDir:tmp}
  const ask=assignment=>api({op:'ask',text:'如何写一个简单的函数',assignment})
  assert.deepEqual(await ask(''),{question:true})
  await assert.rejects(ask('@nonexistent:mini'),/模型/)
  await assert.rejects(ask('@codex-two:mini~invalid'),/强度/)
  assert.equal((await api({op:'ask',text:'如何写一个简单的函数',assignment:'@codex-two:mini~high',fast:true})).message,'答复')
  const {args,home}=JSON.parse(fs.readFileSync(mock+'.log','utf8'))
  assert.ok(args.includes('model_reasoning_effort="high"'))
  assert.ok(args.includes('service_tier="fast"'))
  assert.equal(home,tmp)
  assert.equal(args[args.indexOf('--model')+1],'mini')
  assert.equal(args[args.indexOf('--sandbox')+1],'read-only')
  assert.deepEqual(calls,[])
})

test('global project defaults apply only to inherited projects and never inherit full access',t=>{
  const {store,read}=fixture(t)
  assert.equal(resolveAccess(read,'A').permission,'default')
  store['control-policy']={defaultAccess:'auto',hubAccess:'readonly'}
  store.permissions={A:'default',B:'full'}
  assert.deepEqual(resolveAccess(read,'A'),{defaultAccess:'auto',hubAccess:'readonly',projectPermission:'default',permission:'default'})
  assert.equal(resolveAccess(read,'B').permission,'auto')
  assert.equal(resolveAccess(read,'B').projectPermission,'inherit')
  store['control-policy'].defaultAccess='full'
  assert.equal(resolveAccess(read,'B').permission,'default')
})

test('one default covers console and projects with explicit exceptions and safe migration',async t=>{
  const {api,store,read}=fixture(t)
  const hub=()=>resolveAccess(read,'A').hubAccess
  assert.equal(hub(),'ask')
  await api({op:'policy',key:'defaultAccess',value:'auto'})
  assert.equal(hub(),'auto')
  assert.equal(resolveAccess(read,'A').permission,'auto')
  await api({op:'policy',key:'hubAccess',value:'readonly'})
  await api({op:'policy',key:'defaultAccess',value:'default'})
  assert.equal(hub(),'readonly')
  await api({op:'policy',key:'hubAccess',value:'inherit'})
  assert.equal(hub(),'ask')
  await assert.rejects(api({op:'policy',key:'hubAccess',value:'full'}),/无效权限/)
  store['control-policy']={defaultAccess:'auto'}
  assert.equal(hub(),'ask')
})

test('computer settings use expiring one-shot confirmation, undo guards and read-only cancellation',async t=>{
  const {ask,api,apply,store}=fixture(t)
  const first=await ask('切换深色模式')
  assert(first.ticket)
  assert(!store.appearance)
  const applied=await apply(first.ticket)
  assert.equal(store.appearance.theme,'dark')
  await assert.rejects(apply(first.ticket),/失效/)
  await api({op:'undo',id:applied.undo})
  assert.equal(store.appearance.theme,'light')
  await assert.rejects(api({op:'undo',id:applied.undo}),/变化/)
  const pending=await ask('安装 Git')
  await api({op:'policy',key:'hubAccess',value:'readonly'})
  await assert.rejects(apply(pending.ticket),/失效/)
  await assert.rejects(ask('切换深色模式'),/只读/)
  await assert.rejects(api({op:'policy',key:'defaultAccess',value:'full'}),/无效权限/)
  assert((await ask('检查开发环境')).message.includes('Git'))
  assert((await ask('查看所有项目任务')).tasks)
})

test('auto only applies reversible explicit preferences, never installations or model exclusions',async t=>{
  const {ask,apply,store}=fixture(t)
  store['control-policy']={hubAccess:'auto'}
  assert((await ask('切换深色模式')).undo)
  for(const text of ['编排设置为均衡','编排设置为质量']){
    assert(!(await ask(text)).undo)
    assert.equal(store['dispatch-preferences']?.mode,undefined)
  }
  await ask('不要切换浅色模式')
  assert.equal(store.appearance.theme,'dark')
  const git=await ask('帮我安装 Git')
  assert(git.ticket)
  assert.equal((await apply(git.ticket)).install,'git')
  const block=await ask('排除 gpt-5.6-luna')
  assert(block.ticket)
  await apply(block.ticket)
  assert.deepEqual(store['dispatch-preferences'].excludedModels,['codex:gpt-5.6-luna'])
  assert(!(await ask('安装 https://example.com/missing/skill')).ticket)
})

test('bundled skills are verified, removable and never overwrite user edits',async t=>{
  const {tmp,ask,apply}=fixture(t)
  const file=path.join(tmp,'skills','fugue-frontend-design','SKILL.md')
  const install=async()=>apply((await ask('帮我安装一个前端设计 Skill')).ticket)
  await install()
  assert((await ask('验证技能')).message.includes('fugue-frontend-design'))
  await apply((await ask('卸载前端设计技能')).ticket)
  assert(!fs.existsSync(file))
  await install()
  const pending=await ask('卸载前端设计技能')
  fs.writeFileSync(file,'my edits')
  await assert.rejects(apply(pending.ticket),/已修改/)
  assert.equal(fs.readFileSync(file,'utf8'),'my edits')
})

test('control center cannot dispatch a batch even from a previous client',async t=>{
  const {api,calls}=fixture(t)
  await assert.rejects(api({op:'batch',roots:['A','B'],text:'分析代码',readOnly:true}),/无效的中控台请求/)
  assert.deepEqual(calls,[])
})

test('总览按需查询，限制目标为可见项目，仅交接且不直接启动',async t=>{
  const {tmp,commands,api,calls,store}=fixture(t)
  const mock=path.join(tmp,'lookup.cjs')
  fs.writeFileSync(mock,`
    let prompt=''
    process.stdin.on('data',data=>prompt+=data)
    process.stdin.on('end',()=>{
      const action=prompt.includes('仅作参考：')?{action:'prepare_plan',targets:[2,99],summary:'核对布局'}:{action:'list_tasks'}
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(action)}}))
      console.log(JSON.stringify({type:'turn.completed'}))
    })
  `)
  commands.codex={...commands.codex,transport:'exec',args:[mock],profileDir:tmp}
  const ask=()=>api({op:'ask',assignment:'@codex:mini',text:'请在 B 核对布局'})
  const turn=(await ask()).thread.turns.at(-1)
  assert.deepEqual(turn.targets,[{root:'B',name:'B'}])
  store['control-policy']={hubAccess:'readonly'}
  assert.deepEqual((await ask()).thread.turns.at(-1).targets,[])
  assert.deepEqual(calls,[])
})


test('总览从已列出的任务取回截图和交付文件，历史消息不含临时令牌',async t=>{
  const {tmp,api,commands,engines}=fixture(t)
  const id='c'.repeat(36),file='d'.repeat(36)+'.png'
  engines.get('B').runs.set(id,{id,status:'review_ready',title:'待办',files:['index.html'],layoutAudit:{results:[{width:390,screenshotFile:file}]}})
  const mock=path.join(tmp,'history.cjs')
  fs.writeFileSync(mock,`
    let prompt=''
    process.stdin.on('data',data=>prompt+=data)
    process.stdin.on('end',()=>{
      const action=prompt.includes('/fugue-shot/')&&prompt.includes('/fugue-file/')?{action:'reply',reply:'可查看图片'}:
        prompt.includes('仅作参考：')?{action:'get_task_result',index:1}:{action:'list_tasks'}
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(action)}}))
      console.log(JSON.stringify({type:'turn.completed'}))
    })
  `)
  commands.codex={...commands.codex,transport:'exec',args:[mock],profileDir:tmp}
  const {thread}=await api({op:'ask',assignment:'@codex:mini',text:'上次的页面截图呢？'})
  assert.equal(thread.turns.at(-1).answer,'可查看图片')
})
