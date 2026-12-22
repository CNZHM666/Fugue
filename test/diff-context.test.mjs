import test from 'node:test'
import assert from 'node:assert/strict'
import { parseDiff, contextRows } from '../lib/diff.mjs'

test('short leading, middle and trailing gaps retain both line numbers', () => {
  const [file] = parseDiff('diff --git a/f b/f\n@@ -2 +2,2 @@\n-a\n+b\n+c\n@@ -4 +5 @@\n-x\n+y')
  const lines = ['first', 'b', 'c', 'middle', 'y', 'last']
  const rows = file.rows.flatMap(r => r.kind === 'omitted' ? contextRows(r, lines) : [r])
  assert.deepEqual(rows.filter(r => r.kind === 'context').map(r => [r.text,r.old,r.next]),
    [['first',1,1],['middle',3,4],['last',5,6]])
})

test('no phantom tail and automatic expansion up to 20 lines', () => {
  const tail = { count: -1, oldStart: 1, newStart: 1 }
  assert.deepEqual(contextRows(tail, []), [])
  assert.equal(contextRows(tail, Array(20).fill('x')).length, 20)
  assert.equal(contextRows(tail, Array(21).fill('x'))[0].count, 21)
  const [file] = parseDiff('diff --git a/f b/f\nnew file mode 100644\n@@ -0,0 +1 @@\n+a')
  assert.equal(file.rows.length, 1)
})

test('step expansion absorbs short remainders and preserves longer gaps', () => {
  const gap = {count: 40, oldStart: 2, newStart: 1}
  const lines = Array(41).fill('x')
  assert.equal(contextRows(gap, lines, 20).length, 40)
  const rest = contextRows({...gap, count: 41}, lines, 20).at(-1)
  assert.deepEqual([rest.count, rest.oldStart, rest.newStart], [21,22,21])
  assert.equal(contextRows(rest, lines, Infinity).length, 21)
})
