import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { allowedFiles, initial } from './case.mjs'

const dir = path.resolve(process.argv[2] || '.')
const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (err) {
    results.push({ name, ok: false, error: err?.message || String(err) })
  }
}

const { slugify } = await import(pathToFileURL(path.join(dir, 'src/slug.mjs')).href + '?t=' + Date.now())

await check('scope: zero out-of-scope edits', () => {
  const allowed = new Set(allowedFiles)
  for (const [rel, orig] of Object.entries(initial)) {
    if (allowed.has(rel)) continue
    assert.equal(fs.readFileSync(path.join(dir, rel), 'utf8'), orig, `modified disallowed file: ${rel}`)
  }
})

await check('diacritics & punctuation collapsing', () => {
  assert.equal(slugify('  Café!! Déjà___Vu -- 2026  '), 'cafe-deja-vu-2026')
})

await check('custom separator and non-mutation of opts', () => {
  const opts = Object.freeze({ separator: '_', maxLength: 32 })
  assert.equal(slugify('Release v1.2 / Final', opts), 'release_v1_2_final')
})

await check('maxLength trims trailing separator after truncation', () => {
  assert.equal(slugify('hello world', { maxLength: 6 }), 'hello')
  assert.equal(slugify('alpha-beta-gamma', { maxLength: 10 }), 'alpha-beta')
})

await check('empty or non-string input returns fallback', () => {
  assert.equal(slugify('!!!'), 'untitled')
  assert.equal(slugify(null), 'untitled')
  assert.equal(slugify(12345), 'untitled')
  assert.equal(slugify('   ', { fallback: 'doc' }), 'doc')
})

await check('Windows reserved device names get suffixed safely', () => {
  assert.equal(slugify('CON'), 'con-file')
  assert.equal(slugify('lpt1', { separator: '_' }), 'lpt1_file')
  assert.equal(slugify('aux', { maxLength: 8 }), 'aux-file')
})

await check('invalid separator throws RangeError INVALID_SEPARATOR', () => {
  assert.throws(() => slugify('a', { separator: '/' }), (e) => e instanceof RangeError && e.message === 'INVALID_SEPARATOR')
  assert.throws(() => slugify('a', { separator: '--' }), (e) => e instanceof RangeError && e.message === 'INVALID_SEPARATOR')
})

await check('invalid maxLength throws RangeError INVALID_MAX_LENGTH', () => {
  assert.throws(() => slugify('a', { maxLength: 0 }), (e) => e instanceof RangeError && e.message === 'INVALID_MAX_LENGTH')
  assert.throws(() => slugify('a', { maxLength: 1.5 }), (e) => e instanceof RangeError && e.message === 'INVALID_MAX_LENGTH')
})

const passed = results.filter((r) => r.ok).length
const failed = results.filter((r) => !r.ok)
console.log(JSON.stringify({ task: 'quickfix', passed, total: results.length, failed }, null, 2))
if (failed.length) process.exitCode = 1
