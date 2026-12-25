import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnHidden } from './spawn-hidden.mjs'
import { detectPreviewInfo } from './preview.mjs'
import { safeFile } from './validation.mjs'

const types={
  '.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.png':'image/png','.jpg':'image/jpeg',
  '.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon','.gif':'image/gif',
  '.webp':'image/webp','.avif':'image/avif','.woff':'font/woff','.woff2':'font/woff2',
  '.ttf':'font/ttf','.wasm':'application/wasm','.mp4':'video/mp4','.webm':'video/webm',
  '.mp3':'audio/mpeg','.webmanifest':'application/manifest+json'
}
export function previewDirectory(root,run){
  const base=fs.realpathSync(root)
  if(run?.status==='discarded')throw Error('任务已丢弃。')
  if(!run||run.direct||run.readOnlyDirect||['merged','completed'].includes(run.status))return base
  if(!/^[\da-f-]{36}$/i.test(run.id))throw Error('任务不可预览。')
  const expected=path.join(base,'.agent-runs','worktrees',run.id)
  if(!run.cwd||path.resolve(run.cwd)!==expected||!fs.existsSync(expected)||fs.realpathSync(expected)!==expected)
    throw Error('当前任务工作区不可用，未回退到其他版本。')
  return expected
}
function bind(server,port=0){
  return new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(port,'127.0.0.1',()=>resolve(server.address().port))
  })
}
export async function withAuditPage(cwd,files,verify,mode='http'){
  const entry=files.find(f=>/\.html?$/i.test(f))||'index.html'
  const bytes=safeFile(cwd,entry,16*1024**2)
  const html=bytes?.toString('utf8')
  // Offline checks cannot resolve dev-server modules, APIs or remote dependencies.
  if(!html||/<(?:script|link|img|iframe|source)\b[^>]*?\s(?:src|href)\s*=\s*["']?(?:(?:https?:)?\/\/|[^"'\s>]*\.(?:tsx?|jsx|vue|svelte)\b)|\bfetch\s*\(\s*["'\x60](?:\/?api\/|https?:\/\/)|<meta[^>]*http-equiv\s*=\s*["']?refresh/i.test(html))
    return {manual:'此页面需要运行环境或外部资源，请在页面标签中检查布局。'}
  // The isolated partition serves a single in-memory entry, never the workspace.
  if(mode==='file')return verify('file:///fugue-'+randomUUID()+'/'+encodeURIComponent(path.basename(entry)),bytes)
  const server=staticHost(cwd,entry,"'none'",true)
  try{
    const port=await bind(server)
    return await verify('http://127.0.0.1:'+port+'/'+encodeURIComponent(path.basename(entry)))
  }finally{server.close();server.closeAllConnections()}
}
function staticHost(cwd,entry,parent,offline=false){
  const base=path.dirname(path.join(cwd,entry))
  const index=path.basename(entry)
  if(!safeFile(cwd,entry,16*1024**2))throw Error('页面入口不可用。')
  return http.createServer((req,res)=>{
    const fail=code=>{res.statusCode=code;res.end()}
    try{
      if(req.headers.host!=='127.0.0.1:'+req.socket.localPort||!['GET','HEAD'].includes(req.method))return fail(403)
      const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname.slice(1))||index
      const mime=types[path.extname(name).toLowerCase()]
      if(!mime||/[\\:]/.test(name)||/(^|\/)(node_modules|venv|__pycache__)\//i.test(name)||
         fs.realpathSync(base)!==base)return fail(404)
      const data=safeFile(base,name,16*1024**2)
      if(!data&&name==='favicon.ico')return fail(204)
      if(!data)return fail(404)
      res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Referrer-Policy':'no-referrer','Content-Security-Policy':"frame-ancestors "+parent+"; object-src 'none'; base-uri 'self'"+(offline?"; default-src 'self' data: blob: 'unsafe-inline'; connect-src 'self'; frame-src 'none'; worker-src 'none'; form-action 'none'":'')})
      res.end(data)
    }catch{fail(404)}
  })
}

function stopProcess(child){
  if(!child?.pid||child.exitCode!=null||child.signalCode!=null)return
  try{
    if(process.platform==='win32'){
      const result=spawnSync(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:3500})
      if(result.status!==0)child.kill()
    }else process.kill(-child.pid,'SIGTERM')
  }catch{child.kill()}
}
async function launchService(s,script){
  const socket=http.createServer()
  const port=await bind(socket)
  await new Promise(resolve=>socket.close(resolve))
  if(s.stopped)throw Error('已取消启动。')
  const direct=script.name==='node'
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    /^(path|pathext|home|userprofile|systemroot|windir|comspec|appdata|localappdata|tmp|temp|tmpdir|lang|shell|programfiles|username|user)$/i.test(k)))
  Object.assign(env,{PORT:String(port),HOST:'127.0.0.1',BROWSER:'none'})
  const args=direct?['server.js']:['run',script.name]
  if(/(?:^|\s)vite(?:\s|$)/.test(script.command))args.push('--','--host','127.0.0.1','--port',String(port),'--strictPort')
  else if(/\bnext (?:dev|start)\b/.test(script.command))args.push('--','--hostname','127.0.0.1','--port',String(port))
  s.child=spawnHidden(direct?'node':'npm',args,{cwd:s.cwd,env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'})
  let log='',failure=''
  const append=data=>{log=(log+data).slice(-1600)}
  s.child.stdout?.on('data',append)
  s.child.stderr?.on('data',append)
  s.child.once('error',e=>{failure=e.message})
  s.child.once('exit',code=>{failure='服务已退出（'+code+'）';s.exited=true})
  const url='http://127.0.0.1:'+port+'/'
  const until=Date.now()+20000
  while(!s.stopped&&!failure&&Date.now()<until){
    try{
      const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(1000)})
      await response.body?.cancel()
      if(!failure&&response.status<500)return url
    }catch{}
    await delay(150)
  }
  throw Error((failure||'未在分配的端口启动，请检查依赖及 PORT 配置。')+'\n'+log)
}

