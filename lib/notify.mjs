const titles={needs_approval:'需审批',needs_input:'待确认',review_ready:'待验收',blocked:'异常提醒',failed:'异常提醒'}
export const channels=['bark','ntfy','telegram','feishu','wecom','dingtalk','webhook']
export function validateChannel(c){
  if(!channels.includes(c.type))throw Error('未知通知通道')
  for(const url of [c.url,c.base].filter(Boolean)){
    const u=new URL(url)
    if(u.protocol!=='https:'&&!(u.protocol==='http:'&&u.hostname==='127.0.0.1'))throw Error('请使用 HTTPS')
    if(u.username||u.password)throw Error('请勿在网址中包含登录信息')
  }
  if(!c.url||c.type==='telegram'&&!c.chat)throw Error('请填写通知地址和所需参数')
  if(c.quiet&&!/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/.test(c.quiet))throw Error('静音时段格式应为 23:00-08:00')
  return {type:c.type,url:c.url,base:c.base,chat:c.type==='telegram'?String(c.chat):undefined,quiet:c.quiet}
}
function muted(range,date){
  if(!range)return false
  const [a,b]=range.split('-'),t=[date.getHours(),date.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':')
  return a>b?t>=a||t<b:t>=a&&t<b
}
// Only construct messages from bounded metadata. Never serialize a run or command arguments.
function message(event,c){
  const {status,id,project,pr,count,command,conflict,ci}=event
  const title=event.test?'Fugue 测试通知':'['+titles[status]+'] '+(/^[\p{L}\p{N} ._-]{1,48}$/u.test(project||'')?project:'Fugue')
  const number=Number.isSafeInteger(pr)?'PR #'+pr+' ':''
  const task=/^[a-f0-9-]{32,36}$/i.test(id||'')?'任务 '+id.slice(0,8)+' · ':''
  const executable=String(command||'').match(/^(git|npm|node|python|cargo|go|pnpm|yarn|curl|bash|powershell)\b/i)?.[1]
  const body=event.test?'通知通道已连接':task+number+({
    needs_approval:(executable||'命令或域名')+' 等待审批',
    needs_input:'请打开任务回答待确认问题',
    review_ready:number?'可推回':'改动 '+(Number.isSafeInteger(count)?count:0)+' 个文件',
    failed:ci?'远端检查失败':'执行失败',
    blocked:conflict?'存在冲突':'任务受阻'
  })[status]
  const url=c.base?new URL('/'+(/^[a-z0-9_-]{1,80}$/i.test(id||'')?'#run='+encodeURIComponent(id):''),c.base).href:''
  return {title,body,url}
}
function payload(c,m){
  const {title,body,url}=m,text=[title,body,url].filter(Boolean).join('\n')
  switch(c.type){
    case 'telegram':return {chat_id:c.chat,text,disable_web_page_preview:true}
    case 'feishu':return {msg_type:'text',content:{text}}
    case 'wecom':
    case 'dingtalk':return {msgtype:'text',text:{content:text}}
    default:return m
  }
}
export function createNotifier(getConfig,{send=fetch,now=Date.now,timeout=AbortSignal.timeout.bind(AbortSignal),warn=console.warn}={}){
  const recent=new Map()
  return async function notify(event){
    try{
      const c=getConfig(),time=now()
      if(!c)return false
      if(!event.test){
        if(!Object.hasOwn(titles,event.status)||muted(c.quiet,new Date(time)))return false
        for(const [k,t] of recent)if(time-t>=300000)recent.delete(k)
        const key=JSON.stringify([event.project,event.id,event.status])
        if(recent.has(key))return false
        recent.set(key,time)
      }
      await Promise.resolve()
      const m=message(event,c),ntfy=c.type==='ntfy'
      const res=await send(c.url,{method:'POST',redirect:'error',signal:timeout(5000),
        headers:ntfy?{'Content-Type':'text/plain; charset=utf-8',...(m.url?{Click:m.url}:{})}:{'Content-Type':'application/json'},
        body:ntfy?m.title+'\n'+m.body:JSON.stringify(payload(c,m))})
      if(!res.ok)throw Error()
      if(['telegram','feishu','wecom','dingtalk','bark'].includes(c.type)){
        const result=await res.json()
        if(result.ok===false||result.errcode||result.code&&result.code!==200)throw Error()
      }else await res.body?.cancel()
      return true
    }catch{warn('Fugue notification failed');return false}
  }
}
