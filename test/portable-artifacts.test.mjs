import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {previousPackages} from '../scripts/portable-artifacts.mjs'

function fixture(t) {
  const out=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-package-test-')))
  t.after(()=>fs.rmSync(out,{recursive:true,force:true}))
  function write(file,content='data'){
    const target=path.join(out,file)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    fs.writeFileSync(target,content)
  }
  function app(dir){
    write(dir+'/Fugue.exe','MZ')
    write(dir+'/resources/app/package.json',JSON.stringify({name:'fugue-outliner'}))
  }
  return {out,write,app}
}

test('local package cleanup selects only known older Windows artifacts',t=>{
  const {out,write,app}=fixture(t)
  app('Fugue')
  app('Fugue-MainAgent/Fugue-win32-x64')
  app('Fugue-win32-arm64')
  write('benchmarks/main-agent/record.json')
  write('Fugue-archive/notes.md')
  write('Fugue-Setup.exe','MZ')
  write('updates/RELEASES')
  write('updates/Fugue-0.1.21-full.nupkg')
  assert.deepEqual(previousPackages(out).map(file=>path.basename(file)).sort(),
    ['Fugue-MainAgent','Fugue-Setup.exe','Fugue-win32-arm64','updates'])
})

test('unexpected contents prevent replacing an older preview or feed',t=>{
  const {out,write,app}=fixture(t)
  app('Fugue-MainAgent/Fugue-win32-x64')
  write('updates/Fugue-0.1.21-full.nupkg')
  write('updates/notes.md')
  assert.throws(()=>previousPackages(out),/更新目录/)
  fs.unlinkSync(path.join(out,'updates/notes.md'))
  write('Fugue-MainAgent/notes.md')
  assert.throws(()=>previousPackages(out),/预览目录/)
  assert.ok(fs.existsSync(path.join(out,'Fugue-MainAgent/notes.md')))
})

test('a renamed unrelated app or redirected directory is never retired',t=>{
  const {out,write,app}=fixture(t)
  app('Fugue-win32-x64')
  const pkg='Fugue-win32-x64/resources/app/package.json'
  write(pkg,'{"name":"different-app"}')
  assert.throws(()=>previousPackages(out),/Fugue 程序目录/)
  app('Fugue-win32-x64')
  fs.symlinkSync(path.join(out,'Fugue-win32-x64'),path.join(out,'Fugue-win32-arm64'),'junction')
  assert.throws(()=>previousPackages(out),/无效发布文件/)
})
