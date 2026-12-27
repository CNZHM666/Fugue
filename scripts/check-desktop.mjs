import { _electron } from 'playwright-core'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readPlan } from '../lib/outline.mjs'

async function openProjectCommand(page,command){
  if(!await page.locator('#quick').isVisible())await page.click('#sideNew')
  await page.fill('#quick',command)
  await page.locator('#slashMenu .slashItem').filter({hasText:command}).click()
}
async function openProjectPrefs(page){
  if(await page.locator('#preferences').isVisible())await page.click('#settingsBack')
  if(await page.locator('#quickProjectSettings:visible').count()){
    await page.click('#quickProjectSettings')
  }else if(await page.locator('#hubHeaderActions .hubProjectSettingsBtn:visible').count()){
    await page.click('#hubHeaderActions .hubProjectSettingsBtn')
  }else{
    await page.click('#projectOptions')
    await page.click('#projectMenu button:first-child')
  }
  await page.waitForSelector('#projectSettings')
  for(const section of ['models','execution']){
    const box=page.locator('#prefs-project details[data-section="'+section+'"]')
    if(!await box.evaluate(n=>n.open))await box.locator(':scope>summary').click()
  }
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-desktop-'))
const root = path.join(temp, 'project'),
  home = path.join(temp, 'settings')
for (const dir of [root, home]) fs.mkdirSync(dir)
const git = (...args) =>
  execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'pipe' })
git('init', '-b', 'main')
const journey = process.argv.includes('--journey')
const referenceFlow=process.argv.includes('--reference-flow')
async function checkPill(locator, maxHeight) {
  await locator.waitFor()
  const size=await locator.evaluate(button=>{
    const style=getComputedStyle(button)
    return {height:button.offsetHeight,radius:parseFloat(style.borderTopLeftRadius),label:button.textContent.trim()}
  })
  assert(size.height>0 && size.height<=maxHeight && size.radius>=size.height/2,JSON.stringify(size))
  console.log('Pill',JSON.stringify(size))
}
if(referenceFlow)fs.writeFileSync(path.join(root,'orders.csv'),'item,amount\npear,3\napple,2\npear,4\napple,1\n')
const legacy = fs.readFileSync('test/fixtures/legacy-starter.md','utf8')
const overviewTest = journey || process.argv.includes('--auto') || !process.argv.slice(2).length
const starter = overviewTest || process.argv.includes('--tree') || process.argv.includes('--settings') || process.argv.includes('--quota-wait') || process.argv.includes('--quota-auto') ? [
  legacy.trimEnd(),
  '- 交付命令行工具 <!-- kind:group goal:1 uid:tool pipeline:sequential -->',
  '  - @codex:test-model 添加命令行入口 <!-- kind:task uid:entry run:tool-entry -->',
  '  - @codex:second-model 更新使用说明 <!-- kind:task uid:docs run:tool-docs -->',
  '  - @codex:test-model 复核入口和说明 <!-- kind:task uid:review run:tool-review role:review -->',
  '',
].join('\n') : process.argv.includes('--task-summary') ? [
  '# 项目',
  '- 帮我分析一下现在的产品看看有哪些值得优化的地方 <!-- kind:group goal:1 uid:analysis schema:2 criteria:'+
    encodeURIComponent(JSON.stringify(['约束：验收标准 · 输出有材料依据的产品现状摘要','约束：验收标准 · 按优先级列出优化机会并说明影响与待验证假设']))+' -->',
  '  - 约束：验收标准 · 全程不编辑文件、不执行项目脚本、不实施目标 <!-- kind:constraint -->',
  '  - @codex:gpt-6.1-sol~medium 梳理产品现状 <!-- kind:task readonly:1 uid:a1 -->',
  '  - @codex:gpt-6.1-sol~medium 排序优化机会 <!-- kind:task readonly:1 uid:a2 -->',
].join('\n')+'\n' : referenceFlow ? legacy : process.argv.includes('--lifecycle')
  ? fs.readFileSync('desktop/starter.md','utf8')
  : legacy.replace('# 序曲工作台','# 大纲编辑回归')
fs.writeFileSync(
  path.join(root, 'PLAN.md'),
  process.argv.includes('--failed-inbox') ? '- 旧任务 <!-- goal:1 archived:1 uid:older -->\n  - 已处理\n- 收件箱\n' : starter,
)
fs.writeFileSync(
  path.join(root, 'review-fixture.js'),
  Array.from({ length: 12 }, (_, index) => '// 保留 ' + index).join('\n') +
    '\nconst color = "before";\nconst longLabel = "' +
    'x'.repeat(160) +
    'before";\n',
)
fs.writeFileSync(
  path.join(root, 'example.html'),
  "<h1>预览样例</h1><script>document.body.innerHTML='unsafe'</script>",
)
git('add', '.')
git(
  '-c',
  'user.name=Desktop Test',
  '-c',
  'user.email=test@localhost',
  'commit',
  '-m',
  'fixture',
)
const script = path.join(temp, 'fixture.cjs')
fs.writeFileSync(
  script,
  `const args=process.argv.slice(2)
if(args.some(a=>['app-server','--input-format','models','usage','auth'].includes(a)))require('fs').appendFileSync(__filename+'.probes','1')
if(args.includes('app-server')||args.includes('--input-format')){
  const lines=require('node:readline').createInterface({input:process.stdin})
  lines.on('line',line=>{
    const msg=JSON.parse(line)
    if(msg.method==='initialize')console.log(JSON.stringify({id:msg.id,result:{}}))
    if(msg.method==='account/rateLimits/read')console.log(JSON.stringify({id:msg.id,result:{...(${process.argv.includes('--integrations')}?{accountId:process.env.CODEX_HOME}:{}),rateLimits:{primary:{usedPercent:17,resetsAt:Math.floor(Date.now()/1000)+3600}}}}))
    if(msg.method==='account/read')console.log(JSON.stringify({id:msg.id,result:{account:{type:'chatgpt',...(${process.argv.includes('--integrations')}?{email:process.env.CODEX_HOME.includes('profiles')?'second@example.invalid':'main@example.invalid'}:{})}}}))
    if(msg.method==='model/list')console.log(JSON.stringify({id:msg.id,result:{data:[{model:'test-model',displayName:'测试模型',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]},{model:'second-model',displayName:'备用模型'}]}}))
    if(msg.type==='control_request')console.log(JSON.stringify({type:'control_response',response:{request_id:msg.request_id,response:{models:[{value:'sonnet-fixture',displayName:'Claude 测试模型'}]}}}))
  })
}else if(args.includes('models'))console.log(JSON.stringify({command:{data:{models:[{id:'gemini-fixture',label:'Gemini 测试模型'}]}}}))
else if(args.includes('usage'))console.log(JSON.stringify({command:{data:{plan_name:"Google AI Pro",groups:[]}}}))
else if(args.includes('login')&&process.env.CODEX_HOME?.includes('profiles')){
  const marker=require('path').join(process.env.CODEX_HOME,'test-ready')
  if(args.includes('status'))console.log(require('fs').existsSync(marker)?'Logged in':'Not logged in')
  else require('fs').writeFileSync(marker,'ok')
}
else if(args.includes('login')&&args.includes('status'))console.log('Logged in')
else if(args.includes('auth')&&args.includes('status'))console.log(JSON.stringify({loggedIn:true}))
else if(process.stdin.isTTY){console.log('FUGUE_PTY_READY');process.stdin.once('data',()=>process.exit(0))}else{let input='';process.stdin.on('data',s=>input+=s);process.stdin.on('end',()=>{
  const fs=require('fs')
  if(args.includes('--include-partial-messages')&&fs.existsSync(__filename+'.relay')){
    if(!fs.existsSync('paused.txt')||!input.includes('paused.txt'))throw Error('missing handoff')
    console.log(JSON.stringify({type:'result',result:'已保留接力前的文件'}))
    return
  }
  if(input.includes('orders.csv')&&input.includes('report.txt')){
    const review=input.includes('当前仅负责最终只读验收')
    if(review!==args.includes('read-only'))throw Error('权限错误')
    if(review&&!input.includes('report.txt 明细与总计'))throw Error('没有收到本地验收证据')
    if(!review)fs.writeFileSync('report.txt','apple=3\\npear=7\\nTOTAL=10\\n')
    setTimeout(()=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:review?'VERDICT: PASS':'报表已完成'}})),review?300:3200)
    return
  }
  const resume=args.indexOf('resume')
  if(input.includes('只分析项目来源')){
    fs.writeFileSync(__filename+'.sources',input)
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已读取项目来源'}}))
    return
  }
  if(input.includes('只分析首页规范') && args.includes('read-only')){
    if(!input.includes('attachment-fixture') || !args.includes('--image') || !fs.existsSync(args[args.indexOf('--image')+1]))throw Error('附件未传给执行 CLI')
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'决策：统一使用暖色主题'}}))
    return
  }
  if(args.includes('read-only') && input.includes('Git 差异生成一行简短中文提交说明')){
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'补充本地忽略规则'}}))
    return
  }
  if(args.includes('read-only') && input.includes('只改写下列清单')){
    const line=Number(input.split('"line":').at(2).split(',')[0])
    const text=JSON.stringify({ops:[{action:'rename',line,text:'检查项目说明'}]})
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
    return
  }
  if(args.includes('read-only')&&input.includes('当前项目的主 Agent')){
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(input.endsWith('查看执行详情')?{action:'explain_plan',reply:input.split('当前执行安排 ').at(-1).split('其他相关讨论标题')[0]}:{action:'prepare_plan',reply:'先检查首页现有布局，再优化首页组件样式。'})}}))
    console.log(JSON.stringify({type:'turn.completed'}))
    return
  }
  if(args.includes('read-only') && (input.includes('规划阶段本身只读。') || input.includes('只读规划。'))){
    console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:9234,output_tokens:721,total_tokens:9955}}))
    const draft={label:'优化首页体验',hints:[{label:'检查布局',token:'@codex:test-model',reason:'只需提取布局信息。'},{label:'调整样式',token:'@codex:second-model',reason:'需要检查响应式样式。'}],review:{token:'@codex:test-model',reason:'独立核对移动端布局。'},steps:['检查首页现有布局','优化首页组件样式'],acceptance:'在 390px 和桌面宽度核对页面，无横向滚动'}
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(draft)}}))
    return
  }
  if(args.includes('read-only') && input.includes('VERDICT: PASS')){
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'VERDICT: PASS'}}))
    return
  }
  if(input.includes('首次运行报错') && !fs.existsSync('retry-marker.txt')){
    fs.writeFileSync('retry-marker.txt','retry')
    console.error('模拟 CLI 暂时不可用')
    process.exitCode=17
    return
  }
  console.log(JSON.stringify({type:'thread.started',thread_id:resume === -1
    ? (input.includes('重跑后的任务') ? 'rerun-fixture-session' : 'fixture-session') : args[resume+1]}))
  if(fs.existsSync(__filename+'.wait')){
    fs.unlinkSync(__filename+'.wait')
    fs.writeFileSync('paused.txt','preserved')
    console.error('quota exceeded')
    process.exitCode=1
    return
  }
  if(input.includes("分析复变文档")||input.includes("重点关注公式")){
    console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',command:'git ls-files',exit_code:0,id:'cmd'}}))
    console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',command:'git status',exit_code:0,id:'cmd2'}}))
    console.log(JSON.stringify({type:'agent_message_delta',delta:"正在对照"}))
    setTimeout(()=>console.log(JSON.stringify({type:'agent_message_delta',delta:"章节目录"})),300)
    setTimeout(()=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:"## 文档优化建议\\n\\n建议先统一公式写法，再调整阅读顺序。以 $f(z)=z^2+1$ 为例，行内公式适合简短表达式。\\n\\n1. 统一章节标题和目录\\n2. 为长公式使用独立段落\\n\\n| 区域 | 建议 |\\n| --- | --- |\\n| HTML | 增加章节导航 |\\n| Markdown | 保留出处 |\\n\\n参见 [大纲](PLAN.md)。\\n\\n~~~js\\nconst square = z => z * z\\n~~~\\n"}})),input.includes("重点关注公式")?100:7000)
    return
  }
  if(/任务：(?:@[^ ]+ )?只检查不改动/.test(input)){
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'只读检查完成，未发现异常。'}}))
    return
  }
  if(input.includes('优化首页') || input.includes('检查布局')){
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'正在核对首页布局。'}}))
    console.log(JSON.stringify({type:'item.completed',item:{type:'file_change',id:'edit1',changes:[{path:'result.txt'}]}}))
    console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',id:'verify1',command:'git grep missing-pattern',exit_code:1}}))
  }
  if(input.includes('优化首页') || input.includes('检查布局')){
    console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:900,cached_input_tokens:891,output_tokens:100,total_tokens:1000}}))
  }
  if(fs.existsSync('notes.md')&&fs.readFileSync('notes.md','utf8')==='keep'){
    fs.mkdirSync('.venv-build/lib',{recursive:true})
    fs.writeFileSync('.venv-build/lib/proxy.py','dependency')
  }
  fs.writeFileSync('result.txt',input)
  fs.writeFileSync('argv.json',JSON.stringify(process.argv))
  if(input.includes('验证新版发送')){
    const name='review-fixture.js'
    fs.writeFileSync(name,fs.readFileSync(name,'utf8').replaceAll('before','after'))
  }
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Finished'}}))
})}`,
)
fs.writeFileSync(
  path.join(home, 'agents.json'),
  JSON.stringify(
    Object.fromEntries(
      ['codex', 'claude', 'antigravity'].map((name) => [
        name,
        { command: process.execPath, args: [script] },
      ]),
    ),
  ),
)
const codexHome = path.join(temp, 'codex'),
  claudeHome = path.join(temp, 'claude')
const archive = path.join(codexHome, 'archived_sessions'),
  active = path.join(codexHome, 'sessions', '2026', '12', '11')
