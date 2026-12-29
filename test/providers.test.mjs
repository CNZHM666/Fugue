import test from 'node:test'
import assert from 'node:assert/strict'
import { launch,agentNames,agentOf,checkAgent } from '../lib/agents.mjs'
import { meter, summarize, invocation } from '../lib/providers.mjs'
import { accountPlan, accountEmail, agyQuota, claudeQuota, parseClaudeScreen } from '../lib/quotas.mjs'
import { quotaOf, choose } from '../lib/routing.mjs'
import { Scheduler } from '../lib/scheduler.mjs'

test('套餐只使用账号明确上报的字段，不根据模型名推断', () => {
  const read = data => agyQuota({command:{data}}).plan
  assert.equal(read({paidTier:{name:'Google AI Pro'}}), 'Pro')
  assert.equal(read({account:{planName:'Google AI Ultra'}}), 'Ultra')
  assert.equal(read({groups:[{name:'Gemini Pro'}]}), null)
  assert.equal(accountPlan({subscriptionType:'max'}), 'Max')
  assert.equal(accountPlan({rateLimitTier:'default_claude_max_20x'}), 'Max 20x')
  assert.equal(accountPlan({rateLimitTier:'default_claude_pro'}), 'Pro')
  assert.equal(accountPlan({planType:'chatgpt_plus'}), 'Plus')
  assert.equal(accountPlan({billingType:'api_key'}), 'API Key')
  assert.equal(accountPlan({vipType:'vip'}), 'VIP')
  assert.equal(accountPlan({plan:'unknown'}), null)
  assert.equal(accountPlan({plan:'default'}), null)
  assert.equal(accountEmail({account:{email:'user@example.com'}}), 'user@example.com')
  assert.equal(accountEmail({email:'not-an-email'}), null)
})
test('Antigravity groups, reserves, reset and selective cooldown', () => {
  const now = Date.now()
  const data = agyQuota({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { window: '5h', remaining_fraction: 0.82 },
              { window: 'weekly', remaining_fraction: 0.33 },
              { remaining_fraction: 3 },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [{ window: '5h', remaining_fraction: 0.15 }],
          },
        ],
      },
    },
  })
  assert.equal(data.windows.length, 3)
  assert.equal(data.plan, null)
  const s = new Scheduler(
    { commands: {} },
    () => ({}),
    () => {},
    () => ({}),
  )
  s.engine.agentNames = () => ['antigravity']
  s.engine.runs = new Map()
  s.observe('antigravity', data)
  const r = {
    ...s.resources('antigravity')[0],
    available: true,
    reserve: 20,
    models: ['claude-opus', 'gemini-flash'],
  }
  assert.equal(quotaOf(r, now, 'gemini-flash').remaining, 33)
  assert.equal(quotaOf(r, now, 'claude-opus').remaining, 15)
  assert.equal(choose({ title: '更新' }, [r]).model, 'gemini-flash')
  assert.equal(quotaOf(r, now + 350000, 'gemini-flash').remaining, undefined)
  s.block('antigravity', 'gemini-flash')
  const next = s.resources('antigravity')[0]
  assert(quotaOf(next, Date.now(), 'gemini-pro').blocked)
  assert(!quotaOf(next, Date.now(), 'claude-opus').blocked)
})
test('Claude labels and invalid rates', () => {
  assert.deepEqual(
    claudeQuota({
      five_hour: { used_percentage: 23, resets_at: 50 },
      seven_day: { used_percentage: -1 },
    }),
    [{ remaining: 77, reset: 50000, window: '5h' }],
  )
  assert.deepEqual(
    parseClaudeScreen(
      'Current session   35% used\nResets 8pm\nCurrent week (all models) 8% left',
    ).map((x) => x.remaining),
    [65, 8],
  )
  assert.deepEqual(parseClaudeScreen('Login 100%'), [])
})
test('Deduplicated totals, cached tokens, missing fields and model attribution', () => {
  let sample
  const stream = (protocol) =>
    meter(protocol, (_, x) => {
      sample = x
    })
  const rpc = stream('codex')
  for (const n of [10, 10, 20])
    rpc({
      method: 'thread/tokenUsage/updated',
      params: {
        tokenUsage: {
          total: { totalTokens: n },
          last: {
            totalTokens: 10,
            inputTokens: 8,
            cachedInputTokens: 5,
            outputTokens: 2,
          },
        },
      },
    })
  const summary = summarize(
    [
      { time: 2, agent: 'codex', model: 'picked', meter: sample },
      { time: 2 },
      { time: 0, meter: sample },
    ],
    1,
  )
  assert.equal(summary.total, 20)
  assert.equal(summary.rows[0].confirmed, false)
  assert.equal(summary.rows[0].read, 10)
  assert.equal(summary.rows[0].write, null)
  assert.equal(summary.missing, 1)
  stream('claude')({
    type: 'result',
    modelUsage: {
      a: {
        inputTokens: 2,
        outputTokens: 1,
        cacheReadInputTokens: 4,
        cacheCreationInputTokens: 3,
      },
      b: { inputTokens: 1, outputTokens: 1 },
    },
  })
  assert.deepEqual(
    sample.map((x) => x.total),
    [10, 2],
  )
  stream('antigravity')({
    result: { usage: { total_tokens: 19, input_tokens: 12, output_tokens: 5 } },
  })
  assert.equal(sample[0].total, 19)
  stream('antigravity')({ command: { data: {} }, usage: { total_tokens: 0 } })
  assert.equal(sample[0].total, 19)
})
for (const [agent, event] of Object.entries({
  pi: {
    type: 'message_end',
    message: {
      role: 'assistant',
      model: 'pi-model',
      content: [{ type: 'text', text: 'ok' }],
      usage: { input: 2, output: 1, cacheRead: 3 },
    },
  },
  opencode: { type: 'text', part: { text: 'ok' } },
  zcode:'ok',qoder:'ok',qodercn:'ok',trae:'ok',
  cursoragent:{type:'result',subtype:'success',result:'ok'},
  codebuddy:{type:'result',subtype:'success',result:'ok'},
  deepseek:{type:'final',reason:'completed',text:'ok'},
}))
  test('Structured subprocess ' + agent, async () => {
    const events = []
    assert(
      !invocation(agent,['deepseek','zcode'].includes(agent)?'':'m','task').some((x) =>
        /yolo|allow-all|bypass/.test(x),
      ),
    )
    const commands = {
      [agent]: {
        command: process.execPath,
        args: [
          '-e',
          'console.log(' + JSON.stringify(typeof event==='string'?event:JSON.stringify(event)) + ')',
          '--',
        ],
      },
    }
    await new Promise((resolve) =>
      launch(
        { agent, model:['deepseek','zcode'].includes(agent)?'':'m', commands, cwd: process.cwd(), prompt: 'task' },
        (k, v) => {
          events.push([k, v])
          if (k === 'exit') resolve()
        },
      ),
    )
    assert.deepEqual(
      events.filter(([k]) => k === 'message' || k === 'error' || k === 'exit'),
      [
        ['message', 'ok'],
        ['exit', 0],
      ],
    )
    if (agent === 'pi')
      assert.equal(events.find(([k]) => k === 'meter')[1][0].total, 6)
  })

