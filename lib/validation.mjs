import fs from 'node:fs'
import {createHash} from 'node:crypto'
import path from 'node:path'
import {critical,typoRequest} from './intent.mjs'

export function tierFor(request){
  if(critical(request)||/安全漏洞|密钥|鉴权|数据库.*迁移|生产环境|访问控制|授权逻辑|加密|数据删除|回滚数据库/i.test(request))return 'critical'
  if(/\.html?\b|网页|界面|前端|页面|布局|样式|视觉|浏览器|响应式|css\b|\bui\b/i.test(request))return 'visual'
  if(typoRequest(request)||/文案|格式化|注释|formatting|\.json\b|\.csv\b/i.test(request))return 'local'
  return 'standard'
}

// Parse only lists introduced by an explicit delivery verb. A source file or
// an example elsewhere in the sentence is not an additional deliverable.
const outputVerb=/(?:交付(?=文件[：:])|编写|补充|新增|写入|生成|创建|输出(?:到|为)?|保存(?:到|为)|新建)\s*(?:(?:[一二两三四五六七八九十\d]+[份个项]\s*)?(?:文件|结果|报表|产物|交付物)(?=[：:\s]))?\s*[：:]?\s*/gu
const fileEnd=/\.(?:txt|csv|tsv|md|json|html?|css|[cm]?[jt]sx?|py|vue|svelte|scss|go|rs|ya?ml)\b(?![.\\/])/iu
const quotes={'"':'"',"'":"'","\x60":"\x60",'「':'」','“':'”','《':'》'}
function readOutput(text){
  text=text.replace(/^(?:汇总文件|报表文件|结果文件|明细文件|报表|文件)\s+/,'')
  const quote=quotes[text[0]]
  const end=quote?text.indexOf(quote,1):-1
  const segment=quote?text.slice(1,end):text
  const ext=fileEnd.exec(segment)
  if(!ext)return
  const size=ext.index+ext[0].length
  if(quote&&(end<0||size!==segment.length))return
  const name=segment.slice(0,size).replaceAll('\\','/').replace(/^\.\//,'')
  if(!name||name.length>512||!quote&&/\s/.test(name)||name.split('/').some(p=>
    !p||p==='.'||p==='..'||p!==p.trim()||!/^[-\p{L}\p{N}\p{M}_. ()（）]+$/u.test(p)))return
  return {name,rest:text.slice(quote?end+1:size).trimStart()}
}
export function declaredOutputs(request){
  const names=new Set()
  for(const clause of request.split(/[。；;\n]/)){
    for(const verb of clause.matchAll(outputVerb)){
      const prefix=clause.slice(0,verb.index).split(/[，,]/).at(-1).replace(/分别\s*$/,'')
      if(/禁止|无需|不必|不需要|不要|不得|别动|别再|不允许|不可|不能|避免|例如|示例|是否|如何|比如|[不别]\s*$/.test(prefix))continue
      const list=[]
      let rest=clause.slice(verb.index+verb[0].length)
      while(list.length<12){
        const file=readOutput(rest)
        if(!file)break
        rest=file.rest
        if(/^(?:或是|或者|或|任选|二选一)/.test(rest)){list.length=0;break}
        list.push(file.name)
        const join=rest.match(/^(?:[、,，]\s*(?:以及|和|与|及)?|以及|和|与|及|并且|并)\s*/)
        if(!join)break
        rest=rest.slice(join[0].length)
        if(/^(?:禁止|不要|无需|不得|不必|不需要|不改|只读|参考|使用|读取|例如|修改|检查|核对|编写|补充|新增|写入|生成|创建|输出|保存|新建)/.test(rest))break
      }
      for(const name of list){
        names.add(name)
        if(names.size>=12)return [...names]
      }
    }
  }
  return [...names]
}

export function safeFile(root,name,limit=1048576){
  if(!root||!name||path.isAbsolute(name)||name.includes(':')||name.split(/[\\/]/).some(p=>p==='..'||p.startsWith('.')))return
  const file=path.resolve(root,name)
  try{
    const stat=fs.lstatSync(file)
    if(!stat.isFile()||stat.size>limit||stat.nlink!==1||
        path.relative(fs.realpathSync(root),fs.realpathSync(file))!==path.normalize(name))return
    return fs.readFileSync(file)
  }catch{}
}

export function validateFiles(root,text,changed){
  const checks=[]
  const outputs=declaredOutputs(text)
  const jsonOutputs=outputs.filter(n=>/\.json$/i.test(n))
  const files=[...new Set([...jsonOutputs,...changed])]
  for(const file of files.slice(0,80)){
    if(!/\.json$/i.test(file)||/(^|\/)(?:tsconfig[^/]*|jsconfig|settings|launch|tasks)\.json$/i.test(file))continue
    const data=safeFile(root,file)
    if(!data)continue
    let ok=true
    try{JSON.parse(data.toString('utf8').replace(/^\uFEFF/,''))}catch{ok=false}
    checks.push({label:file+' JSON 格式',ok})
  }
  return checks
}

export function processAudit(run,step){
  const request=step.originalRequest||step.goalTitle||''
  const limits=request.split(/[。；;\n，,]/).flatMap(t=>{
    const i=t.search(/禁止|不得|不允许|不要|严禁|无需|不(?:联网|提交|安装)/)
    return i<0?[]:[t.slice(i)]
  })
  const names=['联网','安装','提交'].filter(name=>limits.some(t=>t.includes(name)))
  const commands=run.snapshots.filter(t=>run.steps[t.index]?.goal===step.goal)
    .flatMap(t=>(t.activities||[]).filter(a=>a.kind==='命令'))
  const flags={联网:/\b(?:curl|wget|invoke-webrequest|git\s+(?:push|pull|fetch|clone))\b/i,
    安装:/\b(?:npm|yarn|pnpm|pip|bun|winget)\s+(?:i|install|add|ci)\b/i,提交:/\bgit\s+(?:commit|push)\b/i}
  const suspect=names.filter(name=>commands.some(c=>flags[name].test(c.label)))
  return {names,suspect,coverage:suspect.length?'suspect':names.length?'partial':'none',commands:commands.length,strict:/必须证明|必须提供.*证据|全程审计|无法验证则|未验证不得/.test(request)}
}
