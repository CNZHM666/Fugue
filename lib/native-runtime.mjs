import {randomUUID} from 'node:crypto'
import {approvalQueue,toolEvents} from './cli-events.mjs'
import {meter} from './providers.mjs'

// A driver owns exactly one submission. Never retry a prompt after an
// uncertain acknowledgement or translate a one-turn grant to a permanent one.
export function nativeRuntime(options,event,run){
  const {cwd,interactiveApproval,review,permission,protocol}=options
  const abort=new AbortController(), pending=new Map()
  const queue=approvalQueue(event)
  let stop,steer,ended=false
  function approve(card,signal){
    const denied=()=>{event('permissionDenied',true);return false}
    if(abort.signal.aborted||signal?.aborted||ended||review)return denied()
    if(permission==='full')return true
    if(!interactiveApproval)return denied()
    const id=randomUUID()
    return new Promise(resolve=>{
      const cancel=()=>{queue.cancel(id);reply(false)}
      function reply(allow){
        if(!pending.delete(id))return
        signal?.removeEventListener('abort',cancel)
        resolve(allow===true||denied())
      }
      pending.set(id,cancel)
      signal?.addEventListener('abort',cancel,{once:true})
      queue.ask({cwd,session:false,singleUse:true,...card,id},reply)
    })
  }
  const ctx={...options,event,approve,signal:abort.signal,
    tools:toolEvents(event,cwd),usage:meter(protocol==='cursor-sdk'?'cursoragent':protocol,event),
    controls(cancel,append){stop=cancel;steer=append;event('steerReady',!!append)}}
  const clean=()=>{queue.clear();for(const cancel of pending.values())cancel()}
  const result=Promise.resolve().then(()=>run(ctx)).then(()=>0,e=>{
    if(!abort.signal.aborted)event('error',String(e?.message||e).slice(0,700))
    return 1
  }).then(code=>{
    ended=true
    clean()
    event('exit',abort.signal.aborted?130:code)
  })
  return {
    result,decide:queue.decide,
    steer(text){
      if(ended||!steer||abort.signal.aborted||pending.size)return false
      Promise.resolve().then(()=>steer(text)).then(ack=>{
        if(ack==='revert_to_followup')event('steerRejected',text)
        else event('steerAccepted',text)
      },()=>event('steerUnknown',text))
      return true
    },
    kill(){
      if(ended||abort.signal.aborted)return
      abort.abort()
      clean()
      Promise.resolve().then(()=>stop?.()).catch(()=>{})
    }
  }
}

export function bridgeConfig(mcp){
  return mcp?{fugue:{type:'http',url:mcp.url,headers:{Authorization:'Bearer '+mcp.token}}}:undefined
}
