import {drawPair} from './pair-qr.js'
import {openPermissions,permissionItem,iconButton} from './ui.js'
import {defaultPreferences} from '/routing.mjs'
import {topics,roles,workflows} from '/learning.mjs'
import {agentLabel,mark,formatModelName,effortLabel} from './agents.js'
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

export function settingsPage({api,sync,report,current,icon,updateSend,playChime,getActiveAgent,getDirect,toggleDirect,openProjectSettings,resetProject}){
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
 back.append(icon('back',17),text('span','返回工作区','Back to workspace'))
 back.onclick=()=>show(false)
 side.append(back,text('h1','设置','Settings'))
 page.append(side,main)
 const tabs=new Map()
 function selectTab(key){
   editor.hidden=true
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
 const project=el('section','prefsSection')
 project.id='prefs-project'
 $('#projectSettings').append(project)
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
   if(desc){
     if(group.closest('#prefs-routing,#prefs-project')&&control.id!=='settingsStrategy')copy.push(()=>{line.title=en()?descEn:desc})
     else left.append(text('small',desc,descEn))
   }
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
   const heading=host.closest('details')?.querySelector('summary')
   const area=el('textarea','plainNoteArea')
   area.rows=4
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
     actions.hidden=!dirty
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
       area.readOnly=true
       await onSave(area.value,baseline)
       baseline=area.value.trim()
       area.value=baseline
       report(en()?'Saved':'已保存')
     }catch(error){report(error)}finally{area.readOnly=false;syncButtons()}
   }
   actions.append(cancelBtn,saveBtn)
   foot.append(note,actions)
   host.append(topBar,area,foot)
   const placeCount=()=>{
     if(heading&&heading.parentElement.contains(host)){
       heading.querySelector('.plainNoteCount')?.remove()
       heading.lastElementChild.before(counter)
       topBar.hidden=true
     }else{topBar.hidden=false;topBar.append(counter)}
   }
   placeCount()
   syncButtons()
   return {
     placeCount,
     dirty:()=>area.value.trim()!==baseline.trim(),
     syncValue(nextText){
       if(area.value.trim()!==baseline.trim())return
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
       placeholder:'例如，优先使用简体中文，先给出结论',
       placeholderEn:'For example: "Reply concisely", "Share a plan before editing code", "Never run git commit automatically"',
       helper:'总览与所有项目共享。在总览说“记住，…”也能添加。',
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
 const remotePanel=el('div','remotePanel')
 group(general,'远程与推送','Remote access & notifications').append(remotePanel)
 let remoteData=null, remoteLang='', pairTimer=null
 function shortDeviceLabel(ua,t){
   const s=String(ua||'').trim()
   if(!s)return t('浏览器设备','Browser')
   const os=/iPhone/i.test(s)?'iPhone':/iPad/i.test(s)?'iPad':/Android/i.test(s)?'Android':/Windows/i.test(s)?'Windows':/Macintosh|Mac OS/i.test(s)?'macOS':/Linux/i.test(s)?'Linux':''
   const browser=/Edg\//i.test(s)?'Edge':/Firefox\//i.test(s)?'Firefox':/Chrome\//i.test(s)?'Chrome':/Safari\//i.test(s)?'Safari':''
   const short=[os,browser].filter(Boolean).join(' · ')
   return short||s
 }
 const channelMeta={
   bark:{zh:'Bark',en:'Bark',placeholder:'https://api.day.app/<key>/'},
   ntfy:{zh:'ntfy',en:'ntfy',placeholder:'https://ntfy.sh/<topic>'},
   telegram:{zh:'Telegram',en:'Telegram',placeholder:'https://api.telegram.org/bot<token>/sendMessage'},
   feishu:{zh:'飞书',en:'Feishu / Lark',placeholder:'https://open.feishu.cn/open-apis/bot/v2/hook/<token>'},
   wecom:{zh:'企业微信',en:'WeCom',placeholder:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<key>'},
   dingtalk:{zh:'钉钉',en:'DingTalk',placeholder:'https://oapi.dingtalk.com/robot/send?access_token=<token>'},
   webhook:{zh:'JSON Webhook',en:'JSON Webhook',placeholder:'https://example.com/webhook'},
 }
 function renderRemote(data){
   clearTimeout(pairTimer)
   pairTimer=null
   remoteLang=root.lang
   remotePanel.replaceChildren()
   const t=(zh,english)=>en()?english:zh
   const locked=!!(data.active&&data.remoteReadOnly)
   const makeRow=(titleText,descText,control,cls='')=>{
     const line=el('div','prefsRow'+(cls?' '+cls:''))
     const left=el('div','remoteRowMeta')
     const heading=el('label','',titleText)
     if(control?.id)heading.htmlFor=control.id
     left.append(heading)
     if(descText)left.append(el('small','',descText))
     line.append(left)
     if(control)line.append(control)
     remotePanel.append(line)
     return line
   }
   const makeSwitch=(id,checked,disabled)=>{
     const sw=el('button','prefsSwitch')
     sw.id=id
     sw.type='button'
     sw.setAttribute('role','switch')
     sw.setAttribute('aria-checked',String(!!checked))
     sw.disabled=!!disabled
     sw.onclick=()=>{
       if(sw.disabled)return
       sw.setAttribute('aria-checked',String(sw.getAttribute('aria-checked')!=='true'))
     }
     return sw
   }
   const makeSecretInput=(id,placeholder,disabled,autocomplete='off')=>{
     const wrap=el('div','remoteInputWrap')
     const input=el('input','remoteInput')
     input.id=id
     input.type='password'
     input.placeholder=placeholder
     input.disabled=!!disabled
     input.autocomplete=autocomplete
     const toggle=el('button','remoteEyeBtn')
     toggle.type='button'
     toggle.disabled=!!disabled
     toggle.setAttribute('aria-label',t('显示或隐藏内容','Show or hide value'))
     toggle.append(icon('eye',15))
     toggle.onclick=()=>{
       const visible=input.type==='text'
       input.type=visible?'password':'text'
       toggle.setAttribute('aria-pressed',String(!visible))
     }
     wrap.append(input,toggle)
     return {wrap,input}
   }

   // 1. Status header row
   const statusDesc=locked
     ? t('当前为受限远程会话，修改远程配置与生成配对码请在主机操作。','Restricted remote session. Edit remote settings or pair devices on the host.')
     : data.active
       ? t('远程访问已运行，支持通过手机浏览器或 PWA 登录管理任务。','Remote access is active. Manage tasks from mobile browsers or PWA.')
       : t('当前仅监听 127.0.0.1 本机访问，开启远程并重启后支持跨设备接入。','Listening on 127.0.0.1 only. Enable remote access and restart to connect other devices.')
   const statusPill=el('span','remoteStatusPill '+(locked?'isWarn':data.active?'isOn':'isLocal'))
   statusPill.append(el('i','remoteStatusDot'),el('span','',locked?t('远程受限','Restricted'):data.active?t('远程已启用','Remote active'):t('本机模式','Local only')))
   makeRow(t('运行状态','Connection mode'),statusDesc,statusPill,'remoteStatusRow')

   if(data.active&&location.protocol!=='https:'){
     const warn=el('div','remoteNotice')
     warn.append(icon('info',15),el('span','',t('当前为非 HTTPS 连接，仅支持浏览器访问，不启用 PWA 离线缓存与 Web Push。','Non-HTTPS connection: browser access works, but PWA offline cache and Web Push require HTTPS.')))
     remotePanel.append(warn)
   }

   // 2. Core remote switches
   const enabledSw=makeSwitch('remoteEnabledSwitch',data.enabled,locked)
   makeRow(
     t('启用远程访问','Enable remote access'),
     t('保存后需重启生效；若设置了 FUGUE_REMOTE 环境变量则以环境变量为准。','Takes effect after restart. FUGUE_REMOTE environment variable takes precedence.'),
     enabledSw,
   )
   const limitedSw=makeSwitch('remoteLimitedSwitch',data.remoteReadOnly,locked)
   makeRow(
     t('限制远程操作权限','Restrict remote actions'),
     t('开启后远程仅允许查看、单次审批和派发 PR；恢复完整权限需在主机配置。','Limits remote sessions to read-only, single approvals, and PR dispatch. Restore on host.'),
     limitedSw,
   )

   // 3. Password row (hidden when locked read-only)
   let passwordInput=null
   if(!locked){
     const secret=makeSecretInput('remotePasswordInput',t('留空保留原口令（至少 10 位）','Leave blank to keep (min 10 chars)'),false,'new-password')
     passwordInput=secret.input
     makeRow(
       t('远程登录口令','Remote passphrase'),
       t('首次开启桌面远程访问时必填；修改口令将使现有远程设备重新登录。','Required on first desktop remote enable. Changing revokes existing sessions.'),
       secret.wrap,
       'remoteFieldRow',
     )
   }

   // 4. Connected devices row + list
   const devCount=Array.isArray(data.devices)?data.devices.length:0
   const devCtrl=el('div','remoteInlineCtrl')
   const countBadge=el('span','remoteCountBadge',t(devCount+' 台设备',devCount+(devCount===1?' device':' devices')))
   devCtrl.append(countBadge)
   if(data.active){
     const logoutBtn=el('button','prefsMiniBtn remoteDangerBtn',t('注销全部设备','Sign out all'))
     logoutBtn.type='button'
     logoutBtn.onclick=async()=>{
       if(!confirm(t('注销所有设备并使当前配对码失效？','Sign out all devices and invalidate active pairing codes?')))return
       logoutBtn.disabled=true
       try{
         await api('auth/logout-all')
         location.replace('/login')
       }catch(e){report(e);logoutBtn.disabled=false}
     }
     devCtrl.append(logoutBtn)
   }
   makeRow(
     t('已登录设备','Signed-in devices'),
     devCount?t('会话有效期 14 天，可随时一键全部吊销。','Sessions expire after 14 days and can be revoked anytime.'):t('暂无已登录的远程设备。','No active remote sessions.'),
     devCtrl,
   )
   if(devCount){
     const devList=el('div','remoteDeviceList')
     for(const s of data.devices){
       const item=el('div','remoteDeviceItem')
       const name=el('span','remoteDeviceName',shortDeviceLabel(s.device,t))
       name.title=s.device||''
       const exp=el('small','remoteDeviceExp',t('到期 ','Expires ')+new Date(s.expires).toLocaleDateString())
       item.append(icon('monitor',14),name,exp)
       devList.append(item)
     }
     remotePanel.append(devList)
   }

   if(locked)return

   // 5. Pairing section (only when remote access is active)
   let pairBaseInput=null
   if(data.active){
     const baseWrap=el('div','remoteInputWrap')
     pairBaseInput=el('input','remoteInput')
     pairBaseInput.id='remotePairBase'
     pairBaseInput.type='url'
     pairBaseInput.value=location.origin
     pairBaseInput.placeholder='https://your-host.ts.net'
     pairBaseInput.autocomplete='off'
     baseWrap.append(pairBaseInput)
     const isLoopback=/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(location.origin)
     makeRow(
       t('手机访问地址','Mobile access URL'),
       isLoopback
         ? t('当前为回环地址；真机扫码请替换为局域网 IP、Tailscale (*.ts.net) 或反代 HTTPS 地址。','Loopback origin detected. Replace with LAN IP, Tailscale (*.ts.net), or HTTPS proxy URL for phones.')
         : t('用于生成扫码配对链接与通知跳转地址。','Used for QR pairing links and notification deep links.'),
       baseWrap,
       'remoteFieldRow',
     )

     const pairBtn=el('button','prefsMiniBtn remotePairBtn')
     pairBtn.type='button'
     pairBtn.append(icon('accountConnect',14),el('span','',t('生成配对码','Generate pairing code')))
     const pairCard=el('div','remotePairCard')
     pairCard.hidden=true
     makeRow(
       t('手机扫码配对','Pair a mobile device'),
       t('一次性 6 位配对码与二维码，5 分钟有效，使用一次即自动失效。','One-time 6-digit code & QR, valid for 5 minutes.'),
       pairBtn,
     )
     remotePanel.append(pairCard)

     pairBtn.onclick=async()=>{
       pairBtn.disabled=true
       try{
         const target=new URL('/pair',pairBaseInput.value.trim()||location.origin)
         if(!['http:','https:'].includes(target.protocol))throw Error(t('访问地址无效，请以 http:// 或 https:// 开头','Invalid URL: must start with http:// or https://'))
         const result=await api('remote-settings',{action:'pair'})
         target.searchParams.set('code',result.code)
         pairCard.replaceChildren()
         const qrBox=el('div','remoteQrBox')
         const canvas=el('canvas','remoteQrCanvas')
         let qrReady=false
         try{drawPair(canvas,target.href);qrReady=true}catch{}
         if(qrReady){
           qrBox.append(canvas)
           pairCard.append(qrBox)
         }
         const info=el('div','remotePairInfo')
         const formattedCode=String(result.code).replace(/^(\d{3})(\d{3})$/,'$1 $2')
         const codeEl=el('strong','remotePairCode',formattedCode)
         const metaEl=el('small','remotePairMeta',t('5 分钟有效 · 单次使用即失效','Valid for 5 min · One-time use'))
         const urlEl=el('code','remotePairUrl',target.href)
         const pairActs=el('div','remotePairActions')
         const copyBtn=el('button','prefsMiniBtn')
         copyBtn.type='button'
         copyBtn.append(icon('copy',13),el('span','',t('复制链接','Copy link')))
         copyBtn.onclick=async()=>{
           try{
             await navigator.clipboard.writeText(target.href)
             report(t('配对链接已复制','Pairing link copied'))
           }catch{report(t('复制失败，请手动选中链接','Copy failed'))}
         }
         pairActs.append(copyBtn)
         if(!qrReady)pairActs.append(el('small','remotePairWarn',t('链接超过二维码容量，请直接输入 6 位配对码。','URL too long for QR; enter the 6-digit code manually.')))
         info.append(codeEl,metaEl,urlEl,pairActs)
         pairCard.append(info)
         pairCard.hidden=false
         clearTimeout(pairTimer)
         pairTimer=setTimeout(()=>{
           if(codeEl.isConnected){
             pairCard.classList.add('isExpired')
             metaEl.textContent=t('配对码已过期，请重新生成','Pairing code expired')
             qrBox.hidden=true
           }
         },300000)
       }catch(e){report(e)}
       finally{pairBtn.disabled=false}
     }
   }

   // 6. Push notification channel section
   const curChan=data.channel&&channelMeta[data.channel]
     ? (en()?channelMeta[data.channel].en:channelMeta[data.channel].zh)
     : (data.channel||t('未配置','Not configured'))
   const channelSel=el('select')
   channelSel.id='remoteChannelSelect'
   channelSel.setAttribute('aria-label',t('推送通道','Notification channel'))
   channelSel.add(new Option(t('保持当前（'+curChan+'）','Keep current ('+curChan+')'),''))
   channelSel.add(new Option(t('关闭推送','Disable notifications'),'off'))
   for(const [key,meta] of Object.entries(channelMeta))channelSel.add(new Option(en()?meta.en:meta.zh,key))
   makeRow(
     t('外部推送通道','Push notification channel'),
     data.channel
       ? t('当前已配置：'+curChan+'（出于安全不回显推送密钥地址）。选择其他通道即可更换。','Active channel: '+curChan+' (endpoint hidden for security). Pick a channel to replace.')
       : t('支持 Bark、ntfy、Telegram、飞书、企业微信、钉钉和 Webhook；仅推送脱敏任务摘要。','Supports Bark, ntfy, Telegram, Feishu, WeCom, DingTalk & Webhook with sanitized summaries.'),
     channelSel,
   )

   // Progressive disclosure: only show channel detail fields when configuring a channel
   const channelBox=el('div','remoteChannelFields')
   channelBox.hidden=true
   const makeSubField=(id,labelText,hintText,node)=>{
     const wrap=el('div','remoteSubField')
     const head=el('div','remoteSubLabel')
     const lbl=el('label','',labelText)
     lbl.htmlFor=id
     head.append(lbl)
     if(hintText)head.append(el('small','',hintText))
     wrap.append(head,node)
     channelBox.append(wrap)
     return wrap
   }
   const urlSecret=makeSecretInput('remotePushUrl','https://...',false,'off')
   const urlInput=urlSecret.input
   makeSubField('remotePushUrl',t('完整推送地址','Webhook / Endpoint URL'),t('须为 HTTPS 地址（本机 mock 允许 127.0.0.1）','HTTPS required (127.0.0.1 allowed for local mock)'),urlSecret.wrap)

   const chatInput=el('input','remoteInput')
   chatInput.id='remoteTelegramChat'
   chatInput.type='text'
   chatInput.placeholder=t('如 123456789 或 -100...','e.g. 123456789 or -100...')
   chatInput.autocomplete='off'
   const chatField=makeSubField('remoteTelegramChat','Telegram Chat ID',t('仅 Telegram 通道必填','Required for Telegram only'),chatInput)

   const quietRow=el('div','remoteSubGrid')
   const quietInput=el('input','remoteInput')
   quietInput.id='remoteQuietHours'
   quietInput.type='text'
   quietInput.placeholder='23:00-08:00'
   quietInput.autocomplete='off'
   const quietWrap=el('div','remoteSubField')
   const quietHead=el('div','remoteSubLabel')
   const quietLbl=el('label','',t('静音时段（可选）','Quiet hours (optional)'))
   quietLbl.htmlFor='remoteQuietHours'
   quietHead.append(quietLbl,el('small','',t('主机本地时间','Host local time')))
   quietWrap.append(quietHead,quietInput)
   quietRow.append(quietWrap)

   const notifyBaseInput=el('input','remoteInput')
   notifyBaseInput.id='remoteNotifyBase'
   notifyBaseInput.type='url'
   notifyBaseInput.value=location.protocol==='https:'?location.origin:''
   notifyBaseInput.placeholder='https://your-host.ts.net'
   notifyBaseInput.autocomplete='off'
   if(!data.active){
     const baseWrap=el('div','remoteSubField')
     const baseHead=el('div','remoteSubLabel')
     const baseLbl=el('label','',t('任务跳转地址（可选）','Task link base URL (optional)'))
     baseLbl.htmlFor='remoteNotifyBase'
     baseHead.append(baseLbl,el('small','',t('须为 HTTPS，留空不附链接','HTTPS only; leave blank to omit')))
     baseWrap.append(baseHead,notifyBaseInput)
     quietRow.append(baseWrap)
   }
   channelBox.append(quietRow)
   remotePanel.append(channelBox)

   const syncChannelFields=()=>{
     const v=channelSel.value
     const show=!!v&&v!=='off'
     channelBox.hidden=!show
     chatField.hidden=v!=='telegram'
     if(show&&channelMeta[v])urlInput.placeholder=channelMeta[v].placeholder
   }
   channelSel.onchange=syncChannelFields
   syncChannelFields()

   // 7. Clean footer action bar (matching plainNoteFoot / plainNoteActions)
   const footer=el('div','remoteFooter')
   const footHint=el('small','remoteFootHint',t('远程开关变更将在重启 Fugue 后生效。','Remote mode toggle takes effect after restart.'))
   const actions=el('div','remoteActions')
   const testBtn=el('button','plainNoteCancel',t('发送测试通知','Send test'))
   testBtn.type='button'
   testBtn.onclick=async()=>{
     testBtn.disabled=true
     try{
       const res=await api('remote-settings',{action:'test'})
       report(res.ok?t('测试通知已发送','Test notification sent'):t('发送失败，请先保存有效推送通道','Send failed. Save a valid channel first.'))
     }catch(e){report(e)}
     finally{testBtn.disabled=false}
   }
   const saveBtn=el('button','plainNoteSave',t('保存设置','Save'))
   saveBtn.type='button'
   saveBtn.onclick=async()=>{
     saveBtn.disabled=testBtn.disabled=true
     try{
       const type=channelSel.value
       const enabledVal=enabledSw.getAttribute('aria-checked')==='true'
       const limitedVal=limitedSw.getAttribute('aria-checked')==='true'
       const pwd=passwordInput?.value||''
       const logout=data.active&&(pwd||limitedVal)
       const rawBase=(data.active?pairBaseInput?.value:notifyBaseInput.value)||''
       const baseForNotify=rawBase.trim()&&(/^https:\/\//i.test(rawBase.trim())||/^http:\/\/127\.0\.0\.1(?::\d+)?(?:\/|$)/i.test(rawBase.trim()))?rawBase.trim():''
       await api('remote-settings',{
         action:'save',
         enabled:enabledVal,
         password:pwd,
         remoteReadOnly:limitedVal,
         channel:!type?undefined:type==='off'?null:{
           type,
           url:urlInput.value.trim(),
           base:baseForNotify,
           chat:chatInput.value.trim(),
           quiet:quietInput.value.trim(),
         },
       })
       if(logout)return location.replace('/login')
       await refreshRemote()
       report(t('远程与推送设置已保存。远程开关将在重启后生效。','Remote & notification settings saved. Restart to apply remote mode changes.'))
     }catch(e){report(e)}
     finally{saveBtn.disabled=testBtn.disabled=false}
   }
   actions.append(testBtn,saveBtn)
   footer.append(footHint,actions)
   remotePanel.append(footer)
 }
 copy.push(()=>{if(remoteData&&remoteLang!==root.lang)renderRemote(remoteData)})
 async function refreshRemote(){
   if(!remoteData){
     remotePanel.replaceChildren(el('p','remoteLoading',en()?'Loading remote settings…':'正在加载远程与推送设置…'))
   }
   remoteData=await api('remote-settings')
   renderRemote(remoteData)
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
 function fold(parent,zh,english){
   const box=el('details','prefsFold')
   const title=el('summary')
   title.append(icon(parent===general?'edit':parent===project?'document':'sliders',16),text('span',zh,english),icon('down',15))
   box.append(title)
   parent.append(box)
   return box
 }
 const globalStrategyGroup=group(routing,'调度策略','Routing')
 const userPrefsGroup=fold(general,'个人说明','Personal instructions')
 const userPrefsHost=el('div','plainNoteHost')
 userPrefsGroup.append(userPrefsHost)
 habits.after(userPrefsGroup)
 const modelStrengthHost=group(routing,'模型偏好','Model preferences')
 const learning=fold(routing,'智能学习','Learning')
 learning.id='routingLearning'
 const globalAdvanced=fold(routing,'高级调度','Advanced routing')
 const globalContextGroup=globalAdvanced
 let modelStrengthKey='',provider='',selectedModel='',providerScroll=0
 const fetching=new Set(), attempts=new Map()
 const notes=new Map()
 const query=el('input','prefsFilter')
 query.type='search'
 const scope=select('modelFilter',[['all','全部模型','All'],['custom','已自定义','Customized'],['excluded','已排除','Excluded']])
 const finder=el('div','modelSearch')
 finder.append(icon('searchLog',16),query,scope)
 const editor=el('section','prefsSection modelEditor')
 editor.hidden=true
 const crumb=el('button','modelBack')
 crumb.append(icon('left',15),text('span','模型偏好','Model preferences'))
 const agentTitle=el('h2')
 const list=el('div','modelLayout')
 const rail=el('div','modelRail'),modelRows=el('div','modelPolicies'),details=el('div','modelInspector')
 rail.append(finder,modelRows)
 list.append(rail,details)
 editor.append(crumb,agentTitle,list)
 main.append(editor)
 const quickPane=$('#sidePreferencesPane')
 const quickStatus=text('p','请在左侧编辑项目设置','Edit project settings on the left')
 quickStatus.className='sideEmptyNote'
 quickPane.append(quickStatus)
 function placeProject(){
   const workspace=$('#projectSettings')
   const side=!quickPane.hidden&&workspace.hidden
   const host=side?quickPane:workspace
   quickStatus.hidden=side
   if(project.parentElement===host)return
   host.append(project)
   if(side)projConvGroup.open=true
 }
 function quick(){
   placeProject()
   refresh()
   projConvGroup.open=true
   if(!$('#projectSettings').hidden)projConvHost.querySelector('textarea')?.focus({preventScroll:true})
 }
 function backToProviders(){
   selectTab('routing')
   main.scrollTop=providerScroll
   const agent=[...modelStrengthHost.children].find(n=>n.dataset.provider===provider)
   agent?.focus({preventScroll:true})
   agent?.scrollIntoView({block:'nearest'})
 }
 crumb.onclick=backToProviders
 function renderModelStrengths(state){
   const pref=state?.scheduling?.preferences||{}
   const all=new Map()
   const add=(protocol,model)=>{
     if(!model||!protocol)return
     const key=protocol+':'+model
     if(!all.has(key.toLowerCase()))all.set(key.toLowerCase(),{key,protocol,model})
   }
   const installed=new Map()
   for(const id of state?.availableAgents||[]){
     const opt=state.modelOptions?.[id],protocol=opt?.protocol||state.profiles?.[id]?.protocol||id
     if(!installed.has(protocol))installed.set(protocol,id)
   }
   for(const [id,opt] of Object.entries(state?.modelOptions||{}))
     for(const m of opt.models||[])add(opt.protocol||state.profiles?.[id]?.protocol||id,m.id)
   for(const key of [...Object.keys(pref.modelStrengths||{}),...(pref.excludedModels||[])]){
     const [provider,model]=key.split(/:(.*)/s)
     add(provider,model)
   }
   const key=JSON.stringify([[...all.keys()],pref.modelStrengths,pref.excludedModels,root.lang,[...installed],state?.root,[...fetching],state?.availableAgents?.map(id=>state.modelOptions[id]?.reason)])
   if(key===modelStrengthKey)return
   modelStrengthKey=key
   query.placeholder=en()?'Search models':'搜索模型'
   query.setAttribute('aria-label',query.placeholder)
   const domains=[{id:'plan',zh:'规划',en:'Planning'},...(state?.modelDomains||[])]
   const groups=new Map([...installed.keys()].map(protocol=>[protocol,[]]))
   const excluded=id=>!!pref.excludedModels?.includes(id)
   const configured=p=>pref.modelStrengths?.[p.key]
   for(const [id,p] of all){
     if(!groups.has(p.protocol))groups.set(p.protocol,[])
     groups.get(p.protocol).push({...p,id})
   }
   modelStrengthHost.replaceChildren()
   for(const [protocol,items] of groups){
     const row=el('button','agentPolicy')
     row.dataset.provider=protocol
     const id=installed.get(protocol),opt=state.modelOptions?.[id]
     const total=items.length,blocked=items.filter(x=>excluded(x.id)).length
     const status=opt?.reason==='sign_in'?(en()?'Sign in required':'需登录'):
       fetching.has(id)?(en()?'Loading…':'读取中…'):opt?.discoverable?(en()?'No models yet':'暂未读取'):(en()?'CLI default':'CLI 默认')
     const counter=el('small','',total?[blocked?(en()?blocked+' excluded':blocked+' 个已排除'):'',total+(en()?' models':' 个模型')].filter(Boolean).join(' · '):status)
     row.append(mark(protocol),el('strong','',agentLabel(protocol)),counter,icon('right',16))
     row.onclick=()=>{
       if(provider!==protocol){query.value='';scope.value='all';selectedModel='';modelRows.scrollTop=0}
       providerScroll=main.scrollTop
       provider=protocol
       routing.hidden=true
       editor.hidden=false
       list.classList.remove('inspecting')
       main.scrollTop=0
       draw()
       query.focus()
       if(!items.length&&opt?.discoverable&&opt.reason!=='sign_in')readProvider(id)
     }
     modelStrengthHost.append(row)
   }
   if(!groups.size)modelStrengthHost.append(el('p','policiesEmpty',en()?'No models available':'暂无可用模型'))
   async function readProvider(id,force=false){
     if(!id||fetching.has(id)||!force&&Date.now()-(attempts.get(id)||0)<20000)return
     attempts.set(id,Date.now())
     fetching.add(id)
     renderModelStrengths(current())
     try{
       const result=await api('models',{root:state.root,agent:id,refresh:force})
       if(current()?.root===state.root&&current().modelOptions[id])Object.assign(current().modelOptions[id],result)
     }catch(error){report(error)}
     finally{fetching.delete(id);renderModelStrengths(current())}
   }
   const draw=()=>{
     if(!provider)return
     agentTitle.replaceChildren(mark(provider),document.createTextNode(agentLabel(provider)))
     const q=query.value.trim().toLowerCase(),top=modelRows.scrollTop
     const filtered=(groups.get(provider)||[]).filter(p=>{
       if(scope.value==='excluded'&&!excluded(p.id)||scope.value==='custom'&&!configured(p))return false
       return !q||(p.model+' '+formatModelName(p.model)).toLowerCase().includes(q)
     })
     modelRows.replaceChildren()
     details.replaceChildren()
     if(!filtered.length){
       list.classList.remove('inspecting')
       const id=installed.get(provider),opt=state?.modelOptions?.[id]
       if(groups.get(provider)?.length)modelRows.append(el('p','policiesEmpty',en()?'No matching models':'暂无匹配模型'))
       else if(id){
         const msg=modelStrengthHost.querySelector('[data-provider="'+provider+'"] small')?.textContent
         modelRows.append(el('p','policiesEmpty',msg))
         if(opt?.discoverable&&!fetching.has(id)){
           const retry=el('button','policyBlock',en()?'Retry':'重新读取')
           retry.onclick=()=>readProvider(id,true)
           modelRows.append(retry)
         }
       }
       return
     }
     const p=filtered.find(x=>x.id===selectedModel)||filtered[0]
     selectedModel=p.id
     for(const item of filtered){
       const row=el('button','policyItem policyName')
       row.title=item.model
       row.setAttribute('aria-pressed',String(p===item))
       row.append(el('span','',formatModelName(item.model)))
       if(excluded(item.id)||configured(item)){
         row.title+=' · '+(excluded(item.id)?(en()?'Excluded':'已排除'):(en()?'Customized':'已自定义'))
         row.append(icon(excluded(item.id)?'paused':'sliders',15))
       }
       row.onclick=()=>{
         selectedModel=item.id
         list.classList.add('inspecting')
         draw()
         modelRows.querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
         if(!rail.offsetWidth)details.querySelector('button')?.focus()
       }
       modelRows.append(row)
     }
     modelRows.scrollTop=top
     const current=configured(p)||{},blocked=excluded(p.id)
     const back=el('button','modelListBack',en()?'Models':'模型列表')
     back.prepend(icon('left',14))
     back.onclick=()=>{list.classList.remove('inspecting');query.focus()}
     const heading=el('div','policyHeading')
     heading.append(el('strong','',formatModelName(p.model)))
     heading.title=p.model
     const toggle=el('button','prefsSwitch')
     toggle.setAttribute('role','switch')
     toggle.setAttribute('aria-checked',String(!blocked))
     toggle.setAttribute('aria-label',en()?'Include in automatic routing':'允许主 Agent 分配任务')
     toggle.onclick=()=>savePreferences({exclusion:{key:p.key,exclude:!blocked}})
     const include=el('div','policyInclude')
     include.append(el('span','',toggle.getAttribute('aria-label')),toggle)
     details.append(back,heading,include)
     if(blocked)details.append(el('p','excludedHint',en()?'Manual selection only, on all accounts.':'已对所有账号排除，仍可手动选择。'))
     const body=el('div','policyDetail')
       const save=change=>savePreferences({modelStrength:{...current,key:p.key,...change}})
         for(const dom of domains){
           const line=el('div','policyDomain')
           line.append(el('span','',en()?dom.en:dom.zh))
           const options=el('div','policyOptions')
           const active=current.prefer?.includes(dom.id)?'prefer':current.avoid?.includes(dom.id)?'avoid':'auto'
           for(const [v,zh,eng] of [['auto','自动','Auto'],['prefer','优先','Prefer'],['avoid','避开','Avoid']]){
             const b=el('button','',en()?eng:zh)
             b.setAttribute('aria-pressed',String(active===v))
             b.disabled=blocked
             b.onclick=()=>{
               const patch={}
               for(const k of ['prefer','avoid']){
                 patch[k]=(current[k]||[]).filter(x=>x!==dom.id)
                 if(v===k)patch[k].push(dom.id)
               }
               save(patch)
             }
             options.append(b)
           }
           line.append(options)
           body.append(line)
         }
         const note=el('textarea','modelNote')
       note.rows=3
         note.maxLength=160
         note.placeholder=en()?'Optional note':'模型说明（可选）'
         note.setAttribute('aria-label',note.placeholder)
       if(notes.get(p.id)===(current.note||''))notes.delete(p.id)
       note.value=notes.get(p.id)??current.note??''
       const submit=el('button','policyBlock',en()?'Save note':'保存说明')
       submit.disabled=note.value===(current.note||'')
       note.oninput=()=>{notes.set(p.id,note.value);submit.disabled=note.value===(current.note||'')}
       submit.onclick=()=>save({note:note.value})
       const reset=el('button','modelReset',en()?'Reset preferences':'恢复默认偏好')
       reset.disabled=!configured(p)&&!notes.has(p.id)
       reset.onclick=()=>{notes.delete(p.id);note.value='';save({reset:true})}
       const footer=el('div','policyHead')
       footer.append(reset,submit)
       details.append(body,note,footer)
   }
   query.oninput=scope.onchange=()=>{list.classList.remove('inspecting');modelRows.scrollTop=0;draw()}
   draw()
 }

 // Dots-style single plain-text project instructions card (saved to project FUGUE.md)
 const projConvGroup=fold(project,'项目说明与记忆','Project instructions & memory')
 const projectDrafts=new Map()
 let notesRoot
 const storageBar=el('div','memStorageBar')
 projConvGroup.append(storageBar)
 const extRules=el('div','externalRules')
 projConvGroup.append(extRules)
 const projConvHost=el('div','plainNoteHost')
 projConvGroup.append(projConvHost)
 projConvHost.classList.add('projectInstructions')
 const memoryGroup=el('details','localMemories')
 const memoryLabel=el('summary')
 const memoryHost=el('div','projectMemory')
 memoryGroup.append(memoryLabel,memoryHost)
 projConvGroup.append(memoryGroup)
 const episodicGroup=el('details','episodicDetails')
 const episodicSummary=el('summary')
 const episodicBody=el('div','episodicBody')
 episodicGroup.append(episodicSummary,episodicBody)
 projConvGroup.append(episodicGroup)
 let episodicKey='',episodicDir=''
 function renderEpisodic(state){
   if(!state)return
   const dir=state.root,ov=state.memoryOverview?.episodic||{total:0,recent:[]}
   const key=JSON.stringify([dir,ov.total,ov.recent?.[0]?.id,ov.recent?.[0]?.at,root.lang])
   if(episodicKey===key)return
   if(episodicDir!==dir)episodicGroup.open=false
   episodicKey=key
   episodicDir=dir
   episodicSummary.replaceChildren(icon('history',14),el('span','',en()?`Automatic memory & delivery index (${ov.total})`:`自动记忆与交付索引（${ov.total} 条 · 0 常驻占用）`))
   episodicBody.replaceChildren()
   const toolbar=el('div','episodicToolbar')
   const searchInput=el('input')
   searchInput.type='search'
   searchInput.placeholder=en()?'Search tasks, decisions, files…':'搜索历史任务、已确认决策或涉及文件…'
   const clearBtn=el('button','fgGhostBtn',en()?'Clear all':'清空索引')
   clearBtn.type='button'
   clearBtn.disabled=!ov.total
   clearBtn.onclick=async()=>{
     if(!confirm(en()?'Clear all automatic episodic memories for this project?':'清空本项目的自动记忆与交付索引？（不影响代码和 FUGUE.md）'))return
     try{await api('memory',{root:dir,op:'clear-episodic'});await sync();report('已清空自动记忆索引')}catch(e){report(e)}
   }
   toolbar.append(searchInput,clearBtn)
   const listBox=el('div','episodicList')
   const kindLabel={task:'任务交付',decision:'确认决策',compaction:'对话压缩'}
   const drawItems=items=>{
     listBox.replaceChildren()
     if(!items.length){
       listBox.append(el('small','',en()?'No automatic memory entries yet.':'暂无自动记忆，任务完成或决策确认后会自动沉淀于此。'))
       return
     }
     for(const item of items){
       const row=el('div','episodicRow')
       const body=el('div','episodicRowBody')
       const head=el('div','episodicRowHead')
       head.append(el('span','episodicKind',kindLabel[item.kind]||item.kind),el('strong','',item.title||''))
       if(item.at)head.append(el('small','',new Date(item.at).toLocaleDateString()))
       body.append(head)
       const snippet=(item.decisions?.length?item.decisions.join('；'):item.summary||'').slice(0,180)
       if(snippet)body.append(el('div','episodicSummary',snippet))
       if(item.files?.length)body.append(el('small','',item.files.slice(0,4).join(' · ')))
       const del=iconButton('trash',en()?'Delete entry':'删除此条记忆',async()=>{
         try{await api('memory',{root:dir,op:'delete-episodic',id:item.id});await sync()}catch(e){report(e)}
       })
       row.append(body,del)
       listBox.append(row)
     }
   }
   drawItems(ov.recent||[])
   let searchTimer
   searchInput.oninput=()=>{
     clearTimeout(searchTimer)
     searchTimer=setTimeout(async()=>{
       try{
         const res=await api('memory',{root:dir,op:'search',query:searchInput.value.trim(),limit:20})
         if(current()?.root===dir)drawItems(res.items||[])
       }catch(e){report(e)}
     },180)
   }
   episodicBody.append(toolbar,listBox)
 }
 let notesKey,notesDir
 function renderMemory(state){
   if(!state)return
   const dir=state.root,notes=state.localNotes||[]
   const key=JSON.stringify([dir,notes,root.lang])
   if(notesKey===key)return
   if(notesDir!==dir)memoryGroup.open=false
   notesKey=key
   notesDir=dir
   memoryGroup.hidden=!notes.length
   memoryLabel.replaceChildren(icon('down',14),el('span','',en()?`${notes.length} notes to review`:`${notes.length} 条记忆待整理`),el('small','',en()?'Review':'查看'))
   memoryHost.replaceChildren()
   if(notes.length){
     const migrateRow=el('div','memStorageBar')
     const migrateMeta=el('small','',en()?'Merge legacy local notes into Project Instructions':'可将旧版待整理记忆一键并入项目说明，避免多处维护')
     const migrateBtn=el('button','fgSecondaryCta',en()?'Migrate all':'全部迁入项目说明')
     migrateBtn.type='button'
     migrateBtn.onclick=async()=>{
       if(projNoteCtrl?.dirty?.())return report('请先保存或取消对项目说明的编辑。')
       migrateBtn.disabled=true
       try{
         const res=await api('memory',{root:dir,op:'migrate-legacy'})
         await sync()
         report(`已迁入 ${res.migrated||0} 条记忆`+(res.remaining?`，${res.remaining} 条存在冲突需手动处理`:''))
       }catch(e){report(e)}finally{migrateBtn.disabled=false}
     }
     migrateRow.append(migrateMeta,migrateBtn)
     memoryHost.append(migrateRow)
   }
   for(const note of notes){
     const row=el('div','localNote')
     const copy=el('div','localNoteText',note.text)
     if(note.match)copy.append(el('small',note.match,note.match==='same'?
       (en()?'Already in FUGUE.md':'项目说明已包含'):(en()?'May conflict with FUGUE.md':'可能冲突，优先使用项目说明')))
     const actions=el('div','localNoteActions')
     const apply=async(action,value)=>{
       if(current()?.root!==dir)throw Error('项目已切换，请重新选择。')
       if(action==='promote'&&projNoteCtrl.dirty())throw Error('请先保存或取消对项目说明的编辑。')
       await api('discussion',{op:'memory',action,root:dir,decision:note.id,before:note.text,text:value})
       await sync()
       report(action==='promote'?'已记入 FUGUE.md':'已更新本地记忆')
     }
     const button=(glyph,label,handler)=>iconButton(glyph,label,()=>Promise.resolve().then(handler).catch(report))
     if(!note.match)actions.append(button('external',en()?'Move to FUGUE.md':'记入 FUGUE.md',()=>apply('promote')))
     actions.append(button('edit',en()?'Edit':'编辑本地记忆',()=>{
       const input=el('textarea','plainNoteArea')
       input.maxLength=600
       input.rows=2
       input.value=note.text
       const save=button('check',en()?'Save':'保存记忆',async()=>{
         if(input.value.trim()!==note.text)await apply('edit',input.value)
         else row.replaceChildren(copy,actions)
       })
       const cancel=button('close',en()?'Cancel':'取消编辑',()=>row.replaceChildren(copy,actions))
       row.replaceChildren(input,save,cancel)
       input.focus()
     }),button('trash',en()?'Remove':'删除本地记忆',()=>{
       if(confirm(en()?'Remove this local memory?':'删除这条本地记忆？历史消息和 FUGUE.md 会保留。'))return apply('remove')
     }))
     row.append(copy,actions)
     memoryHost.append(row)
   }
 }
 let projNoteCtrl=null, projNoteKey=''
 function renderProjConv(state){
   renderEpisodic(state)
   const pc=state?.projectConventions||{text:'',charBudget:4000,file:'FUGUE.md',storage:'repo'}
   const storageMode=pc.storage==='local'?'local':'repo'
   const nextText=typeof pc.text==='string'?pc.text:(pc.items||[]).map(x=>x.text).join('\n')
   const budget=pc.charBudget||4000
   const used=nextText.length
   const ruleBudget=state?.ruleBudget
   storageBar.replaceChildren()
   const stMeta=el('div','memStorageMeta')
   stMeta.append(el('strong','',en()?'Storage mode':'存储方式'),el('small','',storageMode==='local'?(en()?'Local only (.agent-runs/project-instructions.md, git-clean)':'仅本机保存（不污染 Git 仓库，适合团队/开源项目）'):(en()?'Repository FUGUE.md (shared with team)':'同步仓库 FUGUE.md（可随 Git 共享）')))
   const stControls=el('div','fgSegRow')
   const repoBtn=el('button','fgSegBtn'+(storageMode==='repo'?' active':''),en()?'FUGUE.md':'同步仓库 FUGUE.md')
   const localBtn=el('button','fgSegBtn'+(storageMode==='local'?' active':''),en()?'Local only':'仅本机保存')
   repoBtn.type=localBtn.type='button'
   const switchStorage=async target=>{
     if(target===storageMode||!state?.root)return
     if(projNoteCtrl?.dirty?.())return report('请先保存或取消对项目说明的编辑。')
     repoBtn.disabled=localBtn.disabled=true
     try{
       await api('memory',{root:state.root,op:'storage',mode:target,migrate:true})
       await sync()
       report(target==='local'?'已切换为仅本机保存项目说明（不会污染 Git）':'已切换为同步仓库 FUGUE.md')
     }catch(e){report(e)}finally{repoBtn.disabled=localBtn.disabled=false}
   }
   repoBtn.onclick=()=>switchStorage('repo')
   localBtn.onclick=()=>switchStorage('local')
   const budgetPill=el('span','memBudgetPill'+(pc.truncated||ruleBudget?.anyTruncated?' warn':''),`${used}/${budget} 字`+(ruleBudget?.anyTruncated?' · 有截断':''))
   stControls.append(repoBtn,localBtn,budgetPill)
   storageBar.append(stMeta,stControls)

   const external=(state?.projectRules||[]).filter(f=>f.name!=='FUGUE.md'&&f.name!=='本地项目说明').map(f=>f.name)
   const structuralKey=JSON.stringify([state?.root,state?.listed,storageMode,external,root.lang,pc.truncated])
   if(!projNoteCtrl||projNoteKey!==structuralKey){
     if(notesRoot&&projNoteCtrl){
       const field=projConvHost.querySelector('textarea')
       if(field&&projNoteCtrl.dirty())projectDrafts.set(notesRoot,field.value)
       else projectDrafts.delete(notesRoot)
     }
     if(notesRoot!==state?.root){
       planningAccess.open=false
       pool.open=false
       for(const panel of [models,run,environment,manage])panel.open=false
       projConvGroup.open=true
       ruleList.replaceChildren()
     }
     notesRoot=state?.root
     projNoteKey=structuralKey
     projNoteCtrl=buildPlainNoteCard(projConvHost,{
       textValue:nextText,
       maxLen:pc.charBudget||4000,
       placeholder:'例如，遵循项目代码风格，改完后运行单元测试',
       placeholderEn:'For example: "Follow existing code style", "Keep config backward compatible", "Run tests after edits"',
       helper:pc.truncated?'文件超过 4000 字，仅预览。请在文件编辑器中修改。':storageMode==='local'?'仅保存在本机 .agent-runs/project-instructions.md，不会进入 Git。':'保存至 FUGUE.md，供项目内的 Agent 共享。',
       helperEn:storageMode==='local'?'Saved locally in .agent-runs/project-instructions.md':'Saved in FUGUE.md',
       disabled:!state?.listed||pc.truncated,
       onSave:async (val,before)=>{
         const rootDir=state.root
         if(rootDir!==current()?.root)throw Error('项目已切换，请重新打开项目说明')
         await api('project-conventions',{root:rootDir,text:val,before})
         projectDrafts.delete(rootDir)
         await sync()
       },
     })
     if(projectDrafts.has(notesRoot)){
       const field=projConvHost.querySelector('textarea')
       field.value=projectDrafts.get(notesRoot)
       field.oninput()
     }
     extRules.replaceChildren()
     for(const rule of state?.projectRules||[])if(rule.name!=='FUGUE.md'){
       const details=el('details','rulesExtDetails')
       details.append(el('summary','',rule.name),el('pre','',rule.preview||''))
       extRules.append(details)
     }
     projConvGroup.append(extRules)
   }else{
     projNoteCtrl.syncValue(nextText)
   }
 }
 function projectSection(id,glyph,zh,english){
   const box=fold(project,zh,english)
   box.dataset.section=id
   const head=box.firstElementChild
   head.firstElementChild.replaceWith(icon(glyph,16))
   head.lastElementChild.before(el('small','sectionHint'))
   return box
 }
 const models=projectSection('models','model','模型与调度','Models & routing')
 function action(id,zh,english){
   const b=text('button',zh,english)
   b.id=id
   return b
 }
 const agent=el('button')
 agent.id='projectAgent'
 const projectPlanner=action('projectPlanner','选择模型','Choose model')
 row(models,'主 Agent','Main agent',projectPlanner,'可查阅当前项目源码、直接回答，或为自己和其他模型安排任务。','Can inspect the current project, answer questions, and assign tasks to itself or other models.')
 const linkMode=select('accountInheritance',[['follow','优先主 Agent 账号','Prefer main agent account'],['locked','锁定主 Agent 账号','Lock main agent account'],['pool','项目授权池','Project pool']])
 row(models,'智能分工范围','Automatic routing',linkMode,'优先模式允许限额时换号。锁定后本项目不自动换号，手动指定的分工仍有效。','Preferred accounts can relay on quota limits. Locking disables automatic account switches for this project. Explicit assignments remain valid.')
 linkMode.onchange=async()=>{
   const state=current(),planner=state.scheduling.planner||'',id=planner.slice(1).split(':')[0]
   const follow=linkMode.value!=='pool'
   if(follow&&id&&id!==state.routingOwner&&!state.scheduling.pool?.includes(id)&&!confirm('允许使用此主 Agent 账号执行本项目的任务？'))return refresh()
   try{
     await api('planner-choice',{root:state.root,planner,inheritAccount:follow,lockAccount:linkMode.value==='locked',owner:follow?id:''})
     await sync()
   }catch(e){report(e);refresh()}
 }
 row(models,'手动编排模型','Manual model',agent)
 const projectStrategy=select('projectStrategy',[['balanced','均衡','Balanced'],['economy','节省额度','Economy'],['quality','优先质量','Quality first'],['speed','优先速度','Speed first']])
 row(models,'调度策略','Routing strategy',projectStrategy,'控制本项目自动分工与多步规划时的成本、质量与速度倾向。','Balances cost, quality and speed for this project.')
 projectStrategy.onchange=async()=>{
   const st=current()
   if(!st?.root)return
   projectStrategy.disabled=true
   try{
     await api('dispatch-mode',{root:st.root,mode:projectStrategy.value})
     await sync()
     updateSend()
   }catch(e){report(e);refresh()}
   finally{projectStrategy.disabled=false}
 }
 const projectAutoExecute=el('button','prefsSwitch')
 projectAutoExecute.id='projectAutoExecute'
 projectAutoExecute.type='button'
 projectAutoExecute.setAttribute('role','switch')
 projectAutoExecute.setAttribute('aria-checked','false')
 row(models,'自主执行','Auto-execute',projectAutoExecute,'开启后，明确要求执行时可跳过方案确认卡片，在隔离工作区直接开工（合并前仍需你确认）。','Skip the plan confirmation card on explicit execution requests; merging still requires approval.')
 projectAutoExecute.onclick=async()=>{
   projectAutoExecute.disabled=true
   try{await toggleAutoExecute()}
   finally{projectAutoExecute.disabled=false}
 }
 const pool=el('details','projectPool')
 const poolHead=el('summary'),poolCount=el('span','poolCount')
 poolHead.append(text('span','项目分工授权','Project routing access'),poolCount,icon('down',15))
 pool.append(poolHead)
 const members=el('div')
 pool.append(members)
 models.append(pool)
 let poolKey=''
 function renderPool(state){
   if(!state?.root)return
   const owner=state.routingOwner
   const cfg=state.scheduling||{}
   const linked=cfg.inheritAccount!==false&&cfg.plannerOwner&&cfg.planner?.split(':')[0]==='@'+cfg.plannerOwner?cfg.plannerOwner:''
   const enabled=new Set([owner,linked,...(cfg.pool||[])])
   const ids=state.agents.filter(id=>enabled.has(id)||state.availableAgents.includes(id))
   pool.hidden=ids.length<2
   const key=JSON.stringify([state.root,owner,linked,ids,[...enabled],state.profiles,root.lang])
   if(key===poolKey)return
   poolKey=key
   members.replaceChildren()
   const count=ids.filter(id=>enabled.has(id)).length
   poolCount.textContent=en()?count+' of '+ids.length+' enabled':'已授权 '+count+' / '+ids.length
   const byProtocol=id=>state.profiles?.[id]?.protocol||id
   const order=[...new Set(ids.map(byProtocol))]
   for(const id of ids.toSorted((a,b)=>order.indexOf(byProtocol(a))-order.indexOf(byProtocol(b)))){
     const line=el('label','projectPoolMember'),tick=el('input')
     tick.type='checkbox'
     tick.checked=enabled.has(id)
     tick.disabled=id===owner||id===linked
     const name=state.profiles?.[id]?.label||agentLabel(id)
     tick.setAttribute('aria-label',name)
     line.append(mark(byProtocol(id)),el('span','memberName',name))
     line.title=name
     if(id===linked||id===owner){
       const role=id===linked?(en()?'Follows planner':'跟随规划'):(en()?'Project owner':'项目主账号')
       const badge=el('small','memberBadge',role)
       badge.prepend(icon('lock',11))
       line.append(badge)
     }
     line.append(tick)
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
   members.inert=custom.inert=list.inert=learning.inert=true
   try{
     await api('dispatch-preferences',{patch})
     await sync()
   }catch(error){poolKey='';renderPool(current());restorePreferenceFields(current());report(error)}
   finally{members.inert=custom.inert=list.inert=learning.inert=false}
 }
 function restorePreferenceFields(state){
   const values={...defaultPreferences,...state?.scheduling?.preferences}
   for(const [k,field] of Object.entries(fields))field.value=String(values[k])
 }
 for(const [key,zh,english] of [['quality','交付质量','Quality'],['cost','节省额度','Quota savings'],['speed','执行速度','Speed'],['continuity','上下文延续','Context continuity'],['expiring','优先使用即将重置的额度','Use expiring quota first']]){
   const toggle=typeof defaultPreferences[key]==='boolean'
   const control=fields[key]=select('routing-'+key,toggle?[['true','开启','On'],['false','关闭','Off']]:[['0','较低','Lower'],['1','标准','Normal'],['2','较高','Higher']])
   row(custom,zh,english,control)
   control.onchange=()=>savePreferences({[key]:toggle?control.value==='true':Number(control.value)})
 }
 const learningToggles={}
 for(const [key,zh,english] of [
   ['choices','学习手动编排习惯','Learn from manual routing'],
   ['history','参考历史表现','Use past performance'],
   ['projectFirst','优先参考当前项目','Prioritize this project'],
 ]){
   const button=learningToggles[key]=el('button','prefsSwitch')
   button.id='learn-'+key
   button.setAttribute('role','switch')
   button.onclick=()=>savePreferences({[key]:button.getAttribute('aria-checked')!=='true'})
   row(learning,zh,english,button)
 }
 const learnedCount=el('small','plainNoteCount'),historyList=el('div','habitList'),learningStats=el('div','learningStats')
 learning.querySelector('summary').lastChild.before(learnedCount)
 learning.append(learningStats,historyList)
 let learningKey=''
 function renderLearning(state){
   const rules=state?.learning||[],prefs={...defaultPreferences,...state?.scheduling?.preferences}
   const {examples=0,used=0,delivered=0,clean=0}=state?.learningReport||{}
   for(const [key,button] of Object.entries(learningToggles)){
     button.setAttribute('aria-checked',String(prefs[key]))
     button.disabled=key==='projectFirst'&&!prefs.choices
   }
   const language=Number(en()),name=map=>map?.[language]||''
   learnedCount.textContent=!prefs.choices?(en()?'Paused':'已暂停'):(en()?rules.length+' patterns':rules.length+' 条习惯')
   learningStats.hidden=!prefs.choices
   const stats=[en()?examples+' manual tasks in this project':'本项目手动编排 '+examples+' 次']
   if(used)stats.push(en()?'Used in '+used+' tasks, '+delivered+' delivered, '+clean+' without rework':
     '参考习惯 '+used+' 次，交付 '+delivered+' 次，未返工 '+clean+' 次')
   else if(!rules.length)stats.push(en()?'Patterns appear after 3 consistent deliveries':'同类选择成功交付 3 次后开始参考')
   learningStats.textContent=stats.join(' · ')
   const key=JSON.stringify([state?.root,language,rules])
   if(key===learningKey)return
   learningKey=key
   historyList.replaceChildren()
   for(const r of rules){
     const line=el('div','habitRow'),description=el('div')
     const stage=[name(topics[r.topic]),name(roles[r.role])].filter(Boolean)
     const model=r.kind==='model'?JSON.parse(r.value)[1]:r.model
     let value=formatModelName(model)
     if(r.kind==='workflow')value=name(workflows[r.value])
     if(r.kind==='effort'){
       stage.push(en()?r.level+' complexity':({low:'简单',medium:'常规',high:'复杂'})[r.level])
       value+=' · '+(en()?r.value+' effort':effortLabel(r.value)+'强度')
     }
     const scope=r.local?name(['仅当前项目','Project only']):r.cross?name(['跨项目','Across projects']):name(['本项目','This project'])
     const matches=r.kind==='workflow'&&r.role!=='steps'?(en()?r.count+' tasks':r.count+' 次'):r.count+'/'+r.total
     const meta=[scope,matches,r.pinned&&name(['已固定','Pinned']),r.muted&&name(['已暂停','Paused'])].filter(Boolean)
     const title=[...stage,value].join(' · ')
     description.append(el('span','',title),el('small','',meta.join(' · ')))
     description.title=title+'\n'+meta.join(' · ')
     const select=el('select','habitActions')
     select.setAttribute('aria-label',(en()?'Manage ':'管理')+title)
     select.add(new Option(en()?'Manage':'管理',''))
     select.options[0].hidden=true
     for(const [action,zh,english] of [
       ['pin',r.pinned?'取消固定':'固定偏好',r.pinned?'Unpin':'Pin preference'],
       ['mute',r.muted?'恢复使用':'暂停使用',r.muted?'Resume':'Pause'],
       ['local',r.local?'允许跨项目参考':'仅当前项目',r.local?'Allow sharing':'Project only'],
       ['forget','忘记这条习惯','Forget pattern']
     ])select.add(new Option(en()?english:zh,action))
     select.onchange=async()=>{
       const action=select.value
       select.value=''
       if(!action||current().root!==state.root)return
       select.disabled=true
       try{
         await api('learning-control',{root:state.root,group:r.group,value:r.value,action})
         await sync()
         historyList.querySelectorAll('select')[rules.indexOf(r)]?.focus({preventScroll:true})
       }catch(error){report(error)}
       finally{select.disabled=false}
     }
     line.append(description,select)
     historyList.append(line)
   }
 }
 const forget=action('routingForget','重新学习','Start fresh')
 row(learning,'全部项目的学习记录','All projects',forget,'清除已学偏好，从现在起学习。保留任务和用量记录。','Reset learning for all projects. Keeps tasks and usage.')
 forget.onclick=()=>{
   if(confirm(en()?'Reset learning for all projects? Tasks and usage will be kept.':'重新学习所有项目的习惯和表现？将清除固定等学习设置，保留任务与用量记录。'))
     savePreferences({forget:true})
 }
 const reset=action('routingReset','恢复默认','Reset')
 row(custom,'调度偏好','Routing preferences',reset,'包括账号优先级和偏好模型，不改变接力权限。','Includes account and model preferences. Relay permissions are unchanged.')
 reset.onclick=()=>savePreferences({reset:true})
 const reserve=select('settingsReserve',[['0','不预留','None'],['5','5%','5%'],['10','10%','10%'],['20','20%','20%']])
 row(globalStrategyGroup,'预留额度','Quota reserve',reserve,'全局生效。自动调度会跳过额度未知或达到预留线的账号。','Global. Auto scheduling skips accounts with unknown quota or at the reserve threshold.')
 const policy=select('settingsPolicy',[['complex','仅复杂任务','Complex tasks only'],['manual','仅手动指定','Manual only'],['never','禁止使用','Never'],['allow','允许自动选择','Allow automatic selection']])
 row(globalStrategyGroup,'高消耗模型','High-cost models',policy,'全局生效，控制高消耗旗舰模型的使用底线。','Global guardrail for high-cost flagship models.')
 const failover=select('settingsFailover',[
   ['pool-wait','授权接力，耗尽后等待','Switch, then wait'],['auto','仅授权接力','Switch only'],
   ['wait','等待原账号恢复','Wait for recovery'],['pause','暂停任务','Pause']])
 row(globalStrategyGroup,'额度不足时','On quota limit',failover)
 const relayScope=select('settingsRelayScope',[
   ['exact','仅同模型、同思考强度','Same model and effort only'],
   ['effort','允许同模型调整强度','Allow another effort'],
   ['provider','允许同平台更换模型','Allow other models on this provider'],
   ['any','允许跨平台接力','Allow other providers']])
 row(globalStrategyGroup,'自动接力范围','Relay scope',relayScope,'优先消耗 2.5 小时内即将重置的临期 5h 额度；固定模型默认仅在同模型授权账号间自动续跑，跨平台接力可在此放开或随时在桌面/手机端一键授权。','Prioritize soon-expiring 5h quota first. Pinned models auto-resume across same-model authorized accounts; cross-vendor relay can be enabled here or authorized per task from desktop/mobile.')
 relayScope.onchange=async()=>{
   relayScope.disabled=true
   try{await api('planning-policy',{relayScope:relayScope.value});await sync();updateSend()}
   catch(e){report(e);refresh()}
   finally{relayScope.disabled=!['auto','pool-wait'].includes(failover.value)}
 }
 failover.onchange=async()=>{
   failover.disabled=true
   try{await api('planning-policy',{failover:failover.value});await sync();updateSend()}
   catch(e){report(e);refresh()}
   finally{failover.disabled=false}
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
 row(globalContextGroup,'并行上限','DAG parallel limit',concurrency,'全局默认。不同范围的独立任务可并行。','Global default. Independent tasks can run in parallel.')
 const compactThreshold=select('settingsCompactThreshold',[['0','跟随 CLI 默认','CLI default'],['60','60% 时自动压缩','Auto-compact at 60%'],['75','75% 时自动压缩','Auto-compact at 75%'],['85','85% 时自动压缩','Auto-compact at 85%']])
 row(globalContextGroup,'自动压缩阈值','Auto-compact threshold',compactThreshold,'全局生效。Codex / Claude 走原生阈值，Antigravity 调用原生压缩，其余支持计量的 CLI 轮后自动交接压缩。','Global. Native on Codex/Claude/Antigravity; automatic handoff compaction on other metered CLIs.')
 const maxSubtasks=select('settingsMaxSubtasks',[['0','关闭动态委派 (0)','Disabled (0)'],['2','最多 2 个子任务','Up to 2 subtasks'],['4','最多 4 个子任务','Up to 4 subtasks'],['8','最多 8 个子任务','Up to 8 subtasks']])
 row(globalAdvanced,'动态委派上限','Dynamic subtask limit',maxSubtasks,'每个目标执行中可追加的子任务数。0 表示关闭，不影响已确认的初始分工。仍受调用次数、并发和额度限制。','Extra tasks per goal during execution. Zero disables dynamic delegation. Call, quota and concurrency limits still apply.')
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
 const run=projectSection('execution','shield','权限与执行','Permissions & execution')
 const checksBox=group(run,'原生检查命令','Native project checks')
 const checksWrap=el('div','projectChecksPanel')
 checksBox.append(checksWrap)
 let checksRoot='', checksLoading=false
 function renderProjectChecks(data){
   checksWrap.replaceChildren()
   const isEn=en()
   const readOnly=!!data?.readOnly
   const checks=Array.isArray(data?.checks)?data.checks:[]
   const suggestions=(Array.isArray(data?.suggestions)?data.suggestions:[])
     .filter(s=>!checks.some(c=>c.command===s.command))
   const intro=el('div','projectChecksHint',readOnly
     ?(isEn?'Check commands can only be edited on the local host. Remote devices may run approved checks.':'检查命令仅允许在本机修改，远程设备只能触发已批准检查。')
     :(isEn?'Host-approved commands run directly in task worktrees with zero LLM tokens (also triggerable from mobile).':'由本机批准后，可在隔离工作区零 Token 一键复验（支持手机端触发）。'))
   checksWrap.append(intro)
   const saveList=async(nextChecks)=>{
     const rootDir=current()?.root
     if(!rootDir||readOnly)return
     try{
       const saved=await api('project-checks',{root:rootDir,op:'save',checks:nextChecks})
       renderProjectChecks(saved)
     }catch(err){report(err)}
   }
   if(checks.length){
     const list=el('div','projectChecksList')
     for(const item of checks){
       const line=el('div','projectCheckItem')
       const sw=el('button','prefsSwitch')
       sw.type='button'
       sw.setAttribute('role','switch')
       sw.setAttribute('aria-checked',String(item.enabled!==false))
       sw.disabled=readOnly
       sw.onclick=()=>saveList(checks.map(c=>c.id===item.id?{...c,enabled:c.enabled===false}:c))
       const info=el('div','projectCheckInfo')
       info.append(el('strong','',item.name),el('code','',item.command))
       const del=el('button','plainNoteCancel',isEn?'Remove':'删除')
       del.type='button'
       del.disabled=readOnly
       del.onclick=()=>saveList(checks.filter(c=>c.id!==item.id))
       line.append(sw,info,del)
       list.append(line)
     }
     checksWrap.append(list)
   }else{
     checksWrap.append(el('div','projectChecksEmpty',isEn?'No approved checks yet.':'尚未批准任何检查命令。'))
   }
   if(!readOnly&&suggestions.length){
     const sugRow=el('div','projectChecksSuggest')
     sugRow.append(el('small','',isEn?'Detected scripts (click to approve):':'检测到项目脚本（点击批准）：'))
     for(const s of suggestions){
       const addBtn=el('button','plainNoteCancel',`+ ${s.name} (${s.command})`)
       addBtn.type='button'
       addBtn.onclick=()=>saveList([...checks,{name:s.name,command:s.command,enabled:true}])
       sugRow.append(addBtn)
     }
     checksWrap.append(sugRow)
   }
   if(!readOnly){
     const form=el('div','projectChecksAdd')
     const nameIn=el('input'), cmdIn=el('input')
     nameIn.placeholder=isEn?'Check name (e.g. Unit tests)':'名称（如：单元测试）'
     cmdIn.placeholder=isEn?'Command (e.g. npm test)':'命令（如：npm test）'
     const addBtn=el('button','plainNoteSave',isEn?'Approve & add':'批准添加')
     addBtn.type='button'
     addBtn.onclick=()=>{
       const cmd=cmdIn.value.trim()
       if(!cmd)return report(isEn?'Please enter a command':'请输入检查命令')
       saveList([...checks,{name:nameIn.value.trim()||cmd,command:cmd,enabled:true}])
     }
     form.append(nameIn,cmdIn,addBtn)
     checksWrap.append(form)
   }
 }
 async function refreshProjectChecks(force=false){
   const rootDir=current()?.root
   if(!rootDir||checksLoading||(!force&&checksRoot===rootDir))return
   checksLoading=true
   try{
     const data=await api('project-checks',{root:rootDir})
     if(current()?.root===rootDir){
       checksRoot=rootDir
       renderProjectChecks(data)
     }
   }catch{}
   finally{checksLoading=false}
 }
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
 const accessTitle=el('summary')
 accessTitle.append(text('span','审批规则与工作区','Advanced permissions'),icon('right',14))
 planningAccess.append(accessTitle)
 const globalAccess=group(general,'权限默认值','Permission defaults')
 const routineAccess=[['default','请求批准','Request approval'],['auto','智能审批','Auto-approve']]
 const defaultAccess=select('defaultAccess',routineAccess)
 row(globalAccess,'默认审批','Default approval',defaultAccess,'总览和项目默认沿用，单独设置的除外。','Applies to the console and projects unless overridden.')
 defaultAccess.onchange=async()=>{
   defaultAccess.disabled=true
   try{await api('control',{op:'policy',key:'defaultAccess',value:defaultAccess.value});await sync()}
   catch(error){report(error)}finally{defaultAccess.disabled=false;updatePermission()}
 }
 const access=select('agentPermission',[['inherit','跟随全局','Use global default'],...routineAccess])
 const help=el('small')
 row(run,'执行权限','Agent permissions',access).firstChild.append(help)
 let pendingGrant=null
 const permTrigger=$('#permissionTrigger'), permMenu=$('#permissionMenu')
 const permMeta={
   readonly:{icon:'eye',zh:'只读',en:'Read-only',descZh:'仅分析与排查，不修改任何文件',descEn:'Inspect and analyze without edits'},
   default:{icon:'lock',zh:'请求审查',en:'Request review',descZh:'在工作区内修改；敏感或越界操作前先询问',descEn:'Edit inside workspace; ask before sensitive actions'},
   auto:{icon:'shield',zh:'自动',en:'Auto',descZh:'自动决定常规命令与修改，高危操作仍受规则保护',descEn:'Auto-approve routine commands within project guardrails'},
   full:{icon:'shieldAlert',zh:'完全访问',en:'Full access',descZh:'可跨目录和联网，发送前需二次确认',descEn:'Disk and network access, confirm before sending'},
 }
 async function applyPermission(mode){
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
   access.value=state?.projectPermission||'inherit'
   defaultAccess.value=state?.defaultAccess||'default'
   const info=permMeta[mode]||permMeta.default
   const saved=permMeta[state?.permission]||permMeta.default
   help.textContent=access.value==='inherit'?(en()?saved.en:saved.zh):(en()?saved.descEn:saved.descZh)
   access.dataset.mode=access.value
   $('#settingsToggle').toggleAttribute('data-pending-access',pendingGrant?.mode==='full')
   if(permTrigger){
     permTrigger.dataset.mode=mode
     permTrigger.replaceChildren(icon(info.icon,14),el('span','',(en()?info.en:info.zh)+(pendingGrant?(en()?' · Once':' · 本次'):'')),icon('down',13))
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
     permMenu.replaceChildren()
     permMenu.append(el('div','permGroupLabel',en()?'Task permissions (low → high)':'本次任务权限（按风险递增）'))
     const capNote=caps?`${activeAgent||'当前 CLI'} 实测支持：${(caps.permissions||['default','auto','readonly','full']).map(k=>permMeta[k]?.zh||k).join(' / ')}`:'各 CLI 沙箱能力以实际协议为准'
     for(const key of ['readonly','default','auto','full']){
       const inherited=key===savedDefault
       if(!inherited&&!supported.has(key))continue
       const info=permMeta[key]
       const title=en()?info.en:info.zh
       const selected=(tempMode||savedDefault)===key
       const badge=inherited?(en()?'Project default':'项目默认'):(selected&&tempMode?(en()?'This run':'仅本次'):'')
       permMenu.append(permissionItem(key,title,en()?info.descEn:info.descZh,selected,()=>{
         permMenu.hidePopover()
         pendingGrant=inherited?null:{root:state.root,mode:key,agent:getActiveAgent?.(),revision:state.bindingRevision}
         if(key==='readonly'&&getDirect?.())toggleDirect?.()
         updatePermission()
       },{icon:info.icon,badge,badgeInfo:inherited?capNote:'',tooltip:capNote}))
     }
     permMenu.append(el('div','permDivider'))
     const isDirect=!!getDirect?.()
     const isoBtn=el('button','permOption permWsRow'+(isDirect?' directActive':''))
     isoBtn.type='button'
     isoBtn.disabled=!!state?.folder||tempMode==='readonly'
     isoBtn.setAttribute('aria-pressed',String(isDirect))
     const isoTop=el('div','permOptionHead')
     isoTop.append(icon(isDirect?'unlock':'shield',15),el('strong','',en()?'Workspace':'工作区'),
       el('span','permWsPill'+(isDirect?' warn':''),isDirect?(en()?'Direct write · once':'本次直写（点击恢复隔离）'):(en()?'Isolated copy':'隔离副本（点击切直写）')))
     isoBtn.title=isDirect?'直接修改主目录，点击恢复隔离副本':'在独立 Worktree 副本中修改，不影响主分支'
     isoBtn.append(isoTop)
     isoBtn.onclick=()=>{permMenu.hidePopover();toggleDirect?.()}
     if(!state?.folder)permMenu.append(isoBtn)

     const manageLink=el('button','permManageLink')
     manageLink.type='button'
     manageLink.textContent=en()?'Project permissions and rules…':'项目权限与审批规则…'
     manageLink.onclick=()=>{
       permMenu.hidePopover()
       openProjectSettings('permissions').catch(report)
     }
     permMenu.append(manageLink)

     openPermissions(permTrigger,permMenu,true)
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
   if(['auto','full'].includes(pendingGrant.mode)&&(pendingGrant.agent!==getActiveAgent?.()||pendingGrant.revision!==current()?.bindingRevision)){
     pendingGrant=null
     updatePermission()
     throw Error(en()?'Account changed. Confirm task permissions again.':'账号已变化，请重新选择本次任务权限。')
   }
   if(pendingGrant.mode==='readonly'){
     return {readOnly:true}
   }
   if(['default','auto'].includes(pendingGrant.mode))return {taskPermission:pendingGrant.mode}
   return confirmAccess(project)?{fullAccess:true}:{}
 }
 const ruleList=el('div','ruleList')
 async function loadRules(remove){
   const root=current().root
   const {rules}=await api('approval-rules',{root,remove})
   if(root!==current()?.root)return
   ruleList.replaceChildren()
   for(const key of rules){
     const [agent,type,value,account]=JSON.parse(key)
     const item=el('div','ruleRow')
     const revoke=el('button','textButton',en()?'Revoke':'撤销')
     revoke.onclick=()=>loadRules(key).catch(report)
     const suffix=account?'':(en()?' · Expired':' · 已失效')
     item.append(el('span','',agent+' · '+(type==='command'?'':type+'://')+value+suffix),revoke)
     ruleList.append(item)
   }
 }
 planningAccess.ontoggle=()=>{if(planningAccess.open)loadRules().catch(report)}
 planningAccess.append(ruleList)
 run.append(planningAccess)
 const environment=projectSection('environment','monitor','项目环境','Project environment')
 const envInfo=el('div','envInformation')
 environment.append(envInfo)
 environment.ontoggle=async()=>{
   if(!environment.open)return
   const dir=current().root
   try{
     const result=await api('control',{root:dir,op:'diagnostic'})
     if(dir===current()?.root)envInfo.textContent=result.message
   }catch(e){report(e)}
 }
 const manage=projectSection('advanced','settings','高级设置','Advanced')
 const clearRecords=action('clearProjectRecords','清空记录','Clear history')
 row(manage,'任务清单与记录','Task list and history',clearRecords)
 clearRecords.onclick=async()=>{
   const target=current().root
   if(!confirm('清空此项目的任务清单、草稿和执行记录？此操作无法撤销，项目源码将保留。'))return
   try{await resetProject(target)}catch(e){report(e)}
 }
 async function toggleAutoExecute(next){
   const state=current()
   if(!state?.root)return false
   const target=typeof next==='boolean'?next:!state.scheduling?.autoExecute
   if(target&&!state.scheduling?.autoExecute){
     const warning=en()
       ? 'Enable automatic execution?\n\nFugue will skip the allocation confirmation step and immediately start running tasks using your authorized agent quotas in an isolated worktree. Merging changes into your branch still requires your approval.'
       : '开启「自主执行」？\n\n明确要求执行时，主 Agent 可跳过方案确认，在隔离工作区自行完成或分配给已授权模型，消耗相应账号的额度。合并改动到项目分支前仍需你最终确认。'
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
 const typing=group(keys,'输入与发送','Composer & attachments')
 const enter=select('enterPreference',[
   ['enter','Enter','Enter'],
   ['ctrl-enter','Ctrl+Enter','Ctrl+Enter'],
 ])
 row(typing,'发送方式','Send with',enter)
 const newline=el('div','prefsRow shortcutRow fixed')
 typing.append(newline)
 const resetAll=text('button','恢复全部默认','Reset all')
 resetAll.type='button'
 resetAll.className='shortcutResetAll'
 keys.querySelector('.prefsSectionHead').append(resetAll)
 const keyNotice=el('div','shortcutNotice')
 keyNotice.hidden=true
 const results=el('div')
 keys.append(keyNotice,results)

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
   const nextLine=FIXED_SHORTCUTS.find(i=>i.id==='newline')
   newline.replaceChildren(el('span','shortcutName',en()?nextLine.en:nextLine.zh),renderCaps(nextLine.key(currentSendMode())))
   for(const line of typing.querySelectorAll('.shortcutRow:not(.fixed)'))line.remove()
   const bindings=currentBindings()
   const customCount=Object.keys(bindings).length
   resetAll.hidden=!customCount
   results.replaceChildren()
   for(const grp of SHORTCUT_GROUPS){
     let block=grp.id==='composer'?typing:null
     for(const item of grp.items){
       const activeCombo=resolveBinding(item.id,bindings)
       const isCustom=activeCombo!==item.def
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
 }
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
   renderUserPrefs(state)
   renderModelStrengths(state)
   renderProjConv(state)
   renderMemory(state)
   renderPool(state)
   storage.value=state?.localPlan?'local':'project'
   strategyRow.hidden=false
   strategy.value=state?.scheduling?.mode||'balanced'
   const description={
     balanced:['兼顾质量、速度与用量','Balance quality, speed and usage'],
     quality:['优先保障复杂任务的交付质量','Prioritize reliable results for complex tasks'],
     economy:['优先降低完成任务的实际用量','Reduce quota per successful task'],
     speed:['优先缩短完成任务所需的时间','Prioritize faster delivery']
   }
   const hint=description[strategy.value]||description.balanced
   strategyRow.querySelector('small').textContent=en()?hint[1]:hint[0]
   custom.hidden=strategyRow.hidden
   restorePreferenceFields(state)
   renderLearning(state)
   reserve.value=String(state?.scheduling?.reserve||0)
   policy.value=state?.scheduling?.expensive||'allow'
   const mode=state?.scheduling?.failover??'pool-wait'
   const waiting=mode==='pool-wait'||mode==='wait'
   failover.value=mode
   relayScope.value=state?.scheduling?.relayScope||'exact'
   relayScope.disabled=!['auto','pool-wait'].includes(mode)
   linkMode.value=state?.scheduling?.lockAccount?'locked':state?.scheduling?.inheritAccount===false?'pool':'follow'
   projectStrategy.value=state?.scheduling?.mode||'balanced'
   projectAutoExecute.setAttribute('aria-checked',String(!!state?.scheduling?.autoExecute))
   const planner=state?.scheduling?.planner
   if(planner){
     const [id,spec]=planner.slice(1).split(':')
     const [model,level]=decodeURIComponent(spec||id).split('~')
      const effort=en()?level:({minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高'}[level]||level)
      projectPlanner.textContent=[formatModelName(model),effort].filter(Boolean).join(' · ')
     projectPlanner.title=agentLabel(id)+' · '+projectPlanner.textContent
   }else {projectPlanner.title='';projectPlanner.textContent=en()?'Choose model':'选择模型'}
   models.querySelector('.sectionHint').textContent=projectPlanner.textContent
   run.querySelector('.sectionHint').textContent=access.selectedOptions[0]?.textContent||''
   environment.querySelector('.sectionHint').textContent=state?.folder?(en()?'Local folder':'本地文件夹'):'Git'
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
   page.setAttribute('aria-label',en()?'Settings':'设置')
   drawKeys()
   refreshProjectChecks(false)
 }
 let previous
 function show(open){
   if(open===!page.hidden)return
   recordingId=null
   showKeyNotice('')
   if(open){
     refreshRemote().catch(report)
     previous=document.activeElement
     userPrefsGroup.append(userPrefsHost)
     userNoteCtrl?.placeCount()
     refresh()
   }
   page.hidden=!open
   $('#shell').inert=open
   $('aside').inert=open
   $('#settingsToggle').setAttribute('aria-expanded',String(open))
   if(open)side.querySelector('[aria-current=page]')?.focus({preventScroll:true})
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
   if($('dialog').open||$('#agentMention:not([hidden])')||document.querySelector(':popover-open,select:open'))return
   if(matchesAction(e,'toggleSettings',currentBindings())){
     e.preventDefault();e.stopImmediatePropagation()
     if(!e.repeat)show(page.hidden)
   }else if(!page.hidden&&e.key==='Escape'){
     e.preventDefault();e.stopImmediatePropagation()
     if(!editor.hidden)backToProviders()
     else show(false)
   }
 },true)
 selectTab('general')
 refresh()
 return {
   show,
   quick,placeProject,
   showProject(section){
     placeProject()
     refresh()
     if(section==='instructions')projConvGroup.open=true
     if(section==='permissions')run.open=planningAccess.open=true
     const scroller=$('#projectSettings').parentElement
     scroller.scrollTop=section==='permissions'?Math.max(0,planningAccess.getBoundingClientRect().top-scroller.getBoundingClientRect().top+scroller.scrollTop-20):0
     if(section==='instructions')projConvHost.querySelector('textarea')?.focus({preventScroll:true})
   },
   refreshModels(){if(!page.hidden)renderModelStrengths(current())},
   openTab(name){show(true);if(tabs.has(name))selectTab(name)},
   confirmAccess,
   renderTheme(theme){root.dataset.theme=theme;syncFavicon()},
   consumeGrant,
   nextGrant:project=>pendingGrant?.root===project?pendingGrant:null,
   completeGrant(grant){if(grant===pendingGrant){pendingGrant=null;updatePermission()}},
   toggleAutoExecute,
   refresh(){updatePermission();if(!page.hidden||!$('#projectSettings').hidden)refresh();else if(!quickPane.hidden)refresh()}
 }
}
