const guardLogStream = require('./log-stream.cjs')
guardLogStream(process.stdout)
guardLogStream(process.stderr)

const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerSaveBlocker,
  Tray,
  utilityProcess,
} = require('electron')
const path = require('node:path')
const fs = require('node:fs')

const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const testing = process.env.FUGUE_DESKTOP_TEST === '1'
const production = app.isPackaged && !testing
const base = path.join(__dirname, '..')
const {appId,dark:isDarkTheme,brand,applyBrand}=require('./brand.cjs')
const healthDir = process.env.FUGUE_HEALTH_DIR
const healthVersion = process.env.FUGUE_HEALTH_VERSION
delete process.env.FUGUE_HEALTH_DIR
delete process.env.FUGUE_HEALTH_VERSION
let pendingPackage, updateBackup, checked=false
let english=false
let window,
  worker,
  tray,
  origin,
  quitting = false,
  upgrading = false,
  live = 0,
  sleepBlockerId = null,
  bootShown = false,
  bootFallback = null

function syncThemeChrome() {
  const dark = isDarkTheme()
  if (window && !window.isDestroyed()) {
    try { window.setBackgroundColor(dark ? '#191a1d' : '#faf8f4') } catch {}
    applyBrand(window)
    for(const child of window.getChildWindows())applyBrand(child)
  }
  if (tray && !tray.isDestroyed?.()) {
    try { tray.setImage(brand().tray) } catch { tray.setImage(brand().png) }
  }
}

function revealWindow() {
  if (bootShown || !window || window.isDestroyed()) return
  bootShown = true
  if (bootFallback) {
    clearTimeout(bootFallback)
    bootFallback = null
  }
  window.show()
  syncThemeChrome()
}

function syncSleepBlocker() {
  try {
    if (live > 0) {
      if (sleepBlockerId === null || !powerSaveBlocker.isStarted(sleepBlockerId)) {
        sleepBlockerId = powerSaveBlocker.start('prevent-app-suspension')
      }
    } else if (sleepBlockerId !== null) {
      if (powerSaveBlocker.isStarted(sleepBlockerId)) powerSaveBlocker.stop(sleepBlockerId)
      sleepBlockerId = null
    }
  } catch {}
}

function initialProject() {
  if (process.env.FUGUE_PROJECT) return path.resolve(process.env.FUGUE_PROJECT)
  const root = path.join(app.getPath('userData'), 'Projects', '序曲')
  fs.mkdirSync(root, { recursive: true })
  if (!fs.existsSync(path.join(root, 'PLAN.md')))
    fs.copyFileSync(
      path.join(__dirname, 'starter.md'),
      path.join(root, 'PLAN.md'),
    )
  return root
}
const projects=new Set(), sessions=new Map()
const previews=require('./preview.cjs')(()=>window)
ipcMain.handle('fugue:preview',(event,id,args)=>{
  checkWindow(event)
  return previews.act(id,args)
})
function isDisposedError(err) {
  const msg = String(err?.message || err || '')
  return /render frame was disposed|object has been destroyed|webframe|destroyed|flush_timeout/i.test(msg)
}

async function flushBeforeClose(win, timeoutMs = 1500) {
  if (!win || win.isDestroyed()) return
  const wc = win.webContents
  if (!wc || wc.isDestroyed() || wc.isCrashed() || wc.isLoadingMainFrame()) return
  let timer
  try {
    await Promise.race([
      wc.executeJavaScript('window.fugueFlush?.()'),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('FLUSH_TIMEOUT')), timeoutMs)
      }),
    ])
  } catch (err) {
    if (isDisposedError(err)) return
    throw err
  } finally {
    clearTimeout(timer)
  }
}

function decodeImageDataUrl(dataUrl) {
  const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(String(dataUrl || ''))
  if (!m) throw Error('不支持的图片数据格式')
  const buf = Buffer.from(m[2], 'base64')
  if (!buf.length || buf.length > 32 * 1024 * 1024) throw Error('图片体积超出限制')
  const mime = m[1].toLowerCase()
  const ext = mime === 'image/jpeg' || mime === 'image/jpg' ? 'jpg' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'png'
  return { buf, ext }
}