for (const dir of [
  archive,
  active,
  path.join(claudeHome, 'projects', 'sample'),
])
  fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(
  path.join(codexHome, 'models_cache.json'),
  JSON.stringify({
    models: [
      { slug: 'test-model', display_name: '测试模型', visibility: 'list' },
    ],
  }),
)
const examples = [
  '工作台的键盘交互',
  '梳理导入流程',
  '调整终端的布局',
  '为导出功能补充测试',
]
for (const [i, title] of examples.entries()) {
  const id = '12345678-abcd-abcd-abcd-' + String(i).padStart(12, '0')
  fs.appendFileSync(
    path.join(codexHome, 'session_index.jsonl'),
    JSON.stringify({ id, thread_name: title }) + '\n',
  )
  const file = path.join(i === 3 ? archive : active, 'rollout-' + id + '.jsonl')
  fs.writeFileSync(
    file,
    [
      { type: 'session_meta', payload: { id, cwd: root } },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: title }],
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: '已同步设计。' }],
        },
      },
    ]
      .map((v) => JSON.stringify(v))
      .join('\n') + '\n',
  )
  if (i === 3) {
    const chunk =
      JSON.stringify({ type: 'tool_log', data: 'x'.repeat(64000) }) + '\n'
    fs.appendFileSync(file, chunk.repeat(395))
  }
}
fs.writeFileSync(
  path.join(claudeHome, 'projects', 'sample', 'session.jsonl'),
  JSON.stringify({
    sessionId: '12345678-abcd-abcd-abcd-000000000009',
    type: 'user',
    cwd: root,
    message: { role: 'user', content: '设计 CLI 指示图标' },
  }),
)
const foreign = path.join(temp, 'unrelated', 'project')
fs.mkdirSync(foreign, { recursive: true })
fs.writeFileSync(
  path.join(active, 'rollout-12345678-abcd-abcd-abcd-000000000010.jsonl'),
  [
    {
      type: 'session_meta',
      payload: { id: '12345678-abcd-abcd-abcd-000000000010', cwd: foreign },
    },
    {
      type: 'event_msg',
      payload: { type: 'user_message', message: '不应混入当前项目' },
    },
  ]
    .map((value) => JSON.stringify(value))
    .join('\n'),
)
if (process.argv.includes('--quota')) {
  const file = path.join(home, 'agents.json')
  const commands = JSON.parse(fs.readFileSync(file, 'utf8'))
  const pool = []
  for (let i = 1; i <= 4; i++) {
    const id = 'codex-test-' + i
    const profileDir = path.join(temp, id)
    fs.mkdirSync(profileDir)
    commands[id] = { ...commands.codex, protocol: 'codex', profileDir, label: '测试账号' + i }
    pool.push(id)
  }
  fs.writeFileSync(file, JSON.stringify(commands))
  fs.writeFileSync(path.join(home,'scheduling.json'), JSON.stringify({[root]:{planner:'@codex:test-model',pool}}))
}
if(process.argv.includes('--integrations')){
  const file=path.join(home,'agents.json')
  const commands=JSON.parse(fs.readFileSync(file,'utf8'))
  const fixture=path.join(temp,'extra-cli.cjs')
  fs.writeFileSync(fixture,`const [id,...args]=process.argv.slice(2)
    if(args.includes('--list-models')||args.includes('models'))process.exit(0)
    if(['zcode','trae','qoder','qodercn'].includes(id)){console.log('ok-'+id);process.exit(0)}
    if(id==='cursoragent'&&args[0]==='status'){console.log('Logged in as test@example.org');process.exit(0)}
    if(id==='codebuddy'&&args.includes('--input-format=stream-json')){
      process.stdin.once('data',()=>console.log(JSON.stringify({type:'control_response',response:{request_id:'initialize',subtype:'success',response:{account:{userId:'1',userName:'Buddy fixture',token:'fixture-only'}}}})))
      return
    }
    if(id==='cursoragent'){
      if(!args.includes('--print')||!args.includes('json')||args.includes('--force'))throw Error('invalid Cursor flags')
      console.log(JSON.stringify({type:'result',subtype:'success',result:'ok-cursoragent'}))
      process.exit(0)
    }
    if(id==='codebuddy'){console.log(JSON.stringify({type:'result',subtype:'success',result:'ok-codebuddy'}));process.exit(0)}
    if(id==='deepseek'){console.log(JSON.stringify({type:'final',text:'ok-deepseek'}));process.exit(0)}
    if(id==='opencode'&&args[0]==='auth'&&args[1]==='list'){
      console.log(process.env.XDG_DATA_HOME.endsWith('data')?'1 credential':'0 credentials')
      process.exit(0)
    }
    if(id==='opencode'&&!args.at(-1).includes('ui-design'))throw Error('Skill not suggested')
    if(id==='pi')console.log(JSON.stringify({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'ok-pi'}],usage:{input:8,output:4}}}))
    else {
      console.log(JSON.stringify({type:'step_finish',part:{tokens:{input:8,output:4}}}))
      console.log(JSON.stringify({type:'text',part:{text:'ok-opencode'}}))
    }`)
  const skill=path.join(temp,'local','skills','ui-design')
  fs.mkdirSync(skill,{recursive:true})
  fs.writeFileSync(path.join(skill,'SKILL.md'),'mock skill')
  for(const id of ['pi','opencode','codebuddy','deepseek','zcode','qoder','qodercn','trae','cursoragent'])commands[id]={protocol:id,command:process.execPath,args:[fixture,id]}
  commands.opencode.profileDir=path.join(temp,'local')
  commands.opencode.label='OpenCode'
  fs.writeFileSync(file,JSON.stringify(commands))
  fs.writeFileSync(path.join(home,'scheduling.json'),JSON.stringify({[root]:{planner:'@codex',pool:['codex','opencode','cursoragent','codebuddy','pi']}}))
}
if (process.argv.includes('--project-usage')) {
  const other=path.join(temp,'Fugue demo')
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other,'PLAN.md'),'- demo')
  fs.writeFileSync(path.join(home,'projects.json'),JSON.stringify([root,other]))
  for(const [folder,total] of [[root,12345],[other,45678]]){
    const ledger=path.join(folder,'.agent-runs')
    fs.mkdirSync(ledger,{recursive:true})
    fs.writeFileSync(path.join(ledger,'planning-usage.jsonl'),JSON.stringify({
      agent:'codex',time:Date.now(),planId:'local',usageId:'sample',usageTitle:'优化签到桌面程序',meter:[{model:'demo-model',total:total-10000,read:0,output:1},{model:'review-model',total:8000},{model:'demo-model',total:2000}]
    })+'\n'+JSON.stringify({agent:'codex',usageId:'sample',time:Date.now()-40*86400000,
      meter:[{model:'review-model',total:4322}]})+'\n')
  }
}
const globalSettings=()=>JSON.parse(fs.readFileSync(path.join(home,'relay-settings.json'),'utf8'))
const projectPrefs=()=>{
  const file=path.join(home,'scheduling.json')
  return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8'))[root]||{}:{}
}
if(process.argv.includes('--global-relay')){
  const second=path.join(temp,'global-other')
  fs.mkdirSync(second)
  fs.writeFileSync(path.join(second,'PLAN.md'),'- demo')
  fs.writeFileSync(path.join(home,'projects.json'),JSON.stringify([root,second]))
  fs.writeFileSync(path.join(home,'scheduling.json'),JSON.stringify({[root]:{pool:[],reserve:5},[second]:{reserve:10}}))
  const commands=JSON.parse(fs.readFileSync(path.join(home,'agents.json')))
  const keys=['codex','claude'].map(id=>{
    const c=commands[id]
    return createHash('sha256').update(JSON.stringify([id,c.protocol,c.profileDir,c.command,c.args])).digest('hex')
  })
  fs.writeFileSync(path.join(home,'quota-cache.json'),JSON.stringify(Object.fromEntries(keys.map(k=>[k,{windows:[]}]))))
}
if(referenceFlow||process.argv.includes('--lifecycle')){
  const other=path.join(temp,'cycle-other')
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other,'PLAN.md'),'- demo')
  fs.writeFileSync(path.join(home,'projects.json'),JSON.stringify([root,other]))
  const id='01234567-abcd-4abc-beef-123456789001'
  const dir=path.join(root,'.agent-runs','runs',id)
  fs.mkdirSync(dir,{recursive:true})
  const last=referenceFlow?'## P0\n- 读取 orders.csv 按品名升序生成 report.txt，每行品名=合计，末行 TOTAL=总数，逐行核对。':'## P0\n- 修复文案错别字\n'+'内容'.repeat(3200)+'\n## P2\n- 补充标题说明'
  const node={title:'分析项目',meta:{run:id+'-0'}}
  fs.writeFileSync(path.join(dir,'run.json'),JSON.stringify({id,status:'completed',title:'上次优化建议',created:Date.now(),updated:Date.now(),index:0,
    steps:[{node,agent:'codex',model:'test-model',readOnly:true,context:{rows:[]},last}],snapshots:[{index:0,agent:'codex',reply:last}]}))
  fs.writeFileSync(path.join(home,'scheduling.json'),JSON.stringify({[root]:{launchMode:'plan',pool:[]}}))
}
const env = {
  ...process.env,
  FUGUE_DESKTOP_TEST:'1',
  FUGUE_PROJECT: root,
  FUGUE_HOME: home,
  CODEX_HOME: codexHome,
  CLAUDE_CONFIG_DIR: claudeHome,
}
let app
try {
  const launchDesktop = () => _electron.launch({
    executablePath:
      process.env.FUGUE_CHECK_EXE || path.resolve('out', 'Fugue/Fugue.exe'),
    args: [
      ...(process.env.FUGUE_CHECK_SOURCE ? [process.cwd()] : []),
      ...(process.env.FUGUE_SOFTWARE_TEST ? ['--disable-gpu'] : []),
      ...(process.argv.some(a=>['--summary','--tree','--task-summary','--goals'].includes(a)) ? ['--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-features=CalculateNativeWinOcclusion'] : []),
      '--user-data-dir=' + path.join(temp, 'profile'),
    ],
    env,
    timeout: 90000,
  })
  app = await launchDesktop()
  const page = await app.firstWindow({ timeout: 20000 })
  const errors = []
  page.on('pageerror', (err) => { errors.push(err.message); console.error('[pageerror]', err.stack || err.message) })
  page.setDefaultTimeout(13000)
  const fields = page.locator('.nodeField')
  if(referenceFlow||process.argv.includes('--lifecycle')){
    await page.locator('#quick').waitFor()
    await page.locator('.discussionEmpty').waitFor({state:'attached'})
    assert.equal(await page.locator('#outline .row').count(),0)
  }else if(process.argv.includes('--task-summary'))await page.locator('.goalCardRow').first().waitFor()
  else await page.locator('#quick').waitFor()
  await page.waitForTimeout(250)
  if (errors.length || (await page.locator('#toast:visible').count()))
    console.log(errors, await page.locator('#toast').innerText())
  if (await page.locator('#toast:visible').count())
    throw Error(await page.locator('#toast').innerText())
  if(process.argv.includes('--task-summary')){
    page.setDefaultTimeout(30000)
    const shot=async(name,locator)=>{
      if(!process.env.FUGUE_JOURNEY_DIR)return
      await page.waitForTimeout(250)
      const clip=await locator.boundingBox()
      if(name==='task'||name.startsWith('overview')){
        const last=await page.locator('#outline .goalStep,#outline .goalAcceptance,#outline .goalCardRow').last().boundingBox()
        clip.height=last.y+last.height-clip.y+10
        clip.x-=8;clip.y-=8;clip.width+=16;clip.height+=8
      }else if(name==='plain-folder'){
        await locator.locator('.gitInitCard .summaryCommit:enabled').waitFor()
        const source=await locator.locator('.summaryChanges').boundingBox()
        clip.height=Math.min(clip.height,source.y+source.height-clip.y+16)
      }
      await page.screenshot({clip,path:path.join(process.env.FUGUE_JOURNEY_DIR,name+'.png')})
    }
    const card=page.locator('.goalCardRow').first(),steps=page.locator('#outline .goalStep')
    assert.equal(await page.locator('.criteriaFold,.goalAcceptance').count(),0)
    const runButton=page.locator('#runPlan')
    const checkAlignment=async(narrow=false)=>{
      const measurements=await page.evaluate(narrow=>{
        const get=s=>document.querySelector(s)
        const rect=s=>get(s).getBoundingClientRect()
        const aligned=(...selectors)=>{
          const centers=selectors.map(s=>rect(s).y+rect(s).height/2)
          return Math.max(...centers)-Math.min(...centers)
        }
        return {
          header:aligned('.workspaceBarTitle','#count','#runPlan','#runPlan svg','#runPlan span'),
          card:aligned('.branchMarker svg','.goalCardRow .goalCaption','.goalPending'),
          meta:aligned('.goalMetaChip','.goalMetaItem','.goalModelChip'),
          gap:rect('.goalMetaItem').left-rect('.goalMetaChip').right,
          offset:Math.abs(rect('.goalMetaChip').left-rect('.goalCardRow .goalCaption').left),
          pills:['#runPlan','.goalPending'].every(s=>parseFloat(getComputedStyle(get(s)).borderRadius)>=rect(s).height/2),
          overflow:get('.goalCardRow').scrollWidth-get('.goalCardRow').clientWidth,
        }
      },narrow)
      const m=measurements
      assert(m.header<1 && m.card<1 && m.meta<1 && Math.abs(m.gap-4)<0.1 && m.offset<1 && m.pills && m.overflow<=1,JSON.stringify(m))
      return measurements
    }
    const planBefore=fs.readFileSync(path.join(root,'PLAN.md'),'utf8')
    const desktopMetrics=await checkAlignment()
    await card.locator('.fold').click()
    await steps.last().waitFor()
    assert.equal(await steps.count(),2)
    assert.deepEqual(await steps.locator('.goalCaption').allTextContents(),['梳理产品现状','排序优化机会'])
    await page.mouse.move(5,5)
    await shot('task',card)
    await shot('overview',page.locator('.workspace .bar').first())
    const buttonBox=await runButton.boundingBox()
    assert(buttonBox && buttonBox.height===26 && buttonBox.width<90,JSON.stringify(buttonBox))
    assert.equal(await runButton.locator('svg').first().evaluate(s=>s.getBoundingClientRect().width),14)
    const viewport=page.viewportSize() || await page.evaluate(()=>({width:innerWidth,height:innerHeight}))
    await page.setViewportSize({width:390,height:740})
    await page.waitForTimeout(250)
    const compact=await runButton.boundingBox()
    assert(compact&&compact.x>=0&&compact.x+compact.width<=390&&compact.height<=28,JSON.stringify(compact))
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await shot('overview-narrow',page.locator('.workspace .bar').first())
    const narrowMetrics=await checkAlignment(true)
    assert.equal(await page.locator('.criteriaFold,.goalAcceptance').count(),0)
    const theme=await page.locator('html').getAttribute('data-theme')
    await page.evaluate(()=>document.documentElement.dataset.theme='dark')
    await shot('overview-dark',page.locator('.workspace .bar').first())
    await checkAlignment(true)
    await page.evaluate(t=>{if(t)document.documentElement.dataset.theme=t;else delete document.documentElement.dataset.theme},theme)
    assert.equal(fs.readFileSync(path.join(root,'PLAN.md'),'utf8'),planBefore)
    console.log('Task alignment',JSON.stringify({desktopMetrics,narrowMetrics}))
    await page.setViewportSize(viewport)
    await page.waitForTimeout(250)
    const before=fs.readFileSync(path.join(root,'PLAN.md'),'utf8')
    const marker=steps.first().locator('.leafMarker')
    assert.equal(await marker.evaluate(n=>getComputedStyle(n).cursor),'pointer')
    const rect=await marker.boundingBox()
    await page.mouse.move(rect.x+8,rect.y+9)
    await page.mouse.down()
    await page.mouse.move(rect.x+25,rect.y+40,{steps:12})
    assert.equal(await page.locator('.dragGhost,.dropLine,body.movingNodes').count(),0)
    await page.mouse.up()
    assert.equal(await card.locator('img').evaluateAll(nodes=>nodes.every(n=>!n.dispatchEvent(new Event('dragstart',{bubbles:true,cancelable:true})))),true)
    await card.locator('.fold').click()
    assert.equal(await steps.count(),0)
    assert.equal(fs.readFileSync(path.join(root,'PLAN.md'),'utf8'),before)
    const beforeDelete=readPlan(root).nodes
    await card.hover()
    await card.locator('.taskOptions').click()
    await page.locator('#taskViewMenu button:has-text("删除任务")').click()
    const undo=page.locator('#toast .undo')
    await undo.waitFor()
    assert.equal(await undo.evaluate(n=>Math.round(innerHeight-n.parentElement.getBoundingClientRect().bottom)),22)
    assert.equal(readPlan(root).nodes.length,0)
    await undo.click()
    await card.waitFor()
    // Saving migrates inline metadata to the sidecar. Compare the restored tasks.
    const tasks=nodes=>nodes.map(({title,meta,depth})=>({title,meta,depth}))
    assert.deepEqual(tasks(readPlan(root).nodes),tasks(beforeDelete))
    const folder=path.join(temp,'新项目')
    fs.mkdirSync(folder)
    fs.writeFileSync(path.join(folder,'README.md'),'# First version')
    fs.writeFileSync(path.join(folder,'.env.local'),'hidden')
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]})},folder)
    await page.locator('#projectActions').click()
    await page.locator('#openProject').click()
    await page.click('.projectCreator .primary')
    await page.locator('#projectName').filter({hasText:'新项目'}).waitFor()
    await page.locator('#toolsToggle').click()
    await page.click('#summaryToggle')
    const emptyStyle=async (selector,name)=>{
      const el=page.locator(selector)
      await el.waitFor()
      if(process.env.FUGUE_JOURNEY_DIR)await el.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'empty-'+name+'.png')})
      return el.evaluate(n=>{
        const s=getComputedStyle(n.querySelector('span'))
        return [s.fontSize,s.fontWeight,s.color,getComputedStyle(n).gap,s.textAlign,n.querySelector('svg').getAttribute('width')]
      })
    }
    const standard=await emptyStyle('#sideSummaryPane .summarySources .toolEmpty','sources')
    await page.click('#summaryToggle')
    await page.click('#newSideTab')
    await page.click('[data-open-tab="preview"]')
    assert.deepEqual(await emptyStyle('#sidePagesPane .toolEmpty','pages'),standard)
    await page.click('#newSideTab')
    await page.click('[data-open-tab="git"]')
    await page.click('#expandReview')
    const pane=page.locator('#sideGitPane'),panel=page.locator('dialog.summaryDialog[open]')
    const init=pane.getByRole('button',{name:'初始化 Git'})
    await init.waitFor()
    assert.equal(await pane.locator('.summarySources').count(),0)
    const header=pane.locator('.summaryChanges')
    // Keep the just-loaded pane focused so an automatic refresh can't claim the delayed request.
    await init.focus()
    const refreshGit=Promise.withResolvers()
    await page.route('**/git-overview',async route=>{
      await refreshGit.promise
      await route.continue()
    },{times:1})
    try{
      await header.locator('.refreshControl:enabled').click()
      await header.locator('.refreshControl:disabled').waitFor()
      assert.equal(await header.locator('.summaryGitStatus').innerText(),'版本控制')
      assert(await init.isVisible())
    }finally{refreshGit.resolve()}
    await header.locator('.refreshControl:enabled').waitFor()
    const bounds=await header.locator('.summaryGitStatus').boundingBox(),refresh=await header.locator('.refreshControl').boundingBox()
    assert(Math.abs(bounds.y+bounds.height/2-refresh.y-refresh.height/2)<1)
    assert(refresh.x>=bounds.x+bounds.width)
    await pane.locator('.gitInitPrimaryBtn:enabled').focus()
    assert.deepEqual(await emptyStyle('#sideGitPane .toolEmpty','git'),standard)
    await shot('plain-folder',page.locator('aside'))
    await init.click()
    await page.keyboard.press('Escape')
    assert(await page.locator('#dockOrigin').isVisible())
    await page.keyboard.press('Escape')
    await page.locator('#dockOrigin').waitFor({state:'hidden'})
    assert(!fs.existsSync(path.join(folder,'.git')))
    await init.click()
    await shot('init',panel)
    await panel.locator('.gitInitCommitRow input').uncheck()
    await checkPill(panel.locator('.gitCommitBtn'),36)
    await panel.locator('.gitCommitBtn').click()
    await pane.locator('.gitBranchToggle').filter({hasText:'main'}).waitFor()
    await header.getByText('更改',{exact:true}).waitFor()
    assert.equal(git('-C',folder,'remote').toString(),'')
    assert.equal(git('-C',folder,'ls-files').toString(),'')
    assert.equal(await pane.locator('.gitChangedRow').count(),1)
    git('-C',folder,'config','user.email','test@example.invalid')
    git('-C',folder,'config','user.name','Test')
    await pane.locator('.summaryCommit:enabled').click()
    await panel.locator('.publishAdd').waitFor()
    assert(await panel.getByRole('button',{name:/提交并推送/}).isDisabled())
    await panel.getByRole('button',{name:'提交',exact:true}).click()
    await pane.getByText('没有待提交的更改').waitFor()
    assert.equal(git('-C',folder,'ls-tree','--name-only','HEAD').toString().trim(),'README.md')
    assert.equal(git('-C',folder,'remote').toString(),'')
    assert.deepEqual(errors,[])
    console.log('Task cards, no dragging, local init, source and first commit passed')
  }else if(process.argv.includes('--summary')){
    page.setDefaultTimeout(30000)
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false))
    const shot=async(name,locator=page.locator('aside'))=>{
      if(!process.env.FUGUE_JOURNEY_DIR)return
      await page.waitForTimeout(250)
      await page.screenshot({clip:await locator.boundingBox(),path:path.join(process.env.FUGUE_JOURNEY_DIR,name+'.png')})
    }
    fs.writeFileSync(path.join(root,'README.md'),'# summary-source-fixture')
    fs.mkdirSync(path.join(root,'src'))
    for(const name of ['index.js','summary.js','styles.css','timeline.js','very-long-file-name-for-a-narrow-side-pane.test.mjs'])
      fs.writeFileSync(path.join(root,'src',name),'// removed-source-fixture')
    fs.appendFileSync(path.join(root,'.git','info','exclude'),'\n.env.local\n')
    fs.writeFileSync(path.join(root,'.env.local'),'ignored')
    fs.appendFileSync(path.join(root,'review-fixture.js'),'\n// edit')
    fs.writeFileSync(path.join(root,'src','usage.md'),'a'.repeat(16001))
    await page.locator('#toolsToggle').click()
    await page.click('#summaryToggle')
    const pane=page.locator('#sideGitPane'),form=page.locator('.summaryDialog[open]')
    const summary=page.locator('#sideSummaryPane')
    await summary.getByRole('button',{name:'添加来源'}).waitFor()
    assert.equal(await summary.locator('.summaryChanges').count(),0)
    assert.equal(await pane.locator('.summarySources').count(),0)
    await page.click('#newSideTab')
    await page.click('[data-open-tab="git"]')
    await pane.locator('.summaryCommit:enabled').waitFor()
    assert.equal(await pane.locator('.gitChangedRow').count(),4)
    assert.equal(await pane.locator('input:visible').count(),0)
    await shot('summary')
    await pane.evaluate(e=>{e.style.width='248px';e.style.flex='none';e.style.boxSizing='border-box'})
    await pane.locator('.summaryChanges .summaryMore').click()
    assert.ok(await pane.locator('.gitChangedRow').count()>4)
    assert(await pane.evaluate(e=>[e,...e.querySelectorAll('.summaryChangesList,.summaryChanges,.summarySources')].every(x=>x.scrollWidth<=x.clientWidth+1)))
    await pane.locator('.summaryChanges .summaryMore').click()
    await pane.evaluate(e=>{e.style.width='';e.style.flex='';e.style.boxSizing=''})
    await pane.locator('.uiMenu .uiIconButton').click()
    assert.equal(await pane.getByRole('button',{name:'推送'}).count(),0)
    await pane.getByRole('button',{name:'连接远端…'}).waitFor()
    await shot('git-menu')
    await page.keyboard.press('Escape')
    await pane.locator('.gitBranchToggle').click()
    assert(await form.locator('.summaryOptions button').first().isDisabled())
    await form.locator('.gitBranchBox input').fill('codex/demo')
    assert(await form.locator('.gitCommitBtn').isEnabled())
    await page.keyboard.press('Escape')
    const remote=path.join(temp,'summary.git')
    git('init','--bare',remote)
    git('config','user.name','Test')
    git('config','user.email','test@example.invalid')
    git('remote','add','origin',remote)
    await pane.locator('.refreshControl:enabled').click()
    await pane.locator('.summaryCommit').click()
    const message=form.locator('.gitQuickCommit textarea')
    const include=form.getByLabel('包含未暂存的更改')
    const publish=form.getByRole('button',{name:/提交并推送/})
    await form.locator('.publishAdd').waitFor()
    assert(await include.isChecked())
    assert.equal(await form.locator('.gitCheckLine:visible').count(),0)
    assert(await publish.isEnabled())
    await publish.hover()
    await shot('commit',form)
    await include.uncheck()
    assert(await publish.isDisabled())
    await include.check()
    await form.locator('.publishTools button').first().click()
    await form.locator('.gitCheckLine input').first().uncheck()
    await message.fill('补充项目说明')
    await form.locator('.gitChangedRow').first().click()
    await pane.locator('.gitBackBtn').click()
    assert.equal(await message.inputValue(),'补充项目说明')
    assert.equal(await form.locator('.gitCheckLine input:checked').count(),7)
    await form.getByText('恢复全选').click()
    await message.fill('')
    await page.keyboard.press('Escape')
    await pane.locator('.gitHistoryToggle').click()
    await pane.locator('.gitCommitRow').first().click()
    await pane.locator('.gitBackBtn').click()
    await pane.locator('.gitHistoryToggle').click()
    await page.click('#summaryToggle')
    await summary.getByRole('button',{name:'添加来源'}).click()
    await summary.getByText('选择项目文件',{exact:true}).click()
    await form.locator('.summaryOptions button').filter({hasText:'README.md'}).first().click()
    await page.locator('#inbox .fileStrip button').filter({hasText:'README.md'}).waitFor()
    fs.writeFileSync(path.join(root,'README.md'),'later-file-version')
    await summary.locator('.summarySource .summaryOption').click()
    await form.getByText('# summary-source-fixture').waitFor()
    await page.keyboard.press('Escape')
    await summary.getByRole('button',{name:'添加来源'}).click()
    await summary.getByText('选择项目文件',{exact:true}).click()
    await form.locator('input').fill('usage.md')
    await form.locator('.summaryOptions button.summaryOption').click()
    await form.getByText('仅引用路径').click()
    await summary.getByText('路径引用').waitFor()
    await page.locator('#inbox .fileRefChip').click()
    await page.click('#summaryToggle')
    assert.equal(await summary.getByText('路径引用').count(),0)
    await summary.getByRole('button',{name:'添加来源'}).click()
    await summary.getByText('选择项目文件',{exact:true}).click()
    assert.equal(await form.locator('button').filter({hasText:'.env.local'}).count(),0)
    await form.locator('input').fill('summary.js')
    await shot('add-source',form)
    await form.locator('.summaryOptions button.summaryOption').click()
    await summary.getByLabel('移除来源 src/summary.js').waitFor()
    await shot('with-sources')
    await summary.getByLabel('移除来源 src/summary.js').click()
    assert.equal(await page.locator('#inbox .fileStrip button').count(),1)
    await page.click('#summaryToggle')
    await page.locator('#quick').fill('直接运行：只分析项目来源')
    await page.locator('.send').click()
    await page.getByRole('button',{name:'仅已提交版本'}).click()
    await page.locator('#taskStage .runState.completed').waitFor()
    const input=fs.readFileSync(script+'.sources','utf8')
    assert.match(input,/summary-source-fixture/)
    assert.doesNotMatch(input,/removed-source-fixture|later-file-version/)
    if(!await page.locator('aside').isVisible())await page.locator('#toolsToggle').click()
    await page.click('#summaryToggle')
    await summary.locator('.summarySource').filter({hasText:'已使用'}).filter({hasText:'README.md'}).waitFor()
    await page.getByRole('tab',{name:'Git'}).click()
    await pane.locator('.summaryCommit:enabled').click()
    await form.locator('.publishAdd').waitFor()
    const committed=page.waitForResponse('**/git-quick-commit')
    await publish.click()
    const result=await committed
    assert(result.ok(),await result.text())
    assert.equal((await result.json()).pushed,true)
    assert.equal(git('rev-parse','HEAD').toString(),git('--git-dir='+remote,'rev-parse','main').toString())
    await pane.locator('.uiMenu .uiIconButton:enabled').click()
    await pane.getByRole('button',{name:'拉取'}).waitFor()
    assert.equal(await pane.getByRole('button',{name:'环境'}).count(),0)
    await page.keyboard.press('Escape')
    fs.writeFileSync(path.join(root,'guide.md'),'# 说明\n\n本地操作示例\n')
    git('branch','feature/long-name-for-branch-alignment')
    git('remote','set-url','origin','https://github.com/example/fixture.git')
    await pane.locator('.refreshControl:enabled').click()
    await pane.locator('[aria-label="Git 操作"]:enabled').click()
    await pane.getByRole('button',{name:'创建 Pull Request'}).click()
    const basePicker=form.getByRole('combobox',{name:'目标分支'})
    for(const branch of ['feature/long-name-for-branch-alignment','main']){
      await basePicker.selectOption(branch)
      const offset=await form.locator('.prBase').evaluate(el=>{
        const frame=el.getBoundingClientRect(),icon=el.querySelector('svg').getBoundingClientRect()
        return [icon.y+icon.height/2-frame.y-frame.height/2,frame.right-icon.x-icon.width/2-frame.height/2]
      })
      assert(offset.every(x=>Math.abs(x)<0.5),JSON.stringify(offset))
      assert.equal(await form.locator('.prBase>span').textContent(),branch)
    }
    await form.getByLabel('标题').fill('补充项目说明')
    await form.locator('.publishAdd').waitFor()
    await form.getByText('在浏览器中打开 PR').hover()
    await shot('pr',form)
    await page.keyboard.press('Escape')
    git('remote','set-url','origin',remote)
    await pane.locator('.refreshControl:enabled').click()
    await pane.getByRole('button',{name:'Git 操作'}).click()
    await pane.getByRole('button',{name:/选择工作树/}).click()
    await form.getByText('将对话移交至工作树',{exact:true}).click()
    await form.locator('input.gitCommitInput').fill('codex/md')
    await shot('worktree',form)
    const moved=page.waitForResponse('**/git-worktree')
    const holdMove=Promise.withResolvers()
    await page.route('**/git-worktree',async route=>{await holdMove.promise;await route.continue()},{times:1})
    const transferButton=form.getByRole('button',{name:'移交',exact:true})
    try{
      await transferButton.click()
      await form.locator('button[aria-busy=true]').waitFor({timeout:3000})
      assert.equal(await form.evaluate(n=>getComputedStyle(n,'::after').content),'none')
      assert.equal(await transferButton.getAttribute('aria-busy'),'true')
      assert.equal(await transferButton.evaluate(n=>getComputedStyle(n,'::after').width),'14px')
      await page.waitForTimeout(200)
      assert(await transferButton.evaluate(n=>{
        const background=getComputedStyle(n).backgroundColor.match(/\d+/g).map(Number)
        const text=getComputedStyle(n).color.match(/\d+/g).map(Number)
        return Math.abs(background[0]-text[0])>140
      }))
      await shot('worktree-busy',form)
    }finally{holdMove.resolve()}
    const transfer=await moved
    assert(transfer.ok(),await transfer.text())
    const target=await transfer.json()
    assert.match(target.context,/项目来源/)
    assert.equal(git('-C',target.dir,'branch','--show-current').toString().trim(),'codex/md')
    await page.locator('#inbox .fileStrip button').filter({hasText:'移交对话.md'}).waitFor()
    assert.ok(fs.existsSync(path.join(target.dir,'guide.md')))
    if(!await pane.isVisible()){
      if(!await page.locator('#auxAside').isVisible())await page.click('#toolsToggle')
      await page.click('#newSideTab')
      await page.click('[data-open-tab="git"]')
    }
    await pane.locator('.summaryCommit:enabled').click()
    await form.locator('.gitBranchToggle').click()
    await form.locator('.gitBranchBox input').fill('codex/second')
    page.once('dialog',d=>d.accept())
    await form.getByText('创建并切换').click()
    await form.locator('.gitBranchToggle').filter({hasText:'codex/second'}).waitFor()
    assert.equal(git('-C',target.dir,'branch','--show-current').toString().trim(),'codex/second')
    assert.ok(fs.existsSync(path.join(target.dir,'guide.md')))
    assert.deepEqual(errors,[])
    console.log('Summary sources, Git actions, draft and CLI delivery passed')
  }else if(process.argv.includes('--global-relay')){
    await page.click('#usageEntry')
    const box=page.locator('.relayReview')
    await box.waitFor()
    assert.equal(await box.locator('input:checked').count(),0)
    await box.getByText('Claude Code',{exact:true}).click()
    await page.waitForTimeout(250)
    if(process.env.FUGUE_JOURNEY_DIR)await box.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'relay-review.png')})
    await box.getByText('启用所选').click()
    await box.waitFor({state:'detached'})
    assert.deepEqual(globalSettings().relay,{claude:true})
    await page.click('.usageBack')
    await page.click('#settingsToggle')
    await page.click('#preferences [data-tab=routing]')
    await page.click('#settingsFailover')
    await page.locator('#settingsFailover[aria-checked=false]:enabled').waitFor()
    await page.click('.quotaAdvanced summary')
    await page.locator('#resumeHours input').first().fill('09:30')
    await page.locator('#resumeHours input').first().press('Tab')
    await page.waitForTimeout(500)
    assert.equal(globalSettings().resumeHours,'09:30-00:00')
    await page.click('#settingsBack')
    await page.locator('#projectList button[title*="global-other"]').first().click()
    await page.locator('#projectList button[aria-current=true][title*="global-other"]').waitFor()
    await page.click('#settingsToggle')
    await page.click('#preferences [data-tab=routing]')
    await page.locator('#settingsFailover[aria-checked=false]').waitFor()
    assert.equal(await page.locator('#resumeHours input').first().inputValue(),'09:30')
    assert.equal(await page.locator('#settingsReserve').inputValue(),'10')
    await page.click('#settingsBack')
    await page.click('#usageEntry')
    const row=page.locator('.accountGroup[data-agent=claude]')
    await row.locator('.uiMenu .uiIconButton').click()
    await row.getByText('关闭自动接力',{exact:true}).click()
    await page.waitForTimeout(500)
    await page.reload()
    await page.click('#usageEntry')
    await row.waitFor()
    assert.equal(await box.count(),0)
    assert.equal(globalSettings().relay.claude,false)
    assert.deepEqual(projectPrefs(),{pool:[],reserve:5})
    assert.deepEqual(errors,[])
    console.log('Global relay passed')
  }else if(process.argv.includes('--relay')){
    try{
      // Simulate a locally discovered CLI. Mere discovery must not opt it in.
      await page.route('**/usage',async route=>{
        const response=await route.fetch(),json=await response.json()
        const claude=json.resources?.find(r=>r.agent==='claude')
        if(claude)Object.assign(claude,{login:'ready',autoRefresh:false})
        await route.fulfill({response,json})
      })
      await page.click('#usageEntry')
      const row=page.locator('.accountGroup').filter({hasText:'Claude Code'})
      await row.locator('.uiMenu .uiIconButton').click()
      const settings=()=>({...projectPrefs(),...globalSettings()})
      await row.getByText('开启自动接力',{exact:true}).waitFor()
      const login=async()=>{
        await row.getByText('重新登录',{exact:true}).click()
        await page.waitForResponse(r=>r.url().endsWith('/login-status')&&r.request().postDataJSON()?.afterLogin)
        await page.waitForTimeout(700)
      }
      await login()
      assert.equal(settings().relay.claude,true)
      assert(!settings().pool?.includes('claude'))
      await page.locator('#toast .undo').click()
      await page.getByText('已撤销',{exact:true}).waitFor()
      assert.equal(settings().relay.claude,false)
      await row.locator('.uiMenu .uiIconButton').click()
      await row.getByText('开启自动接力',{exact:true}).click()
      await page.waitForTimeout(500)
      await row.locator('.uiMenu .uiIconButton').click()
      await row.getByText('关闭自动接力',{exact:true}).click()
      await page.waitForTimeout(500)
      await row.locator('.uiMenu .uiIconButton').click()
      await login()
      assert.equal(settings().relay.claude,false)
      await row.locator('.uiMenu .uiIconButton').click()
      await row.getByText('开启自动接力',{exact:true}).click()
      await page.waitForTimeout(500)
      assert(!settings().pool?.includes('claude'))
      await page.click('.usageBack')
      fs.writeFileSync(script+'.wait','1')
      fs.writeFileSync(script+'.relay','1')
      await page.fill('#quick','直接运行：修改首页样式')
      await page.click('#inbox .send')
      await page.locator('#taskStage .runState').filter({hasText:'待合并'}).waitFor({timeout:30000})
      await page.locator('.modelSwitch summary').filter({hasText:'自动接力'}).click()
      await page.locator('.switchProgress').filter({hasText:'paused.txt'}).waitFor()
      await page.getByText('已保留接力前的文件',{exact:true}).first().waitFor()
      assert.deepEqual(errors,[])
      console.log('Automatic relay passed')
    }finally{
      if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'relay.png')})
    }
  }else if(process.argv.includes('--quota-wait')||process.argv.includes('--quota-auto')){
    const shot=async name=>{if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,name+'.png')})}
    try{
      await page.click('#settingsToggle')
      await page.click('#preferences [data-tab=routing]')
      const relay=page.locator('#settingsFailover')
      const resume=page.locator('#settingsAutoResume')
      const checkSwitches=async(a,b)=>{
        assert.equal(await relay.getAttribute('aria-checked'),String(a))
        assert.equal(await resume.getAttribute('aria-checked'),String(b))
      }
      await checkSwitches(true,true)
      assert(await page.locator('#resumeHours').isHidden())
      await resume.scrollIntoViewIfNeeded()
      await shot('resume-settings')
      await page.click('.quotaAdvanced summary')
      await page.locator('#resumeHours').waitFor()
      assert.equal(await page.locator('#resumeHours input').first().inputValue(),'00:00')
      await page.click('.quotaAdvanced summary')
      if(!process.argv.includes('--quota-auto')){
        for(const [button,mode,a,b] of [[relay,'wait',false,true],[resume,'pause',false,false],[relay,'auto',true,false],[resume,'pool-wait',true,true]]){
          const saved=page.waitForResponse(r=>r.url().endsWith('/planning-policy'))
          await button.click()
          assert((await saved).ok())
          await page.locator('#settingsAutoResume:enabled').waitFor()
          await checkSwitches(a,b)
          assert.equal(globalSettings().failover,mode)
          assert.equal(await page.locator('.quotaAdvanced').isVisible(),b)
          if(mode==='pause'){
            await page.reload()
            await page.click('#settingsToggle')
            await page.click('#preferences [data-tab=routing]')
            await checkSwitches(false,false)
          }
        }
      }
      await page.click('#settingsBack')
      fs.writeFileSync(script+'.wait','1')
      await page.click('#runPlan')
      const row=page.locator('.sideRecents .recentTask[data-status=waiting]').first()
      await row.waitFor()
      await row.click()
      const card=page.locator('.controls.quotaWaiting')
      await card.getByText('额度恢复后自动继续').waitFor()
      assert.equal(await card.locator('button').count(),1)
      assert.equal(await card.locator('button').innerText(),'取消')
      await shot('resume-detail')
      if(process.env.FUGUE_JOURNEY_DIR)await card.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'resume-card.png')})
      await page.click('#usageEntry')
      await page.locator('.quotaWaitList summary').first().click()
      await shot('resume-account')
      await page.locator('.quotaWaitList button').first().click()
      if(process.argv.includes('--quota-auto')){
        await page.reload()
        await row.waitFor()
        await row.waitFor({state:'hidden',timeout:120000})
        await page.waitForFunction(()=>[...document.querySelectorAll('.recentTask')].some(b=>b.dataset.status==='review_ready'),null,{timeout:30000})
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home,'resume-grants.json'),'utf8')),{})
      }else{
        await page.getByRole('button',{name:'取消自动继续',exact:true}).click()
        await row.waitFor({state:'hidden'})
        assert.equal(globalSettings().failover,'pool-wait')
      }
      assert.deepEqual(errors,[])
      console.log('Quota wait passed')
    }catch(e){
      await shot('resume-error')
      console.log(errors,await page.locator('#toast').textContent())
      throw e
    }
  }else if(process.argv.includes('--auto-launch')||process.argv.includes('--auto-background')){
    const background=process.argv.includes('--auto-background')
    assert.equal(await page.locator('#runPlan:visible,#planDocument,.nodeField').count(),0)
    page.on('dialog',d=>d.accept())
    await page.fill('#quick','全面优化首页体验，先检查布局，然后优化组件样式')
    await page.click('#inbox .send')
    assert.equal(await page.locator('#dispatchOptions .plannerAuto').count(),0)
    await page.locator('#dispatchOptions .modelPickBtn').first().click()
    await page.locator('#chooseModel[title*="选择项目主 Agent"] .agentMark').waitFor()
    await page.click('.launchAuto')
    await page.locator('.launchAuto[aria-checked=true]').waitFor()
    await page.keyboard.press('Escape')
    await page.fill('#quick','全面优化首页体验，先检查布局，然后优化组件样式')
    await page.click('#inbox .send')
    if(background){
      await page.locator('.taskTab.active[data-run-id^="planning-"]').waitFor()
      await page.click('#consoleTab')
      await page.locator('.taskTab:not([data-run-id^="planning-"])').waitFor({timeout:20000})
      assert.equal(await page.locator('#consoleTab').getAttribute('aria-selected'),'true')
      await page.locator('.taskTab .workTabBtn').first().click()
    }
    await page.locator('.taskTab.active:not([data-run-id^="planning-"])').waitFor({timeout:20000}).catch(async e=>{
      console.error(await page.locator('#toast').textContent(),await page.locator('#panel').innerText())
      throw e
    })
    assert.equal(await page.locator('.goalDraft:visible').count(),0)
    assert.deepEqual(errors,[])
    const log=fs.readFileSync(path.join(root,'.agent-runs','auto-plan.jsonl'),'utf8')
    const trace=JSON.parse(log.trim().split('\n').at(-1))
    assert.ok(trace.run)
    assert.equal(trace.phases.at(-1).name,'启动任务')
    assert.ok(!fs.existsSync(path.join(root,'.agent-runs','goal-draft.json')))
    const tools=page.locator('.flowTools:visible').first()
    await tools.waitFor()
    const gap=await tools.evaluate(row=>{
      const clone=row.cloneNode(true)
      row.after(clone)
      for(const el of clone.querySelectorAll('.ctxMeterBtn,.flowUndo,.flowSteer,.flowSend'))el.hidden=true
      const stop=clone.querySelector('.flowStop')
      stop.hidden=false
      const result=clone.getBoundingClientRect().right-stop.getBoundingClientRect().right
      clone.remove()
      return result
    })
    assert.ok(Math.abs(gap)<3,'停止按钮右侧空隙 '+gap)
    console.log('Planner auto launch passed',trace.elapsed)
  } else if(process.argv.includes('--launch') || process.argv.includes('--failed-inbox')){
    const shoot=async(name)=>{if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,name+'.png')})}
    await page.click('#chooseModel')
    await page.click('[data-strategy=quality]')
    await page.locator('[data-strategy=quality][aria-pressed=true]').waitFor()
    page.on('dialog',d=>d.accept())
    await page.click('.launchAuto')
    await page.locator('.launchAuto[aria-checked=true]').waitFor()
    await shoot('launch-plan')
    await page.click('#dispatchOptions [data-launch=direct]')
    const pop=page.locator('#followupModelMenu:popover-open')
    await pop.waitFor()
    assert.equal(await pop.locator('.planStrategies,.launchAuto').count(),0)
    await pop.locator('[data-agent=codex]').click()
    const opt=pop.locator('.modelPickBtn').filter({hasText:/test.model|测试模型/i}).first()
    await pop.locator('.modelPickBtn').first().waitFor()
    await shoot('launch-direct')
    await opt.waitFor()
    await shoot('launch-direct')
    await opt.click()
    await page.locator('#chooseModel').filter({hasText:/test.model|测试模型/i}).waitFor()
    const checkModel = async mode=>{
      const control = page.locator('#chooseModel')
      const label = control.locator('.composerModelLabel')
      assert.doesNotMatch(await label.innerText(),/ · /)
      if(mode==='plan')assert.match(await control.getAttribute('title'),/选择项目主 Agent/)
      const [box,arrow]=await control.evaluate(c=>['.composerModelLabel',':scope > .ui-down'].map(s=>c.querySelector(s).getBoundingClientRect().toJSON()))
      assert.ok(Math.abs(box.y+box.height/2-arrow.y-arrow.height/2)<=1)
      if(process.env.FUGUE_JOURNEY_DIR)await control.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'model-'+mode+'.png')})
    }
    await checkModel('direct')
    const slider=pop.locator('.effortTrack')
    await slider.waitFor()
    const box=await slider.boundingBox()
    await page.mouse.move(box.x+8,box.y+12)
    await page.mouse.down()
    await page.mouse.move(box.x+box.width-5,box.y+12,{steps:12})
    assert.equal(await slider.locator('[aria-checked=true]').innerText(),'高')
    await page.mouse.up()
    await page.locator('#chooseModel[title*="思考强度 高"]').waitFor()
    const selectedDot=slider.locator('[aria-checked=true]')
    await selectedDot.press('Home')
    await selectedDot.press('ArrowRight')
    await page.locator('#chooseModel[title*="思考强度 低"]').waitFor()
    await slider.locator('.effortStop').last().click()
    await page.locator('#chooseModel[title*="思考强度 高"]').waitFor()
    if(process.env.FUGUE_JOURNEY_DIR)await pop.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'strength.png')})
    await page.reload()
    await page.locator('#chooseModel[title*="思考强度 高"]').waitFor()
    await page.locator('#chooseModel').filter({hasText:/test.model|测试模型/i}).waitFor()
    await page.click('#chooseModel')
    await page.click('#followupModelMenu [data-launch=plan]')
    await page.locator('#dispatchOptions:popover-open [data-strategy=quality][aria-pressed=true]').waitFor()
    await page.locator('#dispatchOptions .modelPickBtn').first().click()
    const plannerSlider=page.locator('#dispatchOptions .effortDot[aria-checked=true]')
    await plannerSlider.press('End')
    await checkModel('plan')
    await page.locator('#chooseModel[title*="思考强度 高"]').waitFor()
    await page.click('#dispatchOptions [data-launch=direct]')
    await pop.waitFor()
    await pop.locator('[data-agent=codex]').click()
    await opt.click()
    await page.keyboard.press('Escape')
    const plans=[]
    page.on('request',r=>{if(r.url().endsWith('/workflow'))plans.push(r.postDataJSON())})
    const fail = process.argv.includes('--failed-inbox')
    await page.fill('#quick',fail ? '首次运行报错' : '全面优化布局并重构首页，补充回归测试')
    assert.match(await page.locator('#inbox .send').getAttribute('title'),/^手动编排/)
    await page.click('#inbox .send')
    await page.locator('.taskTab.active').waitFor()
    if (fail) {
      await page.locator('#panel .flowAlert').first().waitFor({timeout:10000})
      await page.click('#consoleTab')
      await page.locator('#outline .row[data-status=failed]').first().waitFor({timeout:4000})
      await page.locator('.taskFilterPill').filter({hasText:'已归档'}).first().click({timeout:3000})
      assert.equal(await page.locator('#outline .row[data-status=failed]:visible').count(),0)
      await page.locator('.taskFilterPill.active').filter({hasText:'已归档'}).first().click({timeout:3000})
      await page.locator('#outline .row[data-status=failed]').first().waitFor({timeout:4000})
    }
    if (!fail) {
      await page.locator('.changeReviewBtn').first().waitFor({timeout:12000})
      await page.locator('.changeReviewBtn').first().click()
      await page.locator('#sideReviewPane .reviewDiffFileHead').first().waitFor()
      assert.ok(await page.locator('#sideReviewPane .drawerHistory').isHidden())
      await page.click('#close')
      await page.click('#consoleTab')
      const card=page.locator('.goalCardRow[data-kind=task]').first()
      await card.waitFor({timeout:4000})
      assert.equal(await card.locator('.goalCardMeta').count(),1)
      await card.locator('.goalCaption').click()
      await page.locator('.taskTab.active').waitFor()
      await page.locator('.deliverySlot [aria-label="确认合并"]').first().click({timeout:5000})
      await page.locator('.runState.merged').first().waitFor({timeout:8000})
      await page.click('#consoleTab')
      await card.locator('.goalDelivered').waitFor({timeout:4000})
      assert.equal(await page.locator('#inboxCompleted').count(),0)
      await card.hover()
      if(process.env.FUGUE_JOURNEY_DIR)await card.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'direct-card.png')})
      await card.locator('.goalRefBtn[title^="归档"]').click({timeout:4000})
      await page.locator('.archiveView .taskSelect').click({timeout:4000})
      await card.locator('.archivePick').check()
      await page.locator('.taskControls [aria-label="恢复"]').click()
      await card.locator('.goalRefBtn[title^="归档"]').waitFor({timeout:4000})
    }
    assert.deepEqual(plans,[])
    assert.deepEqual(errors,[])
    console.log('Launch routes passed')
  } else if(process.argv.includes('--assignments')){
    assert.deepEqual(await page.evaluate(async()=>{
      const {explicitPlan}=await import('/goals.js')
      const models=[{id:'gpt-test',efforts:['high']}]
      const parse=(s,agents=['codex'])=>explicitPlan(s,agents,{codex:{models},other:{models}})?.steps[0].assignment || ''
      return [parse('用 gpt-test 高强度负责布局'),parse('Codex gpt-test high 负责布局'),parse('请让 Claude Code 负责检查',['claude']),parse('讨论 gpt-test 的用量'),parse('gpt-test 负责检查',['codex','other']),parse('gpt-test 超高负责测试')]
    }),['@codex:gpt-test~high','@codex:gpt-test~high','@claude','','',''])
    const input=page.locator('#quick')
    await input.fill('@')
    await page.locator('#contextMentionMenu').waitFor()
    assert.equal(await page.locator('#contextMentionMenu .ctxMenuPath').count(),0)
    assert.equal(await page.locator('#contextMentionMenu').getByText('项目文件',{exact:true}).count(),0)
    await page.locator('#contextMentionMenu').getByText('选择模型与思考强度').click({timeout:5000})
    await page.locator('#followupModelMenu:popover-open').waitFor({timeout:4000})
    await page.keyboard.press('Escape')
    await input.fill('@test')
    await page.locator('#contextMentionMenu .ctxMenuOption').filter({hasText:/test-model/i}).first().click({timeout:4500})
    assert.match(await input.inputValue(),/^@codex:test-model /)
    await input.fill('@codex:test-model\n调整首页标题\n保持字号\n\n@codex:second-model\n检查布局')
    const response=page.waitForResponse(r=>r.url().endsWith('/discussion')&&r.request().postDataJSON()?.op==='message')
    await page.click('#inbox .send')
    const {thread}=await (await response).json()
    const steps=thread.plan.steps
    assert.deepEqual(steps[0].hint.workItems,['保持字号'])
    assert.deepEqual(steps[1].hint.needs,[steps[0].hint.taskId])
    assert.deepEqual(steps.map(s=>s.assignment),['@codex:test-model','@codex:second-model'])
    await confirmConversation(page)
    assert.equal(await page.locator('.goalDraft:visible').count(),0)
    assert.deepEqual(errors,[])
    console.log('Explicit assignments passed')
  } else if(process.argv.includes('--project-usage')){
    await page.click('#usageEntry')
    await page.click('[data-tab=stats]')
    await page.locator('.usageDetails .usageChoices button').nth(1).click()
    const projects=page.locator('.projectUsage>details')
    await projects.first().waitFor()
    assert.equal(await projects.count(),2)
    assert.match(await projects.first().innerText(),/45,678/)
    assert.match(await projects.last().innerText(),/12,345/)
    assert.equal(await page.locator('.statCard').first().getAttribute('title'),'58,023')
    const tabs = page.locator('#usagePage .prefsTab')
    assert.deepEqual(await tabs.allTextContents(),['账号管理','使用趋势'])
    assert.notEqual(await tabs.first().locator('path').getAttribute('d'),await tabs.last().locator('path').getAttribute('d'))
    await projects.first().locator('summary').first().click()
    await projects.first().locator('.taskUsage summary').first().click()
    const models=projects.first().locator('.taskModel')
    await models.first().waitFor()
    assert.equal(await models.count(),2)
    assert.match(await models.first().innerText(),/Demo-Model[\s\S]*75.4%[\s\S]*37,678/)
    assert.match(await models.last().innerText(),/Review-Model[\s\S]*24.6%[\s\S]*12,322/)
    assert.match(await projects.first().locator(".taskLifetime").innerText(),/50,000/)
    await tabs.first().click()
    assert.equal(await projects.first().isVisible(),false)
    await tabs.last().click()
    await models.first().scrollIntoViewIfNeeded()
    if(process.env.FUGUE_JOURNEY_DIR)await page.locator('.projectUsage').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'projects-detail.png')})
    assert.deepEqual(errors,[])
    console.log('Two project totals, model total and nested usage passed')
  } else if(process.argv.includes('--quota-cache')){
    const limit=async view=>view.locator('.qrCard').filter({hasText:'Codex'}).first()
    await page.click('#quotaRingBtn')
    await (await limit(page)).getByText('83%').waitFor()
    assert(fs.existsSync(path.join(home,'quota-cache.json')))
    await app.close()
    fs.writeFileSync(script,'process.exitCode=1')
    app=await launchDesktop()
    const next=await app.firstWindow()
    await next.locator('#quick').waitFor()
    await next.click('#quotaRingBtn')
    const restored=await limit(next)
    await restored.getByText('83%').waitFor({timeout:3000})
    await restored.getByText('上次读数').waitFor({timeout:3000})
    await next.locator('.qrIconBtn:enabled').waitFor({timeout:6000})
    assert.ok(await restored.getByText('83%').isVisible())
    console.log('Restored snapshot survived restart and failed CLI refresh')
  } else if (process.argv.includes('--desktop-services')) {
    await page.locator('#quick').fill('未发送')
    assert.ok(await page.evaluate(()=>window.fuguePrepareUpdate().then(()=>false,()=>true)))
    await page.locator('#quick').fill('')
    await page.evaluate(()=>window.fuguePrepareUpdate())
    await page.click('#settingsToggle')
    const version=JSON.parse(fs.readFileSync('package.json','utf8')).version
    await page.locator('#preferences .prefsRow').filter({hasText:version}).waitFor()
    await page.click('#checkUpdates')
    await page.locator('#toast').filter({hasText:'Fugue-Setup.exe'}).waitFor()
    assert.deepEqual(errors,[])
    console.log('Portable update guard and unsent input protection passed')
  } else if (process.argv.includes('--split-draft')) {
    const {thread}=await replyInChat(page,'# 分解任务\n- [ ] @codex:test-model 检查子步骤\n- [ ] @codex:test-model 验证子步骤')
    assert.equal(thread.plan.steps.length,2)
    await replyInChat(page,'保存为待办')
    assert.match(fs.readFileSync(path.join(root,'PLAN.md'),'utf8'),/检查子步骤[\s\S]*验证子步骤/)
    console.log('Split conversation passed')
  } else if (process.argv.includes('--draft')) {
    const compact=page.locator('.goalCardRow').filter({hasText:'修改首页标题'})
    const {thread}=await replyInChat(page,'# 修改首页标题\n- [ ] @codex:test-model 修改首页标题')
    assert.equal(thread.plan.steps.length,1)
    assert.equal(await page.locator('.goalDraft:visible').count(),0)
    await page.reload()
    await page.locator('#discussion .discussionReply').last().and(page.locator('[data-current-plan]')).waitFor()
    await replyInChat(page,'保存为待办')
    await page.click('#taskListToggle')
    await page.getByRole('button',{name:'完整任务管理'}).click()
    await compact.waitFor()
    assert.match(await compact.locator('.goalModelChip').first().innerText(),/Test.Model|测试模型/i)
    await page.route('**/detail',async route=>{
      const {turnLimit}=route.request().postDataJSON()
      if(!turnLimit)return route.continue()
      const response=await route.fetch()
      const data=await response.json()
      if (data.error) return route.fulfill({response})
      const previous=Array.from({length:30},(_,i)=>({agent:'codex',index:0,user:'历史问题-'+i,reply:'测试回答',time:100+i}))
      const all=previous.concat(data.turns)
      await route.fulfill({response,json:{...data,turnCount:all.length,turns:all.slice(-turnLimit)}})
    })
    await compact.locator('.goalCaption').click()
    await confirmConversation(page)
    await page.locator('#taskStage').waitFor({timeout:5000}).catch(async error => {
      console.error(errors, (await page.locator('body').innerText()).slice(-550))
      throw error
    })
    assert.deepEqual(errors,[])
    const older=page.locator('.loadPreviousTurns')
    await older.waitFor()
    const first=page.getByText('历史问题-0',{exact:true})
    assert.equal(await first.count(),0)
    await older.click()
    await first.waitFor()
    await older.waitFor({state:'hidden'})
    assert.deepEqual(errors,[])
    await page.unrouteAll({behavior:'wait'})
    console.log('Draft interactions and history pagination passed')
  } else if (process.argv.includes('--quota')) {
    await page.click('#chooseModel')
    await page.locator('.modelAccount:visible').first().waitFor()
    assert.equal(await page.locator('.providerButton[data-agent^="codex"]:visible').count(),1)
    await page.keyboard.press('Escape')
    const ring = page.locator('#quotaRingBtn')
    const panel = page.locator('#quotaRingPopover')
    const last = panel.locator('.qrCard').filter({hasText:'测试账号4'})
    const manual = new Set()
    const slow = Promise.withResolvers()
    let firstRead = true
    await page.route('**/usage', async route => {
      const {refresh, background} = route.request().postDataJSON()
      if (refresh && !background) manual.add(refresh)
      const response = await route.fetch()
      const data = await response.json()
      if (!refresh && firstRead) {
        for (const r of data.resources.filter(r => ['codex','codex-test-4'].includes(r.agent))) {
          r.autoRefresh = true
          r.windows = []
        }
      }
      if (refresh === 'codex' && background) {
        await slow.promise
      }
      await route.fulfill({response, json:data})
    })
    await ring.click()
    try {
      await last.getByText('83%').waitFor()
      assert.ok(await panel.locator('.qrIconBtn').isDisabled())
    } finally {
      firstRead = false
      slow.resolve()
    }
    await panel.locator('.qrIconBtn:enabled').waitFor()
    if (process.env.FUGUE_JOURNEY_DIR)
      await panel.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'quota-switch.png')})
    await panel.locator('.qrIconBtn').click()
    await panel.locator('.qrIconBtn:enabled').waitFor()
    assert.ok(manual.has('codex-test-4') && manual.size >= 5)
    await last.locator('.qrSwitch').click()
    await panel.waitFor({state:'hidden'})
    await ring.click()
    await last.locator('strong').first().waitFor()
    assert.match(await last.getAttribute('class'), /current/)
    assert.equal(await last.locator('.qrSwitch').count(), 0)
    await ring.click()
    const input = page.locator('#quick')
    await input.fill('@codex:test-model 保留草稿')
    await ring.click()
    await last.locator('.qrSwitch').click()
    await panel.waitFor({state:'hidden'})
    assert.equal(await input.inputValue(), '@codex-test-4:test-model 保留草稿')

    await openProjectPrefs(page)
    const pool = page.locator('.projectPool')
    await pool.locator('summary').click()
    const member = pool.locator('label').filter({hasText:'测试账号2'}).locator('input')
    assert.ok(await member.isChecked())
    for(const expected of [false,true]){
      const changed = page.waitForResponse(r=>r.url().endsWith('/routing-member'))
      await member.click()
      assert((await changed).ok())
      await page.waitForFunction(expected=>[...document.querySelectorAll('.projectPool label')].find(n=>n.textContent.includes('测试账号2')).querySelector('input').checked===expected && !document.querySelector('.projectPool>div').inert,expected)
      assert.equal(JSON.parse(fs.readFileSync(path.join(home,'scheduling.json')))[root].pool.includes('codex-test-2'),expected)
    }
    await page.click('#consoleTab')
    await page.click('#usageEntry')
    await page.locator('#usagePage .addAccount').waitFor()
    await page.locator('#usagePage').getByText('Claude Code',{exact:true}).first().waitFor()
    if(process.env.FUGUE_JOURNEY_DIR) await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'accounts-many.png')})
    await page.keyboard.press('Escape')
    await ring.click()
    assert(await panel.locator('.qrSwitch').count()>0)
    await panel.locator('.qrCliTab').filter({hasText:'Antigravity'}).click()
    const agy = panel.locator('.qrCard').filter({hasText:'Antigravity'})
    await agy.getByText('Pro',{exact:true}).waitFor()
    assert.equal(await agy.locator('.qrSwitch').getAttribute('data-account'),'antigravity')
    assert.equal(await input.inputValue(),'@codex-test-4:test-model 保留草稿')
    assert(await panel.locator('.qrCliTab.active').filter({hasText:'Antigravity'}).isVisible())
    if (process.env.FUGUE_JOURNEY_DIR) {
      await agy.scrollIntoViewIfNeeded()
      await panel.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'quota-plans.png')})
    }
    assert.deepEqual(errors, [])
    const disk=JSON.parse(fs.readFileSync(path.join(home,'quota-cache.json')))
    assert(Object.values(disk).some(v=>v.windows.some(w=>w.remaining===83)))
    assert(!JSON.stringify(disk).includes('codex-test'))
    await page.unrouteAll({behavior:'wait'})
    console.log('Quota switching, project membership and snapshot cache passed')
  } else if (process.argv.includes('--tree')) {
    assert.equal(await page.locator('.workHeader .folderIcon').count(),0)
    fs.mkdirSync(path.join(root,'src','views'),{recursive:true})
    fs.writeFileSync(path.join(root,'src','views','Home.tsx'),'export default 1')
    const taskWidths=await page.locator('.workArea main, #inbox, #outline, .goalCardRow').evaluateAll(nodes=>
      nodes.filter(el=>el.offsetWidth).map(el=>el.offsetWidth))
    assert.ok(taskWidths.length>0&&taskWidths.every(w=>w<=760))
    const sideMetrics=selector=>page.locator(selector+' .prefsSide').evaluate(nav=>
      ['.prefsBack','h1','.prefsTab'].map(selector=>{
        const el=nav.querySelector(selector)
        const {left,top,height}=el.getBoundingClientRect()
        const {fontSize,fontWeight,color,backgroundColor,boxShadow,borderRadius}=getComputedStyle(el)
        return {left,top,height,fontSize,fontWeight,color,backgroundColor,boxShadow,borderRadius}
      }))
    await page.click('#settingsToggle')
    await page.locator('#preferences .prefsTab[aria-current=page]').first().waitFor()
    const settingsSide=await sideMetrics('#preferences')
    await page.click('#settingsBack')
    await page.locator('#usageEntry').click()
    await page.locator('#usagePage .prefsTab[aria-current=page]').waitFor()
    assert.deepEqual(await sideMetrics('#usagePage'),settingsSide)
    await page.click('[data-tab=stats]')
    await page.locator('.statNoUsage').waitFor()
    if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'empty-usage.png')})
    await page.locator('.usageBack').click()
    assert.equal(await page.locator('#sidebar :is(#import,#filesToggle)').count(),0)
    assert.equal(await page.locator('.sidebarFoot :is(#usageEntry,#settingsToggle)').count(),2)
    await page.locator('#toolsToggle').click()
    await page.locator('#sideNewPane').waitFor()
    const aside=page.locator('#auxAside')
    const splitSize=await aside.boundingBox()
    await page.click('#expandReview')
    await page.locator('#dockOrigin:visible').waitFor()
    const fullView=async()=>{
      const view=await aside.evaluate(el=>{
        const r=el.getBoundingClientRect()
        return {x:r.left,y:r.top,w:r.width,h:r.height,width:innerWidth,height:innerHeight,inert:document.querySelector('.workArea').inert}
      })
      assert(view.x===0&&view.y===0&&Math.abs(view.w-view.width)<1&&Math.abs(view.h-view.height)<1&&view.inert,JSON.stringify(view))
    }
    await fullView()
    assert.equal(await aside.locator('#close:visible,.flowHandle:visible').count(),0)
    await page.click('#newSideTab')
    await page.click('[data-open-tab=files]')
    await page.locator('#fileTree').waitFor()
    await fullView()
    await page.keyboard.press('Escape')
    assert.deepEqual(await aside.boundingBox(),splitSize)
    assert.equal(await page.locator('.workArea').evaluate(el=>el.inert),false)
    await page.click('#expandReview')
    const shellPane=page.locator('#sideTerminalPane')
    const probeTask='00000000-0000-0000-0000-000000000000'
    const canOpen=()=>page.evaluate(data=>window.fugueDesktop.projectShell('available',null,data),{root,task:probeTask})
    assert.equal(await canOpen(),false)
    const workspaceDir=path.join(root,'.agent-runs','worktrees',probeTask)
    fs.mkdirSync(workspaceDir,{recursive:true})
    assert.equal(await canOpen(),true)
    fs.rmdirSync(workspaceDir)
    assert.equal(await canOpen(),false)
    await page.click('#newSideTab')
    await page.click('[data-open-tab=terminal]')
    await shellPane.locator('.shellList .chosen').waitFor({timeout:6000})
    await fullView()
    await page.click('#dockOrigin')
    assert.deepEqual(await aside.boundingBox(),splitSize)
    await shellPane.locator('.shellList .chosen').waitFor()
    assert.equal(await shellPane.getByText('任务目录').isVisible(),false)
    await shellPane.locator('.xterm-helper-textarea').focus()
    await page.keyboard.type('echo (11+31)')
    await page.keyboard.press('Enter')
    await shellPane.locator('.xterm-rows').filter({hasText:'42'}).waitFor({timeout:8000})
    await shellPane.locator('[aria-label=新建项目终端]').click()
    await shellPane.locator('.shellList>div').nth(1).waitFor()
    await shellPane.locator('.chosen [aria-label=关闭终端]').click()
    await page.locator('#sideTabBar [data-side-tab=files]').click()
    await page.locator('#sideTabBar [data-side-tab=terminal]').click()
    await shellPane.locator('.xterm-rows').filter({hasText:'42'}).waitFor()
    await shellPane.locator('.chosen [aria-label=关闭终端]').click()
    await page.locator('#sideTabBar [data-side-tab=files]').click()
    const changes = page.locator('#fileTree .fileScope').first()
    await changes.locator('summary').first().click()
    assert.match(await changes.innerText(),/Home.tsx.*新增/s)
    await changes.locator('summary').first().click()
    await page.locator('#fileTree summary').filter({hasText:'src'}).click()
    await page.locator('#fileTree summary').filter({hasText:'views'}).click()
    await page.locator('.treeFile:visible').filter({hasText:'Home.tsx'}).waitFor()
    const search = page.getByLabel('查找项目文件')
    await search.fill('review-fixture')
    assert((await search.boundingBox()).width>85)
    const file = page.locator('.treeFile:visible button').filter({hasText:'review-fixture.js'}).first()
    await file.waitFor()
    await page.waitForFunction(()=>[...document.querySelectorAll('.treeFile button')].some(b=>b.textContent.includes('review-fixture.js')&&b.getBoundingClientRect().width>85))
    await file.click()
    await page.locator('.docView .docCode .cm-content').waitFor()
    assert.equal(await page.locator('.docBar button').count(),0)
    const cm=page.locator('.docCode .cm-content')
    assert.equal(await cm.getAttribute('contenteditable'),'false')
    assert.equal(await page.locator('.readerTools').count(),0)
    await cm.focus()
    await page.keyboard.press('Control+f')
    await page.locator('.cm-search input').first().waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('.docTabList:visible').count(),0)
    await page.evaluate(()=>document.querySelector('#shell').style.setProperty('--flow-width','790px'))
    await page.locator('.readerSplit.rail:not(.overlay) .treeFile.current').first().waitFor({timeout:3000})
    if(process.env.FUGUE_JOURNEY_DIR)await page.locator('aside').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'split52.png')})
    await page.evaluate(()=>document.querySelector('#shell').style.removeProperty('--flow-width'))
    assert.equal(await page.locator('.docPin').count(),0)
    const split=page.locator('.readerSplit')
    const grip=split.locator('.readerDivider')
    await page.waitForFunction(()=>document.querySelector('.readerSplit').clientWidth<720)
    const width=()=>page.locator('#sideFilesPane').evaluate(e=>e.offsetWidth)
    const startWidth=await width()
    const rect=await grip.boundingBox()
    await page.mouse.move(rect.x+5,rect.y+30)
    await page.mouse.down()
    await page.mouse.move(rect.x+45,rect.y+30,{steps:5})
    await page.mouse.up()
    assert.equal(await width(),startWidth-40)
    assert(await split.evaluate(e=>e.querySelector('.docPage').getBoundingClientRect().right<=e.querySelector('#sideFilesPane').getBoundingClientRect().left))
    if(process.env.FUGUE_JOURNEY_DIR)await page.locator('aside').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'split53.png')})
    await page.locator('.docTreeToggle').click()
    assert.equal(await search.isVisible(),false)
    if(!await search.isVisible())await page.locator('.docTreeToggle').click()
    await file.hover()
    await page.locator('.treeFile:visible').filter({hasText:'review-fixture.js'}).locator('.treeAdd').first().click()
    await page.locator('#inbox .fileRefChip').filter({hasText:'review-fixture.js'}).waitFor()
    if(!await search.isVisible())await page.locator('#toolsToggle').click()
    fs.writeFileSync(path.join(root,'.gitignore'),'local-cache/')
    fs.writeFileSync(path.join(root,'diagram.md'),'# 架构图\n\n[文件](review-fixture.js)\n\n~~~mermaid\nflowchart LR\n A[输入] --> B[输出]\n~~~')
    await search.fill('notes52.txt')
    fs.writeFileSync(path.join(root,'notes52.txt'),'中文段落 '.repeat(50))
    fs.writeFileSync(path.join(root,'requirements52.txt'),'requests>=2.1')
    fs.writeFileSync(path.join(root,'artifact52.exe'),Buffer.from([0,1]))
    await page.getByLabel('刷新项目文件').click()
    await page.locator('.treeFile[data-path="notes52.txt"]').first().waitFor({state:'attached'})
    const readFixture=async name=>{
      await search.fill(name)
      await page.locator('.treeFile button').filter({hasText:name}).first().click()
    }
    const revealTree=async()=>{if(!await search.isVisible())await page.locator('.docTreeToggle').click()}
    await readFixture('notes52.txt')
    await page.locator('.plainDoc').waitFor()
    fs.writeFileSync(path.join(root,'notes52.txt'),'外部更新')
    await page.locator('.plainDoc').filter({hasText:'外部更新'}).waitFor({timeout:8500})
    await revealTree()
    await readFixture('requirements52.txt')
    await page.locator('.cm-content .cm-line span').first().waitFor()
    await revealTree()
    await readFixture('artifact52.exe')
    await page.locator('.binaryInfo').filter({hasText:'2 字节'}).waitFor()
    await revealTree()
    await search.fill('diagram.md')
    await page.locator('.treeFile button').filter({hasText:'diagram.md'}).first().click()
    await page.locator('.docView .diagram img').waitFor({timeout:12000})
    const diagramBar=page.locator('.docView .diagram .codeBar')
    assert.equal(await diagramBar.locator('button:visible').count(),4)
    assert(await diagramBar.evaluate(bar=>{
      const label=bar.firstElementChild
      const lineHeight=parseFloat(getComputedStyle(label).lineHeight)
      return label.textContent.toLowerCase()==='mermaid' && label.clientHeight<=Math.ceil(lineHeight) &&
        label.scrollWidth<=label.clientWidth+1 && bar.scrollWidth<=bar.clientWidth+1 &&
        [...bar.children].every(item=>item.getBoundingClientRect().right<=bar.getBoundingClientRect().right+1)
    }),'Mermaid 标签须保持完整单行，四个工具按钮不能被裁切')
    assert.equal(await page.locator('.docView .docBar').count(),0)
    assert(await page.locator('.docView .fileLink').evaluate(b=>getComputedStyle(b).fontSize===getComputedStyle(b.closest('.prose')).fontSize))
    await page.locator('.diagram [aria-label="显示源码"]').click()
    await page.locator('.diagram code').waitFor()
    await page.locator('.diagram [aria-label="显示图表"]').click()
    assert(await page.locator('.docView .diagram img').evaluate(img=>{
      const c=document.createElement("canvas")
      c.getContext("2d").drawImage(img,0,0,300,150)
      return c.toDataURL().length>1800
    }))
    if(process.env.FUGUE_JOURNEY_DIR)await page.locator('aside').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'reader51.png')})
    await page.locator('.docView .diagram img').click()
    await page.locator('.mediaZoom').waitFor()
    await page.keyboard.press('Escape')
    if(!await search.isVisible())await page.locator('.docTreeToggle').click()
    const pdfBytes=await app.evaluate(async({BrowserWindow})=>Array.from(await BrowserWindow.getAllWindows()[0].webContents.printToPDF({})))
    fs.writeFileSync(path.join(root,'sample.pdf'),Buffer.from(pdfBytes))
    await page.getByLabel('刷新项目文件').click()
    await search.fill('sample.pdf')
    await page.locator('.treeFile button').filter({hasText:'sample.pdf'}).first().click()
    await page.locator('.pdfView span').filter({hasText:'1 /'}).waitFor()
    if(!await search.isVisible())await page.locator('.docTreeToggle').click()
    await search.fill('')
    await page.locator('.treeFile:visible button').filter({hasText:'.gitignore'}).first().waitFor()
    await search.fill('.gitignore')
    await page.locator('.treeFile button').filter({hasText:'.gitignore'}).first().waitFor()
    await search.fill('example.html')
    await page.locator('.treeFile button').filter({hasText:'example.html'}).first().click()
    const activeFile=page.locator('#sideTabBar .current')
    await activeFile.filter({hasText:'example.html'}).waitFor()
    const firstTab=page.locator('#sideTabBar .sideTab').filter({hasText:'review-fixture.js'})
    await firstTab.click()
    await activeFile.filter({hasText:'review-fixture.js'}).waitFor()
    await page.locator('#sideTabBar .sideTab').filter({hasText:'example.html'}).click()
    await activeFile.filter({hasText:'example.html'}).waitFor()
    if(process.env.FUGUE_JOURNEY_DIR)await page.locator('aside').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'file-tabs54.png')})
    await page.locator('.docSource[aria-label="源码"]').click()
    await page.locator('.docView .docCode .cm-content').waitFor()
    if(!await search.isVisible())await page.locator('.docTreeToggle').click()
    await page.locator('.treeFile button[draggable=true]').filter({hasText:'example.html'}).first().dragTo(page.locator('#quick'),{steps:12})
    await page.locator('#inbox .fileRefChip').filter({hasText:'example.html'}).waitFor()
    if(!await search.isVisible())await page.locator('#toolsToggle').click()
    await search.fill('')
    await page.click('#newSideTab')
    await page.click('[data-open-tab=git]')
    const gitPane=page.locator('#sideGitPane')
    await page.route('**/git-overview',async route=>{
      const response=await route.fetch()
      await route.fulfill({response,json:{...await response.json(),upstream:'origin/main',ahead:1,behind:2}})
    },{times:1})
    await gitPane.locator('.refreshControl:enabled').click()
    await gitPane.locator('.uiMenu .uiIconButton').click()
    assert.deepEqual(await gitPane.locator('.uiPopup:popover-open button').allTextContents(),['连接远端…','新建 GitHub 仓库…','打开仓库目录','复制仓库路径'])
    await page.keyboard.press('Escape')
    await gitPane.locator('.refreshControl:enabled').click()
    await gitPane.locator('.refreshControl:enabled').waitFor()
    await gitPane.locator('.gitBranchToggle').click()
    const gitDialog=page.locator('.summaryDialog[open]')
    await gitDialog.locator('.gitBranchBox input').waitFor()
    await page.keyboard.press('Escape')
    await gitPane.locator('.gitCommitRow').first().waitFor({state:'hidden'})
    await gitPane.locator('.gitHistory .uiIconButton').click()
    await gitPane.locator('input[type=search]').waitFor()
    await gitPane.locator('.gitHistory .uiIconButton').click()
    await gitPane.locator('.summaryCommit').click()
    await gitDialog.locator('.publishTools button').first().click()
    const selectedCount=await gitDialog.locator('.gitCheckLine input:checked').count()
    assert(selectedCount>0)
    await gitDialog.locator('.gitQuickCommit textarea').fill('临时提交说明')
    const response=page.waitForResponse('**/git-patch')
    await gitDialog.locator('.gitCheckLine .gitChangedRow').first().click()
    const resPatch=await response
    assert(resPatch.ok(),await resPatch.text())
    await gitPane.locator('.gitBackBtn').click()
    assert.equal(await gitDialog.locator('.gitQuickCommit textarea').inputValue(),'临时提交说明')
    assert.equal(await gitDialog.locator('.gitCheckLine input:checked').count(),selectedCount)
    page.once('dialog',d=>d.accept())
    await gitDialog.getByText('AI 生成',{exact:true}).click()
    await page.waitForFunction(()=>document.querySelector('.gitQuickCommit textarea')?.value==='补充本地忽略规则')
    await gitDialog.locator('.gitQuickCommit textarea').fill('手动修改说明')
    await page.route('**/git-quick-commit',route=>route.fulfill({status:400,json:{error:'本地模拟提交失败'}}),{times:1})
    await gitDialog.getByRole('button',{name:'提交',exact:true}).click()
    await gitDialog.getByText('本地模拟提交失败').waitFor()
    assert.equal(await gitDialog.locator('.gitQuickCommit textarea').inputValue(),'手动修改说明')
    assert.equal(await gitDialog.locator('.gitCheckLine input:checked').count(),selectedCount)
    await page.keyboard.press('Escape')
    await gitDialog.waitFor({state:'hidden'})
    assert(await gitPane.isVisible())
    if(process.env.FUGUE_JOURNEY_DIR)await gitPane.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'side-git55.png')})
    await page.route('**/chat-list',route=>route.fulfill({json:{sessions:[]}}))
    await page.locator('#quickMode').click()
    const historyButton = page.locator('#attachMenu button').filter({hasText:'导入 Agent'})
    const glyph = await historyButton.locator('svg').boundingBox()
    // Fractional CSS coordinates can differ slightly after desktop scaling.
    assert.ok(glyph.width>0&&Math.abs(glyph.width-glyph.height)<0.01)
    await historyButton.click()
    await page.locator('dialog[open] .importEmptyCard .importDropZone').waitFor()
    assert.equal(await page.locator('dialog[open] input[type=search]').isVisible(),false)
    if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'empty-history.png')})
    await page.keyboard.press('Escape')
    const branch=page.locator('#outline .branchMarker').first()
    if(await branch.getAttribute('aria-expanded')!=='true')await branch.click()
    assert.equal(await page.locator('#outline .goalStep').count(),3)
    await branch.click()
    assert.equal(await page.locator('#outline .goalStep').count(),0)
    await branch.click()
    await page.locator('#outline .goalStep').first().waitFor()
    if(process.env.FUGUE_JOURNEY_DIR) await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'tree.png')})
    assert.deepEqual(errors,[])
    await page.route('**/usage',async route=>{
      const response = await route.fetch()
      const data = await response.json()
      for(const r of data.resources)if(['codebuddy','deepseek'].includes(r.agent))r.available=false
      const agent = data.resources.find(a=>a.protocol==='antigravity')
      agent.windows = [
        {group:'Gemini Models', window:'weekly', remaining:0,reset:Date.now()+3600000,at:Date.now()},
        {group:'Gemini Models', window:'5h', remaining:100,at:Date.now()-360000},
        {group:'Claude and GPT models', window:'5h', remaining:14,at:Date.now()}
      ]
      await route.fulfill({response,json:data})
    })
    await page.locator('#quick').press('End')
    assert.equal(await page.locator('#quickOptions [data-mode]').count(),0)
    if (!await page.locator('#usageEntry').isVisible()) await page.locator('#showSidebar').click()
    await page.locator('#usageEntry').click()
    const agy=page.locator('.accCard[data-agent=antigravity]')
    const groups=agy.locator('.accQuotaGroup')
    await groups.first().waitFor()
    assert.equal(await groups.count(),2)
    assert.equal(await groups.first().locator('[data-period=weekly] .accBarVal').innerText(),'0%')
    assert.equal(await groups.last().locator('.accMissingWindow').count(),1)
    assert.doesNotMatch(await agy.innerText(),/该额度已用尽/)
    const agyRow=agy
    assert.equal(await page.locator('.addAccount .ui-plus').evaluate(svg=>getComputedStyle(svg).strokeWidth),'2.6px')
    await agyRow.locator('.quotaBell').click()
    await agyRow.locator('.quotaBell[aria-pressed=true]').click()
    await agyRow.locator('.quotaBell[aria-pressed=false]').waitFor()
    await agyRow.locator('.uiMenu .uiIconButton').click()
    await agyRow.locator('.uiPopup:popover-open').getByText('CLI 设置').click()
    await agyRow.locator('.uiPopup:popover-open').getByText('重新检测').waitFor()
    await page.keyboard.press('Escape')
    assert.match(await groups.last().innerText(),/14%/)
    await page.locator('#toast').filter({hasText:'本地模拟提交失败'}).waitFor({state:'hidden'})
    if(process.env.FUGUE_JOURNEY_DIR) await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'quota-groups.png')})
    const pos=()=>page.locator('#usagePage .accCard').first().evaluate(el=>{
      const {x,y,width}=el.getBoundingClientRect()
      return {x,y,width}
    })
    await groups.first().scrollIntoViewIfNeeded()
    const before=await pos()
    assert.equal(await page.locator('.accountCatalog .catalogRow:visible').count(),0)
    assert.equal(await page.locator('.otherAgents').count(),0)
    assert.equal(await agy.count(),1)
    assert.equal(await agy.locator('img').count(),1)
    const skills=agyRow.locator('.accFootBtn[title="管理插件与技能"]')
    assert.equal(await skills.locator('.ui-skills').count(),1)
    assert.equal(await skills.innerText(),'技能')
    const controlGap=await skills.evaluate(el=>el.nextElementSibling.getBoundingClientRect().left-el.getBoundingClientRect().right)
    assert.ok(controlGap>=0&&controlGap<=6)
    await skills.click()
    await page.locator('.skillsDialog[open] .skillsHeadingRow').filter({hasText:'插件与技能'}).waitFor()
    await page.locator('.skillsDialog[open] button[title="关闭"]').click()
    assert.deepEqual(await pos(),before)
    assert.equal(await groups.first().locator('.accBarItem').count(),2)
    assert.equal(await page.locator('#usagePage .prefsTab').count(),2)
    assert.equal(await page.locator('#usagePage .prefsSide h1').innerText(),'用量与额度')
    assert.equal(await page.locator('#usagePage .prefsBack').getAttribute('aria-label'),'返回工作区')
    assert.equal(await page.locator('#usagePage .prefsTab[aria-current=page]').innerText(),'账号管理')
    assert.doesNotMatch(await page.locator('#usagePage').innerText(),/重置时间未知|套餐未上报|只统计此组/)
    if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'quota-detail.png')})
    await page.locator('.accountCatalog summary').click()
    await page.locator('.catalogRow[data-missing=codebuddy] .accFootBtn').waitFor()
    assert.equal(await page.locator('.accountCatalog .ui-skills').count(),0)
    assert.equal(await page.locator('.accountCatalog .accFootBtn:visible').evaluateAll(items=>items.length>0&&items.every(b=>b.textContent.trim()&&b.offsetWidth>0&&b.offsetHeight>0)),true)
    if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'quota-catalog.png')})
    const missing=page.locator('.catalogRow[data-missing=deepseek]')
    const titleColor=locator=>locator.locator('.catalogCopy strong,.accCardName').first().evaluate(e=>getComputedStyle(e).color)
    assert.equal(await titleColor(missing),await titleColor(agy))
    await missing.getByText('选择路径',{exact:true}).waitFor()
    await page.route('**/discover-cli',route=>route.fulfill({json:{found:[]}}))
    await missing.getByRole('button',{name:'连接',exact:true}).click()
    await missing.getByRole('button',{name:'选择位置',exact:true}).waitFor()
    assert.equal((await missing.innerText()).match(/未检测到/g)?.length,1)
    assert.equal(await missing.locator('.accQuotaGroup:visible').count(),0)
    assert.equal(await groups.first().locator('.accBarTrack').first().evaluate(el=>getComputedStyle(el).borderRadius),'999px')
    await page.setViewportSize({width:720,height:700})
    assert(await page.locator('#usagePage .prefsMain').evaluate(e=>e.scrollWidth<=e.clientWidth+1))
    assert(await page.locator('#usagePage .accCard').evaluateAll(rows=>rows.length>0&&rows.every(e=>e.scrollWidth<=e.clientWidth+1)))
    if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'usage-compact.png')})
    assert.deepEqual(errors,[])
    await page.unrouteAll({behavior:'wait'})
    console.log('File tree, preview, references, folding and usage groups passed')
  } else if(process.argv.includes('--folder')){
    const folder=path.join(temp,'新项目')
    fs.mkdirSync(folder)
    fs.writeFileSync(path.join(folder,'notes.md'),'keep')
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]})},folder)
    await page.locator('#projectActions').click()
    await page.locator('#openProject').click()
    await page.click('.projectCreator .primary')
    await page.locator('#projectName').filter({hasText:'新项目'}).waitFor()
    assert.equal(fs.readFileSync(path.join(folder,'notes.md'),'utf8'),'keep')
    assert(!fs.existsSync(path.join(folder,'.git')))
    assert.equal(await page.locator('#sideFilesPane #fileTree').count(),1)
    assert.equal(await page.locator('dialog[open] .projectCreator').count(),0)
    assert.deepEqual(errors,[])
    await page.locator('#quick').fill('优化首页体验并验收')
    await page.locator('#chooseModel').click()
    await page.click('#dispatchOptions [data-agent=codex]')
    await page.locator('#dispatchOptions .modelPickBtn').filter({hasText:/second.model|备用模型/i}).first().click()
    await page.keyboard.press('Escape')
    await page.locator('#inbox .send').click()
    await confirmConversation(page)
    const apply=page.getByRole('button',{name:'应用到本地文件夹'})
    await apply.waitFor({timeout:25000}).catch(async error=>{
      console.log((await page.locator('body').innerText()).slice(-900))
      throw error
    })
    assert(!fs.existsSync(path.join(folder,'result.txt')))
    await apply.click()
    await page.locator('#taskStage .runState.merged').waitFor()
    assert(fs.existsSync(path.join(folder,'result.txt')))
    assert(!fs.existsSync(path.join(folder,'.venv-build')))
    assert(!fs.existsSync(path.join(folder,'.git')))
    assert.deepEqual(errors,[])
    console.log('Open folder passed')
  } else if (process.argv.includes('--memory')) {
    const click = name => page.getByRole('button', {name, exact: true}).click()
    const choices = await page.evaluate(async () => {
      const {launchMode}=await import('/launch.js')
      const {choose}=await import('/routing.mjs')
      const ids=['flash-mini','reasoning-pro']
      const resolve=(title,token='@personal')=>token.includes(':')?token:choose({title},[{agent:'personal',available:true,models:ids}]).token
      return [resolve('修复拼写'),resolve('架构分析'),resolve('架构分析','@personal:manual'),
        launchMode({},'全面优化前端'),launchMode({launchMode:'direct'},'全面优化前端，先给我建议')]
    })
    assert.deepEqual(choices, ['@personal:flash-mini','@personal:reasoning-pro','@personal:manual','plan','direct'])
    await page.locator('#quick').focus()
    await page.locator('#quick').fill('直接运行：只分析首页规范')
    const chooser=page.waitForEvent('filechooser')
    await page.locator('#quick').press('Control+u')
    await (await chooser).setFiles([
      {name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('attachment-fixture')},
      {name:'preview.png',mimeType:'image/png',buffer:fs.readFileSync(path.resolve('web/icons/codex.png'))}
    ])
    await page.getByLabel('移除 preview.png').waitFor()
    if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'attachments.png')})
    await click('派发任务')
    await page.locator('#taskStage .runState.completed').waitFor()
    assert(!fs.readFileSync(path.join(root,'PLAN.md'),'utf8').includes('attachment-fixture'))
    await click('确认项目记忆 · 1')
    const dialog = page.locator('dialog')
    const body = dialog.locator('.workSheet textarea').first()
    assert.match(await body.inputValue(), /统一使用暖色主题/)
    assert.equal(fs.existsSync(path.join(root,'.agent-runs','knowledge.json')),false)
    await dialog.getByRole('button',{name:'保存',exact:true}).click()
    await dialog.waitFor({state:'hidden'})
    const memory=JSON.parse(fs.readFileSync(path.join(root,'.agent-runs','knowledge.json'),'utf8'))
    assert.equal(memory.items[0].type,'决策')
    assert.deepEqual(errors, [])
    console.log('Read-only analysis, routing and memory confirmation passed')
  } else if(process.argv.includes('--integrations')){
    await page.click('#chooseModel')
    const menu = page.locator('#dispatchOptions')
    await menu.locator('[data-agent=claude]').click()
    await menu.locator('.plannerHeader .modelRefresh').waitFor()
    const title = menu.locator('.plannerHeader strong')
    assert.equal(await title.innerText(), 'Claude Code')
    assert.ok(await title.evaluate(e => e.scrollWidth <= e.clientWidth && e.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(e).lineHeight))))
    for (const id of ['pi', 'opencode']) {
      await menu.locator('[data-agent='+id+']').click()
      assert.equal(await menu.locator('.modelList').innerText(), '仅支持执行，暂不支持只读规划。')
      assert.equal(await menu.locator('.modelRow,.modelRefresh:enabled').count(), 0)
    }
    await page.keyboard.press('Escape')

    page.setDefaultTimeout(9000)
    await page.click('#usageEntry')
    const card=id=>page.locator('.accCard[data-agent="'+id+'"]')
    const popup=page.locator('.uiPopup:popover-open')
    const options=async row=>{
      await row.locator('.uiMenu>button').click()
      const sub=popup.getByText('账号设置',{exact:true})
      if(await sub.isVisible())await sub.click()
    }
    const config=()=>JSON.parse(fs.readFileSync(path.join(home,'agents.json'),'utf8'))
    const prefs=()=>({...projectPrefs(),...globalSettings()})
    const openProfile=async (proto,name)=>{
      await page.locator('.addProfileForm').waitFor({state:'hidden'})
      const key=Object.keys(config()).find(k=>k.startsWith(proto+'-'))
      assert.ok(key,proto)
      const family=page.locator('.cliSummaryCard').filter({hasText:name}).first()
      await card(key).or(family).first().waitFor()
      if(!await card(key).isVisible())await family.click()
      await card(key).waitFor()
      return key
    }
    const remove=async key=>{
      await options(card(key))
      page.once('dialog',d=>d.accept())
      await popup.getByText('移除账号',{exact:true}).click()
      await card(key).waitFor({state:'detached'})
      assert(!config()[key])
      if(await page.locator('.level2BackBtn').isVisible())await page.click('.level2BackBtn')
    }
    await page.waitForFunction(()=>document.querySelectorAll('.connectedCliList .accCard,.catalogRow').length===12)
    await card('opencode').waitFor()
    await card('codebuddy').waitFor()
    await card('cursoragent').getByText('test@example.org',{exact:true}).waitFor()
    await card('codebuddy').getByText('Buddy fixture',{exact:true}).waitFor()
    assert.doesNotMatch(await page.locator('#usagePage').innerText(),/fixture-only/)
    assert.equal(await card('codebuddy').count(),1)
    if(process.env.FUGUE_JOURNEY_DIR) await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'accounts.png')})
    const brands=page.locator('.accCard[data-agent=codebuddy],.accCard[data-agent=deepseek]')
    assert.equal(await brands.count(),2)
    await brands.locator('img').evaluateAll(async images=>{
      if(images.length!==2)throw Error('missing brand icons')
      await Promise.all(images.map(img=>img.decode()))
    })
    if(process.env.FUGUE_JOURNEY_DIR){
      for(const theme of ['light','dark']){
        await page.locator('html').evaluate((el,value)=>el.dataset.theme=value,theme)
        for(const [i,name] of ['codebuddy','deepseek'].entries())await brands.nth(i).screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,name+'-'+theme+'.png')})
      }
      await page.locator('html').evaluate(el=>el.dataset.theme='light')
    }
    await card('opencode').getByText('技能',{exact:true}).click()
    const skillToggle=page.locator('.skillCard').filter({hasText:'ui-design'}).locator('input')
    await skillToggle.uncheck()
    await page.locator('.skillCard input:enabled').first().waitFor()
    await page.locator('.skillsModalActions button').first().click()
    await page.locator('.skillsModalActions button:enabled').first().waitFor()
    assert.equal(await skillToggle.isChecked(),false)
    await skillToggle.check()
    await page.locator('.skillCard input:checked:enabled').first().waitFor()
    await page.locator('.skillsModalActions button').last().click()
    console.log('Catalog, branding, skills and planner restrictions passed')
    await page.click('.addAccount')
    await page.waitForSelector('.addProfileForm')
    assert.equal(await page.locator('.profileBrandCard').count(),10)
    assert.equal(await page.inputValue('.profileNameInput'),'Codex 2')
    if(process.env.FUGUE_JOURNEY_DIR)await page.locator('dialog[open]').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'profile.png')})
    await page.click('.profileAdvDetails summary')
    await page.fill('.profileDirInput',path.join(temp,'missing config'))
    await page.click('.addProfileForm button.primary')
    await page.getByText('配置目录不存在，请重新选择。',{exact:true}).waitFor()
    await page.fill('.profileDirInput','')
    await page.click('.addProfileForm button.primary')
    const added=await openProfile('codex','Codex')
    assert(fs.existsSync(path.join(config()[added].profileDir,'test-ready')))
    assert.equal(prefs().relay[added],true)
    assert(!prefs().pool?.includes(added))
    const extraAccount=card(added)
    await options(extraAccount)
    assert.equal(await popup.getByText('设为默认账号',{exact:true}).count(),0)
    await page.keyboard.press('Escape')
    await page.click('.usageBack')
    await openProjectPrefs(page)
    const routing=page.locator('.projectPool')
    if(!await routing.evaluate(el=>el.open))await routing.locator('summary').click()
    const member=routing.locator('label').filter({hasText:'Codex 2'}).locator('input')
    const savedMember=page.waitForResponse(r=>r.url().endsWith('/routing-member'))
    await member.check()
    await savedMember
    assert(prefs().pool.includes(added))
    assert.equal(prefs().relay[added],true)
    await page.click('#consoleTab')
    await page.click('#usageEntry')
    await page.locator('.cliSummaryCard').filter({hasText:'Codex'}).click()
    await options(extraAccount)
    const policy=page.waitForResponse(r=>r.url().endsWith('/account-policy'))
    await popup.getByText('设为默认账号',{exact:true}).click()
    assert((await policy).ok())
    await options(extraAccount)
    await popup.getByText('取消默认账号',{exact:true}).waitFor()
    await popup.getByText(/修改昵称|添加账号备注/).click()
    await page.fill('#modalBody input','备用测试')
    await page.click('#modalBody .primary')
    await extraAccount.filter({hasText:'备用测试'}).waitFor()
    await remove(added)
    assert(!prefs().pool?.includes(added))
    assert(!Object.hasOwn(prefs().relay,added))
    assert(!await page.locator('#usagePage').innerText().then(s=>s.includes(added)))
    await page.click('.addAccount')
    await page.locator('.profileBrandCard').filter({hasText:'WorkBuddy'}).click()
    await page.click('.profileRegion button:last-child')
    assert.equal(await page.locator('.profileHint').isVisible(),false)
    await page.click('.addProfileForm button.primary')
    const browserId=await openProfile('codebuddy',/Buddy/)
    assert(config()[browserId].browserProfile)
    assert.equal(prefs().relay[browserId],true)
    assert.equal(config()[browserId].region,'intl')
    assert(!JSON.stringify(config()).includes('fixture-only'))
    await card(browserId).getByText('Buddy fixture',{exact:true}).waitFor()
    await remove(browserId)
    console.log('Project permissions, profile settings and removal passed')
    for(const id of ['codebuddy','cursoragent','deepseek','pi','opencode']){
      const dir=path.join(temp,'isolated-'+id)
      fs.mkdirSync(dir)
      if(id==='pi')fs.writeFileSync(path.join(dir,'auth.json'),JSON.stringify({mock:{type:'api_key',key:'test'}}))
      await page.click('.addAccount')
      const name={pi:'Pi',opencode:'OpenCode',codebuddy:'CodeBuddy',cursoragent:'Grok Build',deepseek:'DSH'}[id]
      await page.locator('.profileBrandCard').filter({hasText:name}).click()
      if(['codebuddy','cursoragent','deepseek'].includes(id)){
        fs.writeFileSync(path.join(dir,'.env'),({codebuddy:'CODEBUDDY',cursoragent:'CURSOR',deepseek:'DEEPSEEK'}[id])+'_API_KEY=fixture-only')
        if(id==='codebuddy')await page.click('.profileRegion button:last-child')
        if(id==='deepseek')await page.click('.profileAdvDetails summary')
        else{
          assert.equal(await page.locator('.profileDirInput').isVisible(),false)
          await page.click('.profileAdvDetails summary')
          await page.check('.profileAdvDetails input[type=checkbox]')
        }
      }else await page.click('.profileAdvDetails summary')
      await page.fill('.profileDirInput',dir)
      await page.click('.addProfileForm button.primary')
      const key=await openProfile(id,id==='deepseek'?/DeepSeek|DSH/:name)
      assert.equal(config()[key].profileDir,fs.realpathSync(dir))
      if(id!=='opencode')assert.equal(prefs().relay[key],false)
      assert(!prefs().pool?.includes(key))
      assert(!JSON.stringify(config()).includes('fixture-only'))
      if(id==='codebuddy')assert.equal(config()[key].region,'intl')
      assert.equal(await card(key).count(),1)
      await remove(key)
    }
    await page.click('.usageBack')
    await page.route('**/usage',async route=>{
      const response=await route.fetch(),json=await response.json()
      const claude=json.resources?.find(r=>r.agent==='claude')
      if(claude)Object.assign(claude,{login:'signed-out',windows:[],autoRefresh:false})
      await route.fulfill({response,json})
    })
    await page.click('#usageEntry')
    const signedOut=page.locator('.catalogRow').filter({hasText:'Claude Code'})
    await signedOut.waitFor({state:'attached'})
    if(!await signedOut.isVisible())await page.locator('.accountCatalog summary').click()
    const signIn=signedOut.getByRole('button',{name:'登录',exact:true})
    assert.equal(await signIn.count(),1)
    let releaseLogin
    const paused=new Promise(resolve=>{releaseLogin=resolve})
    await page.route('**/login-profile',async route=>{
      await paused
      await route.fulfill({status:400,json:{error:'模拟授权取消'}})
    },{times:1})
    try{
      await signIn.click()
      await signedOut.locator('button.accSwitchBtn:disabled').waitFor()
    }finally{releaseLogin()}
    await signedOut.locator('button.accSwitchBtn:enabled').waitFor()
    assert.equal(await signIn.isEnabled(),true)
    console.log('Isolated credentials and cancelled login passed')
    await page.unroute('**/usage')
    await page.click('.usageBack')
    for(const id of ['opencode','pi','codebuddy','deepseek','zcode','qoder','qodercn','trae','cursoragent']){
      await page.fill('#quick','直接运行：@'+id+' 调整界面标题 '+id)
      await page.click('#inbox .send')
      await page.locator('#taskStage').getByText('ok-'+id,{exact:true}).filter({visible:true}).first().waitFor()
      await page.locator('#taskStage .runState.completed').waitFor()
      await page.click('#consoleTab')
    }
    await page.click('#usageEntry')
    await page.click('[data-tab=stats]')
    await page.locator('.statCard').first().waitFor()
    assert.equal(await page.locator('.statCard strong').first().innerText(),'24')
    assert.deepEqual(errors,[])
    console.log('CLI integration passed')
  } else if(process.argv.includes('--statistics')){
    const shot=async name=>{if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,name+'.png')})}
    await page.setViewportSize({width:1280,height:875})
    await page.click('#usageEntry')
    const typography=async()=>{
      const title=page.locator('#usagePage .usageHeaderRow:visible h2')
      await title.waitFor()
      // Locate and measure in one browser turn, even during account refresh.
      return title.evaluateAll(([h])=>{
        const s=getComputedStyle(h)
        return [s.fontSize,s.fontWeight,s.lineHeight,s.letterSpacing,h.getBoundingClientRect().x]
      })
    }
    const accountType=await typography()
    await page.click('[data-tab=stats]')
    await page.waitForSelector('.statCard')
    assert.deepEqual(await typography(),accountType)
    await shot('statistics-empty')
    const time=new Date()
    const records=[]
    for(let i=0;i<365;i++){
      if(i%9===4||i%13===2)continue
      const date=new Date(time)
      date.setDate(date.getDate()-i)
      for(let j=0;j<1+(i*5%7);j++){
        const agent=['codex','antigravity','claude','opencode'][(i+j)%4]
        const total=250+Math.floor(20500*(1+Math.sin(i*.35+j))*(1+i%3))
        records.push(JSON.stringify({agent,time:+date,planId:i+'-'+j,meter:[{model:agent==='codex'?'gpt-5':'test-model',total,input:total-50,output:50,read:Math.floor(.3*total)}]}))
      }
    }
    fs.writeFileSync(path.join(root,'.agent-runs','planning-usage.jsonl'),records.join('\n')+'\n')
    await page.click('.usageBack')
    await page.click('#usageEntry')
    await page.click('[data-tab=stats]')
    const pick=async (cls,value)=>{
      await page.click('.'+cls)
      await page.locator('.usageOptions:popover-open button').nth(value).click()
    }
    await page.locator('.statTools:visible').waitFor()
    await pick('projectPicker',1)
    await page.waitForSelector('.statBar i')
    assert.equal(await page.locator('.statBar').count(),7)
    assert.equal(await page.locator('.agentDonut,.statDeliveryStrip').count(),0)
    assert.equal(await page.locator('.heatDay').count(),365)
    assert.equal(await page.locator('.heatDay.heat4').count()>0,true)
    await page.locator('.heatDay').last().click()
    assert.equal(await page.locator('.statBar').count(),24)
    await page.locator('.dayReset').click()
    assert.equal(await page.locator('.statBar').count(),7)
    assert.equal(await page.locator('.statCard').count(),4)
    assert((await page.locator('.statGraph').boundingBox()).y<330)
    await page.mouse.move(0,0)
    await shot('statistics-light')
    const ranking=page.locator('.agentShare')
    assert.equal(await ranking.count(),4)
    const shares=async()=>ranking.locator('strong').evaluateAll(rows=>rows.reduce((n,r)=>n+parseFloat(r.textContent),0))
    assert.ok(Math.abs(await shares()-100)<.21)
    assert.ok(await page.locator('.statBar:has(i+i)').count()>0)
    await page.locator('.statCard[data-metric=effective]').click()
    assert.ok(Math.abs(await shares()-100)<.21)
    assert.equal(await ranking.locator('.shareValue').evaluateAll(rows=>rows.reduce((n,r)=>n+Number(r.textContent.replaceAll(',','')),0)),
      Number((await page.locator('.statCard[data-metric=effective]').getAttribute('title')).split(' · ').pop().replaceAll(',','')))
    await page.locator('.statCard[data-metric=cost]').click()
    assert.equal(await ranking.first().locator('strong').innerText(),'100%')
    assert.equal(await ranking.last().locator('strong').innerText(),'—')
    assert.match(await page.locator('.agentUsage .statNote').innerText(),/有定价/)
    await page.locator('.statCard[data-metric=tokens]').click()
    await page.locator('.typeSwitch').click()
    await page.locator('.statBar .read').first().waitFor()
    await page.locator('.typeSwitch').click()
    await page.locator('.statBar').last().focus()
    await page.locator('.statTip:visible').waitFor()
    await page.locator('.usageDetails .usageChoices button').last().click()
    await page.locator('.modelTotals:not(.projectUsage) summary').first().waitFor()
    await page.locator('.usageDetails .usageChoices button').first().click()
    await page.click('.agentPicker')
    await page.click('.usageOptions button[data-value=codex]')
    assert.equal(await ranking.count(),1)
    assert.equal(await ranking.locator('strong').innerText(),'100%')
    await page.click('.modelPicker')
    await shot('statistics-menu')
    await page.click('.usageOptions button[data-value="gpt-5"]')
    assert.match(await page.locator('.modelPicker').innerText(),/GPT-5/)
    const fee=page.locator('.statStrip').first().locator('.statCard').last()
    assert.match(await fee.innerText(),/预估费用[\s\S]*\$[\d.]+/)
    assert.equal(await fee.locator('button').count(),0)
    await fee.click()
    assert.equal(await page.locator('#usagePage :popover-open').count(),0)
    await page.locator('.resetFilters').click()
    assert.equal(await ranking.count(),4)
    await pick('timePicker',2)
    assert.equal(await page.locator('.statBar').count(),30)
    await pick('timePicker',3)
    assert.equal(await page.locator('.statBar').count(),13)
    await pick('timePicker',5)
    assert.equal(await page.locator('.statDates input').count(),2)
    await page.click('.statDates button')
    assert.equal(await page.locator('.statBar').count(),7)
    await page.click('.usageBack')
    await page.click('#settingsToggle')
    await page.click('[data-tab=general]')
    await page.click('[data-theme-choice=dark]')
    await page.waitForSelector('html[data-theme=dark]')
    await page.selectOption('#language','en')
    await page.waitForSelector('html[lang=en]')
    await page.click('#settingsBack')
    await page.click('#usageEntry')
    await page.click('[data-tab=stats]')
    await page.waitForSelector('.statCard')
    await pick('timePicker',4)
    await page.mouse.move(0,0)
    await shot('statistics-dark')
    await page.setViewportSize({width:440,height:800})
    await shot('statistics-small')
    assert(await page.locator('#usagePage .prefsMain').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await page.click('.usageBack')
    if(!await page.locator('#usageEntry').isVisible())await page.click('#showSidebar')
    await page.route('**/statistics',async route=>{
      const response=await route.fetch()
      const data=await response.json()
      const latest={...data.rows.at(-1),time:data.now,model:'',tokens:0,missing:1,calls:1,plans:1,priced:0,cost:0}
      data.rows=['cursoragent','cursor','claude'].map(agent=>({...latest,agent}))
      data.older=[]
      await route.fulfill({response,json:data})
    })
    await page.click('#usageEntry')
    await page.click('[data-tab=stats]')
    await page.locator('.agentUsage .statNote').waitFor()
    assert.equal(await ranking.count(),2)
    assert.equal(await ranking.first().locator('strong').innerText(),'—')
    await page.locator('.statCard[data-metric=calls]').click()
    assert.match(await ranking.first().innerText(),/Grok Build/)
    assert.equal(await ranking.first().locator('strong').innerText(),'66.7%')
    await page.click('.usageBack')
    if(!await page.locator('#usageEntry').isVisible())await page.click('#showSidebar')
    await page.route('**/statistics',route=>{
      const rows=['codex','历史登录 · codex'].map((agent,i)=>({time:Date.now(),agent,model:'gpt-5',tokens:i?970:30,calls:1,missing:0,priced:0,cost:0}))
      return route.fulfill({json:{now:Date.now(),projects:[],rows}})
    },{times:1})
    await page.click('#usageEntry')
    await page.click('[data-tab=stats]')
    await ranking.first().waitFor()
    assert.equal(await ranking.count(),1)
    assert.equal(await ranking.locator('.shareName').innerText(),'Codex')
    assert.equal(await ranking.locator('.shareValue').innerText(),'1,000')
    await page.locator('.usageDetails .usageChoices button').nth(2).click()
    assert.equal(await page.locator('.accountShare').count(),2)
    await page.locator('.accountShare').first().click()
    assert.equal(await page.locator('.accountShare .shareValue').innerText(),'970')
    await page.locator('.accountShare').first().click()
    await page.locator('.usageDetails .usageChoices button').first().click()
    await page.click('.agentPicker')
    await page.click('.usageOptions button[data-value="codex"]')
    assert.equal(await ranking.locator('.shareValue').innerText(),'1,000')
    await page.click('.accountPickerBtn')
    await page.click('.usageOptions button[data-value="codex"]')
    assert.equal(await ranking.locator('.shareValue').innerText(),'30')
    assert.deepEqual(errors,[])
    console.log('Statistics passed')
  } else if(process.argv.includes('--settings')){
    const shot=async name=>{if(process.env.FUGUE_JOURNEY_DIR)await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,name+'.png')})}
    await page.setViewportSize({width:1190,height:850})
    await page.locator('#settingsToggle').click()
    async function checkIcon(mode){
      if(process.platform!=='win32')return
      const handle=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.isVisible()).getNativeWindowHandle().readUInt32LE())
      const report=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',path.resolve('scripts/check-window-icon.ps1'),String(handle)],{windowsHide:true,encoding:'utf8',timeout:8000})
      console.log(mode,report.trim())
      const expected=mode==='light'?'ffce7654':'ffe69a75'
      for(const kind of [0,1])assert(report.split(/\r?\n/).some(line=>line.startsWith('window '+kind+' ')&&line.endsWith(expected)),report)
      assert(report.split(/\r?\n/).some(line=>line.startsWith('taskbar ')&&line.endsWith('fugue-'+mode+'.ico,0')),report)
      assert.match(await page.locator('#appFavicon').getAttribute('href'),new RegExp('fugue-'+mode))
    }
    await shot('settings-general')
    await checkIcon('light')
    await page.hover('#settingsBack')
    await page.waitForTimeout(220)
    assert(await page.locator('#settingsBack').evaluate(button=>{
      const tab=document.querySelector('#preferences .prefsTab[aria-current=page]')
      return ['height','width','borderRadius','backgroundColor','boxShadow','fontWeight','color'].every(key=>getComputedStyle(button)[key]===getComputedStyle(tab)[key])
    }))
    await page.locator('[data-theme-choice=dark]').click()
    await page.waitForSelector('html[data-theme=dark]')
    await checkIcon('dark')
    await page.selectOption('#language','en')
    await page.waitForSelector('html[lang=en]')
    await shot('dark-general')
    await page.keyboard.press('Escape')
    await page.reload()
    await page.waitForSelector('html[data-theme=dark][lang=en] #quick')
    await shot('dark-home')
    await checkIcon('dark')
    await page.click('#chooseModel')
    await page.waitForSelector('#dispatchOptions .modelList button')
    await shot('planner-dark')
    await page.keyboard.press('Escape')
    await page.click('#projectActions')
    assert.match(await page.innerText('#openProject'),/Add existing folder/i)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+,')
    await page.click('#preferences [data-tab=shortcuts]')
    const toggle=async value=>Promise.all([page.waitForResponse(r=>r.url().endsWith('/keyboard')),page.selectOption('#enterPreference',value)])
    await toggle('ctrl-enter')
    assert.equal(await page.locator('#prefs-shortcuts input[type=search]').count(),0)
    await page.waitForFunction(()=>document.querySelector('.shortcutRow.fixed .keycaps')?.textContent==='Enter')
    assert.equal(await page.locator('#prefs-shortcuts #enterPreference').count(),1)
    await shot('dark-keys')
    await toggle('enter')
    await page.click('#preferences [data-tab=routing]')
    await page.locator('.prefsFold:has(.routingPrefs) > summary').click()
    await page.locator('.routingPrefs > summary').click()
    const changeRouting=async (field,value)=>{
      const saved=page.waitForResponse(r=>r.url().endsWith('/dispatch-preferences'))
      await page.selectOption('#routing-'+field,value)
      assert((await saved).ok())
      await page.waitForFunction(()=>!document.querySelector('.routingPrefs').inert)
    }
    await changeRouting('quality','2')
    await page.locator('#routingLearning > summary').click()
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/dispatch-preferences')&&r.ok()),
      page.click('#learn-history[aria-checked=true]')
    ])
    await page.locator('#learn-history[aria-checked=false]').waitFor()
    const configured=JSON.parse(fs.readFileSync(path.join(home,'dispatch-preferences.json'),'utf8'))
    assert.equal(configured.quality,2)
    assert.equal(configured.history,false)
    if(process.env.FUGUE_JOURNEY_DIR)await page.locator('.routingPrefs').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'preferences.png')})
    await page.locator('.routingPrefs > summary').click()
    for (const expensive of ['never','complex']) {
      const saved = page.waitForResponse(r=>r.url().endsWith('/planning-policy') && r.request().postDataJSON()?.expensive===expensive)
      await page.selectOption('#settingsPolicy',expensive)
      assert((await saved).ok())
      assert.equal(JSON.parse(fs.readFileSync(path.join(home,'scheduling.json'),'utf8'))[root].expensive, expensive)
    }
    await openProjectPrefs(page)
    for(const mode of ['local','project']){
      const saved=page.waitForResponse(r=>r.url().endsWith('/plan-storage'))
      await page.selectOption('#planStorage',mode)
      assert((await saved).ok())
      assert.equal(fs.existsSync(path.join(root,'.agent-runs','local-plan.md')),mode==='local')
    }
    await shot('dark-project')
    assert(await page.evaluate(()=>{
      const button=document.querySelector('#projectAgent')
      const select=document.querySelector('#agentPermission')
      const label=button.querySelector('span')
      const old=label.textContent
      label.textContent='long-model-'.repeat(18)
      const a=button.getBoundingClientRect(),b=select.getBoundingClientRect()
      const fits=Math.abs(a.width-b.width)<1&&Math.abs(a.height-b.height)<1&&label.scrollWidth>label.clientWidth&&button.scrollWidth<=button.clientWidth+1
      label.textContent=old
      return fits
    }))
    await page.selectOption('#agentPermission','auto')
    await page.waitForSelector('#agentPermission[data-mode=auto]:enabled')
    await page.reload()
    await page.waitForSelector('#quick')

    await openProjectPrefs(page)
    assert.equal(await page.inputValue('#agentPermission'),'auto')
    await page.click('#consoleTab')
    await page.click('#permissionTrigger')
    await page.click('#permissionMenu [data-mode="full"]')
    await page.waitForSelector('#settingsToggle[data-pending-access]')
    await page.click('#taskListToggle')
    await page.getByRole('button',{name:/完整任务管理|Full task management/}).click()
    const canceled=page.waitForEvent('dialog').then(async d=>{
      assert.match(d.message(),/full access for this run/)
      await d.dismiss()
    })
    await page.click('#runPlan')
    await canceled
    await page.waitForSelector('#settingsToggle:not([data-pending-access])')
    await openProjectPrefs(page)
    assert.equal(await page.inputValue('#agentPermission'),'auto')
    await page.selectOption('#agentPermission','default')
    await page.waitForSelector('#agentPermission[data-mode=default]:enabled')
    await page.click('#projectAgent')
    await page.waitForSelector('#agentMention')
    await shot('dark-models')
    await page.locator('#agentMention .switchProvider').click()
    await page.locator('#agentMention .switchProvider').click()
    await page.waitForSelector('#usagePage .addAccount')
    assert(await page.locator('#preferences').isHidden())
    assert.equal(await page.locator('#preferences .addAccount').count(),0)
    await shot('dark-accounts')
    await page.click('#usagePage .usageBack')
    await page.click('#usageEntry')
    await page.waitForSelector('#usagePage')
    await shot('dark-usage')
    await page.click('#usagePage .usageBack')
    await page.keyboard.press('Control+,')
    await page.setViewportSize({width:610,height:730})
    await shot('small-project')
    await page.click('#preferences [data-tab=general]')
    await page.selectOption('#language','zh-CN')
    await page.waitForSelector('html[lang=zh-CN]')
    await page.click('#settingsBack')
    assert.equal(await page.getAttribute('#projectActions','aria-label'),'添加项目')
    await page.setViewportSize({width:1190,height:850})

    await openProjectPrefs(page)
    await page.click('#consoleTab')
    await page.click('#permissionTrigger')
    await shot('settings-full')
    await page.click('#permissionMenu [data-mode="full"]')
    // Intercept before the server. No real elevated run is ever launched.
    await page.route('**/auto',route=>route.fulfill({json:{error:'模拟任务'}}))
    page.once('dialog',d=>d.accept())
    const grant=page.waitForRequest(r=>r.url().endsWith('/auto'))
    await page.click('#taskListToggle')
    await page.getByRole('button',{name:/完整任务管理|Full task management/}).click()
    await page.click('#runPlan')
    assert.equal((await grant).postDataJSON().fullAccess,true)
    await page.waitForSelector('#settingsToggle:not([data-pending-access])')
    await openProjectPrefs(page)
    await page.click('#consoleTab')
    await page.click('#permissionTrigger')
    await page.click('#permissionMenu [data-mode="full"]')
    const folder=path.join(temp,'权限隔离测试')
    fs.mkdirSync(folder)
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]})},folder)
    await page.click('#projectActions')
    await page.click('#openProject')
    await page.click('.projectCreator .primary')
    await page.locator('#projectName').filter({hasText:'权限隔离测试'}).waitFor()

    await openProjectPrefs(page)
    assert.equal(await page.inputValue('#agentPermission'),'inherit')
    assert.deepEqual(errors,[])
    console.log('Settings passed')
  } else if(referenceFlow){
    const shoot=async(p,name)=>{if(process.env.FUGUE_JOURNEY_DIR)await p.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,name+'.png')})}
    await page.locator('#quick').fill('就按你之前的方案执行 P0，安排独立只读复核。仅允许改 report.txt，禁止联网、安装和提交。')
    await page.locator('#taskRefStrip .taskRefChip').waitFor()
    await page.locator('#inbox .send').click()
    const proposal=page.locator('#discussion .discussionReply').last()
    await proposal.and(page.locator('[data-current-plan]')).waitFor()
    assert.doesNotMatch(await proposal.innerText(),/（只读）/)
    assert.match(await proposal.innerText(),/TOTAL=/)
    await shoot(page,'reference')
    const id=await confirmConversation(page)
    const record=()=>JSON.parse(fs.readFileSync(path.join(root,'.agent-runs','runs',id,'run.json'),'utf8'))
    const wait=async state=>{
      const end=Date.now()+22000
      while(record().status!==state&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,150))
      assert.equal(record().status,state,record().error)
    }
    assert.equal(record().steps.length,2)
    try {
      await page.locator('.taskStageActions button:has(.ui-pauseRun)').first().click({timeout:6000})
    } catch(error) {
      await shoot(page,'reference-pause')
      throw new Error(JSON.stringify([record().status,record().index,record().error,errors,await page.locator('.taskStageActions').innerText(),await page.locator('#toast').innerText()]),{cause:error})
    }
    await wait('interrupted')
    assert.equal(record().index,1)
    assert.equal(record().checkpoint.cause,'step')
    assert.equal(record().steps[0].routing.level,'low')
    assert.ok(record().localEvidence.checks[0].ok)
    await app.close()
    app=await launchDesktop()
    const reopened=await app.firstWindow()
    reopened.setDefaultTimeout(13000)
    reopened.on('pageerror',e=>errors.push(e.message))
    await reopened.locator('.recentTask[data-run="'+id+'"]').first().click()
    await reopened.getByRole('button',{name:'继续执行',exact:true}).first().click()
    await wait('review_ready')
    assert.deepEqual(record().snapshots.map(t=>t.phase),['work','review'])
    assert.equal(record().snapshots[1].verdict.state,'PASS')
    await reopened.locator('#consoleTab').click()
    const group=reopened.locator('.goalCardRow:has(.batchConfirm)')
    await checkPill(group.locator('.batchConfirm'),30)
    await group.hover()
    await group.locator('.taskOptions').click()
    assert.equal(await reopened.locator('#taskViewMenu button:has-text("删除任务")').count(),0)
    await reopened.keyboard.press('Escape')
    await group.locator('.branchMarker[aria-expanded=false]').click()
    await reopened.locator('.stepDelivered').first().waitFor()
    assert.equal(await reopened.locator('.goalTaskRow').count(),2)
    assert.doesNotMatch(await reopened.locator('#outline').innerText(),/准备工作|开发与审阅/)
    await shoot(reopened,'two-steps')
    await group.locator('.batchConfirm').click()
    await reopened.getByText('合并到 main',{exact:true}).first().click()
    await wait('merged')
    assert.equal(fs.readFileSync(path.join(root,'report.txt'),'utf8').replaceAll('\r',''),'apple=3\npear=7\nTOTAL=10\n')
    assert.deepEqual(errors,[])
    console.log('Reference flow passed')
  } else if(process.argv.includes('--lifecycle')){
    await page.setViewportSize({width:1190,height:850})
    const field=page.locator('#quick')
    const send=page.locator('#inbox .send')
    await field.fill('只读分析这个项目的入口')
    assert.match(await send.getAttribute('title'),/发送消息/)
    await field.fill('只读分析并规划实现步骤')
    assert.match(await send.getAttribute('title'),/发送消息/)
    await field.fill('README.md 的标题需要修改吗？')
    assert.equal(await page.locator('#intentHint').innerText(),'')
    await field.fill('先做 P2')
    const chip=page.locator('#taskRefStrip .taskRefChip')
    await chip.waitFor()
    await chip.click()
    assert.equal(await chip.count(),0)
    await field.fill('')
    await field.fill('先做 P2')
    await chip.waitFor()
    await page.click('#quickMode')
    await page.getByText('Plan 方案模式',{exact:true}).click()
    const mode=page.locator('#taskRefStrip .composerModeChip')
    await mode.waitFor()
    const project=page.locator('#projectList button[title="'+root.replaceAll('\\','\\\\')+'"]').first()
    await page.locator('#projectList button[title*="cycle-other"]').first().click()
    await page.locator('#projectList button[aria-current=true][title*="cycle-other"]').waitFor()
    assert.equal(await chip.count(),0)
    assert.equal(await mode.count(),0)
    await project.click()
    await page.waitForFunction(()=>document.querySelector('#quick').value==='先做 P2')
    await page.locator('#sideNew').click()
    await page.locator('#starterProject').waitFor()
    assert.equal(await field.inputValue(),'')
    assert.equal(await chip.count(),0)
    await page.click('.projectRow[aria-current]')
    assert.equal(await field.inputValue(),'先做 P2')
    await chip.waitFor()
    await mode.click()
    await send.click()
    const proposal=page.locator('#discussion .discussionReply').last()
    await proposal.and(page.locator('[data-current-plan]')).waitFor()
    assert.match(await proposal.innerText(),/补充标题说明/)
    await replyInChat(page,'保存为待办')
    await page.click('#taskListToggle')
    await page.getByRole('button',{name:'完整任务管理'}).click()
    await page.locator('.goalCardRow').filter({hasText:'先做 P2'}).first().waitFor()
    await page.locator('#sideNew').click()
    await page.locator('#starterProject').click()
    await page.locator('.starterRow').first().click()
    await field.fill('将 config.json 中的 port 设置为 8080')
    await send.click()
    await proposal.and(page.locator('[data-current-plan]')).waitFor()
    assert.match(await proposal.innerText(),/config\.json.*8080/)
    await replyInChat(page,'取消')
    assert.equal(await page.locator('.goalDraft:visible').count(),0)
    assert.deepEqual(errors,[])
    console.log('Lifecycle passed')
  } else if (process.argv.includes('--goals')) {
    const click = name => page.getByRole('button', {name, exact: true}).click()
    const shoot = async name => {
      if (process.env.FUGUE_JOURNEY_DIR)
        await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR, name+'.png'),timeout:30000})
    }
    await page.setViewportSize({width: 1190, height: 850})
    const savedPlan=()=>fs.readFileSync(path.join(root,'PLAN.md'),'utf8')
    const original=savedPlan()
    assert.equal(await page.locator('#addTask,#adjustList,#closeComposer').count(),0)
    assert(await page.locator('#quick').isVisible())
    await shoot('unified')

    await openProjectPrefs(page)
    await shoot('project-settings')
    await page.locator('#openProjectMainAgent').click()
    assert(await page.locator('#routineOverviewBtn').isHidden())
    await page.locator('#quick').fill('每天早上九点检查项目进度')
    await page.locator('#inbox .send').click()
    await page.locator('#discussion .discussionReply').last().getByText(/确认创建/).waitFor()
    await page.fill('#quick','确认创建')
    await page.click('#inbox .send')
    await page.locator('#discussion .conversationTask[title="管理定时任务"]').last().click()
    const scheduleFilter = page.locator('#taskFilterBar .taskFilterPill').filter({hasText:'定时任务'})
    await page.locator('#routines .routineCard').first().waitFor({state:'attached'})
    await page.locator('#routineOverviewBtn').filter({hasText:'定时任务'}).waitFor()
    await page.locator('#routineOverviewBtn .ui-schedule').waitFor()
    await page.locator('#projectList .projectRoutineBadge .ui-schedule').first().waitFor({state:'attached'})
    await page.locator('#routines .routineCardIcon.ui-schedule').first().waitFor({state:'attached'})
    if(await scheduleFilter.isVisible()&&await scheduleFilter.getAttribute('aria-pressed')!=='true') await scheduleFilter.click()
    await page.locator('#routines .routineCard').first().waitFor()
    if(process.env.FUGUE_JOURNEY_DIR)await page.locator('#sidebar').screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'routine-sidebar.png')})
    await page.locator('#routines .routineCard button[title="立即运行一次"]').first().click()
    await page.locator('#routines .routineCardMore').filter({hasText:'查看 1 份报告'}).waitFor()
    assert.doesNotMatch(await page.locator('#routines .routineCardSnippet').first().innerText(),/ 0 项/)
    await page.locator('#routines .routineCard').first().click()
    await page.locator('.routineReportModal .routineDateItem').first().waitFor()
    await page.locator('.routineReportModal .routineReportProse').first().waitFor()
    await shoot('routine')
    await page.locator('dialog .modalActions button',{hasText:'关闭'}).click()
    page.once('dialog',d=>d.accept())
    await page.locator('#routines .routineCard button[title="移除巡检"]').first().click()
    await page.locator('#routines .routineCard').waitFor({state:'hidden'})
    await page.locator('#routineOverviewBtn').waitFor({state:'hidden'})
    const files=path.join(temp,'attachments')
    fs.mkdirSync(path.join(files,'examples'),{recursive:true})
    fs.writeFileSync(path.join(files,'notes.txt'),'test')
    fs.writeFileSync(path.join(files,'examples','demo.md'),'example')
    fs.writeFileSync(path.join(files,'examples','.env.secret.md'),'ignore')
    const choosing=page.waitForEvent('filechooser')
    await page.click('#quickMode')
    await page.locator('#attachMenu').getByText('添加文件或图片').click()
    const chooser=await choosing
    await chooser.setFiles([path.join(files,'notes.txt'),path.join(files,'examples','demo.md')])
    await page.getByLabel('移除 demo.md').click()
    assert.equal(await page.locator('#inbox .fileStrip button').count(),1)
    assert(await page.locator('#inbox').evaluate(el=>el.querySelector('.fileStrip').getBoundingClientRect().bottom<=el.querySelector('#quick').getBoundingClientRect().top))
    await page.getByLabel('移除 notes.txt').click()
    assert.equal(savedPlan(),original)
    assert.equal(await page.locator('#nodeField,.nodeField,#editPlan,#planText,#planDocument,#runPlan:visible').count(),0)
    await page.locator('#quick').fill('只执行前两项')
    await page.locator('#inbox .send').click()
    await page.locator('#toast').filter({hasText:'没有对应的待处理任务'}).waitFor()
    assert.equal(savedPlan(),original)
    await page.locator('#quick').focus()
    await page.locator('#quick').fill('全面优化首页，先给建议')
    assert.match(await page.locator('#inbox .send').getAttribute('title'), /^发送消息/)
    await page.locator('#quick').fill('全面优化首页体验，先检查布局，然后优化组件样式，请安排独立复核，在手机和桌面分别核对，确保没有横向滚动。')
    assert(await page.locator('#inbox .send').evaluate(b=>{
      const r=b.getBoundingClientRect(),i=b.querySelector('svg').getBoundingClientRect()
      return Math.abs((r.left+r.right-i.left-i.right)/2)<1 && Math.abs((r.top+r.bottom-i.top-i.bottom)/2)<1
    }),'发送图标未居中')
    for(const key of ['#chooseModel']){
      const centered=await page.locator(key).evaluate(b=>{
        const r=b.getBoundingClientRect(),s=b.querySelector('svg').getBoundingClientRect()
        return Math.abs(r.top+r.bottom-s.top-s.bottom)<2
      })
      assert(centered,key+' 箭头需要居中')
    }
    assert.equal(await page.locator('#quickOptions,.materialMenu:visible').count(),0)
    await shoot('goal-input')
    await page.click('#chooseModel')
    await page.click('#dispatchOptions [data-agent=antigravity]')
    const probes = () => fs.existsSync(script+'.probes') ? fs.statSync(script+'.probes').size : 0
    const modelOption=(id,label)=>page.locator('#dispatchOptions .modelPickBtn[title="'+id+'"]').filter({hasText:label})
    const gemini=modelOption('gemini-fixture','Gemini 测试模型')
    const sonnet=modelOption('sonnet-fixture','Claude 测试模型')
    await gemini.waitFor()
    await shoot('planner-menu')
    await page.evaluate(()=>{
      const prior=window.confirm
      window.confirm=text=>{
        window.confirm=prior
        window.plannerGrant=text
        return text.includes('规划并执行本项目的智能任务')
      }
    })
    await gemini.click()
    assert.match(await page.evaluate(()=>window.plannerGrant),/规划并执行本项目的智能任务/)
    await page.locator('#chooseModel').filter({hasText:'Gemini 测试模型'}).waitFor()
    assert.equal(JSON.parse(fs.readFileSync(path.join(home,'scheduling.json'),'utf8'))[root].planner,'@antigravity:gemini-fixture')
    await page.click('#chooseModel')
    await page.click('#dispatchOptions [data-agent=claude]')
    await sonnet.waitFor()
    const beforePicker = probes()
    await page.click('#dispatchOptions [data-agent=antigravity]')
    await gemini.waitFor()
    await page.click('#dispatchOptions [data-agent=claude]')
    await sonnet.waitFor()
    if(process.platform==='win32')assert.equal(probes(),beforePicker,'切换已缓存模型不应启动 CLI')
    await page.click('#dispatchOptions [data-agent=codex]')
    await page.locator('#dispatchOptions .modelPickBtn').filter({hasText:/test.model|测试模型/i}).first().click()
    await page.locator('#chooseModel').filter({hasText:/test.model|测试模型/i}).waitFor()
    await page.keyboard.press('Escape')
    const sendPlan=async text=>{
      if(text)await page.fill('#quick',text)
      await page.click('#inbox .send')
      await page.waitForFunction(()=>!document.querySelector('#quick').readOnly&&!document.querySelector('#quick').value)
    }
    await sendPlan()
    const proposal=page.locator('#discussion .discussionReply').last()
    await proposal.and(page.locator('[data-current-plan]')).waitFor()
    assert.match(await proposal.innerText(),/优化首页组件样式/)
    assert.match(await proposal.innerText(),/test-model/i)
    assert.doesNotMatch(await proposal.innerText(),/分工依据|:::fugue/)
    await sendPlan('查看执行详情')
    assert.match(await proposal.innerText(),/test-model/i)
    assert.match(await proposal.innerText(),/second-model/)
    assert.match(await proposal.innerText(),/独立复核/)
    assert.equal(await page.locator('.goalDraft').count(),0)
    assert.equal(savedPlan(),original)
    await shoot('goal-preview')
    if (!await page.locator('#usageEntry').isVisible()) await page.locator('#showSidebar').click()
    const beforeUsage = probes()
    await page.locator('#usageEntry').hover()
    await page.locator('#quotaPeek:popover-open').waitFor()
    await shoot('sidebar-peek')
    await page.locator('#usageEntry').click()
    await page.locator('#usagePage :is(.accCard,.cliSummaryCard)').first().waitFor()
    assert.match(await page.locator('#usagePage').innerText(),/83%/)
    await shoot('usage')
    await page.click('[data-tab=stats]')
    await page.locator('.usageDetails .usageChoices button').nth(1).click()
    await page.locator('.projectUsage > details > summary').first().click()
    await page.locator('.taskUsage > details > summary').first().click()
    await page.locator('.taskModel').first().waitFor()
    assert.match(await page.locator('.projectUsage').innerText(),/横向滚动/)
    await shoot('goal-usage')
    await page.locator('#usagePage .prefsTab').first().click()
    const skillsBtn = page.locator('#usagePage .accFootBtn').filter({ hasText: '技能' }).first()
    if (await skillsBtn.count()) {
      await skillsBtn.click()
      await page.locator('#usagePage dialog.skillsDialog[open]').waitFor()
      await shoot('usage-account')
      await page.locator('#usagePage .skillsDialog .skillsModalActions button').last().click()
    } else {
      await shoot('usage-account')
    }
    if(process.platform==='win32')assert.equal(probes(),beforeUsage,'进入额度详情不应启动 CLI')
    await page.locator('.usageBack').click()
    await page.click('#settingsToggle')
    await page.click('#preferences [data-tab=routing]')
    await page.locator('#settingsReserve').waitFor()
    await page.locator('#settingsReserve').selectOption('10')
    await page.locator('.prefsFold:has(.routingPrefs) > summary').click()
    for(const [id,key,value] of [['settingsMaxSubtasks','maxSubtasks',4],['settingsSubtaskTokens','subtaskTokens',50000]]){
      const saved = page.waitForResponse(res=>res.url().endsWith('/planning-policy') && res.request().postDataJSON()?.[key]===value)
      await page.locator('#'+id).selectOption(String(value))
      assert((await saved).ok())
      assert.equal(JSON.parse(fs.readFileSync(path.join(home,'scheduling.json'),'utf8'))[root][key],value)
    }
    await page.locator('#settingsBack').click()
    const pendingCard=page.locator('.goalCardRow').filter({hasText:'优化首页体验'}).first()
    await proposal.and(page.locator('[data-current-plan]')).waitFor()
    assert.equal(await pendingCard.count(),0)
    const manage=async()=>{
      await page.click('#taskListToggle')
      await page.locator('#sideTaskPane .taskPaneRow').first().waitFor()
      await page.getByRole('button',{name:'完整任务管理'}).click()
    }
    await sendPlan('保存为待办')
    await manage()
    await pendingCard.waitFor()
    assert.equal(await pendingCard.locator('.goalModelChip').count(),2)
    await pendingCard.locator('.goalModelChip').first().click()
    await page.locator('.cardModelDetails:popover-open').waitFor({timeout:3000})
    assert.equal(await page.locator('.cardModelDetails strong').count(),2)
    await page.keyboard.press('Escape')
    await page.mouse.move(1,1)
    await page.evaluate(()=>document.activeElement.blur())
    await shoot('models-card')
    if(process.env.FUGUE_JOURNEY_DIR)await pendingCard.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'pending-models.png')})
    await page.setViewportSize({width:390,height:740})
    assert.equal(await pendingCard.locator('.goalModelChip:visible').count(),1)
    await pendingCard.locator('.cardModelMore:visible').first().click({timeout:3000})
    await page.keyboard.press('Escape')
    await page.setViewportSize({width:1190,height:850})
    assert.equal(await page.locator('.goalCardRow').filter({hasText:'优化首页体验'}).count(),1)
    assert.equal(await pendingCard.locator('.goalPending').innerText(),'待开始')
    assert.equal(await page.locator('.resumeGoalBar').count(),0)
    await page.reload()
    await manage()
    await pendingCard.locator('.goalCaption').click()
    await proposal.and(page.locator('[data-current-plan]')).waitFor()
    assert.match(await proposal.innerText(),/检查首页现有布局/)
    await page.setViewportSize({width:390,height:740})
    await shoot('goal-narrow')
    assert(await page.locator('#discussion .discussionFeed').evaluate(el=>el.scrollWidth <= el.clientWidth+1))
    await page.setViewportSize({width:1190,height:850})
    assert.equal(JSON.parse(fs.readFileSync(path.join(home,'scheduling.json'),'utf8'))[root].reserve,10)
    await sendPlan('确认执行')
    await page.locator('.conversationTask[title=查看任务]').last().click()
    await page.locator('#taskTabList .taskTab.active').waitFor({timeout:25000})
    await page.locator('#taskStage .stepRail').waitFor({timeout:25000}).catch(async e=>{
      await shoot('goal-failure')
      console.error(errors, (await page.innerText('body')).slice(-450))
      throw e
    })
    assert.equal(await page.locator('#inbox:visible').count(),0)
    assert.equal(await page.locator('#taskStage .stageLine:visible').count(),0)
    assert.equal(await page.locator('#panel.activeBatch').count(),1)
    assert.equal(await page.locator('#runPlan:visible,#pausePlan:visible').count(),0)
    await page.locator('#panel .waitingThought:visible').first().waitFor({timeout:5000})
    await shoot('active-panel')
    const offsets=await page.evaluate(()=>{
      const flow=document.querySelector('#taskStage .flowBody')
      return [document.documentElement.scrollHeight-innerHeight,flow.closest('.workArea').getBoundingClientRect().right-flow.getBoundingClientRect().right]
    })
    console.log('Task scroll offsets',offsets)
    assert(offsets.every(v=>Math.abs(v)<=1))
    await page.locator('#panel.activeBatch').waitFor({state:'hidden',timeout:30000})
    assert.equal(await page.locator('#panel .goalProof, #panel .processFold').count(),0)
    assert.equal(await page.locator('#panel .liveProcessHead,#panel .livePulseDot').count(),0)
    const summary = page.locator('#panel .processTimeline .toolList > summary').filter({hasText:/已编辑 1 个文件、运行(?: 2 条)?命令/}).first()
    await summary.waitFor({state:'attached',timeout:5000})
    const earlier=summary.locator('xpath=ancestor::details[contains(@class,"earlierProcess") and not(@open)]/summary')
    if(await earlier.count())await earlier.click()
    await summary.waitFor({timeout:5000})
    const centers=await summary.evaluate(row=>Array.from(row.children,child=>{
      const box=child.getBoundingClientRect()
      return box.top+box.height/2
    }))
    assert.equal(centers.length,3)
    assert.ok(Math.max(...centers)-Math.min(...centers)<0.5)
    await shoot('activity')
    assert.equal(await summary.locator('.ui-failed').count(),0)
    await summary.click()
    await page.locator('#panel .toolBranch:visible').first().waitFor()
    await page.locator('#panel .toolBranch:visible .toolItem.failed summary .ui-failed').first().waitFor()
    await shoot('goal-tools')
    await summary.click()
    await shoot('goal-result')
    await page.evaluate(async()=>{
      const {flowView}=await import('/flow.js')
      const el=(tag,text='',cls='')=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e}
      const view=flowView({el})
      const host=el('div','','runOutput')
      document.querySelector('#panel .flowBody').append(host)
      const turn={index:0,agent:'codex',user:'请帮我打包',time:Date.now(),partial:'第一行'}
      const run={steps:1,status:'running',index:0,stages:[{agent:'codex'}],turns:[turn]}
      const paint=()=>view.paint(host,run,[],true,false,'')
      paint()
      const stamp=host.querySelector('.sentActions time')
      if(!stamp?.title.includes(':')||!host.querySelector('.sentActions [aria-label=复制消息]'))throw Error('缺少消息操作')
      const first=host.querySelector('p'), pos=first.getBoundingClientRect()
      for(const text of ['第一行\n\n第二段','第一行\n\n第二段\n\n第三段','第一行\n\n第二段\n\n第三段继续']){
        turn.partial=text
        paint()
        const after=host.querySelector('p').getBoundingClientRect()
        if(!first.isConnected||pos.x!==after.x||pos.y!==after.y||host.querySelector('.prose').textContent.replaceAll('\n','')!==text.replaceAll('\n','')) throw Error('流式段落更新异常 '+host.innerText)
      }
      turn.partial='~~~js\n'+'console.log(123)\n'.repeat(70)+'~~~'
      paint()
      const pre=host.querySelector('pre')
      if(!pre||pre.scrollHeight>pre.clientHeight+2||document.documentElement.scrollHeight>innerHeight)throw Error('代码滚动区异常')
      host.id='messageFixture'
    })
    const sent=page.locator('#messageFixture .sentMessage')
    // The appended tall message can trigger a pending follow-to-bottom scroll.
    // Reacquire the real bubble on screen if it moves away from the pointer.
    for(let attempt=0;attempt<3;attempt++){
      await sent.evaluate(n=>n.scrollIntoView({block:'center',behavior:'instant'}))
      await sent.locator('.userNote').hover()
      try {
        await page.waitForFunction(()=>{
          const actions=document.querySelector('#messageFixture .sentActions')
          return actions?.closest('.sentMessage').matches(':hover') && getComputedStyle(actions).opacity==='1'
        },null,{timeout:3000})
        break
      }catch(error){
        if(attempt===2||error.name!=='TimeoutError')throw error
      }
    }
    await sent.locator('time').hover()
    assert.match(await sent.locator('time').getAttribute('title'),/\d{4}.+\d{2}:\d{2}:\d{2}/)
    await shoot('message52')
    await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async text=>{window.testSentText=text}}))
    await sent.locator('button[aria-label="复制消息"]').click()
    assert.equal(await page.evaluate(()=>{delete navigator.clipboard.writeText;return window.testSentText}),'请帮我打包')
    await sent.locator('[aria-label=已复制]').waitFor({timeout:1200})
    await page.locator('#messageFixture').evaluate(el=>el.remove())
    assert.equal(await page.locator('.taskStageActions .uiMenu').count(),0)
    assert.match(await page.locator('.usageMeterPill').innerText(),/ tok$/)
    assert.match(await page.locator('.usageMeterPill').getAttribute('title'),/缓存命中 \d+(?:\.\d+)?%/)
    await page.locator('.ctxMeterBtn').click()
    await page.locator('.ctxPopMeta').filter({hasText:'本次缓存命中 99%'}).waitFor()
    assert.equal(await page.locator('.ctxCompactPrimary').evaluate(b=>getComputedStyle(b).fontWeight),'600')
    await page.keyboard.press('Escape')
    await page.locator('.usageMeterPill').click({timeout:5000})
    const metrics=page.locator('.metricsPane')
    await metrics.locator('.taskModel').first().waitFor({timeout:5000})
    assert.match(await metrics.innerText(),/11,955/)
    assert.equal(await metrics.locator('.metricsModels .metricsSectionTitle').count(),0)
    assert.equal(await metrics.locator('.taskModel').count(),3)
    assert.match(await metrics.locator('.taskModel').filter({hasText:'（规划）'}).innerText(),/9,955/)
    assert.doesNotMatch(await metrics.innerText(),/其中规划/)
    assert.equal(await metrics.locator('.metricsStepMeta').first().locator('span').count(),1)
    const why=metrics.locator('.metricsStepMeta .metricReason').first()
    await why.click()
    await metrics.locator('.metricExplanation:visible').first().waitFor({timeout:2000})
    await why.click()
    await metrics.locator('.metricExplanation:visible').first().waitFor({state:'hidden'})
    assert.equal(await why.getAttribute('aria-expanded'),'false')
    if(process.env.FUGUE_JOURNEY_DIR){
      // Polling replaces the metrics panel, so capture its viewport region without holding a stale node.
      if(!await metrics.isVisible())await page.locator('.usageMeterPill').click()
      await metrics.waitFor({state:'visible'})
      const clip=await metrics.boundingBox()
      assert(clip&&clip.width>0&&clip.height>0)
      await page.screenshot({clip,path:path.join(process.env.FUGUE_JOURNEY_DIR,'metrics.png'),timeout:30000})
    }
    await page.locator('.usageMeterPill').click()
    const theme=await page.locator('html').getAttribute('data-theme')
    await page.evaluate(()=>document.documentElement.dataset.theme='dark')
    await page.waitForTimeout(300)
    await shoot('goal-result-dark')
    await page.evaluate(t=>{if(t)document.documentElement.dataset.theme=t;else delete document.documentElement.dataset.theme},theme)
    assert.equal(await page.locator('#taskStage .batchReport').count(),0)
    // Two work steps and the independent acceptance review must all finish.
    assert.equal(await page.locator('#taskStage .stepPill .workTabDot[data-state=done]').count(),3)
    assert.equal(await page.locator('#taskStage .stepPill .agentMark').count(),0)
    const stepRail=page.locator('#taskStage .stepRail')
    assert.ok((await stepRail.boundingBox()).height<=31)
    await stepRail.locator('[data-step=all]').focus()
    await page.keyboard.press('ArrowRight')
    await stepRail.locator('[data-step="0"][aria-selected=true]').waitFor()
    await page.keyboard.press('Home')
    await stepRail.locator('[data-step=all][aria-selected=true]').waitFor()
    await manage()
    await page.locator('.batchConfirm').waitFor()
    assert.equal(await page.locator('.batchConfirm').count(),1)
    const groupCard=page.locator('.goalCardRow:has(.batchConfirm)')
    await groupCard.locator('.goalCardMeta').waitFor()
    assert.equal(await page.locator('.stepDelivered').count(),0)
    await groupCard.locator('.branchMarker[aria-expanded=false]').click()
    await page.locator('.stepDelivered').first().waitFor()
    if(process.env.FUGUE_JOURNEY_DIR){
      const first=await groupCard.boundingBox(),end=await page.locator('.goalTaskRow').last().boundingBox()
      await page.screenshot({clip:{x:first.x,y:first.y,width:first.width,height:end.y+end.height-first.y},path:path.join(process.env.FUGUE_JOURNEY_DIR,'goal-expanded.png')})
    }
    assert.equal(await page.locator('.stepDelivered').count(),3)
    assert.equal(await page.locator('.stepDelivered .ui-passed').count(),3)
    await page.locator('#taskTabList .taskTab:not([data-run-id^="draft-"]) .workTabBtn').first().click()
    await page.locator('.changeReviewBtn').waitFor()
    const toggleChanges = page.locator('.deliverySlot .changeUndoBtn')
    await toggleChanges.filter({hasText:'撤销'}).click()
    assert.equal(await page.locator('dialog[open]').count(),0)
    await toggleChanges.filter({hasText:'恢复'}).click({timeout:10000})
    await toggleChanges.filter({hasText:'撤销'}).waitFor({timeout:10000})
    assert.equal(await page.locator('.drawerExecution + .deliverySlot .changeReviewBtn').count(),1)
    assert.equal(await page.locator('.drawerExecution + .deliverySlot .changeIndepReviewBtn').count(),1)
    assert.equal(await page.locator('.drawerFollowup .quotaRingBtn svg').count(),1)
    assert.ok(await page.locator('.drawerFollowup .flowModel > svg').count()>=1)
    await page.locator('.changeReviewBtn').click()
    await page.locator('#sideReviewPane .reviewRailItem').first().waitFor()
    await page.locator('#sideReviewPane .reviewDiffFileHead').waitFor()
    const scope = page.locator('#sideReviewPane .reviewTopBar .changeScope')
    await scope.waitFor({timeout:3000})
    assert.equal(await scope.locator('svg').count(),1)
    assert.equal(await scope.evaluate(n=>getComputedStyle(n,'::after').content),'none')
    assert.equal((await scope.boundingBox()).height,(await page.locator('#sideReviewPane .reviewTurnContext').boundingBox()).height)
    await scope.click()
    const menu=page.locator('#sideReviewPane .changeScopeOptions')
    await menu.waitFor()
    const entries=menu.locator('.historyList .historyEntry')
    assert.ok(await entries.count()>=2)
    assert.ok(await menu.locator('.historyAdded').count()>0)
    const bounds=await page.locator('#sideReviewPane').boundingBox()
    const box=await menu.boundingBox()
    assert.ok(box.x>=bounds.x && box.x+box.width<=bounds.x+bounds.width+1)
    if(process.env.FUGUE_JOURNEY_DIR)await menu.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'review-history.png')})
    const narrow = await page.addStyleTag({content:'#sideReviewPane{max-width:270px!important;min-width:0!important}'})
    await page.waitForFunction(()=>{
      const panel=document.querySelector('#sideReviewPane').getBoundingClientRect()
      const menu=document.querySelector('#sideReviewPane .changeScopeOptions').getBoundingClientRect()
      return panel.width<=271 && menu.x>=panel.x && menu.right<=panel.right+1
    },null,{timeout:4000})
    await narrow.evaluate(el=>el.remove())
    const name=await entries.first().locator('strong').innerText()
    await entries.first().click()
    await scope.filter({hasText:name}).waitFor({timeout:4000})
    await scope.click()
    await menu.getByText('全部变更',{exact:true}).click()
    await scope.filter({hasText:'全部变更'}).waitFor({timeout:4000})
    await page.locator('#close').click()
    await click('确认合并')
    await page.locator('#taskStage .runState.merged').waitFor()
    await page.locator('#taskTabList .taskTab[data-run-id^="draft-"] .workTabBtn').first().click()
    await page.locator('#quotaRingBtn').waitFor()
    await page.click('#taskListToggle')
    await page.locator('#sideTaskPane .taskPaneRow[data-group=done] .ui-taskDone').first().waitFor()
    assert.equal(await page.locator('#sideTaskPane .taskLane').count(),0)
    await page.mouse.move(2,2)
    await page.waitForTimeout(200)
    await shoot('completed-panel')
    await page.getByRole('button',{name:'完整任务管理'}).click()
    await page.locator('.compactGoal[data-status=merged] .fold .ui-passed:visible').first().waitFor()
    assert.equal(await page.locator('#runPlan:visible').filter({ hasText: '查看结果' }).count(), 0)
    await page.locator('.goalCardRow').first().hover()
    if (process.env.FUGUE_JOURNEY_DIR) await page.locator('.goalCardRow').first().screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'card-actions.png')})
    await page.locator('.goalCardRow .goalArchiveAction').first().click()
    const archiveFilter = page.locator('#taskFilterBar .taskFilterPill').filter({ hasText: '已归档' })
    if(await archiveFilter.isVisible()) await archiveFilter.click()
    await page.locator('#outline .goalCardRow').first().waitFor()
    await page.locator('.archiveView .taskSelect').waitFor()
    assert.equal(await page.locator('#outline .row:visible').count(),1)
    await shoot('archive-list')
    await page.locator('.archiveView .taskSelect').click()
    await page.locator('.archiveSearch').fill('zzzzzz')
    assert.equal(await page.locator('#outline .goalCardRow').count(),0)
    await page.locator('.archiveSearch').fill('')
    await page.locator('.archivePick').first().check()
    assert.ok(await page.locator('.taskControls [aria-label="恢复"]').isEnabled())
    await shoot('archive-select')
    await page.locator('.taskControls [aria-label="取消"]').click()
    await page.locator('.goalCardRow').first().hover()
    await page.locator('.goalCardRow .goalArchiveAction').first().click()
    await shoot('goal-merged')
    await page.locator('#projectList .recentTask').first().waitFor()
    await page.locator('#sideNew').click()
    await page.fill('#quick','保留这条草稿')
    await page.click('#projectSearch')
    await page.locator('#quickSearchDialog[open]').waitFor()
    await page.fill('#quickSearchDialog .qsInput','优化首页体验')
    await page.locator('#quickSearchDialog .qsRow[data-kind="task"]').first().click()
    await page.locator('#taskStage:visible').waitFor()
    await page.locator('#taskTabList .taskTab.active').waitFor()
    await page.locator('#panel .drawerFollowup .quotaRingBtn').waitFor()
    await page.locator('.sideRecents .recentTask[data-run]').first().waitFor({state:'visible'})
    await shoot('sidebar-selected')
    await page.click('#sideNew')
    assert.equal(await page.inputValue('#quick'),'保留这条草稿')
    await page.fill('#quick','')
    assert(await page.locator('#starterTools').isHidden())
    assert(await page.locator('#controlPolicy').isVisible())
    assert(await page.locator('#quickMode').isVisible())
    await page.click('#quickMode')
    await page.locator('#attachMenu:popover-open .attachOption').first().waitFor()
    const menuRect = await page.locator('#attachMenu').boundingBox()
    assert(menuRect && menuRect.x > 100 && menuRect.y > 100, 'Overview + menu should anchor to composer, not top-left')
    await page.keyboard.press('Escape')
    await page.locator('#projectSearch').click()
    await page.locator('#quickSearchDialog[open]').waitFor()
    await page.fill('#quickSearchDialog .qsInput','review-fixture')
    await page.locator('#quickSearchDialog .qsRow[data-kind="file"]').filter({hasText:'review-fixture.js'}).first().waitFor()
    await page.locator('#quickSearchDialog .qsInput').press('Escape')
    await page.locator('body.hubView .projectRow[aria-current] .projectLabel').click()
    await page.locator('#openProjectMainAgent:visible').waitFor()
    await page.locator('#newTaskTab:visible').click()
    await page.locator('#draftTaskStage:visible').waitFor()
    await page.locator('#inbox:visible').waitFor()
    const permBox = await page.locator('#permissionTrigger').boundingBox()
    const sendBox = await page.locator('#inbox .send').boundingBox()
    assert(permBox && sendBox && permBox.x + permBox.width <= sendBox.x + 1, 'permissionTrigger must stay left of send button')
    await page.locator('#taskTabList .taskTab.active .workTabClose').click()
    await page.locator('.sideRecents .recentTask').first().waitFor()
    await page.locator('.sideProject .projectRow .projectLabel').first().click()
    assert.equal(await page.locator('.sideRecents').count(),0)
    await page.locator('.sideProject .projectRow .projectLabel').first().click()
    await page.locator('.sideRecents .recentTask').first().waitFor()
    await shoot('sidebar-recent')
    await page.locator('.sideProject .projectRow .projectLabel').first().click()
    await page.locator('.sideProject .projectRow .projectLabel').first().click()
    await page.locator('.sideRecents .recentTask[data-run]').first().waitFor()
    await shoot('sidebar-states')
    await page.locator('#toolsToggle').click()
    await page.locator('#sideTabBar [aria-selected="true"]').first().waitFor()
    await page.click('#newSideTab')
    await page.click('[data-open-tab="files"]')
    await page.locator('#sideTabBar [data-side-tab="files"][aria-selected="true"]').waitFor()
    await page.locator('#fileTree').waitFor()
    await page.click('#newSideTab')
    await page.click('[data-open-tab="git"]')
    await page.locator('#sideGitPane .gitHistoryToggle').click()
    await page.locator('#sideGitPane .gitCommitRow').first().waitFor()
    await page.locator('#sideGitPane .gitCommitRow').first().click()
    await page.locator('#sideGitPane .gitCommitMetaCard').waitFor()
    await page.locator('#close').click()
    if(!await page.locator('#quick').isVisible())await page.locator('#newTaskTab').click()
    await page.locator('#quick').click()
    await page.locator('#quick').fill('@')
    await page.locator('#contextMentionMenu .ctxMenuOption').first().waitFor()
    assert.equal(await page.locator('#contextMentionMenu .active').count(),0)
    await page.locator('#quick').press('Enter')
    assert.equal(await page.locator('#taskRefStrip .taskRefChip').count(),0)
    assert.equal(await page.locator('#quick').inputValue(),'@')
    await page.locator('#quick').press('ArrowDown')
    assert.equal(await page.locator('#contextMentionMenu .active').count(),1)
    await page.locator('#quick').press('Enter')
    await page.locator('#taskRefStrip .taskRefChip').first().waitFor()
    await page.locator('#taskRefStrip .taskRefChip').first().click()
    await page.locator('#quickMode').click()
    await page.locator('#attachMenu').getByText('引用任务成果',{exact:true}).click()
    const picker = page.locator('#attachMenu .resultPicker')
    await picker.locator('.attachFlyoutItem').first().waitFor()
    assert(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    if(process.env.FUGUE_JOURNEY_DIR)await picker.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'results.png')})
    await picker.getByLabel('返回添加菜单').click()
    await page.keyboard.press('Escape')
    await openProjectCommand(page,'/activity')
    await page.locator('.activityCard').first().waitFor()
    await page.keyboard.press('Escape')
    if(await page.locator('#consoleTab:visible').count())await page.click('#consoleTab')
    await page.locator('#starterProject').waitFor({state:'hidden'})
    await manage()
    assert.equal(await page.locator('.goalCardRow[data-status=merged] .criteriaFold').count(),0)
    assert.equal(await page.locator('#outline .goalAcceptance').count(),0)
    await page.locator('.goalCardRow[data-status=merged] .goalDelivered').first().click()
    const replyBar = page.locator('#taskStage .answerActions:visible').last()
    await replyBar.getByLabel('交接新任务').waitFor()
    assert.equal(await replyBar.locator(':scope > button').count(), 3)
    await replyBar.getByLabel('更多').click()
    assert.equal(await page.locator('#taskStage .uiPopup:popover-open button').allTextContents().then(x=>x.join('')), '运行日志')
    await page.locator('#taskStage .uiPopup:popover-open button').click()
    const logs = page.locator('dialog[open] .drawerInspectWrap')
    await logs.locator('.inspectPre:visible').waitFor({timeout:5000})
    await page.waitForFunction(()=>!document.querySelector('.inspectPre')?.textContent.includes('正在读取日志'))
    assert.doesNotMatch(await logs.locator('.inspectPre:visible').innerText(), /读取日志失败|^item[/.]completed$/m)
    const field=logs.getByRole('searchbox')
    await field.focus()
    assert.equal(await field.evaluate(n=>getComputedStyle(n).outlineStyle),'none')
    assert.equal(await logs.locator('.logSearch').evaluate(n=>n.offsetHeight),32)
    await logs.evaluate(n=>Promise.all(n.closest('dialog').getAnimations().map(a=>a.finished)))
    await shoot('log-compact')
    assert.doesNotMatch(await logs.locator('.deliveryChecks').allTextContents().then(rows=>rows.join('')), /验收标准|390px.*无横向滚动/)
    for (const mode of ['dark','light']) {
      await page.evaluate(m => document.documentElement.dataset.theme=m, mode)
      assert(await logs.evaluate(node => {
        const pane = node.querySelector('pre:not([hidden])')
        const rect = pane.getBoundingClientRect()
        return rect.width > 0 && rect.bottom <= innerHeight && node.scrollWidth <= node.clientWidth + 1
      }))
    }
    await page.evaluate(t=>{if(t)document.documentElement.dataset.theme=t;else delete document.documentElement.dataset.theme},theme)
    assert.equal(await logs.locator('.inspectTab').count(),0)
    await logs.getByRole('button',{name:'原始格式'}).click()
    await logs.getByRole('button',{name:'仅错误'}).click()
    await logs.getByRole('searchbox').fill('definitely-missing-log-123')
    assert.match(await logs.locator('.inspectPre').innerText(),/未找到|暂无/)
    await shoot('log-search')
    await page.keyboard.press('Escape')
    assert.equal(await logs.getByRole('searchbox').inputValue(),'')
    await page.keyboard.press('Escape')
    await logs.waitFor({state:'hidden'})
    await shoot('restored-task')
    assert.equal(await page.locator('#panel .executionContext, #panel .executionPrompt, #panel .deliveryChecks').count(),0)
    assert.doesNotMatch(await page.locator('#panel .flowBody').innerText(),/参考资料 ·|验收标准 \d+ 项|核对验收标准/)
    await page.locator('#panel .ctxMeterBtn').click()
    await page.locator('#contextPopover .showInput').click()
    await page.getByLabel(/复制(?:模型|脱敏)输入/).waitFor()
    await page.keyboard.press('Escape')
    const promptField = page.locator('#taskStage .followupInput')
    const sourceId=await page.locator('.taskTab.active').getAttribute('data-run-id')
    if(await promptField.isVisible())await promptField.fill('暂存的追问')
    await replyBar.getByLabel('交接新任务').click()
    await promptField.fill('取消测试')
    await page.locator('.handoffChip button').click()
    if(await promptField.isVisible())assert.equal(await promptField.inputValue(),'暂存的追问')
    await replyBar.getByLabel('交接新任务').click()
    await page.locator('.handoffChip:visible').waitFor()
    await promptField.fill('检查当前结果')
    const otherTab=page.locator('#taskTabList .taskTab:not([data-run-id="'+sourceId+'"]) .workTabBtn').first()
    if(await otherTab.count())await otherTab.click()
    else await page.locator('#newTaskTab').click()
    await page.locator('.taskTab[data-run-id="'+sourceId+'"] .workTabBtn').click()
    await page.locator('.handoffChip:visible').waitFor()
    assert.equal(await promptField.inputValue(),'检查当前结果')
    await shoot('handoff-ready',page.locator('.drawerFollowup'))
    await page.route('**/discussion',route=>route.fulfill({status:409,json:{error:'模拟失败'}}),{times:1})
    await promptField.press('Enter')
    await page.locator('.followupInput:enabled').waitFor()
    assert.equal(await promptField.inputValue(),'检查当前结果')
    await promptField.press('Enter')
    await proposal.and(page.locator('[data-current-plan]')).waitFor()
    await sendPlan('确认执行')
    await page.locator('.conversationTask[title=查看任务]').last().click()
    await page.locator('.handoffSource:visible').waitFor({timeout:10000}).catch(async e=>{console.log(errors,(await page.locator('body').innerText()).slice(-400));throw e})
    assert.equal(await page.locator('.goalDraft:visible').count(),0)
    assert.notEqual(await page.locator('.taskTab.active').getAttribute('data-run-id'),sourceId)
    await page.locator('.taskTab.active .workTabClose').click()
    await page.locator('.taskTab.active[data-run-id="'+sourceId+'"]').waitFor()
    const planDisk = fs.readFileSync(path.join(root,'PLAN.md'),'utf8')
    const planSidecar = fs.readFileSync(path.join(root,'.agent-runs','plan-meta.json'),'utf8')
    assert.match(planDisk, /<!-- id:[a-f0-9]{8} -->/)
    assert.match(planSidecar, /status:merged/)
    assert.deepEqual(errors, [])
    console.log('Goals passed')
  } else if (process.argv.includes('--workspace')) {
    const click = name => page.getByRole('button', {name, exact: true}).click()
    await page.setViewportSize({width: 1040, height: 800})

    await openProjectPrefs(page)
    await page.locator('#projectAgent').click()
    const switcher = page.locator('.switchProvider')
    assert(await switcher.evaluate(b => b.scrollHeight <= b.clientHeight))
    await switcher.click()
    await page.locator('#agentMention .switchProvider').click()
    await click('添加账号')
    await page.getByLabel('账号名称').fill('工作')
    await page.getByLabel('配置目录').fill(codexHome)
    await click('添加并在此项目使用')
    await page.locator('#consoleTab').click()
    await page.locator('#projectAgent').filter({hasText: '工作'}).waitFor({state:'attached'})
    await page.locator('#quick').focus()
    await page.locator('#chooseModel[title*="工作"]').waitFor()
    fs.writeFileSync(path.join(root, 'source-local.js'), 'hello')
    await page.locator('#quick').fill('检查本地文件并整理下一步工作建议，先列出可改进的问题')
    await click('派发任务')
    await page.locator('.snapshotFiles').waitFor()
    assert.match(await page.locator('.snapshotFiles').textContent(), /source-local.js/)
    await click('使用本地快照')
    await page.locator('aside .runState').waitFor()
    await page.getByRole('button', {name:'确认合并',exact:true}).waitFor()
    const runDir = path.join(root,'.agent-runs','worktrees')
    assert.equal(fs.readFileSync(path.join(runDir,fs.readdirSync(runDir)[0],'source-local.js'),'utf8'), 'hello')
    assert.match(fs.readFileSync(path.join(root,'PLAN.md'),'utf8'), /@codex-[0-9a-f]+/)
    if (process.env.FUGUE_JOURNEY_DIR)
      await page.screenshot({path:path.join(process.env.FUGUE_JOURNEY_DIR,'workspace.png')})
    assert.deepEqual(errors, [])
    console.log('Workspace profiles and local snapshot passed')
  } else if (process.argv.includes('--flow')) await checkFlow(page, errors)
  else if (overviewTest) await checkAuto(page, errors)
  else if (process.argv.includes('--editing')) await checkEditing(page, errors)
  else {
    if (process.env.FUGUE_SCREENSHOT)
      await page.screenshot({ path: process.env.FUGUE_SCREENSHOT })
    assert(!(await fields.first().evaluate((f) => f.readOnly)))
    const pairedActions = page
      .locator('.row[data-kind=group]')
      .filter({
        has: page.getByRole('button', { name: '添加子任务' }),
      })
      .filter({ has: page.getByRole('button', { name: /按顺序运行/ }) })
      .first()
    const [addBounds, runBounds] = await Promise.all([
      pairedActions.getByRole('button', { name: '添加子任务' }).boundingBox(),
      pairedActions.getByRole('button', { name: /按顺序运行/ }).boundingBox(),
    ])
    assert.equal(addBounds.y, runBounds.y)
    assert.equal(addBounds.height, runBounds.height)
    const sample = page.locator('[data-kind=task] .nodeField').first()
    await page.locator('[data-kind=task] .fold').first().click()
    assert(await sample.evaluate(f=>document.activeElement===f))
    assert(!await page.locator('aside').isVisible())
    await sample.click()
    assert.equal(await sample.evaluate((f) => f.readOnly), false)
    const prior = await sample.inputValue()
    await sample.fill(prior + ' 单行修改')
    await page.waitForFunction(
      () => document.querySelector('#saveLabel').textContent === '已保存',
    )
    assert.match(
      fs.readFileSync(path.join(root, 'PLAN.md'), 'utf8'),
      /单行修改/,
    )
    const savedPlan = () => fs.readFileSync(path.join(root, 'PLAN.md'), 'utf8')
    const openQuickRun = async () => {
      if (!(await page.locator('#quick').isVisible()))
        await page.locator('#quick').focus()
    }
    const previousCount = await fields.count()
    await page.locator('#jumpGroups').click()
    await page
      .getByRole('navigation', { name: '分组目录' })
      .getByRole('button', { name: '开发与审阅' })
      .click()
    assert.equal(await fields.count(), previousCount)
    assert.equal(await page.locator(':focus').inputValue(), '开发与审阅')
    assert.equal(await page.locator('#outlineActions').count(),0)
    const document = page.getByRole('textbox', { name: '编辑整篇大纲' })
    await page.locator('#editPlan').click()
    const firstDraft = await document.inputValue()
    assert.match(firstDraft, /## 准备工作\n> 每次修改/)
    const originalDocument = savedPlan()
    await document.press('Control+End')
    await page.keyboard.insertText(
      '\n\n## 批量需求\n写实现方案\n> 先检查约束\n',
    )
    await page.keyboard.insertText('@codex')
    await page.getByRole('option', { name: '测试模型', exact: true }).click()
    await page.keyboard.insertText('检查批量保存')
    assert.equal(await page.locator('#planModel').innerText(), 'test-model')
    assert.equal(savedPlan(), originalDocument)
    if (process.env.FUGUE_PLAN_SCREENSHOT)
      await page.screenshot({ path: process.env.FUGUE_PLAN_SCREENSHOT })
    await document.press('Control+s')
    await page.waitForFunction(
      () => document.querySelector('#saveLabel').textContent === '已保存',
    )
    assert.match(
      savedPlan(),
      /- 批量需求.*\n  - 写实现方案.*\n  - 先检查约束.*\n  - @codex:test-model 检查批量保存/,
    )
    const original = savedPlan()
    await page
      .locator('[data-kind=group]')
      .first()
      .getByRole('button', { name: '添加子任务', exact: true })
      .click()
    await page.keyboard.insertText('取消的子任务')
    assert.equal(savedPlan(), original)
    await page.keyboard.press('Escape')
    assert.equal(savedPlan(), original)
    await page
      .locator('[data-kind=group]')
      .first()
      .getByRole('button', { name: '添加子任务', exact: true })
      .click()
    await page.keyboard.insertText('@codex')
    await page.getByRole('option', { name: '备用模型', exact: true }).click()
    await page.keyboard.insertText('就地写入的子任务')
    assert.equal(
      await page.locator('.row:focus-within').getAttribute('data-kind'),
      'task',
    )
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await page.waitForFunction(
      () => document.querySelector('#saveLabel').textContent === '已保存',
    )
    assert.match(savedPlan(), /\n  - @codex:second-model 就地写入的子任务/)

    const constraint = page.locator('[data-kind=constraint] textarea').first()
    assert.doesNotMatch(await constraint.inputValue(), /^约束[：:]/)
    await constraint.press('End')
    await page.keyboard.insertText(' @codex')
    await page.getByRole('option', { name: /^测试模型(?: 上次)?$/ }).click()
    assert.doesNotMatch(await constraint.inputValue(), /@codex/)
    assert.equal(
      await page.locator('.row:focus-within textarea').inputValue(),
      '',
    )
    await page.keyboard.press('Escape')
    await fields.first().press('End')
    await fields.first().press('Enter')
    await page.keyboard.insertText('直接输入的任务')
    await page.keyboard.press('Tab')
    const currentRow = page.locator('.row:focus-within')
    await page.keyboard.press('Shift+Tab')
    assert.equal(
      await currentRow.evaluate((row) => row.style.getPropertyValue('--depth')),
      '0',
    )
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    const settingsRow = page.locator('.row[data-kind=group]').first()
    assert.equal(await settingsRow.getByLabel('切换执行方式').count(),0)
    await page.waitForFunction(
      () => document.querySelector('#saveLabel').textContent === '已保存',
    )
    assert.match(savedPlan(), /  - 直接输入的任务/)
    assert.match(savedPlan(), /开发与审阅 <!-- pipeline:sequential/)
    await page.reload()
    await fields.first().waitFor()
    assert(
      await fields.evaluateAll((list) =>
        list.some((f) => f.value === '直接输入的任务'),
      ),
    )
    if (!await page.locator('#import').isVisible()) await page.locator('#toolsToggle').click()
    await page.getByRole('button', { name: '历史对话', exact: true }).click()
    await page.locator('.sessionRow').first().waitFor()
    assert.equal(await page.locator('.sessionRow').count(), 5)
    assert.equal(
      await page.getByText('不应混入当前项目', { exact: true }).count(),
      0,
    )
    if (process.env.FUGUE_IMPORT_SCREENSHOT)
      await page
        .locator('aside')
        .screenshot({ path: process.env.FUGUE_IMPORT_SCREENSHOT })
    await page.locator('.historyTabs').getByText('Codex',{exact:true}).click()
    await page.locator('.sessionCopy').first().click()
    await page.getByRole('button',{name:'接着做',exact:true}).waitFor()
    await page.getByRole('button',{name:'返回',exact:true}).click()
    await page.locator('.historyTabs').getByText('全部',{exact:true}).click()
    await page
      .locator('.sessionRow')
      .filter({ hasText: '设计 CLI 指示图标' })
      .getByRole('checkbox')
      .check()
    await page.getByRole('searchbox').fill('导出')
    await page
      .locator('.sessionRow')
      .filter({ hasText: '为导出功能补充测试' })
      .getByRole('checkbox')
      .check()
    await page
      .getByRole('button', { name: '导入 2 条', exact: true })
      .click()
    await page.waitForFunction(
      () => document.activeElement?.value === '设计 CLI 指示图标',
    )
    await page.getByRole('button', { name: '查看导入的对话' }).first().waitFor()
    assert.match(savedPlan(), /^  - 为导出功能补充测试/m)
    assert.match(savedPlan(), /^  - 设计 CLI 指示图标/m)
    if (!await page.locator('#import').isVisible()) await page.locator('#toolsToggle').click()
    await page.getByRole('button', { name: '历史对话', exact: true }).click()
    await page.locator('input[type=file]').setInputFiles({
      name: 'export.jsonl',
      mimeType: 'application/jsonl',
      buffer: Buffer.from(
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'user_message', message: '定位 JSONL 导入' },
        }) + '\n',
      ),
    })
    await page
      .getByRole('button', { name: '导入对话', exact: true })
      .click()
    await page.waitForFunction(
      () => document.activeElement?.value === '定位 JSONL 导入',
    )
    const batchChoice = page.getByRole('button', {
      name: '批量归类',
      exact: true,
    })
    const batchDialog = page.getByRole('dialog', { name: '批量归类' })
    assert.equal(await page.locator('#outline input[type=checkbox]').count(), 0)
    const beforeBatch = savedPlan()
    await batchChoice.click()
    await batchDialog
      .getByRole('checkbox', { name: '为导出功能补充测试' })
      .check()
    await page.keyboard.press('Escape')
    await batchDialog.waitFor({ state: 'hidden' })
    assert.equal(savedPlan(), beforeBatch)
    await batchChoice.click()
    const exportChoice = batchDialog.getByRole('checkbox', {
      name: '为导出功能补充测试',
    })
    assert(!(await exportChoice.isChecked()))
    await exportChoice.check()
    await batchDialog.getByRole('checkbox', { name: '定位 JSONL 导入' }).check()
    await batchDialog
      .getByRole('combobox', { name: '目标分组' })
      .selectOption({ label: '批量需求' })
    await batchDialog.getByRole('button', { name: '移动 2 条对话' }).click()
    await batchDialog.waitFor({ state: 'hidden' })
    await page.waitForFunction(
      () => document.activeElement?.value === '定位 JSONL 导入',
    )
    assert.match(
      savedPlan(),
      /- 批量需求.*\n(?:  - .*\n)*  - 定位 JSONL 导入.*\n  - 为导出功能补充测试/,
    )
    assert.match(savedPlan(), /- 收件箱.*\n  - 设计 CLI 指示图标/)

    const before = await fields.count()
    await fields.first().focus()
    page.once('dialog',async d=>{assert.match(d.message(),/扩大到上一级/);await d.accept()})
    await fields.first().press('Control+Shift+Delete')
    assert.equal(await fields.count(), before - 1)
    await page.getByRole('button', { name: '撤销', exact: true }).click()
    assert.equal(await fields.count(), before)
    const removable = await page
      .locator('.row')
      .evaluateAll((rows) =>
        rows.findIndex(
          (row) => row.querySelector('textarea').value === '直接输入的任务',
        ),
      )
    assert(removable >= 0)
    const testRow = page.locator('.row').nth(removable)
    await testRow.hover()
    await testRow.getByLabel('节点操作', { exact: true }).click()
    await testRow
      .getByRole('button', { name: '删除节点（保留子节点）' })
      .click()

    await page.waitForFunction(
      () => document.querySelector('#saveLabel').textContent === '已保存',
    )
    assert.equal(await fields.count(), before - 1)
    if (!await page.locator('#import').isVisible()) await page.locator('#toolsToggle').click()
    await page.getByRole('button', { name: '历史对话', exact: true }).click()
    await page.locator('input[type=file]').setInputFiles({
      name: 'chat.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          title: '此前的设计讨论',
          messages: [
            { role: 'user', content: '使用蓝色按钮' },
            { role: 'assistant', content: '保持布局紧凑' },
          ],
        }),
      ),
    })
    await page
      .getByRole('button', { name: '导入对话', exact: true })
      .click()
    const fileChat = await page.waitForFunction(() => {
      const current = document.activeElement
      if (current?.value === '使用蓝色按钮')
        return current.closest('.row')?.dataset.line
    })
    await page
      .locator('.row[data-line="' + (await fileChat.jsonValue()) + '"]')
      .getByRole('button', { name: '查看导入的对话' })
      .click()
    await page.getByRole('heading', { name: '此前的设计讨论' }).waitFor()
    await page.locator('#panel textarea').fill('延续设计')
    await page.getByRole('button', { name: '继续这段对话' }).click()
    await page.getByRole('button', { name: '确认合并' }).waitFor()
    assert.equal(await page.locator('#panel .tabs').count(), 0)
    assert.equal(await page.locator('#panel .executionContext, #panel .executionPrompt').count(), 0)
    await page.locator('#panel .ctxMeterBtn').click()
    await page.locator('#contextPopover .showInput').click()
    const modelInput = page.locator('dialog .inspectPre')
    await modelInput.waitFor()
    assert.match(await modelInput.innerText(), /使用蓝色按钮/)
    if (process.env.FUGUE_CONTEXT_SHOT)
      await page.screenshot({path:process.env.FUGUE_CONTEXT_SHOT})
    await page.keyboard.press('Escape')
    await page.locator('.reviewMoreActions summary').click()
    await page
      .getByRole('button', { name: '查看运行日志', exact: true })
      .click()
    await page.locator('dialog .filePreview').waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await page.getByRole('button', { name: '打开交互终端', includeHidden:true }).count(), 0)
    await page.getByRole('button', { name: '确认合并' }).click()
    await page.locator('aside').waitFor({ state: 'hidden' })
    assert.match(
      fs.readFileSync(path.join(root, 'result.txt'), 'utf8'),
      /延续设计/,
    )
    const nativeRow = page
      .locator('.row')
      .filter({ has: page.getByRole('button', { name: '查看导入的对话' }) })
      .filter({ has: page.locator('textarea') })
    const codexImported = await nativeRow.evaluateAll((rows) =>
      rows.findIndex(
        (row) => row.querySelector('textarea').value === '为导出功能补充测试',
      ),
    )
    assert(codexImported >= 0)
    await nativeRow
      .nth(codexImported)
      .getByRole('button', { name: '查看导入的对话' })
      .click()
    const nativeResume = page.getByRole('checkbox', { name: /使用原会话/ })
    assert(!(await nativeResume.isChecked()))
    await nativeResume.check()
    await page.locator('#panel textarea').fill('原生续聊')
    await page.getByRole('button', { name: '在当前目录直写并续聊' }).click()
    await page.getByRole('button', { name: '提交改动', exact: true }).waitFor()
    const nativeArgs = JSON.parse(
      fs.readFileSync(path.join(root, 'argv.json'), 'utf8'),
    )
    assert.equal(
      nativeArgs[nativeArgs.indexOf('resume') + 1],
      '12345678-abcd-abcd-abcd-000000000003',
    )
    await page.getByRole('button', { name: '提交改动', exact: true }).click()
    await page.locator('aside').waitFor({ state: 'hidden' })
    await page.locator('#editPlan').click()
    const lockedDraft = await document.inputValue()
    assert.match(lockedDraft, /延续设计/)
    await document.fill(lockedDraft.replace('延续设计', '更改锁定节点'))
    assert.equal(await document.inputValue(), lockedDraft)
    const chatTitle = '设计 CLI 指示图标'
    const renaming = lockedDraft.indexOf(chatTitle)
    assert(renaming >= 0)
    await document.evaluate(
      (field, [start, length]) =>
        field.setSelectionRange(start, start + length),
      [renaming, chatTitle.length],
    )
    await page.keyboard.insertText('重新整理图标设计')
    await page.locator('#applyEdit').click()
    await page.waitForFunction(
      () => document.querySelector('#saveLabel').textContent === '已保存',
    )
    assert.match(savedPlan(), /重新整理图标设计 <!-- [^>]*chat:/)
    const importedLine = savedPlan()
      .split('\n')
      .findIndex((line) => line.includes('重新整理图标设计'))
    await page
      .locator('.row[data-line="' + importedLine + '"]')
      .getByRole('button', { name: '移到分组' })
      .click()
    await page
      .getByRole('dialog', { name: '移到分组' })
      .getByRole('button', { name: '批量需求', exact: true })
      .click()
    await page.locator('dialog').waitFor({ state: 'hidden' })
    await page.waitForFunction(
      () => document.activeElement?.value === '重新整理图标设计',
    )
    if (!await page.locator('#import').isVisible()) await page.locator('#toolsToggle').click()
    await page.getByRole('button', { name: '历史对话', exact: true }).click()
    await page
      .locator('.sessionRow')
      .filter({ hasText: '设计 CLI 指示图标' })
      .getByRole('checkbox')
      .check()
    await page
      .getByRole('button', { name: '导入 1 条', exact: true })
      .click()
    await page.waitForFunction(
      () => document.activeElement?.value === '重新整理图标设计',
    )
    assert.equal(savedPlan().match(/重新整理图标设计/g).length, 1)
    await openProjectCommand(page,'/activity')
    const recent = page.getByRole('dialog', { name: '跨项目任务' })
    const importedActivity = recent.getByRole('button', {
      name: /重新整理图标设计.*批量需求.*已导入/,
    })
    await importedActivity.click()
    await page.locator('#drawerLabel').filter({hasText:'历史对话'}).waitFor()
    await page.locator('#close').click()

    assert(
      await page
        .locator('.lockedNode .nodeField')
        .first()
        .evaluate((node) => node.readOnly),
    )
    assert.equal(await page.locator('.lockedNode .nodeMenu').count(), 0)

    await openQuickRun()
    await page
      .getByRole('button', { name: '派发任务', exact: true })
      .isDisabled()
      .then(assert.ok)
    await page.locator('#quick').fill('草稿')
    assert(
      await page
        .getByRole('button', { name: '派发任务', exact: true })
        .isEnabled(),
    )
    await page.locator('#quick').clear()
    await page.locator('#chooseModel').click()
    if(await page.locator('#dispatchOptions:popover-open').count())
      await page.getByRole('button',{name:'更多模型'}).click()
    await page.locator('.switchProvider').click()
    await page.getByRole('option',{name:/Claude Code/}).click()
    await page.getByRole('option',{name:'使用 CLI 默认模型',exact:true}).click()
    assert.equal(await page.locator('#provider').inputValue(), 'claude')
    await page.locator('#quick').fill('本项目的草稿')
    if(!await page.locator('#settingsToggle').isVisible())await page.locator('#showSidebar').click()

    await openProjectPrefs(page)
    page.once('dialog', d=>d.accept())
    if(!await page.locator('#modeSwitch').isVisible())await page.locator('.planningAccess summary').click()
    await page.locator('#modeSwitch').click()
    if (process.env.FUGUE_SCREENSHOT)
      await page.screenshot({ path: process.env.FUGUE_SCREENSHOT })
    assert.equal(await page.locator('#emptyClone').count(),0)
    for(const base of ['clones','projects']){
      const dir=path.join(temp,base,'example')
      fs.mkdirSync(dir,{recursive:true})
      execFileSync('git',['init','-q'],{cwd:dir,windowsHide:true})
      await page.evaluate(async path=>{
        const r=await fetch('/register',{method:'POST',headers:{'Content-Type':'application/json','X-Fugue-Token':document.querySelector('meta[name=token]').content},body:JSON.stringify({path})})
        if(!r.ok)throw Error(await r.text())
      },dir)
    }
    await page.reload()
    await page.locator('#quick').waitFor()
    const cloneRow = page.locator('#projectList button[title*="clones"]')
    const originalProject = page.locator(
      '#projectList button[title="' + root.replaceAll('\\', '\\\\') + '"]',
    )
    await cloneRow.dragTo(originalProject, { targetPosition: { x: 30, y: 3 } })
    await page.waitForFunction(() =>
      document.querySelector('#projectList button')?.title.includes('clones'),
    )
    const secondClone = page.locator('#projectList button[title*="projects"]')
    await secondClone.click({ button: 'right' })
    await page.getByRole('button', { name: '置顶项目', exact: true }).click()
    await page.waitForFunction(() =>
      document.querySelector('#projectList button')?.title.includes('projects'),
    )
    await originalProject.click({ button: 'right' })
    await page.getByRole('button', { name: '从列表移除', exact: true }).click()
    await originalProject.waitFor({ state: 'detached' })
    assert(fs.existsSync(path.join(root, 'PLAN.md')))
    const layout = JSON.parse(
      fs.readFileSync(path.join(home, 'projects.json'), 'utf8'),
    ).items
    assert.equal(layout.length, 2)
    assert.equal(layout[0].pinned, true)
    await page.getByRole('button', { name: '收起项目侧栏' }).click()
    await page.getByRole('button', { name: '展开项目侧栏' }).waitFor()
    await page.keyboard.press('Control+k')
    await page.getByRole('searchbox', { name: '搜索项目' }).fill('clones')
    assert.equal(await page.locator('#projectList .projectRow').count(), 1)
    await page.getByRole('searchbox', { name: '搜索项目' }).press('Enter')
    await page.locator('#projectList button[aria-current=true]').waitFor()
    assert.match(
      await page
        .locator('#projectList button[aria-current=true]')
        .getAttribute('title'),
      /clones/,
    )
    await page.getByRole('searchbox', { name: '搜索项目' }).fill('projects')
    await page.getByRole('searchbox', { name: '搜索项目' }).press('Enter')
    await page.locator('#projectList button[aria-current=true]').waitFor()
    await openQuickRun()
    await page.locator('#quick').fill('@claude')
    await page.getByRole('option', { name: 'Claude 测试模型' }).waitFor()
    await page.locator('#quick').fill('@antigravity')
    await page.getByRole('option', { name: 'Gemini 测试模型' }).waitFor()
    await page.locator('#quick').fill('@codex ')
    await page.getByRole('option', { name: '备用模型', exact: true }).waitFor()
    await page
      .getByRole('button', { name: '收藏 测试模型', exact: true })
      .click()
    await page
      .getByRole('button', { name: '取消收藏 测试模型', exact: true })
      .waitFor()
    await page.getByRole('option', { name: /^测试模型(?: 上次)?$/ }).click()
    await page.locator('#quick').fill('@codex')
    await page
      .getByRole('option', { name: '测试模型 上次', exact: true })
      .waitFor()
    if (process.env.FUGUE_MODELS_SCREENSHOT)
      await page
        .locator('#agentMention')
        .screenshot({ path: process.env.FUGUE_MODELS_SCREENSHOT })
    await page
      .getByRole('button', { name: '测试模型 · 思考强度', exact: true })
      .click()
    await page.getByRole('option', { name: '高', exact: true }).waitFor()
    assert.equal(
      await page.getByRole('option', { name: '中', exact: true }).count(),
      0,
    )
    if (process.env.FUGUE_EFFORT_SCREENSHOT)
      await page
        .locator('#agentMention')
        .screenshot({ path: process.env.FUGUE_EFFORT_SCREENSHOT })
    await page.getByRole('option', { name: '高', exact: true }).click()
    assert.match(await page.locator('#chooseModel').getAttribute('title'), /思考强度 高/)
    await page.keyboard.insertText('验证新版发送')
    assert.equal(await page.locator('#quick').inputValue(), '验证新版发送')
    assert.match(await page.locator('#chooseModel').innerText(), /测试模型/)
    await page.locator('#quick').fill('直接执行 验证新版发送')
    await page.getByRole('button', { name: '派发任务', exact: true }).click()
    await page.getByRole('button', { name: '确认合并', exact: true }).waitFor()
    await page.getByText('3 个文件', { exact: true }).waitFor()
    await page.getByRole('button', { name: '展开审阅' }).click()
    assert(
      await page
        .locator('aside')
        .evaluate((node) => node.classList.contains('reviewExpanded')),
    )
    await page.getByRole('button', { name: '收起宽屏审阅' }).click()
    await page.getByRole('button', { name: 'result.txt', exact: true }).click()
    const review = page.getByLabel('文件差异', { exact: true })
    await review.filter({ hasText: '验证新版发送' }).waitFor()
    assert.match(await review.innerText(), /验证新版发送/)
    assert.equal(await page.locator('.reviewProgress,.reviewViewed').count(), 0)
    assert(await page.locator('.reviewNav').isHidden())
    await page.getByRole('button', { name: 'argv.json', exact: true }).click()
    assert.equal(
      await page
        .getByRole('button', { name: 'argv.json', exact: true })
        .getAttribute('aria-expanded'),
      'true',
    )
    await page
      .getByRole('button', { name: 'review-fixture.js', exact: true })
      .click()
    assert.match(
      await review.locator('.patchRow.omitted').innerText(),
      /9 行未改动/,
    )
    assert.equal(
      await review.locator('.patchRow.add .hljs-keyword').first().innerText(),
      'const',
    )
    assert.match(
      await review.locator('.patchRow.add mark').first().innerText(),
      /after/,
    )
    assert(await review.evaluate((node) => node.scrollWidth > node.clientWidth))
    const codeLines = await review
      .locator('.patchRow.add code')
      .evaluateAll((rows) =>
        rows.map((row) => ({
          top: row.getBoundingClientRect().top,
          height: row.getBoundingClientRect().height,
          whiteSpace: getComputedStyle(row).whiteSpace,
        })),
      )
    assert.equal(codeLines.length, 2)
    assert(
      codeLines.every((line) => line.whiteSpace === 'pre' && line.height > 0),
    )
    assert(codeLines[1].top >= codeLines[0].top + codeLines[0].height)
    if (process.env.FUGUE_REVIEW_SCREENSHOT) {
      await page.locator('#toast').waitFor({ state: 'hidden' })
      await page
        .locator('aside')
        .screenshot({ path: process.env.FUGUE_REVIEW_SCREENSHOT })
    }
    const changeScope = page.locator('.changeScope')
    assert(await changeScope.isHidden())
    await page.locator('.patchGutter').first().click()
    assert.match(
      await page.locator('.followupInput').inputValue(),
      /review-fixture\.js:\d+/,
    )
    assert(await page.locator('.mergeSlot button').isVisible())
    assert.match(
      fs.readFileSync(
        path.join(temp, 'projects', 'example', 'PLAN.md'),
        'utf8',
      ),
      /验证新版发送/,
    )
    const runs = path.join(
      temp,
      'projects',
      'example',
      '.agent-runs',
      'worktrees',
    )
    const [worktree] = fs.readdirSync(runs)
    const workdir = path.join(runs, worktree)
    const readArgs = () =>
      JSON.parse(fs.readFileSync(path.join(workdir, 'argv.json'), 'utf8'))
    const argv = readArgs()
    assert.equal(argv[argv.indexOf('-c') + 1], 'model_reasoning_effort="high"')
    assert.match(
      await page.locator('#panel .meta').getAttribute('title'),
      /test-model · 高/,
    )
    assert.equal(argv[argv.indexOf('--model') + 1], 'test-model')
    const outlines = path.join(temp, 'projects', 'example', 'PLAN.md')
    const nodeCount = () =>
      fs
        .readFileSync(outlines, 'utf8')
        .split('\n')
        .filter((line) => /^\s*- /.test(line)).length
    const beforeRevisions = nodeCount()
    const followup = page.getByRole('textbox', { name: '追问当前任务' })
    await followup.fill('修一下最后的间距')
    await followup.press('Enter')
    const resultFile = path.join(workdir, 'result.txt')
    for (
      let i = 0;
      i < 100 && fs.readFileSync(resultFile, 'utf8') !== '修一下最后的间距';
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 50))
    await page.waitForFunction(
      () =>
        document.querySelector('.followupInput').value === '' &&
        document.querySelector('#panel .meta').textContent.includes('待合并'),
    )
    assert.equal(fs.readFileSync(resultFile, 'utf8'), '修一下最后的间距')
    const followArgs = readArgs()
    assert(followArgs.includes('model_reasoning_effort="high"'))
    assert.equal(
      followArgs[followArgs.indexOf('resume') + 1],
      'fixture-session',
    )
    assert.deepEqual(fs.readdirSync(runs), [worktree])
    assert.equal(nodeCount(), beforeRevisions)
    await changeScope.click()
    await page.locator('.historyEntry').filter({ hasText: '第 1 轮' }).click()
    await changeScope.filter({ hasText: '第 1 轮' }).waitFor()
    assert.equal(await page.locator('.reviewProgress').count(), 0)
    assert.equal(
      await page.getByRole('button', { name: '确认合并' }).count(),
      0,
    )
    await page.getByRole('button', { name: '查看全部变更' }).click()
    await page.getByRole('button', { name: '确认合并' }).waitFor()
    await changeScope.click()
    await page.locator('.historyEntry').filter({ hasText: '第 2 轮' }).click()
    await page.getByRole('button', { name: 'result.txt', exact: true }).click()
    await review.filter({ hasText: '修一下最后的间距' }).waitFor()
    await page.locator('#close').click()
    const taskLine = fs
      .readFileSync(outlines, 'utf8')
      .split('\n')
      .findIndex((line) => line.includes('验证新版发送'))
    const originalRow = page.locator('.row[data-line="' + taskLine + '"]')
    const originalField = originalRow.locator('.nodeField')
    await originalField.click()
    await originalField.fill('重跑后的任务')
    await page.waitForFunction(
      () => document.querySelector('#saveLabel').textContent === '已保存',
    )
    await originalRow.getByRole('button', { name: '查看执行详情' }).click()
    const scratch = path.join(workdir, 'stale.txt')
    fs.writeFileSync(scratch, '上一轮的临时文件')
    await page.locator('.reviewMoreActions summary').click()
    await page.getByRole('button', { name: '重新执行', exact: true }).click()
    const resetDialog = page.getByRole('dialog', { name: '重新执行' })
    await resetDialog.getByRole('button', { name: '取消', exact: true }).click()
    assert(fs.existsSync(scratch))
    await page.locator('.reviewMoreActions summary').click()
    await page.getByRole('button', { name: '重新执行', exact: true }).click()
    await resetDialog
      .getByRole('button', { name: '确认重置并重跑', exact: true })
      .click()
    await resetDialog.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '确认合并', exact: true }).waitFor()
    assert(!fs.existsSync(scratch))
    assert.match(fs.readFileSync(resultFile, 'utf8'), /重跑后的任务/)
    assert(!readArgs().includes('resume'))
    assert(readArgs().includes('model_reasoning_effort="high"'))
    assert.deepEqual(fs.readdirSync(runs), [worktree])
    assert.equal(nodeCount(), beforeRevisions)
    await changeScope.click()
    await page
      .locator('.historyEntry')
      .filter({ hasText: '第 3 轮' })
      .waitFor()
    assert.equal(await page.locator('.historyList .historyEntry').count(), 3)
    if (process.env.FUGUE_HISTORY_SCREENSHOT)
      await page
        .locator('aside')
        .screenshot({ path: process.env.FUGUE_HISTORY_SCREENSHOT })
    await page.locator('#close').click()
    await originalRow.locator('.nodeField').press('Control+Shift+m')
    await page
      .getByRole('dialog', { name: '移到分组' })
      .getByRole('button', { name: '准备工作', exact: true })
      .click()
    await page.waitForFunction(
      () => document.activeElement?.value === '重跑后的任务',
    )
    assert.equal(nodeCount(), beforeRevisions)
    if (await page.locator('#sidebar').isHidden())
      await page.getByRole('button', { name: '展开项目侧栏' }).click()
    await openProjectCommand(page,'/activity')
    await recent
      .getByRole('button', { name: /重跑后的任务.*准备工作.*待合并/ })
      .click()
    await changeScope.filter({ hasText: '全部变更' }).waitFor()
    assert.doesNotMatch(await changeScope.innerText(), /轮/)
    await changeScope.click()
    await page
      .locator('.historyEntry')
      .filter({ hasText: '第 3 轮' })
      .waitFor()
    assert.equal(await page.locator('.historyList .historyEntry').count(), 3)
    await page.locator('#close').click()
    await page.setViewportSize({ width: 720, height: 650 })
    await page.getByRole('button', { name: '展开项目侧栏' }).click()
    await page.locator('#sidebarVeil').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('#sidebar').waitFor({ state: 'hidden' })
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    await page.locator('#editPlan').click()
    await document.press('Control+End')
    await page.keyboard.insertText('\n取消草稿不写入')
    await page.getByRole('button', { name: '取消', exact: true }).click()
    assert.doesNotMatch(
      fs.readFileSync(
        path.join(temp, 'projects', 'example', 'PLAN.md'),
        'utf8',
      ),
      /取消草稿不写入/,
    )
    await page.locator('#editPlan').click()
    await document.press('Control+End')
    await page.keyboard.insertText('\n明确保存后才写入')
    await page.locator('#applyEdit').click()
    await page.waitForFunction(
      () => document.querySelector('#saveLabel').textContent === '已保存',
    )

    await page.getByRole('button', { name: '展开项目侧栏' }).click()
    await page.locator('#projectActions').click()
    await page.getByRole('textbox', { name: '项目名称' }).fill('fresh-project')
    await page.click('.projectLocation summary')
    await page.getByRole('textbox', { name: '存放目录' }).fill(temp)
    await page.getByRole('button', { name: '创建项目', exact: true }).click()
    await page.waitForFunction(
      () =>
        document.querySelector('#projectName').textContent === 'fresh-project',
    )
    assert(fs.existsSync(path.join(temp, 'fresh-project', '.git')))
    const fresh = path.join(temp, 'fresh-project')
    const beforeCheck = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: fresh,
      encoding: 'utf8',
    })
    const quick = page.locator('#quick')
    await quick.waitFor()
    assert(await quick.evaluate((f) => document.activeElement === f))
    await quick.fill('只检查不改动')
    await quick.press('Control+Enter')
    const draftRow = page.locator('.row[data-kind=task]').first()
    await draftRow.waitFor()
    assert.equal(fs.readdirSync(path.join(fresh, '.agent-runs/runs')).length, 0)
    assert.equal(await draftRow.getByText('任务要求').count(),0)
    await draftRow.locator('.nodeField').press('Control+Shift+p')
    const split = page.locator('.goalDraft')
    await split.getByRole('button',{name:'智能拆解'}).click()
    await page.waitForFunction(()=>document.querySelector('.goalDraft .planBody')?.textContent.includes('只读检查完成'))
    await split.locator('.planBody').first().fill('分析')
    await split.locator('.planMenu summary').click()
    await split.getByRole('button',{name:'放弃草稿'}).click()
    await split.waitFor({state:'hidden'})
    assert.doesNotMatch(
      fs.readFileSync(path.join(fresh, 'PLAN.md'), 'utf8'),
      /分析/,
    )
    await draftRow.locator('.nodeField').press('F2')
    await draftRow.locator('.nodeField').fill('只检查不改动，汇报结果')
    await draftRow.locator('.nodeField').press('Control+Enter')
    await page
      .locator('.runOutput .prose')
      .filter({ hasText: '只读检查完成' })
      .waitFor()
    assert.equal(await page.locator('aside [aria-label=确认合并]').count(), 0)
    assert.match(
      await page.locator('#panel .meta').getAttribute('title'),
      /隔离工作区/,
    )
    assert(await page.locator('.drawerReview').isHidden())
    await page.locator('.reviewMoreActions summary').click()
    await page.getByRole('button', { name: '查看任务输入' }).click()
    await page.locator('.workSheet details summary').first().click()
    await page
      .locator('.workSheet pre')
      .filter({ hasText: '只检查不改动' })
      .waitFor()
    await page.keyboard.press('Escape')
    await page.locator('aside .runState.completed').waitFor()
    await page.locator('#close').click()
    await page.locator('aside').waitFor({ state: 'hidden' })
    assert.equal(
      execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: fresh,
        encoding: 'utf8',
      }),
      beforeCheck,
    )
    assert.match(
      fs.readFileSync(path.join(fresh, 'PLAN.md'), 'utf8'),
      /status:completed/,
    )
    const dirty = path.join(fresh, 'dirty.txt')
    fs.writeFileSync(dirty, '故意留一个未跟踪文件')
    await openQuickRun()
    if(!await page.locator('#settingsToggle').isVisible())await page.locator('#showSidebar').click()
    await openProjectPrefs(page)
    page.once('dialog', d=>d.accept())
    if(!await page.locator('#modeSwitch').isVisible())await page.locator('.planningAccess summary').click()
    await page.locator('#modeSwitch').click()
    await page.locator('#quick').fill('派发失败原地重试')
    await page.getByRole('button', { name: '派发任务', exact: true }).click()
    const failed = page.locator('.taskFailure')
    await failed.waitFor()
    assert.match(await failed.getAttribute('title'), /直写模式需要干净/)
    const freshPlan = () => fs.readFileSync(path.join(fresh, 'PLAN.md'), 'utf8')
    assert.equal(freshPlan().match(/派发失败原地重试/g).length, 1)
    await page.reload()
    await failed.waitFor()
    assert.match(await failed.getAttribute('title'), /直写模式需要干净/)
    fs.unlinkSync(dirty)
    await failed.click()
    await page.getByRole('button', { name: '确认合并', exact: true }).waitFor()
    assert.equal(freshPlan().match(/派发失败原地重试/g).length, 1)
    await page.locator('#close').click()
    await openQuickRun()
    await page.locator('#quick').fill('直接执行 首次运行报错')
    await page.getByRole('button', { name: '派发任务', exact: true }).click()
    await failed.waitFor()
    assert.match(await failed.getAttribute('title'), /模拟 CLI 暂时不可用/)
    const records = path.join(fresh, '.agent-runs', 'runs')
    const ids = fs.readdirSync(records)
    if (await page.locator('aside').isVisible())
      await page
        .locator('aside')
        .getByRole('button', { name: '重试', exact: true })
        .click()
    else await failed.click()
    await page.getByRole('button', { name: '确认合并', exact: true }).waitFor()
    assert.deepEqual(fs.readdirSync(records), ids)
    await page.locator('#close').click()
    await page.getByRole('button', { name: '展开项目侧栏' }).click()
    await openProjectCommand(page,'/activity')
    await recent.getByRole('button', { name: '待合并', exact: true }).click()
    assert.equal(
      await recent
        .getByRole('button', { name: '待合并', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    )
    await recent.getByRole('button', { name: /首次运行报错.*待合并/ }).click()
    await page.locator('#sidebarVeil').waitFor({ state: 'hidden' })
    await page
      .locator('.reviewCount')
      .getByText(/待审阅 .*2/)
      .waitFor()
    if (process.env.FUGUE_JOURNEY_DIR)
      await page.screenshot({
        path: path.join(process.env.FUGUE_JOURNEY_DIR, 'continuous.png'),
      })
    await page.getByRole('button', { name: '确认合并', exact: true }).click()
    // Delivery opens the next pending review without a second click.
    await page
      .locator('#panel h2')
      .filter({ hasText: '派发失败原地重试' })
      .waitFor()
    await page.getByRole('button', { name: '确认合并', exact: true }).waitFor()
    await page.locator('#close').click()
    const completed = page.getByRole('button', {
      name: '已完成 2 项',
      exact: true,
    })
    const visibleNode = (title) =>
      fields.evaluateAll(
        (items, title) => items.some((f) => f.value === title),
        title,
      )
    await completed.waitFor()
    assert.equal(await completed.getAttribute('aria-expanded'), 'false')
    assert(!(await visibleNode('首次运行报错')))
    assert(await visibleNode('派发失败原地重试'))
    await completed.click()
    assert.equal(await completed.getAttribute('aria-expanded'), 'true')
    assert(await visibleNode('首次运行报错'))
    await page.reload()
    await completed.waitFor()
    assert.equal(await completed.getAttribute('aria-expanded'), 'false')
    const freshOutline = path.join(fresh, 'PLAN.md')
    const changed = freshPlan().split('\n')
    const mergedLine = changed.findIndex((line) =>
      line.includes('首次运行报错'),
    )
    assert(mergedLine >= 0)
    changed.splice(mergedLine + 1, 0, '    - 跟进已合并任务 <!-- kind:task -->')
    fs.writeFileSync(freshOutline, changed.join('\n'))
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.nodeField')].some(
        (f) => f.value === '跟进已合并任务',
      ),
    )
    assert(await visibleNode('首次运行报错'))
    assert.equal(await completed.count(), 0)
    await page.getByRole('button', { name: '已完成 1 项' }).waitFor()
    await app.close()
    app = null
    assert.match(
      fs.readFileSync(
        path.join(temp, 'projects', 'example', 'PLAN.md'),
        'utf8',
      ),
      /明确保存后才写入/,
    )
    assert.deepEqual(errors, [])
    console.log(
      'Packaged desktop passed: import location, Inbox folding and batch moves, source editing, project management, PTY, dispatch retry, next review, merge and clone.',
    )
  }
} finally {
  if (app) {
    const win = app.windows()[0]
    if (win) {
      const cancel = win.locator('#cancelEdit')
      if (await cancel.isVisible().catch(() => false)) {
        await win
          .locator('dialog')
          .evaluate((d) => d.close())
          .catch(() => {})
        await cancel.click({ timeout: 1200 }).catch(() => {})
      }
      await win.keyboard.press('Escape').catch(() => {})
    }
    const instance = app
    const timeout = setTimeout(() => {
      // Only terminate the temporary Electron instance owned by this test.
      instance.process().kill()
    }, 12000)
    try { await instance.close() } finally { clearTimeout(timeout) }
  }
  if (
    path.dirname(temp) === os.tmpdir() &&
    path.basename(temp).startsWith('fugue-desktop-')
  )
    // Windows can hold a child directory briefly while the last Git process exits.
    await fs.promises.rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 200,
    })
}

