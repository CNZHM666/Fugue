import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { folderFiles, setupFolder } from '../lib/folder.mjs'

test('folderFiles ignores .tmp and __pycache__ and tolerates EPERM scandir errors', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-folder-'))
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'console.log(1)\n')
    fs.mkdirSync(path.join(dir, '.tmp', 'tmp8n6qmk6m'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.tmp', 'tmp8n6qmk6m', 'locked.tmp'), 'x')
    fs.mkdirSync(path.join(dir, '__pycache__'), { recursive: true })
    fs.writeFileSync(path.join(dir, '__pycache__', 'a.pyc'), 'x')
    fs.mkdirSync(path.join(dir, 'sub-locked'), { recursive: true })

    const orig = fs.readdirSync
    fs.readdirSync = function (p, opts) {
      if (String(p).includes('sub-locked')) {
        const err = new Error('EPERM: operation not permitted, scandir')
        err.code = 'EPERM'
        throw err
      }
      return orig.call(this, p, opts)
    }
    try {
      const files = folderFiles(dir)
      assert.deepEqual(files, ['src/app.js'])
      const runDir = path.join(dir, '.agent-runs', 'runs', 'r1')
      fs.mkdirSync(runDir, { recursive: true })
      const run = { id: '11111111-1111-4111-8111-111111111111', record: path.join(runDir, 'run.json') }
      setupFolder(dir, run)
      assert.ok(fs.existsSync(path.join(run.cwd, 'src', 'app.js')))
      assert.ok(!fs.existsSync(path.join(run.cwd, '.tmp')))
    } finally {
      fs.readdirSync = orig
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
