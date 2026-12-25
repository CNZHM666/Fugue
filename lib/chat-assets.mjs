const uuid=/^[a-f0-9-]{36}$/i
const png=/^[a-f0-9-]{36}\.png$/i
export function shotRef(id,file){
  if(uuid.test(id)&&png.test(file))return '/fugue-shot/'+id+'/'+file
}
export function rememberShots(turn,run,result,tree,entry){
  for(const row of result.results||[]){
    const ref=shotRef(run.id,row.screenshotFile)
    if(!ref)continue
    row.image=ref
    ;(turn.shots??=[]).push({width:row.width,file:row.screenshotFile,tree,entry,ok:row.ok})
  }
}
export function hasShot(run,file){
  return png.test(file)&&(run.layoutAudit?.results?.some(r=>r.screenshotFile===file)||
    run.snapshots?.some(t=>t.shots?.some(s=>s.file===file)))
}
export function taskResult(run){
  if(!run||run.status==='discarded'||run.archived)return '未找到任务'
  const last=run.snapshots?.at(-1)
  const audit=run.layoutAudit
  const tree=last?.tree||audit?.tree||last?.shots?.at(-1)?.tree
  const shots=last?.shots?.length?last.shots.filter(s=>s.tree===tree):audit?.tree&&tree!==audit.tree?[]:
    (audit?.results||[]).map(s=>({...s,file:s.screenshotFile}))
  const unique=new Map()
  for(const s of shots){
    const image=shotRef(run.id,s.file)
    if(image)unique.set([s.entry,s.width].join(':'),{width:s.width,image,ok:s.ok,entry:s.entry})
  }
  const files=(run.files||[]).filter(f=>typeof f==='string'&&f.length<300&&!f.split(/[\\/]/).some(p=>p.startsWith('.'))).slice(0,8)
  return {title:run.goalTitle||run.title,status:run.status,
    result:(last?.reply||run.steps?.findLast(s=>s.last)?.last||'').slice(0,4000),
    images:[...unique.values()].slice(-8),
    files:uuid.test(run.id)?files.map(f=>'/fugue-file/'+run.id+'/'+f.split('/').map(encodeURIComponent).join('/')):[]}
}
export const resultHint='查看已有成果时先 list_tasks 再按本轮 index 调用 get_task_result。可用 [说明](image 的原值) 链接截图，多张可并列，用 Markdown 链接引用 files。仅按需引用，不编造路径。'
