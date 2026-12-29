import {meter} from './providers.mjs'
import {imageFailure} from './vision.mjs'
import {modelVariant} from './capabilities.mjs'
import {approvalQueue,toolEvents,toolCommand,guardArgv} from './cli-events.mjs'

import {createInterface} from 'node:readline'
import {spawnHidden} from './spawn-hidden.mjs'

// Add an installed, already authenticated ACP tool. No client-provided
// executable/arguments are taken from the browser.
const presets={
  'copilot-acp':{label:'GitHub Copilot',command:'copilot',args:['--acp']},
  'kiro-acp':{label:'Kiro',command:'kiro-cli',args:['acp']},
}
export function acpPreset(id){
  if(!Object.hasOwn(presets,id))throw Error('没有此 ACP 工具预设。')
  return {...presets[id],args:[...presets[id].args],protocol:'acp'}
}

export function probeAcp({cmd,prefix=[],cwd,env},protocol,catalog){
  return new Promise(resolve=>{
    if(prefix.includes('{prompt}'))return resolve({status:'unknown'})
    const args=protocol==='grok'?[...prefix,'agent','stdio']:prefix
    guardArgv(cmd,args)
    const child=spawnHidden(cmd,args,{cwd,env,stdio:['pipe','pipe','ignore']})
    child.stdin.on('error',()=>{})
    const channel=acpChannel({protocol,cwd,catalog,key:!!env?.XAI_API_KEY,probe:resolve,event:()=>{},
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

const selectItems=items=>Array.isArray(items)?items.filter(v=>v&&typeof v==='object'):[]
const flattened=selector=>selectItems(selector?.options).flatMap(v=>v.options?selectItems(v.options):[v])
const supportsResume=caps=>!!(caps.loadSession||caps.sessionCapabilities?.resume)
function inventory(protocol,caps,options,r){
  const selector=option(options,'model')
  const current=selector?.currentValue||r.models?.currentModelId
  const values=flattened(selector)
  if(!values.length)values.push(...selectItems(r.models?.availableModels))
  const models=values.map(v=>({id:v.value||v.modelId,label:v.name})).filter(v=>typeof v.id==='string'&&v.id.length<=160)
  if(typeof current==='string'&&current&&!models.some(v=>v.id===current))models.unshift({id:current})
  for(const m of models){
    if(m.id===current)m.isDefault=true
    if(protocol==='acp'||protocol==='grok'){
      m.vision=caps.promptCapabilities?.image===true
      m.resumable=supportsResume(caps)
      m.mcp=caps.mcpCapabilities?.http===true
      // The observed selector belongs to the active model only.
      if(m.isDefault)m.supportedEffortLevels=choices(thinking(options))
    }
  }
  return models
}

const names={acp:'ACP',antigravity:'Antigravity',opencode:'OpenCode',grok:'Grok Build'}
const choices=o=>flattened(o).map(v=>v.value)
const option=(options,category)=>options.find(o=>o.category===category||o.id===category)
const thinking=options=>option(options,'thought_level')||option(options,'effort')

// Session replay is history. Accept updates and permissions only for the
// active prompt, with the exact negotiated session ID.
export function acpChannel({protocol,blocks=[],send,close,event,probe,catalog=false,cwd,prompt,session,model,effort,permission,review,interactiveApproval,key,mcp}){
  let seq=0,method,done=false,sessionId,text='',caps={},options=[],mode,modeSet=false
  const name=names[protocol], local=protocol==='acp', agy=protocol==='antigravity', oc=protocol==='opencode'
  const readonly=review||permission==='readonly'
  const usage=meter(protocol==='grok'?'cursoragent':protocol,event)
  const tools=toolEvents(event,cwd), approvals=approvalQueue(event)
  const timer=setTimeout(()=>finish(name+' 连接超时。'),probe?8000:45000)
  timer.unref()
  function request(action,params){
    method=action
    send({jsonrpc:'2.0',id:++seq,method,params})
  }
  function finish(error,status='unknown',models){
    if(done)return
    done=true
    clearTimeout(timer)
    approvals.clear()
    if(probe)probe({status,...(models?{models}:{})})
    else if(error)event('error',error)
    close()
  }
  function answer(id,choice){
    const outcome=choice?{outcome:'selected',optionId:choice.optionId}:{outcome:'cancelled'}
    send({jsonrpc:'2.0',id,result:{outcome}})
  }
  function approve(id,p){
    if(method!=='session/prompt'||p?.sessionId!==sessionId)return answer(id)
    const offered=Array.isArray(p.options)?p.options.filter(o=>typeof o?.optionId==='string'):[]
    const once=offered.find(o=>o.kind==='allow_once')
    // OpenCode's "always" may outlive this task. Use the engine's scoped
    // consent cache for exact safe commands instead.
    const always=agy&&offered.find(o=>o.kind==='allow_always')
    const partial=p.toolCall||{},prior=tools.pendingAcp(partial.toolCallId)
    // Some agents send only the ID in a permission request. Never reuse an
    // earlier tool's parameters across sessions or after a terminal update.
    const tool={...prior,...partial},input={...prior?.rawInput,...partial.rawInput}
    const command=toolCommand(input)
    const title=String(tool.title||'')
    const read=!command&&(tool.kind==='read'||tool.kind==='search'||!tool.kind&&/^(?:read|view|list|search|grep|glob|ls|stat|cat)(?:_file)?(?:\s+[\w./\\-]+)?$/i.test(title))
    if(once&&read&&!local)return answer(id,once)
    if(once&&!readonly){
      const edit=tool.kind==='edit'||!tool.kind&&/^(?:edit|write|update|patch|create|modify)(?:_file)?(?:\s+[\w./\\-]+)?$/i.test(title)
      if(permission==='full'||permission==='auto'&&edit&&!command)return answer(id,once)
      if(interactiveApproval&&(title||command)){
        const directory=input.cwd||input.Cwd||input.workdir||cwd
        return approvals.ask({id,command:command||name+' · '+title,cwd:directory,reason:title,
          singleUse:!command||!!(input.env||input.environment)||!!prior&&!toolCommand(partial.rawInput),session:!!always},
          allow=>answer(id,allow==='session'?always:allow===true?once:null))
      }
    }
    event('permissionDenied',true)
    answer(id)
  }
  function open(){
    const mcpServers=[]
    if(mcp&&caps.mcpCapabilities?.http){
      mcpServers.push({name:'fugue',type:'http',url:mcp.url,headers:[{name:'Authorization',value:'Bearer '+mcp.token}]})
    }else if(mcp){
      event('log',name+' 未声明 HTTP MCP，当前会话无法连接 Fugue 工具。\n')
    }
    const resume=!caps.loadSession&&caps.sessionCapabilities?.resume?'session/resume':'session/load'
    request(session?resume:'session/new',{cwd,mcpServers,...(session?{sessionId:session}:{})})
  }
  function receive(j){
    if(done)return
    if(j.method){
      const p=j.params
      if(j.method==='$/cancel_request'||j.method==='$/cancelRequest')return approvals.cancel(p?.id)
      if(j.method==='session/update'&&p?.sessionId&&p.sessionId===(sessionId||session)&&p?.update?.sessionUpdate==='config_option_update'){
        if(Array.isArray(p.update.configOptions))options=selectItems(p.update.configOptions)
      }
      if(j.method==='session/update'&&method==='session/prompt'&&p?.sessionId===sessionId){
        const u=p.update
        if(['tool_call','tool_call_update'].includes(u?.sessionUpdate))tools.acp(u)
        if(u?.sessionUpdate==='plan'&&Array.isArray(u.entries)){
          for(const [i,item] of u.entries.slice(0,50).entries())if(typeof item?.content==='string')
            event('activity',{kind:'计划',id:'plan:'+i,label:item.content.slice(0,500),status:item.status==='completed'?'done':item.status==='in_progress'?'running':'pending'})
        }
        if(u?.sessionUpdate==='agent_message_chunk'&&typeof u.content?.text==='string'){
          text+=u.content.text
          event('partial',text)
        }
      }
      if(j.id==null)return
      if(j.method==='session/request_permission')return approve(j.id,p)
      send({jsonrpc:'2.0',id:j.id,error:{code:-32601,message:'Unsupported method'}})
      return
    }
    if(j.id!==seq)return
    if(j.error){
      const login=j.error.code===-32000||/not (?:logged in|authenticated)|authentication required|please (?:run .*?login|log in)/i.test(j.error.message)
      return finish(login?'请先登录 '+name+'。':name+' '+method+' 失败：'+String(j.error.message||j.error.code).slice(0,300),login?'signed-out':'unknown')
    }
    const r=j.result
    if(!r||typeof r!=='object')return finish(name+' 返回格式异常。')
    if(method==='initialize'){
      caps=r.agentCapabilities||{}
      if(blocks.length&&caps.promptCapabilities?.image!==true)return finish('当前 '+name+' ACP 不支持图片，请升级 CLI。')
      if(session&&!supportsResume(caps)&&(!agy||caps.loadSession===false))return finish('当前 '+name+' 不支持恢复此会话，请新建会话。')
      if(agy||oc||local)return open()
      const methodId=key?'xai.api_key':'cached_token'
      if(!Array.isArray(r.authMethods)||!r.authMethods.some(m=>m?.id===methodId))return finish('请先登录 Grok Build。','signed-out')
      return request('authenticate',{methodId,_meta:{headless:true}})
    }
    if(method==='authenticate')return probe&&!catalog?finish(null,'ready'):open()
    if(method==='session/prompt'){
      if(r.usage)usage({type:'result',model:r.model||model,usage:r.usage})
      if(r.stopReason!=='end_turn'||!text.trim())return finish(name+' 未完成任务，请检查授权和输出。')
      if(blocks.length&&imageFailure(text))return finish(name+' 未能读取图片，请检查所选模型。')
      event('message',text)
      return finish()
    }
    if(Array.isArray(r.configOptions))options=selectItems(r.configOptions)
    if(['session/new','session/load','session/resume'].includes(method)){
      sessionId=session||r.sessionId
      if(!sessionId||typeof sessionId!=='string'||session&&r.sessionId&&r.sessionId!==session)
        return finish('未获取正确的 '+name+' 会话。')
      const selector=option(options,'model')
      if(probe)return finish(null,'ready',inventory(protocol,caps,options,r))
      if(agy&&caps.loadSession!==false||supportsResume(caps))event('session',sessionId)
      mode=r.modes?.currentModeId
      let selected=model
      const variant=modelVariant(protocol,model)
      if(variant&&choices(selector).includes(variant.base)&&!choices(selector).includes(model)){
        selected=variant.base
        effort??=variant.effort
      }
      if(selected&&selected!==(selector?.currentValue||r.models?.currentModelId)){
        if(selector)return request('session/set_config_option',{sessionId,configId:selector.id,value:selected})
        return request('session/set_model',{sessionId,modelId:selected})
      }
    }
    if(effort){
      const selector=thinking(options)
      if(!selector||selector.options&&!choices(selector).includes(effort))
        return finish('当前 '+name+' 模型不支持思考强度 '+effort+'。')
      const value=effort
      effort=undefined
      if(value!==selector.currentValue)return request('session/set_config_option',{sessionId,configId:selector.id,value})
    }
    if(!modeSet){
      modeSet=true
      const selector=option(options,'mode')
      const value=readonly?'plan':oc?'build':permission==='auto'?'auto':'default'
      if(oc&&selector){
        if(selector.options&&!choices(selector).includes(value))return finish('OpenCode 未提供 '+value+' 模式。')
        if(value!==selector.currentValue)return request('session/set_config_option',{sessionId,configId:selector.id,value})
      }else if((agy||oc)&&value!==mode&&(mode||readonly||agy&&value!=='default')){
        return request('session/set_mode',{sessionId,modeId:value})
      }
    }
    clearTimeout(timer)
    request('session/prompt',{sessionId,prompt:[{type:'text',text:prompt},...blocks]})
  }
  request('initialize',{protocolVersion:1,clientCapabilities:{}})
  function interrupt(){
    if(done||method!=='session/prompt')return false
    send({jsonrpc:'2.0',method:'session/cancel',params:{sessionId}})
    finish()
    return true
  }
  return {receive,interrupt,decide:approvals.decide,ended:()=>finish(name+' 连接提前关闭。')}
}
