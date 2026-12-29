import {taskCard} from './project-tasks.js'
import {queueControls} from './conversation.js'
import {icon} from './ui.js'
import {liveChat,sentMessage,handoffChip,chatReply,chatFeed,placeTimeline} from './flow.js'
import {renderQuestionCard,renderAnsweredBubble,renderPlanConfirmCard,renderScheduleConfirmCard,renderCapsuleInspector,renderTimelineDivider} from '/cards.js'
import {buildCapsule} from '/capsule.mjs'

export function projectDiscussion({$,el,btn,icon,api,modal,report,project,projectName,refresh,openLink,onCommitted,prepareAuto,prose,busy,historyChanged,goHome,managing,activate,changed,pickModel,assignmentTitle,current,sessionModel,onSwitch,editDraft,onTaskInput,onTaskAction}){
  const section=$('#discussion'),stage=$('#consoleStage'),field=$('#quick')
  function plannerArgs(){
    const planner=current?.()?.scheduling?.planner
    const sm=sessionModel?.()
    return {planner,...(sm&&sm!==planner?{sessionModel:sm}:{}),naturalRouting:true}
  }
  let root,thread,opened=false,pending,loading,serial=0
  let handoff
  const queues=new Map()
  let waiting=[],loadingTasks=false,lastTasks=''
  function paintQueue(){
    const host=$('#conversationQueue')
    queueControls(host,waiting,{el,btn,icon,
      edit:i=>{if(editDraft(waiting[i])){waiting.splice(i,1);paintQueue()}},
      send:async i=>{
        const [job]=waiting.splice(i,1)
        if(!pending){
          paintQueue()
          return ask(job.data,job.prepare,job.draft)
        }
        delete job.error
        delete job.held
        waiting.unshift(job)
        paintQueue()
        // Stop only a submitted request. During upload the original turn must
        // reach the server first, or its text and attachments would be lost.
        if(pending.posted&&!pending.stopping)await stop(true)
      }
    })
    host.hidden||=!opened||section.hidden
  }
  function bindQueue(){
    const key=JSON.stringify([root,thread?.id])
    waiting=queues.get(key)||[]
    queues.set(key,waiting)
    paintQueue()
  }
  const {chip,sourceTitle,cancelHandoff}=handoffChip(el,()=>{
    if(busy())return
    handoff=null
    chip.hidden=true
    scopeMenu.hidePopover?.()
    focus()
  })
  const scopeLabels={one:'仅此回答',related:'相关讨论',all:'截至此处'}
  const scopeBtn=btn('',()=>{
    if(scopeMenu.matches(':popover-open'))return scopeMenu.hidePopover()
    renderScopeMenu()
    scopeMenu.showPopover()
    const r=scopeBtn.getBoundingClientRect()
    const w=scopeMenu.offsetWidth||156,h=scopeMenu.offsetHeight||120
    const openUp=r.top>h+14
    scopeMenu.style.left=Math.max(8,Math.min(innerWidth-w-8,r.left))+'px'
    scopeMenu.style.top=openUp?Math.max(8,r.top-h-6)+'px':Math.min(innerHeight-h-8,r.bottom+6)+'px'
    scopeMenu.querySelector('button[aria-checked=true],button')?.focus({preventScroll:true})
  },'handoffScopeBtn','切换引用范围')
  scopeBtn.setAttribute('aria-haspopup','menu')
  scopeBtn.setAttribute('aria-expanded','false')
  const scopeLabel=el('span',scopeLabels.related)
  scopeBtn.append(scopeLabel,icon('down',12))
  const scopeMenu=el('div','','uiPopup handoffScopeMenu')
  scopeMenu.popover='auto'
  scopeMenu.setAttribute('role','menu')
  scopeMenu.onbeforetoggle=e=>{
    scopeBtn.setAttribute('aria-expanded',String(e.newState==='open'))
  }
  scopeMenu.onkeydown=e=>{
    if(e.key==='Escape'){e.stopPropagation();scopeMenu.hidePopover();scopeBtn.focus();return}
    if(!['ArrowDown','ArrowUp'].includes(e.key))return
    e.preventDefault()
    const list=[...scopeMenu.querySelectorAll('button')]
    if(!list.length)return
    list[(list.indexOf(e.target)+(e.key==='ArrowDown'?1:-1)+list.length)%list.length].focus()
  }
  const renderScopeMenu=()=>{
    scopeMenu.replaceChildren()
    const activeScope=handoff?.selection?'selection':(handoff?.scope||'related')
    for(const [val,glyph,text] of [['one','history','仅此回答'],['related','cite','相关讨论'],['all','clock','截至此处']]){
      const item=btn('',()=>{scopeMenu.hidePopover();selectScope(val)},'handoffScopeOpt')
      item.setAttribute('role','menuitemradio')
      item.setAttribute('aria-checked',String(activeScope===val))
      item.append(icon(glyph,14),el('span',text))
      if(activeScope===val)item.append(icon('check',14))
      scopeMenu.append(item)
    }
  }
  chip.prepend(scopeBtn)
  chip.append(scopeMenu)
  sourceTitle.style.cursor='pointer'
  sourceTitle.onclick=()=>{
    if(!handoff?.capsule||!modal)return
    const inspector=renderCapsuleInspector({
      capsule:handoff.capsule,
      include:handoff.capsuleInclude||{},
      el,
      onChange:nextInclude=>{
        handoff.capsuleInclude=nextInclude
      }
    })
    modal('预览并定制交接内容',inspector)
  }
  function selectScope(value){
    if(!handoff)return
    handoff.scope=value
    handoff.selection=undefined
    scopeLabel.textContent=scopeLabels[value]||'相关讨论'
    sourceTitle.textContent=thread.turns[handoff.through-1].question
    chip.title=scopeLabel.textContent+' · '+sourceTitle.textContent
  }
  function beginHandoff(index,selection){
    if(pending||busy()||!thread)return
    const {origin,position}=thread.turns[index]
    handoff={through:index+1,citedThread:origin,position,discussionSeq:thread.turns[index].discussionSeq,selection:selection||undefined}
    scopeBtn.hidden=false
    if(!handoff.selection)selectScope('related')
    if(handoff.selection){
      scopeLabel.textContent='引用片段'
      sourceTitle.textContent=handoff.selection.slice(0,90)
    }
    chip.title=scopeLabel.textContent+' · '+sourceTitle.textContent
    focus()
  }
  const action=(label,fn,cls='textButton')=>{
    const button=btn(label,fn,cls)
    button.type='button'
    return button
  }
  const focus=()=>{refresh();field.focus()}
  // Only reuse a projection after the server validates its revision for this project.
  const cache=new Map(),positions=new Map()
  async function read(dir, options){
    const prior=cache.get(dir)
    const data=await api('discussion',{root:dir,op:'resume',revision:prior?.revision},options)
    const view=data.thread?data:prior
    if(!view?.thread)throw Error('无法恢复项目对话，请重试。')
    cache.delete(dir)
    if(view.revision&&JSON.stringify(view.thread).length<500000)cache.set(dir,view)
    if(cache.size>6)cache.delete(cache.keys().next().value)
    return view.thread
  }
  async function ensureLoaded(){
    const dir=project()
    if(!dir)return
    if(opened&&root===dir&&thread)return
    try{
      const next=await read(dir)
      if(dir!==project())return
      enter(next,true)
    }catch{
      if(dir===project()&&!opened)enter(null)
    }
  }
  function forget(dir){cache.delete(dir);positions.delete(dir)}
  function paintEmpty(empty){
    const name=projectName?.()||'这个项目'
    const hour=new Date().getHours()
    const time=hour>=18||hour<5?'今晚':'今天'
    const greeting=document.documentElement.lang==='en'
      ? 'What would you like to work on in '+name+'?'
      : time+'想在 '+name+' 里做点什么？'
    const heading=el('strong',greeting)
    heading.title=greeting
    empty.replaceChildren(heading)
  }
  function remember(){
    if(thread&&root&&section.getClientRects().length)positions.set(root,{id:thread.id,top:section.querySelector('.discussionFeed')?.scrollTop||0})
  }
  function reset(){
    remember()
    serial++
    thread=loading=pending=null
    handoff=null
    chip.hidden=true
    opened=false
    section.hidden=true
    section.querySelector('.discussionFeed')?.dispose?.()
    section.replaceChildren()
  }
  function start(){
    if(busy())return
    goHome()
    focus()
  }
  function enter(next,restorePosition=false){
    activate()
    reset()
    root=project()
    thread=next
    opened=true
    bindQueue()
    render(restorePosition)
    refresh()
    changed()
  }
  async function restore(op='resume',extra={}){
    if(pending)throw Error('请先停止当前回复。')
    const dir=project(),seq=++serial
    loading=true
    try{
      const data=await api('discussion',{root:dir,op,continuous:true,...extra})
      if(seq!==serial||dir!==project())return
      const feed=section.querySelector('.discussionFeed')
      const height=extra.limit&&feed?feed.scrollHeight-feed.scrollTop:0
      const switched=thread?.id!==data.thread?.id
      if(switched||op==='clear'||op==='new')onSwitch?.(op,thread?.id,data.thread?.id)
      if(op==='clear')for(const key of queues.keys())if(JSON.parse(key)[0]===dir)queues.delete(key)
      if(op==='delete')queues.delete(JSON.stringify([dir,extra.id]))
      enter(data.thread,op==='resume')
      if(op==='compact')report('已将持续对话压缩为结构化摘要。')
      if(height)placeTimeline(section.querySelector('.discussionFeed'),data.thread,height)
      return !!data.thread
    }finally{if(seq===serial){loading=null;refresh()}}
  }
  // A quick @assignment can return its card before the composer releases
  // its send lock. Refresh just that completed view once the lock clears.
  let cardAwaitingIdle=false
  function sync(enabled){
    if(root!==project()){
      reset()
      root=project()
    }
    chip.hidden=!enabled||!handoff||managing()
    if(chip.hidden)chip.remove()
    else if(!chip.isConnected)$('#taskRefStrip').before(chip)
    cancelHandoff.disabled=busy()
    if(enabled&&opened&&cardAwaitingIdle&&!busy()&&!pending)render(false,null,true)
    section.hidden=!enabled||!opened||managing()
    stage.classList.toggle('inDiscussion',!section.hidden)
    $('#conversationQueue').hidden=section.hidden||!waiting.length
  }
  async function view(source,uid,index){
    if(busy()||loading||pending)return
    goHome()
    await restore('timeline',{source,uid,index})
  }
  async function patchPlan(patch){
    if(pending||!thread?.plan||busy())return
    try{
      const data=await api('discussion',{root:project(),op:'plan-patch',continuous:true,version:thread.plan.version,...patch})
      if(data.thread){
        thread=data.thread
        render()
        refresh()
      }
    }catch(e){report(e)}
  }
  function stamp(){
    const ids=new Set(thread?.turns?.map(t=>t.link?.run))
    return JSON.stringify(current()?.runs?.filter(r=>ids.has(r.id)).map(r=>[r.id,r.updated,r.status,r.loop?.seq,r.files?.length]))
  }
  async function refreshTasks(force=false){
    if(!opened||pending||loading||loadingTasks||!thread?.turns?.some(t=>t.link)||root!==project())return
    const key=stamp(),seq=serial
    if(!force&&key===lastTasks)return
    loadingTasks=true
    try{
      const view=await api('discussion',{op:'resume',root,limit:thread.turns.length})
      if(seq!==serial||pending||view.thread?.id!==thread.id)return
      const old=section.querySelector('.discussionFeed')
      const top=old?.scrollTop||0,follow=old&&old.scrollHeight-old.scrollTop-old.clientHeight<64
      const expanded=new Set(Array.from(old?.querySelectorAll('.replyProcess[open][data-turn]')||[],d=>d.dataset.turn))
      thread=view.thread
      lastTasks=key
      render(false,{top,follow,expanded})
      refresh()
    }finally{loadingTasks=false}
  }
  function render(restoring=false,position,anchor){
    cardAwaitingIdle=false
    section.querySelector('.discussionFeed')?.dispose?.()
    section.replaceChildren()
    if(!opened)return
    const feed=chatFeed(el,'discussionFeed','讨论内容')
    if(thread?.older&&!pending)feed.append(action('加载更早的消息',()=>restore('timeline',{limit:thread.turns.length+50}),'loadPreviousTurns'))
    const resetPositions=new Set((thread?.resetMarks||[]).map(m=>m.at))
    const turns=thread?.turns||[]
    const messages=turns.flatMap(turn=>(turn.link?.chat?.messages||[]).map(m=>({...m,title:turn.link.title}))).sort((a,b)=>a.sentAt-b.sentAt)
    function appendUpdates(until=Infinity){
      while(messages.length&&messages[0].sentAt<=until){
        const item=messages.shift()
        const group=el('section','','taskMessage')
        group.dataset.messageId=item.id
        group.append(el('small',item.title,'taskMessageTitle'),sentMessage(el,report,item.question,item.sentAt,item.sentAt))
        if(item.answer)group.append(chatReply(el,report,item,prose))
        feed.append(group)
      }
    }
    const lastReply=turns.findLastIndex(turn=>turn.kind!=='compaction')
    const lastCompaction=turns.findLastIndex(turn=>turn.kind==='compaction')
    for(const [index,turn] of turns.entries()){
      appendUpdates(turn.sentAt||turn.time)
      if(resetPositions.has(index+(thread?.older||0))){
        feed.append(renderTimelineDivider({kind:'reset',label:'从此处开始新话题 · 历史记录已保留',el,icon}))
      }
      if(turn.kind==='compaction'){
        const turnsN=turn.compactInfo?.compressedTurns
        const label=turnsN?`已压缩前 ${turnsN} 轮对话为摘要`:(turn.answer||'').replace(/压缩为(?:交接胶囊|结构化摘要)。?/,'压缩为对话摘要')||'已压缩对话为摘要'
        const detail=turn.compactInfo?`压缩 ${turn.compactInfo.compressedTurns} 轮 · 摘要 ${turn.compactInfo.summaryChars} 字`:undefined
        const preview=turn.compactInfo?.summaryPreview||(index===lastCompaction?thread?.summaryPreview:'')
        feed.append(renderTimelineDivider({kind:'compaction',label,detail,preview,el,icon}))
        continue
      }
      if(turn.questionAnswer){
        feed.append(renderAnsweredBubble({questionAnswer:turn.questionAnswer,el,icon}))
      }else{
        feed.append(sentMessage(el,report,turn.question,turn.sentAt||turn.time,turns[index-1]?.time,turn.images))
      }
      const isLast=index===lastReply&&!pending
      const hasPlanCard=isLast&&!!(thread.plan&&thread.plan.awaiting&&!turn.link&&thread.plan.steps?.length)
      const hasScheduleCard=isLast&&!!(thread.plan&&thread.plan.awaiting&&!turn.link&&thread.plan.schedule)
      const reply=chatReply(el,report,turn,prose,excerpt=>beginHandoff(index,excerpt))
      if(turn.planVersion&&turn.planVersion===thread.plan?.version)reply.dataset.currentPlan='true'
      if((hasPlanCard||hasScheduleCard||isLast&&turn.questions?.length)&&busy())cardAwaitingIdle=true
      if(isLast&&turn.questions?.length){
        const qCard=renderQuestionCard({
          questions:turn.questions,
          busy:busy(),
          el,
          icon,
          onSubmit:ans=>{
            ask({text:ans.text,questionAnswer:ans.questionAnswer,...plannerArgs()}).catch(report)
          },
          onSkip:()=>{qCard.remove()},
        })
        reply.querySelector('.answerActions').before(qCard)
      }
      if(hasScheduleCard){
        const sCard=renderScheduleConfirmCard({
          schedule:thread.plan.schedule,
          busy:busy(),
          el,
          icon,
          onPatch:p=>patchPlan(p),
          onConfirm:()=>ask({text:'确认',...plannerArgs(),confirming:true}).catch(report),
          onCancel:()=>ask({text:'取消',...plannerArgs()}).catch(report),
        })
        reply.querySelector('.answerActions').before(sCard)
      }else if(hasPlanCard){
        const pCard=renderPlanConfirmCard({
          plan:thread.plan,
          busy:busy(),
          el,
          icon,
          assignmentTitle,
          onPatch:p=>patchPlan(p),
          onPickModel:(stepIndex,step,anchor)=>{
            if(!pickModel)return
            pickModel({
              anchor,
              currentToken:stepIndex<0?(thread.plan.reviewer||thread.plan.review?.token||''):(step.assignment||step.hint?.token||''),
              allowedAgents:stepIndex<0?current?.()?.reviewAgents:undefined,
              onSelect:token=>patchPlan(stepIndex<0?{reviewer:token}:{stepIndex,token}),
            })
          },
          onConfirm:async()=>{
            try{
              const local=prepareAuto?await prepareAuto(root):{}
              await ask({text:'确认执行',...plannerArgs(),confirming:true,...(local||{})})
            }catch(e){report(e)}
          },
          onSave:()=>ask({text:'存为待办',...plannerArgs()}).catch(report),
          onCancel:()=>ask({text:'取消',...plannerArgs()}).catch(report),
        })
        reply.querySelector('.answerActions').before(pCard)
      }
      if(turn.interrupted){
        const tools=reply.querySelector('.answerActions')
        tools.append(action('编辑后重发',()=>editDraft({text:turn.question})))
        if(turn.answer)tools.append(action('继续生成',()=>ask({text:'请继续回答以下问题，仅补全回答，不执行任务。\n'+turn.question,reference:turn.answer.slice(-3000),queued:true,...plannerArgs()})))
      }
      if(turn.link)reply.querySelector('.answerActions').before(taskCard(turn.link,{current,el,action,icon,btn,openLink,onTaskAction,onTaskInput}))
      feed.append(reply)
    }
    appendUpdates()
    if(resetPositions.has(turns.length+(thread?.older||0))){
      feed.append(renderTimelineDivider({kind:'reset',label:'从此处开始新话题 · 历史记录已保留',el,icon}))
    }
    if(pending){
      const status=liveChat(el,api,'discussion',{root,key:pending.key},prose)
      feed.append(sentMessage(el,report,pending.text,pending.sentAt,thread?.turns.at(-1)?.time))
      feed.append(status)
    }
    else if(!thread?.turns?.length){
      const empty=el('div','','discussionEmpty')
      paintEmpty(empty)
      feed.append(empty)
    }
    const latestButton=action('↓ 回到最新消息',()=>{feed.scrollTop=feed.scrollHeight},'toLatestMessage')
    latestButton.hidden=true
    feed.addEventListener('scroll',()=>{
      latestButton.hidden=feed.scrollHeight-feed.scrollTop-feed.clientHeight<90
    },{passive:true})
    if(position?.expanded?.size)for(const details of feed.querySelectorAll('.replyProcess[data-turn]')){
      if(position.expanded.has(details.dataset.turn))details.open=true
    }
    section.append(feed,latestButton)
    if(thread?.focus>=0)return placeTimeline(feed,thread)
    const latest=feed.querySelector('.sentMessage:has(+ .liveChat)')||[...feed.querySelectorAll('.sentMessage')].at(-1)
    const anchorEl=latest?.previousElementSibling?.classList.contains('chatStart')?latest.previousElementSibling:latest
    const spacer=el('div','','turnSpace')
    feed.append(spacer)
    if(latest&&(pending||anchor||position?.follow)){
      // Layout changes (notably image decoding) also fire scroll events.
      // Only preserve a reading position when the user actually navigated.
      let previousOffset, anchorTop, userScrolled=false
      feed.captureAnchor=()=>{anchorTop=anchorEl.getBoundingClientRect().top-feed.getBoundingClientRect().top}
      feed.beginReading=()=>{userScrolled=true}
      for(const event of ['wheel','touchmove','keydown'])feed.addEventListener(event,feed.beginReading,{passive:true})
      feed.fitTurn=()=>{
        if(!feed.clientHeight)return
        const top=anchorEl.getBoundingClientRect().top
        const offset=top-feed.getBoundingClientRect().top+feed.scrollTop
        const used=spacer.getBoundingClientRect().top-top
        const keepLatest=previousOffset!=null&&anchorTop!=null&&!userScrolled
        const bottomPad=parseFloat(getComputedStyle(feed).paddingBottom)||0
        spacer.style.height=Math.max(0,feed.clientHeight-used-bottomPad-18)+'px'
        // An earlier diagram or attachment can finish loading after the next
        // reply starts. Preserve the user's anchor without forcing a scroll
        // when they have moved away to read a different part of the thread.
        // Shrinking content may already have clamped scrollTop before resize.
        // Restore the absolute target instead of applying that change twice.
        if(keepLatest&&Math.abs(offset-previousOffset)>0.5)feed.scrollTop=offset-anchorTop
        previousOffset=offset
      }
      // Collapsing details can clamp scrollTop before ResizeObserver grows the
      // bottom space again. Keep the clicked heading at its original height.
      feed.addEventListener('click',event=>{
        const heading=event.target.closest('.replyProcess summary')
        if(!heading)return
        const top=heading.getBoundingClientRect().top
        requestAnimationFrame(()=>{
          if(!heading.isConnected)return
          feed.fitTurn()
          feed.scrollTop+=heading.getBoundingClientRect().top-top
          feed.captureAnchor()
        })
      })
      const observer=new ResizeObserver(()=>{if(feed.isConnected)feed.fitTurn();else observer.disconnect()})
      observer.observe(feed)
      for(const child of feed.children)if(child!==spacer)observer.observe(child)
      feed.dispose=()=>observer.disconnect()
      feed.addEventListener('scroll',()=>{
        if(feed.scrollHeight-feed.clientHeight-feed.scrollTop<48)delete feed.dataset.reading
        else if(userScrolled)feed.dataset.reading='true'
      },{passive:true})
    }
    requestAnimationFrame(()=>{
      if(!feed.isConnected)return
      feed.fitTurn?.()
      if(position){feed.scrollTop=position.follow?feed.scrollHeight:position.top;feed.captureAnchor?.();return}
      if(latest&&(pending||anchor)){
        const start=latest.previousElementSibling?.classList.contains('chatStart')?latest.previousElementSibling:latest
        feed.scrollTop+=start.getBoundingClientRect().top-feed.getBoundingClientRect().top-18
        feed.captureAnchor?.()
        return
      }
      const saved=positions.get(root)
      if(restoring&&saved&&saved.id===thread?.id){feed.scrollTop=saved.top;return}
      if(restoring){feed.scrollTop=feed.scrollHeight;return}
      if((thread?.turns.length||0)+Number(!!pending)<=1)return
      const last=feed.querySelector('.discussionReply:last-child')
      feed.scrollTop=last?last.getBoundingClientRect().top-feed.getBoundingClientRect().top-74:feed.scrollHeight
    })
  }
  async function stop(correcting=false){
    const job=pending
    if(!job||job.stopping)return
    job.stopping=true
    if(!correcting)for(const row of waiting)row.held=true
    refresh()
    paintQueue()
    try{
      if(job.posted){
        const result=await api('discussion',{root,op:'stop',key:job.key})
        if(result.committed)report('已进入任务执行，请在任务卡中停止。')
      }
    }catch(error){
      job.stopping=false
      refresh()
      throw error
    }
  }
  async function ask(data,prepare,draft){
    const text=data.text
    if(pending){
      if(!draft)throw Error('请等待当前回复结束。')
      const entry={text,data:{...data,queued:true},prepare,draft}
      waiting.push(entry)
      paintQueue()
      return true
    }
    const seq=++serial,dir=project()
    root=dir
    const key=crypto.randomUUID()
    opened=true
    const job=pending={text,key,sentAt:Date.now()}
    let done=false
    render()
    refresh()
    try{
      if(prepare){data={...data,...await prepare()};prepare=null}
      const last=thread?.turns.at(-1)
      if(data.queued&&last?.interrupted)data={...data,continueFrom:last.requestKey}
      if(seq!==serial||project()!==dir||job.stopping)return false
      if(data.confirming&&thread?.plan?.permissionPicked&&thread.plan.taskPermission==='full'){
        if(!window.confirm('允许本次任务完全访问本机文件并执行命令吗？'))return false
        data={...data,fullAccess:true}
      }
      job.posted=true
      const result=await api('discussion',{...data,sentAt:job.sentAt,root:dir,op:'message',continuous:true,id:thread?.id,key,
        version:thread?.plan?.version,language:document.documentElement.lang,...(handoff?.capsule?{transferItem:{capsule:handoff.capsule,include:handoff.capsuleInclude}}:handoff)})
      if(seq!==serial||project()!==dir||result.cancelled)return false
      if(thread?.id!==result.thread.id){
        queues.delete(JSON.stringify([root,thread?.id]))
        queues.set(JSON.stringify([root,result.thread.id]),waiting)
      }
      thread=result.thread
      handoff=null
      done=true
      if(result.autoVersion&&!job.stopping){
        const id=thread.id,version=result.autoVersion
        try{
          const local=await prepareAuto(dir,true)
          if(seq!==serial||project()!==dir||job.stopping)return false
          if(local){
            const started=await api('discussion',{root:dir,op:'message',key,id,version,autoVersion:version,
              text:data.text,confirming:true,...local})
            if(seq!==serial||project()!==dir)return false
            if(started.thread)thread=started.thread
            await onCommitted()
          }
        }catch(error){if(!job.stopping)report(error)}
      }else if(result.link||result.continued||thread.turns.at(-1)?.memory)await onCommitted()
      if(result.interrupted==='timeout')for(const row of waiting)row.held=true
      return true
    }catch(error){
      if(seq===serial&&draft&&!done&&!job.stopping){
        for(const row of waiting)row.held=true
        waiting.unshift({text,data:{...data,queued:true},draft,prepare,error:error.message})
        paintQueue()
      }
      throw error
    }finally{
      if(seq===serial){
        const old=section.querySelector('.discussionFeed')
        const position=old?.dataset.reading?{top:old.scrollTop}:old&&old.querySelector('.chatPreview')?.clientHeight>old.clientHeight?{follow:true}:null
        pending=null
        render(false,position,true)
        refresh()
        historyChanged()
        const index=waiting.findIndex(row=>!row.held&&!row.error)
        if(index>=0&&project()===dir){
          const [next]=waiting.splice(index,1)
          ask(next.data,next.prepare,next.draft).catch(report)
        }
        paintQueue()
      }
    }
  }
  async function receive(item){
    const dir=project()
    if(dir!==project()||!item)return
    const capsule=buildCapsule(item.capsule||{
      source:'overview',
      title:String(item.question||'总览交接').trim().slice(0,60),
      goal:String(item.question||'').trim().slice(0,320),
      temporary:item.temporary,
      summary:String(item.summary||'').trim().slice(0,2000),
      excerpt:String(item.answer||'').trim().slice(0,5000),
      time:item.time,
    })
    handoff={capsule,capsuleInclude:{temporary:false}}
    scopeBtn.hidden=true
    sourceTitle.textContent='总览交接 · '+(capsule.goal||capsule.excerpt||'历史讨论').slice(0,52)+'（点击预览）'
    chip.title='点击预览或勾选要带入的交接内容'
    activate()
    if(!opened)await restore('resume').catch(()=>enter(null))
    else render()
    sync(true)
    focus()
  }
  return {sync,ask,stop,refreshTasks,
    change:async(op,extra={})=>{
      if(pending||busy()||loading)throw Error('请先停止当前回复。')
      await restore(op,extra)
      historyChanged()
      focus()
    },
    get stopping(){return pending?.stopping},
    start,view,receive,enter,ensureLoaded,home:()=>{if(!opened)enter(null)},reset:()=>{activate();refresh()},
    read,forget,compactContext:async()=>{
      if(pending||loading)throw Error('请先等待当前回复结束。')
      return restore('compact')
    },adopt:draft=>restore('adopt',{draft}),
    get handoff(){return managing()?null:handoff},get thread(){return managing()?null:thread},get active(){return opened&&!managing()&&!!(thread?.turns.length||pending||handoff)},
    get stopKey(){return opened&&root===project()&&!managing()?pending?.key:null},
    get loading(){return !!loading}}
}
