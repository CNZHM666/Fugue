import test from 'node:test'
import assert from 'node:assert/strict'
import {nativeSkills,nativeSkillDetails,skillHint} from '../lib/skills.mjs'
import {statistics} from '../lib/statistics.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {launch} from '../lib/agents.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

function temp(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-stats-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 return root
}

test('统计只输出按小时汇总的可核实读数，覆盖多项目、规划、未上报、边界和缓存',t=>{
 const now=new Date(2026,11,14,12,10)
 const make=()=>{
   const root=temp(t)
   fs.mkdirSync(path.join(root,'.agent-runs'))
   const turn={time:+now-1000,agent:'codex',prompt:'private',session:'secret',index:0}
   const run={id:'abc',steps:[{node:{title:'private'}}],snapshots:[
     {...turn,meter:[{total:12,read:4},{total:5,read:0}]},turn,
     {...turn,time:+now+1},{...turn,time:+new Date(2025,11,14)}
   ]}
   const scheduler=new Scheduler({root,runs:new Map([['abc',run]])})
   scheduler.recordPlan({...turn,agent:'amp',meter:[{total:0}]})
   return {scheduler}
 }
 const {rows}=statistics([make(),make()],now)
 assert.equal(rows.length,2)
 const codex=rows.find(r=>r.agent==='codex')
 assert.equal(codex.tokens,34)
 assert.equal(codex.calls,4)
 assert.equal(codex.read,8)
 assert.equal(codex.cacheKnown,2)
 assert.equal(codex.missing,2)
 assert.equal(rows.find(r=>r.agent==='amp').plans,2)
 assert.equal(rows.find(r=>r.agent==='amp').missing,0)
 assert.doesNotMatch(JSON.stringify(rows),/secret|private|abc/)
})

test('复用当前 CLI 与项目技能名称，隔离其他账号，不传递技能内容',async t=>{
 const root=temp(t)
 for(const dir of ['.opencode/skills/ui-design','.agents/skills/release','.claude/skills/private-design','.pi/skills/qa-check']){
   fs.mkdirSync(path.join(root,dir),{recursive:true})
   fs.writeFileSync(path.join(root,dir,'SKILL.md'),'---\ndescription: '+path.basename(dir)+' 简介\n---\n\nprivate content')
 }
 const names=nativeSkills('opencode',undefined,root,true,root)
 assert.deepEqual(names,['release','ui-design'])
 const details=nativeSkillDetails('opencode',undefined,root,true,root)
 assert.deepEqual(details.map(d=>[d.name,d.description,d.scope]),[
   ['release','release 简介','project'],
   ['ui-design','ui-design 简介','project'],
 ])
 assert.match(skillHint('调整界面',names),/ui-design/)
 assert.equal(skillHint('调整界面',names,{explicitOnly:true}),'')
 assert.match(skillHint('继续复用 $ui-design',names,{explicitOnly:true}),/ui-design/)
 assert.equal(skillHint('add support for abc',names),skillHint('调整界面',names))
 assert.equal(skillHint('不相关 $release-not-this',names,{explicitOnly:true}),'')
 const script=path.join(root,'cli.cjs')
 fs.writeFileSync(script,"console.log(JSON.stringify({type:'text',part:{text:process.argv.at(-1)}}))")
 let result
 await new Promise(resolve=>launch({agent:'opencode',taskTitle:'$ui-design',prompt:'design',cwd:root,commands:{opencode:{command:process.execPath,args:[script]}}},(key,v)=>{
   if(key==='message')result=v
   if(key==='exit')resolve()
 }))
 assert.match(result,/ui-design/)
 assert.doesNotMatch(result,/private content|private-design/)
 let followResult
 await new Promise(resolve=>launch({agent:'opencode',session:'s-1',taskTitle:'普通任务',prompt:'补充：$release',cwd:root,commands:{opencode:{command:process.execPath,args:[script]}}},(key,v)=>{
   if(key==='message')followResult=v
   if(key==='exit')resolve()
 }))
 assert.match(followResult,/release/)
 assert.doesNotMatch(followResult,/private content|ui-design/)
})

test('趋势按模型处理不同缓存口径，未知价格不计费，历史不受年度窗口限制',()=>{
 const now=new Date()
 const scheduler={summary(_,__,visit){
   visit({time:+now,meter:[{model:'gpt-5',total:100,input:90,output:10,read:80},
     {model:'other',total:100,input:10,read:80,output:10}]},'执行',3200)
   visit({time:1,meter:[{total:66}]},'规划')
 }}
 const {rows,older}=statistics([{scheduler}],now)
 assert.equal(older[0].tokens,66)
 assert.equal(rows[0].cost,122.5/1e6)
 assert.equal(rows[0].longest,3200)
 assert.equal(rows[1].priced,0)
 assert.equal(rows[0].calls+rows[1].calls,1)
 for(const row of rows){
   assert.equal(row.cacheInput,90)
   assert.equal(row.fresh,10)
 }
})

test('趋势分时单价、长上下文和未定价项',()=>{
 const now=new Date('2026-12-18T03:12:00Z')
 const scheduler={summary(_,__,visit){
   for(const model of ['deepseek-v4-pro','gemini-2.5-pro','local']){
     visit({time:+now,agent:'codex',meter:[{model,input:210000,read:10000,output:500,total:210500}]},'执行')
   }
 }}
 const read=()=>statistics([{scheduler}],now).rows
 assert.equal(read()[0].cost,(200000*1.32+10000*.044+500*3.96)/1e6)
 assert.equal(read()[1].cost,(200000*2.5+10000*.25+500*15)/1e6)
 assert.equal(read()[2].priced,0)
 assert.equal(read()[2].cost,0)
})

test('Gemini 和 DeepSeek 原生字段、GPT 长上下文和未定价项',async()=>{
 const {meter}=await import('../lib/providers.mjs')
 const now=new Date('2026-12-19T13:00:00Z')
 const entries=[]
 const collect=(_,items)=>entries.push(...items)
 meter('antigravity',collect)({model:'gemini-3-flash-preview',usageMetadata:{promptTokenCount:100,cachedContentTokenCount:80,candidatesTokenCount:7,thoughtsTokenCount:3,totalTokenCount:110}})
 meter('opencode',collect)({type:'result',model:'deepseek-flash',usage:{prompt_tokens:100,prompt_cache_hit_tokens:80,completion_tokens:10,total_tokens:110}})
 entries.push({model:'gpt-6.2-sol',input:300000,read:200000,output:10,total:300010})
 const scheduler={summary(_,__,visit){visit({time:+now,meter:entries},'执行')}}
 const {rows}=statistics([{scheduler}],now)
 assert.equal(rows[0].cost,44/1e6)
 assert.equal(rows[1].cost,(20*.15+80*.003+10*.6)/1e6)
 assert.equal(rows[2].cost,(100000*4+200000*.2+10*15)/1e6)
})
