import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const locations={
  codex:'.codex',claude:'.claude',antigravity:'.gemini/antigravity',
  opencode:'.config/opencode',pi:'.pi/agent',cursoragent:'.cursor',grok:'.grok'
}
const cache=new Map()
const topics=[
 [/前端|界面|排版|页面|样式|UI\b/i,/front|design|layout|ui\b/i],
 [/检查|测试|回归|验收|test/i,/test|verify|qa\b/i],
 [/说明|文档|readme/i,/doc|readme/i],
 [/部署|发布|打包|release/i,/deploy|release|build/i],
 [/排查|报错|修复|debug/i,/debug|trouble/i],
]
function scan(dir,refresh){
  const prev=cache.get(dir)
  if(!refresh&&prev&&Date.now()-prev.at<30000)return prev.names
  const names=[]
  try{
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).slice(0,512)){
      if(!entry.isDirectory()||!/^[-\p{L}\p{N}_]{1,72}$/u.test(entry.name))continue
      if(fs.lstatSync(path.join(dir,entry.name,'SKILL.md'),{throwIfNoEntry:false})?.isFile())names.push(entry.name)
    }
  }catch{}
  if(cache.size>128)cache.clear()
  cache.set(dir,{names,at:Date.now()})
  return names
}
// Index names only. The selected CLI resolves enabled skills, tools and credentials.
export function nativeSkills(protocol,profile,root,refresh=false,home=os.homedir()){
  if(!Object.hasOwn(locations,protocol))return []
  const dir=locations[protocol]
  if(protocol==='grok'||protocol==='cursoragent')profile=protocol==='grok'?process.env.GROK_HOME:undefined
  const user=profile||(protocol==='pi'&&process.env.PI_CODING_AGENT_DIR)||(protocol==='opencode'&&process.env.OPENCODE_CONFIG_DIR)||(protocol==='codex'&&process.env.CODEX_HOME)||(protocol==='claude'&&process.env.CLAUDE_CONFIG_DIR)||path.join(home,dir)
  const dirs=[user,path.join(home,'.agents')]
  if(protocol==='antigravity'&&!profile)dirs.push(path.join(home,'.gemini/antigravity-cli'))
  if(root)dirs.push(path.join(root,'.agents'),path.join(root,({antigravity:'.agent',opencode:'.opencode',pi:'.pi'})[protocol]||dir))
  return [...new Set(dirs.flatMap(d=>scan(path.join(d,'skills'),refresh)))].sort()
}
export function skillHint(title,names){
  const text=title.toLowerCase()
  const related=topics.filter(([task])=>task.test(title)).map(([,skill])=>skill)
  const hits=names.map(name=>({name,score:text.includes('$'+name.toLowerCase())?3:
    name.length>=3&&text.includes(name.toLowerCase())?2:related.some(re=>re.test(name))?1:0}))
    .filter(x=>x.score).sort((a,b)=>b.score-a.score).slice(0,2)
  return hits.length?'\n可按需复用此 CLI 已启用的技能 '+JSON.stringify(hits.map(x=>x.name))+'。仅作为线索，不安装、授权或扩大任务范围。':''
}

export function disabledSkills(agent,home=process.env.FUGUE_HOME||path.join(os.homedir(),'.fugue')){
  try{
    const names=JSON.parse(fs.readFileSync(path.join(home,'skill-preferences.json'),'utf8'))[agent]
    if(Array.isArray(names))return names
  }catch{}
  return []
}