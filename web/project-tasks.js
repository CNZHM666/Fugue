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
        if (run.loop) badge.title = [run.loop.summary, run.loop.issue, run.loop.next].filter(Boolean).join(' · ')
        badge.toggleAttribute('data-running', entry.group !== 'archived' && !run.pauseAfter && run.status === 'running')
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
