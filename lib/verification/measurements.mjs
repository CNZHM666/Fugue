import {isEditAction} from '../activity.mjs'

// Optional telemetry for the review transcript. These lines never certify a check.
export const measured = output => /^BENCH\s+\d/im.test(output||'')
export const measurementLabel = row => 'BENCH '+row.count+' '+row.ms+'ms'

// Bind BENCH measurements to the final tree after the last file edit.
export function performanceEvidence(turns, tree) {
  let current = null, stale = null
  const pick = (slot, count, ms) => (!slot || count > slot.count ? { count, ms } : slot)
  for (const t of turns || []) {
    const actions = t.activities || []
    const lastChange = actions.findLastIndex(isEditAction)
    actions.forEach((a, i) => {
      if (a.kind !== '命令' || a.status !== 'done' || typeof a.output !== 'string') return
      for (const m of a.output.matchAll(/^BENCH (\d{1,10}) ([\d.]{1,16})ms\s*$/gm)) {
        const count = Number(m[1]), ms = m[2]
        if (!(count > 0) || !Number.isFinite(Number(ms))) continue
        if (tree && t.tree === tree && i > lastChange) current = pick(current, count, ms)
        else stale = pick(stale, count, ms)
      }
    })
  }
  return { current, stale }
}
