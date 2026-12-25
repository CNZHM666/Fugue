import {actionMenu} from './ui.js'
import {liveChat,sentMessage,handoffChip,chatReply,chatFeed,placeTimeline} from './flow.js'
import {renderQuestionCard,renderAnsweredBubble,renderPlanConfirmCard,renderScheduleConfirmCard,renderCapsuleInspector,renderTimelineDivider} from '/cards.js'
import {buildCapsule,formatCapsulePrompt} from '/capsule.mjs'

export function projectDiscussion({$,el,btn,icon,api,modal,report,project,refresh,openLink,onCommitted,prepareAuto,prose,busy,historyChanged,goHome,managing,activate,changed,pickModel,assignmentTitle,current}){
  const section=$('#discussion'),stage=$('#consoleStage'),field=$('#quick')
  let root,thread,opened=false,pending,loading,serial=0
  let handoff
  const {chip,sourceTitle,cancelHandoff}=handoffChip(el,()=>{
    if(busy())return
    handoff=null
    chip.hidden=true
    focus()
  })
  const scope=actionMenu('引用范围',[['history','仅此回答',()=>selectScope('one')],['cite','相关讨论',()=>selectScope('related')],['clock','截至此处',()=>selectScope('all')]],report,'down')
  chip.insertBefore(scope,cancelHandoff)
  sourceTitle.style.cursor='pointer'
  sourceTitle.onclick=()=>{
    if(!handoff?.capsule||!modal)return
    const inspector=renderCapsuleInspector({
      capsule:handoff.capsule,
      include:handoff.capsuleInclude||{},
      el,
      onChange:nextInclude=>{
        handoff.capsuleInclude=nextInclude
        const body=formatCapsulePrompt(handoff.capsule,nextInclude)
        handoff.reference=body
        handoff.referenceData={titles:[handoff.capsule.title||'交接资料'],body}
      }
    })
    modal('预览并定制交接内容',inspector)
  }
  function selectScope(value){
    if(!handoff)return
    handoff.scope=value
    handoff.selection=undefined
    sourceTitle.textContent=({one:'仅此回答',related:'相关讨论',all:'截至此处'})[value]+' · '+thread.turns[handoff.through-1].question
  }
  function beginHandoff(index,selection){
    if(busy()||!thread)return
    const {origin,position}=thread.turns[index]
    handoff={through:index+1,citedThread:origin,position,selection:selection||undefined}
    scope.hidden=false
    if(!handoff.selection)selectScope('related')
    if(handoff.selection)sourceTitle.textContent=handoff.selection.slice(0,70)
    chip.title=sourceTitle.textContent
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
  async function read(dir){
    const prior=cache.get(dir)
    const data=await api('discussion',{root:dir,op:'resume',revision:prior?.revision})
    const view=data.thread?data:prior
    if(!view?.thread)throw Error('无法恢复项目对话，请重试。')
    cache.delete(dir)
    if(view.revision&&JSON.stringify(view.thread).length<500000)cache.set(dir,view)
    if(cache.size>6)cache.delete(cache.keys().next().value)
    return view.thread
  }
  function forget(dir){cache.delete(dir);positions.delete(dir)}
  function attention(count){
    const empty=section.querySelector('.discussionEmpty')
    if(!empty||empty.dataset.count===String(count))return
    empty.dataset.count=count
    empty.replaceChildren(el('strong',count?'继续上次的工作？':'今天想做点什么？'))
    if(count){
      const link=action(count+' 项任务需要处理',()=>{
        const toggle=$('#taskListToggle')
        if(toggle.getAttribute('aria-expanded')!=='true')toggle.click()
      },'textButton resumeTasks')
      link.append(icon('right',14))
      empty.append(link)
    }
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
    render(restorePosition)
    refresh()
    changed()
  }
  async function restore(op='resume',extra={}){
    const dir=project(),seq=++serial
    loading=true
    try{
      const data=await api('discussion',{root:dir,op,continuous:true,...extra})
      if(seq!==serial||dir!==project())return
      const feed=section.querySelector('.discussionFeed')
      const height=extra.limit&&feed?feed.scrollHeight-feed.scrollTop:0
      enter(data.thread,op==='resume')
      if(op==='reset')report('上下文已重置，历史和记忆已保留。')
      if(op==='compact')report('已将持续对话压缩为结构化摘要。')
      if(height)placeTimeline(section.querySelector('.discussionFeed'),data.thread,height)
      return !!data.thread
    }finally{if(seq===serial){loading=null;refresh()}}
  }
  function sync(enabled){
    if(root!==project()){
      reset()
      root=project()
    }
    chip.hidden=!enabled||!handoff||managing()
    if(chip.hidden)chip.remove()
    else if(!chip.isConnected)$('#taskRefStrip').before(chip)
    cancelHandoff.disabled=busy()
    section.hidden=!enabled||!opened||managing()
    stage.classList.toggle('inDiscussion',!section.hidden)
  }
  async function view(source,uid,index){
    if(busy()||loading)return
    goHome()
    await restore('timeline',{source,uid,index})
  }
  async function patchPlan(patch){
    if(!thread?.plan||busy())return
    try{
      const data=await api('discussion',{root:project(),op:'plan-patch',continuous:true,version:thread.plan.version,...patch})
      if(data.thread){
        thread=data.thread
        render()
        refresh()
      }
    }catch(e){report(e)}
  }
  function render(restoring=false){
    section.replaceChildren()
    if(!opened)return
    const feed=chatFeed(el,'discussionFeed','讨论内容')
    if(thread?.older)feed.append(action('加载更早的消息',()=>restore('timeline',{limit:thread.turns.length+50}),'loadPreviousTurns'))
    const resetPositions=new Set((thread?.resetMarks||[]).map(m=>m.at))
    const turns=thread?.turns||[]
    for(const [index,turn] of turns.entries()){
      if(resetPositions.has(index+(thread?.older||0))){
        feed.append(renderTimelineDivider({kind:'reset',label:'从此处开始新话题 · 历史记录已保留',el,icon}))
      }
      if(turn.kind==='compaction'){
        feed.append(renderTimelineDivider({kind:'compaction',label:turn.answer||'已压缩上下文',detail:turn.compactInfo?`压缩 ${turn.compactInfo.compressedTurns} 轮 · 摘要 ${turn.compactInfo.summaryChars} 字`:undefined,el,icon}))
        continue
      }
      if(turn.questionAnswer){
        feed.append(renderAnsweredBubble({questionAnswer:turn.questionAnswer,el,icon}))
      }else{
        feed.append(sentMessage(el,report,turn.question,turn.sentAt||turn.time,turns[index-1]?.time))
      }
      const isLast=index===turns.length-1&&!pending
      const hasPlanCard=isLast&&!!(thread.plan&&thread.plan.awaiting&&!turn.link&&thread.plan.steps?.length)
      const hasScheduleCard=isLast&&!!(thread.plan&&thread.plan.awaiting&&!turn.link&&thread.plan.schedule)
      const hasLegacyDump=hasPlanCard&&(!thread.plan.explanation||/(?:分工依据[:：]|确认后开始执行。)/.test(turn.answer||''))
      const displayTurn=hasLegacyDump
        ? {...turn,answer:'已整理好以下执行方案，可展开查看分工与验收要求或直接开始执行：'}
        : hasScheduleCard
          ? {...turn,answer:'已整理好定时巡检安排，确认后即可创建：'}
          : turn
      const reply=chatReply(el,report,displayTurn,prose,excerpt=>beginHandoff(index,excerpt))
      if(turn.planVersion&&turn.planVersion===thread.plan?.version)reply.dataset.currentPlan='true'
      if(isLast&&turn.questions?.length){
        const qCard=renderQuestionCard({
          questions:turn.questions,
          busy:busy(),
          el,
          icon,
          onSubmit:ans=>{
            ask({text:ans.text,questionAnswer:ans.questionAnswer,planner:current?.()?.scheduling?.planner}).catch(report)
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
          onConfirm:()=>ask({text:'确认',planner:current?.()?.scheduling?.planner,confirming:true}).catch(report),
          onCancel:()=>ask({text:'取消',planner:current?.()?.scheduling?.planner}).catch(report),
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
              await ask({text:'确认执行',planner:current?.()?.scheduling?.planner,confirming:true,...(local||{})})
            }catch(e){report(e)}
          },
          onSave:()=>ask({text:'存为待办',planner:current?.()?.scheduling?.planner}).catch(report),
          onCancel:()=>ask({text:'取消',planner:current?.()?.scheduling?.planner}).catch(report),
        })
        reply.querySelector('.answerActions').before(pCard)
      }
      if(turn.recover)reply.querySelector('.answerActions').before(action('继续这份安排',()=>restore('recover',{source:turn.recover}),'conversationTask'))
      if(turn.link){
        const link=action('',()=>openLink(turn.link),'conversationTask')
        if(turn.link.uid)link.dataset.uid=turn.link.uid
        if(turn.link.run)link.dataset.run=turn.link.run
        link.append(icon(turn.link.routine?'schedule':turn.link.run?'taskBox':'clock',16),el('span',turn.link.title),el('small',turn.link.routine?'定时任务':turn.link.run?'':'待办'))
        link.title=turn.link.routine?'管理定时任务':turn.link.run?'查看任务':'打开待办'
        reply.querySelector('.answerActions').before(link)
      }
      feed.append(reply)
    }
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
      empty.append(el('strong','今天想做点什么？'))
      feed.append(empty)
    }
    section.append(feed)
    if(thread?.focus>=0)return placeTimeline(feed,thread)
    requestAnimationFrame(()=>{
      if(!feed.isConnected)return
      const position=positions.get(root)
      if(restoring&&position&&position.id===thread?.id){feed.scrollTop=position.top;return}
      if(restoring){feed.scrollTop=feed.scrollHeight;return}
      if((thread?.turns.length||0)+Number(!!pending)<=1)return
      const last=feed.querySelector('.discussionReply:last-child')
      feed.scrollTop=last?last.getBoundingClientRect().top-feed.getBoundingClientRect().top-74:feed.scrollHeight
    })
  }
  async function ask(data){
    const seq=++serial,dir=project()
    root=dir
    const key=crypto.randomUUID()
    opened=true
    pending={text:data.text,key,sentAt:Date.now()}
    render()
    refresh()
    try{
      const result=await api('discussion',{...data,root:dir,op:'message',continuous:true,id:thread?.id,key,
        version:thread?.plan?.version,language:document.documentElement.lang,...handoff})
      if(seq!==serial||project()!==dir)return false
      if(result.cancelled)return false
      pending=null
      thread=result.thread
      handoff=null
      if(result.autoVersion){
        const id=thread.id,version=result.autoVersion
        try{
          const local=await prepareAuto(dir)
          if(seq!==serial||project()!==dir)return false
          if(local){
            const started=await api('discussion',{root:dir,op:'message',key,id,version,autoVersion:version,
              text:data.text,confirming:true,...local})
            if(seq!==serial||project()!==dir)return false
            thread=started.thread
            await onCommitted()
            if(started.link?.run&&project()===dir)await openLink(started.link)
          }
        }catch(error){report(error)}
      }else if(result.link||thread.turns.at(-1)?.memory)await onCommitted()
      return true
    }finally{
      if(seq===serial){pending=null;render();refresh();historyChanged()}
    }
  }
  async function receive(item){
    const dir=project()
    if(dir!==project()||!item)return
    const capsule=buildCapsule(item.capsule||{
      source:'overview',
      title:String(item.question||'总览交接').trim().slice(0,60),
      goal:String(item.question||'').trim().slice(0,320),
      summary:String(item.summary||'').trim().slice(0,2000),
      excerpt:String(item.answer||'').trim().slice(0,5000),
      time:item.time,
    })
    const body=formatCapsulePrompt(capsule)
    handoff={
      transferItem:{question:item.question,answer:item.answer,summary:item.summary,planner:item.planner,time:item.time},
      capsule,
      capsuleInclude:{},
      reference:body,
      referenceData:{titles:[capsule.title||'总览交接'],body},
    }
    scope.hidden=true
    sourceTitle.textContent='总览交接 · '+(capsule.goal||capsule.excerpt||'历史讨论').slice(0,52)+'（点击预览）'
    chip.title='点击预览或勾选要带入的交接内容'
    activate()
    if(!opened)await restore('resume').catch(()=>enter(null))
    else render()
    sync(true)
    focus()
  }
  return {sync,ask,start,view,receive,enter,home:()=>{if(!opened)enter(null)},reset:()=>{activate();refresh()},
    read,forget,attention,resetContext:()=>restore('reset'),compactContext:()=>restore('compact'),adopt:draft=>restore('adopt',{draft}),
    get handoff(){return managing()?null:handoff},get thread(){return managing()?null:thread},get active(){return opened&&!managing()&&!!(thread?.turns.length||pending||handoff)},
    get stopKey(){return opened&&root===project()&&!managing()?pending?.key:null},
    get loading(){return !!loading}}
}
