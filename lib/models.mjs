import {stripVTControlCharacters} from 'node:util'
import {output} from './quotas.mjs'
import { spawnHidden as spawn } from './spawn-hidden.mjs'
import { createInterface } from "node:readline";
import {
  agentConfig,
  checkAgent,
  agentNames,
  modelOptions,
  reportedEfforts,
  profileSecret,profileFingerprint,
} from "./agents.mjs";

import {probeAcp} from './acp.mjs'
import {cursorModels} from './cursor-sdk.mjs'
import {grokModels} from './grok.mjs'
import {levels} from './capabilities.mjs'
import {reportedVision} from './vision.mjs'
function normalize(values) {
  if (!Array.isArray(values)) return [];
  const unique = new Map();
  for (const item of values) {
    const id =
      typeof item === "string"
        ? item
        : item?.model || item?.value || item?.id || item?.slug;
    const label = item?.displayName || item?.display_name || item?.label;
    if (typeof id === "string" && id && !item?.hidden)
      unique.set(id, {
        id,
        ...reportedEfforts(item),
        ...reportedVision(item),
        ...(typeof item?.resumable==='boolean'?{resumable:item.resumable}:{}),
        ...(typeof item?.mcp==='boolean'?{mcp:item.mcp}:{}),
        ...(item?.isDefault===true||item?.is_default===true?{isDefault:true}:{}),
        label: typeof label === "string" && label ? label : id,
      });
  }
  return [...unique.values()];
}

