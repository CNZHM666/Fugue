import {environmentDir,generated,virtualDir,newPackage} from './build-files.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'

const digest = data => createHash('sha256').update(data).digest('hex')
const ignore = /^(?:\.git|\.agent-runs|\.env.*|\.ssh|\.aws|\.venv|venv|node_modules|\.tmp|__pycache__|\.pytest_cache|\.mypy_cache|\.cache|\.next|\.nuxt|.*\.(?:pem|key))$/i
const SKIP_ERR = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOENT', 'ENOTDIR'])

export function folderFiles(root,existing) {
  const names=[]
  function walk(dir) {
    let entries
    try {
      entries = fs.readdirSync(path.join(root,dir),{withFileTypes:true})
    } catch (e) {
      if (dir && SKIP_ERR.has(e?.code)) return
      throw e
    }
    for (const e of entries) {
      const name=dir+e.name
      if(ignore.test(e.name)||e.isSymbolicLink()||/^(?:PLAN\.md|out|dist)$/i.test(name))continue
      if(e.isDirectory()){
        if(environmentDir.test(e.name))continue
        if(virtualDir(path.join(root,name))){
          if(existing?.some(p=>p.startsWith(name+'/')))throw Error('构建环境与项目源文件重叠，请换用独立目录。')
          continue
        }
        walk(name+'/')
      }else if(e.isFile()&&!generated(name))names.push(name)
      if(names.length>30000)throw Error('超过 3 万个文件，请选择更具体的子目录。')
    }
  }
  walk('')
  return names.sort()
}

function checked(root,name,realRoot) {
  const parts=name.split('/')
  if(fs.lstatSync(root).isSymbolicLink())throw Error('工作区路径已变化。')
  const canonical=fs.realpathSync(root)
  if(realRoot&&canonical!==realRoot)throw Error('工作区路径已变化。')
  let file=canonical
  for(const part of parts){
    if(name.toLowerCase()==='plan.md'||!part||part==='.'||part==='..'||/[\\:\0]/.test(part)||ignore.test(part))throw Error('无效的文件路径。')
    file=path.join(file,part)
    if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('文件路径包含链接：'+name)
  }
  return file
}
const statCaches = new Map()
function statCacheFor(r) {
  const key = r?.record ? path.dirname(r.record) : null
  if (!key) return null
  let cache = statCaches.get(key)
  if (!cache) {
    if (statCaches.size >= 32) statCaches.delete(statCaches.keys().next().value)
    cache = new Map()
    statCaches.set(key, cache)
  }
  return cache
}
function storage(r,id) {
  if(!/^[a-f0-9]{64}$/.test(id))throw Error('无效的快照。')
  return path.join(path.dirname(r.record),'objects',id)
}
function read(r,id) {
  const data=fs.readFileSync(storage(r,id))
  if(digest(data)!==id)throw Error('快照内容已变化。')
  return data
}
function put(r,data) {
  const id=digest(data), file=storage(r,id)
  if(!fs.existsSync(file))fs.writeFileSync(file,data,{flag:'wx'})
  return id
}
export function capture(r,dir=r.cwd) {
  let bytes=0
  const entries=[]
  const existing=r.base&&dir===r.cwd?[...manifest(r,r.base).keys()]:undefined
  const realRoot=fs.realpathSync(dir)
  const cache=statCacheFor(r)
  const now=Date.now()
  for(const name of folderFiles(dir,existing)){
    if(newPackage(r,name))continue
    let file, stat, id
    try {
      file=checked(dir,name,realRoot)
      stat=fs.statSync(file)
      bytes+=stat.size
      if(stat.size>64*1024**2||bytes>512*1024**2)throw Error('本地快照上限为单文件 64 MB、合计 512 MB，请缩小项目范围。')
      const cKey=dir+'\0'+name
      const sig=stat.size+':'+stat.mtimeMs+':'+stat.ctimeMs+':'+stat.ino
      const hit=cache?.get(cKey)
      // Racy-clean guard: only reuse a cached content hash when mtime/ctime are >1.5s old
      // and the content-addressed blob still exists on disk.
      if(hit&&hit.sig===sig&&now-stat.mtimeMs>1500&&now-stat.ctimeMs>1500&&fs.existsSync(storage(r,hit.id))){
        id=hit.id
      }else{
        id=put(r,fs.readFileSync(file))
        cache?.set(cKey,{sig,id})
      }
    } catch (e) {
      if (SKIP_ERR.has(e?.code)) continue
      throw e
    }
    entries.push([name,id])
  }
  return put(r,JSON.stringify(entries))
}
function manifest(r,id){return new Map(JSON.parse(read(r,id)).filter(([name])=>!generated(name)))}
export function folderBlob(r,tree,name){
  const id=manifest(r,tree).get(name)
  if(id)return read(r,id)
}
export function setupFolder(root,r,source){
  if(r.direct)throw Error('本地文件夹使用隔离副本，请关闭直写。')
  r.branch='本地文件夹'
  fs.mkdirSync(path.join(path.dirname(r.record),'objects'),{recursive:true})
  if(source){
    for(const id of manifest(source,source.base).values())put(r,read(source,id))
    r.base=put(r,read(source,source.base))
  }else r.base=capture(r,root)
  createCopy(root,r,source?capture(r,source.cwd):r.base)
}

