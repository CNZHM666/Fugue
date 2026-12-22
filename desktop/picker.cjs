const {app,BrowserWindow,ipcMain,nativeTheme}=require('electron')
const path=require('node:path')
const fs=require('node:fs/promises')

const ignored=/^(?:\.git|node_modules|\.agent-runs|dist|out|\.env.*|\.ssh|\.aws)$/i
const supported=/\.(?:md|txt|css|html?|[cm]?[jt]sx?|py|rs|rb|php|go|java|c|cpp|h|json|toml|ya?ml|csv|vue|svelte|sql|xml|png|jpe?g)$/i
async function collect(paths,english){
  const files=[],seen=new Set()
  let bytes=0,visited=0
  async function visit(file,name){
    if(ignored.test(path.basename(file))||seen.has(file))return
    if(++visited>10000)throw Error(english?'Choose a smaller folder':'目录过大，请选择更小的文件夹')
    seen.add(file)
    const info=await fs.lstat(file)
    if(info.isSymbolicLink())return
    if(info.isDirectory()){
      for(const child of await fs.readdir(file))
        await visit(path.join(file,child),name+'/'+child)
    }else if(info.isFile()&&supported.test(name)){
      if(files.length>=24||info.size+bytes>5000000)throw Error(english?'Select up to 24 files and 5 MB':'每次最多 24 个文件，合计 5 MB')
      const data=await fs.readFile(file)
      bytes+=data.length
      if(bytes>5000000)throw Error('5 MB')
      files.push({name,data})
    }
  }
  for(const f of paths)await visit(f,path.basename(f))
  if(!files.length)throw Error(english?'No supported text files or images':'未找到可用的文本或图片')
  return files
}
module.exports=function pick(parent,root,english){
  const dark=nativeTheme.shouldUseDarkColors
  const win=new BrowserWindow({parent,modal:true,width:780,height:550,minWidth:530,minHeight:380,
    show:false,autoHideMenuBar:true,backgroundColor:dark?'#191a1d':'#faf8f4',
    icon:path.join(__dirname,(dark?'fugue-dark':'fugue-light')+(process.platform==='win32'?'.ico':'.png')),
    webPreferences:{preload:path.join(__dirname,'picker-preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false}})
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',e=>e.preventDefault())
  const channel='picker:'+win.webContents.id
  const shortcuts=['home','desktop','documents','downloads','pictures'].map(id=>app.getPath(id))
  const local=p=>typeof p==='string'&&path.isAbsolute(p)&&!/^[/\\]{2}/.test(p)
  const start=local(root)?root:shortcuts[0]
  let selected=[],visible=new Set()
  ipcMain.handle(channel,async(event,op,arg)=>{
    if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw Error('Invalid window')
    try{
      if(op==='submit'){
        if(!Array.isArray(arg)||!arg.length||!arg.every(f=>visible.has(f)))throw Error('Invalid selection')
        selected=await collect(arg,english)
        win.close()
        return
      }
      if(op!=='list'||(arg&&!local(arg)))throw Error('Invalid folder')
      const dir=path.resolve(arg||start)
      const entries=(await fs.readdir(dir,{withFileTypes:true})).filter(e=>!ignored.test(e.name)&&
        (e.isDirectory()||e.isFile()&&supported.test(e.name))).map(e=>({name:e.name,folder:e.isDirectory(),path:path.join(dir,e.name)}))
      entries.sort((a,b)=>Number(b.folder)-Number(a.folder)||a.name.localeCompare(b.name,undefined,{numeric:true}))
      visible=new Set(entries.map(e=>e.path))
      return {dir,up:path.dirname(dir),entries,shortcuts:[start,...shortcuts]}
    }catch(e){return {error:e.message}}
  })
  return new Promise((resolve,reject)=>{
    win.once('closed',()=>{ipcMain.removeHandler(channel);resolve(selected)})
    win.once('ready-to-show',()=>win.show())
    win.loadFile(path.join(__dirname,'picker.html'),{query:{channel,lang:english?'en':'zh-CN'}})
      .catch(e=>{reject(e);if(!win.isDestroyed())win.close()})
  })
}
