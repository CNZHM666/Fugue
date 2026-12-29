import {testPipeline} from './powershell.mjs'
import {stripShellWrapper,isTestCmd} from '../activity.mjs'

// Read the shape of a recorded invocation. No script fragments are executed.
// The Windows CLI can render a single -Command argument in adjacent quoted
// pieces around $variables and single quotes.
function statements(label){
  let body=stripShellWrapper(label)
  if(/^'\$(?:ErrorActionPreference|env:npm_config_offline)=['"]/.test(body)&&body.endsWith('"'))
    body=body.slice(1,-1)
  return body.replace(/'"'/g,"'").replace(/"'\$(?=env:npm_config_offline=)/g,'$')
    .replace(/@'\r?\n[\s\S]*?\r?\n'@/g,"''")
    .split(/[;\r\n]/).map(s=>s.trim()).filter(Boolean)
}

const status=/^git (?:--no-optional-locks )?status (?:--short|--porcelain|-s)$/
const diff=/^git diff (?:HEAD )?--check$/
const syntax=/^node --check [\w./-]+$/
const offline=/^\$env:npm_config_offline\s*=\s*(['"])true\1$/i
const stop=/^\$ErrorActionPreference\s*=\s*(['"])Stop\1$/i
const write=/^(?:(?:''|'[^'\r\n]*')\s*\|\s*)?(?:Set-Content|Out-File|Add-Content)(?:\s+(?:[\w./\\-]+|'[^'\r\n]*'|"[\w./\\ -]+"))+$/i
const filter=/^(.*?)\s*(?:2>&1\s*)?\|\s*Select-(?:String\s+['"][^'"]+['"]|Object\s+-Last\s+\d+)$/i
const isCheck=p=>status.test(p)||diff.test(p)||syntax.test(p)

// Historical CLI transcripts sometimes append read-only source inspection
// to an otherwise complete TAP. Do not discard an environment change, a
// second command with side effects, or a failing check in the tail.
export function precedingTest(label){
  const [head,...tail]=statements(label)
  const inspection=/^(?:git diff|Get-Content) [\w./\\-]+(?: -Encoding UTF8)? \| Select-(?:Object -(?:Index \(\d+\.\.\d+\)|(?:First|Last) \d+)|String ['"^\w\\+.* -]+)$/i
  if(tail.length&&tail.every(p=>status.test(p)||diff.test(p)||inspection.test(p)))return head.replace(/\\"/g,'"')
}

export function commandSequence(action,testSpec){
  const parts=statements(action.label)
  if(parts.length<2)return
  const tests=[]
  let writes=false,env=false
  for(const p of parts){
    if(!tests.length&&stop.test(p))continue
    if(!tests.length&&offline.test(p)){env=true;continue}
    if(!tests.length&&write.test(p)){writes=true;continue}
    if(isCheck(p))continue
    const pipe=testPipeline(p)
    const filtered=pipe?.filtered?pipe.command:p.match(filter)?.[1]
    const command=filtered?filtered.replace(/ --offline$/,''):p
    const spec=testSpec(command)
    if(!spec||spec.log||!isTestCmd(command)||stripShellWrapper(command)!==command||/^['"]/.test(command))return
    tests.push({spec,command,filtered:!!filtered})
  }
  if(!tests.length)return
  const last=parts.at(-1)
  const tail=isCheck(last)?last:undefined
  const setup={writes,env,tail,checks:parts.filter(isCheck)}
  if(tests.every(t=>t.filtered)&&!writes&&action.status==='done'&&action.exitCode===0){
    const counts=[...(action.output||'').matchAll(/^# fail (\d+)\s*$/gm)]
    if(counts.length===tests.length&&counts.every(m=>+m[1]===0)&&!/^not ok /m.test(action.output))
      return {...setup,summaries:tests.map(t=>t.spec.cmd)}
    return
  }
  if(tests.length!==1||tests[0].filtered||!action.tap)return
  return {...setup,...tests[0]}
}

// Keep the original CLI activity, status and output untouched. The verification
// view orders writes before the test and separates the final command's result.
// A TAP outcome is not a measurement of an individual process exit code.
function splitActivity(a){
  const {sequence:s,...original}=a
  if(!s){
    if(a.kind==='命令'&&a.status==='done'&&a.tap?.fail>0&&isTestCmd(a.label))
      return [{...a,status:'failed',fromTap:true,scriptExitCode:a.exitCode,exitCode:1}]
    return [a]
  }
  const events=[]
  const context={kind:'命令',cwd:a.cwd,env:a.env}
  if(s.writes)events.push({kind:'写入',label:'测试前写入',status:'done'})
  if(s.summaries){
    for(const label of s.summaries)events.push({...context,label,status:'done',summaryOnly:true,unproven:true})
  }else if(s.uncertain){
    events.push({...original,status:'done',exitCode:undefined,scriptExitCode:a.exitCode,unproven:true})
  }else{
    const failed=a.tap.fail>0
    events.push({...original,label:s.command,env:s.env?{...a.env,npm_config_offline:'true'}:a.env,
      status:failed?'failed':'done',exitCode:failed?1:0,fromTap:true,scriptExitCode:a.exitCode,
      scriptChecks:s.checks?.map((command,i)=>({command,status:s.tail&&i===s.checks.length-1?a.status:'unknown'}))})
  }
  if(s.tail)events.push({...context,label:s.tail,status:a.status,exitCode:a.exitCode,scriptTail:true})
  return events
}

export function verificationView(turns){
  return turns.map(t=>{
    if(!t.activities?.some(a=>a.sequence||a.tap?.fail>0&&a.status==='done'||a.neutralTree&&a.neutralTree===t.tree))return t
    const activities=t.activities.flatMap(a=>a.neutralTree&&a.neutralTree===t.tree?
      [{...a,kind:'换行调整',neutralTree:undefined}]:splitActivity(a))
    return {...t,activities}
  })
}
