import {fork,spawnSync} from 'node:child_process'
import {stopProcessGroup} from './process-tree.mjs'

// Isolate SDK globals and native helpers per account. Keep prompts, credentials
// and scoped MCP tokens off argv, and out of the child tools' environment.
export function launchSdk(options,env,event){
  const clean={...env,ELECTRON_RUN_AS_NODE:'1'}
  for(const key of ['CURSOR_API_KEY','XAI_API_KEY','NODE_OPTIONS','NODE_PATH','CURSOR_SDK_SANDBOX_BINARY'])delete clean[key]
  const child=fork(new URL('./sdk-worker.mjs',import.meta.url),[],{
    env:clean,cwd:options.cwd,execArgv:[],silent:true,windowsHide:true,detached:process.platform!=='win32'})
  child.stdout.resume()
  child.stderr.resume()
  let stopped=false,completed=false,canSteer=false,force
  function send(value){
    if(!child.connected||completed)return false
    child.send(value,error=>{if(error&&!stopped&&!completed)event('error','SDK 通道已关闭，请检查本轮结果。')})
    return true
  }
  child.on('message',([type,value])=>{
    if(type==='exit'){completed=true;return}
    if(type==='steerReady'){canSteer=value;return}
    if(!stopped||type==='approval'&&value===null)event(type,value)
  })
  child.on('error',err=>event('error',err.message))
  child.once('close',code=>{
    clearTimeout(force)
    if(!completed&&!stopped)event('error','SDK 进程提前退出，请检查运行环境。')
    event('exit',stopped?130:completed?code??1:1)
  })
  send({type:'start',options})
  return {
    decide:(id,allow)=>send({type:'decide',id,allow}),
    steer:text=>!stopped&&canSteer&&send({type:'steer',text}),
    kill(){
      if(stopped||completed)return
      stopped=true
      send({type:'stop'})
      force=setTimeout(()=>{
        if(!child.pid||child.exitCode!==null)return
        if(process.platform==='win32')spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true})
        else stopProcessGroup(child)
      },3500)
      force.unref()
    }
  }
}
