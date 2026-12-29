import {approvalQueue} from './cli-events.mjs'
import {claudeInput} from './vision.mjs'

// Stream JSON is duplex while the CLI is waiting for can_use_tool. Never
// log a control frame: it can contain the full input of a file edit.
export function claudeControl({event,send,close,cwd,prompt,blocks=[]}){
  const queue=approvalQueue(event)
  const init='fugue-init'
  let ready=false,done=false
  const timer=setTimeout(()=>stop('Claude Code 审批通道连接超时。'),45000)
  timer.unref()
  function stop(error){
    if(done)return
    done=true
    clearTimeout(timer)
    queue.clear()
    if(error)event('error',error)
    close()
  }
  function receive(j){
    if(done)return true
    if(j.type==='control_response'){
      if(!ready&&j.response?.request_id===init){
        clearTimeout(timer)
        if(j.response.subtype!=='success')stop('Claude Code 无法初始化审批通道，请检查 CLI 版本。')
        else{
          ready=true
          send(JSON.parse(claudeInput(prompt,blocks)))
        }
      }
      return true
    }
    if(j.type==='control_cancel_request'){
      queue.cancel(j.request_id)
      return true
    }
    if(j.type==='result'){stop();return false}
    if(j.type!=='control_request')return false
    const id=j.request_id,request=j.request||{}
    const reply=response=>send({type:'control_response',response:{request_id:id,...response}})
    if(!ready||request.subtype!=='can_use_tool'||typeof request.tool_name!=='string'||!id){
      reply({subtype:'error',error:'Unsupported control request'})
      return true
    }
    const input=request.input||{}
    const shell=['Bash','PowerShell'].includes(request.tool_name)&&typeof input.command==='string'
    const label=shell?input.command:'Claude · '+request.tool_name+' '+String(input.file_path||input.path||'').slice(0,300)
    const singleUse=!shell||Object.keys(input).some(k=>!['command','description','timeout'].includes(k))
    queue.ask({id,command:label,cwd:input.cwd||cwd,session:false,singleUse,
      reason:input.description||request.decision_reason||request.tool_name},allow=>{
      const response=allow===true?{behavior:'allow',updatedInput:input}:{behavior:'deny',message:'用户拒绝了此次操作。'}
      reply({subtype:'success',response})
    })
    return true
  }
  send({type:'control_request',request_id:init,request:{subtype:'initialize'}})
  function interrupt(){
    if(done||!ready)return false
    send({type:'control_request',request_id:'fugue-stop',request:{subtype:'interrupt'}})
    stop()
    return true
  }
  return {receive,interrupt,decide:queue.decide,ended:()=>stop('Claude Code 审批连接提前关闭。')}
}
