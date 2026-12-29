import fs from 'node:fs'
import path from 'node:path'
import {changes, filteredTree, git, workspaceTree} from './git.mjs'
import {evaluateVerificationState} from './check-runner.mjs'

// Local merges and PRs must review the same candidate they deliver.
// Verification and review are advisory unless an explicit check failed and was not acknowledged.
export function prepareDelivery(engine,r,revision,selection,complete=false,acknowledge=false){
  const {files,diff,reviewTree}=changes(r,true)
  if(revision && revision!==reviewTree) throw Error('工作区已有新改动，请重新审阅全部变更。')
  const empty=!files.length&&!diff
  if(!empty&&r.steps.every(s=>s.review||s.node.meta.readonly||s.readOnly))
    throw Error('只读任务不允许应用文件改动。')
  if(empty!==complete)throw Error(empty?'没有代码改动，请确认完成。':'存在代码改动，请先审阅。')
  const summary=evaluateVerificationState(r,{currentTree:reviewTree})
  const accepted=acknowledge===true&&(!revision||revision===reviewTree)
  if(!empty&&!accepted&&summary.state==='failed')
    throw Error(summary.detail||'当前版本检查未通过。')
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
        if(r.pr&&r.steps.some(s=>s.node.meta.review_required)&&!accepted)
          throw Error('部分文件推回会使原验证失效，请完整提交或重新验证所选版本。')
        recoveryFile='unselected-'+reviewTree.slice(0,12)+'-'+tree.slice(0,12)+'.patch'
        fs.writeFileSync(path.join(path.dirname(r.record),recoveryFile),git(engine.root,
          ['diff','--binary','--full-index','--no-ext-diff','--no-color',tree,reviewTree],{},false))
      }
    }
  }
  if(/^\+(<{7} |={7}$|>{7} )/m.test(finalDiff))throw Error('差异中仍有 Git 冲突标记。')
  fs.writeFileSync(path.join(path.dirname(r.record),'final.diff'),finalDiff)
  return {empty,tree,reviewTree,files:picked,recoveryFile,...(accepted&&summary.state==='failed'?{acceptedFailure:summary.detail,acceptedState:summary.state}:{})}
}

export function checkDeliveryVersion(r,candidate){
  if(r.status!=='review_ready'||workspaceTree(r)!==candidate.reviewTree)
    throw Error('工作区已有新改动，请重新审阅全部变更。')
}

export function deliveryRecord(r,candidate,kind,commit,actualTree){
  const {tree,reviewTree,recoveryFile}=candidate
  return {kind,commit,tree:actualTree||tree,reviewTree,...(recoveryFile?{recoveryFile}:{}),
    ...(candidate.acceptedFailure?{acceptedFailure:candidate.acceptedFailure}:{}),
    verification:candidate.acceptedFailure?(candidate.acceptedState||'failed'):recoveryFile||actualTree&&actualTree!==tree?'unverified':
      r.localEvidence?.tree===tree&&!r.localEvidence.issues?.length?'matched':'unknown'}
}
