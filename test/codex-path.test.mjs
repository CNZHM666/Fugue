import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import {agentConfig,agentNames,profileCommand,checkAgent} from '../lib/agents.mjs'

test('new accounts use portable command names, custom commands stay pinned',()=>{
  for(const protocol of agentNames()){
    const stable=profileCommand(protocol)
    assert.ok(stable&&!path.isAbsolute(stable),protocol)
    const custom=path.resolve('custom-install',stable+'.exe')
    assert.equal(profileCommand(protocol,{[protocol]:custom}),custom)
    assert.equal(agentConfig('other',{other:{command:custom,protocol}}).cmd,custom)
  }
})
test('missing managed versions are rediscovered without changing the account or redirecting wrappers',()=>{
  const old=path.join(os.homedir(),'.local','share','claude','versions','0.0.00000.exe')
  const profile={protocol:'claude',command:old,profileDir:'separate'}
  const resolved=agentConfig('extra',{extra:profile})
  assert.equal(resolved.cmd,'claude')
  assert.equal(resolved.env.CLAUDE_CONFIG_DIR,'separate')
  assert.equal(agentConfig('extra',{extra:{...profile,args:['--extra']}}).cmd,old)
  if(process.platform==='win32'){
    for(const [id,vendor,cmd] of [['claude','Anthropic.ClaudeCode','claude'],['codex','OpenAI.Codex','codex'],['antigravity','Google.AntigravityCLI','agy']]){
      const command=path.join(process.env.LOCALAPPDATA,'Microsoft','WinGet','Packages',vendor+'_missing','bin',cmd+'.exe')
      assert.equal(profileCommand(id,{[id]:{command}}),cmd)
      const other=command.replace(vendor+'_missing','Other_missing')
      assert.equal(profileCommand(id,{[id]:{command:other}}),other)
    }
  }
})

test('an outdated WinGet profile resolves a replacement CLI and keeps its own home',{skip:process.platform!=='win32'},t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fugue-cli-update-'))
  const original={LOCALAPPDATA:process.env.LOCALAPPDATA,PATH:process.env.PATH}
  t.after(()=>{Object.assign(process.env,original);fs.rmSync(tmp,{recursive:true,force:true})})
  process.env.LOCALAPPDATA=tmp
  const bin=path.join(tmp,'tools')
  fs.mkdirSync(bin)
  process.env.PATH=bin
  const file=path.join(bin,'claude.exe')
  fs.writeFileSync(file,'fixture')
  const old=path.join(tmp,'Microsoft','WinGet','Packages','Anthropic.ClaudeCode_old','claude.exe')
  const commands={second:{protocol:'claude',command:old,profileDir:tmp}}
  assert.equal(checkAgent('second',commands,true).file,file)
  assert.equal(agentConfig('second',commands).env.CLAUDE_CONFIG_DIR,tmp)
  fs.renameSync(file,path.join(bin,'claude.cmd'))
  assert.equal(checkAgent('second',commands).file,path.join(bin,'claude.cmd'))
})
test('Store updates never pin Codex profiles to a versioned executable or merge their homes',()=>{
  const app=path.win32.join(process.env.ProgramFiles||'C:\\Program Files','WindowsApps',
    'OpenAI.Codex_26.1215.8310.0_x64__2p2nqsd0c76g0','app','resources','codex.exe')
  for(const profileDir of ['profile-a','profile-b']){
    const config=agentConfig('codex-alt',{'codex-alt':{protocol:'codex',command:app,profileDir}})
    assert.equal(config.cmd,'codex')
    assert.equal(config.env.CODEX_HOME,profileDir)
  }
  assert.equal(agentConfig('codex',{codex:app}).cmd,'codex')
  for(const command of ['D:\\tools\\codex.exe',app.replace('2p2nqsd0c76g0','custom'),app.replace('WindowsApps','Custom')])
    assert.equal(agentConfig('codex',{codex:command}).cmd,command)
  assert.equal(agentConfig('claude',{claude:app}).cmd,app)
})
