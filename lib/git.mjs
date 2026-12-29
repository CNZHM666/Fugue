import {sourceFilter,newPackage} from './build-files.mjs'
import {applyFolder,capture,folderBlob,folderChanges,restoreFolder,setupFolder} from './folder.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'

export function git(cwd, args, options = {}, trim = true) {
  try {
    const output = execFileSync(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
        ...options,
      },
    )
    return trim ? output.trimEnd() : output
  } catch (e) {
    throw Object.assign(
      Error(
        e.stderr?.toString().trim() || e.stdout?.toString().trim() || e.message,
      ),
      { stdout: e.stdout?.toString(), code: e.status },
    )
  }
}
// Inspect paths only. Writing blobs into Git requires an explicit choice at dispatch.
const localScope = ['.', ':(exclude)PLAN.md', ':(exclude).agent-runs',
  ':(exclude)node_modules', ':(exclude).venv', ':(exclude,glob)**/.env*',
  ':(exclude,glob)**/*.pem', ':(exclude,glob)**/*.key']
export function localFiles(root) {
  const paths = git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...localScope])
  const changed = git(root, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', ...localScope])
  return [...changed.split('\0').filter(Boolean),...paths.split('\0').filter(Boolean).filter(sourceFilter(root))]
}
// Fingerprint the chosen inputs without adding uncommitted files to the object store.
export function sourceVersion(root,local=false,files,head) {
  const base=head||git(root,['rev-parse','--abbrev-ref','HEAD'])+'\n'+git(root,['rev-parse','HEAD'])
  if(!local)return base
  const hash=createHash('sha256').update(base)
  const buf=Buffer.allocUnsafe(65536)
  for(const name of [...(files||localFiles(root))].sort()){
    const file=path.join(root,name)
    const stat=fs.lstatSync(file,{throwIfNoEntry:false})
    hash.update(JSON.stringify([name,stat?.mode,stat?.size]))
    if(stat?.isSymbolicLink())hash.update(fs.readlinkSync(file))
    if(!stat?.isFile())continue
    const fd=fs.openSync(file,'r')
    try{
      let n
      while((n=fs.readSync(fd,buf,0,buf.length,null)))hash.update(buf.subarray(0,n))
    }finally{fs.closeSync(fd)}
  }
  return hash.digest('hex')
}