ipcMain.handle('fugue:copy-image', (event, dataUrl) => {
  checkWindow(event)
  const { buf } = decodeImageDataUrl(dataUrl)
  const img = nativeImage.createFromBuffer(buf)
  if (img.isEmpty()) throw Error('无法读取图片内容')
  clipboard.writeImage(img)
  return true
})

ipcMain.handle('fugue:save-image', async (event, dataUrl, suggestedName = 'Fugue-image.png') => {
  checkWindow(event)
  const { buf, ext } = decodeImageDataUrl(dataUrl)
  const safeBase = String(suggestedName || 'Fugue-image')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\.(?:png|jpe?g|webp|gif)$/i, '')
    .trim()
    .slice(0, 80) || 'Fugue-image'
  const filters = ext === 'jpg'
    ? [{ name: 'JPEG 图片', extensions: ['jpg', 'jpeg'] }, { name: 'PNG 图片', extensions: ['png'] }]
    : [{ name: 'PNG 图片', extensions: ['png'] }, { name: '所有文件', extensions: ['*'] }]
  const result = await dialog.showSaveDialog(window, {
    title: english ? 'Save image' : '保存图片',
    defaultPath: `${safeBase}.${ext}`,
    filters,
  })
  if (result.canceled || !result.filePath) return false
  await fs.promises.writeFile(result.filePath, buf)
  return true
})

