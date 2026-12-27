import fs from 'node:fs'
import path from 'node:path'
import {randomBytes,randomInt,scryptSync,timingSafeEqual} from 'node:crypto'
import {isIP} from 'node:net'

const secret=()=>randomBytes(32).toString('hex')
const lifetime=14*86400
export function localMcp(req){
  return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && !Object.keys(req.headers).some(k=>/^(forwarded|x-forwarded-.*|x-real-ip)$/i.test(k))
}
export function createRemoteAuth(home,env=process.env,now=Date.now){
  const file=path.join(home,'remote-auth.json')
  let config=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{}
  const enabled=env.FUGUE_REMOTE===undefined?!!config.enabled:env.FUGUE_REMOTE==='1'
  const host=enabled&&env.FUGUE_HOST||'127.0.0.1'
  const proxy=env.FUGUE_TRUST_PROXY==='1'
  const hosts=[host,'localhost',...(env.FUGUE_ALLOWED_HOSTS||'').split(',')].map(h=>h.trim().toLowerCase())
  const sessions=new Map(), failures=new Map()
  let pairing
  function save(patch,password){
    const next={...config,...patch}
    if(password){
      const salt=randomBytes(16)
      next.salt=salt.toString('hex')
      next.hash=scryptSync(password,salt,64).toString('hex')
    }
    fs.mkdirSync(home,{recursive:true})
    const tmp=file+'.'+secret()
    fs.writeFileSync(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'})
    fs.renameSync(tmp,file)
    config=next
  }
  if(enabled&&!config.hash&&env.FUGUE_REMOTE_PASSWORD)save({},env.FUGUE_REMOTE_PASSWORD)
  function secure(req){
    return !!req.socket.encrypted||proxy&&req.headers['x-forwarded-proto']==='https'
  }
  function allowed(req){
    const h=req.headers.host?.toLowerCase()
    if(!h||!/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?$/.test(h))return false
    let origin
    try{origin=new URL((secure(req)?'https://':'http://')+h)}catch{return false}
    if(!hosts.includes(h)&&!hosts.includes(origin.hostname)&&!hosts.includes(origin.hostname.replace(/^\[|\]$/g,''))&&!/^[a-z0-9.-]+\.ts\.net$/.test(origin.hostname))return false
    if(req.headers.origin!==undefined&&req.headers.origin!==origin.origin)return false
    return req.method!=='POST'||[undefined,'same-origin','none'].includes(req.headers['sec-fetch-site'])
  }
  function issue(){
    pairing={code:String(randomInt(1000000)).padStart(6,'0'),expires:now()+300000}
    return pairing.code
  }
  function drop(id){
    const session=sessions.get(id)
    clearTimeout(session?.timer)
    sessions.delete(id)
    for(const res of session?.streams||[])res.end()
  }
  function revoke(){
    pairing=null
    for(const id of sessions.keys())drop(id)
  }
  function sweep(){
    for(const [id,s] of sessions)if(s.expires<=now())drop(id)
    for(const [ip,f] of failures)if(f.until<=now()&&f.times.at(-1)<=now()-600000)failures.delete(ip)
  }
  function sessionId(req){
    return req.headers.cookie?.match(/(?:^|;\s*)fugue=([a-f0-9]{64})(?:;|$)/)?.[1]
  }
  function lookup(req){
    const id=sessionId(req)
    const s=sessions.get(id)
    if(s&&s.expires<=now())return drop(id)
    return s
  }
  function login(req,res,kind,value){
    const first=proxy&&req.headers['x-forwarded-for']?.split(',')[0].trim()
    const ip=first&&isIP(first)?first:req.socket.remoteAddress
    const f=failures.get(ip)||{times:[],until:0}
    if(f.until>now())return 429
    const ok=typeof value==='string'&&value.length>0&&(kind==='pair'
      ? pairing&&pairing.expires>now()&&value===pairing.code
      : config.hash&&timingSafeEqual(Buffer.from(config.hash,'hex'),scryptSync(value,Buffer.from(config.salt,'hex'),64)))
    if(!ok){
      f.times=f.times.filter(t=>t>now()-600000)
      f.times.push(now())
      if(f.times.length>=5)f.until=now()+900000
      failures.set(ip,f)
      return 401
    }
    if(kind==='pair')pairing=null
    failures.delete(ip)
    const id=secret()
    const timer=setTimeout(()=>drop(id),lifetime*1000).unref()
    sessions.set(id,{timer,csrf:secret(),expires:now()+lifetime*1000,streams:new Set(),device:(req.headers['user-agent']||'Browser').slice(0,120)})
    res.setHeader('Set-Cookie','fugue='+id+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+lifetime+(secure(req)?'; Secure':''))
    return 200
  }
  return {enabled,host,allowed,issue,lookup,login,revoke,sweep,save,
    logout(req){drop(sessionId(req))},
    get settings(){return config},
    get restricted(){return env.FUGUE_REMOTE_READ_ONLY===undefined?!!config.remoteReadOnly:env.FUGUE_REMOTE_READ_ONLY==='1'},
    devices(){sweep();return [...sessions.values()].map(({device,expires})=>({device,expires}))}}
}

const reads=new Set(['/remote-task','/state','/detail','/pr-hub','/pr-list','/project-list','/sidebar-tasks','/project-outputs','/model-catalog','/task-usage','/project-usage','/statistics','/delivery-ledger','/project-checks','/git-overview','/git-stats','/preview','/references','/run-file','/chat-asset','/select','/pr-dispatch','/auth/logout-all','/auth/logout'])
export function permitted(route,body,restricted){
  if(['/local-files','/login-profile','/login-status','/discover-cli','/preview-start','/preview-stop','/preview-info','/preview-ping','/preview-share','/browser-verify','/agent-check'].includes(route))return false
  // Project check commands are host-trusted only; remote clients can read or run approved IDs, never edit commands.
  if(route==='/project-checks'&&body?.op==='save')return false
  if(!restricted)return true
  if(route==='/discussion')return ['resume','timeline'].includes(body.op)
  if(route==='/control')return ['history','timeline'].includes(body.op)
  if(route==='/goal-draft')return body.draft===undefined
  if(route==='/workbench')return !body.kind
  if(route==='/action')return ['approveOnce','declineOnce','relay','cancelQuota'].includes(body.action)&&!body.local
  if(route==='/quota-wait')return body?.op==='priority'
  if(route==='/remote-settings')return !body.action
  return reads.has(route)
}
