const { contextBridge, ipcRenderer, webUtils } = require('electron')
contextBridge.exposeInMainWorld('fugueDesktop', {
  healthy: () => ipcRenderer.invoke('fugue:healthy'),
  version: () => ipcRenderer.invoke('fugue:version'),
  update: action => ipcRenderer.invoke('fugue:update',action),
  installCLI: id => ipcRenderer.invoke('fugue:install-cli',id),
  capture: () => ipcRenderer.invoke('fugue:capture'),
  showFile:(root,task,path)=>ipcRenderer.invoke('fugue:show-file',root,task,path),
  projectShell:(op,id,data)=>ipcRenderer.invoke('fugue:project-shell',op,id,data),
  onShellData:fn=>{ipcRenderer.on('fugue:shell-data',(_,id,data)=>fn(id,data))},
  revealOutput: (root,name)=>ipcRenderer.invoke('fugue:reveal-output',root,name),
  openLink: (href) => ipcRenderer.invoke('fugue:open-link', href),
  chooseCLI: (agent) => ipcRenderer.invoke('fugue:cli', agent),
  filePath: file => webUtils.getPathForFile(file),
  chooseMaterials: root=>ipcRenderer.invoke('fugue:materials',root),
  chooseFolder: () => ipcRenderer.invoke('fugue:folder'),
  onNotifySound: (cb) => ipcRenderer.on('fugue:notify-sound', () => cb?.()),
  onFocusRun: (cb) => ipcRenderer.on('fugue:focus-run', (_e, payload) => cb?.(payload)),
})