export function setup(root, r, base, local = false, source) {
  if (r.readOnlyDirect) {
    r.cwd = root
    r.local = false
    if (r.folder) {
      r.branch = '本地文件夹'
      r.base = base || 'readonly'
    } else {
      try {
        r.base = base || git(root, ['rev-parse', 'HEAD'])
        r.branch = git(root, ['symbolic-ref', '--short', 'HEAD'])
      } catch {
        r.base = base || 'readonly'
        r.branch = 'HEAD'
      }
    }
    return
  }
  if(r.folder)return setupFolder(root,r,source)
  r.base = base || r.pr?.headSha || git(root, ['rev-parse', 'HEAD'])
  if (r.pr?.headRefName) {
    r.branch = r.pr.headRefName
  } else {
    r.branch = git(root, ['symbolic-ref', '--short', 'HEAD'])
  }
  r.cwd = r.direct ? root : path.join(root, '.agent-runs', 'worktrees', r.id)
  r.local = !r.direct && !r.pr && local === true
  if (r.local) {
    const tree = snapshot({ ...r, cwd: root }, o => git(root, ['write-tree'], o), localScope)
    r.base = git(root, ['-c', 'user.name=Fugue', '-c', 'user.email=fugue@localhost',
      'commit-tree', tree, '-p', r.base, '-m', 'Fugue local snapshot'])
  }
  if (!r.direct) {
    git(root, ['worktree', 'add', '--detach', r.cwd, r.base])
    if(source){
      const tree=workspaceTree(source)
      git(r.cwd,['read-tree','--reset','-u',tree])
      r.local=source.local
      r.branch=source.branch
    }
    for (const dir of ['node_modules', '.venv']) {
      const source = path.join(root, dir),
        target = path.join(r.cwd, dir)
      if (fs.existsSync(source) && !fs.existsSync(target)) {
        try {
          fs.symlinkSync(
            source,
            target,
            process.platform === 'win32' ? 'junction' : 'dir',
          )
        } catch (e) {
          if (!['EPERM', 'EACCES', 'EEXIST'].includes(e?.code)) throw e
        }
      }
    }
  } else if (git(root, ['status', '--porcelain', '--', ...scope]))
    throw Error('直写模式需要干净的代码工作区。')
}
const scope = [
  '.',
  ':(exclude)PLAN.md',
  ':(exclude).agent-runs',
  ':(exclude)node_modules',
  ':(exclude).venv',
]
function snapshot(r, fn, paths = scope) {
  const index = path.join(path.dirname(r.record), 'index-' + randomUUID())
  const options = { env: { ...process.env, GIT_INDEX_FILE: index } }
  try {
    git(r.cwd, ['read-tree', r.base], options)
    const candidates = git(
      r.cwd,
      [
        'ls-files',
        '--modified',
        '--others',
        '--exclude-standard',
        '--deduplicate',
        '-z',
        '--',
        ...paths,
      ],
      options,
    )
    const include=sourceFilter(r.cwd)
    const filtered=new Set()
    const listed=candidates.split('\0').filter(Boolean)
    for(const name of listed)if(!include(name)||newPackage(r,name))filtered.add(name)
    if(filtered.size){
      for(const name of git(r.cwd,['ls-files','--modified','-z','--',...paths],options).split('\0'))filtered.delete(name)
    }
    const names=listed.filter(name=>!filtered.has(name))
    if (names.length)
      git(
        r.cwd,
        [
          '--literal-pathspecs',
          'add',
          '-A',
          '--pathspec-from-file=-',
          '--pathspec-file-nul',
        ],
        { ...options, input: names.join('\0')+'\0' },
      )
    return fn(options)
  } finally {
    fs.rmSync(index, { force: true })
  }
}
export function changes(r, includeTree = false) {
  if (r.readOnlyDirect)
    return { ...(includeTree && { reviewTree: r.base || 'readonly' }), diff: '', files: [] }
  if(r.folder)return folderChanges(r)
  return snapshot(r, (o) => ({
    ...(includeTree && { reviewTree: git(r.cwd, ['write-tree'], o) }),
    diff: git(
      r.cwd,
      ['diff', '--cached', '--no-ext-diff', '--no-color', r.base],
      o,
    ),
    files: git(r.cwd, ['diff', '--cached', ...(r.steps?.some(s=>s.contract?.allowedPaths?.length)?['--no-renames']:[]), '--name-only', '-z', r.base], o)
      .split('\0')
      .filter(Boolean),
  }))
}
export function workspaceTree(r) {
  if (r.readOnlyDirect) return r.base || 'readonly'
  if(r.folder)return capture(r)
  return snapshot(r, (options) => git(r.cwd, ['write-tree'], options))
}
export function isolatedCopy(run){
  if(!run.cwd||!run.record||!run.id||run.direct||run.readOnlyDirect||run.fullAccess||
     path.basename(run.id)!==run.id||/^\.+$/.test(run.id))return false
  const dir=path.resolve(path.dirname(run.record),'..','..','worktrees',run.id)
  const base=path.resolve(path.dirname(run.record),'..','..')
  try{
    const expected=path.join(fs.realpathSync(base),'worktrees',run.id)
    return run.cwd===dir&&fs.realpathSync(dir)===expected
  }catch{return false}
}