function probe(
  config,
  args,
  onLine,
  initial,
  onEnd = () => [],
  timeout = 20000,
  transform = normalize,
) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.cmd, [...config.prefix, ...args], {
      cwd: config.cwd,
      env: config.env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines = createInterface({ input: child.stdout });
    let settled = false;
    let output = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      output = (output + chunk).slice(-8192);
    });
    const timer = setTimeout(
      () => finish(modelError(output, "timeout")),
      timeout,
    );
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      const done = () => {
        if (error) reject(error);
        else resolve(transform(value));
      };
      if (child.exitCode === null && !child.killed) {
        const guard = setTimeout(done, 300);
        child.once("exit", () => {
          clearTimeout(guard);
          done();
        });
        try {
          child.kill();
        } catch {
          clearTimeout(guard);
          done();
        }
      } else {
        done();
      }
    }
    const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
    child.stdin.on("error", () => {});
    child.on("error", (error) =>
      finish(
        modelError(output, error.code === "ENOENT" ? "not_found" : "launch"),
      ),
    );
    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0) finish(modelError(output, "command_failed"));
      else {
        try {
          finish(null, onEnd());
        } catch (error) {
          finish(error);
        }
      }
    });
    lines.on("line", (line) => {
      try {
        const result = onLine(line, send);
        if (result !== undefined) finish(null, result);
      } catch (error) {
        finish(error);
      }
    });
    if (initial) send(initial);
    else child.stdin.end();
  });
}
function modelError(output, fallback) {
  let reason = fallback;
  if (
    /unauthenticated|not (?:authenticated|logged in|signed in)|authentication required|sign in (?:first|required|to continue)|(?:please|must) (?:log ?in|sign in)|\b401\b/i.test(
      output,
    )
  )
    reason = "sign_in";
  else if (
    /unknown (?:flag|option)|flag provided but not defined|unrecognized (?:argument|option)/i.test(
      output,
    )
  )
    reason = "format";
  else if (
    /(?:connection|network|request|dial|TLS|proxy).*(?:refused|fail|timeout|error)|ENOTFOUND|ECONNRESET|ENETUNREACH/i.test(
      output,
    )
  )
    reason = "network";
  else if (/timed out waiting for available models/i.test(output))
    reason = "timeout";
  return Object.assign(Error("无法读取模型列表。"), { reason });
}
export function readLimits(agent,commands,cwd){
  const config={...agentConfig(agent,commands),cwd,cmd:checkAgent(agent,commands).file}
  if(!config.cmd || config.protocol!=="codex")return null
  let limitsDone=false, accountDone=false
  let limitsVal=null, accountVal=null
  function combined(){
    const q=limitsVal?.rateLimitsByLimitId?.codex ?? limitsVal?.rateLimits
    const acc=accountVal?.account
    const email=typeof acc?.email==='string'&&acc.email.trim()?acc.email.trim():undefined
    const plan=acc?.planType||q?.planType||undefined
    const workspace=typeof acc?.workspaceName==='string'&&acc.workspaceName.trim()?acc.workspaceName.trim():undefined
    if(q)return {...q,accountId:limitsVal?.accountId,...(email?{email}:{}),...(plan?{plan}:{}),...(workspace?{workspaceName:workspace}:{})}
    if(email||plan||limitsVal?.accountId)return {accountId:limitsVal?.accountId,...(email?{email}:{}),...(plan?{plan}:{}),...(workspace?{workspaceName:workspace}:{})}
    return null
  }
  return probe(config,["app-server","--listen","stdio://"],(line,send)=>{
    let data
    try { data=JSON.parse(line) }catch{return}
    if(data.id===1&&data.error)return modelError(data.error.message || '', 'request').reason==='sign_in' ? {login:'signed-out'} : null
    if(data.id===1){
      send({method:"initialized",params:{}})
      send({id:3,method:"account/read",params:{refreshToken:false}})
      send({id:2,method:"account/rateLimits/read",params:{}})
      return
    }
    if(data.id===3){
      accountDone=true
      if(!data.error)accountVal=data.result
      if(data.result?.requiresOpenaiAuth===true && data.result.account===null)return {login:'signed-out'}
      if(limitsDone)return combined()
      return
    }
    if(data.id===2){
      limitsDone=true
      if(data.error)return modelError(data.error.message || '', 'request').reason==='sign_in' ? {login:'signed-out'} : (accountDone ? combined() : undefined)
      limitsVal=data.result
      if(accountDone)return combined()
      return
    }
    if(data.error)return modelError(data.error.message || '', 'request').reason==='sign_in' ? {login:'signed-out'} : null
  },{id:1,method:"initialize",params:{clientInfo:{name:"fugue",title:"Fugue",version:"0.0.3"}}},
  ()=>combined(),10000,value=>value).catch(()=>null)
}
function codex(config) {
  const models = [];
  let authed = false;
  let modelsDone = false;
  return probe(
    config,
    ["app-server", "--listen", "stdio://"],
    (line, send) => {
      let data;
      try {
        data = JSON.parse(line);
      } catch {
        return;
      }
      if (data.id === 3) {
        if(data.result?.requiresOpenaiAuth===true && data.result.account===null) throw modelError('','sign_in')
        authed = true;
        if (modelsDone) return models;
        return;
      }
      if (data.error) throw Error("Codex 未返回模型。");
      if (data.id === 1) {
        send({ method: "initialized", params: {} });
        send({ id: 3, method: "account/read", params: { refreshToken: false } });
        send({ id: 2, method: "model/list", params: { limit: 50 } });
      }
      if (data.id === 2) {
        models.push(...(data.result?.data || []));
        if (data.result?.nextCursor)
          send({
            id: 2,
            method: "model/list",
            params: { limit: 50, cursor: data.result.nextCursor },
          });
        else {
          modelsDone = true;
          if (authed) return models;
        }
      }
    },
    {
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "fugue", title: "Fugue", version: "0.0.3" },
      },
    },
  );
}
function claude(config) {
  return probe(
    config,
    [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--strict-mcp-config",
    ],
    (line) => {
      let data;
      try {
        data = JSON.parse(line);
      } catch {
        return;
      }
      if (
        data.type === "control_response" &&
        data.response?.request_id === "fugue-models"
      )
        return data.response.response?.models || [];
    },
    {
      type: "control_request",
      request_id: "fugue-models",
      request: { subtype: "initialize" },
    },
  );
}
async function antigravity(config) {
  async function list(args) {
    const text = [];
    return probe(
      config,
      args,
      (line) => {
        text.push(line);
      },
      null,
      () => {
        const clean = text
          .map((line) => line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trim())
          .filter(Boolean);
        const structured = (payload) =>
          payload?.command?.data?.models ||
          payload?.result?.models ||
          payload?.data?.models ||
          payload?.models ||
          (typeof payload?.response==='string'&&payload.response.includes('\t')?payload.response.split(/\r?\n/).flatMap(line=>{
            const [id,label]=line.split('\t')
            return label&&/^[\w.-]+$/.test(id)?[{id,label}]:[]
          }):null) ||
          (Array.isArray(payload) ? payload : []);
        try {
          return structured(JSON.parse(clean.join("\n")));
        } catch {
          for (const line of clean) {
            try {
              const models = structured(JSON.parse(line));
              if (models.length) return models;
            } catch {}
          }
          const reported = modelError(clean.join("\n"), "empty");
          if (reported.reason !== "empty") throw reported;
          return clean
            .map((row) => row.trim().split("\t"))
            .filter(
              ([id]) =>
                (/^\S+$/.test(id) && /[-.]/.test(id)) ||
                /^(?:Gemini|Claude|GPT|Orchestrator)\s+[\w .()+-]+$/i.test(id),
            )
            .map(([id, label]) => ({ id, label }));
        }
      },
      25_000,
    );
  }
  let failure;
  for (const args of [
    ["--output-format", "json", "models"],
    ["models", "--output-format", "json"],
    ["models"],
  ]) {
    try {
      const models = await list(args);
      if (models.length) return models;
    } catch (error) {
      if (["not_found", "sign_in", "timeout", "network"].includes(error.reason))
        throw error;
      failure = error;
    }
  }
  throw failure || modelError("", "empty");
}

