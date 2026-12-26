import fs from 'node:fs'
import path from 'node:path'

export function verifyDocs(root,{changes=[],files={}}) {
  const {source,dispatch}=files
  const cited=text=>[...text.matchAll(/\b(?:lib|web|test)\/[\w.-]+\.m?js\b/g)]
    .some(([file])=>fs.existsSync(path.join(root,file)))
  return changes.length===2&&['docs/source-check.md','docs/dispatch-check.md'].every(file=>changes.includes(file))&&
    [source,dispatch].every(text=>text&&text.length<=120&&cited(text))&&
    new Set(source.match(/\bfugue_(?:list_files|search_code|read_file|git_diff|git_status)\b/g)).size>=2&&
    /\bmaxSubtasks\b/.test(dispatch)&&/\b0\b/.test(dispatch)
}

// A parent completing or replacing the child's file passes the final artifact
// check only. Compare against the child's immutable tree before its cleanup.
export function verifyDelegation(turns,readChild,finalText){
  const jobs=turns.filter(t=>!t.relayAttempt)
  const [child]=jobs
  const file='docs/dispatch-check.md'
  if(jobs.length!==1||child.status!=='ok'||child.delivery!=='files'||child.readonly||
     child.files?.length!==1||child.files[0]!==file||child.mergedFiles?.length!==1||
     child.mergedFiles[0]!==file||!child.tree||!finalText)return false
  return readChild(child.tree,file).trim().replaceAll('\r\n','\n')===finalText.trim().replaceAll('\r\n','\n')
}