import { parseChat, handoffText } from '../lib/chats.mjs'
import { activities } from '../lib/activity.mjs'
import { verification } from '../lib/goals.mjs'
test('Pi 只接力活动分支，保留初始目标和近期要求', () => {
  const records = [
    {
      type: 'session',
      id: '3a77b32a-c52c-42a2-9960-75bef1fc7abb',
      cwd: process.cwd(),
    },
    {
      type: 'message',
      id: 'a',
      parentId: null,
      message: { role: 'user', content: '保留中文' },
    },
    {
      type: 'message',
      id: 'b',
      parentId: 'a',
      message: { role: 'assistant', content: '已放弃的分支' },
    },
    {
      type: 'message',
      id: 'c',
      parentId: 'a',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: '继续当前分支' },
          { type: 'thinking', text: '不要传递' },
        ],
      },
    },
    {
      type: 'message',
      id: 'd',
      parentId: 'c',
      message: { role: 'user', content: '继续优化' },
    },
  ]
  const chat = parseChat(records.map((x) => JSON.stringify(x)).join('\n'))
  assert.equal(chat.provider, 'pi')
  assert.deepEqual(
    chat.messages.map((m) => m.text),
    ['保留中文', '继续当前分支', '继续优化'],
  )
  chat.messages[1].text = 'x'.repeat(20000)
  assert.match(handoffText(chat), /保留中文[\s\S]*继续优化/)
  assert(handoffText(chat).length < 16000)
  assert(invocation('pi', '', 'task', 'demo.jsonl').includes('--session'))
})
test('OpenCode 导出文件仅提取对话正文', () => {
  const chat = parseChat(
    JSON.stringify({
      info: { title: '讨论' },
      messages: [
        {
          info: { role: 'assistant' },
          parts: [
            { type: 'text', text: '正文' },
            { type: 'text', synthetic: true, text: '系统信息' },
          ],
        },
      ],
    }),
  )
  assert.equal(chat.provider, 'opencode')
  assert.deepEqual(chat.messages, [{ role: 'assistant', text: '正文' }])
})
test('共享账号不会因切换别名绕过限额，身份不外发', () => {
  const commands = {
    testone: { protocol: 'codex', command: process.execPath },
    testtwo: { protocol: 'codex', command: process.execPath },
  }
  const s = new Scheduler(
    { commands, agentNames: () => Object.keys(commands), runs: new Map() },
    () => ({ pool: ['testtwo'] }),
    () => {},
    () => ({}),
  )
  for (const id of Object.keys(commands))
    s.observe(id, {
      accountId: 'private-account',
      email: 'hidden@example.com',
      primary: { usedPercent: 12 },
    })
  s.block('testone')
  const resources = s.resources('testone')
  assert.equal(quotaOf(resources[1]).blocked, true)
  assert(!JSON.stringify(resources).includes('private-account'))
  assert(!JSON.stringify(resources).includes('hidden@example.com'))
  assert.equal(s.accountEmail('testone'), 'hidden@example.com')
  assert.deepEqual(resources[1].sharedWith, ['testone'])
})
test('按难度选择真实模型档位，预留生效时转交其他只读账号', () => {
  const now = Date.now()
  const agy = {
    agent: 'antigravity',
    protocol: 'antigravity',
    available: true,
    models: ['gemini-4-neon-low', 'gemini-4-neon-high'],
    windows: [{ group: 'Gemini Models', remaining: 98, at: now }],
  }
  const codex = {
    agent: 'codex',
    protocol: 'codex',
    available: true,
    models: ['gpt-6.3-astra'],
    reserve: 5,
    windows: [{ remaining: 70, at: now }],
  }
  const pool = [agy, codex]
  assert.match(choose({ title: '简单文案' }, pool).model, /low$/)
  assert.match(choose({ title: '重构并发队列',level:'high' }, pool).model, /low$/)
  assert.equal(
    choose({ title: '架构复核', review: true }, pool).agent,
    'antigravity',
  )
  agy.reserve = 5
  agy.windows[0].remaining = 2
  assert.equal(
    choose({ title: '架构复核', review: true }, pool).agent,
    'codex',
  )
})
test('Antigravity 命令以实际退出码判断，不将未知视作成功', () => {
  for (const [output, status] of [
    ['Command exited with code 0.', 'done'],
    ['Command exited with code 1.', 'failed'],
    ['no data', 'unknown'],
  ]) {
    const events = activities({
      step_update: {
        state: 'DONE',
        step_type: 'tool',
        step_index: 2,
        tool_name: 'run_command',
        tool_info: { parameters: { CommandLine: 'node verify.cjs' }, output },
      },
    })
    const proof = verification({
      steps: [{ goal: true }],
      snapshots: [{ activities: events }],
    })
    assert.equal(proof.checks[0].status, status)
  }
})

