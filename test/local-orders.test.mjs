import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {Engine} from '../lib/engine.mjs'
import {Scheduler} from '../lib/scheduler.mjs'
import {autoPlan} from '../lib/auto-plan.mjs'
import {workflow} from '../lib/workflow.mjs'
import {readPlan} from '../lib/outline.mjs'
import {runReport} from '../lib/report.mjs'

test('本地订单草稿经自动派发后只执行两轮和一次指定复核，不调用规划器',async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'local-orders-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:6}))
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'})
  git('init','-q','-b','main')
  fs.writeFileSync(path.join(root,'PLAN.md'),'# Trial\n')
  fs.writeFileSync(path.join(root,'orders.csv'),'item,amount\npear,3\napple,2\npear,4\napple,1\n')
  git('add','PLAN.md','orders.csv')
  git('-c','user.email=test@example.invalid','-c','user.name=Trial','commit','-qm','fixture')
  const dir=path.join(root,'.agent-runs')
  fs.mkdirSync(dir)
  const script=path.join(dir,'agent.cjs')
  fs.writeFileSync(script,[
    "const fs=require('fs');let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{",
    "const msg=text=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))",
    "if(input.includes('规划阶段本身只读'))throw Error('unexpected planner')",
    "if(process.argv.includes('read-only')){if(!input.includes('分轮差异摘要')||!input.includes('TOTAL=10'))throw Error('no proof');return msg('VERDICT: PASS')}",
    "if(!fs.existsSync('report.txt')){if(!input.includes('禁止改其他文件'))throw Error('lost scope');fs.writeFileSync('report.txt','apple=3\\npear=7\\n');return msg('HANDOFF '+JSON.stringify({status:'incomplete',remaining:[{id:'W3',required:true,action:'追加 TOTAL=10'},{id:'W4',required:true,action:'核对',needs:['W3']}]}))}",
    "fs.appendFileSync('report.txt','TOTAL=10\\n');msg('完成')})"
  ].join('\n'))
  const e=new Engine(root,()=>{},{codex:{protocol:'codex',transport:'exec',command:process.execPath,args:[script],models:['mini']}})
  const settings={planner:'@codex:mini',mode:'economy',pool:[],autoExecute:true}
  const s=e.scheduler=new Scheduler(e,()=>settings,()=>{},()=>({}))
  s.refresh=async()=>{}
  e.suggestAdjustment=assert.fail
  const title='按品名汇总订单并核对总数'
  const originalRequest=title+'。仅在当前临时仓库读 orders.csv 并生成 report.txt，禁止改其他文件、联网、安装和提交。用一个执行步骤，分两轮交付。首轮只写按品名升序的明细，每行品名=数量合计，不写总计。续轮补上末行 TOTAL=总数，再读取成品逐行对照原始数据。安排独立只读复核。'
  const draft={title,originalRequest,usageId:randomUUID(),assignment:'@codex',plannerChoice:settings.planner,mode:'economy',modeKind:'goal'}
  let r
  const result=await autoPlan(e,{draft,revision:readPlan(root).revision},{},{workflow,notify(){},start:c=>r=e.start(null,c.revision,{auto:true,selection:[c.line]})})
  assert.ok(r,result.error)
  const until=Date.now()+40000
  while(['running','starting','queued'].includes(r.status)&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,50))
  assert.equal(r.status,'review_ready',r.error)
  assert.equal(r.steps[0].node.meta.focused,'1')
  assert.equal(r.repoMap,undefined)
  assert.ok(!r.steps[0].conductor)
  assert.equal(s.planSamples().length,0)
  assert.equal(r.localEvidence.checks[0].ok,true)
  assert.equal(r.localEvidence.coverage,'checked')
  assert.match(r.snapshots.at(-1).prompt,/pear,3.*apple,2.*pear,4.*apple,1/s)
  assert.match(r.snapshots.at(-1).prompt,/inputHash/)
  assert.equal(runReport(r).calls,3)
  assert.equal(r.snapshots.at(-1).verdict.state,'PASS')
  assert.equal(fs.readFileSync(path.join(r.cwd,'report.txt'),'utf8').trim(),'apple=3\npear=7\nTOTAL=10')
})
