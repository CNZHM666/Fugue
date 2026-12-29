import {approvalQueue,toolEvents} from './cli-events.mjs'
import {imageFailure} from './vision.mjs'
import {decode} from './providers.mjs'

// Wait for both the guard and a valid session. The RPC prompt response is
// just an acknowledgement. Newer Pi releases can retry after agent_end.
export function piChannel({event,send,close,cwd,session,prompt,effort,blocks=[],interactiveApproval,review}){
  const queue=approvalQueue(event),tools=toolEvents(event,cwd)
  let done=false,started=false,ready=false,state,text='',delta='',failure='',settlement
  let steering,seq=0
  const timer=setTimeout(()=>finish('Pi RPC 或权限扩展未就绪，请检查 Pi 版本。'),45000)
  timer.unref()
  function finish(error){
    if(done)return
    done=true
    if(steering)event('steerUnknown',steering.text)
    clearTimeout(timer)
    clearTimeout(settlement)
    queue.clear()
    if(error)event('error',error)
    close()
  }
  function start(){
    if(started||!ready||!state)return
    if(!state.model?.id||state.model.id==='unknown')return finish('请在 Pi 中使用 /login 配置服务商并选择模型。')
    if(!state.sessionId||state.isStreaming)return finish('Pi 未返回空闲会话。')
    if(session&&!/[\\/]/.test(session)&&session!==state.sessionId)return finish('Pi 返回的会话与请求不符。')
    if(effort&&state.thinkingLevel&&state.thinkingLevel!==(effort==='none'?'off':effort))
      return finish('Pi 当前模型未接受思考强度 '+effort+'，实际为 '+state.thinkingLevel+'。')
    if(blocks.length&&state.model?.input?.length&&!state.model.input.includes('image'))return finish('Pi 当前模型不支持图片。')
    clearTimeout(timer)
    started=true
    event('session',state.sessionId)
    send({id:'turn',type:'prompt',message:prompt,...(blocks.length?{images:blocks}:{})})
  }
  function complete(){
    if(done)return
    if(failure)return finish(failure)
    if(!text.trim())return finish('Pi 未返回最终回复。')
    if(blocks.length&&imageFailure(text))return finish('Pi 未能读取完整图片。')
    event('message',text)
    finish()
  }
  function receive(j){
    if(done)return
    if(j.type==='extension_ui_request'){
      if(j.method==='notify'){
        if(j.message==='fugue:denied')event('permissionDenied',true)
        if(j.message==='fugue:ready'){ready=true;start()}
        return
      }
      if(!['select','confirm','input','editor'].includes(j.method))return
      const answer=data=>send({type:'extension_ui_response',id:j.id,...data})
      if(j.method!=='confirm'||!started||!interactiveApproval||review){
        answer({cancelled:true})
        if(j.method==='confirm')event('permissionDenied',true)
        return
      }
      let info
      if(j.title==='Fugue')try{info=JSON.parse(j.message)}catch{}
      const command=info?.command||'Pi · '+(info?.label||j.title||'请求确认')
      queue.ask({id:j.id,command,cwd:info?.cwd||cwd,reason:info?.label||j.message,
        singleUse:!info?.command||info.singleUse!==false,session:false},allow=>answer({confirmed:allow===true}))
      return
    }
    if(j.type==='response'){
      if(steering&&j.id===steering.id){
        event(j.success?'steerAccepted':'steerRejected',steering.text)
        steering=undefined
        return
      }
      if(!j.success)return finish(String(j.error||'Pi RPC 请求失败。'))
      if(!started&&j.command==='get_state'&&j.id==='state'){state=j.data;start()}
      return
    }
    if(j.type==='extension_error'||j.type==='error')return finish(String(j.error?.message||j.error||'Pi 扩展出错。'))
    if(!started)return
    tools.json('pi',j)
    if(j.type==='auto_retry_start'){
      clearTimeout(settlement)
      event('log','Pi 正在重试本轮请求。\n')
      return
    }
    if(j.type==='auto_retry_end'&&j.success===false)failure=j.finalError||failure||'Pi 自动重试失败。'
    if(j.type==='message_start'&&j.message?.role==='assistant'){
      clearTimeout(settlement)
      delta='';text='';failure=''
    }
    if(j.type==='message_update'&&j.assistantMessageEvent?.type==='text_delta'){
      delta+=j.assistantMessageEvent.delta
      event('partial',delta)
    }
    if(j.type==='message_end'&&j.message?.role==='assistant'){
      const result=decode('pi',j)
      failure=result.error||(j.message.stopReason==='aborted'?'Pi 已取消。':'')
      text=result.text||delta
    }
    if(j.type==='agent_settled')return j.aborted?finish('Pi 已取消。'):complete()
    if(j.type==='agent_end'&&!j.willRetry){
      if(j.willRetry===undefined&&!failure)return complete()
      // Older RPC clients have no settled event. Never resubmit a prompt.
      clearTimeout(settlement)
      settlement=setTimeout(complete,1500)
      settlement.unref()
    }
  }
  send({id:'state',type:'get_state'})
  function interrupt(){
    if(done||!started)return false
    send({type:'abort',id:'fugue-abort'})
    finish()
    return true
  }
  function steer(text){
    if(done||!started||review||steering||settlement)return false
    steering={id:'steer-'+ ++seq,text}
    send({type:'steer',id:steering.id,message:text})
    return true
  }
  return {receive,interrupt,steer,decide:queue.decide,ended:()=>finish(failure||'Pi RPC 连接提前关闭。')}
}
