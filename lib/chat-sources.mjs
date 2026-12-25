import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createHash} from 'node:crypto'

const hash=value=>createHash('sha256').update(value).digest('hex')
const home=()=>os.homedir()
function children(dir){
  try{return fs.readdirSync(dir,{withFileTypes:true}).filter(e=>!e.isSymbolicLink())}catch{return []}
}
function header(file){
  const fd=fs.openSync(file,'r')
  try{
    const data=Buffer.alloc(128*1024)
    return data.toString('utf8',0,fs.readSync(fd,data,0,data.length,0)).replace(/^\uFEFF/,'')
  }finally{fs.closeSync(fd)}
}
function openCodeDB(file,read){
  const SQLite=process.getBuiltinModule?.('node:sqlite')
  if(!SQLite||!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())return []
  const db=new SQLite.DatabaseSync(file,{readOnly:true})
  try{
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF')
    return read(db)
  }finally{db.close()}
}
export function openCodeMessages(entry){
  return openCodeDB(entry.file,db=>{
    const owner=db.prepare('SELECT directory FROM session WHERE id=?').get(entry.session)
    if(owner?.directory!==entry.cwd)throw Error('会话目录已变化，请重新选择。')
    const rows=db.prepare('SELECT m.id,m.data AS message,p.data AS part FROM message m JOIN part p ON p.message_id=m.id WHERE m.session_id=? ORDER BY m.time_created,m.id,p.id').iterate(entry.session)
    const messages=[]
    let previous,size=0
    for(const row of rows){
      const part=JSON.parse(row.part)
      if(part.type!=='text'||part.synthetic||part.ignored||typeof part.text!=='string')continue
      if((size+=part.text.length)>24000000)throw Error('对话过长，请选择较短的导出记录。')
      if(previous!==row.id){
        previous=row.id
        messages.push({info:JSON.parse(row.message),parts:[]})
      }
      messages.at(-1).parts.push(part)
    }
    return messages
  })
}
// Only list sessions with explicit project ownership. The UI gets opaque keys, never database paths.
export function extraSessions(provider,root,matches,skip){
  if(!root)return []
  const found=[]
  function add(file,session,title,cwd,date){
    if(!title||skip(session,title)||!matches(root,cwd))return
    found.push({file,session,cwd,provider,key:hash(JSON.stringify([provider,file,session])),date,name:title.replace(/\s+/g,' ').slice(0,84)})
  }
  if(provider==='opencode'){
    const file=path.join(process.env.XDG_DATA_HOME||path.join(home(),'.local','share'),'opencode','opencode.db')
    try{
      openCodeDB(file,db=>{
        const rows=db.prepare('SELECT id,directory,title,time_updated FROM session WHERE parent_id IS NULL ORDER BY time_updated DESC LIMIT 3000').all()
        for(const row of rows)add(file,row.id,row.title,row.directory,row.time_updated)
      })
    }catch{} // Unsupported database versions remain available via JSON export.
  }else if(provider==='copilot'){
    const dir=path.join(process.env.COPILOT_HOME||path.join(home(),'.copilot'),'session-state')
    for(const entry of children(dir).filter(e=>e.isDirectory())){
      const file=path.join(dir,entry.name,'events.jsonl')
      try{
        const stat=fs.lstatSync(file)
        if(!stat.isFile())continue
        const lines=header(file).split('\n').flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}})
        const meta=lines.find(r=>r?.type==='session.start')?.data
        const text=lines.find(r=>r?.type==='user.message')?.data?.content
        if(meta?.sessionId&&typeof text==='string')add(file,meta.sessionId,text,meta.context?.cwd,stat.mtimeMs)
      }catch{}
    }
  }else if(provider==='gemini'){
    const dir=path.join(process.env.GEMINI_CLI_HOME||home(),'.gemini','tmp')
    const hashes=new Set([root,path.resolve(root),fs.realpathSync(root)].map(hash))
    for(const folder of children(dir).filter(e=>e.isDirectory())){
      const chats=path.join(dir,folder.name,'chats')
      if(!fs.lstatSync(chats,{throwIfNoEntry:false})?.isDirectory())continue
      for(const e of children(chats).filter(e=>e.isFile()&&/\.jsonl?$/.test(e.name))){
        const file=path.join(chats,e.name)
        try{
          const head=header(file)
          if(!hashes.has(/"projectHash"\s*:\s*"([a-f0-9]{64})"/.exec(head)?.[1]))continue
          const id=/"sessionId"\s*:\s*"([^"]+)"/.exec(head)?.[1]
          const first=/"type"\s*:\s*"user"[^]*?"content"\s*:\s*(?:\[\s*\{\s*"text"\s*:\s*)?("(?:[^"\\]|\\.)*")/.exec(head)?.[1]
          if(id&&first)add(file,id,JSON.parse(first),root,fs.statSync(file).mtimeMs)
        }catch{}
      }
    }
  }
  return found
}
