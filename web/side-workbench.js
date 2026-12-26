import { icon, actionMenu, iconButton, sideEmpty } from '/ui.js'
import { summaryPanel } from '/summary-panel.js'
import { gitDialogs } from '/git-dialogs.js'

const STATUS_LABELS = {
  running: '运行中',
  starting: '准备中',
  review_ready: '待合入',
  needs_approval: '需审批',
  failed: '失败',
  blocked: '受阻',
  interrupted: '已暂停',
}

function cleanTitle(raw = '') {
  return (
    String(raw)
      .replace(/^@[\w-]+(?::\S+)?\s*/, '')
      .replace(/\s+/g, ' ')
      .trim() || '未命名任务'
  )
}

export function createSideGit(options) {
  const {el,btn,api,report,project,openRun,sourceContext,openProject,transfer}=options
  const host = document.querySelector('#sideGitPane')
  let overview = null
  let selectedCommit = null
  let loading = false
  let commitLoading = false
  let committing = false
  let loadedRoot = null
  let sheet,commitRequested=false
  const drafts=new Map()
  function dialog(title,glyph,description){
    sheet?.close()
    const panel=sheet=el('dialog','','summaryDialog')
    panel.setAttribute('aria-label',title)
    const top=el('div','','summaryHead')
    const mark=el('span','','summaryMark')
    if(glyph)mark.append(icon(glyph,19))
    top.append(mark,iconButton('close','关闭',()=>panel.close()))
    if(glyph)panel.append(top,el('h2',title),el('p',description,'summaryCaption'))
    else{
      panel.classList.add('publishDialog')
      panel.append(top.lastChild)
    }
    panel.addEventListener('click',event=>{
      panel.actionButton=event.target.closest('button')
    },true)
    panel.oncancel=e=>{if(committing)e.preventDefault()}
    panel.onkeydown=e=>e.stopPropagation()
    panel.onclose=()=>{
      if(sheet===panel)sheet=null
      panel.remove()
      document.dispatchEvent(new Event('workbench-layer'))
    }
    panel.onclick=e=>{
      if(e.target!==panel||committing)return
      const rect=panel.getBoundingClientRect()
      if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)panel.close()
    }
    document.body.append(panel)
    const anchor=title==='切换分支'?host.querySelector('.gitBranchToggle'):
      title==='选择工作树'?host.querySelector('.gitTopBar .uiMenu'):
      ['添加来源','引用其他任务'].includes(title)?document.querySelector('#summaryPanel:not([hidden]) .briefTitle'):null
    if(anchor){
      panel.classList.add('briefSheet')
      const place=()=>{
        const r=anchor.getBoundingClientRect()
        panel.style.left=Math.max(8,Math.min(innerWidth-panel.offsetWidth-8,r.right-panel.offsetWidth))+'px'
        panel.style.top=Math.max(8,Math.min(innerHeight-panel.offsetHeight-8,r.bottom+6))+'px'
      }
      const resize=new ResizeObserver(()=>{
        place()
        document.dispatchEvent(new Event('workbench-layer'))
      })
      resize.observe(panel)
      panel.addEventListener('close',()=>resize.disconnect(),{once:true})
    }
    panel.showModal()
    return panel
  }
  const summary=summaryPanel({...options,dialog})
  function draft(){
    const key=project()
    if(!drafts.has(key))drafts.set(key,{message:'',paths:new Set(),scope:'all',query:'',limit:20,collapsed:true})
    return drafts.get(key)
  }
  let revision=0
  async function perform(action,extra={}){
    if(committing||!overview||loadedRoot!==project())return
    const root=project(),d=draft(),paths=[...d.paths]
    const {sha,branch,upstream}=overview
    const body={root,sha,branch,upstream,targetKey:overview.target?.key||'',paths,message:d.message,action,...extra}
    const detail={push:'推送到 '+(upstream||overview.target?.remote+'/'+branch),pull:'从 '+upstream+' 快进拉取',switch:'切换到 '+extra.name,create:'创建并切换到 '+extra.name,
      subject:'将所选差异交给主 Agent生成说明（请确认无敏感内容）'}
    if(detail[action]&&!confirm(detail[action]+'？'))return
    const panel=sheet
    const controls=[...panel?.querySelectorAll('button:enabled,input:enabled,textarea:enabled,select:enabled')||[]]
    const trigger=controls.includes(panel?.actionButton)?panel.actionButton:panel?.querySelector('.gitCommitBtn:enabled')
    const error=panel?.querySelector('[role=alert]')
    if(error)error.textContent=''
    for(const item of controls)item.disabled=true
    committing=true
    panel?.setAttribute('aria-busy','true')
    trigger?.setAttribute('aria-busy','true')
    render()
    try{
      const route={commit:'quick-commit',subject:'subject',patch:'patch',pr:'pr',createRepo:'create-repo',worktree:'worktree',init:'init'}[action]||'command'
      const result=await api('git-'+route,body)
      if(action==='subject'){
        d.message=result.message
        if(panel?.open)panel.querySelector('textarea').value=d.message
      }
      if(action==='commit'||action==='pr'&&body.sync){d.message='';d.paths.clear();d.scope='all';d.custom=false;d.showPaths=false}
      if(project()!==root)return
      if(action!=='subject')panel?.close()
      if(action==='worktree')return await (extra.fresh?openProject(result.root):transfer(result))
      if(action==='patch')selectedCommit={subject:extra.paths[0],shortHash:'工作区',author:'当前文件',date:'相对 HEAD',patch:result.patch,fromCommit:!!panel}
      else if(action!=='subject')await load(true)
      if(action==='create'&&extra.returnToCommit&&overview?.branch===extra.name)queueMicrotask(openCommitForm)
      if(action==='createRepo')dialogs.repoResult(result)
      else if(result.warning)report(result.warning)
      else if(action==='init')report(result.committed?'已初始化 Git 仓库并创建首次提交，隔离工作区已就绪':'已创建本地仓库，尚未提交或推送')
      else if(action==='pr')dialogs.prResult(result,extra.mode)
      else if(action==='commit')report(result.pushed?'已提交并推送':'已提交到 '+branch)
      else if(action==='push')report('已推送到 '+(upstream||overview?.target.remote+'/'+branch))
      else if(action==='pull'||action==='fetch')report(action==='pull'?'拉取完成':'已获取远端更新')
      else if(action==='connect')report(result.updated?'已更新远端 origin 地址':'已连接远端 origin')
    }catch(e){
      if(panel?.open&&error)error.textContent=e.message
      else report(e)
    }finally{
      committing=false
      panel?.removeAttribute('aria-busy')
      trigger?.removeAttribute('aria-busy')
      for(const item of controls)item.disabled=false
      if(panel?.open)panel.update?.()
      render()
    }
  }

  function renderDiffLines(patch) {
    const pre = el('div', '', 'gitDiffBox')
    const lines = String(patch || '').split(/\r?\n/)
    for (const line of lines) {
      let cls = 'gdLine'
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git'))
        cls += ' gdHead'
      else if (line.startsWith('@@')) cls += ' gdHunk'
      else if (line.startsWith('+')) cls += ' gdAdd'
      else if (line.startsWith('-')) cls += ' gdDel'
      pre.append(el('div', line || ' ', cls))
    }
    return pre
  }

  function counts({add,del,partial}){
    const box=el('span','','gitLines')
    box.title=partial?'仅统计可读取的非排除文本文件':'新增与删除行数'
    box.append(el('span','+'+add.toLocaleString()),el('span','−'+del.toLocaleString()))
    if(partial)box.append(el('span','*'))
    return box
  }
  function changeRow(f){
    const row=btn('',()=>perform('patch',{paths:[f.path],scope:sheet?.open&&draft().scope==='staged'&&f.staged?'staged':'all'}),'gitChangedRow','查看差异 · '+f.path)
    row.disabled=committing
    const folder=f.path.endsWith('/'),parts=f.path.split('/').filter(Boolean),kind=f.status[0]
    const label=f.sensitive?'已排除':f.blocked?'待处理':f.staged?f.unstaged?'部分暂存':'已暂存':({U:'新增',A:'新增',M:'修改',D:'删除'})[kind]||kind
    row.append(icon(folder?'project':'document',16),el('span',parts.pop(),'gitFilePath'))
    if(parts.length)row.append(el('small',parts.join('/'),'gitFileDir'))
    row.title+=' · '+label
    if(f.lines&&!sheet?.open&&!f.blocked){
      if(f.staged)row.append(el('small',label,'gitState'))
      row.append(counts(f.lines))
    }else row.append(el('small',f.binary?'二进制':label,'gitState '+(f.blocked?'blocked':'st-'+kind.toLowerCase())))
    return row
  }
  function openBranches(){
    const dirty=overview.changes.length>0
    const returnToCommit=!!sheet?.querySelector('.gitQuickCommit')
    const panel=dialog('切换分支','branch',dirty?'新建分支会带上当前更改。切换到已有分支前，请先提交或储藏更改。':'当前分支 · '+overview.branch)
    const box=el('div','','gitBranchBox')
    const search=el('input','','gitCommitInput')
    search.placeholder='查找或新建分支'
    search.setAttribute('aria-label','分支名称')
    const list=el('div','','summaryOptions')
    const error=el('small','','summaryError')
    error.setAttribute('role','alert')
    const create=btn('创建并切换',()=>perform('create',{name:search.value.trim(),keepChanges:dirty,returnToCommit}),'gitCommitBtn')
    const draw=()=>{
      const value=search.value.trim()
      create.hidden=!value||overview.branches.includes(value)
      create.disabled=!overview.sha||overview.changes.some(f=>f.conflict)||create.hidden
      list.replaceChildren()
      for(const name of overview.branches.filter(n=>n.toLowerCase().includes(value.toLowerCase()))){
        const row=btn('',()=>perform('switch',{name}),'summaryOption')
        row.append(icon('branch',16),el('span',name))
        row.disabled=dirty||name===overview.branch
        if(name===overview.branch)row.append(icon('check',16))
        list.append(row)
      }
    }
    search.oninput=draw
    search.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&!create.hidden)create.click()}
    box.append(search,list,error,create)
    panel.append(box)
    draw()
    search.focus()
  }
  function openWorktrees(){
    const panel=dialog('选择工作树','tree','在本地工作树或任务工作区之间切换。')
    const list=el('div','','summaryOptions')
    const create=btn('新建工作树',()=>dialogs.move(true),'summaryOption')
    create.prepend(icon('plus',16))
    create.disabled=!overview.sha
    const move=btn('将对话移交至工作树',()=>dialogs.move(),'summaryOption')
    move.prepend(icon('accountSwitch',16))
    move.disabled=!overview.sha
    dialogs.locations(list,panel)
    list.append(create,move)
    for(const w of overview.worktrees){
      const row=btn('',()=>{panel.close();return openRun(w.id)},'gitWorktreeRow')
      const info=el('div','','gitWtInfo')
      info.append(el('span',cleanTitle(w.title),'sideEntryTitle'),el('small',
        [w.branch,w.files+' 个更改',w.overlap&&w.overlap+' 个文件重叠',w.conflict&&'存在冲突'].filter(Boolean).join(' · '),'gitWtSub'))
      row.append(info,el('small',STATUS_LABELS[w.status]||w.status,'sideEntryTag'+(w.overlap||w.conflict?' warn':'')))
      list.append(row)
    }
    panel.append(list)
  }
  const dialogs=gitDialogs({el,btn,api,report,dialog,project,sourceContext,openProject,
    openBranches,perform,changeRow,draft,overview:()=>overview})
  function openCommitForm(){
    if(!committing&&overview?.isGit)dialogs.commit()
  }
  function render() {
    if (!host) return
    const wrap = el('div', '', 'sideGitWrap')

    if (selectedCommit) {
      const c = selectedCommit
      const top = el('div', '', 'gitSubHead')
      const back = btn(
        c.fromCommit?'返回提交':'返回 Git',
        () => {
          selectedCommit = null
          render()
          if(c.fromCommit)openCommitForm()
        },
        'gitBackBtn',
      )
      back.prepend(icon('back', 14))
      top.append(back, el('code', c.shortHash, 'gitHashPill'))
      wrap.append(top)

      const metaCard = el('div', '', 'gitCommitMetaCard')
      metaCard.append(
        el('strong', c.subject || '(无提交说明)', 'gitCommitSubject'),
        el('small', `${c.author || ''} · ${c.date || ''}`, 'gitCommitSub'),
      )
      if (c.body) metaCard.append(el('p', c.body, 'gitCommitBody'))
      wrap.append(metaCard)

      if (c.files?.length) {
        const fileSec = el('div', '', 'gitFilesList')
        fileSec.append(el('div', `变更文件 · ${c.files.length}`, 'gitMiniTitle'))
        for (const f of c.files) {
          const row = el('div', '', 'gitFileRow')
          const kind = String(f.status || 'M')[0].toUpperCase()
          const stBadge = el('span', kind, 'gitStatusTag st-' + kind.toLowerCase())
          row.append(stBadge, el('span', f.path, 'gitFilePath'))
          fileSec.append(row)
        }
        wrap.append(fileSec)
      }

      if (c.patch) {
        wrap.append(el('div', '代码差异', 'gitMiniTitle'), renderDiffLines(c.patch))
      } else {
        wrap.append(el('p', '该提交无文本代码差异。', 'sideEmptyNote'))
      }
      host.replaceChildren(wrap)
      return
    }

    const d=draft(), changes=overview?.changes||[]
    const top=el('div','','gitTopBar summaryHead')
    if(overview?.isGit){
      top.append(el('span','更改'))
      if(changes.length)top.append(el('span',String(changes.length),'summaryCount'))
    }
    const refresh=iconButton('refresh','刷新分支与提交',()=>load(true))
    refresh.classList.add('refreshControl')
    refresh.classList.toggle('spinning',loading)
    refresh.disabled=loading||committing
    top.append(refresh)
    const main=el('section','','summaryChanges')
    main.append(top)
    wrap.append(main)
    if(!overview?.isGit){
      const initialLoad=loading&&!overview
      top.prepend(el('span',initialLoad?'正在读取 Git 状态…':'版本控制','summaryGitStatus'))
      top.classList.add('initGit')
      if(!initialLoad){
        const card = overview?.canInit
          ? sideEmpty('branch', overview.brokenGit ? 'Git 仓库异常' : '尚未初始化 Git', overview.brokenGit ? '当前目录的 .git 标记无效' : '')
          : sideEmpty('branch','暂时无法初始化 Git',overview?.reason || '请刷新后重试')
        card.classList.add('gitInitCard')
        if(overview?.canInit){
          const init=btn(overview.brokenGit?'重新初始化':'初始化仓库',()=>{
            const panel=dialog('初始化本地 Git 仓库','branch','将在当前文件夹创建 main 分支并自动忽略 .agent-runs 与常见敏感文件，不会上传到远端。')
            const location=el('p',project(),'initLocation')
            location.translate=false
            const commitRow=el('label','','gitInitCommitRow')
            const commitTick=el('input')
            commitTick.type='checkbox'
            commitTick.checked=true
            commitRow.append(commitTick,el('span','同时创建首次提交（立即启用独立隔离工作区）'))
            const error=el('small','','summaryError')
            error.setAttribute('role','alert')
            panel.append(location,commitRow,error,btn('确认初始化',()=>perform('init',{initialCommit:commitTick.checked}),'gitCommitBtn'))
          },'summaryCommit gitInitPrimaryBtn')
          init.setAttribute('aria-label',overview.brokenGit?'重新初始化 Git 仓库':'初始化 Git 仓库')
          init.disabled=committing||loading
          card.append(init)
        }
        main.append(card)
      }
      host.replaceChildren(wrap)
      return
    }
    const {branch,upstream,ahead,behind}=overview
    const worktrees=overview.worktrees||[]
    const cannotCommit=changes.some(f=>f.conflict)?'请先处理冲突':!changes.some(f=>!f.blocked)?changes.length?'敏感文件已排除':'没有待提交的更改':''
    const pushReason=dialogs.pushReason()
    const target=overview.target||{}
    const actions=target.remote?[
      ['download','获取更新',()=>perform('fetch')],
      ['latest','拉取',()=>perform('pull'),!upstream?'请先关联上游分支':changes.length?'请先提交或储藏更改':''],
      ['pullRequest','创建 Pull Request',dialogs.pr],
      ['accountConnect','管理远端…',()=>dialogs.connect()],
      ...(target.repo?[['external','在 GitHub 中打开',()=>dialogs.openUrl('https://github.com/'+target.repo)]]:[])
    ]:[
      ['accountConnect','连接远端…',()=>dialogs.connect('url')],
      ['publish','新建 GitHub 仓库…',()=>dialogs.connect('create')]
    ]
    const conflicts=worktrees.filter(w=>w.overlap||w.conflict).length
    actions.unshift(['branch','切换分支',openBranches])
    if(overview.sha||worktrees.length)actions.splice(1,0,['tree','选择工作树'+(conflicts?' · '+conflicts+' 项重叠或冲突':''),openWorktrees])
    if(window.fugueDesktop?.openProjectFolder)actions.push(['project','打开仓库目录',()=>window.fugueDesktop.openProjectFolder(project())])
    actions.push(['copy','复制仓库路径',async()=>{await navigator.clipboard.writeText(project());report('已复制仓库路径')}])
    const menu=actionMenu('Git 操作',actions,report)
    menu.firstChild.disabled=committing||loading
    top.append(menu)
    if(changes.length){
      const commit=btn('提交',openCommitForm,'summaryCommit',cannotCommit||'提交更改')
      commit.disabled=!!cannotCommit||committing||loading
      const group=el('div','','gitPrimary')
      group.append(commit)
      if(target.remote){
        const choices=actionMenu('其他提交操作',[
          ['publish','提交并推送',()=>dialogs.commit(true),cannotCommit||dialogs.pushReason(true)],
          ['send','推送',()=>perform('push'),pushReason]
        ],report,'down')
        choices.firstChild.disabled=committing||loading
        group.append(choices)
      }
      top.insertBefore(group,refresh)
    }else if(!pushReason){
      const push=btn('推送',()=>perform('push'),'summaryCommit')
      push.disabled=committing||loading
      top.insertBefore(push,refresh)
    }
    const projectName=project().split(/[\\/]/).filter(Boolean).pop()
    const branchBtn=btn('',openBranches,'gitBranchToggle','切换分支 · '+branch+(upstream?' → '+upstream:' · 未关联上游'))
    branchBtn.disabled=committing||loading
    branchBtn.append(icon('branch',16),el('span',projectName+' · '+branch,'gitBranchText'))
    if(!overview.sha)branchBtn.append(el('small','尚未提交'))
    else if(upstream&&(ahead||behind)){
      const tracking=el('small',[ahead?'↑ '+ahead:'',behind?'↓ '+behind:''].filter(Boolean).join('  '))
      tracking.title='领先 '+ahead+' · 落后 '+behind
      branchBtn.append(tracking)
    }
    if(overview.lines)branchBtn.append(counts(overview.lines))
    if(conflicts)menu.firstChild.classList.add('hasConflict')
    if(conflicts)branchBtn.title+=' · '+conflicts+' 个工作树有重叠或冲突'
    main.append(branchBtn)
    if(!changes.length)main.append(sideEmpty('branch','没有待提交的更改'))
    else{
      const list=el('div','','summaryChangesList')
      for(const f of changes.slice(0,d.expanded?changes.length:4))list.append(changeRow(f))
      main.append(list)
      if(changes.length>4){
        const more=btn(d.expanded?'收起':'查看全部 '+changes.length+' 个文件',()=>{d.expanded=!d.expanded;render()},'summaryMore')
        more.setAttribute('aria-expanded',String(!!d.expanded))
        more.prepend(icon(d.expanded?'up':'down',14))
        main.append(more)
      }
    }
    if(!loading){
      const valid=new Set(changes.filter(f=>!f.blocked).map(f=>f.path))
      for(const p of d.paths)if(!valid.has(p))d.paths.delete(p)
    }
    const commitSec = el('section', '', 'sideHomeSec gitHistory')
    const commitHead = el('div', '', 'sideHomeSecHead')
    const fold=btn('',()=>{
      d.collapsed=!d.collapsed
      syncHistory()
    },'gitHistoryToggle')
    fold.append(icon('right',14),el('span','提交记录'))
    const find=iconButton('searchLog','搜索提交说明，回车查询',()=>{
      d.collapsed=false
      d.searching=!d.searching||!!d.query
      syncHistory()
      if(!search.hidden)search.select()
    })
    commitHead.append(fold,find)
    const search=el('input','','gitCommitInput')
    function syncHistory(){
      fold.setAttribute('aria-expanded',String(!d.collapsed))
      search.hidden=d.collapsed||!(d.searching||d.query)
      find.setAttribute('aria-expanded',String(!search.hidden))
    }
    syncHistory()
    search.type='search'
    search.placeholder='搜索提交说明，回车查询'
    search.value=d.searchDraft??d.query
    search.oninput=()=>{d.searchDraft=search.value}
    search.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){d.query=search.value.trim();d.limit=20;load(true)}}
    search.onsearch=()=>{if(!search.value&&d.query){d.query='';d.limit=20;load(true)}}
    commitSec.append(commitHead,search)
    if (!overview.commits?.length) {
      commitSec.append(sideEmpty('history',d.query?'没有匹配记录':'暂无提交记录'))
    } else {
      const list = el('div', '', 'sideItemList')
      for (const c of overview.commits) {
        const row = btn('', () => openCommit(c.hash), 'gitCommitRow')
        row.disabled = commitLoading
        const main = el('div', '', 'gitCommitRowMain')
        main.append(
          el('span', c.subject || '(无提交说明)', 'gitCommitTitle'),
          el('small', `${c.author || ''} · ${c.date || ''}`, 'gitCommitMeta'),
        )
        row.append(el('code', c.shortHash, 'gitHashPill'), main, icon('right', 13))
        list.append(row)
      }
      commitSec.append(list)
      if(overview.more&&d.limit<5000)commitSec.append(btn('加载更多',()=>{d.limit+=20;load(true)}))
    }
    wrap.append(commitSec)

    host.replaceChildren(wrap)
  }

  async function openCommit(hash) {
    const r = project()
    if (!r || commitLoading) return
    commitLoading = true
    render()
    try {
      const detail = await api('git-commit', { root: r, hash })
      if (project() === r) selectedCommit = detail
    } catch (e) {
      report(e)
    } finally {
      commitLoading = false
      render()
    }
  }

  async function load(force = false) {
    const r = project()
    if (!r) return
    if (!force && loadedRoot === r && overview) {
      render()
      return
    }
    const ticket=++revision
    loading = true
    if (loadedRoot !== r) {
      overview = null
      selectedCommit = null
    }
    render()
    try {
      const {query,limit}=draft()
      const res = await api('git-overview', { root: r,query,limit })
      if (project() === r&&ticket===revision) {
        overview = res
        loadedRoot = r
      }
    } catch (e) {
      report(e)
    } finally {
      if(ticket!==revision)return
      loading = false
      render()
    }
  }

  return {
    summary,
    syncSources:summary.sync,
    prepare(message,paths){
      Object.assign(draft(),{message:message||draft().message,paths:new Set(paths),custom:!!paths?.length,scope:'all'})
      commitRequested=true
      selectedCommit=null
    },
    async open() {
      const requested=commitRequested,r=project()
      commitRequested=false
      await load(true)
      if(requested&&r===project()&&!host.hidden)openCommitForm()
    },
    refresh() {
      if (host && !host.closest('aside').hidden && !host.hidden && !sheet?.open && !selectedCommit && !committing && !loading && !host.contains(document.activeElement) && !host.querySelector(':popover-open')) load(true).catch(() => {})
    },
    reset() {
      revision++
      loading=false
      sheet?.close()
      summary.reset()
      commitRequested=false
      overview = null
      selectedCommit = null
      loadedRoot = null
      if (host) host.replaceChildren()
    },
  }
}
