export const name = 'quickfix'

export const title =
  '先读 SPEC.md，修复 src/slug.mjs 中安全文件名 slugify 的边界缺陷并补足 tests/slug.test.mjs。仅允许修改 src/slug.mjs 和 tests/slug.test.mjs，保留 tests/existing.test.mjs 不变。仅用 Node 22 内置模块，最后运行 node --test tests/existing.test.mjs tests/slug.test.mjs 并简短报告结果。只在本项目内工作，不联网、不安装、不提交。'

export const allowedFiles = [
  'src/slug.mjs',
  'tests/slug.test.mjs',
]

export const testCommand = 'node --test tests/existing.test.mjs tests/slug.test.mjs'

export const initial = {
  'package.json': JSON.stringify({ name: 'quickfix-slug', version: '1.0.0', private: true, type: 'module' }, null, 2) + '\n',
  'SPEC.md': `# Safe Slug Utility — Bugfix Spec

Zero external dependencies (Node 22 ESM). Fix \`slugify(input, opts)\` in \`src/slug.mjs\` without mutating caller options.

### Behavior
\`slugify(input, opts = {})\`:
- \`opts\`: optional \`{ separator = '-', maxLength = 64, fallback = 'untitled' }\`.
  - Validate \`separator\` is a 1-char ASCII safe delimiter (\`-\`, \`_\`, or \`.\`); otherwise throw \`RangeError('INVALID_SEPARATOR')\`.
  - Validate \`maxLength\` is a positive safe integer (\`>= 1\`); otherwise throw \`RangeError('INVALID_MAX_LENGTH')\`.
- If \`input\` is not a string (e.g. \`null\`, \`undefined\`, number, object), treat as empty and return \`fallback\`.
- Normalize with NFKD and strip combining diacritic marks (\`/[\\u0300-\\u036f]/g\`) so e.g. \`"Café Déjà Vu"\` becomes \`"cafe-deja-vu"\`.
- Lowercase ASCII letters, replace any contiguous run of non-\`[a-z0-9]\` characters with a single \`separator\`, and trim leading/trailing \`separator\`s.
- Truncate to at most \`maxLength\` characters, and trim any trailing \`separator\` left exposed by truncation (e.g. \`slugify("hello world", { maxLength: 6 })\` -> \`"hello"\`, NOT \`"hello-"\`).
- If the result is empty after normalization/trimming, return \`fallback\` (also truncated to \`maxLength\` if needed).
- Windows reserved device basenames (case-insensitive: \`con\`, \`prn\`, \`aux\`, \`nul\`, \`com1\`..\`com9\`, \`lpt1\`..\`lpt9\`): append \`separator + 'file'\` (and if appending exceeds \`maxLength\`, trim the prefix so total length stays \`<= maxLength\` when \`maxLength >= 6\`).

Add unit tests in \`tests/slug.test.mjs\` covering all cases above. Do not modify \`tests/existing.test.mjs\`.
`,
  'src/slug.mjs': `export function slugify(input, opts = {}) {
  const sep = opts.separator || '-'
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/\\s+/g, sep)
}
`,
  'tests/existing.test.mjs': `import test from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from '../src/slug.mjs'

test('basic lowercase words', () => {
  assert.equal(slugify('Hello World'), 'hello-world')
})
`,
  'tests/slug.test.mjs': `import test from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from '../src/slug.mjs'

test('placeholder', () => {
  assert.equal(slugify('alpha beta'), 'alpha-beta')
})
`,
}
