import path from 'node:path'
import {createInterface} from 'node:readline'
import {spawnHidden} from './spawn-hidden.mjs'
import {meter} from './providers.mjs'

// Keep cursoragent as the persisted account ID. The two binaries speak different protocols.
export const grokBinary=file=>!!file&&/^grok(?:\.exe)?$/i.test(String(file).split(/[\\/]/).pop()||'')
export const unifiedVersion=text=>/^(?:grok(?:[- ](?:cli|build))?\s+)?v?2\.\d+\.\d+\b/i.test(text.trim())

// ACP keeps user prompts off argv. An identity probe ends before session/new.
export function grokChannel({send,close,event,probe,cwd,prompt,session,model,permission,review,interactiveApproval,key}){
  let seq=0,method,done=false,sessionId,text='',pending
  const usage=meter('cursoragent',event)
  const timer=setTimeout(()=>finish('Grok Build 连接超时。'),probe?8000:45000)
  timer.unref()
  const reply=(id,result)=>send({jsonrpc:'2.0',id,result})
  function request(name,params){
    method=name
    send({jsonrpc:'2.0',id:++seq,method,params})
  }
  function finish(error,status='unknown'){
    if(done)return
    done=true
    clearTimeout(timer)
    if(pending)event('approval',null)
    if(probe)probe({status})
    else if(error)event('error',error)
    close()
  }
  function answer(id,option){
    reply(id,{outcome:option?{outcome:'selected',optionId:option.optionId}:{outcome:'cancelled'}})
  }
  function decide(id,allow){
    if(done||!pending||pending.id!==id)throw Error('审批请求已失效。')
    answer(id,allow===true?pending.once:null)
    pending=null
    event('approval',null)
  }
  function receive(j){
    if(done)return
    if(j.method){
      const p=j.params
      if(j.method==='session/update'&&method==='session/prompt'&&p?.sessionId===sessionId){
        const u=p.update
        if(u?.sessionUpdate==='agent_message_chunk'&&typeof u.content?.text==='string'){
          text+=u.content.text
          event('partial',text)
        }
      }
      if(j.id==null)return
      if(j.method!=='session/request_permission'){
        send({jsonrpc:'2.0',id:j.id,error:{code:-32601,message:'Unsupported method'}})
        return
      }
      const once=Array.isArray(p?.options)&&p.options.find(o=>o?.kind==='allow_once')
      if(!once||pending||method!=='session/prompt'||p.sessionId!==sessionId)return answer(j.id)
      const toolTitle = String(p.toolCall?.title || '')
      const isReadOnlyTool = /^(?:read|view|list|search|grep|glob|find|ls|stat|cat|inspect|get)(?=$|[\s_./:-])|读取|查看|搜索|列出/i.test(toolTitle)
      const isSafeEditTool = isReadOnlyTool || /^(?:edit|write|update|patch|create|modify|str_replace|apply_patch)(?=$|[\s_./:-])|编辑|写入|修改/i.test(toolTitle)
      if(review || permission==='readonly') return answer(j.id, isReadOnlyTool ? once : null)
      if(permission==='full') return answer(j.id, once)
      if(permission==='auto' && isSafeEditTool) return answer(j.id, once)
      if(!interactiveApproval||!toolTitle)return answer(j.id)
      pending={id:j.id,once}
      event('approval',{id:j.id,command:'Grok Build · '+toolTitle,cwd,session:false})
      return
    }
    if(j.id!==seq)return
    if(j.error){
      const login=j.error.code===-32000||/not (?:logged in|authenticated)|authentication required|please (?:run .*?login|log in)/i.test(j.error.message)
      return finish(login?'请先登录 Grok Build。':('Grok Build '+method+' 失败：'+String(j.error.message||j.error.code).slice(0,300)),login?'signed-out':'unknown')
    }
    const r=j.result
    if(!r||typeof r!=='object')return finish('Grok Build 返回格式异常。')
    if(method==='initialize'){
      const methodId=key?'xai.api_key':'cached_token'
      if(!Array.isArray(r.authMethods)||!r.authMethods.some(m=>m?.id===methodId))return finish('请先登录 Grok Build。','signed-out')
      if(session&&!r.agentCapabilities?.loadSession)return finish('当前 Grok Build 不支持恢复此会话，请新建会话。')
      request('authenticate',{methodId,_meta:{headless:true}})
    }else if(method==='authenticate'){
      if(probe)return finish(null,'ready')
      request(session?'session/load':'session/new',{cwd,mcpServers:[],...(session?{sessionId:session}:{})})
    }else if(method==='session/new'||method==='session/load'){
      sessionId=session||r.sessionId
      if(!sessionId||typeof sessionId!=='string')return finish('未获取 Grok Build 会话。')
      event('session',sessionId)
      if(model&&model!==r.models?.currentModelId){
        const option=Array.isArray(r.configOptions)&&r.configOptions.find(o=>o?.category==='model')
        if(option)return request('session/set_config_option',{sessionId,configId:option.id,value:model})
        return request('session/set_model',{sessionId,modelId:model})
      }
      run()
    }else if(method==='session/prompt'){
      if(r.usage)usage({type:'result',model:r.model||model,usage:r.usage})
      if(r.stopReason!=='end_turn'||!text.trim())return finish('Grok Build 未完成任务，请检查授权和输出。')
      event('message',text)
      finish()
    }else run()
  }
  function run(){
    clearTimeout(timer)
    request('session/prompt',{sessionId,prompt:[{type:'text',text:prompt}]})
  }
  request('initialize',{protocolVersion:1,clientCapabilities:{}})
  return {receive,decide,ended:()=>finish('Grok Build 连接提前关闭。')}
}

export function grokIdentity({cmd,prefix=[],cwd,env}){
  return new Promise(resolve=>{
    const child=spawnHidden(cmd,[...prefix,'agent','stdio'],{cwd,env,stdio:['pipe','pipe','ignore']})
    child.stdin.on('error',()=>{})
    const channel=grokChannel({cwd,key:!!env?.XAI_API_KEY,probe:resolve,event:()=>{},
      send:msg=>child.stdin.write(JSON.stringify(msg)+'\n'),
      close:()=>{child.stdin.end();if(child.exitCode===null)child.kill()}
    })
    child.on('error',channel.ended)
    child.on('close',channel.ended)
    createInterface({input:child.stdout}).on('line',line=>{
      let msg
      try{msg=JSON.parse(line)}catch{return}
      if(msg&&typeof msg==='object')channel.receive(msg)
    })
  })
}
