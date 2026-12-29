import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileSet} from '../lib/files.mjs'
import {nextTime,Routines} from '../lib/routines.mjs'
import {parseRoutine,formatRoutineCycle} from '../web/routines.js'

test('附件与项目绑定，正文不出现在任务编号中，拒绝跨目录和超限内容',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'materials-'))
  t.after(()=>fs.rmSync(home,{force:true,recursive:true}))
  const a=fileSet('a',home),b=fileSet('b',home)
  const doc={name:'src/app.js',data:Buffer.from('检查项目').toString('base64')}
  const files=a.store([doc,{name:'a.png',data:'iVBORw0KGgo='}])
  assert.equal(files.vision,true)
  assert.match(a.load(files.id).note,/检查项目/)
  assert.ok(fs.existsSync(a.load(files.id).images[0]))
  assert.deepEqual(a.snapshot(files.id),[{name:'src/app.js',text:'检查项目'},{name:'a.png',preview:'data:image/png;base64,iVBORw0KGgo='}])
  assert.throws(()=>b.snapshot(files.id))
  assert.throws(()=>a.snapshot('../app'))
  assert.throws(()=>b.load(files.id))
  assert.throws(()=>a.load('../app'))
  assert.throws(()=>a.store([{...doc,name:'.env'}]))
  const large=a.store([{...doc,data:Buffer.from('a'.repeat(16001)).toString('base64')}])
  assert.match(a.load(large.id).note,/-doc-0.txt/)
  assert.ok(a.load(large.id).note.length<1000)
})
test('二进制附件按清单分片接收，限制大小、清理中断文件，按项目隔离',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-upload-'))
  t.after(()=>fs.rmSync(home,{force:true,recursive:true}))
  const files=fileSet('first',home)
  const manifest=items=>Buffer.from(JSON.stringify(items)+'\n')
  const png=Buffer.from('iVBORw0KGgo=','base64')
  const doc=Buffer.from('%PDF-1.7')
  const specs=[{name:'empty.md',size:0},{name:'a.png',size:png.length},{name:'b.pdf',size:doc.length}]
  const stream=Buffer.concat([manifest(specs),png,doc])
  const set=await files.receive([stream.subarray(0,12),stream.subarray(12,-5),stream.subarray(-5)])
  assert.equal(set.vision,true)
  const data=files.load(set.id)
  assert.deepEqual(data.names,['empty.md','a.png','b.pdf'])
  assert.deepEqual(fs.readFileSync(data.images[0]),png)
  const pdf=JSON.parse(data.note.trim().split('\n').at(-1))[2]
  assert.deepEqual(fs.readFileSync(pdf.path),doc)
  assert.throws(()=>fileSet('other',home).load(set.id))
  const dir=path.dirname(data.images[0])
  const before=fs.readdirSync(dir)
  await assert.rejects(files.receive([stream.subarray(0,-1)]),/传输不完整/)
  await assert.rejects(files.receive([stream,Buffer.from('x')]),/长度不符/)
  await assert.rejects(files.receive([manifest([{name:'id_rsa',size:0}])]),/凭据/)
  for(const [count,size] of [[101,0],[1,50000001],[5,50000000]]){
    await assert.rejects(files.receive([manifest(Array(count).fill({name:'x',size}))]),/100 个附件/)
  }
  assert.deepEqual(fs.readdirSync(dir),before)
  const many=await files.receive([manifest(Array(100).fill(specs[1])),Buffer.concat(Array(100).fill(png))])
  assert.equal(files.load(many.id).images.length,100)
})
test('解析自然语言、工作日和本地时间',()=>{
  const rule=parseRoutine('每周一下午三点半检查文档')
  assert.equal(rule.hour,15)
  assert.equal(rule.minute,30)
  assert.equal(rule.goal,'检查文档')
  assert.equal(new Date(nextTime(rule,+new Date(2026,11,14,16))).getDay(),1)
  assert.equal(parseRoutine('每天早上九点检查进度').hour,9)
  assert.equal(parseRoutine('持续目标：发布前检查').continuous,true)
  assert.equal(parseRoutine('开发定时任务'),null)
})
function setup(ask,opts={}){
 let db={}
 const engine={root:'foo',live:new Map(),projectToken:()=>'@codex',commands:{},scheduler:{refresh:async()=>{},resources:()=>[{agent:'codex',available:true}]}}
 const r=new Routines(()=>structuredClone(db),s=>db=structuredClone(s),()=>{},()=> '未验证',ask)
 const item=r.change(engine,{op:'create',ai:!!ask,goal:'核对结果',day:null,hour:9,minute:0,limit:3,budget:1000,...opts}).items[0]
 return {r,engine,item,read:()=>r.list(engine)[0]}
}
test('本地巡检不调用模型，暂停、立即检查、上限及移除',async()=>{
 const {r,engine,item,read}=setup(null,{limit:2})
 const id=item.id
 await r.tick(engine,item.next)
 assert.equal(read().count,1)
 r.change(engine,{op:'pause',id})
 await r.tick(engine,read().next)
 assert.equal(read().count,1)
 r.change(engine,{op:'now',id})
 await r.tick(engine)
 assert.equal(read().paused,true)
 assert.throws(()=>r.change(engine,{op:'resume',id}))
 r.change(engine,{op:'remove',id})
 assert.equal(read(),undefined)
})
test('复核额度、无读数和模型声称达成均暂停',async()=>{
 for(const mode of ['goal','missing','budget']){
   const {r,engine,item,read}=setup(async(...args)=>{
     if(mode!=='missing')args.at(-1).sample={time:1,meter:[{total:mode==='budget'?1001:30}]}
     return mode==='goal'?'GOAL_MET\n核验记录':'需复核'
   },{continuous:true})
   await r.tick(engine,item.next)
   assert.equal(read().paused,true)
   assert.equal(read().used,mode==='budget'?1001:mode==='missing'?0:30)
   if(mode==='goal')assert.match(read().history[0].status,/待确认/)
 }
})
test('额度预留不足时不请求模型，重复失败暂停',async()=>{
 let calls=0
 const {r,engine,item,read}=setup(()=>calls++)
 engine.scheduler.resources=()=>[{agent:'codex',available:true,reserve:5}]
 await r.tick(engine,item.next)
 await r.tick(engine,read().next)
 assert.equal(calls,0)
 assert.equal(read().paused,true)
})

