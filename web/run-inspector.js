function switchLabel(value){
  return value?.replace(/@[^\s:]+:([^\s~]+)(?:~\w+)?/g,'$1')||''
}
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return '< 1 秒'
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return totalSec + ' 秒'
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  if (min < 60) return sec ? `${min} 分 ${sec} 秒` : `${min} 分`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return remMin ? `${hr} 小时 ${remMin} 分` : `${hr} 小时`
}

export function formatTok(n) {
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M'
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k'
  return String(Math.round(n))
}

export function stageStateMeta(stage, r, idx) {
  const doneRun = ['review_ready', 'completed', 'merged'].includes(r.status)
  const runActive = ['starting', 'running', 'needs_approval'].includes(r.status)
  const raw = String(stage.state || '').toLowerCase()
  const activeCount = (r.stages || []).filter((s) => s.state === 'running' || (s.current && runActive)).length
  const numById = new Map((r.stages || []).map((s, i) => [s.taskId, String(i + 1).padStart(2, '0')]))
  const waitLabels = Array.isArray(stage.waitingFor)
    ? stage.waitingFor.map((id) => numById.get(id) || '').filter(Boolean)
    : []

  if (stage.rework?.targets?.length && (raw === 'running' || stage.current)) {
    return {
      iconName: 'running',
      label: '正在返工',
      tone: 'live',
      sub: '修复：' + stage.rework.targets.slice(0, 2).join('、'),
    }
  }
  if (raw === 'needs_approval' || (stage.current && r.status === 'needs_approval')) {
    return { iconName: 'paused', label: '等待审批', tone: 'warn', sub: '需要你确认后继续' }
  }
  if (raw === 'starting' || (stage.current && r.status === 'starting')) {
    return { iconName: 'running', label: '正在准备', tone: 'live', sub: '' }
  }
  if (raw === 'running' || (stage.current && r.status === 'running')) {
    return {
      iconName: 'running',
      label: activeCount > 1 ? '并行执行' : '执行中',
      tone: 'live',
      sub: stage.reassigned ? '已切换 · ' + switchLabel(stage.reassigned) : '',
    }
  }
  if (raw === 'waiting') {
    return {
      iconName: 'waiting',
      label: '等待依赖',
      tone: 'muted',
      sub: waitLabels.length ? '等待单元 ' + waitLabels.join('、') : '',
    }
  }
  if (raw === 'blocked' || (stage.current && r.status === 'blocked')) {
    const reason=r.verification?.review||''
    if(/证据|未验证|缺少指定交付|复核未完成/.test(reason))return {iconName:'paused',label:'复核待确认',tone:'warn',sub:reason}
    if(/受阻|返工|尚未完成|未完成/.test(reason))return {iconName:'paused',label:'待确认',tone:'warn',sub:reason}
    return { iconName: 'paused', label: '执行暂停', tone: 'warn', sub: switchLabel(stage.reassigned) }
  }
  if (raw === 'failed' || (stage.current && r.status === 'failed')) {
    return { iconName: 'failed', label: '执行失败', tone: 'err', sub: '' }
  }
  if (raw === 'interrupted' || (stage.current && r.status === 'interrupted')) {
    return { iconName: 'paused', label: '已暂停', tone: 'warn', sub: '' }
  }
  if (raw === 'finished' || doneRun || idx < r.index || r.integrated?.[idx]) {
    if (stage.review) {
      const verdict = r.verification?.review || ''
      if (verdict === '模型复核通过' || (!verdict && stage.reviewVerdict === 'PASS' && stage.outcome === 'ok'))
        return { iconName: 'done', label: '验收通过', tone: 'ok', sub: '' }
      if (/未通过|拒绝|失败/.test(verdict)) return { iconName: 'failed', label: '验收未通过', tone: 'err', sub: '' }
      return { iconName: 'done', label: '复核结束', tone: 'muted', sub: '' }
    }
    return {
      iconName: 'done',
      label: '步骤结束',
      tone: 'ok',
      sub: stage.elapsed ? formatDuration(stage.elapsed) : '',
    }
  }
  return {
    iconName: 'waiting',
    label: waitLabels.length ? '等待依赖' : '待执行',
    tone: 'muted',
    sub: waitLabels.length ? '等待单元 ' + waitLabels.join('、') : '',
  }
}

