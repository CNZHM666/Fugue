import {translate} from './locale.js'
import {icon,runAction} from './ui.js'

import {units,weekOrder,WORKDAYS,INTERVAL_HOURS,parseRoutine,formatRoutineCycle} from './schedule.js'
export {parseRoutine,formatRoutineCycle}

const PRESETS=[
  {
    id:'pr-brief',
    title:'PR / Issue 早报',
    sub:'工作日 09:00 · 只读',
    goal:'梳理本周新开或更新的 PR 和 Issue，按优先级标出紧急项与待 Review 项',
    freq:'workdays',
    days:[1,2,3,4,5],
    time:'09:00',
    ai:true,
    compareLast:true,
    limit:20,
    budget:40000,
  },
  {
    id:'weekly-review',
    title:'每周进展回顾',
    sub:'每周五 17:30 · 只读',
    goal:'总结本周代码提交与已完成任务进展，列出尚未收尾的待办与下周重点',
    freq:'custom',
    days:[5],
    time:'17:30',
    ai:true,
    compareLast:true,
    limit:12,
    budget:30000,
  },
  {
    id:'changelog',
    title:'更新日志草稿',
    sub:'每周五 17:00 · 只读',
    goal:'按功能与修复分类整理近期提交，生成一份可直接发布的更新日志草稿',
    freq:'custom',
    days:[5],
    time:'17:00',
    ai:true,
    compareLast:true,
    limit:12,
    budget:30000,
  },
  {
    id:'health-audit',
    title:'测试与依赖体检',
    sub:'每周一 08:30 · 只读',
    goal:'只读排查项目依赖漏洞、未清理待办与潜在代码隐患，列出最需要优先处理的项',
    freq:'custom',
    days:[1],
    time:'08:30',
    ai:true,
    compareLast:true,
    limit:12,
    budget:35000,
  },
]

function timezoneLabel(){
  const mins=-new Date().getTimezoneOffset()
  const sign=mins>=0?'+':'-'
  const abs=Math.abs(mins)
  const h=Math.floor(abs/60),m=abs%60
  return m?`GMT${sign}${h}:${String(m).padStart(2,'0')}`:`GMT${sign}${h}`
}

function relativeStamp(t){
  if(!t)return ''
  const d=new Date(t),now=new Date()
  const timeStr=[d.getHours(),d.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':')
  const sameDay=(a,b)=>a.getFullYear()===b.getFullYear()&&a.getMonth()===b.getMonth()&&a.getDate()===b.getDate()
  if(sameDay(d,now))return '今天 '+timeStr
  const yesterday=new Date(now.getFullYear(),now.getMonth(),now.getDate()-1)
  if(sameDay(d,yesterday))return '昨天 '+timeStr
  return `${d.getMonth()+1}/${d.getDate()} ${timeStr}`
}

function renderReportMarkdown(text){
  const clean=String(text||'').replace(/^GOAL_MET\s*\r?\n?/,'').trim()
  const host=document.createElement('div')
  host.className='routineReportProse'
  if(!clean){
    host.textContent='无内容'
    return host
  }
  if(typeof window!=='undefined'&&window.markdownit&&window.DOMPurify){
    const md=window.markdownit({html:false,breaks:true,linkify:false})
    const html=window.DOMPurify.sanitize(md.render(clean),{USE_PROFILES:{html:true}})
    host.innerHTML=html
  }else{
    for(const line of clean.split('\n')){
      const p=document.createElement('p')
      p.textContent=line
      host.append(p)
    }
  }
  return host
}

function inferFreq(item){
  if(Number.isInteger(item.intervalHours)&&item.intervalHours>0){
    return {freq:'interval',days:[1,2,3,4,5],intervalHours:item.intervalHours}
  }
  if(Array.isArray(item.days)&&item.days.length){
    const s=[...new Set(item.days)].sort((a,b)=>a-b)
    if(s.length===7)return {freq:'daily',days:[1,2,3,4,5]}
    if(s.length===5&&WORKDAYS.every((d,i)=>s[i]===d))return {freq:'workdays',days:[...WORKDAYS]}
    return {freq:'custom',days:s}
  }
  if(item.day!==null&&item.day!==undefined)return {freq:'custom',days:[item.day]}
  return {freq:'daily',days:[1,2,3,4,5]}
}

