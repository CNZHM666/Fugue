import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createHash} from 'node:crypto'
import {localSessions,readSession,parseChat,sessionBrief,saveChatRecord,getChat,archivedSessions,chatReferenceBlock,canResume} from '../lib/chats.mjs'
function fixture(t){
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fugue-external-')))
  const root=path.join(tmp,'project')
  fs.mkdirSync(root)
  for(const key of ['XDG_DATA_HOME','GEMINI_CLI_HOME','COPILOT_HOME']){
    const previous=process.env[key]
    process.env[key]=tmp
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous})
  }
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
  return {tmp,root}
}
test('Copilot CLI project ownership and visible messages only',async t=>{
  const {tmp,root}=fixture(t)
  const folder=path.join(tmp,'session-state','test')
  fs.mkdirSync(folder,{recursive:true})
  fs.writeFileSync(path.join(folder,'events.jsonl'),[
    {type:'session.start',data:{sessionId:'copilot-session',context:{cwd:root}}},
    {type:'user.message',data:{content:'优化列表'}},
    {type:'tool.execution_complete',data:{content:'omitted'}},
    {type:'assistant.message',data:{content:'已完成验证'}}
  ].map(x=>JSON.stringify(x)).join('\n'))
  const sessions=localSessions('copilot',root)
  assert.equal(sessions.length,1)
  assert.equal(localSessions('copilot',folder).length,0)
  const chat=await readSession(sessions[0])
  assert.deepEqual(chat.messages.map(m=>m.text),['优化列表','已完成验证'])
  assert.equal(canResume(root,{...chat,local:true}),false)
})
test('Gemini CLI JSON and JSONL stay within project, ignoring thought parts',async t=>{
  const {tmp,root}=fixture(t)
  const folder=path.join(tmp,'.gemini','tmp','sample','chats')
  fs.mkdirSync(folder,{recursive:true})
  const meta={sessionId:'example',projectHash:createHash('sha256').update(root).digest('hex')}
  const messages=[{type:'user',content:[{text:'检查布局'}]},{type:'gemini',content:[{text:'hidden',thought:true},{text:'下一步验证移动端'}]}]
  fs.writeFileSync(path.join(folder,'a.json'),JSON.stringify({...meta,messages}))
  fs.writeFileSync(path.join(folder,'b.jsonl'),[{$set:meta},...messages].map(x=>JSON.stringify(x)).join('\n'))
  assert.equal(localSessions('gemini',folder).length,0)
  const list=localSessions('gemini',root)
  assert.equal(list.length,2)
  for(const entry of list){
    const chat=await readSession(entry)
    assert.deepEqual(chat.messages.map(m=>m.text),['检查布局','下一步验证移动端'])
  }
})
test('OpenCode read-only SQLite adapter scopes to the parent project and ignores synthetic parts',async t=>{
  const {tmp,root}=fixture(t)
  const dir=path.join(tmp,'opencode')
  fs.mkdirSync(dir)
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(path.join(dir,'opencode.db'))
  db.exec('CREATE TABLE session(id,directory,parent_id,title,time_updated);CREATE TABLE message(id,session_id,time_created,data);CREATE TABLE part(id,message_id,data)')
  db.prepare('INSERT INTO session VALUES(?,?,NULL,?,1)').run('s',root,'页面优化')
  db.prepare('INSERT INTO message VALUES(?,?,1,?)').run('m','s',JSON.stringify({role:'user'}))
  for(const [id,text] of ['页面优化','跳过'].entries())db.prepare('INSERT INTO part VALUES(?,?,?)').run(id,'m',JSON.stringify({type:'text',text,synthetic:id===1}))
  db.close()
  assert.equal(localSessions('opencode',dir).length,0)
  const [entry]=localSessions('opencode',root)
  const chat=await readSession(entry)
  assert.deepEqual(chat.messages,[{role:'user',text:'页面优化'}])
})
test('immutable staged snapshots, signals and last-turn isolation',t=>{
  const {root}=fixture(t)
  const chat=parseChat('用户：旧版需求\n助手：已完成测试\n用户：取消旧方案\n助手：下一步检查字号')
  chat.session='example'
  const id=saveChatRecord(root,chat,true)
  chat.messages.push({role:'user',text:'必须保留布局'})
  const next=saveChatRecord(root,chat,true)
  assert.notEqual(next,id)
  assert.equal(getChat(root,id).messages.length,4)
  assert.equal(archivedSessions(root).length,2)
  const brief=sessionBrief(chat,root)
  assert.deepEqual(brief.followups,['取消旧方案','必须保留布局'])
  assert.deepEqual(brief.reports,['已完成测试'])
  assert.equal(brief.conclusion,'下一步检查字号')
  assert.doesNotMatch(brief.text,/已否决|已确认|用户否定或调整/)
  const {block}=chatReferenceBlock({...chat,id},root,2000,'last')
  assert.match(block,/必须保留布局/)
  assert.doesNotMatch(block,/旧版需求|已完成测试|\.agent-runs/)
})