test('支持多选星期、编辑配置、对比上次变化与通知回调',async()=>{
  // 2026-12-16 is Wednesday (day 3); pick Mon(1) and Fri(5) at 09:00 -> next should be Friday (5)
  const wed=+new Date(2026,11,16,10,0)
  const nextFri=nextTime({hour:9,minute:0,day:null,days:[1,5]},wed)
  assert.equal(new Date(nextFri).getDay(),5)
  assert.equal(formatRoutineCycle({hour:9,minute:0,days:[1,2,3,4,5]}),'工作日 09:00')
  assert.equal(formatRoutineCycle({hour:8,minute:30,days:[1,5]}),'周一、五 08:30')

  const prompts=[],notified=[]
  const {r,engine,item,read}=setup(async(eng,prompt,...rest)=>{
    prompts.push(prompt)
    rest.at(-1).sample={time:1,meter:[{total:40}]}
    return prompts.length===1?'首次发现 2 个开放 PR':'对比上次：新增 1 个紧急 PR'
  },{days:[1,3,5],compareLast:true,limit:5,budget:5000})
  r.onNotify=(ev)=>notified.push(ev)
  await r.tick(engine,item.next)
  await r.tick(engine,read().next)
  assert.equal(prompts.length,2)
  assert.match(prompts[1],/上次巡检结论/)
  assert.match(prompts[1],/首次发现 2 个开放 PR/)
  assert.equal(notified.length,2)

  r.change(engine,{op:'edit',id:item.id,goal:'更新后的巡检目标',hour:17,minute:30,day:null,days:[5],limit:10,budget:20000,ai:true,compareLast:false})
  assert.equal(read().goal,'更新后的巡检目标')
  assert.deepEqual(read().days,[5])
  assert.equal(read().compareLast,false)
  assert.equal(read().limit,10)
})

import {eventToCombo,isValidCustomCombo,resolveBinding,matchesAction} from '../web/shortcuts.js'
test('快捷键标准化、合法性校验与自定义覆盖生效',()=>{
  assert.equal(eventToCombo({ctrlKey:true,shiftKey:true,key:'u'}),'Ctrl+Shift+U')
  assert.equal(eventToCombo({metaKey:true,key:','}),'Ctrl+,')
  assert.equal(eventToCombo({ctrlKey:true,key:'Control'}),'')
  assert.equal(isValidCustomCombo('Ctrl+Shift+P'),true)
  assert.equal(isValidCustomCombo('F8'),true)
  assert.equal(isValidCustomCombo('A'),false)
  assert.equal(isValidCustomCombo('Shift+A'),false)
  assert.equal(resolveBinding('searchProjects',{}),'Ctrl+K')
  assert.equal(resolveBinding('searchProjects',{searchProjects:'Alt+K'}),'Alt+K')
  assert.equal(matchesAction({altKey:true,key:'k'},'searchProjects',{searchProjects:'Alt+K'}),true)
  assert.equal(matchesAction({ctrlKey:true,key:'k'},'searchProjects',{searchProjects:'Alt+K'}),false)
})

import {rankFiles} from '../lib/guidance.mjs'
import {forImages} from '../lib/scheduler.mjs'
test('按目标挑选文件与项目技能，仅发送相关路径',()=>{
 assert.deepEqual(rankFiles('检查首页布局 home.tsx',['.env','home.tsx','.agents/skills/frontend/SKILL.md','app.sql','out/app.css']).map(x=>x.name),['home.tsx','.agents/skills/frontend/SKILL.md'])
})
test('图像调度过滤不支持图片的协议与已知纯文本模型',()=>{
 const result=forImages([
  {protocol:'text',available:true,models:['x']},
  {protocol:'claude',available:true,models:['claude-sonnet']},
  {protocol:'codex',available:true,models:['text','vision'],textOnly:['text']}
 ])
 assert.equal(result.length,2)
 assert.deepEqual(result.map(x=>x.protocol),['claude','codex'])
 assert.deepEqual(result[1].models,['vision'])
})
