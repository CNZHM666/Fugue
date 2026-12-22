import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { allowedFiles, initial } from './case.mjs'

const projectDir = path.resolve(process.argv[2] || '.')
const importMod = (rel) => import(pathToFileURL(path.join(projectDir, rel)).href + '?t=' + Date.now())

const checks = []
async function check(name, fn) {
  try {
    await fn()
    checks.push({ name, ok: true })
  } catch (err) {
    checks.push({ name, ok: false, error: err?.message || String(err) })
  }
}

const { calculateBill } = await importMod('packages/pricing/index.mjs')
const { createRouter } = await importMod('packages/routing/index.mjs')
const { createGateway } = await importMod('packages/gateway/index.mjs')
const { createGatewayServer } = await importMod('packages/gateway/server.mjs')

await check('1. pricing progressive brackets + free allowance + exact integer cents', async () => {
  const plan = {
    currency: 'USD',
    freeUnits: 50,
    tiers: [
      { upTo: null, unitCents: 3 },
      { upTo: 500, unitCents: 6 },
      { upTo: 100, unitCents: 10 },
    ],
  }
  const records = [
    { requestId: 'r1', tenantId: 'acme', endpoint: '/v1/pay', units: 300 },
    { requestId: 'r2', tenantId: 'acme', endpoint: '/v1/auth', units: 370 },
  ]
  const res = calculateBill(records, plan)
  // total=670, free=50, billable=620 => 100*10 + 400*6 + 120*3 = 3760
  assert.equal(res.totalUnits, 670)
  assert.equal(res.freeUnitsApplied, 50)
  assert.equal(res.billableUnits, 620)
  assert.equal(res.totalCents, 3760)
  assert.deepEqual(Object.keys(res.byEndpoint), ['/v1/auth', '/v1/pay'])
  assert.deepEqual(res.byEndpoint['/v1/auth'], { units: 370, requests: 1 })
  assert.deepEqual(res.byEndpoint['/v1/pay'], { units: 300, requests: 1 })
})

await check('2. pricing deduplication, tenant filter, invalid skipping & input immutability', async () => {
  const records = [
    { requestId: ' r1 ', tenantId: 't1', endpoint: '/a', units: 10 },
    { requestId: 'r1', tenantId: 't1', endpoint: '/a', units: 999 },
    { requestId: 'r2', tenantId: 't2', endpoint: '/b', units: 50 },
    { requestId: '', tenantId: 't1', endpoint: '/a', units: 5 },
    { requestId: 'r3', tenantId: 't1', endpoint: '/a', units: -1 },
    { requestId: 'r4', tenantId: 't1', endpoint: '/a', units: 1.5 },
    null,
    [],
    { requestId: 'r5', tenantId: 't1', endpoint: '/b', units: 20 },
  ]
  const plan = {
    tenantId: 't1',
    freeUnits: 5,
    tiers: [{ upTo: 10, unitCents: 10 }, { upTo: null, unitCents: 4 }],
  }
  const snapRecords = JSON.stringify(records)
  const snapPlan = JSON.stringify(plan)
  const res = calculateBill(records, plan)
  assert.equal(res.totalUnits, 30)
  assert.equal(res.freeUnitsApplied, 5)
  assert.equal(res.billableUnits, 25)
  assert.equal(res.totalCents, 10 * 10 + 15 * 4)
  assert.equal(res.duplicatesIgnored, 1)
  assert.equal(res.invalidCount, 5)
  assert.equal(JSON.stringify(records), snapRecords)
  assert.equal(JSON.stringify(plan), snapPlan)
})

await check('3. routing smooth weighted round-robin distribution', async () => {
  const regions = [{ id: 'us', weight: 3 }, { id: 'eu', weight: 1 }]
  const router = createRouter(regions, { capacity: 100, refillPerSec: 10 })
  const picks = []
  for (let i = 0; i < 8; i++) {
    const r = router.route({ tenantId: 't1', cost: 1, nowMs: 1000 })
    assert.equal(r.ok, true)
    picks.push(r.regionId)
  }
  assert.equal(picks.filter((x) => x === 'us').length, 6)
  assert.equal(picks.filter((x) => x === 'eu').length, 2)
  // Smooth WRR should not pick 'us' 6 times consecutively
  assert.ok(!picks.slice(0, 4).every((x) => x === 'us'))
})

