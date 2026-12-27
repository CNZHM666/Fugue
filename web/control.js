import {retargetAssignment} from './agents.js'
import {actionMenu,openPermissions,permissionItem,sideEmpty} from './ui.js'
import {liveChat,sentMessage,chatReply,chatFeed,placeTimeline} from './flow.js'
import {renderQuestionCard,renderAnsweredBubble,renderLocalConfirmCard,renderTimelineDivider,renderPrCard} from '/cards.js'
const policies={ask:'请求批准',auto:'智能审批',readonly:'只读'}
const labels={needs_approval:'待审批',failed:'未完成',blocked:'需处理',interrupted:'已中断',review_ready:'待验收',running:'进行中',planning:'规划中',starting:'启动中',completed:'已完成',merged:'已合入'}
const rank=t=>t.approval?0:['blocked','failed','interrupted','needs_approval'].includes(t.status)?1:t.status==='review_ready'?2:['completed','merged'].includes(t.status)?4:3


export function controlHub({$,el,btn,icon,api,sync,report,current,enter,active,onTheme,pickModel,renderComposerModel,prose,transfer,refreshInput,historyChanged,onCreateProject,onModelChange}){
  const name=dir=>current().projects.find(p=>p.root===dir)?.name||dir.split(/[\\/]/).at(-1)
  const hub=$('#controlHub'), response=$('#controlResponse'), area=el('div','','controlActivity'), policy=$('#controlPolicy')
  const urgentBar=el('div','','hubUrgentBar')
  urgentBar.hidden=true
  hub.prepend(urgentBar)
  let urgentTimer,urgentPrev=''
  let hubPrData={prs:[],hiddenDraftCount:0,fetchedAt:0},prLoading=false,prIncludeDrafts=false,prExpanded=false,prDispatching=''
  let timer,filter='',section='tasks',limit=6,prev='',ticket,busy=false,generation=0
  const modelButton=$('#controlModel')
  const localFast={enabled:false,changed:renderModel}
  let assignment='',questions=[],chatId,stream,request=0
  function defaultModel(){
    const st=current()
    const p=st?.scheduling?.planner
    if(p&&st?.reviewAgents?.includes(p.slice(1).split(':')[0]))return p
    const first=st?.reviewAgents?.[0]
    return first?'@'+first:''
  }
  function resetChat(){request++;clear();historyChanged()}
  function renderModel(){
    const id=assignment.slice(1).split(':')[0]
    renderComposerModel(modelButton,assignment,'选择总览问答模型',localFast.enabled)
    onModelChange?.(id)
  }
  function selectModel(){
    pickModel({anchor:modelButton,currentToken:assignment,chat:true,localFast,allowedAgents:current().reviewAgents,
      onSelect:token=>{assignment=token;renderModel()}})
  }
  modelButton.onclick=selectModel
  const action=(title,fn,cls='')=>{
    const item=btn(title,async()=>{
      item.disabled=true
      try{await fn()}finally{item.disabled=false}
    },cls)
    item.type='button'
    return item
  }
  function clear(){
    $('#hubChatHeading')?.remove()
    $('#consoleStage').classList.remove('hubChat')
    if(ticket)api('control',{op:'cancel',ticket}).catch(()=>{})
    ticket=null
    response.replaceChildren()
  }
  function renderChat(pending,priorHeight=0,key){
    clear()
    $('#consoleStage').classList.add('hubChat')
    const back=action('',()=>{resetChat();refreshInput()},'discussionIcon')
    back.title='返回总览'
    back.setAttribute('aria-label',back.title)
    back.disabled=!!pending
    back.append(icon('back',18))
    const head=el('div','','discussionHead'),body=chatFeed(el,'hubQuestions','总览对话')
    head.id='hubChatHeading'
    const more=actionMenu('更多',[
      ['compact','压缩总览上下文',async()=>{
        if(busy)return
        await load({},0,'compact')
        report('已将总览对话压缩为结构化摘要。')
      }],
      ['refresh','开始新话题（重置上下文）',async()=>{
        if(busy||!confirm('接下来的总览对话将从新上下文开始。历史消息、任务和已保存的记忆都会保留。'))return
        await load({},0,'reset')
        report('上下文已重置，历史和记忆已保留。')
      }]
    ],report)
    head.append(back,el('strong','总览'),more)
    if(stream?.older)body.append(action('加载更早的消息',()=>load({limit:questions.length+50},body.scrollHeight-body.scrollTop),'loadPreviousTurns'))
    $('.workHeader>.spacer').before(head)
    const resetPositions=new Set((stream?.resetMarks||[]).map(m=>m.at))
    for(const [index,item] of questions.entries()){
      if(resetPositions.has(index+(stream?.older||0))){
        body.append(renderTimelineDivider({kind:'reset',label:'从此处开始新话题 · 历史记录已保留',el,icon}))
      }
      if(item.kind==='compaction'){
        body.append(renderTimelineDivider({kind:'compaction',label:item.answer||'已压缩总览上下文',el,icon}))
        continue
      }
      if(item.questionAnswer){
        body.append(renderAnsweredBubble({questionAnswer:item.questionAnswer,el,icon}))
      }else{
        body.append(sentMessage(el,report,item.question,item.sentAt||item.time,questions[index-1]?.time))
      }
      const reply=chatReply(el,report,item,prose,excerpt=>{
        if(busy)return
        transfer({...item,answer:excerpt||item.answer,summary:excerpt?'':item.summary})
      })
      const isLast=index===questions.length-1&&!pending
      if(isLast&&item.questions?.length){
        const qCard=renderQuestionCard({
          questions:item.questions,
          busy,
          el,
          icon,
          onSubmit:ans=>{
            ask({op:'ask',continuous:true,text:ans.text,questionAnswer:ans.questionAnswer,assignment,chatId}).catch(report)
          },
          onSkip:()=>qCard.remove(),
        })
        reply.querySelector('.answerActions').before(qCard)
      }
      if(isLast&&item.ticket&&ticket===item.ticket.id){
        const lCard=renderLocalConfirmCard({
          title:item.ticket.title,
          detail:item.ticket.detail,
          busy,
          el,
          icon,
          onConfirm:()=>ask({op:'apply',continuous:true,ticket:item.ticket.id,assignment}).catch(report),
          onCancel:async()=>{
            await api('control',{op:'cancel',ticket:item.ticket.id}).catch(()=>{})
            ticket=null
            renderChat()
          },
        })
        reply.querySelector('.answerActions').before(lCard)
      }
      if(onCreateProject&&isLast&&!item.memory&&!item.ticket){
        const createBtn=action('',()=>onCreateProject(item),'conversationTask')
        createBtn.append(icon('plus',15),el('span','基于讨论创建新项目'))
        reply.querySelector('.answerActions').before(createBtn)
      }
      for(const target of item.targets||[]){
        if(!current().projects.some(p=>p.root===target.root)||current().hubAccess==='readonly')continue
        const link=action('',()=>transfer(item,target),'conversationTask')
        link.append(icon('project',16),el('span',target.name))
        reply.querySelector('.answerActions').before(link)
      }
      body.append(reply)
    }
    if(pending){
      body.append(sentMessage(el,report,pending,Date.now(),questions.at(-1)?.time))
      body.append(liveChat(el,api,'control',{key},prose))
    }
    response.append(body)
    placeTimeline(body,pending?{}:stream||{},priorHeight)
  }
  function panel(...children){
    clear()
    const close=action('',()=>{clear();if(questions.length)renderChat();refreshInput()},'hubClose')
    close.title='关闭'
    close.setAttribute('aria-label','关闭')
    close.append(icon('close',14))
    response.append(close,...children)
  }
  function commands(...buttons){
    const row=el('div','','hubCommands')
    row.append(...buttons)
    return row
  }
  let pendingReply
  async function ask(data){
    if(busy)throw Error('请等待上一条指令完成。')
    request++
    busy=true
    const seq=generation
    try{
      if(data.assignment&&!data.ticket){data.key=crypto.randomUUID();pendingReply={key:data.key,seq};renderChat(data.text,0,data.key);refreshInput()}
      const result=await api('control',data)
      if(result.cancelled){
        if(active()&&seq===generation)questions.length?renderChat():clear()
        return false
      }
      if(result.question&&active()&&seq===generation){
        clear()
        selectModel()
        return false
      }
      if(result.thread&&active()&&seq===generation){
        stream=result.thread
        questions=stream.turns
        chatId=stream.id
      }
      if(result.tasks&&active()&&seq===generation){
        if(questions.length)renderChat()
        else clear()
        if(!area.isConnected)$('#hubTasksToggle').click()
        else showTasks()
        refreshInput()
        return
      }
      if(result.theme)onTheme(result.theme)
      if(result.install){
        if(!window.fugueDesktop?.installCLI)throw Error('请使用桌面版安装。')
        if(active()&&generation===seq)panel(el('span','正在安装 '+result.install+'…'))
        await window.fugueDesktop.installCLI(result.install)
        result.message='安装已完成 · '+result.install
        result.choices=['检查开发环境']
      }
      if(['apply','undo'].includes(data.op)||result.undo||result.memory)await sync()
      if(!active()||seq!==generation)return
      if(result.thread){
        ticket=null
        resume(result.thread)
        ticket=result.ticket
      }else if(result.message){
        questions.push({question:data.text,answer:result.message,time:Date.now(),planner:data.assignment})
        renderChat()
      }
    }catch(e){
      if(data.assignment&&seq===generation)questions.length?renderChat():clear()
      if(data.op==='apply'&&seq===generation)panel(el('p',e.message))
      else throw e
    }finally{busy=false;pendingReply=null;refreshInput()}
  }
  const permissions=$('#hubPolicyMenu')
  policy.onclick=()=>{
    if(permissions.matches(':popover-open'))return permissions.hidePopover()
    const inherited=current().defaultAccess==='auto'?'auto':'ask'
    const descriptions={ask:'修改本机设置前询问',auto:'自动应用外观和编排设置，安装仍需确认',readonly:'仅查看任务、检查环境和问答'}
    permissions.replaceChildren(el('div','此计算机','permGroupLabel'))
    for(const [key,title] of Object.entries(policies)){
      const choice=permissionItem(key,title+(key===inherited?' · 默认':''),descriptions[key],key===current().hubAccess,async()=>{
        permissions.hidePopover()
        if(!active()||policy.disabled)return
        policy.disabled=true
        try{
          await api('control',{op:'policy',key:'hubAccess',value:key===inherited?'inherit':key})
          if(!chatId)clear()
          await sync()
        }catch(e){report(e)}finally{policy.disabled=false}
      })
      permissions.append(choice)
    }
    openPermissions(policy,permissions)
  }
  const heading=el('div','','hubHeading'), feed=el('div','','hubFeed')
  const tasks=action('全部任务',()=>{section='tasks';limit=6;prev='';refresh()})
  tasks.classList.add('hubTaskTitle')
  const logs=action('',()=>section==='history'?tasks.click():history(),'hubLogToggle')
  logs.append(icon('clock',16))
  logs.setAttribute('aria-label','操作记录')
  logs.title='操作记录'
  const chooser=el('button','','hubFilter'),menu=el('div','','hubFilterMenu')
  chooser.type='button'
  chooser.setAttribute('aria-haspopup','listbox')
  chooser.setAttribute('aria-expanded','false')
  chooser.setAttribute('aria-controls','hubProjects')
  menu.id='hubProjects'
  menu.popover='auto'
  menu.role='listbox'
  menu.setAttribute('aria-label','筛选项目')
  chooser.popoverTargetElement=menu
  heading.append(tasks,chooser,menu,logs)
  function renderFilter(){
    const title=filter?name(filter):'全部项目'
    chooser.replaceChildren(icon('filter',16),el('span',title))
    chooser.setAttribute('aria-label','筛选项目 · '+title)
    chooser.title=filter||title
    chooser.classList.toggle('filtered',!!filter)
  }
  function position(){
    const r=chooser.getBoundingClientRect()
    const up=innerHeight-r.bottom<Math.min(320,menu.scrollHeight+12)&&r.top>innerHeight-r.bottom
    menu.style.maxHeight=Math.min(320,Math.max(60,(up?r.top:innerHeight-r.bottom)-16))+'px'
    menu.style.left=Math.max(8,r.right-menu.offsetWidth)+'px'
    menu.style.top=(up?r.top-menu.offsetHeight-6:r.bottom+6)+'px'
  }
  function populate(){
    menu.replaceChildren()
    const roots=current().projects.map(p=>p.root)
    const names=roots.map(name)
    for(const dir of ['',...roots]){
      const selected=filter===dir
      const option=el('button')
      option.type='button'
      option.role='option'
      option.tabIndex=selected?0:-1
      option.setAttribute('aria-selected',String(selected))
      const label=el('span',dir?name(dir):'全部项目')
      if(dir&&names.indexOf(name(dir))!==names.lastIndexOf(name(dir)))label.append(el('small',dir))
      option.title=dir||'全部项目'
      option.append(icon(dir?'project':'hub',15),label)
      if(selected)option.append(icon('check',15))
      option.onclick=()=>{
        menu.hidePopover()
        chooser.focus({preventScroll:true})
        if(dir===filter)return
        filter=dir
        limit=6
        prev=''
        renderFilter()
        refresh()
      }
      menu.append(option)
    }
  }
  menu.onbeforetoggle=e=>{
    const open=e.newState==='open'
    chooser.setAttribute('aria-expanded',String(open))
    if(open)populate()
  }
  menu.ontoggle=()=>{
    if(!menu.matches(':popover-open')){
      window.removeEventListener('resize',position)
      document.removeEventListener('scroll',onScroll,true)
      return
    }
    position()
    const selected=menu.querySelector('[aria-selected=true]')
    selected.focus({preventScroll:true})
    selected.scrollIntoView({block:'nearest'})
    window.addEventListener('resize',position)
    document.addEventListener('scroll',onScroll,true)
  }
  function onScroll(e){if(!menu.contains(e.target)&&menu.matches(':popover-open'))menu.hidePopover()}
  chooser.onkeydown=e=>{
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault()
      menu.showPopover()
    }
  }
  menu.onkeydown=e=>{
    const opts=[...menu.children],n=opts.indexOf(document.activeElement)
    if(e.key==='Tab'){menu.hidePopover();return}
    const index={ArrowDown:(n+1)%opts.length,ArrowUp:(n-1+opts.length)%opts.length,Home:0,End:opts.length-1}[e.key]
    if(!Number.isInteger(index))return
    e.preventDefault()
    opts[index].focus()
  }
  area.append(feed)
  function showTasks(){
    filter=''
    section='tasks'
    limit=6
    prev=''
    renderFilter()
    refresh()
  }
  function mountTasks(panel,exit){
    exit.before(heading)
    panel.append(area)
    showTasks()
  }
  function unmountTasks(){
    if(!area.isConnected)return
    clearTimeout(timer)
    if(menu.matches(':popover-open'))menu.hidePopover()
    heading.remove()
    area.remove()
    feed.replaceChildren()
    prev=''
  }
  function tabs(){
    tasks.textContent=section==='tasks'?'全部任务':'操作记录'
    if(section==='history')tasks.prepend(icon('back',15))
    logs.hidden=section==='history'
    tasks.setAttribute('aria-pressed',String(section==='tasks'))
    logs.setAttribute('aria-pressed',String(section==='history'))
    chooser.hidden=section!=='tasks'||current().projects.length<2
    if(chooser.hidden&&menu.matches(':popover-open'))menu.hidePopover()
  }
  async function history(){
    section='history'
    tabs()
    clearTimeout(timer)
    const {rows}=await api('control',{op:'history'})
    if(section!=='history'||!active()||!area.isConnected)return
    feed.replaceChildren()
    for(const row of rows){
      const item=el('div','','hubRow')
      item.append(el('span',row.title),el('small',new Date(row.at).toLocaleString()))
      if(row.change)item.append(action('撤销',()=>ask({op:'undo',id:row.id})))
      feed.append(item)
    }
    if(!rows.length)feed.append(el('small','还没有操作记录'))
  }
  async function perform(row,action,extra={}){
    await api('action',{fromControl:true,root:row.root,id:row.id,action,input:row.approval?.nonce,...extra})
    urgentPrev=''
    await Promise.all([refresh(),sync().catch(()=>{})])
    refreshUrgent()
  }
  function task(row){
    const box=el('div','','hubRow')
    const button=action('',()=>enter(row.root,row.id),'hubTask')
    if(row.pr?.number)button.append(el('span',`PR #${row.pr.number}`,'hubPrBadge'))
    button.append(el('span',row.title),el('small',name(row.root)))
    box.classList.add('hubTaskRow')
    box.dataset.rank=rank(row)
    const dot=el('i','','hubState')
    dot.setAttribute('aria-hidden','true')
    box.append(dot)
    button.title=row.root+'\n'+row.title
    const statusText=row.status==='merged'&&row.pr?.remoteSummary?row.pr.remoteSummary:labels[row.status]||row.status
    const status=el('small',statusText)
    status.dataset.priority=rank(row)
    box.append(button,status)
    if(current().hubAccess==='readonly')return box
    if(row.approval?.nonce){
      const a=row.approval,body=el('div','','hubApproval')
      body.append(el('p',[row.agent,a.cwd,a.reason,a.host?[a.protocol,a.host].filter(Boolean).join(' · '):'',a.command].filter(Boolean).join('\n')))
      const options=[action('拒绝',()=>perform(row,'declineOnce'))]
      const more=[]
      if(a.rule)more.push(['project',a.host?'项目允许域名':'项目记住命令',()=>perform(row,'approveProject')])
      if(a.session)more.push(['clock','本次会话允许',()=>perform(row,'approveSession')])
      if(more.length)options.unshift(actionMenu('更多批准方式',more,report))
      options.push(action('允许一次',()=>perform(row,'approveOnce'),'hubPrimary'))
      body.append(commands(...options))
      box.append(body)
    }else if(row.status==='running'){
      const stop=action('',()=>perform(row,'stop'),'hubStop')
      stop.title='停止任务'
      stop.setAttribute('aria-label','停止任务')
      stop.append(icon('stop',15))
      box.append(stop)
    }
    return box
  }
  let reading=false
  async function refresh(){
    if(!area.isConnected||!active()||section!=='tasks'||reading)return
    reading=true
    tabs()
    const seq=generation
    try{
      const {rows}=await api('sidebar-tasks',{all:true,hub:true})
      if(!area.isConnected||!active()||section!=='tasks'||seq!==generation)return
      const list=rows.filter(t=>!filter||filter===t.root).sort((a,b)=>rank(a)-rank(b)||b.updated-a.updated)
      const key=JSON.stringify([list,limit,current().hubAccess])
      if(prev===key)return
      prev=key
      feed.replaceChildren(...list.slice(0,limit).map(task))
      if(list.length>limit)feed.append(action('查看另外 '+(list.length-limit)+' 项',()=>{limit+=20;refresh()}))
      if(!list.length)feed.append(sideEmpty('taskBox','暂无任务'))
    }catch(e){if(active())report(e)}
    finally{
      reading=false
      clearTimeout(timer)
      if(area.isConnected&&active()&&section==='tasks')timer=setTimeout(refresh,seq===generation?4000:20)
    }
  }
  function openExternalUrl(href){
    if(window.fugueDesktop?.openLink)return window.fugueDesktop.openLink(href).catch(report)
    window.open(href,'_blank','noopener,noreferrer')
  }
  async function loadHubPRs(force=false){
    if(prLoading||!active())return
    const now=Date.now()
    if(!force&&hubPrData.fetchedAt&&now-hubPrData.fetchedAt<60000)return
    const seq=generation
    prLoading=true
    try{
      const res=await api('pr-hub',{force,includeDrafts:prIncludeDrafts})
      if(!active()||seq!==generation)return
      hubPrData={prs:Array.isArray(res?.prs)?res.prs:[],hiddenDraftCount:Number(res?.hiddenDraftCount||0),fetchedAt:Date.now()}
      urgentPrev=''
    }catch{}
    finally{prLoading=false}
  }
  async function dispatchPrFromHub(pr,mode){
    const key=`${pr.repo}#${pr.number}`
    if(prDispatching)return
    prDispatching=key
    urgentPrev=''
    refreshUrgent()
    try{
      const res=await api('pr-dispatch',{root:pr.root,number:pr.number,mode,fromControl:true})
      hubPrData.prs=hubPrData.prs.filter(p=>!(p.repo===pr.repo&&p.number===pr.number))
      urgentPrev=''
      await sync().catch(()=>{})
      if(res?.id&&res?.root)await enter(res.root,res.id)
    }catch(e){
      report(e)
    }finally{
      prDispatching=''
      if(active()){urgentPrev='';refreshUrgent()}
    }
  }
  async function snoozePrFromHub(pr){
    try{
      await api('pr-snooze',{root:pr.root,repo:pr.repo,number:pr.number,fingerprint:pr.fingerprint})
      hubPrData.prs=hubPrData.prs.filter(p=>!(p.repo===pr.repo&&p.number===pr.number))
      urgentPrev=''
      report(`已忽略 PR #${pr.number}（有新动态时将自动重新提醒）`)
      refreshUrgent()
    }catch(e){report(e)}
  }
  async function refreshUrgent(){
    clearTimeout(urgentTimer)
    if(!active()){urgentBar.hidden=true;return}
    const seq=generation
    try{
      if(!hubPrData.fetchedAt||Date.now()-hubPrData.fetchedAt>=60000){
        loadHubPRs(false).then(()=>{if(active()&&seq===generation)refreshUrgent()}).catch(()=>{})
      }
      const {rows}=await api('sidebar-tasks',{all:true,hub:true})
      if(!active()||seq!==generation)return
      const allRows=rows||[]
      const activePrKeys=new Set(
        allRows
          .filter(r=>r.pr?.repo&&r.pr?.number&&!['merged','completed','discarded'].includes(r.status))
          .map(r=>`${String(r.pr.repo).toLowerCase()}#${r.pr.number}`),
      )
      const urgent=allRows
        .filter(r=>r.approval?.nonce||r.quotaWait||r.relayOffer?.candidates?.length||['needs_approval','review_ready','blocked','failed'].includes(r.status)||(r.status==='merged'&&r.pr?.remoteState==='failing'))
        .sort((a,b)=>rank(a)-rank(b)||b.updated-a.updated)
      const pendingPRs=(hubPrData.prs||[]).filter(p=>!activePrKeys.has(`${String(p.repo).toLowerCase()}#${p.number}`))
      const totalCount=urgent.length+pendingPRs.length
      const key=JSON.stringify([
        urgent.slice(0,4).map(r=>[r.root,r.id,r.status,r.approval?.nonce,!!r.quotaWait,r.relayOffer?.candidates?.map(c=>[c.token,c.remaining]),r.pr?.remoteState,r.pr?.remoteSummary]),
        pendingPRs.map(p=>[p.repo,p.number,p.fingerprint]),
        hubPrData.hiddenDraftCount,prIncludeDrafts,prExpanded,prDispatching,current().hubAccess,
      ])
      if(key===urgentPrev)return
      urgentPrev=key
      if(!totalCount&&!hubPrData.hiddenDraftCount){urgentBar.hidden=true;urgentBar.replaceChildren();return}
      urgentBar.hidden=false
      const head=el('div','','hubUrgentHead')
      const headLeft=el('span',totalCount?`跨项目待处理（${totalCount}）`:'跨项目 PR 待办')
      const headTools=el('div','','hubUrgentHeadTools')
      if(hubPrData.hiddenDraftCount>0||prIncludeDrafts){
        const draftToggle=action(
          prIncludeDrafts?'隐藏草稿 PR':`含 ${hubPrData.hiddenDraftCount} 个草稿`,
          async()=>{prIncludeDrafts=!prIncludeDrafts;hubPrData.fetchedAt=0;await loadHubPRs(false);urgentPrev='';refreshUrgent()},
        )
        headTools.append(draftToggle)
      }
      const refreshBtn=action('',async()=>{await loadHubPRs(true);urgentPrev='';refreshUrgent()})
      refreshBtn.title='刷新开放 PR 与待办'
      refreshBtn.setAttribute('aria-label','刷新开放 PR 与待办')
      refreshBtn.append(icon('refresh',14))
      headTools.append(refreshBtn)
      head.append(headLeft,headTools)

      const nodes=[head]
      if(urgent.length){
        const list=el('div','','hubUrgentList')
        for(const row of urgent.slice(0,4)){
          const item=el('div','','hubUrgentItem')
          const info=el('div','','hubUrgentInfo')
          info.append(el('small',name(row.root)))
          if(row.pr?.number)info.append(el('span',`PR #${row.pr.number}`,'hubPrBadge'))
          const statusMeta=row.quotaWait
            ?`等待额度 · ${row.relayOffer?.candidates?.length?'可一键接力':'自动检测中'}`
            :row.relayOffer?.candidates?.length
              ?`额度受限 · 可接力 (${row.relayOffer.candidates.length})`
              :row.status==='merged'&&row.pr?.remoteSummary?row.pr.remoteSummary:labels[row.status]||row.status
          info.append(el('strong',row.title),el('small',statusMeta))
          info.onclick=()=>enter(row.root,row.id)
          const acts=el('div','','hubUrgentActions')
          if(row.approval?.nonce&&current().hubAccess!=='readonly'){
            acts.append(
              action('允许一次',async()=>{await perform(row,'approveOnce');urgentPrev='';refreshUrgent()},'fgPillBtn primary'),
              action('拒绝',async()=>{await perform(row,'declineOnce');urgentPrev='';refreshUrgent()},'fgPillBtn'),
            )
          }else if(row.relayOffer?.candidates?.length&&current().hubAccess!=='readonly'){
            const top=row.relayOffer.candidates[0]
            const relayText=(top.crossVendor?'授权接力 · ':'接力 · ')+top.label+(top.remaining!=null?` (${top.remaining}%)`:'')
            acts.append(
              action(relayText,async()=>{await perform(row,'relay',{assignment:top.token});report(`已接力至 ${top.label}`);urgentPrev='';refreshUrgent()},'fgPillBtn primary'),
              ...(row.quotaWait?[action('取消等待',async()=>{await perform(row,'cancelQuota');urgentPrev='';refreshUrgent()},'fgPillBtn')]:[]),
              action('详情',()=>enter(row.root,row.id),'fgPillBtn'),
            )
          }else if(row.quotaWait&&current().hubAccess!=='readonly'){
            acts.append(
              action('取消等待',async()=>{await perform(row,'cancelQuota');urgentPrev='';refreshUrgent()},'fgPillBtn'),
              action('查看',()=>enter(row.root,row.id),'fgPillBtn'),
            )
          }else{
            const ctaLabel=row.status==='review_ready'?(row.pr?'审阅并推回':'查看变更'):row.pr?.remoteState==='failing'?'查看并续修':'去处理'
            acts.append(action(ctaLabel,()=>enter(row.root,row.id),'fgPillBtn'))
          }
          item.append(info,acts)
          list.append(item)
        }
        nodes.push(list)
      }
      if(pendingPRs.length){
        const prList=el('div','','hubPrList')
        const visiblePRs=prExpanded?pendingPRs:pendingPRs.slice(0,2)
        const readOnlyHub=current().hubAccess==='readonly'
        for(const pr of visiblePRs){
          const prBusy=prDispatching===`${pr.repo}#${pr.number}`
          prList.append(renderPrCard({
            pr,
            projectName:pr.projectName||name(pr.root),
            busy:prBusy||!!prDispatching,
            readOnlyHub,
            el,
            icon,
            onDispatch:()=>dispatchPrFromHub(pr,'fix'),
            onReview:()=>dispatchPrFromHub(pr,'review'),
            onSnooze:()=>snoozePrFromHub(pr),
            onOpenUrl:openExternalUrl,
          }))
        }
        if(pendingPRs.length>2){
          prList.append(action(
            prExpanded?'收起其余 PR':`展开其余 ${pendingPRs.length-2} 个开放 PR`,
            ()=>{prExpanded=!prExpanded;urgentPrev='';refreshUrgent()},
            'hubPrMoreBtn',
          ))
        }
        nodes.push(prList)
      }
      urgentBar.replaceChildren(...nodes)
    }catch{}
    finally{
      if(active()&&seq===generation)urgentTimer=setTimeout(refreshUrgent,6000)
    }
  }
  function show(on){
    const change=hub.hidden===on
    modelButton.hidden=policy.hidden=hub.hidden=!on
    if(on&&!assignment)assignment=defaultModel()
    if(assignment&&current()?.modelOptions?.[assignment.slice(1).split(':')[0]]?.reason==='sign_in'){
      assignment=''
      renderModel()
    }else if(on&&change)renderModel()
    if(!on&&menu.matches(':popover-open'))menu.hidePopover()
    if(!on&&permissions.matches(':popover-open'))permissions.hidePopover()
    if(!on){
      if(change){$('#consoleStage').classList.remove('restoringHub');generation++;clearTimeout(timer);clearTimeout(urgentTimer);urgentBar.hidden=true;urgentPrev='';prExpanded=false;clear();feed.replaceChildren();prev='';filter='';section='tasks';limit=6}
      return
    }
    const access=current().hubAccess
    const changed=policy.dataset.mode!==access
    if(changed){
      policy.dataset.mode=access
      policy.replaceChildren(icon(access==='readonly'?'eye':access==='auto'?'shield':'lock',14),el('span',policies[access]),icon('down',12))
      if(access==='readonly'&&!chatId)clear()
    }
    if(filter&&!current().projects.some(p=>p.root===filter)){
      filter=''
      prev=''
    }
    const roots=JSON.stringify(current().projects.map(p=>[p.root,p.name]))
    const changedProjects=roots!==chooser.dataset.list
    if(change||changedProjects){
      if(menu.matches(':popover-open'))menu.hidePopover()
      chooser.dataset.list=roots
      renderFilter()
    }
    if(change){
      generation++
      const view=generation
      const stage=$('#consoleStage')
      stage.classList.add('restoringHub')
      load().catch(report).finally(()=>{if(view===generation)stage.classList.remove('restoringHub')})
      refreshUrgent()
    }
    if(area.isConnected&&(change||changed||changedProjects))refresh()
  }
  async function load(args={},priorHeight=0,op='timeline'){
    if(busy||ticket&&op!=='reset')return
    const seq=++request,view=generation
    const {thread}=await api('control',{op,...args})
    if(seq!==request||generation!==view||!active())return
    if(thread?.turns.length)resume(thread,priorHeight)
  }
  function resume(thread,priorHeight=0){

    chatId=thread.id
    stream=thread
    questions=thread.turns
    assignment||=questions.at(-1)?.planner||defaultModel()
    renderModel()
    renderChat(undefined,priorHeight)
    refreshInput()
    historyChanged()
  }
  return {
    get stopKey(){return pendingReply?.seq===generation&&active()?pendingReply.key:null},
    get thread(){return stream},
    get agent(){return assignment.slice(1).split(':')[0]},
    setAgent(id){
      if(!current().reviewAgents?.includes(id))throw Error('该账号不支持总览对话。')
      assignment=retargetAssignment(assignment,id)
      renderModel()
    },
    compactContext:()=>load({},0,'compact'),
    resetContext:()=>load({},0,'reset'),
    show,load,mountTasks,unmountTasks,
    submit:text=>ask({op:'ask',text,assignment,chatId,ticket,fast:localFast.enabled}),
  }

}