// Siblings share immutable, content-addressed blobs in the run record, but
// never a writable checkout. Start each successor at the latest merged tree.
export function setupFolderWorker(root,run,worker,tree){
  const parent=path.join(root,'.agent-runs','worktrees',run.id)
  const expectedParent=path.join(fs.realpathSync(root),'.agent-runs','worktrees',run.id)
  if(!run.folder||run.direct||run.cwd!==parent||fs.realpathSync(parent)!==expectedParent||
     worker.record!==run.record||!/^[\da-f-]{36}$/i.test(worker.id))throw Error('隔离副本路径异常。')
  worker.folder=true
  worker.base=tree
  createCopy(root,worker,tree)
}
function createCopy(root,r,tree){
  const dir=path.join(root,'.agent-runs','worktrees',r.id)
  fs.mkdirSync(path.dirname(dir),{recursive:true})
  if(fs.realpathSync(path.dirname(dir))!==path.join(fs.realpathSync(root),'.agent-runs','worktrees'))throw Error('工作区路径异常。')
  fs.mkdirSync(dir)
  r.cwd=dir
  restoreFolder(r,tree)
}
export function restoreFolder(r,tree=r.base){
  const base=manifest(r,tree)
  for(const name of folderFiles(r.cwd))if(!base.has(name))fs.unlinkSync(checked(r.cwd,name))
  for(const [name,id] of base){
    const file=checked(r.cwd,name)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    if(fs.existsSync(file))fs.unlinkSync(file)
    fs.writeFileSync(file,read(r,id),{flag:'wx'})
  }
}
function delta(before,after){
  return [...new Set([...before.keys(),...after.keys()])].filter(name=>before.get(name)!==after.get(name))
}
function myersOps(a, b, maxD = 1500) {
  const n = a.length, m = b.length
  const max = Math.min(n + m, maxD)
  const v = new Map([[1, 0]])
  const trace = []
  let found = -1
  for (let d = 0; d <= max; d++) {
    const snap = new Map(v)
    trace.push(snap)
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1))
        ? (v.get(k + 1) ?? 0)
        : (v.get(k - 1) ?? 0) + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) { x++; y++ }
      v.set(k, x)
      if (x >= n && y >= m) { found = d; break }
    }
    if (found >= 0) break
  }
  if (found < 0) return null
  const ops = []
  let x = n, y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d]
    const k = x - y
    const prevK = k === -d || (k !== d && (prev.get(k - 1) ?? -1) < (prev.get(k + 1) ?? -1)) ? k + 1 : k - 1
    const prevX = prev.get(prevK) ?? 0
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) { ops.push([' ', a[--x]]); y-- }
    if (x === prevX) ops.push(['+', b[--y]])
    else ops.push(['-', a[--x]])
  }
  while (x > 0 && y > 0) { ops.push([' ', a[--x]]); y-- }
  return ops.reverse()
}

