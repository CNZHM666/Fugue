import {structuredVerdict,fingerprint} from './context-budget.mjs'
import {capsuleItem} from './capsule.mjs'

export const stageGuidance='本轮明确更新的业务协议优先于旧阶段的临时行为。若既有断言与现行协议冲突，按现行协议实现，保留禁止修改的测试，不得跳过或削弱断言。分别报告协议依据、失败用例、预期值与实际值，不能宣称全量通过。'

export function goalNotice(step){
  if(!step.goalVersion)return ''
  return '当前验收目标 v'+step.goalVersion+'。本轮用户要求优先，已被替代的阶段限制不再作为验收或返工依据。保留未变更的安全、文件范围与验证约束。'+stageGuidance+'\n'+step.originalRequest
}

// Keep the outline, original prompts and turn evidence intact for audit.
// Invalidate cached review state even if a new goal uses the same code tree.
export function reviseGoal(run,step,request,action='replace',injection){
  if(!request||!['extend','replace'].includes(action))throw Error('无效的目标修订')
  const version=(run.goalVersion||1)+1
  const previous=step.originalRequest||step.goalTitle||run.title
  ;(run.goalHistory??=[]).push({version:version-1,goal:step.goal,request:previous,
    blocked:['blocked','failed'].includes(run.status)?run.verificationIssue||run.error||'上轮问题尚未解决。':undefined,
    through:run.snapshots?.length||0,tree:run.undoTree||run.localEvidence?.tree})
  if(action==='extend')request=[previous,request].filter(Boolean).join('\n')
  // The turn protocol determines whether the already-sent follow-up became
  // a new goal. On a native continuation only the added part may have gone out.
  if(injection?.memory){
    const key=value=>fingerprint(['goal',capsuleItem('goal',value)])
    injection.memory[key(request)]=action==='extend'&&injection.memory[key(previous)]!=='sent'?'partial':'sent'
  }
  if(action==='replace'){
    delete run.build
    delete run.buildBlocked
    delete run.delivery
    delete run.nativeChecks
    delete run.pendingChecks
    run.verificationVersion=version
    run.verificationGoal=step.goal
  }
  run.activeGoal={version,request,action}
  run.goalVersion=version
  const title=request.split('\n')[0].slice(0,140)
  run.goalTitle=title
  for(const item of run.steps){
    if(item!==step&&(item.goal!==step.goal||!step.goal&&!item.review))continue
    if(action==='replace'){
      item.contract={files:[],commands:[],delivery:''}
      item.verificationVersion=version
    }
    // A cached model has not seen the revision. Rebuild it from the new goal.
    delete item.sessionsByModel
    delete item.pendingSessionAfter
    item.goalVersion=version
    item.originalRequest=request
    item.goalTitle=item.goalCaption=title
    item.originalCriteria??=item.criteria||[]
    item.criteria=action==='extend'?[...new Set([...(item.criteria||[]),request])]:[request]
    delete item.rework
    if(!item.review)continue
    item.retries=0
    for(const key of ['session','sessionSize','last','lastPrompt','localReview','reviewWarmSession',
      'skippedReview','skippedTree','integrated','handoffSummary','handoffTrace','sessionsByModel','sessionKey','pendingSessionAfter'])delete item[key]
  }
  invalidateProof(run)
}

export function invalidateProof(run, reset=false){
  if(reset){
    run.proofStart=run.snapshots?.length||0
    if(run.nativeChecks?.pending?.length)run.pendingChecks=run.nativeChecks.pending
    delete run.nativeChecks
  }
  for(const item of run.steps)if(item.review){
    for(const key of ['last','localReview','skippedReview','skippedTree','integrated','reviewWarmSession'])delete item[key]
  }
  for(const key of ['localEvidence','layoutAudit','undoTree','reviewTree','verificationIssue',
    'verificationNote','pendingQuestion','deliveryResult'])delete run[key]
  if(run.nativeChecks?.ok&&!run.nativeChecks.pending?.length)delete run.nativeChecks
  run.verificationState='unverified'
  run.retries=0
}

export function reviewProof(run,tree){
  const step=run?.steps?.at(-1)
  if(!step?.review)return 'none'
  if(!tree)return 'pending'
  const meta=step.node?.meta||{}
  if(step.ephemeral&&step.cancelledAt&&step.skippedReview&&step.skippedTree===tree&&!meta.review_required)return 'skipped'
  const optional=!meta.review_required&&meta.review_source!=='user'&&meta.review_policy!=='explicit'&&!step.routing?.manual
  if(optional&&step.localReview?.tree===tree&&step.localReview.goalVersion===step.goalVersion)return 'local'
  if(optional&&meta.review_source==='optional'&&step.skippedReview&&step.skippedTree===tree)return 'skipped'
  const review=run.snapshots?.slice(Math.max(run.budgetStart||0,run.proofStart||0)).findLast(t=>t.role==='review'&&(run.steps[t.index]===step||t.index==null&&run.steps.length===1))
  const approved=review&&(review.goalVersion||1)===(step.goalVersion||1)&&review.reviewTree===tree&&
    review.tree===tree&&review.exitCode===0&&review.verdict?.state==='PASS'&&review.outcome==='ok'&&
    (!step.last||structuredVerdict(step.last)?.state==='PASS')
  return approved?'approved':'pending'
}

export function reviewedGoal(run,tree){
  return reviewProof(run,tree)!=='pending'
}
