import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { detectPreviewInfo, isLocalPreviewUrl, findBrowserExecutable } from '../lib/preview.mjs'

test('isLocalPreviewUrl strictly allows loopback HTTP(S) and blocks external or file URLs', () => {
  assert.equal(isLocalPreviewUrl('http://127.0.0.1:5173/'), true)
  assert.equal(isLocalPreviewUrl('http://localhost:3000/app'), true)
  assert.equal(isLocalPreviewUrl('https://localhost:8443'), true)
  assert.equal(isLocalPreviewUrl('https://example.com'), false)
  assert.equal(isLocalPreviewUrl('file:///C:/Windows/win.ini'), false)
  assert.equal(isLocalPreviewUrl('javascript:alert(1)'), false)
})

test('detectPreviewInfo identifies static web projects and package dev scripts', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-preview-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>Demo</title><h1>Hi</h1>')
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ scripts: { dev: 'vite', test: 'node --test' } }),
  )
  const info = await detectPreviewInfo(root, ['index.html'])
  assert.equal(info.isWeb, true)
  assert.deepEqual(info.htmlEntries, ['index.html'])
  assert.equal(info.scripts.length, 1)
  assert.equal(info.scripts[0].name, 'dev')
  assert.equal(typeof findBrowserExecutable(), 'string')
})

test('detectPreviewInfo returns isWeb=false for plain backend/script folders', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-nonweb-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'main.py'), 'print(1)\n')
  fs.mkdirSync(path.join(root, 'build', 'App'), { recursive: true })
  fs.writeFileSync(path.join(root, 'build', 'App', 'xref-App.html'), '<html>pyinstaller</html>')
  const info = await detectPreviewInfo(root, ['main.py'])
  assert.equal(info.htmlEntries.length, 0)
  assert.equal(info.scripts.length, 0)
})
