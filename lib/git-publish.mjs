import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {git,workspaceTree} from './git.mjs'
import {checkBranch,currentPanel,gitCommand,gitPanel,gitSelection,quickCommit} from './side-git.mjs'

async function github(root,args,timeout=60000){
  try{
    const result=await promisify(execFile)('gh',args,{cwd:root,windowsHide:true,timeout,
      env:{...process.env,GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',GH_HOST:'github.com'}})
    return result.stdout.trim()
  }catch(e){
    const text=String(e?.stderr||e?.message||'')
    if(e.code==='ENOENT')throw Error('请先安装 GitHub CLI (gh)，或手动创建仓库后填写远端地址')
    if(/not logged into|gh auth login|authentication|401/i.test(text))
      throw Error('GitHub CLI 尚未登录，请先在终端运行 gh auth login 后重试')
    if(/Name already exists|already exists/i.test(text))
      throw Error('同名 GitHub 仓库已存在，请更换仓库名或直接连接已有地址')
    throw Error('GitHub 操作失败，请检查 gh auth login、网络和仓库权限。')
  }
}
export async function githubStatus(root,gh=github){
  try{
    const login=await gh(root,['api','user','--jq','.login'],8000)
    if(!login)return {available:false,reason:'请先在终端运行 gh auth login 登录 GitHub'}
    return {available:true,login:login.split(/\r?\n/)[0].trim()}
  }catch(e){
    return {available:false,reason:e.message}
  }
}
export async function createGitHubRepo(root,b,gh=github){
  const panel=currentPanel(root,b)
  if(panel.target.remotes.includes('origin'))
    throw Error('当前仓库已配置 origin，如需更换请使用「修改远端地址」')
  const rawName=String(b.name||'').trim().replace(/\.git$/i,'')
  if(!/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(rawName))
    throw Error('请输入有效的仓库名称（支持字母、数字、点、短横线与下划线）')
  const visibility=b.visibility==='public'?'public':'private'
  const description=String(b.description||'').trim().replace(/\s+/g,' ').slice(0,350)
  const args=['repo','create',rawName,'--'+visibility,'--source=.','--remote=origin']
  if(description)args.push('--description',description)
  const output=await gh(root,args)
  const active=gitPanel(root,{metadataOnly:true})
  const urlMatch=output.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+/i)
  const url=(urlMatch?urlMatch[0].replace(/\.git$/i,''):active.target.repo?'https://github.com/'+active.target.repo:'')
  const repo=active.target.repo||(urlMatch?urlMatch[0].replace(/^https:\/\/github\.com\//i,'').replace(/\.git$/i,''):rawName)
  const shouldPush=b.push!==false
  if(!shouldPush)return {ok:true,url,repo,visibility,pushed:false}
  if(!active.sha||active.branch==='HEAD')
    return {ok:true,url,repo,visibility,pushed:false,warning:'已创建 GitHub 仓库并连接 origin；请先创建首次提交后再推送'}
  try{
    const pushed=await gitCommand(root,{...ready(active),action:'push'})
    return {ok:true,url,repo,visibility,pushed:true,warning:pushed.warning}
  }catch(e){
    return {ok:true,url,repo,visibility,pushed:false,warning:'已创建 GitHub 仓库并连接 origin，但推送失败：'+e.message}
  }
}
const ready=panel=>({branch:panel.branch,upstream:panel.upstream,sha:panel.sha,targetKey:panel.target.key||''})

// Use explicit repo, base and head. Never let gh choose another remote or push implicitly.
export async function publishPR(root,b,gh=github){
  const panel=currentPanel(root,b)
  const {repo,ref}=panel.target
  const base=String(b.base||'').trim(),name=String(b.name||'').trim()
  const browser=b.mode==='browser'
  if(!repo||!panel.sha||!['draft','ready','browser'].includes(b.mode))throw Error('请先连接 GitHub 仓库并创建首次提交')
  checkBranch(root,base)
  checkBranch(root,name)
  if(name===base)throw Error('请选择与目标分支不同的来源分支')
  const create=name!==panel.branch
  if(create&&(!b.sync||panel.branches.includes(name)))throw Error('请选择新分支名称，或先切换到已有分支')
  if(!create&&ref!=='refs/heads/'+name)throw Error('本地与远端分支名不一致，请先确认上游设置')
  if(!b.sync&&!panel.upstream)throw Error('请先推送来源分支')
  const title=String(b.title||'').trim().slice(0,180)
  if(!title)throw Error('请输入 PR 标题')
  const remote=panel.target.remote
  const description=String(b.description||'').trim().slice(0,16000)
  const url='https://github.com/'+repo+'/'
  const checkURL=value=>{
    if(!value.startsWith(url+'pull/')||!/^\d+$/.test(value.slice((url+'pull/').length)))throw Error('请在 GitHub 核对 PR 地址')
    return value
  }
  let previous
  try{
    const found=await gh(root,['pr','list','--repo',repo,'--base',base,'--head',name,'--state','open','--json','url','--limit','1','--jq','.[0].url // empty'])
    if(found)previous=checkURL(found)
  }catch(e){if(!browser)throw e}
  let stage=''
  try{
    const fresh=currentPanel(root,b)
    if(b.sync){
      if(create){
        if(!b.paths?.length&&panel.branch===base&&panel.upstream&&fresh.ahead===0)
          throw Error('当前分支没有可提交或推送的更改')
        git(root,['switch','-c',name])
        stage='已创建本地分支 '+name
      }
      const active=create?gitPanel(root,{metadataOnly:true}):fresh
      if(active.target.repo!==repo||active.target.remote!==remote||active.target.ref!=='refs/heads/'+name||active.sha!==panel.sha)
        throw Error('推送目标已变化，请检查远端')
      if(b.paths?.length){
        const result=await quickCommit(root,{...ready(active),scope:'all',paths:b.paths,tree:b.tree,message:title,push:true})
        stage='已在本地提交 '+result.sha.slice(0,7)
        if(!result.pushed)throw Error(result.warning)
      }else if(create||!active.upstream||active.ahead)await gitCommand(root,{...ready(active),action:'push'})
      stage='本地更改已同步到 '+name
    }
    if(previous)return {url:previous,existing:true}
    const history=git(root,['log','-n','12','--format=- %s',
      ...(activeBase(root,remote,base)?['refs/remotes/'+remote+'/'+base+'..HEAD']:['-1'])])
    const body=description||'## 变更摘要\n\n'+(history||title)
    if(browser){
      const query=new URLSearchParams({expand:'1',title,body})
      return {url:url+'compare/'+encodeURIComponent(base)+'...'+encodeURIComponent(name)+'?'+query,compare:true}
    }
    const result=await gh(root,['pr','create','--repo',repo,'--base',base,'--head',name,
      '--title='+title,'--body='+body,...(b.mode==='draft'?['--draft']:[])])
    return {url:checkURL(result.split(/\r?\n/).at(-1))}
  }catch(e){
    if(stage)return {warning:stage+'。'+e.message}
    throw e
  }
}
function activeBase(root,remote,base){
  try{git(root,['show-ref','--verify','--quiet','refs/remotes/'+remote+'/'+base]);return true}catch{return false}
}

// Keep the source checkout and task history intact. Apply the selected changes
// only inside a new checkout. No implicit commits or model calls.
export async function transferWorktree(engine,b){
  const root=engine.root,name=String(b.name||'').trim()
  const panel=currentPanel(root,b)
  checkBranch(root,name)
  if(!panel.sha||panel.branches.includes(name))throw Error('请先提交初始版本，并填写未使用的分支名称')
  const dir=path.join(path.dirname(root),path.basename(root)+'-'+name.replace(/[\\/]/g,'-'))
  if(fs.existsSync(dir))throw Error('工作树目录已存在，请换一个分支名称')
  const run=b.id&&engine.runs.get(b.id)
  if(b.id&&!run)throw Error('找不到当前对话')
  if(run&&engine.live.has(run.id)){
    if(!b.interrupt)throw Error('对话正在运行，请确认中断后再移交')
    engine.action(run.id,'stop')
    for(let i=0;i<100&&engine.live.has(run.id);i++)await new Promise(resolve=>setTimeout(resolve,100))
    if(engine.live.has(run.id))throw Error('当前回复仍在停止，请稍后再试')
    currentPanel(root,b)
  }
  let context='',base=panel.sha,patch
  if(run){
    const step=run.steps[run.index]||run.steps.at(-1)
    context=engine.transferContext(run,step,step.agent,step.model,'').slice(0,11000)
  }
  const isolated=run&&!run.direct&&!run.readOnlyDirect&&!run.folder&&run.cwd!==root&&
    !['merged','completed','discarded'].includes(run.status)&&run.cwd&&fs.existsSync(run.cwd)
  if(isolated){
    base=run.local?git(root,['rev-parse',run.base+'^']):run.base
    patch=git(root,['diff','--binary','--no-color','--no-ext-diff','--no-textconv',base,workspaceTree(run)],{encoding:'buffer'},false)
  }else if(b.copy){
    const paths=changesForCopy(panel)
    if(paths.length)patch=gitSelection(root,{...ready(panel),paths,scope:'all',binaryPatch:true})
  }
  git(root,['worktree','add','-b',name,dir,base])
  if(patch?.length){
    try{git(dir,['apply','--binary','--whitespace=nowarn','-'],{input:patch})}
    catch{throw Error('工作树已创建于 '+dir+'，复制更改失败。原文件已保留，请手动检查。')}
  }
  return {dir,context}
}
function changesForCopy(panel){
  return panel.changes.filter(f=>!f.blocked&&f.path!=='PLAN.md').map(f=>f.path)
}