function unifiedHunks(x, y, context = 3) {
  let i = 0, j = 0
  while (i < x.length && i < y.length && x[i] === y[i]) i++
  while (j < Math.min(x.length, y.length) - i && x.at(-1 - j) === y.at(-1 - j)) j++
  const midX = x.slice(i, x.length - j), midY = y.slice(i, y.length - j)
  if (!midX.length && !midY.length) return ''
  let midOps = null
  if (midX.length && midY.length && midX.length + midY.length <= 8000) {
    midOps = myersOps(midX, midY)
  }
  if (!midOps) {
    // Fallback for pure insert/delete or huge diff: single trimmed hunk with context
    const lead = x.slice(Math.max(0, i - context), i)
    const trail = x.slice(x.length - j, Math.min(x.length, x.length - j + context))
    const oldStart = Math.max(1, i - lead.length + 1)
    const newStart = Math.max(1, i - lead.length + 1)
    const oldCount = lead.length + midX.length + trail.length
    const newCount = lead.length + midY.length + trail.length
    let out = '@@ -' + (oldCount ? oldStart : i) + ',' + oldCount + ' +' + (newCount ? newStart : i) + ',' + newCount + ' @@\n'
    for (const l of lead) out += ' ' + l + '\n'
    for (const l of midX) out += '-' + l + '\n'
    for (const l of midY) out += '+' + l + '\n'
    for (const l of trail) out += ' ' + l + '\n'
    return out
  }
  const ops = []
  const leadStart = Math.max(0, i - context)
  for (let k = leadStart; k < i; k++) ops.push([' ', x[k]])
  for (const op of midOps) ops.push(op)
  const trailEnd = Math.min(x.length, x.length - j + context)
  for (let k = x.length - j; k < trailEnd; k++) ops.push([' ', x[k]])
  const changed = []
  for (let k = 0; k < ops.length; k++) if (ops[k][0] !== ' ') changed.push(k)
  if (!changed.length) return ''
  const ranges = []
  for (const idx of changed) {
    const lo = Math.max(0, idx - context)
    const hi = Math.min(ops.length - 1, idx + context)
    if (ranges.length && lo <= ranges.at(-1)[1] + 1) ranges.at(-1)[1] = Math.max(ranges.at(-1)[1], hi)
    else ranges.push([lo, hi])
  }
  let out = ''
  let curOld = leadStart + 1, curNew = leadStart + 1, pos = 0
  for (const [lo, hi] of ranges) {
    while (pos < lo) {
      if (ops[pos][0] !== '+') curOld++
      if (ops[pos][0] !== '-') curNew++
      pos++
    }
    const hOldStart = curOld, hNewStart = curNew
    let oldCount = 0, newCount = 0, body = ''
    while (pos <= hi) {
      const [tag, line] = ops[pos++]
      body += tag + line + '\n'
      if (tag !== '+') { oldCount++; curOld++ }
      if (tag !== '-') { newCount++; curNew++ }
    }
    out += '@@ -' + (oldCount ? hOldStart : hOldStart - 1) + ',' + oldCount + ' +' + (newCount ? hNewStart : hNewStart - 1) + ',' + newCount + ' @@\n' + body
  }
  return out
}

export function folderChanges(r,start=r.base){
  const after=capture(r), a=manifest(r,start), b=manifest(r,after)
  const files=delta(a,b)
  let diff=''
  for(const name of files){
    const left=a.has(name)?read(r,a.get(name)):Buffer.alloc(0)
    const right=b.has(name)?read(r,b.get(name)):Buffer.alloc(0)
    diff+='diff --git a/'+name+' b/'+name+'\n--- '+(a.has(name)?'a/'+name:'/dev/null')+'\n+++ '+(b.has(name)?'b/'+name:'/dev/null')+'\n'
    if(left.includes(0)||right.includes(0)||left.length+right.length>500000||diff.length>2000000){
      diff+='Binary or large file changed\n'
      continue
    }
    const splitLines=buf=>{
      if(!buf.length)return []
      const text=buf.toString('utf8')
      return text.endsWith('\n')?text.slice(0,-1).split('\n'):text.split('\n')
    }
    let x=splitLines(left),y=splitLines(right)
    let hunks=unifiedHunks(x,y,3)
    if(!hunks&&(left.length!==right.length||!left.equals(right))){
      x=left.length?left.toString('utf8').split('\n'):[]
      y=right.length?right.toString('utf8').split('\n'):[]
      hunks=unifiedHunks(x,y,3)
    }
    diff+=hunks
  }
  return {after,reviewTree:after,files,diff}
}
export function applyFolder(root,r,from,to){
  const a=manifest(r,from),b=manifest(r,to),names=delta(a,b)
  function verify(name,id){
    const file=checked(root,name)
    if((fs.existsSync(file)?digest(fs.readFileSync(file)):undefined)!==id)
      throw Error('本地文件已变化，已停止覆盖：'+name)
    return file
  }
  function write(name,before,after){
    const file=verify(name,before)
    if(after===undefined)return fs.unlinkSync(file)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    const data=read(r,after)
    if(before===undefined)return fs.writeFileSync(file,data,{flag:'wx'})
    const tmp=file+'.fugue-'+r.id
    fs.writeFileSync(tmp,data,{flag:'wx'})
    try {verify(name,before);fs.renameSync(tmp,file)}
    finally {fs.rmSync(tmp,{force:true})}
  }
  for(const name of names)verify(name,a.get(name))
  const written=[]
  try {
    for(const name of names){write(name,a.get(name),b.get(name));written.push(name)}
  } catch(error) {
    for(const name of written.reverse())write(name,b.get(name),a.get(name))
    throw error
  }
}
