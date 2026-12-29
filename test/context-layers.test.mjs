import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {projectInstructionStorage,writeProjectConventions,storagePreview,setProjectInstructionStorage,writeUserPreferences} from '../lib/preferences.mjs'
import {recordTaskMemory,recordDecisionMemory,searchMemory} from '../lib/memory.mjs'
import {projectRules,memoryHints,injectionReport,guidance,preferenceAndRulesBlock,L1_CHAR_BUDGET} from '../lib/guidance.mjs'
import {planningContext,discussionService,forgetConfirmations} from '../lib/discussions.mjs'
import {recordDeliveryLedger} from '../lib/ledger.mjs'
import {memoryOverview,episodicPath} from '../lib/memory.mjs'
import {switchContext} from '../lib/handoff.mjs'
import {resetContext,compactDiscussion,conversationContext} from '../lib/continuous.mjs'
import {createControl} from '../lib/control.mjs'

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-layers-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}

test('个人说明与项目规则共享 L1 上限，个人说明变化后预算缓存刷新',t=>{
  const root=fixture(t),home=fixture(t),old=process.env.FUGUE_HOME
  process.env.FUGUE_HOME=home
  t.after(()=>{if(old===undefined)delete process.env.FUGUE_HOME;else process.env.FUGUE_HOME=old})
  writeProjectConventions(root,'p'.repeat(3999))
  fs.writeFileSync(path.join(root,'AGENTS.md'),'x'.repeat(1500))
  const prior=projectRules(root)
  writeUserPreferences('个'.repeat(2000),home)
  const text=preferenceAndRulesBlock(root)
  assert.ok(text.length<=L1_CHAR_BUDGET)
  assert.ok(projectRules(root).totalBudget<prior.totalBudget)
  assert.match(text,/已节选/)
  assert.equal(memoryOverview(root,home).ruleBudget.usedChars,text.length)
})

test('旧索引与交付账本不一致时，已撤销和已丢弃的记录不参与检索，读取不改原文件',t=>{
  const root=fixture(t)
  for(const [id,change] of [['Amber',{restored:Date.now()}],['Jade',{status:'discarded'}],['Quartz',{}]]){
    const run={id,goalTitle:id,status:'merged',steps:[],snapshots:[],updated:Date.now()}
    recordTaskMemory(root,run)
    recordDeliveryLedger(root,{...run,...change})
  }
  const prior=fs.readFileSync(episodicPath(root),'utf8')
  assert.deepEqual(searchMemory(root,'').map(x=>x.source),['Quartz'])
  assert.equal(memoryHints(root,'Amber Jade'),'')
  assert.equal(memoryOverview(root,fixture(t)).episodic.total,1)
  assert.equal(fs.readFileSync(episodicPath(root),'utf8'),prior)
})

test('单独确认进入本线程胶囊，截点、撤回、设置页清空和重置隔离',async t=>{
  const root=fixture(t)
  let db={threads:[{id:'d',turns:[{question:'初始目标',answer:'备选'}]}],decisions:[]}
  const service=discussionService({load:()=>structuredClone(db),save:(_,next)=>{db=next}})
  const confirm=text=>service({root},{op:'decision',id:'d',index:0,text})
  const {decision}=await confirm('ONLY-HERE')
  assert.equal(db.decisions.length,0)
  assert.match(planningContext(db,'d'),/ONLY-HERE/)
  compactDiscussion(db.threads[0],true)
  assert.match(conversationContext(db.threads[0]),/ONLY-HERE/)
  await confirm('LATE-CHOICE')
  assert.doesNotMatch(planningContext(db,'d',1),/LATE-CHOICE/)
  assert.match(planningContext(db,'d'),/LATE-CHOICE/)
  await service({root},{op:'forget',decision:decision.id,version:decision.version})
  assert.doesNotMatch(planningContext(db,'d'),/ONLY-HERE/)
  assert.doesNotMatch(conversationContext(db.threads[0]),/ONLY-HERE/)
  assert.equal(memoryHints(root,'ONLY-HERE'),'')
  assert.equal(forgetConfirmations(db),true)
  assert.doesNotMatch(planningContext(db,'d'),/LATE-CHOICE/)
  resetContext(db.threads[0])
  assert.equal(planningContext(db,'d'),'')
})

