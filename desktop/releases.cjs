const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const {spawn,execFile} = require('node:child_process')
const {promisify} = require('node:util')
const {pipeline} = require('node:stream/promises')
const {Transform} = require('node:stream')
const repo = 'CNZHM666/Fugue'
const endpoint = 'https://api.github.com/repos/'+repo+'/releases/latest'
const headers = {'User-Agent':'Fugue-updater', Accept:'application/vnd.github+json'}

function releaseInfo(release, current) {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1]
  if (!version || release.draft || release.prerelease) throw Error('发布版本格式无效')
  const old = current.split('.').map(Number)
  const difference = version.split('.').map((v,i)=>Number(v)-old[i]).find(d=>d!==0)
  if (!(difference>0)) return null
  const name='Fugue-'+version+'-full.nupkg'
  const asset=release.assets.find(a=>a.name===name)
  const url='https://github.com/'+repo+'/releases/download/v'+version+'/'+name
  if (!asset || asset.browser_download_url!==url || !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) || asset.size<=0 || asset.size>1024**3)
    throw Error('发布包或 SHA-256 校验信息不完整')
  return {version,url,size:asset.size,sha:asset.digest.slice(7)}
}
async function download(info,file,get=fetch) {
  const response=await get(info.url,{signal:AbortSignal.timeout(600000)})
  if(!response.ok || !response.url.startsWith('https://')) throw Error('无法下载更新包')
  const hash=crypto.createHash('sha256')
  let bytes=0
  await pipeline(response.body,new Transform({
    transform(chunk,encoding,done){
      bytes+=chunk.length
      if(bytes>info.size)return done(Error('更新包长度异常'))
      hash.update(chunk)
      done(null,chunk)
    }
  }),fs.createWriteStream(file,{flags:'wx'}))
  if(bytes!==info.size || hash.digest('hex')!==info.sha)throw Error('更新包校验失败')
}
async function prepare(executable,current) {
  const response=await fetch(endpoint,{headers,signal:AbortSignal.timeout(20000)})
  if(response.status===404)throw Error('未找到公开的正式发布版本')
  if(!response.ok)throw Error('GitHub 暂时不可用，请稍后重试')
  const info=releaseInfo(await response.json(),current)
  if(!info)return null
  const dir=path.dirname(executable)
  const parent=path.dirname(dir)
  if(!/^app-\d+\.\d+\.\d+$/.test(path.basename(dir)) || fs.realpathSync(dir)!==dir)
    throw Error('请从开始菜单打开已安装的 Fugue')
  const txn=fs.mkdtempSync(path.join(parent,'.fugue-update-'))
  try {
    const helper=path.join(txn,'FugueUpdate.exe')
    fs.copyFileSync(path.join(__dirname,'FugueUpdate.exe'),helper)
    await download(info,path.join(txn,'package.nupkg'))
    await promisify(execFile)(helper,['prepare',info.sha],{windowsHide:true,timeout:180000,cwd:txn})
    const pkg=JSON.parse(fs.readFileSync(path.join(txn,'next','resources','app','package.json'),'utf8'))
    if(!['fugue-outliner','fugue'].includes(pkg.name)||pkg.version!==info.version)throw Error('更新包版本不一致')
    fs.unlinkSync(path.join(txn,'package.nupkg'))
    return {txn,version:info.version}
  } catch(e) {
    if(fs.realpathSync(txn)===txn && path.dirname(txn)===parent) fs.rmSync(txn,{recursive:true,force:true,maxRetries:2})
    throw e
  }
}
function launch({txn,version},backup) {
  const child=spawn(path.join(txn,'FugueUpdate.exe'),['apply',String(process.pid),path.dirname(process.execPath),version,backup],{
    cwd:txn,windowsHide:true,detached:true,stdio:'ignore'
  })
  return new Promise((resolve,reject)=>{
    child.once('error',reject)
    child.once('spawn',()=>{child.unref();resolve()})
  })
}
module.exports={releaseInfo,download,prepare,launch}
