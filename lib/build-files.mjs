import fs from 'node:fs'
import path from 'node:path'

export const environmentDir=/^(?:\.?venv(?:[-_.][\w.-]+)?|node_modules|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|\.nox|\.next|\.nuxt|\.cache|\.tmp|\.agent-runs)$/i
export const packageFile=/\.(?:exe|msi|msix|appx|dmg|pkg|appimage|deb|rpm|apk|zip|nupkg)$/i
export function newPackage(r,name){
  return r.packagePaths?.includes(name)||!!r.build&&packageFile.test(name)&&/^(?:(?:dist|out|release)\/)?[^/]+$/i.test(name)&&!Object.hasOwn(r.build.baseline,name)
}
export function generated(name){
  return /(?:^|\/)(?:[^/]+\.py[co]|\.coverage)$|(?:^|\/)build\/[^/]+\/(?:localpycs\/.*|(?:Analysis|EXE|PKG|PYZ|COLLECT)-\d+\.toc|base_library\.zip|.*\.(?:pkg|pyz)|(?:warn-|xref-).*)$/i.test(name) ||
    name.split('/').slice(0,-1).some(part=>environmentDir.test(part))
}
export function virtualDir(dir){
  try{return fs.lstatSync(path.join(dir,'pyvenv.cfg'),{throwIfNoEntry:false})?.isFile()}catch{return false}
}
export function sourceFilter(root){
  const skipped=new Map()
  return name=>{
    if(generated(name))return false
    let dir=path.posix.dirname(name)
    while(dir!=='.'&&dir!=='/'){
      if(!skipped.has(dir))skipped.set(dir,virtualDir(path.join(root,dir)))
      if(skipped.get(dir))return false
      dir=path.posix.dirname(dir)
    }
    return true
  }
}
export function hideGeneratedDiff(diff){
  return diff.split(/(?=^diff --git )/m).filter(block=>{
    const match=/^diff --git a\/(.+?) b\/(.+)$/m.exec(block)
    return !match||!(generated(match[1])&&generated(match[2]))
  }).join('')
}