test('L1 新仓库写入保持 git clean，旧仓库自动识别，规则去重且含标题和提示不越界',t=>{
  const root=fixture(t)
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'})
  git('init','-q')
  writeProjectConventions(root,'- 重复规则')
  assert.equal(git('status','--porcelain'),'')
  assert.equal(fs.existsSync(path.join(root,'FUGUE.md')),false)
  assert.equal(fs.readFileSync(path.join(root,'.agent-runs','project-instructions.md'),'utf8').trim(),'- 重复规则')
  for(const name of ['AGENTS.md','CLAUDE.md','.cursorrules'])
    fs.writeFileSync(path.join(root,name),'重复规则\n'+name.repeat(400))
  const rules=projectRules(root)
  assert.equal(rules.promptBlock.split('重复规则').length,2)
  assert.match(rules.promptBlock,/已节选/)
  assert.ok(rules.usedChars<=rules.totalBudget)
  assert.equal(rules.usedChars,rules.promptBlock.length)
  assert.throws(()=>setProjectInstructionStorage(root,'repo'),/预览/)
  const view=storagePreview(root,'repo')
  setProjectInstructionStorage(root,'repo',{signature:view.signature,selected:view.changes})
  assert.match(fs.readFileSync(path.join(root,'FUGUE.md'),'utf8'),/重复规则/)
  const legacy=fixture(t)
  fs.writeFileSync(path.join(legacy,'FUGUE.md'),'历史说明')
  assert.equal(projectInstructionStorage(legacy),'repo')
  setProjectInstructionStorage(legacy,'local')
  writeProjectConventions(legacy,'仅本机约定')
  assert.match(projectRules(legacy).promptBlock,/仅本机约定[\s\S]*FUGUE\.md[\s\S]*历史说明/)
})

test('L2 仅已交付或已确认项，撤销移除，旧记录按证据过滤，路径优先且最多三条',t=>{
  const root=fixture(t)
  for(const status of ['failed','blocked','discarded','abandoned','reverted']){
    recordTaskMemory(root,{id:'a',status:'merged',title:'oauth'})
    recordTaskMemory(root,{id:'a',status,title:'oauth',nativeChecks:{ok:true}})
    assert.deepEqual(searchMemory(root,'oauth'),[])
  }
  const file=path.join(root,'.agent-runs','episodic-memory.json')
  fs.writeFileSync(file,JSON.stringify(['failed','completed','compaction'].map(status=>({kind:'task',status,verified:true,title:'oauth',at:Date.now()}))))
  assert.deepEqual(searchMemory(root,'oauth'),[])
  for(let i=0;i<5;i++)recordTaskMemory(root,{id:String(i),title:'oauth '+i,status:'completed',nativeChecks:{ok:true},files:['src/'+i+'.ts']})
  recordDecisionMemory(root,{question:'oauth 配色',answer:'蓝色'})
  assert.equal(memoryHints(root,'   '),'')
  assert.equal(memoryHints(root,'unrelated'),'')
  const hints=memoryHints(root,'oauth src/4.ts')
  assert.match(hints.split('\n')[1],/task:4/)
  assert.equal(hints.split('\n').length,4)
  assert.ok(hints.length<960)
  const input=guidance(root,'oauth src/4.ts')
  assert.doesNotMatch(input,/无关历史|近期项目动态/)
  assert.equal(injectionReport(input,[],[hints]).rows.find(r=>r.layer==='L2').count,3)
})

