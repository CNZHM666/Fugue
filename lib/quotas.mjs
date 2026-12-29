import {grokIdentity,grokBinary} from './grok.mjs'
import { spawnHidden as spawn } from './spawn-hidden.mjs'
import * as pty from 'node-pty'
import { stripVTControlCharacters } from 'node:util'
import {createInterface} from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
// Only exchange the SDK's initialization/authentication control messages.
// No user prompt is sent. Keep credentials in the CLI and out of logs and API responses.
export function buddyIdentity({cmd,prefix=[],cwd,env,region},onUrl){
  const environment=region==='intl'?'external':region==='cn'?'internal':undefined
  return new Promise(resolve=>{
    const child=spawn(cmd,[...prefix,'--input-format=stream-json','--output-format=stream-json','--verbose'],{
      cwd,env:{...env,CODEBUDDY_CODE_ENTRYPOINT:'sdk-ts',CODEBUDDY_CREDENTIALS_IN_MEMORY:'0',
        DISABLE_AUTOUPDATER:'1',CODEBUDDY_DISABLE_AUTO_MEMORY:'1'},stdio:['pipe','pipe','ignore']})
    const lines=createInterface({input:child.stdout})
    let done=false,authenticating=false
    let timer=setTimeout(()=>finish('unknown'),10000)
    function finish(status,account){
      if(done)return
      done=true
      clearTimeout(timer)
      lines.close()
      child.stdin.end()
      if(child.exitCode===null)child.kill()
      const name=account?.userNickname||account?.userName
      const email=accountEmail(account)
      const plan=accountPlan(account)
      resolve({
        status,
        ...(typeof name==='string'&&name?{name:name.slice(0,72)}:{}),
        ...(email?{email}:{}),
        ...(plan?{plan}:{}),
      })
    }
    child.once('error',()=>finish('unknown'))
    child.once('close',()=>finish('unknown'))
    child.stdin.on('error',()=>finish('unknown'))
    const send=data=>child.stdin.write(JSON.stringify(data)+'\n')
    const request=(subtype,fields={})=>send({type:'control_request',request_id:subtype,request:{subtype,environment,...fields}})
    lines.on('line',line=>{
      if(done)return
      let m
      try{m=JSON.parse(line)}catch{return}
      if(m?.type==='control_response'){
        if(m.response?.subtype==='error')return finish('unknown')
        if(m.response?.request_id!=='initialize'||authenticating)return
        const a=m.response.response?.account
        if(a?.userId&&a?.token)return finish('ready',a)
        if(!onUrl)return finish('signed-out')
        authenticating=true
        clearTimeout(timer)
        timer=setTimeout(()=>finish('unknown'),115000)
        request('authenticate',{methodId:'external'})
      }else if(authenticating&&m?.type==='control_request'){
        const r=m.request
        if(!['auth_url_callback','auth_result_callback'].includes(r?.subtype))return
        send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{received:true,handled:true}}})
        if(r.subtype==='auth_result_callback')return finish(r.success?'ready':'signed-out',r.success?r.userinfo:null)
        let url
        try{url=new URL(r.authState?.authUrl)}catch{return finish('unknown')}
        if(url.protocol!=='https:'||url.username||url.password||
          !/(^|\.)(codebuddy\.ai|workbuddy\.ai|workbuddy\.cn|tencent\.com|tencentcloud\.com|tencentbuddy\.com|qq\.com)$/i.test(url.hostname))return finish('unknown')
        onUrl(url.href)
      }
    })
    request('initialize')
  })
}
export function cursorIdentity({cmd,prefix=[],cwd,env}){
  if(grokBinary(cmd))return grokIdentity({cmd,prefix,cwd,env})
  return new Promise(resolve=>{
    const child=spawn(cmd,[...prefix,'status'],{cwd,env,stdio:['ignore','pipe','pipe']})
    const timer=setTimeout(()=>{child.kill();resolve({status:'unknown'})},9000)
    let output=''
    for(const stream of [child.stdout,child.stderr])stream.on('data',s=>{if(output.length<16384)output+=s})
    child.on('error',()=>{clearTimeout(timer);resolve({status:'unknown'})})
    child.on('close',code=>{
      clearTimeout(timer)
      const text=stripVTControlCharacters(output)
      if(/not (?:logged in|authenticated|signed in)|signed out|please (?:run .*?login|log in)/i.test(text))return resolve({status:'signed-out'})
      if(code!==0||!/\b(logged in|authenticated|signed in)\b/i.test(text))return resolve({status:'unknown'})
      const name=text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0]
      const planMatch=text.match(/(?:plan|tier|subscription)\s*[:：]\s*([a-z0-9 ._+-]{2,32})/i)?.[1]?.trim()
      const plan=planMatch?accountPlan({plan:planMatch}):null
      resolve({status:'ready',name,...(plan?{plan}:{})})
    })
  })
}
function agyLogin(status){
  const text=stripVTControlCharacters(status||'')
  if(/not (?:signed|logged) in|signed out|login required|please (?:run .*login|log in)|unauthenticated/i.test(text))return 'signed-out'
  if(/signed in as|logged in as|authenticated as/i.test(text))return 'ready'
  return 'unknown'
}
export function loginStatus({cmd, prefix=[], protocol, env, cwd}, onKey = () => {}) {
  if(cmd&&protocol==='antigravity')
    return output({cmd,prefix,env,cwd},['login','--status'],8000,true).then(agyLogin)
  if(cmd && protocol==='pi'){
    const dir=env.PI_CODING_AGENT_DIR||path.join(os.homedir(),'.pi','agent')
    try{
      const auth=JSON.parse(fs.readFileSync(path.join(dir,'auth.json'),'utf8'))
      if(Object.values(auth).some(v=>v?.type==='api_key'))onKey()
      const ok=Object.values(auth).some(v=>v?.type==='api_key'&&v.key?.trim()||v?.type==='oauth'&&(v.access||v.refresh))
      return Promise.resolve(ok?'ready':'signed-out')
    }catch(e){return Promise.resolve(e.code==='ENOENT'?'signed-out':'unknown')}
  }
  if(cmd && protocol==='opencode'){
    return new Promise(resolve=>{
      const child=spawn(cmd,[...prefix,'auth','list'],{cwd,env,stdio:['ignore','pipe','pipe']})
      let output=''
      const timer=setTimeout(()=>{child.kill();resolve('unknown')},6000)
      const finish=status=>{clearTimeout(timer);resolve(status)}
      child.stdout.on('data',chunk=>{if(output.length<65536)output+=chunk})
      child.stderr.on('data',chunk=>{if(output.length<65536)output+=chunk})
      child.once('error',()=>finish('unknown'))
      child.once('close',code=>{
        const lines=stripVTControlCharacters(output).split(/\r?\n/).filter(line=>! /\benvironment\b/i.test(line))
        const count=lines.join('\n').match(/\b(\d+) (?:credentials?|accounts?)\b/i)
        if(lines.some(line=>/\bapi[_ -]?key\s*$/i.test(line)))onKey()
        const saved=lines.some(line=>/\b(?:oauth|api[_ -]?key)\s*$/i.test(line))
        finish(code!==0?'unknown':saved?'ready':!count?'unknown':Number(count[1])?'ready':'signed-out')
      })
    })
  }
  const args = protocol==='codex'?['login','status']:protocol==='claude'?['auth','status','--json']:null
  if (!cmd || !args) return Promise.resolve('unknown')
  return new Promise(resolve => {
    const child = spawn(cmd,[...prefix,...args],{env,cwd,stdio:['ignore','pipe','pipe']})
    let out='', err=''
    const timeout=setTimeout(()=>{child.kill();resolve('unknown')},6000)
    child.stdout.on('data',chunk=>{if(out.length<65536)out+=chunk})
    child.stderr.on('data',chunk=>{if(err.length<8192)err+=chunk})
    child.on('error',()=>{clearTimeout(timeout);resolve('unknown')})
    child.on('close',code=>{
      clearTimeout(timeout)
      if(protocol==='claude'){
        try{
          const {loggedIn:status,authMethod,apiKeySource}=JSON.parse(out)
          if(/api[_ -]?key|third.party/i.test(authMethod)||apiKeySource&&apiKeySource!=='none')onKey()
          if(typeof status==='boolean')return resolve(status?'ready':'signed-out')
        }catch{}
      }else{
        const text=out+' '+err
        if(/api[_ -]?key/i.test(text))onKey()
        if(/not logged in|signed out/i.test(text))return resolve('signed-out')
        if(code===0 && /logged in/i.test(text))return resolve('ready')
      }
      resolve('unknown')
    })
  })
}
const percentage = (n) => typeof n === 'number' && n >= 0 && n <= 100
const tier = (x) =>
  typeof x === 'string' && /^[\p{L}\p{N} ._+-]{1,64}$/u.test(x) ? x : null
