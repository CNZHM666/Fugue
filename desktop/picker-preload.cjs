const {contextBridge,ipcRenderer}=require('electron')
const channel=new URLSearchParams(location.search).get('channel')
contextBridge.exposeInMainWorld('picker',{
  list:dir=>ipcRenderer.invoke(channel,'list',dir),
  submit:files=>ipcRenderer.invoke(channel,'submit',files)
})