// Keep the position in the plan separate from the count of finished steps.
// Parallel workers and rework can finish in a different order.
export function stageProgress(run) {
  const stages=run.stages||[]
  if(stages.length<2)return null
  const finished=['completed','merged','review_ready'].includes(run.status)
  const meta=stages.map((stage,i)=>stageStateMeta(stage,run,i))
  const current=stages.flatMap((stage,i)=>stage.current||stage.state==='running'?[i]:[])
  const failed=meta.findIndex(m=>m.tone==='err')
  const warn=meta.findIndex(m=>m.tone==='warn')
  const flagged=failed>=0?failed:warn
  const index=flagged>=0?flagged:current[0]??Math.min(stages.length-1,Math.max(0,run.index??0))
  const warning=run.quotaWait?'等待额度恢复':run.pendingQuestion?'等待答复':
    run.verificationSummary?.state==='failed'&&finished?'验收未通过':
    flagged>=0?meta[flagged].label:
    ({blocked:'执行受阻',interrupted:'已暂停',failed:'执行失败',needs_approval:'等待审批',discarded:'已放弃'})[run.status]
  const state=warning?'attention':finished?'finished':'active'
  const done=stages.filter((s,i)=>(s.state==='finished'||meta[i].tone==='ok')&&meta[i].tone!=='err').length
  return {state,index,meta,done,total:stages.length,current,
    label:warning||(current.length>1?'并行执行':meta[index]?.label||'正在准备')}
}

