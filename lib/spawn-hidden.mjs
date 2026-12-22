import fs from 'node:fs'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'
import { spawn as crossSpawn } from 'cross-spawn'

const resolvedShimCache = new Map()

export function unwrapWindowsCmd(cmd) {
  if (process.platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(cmd)) return null
  if (resolvedShimCache.has(cmd)) return resolvedShimCache.get(cmd)
  let result = null
  try {
    const dir = path.dirname(cmd)
    const content = fs.readFileSync(cmd, 'utf8')
    // Match standard npm/pnpm .cmd JS shims: "%_prog%" "%dp0%\node_modules\...\cli.js" %* or "%~dp0\..."
    const jsMatch = content.match(
      /["']%(?:dp0%|~dp0)[\\/]?([^"'\r\n]+?\.(?:[cm]?js))["']/i,
    )
    if (jsMatch) {
      const target = path.resolve(dir, jsMatch[1].replaceAll('/', path.sep))
      if (fs.existsSync(target)) {
        const localNode = path.join(dir, 'node.exe')
        if (fs.existsSync(localNode)) {
          result = { file: localNode, prefix: [target], runAsNode: false }
        } else {
          result = { file: process.execPath, prefix: [target], runAsNode: true }
        }
      }
    }
    // Match direct .exe wrapper .cmd shims: "%~dp0\foo.exe" or "%dp0%\foo.exe"
    if (!result) {
      const exeMatch = content.match(
        /["']%(?:dp0%|~dp0)[\\/]?([^"'\r\n]+?\.exe)["']/i,
      )
      if (exeMatch) {
        const target = path.resolve(dir, exeMatch[1].replaceAll('/', path.sep))
        if (fs.existsSync(target)) {
          result = { file: target, prefix: [], runAsNode: false }
        }
      }
    }
  } catch {}
  resolvedShimCache.set(cmd, result)
  return result
}

export function spawnHidden(command,args=[],options={}){
  return launchCommand(command,args,{...options,windowsHide:true})
}
export function launchCommand(command,args,opts){
  if (process.platform === 'win32') {
    const unwrapped = unwrapWindowsCmd(command)
    if (unwrapped) {
      const env = unwrapped.runAsNode
        ? { ...(opts.env || process.env), ELECTRON_RUN_AS_NODE: '1' }
        : opts.env
      return nodeSpawn(unwrapped.file, [...unwrapped.prefix, ...args], {
        ...opts,
        env,
        shell: false,
      })
    }
    if (!/\.(?:cmd|bat)$/i.test(command) && path.isAbsolute(command) && fs.existsSync(command)) {
      return nodeSpawn(command, args, {
        ...opts,
        shell: false,
      })
    }
  }
  return crossSpawn(command, args, opts)
}

// Interactive sign-in needs a real console. Detached Node children with ignored
// stdio get NUL handles, which breaks Pi's /login and OpenCode's provider picker.
export function launchLogin(file,args,{cwd,env}){
  if(process.platform!=='win32')return launchCommand(file,args,{cwd,env,detached:true,stdio:'inherit'})
  const shim=unwrapWindowsCmd(file)
  const target=shim?.file||file
  const argv=[...(shim?.prefix||[]),...args]
  if(argv.some(a=>/["\r\n]/.test(a)))throw Error('登录参数不支持引号或换行。')
  const script=`$ErrorActionPreference='Stop'
$exe=$env:FUGUE_LOGIN_EXE
$params=$env:FUGUE_LOGIN_ARGS
Remove-Item Env:FUGUE_LOGIN_EXE,Env:FUGUE_LOGIN_ARGS -ErrorAction SilentlyContinue
if ($params) { Start-Process -FilePath $exe -ArgumentList $params -WindowStyle Normal }
else { Start-Process -FilePath $exe -WindowStyle Normal }`
  const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  return nodeSpawn(ps,['-NoProfile','-NonInteractive','-Command',script],{
    cwd,windowsHide:true,stdio:'ignore',
    env:{...env,...(shim?.runAsNode?{ELECTRON_RUN_AS_NODE:'1'}:{}),
      FUGUE_LOGIN_EXE:target,FUGUE_LOGIN_ARGS:argv.map(a=>'"'+a.replace(/(\\+)$/,'$1$1')+'"').join(' ')}
  })
}
