import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const locations={
  codex:'.codex',claude:'.claude',antigravity:'.gemini/antigravity',
  opencode:'.config/opencode',pi:'.pi/agent',cursoragent:'.cursor',grok:'.grok'
}
const cache=new Map()
function readDescription(file){
  try{
    const raw=fs.readFileSync(file,'utf8').slice(0,2048)
    const fm=/^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1]
    if(fm){
      const m=/^description\s*:\s*(.+)$/mi.exec(fm)
      if(m){
        const val=m[1].trim().replace(/^['"]|['"]$/g,'').replace(/\s+/g,' ')
        if(val&&val!=='|'&&val!=='>')return val.slice(0,80)
      }
    }
    const line=raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/,'').split(/\r?\n/).map(x=>x.trim()).find(x=>x&&!x.startsWith('#'))
    return line?line.replace(/\s+/g,' ').slice(0,80):''
  }catch{return ''}
}
function scanDetails(dir,scope,refresh){
  const key=dir+'::'+scope
  const prev=cache.get(key)
  if(!refresh&&prev&&Date.now()-prev.at<30000)return prev.items
  const items=[]
  try{
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).slice(0,512)){
      if(!entry.isDirectory()||!/^[-\p{L}\p{N}_]{1,72}$/u.test(entry.name))continue
      const file=path.join(dir,entry.name,'SKILL.md')
      if(fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())
        items.push({name:entry.name,description:readDescription(file),scope})
    }
  }catch{}
  if(cache.size>128)cache.clear()
  cache.set(key,{items,at:Date.now()})
  return items
}
// Index names and brief metadata only. The selected CLI resolves enabled skills, tools and credentials.
export function nativeSkillDetails(protocol,profile,root,refresh=false,home=os.homedir()){
  if(!Object.hasOwn(locations,protocol))return []
  const dir=locations[protocol]
  if(protocol==='grok'||protocol==='cursoragent')profile=protocol==='grok'?process.env.GROK_HOME:undefined
  const user=profile||(protocol==='pi'&&process.env.PI_CODING_AGENT_DIR)||(protocol==='opencode'&&process.env.OPENCODE_CONFIG_DIR)||(protocol==='codex'&&process.env.CODEX_HOME)||(protocol==='claude'&&process.env.CLAUDE_CONFIG_DIR)||path.join(home,dir)
  const sources=[[user,'cli'],[path.join(home,'.agents'),'cli']]
  if(protocol==='antigravity'&&!profile)sources.push([path.join(home,'.gemini/antigravity-cli'),'cli'])
  if(root)sources.push([path.join(root,'.agents'),'project'],[path.join(root,({antigravity:'.agent',opencode:'.opencode',pi:'.pi'})[protocol]||dir),'project'])
  const byName=new Map()
  for(const [base,scope] of sources){
    for(const item of scanDetails(path.join(base,'skills'),scope,refresh)){
      const prev=byName.get(item.name)
      if(!prev||scope==='project')byName.set(item.name,{name:item.name,description:item.description||prev?.description||'',scope:scope==='project'?'project':prev?.scope||'cli'})
    }
  }
  return [...byName.values()].sort((a,b)=>a.name.localeCompare(b.name))
}
export function nativeSkills(protocol,profile,root,refresh=false,home=os.homedir()){
  return nativeSkillDetails(protocol,profile,root,refresh,home).map(x=>x.name)
}
export function skillHint(title,names,{explicitOnly=false}={}){
  const text=String(title||'').toLowerCase()
  if(!text||!names?.length)return ''
  // The model chooses relevance. Only a literal $skill reference narrows the list.
  const refs=new Set([...text.matchAll(/\$([-\p{L}\p{N}_]+)/gu)].map(m=>m[1]))
  const mentioned=names.filter(n=>refs.has(n.toLowerCase()))
  const hits=mentioned.length?mentioned:explicitOnly?[]:names.slice(0,48)
  return hits.length?'\n此 CLI 已启用的技能包括 '+JSON.stringify(hits)+'。根据本轮需要自行选择，不安装、授权或扩大任务范围。':''
}

export function disabledSkills(agent,home=process.env.FUGUE_HOME||path.join(os.homedir(),'.fugue')){
  try{
    const names=JSON.parse(fs.readFileSync(path.join(home,'skill-preferences.json'),'utf8'))[agent]
    if(Array.isArray(names))return names
  }catch{}
  return []
}