export function renderStageContextAndHandoff({ stage, stageIdx, stages, r, el, btn, icon, openFile }) {
  const handoff = stage?.handoff
  const cm = stage?.contextMetrics
  const subtasks = (r.dynamicSubtasks || []).filter((st) => st.index === stageIdx)
  const hasHandoff = !!(
    handoff &&
    (handoff.outputs?.length ||
      handoff.contracts?.length ||
      handoff.decisions?.length ||
      handoff.files?.length ||
      handoff.inspected?.length ||
      handoff.checks?.length ||
      handoff.remaining?.length ||
      handoff.claimedComplete?.length)
  )
  const hasCm = !!(
    cm &&
    (Number.isFinite(cm.estimatedTokens) ||
      cm.saved > 0 ||
      cm.sharedSaved > 0 ||
      cm.handoffTokens > 0 ||
      cm.locations?.length ||
      cm.direct ||
      cm.inherited ||
      cm.reused)
  )
  if (!hasHandoff && !hasCm && !subtasks.length && !stage?.rework?.issues?.length) return null

  const det = el('details', '', 'handoffInspector')
  const parts = []
  if (hasHandoff) parts.push('交接成果')
  if (hasCm) parts.push('上下文' + (Number.isFinite(cm.estimatedTokens) ? ` (~${formatTok(cm.estimatedTokens)} tok)` : ''))
  if (subtasks.length) parts.push(`${subtasks.length} 个子任务`)
  if (stage?.rework?.issues?.length) parts.push('返工详情')
  const sum = el('summary', '', 'handoffSummary')
  sum.append(icon('criteria', 13), el('span', parts.join(' · ')))
  if (cm?.over) sum.append(el('span', '接近上限', 'handoffMiniBadge warn'))
  if (handoff?.claimedComplete?.length && !(handoff.checks || []).some((c) => (c[1] ?? c.status) === 'done')) {
    sum.append(el('span', '模型自述完成', 'handoffMiniBadge muted'))
  }
  det.append(sum)

  const body = el('div', '', 'handoffBody')

  if(stageIdx===stages.length-1&&r.report?.calls&&r.report.executionUnits){
    const report=r.report, m=report.reviewMetrics
    const block=el('div','','handoffSection')
    block.append(el('strong','编排记录'),el('p',[
      report.deliveryState,
      '规划 '+report.planningCalls+' 次','执行 '+report.executionCalls+' 次','复核 '+report.reviewCalls+' 次',
      report.reworkCalls?'其中返工或重跑 '+report.reworkCalls+' 次':'',
      report.correctedValidations?'已纠正验收误判 '+report.correctedValidations+' 次（保留用量）':'',
      report.firstFeedbackMs!=null?'首次响应 '+formatDuration(report.firstFeedbackMs):'',
      report.readyMs!=null?'发送至待验收 '+formatDuration(report.readyMs):'',
      report.deliveryMs!=null?'发送至交付 '+formatDuration(report.deliveryMs):'',
      report.reusedSessions?'复用会话 '+report.reusedSessions+' 次':'',
      report.localChecks?.length?'本地检查 '+report.localChecks.filter(c=>c.ok).length+'/'+report.localChecks.length:'',
      report.verifiedFiles?'已检查 '+report.verifiedFiles+' 个文件存在性':'',
      m?.evaluated?(m.firstPass===100?'首次复核通过':'首次复核未通过'):'',
      m?.recovery!=null?'返工后通过率 '+m.recovery+'%':'',
      m?.inconclusive?'缺证或阻塞占比 '+m.inconclusive+'%':'',
    ].filter(Boolean).join(' · ')))
    if(report.verification){
      const v=report.verification
      block.append(el('p',['执行 '+v.execution,'自测 '+v.test,'独立复核 '+v.review,...v.observations].join(' · ')))
    }
    for(const check of report.unresolvedChecks||[]){
      block.append(el('p',['待核 · 第 '+check.step+' 步',check.label,check.version,check.reason,check.next].join(' · ')))
    }
    for(const entry of report.observedUsage||[]){
      const points=Object.entries(entry.windows).map(([key,w])=>(key==='weekly'?'每周':'5H')+' '+Number(w.points.toFixed(4))+' 个百分点')
      block.append(el('p',[entry.agent,entry.group,...points].filter(Boolean).join(' · ')))
    }
    if(report.measuredCalls!=null&&report.measuredCalls<report.calls){
      const names={baseline:'缺少调用前读数',missing:'缺少额度数据',overlap:'并发消耗无法归属',identity:'账号变化',stale:'读数过期或窗口不明确',timeout:'采样超时',unavailable:'刷新失败',cached:'仅有缓存',reset:'窗口重置或额度回升',cancelled:'调用取消',signedOut:'未登录',pending:'等待读数',interrupted:'采样期间进程退出',unsupported:'渠道不支持'}
      const notes=(report.samplingGaps||[]).map(k=>names[k]).filter(Boolean)
      block.append(el('p',[report.measuredCalls?'额度采样覆盖 '+report.measuredCalls+'/'+report.calls+' 次':'暂无有效额度采样',...notes].join(' · ')))
    }
    body.append(block)
  }
  // 1. Rework details
  if (stage?.rework?.targets?.length || stage?.rework?.issues?.length) {
    const rw = el('div', '', 'handoffSection warn')
    rw.append(el('strong', '定向返工范围'))
    if (stage.rework.targets?.length) {
      rw.append(el('p', '目标工作项：' + stage.rework.targets.join('、')))
    }
    if (stage.rework.issues?.length) {
      const ul = el('ul')
      for (const iss of stage.rework.issues) ul.append(el('li', String(iss)))
      rw.append(ul)
    }
    body.append(rw)
  }

  // 2. Context metrics
  if (hasCm) {
    const sec = el('div', '', 'handoffSection')
    sec.append(el('strong', '本次上下文概览'))
    const metrics = el('div', '', 'cmPillRow')
    if (Number.isFinite(cm.estimatedTokens)) {
      const bud = Number.isFinite(cm.tokenBudget) && cm.tokenBudget > 0 ? ` / ${formatTok(cm.tokenBudget)}` : ''
      metrics.append(el('span', `预估发送 ${formatTok(cm.estimatedTokens)}${bud} tok`, 'cmPill' + (cm.over ? ' warn' : '')))
    }
    if (Number.isFinite(cm.handoffTokens) && cm.handoffTokens > 0) {
      metrics.append(el('span', `上游交接 ~${formatTok(cm.handoffTokens)} tok`, 'cmPill'))
    }
    const savedChars = (cm.saved || 0) + (cm.sharedSaved || 0)
    if (savedChars > 0) {
      metrics.append(el('span', `去重与节选 ~${savedChars.toLocaleString()} 字符`, 'cmPill ok'))
    }
    if (cm.direct) metrics.append(el('span', `直接引用 ${cm.direct}`, 'cmPill'))
    if (cm.inherited) metrics.append(el('span', `继承上下文 ${cm.inherited}`, 'cmPill'))
    if (cm.reused) metrics.append(el('span', `复用成果 ${cm.reused}`, 'cmPill ok'))
    sec.append(metrics)

    if (Array.isArray(cm.locations) && cm.locations.length) {
      const filesRow = el('div', '', 'handoffFiles')
      for (const loc of cm.locations.slice(0, 12)) {
        const p = typeof loc === 'string' ? loc : loc?.file ?? loc?.path
        if (!p) continue
        const stale = loc && typeof loc === 'object' && loc.current === false
        const chip = btn(p.split('/').pop() || p, () => openFile?.(p), 'handoffFileChip' + (stale ? ' stale' : ''), p + (stale ? '（文件版本已更新）' : ''))
        chip.type = 'button'
        if (stale) chip.append(el('small', '已变更'))
        filesRow.append(chip)
      }
      sec.append(filesRow)
    }
    body.append(sec)
  }

  // 3. Structured Handoff
  if (hasHandoff) {
    const sec = el('div', '', 'handoffSection')
    const head = el('div', '', 'handoffSecHead')
    const sourceNum = String(stageIdx + 1).padStart(2, '0')
    head.append(el('strong', `单元 ${sourceNum} 结构化交接`))
    if (handoff.claimedComplete?.length) {
      head.append(el('small', '模型自述已完成（独立验收请看交付证据）', 'handoffClaimNote'))
    }
    sec.append(head)

    const addList = (labelText, arr) => {
      if (!Array.isArray(arr) || !arr.length) return
      const grp = el('div', '', 'handoffSubBlock')
      grp.append(el('span', labelText, 'handoffSubLabel'))
      const ul = el('ul')
      for (const v of arr.slice(0, 12)) ul.append(el('li', String(v)))
      grp.append(ul)
      sec.append(grp)
    }
    addList('已完成与产出', handoff.outputs)
    addList('关键约定', handoff.contracts)
    addList('技术决策', handoff.decisions)
    addList('待处理 / 遗留', handoff.remaining)

    const allFiles = [...new Set([...(handoff.files || []), ...(handoff.inspected || [])])].filter(Boolean)
    if (allFiles.length) {
      const grp = el('div', '', 'handoffSubBlock')
      grp.append(el('span', '涉及文件', 'handoffSubLabel'))
      const row = el('div', '', 'handoffFiles')
      for (const f of allFiles.slice(0, 14)) {
        const chip = btn(f.split('/').pop() || f, () => openFile?.(f), 'handoffFileChip', f)
        chip.type = 'button'
        row.append(chip)
      }
      grp.append(row)
      sec.append(grp)
    }

    if (Array.isArray(handoff.checks) && handoff.checks.length) {
      const grp = el('div', '', 'handoffSubBlock')
      grp.append(el('span', '该步验证记录', 'handoffSubLabel'))
      const ul = el('ul')
      for (const c of handoff.checks) {
        const status = c[1] ?? c.status
        const st = status === 'done' ? '通过' : status === 'failed' ? '失败' : '未知'
        ul.append(el('li', `${st} · ${c[0] || c.label || c.command || '命令检查'}${c.version ? ' · ' + c.version : ''}`))
      }
      grp.append(ul)
      sec.append(grp)
    }
    body.append(sec)
  }

  // 4. Dynamic Subtasks (if conductor dispatched children under this stage)
  if (subtasks.length) {
    const sec = el('div', '', 'handoffSection')
    sec.append(el('strong', `动态委派子任务 (${subtasks.length})`))
    const list = el('div', '', 'subtaskList')
    for (const [si, st] of subtasks.entries()) {
      const row = el('div', '', 'subtaskRow')
      const tok = Array.isArray(st.meter) ? st.meter.reduce((n, m) => n + (Number.isFinite(m?.total) ? m.total : 0), 0) : null
      const kind=({files:'文件交付',research:'查证',draft:'草稿'})[st.delivery]
      const status=({ok:'完成',partial:'未完成',blocked:'受阻',failed:'失败',conflict:'冲突',limited:'额度接力'})[st.status]
      row.append(
        el('strong', st.title || `子任务 ${si + 1}`),
        el('small', [st.model || st.agent, kind, status, st.elapsed ? formatDuration(st.elapsed) : '', tok ? formatTok(tok) + ' tok' : ''].filter(Boolean).join(' · ')),
      )
      if(st.mergedFiles?.length)row.append(el('small','已合入 '+st.mergedFiles.join('、')))
      if(st.missingFiles?.length)row.append(el('small','缺少 '+st.missingFiles.join('、')))
      list.append(row)
    }
    sec.append(list)
    body.append(sec)
  }

  det.append(body)
  return det
}
