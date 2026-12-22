import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {safeFile} from './validation.mjs'
import { folderFiles } from './folder.mjs'

const WEB_EXT = /\.(?:html?|css|scss|less|jsx|tsx|vue|svelte)$/i
const IGNORED_PREVIEW_PATH =
  /(?:^|\/)(?:build|dist|out|target|coverage|__pycache__|node_modules|\.venv|venv|\.git|\.agent-runs|\.tmp|tmp)\//i
const IGNORED_HTML_NAME = /(?:^|\/)(?:xref-[^/]+|coverage[^/]*|report[^/]*)\.html?$/i
const COMMON_PORTS = [5173, 3000, 4173, 8080, 8000, 4200, 3001, 5174]

function probePort(port, timeout = 180) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    let done = false
    const finish = (ok) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeout, () => finish(false))
    socket.on('connect', () => finish(true))
    socket.on('error', () => finish(false))
  })
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

export function findBrowserExecutable() {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge']
  return candidates.find((p) => p && fs.existsSync(p)) || ''
}

export async function detectPreviewInfo(root, changedFiles = []) {
  let allFiles = []
  try {
    allFiles = folderFiles(root)
  } catch {}
  const isRealHtml = (f) =>
    /\.html?$/i.test(f) && !IGNORED_PREVIEW_PATH.test(f) && !IGNORED_HTML_NAME.test(f)
  const changed = Array.isArray(changedFiles) ? changedFiles : []
  const htmlEntries = [
    ...new Set([
      ...changed.filter(isRealHtml),
      ...allFiles.filter((f) => /^(?:index|web\/index|public\/index)\.html?$/i.test(f)),
      ...allFiles.filter(isRealHtml).slice(0, 6),
    ]),
  ].slice(0, 8)
  let scripts = []
  try {
    const pkgPath = path.join(root, 'package.json')
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      for (const k of ['dev', 'start', 'preview']) {
        if (pkg.scripts?.[k]) scripts.push({ name: k, command: pkg.scripts[k] })
      }
    }
  } catch {}
  const portResults = await Promise.all(
    COMMON_PORTS.map(async (port) => ((await probePort(port)) ? port : null)),
  )
  const activePorts = portResults.filter(Boolean)
  const isWeb =
    changed.some((f) => WEB_EXT.test(f)) ||
    htmlEntries.length > 0 ||
    activePorts.length > 0 ||
    scripts.some((s) => /vite|next|nuxt|webpack|parcel|astro|dev|serve|http/i.test(s.command))
  return {
    isWeb,
    htmlEntries,
    activePorts,
    scripts,
    browserAvailable: !!findBrowserExecutable(),
  }
}

export function isLocalPreviewUrl(raw) {
  try {
    const u = new URL(raw)
    return (
      ['http:', 'https:'].includes(u.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
    )
  } catch {
    return false
  }
}

async function waitForTarget(port, deadline) {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      if (res.ok) {
        const list = await res.json()
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page) return page.webSocketDebuggerUrl
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 120))
  }
  throw Error('浏览器验收启动超时，请重试。')
}

// Fulfill static resources in memory. Do not launch project scripts or open a
// server on a guessed port. No application token or browser profile is shared.
export function staticResponse(root,url){
  const reject={responseCode:404,body:''}
  try{
    const u=new URL(url)
    if(u.origin!=='http://127.0.0.1:49157')return reject
    const name=decodeURIComponent(u.pathname.slice(1))
    if(name==='favicon.ico')return {responseCode:204}
    const mime={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.css':'text/css',
      '.png':'image/png','.svg':'image/svg+xml','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
      '.woff':'font/woff','.woff2':'font/woff2','.gif':'image/gif'}[path.extname(name).toLowerCase()]
    if(!mime)return reject
    const data=safeFile(root,name,5*1024*1024)
    if(!data)return reject
    return {responseCode:200,responseHeaders:[{name:'Content-Type',value:mime},
      {name:'Content-Security-Policy',value:"default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; sandbox"}],
      body:data.toString('base64')}
  }catch{return reject}
}