test('L3 自动压缩跨轮保留目标、确认和否决，独立任务不继承讨论，重置生效',()=>{
  const thread={id:'d',turns:[{question:'改造导航',answer:'x'.repeat(14000)},{question:'否决折叠菜单',questionAnswer:{question:'主题',answer:'蓝色'}}]}
  const db={threads:[thread],decisions:[{text:'旧待整理'}]}
  assert.equal(compactDiscussion(thread),true)
  thread.turns.push({question:'继续完善',answer:'新阶段'})
  compactDiscussion(thread,true)
  const body=planningContext(db,'d')
  for(const s of ['改造导航','蓝色','否决折叠菜单','新阶段'])assert.ok(body.includes(s))
  assert.equal(planningContext(db),'')
  assert.doesNotMatch(body,/旧待整理/)
  const step={node:{title:'修复登录'}}
  const relay=switchContext({steps:[step],snapshots:[{reply:'已验证',handoff:{decisions:['保留接口'],rejected:['旧协议']}}]},step)
  assert.doesNotMatch(relay,/已确认决策|已否决方案/)
  assert.match(relay,/前序任务交接[^]*修复登录[^]*保留接口[^]*旧协议[^]*已验证/)
  resetContext(thread)
  assert.equal(planningContext(db,'d'),'')
})

test('总览使用本地模拟 CLI，只在 @ 时加载对应项目，下一轮移除项目资料',async t=>{
  const tmp=fixture(t),store={}
  const mock=path.join(tmp,'mock.cjs')
  fs.writeFileSync(mock,`
    let data=''
    process.stdin.on('data',chunk=>data+=chunk)
    process.stdin.on('end',()=>{
      require('fs').writeFileSync(__filename+'.input',data)
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'收到'}}))
      console.log(JSON.stringify({type:'turn.completed'}))
    })`)
  const engines=new Map()
  for(const name of ['Alpha','Beta']){
    const root=path.join(tmp,name)
    fs.mkdirSync(root)
    writeProjectConventions(root,name+'专属规则')
    recordDecisionMemory(root,{question:'oauth',answer:name+'专属决策'})
    engines.set(root,{root,commands:{codex:{protocol:'codex',command:process.execPath,args:[mock],transport:'exec',profileDir:tmp}},runs:new Map(),agentNames:()=>['codex']})
  }
  const control=createControl({engines,visible:()=>Array.from(engines.keys(),root=>({root})),preferences:()=>'全局偏好',
    read:(k,d={})=>store[k]??d,write:(k,v)=>store[k]=v})
  const ask=async text=>{
    await control({op:'ask',continuous:true,text,assignment:'@codex:mini'},engines.values().next().value)
    return fs.readFileSync(mock+'.input','utf8')
  }
  const general=await ask('oauth')
  assert.match(general,/全局偏好/)
  assert.doesNotMatch(general,/专属/)
  const scoped=await ask('@Alpha oauth')
  assert.match(scoped,/Alpha专属规则[^]*Alpha专属决策/)
  assert.doesNotMatch(scoped,/Beta专属/)
  assert.deepEqual(store['overview-chats'][0].recalls.map(hit=>hit.project),['Alpha'])
  const view=await control({op:'timeline'},engines.values().next().value)
  assert.equal(view.thread.memory.details.recalls[0].state,'sent')
  assert.equal(view.thread.memory.details.recalls[0].source,'项目决策')
  assert.doesNotMatch(await ask('oauth'),/专属/)
  assert.deepEqual(store['overview-chats'][0].recalls,[])
})

test('原生 CLI 仅跳过自身自动加载的项目规范',t=>{
  const root=fixture(t)
  for(const name of ['AGENTS.md','CLAUDE.md','FUGUE.md'])fs.writeFileSync(path.join(root,name),name+' guidelines')
  for(const [protocol,skip] of [['codex','AGENTS.md'],['claude','CLAUDE.md'],['antigravity','']]){
    const rules=projectRules(root,4000,protocol)
    assert.deepEqual(rules.files.map(x=>x.name),['FUGUE.md','AGENTS.md','CLAUDE.md'].filter(x=>x!==skip))
  }
})
