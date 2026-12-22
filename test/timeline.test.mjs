import test from 'node:test'
import assert from 'node:assert/strict'
import {describe, segments, summarize, compactSegments} from '../web/timeline.js'

test('combine consecutive tools and count edited paths once', () => {
  const blocks = segments({activities:[
    {kind:'文件变更',label:'a.js',order:1},
    {kind:'编辑',label:'a.js',order:2},
    {kind:'命令',label:'npm test',order:3,status:'failed'},
    {kind:'搜索',label:'target',order:5},
  ], notes:['check'], noteOrder:[4]})
  assert.equal(blocks.length,2)
  assert.deepEqual(summarize(blocks[0].tools,false),{label:'已编辑 1 个文件、运行命令',icon:'edit'})
  assert.equal(blocks[0].tools.at(-1).status, 'failed')
  assert.equal(blocks[1].note,'check')
  assert.equal(summarize(blocks[1].tools,false).label,'已搜索 1 次')
})

test('progress order stays stable while streaming, final answer is separate', () => {
  const turn={reply:'starting',replyOrder:1,activities:[{kind:'读取',label:'a',order:2,status:'running'}]}
  assert.equal(segments(turn,true)[0].note,'starting')
  assert.equal(segments(turn,false)[0].note,undefined)
  assert.equal(summarize(turn.activities,true).label,'正在读取 1 个文件')
  assert.equal(segments({...turn,partial:'starting…'},true)[0].note,undefined)
})

test('shorten script previews without altering the original command', () => {
  const label="powershell.exe -Command @'\nconst x=1\n'@ | node"
  const entry={kind:'命令',label}
  assert.equal(describe(entry).label,'运行 Node.js 脚本')
  assert.equal(entry.label,label)
  assert.equal(describe({kind:'命令',label:'node --check app.js'}).label,'node --check app.js')
})

test('repeated stage updates collapse without losing actions', () => {
  const blocks = compactSegments([{note:'same',tools:[1]},{note:'same',tools:[2]},{tools:[3]},{note:'new',tools:[]}])
  assert.deepEqual(blocks,[{note:'same',tools:[1,2,3]},{note:'new',tools:[]}])
})