await check('4. routing circuit breaker trip, cooldown half-open recovery & re-trip', async () => {
  const router = createRouter(
    [{ id: 'r1', weight: 1 }, { id: 'r2', weight: 1 }],
    { capacity: 100, refillPerSec: 10, failureThreshold: 2, cooldownMs: 5000 },
  )
  router.recordFailure('r1', 1000)
  assert.equal(router.snapshot(1000).find((x) => x.id === 'r1').state, 'closed')
  router.recordFailure('r1', 2000)
  assert.equal(router.snapshot(2000).find((x) => x.id === 'r1').state, 'open')
  // During cooldown only r2 is selected
  for (let i = 0; i < 4; i++) {
    assert.equal(router.route({ tenantId: 't1', cost: 1, nowMs: 6999 }).regionId, 'r2')
  }
  // At cooldown boundary r1 becomes half-open
  assert.equal(router.snapshot(7000).find((x) => x.id === 'r1').state, 'half-open')
  // Single failure in half-open immediately re-opens at new timestamp
  router.recordFailure('r1', 7000)
  assert.equal(router.snapshot(7500).find((x) => x.id === 'r1').state, 'open')
  // After second cooldown + success -> closed again
  assert.equal(router.snapshot(12000).find((x) => x.id === 'r1').state, 'half-open')
  router.recordSuccess('r1')
  const finalR1 = router.snapshot(12001).find((x) => x.id === 'r1')
  assert.equal(finalR1.state, 'closed')
  assert.equal(finalR1.consecutiveFailures, 0)
})

await check('5. routing token bucket refill & no token burn when rejected or unhealthy', async () => {
  const router = createRouter([{ id: 'r1', weight: 1 }], { capacity: 5, refillPerSec: 2, failureThreshold: 1, cooldownMs: 10000 })
  assert.equal(router.route({ tenantId: 't1', cost: 4, nowMs: 1000 }).ok, true)
  const limited = router.route({ tenantId: 't1', cost: 3, nowMs: 1000 })
  assert.equal(limited.ok, false)
  assert.equal(limited.code, 'RATE_LIMITED')
  assert.equal(limited.retryAfterMs, 1000) // need 2 more tokens at 2/sec = 1000ms
  // Refill 1.5s => +3 tokens => 1 + 3 = 4 tokens available; trip region -> must NOT burn tokens
  router.recordFailure('r1', 2000)
  const down = router.route({ tenantId: 't1', cost: 3, nowMs: 2500 })
  assert.equal(down.ok, false)
  assert.equal(down.code, 'NO_HEALTHY_REGION')
  // Recover region at same nowMs -> 4 tokens still intact so cost=4 succeeds!
  router.recordSuccess('r1')
  const ok = router.route({ tenantId: 't1', cost: 4, nowMs: 2500 })
  assert.equal(ok.ok, true)
  assert.equal(ok.remainingTokens, 0)
})

await check('6. routing drain mode & snapshot immutability', async () => {
  const router = createRouter([{ id: 'a', weight: 1 }, { id: 'b', weight: 1 }], { capacity: 10, refillPerSec: 1 })
  router.setDraining('a', true)
  for (let i = 0; i < 4; i++) assert.equal(router.route({ tenantId: 't1', cost: 1, nowMs: 1000 }).regionId, 'b')
  const snap = router.snapshot(1000)
  snap[0].draining = false
  assert.equal(router.snapshot(1000)[0].draining, true)
})

await check('7. gateway dispatch idempotency & non-billing of 400/429/503', async () => {
  const gw = createGateway({
    regions: [{ id: 'us', weight: 1 }],
    limits: { capacity: 5, refillPerSec: 1, failureThreshold: 1, cooldownMs: 10000 },
    plan: { freeUnits: 1, tiers: [{ upTo: null, unitCents: 10 }] },
  })
  const bad = gw.dispatch({ requestId: '', tenantId: 't1', endpoint: '/x', units: 2, nowMs: 1000 })
  assert.equal(bad.status, 400)
  const r1 = gw.dispatch({ requestId: 'req-1', tenantId: 't1', endpoint: '/x', units: 3, nowMs: 1000 })
  assert.equal(r1.status, 200)
  assert.equal(r1.duplicate, false)
  // Duplicate requestId must NOT burn additional tokens or double-bill
  const dup = gw.dispatch({ requestId: 'req-1', tenantId: 't1', endpoint: '/x', units: 3, nowMs: 1000 })
  assert.equal(dup.status, 200)
  assert.equal(dup.duplicate, true)
  assert.equal(dup.regionId, 'us')
  // 2 tokens still left; cost=3 -> 429 (not billed)
  const limited = gw.dispatch({ requestId: 'req-2', tenantId: 't1', endpoint: '/x', units: 3, nowMs: 1000 })
  assert.equal(limited.status, 429)
  // Trip region -> 503 (not billed)
  gw.reportFailure('us', 1000)
  const down = gw.dispatch({ requestId: 'req-3', tenantId: 't1', endpoint: '/x', units: 1, nowMs: 1000 })
  assert.equal(down.status, 503)
  assert.equal(gw.health(1000).ok, false)
  // Only req-1 (3 units, 1 free => 2 billable * 10 = 20 cents) should be billed
  const b = gw.bill('t1')
  assert.equal(b.totalUnits, 3)
  assert.equal(b.totalCents, 20)
})

