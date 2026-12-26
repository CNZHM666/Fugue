// One migration per Fugue home. A saved refusal always wins over a grant.
export function migrateRelay(projects, commands, historical = []) {
  const prefs = Object.values(projects).filter(Boolean)
  const relay = {}
  for (const p of prefs) {
    if (!p.relay) for (const id of p.pool || []) {
      if (!commands[id]?.keyProfile) relay[id] ??= true
    }
    for (const [id, enabled] of Object.entries(p.relay || {})) {
      if (typeof enabled === 'boolean' && relay[id] !== false) relay[id] = enabled
    }
  }
  for (const [id, profile] of Object.entries(commands)) {
    if (profile?.profileDir && profile.label) relay[id] ??= !profile.keyProfile
  }
  const modes = prefs.map(p => p.failover).filter(Boolean)
  const switchOn = modes.every(m => m === 'pool-wait' || m === 'auto')
  const hours = [...new Set(prefs.map(p => p.resumeHours).filter(Boolean))]
  const resume = hours.length <= 1 && modes.every(m => m === 'pool-wait' || m === 'wait')
  const failover = switchOn ? (resume ? 'pool-wait' : 'auto') : (resume ? 'wait' : 'pause')
  const pending = historical.filter(id => !Object.hasOwn(relay,id) && !commands[id]?.keyProfile)
  return {relay, failover, resumeHours:hours.length === 1 ? hours[0] : '', pending, hoursConflict:hours.length > 1}
}

export function projectSettings(settings) {
  const {relay, failover, relayScope, resumeHours, ...project} = settings
  return project
}

export function withRelay(project, global) {
  return {...project, relay:{...global.relay}, relayScope:global.relayScope??'exact', failover:global.failover, resumeHours:global.resumeHours}
}
