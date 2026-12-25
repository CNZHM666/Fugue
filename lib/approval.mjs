// Pin project consent to the identity verified when this turn started.
export function projectApprovalScope(scheduler,agent,cwd){
  const account=scheduler?.approvalIdentity?.(agent)
  return request=>{
    if(!account || scheduler.approvalIdentity(agent)!==account)return
    return approvalRule(request,cwd,agent,account)
  }
}

// Match scoped requests, never shell prefixes or arbitrary scripts.
export function approvalRule(a,cwd,agent,account){
  // A CLI profile can change owners. Unverified logins can still use one-off approval.
  if(!account)return
  if(a.host){
    if(!/^[a-z0-9.-]+(?::\d+)?$/i.test(a.host)||!/^https?$/i.test(a.protocol))return
    return JSON.stringify([agent,a.protocol.toLowerCase(),a.host.toLowerCase(),account])
  }
  if(a.cwd!==cwd||typeof a.command!=='string')return
  if(!/^(?:python(?:3)?(?:\.exe)? -m pip|pip(?:3)?|npm|node|python|git) --version$/.test(a.command))return
  return JSON.stringify([agent,'command',a.command,account])
}
