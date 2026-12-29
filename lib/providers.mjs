// Non-interactive, structured transports. Never add unattended permission flags.
export const extra = {
  pi: 'pi',
  opencode: 'opencode',
  codebuddy: 'codebuddy',
  deepseek: 'dsh',
  zcode: 'zcode',
  qodercn: 'qodercn',
  qoder: 'qoder',
  trae: 'traecli',
  cursoragent: 'cursor-agent',
}
export function invocation(protocol, model, prompt, session, images=[], {plain=false,review=false,permission}={}) {
  const m = model ? ['--model', model] : []
  switch (protocol) {
    case 'cursoragent':
      return ['--print','--output-format','json',...m,...(session?['--resume',session]:[])]
    case 'qoder':
    case 'qodercn':
      if(plain)return ['--print','--output-format','text',...m]
      return ['--print','--output-format','stream-json',...m,...(session?['--resume',session]:[]),
        ...(permission==='auto'?['--permission-mode','accept_edits']:[]),...images.flatMap(f=>['--attachment',f])]
    case 'trae':
      if(plain)return ['exec',...m,'-']
      return ['exec','--json',...m,...(review?['--sandbox','read-only']:[]),
        ...images.flatMap(f=>['--image',f]),...(session?['resume',session]:[]),'-']
    case 'zcode':
      if(model)throw Error('ZCode 请在 CLI 中设置默认模型。')
      return ['-p',prompt,'--mode',permission==='auto'?'edit':'build',
        ...(plain?[]:['--output-format','stream-json']),...(session?['--resume',session]:[]),...images.flatMap(f=>['--attach',f])]
    case 'codebuddy':
      return ['--print','--output-format','stream-json','--verbose',...m,...(session?['--resume',session]:[])]
    case 'deepseek':
      if(model)throw Error('DeepSeek Harness 使用本地配置的模型，请选择默认模型。')
      return ['--profile','headless','--json',...(session?['--session-id',session]:[]),'-']
    case 'pi':
      return [
        '--mode',
        'json',
        ...(session ? ['--session', session] : ['--no-session']),
        ...m,
        ...images.map(file=>'@'+file),
        '-p', // Send via stdin to preserve multiline input through Windows npm shims.
      ]
    case 'opencode':
      return ['run', '--format', 'json', ...m, ...(session?['--session',session]:[]), ...images.flatMap(file=>['--file',file]), ...(prompt===undefined?[]:['--', prompt])]
  }
}
export function decode(protocol, j) {
  if(protocol==='deepseek'&&j.type==='tool_result')return {}
  if (
    j.type === 'error' ||
    j.is_error ||
    j.error?.message ||
    j.subtype === 'error' ||
    j.message?.stopReason === 'error'
  )
    return {
      error:
        j.error?.message ||
        j.error?.data?.message ||
        (j.type==='error'&&typeof j.message==='string'&&j.message) ||
        (typeof j.error==='string'&&j.error) ||
        j.message?.errorMessage ||
        j.result ||
        'Agent 执行失败',
    }
  if (
    protocol === 'pi' &&
    j.type === 'message_end' &&
    j.message?.role === 'assistant'
  )
    return {
      text: j.message.content
        ?.filter?.((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n'),
    }
  if(protocol==='zcode'){
    if(j.type==='turn.failed')return {error:j.payload?.error?.message||j.payload?.message||'ZCode 执行失败'}
    if(j.type==='result')return {text:j.response}
  }
  if(protocol==='trae'){
    if(j.type==='turn.failed')return {error:j.error?.message||'TRAE 执行失败'}
    if(j.type==='item.completed'&&j.item?.type==='agent_message')return {text:j.item.text}
  }
  const stream=['codebuddy','qoder','qodercn'].includes(protocol)
  if(stream&&j.type==='stream_event'&&j.event?.delta?.type==='text_delta'&&typeof j.event.delta.text==='string')
    return {delta:j.event.delta.text}
  if((stream||protocol==='cursoragent')&&j.type==='result'){
    if(j.subtype&&j.subtype!=='success')return {error:j.result||'Agent 运行失败'}
    return {text:j.result}
  }
  if(protocol==='deepseek'&&j.type==='final'){
    const reason=j.reason?.kind||j.reason
    if(/fail|error|abort|cancel|interrupt|incomplete/i.test(reason||''))return {error:j.reason?.error?.message||'DeepSeek Harness 运行未完成'}
    return {text:j.text}
  }
  if (protocol === 'opencode' && j.type === 'text')
    return { text: j.part?.text }
  return {}
}
const valid = (n) => Number.isSafeInteger(n) && n >= 0
// Reported totals take precedence. Cached/reasoning tokens may overlap input/output.
export function meter(protocol, emit, previousUsage) {
  const entries = new Map()
  // Correlate native events without logging arguments, outputs or reasoning.
  const tools = new Map()
  let recent = [], started
  let serial = 0,
    model
  function add(key, u, id, kind, totalOverride) {
    if (!u) return
    const input = u.input_tokens ?? u.inputTokens ?? u.prompt_tokens ?? u.promptTokenCount ?? u.input
    const output = u.output_tokens ?? u.outputTokens ?? u.completion_tokens ?? u.output ?? (valid(u.candidatesTokenCount)?u.candidatesTokenCount+(u.thoughtsTokenCount||0):undefined)
    const read =
      u.prompt_cache_hit_tokens ??
      u.cachedContentTokenCount ??
      u.cache_read_input_tokens ??
      u.cacheReadInputTokens ??
      u.cacheReadTokens ??
      u.cacheRead ??
      u.cachedInputTokens ??
      u.cached_input_tokens ??
      u.input_tokens_details?.cached_tokens ??
      u.prompt_tokens_details?.cached_tokens ??
      u.cache_read_tokens ??
      u.cached ??
      u.cache?.read
    const write =
      u.cache_creation_input_tokens ??
      u.cacheCreationInputTokens ??
      u.cacheWriteTokens ??
      u.cacheWrite ??
      u.cache?.write
    const thought =
      u.reasoningOutputTokens ?? u.thoughtsTokenCount ?? u.thinking_tokens ?? u.thoughts ?? u.reasoning
    let total = totalOverride ?? u.total_tokens ?? u.totalTokens ?? u.totalTokenCount ?? u.total
    if (
      total == null &&
      valid(input) &&
      valid(output) &&
      [
        'codex',
        'claude',
        'pi',
        'opencode',
        'codebuddy',
        'qoder','qodercn','trae','acp','zcode',
        'cursoragent',
        'deepseek',
      ].includes(kind)
    ) {
      const extra = ['claude', 'pi', 'opencode','codebuddy','qoder','qodercn','cursoragent'].includes(kind)
        ? [read ?? 0, write ?? 0]
        : []
      if (!extra.every(valid)) return
      total = input + output + extra.reduce((a, b) => a + b, 0)
    }
    if (!valid(total)) return
    const item = {
      total,
      model: typeof id === 'string' && id.length <= 180 ? id : null,
    }
    for (const [k, v] of Object.entries({
      input,
      output,
      read,
      write,
      thought,
    }))
      if (valid(v)) item[k] = v
    entries.set(key, item)
  }
  return (j) => {
    if (!j || typeof j !== 'object') return
    if (
      protocol === 'antigravity' &&
      j.event === 'init' &&
      typeof j.init?.model === 'string'
    )
      model = j.init.model
    if (protocol==='codex' && j.method==='turn/started') started=Date.now()
    if (protocol==='codex' && (j.method==='item/started'||j.method==='item/completed')) {
      const {item,turnId,threadId}=j.params||{}
      if (item?.id && ['mcpToolCall','commandExecution','fileChange','webSearch','dynamicToolCall','imageView'].includes(item.type)) {
        const key=JSON.stringify([threadId,turnId,item.id])
        const tool=tools.get(key)||{id:item.id,type:item.type,turnId,threadId,...(item.tool?{tool:item.tool}:{})}
        if(j.method==='item/started') tools.set(key,{...tool,start:Date.now()})
        else {tools.delete(key);recent.push({...tool,end:Date.now()})}
      }
    }
    if (j.method === 'thread/started') model = j.params?.thread?.model
    if (j.id && j.result?.model) model = j.result.model
    if (
      j.type === 'system' ||
      j.type === 'init' ||
      j.type === 'session' ||
      j.type === 'model_change'
    )
      model = j.model || j.modelId || model
    if (j.type === 'assistant' && j.message?.model) model = j.message.model
    if (j.method === 'thread/tokenUsage/updated') {
      const t = j.params?.tokenUsage
      if (!valid(t?.total?.totalTokens))return
      const {threadId,turnId,responseId}=j.params
      const key=JSON.stringify(['rpc',threadId,turnId,t.total.totalTokens])
      const old=entries.get(key)
      add(key,t.last,model,'codex')
      const item=entries.get(key)
      if(!item||item===old)return
      // A resumed thread can replay its last usage under the new turn ID.
      // Match both the cumulative counter and the entire usage breakdown.
      if(entries.size===1 && !old && threadId &&
          previousUsage?.trace?.threadId===threadId && previousUsage.trace.cumulative===t.total.totalTokens &&
          ['input','read','output','total','thought','write'].every(k=>previousUsage[k]===item[k])){
        entries.delete(key)
        return
      }
      if(old && JSON.stringify({...old,trace:undefined})===JSON.stringify(item)){
        entries.set(key,old)
        return
      }
      if(threadId||turnId){
        const at=Date.now()
        const matches=x=>x.threadId===threadId&&x.turnId===turnId
        item.trace=old?.trace||{threadId,turnId,responseId,cumulative:t.total.totalTokens,
          since:started,at,tools:[...recent,...tools.values()].filter(matches)}
        if(!old){ recent=recent.filter(x=>!matches(x));started=at }
      }
    } else if (j.type === 'turn.completed') add('turn', j.usage, model, 'codex')
    else if (
      protocol === 'pi' &&
      j.type === 'message_end' &&
      j.message?.role === 'assistant'
    )
      add(j.message.id || ++serial, j.message.usage, j.message.model, 'pi')
    else if (protocol === 'opencode' && j.type === 'step_finish')
      add(j.part?.id || ++serial, j.part?.tokens, j.part?.modelID, 'opencode')
    else if (
      protocol === 'antigravity' &&
      !j.command &&
      (j.result?.usage || j.usage || j.usageMetadata)
    ) {
      add(
        'result',
        j.result?.usage || j.usage || j.usageMetadata,
        j.result?.model || j.model || model,
        protocol,
      )
      if (entries.has('result'))
        for (const key of entries.keys())
          if (key !== 'result') entries.delete(key)
    } else if (
      protocol === 'antigravity' &&
      j.step_update?.state === 'DONE' &&
      j.step_update.usage &&
      Number.isInteger(j.step_update.step_index) &&
      !entries.has('result')
    ) {
      add(
        'step:' + j.step_update.step_index,
        j.step_update.usage,
        model,
        protocol,
      )
    } else if(protocol==='deepseek'&&j.type==='status'&&j.phase==='step_end'&&j.usage){
      add('step:'+ ++serial,j.usage,j.model||model,protocol)
    } else if(protocol==='deepseek'&&j.type==='final'&&j.usage){
      add('result',j.usage,j.model||model,protocol)
      if(entries.has('result'))for(const key of entries.keys())if(key!=='result')entries.delete(key)
    } else if (j.type === 'result') {
      if (j.modelUsage && Object.keys(j.modelUsage).length) {
        for (const [name, usage] of Object.entries(j.modelUsage))
          add('model:' + name, usage, name, protocol)
      } else add('result', j.usage || j.stats, j.model || model, protocol)
    } else return
    if (entries.size) emit('meter', [...entries.values()])
  }
}
// Provider input may include cache reads (Codex) or exclude them (Claude).
export function promptTokens(item) {
  if (!item) return 0
  if (valid(item.total) && valid(item.output) && item.total >= item.output)
    return item.total - item.output
  if (valid(item.input)) return item.input
  return valid(item.total) ? item.total : 0
}

// Only compare cache reads with the prompt tokens of the same measured calls.
export function cacheSample(item) {
  if (!valid(item?.read) || !valid(item.total) || item.read > item.total) return
  if (!valid(item.output) && !valid(item.input)) return
  const base = promptTokens(item)
  if (!valid(base) || base < item.read || base <= 0 || base > item.total) return
  return {read:item.read,base}
}

export function latestUsage(meter) {
  const items = Array.isArray(meter) ? meter : Array.isArray(meter?.items) ? meter.items : [meter]
  const last = items.findLast(it=>it && (it.input || it.read || it.write || it.total))
  const sample = cacheSample(last)
  const tokens = promptTokens(last)
  const cacheReadTokens = sample?.read ?? 0
  const cacheWriteTokens = valid(last?.write) && last.write <= tokens-cacheReadTokens ? last.write : 0
  return {
    tokens, cacheReadTokens, cacheWriteTokens,
    inputTokens: sample ? tokens-cacheReadTokens-cacheWriteTokens : valid(last?.input) ? last.input : 0,
    outputTokens: valid(last?.output) ? last.output : 0,
    cacheHitRate: sample ? Math.round(100*sample.read/sample.base) : null,
  }
}

export function summarize(turns, since) {
  const rows = new Map()
  let missing = 0,
    reported = 0,
    total = 0
  for (const t of turns) {
    if (!(t?.time >= since)) continue
    if (!Array.isArray(t.meter) || !t.meter.some((x) => valid(x?.total))) {
      missing++
      continue
    }
    reported++
    for (const item of t.meter) {
      if (!valid(item?.total)) continue
      const name = item.model || t.model || null
      const key = JSON.stringify([t.agent, name, !!item.model])
      const row = rows.get(key) || {
        agent: t.agent,
        model: name,
        confirmed: !!item.model,
        total: 0,
        count: 0,
      }
      for (const k of ['input', 'output', 'read', 'write', 'thought']) {
        if (row.count && row[k] == null) continue
        row[k] = valid(item[k]) ? (row[k] || 0) + item[k] : null
      }
      row.count++
      const sample = cacheSample(item)
      if (sample) {
        row.promptBase=(row.promptBase||0)+sample.base
        row.cacheRead=(row.cacheRead||0)+sample.read
      }
      row.total += item.total
      total += item.total
      rows.set(key, row)
    }
  }
  return {
    total,
    missing,
    reported,
    rows: [...rows.values()].sort((a, b) => b.total - a.total),
  }
}
