const fs = require('node:fs')
const path = require('node:path')
const {execFile} = require('node:child_process')
const {promisify} = require('node:util')

const packages = new Map([
  ['git','Git.Git'],['node','OpenJS.NodeJS.LTS'],['python','Python.Python.3.13'],
  ['codex','OpenAI.Codex'],
  ['claude','Anthropic.ClaudeCode'],
  ['antigravity','Google.AntigravityCLI'],
])
const installs = new Map()
const cliRoot=()=>path.join(require('node:os').homedir(),'.fugue','cli')
async function installAgent(id){
  const base=cliRoot()
  fs.mkdirSync(base,{recursive:true})
  const run=promisify(execFile)
  const opts={cwd:base,windowsHide:true,timeout:300000}
  if(id==='codebuddy'){
    const npm=(process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute)
      .map(dir=>path.join(dir,'node_modules','npm','bin','npm-cli.js'))
      .find(file=>fs.existsSync(file)&&fs.existsSync(path.resolve(path.dirname(file),'../../../node.exe')))
    if(!npm)throw Error('安装 WorkBuddy Code 需要 Node.js 和 npm，请先安装 Node.js。')
    const node=path.resolve(path.dirname(npm),'../../../node.exe')
    await run(node,[npm,'install','--global','--prefix',path.join(base,'bin'),'--registry=https://registry.npmjs.org',
      '--no-audit','--no-fund','@tencent-ai/codebuddy-code'],opts)
    return true
  }
  const arch=process.arch==='arm64'?'arm64':'x64'
  const target=path.join(base,'cursor')
  if(fs.existsSync(path.join(target,'cursor-agent.cmd')))return true
  const stage=fs.mkdtempSync(path.join(base,'cursor-tmp-'))
  try{
    const signal=AbortSignal.timeout(600000)
    const registry=await fetch('https://raw.githubusercontent.com/agentclientprotocol/registry/main/cursor/agent.json',{signal})
    if(!registry.ok)throw Error('无法获取 Cursor 版本')
    const key=arch==='arm64'?'windows-aarch64':'windows-x86_64'
    const url=(await registry.json()).distribution.binary[key].archive
    if(!/^https:\/\/downloads\.cursor\.com\/lab\/[\d.]+-[a-f0-9]+\/windows\/(x64|arm64)\/agent-cli-package\.zip$/.test(url)||
      !url.includes('/windows/'+arch+'/'))throw Error('Cursor 安装地址无效')
    const res=await fetch(url,{signal,redirect:'error'})
    if(!res.ok)throw Error('Cursor 下载失败')
    const zip=path.join(stage,'cli.zip')
    await require('node:stream/promises').pipeline(res.body,fs.createWriteStream(zip),{signal})
    await run(path.join(process.env.SystemRoot,'System32','tar.exe'),['-xf',zip,'-C',stage],opts)
    const dir=path.join(stage,'dist-package')
    if(!fs.statSync(path.join(dir,'cursor-agent.cmd')).isFile())throw Error('Cursor 安装包不完整')
    fs.renameSync(dir,target)
    return true
  }finally{fs.rmSync(stage,{recursive:true,force:true,maxRetries:3})}
}
async function installCLI(id) {
  if(process.platform==='win32'&&['codebuddy','cursoragent'].includes(id)){
    if(!installs.has(id))installs.set(id,installAgent(id).catch(e=>{
      if(e.message.startsWith('安装 WorkBuddy'))throw e
      throw Error('安装未完成，请检查网络或使用“选择位置”指定已安装的 CLI。')
    }).finally(()=>installs.delete(id)))
    return installs.get(id)
  }
  const name = packages.get(id)
  if (!name || process.platform !== 'win32') throw Error('暂不支持此安装方式')
  if (installs.has(name)) return installs.get(name)
  const winget = path.join(process.env.LOCALAPPDATA,'Microsoft','WindowsApps','winget.exe')
  if (!fs.existsSync(winget)) throw Error('请先安装 Windows 应用安装程序（WinGet）')
  const job = promisify(execFile)(winget,['install','--id',name,'--exact','--source','winget',
    '--silent','--disable-interactivity','--accept-source-agreements'],{
    windowsHide:true,timeout:300000,cwd:process.env.LOCALAPPDATA
  }).then(()=>true).catch(()=>{throw Error('安装未完成，请检查网络或通过 WinGet 手动安装 '+name)})
    .finally(()=>installs.delete(name))
  installs.set(name,job)
  return job
}


function desktopServices({app,handle,install,active,executable=process.execPath,prepare=require('./releases.cjs').prepare,platform=process.platform}) {
  let ready, pending
  handle('install-cli',installCLI)
  handle('version',()=>app.getVersion())
  handle('update',async action=>{
    if (active() || installs.size) throw Error('请在任务和安装完成后更新')
    if (platform !== 'win32')
      throw Error('当前平台暂不支持应用内自动更新，请前往 GitHub Releases 下载最新版')
    if (!fs.existsSync(path.resolve(path.dirname(executable),'..','Update.exe')))
      throw Error('请先使用 Fugue-Setup.exe 安装，再从开始菜单启动')
    if(action==='install'){
      if(!ready) throw Error('请先检查更新')
      await install(ready)
      return 'installing'
    }
    if(ready) return 'ready'
    if(!pending) pending=prepare(executable,app.getVersion()).then(pkg=>{
      ready=pkg
      return pkg?'ready':'latest'
    }).finally(()=>{pending=null})
    return pending
  })
}
module.exports={desktopServices,installCLI}
