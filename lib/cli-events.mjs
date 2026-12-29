import {tapSummary} from './activity.mjs'

// A provider may request several permissions before the first one is answered.
// Publish one card at a time and invalidate it on cancellation or disconnect.
export function approvalQueue(event){
  const pending=new Map()
  const publish=()=>event('approval',pending.values().next().value?.card||null)
  return {
    ask(card,reply){
      if(pending.has(card.id))return
      pending.set(card.id,{card,reply})
      if(pending.size===1)publish()
    },
    decide(id,value){
      const entry=pending.get(id)
      if(!entry||pending.keys().next().value!==id)throw Error('审批请求已失效。')
      if(value==='session'&&!entry.card.session)throw Error('当前请求不支持会话授权。')
      pending.delete(id)
      entry.reply(value)
      publish()
    },
    cancel(id){
      const current=pending.keys().next().value
      if(pending.delete(id)&&id===current)publish()
    },
    clear(){
      if(pending.size){pending.clear();publish()}
    },
  }
}

const labels={task:'子任务',agent:'子任务',subagent:'子任务',updatetodos:'计划',todowrite:'计划',read:'读取',view:'读取',read_file:'读取',readfile:'读取',search:'搜索',grep:'搜索',glob:'查找',find:'查找',ls:'查找',
  edit:'编辑',edit_file:'编辑',patch:'编辑',apply_patch:'编辑',delete:'编辑',move:'编辑',write:'写入',write_file:'写入',replace:'编辑',update_file:'编辑',multiedit:'编辑'}
const textOf=x=>typeof x==='string'?x:Array.isArray(x)?x.map(c=>c?.content?.text||c?.text||'').filter(Boolean).join('\n'):''
export const toolCommand=input=>[input?.command,input?.CommandLine,input?.commandLine,input?.cmd].find(v=>typeof v==='string'&&v.trim())

