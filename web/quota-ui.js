// Shared quota formatting, state thresholds, and lightweight client snapshot.
export const MEASURABLE_PROTOCOLS = new Set(['codex', 'claude', 'antigravity'])

export const WINDOW_LABELS = {
  '5h': '5 小时',
  weekly: '每周',
  spend_limit: '支出上限',
}

export const SHORT_WINDOW_LABELS = {
  '5h': '5H',
  weekly: '每周',
  spend_limit: '上限',
}

export function isMeasurable(r) {
  return MEASURABLE_PROTOCOLS.has(r?.protocol || r?.agent)
}

export function quotaState(value) {
  if (!Number.isFinite(value)) return 'unknown'
  if (value <= 15) return 'low'
  if (value <= 35) return 'warn'
  return 'ok'
}

export function classifyWindow(w) {
  const raw = String(w?.window || '').toLowerCase()
  if (raw === '5h' || /5\s*h|hourly|session|主要/i.test(raw)) return '5h'
  if (raw === 'weekly' || /week|7\s*d|次要|周/i.test(raw)) return 'weekly'
  if (raw === 'spend_limit' || /spend|支出/i.test(raw)) return 'spend_limit'
  if (w?.reset && w.reset > Date.now()) {
    const hrs = (w.reset - Date.now()) / 3600000
    if (hrs <= 8) return '5h'
    if (hrs > 24) return 'weekly'
  }
  return raw || 'window'
}

export function windowLabel(w) {
  const kind = typeof w === 'string' ? w : classifyWindow(w)
  return WINDOW_LABELS[kind] || (typeof w === 'string' ? w : w?.window) || '窗口'
}

export function shortWindowLabel(w) {
  const kind = typeof w === 'string' ? w : classifyWindow(w)
  return SHORT_WINDOW_LABELS[kind] || (typeof w === 'string' ? w : w?.window) || '窗口'
}

export function cleanGroupName(g) {
  return String(g || '')
    .replace(/ models$/i, '')
    .replace(/Claude and GPT/i, 'Claude / GPT')
    .trim()
}

export function sortWindows(list) {
  const rank = (w) => {
    const k = classifyWindow(w)
    return k === '5h' ? 0 : k === 'weekly' ? 1 : 2
  }
  return [...(list || [])].sort((a, b) => rank(a) - rank(b))
}

export function freshWindows(r) {
  const now = Date.now()
  return (r?.windows || []).filter(
    (w) =>
      now - w.at < 86400000 &&
      (!w.reset || w.reset > now) &&
      (Number.isFinite(w.remaining) || Number.isFinite(w.count)),
  )
}

export function worstRemaining(r) {
  const list = freshWindows(r)
    .filter((w) => Number.isFinite(w.remaining))
    .sort((a, b) => a.remaining - b.remaining)
  return list.length ? list[0].remaining : null
}

export function windowRemaining(r, kind) {
  const matches = freshWindows(r)
    .filter((w) => classifyWindow(w) === kind && Number.isFinite(w.remaining))
    .sort((a, b) => a.remaining - b.remaining)
  return matches.length ? matches[0].remaining : null
}

export function earliestReset(r) {
  const list = freshWindows(r)
    .filter((w) => w.reset && w.reset > Date.now())
    .sort((a, b) => a.reset - b.reset)
  return list.length ? list[0].reset : null
}

export function lastSyncAt(r) {
  const times = (r?.windows || []).map((w) => w.at).filter(Number.isFinite)
  return times.length ? Math.max(...times) : null
}

export function isStaleReading(r) {
  const wins = freshWindows(r)
  if (!wins.length) return false
  return !!(r.cached || r.unavailable || wins.some((w) => Date.now() - w.at > 180000))
}

export function formatDateTime(ts) {
  if (!ts) return ''
  return new Date(ts).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatSyncTime(ts) {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60000) return '刚刚同步'
  const mins = Math.floor(diff / 60000)
  if (mins < 60) return `${mins} 分钟前`
  return formatDateTime(ts)
}

export function formatResetRelative(ts) {
  if (!ts) return ''
  const diff = ts - Date.now()
  if (diff <= 0) return '即将重置'
  const mins = Math.round(diff / 60000)
  if (mins < 60) return mins + ' 分钟后'
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) return remMins >= 10 ? `${hours} 小时 ${remMins} 分后` : `${hours} 小时后`
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  if (days < 7) return remHours ? `${days} 天 ${remHours} 小时后` : `${days} 天后`
  return formatDateTime(ts)
}

export function formatPlanLabel(plan) {
  if (!plan || typeof plan !== 'string') return ''
  const clean = plan.trim()
  if (!clean) return ''
  if (/^api\s*key$/i.test(clean)) return 'API Key'
  if (/^(vip|svip)$/i.test(clean)) return clean.toUpperCase()
  return clean.replace(/^./, (s) => s.toUpperCase())
}

export function accountIdentity(r) {
  return (r?.email || r?.identity || '').trim()
}

