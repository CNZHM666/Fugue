import test from 'node:test'
import assert from 'node:assert/strict'
import {timeline,latest,recentContext,compactDiscussion,conversationContext} from '../lib/continuous.mjs'
import {createControl} from '../lib/control.mjs'

function oldChats(){
  const turns=Array.from({length:72},(_,i)=>({question:'第'+i+'条',answer:'答复',time:i+10}))
  turns[3].link={uid:'task'}
  return [
    {id:'b',updated:100,title:'后来的问题',turns:[{time:100,question:'继续',answer:'回复'}]},
    {id:'a',updated:99,title:'早期方案',turns,pinned:true,plan:{version:'pending'}},
    {id:'copy',updated:12,sources:['a'],turns:turns.slice(0,3)},
    {id:'hidden',hidden:true,updated:110,turns:[{time:110,question:'已隐藏',answer:'旧回复'}]}
  ]
}
test('历史投影按时间排序、去掉分支重复、分页定位，不改写原始数据',()=>{
  const chats=oldChats(),original=structuredClone(chats)
  const selected=latest(chats)
  assert.equal(selected.id,'b')
  const view=timeline(chats,selected).thread
  assert.equal(view.older,23)
  assert.equal(view.turns.length,50)
  assert.equal(view.turns.at(-2).recover,'a')
  const history=timeline(chats,selected,{limit:100}).thread
  assert.equal(history.older,0)
  assert.equal(history.turns.length,73)
  const hit=timeline(chats,selected,{query:'第3条'}).hits[0]
  assert.equal(hit.index,3)
  const target=timeline(chats,selected,{source:'a',uid:'task'}).thread
  assert.equal(target.turns[target.focus].position,3)
  assert.equal(timeline(chats,selected,{query:'早期方案'}).hits[0].source,'a')
  assert.equal(timeline(chats,selected,{query:'已隐藏'}).hits.length,0)
  assert.equal(timeline(chats,selected,{source:'hidden'}).thread.turns.at(-1).answer,'旧回复')
  assert.deepEqual(chats,original)
})
test('总览复用个人说明，重置后仍能查旧问题，禁止只读写入',async()=>{
  const store={'overview-chats':oldChats(),'control-policy':{hubAccess:'readonly'}}
  const read=(key,fallback={})=>structuredClone(store[key]??fallback)
  let prefs='使用中文'
  const control=createControl({read,write:(k,v)=>store[k]=structuredClone(v),preferences:()=>prefs,savePreferences:v=>prefs=v})
  const api=(text,op='ask',args={})=>control({continuous:true,op,text,...args},{root:'sample'})
  await assert.rejects(api('记住全局偏好，保留原格式'),/只读/)
  store['control-policy'].hubAccess='ask'
  await api('记住全局偏好，保留原格式')
  await api('记住全局偏好，保留原格式')
  assert.equal(prefs,'使用中文\n保留原格式')
  await api('忘掉保留原格式')
  assert.equal(prefs,'使用中文')
  await api('','reset')
  assert.equal(store['overview-chats'].length,4)
  assert.deepEqual(recentContext(latest(store['overview-chats'])),[])
  const {hits}=await api('','timeline',{query:'第3条'})
  assert.equal(hits[0].source,'a')
  assert.equal((await api('查看记忆')).thread.turns.at(-1).answer.includes('使用中文'),true)
})
test('没有模型摘要时仍保留窗口外信息，摘要受长度限制',()=>{
  const thread=oldChats()[1]
  compactDiscussion(thread,true)
  assert.match(conversationContext(thread),/第66条/)
  assert.match(conversationContext(thread),/第60条/)
  assert.match(conversationContext(thread),/第0条/)
  assert.ok(thread.capsule.summary.length<=2400)
})

test('自动压缩在用户发送之后生成，不能挤到当前方案后面或影响跨线程定位',()=>{
  const current={id:'a',plan:{version:'v'},turns:[
    {time:4,question:'旧任务'},
    {time:10,kind:'compaction'},
    {time:12,sentAt:7,question:'当前任务',planVersion:'v'}
  ]}
  const other={id:'b',turns:[{time:8,question:'另一条会话'}]}
  for(const rows of [[current],[current,other]]){
    const {thread}=timeline(rows,current,{source:'a',index:2})
    assert.equal(thread.turns.at(-1).planVersion,'v')
    assert.equal(thread.turns.at(-2).kind,'compaction')
    assert.equal(thread.turns[thread.focus].sentAt,7)
    assert.equal(thread.turns[thread.focus].at,7)
  }
})
