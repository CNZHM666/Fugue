import path from 'node:path'
import fs from 'node:fs'

// Pin project consent to the live identity at launch. The session cache is
// deliberately in memory and dies with the task object or process.
const sessions=new WeakMap()
export function projectApprovalScope(scheduler,agent,cwd){
  const account=scheduler?.approvalIdentity?.(agent)
  return request=>{
    if(!account||scheduler.approvalIdentity(agent)!==account)return
    return approvalRule(request,cwd,agent,account)
  }
}
export function taskConsent(run,scheduler,agent,cwd){
  const binding=()=>scheduler?.approvalIdentity?.(agent)||scheduler?.quotaKey?.(agent)||agent
  const owner=binding()
  if(!sessions.has(run))sessions.set(run,new Set())
  const grants=sessions.get(run)
  const key=a=>!a.host&&owner===binding()&&approvalRule(a,cwd,agent,owner)
  return {
    allowed:a=>grants.has(key(a)),
    eligible:a=>!!key(a),
    remember(a){
      const rule=key(a)
      if(!rule)throw Error('账号或命令已变化，请重新确认授权。')
      grants.add(rule)
    },
  }
}

// Exact, literal invocations only. Never remember an arbitrary shell, script
// name, option, environment assignment, path traversal or chained command.
function safeCommand(command){
  if(typeof command!=='string'||command.length>512||!/^[a-zA-Z0-9_./\\: -]+$/.test(command)||command.includes('..')&&!/^go (?:test|build) \.\/\.\.\.$/.test(command))return
  const cmd=command.trim().replace(/ +/g,' ')
  if(/^(?:python(?:3)?(?:\.exe)? -m pip|pip3?|npm|pnpm|yarn|node|python3?|git|cargo|go) --version$/.test(cmd)||
     /^(?:npm|pnpm|yarn|bun)(?:\.cmd)? (?:run )?(?:test|check|lint|build|typecheck|test:unit|test:ci|build:dev|build:prod)(?: -- (?:--runInBand|--coverage))?$/.test(cmd)||
     /^git (?:status(?: --short| --porcelain| -s)?|diff(?: --check| --stat| --name-only| --cached)?|branch --show-current|rev-parse HEAD)$/.test(cmd)||
     /^(?:cargo (?:check|test|build)|go (?:test|build) \.\/\.\.\.|(?:python3? -m )?pytest(?: -q)?|tsc --noEmit)$/.test(cmd)||
     /^node --test(?: (?:\.[\\/])?(?:[\w-]+[\\/])*[\w.-]+\.(?:test|spec)\.[cm]?js)*$/.test(cmd)&&!cmd.slice('node --test'.length).includes(' -')&&!/ [\\/]/.test(cmd)||
     /^node --check (?:\.[\\/])?(?:[\w-]+[\\/])*[\w][\w.-]*\.[cm]?js$/.test(cmd)&&!cmd.startsWith('node --check -'))return cmd
}
function directory(root,cwd){
  if(!root||typeof cwd!=='string'||!cwd)return
  const rel=path.relative(path.resolve(root),path.resolve(cwd))
  if(!rel)return ''
  if(path.isAbsolute(rel)||rel.split(path.sep).some(s=>s==='..'||s.toLowerCase()==='.git'))return
  try{
    const actual=path.relative(fs.realpathSync(root),fs.realpathSync(cwd))
    if(actual!==rel||!fs.statSync(cwd).isDirectory())return
    return rel.split(path.sep).join('/')
  }catch{return}
}
export function approvalRule(a,cwd,agent,account){
  if(!account||a.singleUse)return
  if(a.host){
    if(!/^[a-z0-9.-]+(?::\d+)?$/i.test(a.host)||!/^https?$/i.test(a.protocol))return
    return JSON.stringify([agent,a.protocol.toLowerCase(),a.host.toLowerCase(),account])
  }
  const cmd=safeCommand(a.command)
  if(!cmd)return
  const rel=directory(cwd,a.cwd)
  if(rel===undefined)return
  return JSON.stringify([agent,'command',rel?'['+rel+'] '+cmd:cmd,account])
}
export const ruleLabel=rule=>rule&&JSON.parse(rule)[2]