// Process ownership lives in the worker. A preview never attaches to arbitrary
// listeners on the machine and never receives the workbench session token.
export class PreviewSessions {
  constructor(publish=()=>{}){
    this.sessions=new Map()
    this.publish=publish
  }
  key(root,run,slot=''){return JSON.stringify([root,run?.id||'',slot])}
  forTask(root,run){
    return [...this.sessions.values()].filter(s=>s.root===root&&s.run===run?.id)
  }
  stopTask(root,run){
    for(const s of this.forTask(root,run))this.stop(this.key(root,run,s.slot))
  }
  lookup(root,run,slot=''){
    const key=this.key(root,run,slot),s=this.sessions.get(key)
    if(!s)return
    let cwd
    try{cwd=previewDirectory(root,run)}catch{this.stop(key);return}
    if(s.exited||s.cwd!==cwd){
      this.stop(key)
      return
    }
    s.touched=Date.now()
    return s
  }
  describe(s){
    return s?.url?{id:s.id,url:s.url,label:s.label,live:!!s.child,shared:!!s.shared}:null
  }
  async info(root,run,slot=''){
    const session=this.describe(this.lookup(root,run,slot))
    const cwd=previewDirectory(root,run)
    const files=run?.files?.length?run.files:run?.snapshots?.at(-1)?.files
    const info=await detectPreviewInfo(cwd,files)
    const project=cwd===fs.realpathSync(root)
    const canShare=!!run&&!project&&!run.fullAccess&&!run.interactive&&!run.readOnlyRun&&!run.build
    return {...info,area:project?'项目':'本次修改',session,canShare,tree:run?.snapshots?.at(-1)?.tree}
  }
  async open(root,run,choice,parent){
    const slot=choice.slot||''
    const key=this.key(root,run,slot)
    const info=await this.info(root,run,slot)
    const script=choice.script&&info.scripts.find(x=>x.name===choice.script)
    const entry=typeof choice.entry==='string'&&/\.html?$/i.test(choice.entry)&&
      !/(^|[\\/])(?:node_modules|venv|__pycache__)[\\/]/i.test(choice.entry)&&choice.entry
    if(!script&&!entry)throw Error('未找到该项目的预览入口。')
    if(script&&(!choice.confirm||choice.command!==script.command))throw Error('启动命令已更改，请重新确认。')
    const label=script?'script:'+script.name:entry
    if(slot&&(typeof slot!=='string'||slot.length>1024||!entry||entry!==slot||script))throw Error('无效的预览标签。')
    const previous=this.lookup(root,run,slot)
    if(previous?.label===label&&!choice.restart){
      await previous.ready
      return this.describe(previous)
    }
    this.stop(key)
    const s={id:randomUUID(),root,run:run?.id,slot,cwd:previewDirectory(root,run),label,touched:Date.now()}
    this.sessions.set(key,s)
    s.ready=(async()=>{
      if(script)s.url=await launchService(s,script)
      else{
        s.server=staticHost(s.cwd,entry,parent,false)
        s.url='http://127.0.0.1:'+await bind(s.server)+'/'+encodeURIComponent(path.basename(entry))
      }
      if(s.stopped||s.cwd!==previewDirectory(root,run))throw Error('预览任务已切换。')
      const item=this.describe(s)
      this.publish({type:'preview-ready',...item})
      return item
    })().catch(err=>{if(this.sessions.get(key)===s)this.stop(key);throw err})
    return s.ready
  }
  stop(key){
    const s=this.sessions.get(key)
    if(!s)return
    this.sessions.delete(key)
    s.stopped=true
    s.server?.close()
    s.server?.closeAllConnections()
    stopProcess(s.child)
    this.publish({type:'preview-closed',id:s.id})
  }
  sweep(){
    for(const [key,s] of this.sessions)if(s.exited||Date.now()-s.touched>15*60*1000)this.stop(key)
  }
  close(){for(const key of this.sessions.keys())this.stop(key)}
}
