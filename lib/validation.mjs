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

// Only recognize an unambiguous, simple two-column CSV. Unsupported formats
// stay with the reviewer rather than guessing quoting, locales or formulas.
function checkSum(root,text){
  if(!/汇总|合计/.test(text)||!/TOTAL\s*=/i.test(text)||!/升序/.test(text))return
  const paths=Array.from(text.matchAll(/(?<![-\p{L}\p{N}_.])[-\p{L}\p{N}_.]{1,255}?\.(?:csv|txt)\b/giu),([name])=>{
    const base=name.replace(/^.*(?:读取|使用|根据|基于|生成|写入|输出到|保存为)(?=[-\p{L}\p{N}_])/u,'')
    return base.replace(/^(?:汇总|合计|请?[把将从])(?=[a-z0-9])/i,'')
  })
  // The local summary checker only supports one unambiguous root-level pair.
  const sources=[...new Set(paths.filter(p=>/\.csv$/i.test(p)))]
  const targets=[...new Set(paths.filter(p=>/\.txt$/i.test(p)))]
  if(sources.length!==1||targets.length!==1||/[\\/][-\p{L}\p{N}_.]+\.(?:csv|txt)\b/iu.test(text))return
  const source=safeFile(root,sources[0]), result=safeFile(root,targets[0])
  if(!source||!result)return
  const [header,...lines]=source.toString('utf8').trim().split(/\r?\n/)
  if(!/^(?:item,amount|(?:商品名称|商品|品名|产品名称),(?:数量|件数))$/i.test(header)||!lines.length)return
  const sums=new Map()
  let total=0
  for(const line of lines){
    const pair=/^([a-z\p{Script=Han}][a-z0-9_\p{Script=Han}-]{0,63}),(\d+)$/u.exec(line)
    if(!pair)return
    const n=Number(pair[2])
    total+=n
    if(!Number.isSafeInteger(total))return
    sums.set(pair[1],(sums.get(pair[1])||0)+n)
  }
  const names=[...sums.keys()]
  if(names.some(x=>/[^\x00-\x7f]/.test(x))){
    if(/拼音|笔画|编码|Unicode/i.test(text))return
    names.sort((a,b)=>a.localeCompare(b,'zh-CN'))
  }else names.sort()
  const expected=[...names.map(k=>k+'='+sums.get(k)),'TOTAL='+total]
  const hash=b=>createHash('sha256').update(b).digest('hex').slice(0,16)
  const proof={source:sources[0],inputHash:hash(source),outputHash:hash(result),rows:lines.length,items:sums.size,total}
  // Only include bounded, validated item/quantity pairs. Never attach arbitrary file contents.
  if(lines.length<=32&&source.length<=640)proof.csv=[header,...lines].join('\n')
  else proof.sample=expected.slice(0,3)
  const ok=result.toString('utf8').trim().replaceAll('\r\n','\n')===expected.join('\n')
  if(ok&&proof.csv)proof.report=result.toString('utf8').replaceAll('\r\n','\n').trim()
  return {check:{label:targets[0]+' 明细与总计',ok,proof},sums,total}
}

export function validateFiles(root,text,changed){
  const checks=[]
  const sum=checkSum(root,text)
  if(sum)checks.push(sum.check)
  const outputs=declaredOutputs(text)
  const jsonOutputs=outputs.filter(n=>/\.json$/i.test(n))
  // Enforce a mapping only when the request explicitly defines one.
  const mapping=sum&&jsonOutputs.length===1&&/json[^\n。；]{0,100}(?:品名|商品名|产品名|item)[^\n。；]{0,28}(?:合计|汇总|数量|总数|amount)[^\n。；]{0,32}(?:对象|映射|键值|字典|map)|json[^\n。；]{0,60}(?:对象|映射|字典)[^\n。；]{0,32}(?:品名|商品名|item)[^\n。；]{0,24}(?:合计|数量|amount)/i.test(text)
  const files=[...new Set([...jsonOutputs,...changed])]
  const setting=text.split(/[，；。\n]/).filter(c=>!/禁止|不要|无需|不改|例如|示例|是否/.test(c)).join('\n').match(/(?:将|把)\s*([-\p{L}\p{N}_./]+\.json)\s*(?:中|里)?的?\s*[\x60"「“]?([\w.-]+)[\x60"」”]?\s*(?:设置为|改为|修改为|调整为|设为)\s*(true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?|"[^"\n]*")(?=[\s。；，,]|$)/u)
  if(setting && !files.includes(setting[1]))files.push(setting[1])
  for(const file of files.slice(0,80)){
    if(!/\.json$/i.test(file)||/(^|\/)(?:tsconfig[^/]*|jsconfig|settings|launch|tasks)\.json$/i.test(file))continue
    const data=safeFile(root,file)
    if(!data){
      if(setting?.[1]===file)checks.push({label:file+' 字段值',ok:false})
      continue
    }
    let ok=true,value
    try{value=JSON.parse(data.toString('utf8').replace(/^\uFEFF/,''))}catch{ok=false}
    checks.push({label:file+' JSON 格式',ok})
    if(ok&&mapping&&file===jsonOutputs[0]){
      const expected=new Map(sum.sums)
      if(/json[^\n。；]{0,100}(?:包含|保留|含有|加上|含)\s*TOTAL/i.test(text)&&
         !/json[^\n。；]{0,100}(?:不含|不包含|不保留|排除|不要|不能有)\s*TOTAL/i.test(text))expected.set('TOTAL',sum.total)
      const matches=!!value&&typeof value==='object'&&!Array.isArray(value)&&
        Object.keys(value).length===expected.size&&[...expected].every(([k,v])=>Object.hasOwn(value,k)&&value[k]===v)
      checks.push({label:file+' 品名与合计一致',ok:matches})
      if(matches){
        const proof=sum.check.proof
        proof.mappingFile=file
        proof.mappingHash=createHash('sha256').update(data).digest('hex').slice(0,16)
        if(proof.csv)proof.mapping=Object.fromEntries(expected)
      }
    }
    if(ok&&setting?.[1]===file){
      const key=setting[2]
      const actual=key.split('.').reduce((o,k)=>o!=null&&Object.hasOwn(o,k)?o[k]:undefined,value)
      let expected
      try{expected=JSON.parse(setting[3])}catch{continue}
      checks.push({label:file+' · '+key,ok:actual===expected})
    }
  }
  const literal=text.split(/[，；。\n]/).filter(c=>!/禁止|不要|无需|不改|例如|示例|是否/.test(c)).join('\n').match(/(?:将|把)\s*[「“"]([^」”"\n]{1,80})[」”"]\s*(?:替换为|改为|改成|修改为)\s*[「“"]([^」”"\n]{1,80})[」”"]/)
  const target=text.match(/(?:^|[\s「“\x60])([-\p{L}\p{N}_./]+\.(?:txt|md|html?))\b/iu)?.[1]||(files.length===1?files[0]:null)
  if(literal&&target&&/\.(?:txt|md|html?)$/i.test(target)){
    const data=safeFile(root,target)
    if(data){
      const result=data.toString('utf8')
      const [,before,after]=literal
      // Do not treat the replacement itself as a remaining occurrence of the old text.
      const oldRemains=result.replaceAll(after,'').includes(before)
      const scoped=/仅替换|第一处|第一个|只替换|指定位置|其他.{0,5}保留/.test(text)
      if(!scoped||!oldRemains||!result.includes(after))
        checks.push({label:target+' 指定文本',ok:result.includes(after)&&!oldRemains})
    }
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
