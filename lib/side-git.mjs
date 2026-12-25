import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import {createHash} from 'node:crypto'
import { git } from './git.mjs'

const sensitive=/(?:^|\/)(?:\.env(?:\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|\.pypirc|credentials?(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key|pfx|p12))(?:\/|$)/i

export function initState(root){
  try{git(root,['--version'])}catch{return {reason:'请安装 Git 后再初始化'}}
  const dotGit=path.join(root,'.git')
  const existing=fs.lstatSync(dotGit,{throwIfNoEntry:false})
  if(existing){
    try{
      if(git(root,['rev-parse','--is-inside-work-tree'])==='true')
        return {reason:'此目录已有 Git 仓库，请刷新'}
    }catch(e){
      if(/dubious ownership|safe\.directory|permission denied|operation not permitted|eacces|eperm/i.test(e.message))
        return {reason:'无法确认仓库状态，请检查 Git 权限或 safe.directory 配置'}
      if(/not a git repository|不是 git 仓库|invalid gitfile|cannot chdir|cannot change to|no such file|does not exist|bad gitdir|unable to read/i.test(e.message)||existing.isFile()||existing.isSymbolicLink())
        return {canInit:true,brokenGit:true,reason:'检测到失效的 .git 标记，可重新初始化本地 Git 仓库'}
      return {reason:'无法确认仓库状态，请检查 Git 权限或 safe.directory 配置'}
    }
    return {reason:'此目录已有 Git 仓库，请刷新'}
  }
  try{
    git(root,['rev-parse','--git-dir'])
    return {reason:'此目录位于已有仓库中，请打开仓库根目录'}
  }catch(e){
    if(!/not a git repository|不是 git 仓库/i.test(e.message))return {reason:'无法确认仓库状态，请检查 Git 权限'}
  }
  return {canInit:true}
}

export function initRepository(root,options={}){
  const state=initState(root)
  if(!state.canInit)throw Error(state.reason)
  if(state.brokenGit){
    const dotGit=path.join(root,'.git')
    const st=fs.lstatSync(dotGit,{throwIfNoEntry:false})
    if(st?.isFile()||st?.isSymbolicLink())fs.rmSync(dotGit,{force:true})
    else if(st?.isDirectory()&&fs.readdirSync(dotGit).length===0)fs.rmdirSync(dotGit)
  }
  git(root,['init','--initial-branch=main','.'])
  // Keep local conversations, environment files and build artifacts out of
  // the first commit without changing the project's shared .gitignore.
  const info=path.join(root,'.git','info')
  fs.mkdirSync(info,{recursive:true})
  const exclude=path.join(info,'exclude')
  if(fs.realpathSync(info)!==path.join(fs.realpathSync(root),'.git','info')||fs.lstatSync(exclude,{throwIfNoEntry:false})?.isSymbolicLink())
    throw Error('Git 已初始化，请检查本地排除文件')
  const existingExclude=fs.existsSync(exclude)?fs.readFileSync(exclude,'utf8'):''
  if(!existingExclude.includes('# Fugue local files')){
    fs.appendFileSync(exclude,'\n# Fugue local files\n/.agent-runs/\n/PLAN.md\n.env*\n*.pem\n*.key\nnode_modules/\n.venv/\n/dist/\n/out/\n')
  }
  if(options.initialCommit){
    try{
      const st=status(root)
      const safePaths=st.files.filter(f=>!f.blocked).map(f=>f.path)
      if(safePaths.length){
        const res=gitSelection(root,{paths:safePaths,sha:'',branch:st.branch,message:'Initial commit',fallbackAuthor:true},true)
        return {ok:true,committed:true,sha:res.sha}
      }
      const authorArgs=[]
      if(!optional(root,['config','user.name']))authorArgs.push('-c','user.name=Fugue')
      if(!optional(root,['config','user.email']))authorArgs.push('-c','user.email=fugue@localhost')
      git(root,[...authorArgs,'commit','--allow-empty','-m','Initial commit'])
      return {ok:true,committed:true,sha:head(root)}
    }catch(e){
      return {ok:true,committed:false,warning:'已创建本地 Git 仓库，但自动创建首次提交失败：'+e.message}
    }
  }
  return {ok:true,committed:false}
}
function status(root) {
  if (!fs.existsSync(path.join(root,'.git'))) throw Error('请打开 Git 仓库根目录')
  const files=[],headers={}
  // Read the ref, upstream, ahead/behind counts and both staging columns in one Git call.
  const lines=git(root,['status','--porcelain=v2','--branch','-z','--no-renames','-uall'],{},false)
  for(const line of lines.split('\0')){
    if(line.startsWith('# branch.')){
      const at=line.indexOf(' ',9)
      headers[line.slice(9,at)]=line.slice(at+1)
      continue
    }
    if(!['?','1','u'].includes(line[0]))continue
    const conflict=line[0]==='u',untracked=line[0]==='?'
    const code=untracked?'??':line.slice(2,4)
    // Skip fixed metadata fields without splitting the path (spaces and newlines are legal).
    let at=0
    for(let i=0;i<(untracked?1:conflict?10:8);i++)at=line.indexOf(' ',at)+1
    const file=line.slice(at)
    if(/^\.agent-runs(\/|$)/.test(file))continue
    const staged=!untracked&&code[0]!=='.',unstaged=code[1]!=='.'
    files.push({path:file,status:untracked?'U':code.replaceAll('.',''),staged,unstaged,conflict,
      sensitive:sensitive.test(file),blocked:conflict||file.endsWith('/')||sensitive.test(file)})
  }
  const [ahead,behind]=headers.ab?headers.ab.split(' ').map(n=>Math.abs(Number(n))):[null,null]
  return {files,branch:headers.head==='(detached)'?'HEAD':headers.head,
    sha:headers.oid==='(initial)'?'':headers.oid,upstream:headers.upstream||'',ahead,behind}
}
function head(root){
  try{return git(root,['rev-parse','--verify','HEAD'])}catch{return ''}
}
function optional(root,args){
  try{return git(root,args)}catch{return ''}
}
function connection(root,branch,upstream,tracking){
  const remotes=git(root,['remote']).split(/\r?\n/).filter(n=>n&&!n.startsWith('-'))
  const remote=upstream?tracking?.[1]:
    remotes.includes('origin')?'origin':remotes.length===1?remotes[0]:''
  if(!remote||!remotes.includes(remote))return {remotes}
  const ref=upstream?tracking[2]:'refs/heads/'+branch
  if(!ref.startsWith('refs/heads/'))return {remotes}
  const urls=optional(root,['remote','get-url','--all','--push',remote]).split(/\r?\n/)
  if(urls.length!==1||!urls[0])return {remotes}
  const repo=urls[0].match(/^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1]
  const safeUrl=urls[0].replace(/^(https?:\/\/)[^/@\s]+@/i,'$1')
  const key=createHash('sha256').update(JSON.stringify([remote,ref,urls[0]])).digest('hex')
  return {remotes,remote,ref,repo,url:safeUrl,key}
}
export function linkedWorktrees(root){
  return git(root,['worktree','list','--porcelain','-z'],{},false).split('\0\0').flatMap(record=>{
    const fields=record.split('\0'),dir=fields[0].slice(9)
    const branch=fields.find(s=>s.startsWith('branch refs/heads/'))?.slice(18)
    return dir&&branch&&fs.existsSync(dir)&&!dir.split(/[\\/]/).includes('.agent-runs')?
      [{dir:path.normalize(dir),branch}]:[]
  })
}
// Compare the working copy to HEAD once, so partially staged edits aren't counted twice.
function lineStats(root,files,sha){
  const byPath=new Map(files.filter(f=>!f.blocked).map(f=>[f.path,f]))
  let add=0,del=0,budget=16*1024*1024,remaining=500,partial=false
  if([...byPath.values()].some(f=>f.status!=='U')){
    try{
      const raw=git(root,['diff','--numstat','-z','--no-renames','--no-ext-diff','--no-textconv',...(sha?[sha]:['--cached']),'--'],{},false)
      for(const record of raw.split('\0')){
        const match=/^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(record)
        const f=match&&byPath.get(match[3])
        if(!f)continue
        if(match[1]==='-'){f.binary=true;continue}
        f.lines={add:+match[1],del:+match[2]}
      }
    }catch{partial=true}
  }
  for(const f of byPath.values()){
    if(f.status==='U'||!sha&&f.unstaged){
      try{
        if(remaining--<=0){partial=true;continue}
        const file=path.join(root,f.path),stat=fs.lstatSync(file)
        if(!stat.isFile()||stat.size>budget){partial=true;delete f.lines;continue}
        budget-=stat.size
        const bytes=fs.readFileSync(file)
        delete f.lines
        if(bytes.subarray(0,8000).includes(0)){f.binary=true;continue}
        let count=bytes.length&&bytes.at(-1)!==10?1:0
        for(const byte of bytes)if(byte===10)count++
        f.lines={add:count,del:0}
      }catch{partial=true;delete f.lines}
    }
    if(f.lines){add+=f.lines.add;del+=f.lines.del}
  }
  return {add,del,partial:partial||files.length!==byPath.size}
}
export function gitPanel(root,b={}){
  const {files,sha,branch,upstream,ahead,behind}=status(root)
  const refs=git(root,['for-each-ref','--format=%(refname:strip=2)%00%(upstream:remotename)%00%(upstream:remoteref)','refs/heads'])
    .split(/\r?\n/).filter(Boolean).map(row=>row.split('\0'))
  const branches=refs.map(row=>row[0])
  const target=connection(root,branch,upstream,refs.find(row=>row[0]===branch))
  const info={branch,branches,sha,upstream,ahead,behind,target,changes:files}
  if(b.metadataOnly)return info
  if(files.length)info.lines=lineStats(root,files,sha)
  const limit=Math.max(20,Math.min(5000,Number(b.limit)||20)),q=String(b.query||'').slice(0,150)
  const commits=sha?git(root,['log','-n',String(limit+1),'--date=relative','--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%ad',...(q?['--fixed-strings','-i','--grep='+q]:[])])
    .split(/\r?\n/).filter(Boolean).map(line=>{
      const [hash,shortHash,subject,author,date]=line.split('\x1f')
      return {hash,shortHash,subject,author,date}
    }):[]
  const base=target.remote&&optional(root,['symbolic-ref','refs/remotes/'+target.remote+'/HEAD']).slice(('refs/remotes/'+target.remote+'/').length)
  return {...info,base:base||(!branches.includes('main')&&branches.includes('master')?'master':'main'),
    more:commits.length>limit,commits:commits.slice(0,limit)}
}

export function automaticSubject(files){
  if(!files.length)return ''
  const labels={A:'新增',U:'新增',D:'删除',M:'更新'}
  const actions=new Set(files.map(f=>labels[f.status[0]]||'更新'))
  const action=actions.size===1?[...actions][0]:'更新'
  const names=files.map(f=>path.basename(f.path))
  return (action+' '+names.slice(0,2).join('、')+(files.length>2?' 等 '+files.length+' 个文件':'')).slice(0,160)
}

// Build the exact working-tree snapshot without using the user's staging area.
export function gitSelection(root,b,commit=false){
  const state=status(root)
  const files=new Map(state.files.map(f=>[f.path,f]))
  const paths=Array.isArray(b.paths)?[...new Set(b.paths)]:[]
  if(!paths.length||paths.some(p=>!files.has(p)))throw Error('请选择当前变更中的文件，或刷新后重试')
  const {sha}=state
  if(b.branch!==undefined&&b.branch!==state.branch)throw Error('当前分支已改变，请刷新')
  if(b.sha!==sha)throw Error('分支已更新，请刷新后重试')
  const stagedOnly=b.scope==='staged'
  if(stagedOnly&&paths.some(p=>!files.get(p).staged))throw Error('暂存区已变化，请刷新后重试')
  if(commit){
    if(paths.some(p=>files.get(p).blocked))throw Error('请先排除敏感文件或处理冲突')
    if(!b.scope&&paths.some(p=>files.get(p).staged&&files.get(p).unstaged))throw Error('请先处理部分暂存的文件')
    const dir=git(root,['rev-parse','--absolute-git-dir'])
    if(['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply'].some(key=>fs.existsSync(path.join(dir,key)))||state.files.some(f=>f.conflict))throw Error('请先完成当前 Git 操作')
  }
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-index-'))
  const env={...process.env,GIT_INDEX_FILE:path.join(dir,'index')}
  const input=paths.join('\0')+'\0',spec=['--pathspec-from-file=-','--pathspec-file-nul']
  try{
    if(!commit){
      // Preview blobs must not accumulate in the project's object database.
      env.GIT_OBJECT_DIRECTORY=path.join(dir,'objects')
      fs.mkdirSync(env.GIT_OBJECT_DIRECTORY)
      const objects=git(root,['rev-parse','--path-format=absolute','--git-path','objects'])
      env.GIT_ALTERNATE_OBJECT_DIRECTORIES=[objects,env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(path.delimiter)
    }
    git(root,['read-tree',sha||'--empty'],{env})
    const selected=new Set(paths)
    if(stagedOnly){
      const entries=git(root,['ls-files','--stage','-z'],{},false).split('\0').filter(line=>line&&selected.has(line.slice(line.indexOf('\t')+1)))
      git(root,['update-index','--force-remove','-z','--stdin'],{env,input})
      if(entries.length)git(root,['update-index','-z','--index-info'],{env,input:entries.join('\0')+'\0'})
    }else git(root,['--literal-pathspecs','add','-A',...spec],{env,input})
    const staged=git(root,['diff','--cached','--name-only','--no-renames','-z'],{env},false).split('\0').filter(Boolean)
    if(staged.some(file=>!selected.has(file)))throw Error('所选路径包含其他变更，请刷新后逐个选择文件')
    if(!commit&&b.binaryPatch)return git(root,['diff','--cached','--binary','--no-color','--no-textconv','--no-ext-diff'],{env,encoding:'buffer'},false)
    if(!commit&&b.stats){
      const nums=git(root,['diff','--cached','--no-renames','--numstat','-z','--no-ext-diff','--no-textconv'],{env},false)
      let add=0,del=0
      for(const line of nums.split('\0')){
        const [a,d]=line.split('\t')
        add+=Number(a)||0;del+=Number(d)||0
      }
      return {add,del,count:staged.length,tree:git(root,['write-tree'],{env})}
    }
    if(!commit)return git(root,['diff','--cached','--no-color','--no-textconv','--no-ext-diff'],{env},false).slice(0,200000)
    if(b.tree&&b.tree!==git(root,['write-tree'],{env}))throw Error('文件已变化，请重新打开提交窗口确认最新内容')
    if(!staged.length)throw Error('没有待提交的更改')
    const msg=String(b.message||'').trim().slice(0,4000)||automaticSubject(staged.map(p=>files.get(p)))
    const authorArgs=[]
    if(b.fallbackAuthor){
      if(!optional(root,['config','user.name']))authorArgs.push('-c','user.name=Fugue')
      if(!optional(root,['config','user.email']))authorArgs.push('-c','user.email=fugue@localhost')
    }
    git(root,[...authorArgs,'commit','-m',msg],{env})
    try{git(root,['--literal-pathspecs','reset','--quiet','HEAD',...spec],{input})}
    catch{throw Error('已提交，但暂存区同步失败。请检查 Git 状态，勿重复提交')}
    return {ok:true,sha:head(root),message:msg}
  }finally{
    // Electron on Windows cannot unlink Git's read-only loose objects.
    const objects=path.join(dir,'objects')
    if(process.platform==='win32'&&!commit&&fs.existsSync(objects)){
      for(const file of fs.readdirSync(objects,{recursive:true,withFileTypes:true})){
        if(file.isFile())fs.chmodSync(path.join(file.parentPath,file.name),0o600)
      }
    }
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
  }
}
export function currentPanel(root,b){
  const panel=gitPanel(root,{metadataOnly:true})
  if(panel.branch!==b.branch||panel.sha!==b.sha||panel.upstream!==b.upstream||
     b.targetKey!==undefined&&b.targetKey!==(panel.target.key||''))throw Error('分支或远端已变化，请刷新')
  return panel
}
export function checkBranch(root,name){
  if(!name||name.startsWith('-')||name.includes('@{')||git(root,['check-ref-format','--branch',name])!==name)throw Error('分支名称无效')
}
function describeSyncError(op,err){
  const text=String(err?.stderr||err?.message||'')
  if(/Authentication failed|Permission denied|could not read Username|terminal prompts disabled|401|403|invalid username or token|Logon failed|support for password authentication was removed|publickey/i.test(text))
    return '远端认证或权限不足：请先运行 gh auth login 与 gh auth setup-git，或配置本机 SSH 密钥 / Git 凭据后重试'
  if(/non-fast-forward|fetch first|rejected|cannot lock ref|not possible to fast-forward|divergent branches/i.test(text))
    return op==='pull'
      ?'本地与远端分支已分叉，无法快进拉取，请在终端合并或变基后重试'
      :'远端存在更新提交（non-fast-forward），请先拉取合并后再推送'
  if(/Could not resolve host|Failed to connect|timed out|unable to access|Connection reset|Recv failure|TLS|SSL|proxy/i.test(text))
    return '连接远端网络失败，请检查网络、代理设置或远端地址'
  if(/does not appear to be a git repository|Repository not found|not found/i.test(text))
    return '找不到远端仓库，请检查远端地址是否正确以及是否有访问权限'
  return '同步失败，请检查网络、远端权限和分支是否分叉'
}
export async function gitCommand(root,b){
  const {branch,branches,upstream,sha,changes:files,target}=currentPanel(root,b)
  const op=b.action,name=String(b.name||'').trim()
  if(op==='connect'){
    const url=String(b.url||'').trim()
    if(!/^(?:https:\/\/[\w.-]+(?::\d+)?\/|git@[\w.-]+:|ssh:\/\/git@[\w.-]+(?::\d+)?\/)[\w./~-]+$/.test(url))throw Error('请输入不含密码或令牌的 HTTPS 或 SSH 仓库地址')
    const exists=target.remotes.includes('origin')
    git(root,['remote',exists?'set-url':'add','origin',url])
    return {ok:true,updated:exists}
  }
  const keepChanges=op==='create'&&b.keepChanges===true&&!files.some(f=>f.conflict)
  if(!['fetch','push'].includes(op)&&files.length&&!keepChanges)throw Error('请先提交或暂存到储藏区，再操作分支')
  if(['switch','create'].includes(op)){
    checkBranch(root,name)
    if(op==='switch'&&!branches.includes(name))throw Error('分支名称无效')
    git(root,['switch',...(op==='create'?['-c']:['--no-guess']),name])
  }else{
    const {remote,ref}=target
    if(!['fetch','pull','push'].includes(op)||!remote||branch==='HEAD'||(op==='pull'&&!upstream))throw Error('请先配置远端和上游分支')
    if(op==='push'&&!sha)throw Error('请先创建本地提交')
    const args=op==='push'?['push','--no-follow-tags',remote,sha+':'+ref]:op==='pull'?['pull','--ff-only',remote,ref]:['fetch',remote]
    try{await promisify(execFile)('git',args,{cwd:root,windowsHide:true,timeout:90000,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}})}
    catch(err){throw Error(describeSyncError(op,err))}
    if(op==='push'&&!upstream){
      try{git(root,['branch','--set-upstream-to='+remote+'/'+branch,branch])}
      catch{return {ok:true,warning:'推送成功，自动关联上游失败，请检查远端跟踪设置'}}
    }
  }
  return {ok:true}
}

export async function quickCommit(root,b){
  const panel=currentPanel(root,b)
  if(b.push&&(!panel.target.remote||panel.branch==='HEAD'))throw Error('请先连接远端并切换到本地分支')
  const result=gitSelection(root,b,true)
  if(!b.push)return result
  try{
    const pushed=await gitCommand(root,{...b,action:'push',sha:result.sha})
    return {...result,pushed:true,warning:pushed.warning}
  }catch(e){
    return {...result,pushed:false,warning:'已在本地提交 '+result.sha.slice(0,7)+'，推送失败。'+e.message+'。可直接重试推送。'}
  }
}
