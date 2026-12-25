// Exercise the production Windows shortcut migration against an in-memory
// Start menu. The desktop integration suite separately checks real HWND icons.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const win = path.win32
const file = path.join(process.env.FUGUE_CHECK_EXE?
  path.join(path.dirname(process.env.FUGUE_CHECK_EXE),'resources','app'):process.cwd(),'desktop','brand.cjs')
const installedId='com.squirrel.Fugue.Fugue'
const execPath='C:\\work\\Fugue\\out\\Fugue\\Fugue.exe'
const runtime='C:\\work\\Fugue\\node_modules\\electron\\dist\\electron.exe'
const directory=win.join(win.dirname(execPath),'resources','app','desktop')
function launch({installed=false,other=false,testing=false}={}){
  const details=[],writes=[]
  const electron={
    app:{isPackaged:true,getPath:()=> 'C:\\Roaming'},
    nativeTheme:{themeSource:'light'},
    nativeImage:{createFromBuffer:()=>({isEmpty:()=>false})},
    shell:{
      readShortcutLink(link){
        const target=other||link.includes('Pinned')?'C:\\another\\Fugue.exe':link.endsWith('Electron.lnk')?runtime:execPath
        return {target,appUserModelId:installedId}
      },
      writeShortcutLink(link,mode,data){
        writes.push({link,mode,...data})
        return true
      }
    }
  }
  const disk={existsSync:p=>!p.endsWith('Update.exe')||installed,readFileSync:()=>Buffer.alloc(1)}
  const module={exports:{}}
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{
    module,__dirname:directory,require:id=>({'node:fs':disk,'node:path':win,electron})[id],
    process:{execPath,platform:'win32',env:{FUGUE_DESKTOP_TEST:testing?'1':'0'}}
  })
  const brand=module.exports
  const window={isDestroyed:()=>false,setIcon(){},setAppDetails:info=>details.push(info)}
  brand.applyBrand(window)
  electron.nativeTheme.themeSource='dark'
  brand.applyBrand(window)
  brand.applyBrand(window)
  return {details,writes}
}
const {details,writes}=launch()
assert.equal(details[0].appId,'Fugue.Desktop.Portable')
assert.equal(details[1].relaunchCommand,'"'+execPath+'"')
assert.ok(details[1].appIconPath.endsWith('fugue-dark.ico'))
assert.ok(writes.every(w=>w.mode==='update'&&!w.link.includes('Pinned')&&!w.args&&!w.target))
assert.ok(writes.some(w=>w.appUserModelId==='Fugue.Desktop.Dev'))
assert.equal(writes.filter(w=>w.icon?.endsWith('fugue-dark.ico')).length,1)
assert.deepEqual(launch({other:true}).writes,[])
assert.deepEqual(launch({testing:true}).writes,[])
const setup=launch({installed:true})
assert.equal(setup.details[1].appId,installedId)
assert.equal(setup.details[1].relaunchCommand,undefined)
console.log('Isolated shortcut and theme migration checks passed')
