// Per-project UI metadata. Pins are references, never implicit model context.
const tools=new Set(['files','terminal','git','preferences','pages','new'])
const limits={source:100,output:200,recent:16,last:1,tasks:1}
function item(kind,entry,runs){
  const {type,value,task}=entry||{}
  if(kind==='tasks'){
    if(!['list','board'].includes(type))throw Error('未知任务视图')
    return {type}
  }
  if(kind==='last'){
    if(!tools.has(type))throw Error('未知工具')
    return {type}
  }
  if(typeof value!=='string'||!value.trim()||value.length>2048||/[\x00-\x1f]/.test(value))throw Error('无效的资源')
  const result={type,value}
  if(type==='url'&&kind!=='output'){
    const u=new URL(value)
    if(!/^https?:$/.test(u.protocol)||u.username||u.password)throw Error('请使用不含登录凭据的网址')
    if(kind==='recent'){u.search='';u.hash=''}
    result.value=u.href
  }else if(type==='file'||type==='preview'&&kind==='recent'){
    if(/^\/|[:\\]|(?:^|\/)\.{1,2}(?:\/|$)/.test(value))throw Error('请使用项目相对路径')
    if(task&&kind!=='source'){
      if(!runs.has(task))throw Error('任务不存在')
      result.task=task
    }
  }else throw Error('不支持的资源类型')
  return result
}
export function updateWorkbench(data,{kind,entry,remove,clear},runs){
  if(!Object.hasOwn(limits,kind))throw Error('未知资源类型')
  if(clear&&kind==='recent')return {...data,recent:[]}
  const next=item(kind,entry,runs)
  const list=(data[kind]||[]).filter(x=>x.type!==next.type||x.value!==next.value||x.task!==next.task)
  if(!remove)list.unshift(next)
  return {...data,[kind]:list.slice(0,limits[kind])}
}
