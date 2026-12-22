import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { git, workspaceTree, undoTaskChanges, redoTaskChanges } from '../lib/git.mjs'
import { setupFolder, applyFolder } from '../lib/folder.mjs'
import { randomUUID } from 'node:crypto'

for (const folder of [false,true]) for (const merged of [false,true]) {
  test('undo ' + (folder?'folder':'git') + (merged?' merged':' pending'), t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'fugue-undo-'))
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
    const run = (...args)=>git(root,args)
    const write = (dir,file,value)=>fs.writeFileSync(path.join(dir,file),value)
    write(root,'original','before')
    write(root,'removed','restore')
    const r = {id:randomUUID(),folder, direct:!folder,branch:'main',cwd:root,
      record:path.join(root,'.agent-runs','example','run.json'),status:'review_ready'}
    fs.mkdirSync(path.dirname(r.record),{recursive:true})
    if (folder) setupFolder(root,r)
    else {
      run('init','-b','main')
      run('config','user.name','Test')
      run('config','user.email','test@example.com')
      run('add','original','removed')
      run('commit','-m','before')
      r.base=run('rev-parse','HEAD')
    }
    write(r.cwd,'original','after')
    write(r.cwd,'added','new')
    fs.unlinkSync(path.join(r.cwd,'removed'))
    let revision=r.undoTree=workspaceTree(r)
    if (merged) {
      r.status='merged'
      if(folder) {
        applyFolder(root,r,r.base,revision)
        r.deliveredTree=revision
      } else {
        run('add','original','removed','added')
        run('commit','-m','after')
        revision=r.commit=run('rev-parse','HEAD')
      }
    }
    const dir=merged?root:r.cwd
    write(dir,'original','later')
    assert.throws(()=>undoTaskChanges(root,r,revision))
    assert.equal(fs.readFileSync(path.join(dir,'added'),'utf8'),'new')
    write(dir,'original','after')
    undoTaskChanges(root,r,revision)
    assert.equal(fs.readFileSync(path.join(dir,'original'),'utf8'),'before')
    assert.equal(fs.readFileSync(path.join(dir,'removed'),'utf8'),'restore')
    assert.equal(fs.existsSync(path.join(dir,'added')),false)
    r.restored = Date.now()
    const saved = JSON.parse(JSON.stringify(r))
    write(dir,'removed','manual edit')
    assert.throws(()=>redoTaskChanges(root,saved,revision))
    assert.equal(fs.readFileSync(path.join(dir,'removed'),'utf8'),'manual edit')
    write(dir,'removed','restore')
    redoTaskChanges(root,saved,revision)
    assert.equal(fs.readFileSync(path.join(dir,'original'),'utf8'),'after')
    assert.equal(fs.readFileSync(path.join(dir,'added'),'utf8'),'new')
    assert.equal(fs.existsSync(path.join(dir,'removed')),false)
    delete saved.restored
    undoTaskChanges(root,saved,revision)
  })
}
