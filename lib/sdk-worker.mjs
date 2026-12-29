import {nativeRuntime} from './native-runtime.mjs'
import {runCursor} from './cursor-sdk.mjs'
import {runClaude} from './claude-sdk.mjs'

let handle
process.on('disconnect',()=>{handle?.kill();setTimeout(()=>process.exit(130),1000).unref()})
process.on('message',({type,options,id,allow,text})=>{
  if(type==='start'&&!handle){
    const emit=(name,value)=>{
      if(!process.connected)return
      if(name==='error'){
        for(const secret of [options.apiKey,options.mcp?.token])if(secret)value=value.replaceAll(secret,'[redacted]')
      }
      process.send([name,value],()=>{if(name==='exit')process.exit(value)})
    }
    handle=nativeRuntime(options,emit,options.protocol==='cursor-sdk'?runCursor:runClaude)
  }else if(type==='stop')handle?.kill()
  else if(type==='steer'&&!handle?.steer(text))process.send(['steerRejected',text])
  else if(type==='decide'){
    try{handle.decide(id,allow)}catch{process.send(['log','审批请求已失效。\n'])}
  }
})