export async function checkLayout(root,cwd,files,signal){
  const entry=files.find(f=>/\.html?$/i.test(f))||'index.html'
  const data=safeFile(cwd,entry)
  if(!data||/<script\b|<meta[^>]*http-equiv\s*=\s*["']?refresh/i.test(data.toString('utf8')))
    return {manual:'需在运行中的页面验收，请使用预览面板。'}
  const results=[]
  for(const width of [1280,390]){
    if(signal?.aborted)throw Error('已取消验收')
    const url='http://127.0.0.1:49157/'+entry.split('/').map(encodeURIComponent).join('/')
    const v=await runBrowserVerify({root,url,width,height:width===390?844:800,offlineRoot:cwd,signal})
    results.push({width,ok:v.ok,screenshotFile:v.screenshotFile,failed:v.checks.filter(c=>!c.ok).map(c=>c.label)})
  }
  return {results,ok:results.every(v=>v.ok)}
}

export async function runBrowserVerify({ root, url, width = 1280, height = 800, token = '', offlineRoot,signal }) {
  if (!isLocalPreviewUrl(url))
    throw Error('仅支持验收本地预览地址（http://127.0.0.1 或 http://localhost）。')
  const exe = findBrowserExecutable()
  if (!exe) throw Error('未检测到本机 Edge 或 Chrome 浏览器，无法运行自动视觉验收。')
  const port = await freePort()
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-cdp-'))
  const child = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--mute-audio',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      `--window-size=${width},${height}`,
      'about:blank',
    ],
    { windowsHide: true, stdio: 'ignore' },
  )
  const abort=()=>{try{child.kill()}catch{}}
  signal?.addEventListener('abort',abort,{once:true})
  const started = Date.now()
  let ws
  try {
    const wsUrl = await waitForTarget(port, Date.now() + 12000)
    ws = new WebSocket(wsUrl)
    await new Promise((ok, fail) => {
      ws.addEventListener('open', ok, { once: true })
      ws.addEventListener('error', () => fail(Error('无法连接本地浏览器调试通道。')), { once: true })
    })
    let seq = 0
    const pending = new Map()
    const consoleErrors = []
    const pageErrors = []
    const failedRequests = []
    let loadFired = false
    let onLoadResolve
    const loadPromise = new Promise((r) => {
      onLoadResolve = r
    })
    ws.addEventListener('message', (ev) => {
      let msg
      try {
        msg = JSON.parse(String(ev.data))
      } catch {
        return
      }
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) reject(Error(msg.error.message || 'CDP error'))
        else resolve(msg.result)
        return
      }
      if(offlineRoot&&msg.method==='Fetch.requestPaused'){
        const {requestId,request}=msg.params
        const response=staticResponse(offlineRoot,request.url)
        send('Fetch.fulfillRequest',{requestId,...response}).catch(()=>{})
        return
      }
      if (msg.method === 'Page.loadEventFired') {
        loadFired = true
        onLoadResolve?.()
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || [])
          .map((a) => a.value ?? a.description ?? a.type)
          .join(' ')
          .trim()
        if (text && consoleErrors.length < 20) consoleErrors.push(text.slice(0, 300))
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const ex = msg.params?.exceptionDetails
        const text = ex?.exception?.description || ex?.text || 'Uncaught exception'
        if (pageErrors.length < 20) pageErrors.push(String(text).slice(0, 300))
      } else if (msg.method === 'Network.responseReceived') {
        const resp = msg.params?.response
        if (resp?.status >= 400 && failedRequests.length < 20) {
          failedRequests.push(`${resp.status} ${resp.url}`)
        }
      }
    })
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq
        pending.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params }))
      })

    ws.addEventListener('close',()=>{
      for(const {reject} of pending.values())reject(Error('浏览器连接已关闭'))
      pending.clear()
    })
    if(offlineRoot)await send('Fetch.enable',{patterns:[{urlPattern:'*'}]})
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    if (token&&!offlineRoot) {
      await send('Network.setExtraHTTPHeaders', {
        headers: { 'x-fugue-token': token },
      })
    }
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 480 && !offlineRoot,
    })
    const navStart = Date.now()
    const nav = await send('Page.navigate', { url })
    if (nav?.errorText) throw Error('页面无法打开：' + nav.errorText)
    await Promise.race([
      loadPromise,
      new Promise((r) => setTimeout(r, 10000)),
    ])
    await new Promise((r) => setTimeout(r, 650))
    const loadMs = Date.now() - navStart
    const evalRes = await send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const body = document.body;
        const text = body ? (body.innerText || '').trim() : '';
        const imgs = Array.from(document.querySelectorAll('img'));
        const brokenImages = imgs.filter(i => i.complete && i.naturalWidth === 0).map(i => i.getAttribute('src') || '(img)').slice(0, 10);
        const overflowPx = Math.max(0, Math.round((document.documentElement.scrollWidth || 0) - window.innerWidth));
        return {
          title: document.title || '',
          textLength: text.length,
          overflowPx,
          brokenImages,
          hasRootContent: text.length > 0 || document.querySelectorAll('canvas,svg,img,video,iframe').length > 0,
        };
      })()`,
    })
    const info = evalRes?.result?.value || {}
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    const previewDir = path.join(root, '.agent-runs', 'previews')
    fs.mkdirSync(previewDir, { recursive: true })
    const screenshotFile = randomUUID() + '.png'
    if(fs.realpathSync(previewDir)!==path.join(fs.realpathSync(root),'.agent-runs','previews'))throw Error('截图目录异常')
    fs.writeFileSync(path.join(previewDir, screenshotFile), Buffer.from(shot.data, 'base64'),{flag:'wx'})

    const blankScreen = !info.hasRootContent
    const overflow = (info.overflowPx || 0) > 4
    const brokenImages = info.brokenImages || []
    const checks = [
      { label: '页面加载完成', ok: loadFired || !!info.hasRootContent, detail: `${loadMs}ms` },
      {
        label: '无控制台与运行时报错',
        ok: consoleErrors.length === 0 && pageErrors.length === 0,
        detail:
          consoleErrors.length + pageErrors.length === 0
            ? '0 个错误'
            : `${consoleErrors.length + pageErrors.length} 个错误`,
      },
      {
        label: '无失败网络请求',
        ok: failedRequests.length === 0,
        detail: failedRequests.length === 0 ? '全部正常' : `${failedRequests.length} 条 4xx/5xx`,
      },
      {
        label: '页面内容正常渲染（非白屏）',
        ok: !blankScreen,
        detail: blankScreen ? '检测到空白页' : `${info.textLength || 0} 字符`,
      },
      {
        label: '无横向布局溢出',
        ok: !overflow,
        detail: overflow ? `溢出 ${info.overflowPx}px` : `${width}×${height} 正常`,
      },
    ]
    if(brokenImages.length)checks.push({label:'图片资源可用',ok:false,detail:brokenImages.length+' 张未加载'})
    const ok = checks.every((c) => c.ok)
    return {
      ok,
      url,
      title: info.title || '',
      loadMs,
      totalMs: Date.now() - started,
      width,
      height,
      consoleErrors,
      pageErrors,
      failedRequests,
      brokenImages,
      overflow,
      blankScreen,
      screenshotFile,
      checks,
    }
  } finally {
    signal?.removeEventListener('abort',abort)
    try {
      ws?.close()
    } catch {}
    try {
      child.kill()
    } catch {}
    setTimeout(() => {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true })
      } catch {}
    }, 300).unref()
  }
}