export function piModels(raw){
  const text=stripVTControlCharacters(raw)
  if (/No models available.*(?:login|log in)/i.test(text)) throw modelError('not logged in','sign_in')
  const columns=text.split(/\r?\n/).find(line=>/^\s*provider\s+model\s/i.test(line))?.trim().toLowerCase().split(/\s+/)||[]
  const imageColumn=columns.indexOf('images'),thinkingColumn=columns.indexOf('thinking')
  return normalize(text.split(/\r?\n/).flatMap(line=>{
    const fields=line.trim().split(/\s+/),[provider,id,context]=fields
    const images=fields[imageColumn]?.toLowerCase(),thinking=fields[thinkingColumn]?.toLowerCase()
    return provider&&id&&/^\d+(?:\.\d+)?[KM]?$/i.test(context)&&provider.toLowerCase()!=='provider'&&/^[\w.-]+$/.test(provider)&&/^[\w./:-]+$/.test(id)?[{
      id:provider+'/'+id,...(['yes','no'].includes(images)?{vision:images==='yes'}:{}),
      ...(['yes','no'].includes(thinking)?{supportedEffortLevels:thinking==='yes'?levels.pi:[]}:{})
    }]:[]
  }))
}
// OpenCode prints a provider/model line followed by optional verbose JSON.
export function openCodeModels(raw){
  const entries=stripVTControlCharacters(raw).split(/^(\w[\w.-]*\/\S+)[ \t]*\r?$/m)
  const models=[]
  for(let i=1;i<entries.length;i+=2){
    let metadata
    try{metadata=JSON.parse(entries[i+1])}catch{}
    const variants=Object.entries(metadata?.variants||{}).filter(([name,v])=>levels.opencode.includes(name)&&!v?.disabled).map(([name])=>name)
    const reasoning=metadata?.capabilities?.reasoning
    const supported=reasoning===false?[]:variants.length?variants:undefined
    models.push({id:entries[i],...reportedVision(metadata),supportedEffortLevels:supported})
  }
  return normalize(models)
}
const readers = { codex, claude, antigravity,
 async acp(c){
   const result=await probeAcp(c,'acp',true)
   if(result.status==='signed-out')throw modelError('', 'sign_in')
   if(result.status!=='ready')throw modelError('', 'command_failed')
   return normalize(result.models)
 },
 async 'cursor-sdk'(c){
   if(!c.apiKey)throw modelError('', 'sign_in')
   try{return normalize(await cursorModels(c.apiKey))}
   catch(e){throw modelError('',e.name==='AuthenticationError'?'sign_in':'command_failed')}
 },
 async grok(c){
   const result=await grokModels(c)
   if(result.status==='signed-out')throw modelError('', 'sign_in')
   return normalize(result.models)
 },
 async pi(c){
   return piModels(await output(c,['--list-models'],15000,true))
 },
 async opencode(c){
   const models=openCodeModels(await output(c,['models','--verbose'],18000).catch(()=>''))
   return models.length?models:openCodeModels(await output(c,['models'],18000))
 }
};
export const discoverable = protocol => Object.hasOwn(readers, protocol)||['opencode-server','claude-sdk'].includes(protocol)
const cache = new Map(),
  inflight = new Map();
