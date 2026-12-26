import fs from 'node:fs'
import path from 'node:path'
import {changes, filteredTree, git, workspaceTree} from './git.mjs'
import {localEvidence, acceptanceRequirements} from './acceptance.mjs'
import {exclusiveFile} from './intent.mjs'
import {checkConflict} from './handoff.mjs'

// Local merges and PRs must review the same candidate they deliver.
export function prepareDelivery(engine,r,revision,selection,complete=false){
  const {files,diff,reviewTree}=changes(r,true)
  if(revision && revision!==reviewTree) throw Error('工作区已有新改动，请重新审阅全部变更。')
  const empty=!files.length&&!diff
  if(!empty&&r.steps.every(s=>s.review||s.node.meta.readonly||s.readOnly))
    throw Error('只读任务不允许应用文件改动。')
  if(empty!==complete)throw Error(empty?'没有代码改动，请确认完成。':'存在代码改动，请先审阅。')
  const current=r.steps[r.index]
  if(r.localEvidence?.tree&&r.localEvidence.tree!==reviewTree&&!r.conflict){
    if(current.selfCheck)throw Error('验收后文件已变化，请重新核对当前版本。')
    if(current.review&&r.snapshots.at(-1)?.reviewTree!==reviewTree){
      engine.status(r,'blocked','复核期间或之后文件已变更，请重新验收。')
      throw Error(r.error)
    }
    const evidence=localEvidence(r,current)
    const issue=evidence.issues[0]||checkConflict(r.snapshots.filter(t=>r.steps[t.index]?.goal===current.goal),reviewTree,acceptanceRequirements(r,current))
    if(issue)throw Error(issue)
    r.localEvidence={...evidence,tree:reviewTree}
  }
  let tree=reviewTree,finalDiff=diff,picked=files,recoveryFile
  if(!empty&&selection!=null){
    if(!Array.isArray(selection)||!selection.length)throw Error('请至少勾选一个要合并的文件。')
    picked=[...new Set(selection.map(f=>String(f||'').replaceAll('\\','/')))]
    if(picked.some(f=>!files.includes(f)))throw Error('所选文件列表已过期，请刷新审阅后重试。')
    if(picked.length<files.length){
      if(r.folder||r.direct)throw Error('部分文件合并仅支持隔离 Git 工作区。')
      const candidate=filteredTree(engine.root,r.base,reviewTree,picked)
      tree=candidate.tree
      finalDiff=candidate.diff
      if(tree!==reviewTree){
        if(r.steps.some(s=>s.review||s.node.meta.review_required==='1')||r.build||
           r.snapshots?.some(t=>t.tree===reviewTree&&t.handoff?.checks?.some(([,status])=>status==='done'))){
          throw Error('勾选范围已变化，原验证或复核不再适用。请在任务中撤销未选改动并重新验收，或交付已验证的全部文件。')
        }
        recoveryFile='unselected-'+reviewTree.slice(0,12)+'-'+tree.slice(0,12)+'.patch'
        fs.writeFileSync(path.join(path.dirname(r.record),recoveryFile),git(engine.root,
          ['diff','--binary','--full-index','--no-ext-diff','--no-color',tree,reviewTree],{},false))
      }
    }
  }
  if(!empty&&r.steps.every(s=>s.goal===current.goal)){
    const only=exclusiveFile(current.originalRequest)
    if(only&&picked.some(f=>f!==only))throw Error('用户仅授权修改 '+only+'，请先排除范围外的文件。')
  }
  if(/^\+(<{7} |={7}$|>{7} )/m.test(finalDiff))throw Error('差异中仍有 Git 冲突标记。')
  fs.writeFileSync(path.join(path.dirname(r.record),'final.diff'),finalDiff)
  return {empty,tree,reviewTree,files:picked,recoveryFile}
}

export function checkDeliveryVersion(r,candidate){
  if(r.status!=='review_ready'||workspaceTree(r)!==candidate.reviewTree)
    throw Error('工作区已有新改动，请重新审阅全部变更。')
}

export function deliveryRecord(r,candidate,kind,commit,actualTree){
  const {tree,reviewTree,recoveryFile}=candidate
  return {kind,commit,tree:actualTree||tree,reviewTree,recoveryFile,
    verification:recoveryFile||actualTree&&actualTree!==tree?'unverified':
      r.localEvidence?.tree===tree&&!r.localEvidence.issues?.length?'matched':'unknown'}
}
