import {localDraft} from '/local-draft.mjs'
import {readIntent} from '/intent.mjs'
import { agentSummary } from '/agents.js'
import {
  normalizeDraftSteps,
  unitId,
  unitWorkItems,
  runnableSteps,
} from '/draft-graph.js'

export {explicitPlan} from '/launch.js'

function parseList(text, agents) {
  const steps = [],
    checks = []
  let title = '',
    checking = false
  for (let line of text.replaceAll('\t', '  ').split(/\r?\n/)) {
    if (!line.trim()) continue
    if (/^#+\s*验收(?:标准)?\s*$/.test(line)) {
      checking = true
      continue
    }
    if (!steps.length && !checking && /^#+\s+/.test(line)) {
      title = line.replace(/^#+\s+/, '')
      continue
    }
    line = line.trim().replace(/^(?:[-*+]|\d+[.)、])\s*/, '')
    if (/^\[[xX]\]\s*/.test(line)) continue
    line = line.replace(/^\[ \]\s*/, '')
    if (checking) {
      checks.push(line)
      continue
    }
    const item = { title: line, depth: 0, assignment: '' }
    const agent = /^@([\w-]+)(?::\S+)?\s+/.exec(line)
    if (agent && agents.includes(agent[1])) {
      item.assignment = agent[0].trim()
      item.title = line.slice(agent[0].length)
    }
    steps.push(item)
  }
  return { title, steps: normalizeDraftSteps(steps), checks }
}

function summarizeDraftForRefine(d) {
  return [
    '# ' + d.title,
    '',
    ...d.steps.map((s, idx) => {
      const work = unitWorkItems(s)
      const head = `${String(idx + 1).padStart(2, '0')} ${s.assignment ? s.assignment + ' ' : ''}${s.title}`
      return work.length ? head + '\n' + work.map((w) => '  - ' + w).join('\n') : head
    }),
    '',
    '## 验收',
    ...d.checks.map((s) => '- ' + s),
  ].join('\n')
}

