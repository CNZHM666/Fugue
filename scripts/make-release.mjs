import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildId } from '../lib/build-id.mjs'
import { checkFile, checkApp, previousPackages } from './portable-artifacts.mjs'

const args = process.argv.slice(2)
const release = args[0] === '--release'
if (release) args.shift()
const root = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const cache = path.join(root, 'node_modules', '.cache', 'fugue-electron')
const forge = path.join(
  root,
  'node_modules',
  '@electron-forge',
  'cli',
  'dist',
  'electron-forge.js',
)
if (process.platform !== 'win32') {
  const command = release || process.env.npm_lifecycle_event === 'make' ? 'make' : 'package'
  const result = spawnSync(process.execPath, [forge, command, ...args], { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}
const out = release ? path.join(root, 'out-ci', 'local') : path.join(root, 'out')
fs.mkdirSync(out, { recursive: true })
if (fs.realpathSync(out) !== out) throw Error('发布目录必须位于项目内')
const stage = fs.mkdtempSync(path.join(out, '.release-'))
const env = { ...process.env, FUGUE_BUILD_OUT: stage }
const electron = JSON.parse(
  fs.readFileSync(path.join(root, 'node_modules/electron/package.json')),
).version
if (
  fs.existsSync(
    path.join(
      cache,
      'electron-v' + electron + '-win32-' + process.arch + '.zip',
    ),
  )
)
  env.FUGUE_ELECTRON_ZIP_DIR ??= cache
const app = path.join(out, 'Fugue')
const setup = path.join(out, 'Fugue-Setup.exe')
let keep = false
try {
  const result = spawnSync(
    process.execPath,
    [forge, release ? 'make' : 'package', ...args],
    { cwd: root, stdio: 'inherit', env },
  )
  if (result.status !== 0) throw result.error || Error('构建失败，原版本保留')
  const portable = path.join(stage, 'Fugue-win32-' + process.arch)
  const installer = path.join(
    stage,
    'make',
    'squirrel.windows',
    process.arch,
    'Fugue-Setup.exe',
  )
  checkApp(portable)
  const sourceBuild=buildId(root)
  if(buildId(path.join(portable,'resources','app'))!==sourceBuild)
    throw Error('打包内容与源码不一致，已保留原版本')
  console.log('Fugue build',sourceBuild)
  checkFile(path.join(portable,'resources','app','desktop','FugueUpdate.exe'))
  for (const entry of fs.readdirSync(path.join(portable,'resources','app')))
    if(!['package.json','desktop','web','lib','server.mjs','node_modules'].includes(entry)) throw Error('存在未预期的发布文件 '+entry)
  const retired = release ? [] : previousPackages(out)
  if (release) checkFile(installer)
  if (fs.existsSync(app)) checkApp(app)
  if (release && fs.existsSync(setup)) checkFile(setup)
  if (release && fs.existsSync(setup) !== fs.existsSync(app))
    throw Error('原发布文件不完整，请检查 out')
  const checks = [
    ...['--goals', '--semantic', '--reading', '--focus-ui', '--quota'].map(flag => ['check-desktop.mjs', flag]),
    ['check-interruption.mjs', '--composer'],
    ['check-discussion.mjs', '--text-view'],
  ]
  for (const [script, scenario] of checks) {
    const smoke = spawnSync(
      process.execPath,
      [path.join('scripts', script), scenario],
      {
        cwd: root,
        stdio: 'inherit',
        env: {
          ...process.env,
          FUGUE_CHECK_EXE: path.join(portable, 'Fugue.exe'),
          FUGUE_CHECK_SOURCE: '',
        },
      },
    )
    if (smoke.status !== 0)
      throw smoke.error || Error('桌面验收未通过 ' + scenario + '，原版本保留')
  }
  if(buildId(root)!==sourceBuild||buildId(path.join(portable,'resources','app'))!==sourceBuild)
    throw Error('桌面验收期间构建内容变更，已保留原版本')
  const moved = []
  function move(from, to) {
    if (
      ![from, to].every((p) => p.startsWith(out + path.sep)) ||
      fs.realpathSync(from) !== from ||
      fs.realpathSync(path.dirname(to)) !== path.dirname(to) ||
      fs.existsSync(to)
    )
      throw Error('无法安全替换 ' + to)
    fs.renameSync(from, to)
    moved.push([from, to])
  }
  // The launcher contains version resources. Swap it together with the app
  // sources, but keep all mapped DLLs and installed dependencies identical.
  const launcher = 'Fugue.exe'
  const oldLauncher = path.join(stage, 'previous-launcher.tmp')
  let replaceLauncher = false
  const contentOnly =
    process.env.FUGUE_CONTENT_ONLY === '1' && fs.existsSync(app)
  const sources = [
    'web',
    'lib',
    'desktop',
    'server.mjs',
    'ORCHESTRATION-API.md',
    'DESIGN.md',
    'PRODUCT.md',
    'README.md',
    'PLAN.md',
    'ROADMAP.md',
    '.gitignore',
    'package.json',
  ]
  const payload = path.join('resources', 'app')
  function verifyRuntime(relative = '') {
    const old = path.join(app, relative),
      next = path.join(portable, relative)
    for (const dir of [old, next])
      if (fs.realpathSync(dir) !== dir) throw Error('无效的发布路径')
    const entries = dir => fs.readdirSync(dir).filter(name=>relative!==payload || !sources.includes(name)).sort()
    const names = entries(old)
    if (JSON.stringify(names) !== JSON.stringify(entries(next)))
      throw Error('发布目录有变化，请退出 Fugue 后完整发布 ' + relative)
    for (const name of names) {
      if (relative === payload && sources.includes(name)) continue
      if (!relative && name === launcher) {
        replaceLauncher = !fs.readFileSync(path.join(old, name)).equals(fs.readFileSync(path.join(next, name)))
        continue
      }
      const entry = path.join(relative, name)
      const before = path.join(old, name),
        after = path.join(next, name)
      if (fs.lstatSync(before).isDirectory()) verifyRuntime(entry)
      else if (
        !fs.lstatSync(before).isFile() ||
        !fs.lstatSync(after).isFile() ||
        !fs.readFileSync(before).equals(fs.readFileSync(after))
      )
        throw Error('运行文件变化，请退出 Fugue 后完整发布 ' + entry)
    }
  }
  if (contentOnly) verifyRuntime()
  try {
    for (const file of retired) move(file, path.join(stage, 'old-' + path.basename(file)))
    if (contentOnly) {
      const backup = path.join(stage, 'previous')
      fs.mkdirSync(backup)
      if (replaceLauncher) {
        move(path.join(app, launcher), oldLauncher)
        move(path.join(portable, launcher), path.join(app, launcher))
      }
      for (const name of sources) {
        const target = path.join(app, payload, name)
        if (fs.existsSync(target)) move(target, path.join(backup, name))
        const replacement=path.join(portable,payload,name)
        if (fs.existsSync(replacement)) move(replacement, target)
      }
    } else if (fs.existsSync(app)) {
      move(app, path.join(stage, 'previous'))
    }
    if (!contentOnly) move(portable, app)
    if (release) {
      if (fs.existsSync(setup)) move(setup, path.join(stage, 'previous.exe'))
      move(installer, setup)
      const feed = path.join(stage,'updates')
      fs.mkdirSync(feed)
      for(const file of fs.readdirSync(path.dirname(installer))){
        if (file==='RELEASES'||file.endsWith('.nupkg')) move(path.join(path.dirname(installer),file),path.join(feed,file))
      }
      checkFile(path.join(feed,'RELEASES'))
      if(!fs.readdirSync(feed).some(file=>file.endsWith('-full.nupkg')))throw Error('缺少更新包')
      const target=path.join(out,'updates')
      if(fs.existsSync(target)){
        if(!fs.readdirSync(target).every(f=>f==='RELEASES'||f.endsWith('.nupkg')))throw Error('更新目录中存在其他文件')
        move(target,path.join(stage,'previous-feed'))
      }
      move(feed,target)
    }
  } catch (error) {
    keep = true
    for (const [from, to] of moved.reverse()) {
      if (fs.realpathSync(to) !== to || fs.existsSync(from))
        throw Error('请检查备份 ' + stage)
      fs.renameSync(to, from)
    }
    keep = false
    throw error
  }
  if (replaceLauncher) {
    // Windows may lock the old image until its last process exits. Retire
    // just that file and leave the user's current window running.
    try {
      fs.unlinkSync(oldLauncher)
    } catch (err) {
      if (!['EPERM','EBUSY','EACCES'].includes(err.code)) throw err
      const dir = fs.mkdtempSync(path.join(root, 'node_modules', '.cache', 'fugue-retired-'))
      const retired = path.join(dir, 'launcher.tmp')
      fs.renameSync(oldLauncher, retired)
      const cleaner = spawn(process.execPath, ['-e', `
        const fs = require('node:fs'), file = process.argv[1]
        const expiry = Date.now() + 86400000
        function dispose() {
          try {
            fs.unlinkSync(file)
            fs.rmdirSync(require('node:path').dirname(file))
          } catch (error) {
            if (error.code !== 'ENOENT' && Date.now() < expiry) setTimeout(dispose, 15000)
          }
        }
        dispose()
      `, retired], { detached: true, windowsHide: true, stdio: 'ignore' })
      cleaner.unref()
    }
  }
  if (process.platform === 'win32') {
    try {
      const ie4uinit = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'ie4uinit.exe')
      if (fs.existsSync(ie4uinit)) spawnSync(ie4uinit, ['-show'], { windowsHide: true, timeout: 5000 })
    } catch {}
  }
  console.log('已发布', path.join(app, launcher), release ? setup : '')
} finally {
  if (
    !keep &&
    path.dirname(stage) === out &&
    fs.realpathSync(stage) === stage &&
    path.basename(stage).startsWith('.release-')
  )
    fs.rmSync(stage, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 250,
    })
}
