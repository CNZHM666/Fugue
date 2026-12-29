import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { defaultHome } from './preferences.mjs'
import { workspaceTree } from './git.mjs'

import {caseId,tapSummary,testEnvironmentId,stripShellWrapper} from './activity.mjs'
import {reviewProof} from './task-goal.mjs'
import {verificationHistory,sameTestFile,completeCases,testSpec,testManifest,includesCases} from './test-evidence.mjs'
import {checkConflict,failedChecks,currentChecks} from './handoff.mjs'
import {stopProcessGroup} from './process-tree.mjs'

function reporterResult(raw,overflow){
  const ids=[],owned=[],failed=[],cases=[]
  let counts,incomplete=overflow
  for(const line of raw.split(/\r?\n/)){
    try{
      if(line.startsWith('# fugue-counts ')){
        if(counts)incomplete=true
        counts=JSON.parse(line.slice(15))
      }
      if(!line.startsWith('# fugue-case '))continue
      const [file,names,nesting,state,type]=JSON.parse(Buffer.from(line.slice(13),'base64').toString())
      if(type==='suite')continue
      if(type==='empty'||!file||!names.length||ids.length>=32768){incomplete=true;continue}
      const name=names.at(-1)
      ids.push(caseId(name))
      owned.push(caseId(JSON.stringify([file,names,nesting])))
      const list=state==='fail'?failed:cases
      if(list.length<200)list.push(name.slice(0,100))
    }catch{incomplete=true}
  }
  const {tests,passed:pass,failed:fail,skipped,cancelled,todo}=counts||{}
  return {owned,tap:{tests,pass,fail,skipped,cancelled,todo,failed,cases,ids,incomplete:incomplete||tests!==ids.length}}
}

function commandCounts(command,text){
  if(/\bpytest\b/.test(command)){
    const summary=text.split(/\r?\n/).findLast(s=>/\d+ (passed|failed|skipped|errors?)\b/.test(s))
    if(summary)return Object.fromEntries([...summary.matchAll(/(\d+) (passed|failed|skipped|errors?)\b/g)].map(m=>[m[2],+m[1]]))
  }
  if(/\bcargo test\b/.test(command)){
    const rows=[...text.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/g)]
    if(rows.length)return {passed:rows.reduce((s,m)=>s+Number(m[1]),0),failed:rows.reduce((s,m)=>s+Number(m[2]),0),skipped:rows.reduce((s,m)=>s+Number(m[3]),0)}
  }
  if(/\bgo test\b/.test(command))return {packages:text.match(/^ok\s+/gm)?.length||0,failed:text.match(/^FAIL\s+/gm)?.length||0}
}

const MAX_CHECKS = 10
const MAX_OUTPUT = 6000
const DEFAULT_TIMEOUT_SEC = 300

function projectKey(root) {
  let real = String(root || '')
  try { real = fs.realpathSync(real) } catch {}
  return createHash('sha256').update(real.toLowerCase()).digest('hex').slice(0, 24)
}

function storeFile(home = defaultHome()) {
  return path.join(home, 'project-checks.json')
}