ipcMain.handle('fugue:copy-output',async(event,root,name,sha)=>{
  checkWindow(event)
  if(!projects.has(root)||typeof name!=='string'||!name||/[:\\/]/.test(name)||!/^[a-f0-9]{64}$/.test(sha))throw Error('无效的交付文件')
  const file=path.join(fs.realpathSync(root),'out',name)
  const result=await dialog.showSaveDialog(window,{defaultPath:name})
  if(result.canceled||!result.filePath||result.filePath===file)return
  if(fs.realpathSync(file)!==file||!fs.statSync(file).isFile())throw Error('交付文件已更改')
  const hash=require('node:crypto').createHash('sha256')
  for await(const part of fs.createReadStream(file))hash.update(part)
  if(hash.digest('hex')!==sha)throw Error('交付文件已更改，请重新核实')
  await fs.promises.copyFile(file,result.filePath)
})
ipcMain.handle('fugue:run-output',async(event,root,name,sha)=>{
  checkWindow(event)
  if(!isWin||!projects.has(root)||typeof name!=='string'||!/^([^:\\/]+)\.exe$/i.test(name)||
      !/^[a-f0-9]{64}$/.test(sha))throw Error('无效的可执行文件。')
  const file=path.join(fs.realpathSync(root),'out',name)
  async function verify(){
    if(fs.realpathSync(file)!==file||!fs.lstatSync(file).isFile())throw Error('产物路径已更改。')
    const hash=require('node:crypto').createHash('sha256')
    for await(const part of fs.createReadStream(file))hash.update(part)
    if(hash.digest('hex')!==sha)throw Error('产物已变化，请重新核实后运行。')
  }
  await verify()
  const {response}=await dialog.showMessageBox(window,{type:'question',buttons:['取消','运行程序'],defaultId:0,cancelId:0,
    message:'运行 '+name+'？',detail:'程序将以当前用户权限在电脑上运行。请仅打开可信的构建产物。\n'+file})
  if(response!==1)return false
  await verify()
  const error=await require('electron').shell.openPath(file)
  if(error)throw Error(error)
  return true
})
function releaseShells(){
  for(const shell of sessions.values())try{shell.kill()}catch{}
  sessions.clear()
}
app.on('before-quit',releaseShells)
function checkWindow(e){
  if(e.sender!==window?.webContents || e.senderFrame!==e.sender.mainFrame || e.senderFrame.url!==origin+'/')throw Error('无效窗口')
}
function shellDirectory(root,task){
  if(root==="@computer"&&!task)return app.getPath("home")
  if(!projects.has(root)||!path.isAbsolute(root)||task&&!/^[\da-f-]+$/i.test(task))throw Error('无效项目')
  const dir=task?path.join(root,'.agent-runs','worktrees',task):root
  try{
    const expectedRoot=fs.realpathSync(root)
    const expected=task?path.join(expectedRoot,'.agent-runs','worktrees',task):expectedRoot
    const real=fs.realpathSync(dir)
    if(real===expected&&fs.statSync(real).isDirectory())return real
  }catch{}
  throw Error(task?'任务目录已失效，请新建项目终端':'项目目录不可用，请重新打开项目')
}
ipcMain.handle('fugue:open-project-folder',async(event,root)=>{
  checkWindow(event)
  const error=await require('electron').shell.openPath(shellDirectory(root))
  if(error)throw Error(error)
})
ipcMain.handle('fugue:show-file',(event,root,task,name)=>{
  checkWindow(event)
  const dir=shellDirectory(root,task),file=path.resolve(dir,name)
  if(!file.startsWith(dir+path.sep)||fs.realpathSync(file)!==file||!fs.statSync(file).isFile())throw Error('文件不可用')
  require('electron').shell.showItemInFolder(file)
})
ipcMain.handle('fugue:project-shell',(event,op,id,data)=>{
  checkWindow(event)
  const current=sessions.get(id)
  if(op==='available'){
    if(!data?.task)return false
    try{return !!shellDirectory(data.root,data.task)}catch{return false}
  }
  if(op==='open'){
    if(current||sessions.size>=12||typeof id!=='string'||!/^[\da-f-]{36}$/.test(id))throw Error('请先关闭部分终端')
    const cwd=shellDirectory(data.root,data.task)
    const exe=isWin
      ? path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
      : (process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : (isMac ? '/bin/zsh' : '/bin/bash'))
    const shellArgs=isWin ? ['-NoLogo','-NoProfile'] : (/(?:zsh|bash)$/.test(path.basename(exe)) ? ['-l'] : [])
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(FUGUE_|ELECTRON_|NODE_OPTIONS$)/i.test(key)))
    const shell=require('node-pty').spawn(exe,shellArgs,{cwd,env,cols:80,rows:24})
    sessions.set(id,shell)
    const send=chunk=>{if(sessions.get(id)===shell&&!event.sender.isDestroyed())event.sender.send('fugue:shell-data',id,chunk)}
    shell.onData(send)
    shell.onExit(()=>{send(null);if(sessions.get(id)===shell)sessions.delete(id)})
  }else if(current){
    if(op==='write'&&typeof data==='string')current.write(data)
    if(op==='resize'&&[data.cols,data.rows].every(v=>Number.isInteger(v)&&v>0&&v<=1500))current.resize(data.cols,data.rows)
    if(op==='close'){sessions.delete(id);current.kill()}
  }
})
function show() {
  if (!origin) return
  if (!window || window.isDestroyed()) {
    window = new BrowserWindow({
      title: 'Fugue',
      width: 1190,
      height: 850,
      minWidth: 720,
      minHeight: 540,
      backgroundColor: isDarkTheme()?'#191a1d':'#faf8f4',
      icon: brand().window,
      show: false,
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      ...(isWin ? { titleBarOverlay: false } : {}),
      ...(isMac ? { trafficLightPosition: { x: 16, y: 19 } } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    applyBrand(window)
    const sendWindowState = () => {
      if (!window || window.isDestroyed() || window.webContents.isCrashed()) return
      try { window.webContents.send('fugue:window-state', { maximized: window.isMaximized() }) } catch {}
    }
    window.on('maximize', sendWindowState)
    window.on('unmaximize', sendWindowState)
    window.on('enter-full-screen', sendWindowState)
    window.on('leave-full-screen', sendWindowState)
    window.webContents.on('did-finish-load', () => { syncThemeChrome(); sendWindowState() })
    window.webContents.on('did-start-loading',releaseShells)
    window.webContents.on('render-process-gone',releaseShells)
    window.webContents.on('destroyed',releaseShells)
    window.webContents.on('destroyed',()=>previews.reset())
    window.webContents.on('context-menu', (event, params) => {
      const items = []
      if (params.isEditable) {
        items.push(
          { role: 'undo', label: english ? 'Undo' : '撤销', enabled: params.editFlags.canUndo },
          { role: 'redo', label: english ? 'Redo' : '重做', enabled: params.editFlags.canRedo },
          { type: 'separator' },
          { role: 'cut', label: english ? 'Cut' : '剪切', enabled: params.editFlags.canCut },
          { role: 'copy', label: english ? 'Copy' : '复制', enabled: params.editFlags.canCopy },
          { role: 'paste', label: english ? 'Paste' : '粘贴', enabled: params.editFlags.canPaste },
          { type: 'separator' },
          { role: 'selectAll', label: english ? 'Select All' : '全选', enabled: params.editFlags.canSelectAll },
        )
      } else if (params.mediaType === 'image') {
        // Content images use the unified Fugue context menu (copy/save/zoom).
        return
      } else if (params.selectionText) {
        items.push({ role: 'copy', label: english ? 'Copy' : '复制' })
      }
      if (items.length) Menu.buildFromTemplate(items).popup({ window })
    })
    if (!isMac) window.setMenuBarVisibility(false)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => {
      if (url !== origin + '/') event.preventDefault()
    })
    window.once('ready-to-show', () => {
      if (checked) return revealWindow()
      if (!healthDir) {
        clearTimeout(bootFallback)
        bootFallback = setTimeout(revealWindow, 2400)
      }
    })
    let closing = false, flushing = false
    window.on('close', (event) => {
      if(upgrading && !quitting)return event.preventDefault()
      if (closing || quitting || !window || window.isDestroyed() || window.webContents.isDestroyed() || window.webContents.isCrashed()) return
      event.preventDefault()
      if (flushing) return
      flushing = true
      flushBeforeClose(window)
        .then(() => {
          closing = true
          if (window && !window.isDestroyed()) window.close()
        })
        .catch((err) => {
          flushing = false
          dialog.showErrorBox(english?'Unsaved tasks':'任务数据尚未保存', err.message)
        })
    })
    window.on('closed', () => {
      window = null
      bootShown = false
      if (bootFallback) {
        clearTimeout(bootFallback)
        bootFallback = null
      }
    })
    window.loadURL(origin + '/').catch((err) => {
      dialog.showErrorBox('Fugue', err.message)
      app.quit()
    })
  } else {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
}
async function start() {
  if (isMac) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ]))
  } else {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'editMenu' },
    ]))
  }
  nativeTheme.on('updated', () => syncThemeChrome())
  require('./services.cjs').desktopServices({
    app,
    active:()=>live>0 || quitting || upgrading,
    handle:(name,fn)=>ipcMain.handle('fugue:'+name,(event,...args)=>{
      if(event.sender!==window?.webContents||event.senderFrame.url!==origin+'/')throw Error('无效窗口')
      return fn(...args)
    }),
    install:async pkg=>{
      await window.webContents.executeJavaScript('window.fuguePrepareUpdate()')
      if(live || !worker || quitting || upgrading)throw Error('请稍后重试')
      pendingPackage=pkg
      updateBackup=null
      upgrading=true
      window.setEnabled(false)
      worker.postMessage({type:'prepare-update'})
    }
  })
  ipcMain.handle('fugue:window-control', (event, action) => {
    checkWindow(event)
    if (!window || window.isDestroyed()) return { maximized: false }
    if (action === 'minimize') window.minimize()
    else if (action === 'toggle-maximize') {
      if (window.isMaximized()) window.unmaximize()
      else window.maximize()
    } else if (action === 'close') window.close()
    return { maximized: window.isMaximized() }
  })
  ipcMain.handle('fugue:healthy', event=>{
    if(checked || event.sender!==window?.webContents || event.senderFrame.url!==origin+'/')return
    checked=true
    if(healthDir){
      if(healthVersion!==app.getVersion() ||
         path.dirname(healthDir)!==path.dirname(path.dirname(process.execPath)) ||
         !/^\.fugue-update-[a-z0-9]+$/i.test(path.basename(healthDir)))return app.exit(1)
      // The previous updater may read the marker as soon as it exists.
      const pending=path.join(healthDir,'healthy.tmp')
      fs.writeFileSync(pending,healthVersion,{flag:'wx'})
      fs.renameSync(pending,path.join(healthDir,'healthy'))
    }
    revealWindow()
    if(process.env.FUGUE_ROLLED_BACK==='1'){
      delete process.env.FUGUE_ROLLED_BACK
      dialog.showMessageBox(window,{message:'更新未完成，已恢复上一版本。'})
    }
  })
  ipcMain.handle('fugue:reveal-output',(event,root,name)=>{
    if(event.sender!==window?.webContents||event.senderFrame.url!==origin+'/'||
      !path.isAbsolute(root)||/[:\\/]/.test(name)||path.basename(name)!==name)throw Error('无效的交付路径')
    const file=path.join(fs.realpathSync(root),'out',name)
    if(fs.realpathSync(file)!==file||!fs.statSync(file).isFile())throw Error('找不到交付文件')
    require('electron').shell.showItemInFolder(file)
  })
  ipcMain.handle('fugue:open-link', async (event, href) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame.url !== origin + '/'
    )
      throw Error('无效窗口')
    const url = new URL(href)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw Error('无效链接')
    await require('electron').shell.openExternal(url.href)
  })
  ipcMain.handle('fugue:capture', async event=>{
    if(event.sender!==window?.webContents || event.senderFrame.url!==origin+'/')throw Error('无效窗口')
    if(process.platform!=='win32')throw Error('请用系统截图后粘贴')
    await require('electron').shell.openExternal('ms-screenclip:')
  })
  ipcMain.handle('fugue:materials',async(event,root)=>{
    if(event.sender!==window?.webContents||event.senderFrame.url!==origin+'/')throw Error('无效窗口')
    return require('./picker.cjs')(window,root,english)
  })
  ipcMain.handle('fugue:folder', async (event) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame.url !== origin + '/'
    )
      throw Error('无效窗口')
    const picked = await dialog.showOpenDialog(window, {
      title: english?'Choose folder':'选择文件夹',
      properties: ['openDirectory'],
    })
    return picked.canceled ? null : picked.filePaths[0]
  })
  ipcMain.handle('fugue:cli', async (event, agent) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame.url !== origin + '/' ||
      !/^[a-z][a-z0-9_-]*$/.test(agent)
    )
      throw Error('无效请求')
    const picked = await dialog.showOpenDialog(window, {
      title: english?'Choose CLI executable for '+agent:'选择 ' + agent + ' 的命令行程序',
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [{ name: 'CLI', extensions: ['exe', 'cmd', 'bat'] }]
          : [],
    })
    if (picked.canceled) return false
    const home =
      process.env.FUGUE_HOME ||
      path.join(require('node:os').homedir(), '.fugue')
    const file = path.join(home, 'agents.json')
    const commands = fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, 'utf8'))
      : {}
    const old = commands[agent]
    const previous=typeof old==='string'?old:old?.command
    // Keep linked profiles on the same executable, preserving independent overrides.
    for(const entry of Object.values(commands)){
      if(entry?.protocol!==agent||!entry.profileDir)continue
      if(entry.command===previous||entry.command===agent||!entry.command||(!previous&&typeof entry.command==='string'&&path.isAbsolute(entry.command)&&!fs.existsSync(entry.command)))
        entry.command=picked.filePaths[0]
    }
    commands[agent] = {
      ...(typeof old === 'object' ? old : {}),
      command: picked.filePaths[0],
    }
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(file + '.tmp', JSON.stringify(commands, null, 2))
    fs.renameSync(file + '.tmp', file)
    return true
  })
  worker = utilityProcess.fork(
    path.join(base, 'server.mjs'),
    [initialProject()],
    {
      serviceName: 'Fugue workspace',
      env: { ...process.env, FUGUE_PORT: '0', FUGUE_STARTER: process.env.FUGUE_PROJECT ? '' : '1' },
      stdio: 'pipe',
    },
  )
  let diagnostic = ''
  worker.stderr.on('data', (data) => {
    diagnostic = (diagnostic + data).slice(-5000)
  })
  worker.stdout.on('data', () => {})
  worker.on('message', (msg) => {
    if(msg.type?.startsWith('preview-'))previews.message(msg,worker).catch(e=>console.warn(e.message))
    if(msg.type==='project-open')projects.add(msg.root)
    if(msg.type==='update-prepared')updateBackup=msg.backup
    if(msg.type==='update-blocked'){
      window?.setEnabled(true)
      upgrading=false
      dialog.showErrorBox('暂时无法更新',msg.reason)
    }
    if(msg.type==='ready'||msg.type==='appearance'){
      english=msg.language==='en'
      if (msg.theme) nativeTheme.themeSource=msg.theme
      if (msg.type === 'ready') {
        origin = 'http://127.0.0.1:' + msg.port
        tray = new Tray(brand().tray)
        tray.on('click', show)
      }
      syncThemeChrome()
      tray?.setToolTip(english?'Fugue workspace':'Fugue 工作台')
      tray?.setContextMenu(
        Menu.buildFromTemplate([
          { label: english?'Open workspace':'打开工作台', click: show },
          { type: 'separator' },
          { label: english?'Quit Fugue':'退出 Fugue', click: () => app.quit() },
        ]),
      )
      if(msg.type==='ready')show()
    }
    if (msg.type === 'active') {
      live = msg.count
      syncSleepBlocker()
    }
    if (msg.type === 'notify') {
      const mode = msg.mode || 'background'
      if (mode === 'off') return
      const winAlive = !!(window && !window.isDestroyed())
      const focused = winAlive && window.isFocused()
      if (mode !== 'always' && focused) return
      const wantSound = !testing && msg.sound !== false
      const playInRenderer = wantSound && winAlive && !window.webContents.isCrashed()
      if (playInRenderer) {
        try { window.webContents.send('fugue:notify-sound') } catch {}
      }
      if (production && Notification.isSupported()) {
        try {
          const note = new Notification({
            title: String(msg.title || 'Fugue'),
            body: String(msg.body || ''),
            icon: brand().png,
            silent: !wantSound || playInRenderer,
          })
          note.on('click', () => {
            show()
            if (msg.root || msg.runId) {
              const dispatchFocus = () => {
                try {
                  window?.webContents?.send('fugue:focus-run', {
                    root: msg.root || '',
                    runId: msg.runId || '',
                  })
                } catch {}
              }
              if (window?.webContents?.isLoading()) {
                window.webContents.once('did-finish-load', dispatchFocus)
              } else {
                dispatchFocus()
              }
            }
          })
          note.show()
        } catch {}
      }
    }
  })
  worker.on('exit', (code) => {
    previews.reset()
    worker = null
    live = 0
    syncSleepBlocker()
    if (upgrading && code===0 && updateBackup) {
      quitting=true
      require('./releases.cjs').launch(pendingPackage,updateBackup)
        .then(()=>app.exit(0)).catch(err=>{
          dialog.showErrorBox('无法启动更新，保留当前版本',err.message)
          app.relaunch()
          app.exit(1)
        })
      return
    }
    if (!quitting)
      dialog.showErrorBox(english?'Workspace service stopped':'工作台服务已停止', diagnostic || '退出码 ' + code)
    quitting = true
    app.quit()
  })
}
if (isWin) app.setAppUserModelId(appId)
if ((isWin && require('electron-squirrel-startup')) || !app.requestSingleInstanceLock())
  app.quit()
else {
  app.on('second-instance', show)
  app.on('activate', show)
  app.on('window-all-closed', () => {
    if (!live && !isMac) app.quit()
  })
  app.on('before-quit', (event) => {
    if (!worker) return
    event.preventDefault()
    if (quitting || upgrading) return
    quitting = true
    live = 0
    syncSleepBlocker()
    const saved = flushBeforeClose(window)
    saved
      .then(() => worker?.postMessage({ type: 'shutdown' }))
      .catch((err) => {
        quitting = false
        dialog.showErrorBox(english?'Unsaved tasks':'任务数据尚未保存', err.message)
      })
  })
  app
    .whenReady()
    .then(start)
    .catch((err) => {
      dialog.showErrorBox('无法启动 Fugue', err.message)
      app.quit()
    })
}
