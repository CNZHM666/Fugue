import {icon} from '/ui.js'

export function gitDialogs({el,btn,api,report,dialog,project,sourceContext,openProject,terminal,openWorktrees,
  openBranches,perform,changeRow,draft,overview}){
  function row(glyph,label,action,shortcut=false){
    const item=btn('',action,'summaryOption publishAction')
    item.append(icon(glyph,17),el('span',label))
    if(shortcut)item.append(el('kbd',navigator.platform.includes('Mac')?'⌘ ↵':'Ctrl ↵'))
    return item
  }
  function errorBox(){
    const error=el('small','','summaryError')
    error.setAttribute('role','alert')
    return error
  }
  function shortcut(panel,button){
    panel.addEventListener('keydown',e=>{
      if(!e.isComposing&&!e.repeat&&(e.ctrlKey||e.metaKey)&&e.key==='Enter'){
        e.preventDefault()
        if(!button.disabled)button.click()
      }
    })
  }
  function field(label,placeholder,multi=false){
    const input=el(multi?'textarea':'input','','publishField')
    input.placeholder=placeholder
    input.setAttribute('aria-label',label)
    return input
  }
  function option(label,checked=true){
    const box=el('input')
    box.type='checkbox'
    box.checked=checked
    const line=el('div','','publishSelection')
    const control=el('label')
    control.append(box,el('span',label))
    const stats=el('span','','publishStats')
    line.append(control,stats)
    return {box,line,stats}
  }
  function measure(panel,stats,error,update){
    const {branch,sha}=overview(),root=project()
    let generation=0,timer
    return (paths,scope)=>{
      const ticket=++generation
      clearTimeout(timer)
      error.textContent=''
      stats.replaceChildren()
      update(null)
      if(!paths.length)return
      stats.textContent='…'
      timer=setTimeout(async()=>{
        if(!panel.open)return
        try{
          const result=await api('git-stats',{root,branch,sha,paths,scope})
          if(ticket!==generation||!panel.open)return
          stats.replaceChildren(el('span','+'+result.add.toLocaleString(),'publishAdd'),el('span','−'+result.del.toLocaleString(),'publishDel'))
          if(!result.count)error.textContent='没有待提交的更改'
          update(result.count?result:null)
        }catch(e){
          if(ticket!==generation||!panel.open)return
          stats.textContent=''
          error.textContent=e.message
        }
      },90)
    }
  }
  function pushReason(afterCommit=false){
    const {branch,sha,upstream,ahead,behind,target}=overview()
    if(!target.remote)return '请先连接远端'
    if(branch==='HEAD')return '请先切换到本地分支'
    if(behind>0)return '请先同步远端更改'
    if(!afterCommit&&(!sha||upstream&&ahead===0))return '没有待推送的提交'
    return ''
  }
  function openUrl(href){
    if(window.fugueDesktop?.openLink)return window.fugueDesktop.openLink(href)
    window.open(href,'_blank','noopener,noreferrer')
    return Promise.resolve()
  }
  function connect(mode=''){
    const {target,branch,sha}=overview()
    const editing=!!target.remote
    if(editing){
      const panel=dialog('修改远端地址','accountConnect','更新 origin 的 HTTPS 或 SSH 地址，不修改本地提交。')
      const input=el('input','','gitCommitInput')
      input.placeholder='https://github.com/owner/repo.git'
      input.value=target.url||''
      input.setAttribute('aria-label','远端地址')
      const save=btn('保存远端地址',()=>perform('connect',{url:input.value.trim(),replace:true}),'gitCommitBtn')
      save.disabled=!input.value.trim()
      input.oninput=()=>{save.disabled=!input.value.trim()}
      input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&!save.disabled)save.click()}
      panel.append(input,errorBox(),save)
      input.focus()
      input.select()
      return
    }
    const panel=dialog('连接远端 / 推送到 GitHub','accountConnect','直接通过 GitHub CLI 建仓并推送，或填写已有仓库地址。')
    const tabs=el('div','','gitConnectTabs')
    const tabCreate=btn('新建 GitHub 仓库',()=>switchTab('create'),'gitConnectTab')
    const tabUrl=btn('连接已有地址',()=>switchTab('url'),'gitConnectTab')
    tabs.append(tabCreate,tabUrl)

    const createPane=el('div','','gitConnectPane')
    const ghHint=el('small','正在检测 GitHub CLI 登录状态…','gitGhHint')
    const defaultName=(project().split(/[\\/]/).filter(Boolean).pop()||'').replace(/[^A-Za-z0-9._-]/g,'-').replace(/^[-.]+/,'')
    const repoName=el('input','','gitCommitInput')
    repoName.placeholder='仓库名称，例如 Fugue'
    repoName.value=defaultName
    repoName.setAttribute('aria-label','GitHub 仓库名称')
    const repoDesc=el('input','','gitCommitInput')
    repoDesc.placeholder='一句话简介（可选）'
    repoDesc.maxLength=350
    repoDesc.setAttribute('aria-label','仓库简介')
    let visibility='private'
    const visRow=el('div','','gitVisRow')
    const visPrivate=btn('私有仓库',()=>setVis('private'),'gitVisPill')
    const visPublic=btn('公开仓库',()=>setVis('public'),'gitVisPill')
    visRow.append(visPrivate,visPublic)
    const canPush=!!sha&&branch!=='HEAD'
    const pushOpt=option(canPush?'创建后立即推送当前分支（'+branch+'）':'创建后连接 origin（尚无本地提交，稍后推送）',canPush)
    pushOpt.box.disabled=!canPush
    const createBtn=btn('',()=>perform('createRepo',{
      name:repoName.value.trim(),
      description:repoDesc.value.trim(),
      visibility,
      push:canPush&&pushOpt.box.checked,
    }),'gitCommitBtn')
    const syncCreate=()=>{
      const hasName=!!repoName.value.trim()
      createBtn.disabled=!hasName
      createBtn.textContent=canPush&&pushOpt.box.checked?'创建仓库并推送':'创建仓库并连接'
    }
    function setVis(v){
      visibility=v
      visPrivate.classList.toggle('active',v==='private')
      visPublic.classList.toggle('active',v==='public')
    }
    setVis('private')
    pushOpt.box.onchange=syncCreate
    repoName.oninput=syncCreate
    repoName.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&!createBtn.disabled)createBtn.click()}
    syncCreate()
    createPane.append(ghHint,repoName,repoDesc,visRow,pushOpt.line,createBtn)

    const urlPane=el('div','','gitConnectPane')
    const input=el('input','','gitCommitInput')
    input.placeholder='https://github.com/owner/repo.git'
    input.setAttribute('aria-label','远端地址')
    const save=btn('连接',()=>perform('connect',{url:input.value.trim()}),'gitCommitBtn')
    save.disabled=true
    input.oninput=()=>{save.disabled=!input.value.trim()}
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&!save.disabled)save.click()}
    urlPane.append(input,save)

    const err=errorBox()
    let activeTab=mode==='url'?'url':'create'
    function switchTab(next){
      activeTab=next
      tabCreate.classList.toggle('active',next==='create')
      tabUrl.classList.toggle('active',next==='url')
      createPane.hidden=next!=='create'
      urlPane.hidden=next!=='url'
      err.textContent=''
      if(next==='create')repoName.focus()
      else input.focus()
    }
    panel.append(tabs,createPane,urlPane,err)
    switchTab(activeTab)
    api('git-gh-status',{root:project()}).then(res=>{
      if(!panel.open)return
      if(res?.available){
        ghHint.textContent='已通过 GitHub CLI 登录：@'+res.login
        ghHint.classList.add('ok')
      }else{
        ghHint.textContent=res?.reason||'未检测到已登录的 GitHub CLI，请先运行 gh auth login，或切到右侧填写已有地址'
        ghHint.classList.add('warn')
      }
    }).catch(()=>{
      if(panel.open)ghHint.textContent='无法检测 GitHub CLI 状态，可重试或切到右侧填写已有地址'
    })
  }
  function repoResult(result){
    const url=result?.url||''
    const caption=result.warning||(result.pushed?'仓库已创建，当前分支已推送到 GitHub。':'仓库已创建并关联为 origin。')
    const panel=dialog('已创建 GitHub 仓库','accountConnect',caption)
    if(url){
      const link=el('p',url,'initLocation')
      link.translate=false
      panel.append(link,btn('在浏览器中打开仓库',()=>openUrl(url).catch(report),'gitCommitBtn'))
    }
  }
  function remoteLine(){
    const {upstream,branch,target}=overview()
    if(!target.remote)return btn('连接远端 / 建仓',()=>connect(),'summaryMore')
    const dest=upstream||target.remote+'/'+branch
    const link=btn('→ '+dest,()=>connect(),'summaryMore publishRemote',target.url||target.repo||dest)
    return link
  }
  function commit(){
    const {changes,branch}=overview(),d=draft()
    const panel=dialog('提交更改')
    const branchPicker=btn('',openBranches,'gitBranchToggle')
    branchPicker.append(icon('branch',16),el('span',branch,'gitBranchText'),icon('down',14))
    const content=el('div','','gitQuickCommit')
    const input=field('提交信息','提交信息（留空将自动生成）…',true)
    input.value=d.message
    input.maxLength=4000
    input.oninput=()=>{d.message=input.value}
    const {box,line,stats}=option('包含未暂存的更改',d.scope!=='staged')
    const error=errorBox(),tools=el('div','','publishTools')
    const list=el('div','','gitChangedList')
    const valid=changes.filter(f=>!f.blocked)
    const boxes=new Map()
    const count=btn('',()=>{d.showPaths=!d.showPaths;labels()},'summaryMore')
    const ai=btn('AI 生成',()=>perform('subject',{scope:d.scope}),'summaryMore','将差异交给模型生成提交说明')
    ai.prepend(icon('sparkle',14))
    const all=btn('',()=>{d.custom=false;choose()},'summaryMore')
    tools.append(count,all,ai)
    let snapshot
    const submit=push=>{if(snapshot)return perform('commit',{tree:snapshot.tree,scope:d.scope,push})}
    const save=row('commit','提交',()=>submit(false))
    const both=row('publish','提交并推送',()=>submit(true),true)
    const push=row('send','推送',()=>perform('push'))
    push.title=pushReason()
    push.disabled=!!push.title
    both.title=pushReason(true)
    const sync=measure(panel,stats,error,result=>{
      snapshot=result
      save.disabled=ai.disabled=!result
      both.disabled=!result||!!both.title
    })
    function labels(){
      list.hidden=!d.showPaths
      count.setAttribute('aria-expanded',String(!!d.showPaths))
      count.replaceChildren(icon(d.showPaths?'up':'down',13),document.createTextNode(d.paths.size+' 个文件'))
      all.hidden=!d.showPaths
      all.textContent='恢复全选'
    }
    function choose(){
      d.scope=box.checked?'all':'staged'
      const available=valid.filter(f=>box.checked||f.staged).map(f=>f.path)
      d.paths=new Set(available.filter(path=>!d.custom||d.paths.has(path)))
      for(const [f,check] of boxes){
        check.disabled=f.blocked||!box.checked&&!f.staged
        check.checked=d.paths.has(f.path)
      }
      labels()
      sync([...d.paths],d.scope)
    }
    box.onchange=()=>{d.custom=false;choose()}
    for(const f of changes){
      const entry=el('div','','gitCheckLine')
      const check=el('input')
      check.type='checkbox'
      check.setAttribute('aria-label',f.path)
      check.onchange=()=>{
        d.custom=true
        if(check.checked)d.paths.add(f.path)
        else d.paths.delete(f.path)
        choose()
      }
      boxes.set(f,check)
      entry.append(check,changeRow(f))
      list.append(entry)
    }
    const actions=el('div','','publishActions')
    actions.append(save,both,push)
    content.append(input,tools,list,line)
    if(valid.length<changes.length)content.append(el('small','已排除 '+(changes.length-valid.length)+' 个敏感或不可提交的文件','publishNote'))
    content.append(error,actions)
    const header=el('div','','publishHeader')
    header.append(branchPicker,remoteLine())
    panel.append(header,content)
    choose()
    shortcut(panel,both)
    input.focus()
  }
  function pr(){
    const {target,branch,base,branches,sha,changes,upstream,ahead,commits}=overview()
    if(!target.remote)return connect()
    if(!target.repo)return report('当前远端不是 GitHub 仓库，请在对应托管平台创建合并请求。')
    if(!sha||branch==='HEAD')return report('请先切换到本地分支并创建首次提交')
    const panel=dialog('创建 Pull Request')
    const top=el('div','','publishHeader')
    const targetPicker=el('span','','prBase')
    const destination=el('select')
    destination.setAttribute('aria-label','目标分支')
    for(const name of new Set([base,...branches]))destination.append(new Option(name,name))
    const current=el('span',base)
    current.translate=false
    current.setAttribute('aria-hidden','true')
    targetPicker.append(current,icon('down',14),destination)
    const from=el('span')
    top.append(from,el('span','→'),targetPicker)
    const source=field('来源分支','来源分支')
    source.value=branch===base?'codex/changes':branch
    const title=field('标题','标题')
    title.classList.add('prTitle')
    title.maxLength=180
    if(branch!==base&&commits.length)title.value=commits[0].subject
    const body=field('描述','描述（留空将自动生成）',true)
    body.maxLength=16000
    const {box,line,stats}=option('提交并推送本地更改',!!changes.length||!upstream||!!ahead||branch===base)
    const paths=changes.filter(f=>!f.blocked).map(f=>f.path)
    const error=errorBox()
    let snapshot
    const submit=mode=>perform('pr',{mode,base:destination.value,name:source.value.trim(),title:title.value.trim(),
      description:body.value,sync:box.checked,paths:box.checked?paths:[],tree:snapshot?.tree})
    const draftPR=row('pullRequest','创建草稿 PR',()=>submit('draft'))
    const create=row('pullRequest','创建 Pull Request',()=>submit('ready'))
    const browser=row('external','在浏览器中打开 PR',()=>submit('browser'),true)
    const actions=el('div','','publishActions')
    actions.append(draftPR,create,browser)
    function update(){
      const name=source.value.trim()
      current.textContent=destination.value
      destination.title=destination.value
      from.textContent=name===branch?'当前分支':'新分支'
      const invalid=!name||name===destination.value||!title.value.trim()||
        (!box.checked&&(name!==branch||!upstream))||box.checked&&paths.length&&!snapshot
      for(const action of actions.children)action.disabled=!!invalid
    }
    const sync=measure(panel,stats,error,result=>{snapshot=result;update()})
    source.oninput=title.oninput=destination.onchange=update
    box.onchange=()=>sync(box.checked?paths:[],'all')
    panel.append(top,source,title,body,line)
    if(paths.length<changes.length)panel.append(el('small','已排除 '+(changes.length-paths.length)+' 个敏感或不可提交的文件','publishNote'))
    panel.append(error,actions)
    box.onchange()
    shortcut(panel,browser)
    if(branch===base)source.select()
    else title.select()
  }
  function prResult(result,mode){
    const launch=()=>openUrl(result.url)
    if(mode==='browser')return launch().catch(report)
    const panel=dialog(result.existing?'此分支已有 PR':mode==='draft'?'已创建草稿 PR':'已创建 Pull Request','pullRequest',result.url)
    panel.append(btn('在浏览器中打开 PR',launch,'gitCommitBtn'))
  }
  function locations(list,panel){
    for(const {branch,dir} of overview().linked){
      const item=row('branch',branch,()=>{panel.close();return openProject(dir)})
      item.title=dir
      if(dir===project()){item.disabled=true;item.append(icon('check',16))}
      list.append(item)
    }
  }
  function environment(){
    const {target,upstream,changes}=overview()
    const panel=dialog('环境','monitor',project())
    const list=el('div','','summaryOptions')
    locations(list,panel)
    list.append(row('tree','选择工作树',openWorktrees))
    if(window.fugueDesktop?.projectShell)list.append(row('terminal','打开终端',()=>{panel.close();terminal()}))
    if(!target.remote)list.append(row('accountConnect','连接远端 / 新建 GitHub 仓库',()=>connect()))
    else{
      const pull=row('latest','拉取',()=>perform('pull'))
      pull.disabled=!upstream||!!changes.length
      if(pull.disabled)pull.title=!upstream?'请先推送并关联上游分支':'请先提交或储藏当前更改'
      list.append(
        row('download','获取 · '+(target.repo||target.remote),()=>perform('fetch')),
        pull,
        row('accountConnect','修改远端地址',()=>connect()),
      )
    }
    panel.append(list,errorBox())
  }
  function move(){
    const ctx=sourceContext()
    const panel=dialog('将对话移交至工作树','accountSwitch','在新工作树中创建并检出分支，保留原对话。')
    const name=el('input','','gitCommitInput')
    name.value='codex/'+(ctx?.id?.slice(0,8)||'changes')
    name.setAttribute('aria-label','分支名称')
    const copy=option('复制本地更改')
    const isolated=overview().worktrees.some(w=>w.id===ctx?.id)
    const label=el('label','分支名称','publishLabel')
    label.append(name)
    panel.append(label)
    if(isolated)panel.append(el('p','将带上当前任务工作区的更改和对话摘要。','publishNote'))
    else if(overview().changes.length)panel.append(copy.line)
    else copy.box.checked=false
    const live=!!ctx?.live
    if(live)panel.append(el('p','此聊天正在运行，移交将中断当前回复','summaryError'))
    const save=btn('移交',()=>perform('worktree',{name:name.value.trim(),id:ctx?.id,interrupt:live,copy:copy.box.checked}),'gitCommitBtn')
    name.oninput=()=>{save.disabled=!name.value.trim()}
    panel.append(errorBox(),save)
    name.focus()
    name.setSelectionRange(6,name.value.length)
  }
  return {commit,connect,pr,prResult,repoResult,pushReason,locations,move,environment}
}