async function replyInChat(page,text){
  await page.fill('#quick',text)
  const result=page.waitForResponse(res=>res.url().endsWith('/discussion')&&res.request().postDataJSON()?.op==='message')
  await page.click('#inbox .send')
  const data=await (await result).json()
  assert.ifError(data.error)
  await page.waitForFunction(()=>!document.querySelector('#quick').readOnly&&!document.querySelector('#quick').value)
  return data
}

async function confirmConversation(page){
  await page.locator('#discussion .discussionReply').last().and(page.locator('[data-current-plan]')).waitFor()
  const {link}=await replyInChat(page,'确认执行')
  assert.ok(link?.run)
  await page.locator('.conversationTask[title=查看任务]').last().click()
  return link.run
}

async function checkEditing(page, errors) {
  const field=page.locator('#quick')
  const cards=page.locator('#outline .goalCardRow')
  const saved=()=>fs.readFileSync(path.join(root,'PLAN.md'),'utf8')
  assert.equal(await cards.count(),0)
  assert.equal(await page.locator('#editPlan,#planText,.nodeField,#runPlan:visible').count(),0)
  await field.blur()
  await page.keyboard.press('e')
  assert.equal(await page.locator('#planDocument,#editPlan,.nodeField').count(),0)
  assert.equal(saved(),starter)
  for(const title of ['整理产品说明','核对部署流程']){
    await field.fill('记为待办 '+title)
    await page.click('#inbox .send')
    await cards.filter({hasText:title}).waitFor()
  }
  assert.equal(await cards.count(),2)
  await page.locator('#runPlan').filter({hasText:'运行 2 项'}).waitFor()
  const first=cards.first()
  await first.locator('.goalCaption').click()
  const proposal=page.locator('#discussion .discussionReply').last()
  await proposal.and(page.locator('[data-current-plan]')).waitFor()
  assert.match(await proposal.innerText(),/整理产品说明/)
  await page.reload()
  await proposal.and(page.locator('[data-current-plan]')).waitFor()
  assert.match(await proposal.innerText(),/整理产品说明/)
  await replyInChat(page,'保存为待办')
  await page.click('#taskListToggle')
    await page.getByRole('button',{name:'完整任务管理'}).click()
  await first.waitFor()
  const before=saved()
  await field.fill('只执行前两项')
  await page.click('#inbox .send')
  await page.locator('#scopeBar').getByText('已选 2 项').waitFor()
  await page.locator('#scopeBar').getByLabel('取消选择').click()
  await field.fill('只执行第二项')
  await page.click('#inbox .send')
  await page.locator('#scopeBar').getByText('已选 1 项').waitFor()
  assert.equal(saved(),before)
  await page.route('**/auto',route=>route.fulfill({json:{error:'已验证范围'}}))
  const sent=page.waitForRequest(r=>r.url().endsWith('/auto'))
  await page.click('#runPlan')
  assert.deepEqual((await sent).postDataJSON().lines,[readPlan(root).nodes.filter(n=>n.meta.goal)[1].line])
  assert.equal(saved(),before)
  assert.deepEqual(errors,[])
  console.log('Saved tasks, inline editing and filtered execution passed')
}

