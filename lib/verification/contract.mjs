import fs from 'node:fs'
import path from 'node:path'

const listSchema={type:'array',items:{type:'string'}}
const flags=['noRetry','separateTests','layout','inlineChecks']
export const deliveries=['','exe','installer','dmg','deb','zip']
export const contractSchema={
  type:'object',additionalProperties:false,required:['commands','files','allowedPaths','delivery'],
  properties:{commands:listSchema,files:listSchema,allowedPaths:listSchema,delivery:{type:'string',enum:deliveries}}
}

const isRange=p=>p.endsWith('/')||/[*?]/.test(p)
function validPath(p){
  if(/[<>:"\\|\x00-\x1f]/.test(p)||/[*?]/.test(p)&&/[\[\]{}()!]/.test(p))return false
  return p.replace(/\/$/,'').split('/').every(n=>n&&!/^(?:\.{1,2}|\.git|\.agent-runs|\.env(?:\..*|[*?].*)?|\.ssh|\.npmrc)$/i.test(n)&&!/[. ]$/.test(n)&&n.trim()===n)
}
function isDirectory(root,p){
  try{
    for(const part of p.split('/')){
      root=path.join(root,part)
      if(!fs.lstatSync(root).isDirectory())return false
    }
    return true
  }catch{return false}
}
export function withinScope(name,allowedPaths){
  if(!allowedPaths?.length)return true
  if(!validPath(name)||isRange(name))return false
  return allowedPaths.some(p=>{
    if(!/[*?]/.test(p))return p.endsWith('/')?name.startsWith(p):name===p
    return path.posix.matchesGlob(name,p.endsWith('/')?p+'**':p)
  })
}

export class ContractError extends Error{
  constructor(field,reason,index){
    const entry=index===undefined?field:field+'['+index+']'
    super('交付清单无效 '+entry+'，'+reason)
    this.field=field
  }
}

// A contract is data, never a script. No command in it is launched by the host.
export function contract(value={},root){
  const list=(key,valid)=> {
    const items=value?.[key]===undefined?[]:value[key]
    if(!Array.isArray(items)||items.length>32)throw new ContractError(key,'请提供最多 32 项的数组。')
    const index=items.findIndex(x=>typeof x!=='string'||!x.trim()||x.length>480||/[\r\n\0]/.test(x)||!valid(x))
    if(index!==-1)throw new ContractError(key,key==='commands'?'请逐项列出必跑命令，避免脚本或重定向。':
      '请用项目内相对路径和 / 分隔符，排除受保护路径。目录与通配符填入 allowedPaths。',index)
    return [...new Set(items.map(x=>x.trim()))]
  }
  const requested=list('files',validPath)
  const explicit=list('allowedPaths',validPath)
  const normalize=p=>root&&!isRange(p)&&isDirectory(root,p)?p+'/':p
  const paths=value?.allowedPaths===undefined?requested.map(normalize):requested
  const files=paths.filter(p=>!isRange(p))
  // Older planners put the entire edit scope in files. Keep literal file
  // obligations, but never expand patterns or probe a directory as a file.
  const allowedPaths=explicit.length?explicit.map(normalize):paths.length!==files.length?paths:[]
  const commands=list('commands',s=>{
    const parts=s.split(/\s+&&\s+/)
    return parts.every(p=>p.trim()&&!/[;&|<>\x60$]/.test(p)&&
      (parts.length===1||/^(?:npm|pnpm|yarn|bun|node|python3?|pytest|go|cargo|dotnet|npx|vitest|jest)\s/.test(p)))
  })
  const delivery=value?.delivery||''
  if(!deliveries.includes(delivery))throw new ContractError('delivery','交付类型无效。')
  const options={}
  for(const k of flags){
    if(value?.[k]===true)options[k]=true
    else if(value?.[k]!==undefined&&value[k]!==false)throw new ContractError(k,'交付选项无效，请填布尔值。')
  }
  return {files,commands,delivery,...(allowedPaths.length||value?.allowedPaths!==undefined?{allowedPaths:[...new Set(allowedPaths)]}:{}),...options}
}
export function encodeContract(value,root){
  const c=contract(value,root)
  return c.delivery||c.commands.length||c.files.length||c.allowedPaths?.length||flags.some(k=>c[k])?encodeURIComponent(JSON.stringify(c)).replaceAll('-','%2D'):null
}
export function decodeContract(value,root){
  return contract(value?JSON.parse(decodeURIComponent(value)):{},root)
}
