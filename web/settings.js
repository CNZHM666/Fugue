import {defaultPreferences} from '/routing.mjs'
import {agentLabel} from './agents.js'
import {setLanguage} from './locale.js'
import {
  SHORTCUT_GROUPS,
  SHORTCUT_MAP,
  FIXED_SHORTCUTS,
  eventToCombo,
  isValidCustomCombo,
  resolveBinding,
  matchesAction,
  formatComboParts,
} from './shortcuts.js'

export function settingsPage({api,sync,report,current,icon,updateSend,playChime,getActiveAgent,getDirect,toggleDirect}){
 const $=s=>document.querySelector(s)
 const page=$('#preferences'),root=document.documentElement
 const el=(tag,cls,text)=>{
   const n=document.createElement(tag)
   if(cls)n.className=cls
   if(text)n.textContent=text
   return n
 }
 const en=()=>root.lang==='en'
 const copy=[]
 function label(node,zh,english){
   copy.push(()=>{node.textContent=en()?english:zh})
   return node
 }
 const text=(tag,zh,english)=>label(el(tag),zh,english)
 const side=el('nav','prefsSide'),main=el('div','prefsMain')
 const back=el('button','prefsBack')
 back.id='settingsBack'
 back.append(icon('back',20),text('span','返回工作区','Back to workspace'))
 back.onclick=()=>show(false)
 side.append(back,text('h1','设置','Settings'))
 page.append(side,main)
 const tabs=new Map()
 function selectTab(key){
   for(const [id,{control,section}] of tabs){
     control.setAttribute('aria-current',id===key?'page':'false')
     section.hidden=id!==key
   }
   main.scrollTop=0
 }
 function tab(id,name,zh,english,scopeZh='',scopeEn=''){
   const control=el('button','prefsTab'),section=el('section','prefsSection')
   control.dataset.tab=id
   section.id='prefs-'+id
   control.setAttribute('aria-controls',section.id)
   control.append(icon(name,17),text('span',zh,english))
   control.onclick=()=>selectTab(id)
   const head=el('div','prefsSectionHead')
   head.append(text('h2',zh,english))
   if(scopeZh){
     const pill=text('span',scopeZh,scopeEn)
     pill.className='prefsScopePill '+(id==='project'?'project':'global')
     head.append(pill)
   }
   section.append(head)
   side.append(control)
   main.append(section)
   tabs.set(id,{control,section})
   return section
 }
 const general=tab('general','settings','常规','General','全局','Global')
 const routing=tab('routing','sparkle','调度与模型','Routing & models','全局默认','Global defaults')
 const project=tab('project','project','当前项目','Current project','仅此项目','This project only')
 const keys=tab('shortcuts','keyboard','快捷键','Keyboard shortcuts','全局','Global')
 function group(parent,zh,english){
   const block=el('div','prefsGroup')
   parent.append(text('h3',zh,english),block)
   return block
 }
 function row(group,zh,english,control,desc,descEn){
   const line=el('div','prefsRow'),left=el('div')
   const title=text('label',zh,english)
   title.htmlFor=control.id
   left.append(title)
   if(desc)left.append(text('small',desc,descEn))
   line.append(left,control)
   group.append(line)
   return line
 }
 function select(id,options){
   const field=el('select')
   field.id=id
   for(const [value,zh,english] of options){
     const opt=text('option',zh,english)
     opt.value=value
     field.add(opt)
   }
   return field
 }
 function syncFavicon(){
   const link=document.getElementById('appFavicon')
   if(!link)return
   const dark=root.dataset.theme==='dark'||(root.dataset.theme==='system'&&matchMedia?.('(prefers-color-scheme: dark)').matches)
   link.href=dark?'/icons/fugue-dark.svg':'/icons/fugue-light.svg'
 }
 syncFavicon()
 matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change',syncFavicon)
 async function appearance(key,value){
   try{
     const next=await api('appearance',{key,value})
     for(const k of ['theme','density','motion'])root.dataset[k]=next[k]
     syncFavicon()
     if(root.lang!==next.language)setLanguage(next.language)
   }catch(err){report(err)}
   refresh()
 }
 const look=group(general,'外观','Appearance')
 const themes=el('div','prefsThemes')
 for(const [key,zh,english] of [['light','浅色','Light'],['dark','深色','Dark'],['system','跟随系统','System']]){
   const button=el('button')
   button.dataset.themeChoice=key
   const preview=el('div','prefsPreview')
   preview.append(el('i'),el('i'),el('i'))
   const title=text('span',zh,english)
   button.append(preview,title,icon('check',14))
   button.onclick=()=>appearance('theme',key)
   themes.append(button)
 }
 look.append(themes)
 const language=select('language',[['zh-CN','简体中文','简体中文'],['en','English','English']])
 row(look,'界面语言','Language',language)
 const habits=group(general,'使用习惯','Preferences')
 const density=select('density',[['regular','标准','Standard'],['compact','紧凑','Compact']])
 row(habits,'任务列表间距','Task list spacing',density)
 const motion=select('motion',[['system','跟随系统','System'],['reduce','减少动态效果','Reduce motion']])
 row(habits,'动画效果','Animations',motion)
 for(const input of [language,density,motion])input.onchange=()=>appearance(input.id,input.value)

 // Shared Dots-style plain-text note card helper (used by Personal instructions & Project instructions)
 function buildPlainNoteCard(host,{textValue,maxLen,placeholder,placeholderEn,helper,helperEn,disabled,onSave}){
   host.replaceChildren()
   host.classList.toggle('isDisabled',!!disabled)
   const topBar=el('div','plainNoteTop')
   const counter=el('span','plainNoteCount')
   topBar.append(counter)
   const area=el('textarea','plainNoteArea')
   area.rows=6
   area.maxLength=maxLen
   area.disabled=!!disabled
   area.value=textValue||''
   area.placeholder=en()?placeholderEn:placeholder
   const foot=el('div','plainNoteFoot')
   const note=el('small','plainNoteHelper',en()?helperEn:helper)
   const actions=el('div','plainNoteActions')
   const cancelBtn=el('button','plainNoteCancel',en()?'Cancel':'取消')
   cancelBtn.type='button'
   const saveBtn=el('button','plainNoteSave',en()?'Save':'保存')
   saveBtn.type='button'
   let baseline=textValue||''
   const syncButtons=()=>{
     const val=area.value
     counter.textContent=`${val.length.toLocaleString()} / ${maxLen.toLocaleString()}`
     const dirty=val.trim()!==baseline.trim()
     cancelBtn.disabled=!dirty||!!disabled
     saveBtn.disabled=!dirty||!!disabled
   }
   area.oninput=syncButtons
   area.onkeydown=e=>{
     if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!saveBtn.disabled){e.preventDefault();saveBtn.click()}
   }
   cancelBtn.onclick=()=>{area.value=baseline;syncButtons()}
   saveBtn.onclick=async()=>{
     saveBtn.disabled=cancelBtn.disabled=true
     try{
       await onSave(area.value)
       baseline=area.value.trim()
       area.value=baseline
       report(en()?'Saved':'已保存')
     }finally{syncButtons()}
   }
   actions.append(cancelBtn,saveBtn)
   foot.append(note,actions)
   host.append(topBar,area,foot)
   syncButtons()
   return {
     syncValue(nextText){
       if(document.activeElement===area&&area.value.trim()!==baseline.trim())return
       baseline=nextText||''
       if(area.value!==baseline)area.value=baseline
       syncButtons()
     }
   }
 }
 let userNoteCtrl=null, userNoteLang=''
 function renderUserPrefs(state){
   const up=state?.userPreferences||{text:'',charBudget:2000}
   const nextText=typeof up.text==='string'?up.text:(up.items||[]).filter(x=>x.enabled!==false).map(x=>x.text).join('\n')
   if(!userNoteCtrl||userNoteLang!==root.lang){
     userNoteLang=root.lang
     userNoteCtrl=buildPlainNoteCard(userPrefsHost,{
       textValue:nextText,
       maxLen:up.charBudget||2000,
       placeholder:'例如：“默认中文先给结论”、“改代码前先给我方案”、“不要擅自提交 Git”、“界面改动兼顾深色模式”',
       placeholderEn:'For example: "Reply concisely", "Share a plan before editing code", "Never run git commit automatically"',
       helper:'这些说明会在所有项目的对话和规划中自动参考，不会越过你的权限和审批设置。',
       helperEn:'Applied automatically across all projects as context. Never overrides permissions or approvals.',
       onSave:async val=>{
         await api('user-preferences',{text:val})
         await sync()
       },
     })
   }else{
     userNoteCtrl.syncValue(nextText)
   }
 }
 const alerts=group(general,'任务完成提醒','Completion notifications')
 const notifyMode=select('notifyMode',[
   ['background','仅切出后台时提醒（推荐）','Only when unfocused (Recommended)'],
   ['always','始终提醒','Always notify'],
   ['off','关闭通知','Off'],
 ])
 row(
   alerts,
   '桌面通知',
   'Desktop notifications',
   notifyMode,
   '任务交付、改动待审阅、需要审批或异常暂停时通知你；同目标多模型并行只合并提醒一次，避免刷屏。',
   'Notify when a task finishes, needs review/approval, or pauses. Multi-model goals send a single summary alert.',
 )
 const soundCtrl=el('div','prefsSoundCtrl')
 const testSound=text('button','试听','Preview')
 testSound.type='button'
 testSound.className='prefsMiniBtn'
 testSound.onclick=()=>playChime?.()
 const notifySound=el('button','prefsSwitch')
 notifySound.id='notifySoundSwitch'
 notifySound.type='button'
 notifySound.setAttribute('role','switch')
 notifySound.setAttribute('aria-checked','true')
 soundCtrl.append(testSound,notifySound)
 row(
   alerts,
   '完成提示音',
   'Completion sound',
   soundCtrl,
   '触发提醒时播放轻柔提示音，点击桌面通知可直接回到对应任务。',
   'Play a gentle chime when notified; click the alert to jump straight to the task.',
 )
 notifyMode.onchange=async()=>{
   try{
     await api('notifications',{mode:notifyMode.value})
     await sync()
     refresh()
   }catch(e){report(e);refresh()}
 }
 notifySound.onclick=async()=>{
   const next=notifySound.getAttribute('aria-checked')!=='true'
   notifySound.disabled=true
   try{
     await api('notifications',{sound:next})
     await sync()
     if(next)playChime?.()
     refresh()
   }catch(e){report(e);refresh()}
   finally{notifySound.disabled=false}
 }
 if (window.fugueDesktop?.update) {
   const about=group(general,'关于 Fugue','About Fugue')
   const check=el('button')
   check.id='checkUpdates'
   let ready=false, busy=false
   const paint=()=>{check.textContent=busy?(ready?(en()?'Restarting…':'正在重启…'):(en()?'Checking for updates…':'检查并下载中…')):ready?(en()?'Restart and update':'重启并更新'):(en()?'Check for updates':'检查更新')}
   copy.push(paint)
   const line=row(about,'当前版本','Current version',check)
   window.fugueDesktop.version().then(v=>line.firstChild.append(el('small','',v))).catch(report)
   check.onclick=async()=>{
     check.disabled=busy=true
     paint()
     try{
       const status=await window.fugueDesktop.update(ready?'install':'check')
       if(status==='latest')report(en()?'Up to date':'已是最新版本')
       if(status==='ready')ready=true
     }catch(error){report(error)}
     finally{busy=check.disabled=false;paint()}
   }
 }
 const routingHint=text('p','以下分工策略、个人说明、模型擅长、额度防线与自动压缩对所有项目生效。','Routing, personal instructions, model strengths, quota guardrails, and compaction apply globally.')
 routingHint.className='prefsProjectName'
 routing.append(routingHint)
 const globalStrategyGroup=group(routing,'分工与额度防线','Allocation & quota guardrails')
 const userPrefsGroup=group(routing,'个人说明','Personal instructions')
 const userPrefsHost=el('div','plainNoteHost')
 userPrefsGroup.append(userPrefsHost)
 const modelStrengthGroup=group(routing,'模型擅长','Model strengths')
 const modelStrengthHost=el('div','modelStrengthPanel')
 modelStrengthGroup.append(modelStrengthHost)
 const globalContextGroup=group(routing,'上下文与并发','Context & concurrency')
 const globalAdvanced=el('details','planningAccess globalAdvancedBlock')
 const globalAdvToggle=el('summary')
 globalAdvToggle.append(text('span','高阶调度参数与账号偏好','Advanced routing & account preferences'),icon('down',14))
 globalAdvanced.append(globalAdvToggle)
 routing.append(globalAdvanced)
 const globalAccountPrefs=el('div','globalAccountPrefs')
 globalAdvanced.append(globalAccountPrefs)

 let modelStrengthKey=''
 function renderModelStrengths(state){
   const profiles=state?.modelProfiles||[]
   const domains=state?.modelDomains||[
     {id:'ui',zh:'界面',en:'UI'},
     {id:'backend',zh:'后端',en:'Backend'},
     {id:'test',zh:'测试',en:'Testing'},
     {id:'docs',zh:'文档',en:'Docs'},
     {id:'review',zh:'复核',en:'Review'},
   ]
   const key=JSON.stringify([profiles,state?.profiles,root.lang])
   if(key===modelStrengthKey)return
   modelStrengthKey=key
   modelStrengthHost.replaceChildren()
   modelStrengthHost.append(
     el('p','msHint',en()
       ?'Highlight what each model is best at — click to turn on or off. Unedited items adapt automatically as you use them.'
       :'点亮标签即可设置模型擅长什么，再点一下取消；未改动的项会随你的使用自动调整。'),
   )
   if(!profiles.length){
     modelStrengthHost.append(el('p','plainNoteEmpty',en()?'Sign in to a CLI to manage model strengths.':'登录任意 CLI 账号后，这里会列出可用模型供你点选擅长方向。'))
     return
   }
   const list=el('div','msList')
   for(const p of profiles){
     const card=el('div','msCard')
     const top=el('div','msCardTop')
     const titleWrap=el('div','msCardTitle')
     titleWrap.append(
       el('strong','',p.model),
       el('span','msAgentTag',state?.profiles?.[p.agent]?.label||agentLabel(p.agent)),
       el('span','msInlineStatus',p.sampleCount>0
         ?(en()?`${p.wins}/${p.sampleCount} passed`:`最近 ${p.sampleCount} 次，${p.wins} 次通过`)
         :p.hasManual?(en()?'Custom':'已自定义'):(en()?'Default':'默认推荐')),
     )
     top.append(titleWrap)
     if(p.hasManual){
       const resetOne=el('button','msResetOne',en()?'Reset':'恢复默认')
       resetOne.type='button'
       resetOne.onclick=async()=>{
         modelStrengthKey=''
         await savePreferences({modelStrength:{key:p.key,reset:true}})
       }
       top.append(resetOne)
     }
     card.append(top)

     const tags=el('div','msTagRow')
     for(const dom of domains){
       const info=p.domains?.[dom.id]||{status:'auto',effective:'neutral',detail:''}
       const lit=info.effective==='strong'
       const tagBtn=el('button','msTag'+(lit?' on':''),en()?dom.en:dom.zh)
       tagBtn.type='button'
       tagBtn.setAttribute('aria-pressed',String(lit))
       if(dom.id==='review'&&!p.canReview){
         tagBtn.disabled=true
         tagBtn.title=en()?'This CLI does not support read-only review':'当前 CLI 不支持只读复核'
       }else{
         tagBtn.title=info.detail||(lit?'当前已设为擅长，点击取消':'点击设为擅长')
         tagBtn.onclick=async()=>{
           const curPrefer=domains.filter(d=>p.domains?.[d.id]?.status==='prefer').map(d=>d.id)
           const curAvoid=domains.filter(d=>p.domains?.[d.id]?.status==='avoid').map(d=>d.id)
           const nextPrefer=curPrefer.filter(x=>x!==dom.id)
           const nextAvoid=curAvoid.filter(x=>x!==dom.id)
           if(lit){
             // Turning OFF a lit tag: mark avoid so default/learned prior doesn't immediately re-light it
             nextAvoid.push(dom.id)
           }else{
             // Turning ON an unlit tag
             nextPrefer.push(dom.id)
           }
           modelStrengthKey=''
           await savePreferences({modelStrength:{key:p.key,prefer:nextPrefer,avoid:nextAvoid,note:p.note||''}})
         }
       }
       tags.append(tagBtn)
     }
     card.append(tags)
     list.append(card)
   }
   modelStrengthHost.append(list)
   const learnedTotal=profiles.reduce((n,p)=>n+(p.sampleCount||0),0)
   if(learnedTotal>0){
     const foot=el('div','msFoot')
     foot.append(el('small','',en()?`${learnedTotal} recent runs used for auto-matching.`:`已参考最近 ${learnedTotal} 次任务表现自动调整。`))
     const forgetBtn=el('button','prefsMiniBtn',en()?'Clear history':'清空学习记录')
     forgetBtn.type='button'
     forgetBtn.onclick=async()=>{
       modelStrengthKey=''
       await savePreferences({forget:true})
       report(en()?'Learning history cleared':'已清空历史学习记录')
     }
     foot.append(forgetBtn)
     modelStrengthHost.append(foot)
   }
 }

 const projectBanner=el('div','prefsProjectBanner')
 const projectBadge=el('strong','prefsProjectTitle')
 const projectName=el('p','prefsProjectName')
 projectBanner.append(projectBadge,projectName)
 project.append(projectBanner)

 // Dots-style single plain-text project instructions card (saved to project FUGUE.md)
 const projConvGroup=group(project,'项目说明','Project instructions')
 const projConvHost=el('div','plainNoteHost')
 projConvGroup.append(projConvHost)
 let projNoteCtrl=null, projNoteKey=''
 function renderProjConv(state){
   const pc=state?.projectConventions||{text:'',charBudget:4000,file:'FUGUE.md'}
   const nextText=typeof pc.text==='string'?pc.text:(pc.items||[]).map(x=>x.text).join('\n')
   const external=(state?.projectRules||[]).filter(f=>f.name!=='FUGUE.md').map(f=>f.name)
   const extHint=external.length?(en()?` Also reading ${external.join(', ')}.`:` 同时已自动参考 ${external.join('、')}。`):''
   const structuralKey=JSON.stringify([state?.root,state?.listed,external,root.lang])
   if(!projNoteCtrl||projNoteKey!==structuralKey){
     projNoteKey=structuralKey
     projNoteCtrl=buildPlainNoteCard(projConvHost,{
       textValue:nextText,
       maxLen:pc.charBudget||4000,
       placeholder:'例如：“保持现有目录和代码风格”、“修改配置时兼容旧版本数据”、“改完跑一遍单元测试”',
       placeholderEn:'For example: "Follow existing code style", "Keep config backward compatible", "Run tests after edits"',
       helper:`仅对当前项目生效，保存在项目目录 FUGUE.md。${extHint}`,
       helperEn:`Applies to this project only, saved in FUGUE.md.${extHint}`,
       disabled:!state?.listed,
       onSave:async val=>{
         const rootDir=current()?.root
         if(!rootDir)return
         await api('project-conventions',{root:rootDir,text:val})
         await sync()
       },
     })
   }else{
     projNoteCtrl.syncValue(nextText)
   }
 }
 const models=group(project,'项目模型与账号边界','Project model & account scope')
 function action(id,zh,english){
   const b=text('button',zh,english)
   b.id=id
   return b
 }
 const agent=el('button')
 agent.id='projectAgent'
 row(models,'项目默认模型','Project default model',agent,'仅覆盖当前项目的默认执行模型。','Overrides the default execution model for this project only.')
 row(models,'CLI 与账号','CLI & accounts',action('agentCheck','管理','Manage'),'查看或登录全局 CLI 账号与额度池。','Manage global CLI accounts and quota pools.')
 const pool=el('details','projectPool')
 pool.append(text('summary','允许访问本项目的调度账号','Accounts allowed for this project'))
 const members=el('div')
 pool.append(members)
 models.append(pool)
 let poolKey='', globalPrefKey=''
 function renderGlobalAccountPrefs(state){
   if(!state?.agents?.length)return
   const ids=state.agents.filter(id=>state.availableAgents?.includes(id)||id===state.routingOwner)
   const pref=state.scheduling?.preferences||{}
   const key=JSON.stringify([ids,state.profiles,root.lang,pref.accounts,pref.models,state.modelOptions])
   if(key===globalPrefKey)return
   globalPrefKey=key
   globalAccountPrefs.replaceChildren()
   const head=text('small','账号优先级与偏好模型为全局设置，在所有项目的智能分工中生效。','Account priority and preferred model apply globally across all projects.')
   head.className='prefsSubHint'
   globalAccountPrefs.append(head)
   for(const id of ids){
     const member=el('div','routingMember')
     member.append(el('span','routingMemberName',state.profiles?.[id]?.label||agentLabel(id)))
     const priority=el('select')
     priority.setAttribute('aria-label',(state.profiles?.[id]?.label||agentLabel(id))+(en()?' priority':' 调度优先级'))
     for(const [k,zh,english] of [['normal','正常参与','Normal'],['preferred','优先使用','Preferred'],['backup','仅作备用','Backup only']])priority.add(new Option(en()?english:zh,k))
     priority.value=pref.accounts?.[id]||'normal'
     priority.onchange=()=>savePreferences({account:{id,priority:priority.value}})
     member.append(priority)
     const list=state.modelOptions?.[id]?.models||[]
     if(list.length){
       const model=el('select')
       model.setAttribute('aria-label',(state.profiles?.[id]?.label||agentLabel(id))+(en()?' preferred model':' 偏好模型'))
       model.add(new Option(en()?'Automatic':'不指定偏好',''))
       for(const m of list)model.add(new Option(m.label||m.id,m.id))
       model.value=pref.models?.[id]||''
       if(model.selectedIndex<0)model.selectedIndex=0
       model.onchange=()=>savePreferences({model:{id,model:model.value}})
       member.append(model)
     }
     globalAccountPrefs.append(member)
   }
 }
 function renderPool(state){
   renderGlobalAccountPrefs(state)
   if(!state?.root)return
   const owner=state.routingOwner
   const enabled=new Set([owner,...(state.scheduling?.pool||[])])
   const ids=state.agents.filter(id=>enabled.has(id)||state.availableAgents.includes(id))
   const key=JSON.stringify([state.root,owner,ids,[...enabled],state.profiles,root.lang])
   if(key===poolKey)return
   poolKey=key
   members.replaceChildren()
   const hint=text('small','仅控制哪些账号可以读取本项目代码参与自动分工；账号优先级请在「调度与模型」中全局调整。','Controls which accounts can access this project. Adjust global priorities in Routing & models.')
   hint.className='prefsSubHint'
   members.append(hint)
   for(const id of ids){
     const line=el('label','projectPoolMember'),tick=el('input')
     tick.type='checkbox'
     tick.checked=enabled.has(id)
     tick.disabled=id===owner
     line.append(tick,el('span','',state.profiles?.[id]?.label||agentLabel(id)))
     if(id===owner)line.append(text('small','项目主账号','Project owner'))
     members.append(line)
     tick.onchange=async()=>{
       members.inert=true
       try{
         await api('routing-member',{root:state.root,agent:id,enabled:tick.checked})
         await sync()
       }catch(error){tick.checked=!tick.checked;report(error)}
       finally{members.inert=false}
     }
   }
 }
 const strategy=select('settingsStrategy',[['balanced','均衡','Balanced'],['economy','节省额度','Economy'],['quality','优先质量','Quality first'],['speed','优先速度','Speed first']])
 const strategyRow=row(globalStrategyGroup,'智能分工','Task allocation',strategy,'默认策略对所有项目生效，草稿可单独调整。','Default for all projects. Override in a draft.')
 const custom=el('details','routingPrefs')
 const customSummary=text('span','自定义权重偏好','Custom routing weights')
 const customToggle=el('summary')
 customToggle.append(customSummary,icon('down',14))
 custom.append(customToggle)
 globalAdvanced.append(custom)
 const fields={}
 async function savePreferences(patch){
   members.inert=custom.inert=globalAccountPrefs.inert=true
   try{
     await api('dispatch-preferences',{patch})
     await sync()
     document.querySelector('#planDesk')?.onresources?.()
   }catch(error){poolKey='';globalPrefKey='';renderPool(current());restorePreferenceFields(current());report(error)}
   finally{members.inert=custom.inert=globalAccountPrefs.inert=false}
 }
 function restorePreferenceFields(state){
   const values={...defaultPreferences,...state?.scheduling?.preferences}
   for(const [k,field] of Object.entries(fields))field.value=String(values[k])
 }
 for(const [key,zh,english] of [['quality','交付质量','Quality'],['cost','节省额度','Quota savings'],['speed','执行速度','Speed'],['continuity','上下文延续','Context continuity'],['expiring','优先使用即将重置的额度','Use expiring quota first'],['history','参考历史表现','Learn from task history']]){
   const toggle=typeof defaultPreferences[key]==='boolean'
   const control=fields[key]=select('routing-'+key,toggle?[['true','开启','On'],['false','关闭','Off']]:[['0','较低','Lower'],['1','标准','Normal'],['2','较高','Higher']])
   row(custom,zh,english,control)
   control.onchange=()=>savePreferences({[key]:toggle?control.value==='true':Number(control.value)})
 }
 const forget=action('routingForget','重新学习','Start fresh')
 row(custom,'历史样本','Historical samples',forget,'仅从现在起学习，保留任务和用量记录。','Ignore older samples without deleting task records.')
 forget.onclick=()=>savePreferences({forget:true})
 const reset=action('routingReset','恢复默认','Reset')
 row(custom,'调度偏好','Routing preferences',reset,'包括账号优先级和偏好模型，不改变接力权限。','Includes account and model preferences. Relay permissions are unchanged.')
 reset.onclick=()=>savePreferences({reset:true})
 const reserve=select('settingsReserve',[['0','不预留','None'],['5','5%','5%'],['10','10%','10%'],['20','20%','20%']])
 row(globalStrategyGroup,'预留额度','Quota reserve',reserve,'全局生效。自动调度会跳过额度未知或达到预留线的账号。','Global. Auto scheduling skips accounts with unknown quota or at the reserve threshold.')
 const policy=select('settingsPolicy',[['complex','仅复杂任务','Complex tasks only'],['manual','仅手动指定','Manual only'],['never','禁止使用','Never'],['allow','允许自动选择','Allow automatic selection']])
 row(globalStrategyGroup,'高消耗模型','High-cost models',policy,'全局生效，控制高消耗旗舰模型的使用底线。','Global guardrail for high-cost flagship models.')
 function quotaSwitch(id,zh,english,desc,descEn){
   const control=el('button','prefsSwitch')
   control.type='button'
   control.id=id
   control.setAttribute('role','switch')
   control.setAttribute('aria-checked','true')
   row(globalStrategyGroup,zh,english,control,desc,descEn)
   return control
 }
 const failover=quotaSwitch('settingsFailover','额度不足时自动接力','Switch accounts on quota exhaustion',
   '全局生效。在「用量与额度」的账号菜单中选择接力账号。','Global. Manage backup accounts in Usage.')
 const resume=quotaSwitch('settingsAutoResume','额度恢复后自动继续','Resume when quota returns',
   '全局生效。可在任务卡片上取消单次等待。','Global. Cancel individual waits on the task card.')
 for(const control of [failover,resume])control.onclick=async()=>{
   const checked=button=>{
     const on=button.getAttribute('aria-checked')==='true'
     return button===control?!on:on
   }
   const mode=checked(failover)?(checked(resume)?'pool-wait':'auto'):(checked(resume)?'wait':'pause')
   failover.disabled=resume.disabled=true
   try{
     await api('planning-policy',{failover:mode})
     await sync()
     updateSend()
   }catch(e){report(e);refresh()}
   finally{failover.disabled=resume.disabled=false}
 }
 const hoursNotice=text('p','旧项目的恢复时段不同，已暂停自动继续。请先选择统一时段，再开启自动继续。','Different project hours were found. Choose shared hours before enabling auto-resume.')
 hoursNotice.hidden=true
 globalStrategyGroup.append(hoursNotice)
 const advancedResume=el('details','planningAccess quotaAdvanced')
 const advancedTitle=el('summary')
 advancedTitle.append(text('span','自动继续时段','Resume hours'),icon('right',14))
 advancedResume.append(advancedTitle)
 globalStrategyGroup.append(advancedResume)
 const hours=el('div','resumeHours')
 hours.id='resumeHours'
 const clocks=['开始','结束'].map((name,i)=>{
   const input=el('input')
   input.type='time'
   input.setAttribute('aria-label',en()?(i?'End':'Start'):name)
   input.onchange=async()=>{
     if(clocks.some(x=>!x.value))return refresh()
     try{
       await api('planning-policy',{resumeHours:clocks[0].value===clocks[1].value?'':clocks.map(x=>x.value).join('-')})
       await sync()
     }catch(e){report(e);refresh()}
   }
   return input
 })
 hours.append(clocks[0],' – ',clocks[1])
 row(advancedResume,'允许自动继续时段','Resume hours',hours,'所有项目共用本机时间，起止相同表示全天。','Local time. Equal times allow all day. Applies after restart too.')
 const concurrency=select('settingsConcurrency',[['1','1（强制串行）','1 (Serial only)'],['2','2 路并行（默认）','2 parallel (default)'],['3','3 路并行','3 parallel'],['4','4 路并行','4 parallel']])
 row(globalContextGroup,'DAG 并行上限','DAG parallel limit',concurrency,'全局默认。不同范围的独立任务可并行。','Global default. Independent tasks can run in parallel.')
 const compactThreshold=select('settingsCompactThreshold',[['0','跟随 CLI 默认','CLI default'],['60','60% 时自动压缩','Auto-compact at 60%'],['75','75% 时自动压缩','Auto-compact at 75%'],['85','85% 时自动压缩','Auto-compact at 85%']])
 row(globalContextGroup,'自动压缩阈值','Auto-compact threshold',compactThreshold,'全局生效。Codex / Claude 走原生阈值，Antigravity 调用原生压缩，其余支持计量的 CLI 轮后自动交接压缩。','Global. Native on Codex/Claude/Antigravity; automatic handoff compaction on other metered CLIs.')
 const maxSubtasks=select('settingsMaxSubtasks',[['0','关闭动态委派 (0)','Disabled (0)'],['2','最多 2 个子任务','Up to 2 subtasks'],['4','最多 4 个子任务','Up to 4 subtasks'],['8','最多 8 个子任务','Up to 8 subtasks']])
 row(globalAdvanced,'总控子任务上限','Max conductor subtasks',maxSubtasks,'仅在目标开启总控动态委派时生效，限制单目标额外派发数量。','Applies only when conductor delegation is enabled on a goal.')
 const subtaskTokens=select('settingsSubtaskTokens',[['0','不设 Token 阈值','No token cap'],['50000','50k Tokens','50k tokens'],['150000','150k Tokens','150k tokens'],['300000','300k Tokens','300k tokens']])
 row(globalAdvanced,'子任务 Token 阈值','Subtask token cap',subtaskTokens,'超过已上报消耗阈值时暂停继续委派新子任务。','Pauses further subtask dispatch once reported tokens reach this cap.')
 for(const field of [strategy,reserve,policy,concurrency,compactThreshold,maxSubtasks,subtaskTokens])field.onchange=async()=>{
   try{
     if(field===strategy)await api('dispatch-mode',{mode:field.value})
     else if(field===reserve)await api('planning-policy',{reserve:Number(field.value)})
     else if(field===policy)await api('planning-policy',{expensive:field.value})
     else if(field===compactThreshold)await api('planning-policy',{compactThreshold:Number(field.value)})
     else if(field===maxSubtasks)await api('planning-policy',{maxSubtasks:Number(field.value)})
     else if(field===subtaskTokens)await api('planning-policy',{subtaskTokens:Number(field.value)})
     else await api('planning-policy',{concurrency:Number(field.value)})
     await sync()
     updateSend()
   }catch(e){report(e);refresh()}
 }
 const run=group(project,'任务执行','Execution')
 const storage=select('planStorage',[['project','同步 PLAN.md','Sync PLAN.md'],['local','仅本地','Local only']])
 row(run,'任务记录','Task records',storage,'仅本地时保存在 .agent-runs，保留原文件。切回同步将写入当前任务列表。','Local mode keeps the original file. Switching back writes the current task list.')
 storage.onchange=async()=>{
   const state=current()
   storage.disabled=true
   try{
     await api('plan-storage',{root:state.root,local:storage.value==='local',revision:state.plan.revision})
     await sync()
   }catch(error){report(error);refresh()}finally{storage.disabled=false}
 }
 const planningAccess=el('details','planningAccess')
 planningAccess.append(el('summary','',en()?'Advanced permissions':'高级权限'),el('p','',en()?'Planning is read-only. Execution follows task permissions.':'规划只读，执行分工继承任务权限，可单独收紧。'))
 const access=select('agentPermission',[['default','工作区写入','Workspace write'],['auto','智能审批','Auto-approve'],['readonly','只读分析 · 仅下次','Read-only · Next run'],['full','完全访问 · 仅下次','Full access · Next run']])
 const help=el('small')
 row(run,'执行权限','Agent permissions',access).firstChild.append(help)
 let pendingGrant=null
 const permTrigger=$('#permissionTrigger'), permMenu=$('#permissionMenu')
 const permGroups=[
   {zh:'项目默认',en:'Project default',keys:['default','auto']},
   {zh:'仅下次生效',en:'Next run only',keys:['readonly','full']},
 ]
 const permMeta={
   default:{icon:'lock',zh:'工作区写入',en:'Workspace',descZh:'工作区内修改，Codex 联网等操作按需审批',descEn:'Edit in workspace, request approval when needed in Codex'},
   auto:{icon:'shield',zh:'智能审批',en:'Auto-approve',descZh:'由支持的执行工具审批常规操作',descEn:'Auto-approve routine ops'},
   readonly:{icon:'eye',zh:'只读',en:'Read-only',fullZh:'只读分析',fullEn:'Read-only',descZh:'只读不改文件',descEn:'Inspect without edits'},
   full:{icon:'unlock',zh:'完全访问',en:'Full access',descZh:'跨目录与联网 · 需确认',descEn:'Full disk & network'},
 }
 async function applyPermission(mode){
   if(mode==='full'||mode==='readonly'){
     pendingGrant={root:current()?.root||null,mode}
     updatePermission()
     return
   }
   pendingGrant=null
   access.disabled=true
   if(permTrigger)permTrigger.disabled=true
   try{
     await api('permissions',{mode})
     await sync()
   }catch(e){report(e)}
   finally{
     access.disabled=false
     if(permTrigger)permTrigger.disabled=false
     updatePermission()
   }
 }
 function updatePermission(){
   const state=current()
   if(state?.root!==pendingGrant?.root)pendingGrant=null
   const mode=pendingGrant?.mode||state?.permission||'default'
   access.value=mode
   const info=permMeta[mode]||permMeta.default
   help.textContent=en()?info.descEn:info.descZh
   access.dataset.mode=mode
   $('#settingsToggle').toggleAttribute('data-pending-access',pendingGrant?.mode==='full')
   if(permTrigger){
     permTrigger.dataset.mode=mode
     permTrigger.replaceChildren(icon(info.icon,14),el('span','',en()?info.en:info.zh),icon('down',13))
     const titleText=en()?(info.fullEn||info.en):(info.fullZh||info.zh)
     permTrigger.title=(en()?'Agent permissions: ':'执行权限：')+titleText+' · '+(en()?info.descEn:info.descZh)
     permTrigger.setAttribute('aria-label',permTrigger.title)
   }
 }
 if(permTrigger&&permMenu){
   permMenu.ontoggle=()=>permTrigger.setAttribute('aria-expanded',String(permMenu.matches(':popover-open')))
   permTrigger.onclick=()=>{
     if(permMenu.matches(':popover-open'))return permMenu.hidePopover()
     const state=current()
     const savedDefault=state?.permission||'default'
     const tempMode=pendingGrant?.root===state?.root?pendingGrant.mode:null
     const activeAgent=getActiveAgent?.()||state?.routingOwner||state?.agents?.[0]
     const caps=state?.agentCapabilities?.[activeAgent]
     const supported=new Set(caps?.permissions||['default','auto','readonly','full'])
     const defaultMeta=permMeta[savedDefault]||permMeta.default
     permMenu.replaceChildren()

     // 1. This-run mode (never accidentally clobbers saved project default!)
     permMenu.append(el('div','permGroupLabel',en()?'This run':'本次运行权限'))
     const followBtn=el('button','permOption')
     followBtn.type='button'
     followBtn.dataset.mode=savedDefault
     followBtn.setAttribute('aria-pressed',String(!tempMode))
     const followTop=el('div','permOptionHead')
     followTop.append(
       icon(defaultMeta.icon,14),
       el('strong','',(en()?'Project default: ':'跟随项目默认 · ')+(en()?defaultMeta.en:defaultMeta.zh)),
     )
     if(!tempMode)followTop.append(icon('check',14))
     followBtn.append(followTop,el('small','',en()?defaultMeta.descEn:defaultMeta.descZh))
     followBtn.onclick=()=>{
       permMenu.hidePopover()
       pendingGrant=null
       updatePermission()
     }
     permMenu.append(followBtn)

     for(const key of ['readonly','full']){
       const info=permMeta[key]
       const canUse=supported.has(key)
       const item=el('button','permOption')
       item.type='button'
       item.dataset.mode=key
       item.disabled=!canUse
       item.setAttribute('aria-pressed',String(tempMode===key))
       const top=el('div','permOptionHead')
       top.append(icon(info.icon,14),el('strong','',en()?(info.fullEn||info.en)+' (once)':(info.fullZh||info.zh)+' · 仅本次'))
       if(tempMode===key)top.append(icon('check',14))
       const sub=canUse
         ?(en()?info.descEn:info.descZh)
         :(en()?'Not natively supported by this CLI':'当前 CLI 不原生支持此模式')
       item.append(top,el('small','',sub))
       item.onclick=()=>{permMenu.hidePopover();applyPermission(key)}
       permMenu.append(item)
     }

     // 2. Workspace isolation toggle (moved out of hidden Settings accordion!)
     permMenu.append(el('div','permDivider'))
     permMenu.append(el('div','permGroupLabel',en()?'Workspace isolation':'工作区隔离'))
     const isDirect=!!getDirect?.()
     const isoBtn=el('button','permOption'+(isDirect?' directActive':''))
     isoBtn.type='button'
     isoBtn.disabled=!!state?.folder
     isoBtn.setAttribute('aria-pressed',String(isDirect))
     const isoTop=el('div','permOptionHead')
     isoTop.append(
       icon(isDirect?'unlock':'shield',14),
       el('strong','',state?.folder
         ?(en()?'Isolated folder copy':'隔离副本保护（普通文件夹）')
         :isDirect
           ?(en()?'Direct write active (click to isolate)':'本次直写当前目录（点击恢复隔离）')
           :(en()?'Isolated worktree (safe)':'隔离工作区（默认安全）')),
     )
     if(!isDirect&&!state?.folder)isoTop.append(icon('check',14))
     isoBtn.append(isoTop,el('small','',state?.folder
       ?(en()?'Local folders always use isolated copies':'普通文件夹始终在独立副本中修改')
       :isDirect
         ?(en()?'Edits current folder directly without worktree':'直接改主目录文件，归档不撤销改动')
         :(en()?'Click to bypass isolation for this run only':'改动隔离在独立 worktree，点击可切换本次直写')))
     isoBtn.onclick=()=>{permMenu.hidePopover();toggleDirect?.()}
     permMenu.append(isoBtn)

     // 3. Honest CLI capability note + shortcut to Project Default settings
     if(caps?.note){
       const noteEl=el('div','permCapNote',(agentLabel(activeAgent)+'：')+(en()?(caps.noteEn||caps.note):caps.note))
       permMenu.append(noteEl)
     }
     const manageLink=el('button','permManageLink')
     manageLink.type='button'
     manageLink.textContent=en()?'Change project default permission…':'修改项目默认权限与审批规则…'
     manageLink.onclick=()=>{
       permMenu.hidePopover()
       show(true)
       selectTab('project')
     }
     permMenu.append(manageLink)

     permMenu.showPopover()
     const r=permTrigger.getBoundingClientRect()
     const top=r.bottom+permMenu.offsetHeight+10<=innerHeight?r.bottom+6:Math.max(8,r.top-permMenu.offsetHeight-6)
     permMenu.style.top=top+'px'
     permMenu.style.left=Math.max(8,Math.min(innerWidth-permMenu.offsetWidth-8,r.right-permMenu.offsetWidth))+'px'
   }
 }
 access.onchange=()=>applyPermission(access.value)
 function confirmAccess(project){
   if(pendingGrant?.mode!=='full'||pendingGrant.root!==project)return false
   pendingGrant=null
   updatePermission()
   const message=en()
     ? 'Allow full access for this run?\n\nCodex, Claude Code and Antigravity may run commands, access the network and change files outside the workspace without further approval. Includes all execution steps and automatic retries. Other agents keep their defaults.\n\n'
     : '允许本次运行完全访问？\n\nCodex、Claude Code 和 Antigravity 可直接执行命令、联网及修改工作区外文件，无需逐次批准。授权覆盖本次全部执行步骤和自动重试。其他 Agent 保持默认权限。\n\n'
   if(!confirm(message+project))throw Error(en()?'Run canceled':'已取消执行')
   return true
 }
 function consumeGrant(project){
   if(!pendingGrant||pendingGrant.root!==project)return {}
   if(pendingGrant.mode==='readonly'){
     return {readOnly:true}
   }
   return confirmAccess(project)?{fullAccess:true}:{}
 }
 const ruleList=el('div','ruleList')
 async function loadRules(remove){
   const {rules}=await api('approval-rules',{remove})
   ruleList.replaceChildren()
   for(const key of rules){
     const [agent,type,value]=JSON.parse(key)
     const item=el('div','ruleRow')
     const revoke=el('button','textButton',en()?'Revoke':'撤销')
     revoke.onclick=()=>loadRules(key).catch(report)
     item.append(el('span','',agent+' · '+(type==='command'?'':type+'://')+value),revoke)
     ruleList.append(item)
   }
 }
 planningAccess.ontoggle=()=>{if(planningAccess.open)loadRules().catch(report)}
 planningAccess.append(ruleList)
 run.append(planningAccess)
 async function toggleAutoExecute(next){
   const state=current()
   if(!state?.root)return false
   const target=typeof next==='boolean'?next:!state.scheduling?.autoExecute
   if(target&&!state.scheduling?.autoExecute){
     const warning=en()
       ? 'Enable auto-execute after planning?\n\nFugue will skip the allocation confirmation step and immediately start running tasks using your authorized agent quotas in an isolated worktree. Merging changes into your branch still requires your approval.'
       : '开启「规划后自动运行」？\n\n开启后，模型拆解任务并分配额度后将跳过确认页，直接消耗已授权账号的额度并在隔离工作区启动执行。合并改动到项目分支前仍需你最终确认。'
     if(!confirm(warning))return false
   }
   try{
     await api('planning-policy',{root:state.root,autoExecute:target})
     await sync()
     updateSend()
     return true
   }catch(e){report(e);return false}
   finally{refresh()}
 }
 const direct=el('button','prefsSwitch')
 direct.id='modeSwitch'
 direct.setAttribute('role','switch')
 direct.setAttribute('aria-checked','false')
 row(planningAccess,'本次直写工作区','Write directly for this run',direct,'跳过隔离，仅对本次运行生效。','Bypass isolation for this run only.')
 const typing=group(keys,'发送习惯','Sending')
 const enter=select('enterPreference',[
   ['enter','Enter 发送（Shift+Enter 换行）','Enter to send (Shift+Enter newline)'],
   ['ctrl-enter','Ctrl+Enter 发送（Enter 换行）','Ctrl+Enter to send (Enter newline)'],
 ])
 row(typing,'发送快捷键','Send shortcut',enter,'统一适用于主任务输入框与任务追问输入框。','Applies to both the main composer and task follow-up input.')
 const keyTools=el('div','shortcutTools')
 const filter=el('input','prefsFilter')
 filter.type='search'
 const resetAll=text('button','恢复全部默认','Reset all')
 resetAll.type='button'
 resetAll.className='shortcutResetAll'
 keyTools.append(filter,resetAll)
 const keyHint=text('p','点击任意快捷键即可重新录入 · 按 Esc 取消，按 Backspace 恢复默认','Click any shortcut to rebind · Press Esc to cancel, Backspace to reset')
 keyHint.className='shortcutHint'
 const keyNotice=el('div','shortcutNotice')
 keyNotice.hidden=true
 const results=el('div')
 keys.append(keyTools,keyHint,keyNotice,results)

 let recordingId=null
 let noticeTimer=null
 function showKeyNotice(msg,tone='warn'){
   clearTimeout(noticeTimer)
   keyNotice.textContent=msg
   keyNotice.dataset.tone=tone
   keyNotice.hidden=!msg
   if(msg){
     noticeTimer=setTimeout(()=>{keyNotice.hidden=true},3500)
   }
 }
 function currentBindings(){
   return current()?.keyboard?.bindings||{}
 }
 function currentSendMode(){
   return current()?.keyboard?.sendMode||(current()?.enterSaves?'ctrl-enter':'enter')
 }
 async function saveBinding(id,combo){
   const next={...currentBindings()}
   const def=SHORTCUT_MAP.get(id)?.def||''
   if(!combo||combo===def)delete next[id]
   else next[id]=combo
   recordingId=null
   showKeyNotice('')
   try{
     await api('keyboard',{bindings:next})
     await sync()
     drawKeys()
   }catch(e){report(e);drawKeys()}
 }
 resetAll.onclick=async()=>{
   if(!Object.keys(currentBindings()).length)return
   recordingId=null
   showKeyNotice('')
   try{
     await api('keyboard',{bindings:{}})
     await sync()
     drawKeys()
     showKeyNotice(en()?'All shortcuts restored to defaults':'已恢复全部默认快捷键','ok')
   }catch(e){report(e)}
 }
 function renderCaps(combo){
   const wrap=el('span','keycaps')
   for(const part of formatComboParts(combo))wrap.append(el('kbd','',part))
   return wrap
 }
 function drawKeys(){
   const q=filter.value.trim().toLowerCase().replaceAll(' ','')
   const bindings=currentBindings()
   const sendMode=currentSendMode()
   const customCount=Object.keys(bindings).length
   resetAll.hidden=!customCount
   results.replaceChildren()
   for(const grp of SHORTCUT_GROUPS){
     let block
     for(const item of grp.items){
       const activeCombo=resolveBinding(item.id,bindings)
       const isCustom=activeCombo!==item.def
       const searchText=[activeCombo,item.zh,item.en,grp.zh,grp.en].join(' ').toLowerCase().replaceAll(' ','')
       if(q&&!searchText.includes(q))continue
       if(!block){
         block=el('div','prefsGroup')
         results.append(el('h3','',en()?grp.en:grp.zh),block)
       }
       const line=el('div','prefsRow shortcutRow'+(recordingId===item.id?' isRecording':''))
       const left=el('div','shortcutMeta')
       left.append(el('span','shortcutName',en()?item.en:item.zh))
       if(isCustom){
         left.append(el('span','shortcutEditedDot',en()?'Custom':'已自定义'))
       }
       const right=el('div','shortcutCtrl')
       if(isCustom&&recordingId!==item.id){
         const rst=el('button','shortcutResetOne')
         rst.type='button'
         rst.title=en()?'Restore default':'恢复默认'
         rst.setAttribute('aria-label',rst.title)
         rst.append(icon('refresh',13))
         rst.onclick=(e)=>{e.stopPropagation();saveBinding(item.id,'')}
         right.append(rst)
       }
       const btn=el('button','shortcutKeyBtn'+(recordingId===item.id?' recording':''))
       btn.type='button'
       btn.title=recordingId===item.id
         ?(en()?'Press new key combination (Esc to cancel)':'按下新组合键（Esc 取消）')
         :(en()?'Click to change shortcut':'点击更换快捷键')
       if(recordingId===item.id){
         btn.append(el('span','shortcutRecordText',en()?'Press keys…':'按下新快捷键…'))
       }else{
         btn.append(renderCaps(activeCombo))
       }
       btn.onclick=()=>{
         recordingId=recordingId===item.id?null:item.id
         showKeyNotice('')
         drawKeys()
       }
       right.append(btn)
       line.append(left,right)
       block.append(line)
     }
   }
   let fixedBlock
   for(const item of FIXED_SHORTCUTS){
     const k=item.key(sendMode)
     const searchText=[k,item.zh,item.en,'基础操作','essentials'].join(' ').toLowerCase().replaceAll(' ','')
     if(q&&!searchText.includes(q))continue
     if(!fixedBlock){
       fixedBlock=el('div','prefsGroup shortcutFixedGroup')
       results.append(el('h3','',en()?'Essentials (fixed)':'基础操作（固定）'),fixedBlock)
     }
     const line=el('div','prefsRow shortcutRow fixed')
     line.append(el('span','shortcutName',en()?item.en:item.zh),renderCaps(k))
     fixedBlock.append(line)
   }
   if(!results.childElementCount)results.append(el('p','shortcutEmpty',en()?'No matching shortcuts':'没有匹配的快捷键'))
 }
 filter.oninput=drawKeys
 function refresh(){
   for(const apply of copy)apply()
   for(const b of themes.children)b.setAttribute('aria-pressed',String(root.dataset.theme===b.dataset.themeChoice))
   language.value=root.lang
   density.value=root.dataset.density
   motion.value=root.dataset.motion
   const state=current()
   updatePermission()
   const notif=state?.notifications||{mode:'background',sound:true}
   notifyMode.value=notif.mode||'background'
   notifySound.setAttribute('aria-checked',String(notif.sound!==false))
   notifySound.disabled=notif.mode==='off'
   testSound.disabled=notif.mode==='off'
   const projLabel=state?.root?state.root.split(/[\\/]/).filter(Boolean).pop():(en()?'No project selected':'未打开项目')
   projectBadge.textContent=projLabel
   projectName.textContent=state?.root||(en()?'Open a project first to edit project-scoped settings.':'请先打开一个项目再调整项目专属配置。')
   projectBanner.classList.toggle('empty',!state?.listed)
   renderUserPrefs(state)
   renderModelStrengths(state)
   renderProjConv(state)
   renderPool(state)
   storage.value=state?.localPlan?'local':'project'
   strategyRow.hidden=state?.scheduling?.launchMode==='direct'
   strategy.value=state?.scheduling?.mode||'balanced'
   const description={
     balanced:['兼顾质量、速度与用量','Balance quality, speed and usage'],
     quality:['优先保障复杂任务的交付质量','Prioritize reliable results for complex tasks'],
     economy:['优先降低完成任务的实际用量','Reduce quota per successful task'],
     speed:['优先缩短完成任务所需的时间','Prioritize faster delivery']
   }
   const hint=description[strategy.value]||description.balanced
   strategyRow.querySelector('small').textContent=en()?hint[1]+'. All projects, unless overridden in a draft.':hint[0]+'。全局生效，草稿可单独调整。'
   custom.hidden=strategyRow.hidden
   restorePreferenceFields(state)
   reserve.value=String(state?.scheduling?.reserve||0)
   policy.value=state?.scheduling?.expensive||'complex'
   const mode=state?.scheduling?.failover??'pool-wait'
   const waiting=mode==='pool-wait'||mode==='wait'
   failover.setAttribute('aria-checked',String(mode==='pool-wait'||mode==='auto'))
   resume.setAttribute('aria-checked',String(waiting))
   hoursNotice.hidden=!state?.relayHoursConflict
   advancedResume.hidden=!waiting && hoursNotice.hidden
   if(advancedResume.hidden)advancedResume.open=false
   const times=(state?.scheduling?.resumeHours||'00:00-00:00').split('-')
   clocks.forEach((x,i)=>{if(document.activeElement!==x)x.value=times[i]})
   concurrency.value=String(state?.scheduling?.concurrency||2)
   compactThreshold.value=String(state?.scheduling?.compactThreshold||0)
   maxSubtasks.value=String(state?.scheduling?.maxSubtasks??0)
   subtaskTokens.value=String(state?.scheduling?.subtaskTokens??0)

   direct.disabled=!!state?.folder
   direct.title=state?.folder?(en()?'Local folders use an isolated copy':'本地文件夹使用隔离副本'):''
   enter.value=currentSendMode()
   filter.placeholder=en()?'Search actions or keys…':'搜索操作或按键…'
   filter.setAttribute('aria-label',filter.placeholder)
   page.setAttribute('aria-label',en()?'Settings':'设置')
   drawKeys()
 }
 let previous
 function show(open){
   if(open===!page.hidden)return
   recordingId=null
   showKeyNotice('')
   if(open){
     previous=document.activeElement
     refresh()
   }
   page.hidden=!open
   $('#shell').inert=open
   $('aside').inert=open
   $('#settingsToggle').setAttribute('aria-expanded',String(open))
   if(open)back.focus()
   else if(previous?.isConnected)previous.focus({preventScroll:true})
 }
 window.addEventListener('keydown',e=>{
   if(e.isComposing||e.keyCode===229)return
   if(!page.hidden&&recordingId){
     e.preventDefault()
     e.stopImmediatePropagation()
     if(e.key==='Escape'){
       recordingId=null
       showKeyNotice('')
       drawKeys()
       return
     }
     if((e.key==='Backspace'||e.key==='Delete')&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey){
       saveBinding(recordingId,'')
       return
     }
     const combo=eventToCombo(e)
     if(!combo)return
     if(!isValidCustomCombo(combo)){
       showKeyNotice(en()?'Include Ctrl / Alt or use F1–F12':'请包含 Ctrl / Alt 等修饰键，或使用 F1–F12')
       return
     }
     const bindings=currentBindings()
     for(const [otherId,meta] of SHORTCUT_MAP.entries()){
       if(otherId!==recordingId&&resolveBinding(otherId,bindings)===combo){
         showKeyNotice(en()?`Conflicts with "${meta.en}"`:`与「${meta.zh}」冲突，请换一个组合键`)
         return
       }
     }
     saveBinding(recordingId,combo)
     return
   }
   if($('dialog').open||$('#agentMention:not([hidden])')||document.querySelector(':popover-open'))return
   if(matchesAction(e,'toggleSettings',currentBindings())){
     e.preventDefault();e.stopImmediatePropagation()
     if(!e.repeat)show(page.hidden)
   }else if(!page.hidden&&e.key==='Escape'){
     e.preventDefault();e.stopImmediatePropagation()
     if(filter===document.activeElement&&filter.value){filter.value='';drawKeys()}
     else show(false)
   }
 },true)
 selectTab('general')
 refresh()
 return {
   show,
   openTab(name){show(true);if(tabs.has(name))selectTab(name)},
   confirmAccess,
   consumeGrant,
   nextGrant:project=>pendingGrant?.root===project?pendingGrant:null,
   completeGrant(grant){if(grant===pendingGrant){pendingGrant=null;updatePermission()}},
   toggleAutoExecute,
   refresh(){updatePermission();if(!page.hidden)refresh()}
 }
}