function readAll(home = defaultHome()) {
  const file = storeFile(home)
  try {
    if (!fs.existsSync(file)) return {}
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeAll(home, data) {
  fs.mkdirSync(home, { recursive: true })
  const file = storeFile(home)
  const tmp = file + '.' + randomUUID().slice(0, 8) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
  fs.renameSync(tmp, file)
}

export function sanitizeCheckItem(raw) {
  if (!raw || typeof raw !== 'object') return null
  const command = String(raw.command || '').replace(/[\r\n]+/g, ' ').trim()
  if (!command || command.length > 300) return null
  const name = String(raw.name || command).replace(/[\r\n]+/g, ' ').trim().slice(0, 80) || command.slice(0, 80)
  const rawId = typeof raw.id === 'string' ? raw.id.trim() : ''
  const id = /^[\w-]{4,48}$/.test(rawId) ? rawId : 'chk_' + createHash('sha256').update(command).digest('hex').slice(0, 12)
  const timeoutSec = Math.max(10, Math.min(900, Number.isFinite(Number(raw.timeoutSec)) ? Math.round(Number(raw.timeoutSec)) : DEFAULT_TIMEOUT_SEC))
  return {
    id,
    name,
    command,
    enabled: raw.enabled !== false,
    timeoutSec,
    approvedAt: Number.isFinite(raw.approvedAt) ? raw.approvedAt : Date.now(),
  }
}

export function readProjectChecks(root, home = defaultHome()) {
  if (!root) return []
  const db = readAll(home)
  const entry = db[projectKey(root)]
  if (!Array.isArray(entry?.checks)) return []
  return entry.checks.map(sanitizeCheckItem).filter(Boolean).slice(0, MAX_CHECKS)
}

export function saveProjectChecks(root, checks, home = defaultHome()) {
  if (!root) throw Error('请指定项目路径。')
  if (!Array.isArray(checks)) throw Error('检查配置格式无效。')
  const seen = new Set()
  const clean = []
  for (const item of checks) {
    const c = sanitizeCheckItem(item)
    if (!c || seen.has(c.id)) continue
    seen.add(c.id)
    clean.push(c)
    if (clean.length >= MAX_CHECKS) break
  }
  const db = readAll(home)
  db[projectKey(root)] = {
    root: String(root),
    updated: Date.now(),
    checks: clean,
  }
  writeAll(home, db)
  return clean
}

// Read-only suggestion scan. Never auto-approved or executed without explicit host confirmation.
export function detectProjectChecks(root) {
  if (!root || !fs.existsSync(root)) return []
  const suggestions = []
  const add = (name, command) => {
    if (suggestions.some((s) => s.command === command)) return
    suggestions.push({
      id: 'chk_' + createHash('sha256').update(command).digest('hex').slice(0, 12),
      name,
      command,
      enabled: true,
      timeoutSec: DEFAULT_TIMEOUT_SEC,
      suggested: true,
    })
  }
  try {
    const pkgPath = path.join(root, 'package.json')
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
      const pm = fs.existsSync(path.join(root, 'pnpm-lock.yaml'))
        ? 'pnpm'
        : fs.existsSync(path.join(root, 'yarn.lock'))
          ? 'yarn'
          : 'npm'
      const runCmd = (key) => (key === 'test' && pm === 'npm' ? 'npm test' : pm === 'npm' ? `npm run ${key}` : `${pm} ${key}`)
      const order = [
        ['typecheck', '类型检查'],
        ['check', '项目检查'],
        ['lint', '代码规范检查'],
        ['test', '自动化测试'],
        ['build', '构建检查'],
      ]
      for (const [key, label] of order) {
        if (typeof scripts[key] === 'string' && scripts[key].trim() && !/no test specified/i.test(scripts[key])) {
          add(label, runCmd(key))
        }
      }
    }
  } catch {}
  try {
    if (fs.existsSync(path.join(root, 'Cargo.toml'))) add('Cargo 测试', 'cargo test')
    if (fs.existsSync(path.join(root, 'go.mod'))) add('Go 测试', 'go test ./...')
    if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'pytest.ini'))) {
      add('Pytest 测试', 'pytest')
    }
  } catch {}
  return suggestions.slice(0, MAX_CHECKS)
}

function cleanEnv() {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(?:FUGUE_|NODE_TEST_CONTEXT$|ELECTRON_RUN_AS_NODE$)/i.test(k)) continue
    env[k] = v
  }
  return env
}