export function shortAccountName(r, agentLabel) {
  if (r.nickname) return r.nickname
  const name = agentLabel(r.agent)
  if (!r.multiple) return name
  const proto = r.protocol || r.agent
  const prefix = agentLabel(proto) + ' · '
  if (proto === 'cursoragent' && name.startsWith('Cursor Agent · '))
    return name.slice('Cursor Agent · '.length)
  return name.startsWith(prefix) ? name.slice(prefix.length) : name
}

// Display grouping only. Cached readings can lack the live account binding.
function sameQuota(a,b){
  if(a.protocol!==b.protocol||a.login==='signed-out'||b.login==='signed-out')return false
  if(a.aliases?.includes(b.agent)&&b.aliases?.includes(a.agent))return true
  const email=accountIdentity(a).toLowerCase()
  if(a.protocol!=='codex'||!email.includes('@')||email!==accountIdentity(b).toLowerCase())return false
  if(a.workspaceName!==b.workspaceName||a.family&&b.family&&a.family!==b.family)return false
  if(a.sharedWith?.includes(b.agent)&&b.sharedWith?.includes(a.agent))return true
  if(a.verifiedAccount&&b.verifiedAccount||!a.cached&&!b.cached)return false
  if(!a.plan||a.plan!==b.plan||!/^plus$|^pro$/i.test(a.plan))return false
  return ['5h','weekly'].every(kind=>{
    const reset=r=>r.windows?.find(w=>classifyWindow(w)===kind)?.reset
    const x=reset(a),y=reset(b)
    return x>0&&y>0&&Math.abs(x-y)<60000
  })
}
export function accountRows(rows, active, settings = {}) {
  const result = [], seen = new Set()
  for (const row of rows) {
    if (seen.has(row.agent)) continue
    const profiles=[row]
    for(const other of rows){
      if(other!==row&&!seen.has(other.agent)&&profiles.every(p=>sameQuota(p,other)))profiles.push(other)
    }
    profiles.forEach(profile => seen.add(profile.agent))
    if (profiles.length === 1) { result.push(row); continue }
    const ids = profiles.map(p => p.agent)
    const preferred = settings.accountPolicy?.[row.family]?.default
    const primary = [active,preferred,...(settings.pool||[])].map(id=>profiles.find(p=>p.agent===id && p.available!==false)).find(Boolean)
      || profiles.find(p=>p.available!==false) || row
    const recent = profiles.reduce((a,b)=>(lastSyncAt(b)||0)>(lastSyncAt(a)||0)?b:a,primary)
    const totals = profiles.map(p=>p.week).filter(Number.isFinite)
    result.push({...primary, profiles, aliases:ids.filter(id=>id!==primary.agent),
      windows:recent.windows, cached:recent.cached, unavailable:recent.unavailable,
      week:totals.length ? totals.reduce((a,b)=>a+b,0) : undefined,
      waiting:profiles.flatMap(p=>p.waiting||[]).sort((a,b)=>Number(b.priority)-Number(a.priority)),
    })
  }
  return result
}

export function mergeReadings(rows, readings) {
  for (const reading of readings || []) {
    const row = rows.find(r=>r.agent===reading.agent)
    if (!row) continue
    const login = reading.login==='unknown' && row.login ? row.login : reading.login
    Object.assign(row,reading,{login,windows:reading.windows,cached:!!reading.cached,unavailable:!!reading.unavailable})
  }
  updateClientQuotaSnapshots(rows)
}

// Lightweight client-side cache updated by usageView & quotaRing so model pickers can display quota hints.
const clientSnapshots = new Map()

export function updateClientQuotaSnapshots(list) {
  if (!Array.isArray(list)) return
  for (const group of accountRows(list.filter(r=>r?.agent))) {
    const now = Date.now()
    const h5Wins = freshWindows(group)
      .filter((w) => classifyWindow(w) === '5h' && w.reset && w.reset > now)
      .sort((a, b) => a.reset - b.reset)
    const h5Reset = h5Wins.length ? h5Wins[0].reset : null
    for(const r of group.profiles||[group]){
      clientSnapshots.set(r.agent, {
        remaining: r.login==='signed-out'?null:worstRemaining(group),
        h5: r.login==='signed-out'?null:windowRemaining(group, '5h'),
        h5Reset: r.login==='signed-out'?null:h5Reset,
        weekly: r.login==='signed-out'?null:windowRemaining(group, 'weekly'),
        email: r.login==='signed-out'?'':accountIdentity(r),
        plan: formatPlanLabel(r.plan),
        login: r.login,
        nickname: r.nickname,
        aliases: r.login==='signed-out'?[]:group.profiles?.filter(p=>p!==r).map(p=>p.agent)||r.aliases||[],
      })
    }
  }
  if(typeof document!=='undefined')document.dispatchEvent(new Event('fugue:quota-updated'))
}

export function getClientQuotaSnapshot(agent) {
  return clientSnapshots.get(agent) || null
}
