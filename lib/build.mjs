import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {packageFile,generated} from './build-files.mjs'

const digest=data=>createHash('sha256').update(data).digest('hex')
const outputs=['','dist','out','release','.agent-runs/products']
const packaging=/打包(?!方案|建议|原理|教程|脚本|配置|逻辑|流程|命令|文档|测试)|(?:生成|制作|构建|编译|输出|导出|改[成为]|转[成为]|做[成为]|交付|发布|给我|需要|变成|双击运行).{0,26}(?:exe\b|安装包|可执行文件)|(?:exe\b|安装包).{0,12}(?:构建|生成|交付|编译)|(?:build|package|generate|convert|export|produce|create|deliver).{0,34}(?:exe\b|installer)|pyinstaller\s+-/i
export function skipBuild(text){
  return /先(?:帮我)?分析|只(?:做)?分析|仅分析|不要执行|先别动|别动代码|(?:如何|怎么)(?:打包|构建|生成|编译)|(?:不要|不用|无需|不必|别|不|禁止)\s*(?:再|实际|进行|执行)?\s*(?:打包|构建|编译|(?:生成|交付|运行|做成|改成|输出|给我)?\s*(?:Windows\s*)?(?:\.?exe\b|可执行文件|安装包))|(?:do not|don't|no)\s+(?:build|package|exe\b)|how to (?:build|package)/i.test(text)
}
export function buildIntent(text=''){
  return !skipBuild(text) && packaging.test(text)
}
// Exclude quoted history, reference documents and tool output.
export function deliveryType(request='',confirmed=[]){
  if(skipBuild(request))return
  const lines=[request,...confirmed.filter(x=>typeof x==='string'&&!skipBuild(x))]
  if(!lines.some(buildIntent))return
  if(lines.some(x=>/(?:^|[^a-z])exe\b|Windows.{0,14}可执行文件/i.test(x)))return 'exe'
  if(lines.some(x=>/安装包|installer\b|\.(?:msi|apk|dmg)\b/i.test(x)))return 'installer'
}

export function buildTools(env=process.env){
  const dirs=(env.PATH||env.Path||'').split(path.delimiter).map(x=>x.replace(/^"|"$/g,'')).filter(path.isAbsolute)
  const win=process.platform==='win32'
  const framework=path.join(env.SystemRoot||'C:\\Windows','Microsoft.NET')
  const locations=win?['Framework64','Framework'].map(d=>path.join(framework,d,'v4.0.30319')):[]
  const py=path.join(env.LOCALAPPDATA||os.homedir(),'Programs','Python')
  if(win)try{
    for(const version of fs.readdirSync(py).filter(x=>/^Python\d+$/.test(x))){
      locations.push(path.join(py,version),path.join(py,version,'Scripts'))
    }
  }catch{}
  const tools={}
  for(const name of ['csc','dotnet','msbuild','python','pyinstaller','node','npm','go','cargo']){
    for(const dir of [...dirs,...locations]){
      const file=path.join(dir,name+(win?(name==='npm'?'.cmd':'.exe'):''))
      try{if(fs.statSync(file).isFile()){tools[name]=file;break}}catch{}
    }
  }
  return tools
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
    delete r.artifacts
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
export function buildNote(run){
  const tools=buildTools()
  return [
    '\n本任务最终交付'+(run.build.exe?'可运行的 Windows EXE':'可安装的程序')+'。仅执行本步已授权的工作，遵守原始技术及权限限制。',
    '主机文件探测结果（仅供核对，需在实际执行环境确认可用性）：'+JSON.stringify(tools),
    '缺少 package.json 或某一种打包器不能证明无法构建。先核实路径、版本、依赖和项目配置，必要时在授权范围内创建配置或改用兼容工具。PowerShell 读取中文显式使用 -Encoding utf8。',
    run.build.exe&&tools.csc?'若要求原生窗口且技术栈允许，可用上述 .NET Framework csc.exe 和 Windows Forms，/target:winexe。先确认引用可用。':'',
    '临时依赖和中间文件使用 FUGUE_BUILD_DIR，独立安装包或单文件程序直接放入 FUGUE_OUTPUT_DIR。不提交临时环境。需要下载或额外权限按工具流程申请，禁止绕过审批。',
    '实际构建并核实产物，按验收要求在隔离数据上验证启动和主要交互。未验证项如实记录。失败时报告命令、原因和下一步，remaining 使用 {"required":true,"action":"具体工作","owner":"self"}。'
  ].filter(Boolean).join('\n')
}
export function hasBuildOutput(r){
  return !!r.build&&Object.entries(candidates(r.cwd)).some(([name,stamp])=>{
    if(r.build.baseline[name]===stamp||r.build.exe&&!/\.exe$/i.test(name))return false
    return validFile(path.join(r.cwd,name),path.extname(name).toLowerCase(),regular(r.cwd,name)?.size)
  })
}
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
