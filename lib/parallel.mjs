import {quotaFailure} from './relay.mjs'
import {meteredLaunch} from './quota-cost.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {attachOutputs} from './runtime-graph.mjs'
import {readiness} from './acceptance.mjs'
import { consumeSelection } from './learning.mjs'
import { describe, classifyError, costly } from './routing.mjs'
import { recordEvent } from './activity.mjs'
import { randomUUID } from 'node:crypto'
import { deliveriesFor, executionReadOnly } from './orchestration.mjs'
import { captureHandoff, dispatchPrompt, checkScope, runtimeScope } from './handoff.mjs'
import { split } from './knowledge.mjs'
import { git, setup, removeWorktree, workspaceTree, treeChanges, mergeWorktree } from './git.mjs'
import {applyFolder,setupFolderWorker} from './folder.mjs'


export function parseAreas(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const items = raw.split(',').map((part) => part.trim().replace(/\\+/g, '/').replace(/\/+$/, ''))
  if (!items.length || items.length > 4) return []
  const seen = new Set()
  const out = []
  for (const v of items) {
    if (!v || !v.split('/').every((p) => /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(p))) return []
    const key = v.toLowerCase()
    if (seen.has(key)) return []
    seen.add(key)
    out.push(v)
  }
  return out
}

function area(s) {
  if (
    !s ||
    s.review ||
    s.serial ||
    s.session ||
    s.integrated ||
    s.node.meta.source ||
    s.node.meta.after ||
    s.node.meta.needs ||
    s.node.meta.refs ||
    !s.node.meta.area
  )
    return ''
  try {
    const list = parseAreas(decodeURIComponent(s.node.meta.area))
    return list.length ? list.map((v) => v.toLowerCase()).join(',') : ''
  } catch {
    return ''
  }
}

function rawArea(s) {
  if (!s?.node?.meta?.area) return ''
  try {
    const list = parseAreas(decodeURIComponent(s.node.meta.area))
    return list.length ? list.join(',') : ''
  } catch {
    return ''
  }
}

export function areasDisjoint(a, b) {
  const xs = parseAreas(a).map((v) => v.toLowerCase())
  const ys = parseAreas(b).map((v) => v.toLowerCase())
  if (!xs.length || !ys.length) return false
  for (const x of xs) {
    for (const y of ys) {
      if (x === y || x.startsWith(y + '/') || y.startsWith(x + '/')) return false
    }
  }
  return true
}

