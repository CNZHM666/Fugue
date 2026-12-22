import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {packageFile,generated} from './build-files.mjs'

const digest=data=>createHash('sha256').update(data).digest('hex')
const outputs=['','dist','out','release','.agent-runs/products']
const packaging=/打包|生成.{0,10}(?:exe|安装包)|(?:build|package|generate).{0,20}(?:exe|installer)|pyinstaller\s+-/i
export function buildIntent(text){
  if(!packaging.test(text)||/先分析|不要执行|不要生成|不要打包|不打包|无需打包|只分析|仅分析|如何打包|打包(?:方案|建议|原理|教程)|打包脚本|打包配置|打包逻辑|打包流程|打包命令|打包文档|打包测试/.test(text))return false
  return true
}
function regular(root,name){
  const file=path.join(root,name)
  const st=fs.lstatSync(file,{throwIfNoEntry:false})
  return st?.isFile()&&st.nlink===1&&fs.realpathSync(file)===file?st:null
}
function candidates(root){
  const result={}
  for(const dir of outputs){
    const base=path.join(root,dir)
    if(!fs.existsSync(base)||fs.realpathSync(base)!==base||!fs.statSync(base).isDirectory())continue
    for(const name of fs.readdirSync(base)){
      if(!packageFile.test(name)||/[\\/:]/.test(name))continue
      const rel=dir?dir+'/'+name:name
      const st=regular(root,rel)
      if(st)result[rel]=st.size+':'+st.mtimeMs
    }
  }
  return result
}
export function prepareBuild(r,s,text){
  if(s.readOnly||s.review||r.readOnlyRun||r.interactive)return
  if(!r.build&&buildIntent(text)){
    const python=fs.readdirSync(r.cwd).some(n=>/\.(?:py|spec)$|^pyproject\.toml$/i.test(n))
    if(!/exe|安装包|installer|\.msi|\.apk|\.dmg/i.test(text)&&(!python||/压缩|zip|归档|资源包|源码包|打包成库|wheel/i.test(text)))return
    r.build={baseline:candidates(r.cwd),exe:/(?:^|[^a-z])exe(?:$|[^a-z])/i.test(text)}
  }
  if(!r.build)return
  const root=path.join(r.cwd,'.agent-runs')
  const hash=createHash('sha256').update(process.platform+process.arch)
  for(const file of ['requirements.txt','requirements-dev.txt','pyproject.toml','poetry.lock','uv.lock','.python-version','package-lock.json']){
    const st=regular(r.cwd,file)
    if(st&&st.size<8*1024**2)hash.update(file).update(fs.readFileSync(path.join(r.cwd,file)))
  }
  const key=hash.digest('hex').slice(0,16)
  const build=path.join(root,'build',key)
  const env={FUGUE_BUILD_DIR:build,FUGUE_OUTPUT_DIR:path.join(root,'products'),PIP_CACHE_DIR:path.join(build,'pip-cache'),npm_config_cache:path.join(build,'npm-cache')}
  for(const target of Object.values(env)){
    let dir=r.cwd
    for(const part of path.relative(r.cwd,target).split(path.sep)){
      dir=path.join(dir,part)
      if(!fs.existsSync(dir))fs.mkdirSync(dir)
      if(fs.realpathSync(dir)!==dir||!fs.lstatSync(dir).isDirectory())throw Error('构建目录不可用，请检查路径。')
    }
  }
  return env
}
export const buildNote='\n构建时先检查本机工具与已有依赖。使用环境变量 FUGUE_BUILD_DIR 指定的临时目录，按 Python 版本复用兼容虚拟环境，勿写入源码目录。最终独立安装包或单文件程序放入 FUGUE_OUTPUT_DIR。需要网络时按工具流程请求本次授权。请核实产物，未验证启动请如实说明。'
function validFile(file,ext,size){
  if(!size)return false
  if(ext!=='.exe')return true
  const fd=fs.openSync(file,'r')
  try{
    const b=Buffer.alloc(64)
    if(fs.readSync(fd,b,0,64,0)!==64||b.readUInt16LE()!==0x5a4d)return false
    const pos=b.readUInt32LE(60)
    return pos>=64&&pos+24<size&&fs.readSync(fd,b,0,4,pos)===4&&b.readUInt32LE()===0x4550
  }finally{fs.closeSync(fd)}
}
function hashFile(file){
  const hash=createHash('sha256'),fd=fs.openSync(file,'r'),buf=Buffer.alloc(1024*1024)
  try{let n;while((n=fs.readSync(fd,buf))>0)hash.update(buf.subarray(0,n));return hash.digest('hex')}
  finally{fs.closeSync(fd)}
}
export function collectBuild(r){
  if(!r.build)return
  const list=[]
  for(const [name,stamp] of Object.entries(candidates(r.cwd))){
    if(r.build.baseline[name]===stamp)continue
    const file=path.join(r.cwd,name),size=regular(r.cwd,name)?.size
    if(!validFile(file,path.extname(name).toLowerCase(),size))continue
    const dir=path.join(path.dirname(r.record),'artifacts')
    fs.mkdirSync(dir,{recursive:true})
    if(fs.realpathSync(dir)!==dir)throw Error('交付路径异常')
    const sha=hashFile(file),target=path.join(dir,sha)
    if(!fs.existsSync(target))fs.copyFileSync(file,target,fs.constants.COPYFILE_EXCL)
    if(!regular(dir,sha)||hashFile(target)!==sha)throw Error('构建产物已变化，请重新检查。')
    if(!Object.hasOwn(r.build.baseline,name)){
      r.packagePaths ||= []
      if(!r.packagePaths.includes(name))r.packagePaths.push(name)
    }
    list.push({name:path.basename(name),size,sha})
  }
  if(list.length)r.artifacts=list
  if(!list.some(x=>!r.build.exe||/\.exe$/i.test(x.name)))return '尚未生成有效的'+(r.build.exe?' EXE':'安装包')+'，可继续当前任务。'
}
const verified=new Map()
export function outputState(root,item){
  try{
    if(path.basename(item.name)!==item.name||!packageFile.test(item.name)||/[:\\/]/.test(item.name))return 'conflict'
    const name=path.join('out',item.name),file=path.join(root,name)
    const st=regular(root,name)
    if(!st)return fs.existsSync(file)?'conflict':'missing'
    if(st.size!==item.size)return 'conflict'
    const key=[file,st.ino,st.size,st.mtimeMs,st.ctimeMs].join('|')
    if(!verified.has(key)){
      if(verified.size>64)verified.clear()
      verified.set(key,hashFile(file))
    }
    return verified.get(key)===item.sha?'saved':'conflict'
  }catch{return 'conflict'}
}
export function describeOutput(root,item){
  const state=outputState(root,item)
  if(state!=='saved'&&packageFile.test(item.name)){
    const ext=path.extname(item.name)
    const alternate=item.name.slice(0,-ext.length)+'-'+item.sha.slice(0,8)+ext
    if(outputState(root,{...item,name:alternate})==='saved')return {...item,state:'saved',outputName:alternate}
  }
  return {...item,state}
}
export function exportNew(root,r){
  for(const item of r.artifacts||[])if(outputState(root,item)==='missing'){
    try{saveArtifact(root,r,item.sha)}catch{/* Leave archived copy available for manual export. */}
  }
}
export function saveArtifact(root,r,sha,alternate=false){
  const item=r.artifacts?.find(x=>x.sha===sha)
  if(!item||!/^[a-f0-9]{64}$/.test(sha)||path.basename(item.name)!==item.name||!packageFile.test(item.name)||/[:\\/]/.test(item.name))throw Error('无效的构建产物。')
  const dir=path.join(path.dirname(r.record),'artifacts'),file=path.join(dir,sha)
  if(!regular(dir,sha)||hashFile(file)!==sha)throw Error('交付文件已变化。')
  const out=path.join(root,'out')
  if(!fs.existsSync(out))fs.mkdirSync(out)
  if(fs.realpathSync(out)!==out)throw Error('输出目录不可用。')
  if(outputState(root,item)==='saved')return item.name
  const ext=path.extname(item.name)
  const target=path.join(out,alternate?item.name.slice(0,-ext.length)+'-'+sha.slice(0,8)+ext:item.name)
  if(alternate&&regular(out,path.basename(target))&&hashFile(target)===sha)return path.basename(target)
  if(fs.existsSync(target))throw Error('out 中已有同名文件，请先移走或重命名。')
  fs.copyFileSync(file,target,fs.constants.COPYFILE_EXCL)
  return path.basename(target)
}
export function legacyBuild(r){
  if(!r.folder||r.status!=='review_ready'||!r.files?.length||!r.files.every(generated))return false
  return buildIntent([r.title,r.goalTitle,r.history?.at(-1)?.prompt].join(' '))&&/尚未生成|未能生成|无法完成.{0,12}打包|打包失败|未完成打包/.test(r.steps?.at(-1)?.last||'')
}