function runOneCommand(command, cwd, timeoutSec = DEFAULT_TIMEOUT_SEC, signal) {
  return new Promise((resolve) => {
    const started = Date.now()
    const isWin = process.platform === 'win32'
    const exe = isWin
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : '/bin/sh'
    const args = isWin
      ? ['-NoLogo', '-NoProfile', '-Command', `${command}; if ($LASTEXITCODE -ne $null) { exit $LASTEXITCODE }`]
      : ['-c', command]
    let output = '', proof='',overflow=false
    const env=cleanEnv()
    const spec=testSpec(command)
    let suite
    try{if(spec&&!spec.log)suite=testManifest(cwd,spec)}catch{}
    const node=!!suite||/^node --test(?: |$)/.test(command)
    const envHash=testEnvironmentId(env)
    if(node)env.NODE_OPTIONS=[env.NODE_OPTIONS,'--test-reporter='+new URL('./check-reporter.mjs',import.meta.url).href].filter(Boolean).join(' ')
    const collect=chunk=>{
      if(proof.length+chunk.length<=16*1024*1024)proof+=chunk
      else overflow=true
      append(chunk)
    }
    let timedOut = false
    let settled = false
    const append = (chunk) => {
      output += String(chunk || '')
      if (output.length > MAX_OUTPUT * 2) output = output.slice(-MAX_OUTPUT)
    }
    const child = spawn(exe, args, { cwd, env, detached: !isWin, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const finish = (exitCode) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      const trimmed = output.trim()
      const outputTail = trimmed.length > MAX_OUTPUT ? '…' + trimmed.slice(-(MAX_OUTPUT - 1)) : trimmed
      const data=node?reporterResult(proof,overflow):{tap:tapSummary(proof)}
      const counts=commandCounts(command,proof)
      const incomplete=!!((data.tap||node)&&(!completeCases(data.tap)||overflow||data.tap.fail)||
        counts&&(counts.failed||counts.error||counts.errors||counts.skipped||!(counts.passed||counts.packages))||
        /\b(?:pytest|cargo test|go test)\b/.test(command)&&(!counts||overflow))
      resolve({
        ok: !timedOut && exitCode === 0&&!incomplete,
        ...data,counts,suite,envHash,incomplete,
        exitCode: Number.isInteger(exitCode) ? exitCode : -1,
        durationMs: Math.max(0, Date.now() - started),
        timedOut,
        outputTail,
      })
    }
    const killTree = () => {
      try {
        if (isWin && child.pid) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        } else {
          stopProcessGroup(child)
        }
      } catch {}
    }
    const onAbort = () => {
      timedOut = true
      killTree()
    }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree()
    }, Math.max(10, timeoutSec) * 1000)
    timer.unref?.()
    child.stdout?.setEncoding('utf8').on('data',collect)
    child.stderr?.setEncoding('utf8').on('data',append)
    child.on('error', (err) => {
      append('\n' + (err?.message || String(err)))
      finish(-1)
    })
    child.on('close', (code) => finish(code))
  })
}

export async function runNativeChecks(root, run, { checkIds, home = defaultHome(), signal, runner = runOneCommand } = {}) {
  const approved = readProjectChecks(root, home)
  if (!approved.length) {
    throw Error('当前项目尚未配置已批准的检查命令。请在本机项目设置中确认检查命令后再运行。')
  }
  let selected
  if (Array.isArray(checkIds) && checkIds.length) {
    const byId = new Map(approved.map((c) => [c.id, c]))
    selected = []
    for (const id of [...new Set(checkIds)]) {
      const item = byId.get(id)
      if (!item) throw Error('包含未在本机批准的检查项，已拒绝执行。')
      selected.push(item)
    }
  } else {
    selected = approved.filter((c) => c.enabled !== false)
  }
  if (!selected.length) throw Error('当前项目没有已启用的检查命令。')
  const cwd = run?.cwd || root
  if (!cwd || !fs.existsSync(cwd)) throw Error('任务工作区不可用，无法运行检查。')

  const startedAt = Date.now()
  const safeTree = () => {
    if (!run?.cwd || !run?.record) return ''
    try { return workspaceTree(run) || '' } catch { return '' }
  }
  const beforeTree = safeTree()
  const results = []
  for (const item of selected) {
    if(signal?.aborted)throw Error('检查已取消。')
    const startTree=safeTree()
    const res = await runner(item.command, cwd, item.timeoutSec, signal)
    if(res.ok&&(res.timedOut||res.exitCode!==0||res.tap&&(!completeCases(res.tap)||res.tap.fail)))res.ok=false
    results.push({
      id: item.id,
      name: item.name,
      command: item.command,
      ...res, cwd, runId:run?.id, step:run?.index, beforeTree:startTree, afterTree:safeTree(),
    })
  }
  const afterTree = safeTree()
  const treeChanged = !!((run?.record&&!afterTree)||beforeTree !== afterTree||results.some(r=>r.beforeTree!==beforeTree||r.afterTree!==afterTree))
  const passed = results.filter((r) => r.ok).length
  const failed = results.length - passed
  const previous=run?.nativeChecks?.goalVersion===run?.goalVersion?run?.nativeChecks:undefined
  const pending=[...(previous?.pending||previous?.results?.filter(r=>!r.ok)||run?.pendingChecks||[])]
  for(const r of results){
    if(!r.ok){
      pending.push({command:r.command,cwd,envHash:r.envHash,owned:r.owned,tap:r.tap,suite:r.suite})
      continue
    }
    if(treeChanged)continue
    for(let i=pending.length-1;i>=0;i--){
      const p=pending[i]
      if(p.cwd!==cwd||p.envHash!==r.envHash)continue
      if(p.command!==r.command&&(!r.suite?.glob||!p.owned?.length||!p.suite||p.suite.config!==r.suite.config))continue
      if(p.suite&&Object.keys(p.suite.hashes).some(file=>!sameTestFile(p.suite,r.suite,file)))continue
      if(p.owned?.length&&!includesCases(r.owned,p.owned))continue
      if(p.tap?.fail&&!includesCases(completeCases(r.tap),completeCases(p.tap)))continue
      pending.splice(i,1)
    }
  }
  return {
    ranAt: Date.now(),
    goalVersion:run?.goalVersion,
    durationMs: Math.max(0, Date.now() - startedAt),
    tree: afterTree || beforeTree || '',
    treeChanged,
    pending,beforeTree,afterTree,
    ok: failed === 0 && !treeChanged&&!pending.length,
    passed,
    failed,
    total: results.length,
    results,
  }
}

