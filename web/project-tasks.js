import {queueControls,isLive} from './conversation.js'

function taskBadge(run,routine,result,id){
  const fileCount=run?.files?.length??result?.fileCount??0
  const shortStatus=routine?'定时任务'
    :run?.archived?'已归档'
    :run?.pauseAfter?'即将暂停'
    :run?.status==='review_ready'?(fileCount>0?'待合并':'待确认')
    :run?.status==='running'||run?.status==='starting'?'执行中'
    :run?.status==='failed'?'执行失败'
    :run?.status==='blocked'?'待处理'
    :run?.status==='needs_approval'?'待审批'
    :run?.status==='interrupted'?'已暂停'
    :run?.status==='merged'?(result?.label||'已合并')
    :run?.status==='completed'?(result?.label||'已完成')
    :result?.label||(id?'查看详情':'待办')
  return fileCount>0&&!routine&&!run?.archived?`${shortStatus} · ${fileCount} 文件`:shortStatus
}

function taskCardState(run,routine){
  if(routine)return 'schedule'
  if(!run)return 'idle'
  if(run.archived)return 'archived'
  if(run.status==='running'||run.status==='starting')return 'running'
  if(run.status==='review_ready')return 'review'
  if(['needs_approval','blocked','interrupted'].includes(run.status))return 'attention'
  if(run.status==='failed')return 'failed'
  if(['completed','merged'].includes(run.status))return 'done'
  return 'idle'
}
export function taskCard(linkData,{current,el,action,icon,btn,openLink,onTaskAction,onTaskInput}){
  const {run:id,uid,routine,title,result,chat}=linkData
  const run=current()?.runs?.find(r=>r.id===id)
  const state=taskCardState(run,routine)
  const card=el('div','','linkedRun')
  card.dataset.state=state
  const link=action('',()=>openLink(linkData),'conversationTask')
  if(uid)link.dataset.uid=uid
  if(id)link.dataset.run=id
  const lead=el('span','','runCardLead')
  lead.append(icon(routine?'schedule':id?'taskBox':'clock',14))
  const badge=el('small',taskBadge(run,routine,result,id),'runCardState')
  badge.dataset.state=state
  badge.toggleAttribute('data-running',state==='running'&&!run?.pauseAfter)
  const sub=el('span','','runCardSub')
  sub.append(badge)
  link.append(lead,el('span',title,'runCardTitle'),sub)
  link.title=routine?'管理定时任务':id?'查看任务':'打开待办'
  card.append(link)
  if(run&&!run.archived&&chat){
    card.dataset.run=id
    if(result?.issue){
      const issue=el('span',result.issue,'runCardIssue')
      issue.title=result.issue
      sub.append(issue)
    }else if(result?.checks>0){
      const allPass=result.passed===result.checks
      const chk=el('span','','runCardCheck '+(allPass?'ok':'warn'))
      chk.append(icon(allPass?'check':'shieldAlert',12),el('span',`检查 ${result.passed}/${result.checks} 通过`))
      sub.append(chk)
    }else if(state==='running'&&run.currentTitle&&run.currentTitle!==title){
      const cur=el('span','正在：'+run.currentTitle,'runCardHint')
      cur.title=run.currentTitle
      sub.append(cur)
    }else if((state==='attention'||state==='failed')&&result?.next&&result.next!=='打开任务审阅交付'){
      sub.append(el('span',result.next,'runCardHint'))
    }
    const tools=el('div','','runCardTools')
    if(isLive(run))tools.append(action('停止',()=>onTaskAction(linkData,'stop'),'runCardBtn danger'))
    if(isLive(run)?!run.interactive:run.canFollowUp){
      tools.append(action('补充',()=>onTaskInput(linkData),'runCardBtn'))
    }
    tools.append(action(run.status==='review_ready'?'查看变更':'查看详情',()=>openLink(linkData),'runCardBtn primary'))
    card.append(tools)
    if(chat.queue.length){
      const queue=el('div','','messageQueue')
      queueControls(queue,chat.queue,{el,btn,icon,edit:i=>onTaskAction(linkData,'edit',i),send:isLive(run)?i=>onTaskAction(linkData,'promote',i):null})
      card.append(queue)
    }
  }
  return card
}

// Lightweight task-link status synchronizer for discussion threads (left sidebar is the single task navigation surface).
export function projectTasks({ open, label }) {
  let allRows = []
  function load(_root, entries) {
    allRows = Array.isArray(entries) ? entries : []
  }
  function select() {
    for (const link of document.querySelectorAll('#discussion .conversationTask')) {
      if (!link.dataset.run && !link.dataset.uid) continue
      const entry = allRows.find(e => link.dataset.run ? e.run?.id === link.dataset.run : e.node?.meta?.uid === link.dataset.uid)
      const run = entry?.run
      const badge = link.querySelector('small')
      if (!run) {
        badge?.removeAttribute('data-running')
        if (link.dataset.run && badge && !badge.textContent) badge.textContent = '暂不可用'
        continue
      }
      if (!link.dataset.run) {
        link.title = '查看任务'
        link.onclick = () => open(null, run)
      }
      if (badge) {
        const state = entry.group==='archived'?'archived':taskCardState(run)
        const card = link.closest('.linkedRun')
        if (card) card.dataset.state = state
        badge.dataset.state = state
        if (run.loop) badge.title = [run.loop.summary, run.loop.issue, run.loop.next].filter(Boolean).join(' · ')
        badge.toggleAttribute('data-running', entry.group !== 'archived' && !run.pauseAfter && run.status === 'running')
        if(badge.classList.contains('runCardState') && link.dataset.run){
          if(state==='archived')badge.textContent='已归档'
          else if(!['completed','merged'].includes(run.status))badge.textContent=taskBadge(run,null,null,run.id)
          continue
        }
        badge.textContent = entry.group === 'archived'
          ? '已归档'
          : run.pauseAfter
            ? '即将暂停'
            : (run.loop?.summary || label(run) || '') + (run.status === 'running' && run.steps > 1 ? ' · ' + Math.min(run.index + 1, run.steps) + '/' + run.steps : '')
      }
    }
  }
  return { load, select }
}