async function checkAuto(page, errors) {
  await page.setViewportSize({ width: 1120, height: 810 })
  const shot = async (name) => {
    if (process.env.FUGUE_JOURNEY_DIR)
      await page.screenshot({
        path: path.join(process.env.FUGUE_JOURNEY_DIR, name + '.png'),
      })
  }
  const card=page.locator('#outline .goalCardRow')
  async function openTasks(){
    if(await card.isVisible())return
    if(await page.locator('#taskListToggle').getAttribute('aria-expanded')!=='true')await page.click('#taskListToggle')
    await page.getByRole('button',{name:'完整任务管理'}).click()
    await card.waitFor()
  }
  await openTasks()
  assert.equal(await page.locator('#planDocument,#editPlan,#planText,.nodeField,.groupAgent').count(),0)
  assert.equal(await card.count(),1)
  assert.equal((await page.locator('#runPlan').textContent()).trim(),'运行')
  await card.locator('.fold').click()
  assert.equal(await page.locator('.goalStep').count(),3)
  assert.match(await card.textContent(),/second-model/i)
  await page.fill('#quick','只执行第一项')
  await page.click('#inbox .send')
  await page.locator('#scopeBar').getByText('已选 1 项').waitFor()
  await page.locator('#scopeBar').getByLabel('取消选择').click()
  await page.locator('#scopeBar').waitFor({state:'hidden'})
  assert.equal(fs.readFileSync(path.join(root,'PLAN.md'),'utf8'),starter)
  await shot('manual-tasks')
  const request=page.waitForRequest(req=>req.url().endsWith('/auto'))
  await page.locator('#runPlan').click()
  assert.deepEqual((await request).postDataJSON().lines,[readPlan(root).nodes.find(n=>n.meta.goal).line])
  const response=await (await request).response()
  assert.equal(response.ok(),true,await response.text())
  await page.locator('#taskStage:visible').waitFor()
  await shot('auto')
  await page.getByRole('button', { name: '确认合并', exact: true }).waitFor({timeout:40000})
  assert.equal(await page.locator('.batchStep').count(), 0)
  assert.equal(await page.locator('.batchReport').count(), 0)
  const stages=await page.locator('#taskStage .stepPill[data-step]:not([data-step=all])').evaluateAll(nodes=>
    nodes.map(el=>[el.title,el.querySelector('.workTabDot')?.dataset.state]))
  assert.deepEqual(stages.map(([,state])=>state),['done','done','done'],JSON.stringify(stages))
  assert.equal(await page.locator('.reviewRemoved').count(), 0)
  assert.equal(await page.locator('.reviewProgress,.reviewViewed').count(), 0)
  await shot('results')
  assert(!fs.existsSync(path.join(root, 'result.txt')))
  await page.getByRole('button', { name: '确认合并', exact: true }).click()
  await page.locator('#taskStage .runState.merged').waitFor()
  await page.locator('#consoleTab').click()
  await openTasks()
  await card.locator('.goalDelivered').waitFor()
  assert(fs.existsSync(path.join(root, 'result.txt')))
  const nodes=readPlan(root).nodes
  assert.equal(nodes.filter(n=>n.kind==='task' && n.meta.status==='merged').length,3)
  assert(fs.readFileSync(path.join(root,'PLAN.md'),'utf8').startsWith(legacy.trimEnd()))
  assert.equal(await page.locator('#runPlan:visible').count(),0)
  assert.deepEqual(errors, [])
  console.log('Saved multi-model tasks passed, legacy outline untouched')
}