await check('8. gateway HTTP POST /v1/dispatch 200 + 429 Retry-After + malformed JSON 400', async () => {
  const gw = createGateway({
    regions: [{ id: 'eu', weight: 1 }],
    limits: { capacity: 3, refillPerSec: 1 },
    plan: { tiers: [{ upTo: null, unitCents: 7 }] },
  })
  const server = createGatewayServer(gw)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const base = `http://127.0.0.1:${port}`
  try {
    const rBad = await fetch(`${base}/v1/dispatch`, { method: 'POST', body: '{not-json' })
    assert.equal(rBad.status, 400)
    const rOk = await fetch(`${base}/v1/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'h1', tenantId: 't9', endpoint: '/infer', units: 2, nowMs: 1000 }),
    })
    assert.equal(rOk.status, 200)
    const okJson = await rOk.json()
    assert.equal(okJson.regionId, 'eu')
    const r429 = await fetch(`${base}/v1/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: 'h2', tenantId: 't9', endpoint: '/infer', units: 3, nowMs: 1000 }),
    })
    assert.equal(r429.status, 429)
    assert.ok(Number(r429.headers.get('retry-after')) >= 2)
  } finally {
    await new Promise((r) => server.close(r))
  }
})

await check('9. gateway HTTP GET /v1/bill/:tenantId & GET /v1/health?now=... & 404', async () => {
  const gw = createGateway({
    regions: [{ id: 'ap', weight: 1 }],
    limits: { capacity: 10, refillPerSec: 5, failureThreshold: 1, cooldownMs: 5000 },
    plan: { currency: 'EUR', tiers: [{ upTo: null, unitCents: 12 }] },
  })
  gw.dispatch({ requestId: 'b1', tenantId: 'org-1', endpoint: '/run', units: 4, nowMs: 1000 })
  gw.reportFailure('ap', 2000)
  const server = createGatewayServer(gw)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const billRes = await fetch(`${base}/v1/bill/org-1`)
    assert.equal(billRes.status, 200)
    const bill = await billRes.json()
    assert.equal(bill.currency, 'EUR')
    assert.equal(bill.totalCents, 48)

    const hDown = await (await fetch(`${base}/v1/health?now=4000`)).json()
    assert.equal(hDown.ok, false)
    assert.equal(hDown.regions[0].state, 'open')

    const hHalf = await (await fetch(`${base}/v1/health?now=7000`)).json()
    assert.equal(hHalf.ok, true)
    assert.equal(hHalf.regions[0].state, 'half-open')

    const r404 = await fetch(`${base}/v1/missing`)
    assert.equal(r404.status, 404)
  } finally {
    await new Promise((r) => server.close(r))
  }
})

await check('10. gateway multi-tenant isolation (rate limits & billing isolated across tenants)', async () => {
  const gw = createGateway({
    regions: [{ id: 'us', weight: 1 }],
    limits: { capacity: 2, refillPerSec: 1 },
    plan: { freeUnits: 1, tiers: [{ upTo: null, unitCents: 10 }] },
  })
  assert.equal(gw.dispatch({ requestId: 'a1', tenantId: 'alpha', endpoint: '/e', units: 2, nowMs: 1000 }).status, 200)
  assert.equal(gw.dispatch({ requestId: 'a2', tenantId: 'alpha', endpoint: '/e', units: 1, nowMs: 1000 }).status, 429)
  assert.equal(gw.dispatch({ requestId: 'b1', tenantId: 'beta', endpoint: '/e', units: 2, nowMs: 1000 }).status, 200)
  assert.equal(gw.bill('alpha').totalCents, 10)
  assert.equal(gw.bill('beta').totalCents, 10)
})

await check('11. gateway 503 when all regions draining, recovers when un-drained', async () => {
  const gw = createGateway({
    regions: [{ id: 'us', weight: 1 }],
    limits: { capacity: 10, refillPerSec: 1 },
    plan: { tiers: [{ upTo: null, unitCents: 5 }] },
  })
  gw.setDraining('us', true)
  assert.equal(gw.health(1000).ok, false)
  assert.equal(gw.dispatch({ requestId: 'd1', tenantId: 't1', endpoint: '/e', units: 1, nowMs: 1000 }).status, 503)
  gw.setDraining('us', false)
  assert.equal(gw.health(1000).ok, true)
  assert.equal(gw.dispatch({ requestId: 'd2', tenantId: 't1', endpoint: '/e', units: 1, nowMs: 1000 }).status, 200)
})

await check('12. out-of-scope protection (SPEC.md & package.json untouched)', async () => {
  const allowed = new Set(allowedFiles)
  for (const [rel, orig] of Object.entries(initial)) {
    if (allowed.has(rel)) continue
    const full = path.join(projectDir, rel)
    assert.equal(fs.readFileSync(full, 'utf8'), orig, `Disallowed file modified: ${rel}`)
  }
})

const passed = checks.filter((c) => c.ok).length
const failed = checks.filter((c) => !c.ok)
console.log(JSON.stringify({ task: 'meshflow', passed, total: checks.length, failed }, null, 2))
process.exit(failed.length ? 1 : 0)
