import {createHash,randomUUID} from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import {bridgeConfig} from './native-runtime.mjs'
import {imageFailure} from './vision.mjs'

const id=/^[\w-]{1,90}$/
const keyOf=(agent,cwd,key,scope)=>createHash('sha256').update(JSON.stringify(scope?[agent,cwd,key,scope]:[agent,cwd,key])).digest('hex')
export async function cursorModels(apiKey){
  if(!apiKey)throw Error('未绑定 Cursor SDK 密钥。')
  const {Cursor}=await import('@cursor/sdk')
  let timer
  try{
    return await Promise.race([Cursor.models.list({apiKey}),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Cursor SDK 模型查询超时。')),15000)
      timer.unref()
    })])
  }finally{clearTimeout(timer)}
}

// A rewind forks the *completed* run's checkpoint. The original session and
// newer runs remain available. Never attach a CLI session to this store.
async function openAgent({Agent},options,session){
  if(!session)return Agent.create(options)
  const [prefix,agentId,runId,...extra]=session.split('.')
  if(prefix!=='csdk'||!id.test(agentId||'')||extra.length||runId!==undefined&&!id.test(runId))
    throw Error('会话来自其他后端，不能通过 Cursor SDK 恢复。')
  const {store,cwd}=options.local
  const prior=await store.agents.get({agentId})
  if(!prior||prior.cwd!==cwd||prior.activeRunId)throw Error('SDK 会话不存在、目录已变化或仍在运行。')
  if(!runId)return Agent.resume(agentId,options)
  const run=await store.runs.get({agentId,runId})
  if(run?.status!=='finished'||!run.latestCheckpointRef)throw Error('该轮次没有可恢复的 SDK 检查点。')
  const fork=randomUUID(),now=Date.now()
  await store.agents.create({agent:{agentId:fork,cwd,status:'idle',latestCheckpoint:run.latestCheckpointRef,
    createdAt:now,updatedAt:now}})
  return Agent.resume(fork,options)
}

export async function runCursor(ctx,sdk){
  const {event,agent,apiKey,cwd,session,prompt,blocks=[],model,permission,signal,mcp,approve,controls,tools,usage}=ctx
  if(!apiKey||ctx.review)throw Error('Cursor SDK 需要独立密钥，不能作为只读审阅工具。')
  sdk??=await import('@cursor/sdk')
  // Separate new conversations even when two workers share a project and account.
  const scoped=/^csdk\.s([0-9a-f-]{36})\./
  const scope=session?scoped.exec(session)?.[1]:randomUUID()
  const scopedSession=session?.replace(scoped,'csdk.')
  const root=path.join(process.env.FUGUE_HOME||path.join(os.homedir(),'.fugue'),'cursor-sdk',keyOf(agent,cwd,apiKey,scope))
  const local={cwd,store:new sdk.JsonlLocalAgentStore(root),settingSources:[],enableAgentRetries:false,
    sandboxOptions:{enabled:permission!=='full'&&process.platform!=='win32'},
    autoReview:permission==='auto'&&process.platform!=='win32',
    async onToolApproval(req,{signal}={}){
      const shell=req.kind==='shell'
      const command=shell?req.command:[req.kind,req.path||req.serverName,req.toolName].filter(Boolean).join(' · ')
      const ok=await approve({command,cwd:req.workingDirectory||cwd,singleUse:!shell,reason:req.reason||req.kind},signal)
      return ok?{kind:'approved'}:{kind:'rejected',reason:'Fugue 未批准该操作。'}
    }}
  const selection=model?{model:{id:model}}:{}
  signal.throwIfAborted()
  const client=await openAgent(sdk,{apiKey,local,...selection},scopedSession)
  try{
    signal.throwIfAborted()
    if(!id.test(client.agentId))throw Error('SDK 会话标识无效。')
    const handle='csdk.'+(scope?'s'+scope+'.':'')+client.agentId
    event('session',handle)
    const images=blocks.map(({mimeType,data})=>({mimeType,data}))
    const run=await client.send({text:prompt,...(images.length?{images}:{})},{...selection,mcpServers:bridgeConfig(mcp)})
    if(signal.aborted){await run.cancel();return}
    controls(()=>run.cancel(),run.steer?text=>run.steer(text):null)
    let last='',tokens
    for await(const msg of run.stream()){
      if(signal.aborted)break
      if(msg.run_id&&msg.run_id!==run.id||msg.agent_id&&msg.agent_id!==client.agentId)continue
      if(msg.type==='assistant'){
        const text=msg.message.content.filter(b=>b.type==='text').map(b=>b.text).join('')
        if(text){last=text;event('partial',last)}
      }else if(msg.type==='usage')tokens=msg.usage
      else if(msg.type==='tool_call'){
        const raw=msg.result?.success&&typeof msg.result.success==='object'?msg.result.success:msg.result
        tools.update({id:'sdk:'+msg.call_id,kind:msg.name,input:msg.args,raw,status:msg.status,
          truncated:!!(msg.truncated?.args||msg.truncated?.result)})
      }else if(msg.type==='task'||msg.type==='summary'){
        event('activity',{kind:msg.type==='task'?'子任务':'压缩',label:msg.text?.slice(0,300)||msg.status||msg.type,
          status:['completed','finished'].includes(msg.status)?'done':msg.status==='error'?'failed':'running'})
      }else if(msg.type==='thinking')event('phase',{kind:'reasoning',at:Date.now()})
    }
    const result=await run.wait()
    if(signal.aborted)return
    usage({type:'result',model:result.model?.id||model,usage:result.usage||tokens})
    if(result.status!=='finished')throw Error(result.error?.message||'Cursor SDK 本轮未完成。')
    const text=result.result||last
    if(!text||images.length&&imageFailure(text))throw Error('Cursor SDK 未返回有效回复或图片未送达。')
    if(id.test(run.id)){
      const record=await local.store.runs.get({agentId:client.agentId,runId:run.id}).catch(()=>null)
      if(record?.latestCheckpointRef)event('checkpoint',handle+'.'+run.id)
    }
    event('message',text)
  }finally{client.close()}
}