export const VERIFICATION_STATES = {
  passed: { state: 'passed', icon: '🟢', label: '验证通过' },
  unverified: { state: 'unverified', icon: '🟡', label: '待验证' },
  failed: { state: 'failed', icon: '🔴', label: '验证失败' },
  needs_review: { state: 'needs_review', icon: '🔵', label: '待复核' },
}

// Unified 4-state verification view for desktop, mobile, and delivery ledger.
export function evaluateVerificationState(run, { currentTree = '', approvedChecks = [] } = {}) {
  const tree = currentTree || run?.undoTree || run?.reviewTree || run?.localEvidence?.tree || run?.snapshots?.at(-1)?.tree || ''
  const turns=verificationHistory(run,tree)
  const result=assessVerification(run,tree,turns,approvedChecks)
  const reviewer=run?.steps?.at(-1)
  const skipped=reviewer?.ephemeral&&reviewer.cancelledAt&&reviewProof(run,tree)==='skipped'
  if(skipped&&result.state!=='failed'){
    Object.assign(result,VERIFICATION_STATES.unverified)
    result.detail='已取消独立复核，可直接审阅并交付。'
  }
  if(tree&&!run?.deliveryResult&&['unverified','failed'].includes(result.state)){
    result.canAcknowledge=true
  }
  const pending=new Map(),scripts=[]
  for(const t of turns){
    if(t.tree!==tree)continue
    for(const a of t.activities||[]){
      if(a.kind!=='命令')continue
      if(a.fromTap||a.scriptExitCode!=null){
        scripts.push({command:a.fromTap?a.label:'组合命令',passed:a.tap?.pass,total:a.tap?.tests,
          scriptExitCode:a.scriptExitCode,attributed:!!a.fromTap,checks:a.scriptChecks})
      }
      const label=stripShellWrapper(a.label)
      const key=JSON.stringify([label,t.checkScope,a.cwd??t.cwd,a.env??t.env])
      if(a.scriptTail&&a.status==='failed')pending.set(key,{command:label,scriptExitCode:a.exitCode})
      if(a.status==='done'&&a.exitCode===0&&!t.permissionDenied)pending.delete(key)
    }
  }
  if(scripts.length)result.scripts=scripts
  if(pending.size){
    result.otherFailures=[...pending.values()]
    const suite=scripts.findLast(s=>s.attributed&&s.passed===s.total&&s.checks?.some(c=>c.status==='failed'))
    if(result.state==='passed'&&suite)result.detail+=' · '+suite.command+' '+suite.passed+'/'+suite.total
    result.detail+='\n'+result.otherFailures.map(x=>x.command+' 未通过（脚本退出码 '+x.scriptExitCode+'）').join('\n')
  }
  if(result.state==='unverified'&&scripts.some(s=>!s.attributed))
    result.detail+='\n无法确认组合命令中哪一步失败，请分别运行测试和后续检查。'
  return result
}

