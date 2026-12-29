// Capabilities of Fugue's structured transports, not the underlying model.
// Model metadata can narrow these defaults. MCP means Fugue's own bridge.
export const levels={
  codex:['none','minimal','low','medium','high','xhigh','max','ultra','persistent'],
  claude:['low','medium','high','xhigh','max'],
  pi:['none','minimal','low','medium','high','xhigh','max'],
  opencode:['none','minimal','low','medium','high','xhigh','max','ultra'],
  cursoragent:['none','minimal','low','medium','high','xhigh','max','ultra'],
  acp:['none','minimal','low','medium','high','xhigh','max','ultra'],
  antigravity:['none','low','medium','high','xhigh','max'],
}
const base={steer:false,readProtection:'none',transport:'text',approval:false,activity:false,readonly:false,vision:false,effort:false,resumable:false,mcp:false,quotaProbe:false,models:false,defaults:[]}
const selectable={modelEffort:true,quotaProbe:false}
const primary={readProtection:'tools',activity:true,readonly:true,vision:true,effort:true,resumable:true,quotaProbe:true,models:true,defaults:['low','medium','high']}
const capabilities={
  acp:{...selectable,readProtection:'approval',transport:'acp',approval:true,activity:true,vision:true,resumable:true,models:true,effort:true,mcp:true},
  codex:{...primary,steer:true,readProtection:'sandbox',transport:'app-server',approval:true,mcp:true},
  claude:{...primary,transport:'stream-json',approval:true,mcp:true},
  antigravity:{...primary,transport:'acp',approval:true,mcp:true,defaults:['low','medium','high','xhigh']},
  pi:{...primary,steer:true,...selectable,transport:'rpc',approval:true,mcp:true,defaults:levels.pi},
  opencode:{...primary,...selectable,transport:'acp',approval:true,mcp:true,defaults:levels.opencode},
  grok:{...selectable,effort:true,transport:'acp',activity:true,approval:true,mcp:true,vision:true,models:true,resumable:true,readProtection:'approval'},
  'cursor-sdk':{transport:'cursor-sdk',activity:true,approval:true,mcp:true,vision:true,models:true,resumable:true,steer:true,checkpoints:true,readProtection:'approval'},
  'claude-sdk':{...primary,transport:'claude-sdk',approval:true,mcp:true},
  'opencode-server':{...primary,...selectable,transport:'server',approval:true,mcp:true,defaults:levels.opencode},
  cursoragent:{transport:'json',models:true,resumable:true},
  codebuddy:{transport:'stream-json',activity:true,models:true,resumable:true},
  deepseek:{transport:'json',activity:true,resumable:true},
  print:{models:true},
  zcode:{transport:'stream-json',activity:true,vision:true,resumable:true},
  qoder:{models:true,transport:'stream-json',activity:true,vision:true,resumable:true},
  qodercn:{models:true,transport:'stream-json',activity:true,vision:true,resumable:true},
  trae:{readProtection:'sandbox',models:true,transport:'json',readonly:true,activity:true,vision:true,resumable:true},
}
for(const key of Object.keys(capabilities))capabilities[key]=Object.freeze({...base,...capabilities[key]})
export function provider(value){
  const id=typeof value==='string'?value:value?.adapter||value?.protocol
  return Object.hasOwn(capabilities,id)?capabilities[id]:base
}

// The Antigravity catalog encodes the thinking level in the ID. Its ACP
// transport can instead expose that level as a separate configuration option.
export const modelVariant=(protocol,model)=>protocol==='antigravity'&&model?.match(/^(?<base>.+)-(?<effort>low|medium|high|xhigh|max)$/)?.groups

export const supportsVision=protocol=>provider(protocol).vision
export function imageReason(r,model){
  const id=model||r.defaultModel
  if(!supportsVision(r))return r.protocol+' 当前适配器没有图片传输接口，请更换执行工具。'
  if(id&&(r.textOnly?.includes(id)||r.modelMeta?.some(m=>m.id===id&&m.vision===false)))return id+' 模型不支持图片，请更换模型。'
}
