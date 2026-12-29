import {createHash} from 'node:crypto'
import {resumable} from './agent-dialog.mjs'
import {memoryRevision} from './preferences.mjs'
import {agentConfig} from './agents.mjs'
import {modelSlot,modelToken} from './relay.mjs'

export const sessionLimit=6
export const sessionTTL=45*60*1000
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const validOffset=(after,length)=>Number.isInteger(after)&&after>=0&&after<=length
const fresh=entry=>Number.isFinite(entry.updatedAt)&&entry.updatedAt<=Date.now()&&Date.now()-entry.updatedAt<sessionTTL

// Quota pools may share an identity. Bind both the profile and the account.
export function sessionBinding(engine,agent,run,step){
  const meta=step?.node?.meta
  const scope=run?[
    run.cwd,!!run.direct,!!run.interactive,meta?.restrict,
    run.readOnlyRun||run.readOnlyDirect||step?.review||step?.readOnly||meta?.readonly?'readonly':
      meta?.restrict==='workspace'?'default':run.fullAccess?'full':run.taskPermission||engine.permission?.()||'default'
  ]:'readonly'
  return digest([agent,engine.scheduler?.quotaKey?.(agent),engine.scheduler?.quotaIdentity?.(agent),
    memoryRevision(engine.root),scope])
}

export function normalizeSlot(token){
  const {agent,model}=modelSlot(token)
  return modelToken({agent,model})
}
// Offsets are physical positions, in snapshots for a task or in turns for a chat.
// A task refreshes its guide in place. Other callers can require a matching revision.
export function sessionsFor(engine,owner,{revision,run}={}){
  if(!Array.isArray(owner?.sessionsByModel))return []
  const length=run?run.snapshots?.length:owner.turns?.length
  const slots=new Map()
  for(const entry of owner.sessionsByModel){
    if(typeof entry?.token!=='string'||!entry.token.startsWith('@')||!resumable(entry.protocol,entry.id)||!fresh(entry)||
       !validOffset(entry.after,length)||entry.after<(owner.contextStart||0)||entry.cwd!==run?.cwd)continue
    let token
    try{token=normalizeSlot(entry.token)}catch{continue}
    const {agent}=modelSlot(token)
    if(engine.agentNames?.().includes(agent)===false||engine.scheduler?.costReading?.(agent)?.reason==='signedOut'||
       agentConfig(agent,engine.commands).protocol!==entry.protocol||
       sessionBinding(engine,agent,run,owner)!==entry.binding||revision&&revision(entry.protocol)!==entry.revision)continue
    slots.set(token,{...entry,token})
  }
  return [...slots.values()].slice(-sessionLimit)
}

export function rememberSession(engine,owner,slots,{token,protocol,id,revision,context,run,size,after=owner.turns?.length}){
  token=normalizeSlot(token)
  const next=slots.filter(s=>s.token!==token)
  if(resumable(protocol,id))next.push({token,protocol,id,binding:sessionBinding(engine,modelSlot(token).agent,run,owner),
    revision,context,cwd:run?.cwd,size,after,updatedAt:Date.now()})
  owner.sessionsByModel=next.slice(-sessionLimit)
}
