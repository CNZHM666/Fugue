// Only parse observed activity. Never pass normalized labels to a shell.
export const stripEncoding=s=>s.replace(/^\[(?:System\.)?Console\]::OutputEncoding\s*=\s*\[(?:System\.)?Text\.Encoding\]::UTF8\s*;\s*/i,'')
const sink=/^(?:Out-File|Tee-Object)\s+(?:(?:-Encoding\s+(?:utf8(?:bom|nobom)?|unicode)|-(?:FilePath|LiteralPath)|-Force)\s+)*(['"]?)([\w./\\-]+\.log)\1(?:\s+-Encoding\s+(?:utf8(?:bom|nobom)?|unicode))?$/i
const filter=/^Select-(?:String\s+(?:-Pattern\s+)?(?:'[^'\r\n;]+'|"[^"$\x60\r\n;]+")|Object\s+-Last\s+\d+)$/i
const logPath=s=>s?.replace(/\\+/g,'/').replace(/^\.\//,'')
const safeLog=s=>/^(?:\.?[\w-]+\/)*[\w.-]+\.log$/i.test(logPath(s))
const read=/^Get-Content\s+(?:-(?:Literal)?Path\s+)?(['"]?)([\w./\\-]+)\1(?:\s+-(?:Encoding\s+utf8|TotalCount\s+\d+))*(?:\s*\|\s*(.+))?$/i
function lookup(s,log){
  const m=s.match(read)
  return m&&(!log||logPath(m[2])===log)&&(!m[3]||filter.test(m[3]))
}

// Whitelist the complete wrapper, including any readback of the same log.
// A Select-String transcript alone cannot prove a successful test run.
export function testPipeline(body){
  const parts=stripEncoding(body.trim()).split(/\s*;\s*/)
  const i=parts.findIndex(p=>/^(node --test|npm(?:\.cmd)? (?:run )?test)\b/.test(p))
  if(i<0||parts.slice(0,i).some(p=>p!=='git diff --stat'&&!lookup(p)))return
  const m=parts[i].match(/^(.+?)\s*(?:2>&1\s*)?\|\s*(.+)$/)
  if(!m)return
  const command=m[1].trim()
  const pipe=m[2].split(/\s*\|\s*(?=Select-(?:String|Object)\s)/i)
  if(pipe.length===1&&filter.test(pipe[0])&&parts.length===1)return {command,filtered:true}
  const log=logPath(pipe.shift().match(sink)?.[2])
  if(!log||!safeLog(log)||pipe.some(s=>!filter.test(s)))return
  if(parts.slice(i+1).some(s=>!lookup(s,log)&&!/^exit \$LASTEXITCODE$/i.test(s)))return
  return {command,log}
}

export function withoutLogSinks(body){
  // Match just the sink, so another edit in the same invocation still counts.
  return body.replace(/\b(?:Out-File|Tee-Object)\s+[^;|&\r\n]+/gi,s=>safeLog(s.trim().match(sink)?.[2])?'':s)
    .replace(/(?:\*?>{1,2})\s*(['"]?)([\w./\\-]+\.log)\1(?=\s|$|[;&|])/gi,(s,q,file)=>safeLog(file)?'':s)
}