export async function discoverModels(agent, commands, cwd, refresh = false, generation = 0) {
  if (!agentNames(commands).includes(agent)) throw Error("未知的 Agent。");
  const config = {
    ...agentConfig(agent, commands),
    cwd,
    cmd: checkAgent(agent, commands, refresh).file,
  };
  const adapter=({'opencode-server':'opencode','claude-sdk':'claude'})[config.adapter]||config.adapter
  if(adapter==='cursor-sdk')config.apiKey=profileSecret(adapter,commands[agent]?.profileDir)
  const key = JSON.stringify([
    agent,
    cwd,
    config.cmd,
    config.prefix,
    config.protocol,config.adapter,
    ...(adapter==='cursor-sdk'?[profileFingerprint(config.apiKey)]:[]),
    commands?.[agent]?.profileDir,
    generation,
  ]);
  if (inflight.has(key)) return inflight.get(key);
  const previous = cache.get(key);
  if (!refresh && previous?.expires > Date.now()) return previous.result;
  const promise = (async () => {
    let models = [];
    let reason = config.cmd ? "empty" : "not_found";
    if ((config.cmd||adapter==='cursor-sdk') && discoverable(adapter)) {
      try {
        if(adapter==='grok'){
          delete config.env.CURSOR_API_KEY
          if(commands?.[agent]?.keyProfile){
            const secret=profileSecret(config.protocol,commands[agent].profileDir,config.cmd)
            if(!secret)throw modelError('', 'sign_in')
            config.env.XAI_API_KEY=secret
          }
        }
        if(config.protocol==='claude'){
          const status=await output(config,['auth','status','--json'],8000,true)
          let account
          try { account=JSON.parse(status) } catch {}
          if(account?.loggedIn===false) throw modelError('', 'sign_in')
        }
        try {
          models = await readers[adapter](config);
          if (!models.length) throw modelError("", "empty");
        } catch (first) {
          // Keep retries inside the shared request, including concurrent pickers.
          if (["grok","acp","cursor-sdk"].includes(adapter) || !["network","command_failed","empty"].includes(first.reason)) throw first;
          await new Promise(resolve=>setTimeout(resolve,700));
          models = await readers[adapter](config);
        }
      } catch (error) {
        reason = error.reason || "command_failed";
      }
    }
    const fallback = () =>
      previous?.result.models.length
        ? previous.result.models
        : modelOptions(commands)[agent].models;
    const result = reason==='sign_in' ? {models:[],source:'unavailable',reason} : models.length
      ? { models, source: "cli" }
      : { models: fallback(), source: "cache", reason };
    if (!result.models.length) result.source = "unavailable";
    cache.set(key, {
      result,
      expires: Date.now() + (models.length ? 30 * 60_000 : 20_000),
    });
    return result;
  })().finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}
