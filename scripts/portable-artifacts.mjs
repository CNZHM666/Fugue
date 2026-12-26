import fs from 'node:fs'
import path from 'node:path'

export function checkFile(p) {
  if (!fs.lstatSync(p).isFile() || !fs.statSync(p).size || fs.realpathSync(p) !== p)
    throw Error('无效发布文件 ' + p)
}
export function checkApp(dir) {
  checkFile(path.join(dir, 'Fugue.exe'))
  const pkg = path.join(dir, 'resources/app/package.json')
  checkFile(pkg)
  if (JSON.parse(fs.readFileSync(pkg)).name !== 'fugue-outliner')
    throw Error('不是 Fugue 程序目录')
}

// Only retire known Windows artifacts. Other out/ data (including benchmarks)
// is never part of the swap. Validate everything before the first rename.
export function previousPackages(out) {
  if (fs.realpathSync(out) !== out) throw Error('无效输出路径')
  const files = []
  for (const entry of fs.readdirSync(out)) {
    const target = path.join(out, entry)
    if (entry === 'Fugue-Setup.exe') {
      checkFile(target)
      const fd = fs.openSync(target, 'r')
      const header = Buffer.alloc(2)
      try { fs.readSync(fd, header) } finally { fs.closeSync(fd) }
      if (header.toString() !== 'MZ') throw Error('无法识别旧安装包')
    } else if (entry === 'updates') {
      const names = fs.readdirSync(target)
      if (!names.some(f => /^Fugue-[\w.+-]+-(full|delta)\.nupkg$/.test(f))) continue
      if (names.some(f => f !== 'RELEASES' && !/^Fugue-[\w.+-]+-(full|delta)\.nupkg$/.test(f)))
        throw Error('更新目录中存在其他文件')
      for (const file of names) checkFile(path.join(target, file))
    } else if (entry === 'Fugue-MainAgent') {
      const names = fs.readdirSync(target)
      if (!names.length || !names.every(isPortable)) throw Error('预览目录中存在其他文件')
      for (const name of names) checkApp(path.join(target, name))
    } else if (isPortable(entry)) {
      checkApp(target)
    } else continue
    files.push(target)
  }
  return files
}
function isPortable(name) {
  return /^Fugue-win32-(x64|arm64|ia32)$/.test(name)
}
