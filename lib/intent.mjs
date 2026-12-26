// Normalize only for classification. Preserve the actual request and filenames.
const typoTerms=/错别?字|拼写(?:错误)?|笔误|打字错误|\b(?:typos?|misspellings?|spelling (?:error|mistake)s?)\b/i
export const typoRequest=text=>typoTerms.test(text)

export function normalizeCorrection(text){
  if(!typoRequest(text))return text
  return text.replace(/修正|更正|纠正|改正/g,'修改').replace(typoTerms,'拼写')
}

// Classify only the instruction. Keep the original text, including labels, for the agent.
export function instructionText(value) {
  const text=String(value||'').split('\n引用成果（仅供参考，不扩展当前授权）')[0]
  // Quoted text next to an edit verb is data. Never strip standalone restrictions.
  return text.replace(/(?:“[^”\n]{1,120}”|‘[^’\n]{1,120}’|「[^」\n]{1,120}」|"[^"\n]{1,120}"|'[^'\n]{1,120}'|\x60[^\x60\n]{1,120}\x60)/g,
    (q,i)=>/(?:把|将|替换|改成|改为|换成|文案|标题|标签|按钮|文本|rename|replace)\s*$/i.test(text.slice(0,i)) ||
      /^\s*(?:按钮|文案|标签|选项|标题|替换为|改成|改为|换成)/.test(text.slice(i+q.length)) ? '「…」' : q)
}

