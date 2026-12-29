import {stripShellWrapper} from '../activity.mjs'

// Only compare standalone commands whose discovery scope is unambiguous.
// A count alone cannot identify a test that previously failed.
export function suiteCases(action){
  if(action.kind!=='命令'||action.unproven||action.env||action.filtered||
    !['done','failed'].includes(action.status))return
  const cmd=stripShellWrapper(action.label).trim()
  const out=(action.output||'').replace(/\x1b\[[\d;]*m/g,'')
  if(/[;&|$\x60<>\r\n]|\.\.[/\\]/.test(cmd)||/\b(?:skipped|ignored|deselected|todo|cancelled|xfailed)\b/i.test(out.replace(/\b0 (?:skipped|ignored|deselected|todo|cancelled|xfailed)\b/gi,'')))return
  let family,subset,rows,match
  if((match=cmd.match(/^((?:(?:python3?|py) -m )?pytest)(?: -[vq]+)?(?: ((?:[\w.-]+\/)*[\w.-]+\.py)(?:::[\w.:]+)?)?(?: -[vq]+)?$/))){
    family=match[1]
    subset=!!match[2]
    rows=[...out.matchAll(/^(\S+\.py::\S+)\s+(PASSED|FAILED)\b/gm)]
    if(!out.match(/\b\d+ (?:failed|passed) in [\d.]+s\b/))return
  }else if((match=cmd.match(/^((?:npx )?vitest run)(?: ((?:[\w.-]+\/)*[\w.-]+\.(?:spec|test)\.[cm]?[jt]sx?))?(?: --reporter=verbose)?$/))){
    family=match[1]
    subset=!!match[2]
    rows=[...out.matchAll(/^[ \t]*([✓✔×✗])\s+(.+?)(?:\s+\d+(?:\.\d+)?ms)?\s*$/gm)].map(([,status,name])=>[null,name,status])
    if(!/Tests\s+\d+ (?:passed|failed)/.test(out))return
  }else if((match=cmd.match(/^go test(?: -v)? (\.\/\.\.\.|\.\/[\w/-]+|(?:[\w.-]+\/)*[\w.-]+_test\.go)$/))){
    family='go'
    subset=match[1]!=='./...'
    rows=[...out.matchAll(/^--- (PASS|FAIL): (\S+)/gm)].map(([,status,name])=>[null,name,status])
    if(!/^(?:ok\s+|FAIL\b)/m.test(out))return
  }else if((match=cmd.match(/^cargo test(?: ((?:--test )?[\w:]+))?$/))){
    family='cargo'
    subset=!!match[1]
    rows=[...out.matchAll(/^test (\S+) \.\.\. (ok|FAILED)$/gm)]
    if(!/^test result: (?:ok|FAILED)\./m.test(out))return
  }
  if(!rows?.length)return
  const failed=rows.some(([,_,status])=>['FAILED','FAIL','×','✗'].includes(status))
  if(failed!==(action.status==='failed')||action.exitCode!==(failed?1:0))return
  if(!failed&&/\b(?:FAILED|FAIL|[1-9]\d* (?:failed|errors?))\b/.test(out))return
  return {family,subset,ids:rows.map(row=>row[1])}
}