// Pair the start and finish by tool call ID. The tool's own status cannot
// prove a shell exit code. Keep unmeasured commands visible as "unknown".
export function toolEvents(event,cwd){
  const active=new Map()
  function update({id,kind,title,input,raw,content,status,truncated=false}){
    if(!id)return
    const call=active.get(id)||{input:{}}
    if(kind)call.kind=kind
    if(title)call.title=title
    if(input&&typeof input==='object')call.input={...call.input,...input}
    if(truncated)call.truncated=true
    if(raw!=null)call.raw=raw
    if(content!=null)call.content=content
    const failed=['failed','cancelled','error'].includes(status)
    const finished=failed||['completed','success'].includes(status)
    if(finished)active.delete(id)
    else active.set(id,call)
    const name=String(call.kind||'').toLowerCase()
    const args=call.input
    const cmd=toolCommand(args)
    const shell=!!cmd||['execute','bash','shell','run_command','terminal','powershell','command_execution'].includes(name)
    const label=(shell?cmd:args.file_path||args.filePath||args.path||args.TargetFile||args.pattern||args.description)||call.title||name
    if(typeof label!=='string'||!label.trim())return
    const value={id,label:label.trim(),kind:shell?'命令':Object.hasOwn(labels,name)?labels[name]:'工具',
      status:!finished?'running':failed?'failed':'done'}
    if(shell){
      const out=call.raw
      const body=textOf(out)||textOf(out?.output)||textOf(out?.stdout)||textOf(out?.content)||textOf(call.content)
      const output=[body,textOf(out?.stderr)].filter(Boolean).join('\n')
      const code=out?.exitCode??out?.exit_code??out?.ExitCode??out?.details?.exitCode??out?.metadata?.exit??
        (id.startsWith('acp:')?output.match(/^Command exited with code (-?\d+)\./im)?.[1]:undefined)
      const exitCode=Number.isInteger(code)?code:typeof code==='string'&&/^-?\d+$/.test(code)?Number(code):undefined
      const tap=call.truncated?undefined:tapSummary(output)
      Object.assign(value,{cwd:args.cwd||args.Cwd||args.workdir||cwd,exitCode,tap,output:output.slice(-4000)})
      if(call.truncated){value.unproven=true;delete value.tap}
      if(finished)value.status=failed||exitCode||tap?.fail?'failed':exitCode==null||call.truncated?'unknown':'done'
    }
    event('activity',value)
  }
  return {
    update,
    pendingAcp(id){
      const call=id&&active.get('acp:'+id)
      if(call)return {kind:call.kind,title:call.title,rawInput:call.input}
    },
    acp(u){
      if(!u?.toolCallId)return
      update({id:'acp:'+u.toolCallId,kind:u.kind,title:u.title||u.locations?.[0]?.path,input:u.rawInput,
        raw:u.rawOutput,content:u.content,status:u.status})
    },
    json(protocol,j){
      if(protocol==='zcode'){
        const p=j.payload
        if(j.type==='permission.resolved'&&p?.decision==='deny')event('permissionDenied',true)
        if(j.type==='tool.updated'&&p?.toolCallId&&p.kind!=='batch'){
          const failed=p.kind==='error'||p.result?.success===false
          update({id:'zc:'+p.toolCallId,kind:p.toolName,input:p.input,raw:p.result,
            status:failed?'failed':p.kind==='result'?'completed':'running'})
        }
      }
      if(protocol==='trae'&&j.item?.type==='collab_tool_call'&&j.item.id){
        update({id:'trae:'+j.item.id,kind:'task',title:j.item.tool||'TRAE',status:j.type==='item.completed'?'completed':'running'})
      }
      if(protocol==='deepseek'&&j.callId){
        const id='dsh:'+j.callId
        if(j.type==='tool_call')update({id,kind:j.tool,input:j.input,truncated:j.truncated,status:'running'})
        if(j.type==='tool_result'){
          if(['AUTO_REVIEW_DENIED','AUTO_REVIEW_FAILED'].includes(j.error?.code))event('permissionDenied',true)
          update({id,status:j.error?'failed':j.status,raw:j.result,truncated:j.truncated})
        }
      }
      if(['claude','qoder','qodercn','codebuddy'].includes(protocol)){
        const content=j.message?.content??j.content
        for(const b of Array.isArray(content)?content:[]){
          if(b?.type==='tool_use'&&b.id)update({id:protocol+':'+b.id,kind:b.name,input:b.input,status:'running'})
          if(b?.type==='tool_result'&&b.tool_use_id)update({id:protocol+':'+b.tool_use_id,raw:b,
            status:b.is_error?'failed':'completed',truncated:!!b.truncated})
        }
      }
      if(protocol==='trae'&&j.item?.type==='command_execution'&&j.item.id){
        const item=j.item
        update({id:'trae:'+item.id,kind:item.type,input:item,
          status:j.type!=='item.completed'?'running':item.status==='failed'?'failed':'completed',
          raw:{exit_code:item.exit_code,output:item.aggregated_output}})
      }
      if(protocol==='pi'&&/^tool_execution_(start|update|end)$/.test(j.type)&&j.toolCallId){
        update({id:'pi:'+j.toolCallId,kind:j.toolName,input:j.args,raw:j.result||j.partialResult,
          status:j.type!=='tool_execution_end'?'running':j.isError?'failed':'completed'})
      }
      const p=j.part
      if(protocol==='opencode'&&p?.type==='tool'&&p.state&&(p.callID||p.id)){
        const s=p.state
        update({id:'oc:'+(p.callID||p.id),kind:p.tool,title:s.title,input:s.input,raw:s,status:s.status})
      }
    },
  }
}

// Check the complete command line, including quoted arguments, before asking
// Windows to create the process. Never truncate the request or change modes.
export function guardArgv(file,args,platform=process.platform){
  if(platform!=='win32')return
  const limit=/\.(?:cmd|bat)$/i.test(file)?8000:32760
  let n=String(file).length+3
  for(const arg of args){
    const s=String(arg)
    n+=s.length+3+(s.match(/"/g)?.length||0)
    if(n>=limit)throw Error('命令行过长，当前启动方式无法传递完整内容。请使用结构化模式或缩短参数。')
  }
}