export function goalPlanner({
  api,
  report,
  notebook,
  current,
  chooseLocal,
  clear,
  converse,launchAuto,planning,refreshComposer,
}) {
  let writing = Promise.resolve()
  const write = (root, draft, id=draft?.pendingId) => {
    const payload = structuredClone(draft)
    writing = writing
      .catch(() => {})
      .then(() => api(id?'pending':'goal-draft', { root, id, draft: payload }))
    return writing
  }

  function resume(root, d) {
    if (current().root !== root) return
    refreshComposer?.()
    if(d)return open({saved:d})
  }

  async function open({
    submittedAt=Date.now(),
    title,
    assignment,
    initial,
    quick,
    origin,
    reference,
    saved,
    explicit,
    fixed = false,
    files,
    planner,plannerPicked,
    discussionId,discussionThrough,
    modeKind = '',
  }) {
    const state = current(),
      { root, agents } = state
    if(planning(root))return report('当前项目正在自动规划')
    await notebook.flush()

    if (current().root !== root) return
    assignment = saved?.assignment || assignment
    const stale = (token) => token && !agents.includes(token.slice(1).split(':')[0])
    function clearModel(step) {
      if (!step.hint) return
      const { taskId, title, sharedTitle, markdown, needs, items, workItems, role, dependsOn, area, independent, locations, history, level, domain } = step.hint
      step.hint = { taskId, title, sharedTitle, markdown, needs, items, workItems, role, dependsOn, area, independent, locations, history, level, domain }
    }
    const orphaned = saved && stale(assignment)
    const staleExecution=saved?.executionAccount&&!agents.includes(saved.executionAccount)
    if(orphaned||staleExecution){
      const cfg=state.scheduling
      const linked=cfg.inheritAccount!==false&&cfg.planner?.split(':')[0]==='@'+cfg.plannerOwner&&cfg.plannerOwner
      const replacement=orphaned?(linked||state.routingOwner):assignment.slice(1).split(':')[0]
      if(!agents.includes(replacement))throw Error('原账号已移除，请在当前项目中选择可用模型。')
      if(!confirm('草稿原账号已移除。使用「'+agentSummary(replacement)+'」重新分配自动步骤？手动指定的步骤仍需单独确认。'))return
      if(orphaned)saved.assignment=assignment='@'+replacement
      if(staleExecution)delete saved.executionAccount
      for(const s of saved.steps)if(!s.assignment)clearModel(s)
    }
    let provider = assignment.slice(1).split(':')[0]
    const parsed = parseList(title || '', agents)
    const manual = !discussionId&&(!!explicit || !!parsed.title || /(?:^|\n)\s*[-*] \[.\]/.test(title || ''))
    const initialSteps = explicit ? normalizeDraftSteps(explicit.steps) : initial?.length
      ? normalizeDraftSteps(initial.map((s) => ({ title: s, depth: 0, assignment: '' })))
      : manual
        ? parsed.steps
        : title?.split('\n').slice(1).filter(Boolean).length
          ? parsed.steps.slice(1)
          : normalizeDraftSteps([{ title: title || '', depth: 0, assignment: '' }])
    if(explicit) initialSteps.forEach((step,i)=>{
      if(step.assignment)step.hint.choice='explicit'
      if(i)step.hint.needs=[unitId(initialSteps[i-1])]
    })
    if(initial&&reference)initialSteps.forEach((step,i)=>{
      if(i)step.hint.needs=[unitId(initialSteps[i-1])]
    })
    if(explicit && !explicit.ready) assignment = "@"+provider
    const d = saved || {
      submittedAt,
      title: explicit?.title || (manual ? parsed.title || '新任务' : (title || '').split('\n')[0]),
      assignment,
      origin,
      reference,
      files,
      plannerChoice: planner,plannerPicked,
      discussionId,discussionThrough,
      modeKind: modeKind || '',
      readOnly: modeKind === 'plan' ? true : undefined,
      auto: explicit && !explicit.ready ? true : !fixed && !assignment.includes(':'),
      mode: state.scheduling?.mode || 'balanced',
      pool: [provider],
      parallel: !explicit,
      retry: modeKind === 'plan' ? false : true,
      reviewer: '',
      steps: initialSteps,
      checks: parsed.checks.length
        ? parsed.checks
        : ['核对目标要求，列出实际结果和未验证项'],
    }
    d.usageId ??= crypto.randomUUID()
    d.steps = normalizeDraftSteps(d.steps)
    if(saved&&d.steps.some(s=>!s.skip&&s.title.trim()))d.steps=runnableSteps(d.steps)
    if (saved) {
      const cfg=state.scheduling
      if(d.auto&&cfg.planner&&agents.includes(cfg.plannerOwner)&&cfg.inheritAccount!==false&&cfg.planner===d.plannerChoice&&cfg.plannerOwner!==provider){
        d.assignment=assignment='@'+cfg.plannerOwner
        provider=cfg.plannerOwner
        for(const s of d.steps)if(!s.assignment)clearModel(s)
      }
      if (stale(d.plannerChoice)) d.plannerChoice = ''
      if (stale(d.reviewer) || stale(d.review?.token)) {
        d.reviewChosen = false
        d.reviewer = ''
        delete d.review
        d.reviewRequired = true
      }
      for (const s of d.steps) {
        if (stale(s.hint?.token)) clearModel(s)
        if (stale(s.assignment)) report('指定账号不可用，请重新选择执行模型。')
      }
    }
    if (!d.reviewChosen) d.reviewer = ''
    d.checks = d.checks?.filter(c => c.trim()) || []
    if (!d.checks.length) d.checks.push('按用户要求验证本次修改，说明验证结果及未验证项')
    d.mode ??= 'balanced'
    d.pool ??= [provider]
    if (!d.steps.length) d.steps = normalizeDraftSteps([{ title: '', depth: 0, assignment: '' }])

    d.originalRequest??=title||d.title
    if(readIntent(d.originalRequest))d.readOnly=true
    const inline=(!d.plannerChoice||d.mode==='economy')&&!d.discussionId&&d.auto&&localDraft({...d,files:d.files?.id})
    if(!d.discussionId && quick && !saved && !manual && !initial && !origin && d.auto &&
       (inline||d.plannerChoice) && (state.scheduling.autoExecute || d.modeKind==='plan')){
      const local=await chooseLocal(root)
      if(current().root!==root)return
      const refine=String(title).includes('\n')?{steps:summarizeDraftForRefine(d),checks:d.checks}:undefined
      return launchAuto({root,draft:d,revision:state.plan.revision,...local,refine,
        language:document.documentElement.lang},clear)
    }
    const ok=await converse(d,{saved:!!saved,quick,manual:manual||!!initial||!!origin})
    if(ok&&saved&&!d.pendingId)await write(root,null)
  }

  let opening=0
  open.pending=async id=>{
    const ticket=++opening,root=current().root
    await notebook.flush()
    const {draft}=await api('pending',{root,id})
    if(ticket===opening&&current().root===root)await open({saved:draft})
  }
  open.status = () => {}
  open.currentDraft = () => null
  open.leave = async () => {}
  open.flush = async () => { await writing }
  open.readDraft = async root=>{
    await writing.catch(()=>{})
    return api('goal-draft',{root})
  }
  open.restore = async (root,prepared) => {
    if (!root || planning(root)) return
    const { draft } = prepared || await open.readDraft(root)
    if (current().root === root) await resume(root, draft)
  }
  return open
}
