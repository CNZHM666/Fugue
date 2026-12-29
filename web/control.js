import {accountLabel,retargetAssignment} from './agents.js'
import {actionMenu,anchorPopover,openPermissions,permissionItem,sideEmpty} from './ui.js'
import {liveChat,sentMessage,chatReply,chatFeed,placeTimeline} from './flow.js'
import {renderQuestionCard,renderAnsweredBubble,renderLocalConfirmCard,renderTimelineDivider,renderPrCard} from '/cards.js'
const policies={ask:'请求批准',auto:'智能审批',readonly:'只读'}
const labels={needs_approval:'待审批',failed:'未完成',blocked:'需处理',interrupted:'已中断',review_ready:'待验收',running:'进行中',planning:'规划中',starting:'启动中',completed:'已完成',merged:'已合入'}
const rank=t=>t.approval?0:['blocked','failed','interrupted','needs_approval'].includes(t.status)?1:t.status==='review_ready'?2:['completed','merged'].includes(t.status)?4:3


export function controlHub({$,el,btn,icon,api,modal,sync,report,current,enter,active,onTheme,pickModel,renderComposerModel,prose,transfer,refreshInput,historyChanged,onCreateProject,onModelChange,onShowActivity,onOpenInbox,onInboxChange}){
  const name=dir=>current().projects.find(p=>p.root===dir)?.name||dir.split(/[\\/]/).at(-1)
  const hub=$('#controlHub'), response=$('#controlResponse'), policy=$('#controlPolicy')
  const hubTasksWrap=$('#hubTasksWrap'), hubTasksBtn=$('#hubTasksBtn'), hubTasksMenu=$('#hubTasksMenu')
  const inboxPane=$('#sideInboxPane')
  let urgentTimer,urgentPrev='',inboxCount=0
  let hubPrData={prs:[],hiddenDraftCount:0,fetchedAt:0},prLoading=false,prIncludeDrafts=false,prExpanded=false,prDispatching=''
  let lastUrgentRows=[],lastPendingPRs=[]
  let ticket,busy=false,generation=0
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
  function renderModel(){
    const id=assignment.slice(1).split(':')[0]
    renderComposerModel(modelButton,assignment,'选择总览问答模型',localFast.enabled)
    onModelChange?.(id)
  }
  function selectModel(){
    pickModel({anchor:modelButton,currentToken:assignment,chat:true,localFast,allowedAgents:current().reviewAgents,
      onSelect:token=>{assignment=token;renderModel();refreshInput()}})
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
      }],
      ['clock','操作记录与撤销',()=>showHistory()]
    ],report)
    head.append(more)
    if(stream?.older)body.append(action('加载更早的消息',()=>load({limit:questions.length+50},body.scrollHeight-body.scrollTop),'loadPreviousTurns'))
    $('.workHeader>.spacer').after(head)
    const resetPositions=new Set((stream?.resetMarks||[]).map(m=>m.at))
    const lastCompaction=questions.findLastIndex(item=>item.kind==='compaction')
    for(const [index,item] of questions.entries()){
      if(resetPositions.has(index+(stream?.older||0))){
        body.append(renderTimelineDivider({kind:'reset',label:'从此处开始新话题 · 历史记录已保留',el,icon}))
      }
      if(item.kind==='compaction'){
        const turnsN=item.compactInfo?.compressedTurns
        const label=turnsN?`已压缩前 ${turnsN} 轮对话为摘要`:(item.answer||'').replace(/压缩为(?:交接胶囊|结构化摘要)。?/,'压缩为对话摘要')||'已压缩对话为摘要'
        const detail=item.compactInfo?`压缩 ${item.compactInfo.compressedTurns} 轮 · 摘要 ${item.compactInfo.summaryChars} 字`:undefined
        const preview=item.compactInfo?.summaryPreview||(index===lastCompaction?stream?.summaryPreview:'')
        body.append(renderTimelineDivider({kind:'compaction',label,detail,preview,el,icon}))
        continue
      }
      if(item.questionAnswer){
        body.append(renderAnsweredBubble({questionAnswer:item.questionAnswer,el,icon}))
      }else{
        body.append(sentMessage(el,report,item.question,item.sentAt||item.time,questions[index-1]?.time))
      }
      const handoff=excerpt=>({...item,answer:excerpt||item.answer,summary:excerpt?'':item.note,
        temporary:item.origin===stream?.id?stream.memory?.temporary:undefined})
      const reply=chatReply(el,report,item,prose,excerpt=>{
        if(busy)return
        transfer(handoff(excerpt))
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
        const link=action('',()=>transfer(handoff(),target),'conversationTask')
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
        onShowActivity?.()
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
  async function showHistory(){
    const host=el('div','','hubHistoryList')
    host.append(el('p','正在读取操作记录…','hubHistoryEmpty'))
    modal?.('操作记录',host)
    try{
      const {rows}=await api('control',{op:'history'})
      host.replaceChildren()
      for(const row of rows||[]){
        const item=el('div','','hubHistoryRow')
        const info=el('div','','hubHistoryInfo')
        info.append(el('span',row.title),el('small',new Date(row.at).toLocaleString()))
        item.append(info)
        if(row.change){
          item.append(action('撤销',async()=>{
            await ask({op:'undo',id:row.id})
            report('已撤销：'+row.title)
            document.querySelector('dialog[open]')?.close()
          },'hubHistoryUndo'))
        }
        host.append(item)
      }
      if(!rows?.length)host.append(el('p','还没有操作记录','hubHistoryEmpty'))
    }catch(e){
      host.replaceChildren(el('p',e.message||'读取操作记录失败','hubHistoryEmpty'))
    }
  }
  async function perform(row,action,extra={}){
    await api('action',{fromControl:true,root:row.root,id:row.id,action,input:row.approval?.nonce,...extra})
    urgentPrev=''
    await sync().catch(()=>{})
    refreshUrgent()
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
  function renderInboxPane(){
    if(!inboxPane)return
    const urgent=lastUrgentRows
    const pendingPRs=lastPendingPRs
    const totalCount=urgent.length+pendingPRs.length
    const wrap=el('div','','hubInboxWrap')
    const head=el('div','','hubInboxHead')
    head.append(el('strong',totalCount?`跨项目待处理 (${totalCount})`:'跨项目待办'))
    const headTools=el('div','','hubInboxHeadTools')
    if(hubPrData.hiddenDraftCount>0||prIncludeDrafts){
      const draftToggle=action(
        prIncludeDrafts?'隐藏草稿 PR':`含 ${hubPrData.hiddenDraftCount} 草稿`,
        async()=>{prIncludeDrafts=!prIncludeDrafts;hubPrData.fetchedAt=0;await loadHubPRs(false);urgentPrev='';refreshUrgent()},
        'hubInboxGhost',
      )
      headTools.append(draftToggle)
    }
    const refreshBtn=action('',async()=>{await loadHubPRs(true);urgentPrev='';refreshUrgent()},'hubInboxIcon')
    refreshBtn.title='刷新开放 PR 与待办'
    refreshBtn.setAttribute('aria-label','刷新开放 PR 与待办')
    refreshBtn.append(icon('refresh',14))
    headTools.append(refreshBtn)
    head.append(headTools)
    wrap.append(head)

    if(!totalCount){
      wrap.append(sideEmpty('check','所有项目都很清净，暂无待处理任务或开放 PR'))
      inboxPane.replaceChildren(wrap)
      return
    }
    if(urgent.length){
      const list=el('div','','hubInboxList')
      for(const row of urgent.slice(0,12)){
        const item=el('div','','hubInboxItem')
        const info=el('div','','hubInboxInfo')
        const meta=el('div','','hubInboxMeta')
        meta.append(el('small',name(row.root)))
        if(row.pr?.number)meta.append(el('span',`PR #${row.pr.number}`,'hubPrBadge'))
        const statusMeta=row.quotaWait
          ?`等待额度 · ${row.relayOffer?.candidates?.length?'可一键接力':'自动检测中'}`
          :row.relayOffer?.candidates?.length
            ?`额度受限 · 可接力 (${row.relayOffer.candidates.length})`
            :row.status==='merged'&&row.pr?.remoteSummary?row.pr.remoteSummary:labels[row.status]||row.status
        meta.append(el('small',statusMeta,'hubInboxStatus'))
        info.append(meta,el('strong',row.title))
        info.onclick=()=>enter(row.root,row.id)
        const acts=el('div','','hubInboxActions')
        if(row.approval?.nonce&&current().hubAccess!=='readonly'){
          acts.append(
            action('允许一次',async()=>{await perform(row,'approveOnce');urgentPrev='';refreshUrgent()},'fgPillBtn primary'),
            ...(row.approval.rule?[action('本项目不再提醒',async()=>{await perform(row,'approveProject');urgentPrev='';refreshUrgent()},'fgPillBtn')]:row.approval.session?[action('本会话不再提醒',async()=>{await perform(row,'approveSession');urgentPrev='';refreshUrgent()},'fgPillBtn')]:[]),
            action('拒绝',async()=>{await perform(row,'declineOnce');urgentPrev='';refreshUrgent()},'fgPillBtn'),
          )
        }else if(row.relayOffer?.candidates?.length&&current().hubAccess!=='readonly'){
          const top=row.relayOffer.candidates[0]
          const relayText=(top.crossVendor?'授权接力 · ':'接力 · ')+(accountLabel(top.agent)||top.label)+(top.remaining!=null?` (${top.remaining}%)`:'')
          acts.append(
            action(relayText,async()=>{await perform(row,'relay',{assignment:top.token});report(`已接力至 ${accountLabel(top.agent)}`);urgentPrev='';refreshUrgent()},'fgPillBtn primary'),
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
      wrap.append(list)
    }
    if(pendingPRs.length){
      const prHead=el('div','','hubInboxSubHead')
      prHead.append(el('span',`开放 PR (${pendingPRs.length})`))
      wrap.append(prHead)
      const prList=el('div','','hubPrList')
      const visiblePRs=prExpanded?pendingPRs:pendingPRs.slice(0,5)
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
      if(pendingPRs.length>5){
        prList.append(action(
          prExpanded?'收起其余 PR':`展开其余 ${pendingPRs.length-5} 个开放 PR`,
          ()=>{prExpanded=!prExpanded;urgentPrev='';refreshUrgent()},
          'hubPrMoreBtn',
        ))
      }
      wrap.append(prList)
    }
    inboxPane.replaceChildren(wrap)
  }
  function paintHubHeaderCapsule(){
    if(!hubTasksWrap||!hubTasksBtn||!hubTasksMenu)return
    const urgent=lastUrgentRows
    const pendingPRs=lastPendingPRs
    const totalCount=urgent.length+pendingPRs.length
    if(!active()||(!totalCount&&!hubPrData.hiddenDraftCount)){
      hubTasksWrap.hidden=true
      if(hubTasksMenu.matches(':popover-open'))hubTasksMenu.hidePopover()
      return
    }
    hubTasksWrap.hidden=false
    const parts=[]
    if(urgent.length)parts.push(`${urgent.length} 待处理`)
    if(pendingPRs.length)parts.push(`${pendingPRs.length} PR`)
    if(!parts.length&&hubPrData.hiddenDraftCount)parts.push(`${hubPrData.hiddenDraftCount} 草稿 PR`)
    hubTasksBtn.dataset.state='review'
    hubTasksBtn.replaceChildren(el('i','','workTabDot'),el('span',parts.join(' · ')),icon('down',12))
    hubTasksBtn.firstChild.dataset.state='review'
    hubTasksBtn.title='查看跨项目待处理任务与开放 PR'
    hubTasksBtn.onclick=()=>{
      if(hubTasksMenu.matches(':popover-open'))return hubTasksMenu.hidePopover()
      hubTasksMenu.replaceChildren()
      const head=el('div','','hubMenuHead')
      head.append(el('span',totalCount?`跨项目待处理 (${totalCount})`:'跨项目 PR 待办'))
      const tools=el('div','','hubMenuHeadTools')
      const refresh=action('',async()=>{await loadHubPRs(true);urgentPrev='';await refreshUrgent();if(hubTasksMenu.matches(':popover-open'))hubTasksBtn.onclick()},'hubMenuIcon')
      refresh.title='刷新'
      refresh.append(icon('refresh',13))
      tools.append(refresh)
      if(onOpenInbox){
        const expand=btn('侧栏展开',()=>{hubTasksMenu.hidePopover();onOpenInbox()},'hubMenuExpand')
        expand.type='button'
        tools.append(expand)
      }
      head.append(tools)
      hubTasksMenu.append(head)
      for(const row of urgent.slice(0,6)){
        const statusMeta=row.quotaWait?'等待额度':row.relayOffer?.candidates?.length?'可接力':labels[row.status]||row.status
        const item=btn('',()=>{
          hubTasksMenu.hidePopover()
          enter(row.root,row.id)
        },'liveTaskOption',row.title)
        const dot=el('i','','workTabDot')
        dot.dataset.state=row.status==='failed'||row.status==='blocked'?'warn':'review'
        const copy=el('span','','hubMenuCopy')
        copy.append(el('span',row.title,'liveTaskTitle'),el('small',name(row.root),'hubMenuProject'))
        item.append(dot,copy,el('small',statusMeta,'liveTaskHint'))
        hubTasksMenu.append(item)
      }
      for(const pr of pendingPRs.slice(0,4)){
        const item=btn('',()=>{
          hubTasksMenu.hidePopover()
          onOpenInbox?onOpenInbox():openExternalUrl(pr.url)
        },'liveTaskOption',`#${pr.number} ${pr.title}`)
        const dot=el('i','','workTabDot')
        dot.dataset.state='review'
        const copy=el('span','','hubMenuCopy')
        copy.append(el('span',`#${pr.number} ${pr.title}`,'liveTaskTitle'),el('small',pr.projectName||name(pr.root),'hubMenuProject'))
        item.append(dot,copy,el('small','PR','liveTaskHint'))
        hubTasksMenu.append(item)
      }
      if(!urgent.length&&!pendingPRs.length&&hubPrData.hiddenDraftCount){
        const draftBtn=btn(`显示 ${hubPrData.hiddenDraftCount} 个草稿 PR`,()=>{
          hubTasksMenu.hidePopover()
          prIncludeDrafts=true
          hubPrData.fetchedAt=0
          loadHubPRs(false).then(()=>{urgentPrev='';refreshUrgent();onOpenInbox?.()})
        },'liveTaskOption')
        hubTasksMenu.append(draftBtn)
      }
      hubTasksMenu.showPopover()
      anchorPopover(hubTasksMenu,hubTasksBtn,{alignEnd:true})
    }
    hubTasksMenu.ontoggle=()=>hubTasksBtn.setAttribute('aria-expanded',String(hubTasksMenu.matches(':popover-open')))
  }
  async function refreshUrgent(){
    clearTimeout(urgentTimer)
    if(!active()){
      if(hubTasksWrap)hubTasksWrap.hidden=true
      if(hubTasksMenu?.matches(':popover-open'))hubTasksMenu.hidePopover()
      return
    }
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
        urgent.slice(0,12).map(r=>[r.root,r.id,r.status,r.approval?.nonce,!!r.quotaWait,r.relayOffer?.candidates?.map(c=>[c.token,c.remaining]),r.pr?.remoteState,r.pr?.remoteSummary]),
        pendingPRs.map(p=>[p.repo,p.number,p.fingerprint]),
        hubPrData.hiddenDraftCount,prIncludeDrafts,prExpanded,prDispatching,current().hubAccess,
      ])
      lastUrgentRows=urgent
      lastPendingPRs=pendingPRs
      const prevCount=inboxCount
      inboxCount=totalCount
      if(key===urgentPrev){
        paintHubHeaderCapsule()
        return
      }
      urgentPrev=key
      paintHubHeaderCapsule()
      renderInboxPane()
      if(prevCount!==inboxCount)onInboxChange?.(inboxCount)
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
    if(!on&&permissions.matches(':popover-open'))permissions.hidePopover()
    if(!on){
      if(change){
        $('#consoleStage').classList.remove('restoringHub');generation++;clearTimeout(urgentTimer)
        if(hubTasksWrap)hubTasksWrap.hidden=true
        if(hubTasksMenu?.matches(':popover-open'))hubTasksMenu.hidePopover()
        urgentPrev='';prExpanded=false;clear()
      }
      return
    }
    const access=current().hubAccess
    const changed=policy.dataset.mode!==access
    if(changed){
      policy.dataset.mode=access
      policy.replaceChildren(icon(access==='readonly'?'eye':access==='auto'?'shield':'lock',14),el('span',policies[access]),icon('down',12))
      if(access==='readonly'&&!chatId)clear()
    }
    if(change){
      generation++
      const view=generation
      const stage=$('#consoleStage')
      stage.classList.add('restoringHub')
      load().catch(report).finally(()=>{if(view===generation)stage.classList.remove('restoringHub')})
      refreshUrgent()
    }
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
    get assignment(){return assignment},
    get agent(){return assignment.slice(1).split(':')[0]},
    get inboxCount(){return inboxCount},
    refreshInbox(){renderInboxPane();refreshUrgent()},
    setAssignment(token){
      if(!token)return
      assignment=token
      renderModel()
      refreshInput()
    },
    setAgent(id){
      if(!current().reviewAgents?.includes(id))throw Error('该账号不支持总览对话。')
      assignment=retargetAssignment(assignment,id)
      renderModel()
    },
    updateNote:args=>{
      if(busy||ticket)throw Error('请先等待当前回复结束。')
      return load(args,0,'working-note')
    },
    compactContext:()=>load({},0,'compact'),
    resetContext:()=>load({},0,'reset'),
    showHistory,
    show,load,mountTasks(){},unmountTasks(){},
    submit:text=>ask({op:'ask',text,assignment,chatId,ticket,fast:localFast.enabled}),
  }

}
