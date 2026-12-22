import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {git} from '../lib/git.mjs'
import {gitPanel,gitCommand,gitSelection,quickCommit,linkedWorktrees} from '../lib/side-git.mjs'
import {publishPR,transferWorktree,createGitHubRepo,githubStatus} from '../lib/git-publish.mjs'

function fixture(t){
  const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'publish-')))
  const root=path.join(temp,'repo'),remote=path.join(temp,'remote.git')
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true,maxRetries:4}))
  fs.mkdirSync(root)
  const run=(...args)=>git(root,args)
  const write=(file,data)=>fs.writeFileSync(path.join(root,file),data)
  run('init','-b','main')
  run('config','user.name','Test')
  run('config','user.email','test@example.invalid')
  write('sample.txt','start\n')
  run('add','sample.txt')
  run('commit','-m','initial')
  const current=()=>{
    const {branch,sha,upstream,target}=gitPanel(root)
    return {branch,sha,upstream,targetKey:target.key||''}
  }
  return {run,write,current,root,remote}
}
test('只提交暂存版本，保留未暂存部分，推送新分支并验证统计对应的文件版本',async t=>{
  const {run,write,current,root,remote}=fixture(t)
  run('init','--bare',remote)
  run('remote','add','origin',remote)
  write('sample.txt','stage\n')
  write('other.txt','keep\n')
  run('add','.')
  write('sample.txt','working\n')
  write('.env.local','secret')
  const state=current()
  const selection={...state,scope:'staged',paths:['sample.txt']}
  const stats=gitSelection(root,{...selection,stats:true})
  assert.deepEqual([stats.add,stats.del,stats.count],[1,1,1])
  const result=await quickCommit(root,{...selection,tree:stats.tree,push:true})
  assert.equal(result.pushed,true)
  assert.equal(run('rev-parse','@{u}'),result.sha)
  assert.equal(run('show','HEAD:sample.txt'),'stage')
  assert.equal(run('show',':other.txt'),'keep')
  assert.match(run('diff','--','sample.txt'),/\+working/)
  assert.match(run('log','-1','--format=%s'),/sample.txt/)
  const next=current()
  assert.throws(()=>gitSelection(root,{...next,paths:['.env.local']},true),/敏感/)
  const all={...next,scope:'all',paths:['sample.txt','other.txt']}
  const before=gitSelection(root,{...all,stats:true})
  write('sample.txt','newer\n')
  await assert.rejects(quickCommit(root,{...all,tree:before.tree}),/已变化/)
  run('remote','set-url','origin',remote+'.invalid')
  await assert.rejects(quickCommit(root,{...all,push:true}),/远端/)
  const failed=await quickCommit(root,{...all,...current(),message:'manual\n\nbody',push:true})
  assert.equal(failed.pushed,false)
  assert.match(failed.warning,/已在本地提交/)
  assert.equal(run('show','HEAD:sample.txt'),'newer')
  assert.equal(run('log','-1','--format=%B'),'manual\n\nbody')
  assert.equal(run('status','--porcelain'),'?? .env.local')
})
test('GitHub PR 草稿、正式、已有链接与浏览器比较页使用同一目标，无外部请求',async t=>{
  const {run,root,current}=fixture(t)
  await assert.rejects(gitCommand(root,{...current(),action:'connect',url:'https://token@github.com/demo/app.git'}))
  await gitCommand(root,{...current(),action:'connect',url:'git@github.com:demo/app.git'})
  run('switch','-c','codex/ui')
  run('config','branch.codex/ui.remote','origin')
  run('config','branch.codex/ui.merge','refs/heads/codex/ui')
  assert.equal(gitPanel(root).target.repo,'demo/app')
  const fields={...current(),name:'codex/ui',base:'main',sync:false,title:'修复 & 验证'}
  const url='https://github.com/demo/app/pull/42'
  const calls=[]
  const gh=async(_,args)=>{calls.push(args);return args[1]==='list'?'':url}
  const create=mode=>publishPR(root,{...fields,mode},gh)
  assert.equal((await create('draft')).url,url)
  assert.ok(calls.at(-1).includes('--draft'))
  await create('ready')
  assert.ok(!calls.at(-1).includes('--draft'))
  const page=new URL((await create('browser')).url)
  assert.equal(page.searchParams.get('title'),fields.title)
  assert.match(page.pathname,/compare\/main\.\.\.codex%2Fui/)
  const existing=await publishPR(root,{...fields,mode:'draft'},async()=>url)
  assert.equal(existing.existing,true)
  await assert.rejects(publishPR(root,{...fields,mode:'draft',base:'codex/ui'},gh),/不同/)
})
test('工作树移交保留原文件、历史摘要与二进制内容，排除凭据且不移动原分支',async t=>{
  const {root,current,run,write}=fixture(t)
  const data=Buffer.from([0,1,255,193,128])
  write('new.bin',data)
  write('.env','secret')
  write('sample.txt','copy')
  const source={id:'task',index:0,steps:[{agent:'test'}],status:'running',direct:true}
  const engine={root,runs:new Map([['task',source]]),live:new Set(['task']),
    action:(id,action)=>{assert.equal(action,'stop');engine.live.delete(id)},transferContext:()=>'对话摘要'}
  const input={...current(),name:'codex/new',id:'task',copy:true}
  await assert.rejects(transferWorktree(engine,input),/中断/)
  const result=await transferWorktree(engine,{...input,interrupt:true})
  assert.equal(result.context,'对话摘要')
  assert.equal(run('branch','--show-current'),'main')
  assert.equal(run('-C',result.dir,'branch','--show-current'),'codex/new')
  assert.ok(linkedWorktrees(root).some(w=>w.branch==='codex/new'))
  assert.equal(fs.existsSync(path.join(result.dir,'.env')),false)
  assert.deepEqual(fs.readFileSync(path.join(result.dir,'new.bin')),data)
  assert.equal(fs.readFileSync(path.join(result.dir,'sample.txt'),'utf8'),'copy')
  assert.match(run('diff','--','sample.txt'),/\+copy/)
})
test('支持直接新建 GitHub 仓库并推送、修改已有远端地址与精准推送诊断',async t=>{
  const {run,root,remote,current}=fixture(t)
  run('init','--bare',remote)
  const calls=[]
  const gh=async(_,args)=>{
    calls.push(args)
    if(args[0]==='api')return 'CNZHM666'
    run('remote','add','origin',remote)
    return 'https://github.com/CNZHM666/Fugue'
  }
  assert.deepEqual(await githubStatus(root,gh),{available:true,login:'CNZHM666'})
  await assert.rejects(createGitHubRepo(root,{...current(),name:'bad repo!'},gh),/有效/)
  const created=await createGitHubRepo(root,{...current(),name:'Fugue',visibility:'public',description:'Multi-agent workbench',push:true},gh)
  assert.equal(created.ok,true)
  assert.equal(created.pushed,true)
  assert.equal(created.url,'https://github.com/CNZHM666/Fugue')
  assert.ok(calls.some(a=>a.includes('--public')&&a.includes('--source=.')&&a.includes('--remote=origin')))
  assert.equal(run('rev-parse','@{u}'),run('rev-parse','HEAD'))
  await assert.rejects(createGitHubRepo(root,{...current(),name:'Another'},gh),/已配置 origin/)
  const updated=await gitCommand(root,{...current(),action:'connect',url:'https://github.com/CNZHM666/Fugue.git'})
  assert.equal(updated.updated,true)
  assert.equal(gitPanel(root).target.url,'https://github.com/CNZHM666/Fugue.git')
  assert.equal(gitPanel(root).target.repo,'CNZHM666/Fugue')
  run('remote','set-url','origin',remote+'.missing')
  await assert.rejects(gitCommand(root,{...current(),action:'push'}),/找不到远端仓库/)
})
