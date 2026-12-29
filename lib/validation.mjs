import fs from 'node:fs'
import path from 'node:path'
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
  const outputs=Array.isArray(text)?text:[]
  const jsonOutputs=outputs.filter(n=>/\.json$/i.test(n))
  const files=[...new Set([...jsonOutputs,...changed])]
  for(const file of files.slice(0,80)){
    if(!/\.json$/i.test(file)||/(^|\/)(?:tsconfig[^/]*|jsconfig|settings|launch|tasks|biome|\.eslintrc)\.json$/i.test(file))continue
    const data=safeFile(root,file)
    if(!data)continue
    let ok=true
    try{JSON.parse(data.toString('utf8').replace(/^\uFEFF/,''))}catch{ok=false}
    checks.push({label:file+' JSON 格式',ok})
  }
  return checks
}
