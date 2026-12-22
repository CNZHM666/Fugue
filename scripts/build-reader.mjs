import {build} from 'esbuild'
import fs from 'node:fs'
const pack=(entry,out)=>build({entryPoints:[entry],outfile:'web/'+out+'.js',bundle:true,minify:true,format:'esm',target:'chrome130'})
await pack('scripts/reader.js','reader-kit')
await pack('node_modules/@xterm/addon-fit/lib/addon-fit.mjs','terminal-fit')
const source='node_modules/material-icon-theme/'
const names={py:'python',pyw:'python',spec:'python',js:'javascript',jsx:'react',ts:'typescript',tsx:'react_ts',json:'json',md:'markdown',html:'html',css:'css',toml:'toml',yaml:'yaml',yml:'yaml',txt:'document',exe:'exe',gitignore:'git',pdf:'pdf',png:'image',jpg:'image',svg:'svg',sh:'console',ps1:'powershell',java:'java',c:'c',cpp:'cpp',rs:'rust',go:'go',zip:'zip',file:'file',folder:'folder'}
const icons={}
for(const name of new Set(Object.values(names))){
 const file=source+'icons/'+name+'.svg'
 if(fs.existsSync(file)) icons[name]='data:image/svg+xml;base64,'+fs.readFileSync(file,'base64')
}
fs.copyFileSync(source+'LICENSE','web/vendor/material-icons-LICENSE.txt')
fs.writeFileSync('web/file-icons.js','const icons='+JSON.stringify(icons)+',names='+JSON.stringify(names)+'\n'+String(function fileIcon(path,folder=false){
 const icon=document.createElement('img')
 icon.alt=''
 icon.className='readerIcon'
 icon.src=icons[folder?'folder':names[path.split('.').pop().toLowerCase()]]||icons.file
 return icon
})+'\nexport {fileIcon}\n')