test('Antigravity 核实实际模型，分步记录去重，最终读数覆盖分步累计', () => {
  let sample
  const track = meter('antigravity', (_, v) => (sample = v))
  track({ event: 'init', init: { model: 'gemini-4-neon-high' } })
  for (const i of [1, 1, 2])
    track({
      event: 'step_update',
      step_update: { state: 'DONE', step_index: i, usage: { total_tokens: 5 } },
    })
  assert.equal(
    sample.reduce((a, b) => a + b.total, 0),
    10,
  )
  track({
    event: 'result',
    result: {
      status: 'SUCCESS',
      usage: { total_tokens: 13, cache_read_tokens: 32 },
    },
  })
  assert.deepEqual(sample, [
    { model: 'gemini-4-neon-high', total: 13, read: 32 },
  ])
})

test('低成本实机验收不允许未指定模型、Astra 和高强度 Neon', async () => {
  const { lowCostTestModel } = await import('../lib/agents.mjs')
  for (const model of [undefined,'GPT-6.3-Astra','Gemini 4 Neon High','NeonHigh','unknown'])
    assert.equal(lowCostTestModel(model), false)
  assert.equal(lowCostTestModel('Gemini 4 Neon Low'), true)
  assert.equal(lowCostTestModel('Gemini 4 Neon Low','high'), false)
})