async function checkFlow(page, errors) {
  const panel = page.locator('#taskStage'),aside=page.locator('aside')
  const shot = async (name) => {
    if (process.env.FUGUE_JOURNEY_DIR)
      await panel.screenshot({
        path: path.join(process.env.FUGUE_JOURNEY_DIR, name + '.png'),
      })
  }
  await page.setViewportSize({ width: 1280, height: 880 })
  if (!(await page.locator('#quick').isVisible()))
    await page.locator('#quick').focus()
  await page.locator('#quick').fill('直接运行：分析复变文档，给出优化建议')
  await page.getByRole('button', { name: '派发任务', exact: true }).click()
  const field = panel.locator('.followupInput')
  await panel.locator('.toolList summary').first().waitFor()
  await panel.getByText('正在对照章节目录').waitFor()
  assert.equal(await panel.locator('.toolItem').count(), 2)
  await field.fill('重点关注公式')
  await field.press('Enter')
  await panel.locator('.flowUndo').waitFor()
  await shot('running')
  await panel.locator('.flowUndo').click()
  await page.waitForFunction(
    () =>
      document
        .querySelector('.followupInput:enabled')
        ?.value.includes('重点关注公式') &&
      !document.querySelector('.flowSend').disabled,
  )
  await field.press('Enter')
  await panel.locator('.flowUndo').waitFor()
  await panel.locator('.runState.completed').waitFor({timeout:25000})
  assert.equal(await panel.locator('.pastRound').count(), 0)
  assert.equal(await panel.locator('.tabs,.rawLog').count(), 0)
  await panel.locator('.prose table:visible').last().waitFor()
  await panel.locator('.katex:visible').last().waitFor()
  await panel.locator('pre .hljs-keyword:visible').last().waitFor()
  await shot('answer')
  await panel
    .locator('.prose:visible li')
    .first()
    .evaluate((li) => {
      const selection = window.getSelection()
      selection.selectAllChildren(li)
      li.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
  await panel
    .locator('.selectionTools:popover-open')
    .getByText('保存到项目资料')
    .click()
  const selectedText = page.locator(
    'dialog[open] .workSheet[data-mode=record] textarea',
  )
  await selectedText.waitFor()
  assert.equal(await selectedText.inputValue(), '统一章节标题和目录')
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.getSelection().removeAllRanges())
  await panel.getByRole('button', { name: '大纲', exact: true }).last().click()
  await aside.locator('.docView .prose').waitFor()
  assert.equal(await aside.locator('.docStrip .temporary,.docPin').count(),0)
  await page.keyboard.press('Control+p')
  await page
    .locator('dialog .refList button')
    .filter({ hasText: 'example.html' })
    .click()
  await aside.locator('.docView iframe').waitFor()
  assert.equal(
    await aside.frameLocator('.docView iframe').locator('h1').innerText(),
    '预览样例',
  )
  await shot('documents')
  assert(
    await page.locator('aside')
      .locator('.docStrip div button:first-child')
      .evaluateAll(
        (items) =>
          items.length === 2 &&
          items.every((x) => x.clientWidth >= x.scrollWidth - 1),
      ),
  )
  await aside.locator('.docSource[aria-label="源码"]').click()
  const code = aside.locator('.docCode .cm-content')
  await code.evaluate((c) => {
    window.getSelection().selectAllChildren(c)
    c.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await aside
    .locator('.selectionTools:popover-open')
    .getByText('追问', { exact: true })
    .click()
  await page.waitForFunction(() =>
    document.querySelector('.followupInput')?.value.includes('预览样例'),
  )
  await field.fill('')
  await aside
    .locator('.docStrip button')
    .filter({ hasText: 'example.html' })
    .click()

  await page.keyboard.press('Control+w')
  await aside.locator('.docView .prose').waitFor()
  await page.keyboard.press('Escape')
  const pickFile=page.waitForEvent('filechooser')
  await field.press('Control+u')
  await (await pickFile).setFiles({name:'new.txt',mimeType:'text/plain',buffer:Buffer.from('test')})
  await panel.getByLabel('移除 new.txt').click()
  await field.fill('草稿')
  await panel.locator('.flowModel').click()
  await page.locator('#followupModelMenu .modelPickBtn').filter({hasText:/备用模型|second.model/i}).first().click()
  await page.keyboard.press('Escape')
  assert.match(await panel.locator('.flowModel').innerText(), /备用模型|second.model/i)
  await panel.locator('.pendingModelSwitch:visible').waitFor()
  await page.locator('#consoleTab').click()
  await page.locator('#taskTabList .taskTab').last().click()
  await field.waitFor()
  assert.equal(await field.inputValue(),'草稿')
  async function replyAction(name) {
    await panel.locator('.runOutput .prose:visible').last().evaluate(body => {
      const range = document.createRange()
      range.selectNodeContents(body)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await panel.locator('.selectionTools:popover-open').getByText(name).click()
  }
  await field.fill('')
  await replyAction('保存到项目资料')
  await page.locator('dialog[open] .workSheet[data-mode=record]').waitFor()
  assert.match(
    await page.locator('dialog .workSheet textarea').first().inputValue(),
    /文档优化建议/,
  )
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 720 })
  assert(
    await panel
      .locator('.flowBody')
      .evaluate((x) => x.scrollWidth <= x.clientWidth + 1),
  )
  for (const zoom of [1, 1.25, 1.5]) {
    await page.evaluate((z) => {
      document.body.style.zoom = z
    }, zoom)
    assert(
      await panel.locator('.flowModel').evaluate((b) => {
        const [mark, label] = b.children
        const center = (x) =>
          x.getBoundingClientRect().top + x.getBoundingClientRect().height / 2
        return (
          Math.abs(center(mark) - center(label)) <= 1 &&
          label.offsetHeight <= 21
        )
      }),
    )
  }
  await page.evaluate(() => {
    document.body.style.zoom = ''
  })
  await shot('flow-compact')
  assert.equal(await aside.locator('.deliveryScope').count(), 0)
  await page.setViewportSize({ width: 1280, height: 880 })
  await replyAction('保存到项目资料')
  const record = page.locator('dialog[open] .workSheet[data-mode=record]')
  await record.waitFor()
  await record.getByLabel('记录名称', { exact: true }).fill('复变文档分析')
  await page
    .locator('dialog')
    .getByRole('button', { name: '保存', exact: true })
    .click()
  await record.waitFor({ state: 'hidden' })
  if(await aside.isVisible())await page.locator('#close').click()
  await page.keyboard.press('Control+p')
  await page
    .locator('dialog .refList button')
    .filter({ hasText: 'review-fixture.js' })
    .click()
  await aside.locator('.docView .docCode .cm-content').waitFor()
  await page.keyboard.press('Control+w')
  await page.locator('#fileTree').waitFor()
  assert.deepEqual(errors, [])
  await field.fill('请使用新模型继续检查')
  await field.press('Enter')
  await panel.locator('.modelSwitch .switchCaption').filter({hasText:'手动切换模型'}).last().waitFor()
  await panel.locator('.pendingModelSwitch').waitFor({state:'hidden'})
  await panel.locator('.modelSwitch .switchCaption').last().evaluate(el=>el.scrollIntoView({block:'center'}))
  await page.waitForTimeout(250)
  await shot('manual-model-switch')
  assert.deepEqual(errors,[])
  console.log('Single flow passed')
}