// Strip only complete resource or data restrictions for the consent test.
// Delegation, parallelism and the actual task still use the original instruction.
export function exclusiveFile(text){
  const user=instructionText(text)
  if(!/(?:不要|禁止|不得|别)(?:改|修改|动)(?:其他|其它|其余)文件|其他文件保持不变/.test(user))return
  const paths=user.match(/[\w./-]+\.[a-z]{1,8}\b/gi)||[]
  if(paths.length===1&&!paths[0].startsWith('/')&&!paths[0].includes('..'))return paths[0].replace(/^\.\//,'')
}

function executionClause(text){
  const separate=/(?:^|[，,；;。]\s*)(?:请|请帮我|帮我)?(?:修改|更新|创建|新建|修复|重构|补充|调整|实现|新增)\s*[\w./-]+\.[a-z]{1,8}\b/i
  if(!separate.test(text))return text
  if(/(?:改|修改|动)(?:其他|其它|其余)文件/.test(text)&&!exclusiveFile(text))return text
  return text.replace(/([，,；;。])\s*(?:(?:不要|禁止|不得|别)(?:委派|并行|拆分|(?:改|修改|动)(?:其他|其它|其余)文件)|编号(?:不得|不要)写入文件)\s*(?=[，,；;。！!]|$)/g,'$1')
}

// Keep prohibitions distinct from ordered requests and path-specific exclusions.
export function readIntent(title, suggested=false, step=false) {
  const current=executionClause(instructionText(title))
    .replace(/^\s*@\S+\s+/,'').replace(/(?:引用|根据|按照|参考|基于)[^，。；\n]{0,18}只读(?:审查|分析|检查)?(?:报告|结果|结论)/g,'')
  if(/^\s*(?:请|仅|先)?只读/.test(current))return true
  if(/(?:可以吗|行吗|好不好|对吗|是否可行)[?？。!！\s]*$/.test(current))return true
  const staged=current.replace(/(?:完成|实现|开发|修改|执行)后[，, ]*(?:不要|别)再修改(?:代码|文件)?[，, ]*只做(?:只读)?(?:验收|复核|检查)/g,'')
  if(staged!==current&&!/优化|改造|开发|实现|执行|修改|修复|重构|新增|创建|生成|落地/.test(staged))return true
  // A restriction on a specific file category is local only when a
  // separate, explicit edit is requested. Preserve the actual prompt.
  const limited=staged.replace(/(?:不要|禁止|不得|别|不)(?:修改|动|改动?|编辑|写入)(?:单元测试|测试|配置|文档|样式|业务|源码|生产)(?:文件|目录|代码|模块)(?=[，,。；;\s]|$)/g,'')
  const scoped=(limited!==staged&&/(?:^|[，,；;。\s])(?:请|帮我|请帮我|仅|只)?(?:实现|新增|修改|修正|修复|调整|编写|创建|更新|生成|重构|补充)\s*[\w./-]+\.[a-z]{1,8}\b/i.test(limited)?limited:staged)
    .replace(/(?:安排|进行|最后|再|由[^，。\n]{1,12}负责|并)?(?:独立)?只读(?:复核|验收|审阅|复查|检查)(?:一下)?(?![\u4e00-\u9fa5])/g,'')
    .replace(/(?:不要|禁止|不得|别|不)(?:修改|动|改动?|编辑|写入)(?:其他|其它|其余|无关|别的)(?:文件|目录|代码|项目|内容|部分|模块)/g,'')
    .replace(/(?:其他|其它|其余|无关|别的)(?:文件|目录|代码|项目|内容|部分|模块)(?:都|一律)?(?:先别|别|不许|禁止|不要|不得|不用|不)(?:修改|改动?|动|编辑|写入)/g,'')
  // Exclude local prohibitions from the requested action. A global ban on
  // edits must still win, even if a proposed solution names a file.
  // A function's immutable argument is a data constraint. Only disambiguate it
  // when a separate code edit was requested. A ban on editing files still wins.
  const codeEdit=/(?:^|[，,。；;\s])(?:请|请帮我|帮我)?(?:只改|实现|编写|修改|修复|重构|完善|新增|开发|补充)\s*[\x60"']?(?:[\w./\\-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|cpp|cs)\b|函数|方法|[\w.]+\s*\()/i.test(scoped)
  const normalized=normalizeCorrection(codeEdit?scoped.replace(/(?:不得|不要|不能|禁止|不允许|不)(?:修改|改变|改动?|变更)(?:原始?)?输入(?:数据|参数|数组|对象|列表|事件)?(?=[，,；;。\s!?！？]|$)/g,''):scoped)
  const withoutCreation=normalized.replace(/(?:先别|别|禁止|不允许|不要|无需|不得|不必|暂不|先不|不需要|不能|不)\s*(?:直接|实际|再|新)?(?:生成|新建|创建|新增|添加|输出到|保存到|删除|运行|安装|提交|部署)[^，,。；;\n]*?(?=然后|接着|但(?:是)?|再(?:帮我|请|修改|实现|调整|修复)|[，,。；;\n]|$)/g,'')
  if(withoutCreation!==normalized&&!/改成|改为|替换|写入|生成|新建|创建|新增|修改|修复|优化|开发|实现|完善|编写|补充|执行|调整|重构|打包|添加|删除|运行/.test(withoutCreation))return true
  const intent=withoutCreation.replace(/(?:不要|禁止|不得|别|不)(?:修改|动|改|编辑)\s*[\x60"']?[\w.-]+(?:[\\/][\w.-]*)*/gi,'')
  if(/只读|仅(?:分析|审查|检查|看|给)|只(?:看|分析|检查|给|审查)|(?:不要|别|禁止|无需|不得|不允许|不)(?:动(?!态)|改|修改|写入|编辑|实施|执行|写代码)|read.only|advice only|do not (?:modify|edit|write)/i.test(intent))return true
  const execute=/(?:按|根据|基于).{0,30}(?:建议|方案|计划|报告|P[0-2]).{0,12}(?:执行|实施|修改|优化|修复|落实|开发|完成)|^(?:请|帮我|直接|继续|全部|\s)*执行\s*P[0-2]/i.test(intent)
  if(/只读/.test(current)&&!execute&&!/(?:新增|修改|生成|创建|写入|修复|实现|开发|重构|优化|添加|完善|调整(?:按钮|界面|布局|文案|样式))/.test(intent))return true
  if(/(?:先别|不需要|无需|不要|禁止|暂不|先不)(?:实际|直接|现在|马上|进行|任何|\s)*(?:改动|修改|动代码|动手|写代码|改代码|落地|实施|执行)/.test(intent))return true
  const write=/改成|改为|落实|调整|替换|打包|生成|写入|创建|实现|修复|优化|改造|重构|修改|新增|添加|编写|落地|完善|升级|解决|开发|\b(?:implement|fix|refactor|update)\b/i
  // A negated, path-specific edit can be stripped above. Do not infer a
  // correction from the remaining noun unless another action was requested.
  if(typoRequest(normalized)&&!execute&&!write.test(intent)&&
    (normalized!==intent||/只查|仅查|只找|仅找|找出|检查|查找|指出/.test(intent)))return true
  // Questions about a change grant no permission. An ordered request to implement it does.
  const action=/(?:然后|接着|再|并|直接|之后|完成后|分析后|分析完|看完|给我|帮我)\s*(?:帮我|给我|直接|进行|执行|动手|全部|立即|实际|顺便|先)*(?:实现|修复|优化|改造|重构|修改|新增|添加|编写|落地|完善|升级|解决|开发|执行|调整|替换|打包|改成|改为|落实)/
  if(typoRequest(intent)&&/(?:是否|能否|怎么|如何|要不要|需不需要|有没有|哪里|哪些).{0,40}(?:拼写|修改|修复)|(?:吗|呢|[?？])\s*$/.test(intent)&&!/(?:然后|再|接着|完成后|分析完|检查后)(?:直接|帮我)?(?:修改|修复)/.test(intent))return true
  if(typoRequest(intent)&&/(?:禁止|不要|不得|先别|无需|暂不)\s*(?:修复|纠错|fix)/i.test(intent))return true
  if(execute&&/(?:是否|能否|如何|怎么|可否).{0,30}执行|执行.{0,16}(?:吗|呢|[?？])/.test(intent))return true
  if(execute)return false
  if(action.test(intent)||/(?:帮我|给我|请你?)把.{1,80}(?:改为|改成|换成|替换|删除)/.test(intent))return false
  if(/(?:值不值得|是否|需不需要|有必要|需要|应该|值得|可以|能否).{0,20}(?:修改|优化|调整|重构|修复|改动).{0,12}(?:[?？]|吗|呢|地方|建议|空间)|(?:怎么|如何|哪些|哪里|哪儿|有什么).{0,30}(?:优化|改动|修改|重构|实现|修复|调整|建议)|(?:有什么|哪些).{0,12}(?:问题|不足|风险)|(?:你觉得|你认为|怎么看|合理吗|为什么|给点建议|优化建议)/.test(intent))return true
  if(!step&&!/^(分析|检查)$/.test(intent.trim())&&/^(?:可以|能否|能不能|请|帮我|给我|再|先|深入|仔细|详细|进一步|\s)*(?:分析|审查|评估|看看|研究|审阅|调研|解释|比较|对比|梳理|检查(?=.{2}))/.test(intent)&&
     !/(?:修改|修复|开发|执行|写入|生成|创建|提交|打包|替换|落实|更新|重构|实现|并优化|并调整)/.test(intent))return true
  if(/先(?:给我|给)?(?:分析|建议|看看)|^(?:请|帮我|请帮我)?(?:分析|审查|评估|检查).*(?:方案|如何|哪些|怎么|建议)/.test(intent))return true
  return write.test(intent)||codeEdit?false:suggested
}

export function noDelegation(text){
  const t=instructionText(text)
  if(/(?:不要|禁止|不允许|无需|不得|别|不)(?:动态|自动|再)?(?:委派|调度|分配|派发|使用子任务|(?:找|交给|用|调用|使用|让)(?:其[他它]的?|别的)?(?:模型|agent|助手))|只由你(?:来|负责|完成)|别找别人|(?:do not|don't|never) delegate|no delegation|without (?:delegat|subagents)/i.test(t))return true
  // A choice between doing the work and delegating is not a prohibition.
  if(/(?:或者?|也可(?:以)?|可以|允许|按需|自行判断|自主判断).{0,24}(?:委派|交给|调度|其他模型)/.test(t))return false
  return /(?:自己|独立|单独)完成/.test(t)
}
export const noParallel=text=>/(?:不要|禁止|不允许|无需|不得|别|不)(?:动态|自动|再)?并行|串行执行|按顺序执行|no parallel|sequentially/i.test(instructionText(text))
export const singleTask=text=>/(?:不要|禁止|不允许|无需|不得|别|不)(?:动态|自动|再)?拆分|只用一个任务|single task|do not split/i.test(instructionText(text))
export const differentReviewer=text=>/(?:使用|用|换用|安排|由|要求|必须)?(?:另一个|不同|其他|其它)模型(?:来|进行|负责|做|独立|只读|交叉|的|\s)*(?:复核|验收|审查)|(?:复核|验收)(?:必须|需|请)?(?:使用|用|换用)(?:另一个|不同|其他|其它)模型/.test(String(text).replace(/(?:无需|不需要|不要|禁止)(?:使用|用)?(?:不同|其他|另一个)模型/g,''))
export function requiresReview(text){
  if(differentReviewer(text))return true
  return /(?:独立|交叉|另行|只读)+(?:复核|验收|审阅|审查|检查)|independent review/i.test(
    text.replace(/(?:不需要|无需|不要|取消|禁止)(?:独立|交叉|另行|只读)+(?:复核|验收|审阅|审查|检查)/g,''))
}
// A label on a permissions page does not change authorization. Keep actual
// permission, payment and data operations subject to review.
export function critical(text){
  const scope=instructionText(text).replace(/并发(?:上限|数量|数)?的?(?=按钮(?:文字|标题|文案)|标签文案)/g,'').replace(/(?:支付|鉴权|认证|登录授权|权限)(?:设置|管理)?(?:页面|界面|弹窗|页)(?:的)?(?=(?:按钮|提示|文案|标题|颜色|字号|间距|样式|图标|布局))/g,'')
  return /数据库迁移|数据迁移|支付|鉴权|认证|登录授权|权限|并发|安全漏洞|生产部署|migration|authentication|security/i.test(scope)
}
export function originalGoal(b) {
  const original=typeof b.originalRequest==='string'?b.originalRequest.trim():''
  if(original.length>32000)throw Error('原始要求过长，请将参考资料作为附件。')
  return original && original!==b.title ? [original,b.title].join('\n') : b.title
}

// Skip planning only for an unambiguous single read. Explicit planning,
// independent checks and multi-step requests keep their normal workflow.
export function simpleAnalysis(text){
  return text.length<=500&&!/[\r\n]|规划|编排|拆分|拆解|分工|分步|清单|草稿|定时|多模型|多个模型|并行|委派|分别|先.{1,60}再|@|生成方案/.test(text)&&
    /只读|分析|看看|审查|评估|解释|检查|研究|梳理|对比|先别改|先别动|read.only/i.test(text)&&readIntent(text)&&!requiresReview(text)&&!critical(text)
}
export function simpleConversion(text,paths){
  const names=[...paths]
  return names.length>=2&&names.length<=4&&names.filter(n=>/\.csv$/i.test(n)).length===1&&
    names.every(n=>/\.(csv|json|txt)$/i.test(n))&&/汇总|合计|排序|升序|降序|去重|转换格式/.test(text)&&
    !/跨表|多表|批量|大文件|百万|流式|算法|服务|可视化|跨模块|安装依赖|联调|数据库|复杂规则|加权|关联查询/.test(text)
}

export function discussionIntent(text,active,draft){
  const t=instructionText(text).trim()
  if(!active&&!draft&&/^(?:@|#|\/|(?:请|帮我)?(?:直接执行|直接运行|手动编排))/.test(t))return ''
  const question=/[?？吗呢]\s*[。!！]?$|有(?:什么|哪些)(?:风险|影响|问题|好处|区别)|会不会|好不好|行不行|怎么样|^(?:为什么|你觉得|是否|如何|怎么|能否|可不可以|能不能|what\b|how\b|why\b|should\b|could\b|would\b|is |are |do |can )/i.test(t)
  const negative=/(?:不要|先别|暂不|不用|无需|不必|先不|别急着|禁止|不想|不需要|do not|don't).{0,12}(?:改|生成|调整|计划|执行|做|创建|实现|draft|change|plan)/i.test(t)
  if(question||negative)return 'ask'
  if(draft){
    if(/^(?:请|帮我|麻烦|再|先|直接|就|请你|给我|\s)*(?:把|将|去掉|改|换|调整|重排|重新规划|增加|添加|删|移除|合并|拆|补充|精简|取消|保留|只做|只保留|按.{0,30}(?:调整|修改|更新|改)|第.{1,5}步.{0,8}(?:交给|换|改|删|移|用)|remove\b|change\b|update\b|add\b|revise\b|merge\b)/i.test(t))return 'adjust'
    return 'ask'
  }
  if(active){
    if(/(?:生成|整理成|转为|转成|创建|制定|列出|做个|新建).{0,8}(?:草稿|计划|任务)|按.{0,50}(?:做|执行|实现|落地|开发|推进|开始)|^(?:就这样|开始执行|开始实现|开始开发|执行方案)|(?:create|make|generate|draft) (?:a |the )?(?:plan|draft)|^implement\b/i.test(t))return 'draft'
    return 'ask'
  }
  return readIntent(t)||/^(?:你好|嗨|hi\b|hello\b|聊聊|讨论|我们聊|我想先聊|请问|介绍一下|说说|帮我看看|项目进展|还有哪些|解释|explain\b|discuss\b|summarize\b)|(?:额度|调度|进度).{0,8}(?:怎么样|多少|情况)|有什么建议/i.test(t)?'ask':''
}

export function explicitExecution(question){
  // This is a narrow opt-in for skipping confirmation, never a chat router.
  // Unrecognized wording still gets a proposal from the same CLI.
  const instruction=executionClause(instructionText(question)).replaceAll('「…」','<label>').trim()
  if(readIntent(instruction)||discussionIntent(instruction,false,false)==='ask')return false
  // Only the user's own current instruction can authorize starting work.
  // Unknown or conditional requests stay as proposals. Never infer consent
  // from attachments, a reply to an old proposal, or a model's action alone.
  if(/[?？“”「」\x60"]|(?:^|\n)参考文件：|(?:如果|假如|是否|讨论|建议一下|先看|先分析|仅供参考|先给|思路|不要|不用|不必|不许|不想|不需要|不允许|先别|先不|暂不|别急|禁止|无需|仅需|只要)|\b(?:if|maybe|consider|plan|don't|do not|not yet|advice only)\b/i.test(instruction))return false
  if(/(?:方案|计划)(?!列表|页面|按钮|标题|界面|菜单|卡片|标签)/.test(instruction))return false
  if(/^(?:请|请你|帮我|请帮我)?(?:把|将).{1,100}(?:改成|改为|替换为|换成).+/.test(instruction))return true
  return /(?:^|[，,。；;\n]\s*(?=请|帮我|麻烦|直接|现在|马上))(?:(?:麻烦你?|请你?|帮我|给我|替我|直接|现在|马上|继续|开始|先|再|就|把|将|全部)\s*)*(?:完成|实现|开发|执行|做|创建|新建|修改|改成|改为|调整|修复|修一下|更新|优化|添加|新增|重构|落地|打包|部署|运行)|^(?:please\s+)?(?:implement|build|create|fix|update|refactor|run)\b/i.test(instruction)
}

// Keep the user's original task session. This guard only limits write access.
export function followupReadOnly(input){
  const text=String(input||'').split('\n参考文件：')[0].trim()
  return discussionIntent(text,false,false)==='ask'||readIntent(text)
}

// Only standalone replies to a visible, versioned proposal may commit it.
export function planReply(text,plan){
  if(!plan?.version)return ''
  const t=String(text).trim().replace(/[。！!.]+$/,'')
  if(plan.schedule&&/^(?:确认创建|确认|确认执行|创建吧|confirm)$/i.test(t))return 'confirm'
  if(/^(?:确认(?:[，, ]*(?:开始执行|执行|开工|开始|运行))?|开始(?:吧|执行吧?|开发吧?)?|开工吧?|执行吧?|运行吧?|按这个安排执行|就按这个执行|confirm|go ahead|start|run)$/i.test(t))return 'confirm'
  if(plan.awaiting&&/^(?:可以|行|好|好的|同意|没问题|(?:好[，, ]*)?就这么办|ok|yes)$/i.test(t))return 'confirm'
  if(/^(?:请|先|帮我)*(?:取消|放弃|取消执行|取消安排|算了|先不做了|不执行了|cancel)(?:吧)?$/i.test(t))return 'cancel'
  if(/^(?:请|先|帮我)*(?:保存|保存一下|保存下来|保存为待办|存为待办|加入待办|save)(?:吧|[，, ]*(?:暂时不做|先不执行|以后再做|明天再做))?$/i.test(t))return 'save'
  return ''
}
export function projectInstruction(value){
  const text=String(value||'').trim()
  if(/[?？]$/.test(text))return
  if(/^(?:查看|显示|读取)(?:项目说明|FUGUE\.md)$/i.test(text))return {op:'show'}
  const prefix=/^(?:请|帮我|请帮我)?(?:写入|记入|添加到|追加到|保存到)\s*(?:项目说明|FUGUE\.md)[：:，,\s]+(.+)$/i.exec(text)
  const suffix=/^(?:请|帮我|请帮我)?(?:把|将)(.+?)(?:写入|写进|记入|添加到|追加到|保存到)\s*(?:项目说明|FUGUE\.md)[。.]?$/i.exec(text)
  const line=(prefix||suffix)?.[1]?.trim()
  if(line)return {op:'append',text:line}
}
export function memoryRequest(value){
  const text=String(value||'').trim()
  if(/^(?:查看记忆|你(?:现在)?(?:还)?记住了哪些(?:项目要求|偏好|内容)?|你(?:还)?记得什么|列出(?:项目|全局)?记忆)[？?。]?$/.test(text))return {op:'show'}
  const m=/^(?:请|帮我)?(记住项目决策|记录项目决策|记住项目要求|记录项目要求|记住全局偏好|记录全局偏好|记住|忘记|忘掉|删除记忆)[，,:：\s]*(.+)$/s.exec(text)
  if(!m||/[?？]$/.test(text))return
  const verb=m[1],body=m[2].trim()
  let scope='auto'
  if(/项目/.test(verb)||/^(?:这个项目|当前项目|本项目|此项目)/.test(body))scope='project'
  else if(/全局/.test(verb)||/^(?:所有项目|全局|跨项目|以后所有项目)/.test(body))scope='global'
  else if(/^(?:仅限本次|仅本次|这次|本次|这轮|这一次|暂时)/.test(body))scope='turn'
  return {op:verb.startsWith('记')?'add':'remove',text:body,scope}
}
