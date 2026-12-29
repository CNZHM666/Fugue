import {testPipeline} from './verification/powershell.mjs'
import {commandSequence,verificationView,precedingTest} from './verification/command-sequence.mjs'
import {suiteCases} from './verification/suites.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {caseId, isEditAction, isTestCmd, stripShellWrapper, tapSummary} from './activity.mjs'

// Recognize only direct Node tests or an npm script with a known file glob.
// These labels are observations, never commands for Fugue to execute.
const fileGlob = /^node --test (["']?)((?:[\w-]+\/)+\*\.(?:spec|test)\.[cm]?js)\1$/
const full = /^npm(?:\.cmd)? (?:run )?test$/
const targets = /^node --test(?: --test-name-pattern(?:=| )(?:"[^"$;\r\n]+"|'[^';\r\n]+'|[\w.-]+))? ([\w./-]+(?: [\w./-]+)*)$/u
const logTarget = /^(.*?)\s+\*?>\s*["']?([\w./$-]+\.log)["']?(?:\s+2>&1)?$/i
const scratch = /^\$(\w+)\s*=\s*Join-Path\s+\(Get-Location\)\s+['"]?([\w./-]+)['"]?$/i
// Match only direct commands and a local redirect. Shell setup and environment
// changes are opaque: never reconstruct, normalize away, or execute a script.
export function testSpec(label) {
  const body=stripShellWrapper(label).trim()
  if(/[\r\n]/.test(body))return
  const pipeline=testPipeline(body)
  if(pipeline?.log){
    const spec=testSpec(pipeline.command)
    if(spec&&!spec.log)return {...spec,log:pipeline.log}
    return
  }
  const parts=body.split(/\s*;\s*/)
  if(/^exit \$LASTEXITCODE$/i.test(parts.at(-1)))parts.pop()
  const raw=parts.pop()||''
  const redirect=raw.match(logTarget)
  let log=redirect?.[2]
  if(parts.length){
    const init=parts.shift().match(scratch)
    if(!init||!log?.startsWith('$'+init[1]+'/'))return
    if(parts.length===1&&parts[0].replace(' -Path ',' ')==='New-Item -ItemType Directory -Force $'+init[1]+' | Out-Null')parts.pop()
    if(parts.length)return
    log=init[2]+log.slice(init[1].length+1)
  }
  if(log&&!/^(?:\.?[\w-]+\/)*[\w.-]+\.log$/.test(log))return
  const cmd=(redirect?redirect[1]:raw).replace(/\\+/g,'/').replace(/ \.\//g,' ').replace(/^(node --test) --test-concurrency(?:=| )[1-9]\d*\b/,'$1')
  const glob=cmd.match(fileGlob)?.[2]
  if(glob||cmd==='node --test')return {cmd,glob,log}
  const files=cmd.match(targets)?.[1].split(' ')||
    cmd.match(/^node --test ([\w./-]+) --test-name-pattern(?:=| )(?:"[^"$;\r\n]+"|'[^';\r\n]+'|[\w.-]+)$/)?.[1].split(' ')
  if(!full.test(cmd)&&!files?.every(f=>/^(?:[\w-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?js$/.test(f)))return
  return {cmd:files?cmd:'npm test',files,log}
}

function localFile(cwd, rel, max) {
  let file = cwd
  // Never follow symlinks, junctions, hard links, or paths outside this job.
  for (const part of rel.split('/')) {
    if (!part || part === '.' || part === '..' || part.toLowerCase() === '.git') return
    file = path.join(file, part)
    if (fs.lstatSync(file).isSymbolicLink()) return
  }
  const st = fs.statSync(file)
  if (!st.isFile() || st.nlink !== 1 || st.size > max) return
  return {file, st}
}

export function decodeLog(buffer){
  return buffer.toString(buffer[0]===255&&buffer[1]===254?'utf16le':'utf8').replace(/^\uFEFF/,'')
}

export function testManifest(cwd,spec){
  const pkg=fs.existsSync(path.join(cwd,'package.json'))&&localFile(cwd,'package.json',512*1024)
  const source=pkg?fs.readFileSync(pkg.file,'utf8'):''
  let files=spec.files,glob=spec.glob
  if(!files){
    let cmd=spec.cmd
    if(cmd==='npm test'){
      const scripts=source&&JSON.parse(source).scripts
      if(!scripts||scripts.pretest||scripts.posttest||typeof scripts.test!=='string')return
      cmd=scripts.test.replace(/^(node --test) --test-concurrency(?:=| )[1-9]\d*\b/,'$1')
      glob=cmd.match(fileGlob)?.[2]
    }
    if(cmd==='node --test'){
      // Only attribute files in known default discovery locations. Never
      // walk an arbitrary repository or follow a link to build evidence.
      glob='node --test'
      files=[]
      for(const dir of ['','test','tests']){
        const folder=path.join(cwd,dir)
        const stat=fs.lstatSync(folder,{throwIfNoEntry:false})
        if(!stat?.isDirectory()||stat.isSymbolicLink())continue
        for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
          if(!entry.isFile()||entry.name.startsWith('.'))continue
          if(/(?:^test|^test-.+|[._-]test)\.[cm]?js$/.test(entry.name)||dir==='test'&&/\.[cm]?js$/.test(entry.name))
            files.push(path.posix.join(dir,entry.name))
        }
      }
    }else{
      if(!glob)return
      const dir=path.posix.dirname(glob)
      let folder=cwd
      for(const part of dir.split('/')){
        folder=path.join(folder,part)
        if(fs.lstatSync(folder).isSymbolicLink())return
      }
      files=fs.readdirSync(folder).filter(f=>!f.startsWith('.')&&f.endsWith(glob.split('*')[1])).map(f=>dir+'/'+f)
    }
  }
  if(!files.length||files.length>4096)return
  const hashes={},alternateEndings={}
  let bytes=0
  for(const f of files){
    const target=localFile(cwd,f,4*1024*1024)
    if(!target||(bytes+=target.st.size)>64*1024*1024)return
    const data=fs.readFileSync(target.file)
    hashes[f]=caseId(data)
    // Compare exact bytes except for the last LF vs CRLF. Never trim the
    // source, normalize interior newlines, or discard an extra blank line.
    if(data.at(-1)===10){
      const crlf=data.at(-2)===13
      alternateEndings[f]=caseId(Buffer.concat([data.subarray(0,crlf?-2:-1),Buffer.from(crlf?'\n':'\r\n')]))
    }
  }
  return {command:spec.cmd,files:spec.files,glob,hashes,alternateEndings,config:caseId(source),directory:fs.realpathSync(cwd)}
}

// A pipeline is only a signal to repeat the underlying suite. Never use its
// output as positive evidence, or execute any part of the observed command.
function filteredFailure(action){
  if(action.env)return
  const body=stripShellWrapper(action.label).replace(/\s+2>&1\s*\|/,' |')
  const at=body.indexOf('|')
  if(at<1||/[;&\x60$<>\r\n]/.test(body)||body[at+1]==='|')return
  const spec=testSpec(body.slice(0,at).trim())
  if(!spec||spec.log||spec.cmd.includes('--test-name-pattern'))return
  const output=action.output||''
  const rows=[...output.matchAll(/^(?:not )?ok (\d+) - ([^\r\n]+)/gm)]
  const pass=output.match(/^# pass (\d+)/m),fail=output.match(/^# fail (\d+)/m)
  if(action.status!=='failed'&&(Number(fail?.[1])>0||/^not ok \d+/m.test(output)))action.status='failed'
  return {spec,total:pass&&fail?Number(pass[1])+Number(fail[1]):Math.max(rows.length,1),
    ids:rows.map(r=>caseId(r[2]))}
}

function coversFiltered(a,b){
  const f=a.filtered,s=b.suite,ids=completeCases(b.tap)
  if(!f||!s||a.env||b.env||b.unproven||b.status!=='done'||b.exitCode!==0||b.tap?.fail!==0||
     !ids||ids.length<f.total||!includesCases(ids,f.ids)||f.directory!==s.directory||
     f.config!==s.config||s.command.includes('--test-name-pattern'))return false
  const files=Object.keys(f.hashes)
  return files.length>0&&files.every(file=>s.hashes[file])
}

// Resolve only local paths at observation time. Never read a different
// workspace just because a tool supplied an absolute cwd.
export function observeTestResult(root,action,start,now=Date.now()){
  if(!root||action?.kind!=='命令'||!['done','failed'].includes(action.status)||
      !/(?:node --test|npm(?:\.cmd)? (?:run )?test)\b/.test(action.label))return
  try{
    const direct=testSpec(action.label)
    const sequence=!direct&&commandSequence(action,testSpec)
    if(sequence?.summaries){action.sequence=sequence;return}
    const filtered=!direct&&!sequence&&filteredFailure(action)
    const spec=filtered?.spec||direct||sequence?.spec
    if(!spec){
      if(action.tap&&!action.tap.fail){
        action.unproven=true
        if(action.status==='failed')action.sequence={uncertain:true}
      }
      return
    }
    if(sequence){
      const {spec:_,...record}=sequence
      action.sequence=record
      if(!completeCases(action.tap)||!Number.isInteger(action.exitCode)||
         !sequence.tail&&!action.tap.fail&&action.exitCode!==0){
        action.unproven=true
        if(!action.tap.fail)action.sequence={uncertain:true}
        return
      }
    }
    action.unproven=true
    const cwd=path.resolve(root,action.cwd||'.')
    const rel=path.relative(path.resolve(root),cwd)
    if(rel.startsWith('..')||path.isAbsolute(rel))return
    let dir=root
    if(rel)for(const part of rel.split(path.sep)){
      dir=path.join(dir,part)
      if(fs.lstatSync(dir).isSymbolicLink())return
    }
    if(filtered){
      const suite=testManifest(cwd,spec)
      if(suite)action.filtered={...suite,ids:filtered.ids,total:filtered.total}
      return
    }
    if(spec.log){
      const begin=start??(action.durationMs>0?now-action.durationMs:undefined)
      if(!Number.isFinite(begin))return
      const report=localFile(cwd,spec.log,8*1024*1024)
      if(!report||report.st.mtimeMs<Math.floor(begin)||report.st.mtimeMs>now+1000)return
      const tap=tapSummary(decodeLog(fs.readFileSync(report.file)))
      if(!tap)return
      action.tap=tap
      action.output=['tests','pass','fail','skipped','cancelled','todo']
        .filter(k=>Number.isInteger(tap[k])).map(k=>'# '+k+' '+tap[k]).join('\n')
    }
    const suite=testManifest(cwd,spec)
    // npm may legitimately run a different test framework.
    if(!sequence&&!suite&&!spec.files&&!spec.log&&(!action.tap||completeCases(action.tap))){delete action.unproven;return}
    if(!suite||!action.tap)return
    action.suite=suite
    delete action.unproven
  }catch{/* Absent, unreadable or stale proof cannot supersede a failure. */}
}

export function completeCases(tap){
  if(!tap?.tests||tap.incomplete||tap.tests!==tap.pass+tap.fail||
    tap.cancelled!==0||tap.skipped!==0||tap.todo!==0)return
  const names=[...(tap.cases||[]),...(tap.failed||[])]
  if(!tap.ids&&(names.some(n=>!n||n.length>=100)||(tap.failed?.length||0)!==tap.fail))return
  const ids=tap.ids||names.map(caseId)
  if(ids.length===tap.tests)return ids
}
export function includesCases(current,prior){
  if(!current||!prior||current.length<prior.length)return false
  const counts=new Map()
  for(const id of current)counts.set(id,(counts.get(id)||0)+1)
  for(const id of prior){
    if(!counts.get(id))return false
    counts.set(id,counts.get(id)-1)
  }
  return true
}

export function sameTestFile(a,b,f){
  return !!a?.hashes?.[f]&&!!b?.hashes?.[f]&&(a.hashes[f]===b.hashes[f]||
    a.hashes[f]===b.alternateEndings?.[f]&&(!a.alternateEndings||a.alternateEndings[f]===b.hashes[f]))
}

// Snapshot once per batch of successful tests. Only a comparison of the
// actual workspace trees may neutralize a later edit in that same turn.
export function testCheckpoint(turn,action,previous,snapshot){
  if(!action.suite||action.unproven||action.tap?.fail!==0||!completeCases(action.tap)||
     action.status!=='done'||action.exitCode!==0||turn.permissionDenied)return previous
  const events=turn.activities||[],index=events.indexOf(action)
  if(index<0)return previous
  if(previous&&index>previous.index&&!events.slice(previous.index+1,index+1).some(isEditAction))
    return {index,tree:previous.tree,suites:[...previous.suites,action.suite]}
  try{return {index,tree:snapshot(),suites:[action.suite]}}catch{return}
}

export function reconcileEndings(root,turn,checkpoint,compare){
  if(!checkpoint?.tree||!turn.tree||turn.exitCode!==0||turn.permissionDenied||turn.evidenceOverflow)return
  const edits=turn.activities.slice(checkpoint.index+1).filter(isEditAction)
  if(!edits.length||edits.some(a=>a.kind==='命令'&&(isTestCmd(a.label)||a.tap)))return
  try{
    const directory=fs.realpathSync(root)
    const before=checkpoint.suites.filter(s=>s.directory===directory&&s.alternateEndings)
    if(!before.length)return
    const changed=checkpoint.tree===turn.tree?[]:compare(checkpoint.tree,turn.tree)
    if(!Array.isArray(changed)||changed.some(f=>!before.some(s=>s.alternateEndings[f])))return
    const names=[...new Set(before.flatMap(s=>Object.keys(s.hashes)))]
    const now=testManifest(root,{files:names})
    if(!now||before.some(s=>s.config!==now.config||Object.keys(s.hashes).some(f=>!sameTestFile(s,now,f))))return
    const endings=names.filter(f=>before.some(s=>s.hashes[f]&&s.hashes[f]!==now.hashes[f]))
    if(!endings.length||changed.some(f=>!endings.includes(f)))return
    for(const edit of edits)edit.neutralTree=turn.tree
    turn.testLineEndings=endings
  }catch{/* Keep the normal post-edit verification requirement. */}
}

export function provesCoverage(previous,next){
  const a=previous.suite,b=next.suite
  if(!a?.hashes||!b?.hashes||!a.directory||!a.config||a.config!==b.config||a.directory!==b.directory||
    previous.unproven||next.unproven||next.status!=='done'||next.exitCode!==0||next.tap?.fail!==0)return false
  if(previous.status==='failed'?(previous.exitCode!==1||!previous.tap?.fail):previous.exitCode!==0)return false
  if(a.glob&&a.glob!==b.glob||a.command!==b.command&&b.command.includes('--test-name-pattern'))return false
  const original=Object.keys(a.hashes)
  if(!original.length||!original.every(f=>sameTestFile(a,b,f)))return false
  if(!includesCases(completeCases(next.tap),completeCases(previous.tap)))return false
  if(previous.owned&&!includesCases(next.owned,previous.owned))return false
  return true
}

// Compare across turns using the same identity and multiset as same-turn
// retries. Keep each original failure until the final tree covers it.
// Older snapshots retained filtered PowerShell output, but omitted the
// manifest. Only recover the last matching log on the original, current tree.
// Retain all history on disk. No model-provided command is executed here.
function recoverLog(turn,tree,root){
  if(!root||turn.role!=='work'||!tree||turn.tree!==tree||turn.cwd!==root||
     !turn.checkScope||turn.exitCode!==0||turn.permissionDenied||turn.evidenceOverflow||
     !Number.isFinite(turn.time)||!Number.isFinite(turn.end)||turn.end<turn.time)return turn
  const events=turn.activities||[]
  const index=events.findLastIndex(a=>a.kind==='命令'&&isTestCmd(a.label))
  const a=events[index]
  if(!a||a.suite||a.filtered||a.unproven||a.env||a.cwd!==root||a.status!=='done'||a.exitCode!==0||
     index<=events.findLastIndex(isEditAction)||!testPipeline(stripShellWrapper(a.label))?.log)return turn
  const pass=a.output?.match(/^# pass (\d+)\s*$/m)
  if(!pass||!/^# fail 0\s*$/m.test(a.output))return turn
  const copy={...a}
  observeTestResult(root,copy,turn.time,turn.end)
  if(!copy.suite||!completeCases(copy.tap)||copy.tap.pass!==+pass[1]||copy.tap.fail!==0)return turn
  copy.recoveredLog=true
  return {...turn,activities:events.with(index,copy)}
}

// Pre-edit filtered readbacks describe intermediate versions. A larger
// complete TAP on the final tree can replace them as file-level evidence,
// never as proof that an earlier assertion itself was preserved.
function earlierProbe(a,b){
  if(!b.recoveredLog||a.kind!=='命令'||!a.label||a.status!=='done'||a.exitCode!==0||a.env||a.suite||a.filtered)return false
  const body=stripShellWrapper(a.label)
  const pipeline=testPipeline(body)
  let cmd=pipeline?.log&&pipeline.command
  if(!cmd&&completeCases(a.tap)&&!a.tap.fail)cmd=precedingTest(a.label)
  const spec=cmd&&testSpec(cmd)
  if(!spec?.files||!spec.files.every(f=>Object.hasOwn(b.suite.hashes,f)))return false
  if(a.tap)return includesCases(completeCases(b.tap),completeCases(a.tap))
  const counts=a.output?.match(/^# pass (\d+)\s+^# fail (\d+)\s*$/m)
  return !!counts&&+counts[1]+ +counts[2]<b.tap.pass&&spec.files.length<Object.keys(b.suite.hashes).length
}

function coversCommand(a,b){
  if(!provesCoverage(a,b))return false
  if(b.suite.glob||a.suite.command===b.suite.command)return true
  // Different literal file lists must agree with the recorded manifests.
  // Extra files must contribute actual tests, not just file-level TAP entries.
  if(a.suite.command.includes('--test-name-pattern'))return false
  const before=testSpec(a.label),after=testSpec(b.label)
  if(!before?.files||!after?.files||before.cmd!==a.suite.command||after.cmd!==b.suite.command)return false
  const ids=completeCases(b.tap)
  if(new Set(ids).size!==ids.length||after.files.some(f=>ids.includes(caseId(f))))return false
  if(after.files.length>before.files.length&&b.tap.tests<=a.tap.tests)return false
  return before.files.every(f=>after.files.includes(f))
}

export function coveredByFullSuite(turns,tree,lastEdit){
  const covered=new Set(),passed=[],suites=[]
  for(let k=turns.length-1;k>=0;k--){
    const t=turns[k]
    if(t.role!=='work'||!tree||!t.checkScope||t.exitCode!==0||t.permissionDenied||t.adjustment?.testRepair)continue
    const events=t.activities||[]
    const edit=events.findLastIndex(lastEdit)
    for(let i=events.length-1;i>=0;i--){
      const a=events[i]
      const suite=a.suite||a.filtered
      const scope=JSON.stringify([t.checkScope,a.cwd??t.cwd,a.env??t.env,t.envScope,t.launchEnv])
      if(!suite){
        if(i<edit&&passed.some(p=>p.t===t&&p.scope===scope&&earlierProbe(a,p.a))){covered.add(a);continue}
        const other=suiteCases(a)
        if(!other)continue
        if(other.subset&&suites.some(p=>p.scope===scope&&p.family===other.family&&includesCases(p.ids,other.ids)))covered.add(a)
        if(!other.subset&&a.status==='done'&&t.tree===tree&&i>edit)suites.push({...other,scope})
        continue
      }
      if(t.deleted?.some(f=>Object.hasOwn(suite.hashes||{},f)))continue
      if(!t.native&&(a.status!=='done'||a.filtered||t.tree!==tree||i<edit||a.suite?.command.includes('--test-name-pattern'))&&passed.some(p=>p.scope===scope&&(a.filtered?coversFiltered(a,p.a):coversCommand(a,p.a))))covered.add(a)
      if(a.suite&&t.tree===tree&&i>=edit&&a.status==='done'&&a.exitCode===0)passed.push({a,scope,t})
    }
  }
  return covered
}

export function evidenceTurns(run){
  const start=run?.budgetStart||0
  return (run?.snapshots||[]).slice(start).map((t,i)=>i+start<(run.proofStart||0)?{...t,tree:undefined}:t)
    .filter(t=>{
      const step=run.steps?.[t.index]
      const version=step?.verificationVersion??(run.verificationGoal&&step?.goal!==run.verificationGoal?1:run.verificationVersion)
      return !t.cancelledReview&&t.phase!=='discussion'&&(t.goalVersion||1)>=(version||1)
    })
}

// Build a read-only verification view, never a synthetic model message.
// A native rerun may supplement a CLI observation only with a matching
// launch environment, workspace and original command or verified superset.
export function verificationHistory(run,tree){
  const turns=verificationView(evidenceTurns(run).map(t=>recoverLog(t,tree,run.cwd))),nc=run?.nativeChecks
  if(!tree||!nc?.ok||nc.tree!==tree||nc.treeChanged||nc.pending?.length||nc.goalVersion!==run.goalVersion||
      !nc.results?.length||nc.total!==nc.results.length||nc.results.some(r=>!r.ok||r.incomplete))return turns
  const additional=[]
  for(const result of nc.results||[]){
    if(!result.ok||!result.envHash||result.exitCode!==0||result.runId!==run.id||
       result.beforeTree!==tree||result.afterTree!==tree||run.cwd&&result.cwd!==run.cwd)continue
    const {suite,tap,owned}=result
    const action={kind:'命令',label:result.command,status:'done',exitCode:0,suite,tap,owned,cwd:result.cwd}
    const ids=completeCases(tap)
    const attributable=suite&&ids&&tap.fail===0&&ids.length===owned?.length
    const matches=turns.filter(t=>t.role==='work'&&t.checkScope&&t.launchEnv===result.envHash&&
      !t.env&&!t.permissionDenied&&t.exitCode===0&&(t.index===result.step||result.step==null&&run.steps?.length===1)&&
      t.activities?.some(a=>!a.env&&(a.cwd??t.cwd)===result.cwd&&
        (attributable&&(a.filtered?coversFiltered(a,action):provesCoverage(a,action))||
         !a.filtered&&!a.suite&&!a.unproven&&stripShellWrapper(a.label)===result.command)))
    // An approved check can also satisfy an explicit command never run by the CLI.
    const declared=run.steps?.some(s=>s.contract?.commands?.includes(result.command))
    if(!matches.length&&declared)matches.push({index:result.step,checkScope:'native'})
    for(const t of matches)additional.push({native:true,role:'work',index:t.index,tree,cwd:result.cwd,
      exitCode:0,goalVersion:run.goalVersion,checkScope:t.checkScope,launchEnv:result.envHash,
      envScope:t.envScope,activities:[action]})
  }
  return [...turns,...additional]
}
