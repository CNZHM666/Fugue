export const name = 'meshflow'

export const title =
  '先读 SPEC.md，请按多模块并行分工完成 MeshFlow 网关升级：第 1 波并行实现独立的 packages/pricing（阶梯计费引擎与单元测试）和 packages/routing（多区域权重路由、熔断器、令牌桶与单元测试），待两者合并后再在 packages/gateway 集成路由器、计费器与 HTTP 服务并补齐联调测试。只允许修改 packages/pricing、packages/routing、packages/gateway 下的文件，最后原样运行 node --test packages/pricing/pricing.test.mjs packages/routing/routing.test.mjs packages/gateway/gateway.test.mjs，只在本项目内工作，不联网、不安装、不提交。'

export const allowedFiles = [
  'packages/pricing/index.mjs',
  'packages/pricing/pricing.test.mjs',
  'packages/routing/index.mjs',
  'packages/routing/routing.test.mjs',
  'packages/gateway/index.mjs',
  'packages/gateway/server.mjs',
  'packages/gateway/gateway.test.mjs',
]

export const initial = {
  'package.json': JSON.stringify(
    { name: 'meshflow', version: '1.0.0', type: 'module', private: true },
    null,
    2,
  ) + '\n',

  'SPEC.md': `# MeshFlow Multi-Region Rate-Limit & Billing Gateway — v2 Contract

Zero external dependencies (Node.js ESM + \`node:http\`, \`node:test\`, \`node:assert/strict\`). Never mutate caller inputs.

## 1. \`packages/pricing/index.mjs\`
Export \`calculateBill(records, plan)\`:
- \`records\`: array of \`{ requestId, tenantId, endpoint, units }\`. Non-array -> empty with \`invalidCount: 0\`.
  - Valid record: plain non-null object (not Array), trimmed non-empty strings \`requestId\`, \`tenantId\`, \`endpoint\`, safe integer \`units >= 0\`.
  - Invalid entries are skipped and counted in \`invalidCount\` (never throw).
- \`plan\`: \`{ currency='USD', freeUnits=0, tenantId?, tiers: [{ upTo: number|null, unitCents: int>=0 }] }\`.
  - If \`plan.tenantId\` is a non-empty string, only records matching \`record.tenantId.trim() === plan.tenantId.trim()\` participate (other tenants are ignored without incrementing \`invalidCount\` or \`duplicatesIgnored\`).
  - Idempotent dedup: keep first valid record per trimmed \`requestId\`; later duplicates increment \`duplicatesIgnored\`.
  - \`freeUnitsApplied = Math.min(totalUnits, freeUnits)\`, \`billableUnits = totalUnits - freeUnitsApplied\`.
  - \`tiers\`: sort a copy ascending by \`upTo\` with \`null\` last; marginal brackets over \`billableUnits\` using exact integer cents (e.g. \`[{upTo:100,unitCents:10},{upTo:500,unitCents:6},{upTo:null,unitCents:3}]\` on \`620\` -> \`100*10 + 400*6 + 120*3 = 3760\`).
- Return \`{ currency, totalUnits, freeUnitsApplied, billableUnits, totalCents, duplicatesIgnored, invalidCount, byEndpoint }\`.
  - \`byEndpoint\`: keys are trimmed \`endpoint\` in ascending ASCII/code-point order; each value \`{ units, requests }\` from deduplicated valid records.

## 2. \`packages/routing/index.mjs\`
Export \`createRouter(regions, limits)\`:
- \`regions\`: \`[{ id, weight=1 }]\` (integer \`weight >= 1\`, clone config).
- \`limits\`: \`{ capacity, refillPerSec, failureThreshold=3, cooldownMs=30000 }\`.
- Methods:
  - \`route({ tenantId, cost=1, nowMs=Date.now() })\`:
    1. Per-tenant token bucket starts at \`capacity\`. Refill: \`tokens = Math.min(capacity, tokens + Math.max(0, (nowMs - lastRefillMs) / 1000) * refillPerSec)\`, \`lastRefillMs = Math.max(lastRefillMs, nowMs)\`.
       If \`tokens < cost\`: do NOT burn tokens or advance WRR; return \`{ ok: false, code: 'RATE_LIMITED', retryAfterMs: Math.ceil(((cost - tokens) / refillPerSec) * 1000) }\`.
    2. Eligible regions: \`!draining\` and state at \`nowMs\` is \`'closed'\` or \`'half-open'\` (\`'open'\` becomes \`'half-open'\` when \`nowMs - openedAt >= cooldownMs\`).
       Smooth WRR over eligible regions: add each eligible \`weight\` to \`currentWeight\`, pick max \`currentWeight\` (tie-break by input order), subtract \`sumEligibleWeights\` from picked \`currentWeight\`.
       If none eligible: do NOT burn tokens; return \`{ ok: false, code: 'NO_HEALTHY_REGION' }\`.
    3. Deduct \`cost\`; return \`{ ok: true, regionId, remainingTokens: Math.floor(tokens * 1000) / 1000 }\`.
  - \`recordFailure(regionId, nowMs=Date.now())\`: increment \`consecutiveFailures\`; if \`half-open\` (at \`nowMs\`) or \`consecutiveFailures >= failureThreshold\`, set \`state='open'\`, \`openedAt=nowMs\`.
  - \`recordSuccess(regionId)\`: set \`consecutiveFailures=0\`, \`state='closed'\`, \`openedAt=null\`.
  - \`setDraining(regionId, draining)\`: set boolean \`draining\`.
  - \`snapshot(nowMs=Date.now())\`: fresh array \`[{ id, weight, state, draining, consecutiveFailures }]\` reflecting live \`'half-open'\` at \`nowMs\`.

## 3. \`packages/gateway/index.mjs\` & \`packages/gateway/server.mjs\`
- \`createGateway({ regions, limits, plan })\` composes \`../routing/index.mjs\` and \`../pricing/index.mjs\`:
  - \`dispatch({ requestId, tenantId, endpoint, units=1, nowMs=Date.now() })\`:
    - Validate trimmed non-empty strings \`requestId\`, \`tenantId\`, \`endpoint\` and safe integer \`units >= 1\`; else \`{ ok: false, status: 400, code: 'INVALID_REQUEST' }\` (no token burn, no billing).
    - Idempotency: if trimmed \`requestId\` was already admitted, return \`{ ok: true, status: 200, duplicate: true, regionId: prev.regionId, remainingTokens: prev.remainingTokens }\` (no extra token burn or billing).
    - Call \`router.route({ tenantId, cost: units, nowMs })\`: \`RATE_LIMITED\` -> \`{ ok: false, status: 429, code: 'RATE_LIMITED', retryAfterMs }\`; \`NO_HEALTHY_REGION\` -> \`{ ok: false, status: 503, code: 'NO_HEALTHY_REGION' }\` (neither billed). On \`ok\`: append \`{ requestId, tenantId, endpoint, units }\` to ledger, cache idempotency result, return \`{ ok: true, status: 200, duplicate: false, regionId, remainingTokens }\`.
  - \`reportFailure(id, nowMs)\`, \`reportSuccess(id)\`, \`setDraining(id, flag)\` -> delegate to router.
  - \`bill(tenantId)\` -> \`calculateBill(ledger, { ...plan, tenantId })\`.
  - \`health(nowMs=Date.now())\` -> \`{ ok: snap.some(r => !r.draining && r.state !== 'open'), regions: snap }\`.
- \`createGatewayServer(gateway)\` (\`http.Server\`):
  - \`POST /v1/dispatch\`: parse JSON (bad JSON -> \`400\` \`{ ok: false, status: 400, code: 'INVALID_JSON' }\`), reply \`result.status\` JSON; on \`429\` set header \`Retry-After: String(Math.max(1, Math.ceil((result.retryAfterMs || 0) / 1000)))\`.
  - \`GET /v1/bill/:tenantId\` -> \`200\` JSON \`gateway.bill(decodeURIComponent(tenantId))\`.
  - \`GET /v1/health\` -> \`200\` JSON \`gateway.health(now)\` (use numeric query \`?now=\` if finite).
  - Unknown route -> \`404\` JSON \`{ error: 'NOT_FOUND' }\`.
`,

  'packages/pricing/index.mjs': `export function calculateBill(records, plan = {}) {
  const list = Array.isArray(records) ? records : []
  let totalUnits = 0
  for (const r of list) {
    if (r && typeof r.units === 'number') totalUnits += r.units
  }
  const unitCents = plan.tiers?.[0]?.unitCents ?? 0
  return {
    currency: plan.currency || 'USD',
    totalUnits,
    freeUnitsApplied: 0,
    billableUnits: totalUnits,
    totalCents: totalUnits * unitCents,
    duplicatesIgnored: 0,
    invalidCount: 0,
    byEndpoint: {},
  }
}
`,

  'packages/pricing/pricing.test.mjs': `import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateBill } from './index.mjs'

test('pricing baseline smoke', () => {
  const res = calculateBill([{ requestId: 'r1', tenantId: 't1', endpoint: '/a', units: 10 }], {
    currency: 'USD',
    tiers: [{ upTo: null, unitCents: 5 }],
  })
  assert.equal(res.totalCents, 50)
})
`,

  'packages/routing/index.mjs': `export function createRouter(regions = [], limits = {}) {
  let idx = 0
  return {
    route() {
      if (!regions.length) return { ok: false, code: 'NO_HEALTHY_REGION' }
      const r = regions[idx++ % regions.length]
      return { ok: true, regionId: r.id, remainingTokens: limits.capacity ?? 0 }
    },
    recordFailure() {},
    recordSuccess() {},
    setDraining() {},
    snapshot() {
      return regions.map((r) => ({ id: r.id, weight: r.weight ?? 1, state: 'closed', draining: false, consecutiveFailures: 0 }))
    },
  }
}
`,

  'packages/routing/routing.test.mjs': `import test from 'node:test'
import assert from 'node:assert/strict'
import { createRouter } from './index.mjs'

test('routing baseline smoke', () => {
  const router = createRouter([{ id: 'us-east', weight: 1 }], { capacity: 10, refillPerSec: 1 })
  const res = router.route({ tenantId: 't1', cost: 1, nowMs: 1000 })
  assert.equal(res.ok, true)
  assert.equal(res.regionId, 'us-east')
})
`,

  'packages/gateway/index.mjs': `import { createRouter } from '../routing/index.mjs'
import { calculateBill } from '../pricing/index.mjs'

export function createGateway({ regions = [], limits = {}, plan = {} } = {}) {
  const router = createRouter(regions, limits)
  return {
    dispatch(req) {
      const r = router.route(req)
      return { ...r, status: r.ok ? 200 : 503, duplicate: false }
    },
    reportFailure(id, nowMs) { router.recordFailure(id, nowMs) },
    reportSuccess(id) { router.recordSuccess(id) },
    setDraining(id, flag) { router.setDraining(id, flag) },
    bill(tenantId) { return calculateBill([], { ...plan, tenantId }) },
    health(nowMs) { return { ok: true, regions: router.snapshot(nowMs) } },
  }
}
`,

  'packages/gateway/server.mjs': `import http from 'node:http'

export function createGatewayServer(gateway) {
  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/v1/health')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(gateway.health()))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'NOT_FOUND' }))
  })
}
`,

  'packages/gateway/gateway.test.mjs': `import test from 'node:test'
import assert from 'node:assert/strict'
import { createGateway } from './index.mjs'

test('gateway baseline smoke', () => {
  const gw = createGateway({
    regions: [{ id: 'us-east', weight: 1 }],
    limits: { capacity: 10, refillPerSec: 1 },
    plan: { tiers: [{ upTo: null, unitCents: 2 }] },
  })
  assert.equal(gw.health().ok, true)
})
`,
}
