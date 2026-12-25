import {critical,readIntent,normalizeCorrection,typoRequest,simpleConversion,requiresReview} from './intent.mjs'

const filePattern=/[\p{L}\d_-]+(?:[./\\][\p{L}\d_-]+)*\.(?:md|txt|html?|css|scss|[cm]?[jt]sx?|json|csv|py|vue|svelte|go|rs|yaml)\b/giu
const complicated=/迁移|重构|发布|部署|删除文件|批量|全局|跨模块|多模块|并行|自动委派|自由调度|动态拆分|依赖升级|打包|安装依赖|数据库|密钥|令牌|鉴权|登录|加密|安全|仔细规划|先规划|规划模型|拆分方案|分析方案|生成方案|比较方案|另行设计|git\s+(?:push|reset)|<!--|@\w/i
const change=/设置为|设为|修改|调整|更新|替换|修正|更正|改成|改为|修复|增加|添加|补充|新增|创建|生成|格式化|写入|输出|汇总|核对|检查|运行|执行|验证|测试|补齐|重命名|整理|读取|优化|\bfix\b/i
const small=/文案|标题|注释|标点|字号|字重|颜色|间距|圆角|边距|字段值|文本|格式化|排版|替换|改为|改成|说明文字|按钮文字/
const safe=s=>s.length<=500&&!complicated.test(s)&&!critical(s)&&!/[<>]{2}|[\r\n]/.test(s)
const files=s=>[...new Set(s.match(filePattern)||[])]

