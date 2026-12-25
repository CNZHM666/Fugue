import { createHash } from 'node:crypto'

// Only live provider readings can establish a link. The directory is used for
// display names and historical attribution, never to approve a login or route.
export function accountKey(data) {
  const id = data?.accountId
  if (typeof id !== 'string' || !id.trim()) return ''
  const normalized = value => typeof value === 'string' ? value.trim().toLowerCase() : ''
  const scope = [ 'codex', id, normalized(data.email), normalized(data.workspaceName) ]
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex')
}

export function recordBinding(directory, profile, key, time = Date.now()) {
  const history = directory.bindings[profile] ||= []
  if (history.at(-1)?.key === key || (!key && !history.length)) return false
  history.push({ since: history.length ? time : 0, key })
  // Preserve the boundary preceding the longest reporting period.
  const cutoff = time - 366 * 86400000
  while (history.length > 1 && history[1].since < cutoff) history.shift()
  return true
}

export function attribution(directory, profile, time) {
  return directory.bindings[profile]?.findLast(entry => entry.since <= time)?.key || ''
}