// Restore a regular file from this turn's own pre-edit snapshot. No checkout,
// directory creation, dependency installation or replacement of existing files.
export function restoreMissingSource(run,turn,name){
  if(!isolatedCopy(run)||!turn.deleted?.includes(name)||!turn.beforeTree||
     !/^(?:[\w-]+\/)*[\w.-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|cs|cpp|c|h)$/i.test(name)||
     !turn.tree||workspaceTree(run)!==turn.tree)throw Error('工作区或快照已变化，请核对后继续。')
  const dest=path.join(run.cwd,name)
  if(fs.realpathSync(path.dirname(dest))!==path.dirname(dest)||fs.lstatSync(dest,{throwIfNoEntry:false}))
    throw Error('目标路径已变化，已保留当前文件。')
  let data,mode
  if(run.folder)data=folderBlob(run,turn.beforeTree,name)
  else {
    if(!/^[\da-f]{40,64}$/.test(turn.beforeTree))throw Error('原始版本无效。')
    const entry=git(run.cwd,['ls-tree',turn.beforeTree,'--',name])
    const match=entry.match(/^(100644|100755) blob ([a-f0-9]+)\t/)
    if(match){
      mode=match[1]==='100755'?0o755:0o644
      data=git(run.cwd,['cat-file','blob',match[2]],{encoding:null},false)
    }
  }
  if(!data)throw Error('找不到本轮修改前的源文件。')
  fs.writeFileSync(dest,data,{flag:'wx',mode})
}

export function treeChanges(r, before) {
  if (r.readOnlyDirect) return { after: r.base || 'readonly', diff: '', files: [] }
  if(r.folder)return folderChanges(r,before)
  const after = workspaceTree(r)
  const args = ['diff', '--no-ext-diff', '--no-color', before, after]
  return {
    after,
    diff: git(r.cwd, args),
    files: git(r.cwd, [...args, ...(r.steps?.[r.index]?.contract?.allowedPaths?.length?['--no-renames']:[]), '--name-only', '-z'])
      .split('\0')
      .filter(Boolean),
  }
}
export function mergeWorktree(root, targetRun, baseCommit, workerTree) {
  const baseTree = git(root, ['rev-parse', baseCommit + '^{tree}'])
  const currentTree = workspaceTree(targetRun)
  if (workerTree === baseTree || workerTree === currentTree)
    return { ok: true, changed: false, currentTree, mergedTree: currentTree }
  // An unchanged destination can take the worker's tree directly. Still
  // apply the exact binary patch, so a racing edit can reject the apply.
  const result=currentTree===baseTree?{ok:true,mergedTree:workerTree}:
    mergeDivergedTrees(root,baseCommit,currentTree,workerTree)
  if(!result.ok)return result
  const {mergedTree}=result
  if (mergedTree !== currentTree) {
    const patch = git(
      root,
      ['diff', '--binary', '--no-ext-diff', '--no-renames', currentTree, mergedTree],
      {},
      false,
    )
    if (patch)
      git(targetRun.cwd, ['apply', '--whitespace=nowarn', '-'], { input: patch })
  }
  return { ok: true, changed: mergedTree!==currentTree, currentTree, mergedTree }
}
function mergeDivergedTrees(root,baseCommit,currentTree,workerTree){
  const currentCommit = git(root, [
    '-c', 'user.name=Fugue', '-c', 'user.email=fugue@localhost',
    'commit-tree', currentTree, '-p', baseCommit, '-m', 'Fugue batch state',
  ])
  const workerCommit = git(root, [
    '-c', 'user.name=Fugue', '-c', 'user.email=fugue@localhost',
    'commit-tree', workerTree, '-p', baseCommit, '-m', 'Fugue worker output',
  ])
  let mergedTree
  try {
    mergedTree = git(root, [
      'merge-tree',
      '--write-tree',
      '--merge-base=' + baseCommit,
      currentCommit,
      workerCommit,
    ]).split('\n')[0].trim()
  } catch (e) {
    const out = String(e.stdout || '')
    const markerTree = out.split('\n')[0]?.trim() || ''
    if (e.code !== 1 || !/^[a-f0-9]{40,64}$/.test(markerTree)) throw e
    const files = [...new Set(
      [...out.matchAll(/CONFLICT \([^)]+\): Merge conflict in (.+)/g)].map((m) => m[1].trim()),
    )]
    return {
      ok: false,
      conflict: {
        files,
        details: out,
        markerTree,
      },
    }
  }
  return {ok:true,mergedTree}
}
export function filteredTree(root, baseCommit, reviewTree, selectedPaths) {
  if (!Array.isArray(selectedPaths) || !selectedPaths.length)
    throw Error('请至少选择一个要合并的文件。')
  const index = path.join(os.tmpdir(), 'fugue-partial-' + randomUUID())
  const options = { env: { ...process.env, GIT_INDEX_FILE: index } }
  try {
    git(root, ['read-tree', baseCommit + '^{tree}'], options)
    for (const raw of selectedPaths) {
      const rel = String(raw || '').replace(/\\/g, '/')
      if (!rel || rel.startsWith('/') || rel.split('/').includes('..'))
        throw Error('包含无效的文件路径：' + raw)
      const entry = git(root, ['ls-tree', '-z', reviewTree, '--', rel], {}, false)
      const line = entry.split('\0').find(Boolean)
      if (line) {
        const m = /^(\d{6}) blob ([a-f0-9]{40,64})\t(.+)$/.exec(line)
        if (!m) throw Error('不支持部分合并非常规文件：' + rel)
        git(root, ['update-index', '--index-info'], {
          ...options,
          input: `${m[1]} ${m[2]}\t${m[3]}\n`,
        })
      } else {
        git(root, ['update-index', '--force-remove', '--', rel], options)
      }
    }
    const tree = git(root, ['write-tree'], options)
    const diff = git(root, ['diff', '--no-ext-diff', '--no-color', baseCommit, tree])
    return { tree, diff }
  } finally {
    fs.rmSync(index, { force: true })
  }
}

