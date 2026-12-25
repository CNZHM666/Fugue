const {app,nativeImage,nativeTheme,shell}=require('electron')
const fs=require('node:fs')
const path=require('node:path')

const win=process.platform==='win32'
const installedId='com.squirrel.Fugue.Fugue'
const testing=process.env.FUGUE_DESKTOP_TEST==='1'
const portable=app.isPackaged && !fs.existsSync(path.join(path.dirname(process.execPath),'..','Update.exe'))
const appId=testing?'Fugue.Desktop.Test':portable?'Fugue.Desktop.Portable':
  app.isPackaged?installedId:'Fugue.Desktop.Dev'

// Only repair links targeting this build or this checkout's development runtime.
// Squirrel owns its own launcher and update arguments.
function syncShortcuts(icon) {
  if(!win||testing||!app.isPackaged)return
  const roaming=app.getPath('appData')
  const menu=path.join(roaming,'Microsoft','Windows','Start Menu','Programs')
  const pinned=path.join(roaming,'Microsoft','Internet Explorer','Quick Launch','User Pinned','TaskBar')
  const checkout=path.resolve(path.dirname(process.execPath),'..','..')
  const runtime=path.join(checkout,'node_modules','electron','dist','electron.exe')
  const same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase()
  for(const file of [path.join(menu,'Electron.lnk'),path.join(menu,'Fugue.lnk'),path.join(pinned,'Fugue.lnk')]){
    if(!fs.existsSync(file))continue
    try{
      const link=shell.readShortcutLink(file)
      if(portable && same(link.target,runtime) && link.appUserModelId===installedId && fs.existsSync(path.join(checkout,'desktop','brand.cjs'))){
        shell.writeShortcutLink(file,'update',{appUserModelId:'Fugue.Desktop.Dev'})
      }else if(same(link.target,process.execPath) && [installedId,appId].includes(link.appUserModelId)
        && (link.appUserModelId!==appId || link.icon!==icon || link.iconIndex!==0)){
        shell.writeShortcutLink(file,'update',{appUserModelId:appId,icon,iconIndex:0})
      }
    }catch{/* An unavailable shortcut must never prevent launch. */}
  }
}
const dark=()=>nativeTheme.themeSource==='system'?nativeTheme.shouldUseDarkColors:nativeTheme.themeSource==='dark'
const images=new Map()

function brand(){
  const name=dark()?'fugue-dark':'fugue-light'
  if(images.has(name))return images.get(name)
  const file=ext=>path.join(__dirname,name+'.'+ext)
  const png=nativeImage.createFromBuffer(fs.readFileSync(file('png')))
  if(png.isEmpty())throw Error('Invalid Fugue icon: '+name)
  const ico=win&&fs.existsSync(file('ico'))?file('ico'):null
  const asset={png,ico,window:ico||png,tray:process.platform==='darwin'?png.resize({width:18,height:18}):ico||png}
  images.set(name,asset)
  return asset
}

let lastShortcutIcon
function applyBrand(window){
  if(!window||window.isDestroyed())return
  const {window:image,png,ico}=brand()
  if(process.platform!=='darwin'){
    try{window.setIcon(image)}catch{window.setIcon(png)}
  }
  if(win&&ico){
    // Explorer uses the taskbar property store independently of WM_SETICON.
    const details={appId,appIconPath:ico,appIconIndex:0}
    // Installed shortcuts must keep their updater-provided launch command.
    if(!app.isPackaged||portable){
      details.relaunchCommand='"'+process.execPath+'"'+(app.isPackaged?'':' "'+app.getAppPath()+'"')
      details.relaunchDisplayName='Fugue'
    }
    window.setAppDetails(details)
    if(lastShortcutIcon!==ico){
      syncShortcuts(ico)
      lastShortcutIcon=ico
    }
  }
}
module.exports={appId,dark,brand,applyBrand}
