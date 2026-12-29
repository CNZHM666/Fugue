// UI names only. Never substitute these for an agent ID, token or quota key.
export function accountCaption({label='',nickname='',email='',fallback=''}) {
  const note=String(nickname||'').trim()
  if(note)return note
  const raw=String(label||'').trim()
  const name=raw.replace(/^(?:Codex|Claude(?: Code)?|Antigravity|Pi|OpenCode|CodeBuddy(?: 国内版| 国际版)?|DSH|DeepSeek Harness|Qoder (?:国内版|国际版)|TRAE 国内版|Cursor Agent|Grok Build)\s*[·•]\s*/i,'').trim()
  const generic=/^(?:codex|claude(?: code)?|antigravity|pi|opencode|codebuddy|grok build)(?:[-_\s]*\d+)?$/i.test(name)
  if(name&&!generic)return name
  const address=String(email||'').trim()
  return address||fallback||name||raw
}