// A short implementation and its own test can share an isolated session.
// Parse only literal relative paths and one explicit, file-scoped command.
// Never execute a command extracted from the request.
const planned=/规划|计划|方案|分工|编排|拆[分解]|分步|分阶段|第.{1,3}步|分.{1,3}步|分别|依赖|联调|模块|跨服务|多模型|委派|复核|审查|架构|重写|全仓|生产环境|访问控制|删除|回滚|脚本|推送|\bgit\b|[?？]/i
const prohibited=/(?:不要|不需要|无需|不用|禁止|不能|不得|别|不)\s*(?:运行|执行|测试|补充|编写|实现|创建|新增|添加)/
const editFile=/(?:实现|修复|完善|修改|编写|补全|补充|新增|创建|添加|补齐|更新)\s*[\x60"']?((?:\.[\\/])?(?:[\w-]+[\\/])*[\w.-]+\.(?:[cm]?[jt]sx?|py))\b/g
const normalize=s=>s.replaceAll('\\','/').replace(/^\.\//,'')
// A single entry point with local helpers and its matching test. A list
// alone is not enough to collapse multiple independent deliverables.
function componentFiles(text){
  const list=text.match(/^(?:请)?(?:实现|完成|完善|修复|开发)[^。；，\n]{1,36}[。，；]\s*(?:只|仅)(?:改|修改|编辑)\s*([^。；\n]+)[。；]/)
  if(!list||/独立|各自|另行|另外|另一个|多个模块|两个模块|多模块|跨模块|多项目|其他模块|其它模块|(?:npm|yarn|pnpm|pytest|bun|deno)\b/.test(text))return
  const names=list[1].split(/[、，,]/).map(s=>normalize(s.trim()))
  if(names.length<3||names.length>4||new Set(names).size!==names.length)return
  const dir=names[0].slice(0,names[0].lastIndexOf('/')+1)
  if(!names.every(n=>/^(?:[\w-]+\/)*[\w-]+(?:\.(?:test|spec))?\.[cm]?[jt]sx?$/.test(n)&&n.slice(0,n.lastIndexOf('/')+1)===dir))return
  if(names.filter(n=>/\.(?:test|spec)\./.test(n)).length!==1)return
  const extra=text.slice(list[0].length)
  if(!/(?:串联|组合|调用|整合|集成)/.test(extra)||!/(?:测试|覆盖|node:test)/.test(extra))return
  if(files(text.replace(list[1],' ')).some(n=>!names.includes(normalize(n))))return
  if(text.match(/\bnode\s+/g)?.length!==1)return
  const test=names.find(n=>/\.(?:test|spec)\./.test(n))
  const source=test.replace(/\.(?:test|spec)(?=\.[^.]+$)/,'')
  const entry=source.split('/').at(-1).split('.')[0]
  if(!names.includes(source)||![...extra.matchAll(/\b([a-zA-Z_]\w*)\s*\(/g)].some(m=>m[1]===entry))return
  return names
}
function pairedTask(text){
  if(text.length>500||/[\r\n;&|$<>]|(?:^|[\\/])\.\.[\\/]/.test(text)||prohibited.test(text)||requiresReview(text))return
  const component=componentFiles(text)
  const intent=component?text.replace(/模块(?=[。，；])/,'').replace(/(串联|组合|调用|整合|集成)(?:两|上述|这些)?模块/g,'$1'):text
  if(planned.test(intent))return
  if(/步骤|按顺序|多步|(?:^|[；。：:])\s*(?:[1-9][.)、）:：]|[-*]\s)/.test(text))return
  // Data constraints are not system-wide changes or security tasks.
  const scope=text.replaceAll('安全整数','整数').replace(/全局(?=[^，。,；\s]{0,10}去重)/g,'')
  if(!safe(scope)||/联网|提交|安装|上传|下载|外部服务|线上|远程|命令行工具/.test(scope.replace(/(?:禁止|不要|不得|不|无需)(?:联网|安装|提交|上传|下载)/g,'')))return
  const edits=[...text.matchAll(editFile)]
  const names=component||[...new Set(edits.map(m=>normalize(m[1])))]
  if(!component&&(names.length!==2||files(text.replace(editFile,' $1')).some(n=>!names.includes(normalize(n)))))return
  const commands=[...text.matchAll(/\b(node --test|pytest) ["']?([\w./\\-]+)["']?(?=[\x60\s，。；,]|$)/g)]
  if(commands.length!==1)return
  const [,runner,path]=commands[0],test=normalize(path)
  const source=component?test.replace(/\.(?:test|spec)(?=\.[^.]+$)/,''):names.find(n=>n!==test)
  if(!names.includes(test)||!source||/^\s*[-\w./\\]/.test(text.slice(commands[0].index+commands[0][0].length)))return
  const matches=runner==='pytest'
    ? source.endsWith('.py')&&[source.replace(/([^/]+)$/,'test_$1'),source.replace(/\.py$/,'_test.py')].includes(test)
    : /\.[cm]?[jt]sx?$/.test(source)&&['test','spec'].some(s=>source.replace(/(\.[^.]+)$/,'.'+s+'$1')===test)
  if(!matches)return
  const reason='实现和配套测试范围明确，验证命令已指定，省去模型规划'
  return {steps:[{title:text,hint:{title:text,level:'medium',domain:'general'}}],reason,
    acceptance:'交付文件：'+(component||[source,test]).join('、')+'；单独运行 '+runner+' '+test+' 并核对结果'}
}

// Suggested assertions only. They never become extra blocking requirements.
export function boundaryChecks(text){
  const labels=[
    [/非空字符串|不能为空|非空白/,'空串和纯空白'],
    [/\btrim\b|去除.*空白/i,'各字段首尾空白'],
    [/安全整数/,'小数和越界整数'],
    [/非零/,'零值'],
    [/去重/,'重复项及有效性顺序'],
    [/排序|升序|降序/,'排序规则'],
    [/\bCLI\b|命令行/i,'命令行成功与失败的输出和退出码'],
    [/\bHTTP\b/i,'HTTP 正常响应与错误状态'],
    [/过期|超时/,'截止时刻前后与恰好到期'],
    [/跨模块|联调/,'新增用例确实执行并覆盖跨模块边界'],
    [/(?:不|不得|不能|禁止)(?:修改|改动?|改变|变更)输入/,'输入不变'],
  ].filter(([pattern])=>pattern.test(text)).map(([,label])=>label)
  return labels.length?'测试建议：先覆盖用户指定用例，再按原始规则核对'+labels.join('、')+'。':''
}
const item=/^(?:第([一二三四五六七八1-8])步[：:、. ]*|([1-8])[.、)）:：]\s*|[-*]\s+)(.+)$/
function ordered(text){
  const lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  if(lines.length===1&&/(?:第一步|1[.、)）])/.test(text)){
    lines.splice(0,1,...text.split(/[；;。]\s*(?=第[一二三四五六七八1-8]步|[1-8][.、)）])/).map(s=>s.trim()))
  }
  if(lines.length<2||lines.length>10)return
  if(!item.test(lines[0])&&lines[0].length<=120&&/步骤|按顺序|清单|[：:]$/.test(lines[0]))lines.shift()
  const steps=[]
  let acceptance
  for(const line of lines){
    const check=line.match(/^验收(?:标准|条件)?[：:]\s*(.+)/)
    if(check&&!acceptance&&safe(line)){acceptance=check[1];continue}
    const m=line.match(item)
    if(!m||acceptance)return
    const n=m[1]||m[2]
    if(n&&Number(n)!==steps.length+1&&'一二三四五六七八'.indexOf(n)!==steps.length)return
    const title=m[3].trim()
    if(!safe(title)||!change.test(normalizeCorrection(title))||/独立.*(?:验收|复核)|^\[|^约束|^决策|^摘要/.test(title))return
    steps.push({title})
  }
  if(steps.length>=2&&steps.length<=8)return {steps,acceptance:acceptance||'按清单逐项核对最终交付'}
}

function smallRepoSingleStep(b, filesList) {
  if (!Array.isArray(filesList) || b.routingPolicy === 'remote') return
  const text = b.originalRequest?.trim() || b.title.trim()
  if (!text || text.length > 2400 || critical(text) || readIntent(text) || readIntent(b.title)) return
  if (/(?:拆[分解]|分步|分阶段|并行|多模型|先规划|仔细规划|规划模型|分析方案|比较方案|另行设计|第[一二三四1-4]步|按顺序|多步|全仓重构|迁移|部署|发布|数据库|鉴权|密钥|令牌|加密|访问控制|删除文件|回滚|git\s+(?:push|reset)|<!--|@\w)/i.test(text))
    return
  if (/(?:^|\n)\s*(?:[1-9][.)、）:：]|[-*]\s)/.test(text)) return
  const cmd = text.match(/\b(?:node --test(?: [^\s，。；,;]+)+|pytest(?: [^\s，。；,;]+)*|(?:python3?|py)\s+-m\s+(?:unittest|pytest)(?: [^\s，。；,;]+)*|npm (?:run )?test|pnpm test|yarn test|go test(?: [^\s，。；,;]+)*|cargo test(?: [^\s，。；,;]+)*)\b/i)?.[0]
  if (!cmd) return
  const repoFiles = filesList
    .map((f) => normalize(String(f)))
    .filter((f) => f && f !== 'PLAN.md' && !f.startsWith('.agent-runs/'))
  if (repoFiles.length < 2 || repoFiles.length > 20) return
  const mentioned = [...new Set((text.match(filePattern) || []).map((f) => normalize(f)))]
  const existingMentioned = mentioned.filter((f) => repoFiles.includes(f))
  const dirMentioned = /\b(?:src|lib|bin|tests?|app|pkg)\b/i.test(text) && repoFiles.some((f) => /^(?:src|lib|bin|tests?|app|pkg)\//i.test(f))
  if (!existingMentioned.length && !dirMentioned) return
  const multiFile = repoFiles.length >= 4 || /跨模块|多模块|联调|集成|兼容|重构/i.test(text)
  const domain = /\b(?:ui|html|css|react|vue|页面|样式|前端)\b/i.test(text) ? 'ui' : 'backend'
  const title = b.title.trim()
  const label = title.replace(/[。；，].*$/, '').slice(0, 18) || '完成开发与测试'
  const rules = [
    existingMentioned.length ? `遵守 ${existingMentioned[0]} 与允许修改范围` : '遵守指定规范与允许修改范围',
    `原样执行 ${cmd} 并通过全部测试`,
  ]
  const proc = text.match(/只在本项目内工作[^。；\n]*|(?:不联网|不安装|不提交)(?:[、，,](?:不联网|不安装|不提交))*/)?.[0]
  if (proc) rules.push(proc)
  return {
    smallRepo: true,
    reviewRequired: multiFile || requiresReview(text),
    label,
    reason: `小型自包含项目（${repoFiles.length} 个文件）且范围与验证命令明确，本地直配单步执行并保留独立复核`,
    steps: [{
      title,
      hint: { label, role: '主力实现', title, level: 'medium', domain },
    }],
    acceptance: rules.join('；'),
  }
}

// Only derive steps from user-supplied instructions. Never infer permissions,
// rewrite a saved draft, or remove any restrictions from the original goal.
export function localDraft(b, repoFiles){
  if(b.modeKind==='plan'||b.files||b.origin||b.reference||b.locks?.length||
    b.refine&&(!b.initialDraft||b.refine.selection)||b.readOnly||b.conductor)return
  const text=b.originalRequest?.trim()||b.title.trim()
  if(text.length>2400||critical(text)||readIntent(text)||readIntent(b.title))return
  if(text===b.title.trim()&&!b.reviewRequired&&!b.review?.token&&!b.reviewer){
    if(!b.modeKind&&text.length<=160&&safe(text)&&!planned.test(text)&&!prohibited.test(text)&&
       /html|单页网页|静态网页/i.test(text)&&/做|写|生成|完成|实现|制作|创建|设计|优化|修改|搭建|build|create/i.test(text)&&
       !/多页|后端|服务端|服务器|接口|联网|支付|注册|账号|同步|框架|依赖|打包|桌面|exe|electron|api|server|react|vue|然后|接着|再把|再做|前后端|独立|验收标准/i.test(text)&&
       !requiresReview(text)&&files(text).every(f=>/\.html?$/i.test(f))&&files(text).length<=1){
      return {steps:[{title:text,hint:{title:text,level:'medium',domain:'ui'}}],acceptance:'核对页面内容和主要交互，检查窄屏与桌面布局'}
    }
    const pair=pairedTask(text)
    if(pair)return pair
  }
  if(!complicated.test(text)){
    const list=ordered(text)
    if(list)return list
    if(safe(text)&&change.test(normalizeCorrection(text))){
      const names=files(text)
      const typo=typoRequest(text)
      if(typo&&!names.length&&/\bREADME\b/i.test(text))names.push('README')
      const report=simpleConversion(text,names)&&names.some(n=>/\.txt$/i.test(n))&&
        /品名|商品名/.test(text)&&/汇总|合计/.test(text)&&/生成|写入|输出/.test(text)&&/升序/.test(text)&&/TOTAL\s*=/i.test(text)
      const single=names.length===1&&text.length<=240
      const setting=single&&/\.json\b/.test(text)&&/(?:改为|设置为|调整为|设为|修改为)/.test(text)
      const fix=single&&/修复|修正|解决/.test(text)&&/报错|TypeError|ReferenceError|SyntaxError|空指针|未定义|越界/i.test(text)
      const verify=names.length<=1&&text.length<160&&/^(?:请|帮我|请帮我)?(?:只需|仅)?(?:运行|执行)\s*(?:npm (?:run )?test|pnpm test|yarn test|node --test|pytest|go test|cargo test)\b[^;&|\x60$<>]*$/i.test(text)&&
        !/修改|修复|实现|新增|调整|优化|重写|删除|接着|然后/.test(text)
      if((report||verify||setting||fix||(single&&(typo||small.test(text))))&&
         !/(?:然后|接着|再|最后).{0,10}(?:开发|实现|设计|新增功能)|多个步骤|分[二三四五六七八\d]步/.test(text)){
        const title=b.title.trim()
        const check=text.match(/验收(?:条件|标准)?[：:]\s*(.+)$/)?.[1]
        return {steps:[{title,hint:{title,level:fix?'medium':'low',domain:verify?'test':report?'general':undefined}}],
          acceptance:check||(verify?'报告指定命令的实际运行结果与未执行项':fix?'复现并验证指定错误已修复':setting?'检查指定字段的实际值和 JSON 格式':report?'按品名升序逐项核对原始数据和末行 TOTAL':'核对指定文件的修改和用户要求的检查')}
      }
    }
  }
  return smallRepoSingleStep(b, repoFiles)
}
