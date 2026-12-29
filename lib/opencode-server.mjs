import {randomBytes} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {spawnHidden} from './spawn-hidden.mjs'
import {stopProcessGroup} from './process-tree.mjs'
import {nativeRuntime} from './native-runtime.mjs'
import {imageFailure} from './vision.mjs'

// Use an owned, authenticated, loopback-only server. No attach to a URL from
// a project, no unauthenticated fallback and no repeat of a submitted turn.
export function launchOpenCode(options,env,event){
  return nativeRuntime(options,event,async ctx=>{
    const {createOpencodeClient}=await import('@opencode-ai/sdk/v2/client')
    const {cwd,signal,file,prefix,session,mcp}=ctx
    signal.throwIfAborted()
    const password=randomBytes(32).toString('hex')
    const child=spawnHidden(file,[...prefix,'serve','--hostname=127.0.0.1','--port=0'],{
      cwd,env:{...env,OPENCODE_SERVER_USERNAME:'opencode',OPENCODE_SERVER_PASSWORD:password},
      detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']})
    const network=new AbortController()
    let client,sessionID,stopping
    const stop=()=>{
      stopping??=Promise.resolve().then(async()=>{
        if(client&&sessionID)await client.session.abort({sessionID},{signal:AbortSignal.timeout(1500)}).catch(()=>{})
        network.abort()
      })
      return stopping
    }
    ctx.controls(stop)
    const timer=setTimeout(()=>network.abort(Error('OpenCode Server 启动超时。')),30000)
    timer.unref()
    try{
      const baseUrl=await new Promise((resolve,reject)=>{
        child.stderr.resume()
        child.once('error',e=>network.abort(e))
        child.once('close',()=>network.abort(Error('OpenCode Server 已退出。')))
        network.signal.addEventListener('abort',()=>reject(network.signal.reason),{once:true})
        createInterface({input:child.stdout}).on('line',line=>{
          const match=line.match(/^opencode server listening on (http:\/\/127\.0\.0\.1:\d+)\/?\s*$/i)
          if(match)resolve(match[1])
        })
      })
      signal.throwIfAborted()
      const headers={Authorization:'Basic '+Buffer.from('opencode:'+password).toString('base64')}
      client=createOpencodeClient({baseUrl,headers,directory:cwd,throwOnError:true,
        fetch:request=>fetch(request,{redirect:'error'})})
      const opts={signal:network.signal,throwOnError:true}
      if(mcp)await client.mcp.add({name:'fugue',config:{type:'remote',url:mcp.url,
        headers:{Authorization:'Bearer '+mcp.token},oauth:false}},opts)
      const {data}=session?await client.session.get({sessionID:session},opts):await client.session.create({},opts)
      if(!data?.id||session&&data.id!==session||data.directory&&data.directory!==cwd)throw Error('OpenCode 会话或目录不符。')
      sessionID=data.id
      event('session',sessionID)
      await openCodeTurn(ctx,client,sessionID,opts,()=>clearTimeout(timer))
    }finally{
      clearTimeout(timer)
      if(stopping)await stopping
      network.abort()
      if(child.pid&&child.exitCode===null&&child.signalCode===null){
        if(process.platform==='win32')spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true})
        else stopProcessGroup(child)
      }
    }
  })
}

export async function openCodeTurn(ctx,client,sessionID,opts,ready){
  const {model,effort,blocks=[],event,tools,usage,prompt,review,approve}=ctx
  const stream=await client.event.subscribe(undefined,{...opts,sseMaxRetryAttempts:1})
  let connected=false,submit
  const started=new Promise(resolve=>{submit=resolve})
  const calls=new Set(),texts=new Map(),assistants=new Set()
  function part(p){
    if(p.sessionID!==sessionID||p.messageID&&!assistants.has(p.messageID))return
    if(p.type==='tool')tools.json('opencode',{part:p})
    if(p.type==='step-finish')usage({type:'step_finish',part:p})
    if(p.type==='text'&&p.text){texts.set(p.id,p.text);event('partial',[...texts.values()].join(''))}
  }
  const pump=(async()=>{
    for await(const msg of stream.stream){
      if(!connected){connected=true;submit()}
      const p=msg.properties||{}
      if(msg.type==='message.updated'&&p.info?.sessionID===sessionID&&p.info.role==='assistant')assistants.add(p.info.id)
      if(msg.type==='message.part.delta'&&p.sessionID===sessionID&&assistants.has(p.messageID)&&p.field==='text'&&typeof p.delta==='string')
        part({sessionID,type:'text',id:p.partID,text:(texts.get(p.partID)||'')+p.delta})
      if(msg.type==='message.part.updated'&&p.part)part(p.part)
      if(p.sessionID!==sessionID)continue
      if(msg.type==='permission.asked'&&p.id&&!calls.has(p.id)){
        calls.add(p.id)
        const command=p.metadata?.command||[p.permission,...(p.patterns||[])].join(' · ')
        const ok=await approve({command,reason:'OpenCode · '+p.permission,singleUse:true})
        await client.permission.reply({requestID:p.id,reply:ok?'once':'reject'},opts)
      }
      if(msg.type==='question.asked'){
        await client.question.reject({requestID:p.id},opts)
        event('log','OpenCode 请求补充信息，请在对话中回答。\n')
      }
      if(msg.type==='session.error')throw Error(p.error?.data?.message||'OpenCode 会话执行失败。')
    }
    throw Error('OpenCode 事件连接提前关闭。')
  })()
  await Promise.race([started,pump])
  ready()
  ctx.signal.throwIfAborted()
  const [providerID,...parts]=model?.split('/')||[]
  if(model&&!parts.join('/'))throw Error('OpenCode 需要 provider/model 格式的模型。')
  const request={sessionID,agent:review?'plan':'build',variant:effort,
    ...(model?{model:{providerID,modelID:parts.join('/')}}:{}),
    parts:[{type:'text',text:prompt},...blocks.map(b=>({type:'file',mime:b.mimeType,url:'data:'+b.mimeType+';base64,'+b.data}))]}
  const {data}=await Promise.race([client.session.prompt(request,opts),pump])
  if(data?.info?.sessionID!==sessionID||data.info.error)throw Error(data?.info?.error?.data?.message||'OpenCode 返回了错误会话。')
  const text=data.parts?.filter(p=>p.type==='text').map(p=>p.text).join('\n')
  if(!text||blocks.length&&imageFailure(text))throw Error('OpenCode 未返回有效回复或未收到图片。')
  event('message',text)
}
