// Only call for a detached child created by this launcher. Never signal
// the parent's process group or a PID after the owned group disappeared.
export function stopProcessGroup(child,signal='SIGTERM'){
  if(process.platform==='win32'||!Number.isSafeInteger(child?.pid)||child.pid<=1)return
  const group=-child.pid
  const send=sig=>{try{process.kill(group,sig);return true}catch{return false}}
  if(!send(signal))return
  const timer=setTimeout(()=>{if(send(0))send('SIGKILL')},2000)
  timer.unref?.()
  child.once('close',()=>{if(!send(0))clearTimeout(timer)})
}
