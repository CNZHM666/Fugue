export function originalGoal(b) {
  const original=typeof b.originalRequest==='string'?b.originalRequest.trim():''
  if(original.length>32000)throw Error('原始要求过长，请将参考资料作为附件。')
  return original && original!==b.title ? [original,b.title].join('\n') : b.title
}

export function planReply(text,plan){
  if(!plan?.version)return ''
  const t=String(text).trim().replace(/[。！!.]+$/,'')
  if(plan.schedule&&/^(?:确认创建|确认|确认执行|创建吧|confirm)$/i.test(t))return 'confirm'
  if(/^(?:确认(?:[，, ]*(?:开始执行|执行|开工|开始|运行))?|开始(?:吧|执行吧?|开发吧?)?|开工吧?|执行吧?|运行吧?|按这个安排执行|就按这个执行|confirm|go ahead|start|run)$/i.test(t))return 'confirm'
  if(/^(?:请|先|帮我)*(?:取消|放弃|取消执行|取消安排|算了|先不做了|不执行了|cancel)(?:吧)?$/i.test(t))return 'cancel'
  if(/^(?:请|先|帮我)*(?:保存|保存一下|保存下来|保存为待办|存为待办|加入待办|save)(?:吧|[，, ]*(?:暂时不做|先不执行|以后再做|明天再做))?$/i.test(t))return 'save'
  return ''
}
export function memoryRequest(value){
  const text=String(value||'').trim()
  if(['查看项目说明','显示项目说明','读取项目说明','查看fugue.md','显示fugue.md','读取fugue.md'].includes(text.toLowerCase()))
    return {op:'show',scope:'project'}
  if(/^(?:查看记忆|你(?:现在)?(?:还)?记住了哪些(?:项目要求|偏好|内容)?|你(?:还)?记得什么|列出(?:项目|全局)?记忆)[？?。]?$/.test(text))return {op:'show'}
  if(text.endsWith('?')||text.endsWith('？'))return
  const prefix=['请帮我','请','帮我'].find(p=>text.startsWith(p))
  const request=text.slice(prefix?.length||0)
  // Only explicit commands can persist data. The grammar is anchored to the
  // whole request and is never applied to answers or checkpoint prose.
  const append=/^(?:写入|记入|添加到|追加到|保存到)\s*(项目说明|FUGUE\.md)[：:，,\s]+(.+)$/i.exec(request)
  const suffix=/^(?:把|将)(.+?)(?:写入|写进|记入|添加到|追加到|保存到)\s*(项目说明|FUGUE\.md)[。.]?$/i.exec(request)
  if(append||suffix)return {op:'add',scope:'project',explicit:true,
    text:(append?.[2]||suffix[1]).trim(),publish:(append?.[1]||suffix[2]).toLowerCase()==='fugue.md'}
  const scopes={记住项目决策:'decision',记录项目决策:'decision',记住项目要求:'project',记录项目要求:'project',
    记住全局偏好:'global',记录全局偏好:'global',记住:'turn',忘记:'remove',忘掉:'remove',删除记忆:'remove'}
  const verb=Object.keys(scopes).find(key=>request.startsWith(key))
  if(!verb)return
  const body=request.slice(verb.length).replace(/^[，,:：\s]+/,'')
  if(body)return {op:scopes[verb]==='remove'?'remove':'add',text:body,scope:scopes[verb]}
}