export function revertWorktreeFile(root, r, relPath) {
  if (!isolatedCopy(r) || r.folder || r.direct || r.readOnlyDirect)
    throw Error('仅支持在隔离 Git 工作区中丢弃单个文件改动。')
  const rel = String(relPath || '').replace(/\\/g, '/').trim()
  if (!rel || rel.startsWith('/') || rel.split('/').includes('..'))
    throw Error('无效的文件路径。')
  const current = changes(r)
  if (!current.files.includes(rel))
    throw Error('该文件当前没有待审阅的改动。')
  const inBase = git(r.cwd, ['ls-tree', '-z', r.base, '--', rel], {}, false).trim()
  if (inBase) {
    git(r.cwd, ['checkout', r.base, '--', rel])
  } else {
    const baseDir = fs.realpathSync(r.cwd)
    const full = path.resolve(baseDir, rel)
    if (!full.startsWith(baseDir + path.sep))
      throw Error('路径越界，已拒绝操作。')
    const realParent = fs.realpathSync(path.dirname(full))
    if (realParent !== baseDir && !realParent.startsWith(baseDir + path.sep))
      throw Error('路径越界，已拒绝操作。')
    fs.rmSync(full, { force: true })
  }
  return changes(r, true)
}

export function rewindWorktreeToTree(root, r, targetTree) {
  if (!isolatedCopy(r) || r.folder || r.direct || r.readOnlyDirect)
    throw Error('仅支持在隔离 Git 工作区中按轮次回退。')
  if (!/^[a-f0-9]{40,64}$/.test(String(targetTree || '')))
    throw Error('无效的快照标识。')
  git(r.cwd, ['read-tree', '--reset', '-u', targetTree])
  git(r.cwd, ['clean', '-fd'])
  return changes(r, true)
}