export function accountEmail(data) {
  if (!data || typeof data !== 'object') return null
  for (const value of [
    data.email, data.userEmail, data.user_email, data.accountEmail, data.account_email,
    data.account?.email, data.user?.email, data.profile?.email,
  ]) {
    if (typeof value !== 'string') continue
    const clean = value.trim()
    if (clean.length >= 3 && clean.length <= 120 && /^[^\s\x00-\x1f@]+@[^\s\x00-\x1f@]+\.[^\s\x00-\x1f@]+$/.test(clean))
      return clean
  }
  return null
}
export function accountPlan(data) {
  if (!data || typeof data !== 'object') return null
  for (const value of [
    data.plan_name, data.planName, data.subscriptionType, data.subscription_type,
    data.rateLimitTier, data.rate_limit_tier, data.planType, data.plan_type,
    data.plan, data.paidTier, data.paid_tier, data.tier, data.currentTier, data.current_tier,
    data.billingType, data.billing_type, data.vipType, data.vip_type, data.membership,
    data.organizationType, data.orgType,
  ]) {
    const raw = typeof value === 'object' ? value?.displayName || value?.name || value?.id : value
    const label = tier(raw)?.trim()
    if (!label || /^(unknown|none|null|undefined|default|first[_ -]?party|oauth)$/i.test(label)) continue
    if (/^api[_ -]?key$/i.test(label)) return 'API Key'
    const normalized = label.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
    const match = /^(?:(?:default|google ai|antigravity|claude|chatgpt|openai|cursor|codebuddy|workbuddy|grok)\s+)*(pro|ultra|max|team|enterprise|business|free|plus|premium|standard|edu|go|vip|svip)(?:\s+(\d+x))?$/i.exec(normalized)
    if (match) {
      const base = /^(vip|svip)$/i.test(match[1]) ? match[1].toUpperCase() : match[1][0].toUpperCase() + match[1].slice(1).toLowerCase()
      return match[2] ? `${base} ${match[2].toLowerCase()}` : base
    }
    return label
  }
  return null
}
export function agyQuota(j) {
  const data = j?.command?.data
  const windows = []
  for (const group of Array.isArray(data?.groups) ? data.groups : []) {
    for (const b of Array.isArray(group?.buckets) ? group.buckets : []) {
      const fraction = b.remaining_fraction
      const remaining =
        percentage(fraction) && fraction <= 1
          ? Number((fraction * 100).toFixed(6))
          : null
      const count =
        Number.isSafeInteger(b.remaining_count) && b.remaining_count >= 0
          ? b.remaining_count
          : null
      if (remaining == null && count == null) continue
      windows.push({
        group: group.name,
        description: group.description,
        window: b.window || b.name,
        remaining,
        count,
        reset: Date.parse(b.reset_time) || null,
      })
    }
  }
  const email = accountEmail(data) || accountEmail(data?.account) || accountEmail(j?.account) || accountEmail(j?.user)
  return {
    plan: accountPlan(data) || accountPlan(data?.account) || accountPlan(j?.account) || accountPlan(j?.user),
    ...(email ? { email } : {}),
    windows,
  }
}
export function claudeQuota(data) {
  const windows = []
  for (const [key, window] of [
    ['five_hour', '5h'],
    ['seven_day', 'weekly'],
    ['spend_limit', '支出上限'],
  ]) {
    const v = data?.[key]
    if (percentage(v?.used_percentage))
      windows.push({
        window,
        remaining: 100 - v.used_percentage,
        reset: Number.isFinite(v.resets_at) ? v.resets_at * 1000 : null,
      })
  }
  return windows
}
export function parseClaudeScreen(text) {
  const lines = stripVTControlCharacters(text).replace(/\r/g, '\n')
  const windows = []
  for (const match of lines.matchAll(
    /(Current session|Current week(?:\s*\([^\n)]*\))?|当前会话|本周)[^\d%]{0,150}?(\d{1,3}(?:\.\d+)?)%\s*(used|left|remaining|已使用|剩余)/gi,
  )) {
    const used = Number(match[2])
    if (!percentage(used)) continue
    const window = /session|会话/i.test(match[1])
      ? '5h'
      : match[1].includes('(')
        ? match[1]
        : 'weekly'
    const label = lines
      .slice(match.index + match[0].length)
      .match(/^\s*(?:Resets?|重置)\s*([^\n]{1,60})/i)?.[1]
    windows.push({
      window,
      remaining: /left|remaining|剩余/i.test(match[3]) ? used : 100 - used,
      resetLabel: label,
    })
  }
  return [...new Map(windows.map((w) => [w.window, w])).values()]
}
export function output(config, args, timeout = 9000, includeFailure = false) {
  return new Promise((resolve) => {
    const proc = spawn(config.cmd, [...(config.prefix||[]), ...args], {
      cwd: config.cwd,
      env: config.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let raw = ''
    const timer = setTimeout(() => {
      proc.kill()
      resolve('')
    }, timeout)
    proc.stdout?.setEncoding('utf8').on('data', (chunk) => {
      raw += chunk
      if (raw.length > 2e6) {
        proc.kill()
        resolve('')
      }
    })
    proc.on('error', () => {
      clearTimeout(timer)
      resolve('')
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 || includeFailure ? raw : '')
    })
  })
}
// Only on explicit refresh. No acceptance of permissions, login or trust dialogs.
function usagePanel(c) {
  return new Promise((resolve) => {
    let tty
    try {
      tty = pty.spawn(c.cmd, [...c.prefix], {
        env: { ...c.env, NO_COLOR: '1' },
        cwd: c.cwd,
        cols: 140,
        rows: 48,
      })
    } catch {
      return resolve([])
    }
    let text = '',
      sent = false,
      closed = false
    const end = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      try {
        tty.kill()
      } catch {}
      resolve(parseClaudeScreen(text))
    }
    const timer = setTimeout(end, 12000)
    tty.onExit(end)
    tty.onData((s) => {
      text = (text + stripVTControlCharacters(s)).slice(-30000)
      if (
        /trust this folder|login required|sign in to|do you trust|security notes|信任此/i.test(
          text,
        )
      )
        return end()
      if (!sent && /[❯›]/.test(text)) {
        sent = true
        text = ''
        tty.write('/usage\r')
      }
      if (parseClaudeScreen(text).length >= 2) setTimeout(end, 400)
    })
  })
}
export async function fetchAccount(config, interactive = false) {
  if (config.protocol === 'antigravity') {
    // The usage response may only contain buckets. Query the same profile,
    // without opening an interactive sign-in or delaying a quota read serially.
    const [raw,status]=await Promise.all([
      output(config,['usage','--json'],18000),
      output(config,['login','--status'],8000,true),
    ])
    const login=agyLogin(status)
    if(login==='signed-out'||agyLogin(raw)==='signed-out'&&!raw.trim().startsWith('{'))return {windows:[],login:'signed-out'}
    const email=accountEmail({email:stripVTControlCharacters(status).match(/^\s*Signed in as\s+([^\s()]+@[^\s()]+)/im)?.[1]})
    let result
    try{result=agyQuota(JSON.parse(raw))}catch{
      if(!email&&login!=='ready')return {windows:[],login:'unknown'}
      result={windows:[]}
    }
    result.login=result.windows.length||result.email?'ready':login
    if(!result.email&&email)result.email=email
    return result
  }
  if (config.protocol === 'claude') {
    const account = JSON.parse(
      await output(config, ['auth', 'status', '--json'],9000,true),
    )
    if (!account.loggedIn) return { windows: [], login: account.loggedIn===false?'signed-out':'unknown' }
    const isKey = /api[_ -]?key|third.party/i.test(account.authMethod || '') || (account.apiKeySource && account.apiKeySource !== 'none')
    const plan = accountPlan(account) || accountPlan(account.account) || (isKey ? 'API Key' : null)
    const email = accountEmail(account)
    let windows = claudeQuota(account.rate_limits)
    if (!windows.length && interactive && account.authMethod === 'claude.ai' && process.platform !== 'win32')
      windows = await usagePanel(config)
    return { plan, ...(email ? { email } : {}), windows, login:'ready' }
  }
  return { windows: [] }
}
