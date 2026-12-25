// Only transform display/export copies. Original prompts and execution records stay local.
export function redactDiagnostic(value) {
  return String(value)
    .replace(/(https?:\/\/)[^/\s@"<>]+@/gi,'$1[redacted]@')
    .replace(/(\b(?:Bearer|Basic)\s+)[\w.+/~=-]+/gi,'$1[redacted]')
    .replace(/(\b(?:[\w-]{1,56}[_-])?(?:api[_-]?key|secret|password|passwd|token|accessToken|refreshToken|clientSecret|authorization|cookie)(?:\\?["'])?\s*[:=]\s*|--(?:api-key|password|token)\s+)(\\"[^\r\n]*?\\"|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|[^\s,;&}"']+)/gi,
      (_,label,secret)=>label+(secret.startsWith('\\"')?'\\"[redacted]\\"':secret.startsWith('"')?'"[redacted]"':'[redacted]'))
    .replace(/\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AIza[\w-]{35})\b/g,'[redacted]')
    .replace(/[\w.%+-]{1,128}@[\w.-]+\.[a-z]{2,}/gi,'[email]')
    .replace(/(?:[a-z]:[\\/]+(?:Users|Documents and Settings)|\/(?:home|Users))[\\/]+[^\\/"'<>|:\r\n]+/gi,'~')
}

function csvCell(value) {
  let text=String(value).replace(/[\r\n\t]/g,' ')
  if (typeof value==='string' && /^\s*[=+@-]/.test(text)) text="'"+text
  return '"'+text.replaceAll('"','""')+'"'
}

export function usageCsv(records) {
  const rows=[['time','project','agent','model','tokens','effective_tokens','fresh_input','cache_read','output','calls','est_cost_usd']]
  const labels=new Map()
  const used=new Set()
  for(const r of records){
    // Disambiguate identically named projects without exporting their parent directories.
    const root=r.project||''
    if(!labels.has(root)){
      const base=redactDiagnostic(root.split(/[\\/]/).filter(Boolean).at(-1)||'')
      let label=base
      for(let i=2;used.has(label);i++)label=base+' ('+i+')'
      labels.set(root,label)
      used.add(label)
    }
    rows.push([new Date(r.time).toISOString(),labels.get(root),redactDiagnostic(r.agent||''),redactDiagnostic(r.model||''),
      r.tokens||0,(r.fresh||0)+(r.output||0),r.fresh||0,r.read||0,r.output||0,r.calls||0,(r.cost||0).toFixed(6)])
  }
  return '\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')
}
