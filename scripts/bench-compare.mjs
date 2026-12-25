#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'

const files = process.argv.slice(2).filter(Boolean)
if (!files.length) {
  console.error('Usage: node scripts/bench-compare.mjs <report1.json> [report2.json ...]')
  process.exit(1)
}

function summarize(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  // Format A: cross-agent eval report ({ phases: { planning, execution, grade } })
  if (raw.phases) {
    const plan = raw.phases?.planning || {}
    const exec = raw.phases?.execution || {}
    const grade = raw.phases?.grade || {}
    const turns = exec.turns || []
    const totalTokens = turns.reduce((s, t) => s + (Number(t.tokens) || 0), 0)
    const totalTools = turns.reduce((s, t) => s + (Number(t.tools) || 0), 0)
    const reviewTurns = turns.filter((t) => t.role === 'review')
    const adjustTurns = turns.filter((t) => t.kind === 'adjust')
    const reviewTokens = reviewTurns.reduce((s, t) => s + (Number(t.tokens) || 0), 0)
    const reviewMs = reviewTurns.reduce((s, t) => s + (Number(t.elapsedMs) || 0), 0)
    return {
      name: path.basename(filePath, '.json'),
      planSteps: plan.stepCount ?? '-',
      execSec: exec.elapsedMs != null ? (exec.elapsedMs / 1000).toFixed(1) + 's' : '-',
      execMs: exec.elapsedMs || 0,
      totalTokens,
      totalTools,
      turns: turns.length,
      adjustTurns: adjustTurns.length,
      reviewTurns: reviewTurns.length,
      reviewSec: (reviewMs / 1000).toFixed(1) + 's',
      reviewTokens,
      retries: exec.retries ?? 0,
      overlapSec: exec.parallelOverlapMs != null ? (exec.parallelOverlapMs / 1000).toFixed(1) + 's' : '-',
      grade: grade.total ? `${grade.passed}/${grade.total}` : '-',
      status: exec.status || '-',
      files: Array.isArray(exec.filesChanged) ? exec.filesChanged.length : 0,
    }
  }
  // Format B: benchmarks/multi-task/run-task.mjs result.json
  const turns = Array.isArray(raw.turns) ? raw.turns : []
  const workSteps = new Set(turns.filter((t) => t.role !== 'review').map((t) => t.index)).size
  const reviewTurns = turns.filter((t) => t.role === 'review')
  const adjustTurns = turns.filter((t) => t.kind === 'adjust')
  const reviewMs = reviewTurns.reduce((s, t) => s + (Number(t.elapsed) || 0), 0)
  const totalTools = turns.reduce((s, t) => s + (Number(t.tools) || 0), 0)
  const gRep = raw.grade?.report || {}
  const execMs = Number(raw.elapsed) || 0
  return {
    name: raw.task ? `${raw.task}${raw.tier ? '-' + raw.tier : ''}` : path.basename(filePath, '.json'),
    planSteps: workSteps || '-',
    execSec: execMs ? (execMs / 1000).toFixed(1) + 's' : '-',
    execMs,
    totalTokens: Number(raw.totalTokens) || 0,
    totalTools,
    turns: turns.length,
    adjustTurns: adjustTurns.length,
    reviewTurns: reviewTurns.length,
    reviewSec: (reviewMs / 1000).toFixed(1) + 's',
    reviewTokens: 0,
    retries: raw.retries ?? 0,
    overlapSec: raw.parallelOverlapMs != null ? (raw.parallelOverlapMs / 1000).toFixed(1) + 's' : '-',
    grade: gRep.total ? `${gRep.passed}/${gRep.total}` : '-',
    status: raw.status || '-',
    files: '-',
  }
}

const fmtTok = (n) => (Math.abs(n) >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n))
const rows = files.map(summarize)

const headers = [
  'Report', 'Plan Steps', 'Exec Time', 'Total Tokens', 'Tools', 'Turns',
  'Adjust', 'Review (Turns/Time/Tok)', 'Retries', 'Overlap', 'Grade', 'Status', 'Files',
]
console.log('| ' + headers.join(' | ') + ' |')
console.log('| ' + headers.map(() => '---').join(' | ') + ' |')
for (const r of rows) {
  console.log('| ' + [
    r.name,
    r.planSteps,
    r.execSec,
    fmtTok(r.totalTokens),
    r.totalTools,
    r.turns,
    r.adjustTurns,
    `${r.reviewTurns} / ${r.reviewSec} / ${fmtTok(r.reviewTokens)}`,
    r.retries,
    r.overlapSec,
    r.grade,
    r.status,
    r.files,
  ].join(' | ') + ' |')
}

if (rows.length >= 2) {
  const first = rows[0]
  const last = rows.at(-1)
  const dt = last.execMs - first.execMs
  const dTok = last.totalTokens - first.totalTokens
  const pctTime = first.execMs ? ((dt / first.execMs) * 100).toFixed(1) : '0.0'
  const pctTok = first.totalTokens ? ((dTok / first.totalTokens) * 100).toFixed(1) : '0.0'
  console.log(`\nDelta (${first.name} -> ${last.name}): Time ${dt >= 0 ? '+' : ''}${(dt / 1000).toFixed(1)}s (${pctTime}%), Tokens ${dTok >= 0 ? '+' : ''}${fmtTok(dTok)} (${pctTok}%), Grade ${first.grade} -> ${last.grade}, Status ${first.status} -> ${last.status}`)
}