export function routineView({api,btn,el,modal,dialogActions,report,sync,current,clear,continueWith,openModelPicker,formatToken}){
  const container=document.querySelector('#routines')
  let shown=''

  function openEditor({input='',fromQuick=false,editingItem=null,targetRoot=null}={}){
    const root=targetRoot||current()?.root
    const spec=editingItem
      ? {goal:editingItem.goal,hour:editingItem.hour,minute:editingItem.minute,day:editingItem.day,days:editingItem.days,continuous:!!editingItem.continuous}
      : (parseRoutine(input)||{hour:9,minute:0,day:null,goal:input||'',continuous:false})

    const form=el('div','','routineForm')
    let activePreset=''

    // Initial schedule state
    const initialSched=editingItem
      ? inferFreq(editingItem)
      : spec.intervalHours?{freq:'interval',days:[...WORKDAYS],intervalHours:spec.intervalHours}:spec.days?inferFreq(spec):(spec.day!==null&&spec.day!==undefined?{freq:'custom',days:[spec.day]}:{freq:'daily',days:[...WORKDAYS]})
    let freq=initialSched.freq
    let intervalHours=initialSched.intervalHours||4
    let selectedDays=new Set(initialSched.days)
    let aiOn=editingItem?!!editingItem.token:!!spec.continuous
    let customModelToken=editingItem?.customToken?editingItem.token:''
    let compareLast=editingItem?editingItem.compareLast!==false:true
    let pushToDiscussion=!!editingItem?.pushToDiscussion

    // 1. Presets strip (only when creating)
    const presetButtons=[]
    if(!editingItem){
      const presetWrap=el('div','','routinePresetsWrap')
      presetWrap.append(el('span','快捷场景模板','routineFieldLabel'))
      const presetsRow=el('div','','routinePresets')
      for(const p of PRESETS){
        const chip=el('button','','routinePresetChip')
        chip.type='button'
        chip.append(el('strong',p.title),el('small',p.sub))
        chip.onclick=()=>{
          activePreset=p.id
          goal.value=p.goal
          freq=p.freq
          selectedDays=new Set(p.days)
          time.value=p.time
          aiOn=p.ai
          compareLast=p.compareLast
          limit.value=String(p.limit)
          budget.value=String(p.budget)
          syncFormState()
          goal.focus()
        }
        presetButtons.push([p.id,chip])
        presetsRow.append(chip)
      }
      presetWrap.append(presetsRow)
      form.append(presetWrap)
    }

    // 2. Goal field
    const goalWrap=el('div','','routineField')
    goalWrap.append(el('span','巡检目标','routineFieldLabel'))
    const goal=el('textarea','','routineGoalInput')
    goal.value=spec.goal||''
    goal.maxLength=500
    goal.rows=2
    goal.placeholder='例如：梳理本周新开或更新的 PR 和 Issue，标出紧急项'
    goal.setAttribute('aria-label','巡检目标')
    goalWrap.append(goal)

    // 3. Schedule block: Frequency 3-way segmented + Time + TZ + Custom 7-day strip
    const schedCard=el('div','','routineSchedCard')
    const schedTop=el('div','','routineSchedTop')

    const freqWrap=el('div','','routineField')
    freqWrap.append(el('span','频率','routineFieldLabel'))
    const freqSeg=el('div','','routineFreqSeg')
    const freqBtns=[]
    for(const [id,label] of [['daily','每天'],['workdays','工作日'],['interval','按小时'],['custom','自定义']]){
      const b=el('button',label,'routineFreqBtn')
      b.type='button'
      b.onclick=()=>{
        freq=id
        if(id==='workdays')selectedDays=new Set(WORKDAYS)
        else if(id==='custom'&&!selectedDays.size)selectedDays=new Set([1])
        syncFormState()
      }
      freqBtns.push([id,b])
      freqSeg.append(b)
    }
    freqWrap.append(freqSeg)

    const timeWrap=el('div','','routineField routineTimeField')
    timeWrap.append(el('span','时间','routineFieldLabel'))
    const timeRow=el('div','','routineTimeRow')
    const time=el('input','','routineInput')
    time.type='time'
    time.value=[spec.hour??9,spec.minute??0].map(n=>String(n).padStart(2,'0')).join(':')
    const tz=el('span',timezoneLabel(),'routineTzBadge')
    timeRow.append(time,tz)
    timeWrap.append(timeRow)

    schedTop.append(freqWrap,timeWrap)
    schedCard.append(schedTop)

    const weekRow=el('div','','routineWeekRow')
    weekRow.append(el('span','重复日','routineWeekLabel'))
    const weekStrip=el('div','','routineWeekStrip')
    const dayBtns=[]
    for(const d of weekOrder){
      const b=el('button',units[d],'routineDayPill')
      b.type='button'
      b.title='每周'+units[d]
      b.onclick=()=>{
        if(selectedDays.has(d)){
          if(selectedDays.size<=1)return
          selectedDays.delete(d)
        }else selectedDays.add(d)
        syncFormState()
      }
      dayBtns.push([d,b])
      weekStrip.append(b)
    }
    weekRow.append(weekStrip)
    const intervalRow=el('div','','routineWeekRow')
    intervalRow.append(el('span','间隔周期','routineWeekLabel'))
    const intervalStrip=el('div','','routineWeekStrip')
    const intervalBtns=[]
    for(const h of INTERVAL_HOURS){
      const b=el('button',`每 ${h} 小时`,'routineDayPill')
      b.type='button'
      b.onclick=()=>{intervalHours=h;syncFormState()}
      intervalBtns.push([h,b])
      intervalStrip.append(b)
    }
    intervalRow.append(intervalStrip)
    schedCard.append(weekRow,intervalRow)

    // 4. AI read-only review switch & collapsible panel
    const aiCard=el('div','','routineAiCard')
    const aiRow=el('div','','routineToggleRow')
    const aiCopy=el('div','','routineToggleCopy')
    const aiTitle=el('strong','使用 AI 只读复核')
    const aiSub=el('small','')
    aiCopy.append(aiTitle,aiSub)
    const aiSwitch=el('button','','fastSwitch')
    aiSwitch.type='button'
    aiSwitch.setAttribute('role','switch')
    aiRow.append(aiCopy,aiSwitch)
    aiCard.append(aiRow)

    const aiPanel=el('div','','routineAiPanel')

    // 4a. Execution Model picker row
    const modelField=el('div','','routineField')
    modelField.append(el('span','复核模型','routineFieldLabel'))
    const modelRow=el('div','','routineModelRow')
    const modelBtn=el('button','','routineModelBtn')
    modelBtn.type='button'
    const modelBtnLabel=el('span','','routineModelBtnLabel')
    modelBtn.append(icon('sparkle',14),modelBtnLabel,icon('down',13))
    const modelReset=el('button','','routineModelReset')
    modelReset.type='button'
    modelReset.title='恢复默认按额度自动择优'
    modelReset.setAttribute('aria-label','恢复默认模型')
    modelReset.append(icon('close',12))
    modelReset.onclick=(e)=>{e.stopPropagation();customModelToken='';syncFormState()}
    modelBtn.onclick=()=>{
      if(openModelPicker){
        openModelPicker({
          anchor:modelBtn,
          currentToken:customModelToken,
          title:'选择只读复核模型',
          onSelect:(tok)=>{customModelToken=String(tok||'').trim();syncFormState()},
        })
      }
    }
    modelRow.append(modelBtn,modelReset)
    modelField.append(modelRow)

    // 4b. Context comparison mode
    const cmpField=el('div','','routineField')
    cmpField.append(el('span','报告上下文','routineFieldLabel'))
    const cmpSeg=el('div','','routineFreqSeg routineCmpSeg')
    const cmpYes=el('button','对比上次变化','routineFreqBtn')
    cmpYes.type='button'
    cmpYes.onclick=()=>{compareLast=true;syncFormState()}
    const cmpNo=el('button','每次全新检查','routineFreqBtn')
    cmpNo.type='button'
    cmpNo.onclick=()=>{compareLast=false;syncFormState()}
    cmpSeg.append(cmpYes,cmpNo)
    cmpField.append(cmpSeg)

    // 4c. Budget field
    const budgetField=el('div','','routineField')
    budgetField.append(el('span','Token 预算','routineFieldLabel'))
    const budget=el('input','','routineInput')
    budget.type='number';budget.value=String(editingItem?.budget||30000);budget.min=1000;budget.max=500000;budget.step=5000
    budgetField.append(budget)

    // Limit field (always visible, paired cleanly with budget when AI on)
    const limitField=el('div','','routineField')
    limitField.append(el('span','最多次数','routineFieldLabel'))
    const limit=el('input','','routineInput')
    limit.type='number';limit.min=1;limit.max=30;limit.value=String(editingItem?.limit||7)
    limitField.append(limit)

    const aiTopGrid=el('div','','routineTwoCol')
    aiTopGrid.append(modelField,cmpField)
    const limitsGrid=el('div','','routineTwoCol')
    limitsGrid.append(limitField,budgetField)

    aiPanel.append(aiTopGrid)
    aiCard.append(aiPanel)

    let skipMissed=!!editingItem?.skipMissed
    const skipCard=el('div','','routineAiCard routineSkipCard')
    const skipRow=el('div','','routineToggleRow')
    const skipCopy=el('div','','routineToggleCopy')
    skipCopy.append(
      el('strong','错过超 12 小时跳过本次'),
      el('small','休眠错过太久时自动顺延至下个周期，避免唤醒后扎堆补检'),
    )
    const skipSwitch=el('button','','fastSwitch')
    skipSwitch.type='button'
    skipSwitch.setAttribute('role','switch')
    skipRow.append(skipCopy,skipSwitch)
    skipCard.append(skipRow)

    const pushCard=el('div','','routineAiCard routineSkipCard')
    const pushRow=el('div','','routineToggleRow')
    const pushCopy=el('div','','routineToggleCopy')
    pushCopy.append(
      el('strong','有实质发现时推送到项目对话'),
      el('small','发现异常或新增风险时自动附带摘要卡，支持一键转独立任务修复'),
    )
    const pushSwitch=el('button','','fastSwitch')
    pushSwitch.type='button'
    pushSwitch.setAttribute('role','switch')
    pushRow.append(pushCopy,pushSwitch)
    pushCard.append(pushRow)
    const honestHint=el('p','仅在电脑唤醒且 Fugue 运行时触发；未开启跳过时，错过的时间点将在唤醒后按顺序补检一次','routineHonestHint')

    function syncFormState(){
      for(const [id,chip] of presetButtons)chip.classList.toggle('active',activePreset===id)
      for(const [id,b] of freqBtns){
        b.classList.toggle('active',freq===id)
        b.setAttribute('aria-pressed',String(freq===id))
      }
      weekRow.hidden=freq!=='custom'
      intervalRow.hidden=freq!=='interval'
      timeWrap.hidden=freq==='interval'
      for(const [h,b] of intervalBtns){
        const on=intervalHours===h
        b.classList.toggle('active',on)
        b.setAttribute('aria-pressed',String(on))
      }
      for(const [d,b] of dayBtns){
        const on=selectedDays.has(d)
        b.classList.toggle('active',on)
        b.setAttribute('aria-pressed',String(on))
      }
      aiSwitch.setAttribute('aria-checked',String(aiOn))
      aiSwitch.setAttribute('aria-label',aiOn?'关闭 AI 只读复核':'开启 AI 只读复核')
      aiSub.textContent=aiOn
        ?'采集项目状态 / Git / PR 等只读信息后交由 AI 总结，超预算或连续出错自动暂停'
        :'仅在本地统计清单待办、异常与文件变动，不消耗模型额度'
      aiPanel.hidden=!aiOn
      budgetField.hidden=!aiOn
      limitsGrid.classList.toggle('single',!aiOn)
      if(customModelToken){
        modelBtnLabel.textContent=formatToken?formatToken(customModelToken):customModelToken
        modelReset.hidden=false
      }else{
        modelBtnLabel.textContent='默认按额度自动择优'
        modelReset.hidden=true
      }
      cmpYes.classList.toggle('active',compareLast)
      cmpNo.classList.toggle('active',!compareLast)
      cmpYes.setAttribute('aria-pressed',String(compareLast))
      cmpNo.setAttribute('aria-pressed',String(!compareLast))
      skipSwitch.setAttribute('aria-checked',String(skipMissed))
      skipSwitch.setAttribute('aria-label',skipMissed?'关闭超时跳过':'开启超时跳过')
      pushSwitch.setAttribute('aria-checked',String(pushToDiscussion))
      pushSwitch.setAttribute('aria-label',pushToDiscussion?'关闭推送项目对话':'开启推送项目对话')
    }

    aiSwitch.onclick=(e)=>{e.stopPropagation();aiOn=!aiOn;syncFormState()}
    aiRow.onclick=()=>{aiOn=!aiOn;syncFormState()}
    skipSwitch.onclick=(e)=>{e.stopPropagation();skipMissed=!skipMissed;syncFormState()}
    skipRow.onclick=()=>{skipMissed=!skipMissed;syncFormState()}
    pushSwitch.onclick=(e)=>{e.stopPropagation();pushToDiscussion=!pushToDiscussion;syncFormState()}
    pushRow.onclick=()=>{pushToDiscussion=!pushToDiscussion;syncFormState()}
    syncFormState()

    form.append(goalWrap,schedCard,aiCard,limitsGrid,skipCard,pushCard,honestHint)

    const cancelBtn=btn('取消',()=>document.querySelector('dialog').close(),'textButton')
    cancelBtn.type='button'
    const submitLabel=editingItem?'保存修改':'确认创建'
    const start=btn(submitLabel,async()=>{
      if(!time.value||!goal.value.trim())throw Error('请核对巡检目标和时间')
      const [hour,minute]=freq==='interval'?[0,0]:time.value.split(':').map(Number)
      let day=null,days=null
      if(freq==='workdays')days=[...WORKDAYS]
      else if(freq==='custom')days=[...selectedDays].sort((a,b)=>a-b)
      start.disabled=true
      try{
        const payload={
          root,
          op:editingItem?'edit':'create',
          ...(editingItem?{id:editingItem.id}:{}),
          goal:goal.value.trim(),
          day,
          days,
          intervalHours:freq==='interval'?intervalHours:null,
          hour,
          minute,
          ai:aiOn,
          modelToken:aiOn?customModelToken:'',
          compareLast,
          skipMissed,
          pushToDiscussion,
          continuous:editingItem?!!editingItem.continuous:false,
          limit:+limit.value,
          budget:+budget.value,
        }
        await api('routine',payload)
        if(fromQuick&&current()?.root===root)clear()
        document.querySelector('dialog').close()
        await sync()
      }finally{start.disabled=false}
    },'primary')
    start.type='button'
    modal(editingItem?'编辑定时任务':'新建定时任务',form,dialogActions(start,cancelBtn))
  }

  function create(input,fromQuick=true){
    openEditor({input,fromQuick})
  }

  function edit(item,targetRoot){
    openEditor({editingItem:item,targetRoot})
  }

  function openReport(itemId,targetRoot){
    const lookup=()=>{
      const st=current()
      if(!st)return null
      if(st.root===targetRoot)return (st.routines||[]).find(x=>x.id===itemId)||null
      for(const g of st.allRoutines||[]){
        if(g.root===targetRoot)return (g.items||[]).find(x=>x.id===itemId)||null
      }
      return null
    }
    const item=lookup()
    if(!item)return

    let selectedIdx=0
    const wrap=el('div','','routineReportModal')
    wrap.dataset.id=itemId
    wrap.dataset.root=targetRoot

    // Top bar
    const topBar=el('div','','routineReportBar')
    const meta=el('div','','routineReportMeta')
    const cyclePill=el('span',formatRoutineCycle(item),'routineMetaPill')
    const modeText=item.token
      ?(item.customToken&&formatToken?formatToken(item.token):'AI 只读复核')
      :'本地只读'
    const modePill=el('span',modeText,'routineMetaPill')
    const quotaText=item.token
      ?`${item.count}/${item.limit} 次 · ${item.used.toLocaleString()}/${item.budget.toLocaleString()} tok`
      :`${item.count}/${item.limit} 次`
    meta.append(cyclePill,modePill,el('small',quotaText,'routineMetaStat'))

    const topActs=el('div','','routineReportActs')
    const exhausted=item.unknown||item.count>=item.limit||item.used>=item.budget
    if(exhausted){
      const renewBtn=btn('续期重置',async()=>{
        renewBtn.disabled=true
        await api('routine',{root:targetRoot,op:'renew',id:item.id})
        await sync()
        openReport(item.id,targetRoot)
      },'routineActBtn primary','清空本周期次数与用量计数并恢复巡检（保留历史报告）')
      renewBtn.type='button'
      topActs.append(renewBtn)
    }else{
      const runNow=btn('',async()=>{
        runNow.disabled=true
        await api('routine',{root:targetRoot,op:'now',id:item.id})
        await sync()
        openReport(item.id,targetRoot)
      },'routineActBtn','立即运行一次')
      runNow.type='button'
      runNow.disabled=!!item.running
      runAction(runNow,item.running?'运行中…':'立即运行',!!item.running)
      topActs.append(runNow)
    }
    const editBtn=btn('',()=>{
      document.querySelector('dialog').close()
      edit(item,targetRoot)
    },'routineActBtn','编辑巡检配置')
    editBtn.type='button'
    editBtn.append(icon('edit',13),el('span','编辑'))
    topActs.append(editBtn)
    if(!exhausted){
      const toggleBtn=btn(item.paused?'恢复':'暂停',async()=>{
        await api('routine',{root:targetRoot,op:item.paused?'resume':'pause',id:item.id})
        await sync()
        openReport(item.id,targetRoot)
      },'routineActBtn')
      toggleBtn.type='button'
      topActs.append(toggleBtn)
    }
    topBar.append(meta,topActs)
    wrap.append(topBar)

    const history=item.history||[]
    if(!history.length){
      const empty=el('div','','routineReportEmpty')
      empty.append(
        icon('schedule',22),
        el('strong','还没有巡检报告'),
        el('small',item.running?'正在执行首次巡检，稍后自动展示…':'下次巡检时间：'+relativeStamp(item.next)+' · 也可以点击上方「立即运行」'),
      )
      wrap.append(empty)
    }else{
      const split=el('div','','routineReportSplit')
      const dateCol=el('div','','routineDateList')
      const bodyCol=el('div','','routineReportBody')

      function renderSelected(){
        dateCol.replaceChildren()
        for(let i=0;i<history.length;i++){
          const r=history[i]
          const row=el('button','','routineDateItem'+(i===selectedIdx?' active':''))
          row.type='button'
          const dotClass=r.status==='检查失败'?'err':(r.status==='已中止'?'warn':'ok')
          const top=el('div','','routineDateTop')
          top.append(el('span','','routineStatusDot '+dotClass),el('strong',relativeStamp(r.time)))
          const sub=el('small',r.status+(r.tokens!=null?' · '+r.tokens.toLocaleString()+' tok':''))
          row.append(top,sub)
          row.onclick=()=>{selectedIdx=i;renderSelected()}
          dateCol.append(row)
        }

        const entry=history[selectedIdx]||history[0]
        bodyCol.replaceChildren()
        const head=el('div','','routineReportEntryHead')
        const fullTime=new Date(entry.time).toLocaleString('zh-CN',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
        const badgeCls=entry.status==='检查失败'?'err':entry.status.includes('达成')?'ok':''
        head.append(
          el('span',fullTime,'routineReportTime'),
          el('span',entry.status,'routineEntryBadge '+badgeCls),
        )
        if(entry.tokens!=null)head.append(el('small',entry.tokens.toLocaleString()+' tokens','routineReportTok'))
        const copyBtn=btn('',async()=>{
          try{
            await navigator.clipboard.writeText(entry.text||'')
            report('已复制巡检报告')
          }catch{}
        },'routineActIcon','复制报告')
        copyBtn.type='button'
        copyBtn.append(icon('copy',13))
        head.append(copyBtn)

        const scroll=el('div','','routineReportScroll')
        if(/^GOAL_MET(?:\r?\n|$)/.test(entry.text||'')){
          const met=el('div','','routineGoalMetBanner')
          met.append(icon('passed',14),el('span','模型判定目标已达成（请核对下方证据后确认）'))
          scroll.append(met)
        }
        scroll.append(renderReportMarkdown(entry.text))

        const ctaBar=el('div','','routineReportCta')
        const dispatch=btn('',()=>{
          document.querySelector('dialog').close()
          continueWith(item.goal,entry.text)
        },'primary')
        dispatch.type='button'
        dispatch.append(icon('sparkle',14),el('span','基于此报告派发任务'))
        ctaBar.append(dispatch)

        bodyCol.append(head,scroll,ctaBar)
      }

      renderSelected()
      split.append(dateCol,bodyCol)
      wrap.append(split)
    }

    const closeBtn=btn('关闭',()=>document.querySelector('dialog').close(),'textButton')
    closeBtn.type='button'
    modal(item.goal,wrap,dialogActions(closeBtn))
  }

  function render(state){
    // The first report may arrive while its empty view is already open.
    const waiting=document.querySelector('dialog[open] .routineReportModal:has(.routineReportEmpty)')
    if(waiting){
      const {id,root}=waiting.dataset
      const rows=state.root===root?state.routines:state.allRoutines?.find(group=>group.root===root)?.items
      if(rows?.some(item=>item.id===id&&item.history?.length))openReport(id,root)
    }
    if(!container)return
    const rows=state.routines||[],root=state.root,key=JSON.stringify([root,rows])
    if(key===shown)return
    shown=key
    container.replaceChildren()
    for(const item of rows){
      const card=el('article','','routineCard'+(item.paused?' paused':'')+(item.running?' running':''))
      card.dataset.id=item.id
      card.tabIndex=0
      card.setAttribute('role','button')
      card.setAttribute('aria-label','查看定时任务报告：'+item.goal)
      card.onclick=()=>openReport(item.id,root)
      card.onkeydown=(e)=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openReport(item.id,root)}}

      const head=el('div','','routineCardHead')
      const cycle=formatRoutineCycle(item)
      const exhausted=item.unknown||item.count>=item.limit||item.used>=item.budget
      const latest=item.history?.[0]

      const scheduleIcon=icon('schedule',17)
      scheduleIcon.classList.add('routineCardIcon')
      const title=el('strong',item.goal,'routineCardTitle')
      title.title=item.goal
      const cyclePill=el('span',cycle,'routineCardCycle')

      let statusLabel='',statusTone=''
      if(item.running){statusLabel='巡检中…';statusTone='live'}
      else if(item.unknown){statusLabel='缺少用量';statusTone='warn'}
      else if(item.count>=item.limit){statusLabel='次数已满';statusTone='warn'}
      else if(item.used>=item.budget){statusLabel='预算已用完';statusTone='warn'}
      else if(item.paused){statusLabel='已暂停';statusTone='muted'}
      else if(latest?.status==='检查失败'){statusLabel='上次失败';statusTone='err'}
      else if(latest){statusLabel=relativeStamp(latest.time);statusTone='ok'}
      else {statusLabel='待运行';statusTone='muted'}
      const statusPill=el('span',statusLabel,'routineCardStatus '+statusTone)
      statusPill.title=item.paused?cycle:'下次巡检 '+relativeStamp(item.next)

      const acts=el('div','','routineCardActs')
      const actBtn=(titleText,cls,icName,fn,disabled=false)=>{
        const b=el('button','',cls)
        b.type='button'
        b.title=titleText
        b.setAttribute('aria-label',titleText)
        b.disabled=disabled
        if(icName==='launch')runAction(b,'',disabled)
        else b.append(icon(icName,13))
        b.onclick=(e)=>{e.stopPropagation();Promise.resolve().then(fn).catch(report)}
        return b
      }
      if(exhausted){
        acts.append(actBtn('续期重置（保留历史报告）','routineCardBtn','refresh',async()=>{
          await api('routine',{op:'renew',id:item.id,root});await sync()
        }))
      }else{
        acts.append(actBtn('立即运行一次','routineCardBtn','launch',async()=>{
          await api('routine',{op:'now',id:item.id,root});await sync()
        },!!item.running))
      }
      acts.append(actBtn('编辑巡检','routineCardBtn','edit',()=>edit(item,root)))
      if(!exhausted){
        acts.append(actBtn(item.paused?'恢复巡检':'暂停巡检','routineCardBtn',item.paused?'play':'paused',async()=>{
          await api('routine',{op:item.paused?'resume':'pause',id:item.id,root});await sync()
        }))
      }
      acts.append(actBtn('移除巡检','routineCardBtn danger','trash',async()=>{
        if(!confirm(translate('移除这项检查和本地检查记录？')))return
        await api('routine',{op:'remove',id:item.id,root});await sync()
      }))

      head.append(scheduleIcon,title,cyclePill,statusPill,acts)

      const foot=el('div','','routineCardFoot')
      let snippet=''
      if(latest){
        const first=String(latest.text||'').split('\n').map(s=>s.trim()).find(Boolean)||''
        snippet=latest.status==='本地巡检'&&first.startsWith('清单待处理')
          ?(first.slice(2).split(' · ').filter(x=>!x.endsWith(' 0 项')).join(' · ')||'暂无待办、异常或文件变动')
          :first.replace(/^GOAL_MET\s*/,'').replace(/^[#*\-\s]+/,'')
      }else{
        snippet='等待首次巡检 · 下次 '+relativeStamp(item.next)
      }
      const countLabel=item.history?.length?`查看 ${item.history.length} 份报告`:'查看详情'
      const openHint=el('span','','routineCardMore')
      openHint.append(el('span',countLabel),icon('right',12))
      foot.append(el('span',snippet,'routineCardSnippet'),openHint)

      card.append(head,foot)
      container.append(card)
    }
  }

  return {render,create,edit,openReport}
}
