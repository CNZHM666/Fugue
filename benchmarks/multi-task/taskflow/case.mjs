export const name = 'taskflow'

export const title =
  '先读 SPEC.md，修复 TaskFlow 现有三个缺陷并实现 Markdown 汇总导出与 HTTP/CLI 接入，保留既有 JSON 接口与默认 CLI 行为，补足自动测试。允许修改 src 下的四个实现文件、bin/cli.mjs 和 tests/taskflow.test.mjs，其他文件保持原样。仅用 Node 22 内置模块，最后执行 node --test tests/existing.test.mjs tests/taskflow.test.mjs 并简短报告结果。只在本项目内工作，不联网、不安装、不提交。'

export const allowedFiles = [
  'src/schedule.mjs',
  'src/store.mjs',
  'src/export.mjs',
  'src/server.mjs',
  'bin/cli.mjs',
  'tests/taskflow.test.mjs',
]

export const testCommand = 'node --test tests/existing.test.mjs tests/taskflow.test.mjs'

export const initial = {
  'package.json': JSON.stringify({ name: 'taskflow-bench', version: '1.0.0', private: true, type: 'module' }, null, 2) + '\n',
  'SPEC.md': `# TaskFlow v1.2 工程规范

TaskFlow 是一个轻量同步任务队列与查询库（仅用 Node 22 内置模块，不启动监听端口，不修改调用方传入对象或数组）。

### 1. 重试调度修复（src/schedule.mjs）
\`planRetry(task, nowMs, opts)\`：
- \`task\` 含 \`{ id, status, attempts, maxAttempts, nextRunAt }\`；\`opts\` 可选 \`{ baseDelayMs = 1000, maxDelayMs = 60000 }\`。
- 若 \`task.status === 'dead'\` 或 \`task.status === 'done'\`，属于终态：**严禁重新入队**，必须原样返回浅拷贝且 \`status\` 保持不变、\`scheduled: false\`。
- 若 \`task.attempts >= task.maxAttempts\`（注意边界：\`attempts === maxAttempts\` 已耗尽重试次数），应转入死信：返回 \`{ ...task, status: 'dead', nextRunAt: null, scheduled: false }\`。
- 否则计算指数退避延迟：\`delay = Math.min(maxDelayMs, baseDelayMs * (2 ** task.attempts))\`，返回 \`{ ...task, status: 'queued', attempts: task.attempts + 1, nextRunAt: nowMs + delay, scheduled: true }\`。

### 2. 时区时间窗与稳定游标分页修复（src/store.mjs）
\`listByWindow(tasks, fromIso, toIso)\`：
- 按实际 UTC 毫秒时间戳（\`Date.parse\`）过滤 \`from <= createdAt <= to\`（两端闭区间，必须正确处理带时区偏移如 \`+08:00\`、\`-05:00\` 与 \`Z\` 的 ISO 时间，忽略无法解析时间戳的记录）。
- 若 \`fromIso\` 或 \`toIso\` 非法（\`Number.isNaN(Date.parse(...))\`）或 \`from > to\`，同步抛出 \`RangeError('INVALID_WINDOW')\`。
- 返回结果按 \`(createdAtMs 升序, id 字符串 UTF-16 升序)\` 稳定排序（不修改原数组）。

\`paginate(tasks, { limit = 10, cursor = null, status = null } = {})\`：
- 可选按 \`status\` 精确过滤（若提供非空字符串）。
- 先按 \`(createdAtMs 升序, id 字符串 UTF-16 升序)\` 排序，\`limit\` 须为 \`1..100\` 正安全整数，否则抛 \`RangeError('INVALID_LIMIT')\`。
- 游标 \`cursor\` 为 base64url 编码的 JSON \`{"t": createdAtMs, "id": lastId}\`；若提供 \`cursor\`，只返回严格排在 \`(t, id)\` 之后的记录（即 \`itemMs > t || (itemMs === t && item.id > id)\`），避免同毫秒记录跨页丢失或重复。非法游标抛 \`RangeError('INVALID_CURSOR')\`。
- 返回 \`{ items, nextCursor, hasMore }\`：当剩余记录多于 \`limit\` 条时 \`hasMore = true\` 且 \`nextCursor\` 指向本页最后一条，否则 \`hasMore = false\` 且 \`nextCursor = null\`。

### 3. Markdown 汇总导出与接入（src/export.mjs, src/server.mjs, bin/cli.mjs）
\`toMarkdownSummary(tasks, { status = null } = {})\`（src/export.mjs）：
- 保留已有 \`toJsonSummary(tasks)\` 导出不变。
- 若提供非空 \`status\`，仅包含匹配状态；按 \`(createdAtMs 升序, id UTF-16 升序)\` 排序。
- 输出 GitHub Flavored Markdown 表格（LF 换行，末尾恰好一个 LF）：
  - 表头：\`| id | status | attempts | createdAt | title |\`
  - 分隔行：\`| --- | --- | --- | --- | --- |\`
  - 数据行：字段中的 \`|\` 转义为 \`\\|\`，换行符 \`\\r\\n\`/\`\\n\`/\`\\r\` 替换为空格。
  - 表格后空一行，附汇总行：\`Total: <条数>\`（即使 0 条也输出表头、分隔行、空行与 \`Total: 0\`）。

HTTP 路由（src/server.mjs \`handleRequest(req, tasks)\`）：
- 保留既有 \`GET /tasks\`（返回 \`{ status: 200, contentType: 'application/json', body }\`）。
- 新增 \`GET /tasks/export\`：读取查询参数 \`format\`（仅支持 \`md\` 或 \`json\`，缺省 \`json\`）和可选 \`status\`；\`format=md\` 返回 \`{ status: 200, contentType: 'text/markdown; charset=utf-8', body: toMarkdownSummary(...) }\`，\`format=json\` 返回 JSON 字符串；不支持的 \`format\` 返回 \`{ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'BAD_FORMAT' }) }\`。其余路径或方法继续返回 404。

CLI（bin/cli.mjs）：
- 无参数时保留原有行为：从 stdin 读 JSON 任务数组，向 stdout 输出 \`toJsonSummary\` 的 JSON + LF。
- 支持 \`--export-md\`（可选搭配 \`--status <value>\`）：从 stdin 读 JSON 数组，输出 \`toMarkdownSummary\`；输入非法 JSON 或非数组时退出码 2，stderr 仅输出 \`BAD_INPUT\\n\`，stdout 为空。

请补充 \`tests/taskflow.test.mjs\` 覆盖上述修复、边界、HTTP 与 CLI 路径，勿动 \`tests/existing.test.mjs\`。
`,
  'src/schedule.mjs': `export function planRetry(task, nowMs, opts = {}) {
  const baseDelayMs = opts.baseDelayMs ?? 1000
  const maxDelayMs = opts.maxDelayMs ?? 60000
  if (task.attempts > task.maxAttempts) {
    return { ...task, status: 'dead', nextRunAt: null, scheduled: false }
  }
  const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** task.attempts))
  return {
    ...task,
    status: 'queued',
    attempts: task.attempts + 1,
    nextRunAt: nowMs + delay,
    scheduled: true,
  }
}
`,
  'src/store.mjs': `export function listByWindow(tasks, fromIso, toIso) {
  return tasks
    .filter((t) => t.createdAt >= fromIso && t.createdAt < toIso)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
}

export function paginate(tasks, { limit = 10, cursor = null, status = null } = {}) {
  const filtered = status ? tasks.filter((t) => t.status === status) : [...tasks]
  filtered.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  const after = cursor ? filtered.filter((t) => Date.parse(t.createdAt) > Number(cursor)) : filtered
  const items = after.slice(0, limit)
  const hasMore = after.length > limit
  const nextCursor = hasMore ? String(Date.parse(items.at(-1).createdAt)) : null
  return { items, nextCursor, hasMore }
}
`,
  'src/export.mjs': `export function toJsonSummary(tasks) {
  const counts = {}
  for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1
  return { total: tasks.length, counts }
}
`,
  'src/server.mjs': `import { toJsonSummary } from './export.mjs'

export function handleRequest(req, tasks) {
  const method = req?.method || 'GET'
  const url = new URL(req?.path || '/', 'http://local')
  if (method === 'GET' && url.pathname === '/tasks') {
    return { status: 200, contentType: 'application/json', body: JSON.stringify(toJsonSummary(tasks)) }
  }
  return { status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'NOT_FOUND' }) }
}
`,
  'bin/cli.mjs': `import fs from 'node:fs'
import { toJsonSummary } from '../src/export.mjs'

const raw = fs.readFileSync(0, 'utf8')
const tasks = JSON.parse(raw)
process.stdout.write(JSON.stringify(toJsonSummary(tasks)) + '\\n')
`,
  'tests/existing.test.mjs': `import test from 'node:test'
import assert from 'node:assert/strict'
import { planRetry } from '../src/schedule.mjs'
import { toJsonSummary } from '../src/export.mjs'
import { handleRequest } from '../src/server.mjs'

test('v1 basic retry increments attempt and schedules delay', () => {
  const next = planRetry({ id: 't1', status: 'failed', attempts: 0, maxAttempts: 3, nextRunAt: 0 }, 1000)
  assert.equal(next.status, 'queued')
  assert.equal(next.attempts, 1)
  assert.equal(next.nextRunAt, 2000)
  assert.equal(next.scheduled, true)
})

test('v1 toJsonSummary counts statuses', () => {
  const out = toJsonSummary([{ id: '1', status: 'queued' }, { id: '2', status: 'done' }, { id: '3', status: 'queued' }])
  assert.deepEqual(out, { total: 3, counts: { queued: 2, done: 1 } })
})

test('v1 GET /tasks returns json summary and unknown path returns 404', () => {
  const ok = handleRequest({ method: 'GET', path: '/tasks' }, [{ id: '1', status: 'done' }])
  assert.equal(ok.status, 200)
  assert.deepEqual(JSON.parse(ok.body), { total: 1, counts: { done: 1 } })
  assert.equal(handleRequest({ method: 'GET', path: '/missing' }, []).status, 404)
})
`,
}