function assessVerification(run,tree,turns,approvedChecks){
  const hasApprovedChecks = Array.isArray(approvedChecks) && approvedChecks.some((c) => c.enabled !== false)
  const nc = run?.nativeChecks
  const ncCurrent = !!(nc && nc.goalVersion===run?.goalVersion && (tree ? nc.tree === tree : !nc.tree))
  const reviewer = run?.steps?.at(-1)?.review ? run.steps.at(-1) : null
  const proof=reviewProof(run,tree)
  const approvedReview=proof==='approved',approvedLocal=proof==='local',reviewPending=proof==='pending'

  const currentSuites=turns.filter(t=>t.tree===tree).flatMap(t=>t.activities||[]).map(a=>a.suite).filter(Boolean)
  const changedTests=[...new Set(turns.flatMap(t=>(t.activities||[]).flatMap(a=>Object.entries(a.filtered?.hashes||{}).filter(([f])=>currentSuites.some(s=>s.hashes[f]&&!sameTestFile(a.filtered,s,f))).map(([f])=>f))))]
  const warning=changedTests.length?' · 测试文件已修改，请复核断言：'+changedTests.join('、'):''
  const missing=detail=>({...VERIFICATION_STATES.unverified,detail,hasApprovedChecks,canRunChecks:hasApprovedChecks,nativeChecks:nc||null})
  const issueText = String(run?.verificationIssue || run?.error || '')
  const criteria=run?.steps?.flatMap(s=>[...(s.contract?.commands||[]),...(s.criteria||[])]).filter(s=>typeof s==='string')||[]
  const policy={commands:run?.steps?.flatMap(s=>s.contract?.commands||[]),separateTests:run?.steps?.some(s=>s.contract?.separateTests)}
  const unresolved=failedChecks(turns,tree,criteria,policy)
  const conflict=checkConflict(turns,tree,criteria,policy)
  const gaps=[...new Set(unresolved.map(x=>x.action.filtered?.command).filter(Boolean))]
  if(gaps.length&&unresolved.every(p=>p.action.filtered||p.recheck||p.turn.tree!==tree)&&!(ncCurrent&&nc.failed)){
    const enabled=(approvedChecks||[]).filter(c=>c.enabled!==false)
    const available=cmd=>enabled.find(c=>c.command===cmd)?.id
    const commands=[...new Set(gaps.map(cmd=>available(cmd)||criteria.includes(cmd)||!available('npm test')?cmd:'npm test'))]
    if(criteria.includes('npm test')&&!commands.includes('npm test'))commands.push('npm test')
    const ids=commands.map(available).filter(Boolean)
    const ready=ids.length===commands.length
    const attempted=ncCurrent&&nc?.ok&&commands.every(cmd=>nc.results?.some(r=>r.command===cmd))
    const reason=attempted?'补验未覆盖原失败，请核对文件内容、用例名、运行目录与环境':
      '测试输出被过滤，缺少可核实的用例归属。'+(ready?'运行已批准检查补验':'请先在项目设置中批准检查')
    return {...missing(reason+' · '+commands.join(' / ')),
      recheck:{commands,ready,ids},canRunChecks:ready}
  }
  if(!unresolved.length&&!run?.verificationIssue&&turns.findLast(t=>t.kind!=='compaction'&&t.phase!=='discussion')?.phase==='analysis')
    return missing(run.verificationNote||'本轮对话已结束，未验证交付。')
  if(unresolved.some(p=>!p.recheck&&p.turn.tree===tree)){
    const failures=unresolved.map(({action:a})=>({command:a.label,
      ...(a.fromTap?{scriptExitCode:a.scriptExitCode,passed:a.tap.pass,total:a.tap.tests}:{exitCode:a.exitCode}),
      cases:a.tap?.failed||[],...(a.tap?.assertions?.length?{assertions:a.tap.assertions}:{})}))
    const stageReview=(run.goalVersion>1||run.goalHistory?.length||turns.some(t=>t.goalVersion>1))&&
      failures.some(f=>f.cases.length)?'请对照本阶段业务协议核对失败断言。若旧测试与现行要求冲突，保留受保护的测试并单列差异，交由用户裁决。':''
    const canAcknowledge=!!tree&&!reviewPending&&!nc&&run.proofStart==null&&!policy.commands?.length&&
      !criteria.some(line=>unresolved.some(({action})=>line.trim()===action.label))&&
      !run.localEvidence?.issues?.length&&!turns.some(t=>t.permissionDenied||t.evidenceOverflow)&&
      unresolved.every(p=>!p.recheck&&!p.action.filtered&&p.turn.tree===tree)&&!run.deliveryResult
    const rows=failures.map(f=>[f.command,f.total!=null?f.passed+'/'+f.total+' 通过':'',
      f.exitCode!=null?'退出码 '+f.exitCode:'',f.scriptExitCode!=null?'脚本退出码 '+f.scriptExitCode:'',
      ...f.cases,...(f.assertions||[]).map(x=>x.file+' 期望 '+x.expected+'，实际 '+x.actual)].filter(Boolean).join(' · '))
    return {...missing([conflict||issueText||'存在未解决的验证失败',...rows,stageReview].filter(Boolean).join('\n')),
      ...VERIFICATION_STATES.failed,failures,canAcknowledge,...(stageReview?{stageReview}:{})}
  }
  if(!ncCurrent&&run?.proofStart!=null&&!turns.some(t=>t.tree===tree&&t.role==='work'&&t.exitCode===0))return missing('回退或撤销后需要重新验证当前版本。')
  if(conflict||turns.some(t=>t.permissionDenied))return missing(conflict||'存在未获授权的检查，需核实')
  if(turns.some(t=>t.handoff?.checks?.some(([,st])=>st==='failed')&&!t.activities?.some(a=>a.status==='failed')))
    return missing('缺少原失败命令的复验记录')
  if(ncCurrent&&(nc.treeChanged||nc.results?.some(r=>r.incomplete&&r.exitCode===0)||nc.pending?.length&&!nc.failed))
    return missing('待补验，检查范围不完整或工作区已变化')
  if (ncCurrent && !nc.ok) {
    const failedNames = (nc.results || []).filter((r) => !r.ok).map((r) => r.name)
    return {
      ...VERIFICATION_STATES.failed,
      detail: nc.treeChanged
        ? '检查期间工作区文件发生变化，请重新运行检查'
        : '原生检查未通过：' + (failedNames.join('、') || `${nc.failed}/${nc.total} 项失败`),
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc,
    }
  }

  if(nc?.ok&&(!nc.total||!nc.results?.length&&!reviewPending||nc.results?.some(r=>!r.ok||r.incomplete)))return missing('缺少完整的原生检查记录')
  if(nc&&(!ncCurrent||nc.pending?.length))return missing('原生检查版本或覆盖不足')
  const covered=turns.some(t=>t.native)&&!run.localEvidence?.issues?.length&&
    /^存在未通过的测试命令/.test(issueText)&&failedChecks(run.snapshots,tree,criteria,policy).length>0
  if(!covered&&(run?.verificationIssue||run?.status==='blocked'))return missing(issueText||'仍存在阻塞项')
  if (ncCurrent && nc.ok) {
    if (reviewPending) {
      return {
        ...VERIFICATION_STATES.needs_review,
        detail: `原生检查已通过 (${nc.passed}/${nc.total})，等待独立复核`,
        ...(covered?{resolvedTestFailure:true}:{}),
        hasApprovedChecks,
        canRunChecks: hasApprovedChecks,
        nativeChecks: nc,
      }
    }
    return {
      ...VERIFICATION_STATES.passed,
      detail: `原生检查通过 (${nc.passed}/${nc.total})`+warning,changedTests,
      ...(covered?{resolvedTestFailure:true}:{}),
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc,
    }
  }

  if (run?.verificationState === 'unverified'&&!currentChecks(turns,tree,undefined,undefined,policy).length&&!approvedReview&&!approvedLocal) {
    return {
      ...VERIFICATION_STATES.unverified,
      detail: issueText || '代码修改后缺少当前版本的检查通过记录',
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc || null,
    }
  }

  if (reviewPending) {
    return {
      ...VERIFICATION_STATES.needs_review,
      detail: '等待独立模型复核',
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc || null,
    }
  }

  if (approvedLocal || approvedReview) {
    return {
      ...VERIFICATION_STATES.passed,
      detail: reviewer?.localReview ? '实测通过' : '已通过验证',
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc || null,
    }
  }

  if (run?.readOnlyRun || run?.steps?.length&&run.steps.every((s) => s.readOnly)) {
    return {
      ...VERIFICATION_STATES.passed,
      detail: '只读任务',
      hasApprovedChecks,
      canRunChecks: false,
      nativeChecks: null,
    }
  }

  const hasCurrentGreenAgentCheck = tree&&currentChecks(turns,tree,undefined,undefined,policy).length>0
  if (hasCurrentGreenAgentCheck && !issueText) {
    return {
      ...VERIFICATION_STATES.passed,
      detail: '执行期测试在当前版本已通过'+warning,changedTests,
      hasApprovedChecks,
      canRunChecks: hasApprovedChecks,
      nativeChecks: nc || null,
    }
  }

  return {
    ...VERIFICATION_STATES.unverified,
    detail: hasApprovedChecks ? '尚未对当前版本运行项目检查' : '未配置项目原生检查命令，待人工核对',
    hasApprovedChecks,
    canRunChecks: hasApprovedChecks,
    nativeChecks: nc || null,
  }
}