export function merge(root, r, tree = workspaceTree(r)) {
  if (r.pr)
    throw Error('PR 绑定任务不能直接合入主工作区，请使用「提交并推回 PR」或导出为本地分支。')
  if(r.folder){applyFolder(root,r,r.base,tree);r.deliveredTree=tree;return}
  if (git(root, ['symbolic-ref', '--short', 'HEAD']) !== r.branch)
    throw Error('请先切回任务启动时的分支 ' + r.branch)
  if (git(root, ['diff', '--cached', '--name-only']))
    throw Error('请先处理主工作区已暂存的改动。')
  if (r.direct && git(root, ['rev-parse', 'HEAD']) !== r.base)
    throw Error('直写期间 HEAD 已变化，请手动审查。')
  const head = git(root, ['rev-parse', 'HEAD'])
  if (r.local && localFiles(root).length)
    throw Error('此任务基于本地快照。请先提交项目中的本地改动，再确认合并。')
  const message = 'Fugue: ' + r.title.replace(/\s+/g, ' ').slice(0, 120)
  const delivery = git(root, ['commit-tree', tree, '-p', r.base, '-m', message])
  let mergedTree
  try {
    mergedTree = git(root, [
      'merge-tree',
      '--write-tree',
      ...(r.local ? ['--merge-base=' + r.base] : []),
      head,
      delivery,
    ]).split('\n')[0]
  } catch (e) {
    const markerTree = e.stdout?.split('\n')[0].trim()
    if (e.code !== 1 || !/^[a-f0-9]{40,64}$/.test(markerTree)) throw e
    throw Object.assign(Error('合并冲突，请审阅冲突文件或生成修复方案。'), {
      conflict: { head, tree: markerTree, details: e.stdout },
    })
  }
  // A clean textual merge can invalidate checked inputs (prices, source data, etc.).
  if(!r.direct&&head!==r.base&&mergedTree!==tree){
    const delta=(a,b)=>git(root,['diff','--name-only','--no-renames','-z',a,b]).split('\0').filter(Boolean)
    const touched=new Set(delta(r.base,tree))
    const evidence=[r.title,r.goalTitle,...(r.steps||[]).flatMap(s=>[s.originalRequest,s.node?.title,
      ...(s.context?.locations||[]).map(x=>x.file)]),...(r.snapshots||[]).flatMap(t=>
      (t.activities||[]).filter(a=>['读取','命令'].includes(a.kind)).map(a=>a.label))]
      .filter(Boolean).join('\n').replaceAll('\\','/').toLowerCase()
    const affected=delta(tree,mergedTree).filter(file=>file!=='PLAN.md'&&(
      touched.has(file)||evidence.includes(file.toLowerCase())||
      /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.mod|requirements\.txt|pyproject\.toml|tsconfig\.json)$/.test(file)))
    if(affected.length)throw Object.assign(Error('验收后上游依赖发生变化，请核对后合入。'),{
      conflict:{head,tree:mergedTree,reviewed:tree,upstream:true,details:affected.slice(0,30).join('\n')}
    })
  }
  const commit = git(root, [
    'commit-tree',
    mergedTree,
    '-p',
    head,
    '-m',
    message,
  ])
  if (r.direct) {
    git(root, ['update-ref', 'HEAD', commit, head])
    git(root, ['reset', '-q', 'HEAD', '--', ...scope])
  } else git(root, ['merge', '--ff-only', commit])
  return commit
}
export function undoTaskChanges(root, r, revision) {
  return toggleTaskChanges(root, r, revision, false)
}
export function redoTaskChanges(root, r, revision) {
  return toggleTaskChanges(root, r, revision, true)
}
function toggleTaskChanges(root, r, revision, redo) {
  const merged = r.status === 'merged'
  if (merged && r.pr)
    throw Error('已推回或导出的 PR 改动无法在本地主工作区撤销。')
  const expected = merged ? (r.folder ? r.deliveredTree : r.commit)
    : r.undoTree || r.snapshots?.at(-1)?.tree
  if (!expected || revision !== expected || Boolean(r.restored) !== redo || r.readOnlyDirect ||
      (!merged && r.status !== 'review_ready'))
    throw Error('任务版本已变化或缺少快照，无法更改。')
  const cwd = merged ? root : r.cwd
  const base = merged && !r.folder ? expected + '^' : r.base
  const [from, to] = redo ? [base, expected] : [expected, base]
  if (!merged && workspaceTree(r) !== (redo && !r.folder ? git(cwd, ['rev-parse', base + '^{tree}']) : from))
    throw Error('工作区文件已有变化，已停止操作。')
  if (r.folder) return applyFolder(cwd, r, from, to)
  if (merged || r.direct) {
    if (git(root, ['symbolic-ref', '--short', 'HEAD']) !== r.branch ||
        git(root, ['rev-parse', 'HEAD']) !== (merged ? expected : base))
      throw Error('分支或提交已变化，已停止操作。')
  }
  const paths = git(cwd, ['diff','--no-renames','--name-only','-z',base,expected]).split('\0').filter(Boolean)
  if (!paths.length) throw Error('没有可撤销的改动。')
  const check = ['--literal-pathspecs','diff','--name-only']
  if (git(cwd,[...check,'--cached','HEAD','--',...paths]) ||
      (merged && !redo && git(cwd,[...check,expected,'--',...paths])))
    throw Error('存在暂存或后续编辑，已停止操作。')
  if (merged && redo) {
    // Compare against the pre-commit index, including files deleted by the commit.
    const index = path.join(path.dirname(r.record), 'redo-' + randomUUID())
    const options = {env: {...process.env, GIT_INDEX_FILE: index}}
    try {
      git(cwd, ['read-tree', base], options)
      if (git(cwd, [...check, '--', ...paths], options))
        throw Error('撤销后文件已有变化，已停止恢复。')
    } finally {
      fs.rmSync(index, {force:true})
    }
  }
  const input = git(cwd, ['diff','--binary','--no-ext-diff','--no-textconv','--no-renames',from,to], {encoding:'buffer'}, false)
  git(cwd, ['apply','--whitespace=nowarn','-'], {input})
}
export function removeWorktree(root, r) {
  if (r.readOnlyDirect) return
  const expected = path.join(root, '.agent-runs', 'worktrees', r.id)
  if (r.direct || r.cwd !== expected) throw Error('工作区路径不匹配。')
  if(r.folder){
    if(!/^[a-f0-9-]{36}$/i.test(r.id)||fs.realpathSync(expected)!==expected)throw Error('隔离副本路径异常。')
    return fs.rmSync(expected,{recursive:true})
  }
  for (const name of ['node_modules', '.venv']) {
    const link = path.join(expected, name)
    if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink())
      fs.unlinkSync(link)
  }
  git(root, ['worktree', 'remove', '--force', expected])
}
export function reset(root, r) {
  if (r.readOnlyDirect) return
  const expected = path.join(root, '.agent-runs', 'worktrees', r.id)
  if(r.folder && !r.direct && r.cwd===expected && fs.realpathSync(expected)===expected)return restoreFolder(r)
  if (
    r.direct ||
    r.cwd !== expected ||
    !fs
      .lstatSync(path.join(expected, '.git'), { throwIfNoEntry: false })
      ?.isFile() ||
    fs.realpathSync.native(expected) !== expected ||
    fs.realpathSync.native(git(expected, ['rev-parse', '--show-toplevel'])) !==
      expected
  )
    throw Error('只可重置隔离工作区。')
  const common = fs.realpathSync.native(
    git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
  )
  const worktreeGitDir = fs.realpathSync.native(
    git(expected, ['rev-parse', '--absolute-git-dir']),
  )
  if (path.dirname(worktreeGitDir) !== path.join(common, 'worktrees'))
    throw Error('当前目录不是该仓库的隔离工作区。')
  // Detach first so resetting a worktree cannot move a branch ref.
  git(r.cwd, ['checkout', '--detach', '--force', r.base])
  git(r.cwd, ['clean', '-fdx', '-e', 'node_modules', '-e', '.venv'])
}