test('同一账号的模型组分别处理低额度、过期、调度及归属', async () => {
  const { modelGroup } = await import('../lib/routing.mjs')
  const at = Date.now()
  const windows = [
    {group:'Gemini Models',window:'5h',remaining:98.01,at},
    {group:'Gemini Models',window:'weekly',remaining:99.5,at},
    {group:'Claude and GPT models',window:'5h',remaining:98.41,at},
    {group:'Claude and GPT models',window:'weekly',remaining:99.21,at}
  ]
  const simple = {title:'README 文案',level:'low',domain:'docs'}, complex = {title:'重构队列',level:'high'}
  const models = ['gemini-4-neon-low','claude-sonnet-5-5-low']
  const pool = [{agent:'a',protocol:'antigravity',models,windows,reserve:5,available:true}]
  assert.equal(choose(simple,pool).model,models[0])
  assert.equal(choose({...complex,suggested:'@a:'+models[1]},pool).model,models[1])
  assert.equal(modelGroup(windows,'gpt-5-mini'),windows[2].group)
  assert.equal(modelGroup(windows,'unknown'),undefined)
  windows[3].remaining=4
  assert.equal(choose({...complex,suggested:'@a:'+models[1]},pool).model,models[0])
  windows[0].remaining=5
  assert.equal(choose(simple,pool),undefined)
  windows[2].at=windows[3].at=at-310000
  assert.equal(quotaOf(pool[0],at,models[1]).remaining,undefined)
})
test('额度预取允许不同账号并发，同账号复用并跳过刚读取的窗口',async () => {
  const commands = Object.fromEntries(['warm1','warm2'].map(id=>[id,{protocol:'antigravity',command:process.execPath}]))
  const s = new Scheduler({commands,agentNames:()=>Object.keys(commands)},()=>({pool:['warm2']}),()=>{},()=>({}))
  const calls = []
  let release
  const gate = new Promise(resolve=>{release=resolve})
  s.readAccount=async id=>{
    calls.push(id)
    await gate
    return s.observe(id,{windows:[{group:'Gemini',remaining:91}]})
  }
  s.warm('warm1')
  const all = Promise.all(['warm1','warm2','warm1'].map(id=>s.probe(id)))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls.sort(),['warm1','warm2'])
  release()
  await all
  s.warm('warm1')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,2)
})

