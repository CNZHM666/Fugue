import {bridgeConfig} from './native-runtime.mjs'
import {claudeInput,imageFailure} from './vision.mjs'

export async function runClaude(ctx,sdk){
  const {cwd,file,model,effort,review,permission,session,approve,controls,signal,tools,
    prompt,blocks=[],mcp,outputSchema,usage,event}=ctx
  sdk??=await import('@anthropic-ai/claude-agent-sdk')
  const abortController=new AbortController()
  const full=!review&&permission==='full'
  const options={cwd,pathToClaudeCodeExecutable:file,model,effort,resume:session,abortController,
    ...(ctx.fast?{settings:{fastMode:true}}:{}),
    includePartialMessages:true,enableFileCheckpointing:!review,
    settingSources:review?[]:['user','project','local'],strictMcpConfig:!!review,
    mcpServers:bridgeConfig(mcp),allowDangerouslySkipPermissions:full,
    permissionMode:review?'dontAsk':full?'bypassPermissions':permission==='auto'?'auto':'default',
    ...(review?{tools:['Read','Glob','Grep'],allowedTools:(mcp?.names||[]).map(n=>'mcp__fugue__'+n)}:{}),
    ...(outputSchema?{outputFormat:{type:'json_schema',schema:outputSchema}}:{}),
    async canUseTool(name,input,{signal}={}){
      const shell=['Bash','PowerShell'].includes(name)&&typeof input.command==='string'
      const ok=await approve({command:shell?input.command:'Claude · '+name+' '+(input.file_path||''),
        cwd:input.cwd||cwd,reason:input.description||name,
        singleUse:!shell||Object.keys(input).some(k=>!['command','timeout','description'].includes(k))},signal)
      return ok?{behavior:'allow',updatedInput:input}:{behavior:'deny',message:'未批准该操作。'}
    }}
  async function* input(){
    yield {...JSON.parse(claudeInput(prompt,blocks)),parent_tool_use_id:null,session_id:session||''}
  }
  signal.throwIfAborted()
  const stream=sdk.query({options,prompt:input()})
  controls(()=>abortController.abort())
  let partial='',seen=false
  try{
    for await(const msg of stream){
      if(signal.aborted)return
      if(msg.session_id&&!msg.parent_tool_use_id&&!seen){
        if(session&&msg.session_id!==session)throw Error('Claude SDK 会话与请求不符。')
        event('session',msg.session_id)
        seen=true
      }
      tools.json('claude',msg)
      if(msg.type==='system'&&msg.subtype?.startsWith('task_')){
        event('activity',{kind:'子任务',id:msg.task_id,label:msg.description||msg.summary||msg.task_id,
          status:msg.status==='failed'?'failed':msg.subtype==='task_notification'?'done':'running'})
      }
      if(msg.parent_tool_use_id)continue
      if(msg.type==='stream_event'){
        if(msg.event.type==='message_start')partial=''
        if(msg.event.delta?.type==='text_delta')event('partial',partial+=msg.event.delta.text)
      }
      if(msg.type==='rate_limit_event'&&msg.rate_limit_info)event('limits',msg.rate_limit_info)
      if(msg.type==='result'){
        usage(msg)
        if(msg.is_error||msg.subtype!=='success')throw Error(msg.errors?.[0]||msg.result||'Claude SDK 本轮未完成。')
        const text=msg.structured_output?JSON.stringify(msg.structured_output):msg.result||partial
        if(!text||blocks.length&&imageFailure(text))throw Error('Claude SDK 回复为空或未收到图片。')
        event('message',text)
        return
      }
    }
    throw Error('Claude SDK 连接提前关闭。')
  }finally{stream.close?.()}
}
