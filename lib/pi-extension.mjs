// Loaded by Pi in its own process. No project file, user configuration or
// session receives the short-lived Fugue bearer token.
export default async function fuguePi(pi){
  const {readonly,ask,permission,mcp}=JSON.parse(process.env.FUGUE_PI_BRIDGE||'{}')
  delete process.env.FUGUE_PI_BRIDGE
  const readers=new Set(['read','grep','find','ls'])
  const bridge=new Set()
  if(mcp){
    let serial=0
    async function rpc(method,params,signal){
      const res=await fetch(mcp.url,{method:'POST',redirect:'error',signal,
        headers:{Authorization:'Bearer '+mcp.token,'Content-Type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:++serial,method,params})})
      if(!res.ok)throw Error('Fugue MCP '+res.status)
      const data=await res.json()
      if(data.error)throw Error(data.error.message)
      return data.result
    }
    const {tools}=await rpc('tools/list',{},AbortSignal.timeout(10000))
    for(const t of tools){
      if(!/^fugue_\w+$/.test(t.name)||bridge.has(t.name))continue
      if((readonly||mcp.names)&&!mcp.names?.includes(t.name))continue
      bridge.add(t.name)
      pi.registerTool({name:t.name,label:t.name,description:t.description,parameters:t.inputSchema,
        async execute(_id,args,signal){
          const timeout=AbortSignal.timeout(30*60*1000)
          const result=await rpc('tools/call',{name:t.name,arguments:args},signal?AbortSignal.any([signal,timeout]):timeout)
          if(result.isError)throw Error(result.content?.[0]?.text||'Fugue 工具调用失败')
          return {content:result.content,details:{}}
        }})
    }
  }
  pi.on('tool_call',async (e,ctx)=>{
    if(readers.has(e.toolName)||bridge.has(e.toolName))return
    const deny=reason=>{
      ctx.ui.notify('fugue:denied','warning')
      return {block:true,reason}
    }
    if(readonly)return deny('只读任务不允许此操作。')
    if(permission==='full')return
    if(['edit','write'].includes(e.toolName)&&(permission==='auto'||!ask&&['default',undefined].includes(permission)))return
    const input=e.input||{}
    const command=e.toolName==='bash'&&typeof input.command==='string'?input.command:''
    const info={command,label:e.toolName+' '+String(input.path||'').slice(0,300),cwd:ctx.cwd,
      singleUse:!command||Object.keys(input).some(k=>k!=='command'&&k!=='timeout')}
    if(ask&&await ctx.ui.confirm('Fugue',JSON.stringify(info)))return
    return deny('未获得 Fugue 授权。')
  })
  pi.on('session_start',(_e,ctx)=>ctx.ui.notify('fugue:ready','info'))
}