export function fileInArea(file, raw) {
  const norm = String(file || '').replace(/\\+/g, '/').replace(/^\.\//, '')
  return parseAreas(raw).some((p) => norm === p || norm.startsWith(p + '/'))
}

export function canResumeWave(jobs){
  return jobs.length>0&&jobs.every(({area,files},i)=>area&&files.every(f=>fileInArea(f,area))&&
    jobs.slice(0,i).every(other=>areasDisjoint(other.area,area)))
}

export function independent(a, b) {
  const x = area(a),
    y = area(b)
  return !!(x && y && a.node.parent === b.node.parent && areasDisjoint(x, y))
}

function isStepDone(r, idx) {
  const s = r.steps[idx]
  return !!(s?.integrated || idx < r.index)
}

function depsSatisfied(r, idx) {
  const s = r.steps[idx]
  if (!s) return false
  const needs = split(s.node.meta.needs)
  const after = split(s.node.meta.after)
  for (const uid of needs) {
    const depIdx = r.steps.findIndex((x) => x.node.meta.uid === uid)
    if (depIdx >= 0 && !isStepDone(r, depIdx)) return false
  }
  for (const runId of after) {
    const depIdx = r.steps.findIndex((x) => x.node.meta.run === runId)
    if (depIdx >= 0 && !isStepDone(r, depIdx)) return false
  }
  return true
}

function canJoinWave(s) {
  return !!(
    s &&
    !s.review &&
    !s.serial &&
    !s.session &&
    !s.integrated &&
    !s.pendingLimit &&
    !s.last &&
    !s.node.meta.source &&
    !s.node.meta.resume
  )
}

// Compute a ready parallel wave starting at r.index.
// Supports both explicit DAG goals (meta.dag === '1') and scoped sibling tasks (meta.area).
function compatible(a, b) {
  if (a.goal !== b.goal) return false
  if (a.modern || b.modern) {
    if (!rawArea(a) || !rawArea(b)) return false
    if (a.routing?.mode === 'economy' && a.routing.level === 'low' && b.routing?.level === 'low')
      return false
  }
  return true
}

// Reorder only eligible slots. Keep persisted step IDs/indices and fixed jobs unchanged.
function readyOrder(r,start){
  const order=Array.from({length:r.steps.length-start-1},(_,k)=>start+1+k)
  const first=r.steps[start]
  if(!first.modern||first.node.meta.dag!=='1')return order
  const candidates=order.filter(i=>{
    const s=r.steps[i]
    return s.node.meta.dag==='1'&&s.node.parent===first.node.parent&&compatible(first,s)&&
      canJoinWave(s)&&depsSatisfied(r,i)&&s.routing&&!s.routing.manual&&!s.routing.locked
  })
  const slots=new Set(candidates)
  // A long chain of dependent work is more urgent than equally many leaves.
  const depth=new Map()
  for(let i=r.steps.length-1;i>=start;i--){
    const s=r.steps[i]
    if(s.goal!==first.goal||s.integrated||s.review)continue
    const tail=depth.get(s.node.meta.uid)||0
    for(const dependency of split(s.node.meta.needs))
      depth.set(dependency,Math.max(depth.get(dependency)||0,tail+1))
  }
  const priority=i=>{
    const s=r.steps[i],headroom=s.decision?.remaining
    const children=r.steps.filter(x=>x.goal===s.goal&&s.node.meta.uid&&split(x.node.meta.needs).includes(s.node.meta.uid)).length
    return (headroom!=null&&headroom<=10?-100:0)+Math.min(8,children)*5+
      Math.min(8,depth.get(s.node.meta.uid)||0)*6+
      (first.agent!==s.agent?2:0)+(s.decision?.expiring?1:0)
  }
  candidates.sort((a,b)=>priority(b)-priority(a))
  let at=0
  return order.map(i=>slots.has(i)?candidates[at++]:i)
}
// Check actual assigned accounts before occupying a slot. A rejected peer
// must not prevent an eligible later step from filling that slot.
function typicalMs(step,resources){
  const r=resources.find(row=>row.agent===step.agent)
  const stats=r?.stats?.[JSON.stringify([step.agent,step.model,step.routing?.domain])]
  if(stats?.count>=4&&stats.wins>=3&&stats.ms>0)return stats.ms/stats.count
}

export function canShareWave(active,candidate,resources=[],overheadMs){
  if(overheadMs>0&&!candidate.routing?.manual&&!candidate.routing?.locked){
    const durations=active.map(s=>typicalMs(s,resources))
    const peer=typicalMs(candidate,resources)
    // An extra slot cannot save more than the shorter side of a wave.
    if(peer&&durations.length&&durations.every(Boolean)&&
       Math.min(peer,Math.max(...durations))<=overheadMs)return false
  }
  const limit=s=>{
    const resource=resources.find(a=>a.agent===s.agent)
    const ids=[s.agent,...(resource?.sharedWith||[])]
    const threshold=(resource?.reserve||0)+15
    const remaining=s.decision?.remaining??resource?.quota?.remaining
    const low=remaining!=null&&remaining<=threshold||
      resource?.windows?.some(w=>w.remaining!=null&&w.remaining<=threshold)
    const roomy = remaining != null && remaining > (resource?.reserve || 0) + 30 &&
      (!resource?.windows?.length || resource.windows.every(w => w.remaining == null || w.remaining > (resource?.reserve || 0) + 30))
    const heavy = ['high', 'xhigh', 'max'].includes(s.effort) ||
      (s.decision?.cost ? s.decision.cost === '高' : costly(s.model || '')) ||
      (s.routing?.level === 'high' && !roomy)
    return {ids,exclusive:low||ids.length>1||heavy}
  }
  const next=limit(candidate)
  return active.every(peer=>{
    const current=limit(peer)
    return !(next.exclusive||current.exclusive)||!current.ids.some(id=>next.ids.includes(id))
  })
}

export function readyWave(r, maxConcurrency = 2, admit=()=>true) {
  const limit = Math.max(1, Math.min(4, Number(maxConcurrency) || 2))
  if (r?.readOnlyDirect || r?.direct || limit < 2 || !r?.steps?.length) return []
  const first = r.steps[r.index]
  if (!canJoinWave(first) || !depsSatisfied(r, r.index)) return []

  const firstDag = first.node.meta.dag === '1'
  const firstArea = firstDag ? rawArea(first) : area(first)
  if(r.folder&&(!first.modern||!firstDag||!firstArea||r.fullAccess))return []
  if (!firstDag && !firstArea) return []

  const wave = [r.index]
  const usedAreas = firstArea ? [firstArea] : []
  for (const i of readyOrder(r,r.index)) {
    if(wave.length>=limit)break
    const cand = r.steps[i]
    if (!compatible(first, cand)) continue
    if (!canJoinWave(cand) || !depsSatisfied(r, i)) continue
    if (cand.node.parent !== first.node.parent) continue
    // Ensure candidate does not depend on any step already in the wave.
    const candNeeds = new Set(split(cand.node.meta.needs))
    const candAfter = new Set(split(cand.node.meta.after))
    const dependsOnWave = wave.some((wIdx) => {
      const ws = r.steps[wIdx]
      return (
        (ws.node.meta.uid && candNeeds.has(ws.node.meta.uid)) ||
        (ws.node.meta.run && candAfter.has(ws.node.meta.run))
      )
    })
    if (dependsOnWave) continue
    if(r.folder&&!cand.modern)continue

    if (firstDag) {
      if (cand.node.meta.dag !== '1') continue
      const scope = rawArea(cand)
      if (scope && usedAreas.some((other) => !areasDisjoint(other, scope))) continue
      if(!admit(wave,i))continue
      if (scope) usedAreas.push(scope)
      wave.push(i)
    } else {
      const candArea = area(cand)
      if (!candArea) break
      if (!usedAreas.every((u) => areasDisjoint(u, candArea))) continue
      if(!admit(wave,i))continue
      usedAreas.push(candArea)
      wave.push(i)
    }
  }
  return wave.length >= 2 ? wave : []
}

export async function runWave(engine, r, indices, admit) {
  const waveStart=Date.now()
  const root = engine.root
  const jobs = [],
    active = new Map()
  const kill = () => jobs.forEach((j) => j.handle?.kill())
  engine.live.set(r.id, { kill })
  r.parallel = true
  const publish = () => {
    r.parallelIndices = [...active.keys()]
    engine.status(r, 'running')
  }
  const bases = new Map()
  function start(index) {
    const j = { step: r.steps[index], index, id: randomUUID(), record: r.record }
    jobs.push(j)
    try {
      j.before = workspaceTree(r)
      if(r.folder)setupFolderWorker(root,r,j,j.before)
      else if (!bases.has(j.before))
        bases.set(
          j.before,
          git(root, [
            '-c',
            'user.name=Fugue',
            '-c',
            'user.email=fugue@localhost',
            'commit-tree',
            j.before,
            '-p',
            r.base,
            '-m',
            'Fugue isolated input',
          ]),
        )
      if(!r.folder){
        j.base = bases.get(j.before)
        setup(root, j, j.base)
      }
      j.step.last = ''
      const hintArea = rawArea(j.step)
      j.step.readOnly = executionReadOnly(r, j.step, j.step.node.title)
      const { prompt, metrics } = dispatchPrompt(
        { ...r, index, cwd: j.cwd, repoMap: r.repoMap },
        j.step,
        deliveriesFor(r, j.index, true),
        null,
        hintArea ? '只修改此范围内的文件：' + hintArea+'。当前为并行隔离副本，其他并行工作尚未合并。只核查本步，依赖其他分工的联调留待合并后执行。'+
          '仅要求内存自检时不要额外运行跨模块测试套件。'+
          (r.folder?'普通目录无 Git，系统会核对文件差异。授权的自检请单独执行，断言失败须先核对契约，修复后实际重跑，不得放宽断言。':'') : '',
      )
      j.step.lastPrompt = prompt
      j.step.contextMetrics = metrics
      ;(r.snapshots ??= []).push({
        index: j.index,
        time: Date.now(),
        kind: '并行',
        ...(j.step.pendingSwitch?{modelSwitch:j.step.pendingSwitch}:{}),
        ...(j.step.lastFailover?{failover:j.step.lastFailover}:{}),
        cwd: j.cwd,
        checkScope:checkScope(j,j.step,engine.commands),
        envScope:runtimeScope(j.step,engine.commands),
        contextMetrics: j.step.contextMetrics,
        decision: j.step.decision,
        ...(r.learning?consumeSelection(j.step):{}),
        role: 'work',
        domain: j.step.routing?.domain || describe(j.step.node.title).domain,
        agent: j.step.agent,
        model: j.step.model,
        effort: j.step.effort,
        prompt: j.step.lastPrompt,
        rows: j.step.context.rows,
      })
      j.turn = r.snapshots.at(-1)
      delete j.step.pendingSwitch
      delete j.step.lastFailover
    } catch (e) {
      j.error = e.message
      return
    }
    const done = new Promise((resolve) => {
      const s = j.step
      try {
        j.handle = meteredLaunch(engine.scheduler,j.turn,
          {measurementRun:r,manualModel:!s.relayed&&(s.routing?s.routing.manual:!s.review&&s.node.meta.planned!=='ai'),
            agent: s.agent,
            taskTitle: s.node.title,
            review: s.readOnly,
            permission: s.node.meta.restrict==='workspace'?'default':r.fullAccess ? 'full' : r.taskPermission || engine.permission?.(),
            model: s.model,
            effort: s.effort,
            fast: !!engine.scheduler?.settings?.().fastMode,
            compactPct: engine.scheduler?.settings?.().compactThreshold || 0,
            materials: engine.materials.load(s.files),
            cwd: j.cwd,
            commands: engine.commands,
            prompt: s.lastPrompt,
          },
          (type, value) => {
            if (type === 'limits') {
              engine.scheduler?.observe(s.agent, value)
              return
            }
            if(type==='permissionDenied'){j.turn.permissionDenied=true;return}
            if(type==='phase'){recordEvent(j.turn,type,value);return}
            recordEvent(j.turn, type, value)
            if (['partial', 'message', 'activity'].includes(type)) engine.notify(r.id)
            if (r.record && !['partial', 'activity'].includes(type)) {
              try {
                fs.appendFileSync(
                  path.join(path.dirname(r.record), 'events.jsonl'),
                  JSON.stringify({ time: Date.now(), step: j.index, type, value }) + '\n',
                )
              } catch {}
            }
            if (type === 'message') s.last = value
            if (type === 'error' || type === 'unstructured') j.error = value
            if (type === 'log') engine.log(r, '[' + (j.index + 1) + '] ' + value)
            if (type === 'exit') {
              if (value !== 0) j.error ||= 'CLI 退出码 ' + value
              const turn = j.turn
              turn.exitCode=value
              turn.elapsed = Date.now() - turn.time
              if (!r.stopRequested && !classifyError(j.error)) turn.outcome = j.error ? 'failed' : 'ok'
              if (classifyError(j.error) === 'limit') {
                j.limited=true
                j.group=engine.scheduler?.block(s.agent, s.model)
              }
              delete j.handle
              resolve()
            }
          },
        )
      } catch (e) {
        j.error = e.message
        resolve()
      }
    })
    active.set(
      index,
      done.then(() => j),
    )
  }
  function integrate(j) {
    try {
      const affected = treeChanges(j, j.before)
      if (j.step.readOnly && affected.files.length) throw Error('只读分工产生了变更，未纳入交付。')
      const turn = j.turn
      turn.files = affected.files
      turn.tree = affected.after
      turn.handoff = captureHandoff(j.step, turn, j.cwd)
      const workerTree = affected.after
      let baseline
      const area=rawArea(j.step)
      if(r.folder&&(!area||affected.files.some(f=>!fileInArea(f,area)))){
        if(affected.diff)fs.writeFileSync(path.join(path.dirname(r.record),'conflict-step-'+j.index+'.diff'),affected.diff)
        throw Error('并行分工超出修改范围，已隔离差异。请核实 '+area)
      }
      let merged
      if(r.folder){
        baseline=workspaceTree(r)
        try{applyFolder(r.cwd,r,j.before,workerTree);merged={ok:true}}
        catch(e){
          if(affected.diff)fs.writeFileSync(path.join(path.dirname(r.record),'conflict-step-'+j.index+'.diff'),affected.diff)
          throw e
        }
      }else{
        merged=mergeWorktree(root, r, j.base, workerTree)
        baseline=merged.currentTree
      }
      if (!merged.ok) {
        const conflictFile = path.join(path.dirname(r.record), 'conflict-step-' + j.index + '.diff')
        if (affected.diff) fs.writeFileSync(conflictFile, affected.diff)
        const names = merged.conflict.files.length ? merged.conflict.files.join('、') : '存在重叠改动'
        j.conflict = merged.conflict
        throw Error('并行步骤改动冲突（' + names + '），已保留差异等待处理。')
      }
      if(!j.limited){j.step.integrated = true;attachOutputs(r,j.step,turn)}
      else j.baseline=baseline
      r.pendingChange = {
        baseline,
        id: randomUUID(),
        time: Date.now(),
        kind: 'parallel',
        prompt: j.step.node.title,
        files: [],
      }
      engine.finishChange(r,j.limited?'failed':'done')
    } catch (e) {
      j.error = e.message
      j.turn.outcome = 'failed'
    }
  }
  try {
    for (const i of indices) {
      start(i)
      if (jobs.at(-1).error) break
    }
    publish()
    while (active.size) {
      const completed = await Promise.race(active.values())
      active.delete(completed.index)
      if (!r.stopRequested && !completed.error) integrate(completed)
      // Only admit explicitly scoped successors. Each starts from the merged tree.
      if (!r.stopRequested && !r.pauseAfter && !jobs.some((j) => j.error||j.step.modern&&j.step.integrated&&readiness(j.step.last)) && active.size) {
        const first = r.steps[indices[0]]
        for (const i of readyOrder(r,indices[0])) {
          if(active.size>=indices.length)break
          const s = r.steps[i]
          if (s.node.meta.dag !== '1' || !rawArea(s) || !canJoinWave(s) || !depsSatisfied(r, i)) continue
          if(r.folder&&!s.modern)continue
          if (
            s.node.parent !== first.node.parent ||
            !compatible(first, s) ||
            jobs.some((j) => j.index === i)
          )
            continue
          if (
            [...active.keys()].some(
              (k) => !rawArea(r.steps[k]) || !areasDisjoint(rawArea(r.steps[k]), rawArea(s)),
            )
          )
            continue
          // Apply resource limits to the selected account, including a backup alias.
          if(admit){
            if(!admit([...active.keys()],i))continue
          }else if(s.routing){
            try{engine.scheduler.select(s)}catch{continue}
          }
          if(!admit&&[...active.keys()].some(k=>{
            const peer=r.steps[k]
            return (peer.agent===s.agent&&[s,peer].some(step=>step.routing?.level==='high'||step.decision?.cost==='高'))||
              r.parallelLimits?.some(group=>group.includes(peer.agent)&&group.includes(s.agent))
          }))continue
          start(i)
          if (jobs.at(-1).error) break
        }
      }
      if (active.size) publish()
    }
    if (r.stopRequested) return
    const errors=jobs.filter(j=>j.error)
    for(const j of errors.filter(j=>j.limited)){
      const diff=treeChanges(j,j.before).diff
      if(diff)fs.writeFileSync(path.join(path.dirname(r.record),'interrupted-'+j.id+'.diff'),diff)
    }
    if(errors.length&&!r.fullAccess&&!r.pauseAfter&&!r.approval&&errors.every(j=>
      j.limited&&quotaFailure(j.error)&&!j.turn.permissionDenied&&j.step.routing&&!j.step.readOnly&&!j.step.review)&&
      (errors.length===1||canResumeWave(errors.map(j=>({area:rawArea(j.step),files:treeChanges(j,j.before).files}))))){
      // Only resume disjoint partial jobs. Preserve integrated siblings and
      // converge on a single workspace before asking the scheduler to retry.
      errors.sort((a,b)=>a.index-b.index)
      for(const j of errors){
        integrate(j)
        if(!j.baseline||j.conflict||j.turn.outcome==='failed'){
          r.index=j.index
          r.resumeWaveFrom=indices[0]
          throw Object.assign(Error(j.error),{conflict:j.conflict})
        }
      }
      const tree=workspaceTree(r)
      for(const j of errors){
        delete j.step.session
        j.step.parallelCheckpoint={files:j.turn.files,tree}
        if(j!==errors[0])j.step.pendingLimit={error:j.error,baseline:j.baseline,group:j.group,start:indices[0]}
      }
      r.resumeWaveFrom=indices[0]
      r.index=errors[0].index
      return {...errors[0],limited:true}
    }
    const failed = jobs.find((j) => j.error)
    if (failed) {
      r.resumeWaveFrom=indices[0]
      r.index = failed.index
      const err = Error('第 ' + (failed.index + 1) + ' 步 · ' + failed.error)
      if (failed.conflict) err.conflict = failed.conflict
      throw err
    }
    r.index = indices[0]
    r.mergedTree=workspaceTree(r)
    const intervals=jobs.map(j=>[j.turn.time,j.turn.time+j.turn.elapsed]).sort((a,b)=>a[0]-b[0])
    let end=waveStart,activeMs=0,total=0
    for(const [from,to] of intervals){
      activeMs+=Math.max(0,to-Math.max(end,from))
      total+=to-from
      end=Math.max(end,to)
    }
    ;(r.waveMetrics??=[]).push({tasks:jobs.map(j=>j.index),tree:r.mergedTree,
      overlapMs:Math.max(0,total-activeMs),overheadMs:Math.max(0,Date.now()-waveStart-activeMs)})
  } finally {
    if (active.size) {
      kill()
      await Promise.allSettled(active.values())
    }
    for (const job of jobs)
      if (job.cwd) {
        try {
          removeWorktree(root, job)
        } catch (e) {
          engine.log(r, e.message)
        }
      }
    engine.live.delete(r.id)
    delete r.parallel
    delete r.parallelLimits
    delete r.parallelIndices
  }
}

export async function runPair(engine, r) {
  return runWave(engine, r, [r.index, r.index + 1])
}
