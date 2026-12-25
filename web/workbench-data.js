export function webAddress(raw,allowDomain=true){
  const q=raw.trim()
  const local=/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(q)
  const domain=allowDomain&&!/\.(?:html?|tsx?|jsx?|md|css|pdf|json|txt|png|svg|jpg|exe)$/i.test(q)&&/^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#]|$)/i.test(q)
  if(!local&&!domain&&!/^https?:\/\//i.test(q))return
  try{
    const u=new URL(/^https?:\/\//i.test(q)?q:(local?'http://':'https://')+q)
    if(!u.username&&!u.password&&u.origin!==location.origin)return u.href
  }catch{}
}

export function workbenchData(api,project,report){
  let root,records={},pending=Promise.resolve()
  const listeners=new Set()
  function change(update){
    const scope=project()
    if(!scope)return Promise.resolve()
    if(root!==scope){root=scope;records={}}
    const next=pending.then(()=>api('workbench',{root:scope,...update})).then(data=>{
      if(scope!==project()||scope!==root)return
      records=data
      for(const notify of listeners)notify(update?.kind)
    })
    pending=next.catch(report)
    return pending
  }
  return {
    get:kind=>root===project()?records[kind]||[]:[],
    onUpdate:fn=>listeners.add(fn),
    ready:()=>project()===root?pending:change(),
    save:(kind,entry,remove=false)=>change({kind,entry,remove}),
    clearRecent:()=>change({kind:'recent',clear:true}),
  }
}