test('内置 CLI 保留独立账号，旧配置不会恢复已撤下的执行器',()=>{
 const retired=['gemini','copilot','cursor','amp','droid','qwen']
 const commands=Object.fromEntries(retired.map(id=>[id,{command:process.execPath}]))
 commands.old={protocol:'amp',command:process.execPath}
 commands.personal={protocol:'codex',command:process.execPath}
 assert.deepEqual(agentNames(commands),['codex','claude','antigravity','pi','opencode','codebuddy','deepseek','zcode','qodercn','qoder','trae','cursoragent','personal'])
 for(const id of [...retired,'old']){
   assert.equal(checkAgent(id,commands).available,false)
   assert.equal(agentOf('@'+id+' test',commands),undefined)
   assert.throws(()=>launch({agent:id,commands,cwd:process.cwd(),prompt:'task'},()=>{}),/已停用/)
 }
 assert.equal(agentOf('@antigravity:gemini-flash',commands),'antigravity')
})

test('嵌套缓存字段和缺失读数不混入命中率分母',()=>{
  let sample
  const receive=meter('codex',(_,x)=>{sample=x})
  receive({type:'turn.completed',usage:{input_tokens:100,output_tokens:10,input_tokens_details:{cached_tokens:60}}})
  const row=summarize([{time:1,meter:sample},{time:2,meter:[{total:900,output:100}]}],0).rows[0]
  assert.equal(row.cacheRead,60)
  assert.equal(row.promptBase,100)
  assert.equal(row.total,1010)
})

test('Cursor Agent keeps prompts off the command line and reports cached tokens',()=>{
  assert.deepEqual(invocation('cursoragent','auto','private','chat-2'),
    ['--print','--output-format','json','--model','auto','--resume','chat-2'])
  let usage
  meter('cursoragent',(_,rows)=>usage=rows[0])({type:'result',usage:{
    inputTokens:7,outputTokens:3,cacheReadTokens:4,cacheWriteTokens:2
  }})
  assert.equal(usage.total,16)
  assert.equal(usage.read,4)
})

test('Codex 同累计值重复通知不重计，不同累计值保留低输出和工具关联',()=>{
  const events=[],track=meter('codex',(_,rows)=>events.push(rows))
  const ids={turnId:'t',threadId:'a'}
  const tool=method=>track({method,params:{...ids,item:{id:'x',type:'mcpToolCall',tool:'fugue_test_page',arguments:'private'}}})
  const usage=totalTokens=>track({method:'thread/tokenUsage/updated',params:{...ids,tokenUsage:{total:{totalTokens},last:{inputTokens:100,outputTokens:1}}}})
  tool('item/started')
  usage(101)
  tool('item/completed')
  usage(101)
  usage(202)
  assert.equal(events.length,2)
  assert.equal(events[1][0].trace.tools[0].end,undefined)
  assert.ok(events[1][1].trace.tools[0].end>=events[1][0].trace.tools[0].start)
  assert.equal(events[1][1].trace.cumulative,202)
  assert.equal(events[1][1].total,101)
  assert.doesNotMatch(JSON.stringify(events),/private/)
})

test('恢复同线程重放旧累计值只剔除逐项一致的通知',()=>{
  const old={input:16426,output:364,read:13568,total:16790,trace:{threadId:'t',cumulative:16790}}
  const updates=[]
  const track=meter('codex',(_,rows)=>updates.push(rows),old)
  function send(totalTokens,threadId='t'){
    track({method:'thread/tokenUsage/updated',params:{threadId,turnId:'new',tokenUsage:{total:{totalTokens},last:{inputTokens:16426,outputTokens:364,cachedInputTokens:13568}}}})
  }
  send(16790)
  assert.equal(updates.length,0)
  send(33580)
  send(16790,'other')
  assert.equal(updates.at(-1).length,2)
})
