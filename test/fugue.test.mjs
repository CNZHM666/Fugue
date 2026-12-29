import {randomUUID} from 'node:crypto'
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { Engine } from "../lib/engine.mjs";
import { git, changes } from "../lib/git.mjs";
import {
  readPlan,
  savePlan,
  saveDraft,
  parse,
  context,
} from "../lib/outline.mjs";
import {
  parseChat,
  saveChatRecord,
  getChat,
  canResume,
} from "../lib/chats.mjs";
import { discoverModels } from "../lib/models.mjs";

function fixture(t, plan) {
  // Use canonical casing on Windows, matching the isolated worktree guard.
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fugue-check-")));
  t.after(() =>
    fs.promises.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    }),
  );
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "Fugue Test"]);
  git(root, ["config", "user.email", "test@localhost"]);
  git(root, ["config", "core.autocrlf", "false"]);
  fs.writeFileSync(path.join(root, "PLAN.md"), plan);
  fs.writeFileSync(path.join(root, "code.txt"), "base\n");
  fs.writeFileSync(path.join(root, ".gitignore"), ".agent-runs/\n");
  git(root, ["add", "."]);
  git(root, ["commit", "-m", "seed"]);
  const script = path.join(root, ".agent-runs", "fixture.mjs");
  fs.mkdirSync(path.dirname(script));
  fs.writeFileSync(
    script,
    `import fs from 'node:fs'
let prompt=''; process.stdin.setEncoding('utf8'); for await(const c of process.stdin)prompt+=c
console.log(JSON.stringify({type:'thread.started',thread_id:'test-session'}))
const reviewer=process.argv.includes('read-only')
if(!reviewer&&!prompt.includes('为什么这样改')){
 fs.writeFileSync('code.txt',prompt.includes('REJECT')?'revised':'edited')
 fs.writeFileSync('new.txt','new')
}
const result=reviewer?(fs.readFileSync('code.txt','utf8')==='revised'?'VERDICT_JSON {"verdict":"PASS","defects":[]}':'VERDICT_JSON {"verdict":"REWORK","defects":["REJECT code.txt"]}'):'Updated code.'
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:result}}))
`,
  );
  const e = new Engine(root, () => {}, {
    codex: { command: process.execPath, args: [script] },
  });
  function start(line = 0, direct = false) {
    return e.start(line, readPlan(root).revision, { direct });
  }
  return { root, e, start };
}
async function wait(r, expected = "review_ready") {
  for (let i = 0; i < 300 && r.status === "running"; i++) await delay(40);
  assert.equal(r.status, expected, r.error);
}
test("普通任务只有显式清单触发验收，缺文件保留隔离区",async t=>{
  const {root,e}=fixture(t,"# demo\n")
  const dispatch=contract=>e.dispatch({task:"@codex 解释如何生成 report.md",contract,requestId:randomUUID()}).run
  const r=dispatch({files:["report.md"]})
  await wait(r,"blocked")
  assert.match(r.error,/report\.md/)
  assert.equal(fs.readFileSync(path.join(root,"code.txt"),"utf8"),"base\n")
  assert.throws(()=>dispatch({files:["../report.md"]}))
})
test("合并后追问保留验收和大纲状态，重启不重复交付",async t=>{
  const {e,root,start}=fixture(t,"- @codex 修改首页\n")
  const r=start()
  await wait(r)
  e.action(r.id,"merge")
  assert.equal(r.status,"merged")
  const {commit,deliveredAt}=r
  const result=structuredClone(r.deliveryResult)
  const original=r.steps[0].last
  e.action(r.id,"followup","为什么这样改？只解释")
  await wait(r,"merged")
  assert.equal(r.snapshots.at(-1).phase,"discussion")
  assert.equal(r.steps[0].last,original)
  assert.equal(r.commit,commit)
  assert.equal(r.deliveredAt,deliveredAt)
  assert.deepEqual(r.deliveryResult,result)
  assert.equal(r.sessionRecord.deliveries.length,1)
  assert.equal(readPlan(root).nodes[0].meta.status,"merged")
  assert.equal(fs.existsSync(r.cwd),false)
  const restored=new Engine(root,()=>{},e.commands).runs.get(r.id)
  assert.equal(restored.commit,commit)
  assert.equal(restored.snapshots.length,2)
  assert.equal(restored.sessionRecord.deliveries.length,1)
})
test("任务追问沿用原会话，单轮分析不改变后续任务权限", async t=>{
  const {e,start}=fixture(t,"- @codex 修改首页\n")
  const run=start()
  await wait(run)
  e.action(run.id,"followup","为什么这样改？先别动代码")
  await wait(run)
  assert.equal(run.snapshots.at(-1).session,true)
  assert.equal(run.snapshots.at(-1).phase,"discussion")
  assert.equal(run.snapshots.at(-1).reply,'Updated code.')
  e.action(run.id,"followup","帮我修改布局")
  await wait(run)
  assert.ok(run.snapshots.at(-1).prompt.includes('修改布局'))
  assert.equal(run.snapshots.at(-1).reply,"Updated code.")
})
test("输入区决定隔离权限，CLI 先讨论再实施，重启后同一任务继续", async t=>{
  const {e,root}=fixture(t,"- @codex 请只读审查，先别动代码\n")
  e.commands.codex.transport='exec'
  fs.writeFileSync(e.commands.codex.args[0],String.raw`import fs from 'node:fs'
    let body=''; for await(const c of process.stdin)body+=c
    console.log(JSON.stringify({type:'thread.started',thread_id:'native'}))
    if(body.includes('现在授权')&&!process.argv.includes('read-only'))fs.writeFileSync('code.txt','fixed')
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'本轮回复'}}))
  `)
  const run=e.start(0,readPlan(root).revision,{taskPermission:'default'})
  await wait(run,'completed')
  assert.equal(run.readOnlyDirect,undefined)
  assert.equal(run.snapshots[0].phase,'analysis')
  assert.equal(run.verificationState,'unverified')
  assert.match(run.snapshots[0].prompt,/先别动代码/)
  const restarted=new Engine(root,()=>{},e.commands)
  const current=restarted.runs.get(run.id)
  const question='现在授权修复上轮的问题。只能改 code.txt，不改既有测试和其他文件。不能改变传入数组。'
  restarted.action(run.id,'followup',question,current.snapshots.length,undefined,false,undefined,undefined,'default')
  await wait(current)
  assert.equal(current.snapshots.at(-1).user,question)
  assert.equal(current.snapshots.at(-1).session,true)
  assert.notEqual(current.cwd,root)
  assert.equal(fs.readFileSync(path.join(current.cwd,'code.txt'),'utf8'),'fixed')
  assert.equal(fs.readFileSync(path.join(root,'code.txt'),'utf8'),'base\n')
})

test("显式只读运行即使标题包含修改意图也以只读参数启动 CLI", async (t) => {
  const { root, e } = fixture(t, "- @codex 修改配置\n");
  const run = e.start(0, readPlan(root).revision, { readOnly: true });
  await wait(run, "completed");
  assert.equal(run.steps[0].readOnly, true);
  assert.equal(fs.readFileSync(path.join(root, "code.txt"), "utf8"), "base\n");
  assert.equal(fs.existsSync(path.join(root, "new.txt")), false);
});

test("Markdown 写回保留行尾和无关段落，失效版本被拒绝", (t) => {
  const { root } = fixture(
    t,
    "# Doc\r\n\r\n- module\r\n  - @codex task\r\n\r\n正文\r\n",
  );
  const p = readPlan(root);
  assert.equal(p.nodes[1].parent, p.nodes[0].line);
  assert.match(context(p.nodes, p.nodes[1]), /module\n任务/);
  savePlan(root, p.revision, p.text + "外部编辑");
  assert.throws(
    () => savePlan(root, p.revision, "outdated"),
    /已在其他位置更新/,
  );
  assert.equal(parse("```md\n- fake\n```\n- real").length, 1);
});
test("快速派发失败后保留原节点和错误，重发同一请求及重试均不会新增节点", async (t) => {
  const { root, e } = fixture(t, "# 测试\n\n- 收件箱\n");
  const task = {
    task: "@codex 测试派发",
    requestId: "b7e611a3-9d79-41a4-b356-1fdd71e2425c",
    direct: true,
  };
  const code = path.join(root, "code.txt");
  fs.writeFileSync(code, "dirty");
  const failure = e.dispatch(task);
  assert.match(failure.error, /直写模式需要干净的代码工作区/);
  const plan = readPlan(root);
  assert.equal(plan.nodes.filter((n) => n.kind === "task").length, 1);
  assert.deepEqual(e.dispatch(task), {
    line: failure.line,
    revision: failure.revision,
    error: failure.error,
  });
  const restored = new Engine(root, () => {}, e.commands);
  assert.equal(restored.dispatchFailures.get(task.requestId), failure.error);
  fs.writeFileSync(code, "base\n");
  const retry = restored.dispatch({
    line: failure.line,
    revision: plan.revision,
  });
  await wait(retry.run);
  assert.equal(restored.dispatchFailures.size, 0);
  assert.equal(readPlan(root).nodes.filter((n) => n.kind === "task").length, 1);
  assert.equal(restored.dispatch(task).run.id, retry.run.id);
});
test("第二阶段复核实际收到新目标，阻塞回复不能触发下一次复核",async t=>{
  const {e,root}=fixture(t,"- 先做预览 <!-- pipeline:sequential -->\n  - @codex 实现 preview\n  - @codex 本轮不启用 apply <!-- role:review -->\n")
  e.commands.codex.transport='exec'
  fs.writeFileSync(e.commands.codex.args[0],String.raw`import fs from 'node:fs'
    let body='';for await(const c of process.stdin)body+=c
    console.log(JSON.stringify({type:'thread.started',thread_id:'stage'}))
    const review=process.argv.includes('read-only')
    let text='已完成'
    if(review)text='VERDICT_JSON {"verdict":"PASS","defects":[]}'
    else if(body.includes('受阻样本'))text='HANDOFF {"status":"blocked","readyForReview":false,"remaining":["需要授权"]}'
    else {fs.writeFileSync('code.txt',body.includes('授权完成')?'apply':'preview');if(body.includes('授权完成'))text+='\nFUGUE_TURN {"action":"extend"}'}
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
  `)
  const run=e.start(0,readPlan(root).revision,{taskPermission:'default'})
  await wait(run)
  const send=q=>e.action(run.id,'followup',q,run.snapshots.length,undefined,false,undefined,undefined,'default')
  send('授权完成剩余协议。实现 apply、history，不修改协议、样例、依赖和用户库。')
  await wait(run)
  const review=run.snapshots.at(-1)
  assert.equal(review.role,'review')
  assert.equal(review.goalVersion,2)
  assert.match(review.prompt,/当前验收目标 v2/)
  assert.match(review.prompt,/实现 apply、history/)
  assert.equal(review.reviewTree,run.undoTree)
  assert.equal(review.session,false)
  const count=run.snapshots.length
  send('实施受阻样本')
  await wait(run,'blocked')
  assert.equal(run.snapshots.length,count+1)
  assert.equal(run.snapshots.at(-1).outcome,'blocked')
  assert.equal(run.steps.at(-1).last,review.reply)
  assert.equal(fs.readFileSync(path.join(root,'code.txt'),'utf8'),'base\n')
})

test("串行开发、只读审阅、拒绝返工、人工合并与重启恢复", async (t) => {
  const { e, start, root } = fixture(
    t,
    "# Doc\n- Feature <!-- pipeline:sequential max_retries:2 -->\n  - @codex develop\n  - @codex review <!-- role:review -->\n\n保留原文\n",
  );
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(path.join(root, "node_modules", "sentinel"), "shared");
  const r = start(1);
  await wait(r);
  assert.equal(r.retries, 1);
  assert.equal(r.steps[0].session, "test-session");
  assert.equal(fs.readFileSync(path.join(root, "code.txt"), "utf8"), "base\n");
  assert.deepEqual(changes(r).files, ["code.txt", "new.txt"]);
  e.action(r.id, "merge");
  assert.equal(r.status, "merged", r.error);
  assert.equal(fs.readFileSync(path.join(root, "code.txt"), "utf8"), "revised");
  assert.equal(git(root, ["rev-list", "--count", "HEAD"]), "2");
  assert.equal(fs.existsSync(r.cwd), false);
  assert.equal(
    fs.readFileSync(path.join(root, "node_modules", "sentinel"), "utf8"),
    "shared",
  );
  assert.doesNotMatch(readPlan(root).text,/摘要：Updated code/)
  assert.match(Buffer.from(readPlan(root).nodes.find(n=>n.meta.result64).meta.result64,'base64url').toString(),/Updated code.*new.txt/)
  assert.match(readPlan(root).text, /保留原文/);
  assert.equal(new Engine(root, () => {}).runs.get(r.id).commit, r.commit);
});
test("合并冲突保持主工作区干净，Agent 可在隔离区给出方案", async (t) => {
  const { e, start, root } = fixture(t, "- @codex edit\n");
  const r = start();
  await wait(r);
  fs.writeFileSync(path.join(root, "code.txt"), "other");
  git(root, ["add", "code.txt"]);
  git(root, ["commit", "-m", "other change"]);
  e.action(r.id, "merge");
  assert.equal(r.status, "blocked");
  assert.equal(fs.readFileSync(path.join(root, "code.txt"), "utf8"), "other");
  assert.equal(git(root, ["ls-files", "-u"]), "");
  e.action(r.id, "resolve");
  await wait(r);
  e.action(r.id, "merge");
  assert.equal(r.status, "merged", r.error);
});
test("重跑读取当前大纲，在原工作区开启新会话并保留各轮差异", async (t) => {
  const { e, start, root } = fixture(
    t,
    "- 功能\n  - 约束：旧限制\n  - @codex edit\n",
  );
  const r = start(2);
  await wait(r);
  const cwd = r.cwd;
  const original = readPlan(root);
  const originalSession = r.steps[0].session;
  e.action(r.id, "followup", "小改间距");
  await wait(r);
  assert.equal(r.steps[0].session, originalSession);
  assert.equal(r.snapshots.at(-1).user, '小改间距')
  const scratch = path.join(cwd, "stale.txt");
  fs.writeFileSync(scratch, "上一轮");
  const latest = readPlan(root);
  savePlan(
    root,
    latest.revision,
    latest.text.replace("旧限制", "新限制").replace("edit", "重跑后的任务"),
  );
  assert.throws(
    () => e.action(r.id, "rerun", "", original.revision),
    /大纲已更新/,
  );
  assert.equal(r.status, "review_ready");
  assert(fs.existsSync(scratch));
  r.pauseAfter=true;
  r.checkpoint={index:0,cause:"step"};
  r.verificationIssue="stale";
  e.action(r.id, "rerun", "", readPlan(root).revision);
  assert(!r.pauseAfter && !r.checkpoint && !r.verificationIssue);
  assert.equal(r.snapshots.at(-1).resumedFrom,undefined);
  assert.equal(r.steps[0].session, undefined);
  await wait(r);
  assert.match(r.steps[0].lastPrompt, /新限制/);
  assert.match(r.steps[0].lastPrompt, /重跑后的任务/);
  assert(!fs.existsSync(scratch));
  assert.equal(r.cwd, cwd);
  assert.equal(e.runs.size, 1);
  assert.equal(readPlan(root).nodes.length, 3);
  assert.deepEqual(
    r.history.map((entry) => entry.kind),
    ["initial", "followup", "rerun"],
  );
  assert.deepEqual(r.history[1].files, []);
  assert.match(
    fs.readFileSync(
      path.join(path.dirname(r.record), "change-" + r.history[0].id + ".diff"),
      "utf8",
    ),
    /\+edited/,
  );
  assert.equal(new Engine(root, () => {}).runs.get(r.id).history.length, 3);
});
test("审阅后工作区变化时拒绝合并，确认完成不产生空提交并保留上下文", async (t) => {
  const { root, e, start } = fixture(t, "- @codex 检查\n- @codex 后续\n");
  const before = git(root, ["rev-parse", "HEAD"]);
  const r = start();
  await wait(r);
  const reviewed = changes(r, true);
  assert.throws(
    () => e.action(r.id, "complete", "", reviewed.reviewTree),
    /存在代码改动/,
  );
  fs.writeFileSync(path.join(r.cwd, "code.txt"), "base\n");
  fs.unlinkSync(path.join(r.cwd, "new.txt"));
  assert.throws(
    () => e.action(r.id, "merge", "", reviewed.reviewTree),
    /重新审阅/,
  );
  const empty = changes(r, true);
  assert.throws(
    () => e.action(r.id, "merge", "", empty.reviewTree),
    /没有代码改动/,
  );
  e.action(r.id, "complete", "", empty.reviewTree);
  assert.equal(git(root, ["rev-parse", "HEAD"]), before);
  assert.equal(r.status, "completed");
  assert(!fs.existsSync(r.cwd));
  const plan = readPlan(root);
  assert.match(plan.text, /status:completed/);
  assert.doesNotMatch(plan.text, /commit:/);
  assert.doesNotMatch(context(plan.nodes, plan.nodes.at(-1)), /Updated code/);
  assert.match(Buffer.from(plan.nodes[0].meta.result64,"base64url").toString(), /Updated code/);
  assert.doesNotMatch(plan.text, /摘要：Updated code/);
  assert.throws(() => e.action(r.id, "terminal"), /已归档/);
  assert.equal(new Engine(root, () => {}).runs.get(r.id).status, "completed");
});
test("直写任务需要干净起点并保留 PLAN 编辑", async (t) => {
  const { e, start, root } = fixture(t, "- @codex edit\n");
  fs.writeFileSync(path.join(root, "scratch"), "user");
  assert.throws(() => start(0, true), /干净/);
  fs.unlinkSync(path.join(root, "scratch"));
  const r = start(0, true);
  await wait(r);
  assert.throws(() => e.action(r.id, "reset"), /隔离工作区/);
  assert.throws(
    () => e.action(r.id, "rerun", "", readPlan(root).revision),
    /隔离工作区/,
  );
  e.action(r.id, "merge");
  assert.equal(r.status, "merged");
  assert.equal(git(root, ["diff", "--cached", "--name-only"]), "");
  assert.match(readPlan(root).text, /status:merged/);
});

test("外部修改与独立输入自动合并，同一行冲突保留磁盘内容", (t) => {
  const original = "- 第一项\n- 第二项\n- 第三项\n- 第四项\n";
  const { root } = fixture(t, original);
  const disk = original.replace("第四项", "外部修改");
  savePlan(root, readPlan(root).revision, disk);
  const merged = saveDraft(
    root,
    original,
    original.replace("第一项", "新输入"),
  );
  assert.match(merged.text, /新输入/);
  assert.match(merged.text, /外部修改/);
  assert.throws(
    () => saveDraft(root, original, original.replace("第四项", "其他输入")),
    /草稿已保留/,
  );
  assert.equal(readPlan(root).text, merged.text);
});

test("本机会话保留角色、去重保存，文件导入无法冒用原生会话", (t) => {
  const { root } = fixture(t, "- A\n"),
    id = "01234567-abcd-1234-abcd-123456789012";
  const log = [
    { type: "session_meta", payload: { id, cwd: root } },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "first" }],
      },
    },
    { type: "event_msg", payload: { type: "user_message", message: "first" } },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "done" }],
      },
    },
  ];
  const chat = parseChat(log.map((j) => JSON.stringify(j)).join("\n"));
  assert.deepEqual(
    chat.messages.map((m) => m.text),
    ["first", "done"],
  );
  const key = saveChatRecord(root, chat, false);
  assert.equal(canResume(root, getChat(root, key)), false);
  const localKey = saveChatRecord(root, chat, true);
  assert.equal(canResume(root, getChat(root, localKey)), true);
  const claude = parseChat(
    JSON.stringify({
      sessionId: id,
      cwd: root,
      type: "user",
      message: { role: "user", content: "你好" },
    }),
  );
  assert.equal(claude.provider, "claude");
  assert.equal(claude.session, id);
  assert.equal(parseChat("用户：问题\n助手：回答").messages.length, 2);
});
test("流水线尊重 after，循环依赖在创建工作区前拒绝", async (t) => {
  const { root, start } = fixture(
    t,
    "- P <!-- pipeline:sequential -->\n  - @codex review <!-- run:r after:d role:review -->\n  - @codex develop <!-- run:d -->\n",
  );
  const r = start(0);
  await wait(r);
  assert.equal(r.steps[0].node.meta.run, "d");
  const plan = readPlan(root);
  savePlan(root, plan.revision, plan.text.replace("run:d ", "run:d after:r "));
  assert.throws(() => start(0), /循环依赖/);
});

test("Antigravity 识别结构化目录、旧版文本和未登录原因", async (t) => {
  const { root } = fixture(t, "- A\n");
  const script = path.join(root, ".agent-runs", "agy-models.cjs");
  fs.writeFileSync(
    script,
    `
const [mode,...args]=process.argv.slice(2)
if(mode==='auth'||mode==='timeout'){
  console.error(mode==='auth'
    ? 'Please sign in to view available models. Launch the CLI without arguments to sign in.'
    : 'Error: timed out waiting for available models')
  process.exitCode=2
}else if(mode==='legacy'){
  if(args.includes('--output-format')){
    console.error('unknown flag: --output-format')
    process.exitCode=1
  }else console.log('gemini-fixture\\tGemini Test')
}else{
  const expected=mode==='trailing'?'models --output-format json':'--output-format json models'
  if(args.join(' ')!==expected) process.exitCode=1
  else console.log(JSON.stringify({command:{data:{models:[{id:'gemini-fixture',label:'Gemini Test'}]}}}))
}
`,
  );
  const load = (mode) =>
    discoverModels(
      "antigravity",
      { antigravity: { command: process.execPath, args: [script, mode] } },
      root,
      true,
    );
  const models = [{ id: "gemini-fixture", label: "Gemini Test" }];
  assert.deepEqual((await load("modern")).models, models);
  assert.deepEqual((await load("trailing")).models, models);
  assert.deepEqual((await load("legacy")).models, models);
  assert.equal((await load("auth")).reason, "sign_in");
  assert.equal((await load("timeout")).reason, "timeout");
  const missing = await discoverModels(
    "antigravity",
    { antigravity: path.join(root, "missing-agy.exe") },
    root,
    true,
  );
  assert.equal(missing.reason, "not_found");
});

import {
  effortArgs,
  effortOf,
  modelOf,
  reportedEfforts,
} from "../lib/agents.mjs";
test("思考强度独立于模型，默认不覆盖 CLI，拒绝未知档位和不支持的协议", () => {
  assert.equal(modelOf("@codex:demo%3Av2~high 任务"), "demo:v2");
  assert.equal(effortOf("@codex:demo%3Av2~high 任务"), "high");
  assert.equal(modelOf("@codex:~medium 任务"), undefined);
  assert.equal(effortOf("@codex:~medium 任务"), "medium");
  assert.equal(effortOf("@codex:demo 描述~high"), undefined);
  assert.deepEqual(effortArgs("codex", undefined), []);
  assert.deepEqual(effortArgs("codex", "xhigh"), [
    "-c",
    'model_reasoning_effort="xhigh"',
  ]);
  assert.deepEqual(effortArgs("claude", "high"), ["--effort", "high"]);
  assert.throws(() => effortOf("@codex:x~bogus 任务"), /思考强度/);
  assert.throws(() => effortArgs("text", "low"), /思考强度/);
  assert.deepEqual(
    reportedEfforts({
      supportedReasoningEfforts: [
        { reasoningEffort: "high" },
        { reasoningEffort: "high" },
        { reasoningEffort: "other" },
      ],
    }),
    { efforts: ["high"] },
  );
  assert.deepEqual(reportedEfforts({ supportsEffort: false }), { efforts: [] });
});

import {
  workflow,
  schedule,
  advance,
  stale,
  batchStatus,
} from "../lib/workflow.mjs";
import { library, sources } from "../lib/knowledge.mjs";
function toolsFor(root, e) {
  return (op, line, data = {}) =>
    workflow(e, { op, line, revision: readPlan(root).revision, ...data });
}
test("指定输入跟随改名，产物更新触发复核，确认后清除标记", async (t) => {
  const { root, e, start } = fixture(
    t,
    "- A\n  - @codex 原名\n  - @codex 后续\n- B\n  - @codex 原名\n",
  );
  const call = toolsFor(root, e);
  const record = {
    name: "接口",
    body: "v1 routes",
    type: "产物",
    global: true,
  };
  await call("record", 1, record);
  const id = library(root).items[0].id;
  await call("inputs", 2, { refs: [1], needs: [], inputs: [id], skip: [] });
  const p = readPlan(root);
  savePlan(root, p.revision, p.text.replace("原名", "新名"));
  const preview = (await call("inspect", 2)).context;
  assert.match(preview.prompt, /新名/);
  assert.doesNotMatch(preview.prompt, /原名/);
  const r = start(2);
  await wait(r);
  assert.equal(r.snapshots[0].prompt, preview.prompt);
  e.action(r.id, "merge", "", changes(r, true).reviewTree);
  await call("record", 1, {
    ...record,
    replace: id,
    version: 1,
    body: "new routes",
  });
  const review = stale(e, readPlan(root))[r.steps[0].node.meta.run];
  assert.match(review.diff[0].old, /v1 routes/);
  await call("ack", 2, { stamp: review.stamp });
  assert.deepEqual(stale(e, readPlan(root)), {});
  assert.equal(library(root).items[0].past.length, 1);
});
test("模板隔离引用，拆解可编辑，缺失依赖和循环不会派发", async (t) => {
  const { root, e } = fixture(
    t,
    "- 组\n  - @codex A\n  - @codex B\n- 收件箱\n",
  );
  const call = toolsFor(root, e);
  await call("inputs", 2, { refs: [], needs: [1], inputs: [], skip: [] });
  await call("template", 0, { name: "开发" });
  await call("reuse", 3, { template: library(root).templates[0].id });
  const p = readPlan(root);
  assert.equal(p.nodes[6].meta.needs, p.nodes[5].meta.uid);
  assert.notEqual(p.nodes[5].meta.uid, p.nodes[1].meta.uid);
  await call("inputs", 1, { refs: [], needs: [2], inputs: [], skip: [] });
  assert.throws(
    () => schedule(e, { revision: readPlan(root).revision, line: 0 }),
    /循环/,
  );
  assert.throws(
    () =>
      schedule(e, { revision: readPlan(root).revision, line: 0, lines: [2] }),
    /缺少/,
  );
  assert.equal(e.runs.size, 0);
  await call("append", 3, { text: "分析\n开发|1", agent: "codex" });
  assert.equal(
    readPlan(root).nodes.at(-1).meta.needs,
    readPlan(root).nodes.at(-2).meta.uid,
  );
});
test("不同范围同时派发，下游等到上游交付再启动", async (t) => {
  const { root, e } = fixture(
    t,
    "- 组\n  - @codex A <!-- area:web uid:a -->\n  - @codex B <!-- area:lib uid:b -->\n  - @codex C <!-- needs:a area:web -->\n",
  );
  schedule(e, { revision: readPlan(root).revision, line: 0 });
  assert.equal(e.runs.size, 2);
  const [a, b] = e.runs.values();
  await Promise.all([wait(a), wait(b)]);
  assert.equal(batchStatus(e).pending, 1);
  e.action(a.id, "merge", "", changes(a, true).reviewTree);
  advance(e);
  assert.equal(e.runs.size, 3);
  const c = [...e.runs.values()].at(-1);
  await wait(c, "completed");
  assert.deepEqual(c.files, []);
  assert.match(c.steps[0].prompt, /Updated code/);
  assert.equal(c.base, a.commit);
});
test("预算优先保留必要输入，决策可排除，整理保留身份", async (t) => {
  const { root, e } = fixture(
    t,
    "- 收件箱\n  - @codex A <!-- uid:a -->\n  - @codex B <!-- uid:b -->\n",
  );
  const call = toolsFor(root, e);
  await call("record", 0, {
    name: "方案",
    type: "决策",
    body: "abc".repeat(3000),
    global: true,
  });
  const plan = readPlan(root),
    db = library(root);
  const info = sources(plan.nodes, plan.nodes[1], db, 300);
  assert(info.prompt.length < 350);
  assert.match(info.prompt, /任务：@codex A/);
  await call("inputs", 1, {
    needs: [],
    refs: [],
    inputs: [],
    skip: [db.items[0].id],
  });
  assert.doesNotMatch((await call("inspect", 1)).context.prompt, /abc/);
  await call("sort", 0, { text: "1|页面\n2|服务" });
  assert.equal(readPlan(root).nodes[2].meta.uid, "a");
});

test("队列停在重启检查点，确认后仅派发未完成步骤", async (t) => {
  const { root, e } = fixture(
    t,
    "- 计划\n  - @codex 处理 src/a.js\n  - @codex 验证 src/a.js\n",
  );
  const call = toolsFor(root, e);
  assert.equal(
    (await call("inspect", 0, { scheduling: true })).advice.length,
    1,
  );
  schedule(e, {
    revision: readPlan(root).revision,
    line: 0,
    acceptAdvice: true,
  });
  const [first] = e.runs.values();
  await wait(first);
  assert.equal(
    readPlan(root).nodes[2].meta.needs,
    readPlan(root).nodes[1].meta.uid,
  );
  const restarted = new Engine(root, () => {}, e.commands);
  assert.equal(batchStatus(restarted).paused, true);
  restarted.action(first.id, "merge", "", changes(first, true).reviewTree);
  advance(restarted);
  assert.equal(restarted.runs.size, 1);
  schedule(restarted, { resume: true });
  assert.equal(restarted.runs.size, 2);
  await wait([...restarted.runs.values()].at(-1), "completed");
  assert.equal(batchStatus(restarted), undefined);
  assert.equal(batchStatus(new Engine(root, () => {}, e.commands)), undefined);
});
test("排队期间变更任务时拒绝恢复，停止排队保留执行记录", async (t) => {
  const { root, e } = fixture(t, "- 计划\n  - @codex A\n  - @codex B\n");
  schedule(e, { revision: readPlan(root).revision, line: 0 });
  await wait([...e.runs.values()][0]);
  const p = readPlan(root);
  savePlan(root, p.revision, p.text.replace("@codex B", "@codex C"));
  const restored = new Engine(root, () => {}, e.commands);
  assert.match(schedule(restored, { resume: true }).error, /变化/);
  schedule(restored, { stop: true });
  assert.equal(restored.runs.size, 1);
  assert.equal(batchStatus(new Engine(root, () => {}, e.commands)), undefined);
});
test("逐项依赖继承模型强度，冲突与旧决策只作提醒", async (t) => {
  const { root, e } = fixture(t, "- 目标\n  - @codex:demo~high 设计\n");
  const call = toolsFor(root, e);
  await call("append", 1, {
    agent: "codex",
    chain: true,
    text: "准备\n实现\n验证",
  });
  const nodes = readPlan(root).nodes;
  assert.equal(nodes[4].meta.needs, nodes[3].meta.uid);
  assert.equal(nodes[3].meta.needs, nodes[2].meta.uid);
  assert.equal(nodes[2].title, "@codex:demo~high 准备");
  const db = {
    items: [
      {
        type: "决策",
        id: "a",
        name: "数据库",
        body: "采用 SQLite",
        version: 1,
        time: 0,
      },
      {
        type: "约束",
        id: "b",
        name: "持久化",
        body: "禁止使用 SQLite",
        version: 1,
        time: 0,
      },
    ],
  };
  const ctx = sources(nodes, nodes[2], db);
  assert.equal(ctx.alerts.length, 2);
  assert.deepEqual(ctx.missing, []);
  assert.match(ctx.prompt, /采用 SQLite/);
});
test("仅从已交付结果提取候选决策与产物，不自动写入", async (t) => {
  const { root, e, start } = fixture(t, "- @codex 设计\n");
  const call = toolsFor(root, e);
  const run = start();
  await wait(run);
  run.steps[0].last = "决定使用 SQLite。";
  assert.deepEqual((await call("inspect", 0)).candidates, []);
  e.action(run.id, "merge", "", changes(run, true).reviewTree);
  assert.deepEqual((await call("inspect",0)).candidates.map(x=>x.type),["产物"])
  run.snapshots.at(-1).handoff.decisions=["使用 SQLite"]
  const { candidates } = await call("inspect", 0);
  assert.deepEqual(
    candidates.map((x) => x.type),
    ["决策", "产物"],
  );
  assert.match(candidates[1].body, /code.txt/);
  assert.deepEqual(library(root).items, []);
});

test("重启后保留追问检查点，继续执行时恢复原追问", async (t) => {
  const { root, e, start } = fixture(t, "- @codex 实现\n");
  const r = start();
  await wait(r);
  const prompt = "只修复布局";
  r.snapshots.push({ ...r.snapshots.at(-1), kind: "followup", user:prompt, prompt:prompt+"\n旧诊断或说明" });
  r.status = "running";
  e.persist(r);
  const restarted = new Engine(root, () => {}, e.commands);
  const recovered = restarted.runs.get(r.id);
  assert.equal(recovered.status, "interrupted");
  restarted.action(r.id, "resume");
  await wait(recovered);
  assert.equal(recovered.snapshots.at(-1).user,prompt);
  assert.ok(recovered.snapshots.at(-1).prompt.startsWith(prompt+"\n"));
  assert.equal(recovered.snapshots.at(-1).prompt.split("如本轮增补或替换目标").length,2);
  assert.doesNotMatch(recovered.snapshots.at(-1).prompt,/旧诊断或说明/);
  assert.equal(recovered.snapshots.at(-1).kind, "followup");
});
test("启动中断时恢复节点锚点，等待用户确认再继续", async (t) => {
  const { root, e, start } = fixture(t, "- @codex 实现\n");
  const r = start();
  await wait(r);
  const p = readPlan(root);
  savePlan(
    root,
    p.revision,
    p.text.replace(/ run:[^ ]+/, "").replace(/ status:[^ ]+/, ""),
  );
  r.status = "starting";
  delete r.steps[0].node.meta.run;
  e.persist(r);
  const restarted = new Engine(root, () => {}, e.commands);
  const recovered = restarted.runs.get(r.id);
  assert.equal(recovered.status, "interrupted");
  assert.equal(readPlan(root).nodes[0].meta.run, r.id + "-0");
  assert.equal(restarted.live.size, 0);
});

import { checkAgent } from "../lib/agents.mjs";
test("Agent 命令缺失时不创建运行记录和隔离区", (t) => {
  const { e, root, start } = fixture(t, "- @codex 测试\n");
  e.commands.codex.command = path.join(root, "missing-cli.exe");
  assert.equal(checkAgent("codex", e.commands).available, false);
  assert.throws(() => start(), /未找到 codex CLI/);
  assert.equal(e.runs.size, 0);
  assert.equal(fs.existsSync(path.join(root, ".agent-runs/worktrees")), false);
});

test("大纲批次继承、排除父任务、保持会话与集中交付", async (t) => {
  const { root, e } = fixture(
    t,
    "- 目标 <!-- kind:task agent:@codex:secondary~low -->\n  - 子一 <!-- kind:task uid:one -->\n  - 子二 <!-- kind:task uid:two needs:one -->\n- @codex 复核 <!-- role:review -->\n- 空 <!-- kind:group -->\n",
  );
  e.projectToken = () => "@codex:primary~high";
  const r = e.start(null, readPlan(root).revision, { auto: true });
  assert.equal(r.steps.length, 3);
  assert.equal(r.steps[0].model, "secondary");
  assert.equal(r.steps[1].effort, "low");
  assert.throws(() => e.start(null, readPlan(root).revision, { auto: true }));
  e.action(r.id, "pauseAfter");
  for (let i = 0; i < 300 && r.status === "running"; i++) await delay(40);
  assert.equal(r.status, "interrupted");
  assert.equal(r.index, 1);
  e.action(r.id, "resume");
  await wait(r);
  assert(r.snapshots[1].session);
  assert(!r.snapshots[2].session);
  assert.match(r.steps[1].prompt, /子一/);
  assert.equal(fs.readFileSync(path.join(root, "code.txt"), "utf8"), "base\n");
  e.action(r.id, "merge");
  assert.equal(
    readPlan(root).nodes.filter((x) => x.meta.status === "merged").length,
    3,
  );
  assert.throws(
    () => e.start(null, readPlan(root).revision, { auto: true }),
    /没有待运行/,
  );
});
test("独立目录并行执行，失败只重试该步骤，合并前保留所有成功结果", async (t) => {
  const { root, e } = fixture(
    t,
    "- 准备\n  - 写前端 <!-- kind:task area:web%2F -->\n  - 写服务 <!-- kind:task area:api%2F -->\n",
  );
  const script = e.commands.codex.args[0];
  fs.writeFileSync(
    script,
    "import fs from 'node:fs';let p='';for await(const c of process.stdin)p+=c; if(p.includes('写前端'))process.exit(7);fs.mkdirSync('api');fs.writeFileSync('api/test','ready  \\n');console.log(JSON.stringify({type:'turn.completed'}))",
  );
  const r = e.start(null, readPlan(root).revision, { auto: true });
  assert(r.parallel);
  for (let i = 0; i < 500 && r.status === "running"; i++) await delay(40);
  assert.equal(r.status, "failed");
  assert.equal(r.index, 0);
  assert.equal(
    fs.readFileSync(path.join(r.cwd, "api/test"), "utf8"),
    "ready  \n",
  );
  fs.writeFileSync(
    script,
    "import fs from 'node:fs';fs.mkdirSync('web');fs.writeFileSync('web/test','fixed');console.log(JSON.stringify({type:'turn.completed'}))",
  );
  e.action(r.id, "retry");
  await wait(r);
  assert.deepEqual(r.files.sort(), ["api/test", "web/test"]);
  assert(!fs.existsSync(path.join(root, "api/test")));
  e.action(r.id, "merge");
  assert.equal(fs.readFileSync(path.join(root, "web/test"), "utf8"), "fixed");
});

test("配置随上级变化，单独覆盖思考强度，指定任务按选择范围执行", async (t) => {
  const { assignments, pendingLeaves, parse } =
    await import("../lib/parse.mjs");
  const source =
    "- 分组 <!-- agent:@codex:branch~high -->\n  - 目标 <!-- kind:task -->\n    - 实现 <!-- kind:task effort:low -->\n    - @codex:other 实验\n- 另一组\n  - 补充 <!-- kind:task -->\n  - 已完成 <!-- kind:task status:completed -->\n  - 约束：保留\n";
  const nodes = parse(source);
  assert.equal(assignments(nodes, "@claude").get(2).token, "@codex:branch~low");
  assert.equal(assignments(nodes, "@claude").get(5).token, "@claude");
  assert.equal(
    assignments(parse(source.replace("branch", "updated"))).get(2).token,
    "@codex:updated~low",
  );
  assert.deepEqual(
    pendingLeaves(nodes, [1, 2]).map((x) => x.line),
    [2, 3],
  );
  assert.deepEqual(
    pendingLeaves(nodes).map((x) => x.line),
    [2, 3, 5],
  );
  const { root, e } = fixture(t, source);
  assert.throws(() => e.start(null, "stale", { auto: true }), /更新/);
  const r = e.start(null, readPlan(root).revision, {
    auto: true,
    selection: [2, 5],
  });
  await wait(r);
  assert.equal(r.steps.length, 2);
  assert.equal(r.steps[0].effort, "low");
  assert.match(r.steps[1].lastPrompt, /上一阶段交付/);
  assert.equal(
    readPlan(root).nodes.find((n) => n.line === 3).meta.status,
    undefined,
  );
  e.action(r.id, "discard");
});
test("批次启动前阻止循环依赖、原会话和未满足的前置条件", (t) => {
  const { root, e } = fixture(
    t,
    "- A <!-- kind:task uid:a needs:b -->\n- B <!-- kind:task uid:b needs:a -->\n- @codex C <!-- resume:native -->\n",
  );
  const start = (selection) =>
    e.start(null, readPlan(root).revision, { auto: true, selection });
  assert.throws(() => start([0]), /前置/);
  assert.throws(() => start([0, 1]), /循环/);
  assert.throws(() => start([2]), /原会话/);
  assert.equal(e.runs.size, 0);
});

test("运行中补充按当前轮次排队，合并发送并保留每轮结果", async (t) => {
  const { e, start } = fixture(t, "- @codex 任务\n");
  const r = start();
  assert.throws(() => e.action(r.id, "queue", "过期", 0), /变化/);
  e.action(r.id, "queue", "取消", 1);
  e.action(r.id, "unqueue", "", 1);
  e.action(r.id, "queue", "先检查", 1);
  e.action(r.id, "queue", "再调整", 1);
  await wait(r);
  assert.equal(r.snapshots.length, 2);
  assert.equal(r.snapshots[1].user, "先检查\n\n再调整");
  assert.equal(r.snapshots[0].reply, "Updated code.");
  assert.equal(r.snapshots[0].queue, undefined);
  e.action(r.id, "followup", "更新模型", null, "@codex:new~high");
  await wait(r);
  assert.equal(r.snapshots[2].model, "new");
  assert.equal(r.snapshots[2].modelSwitch.to.model,"new")
  assert.equal(r.snapshots[2].modelSwitch.automatic,false)
  assert.equal(r.snapshots[1].modelSwitch,undefined)
  assert.equal(r.snapshots[2].effort, "high");
  assert.equal(r.snapshots[2].session, false);
  assert.equal(r.steps[0].sessionsByModel[0].id, "test-session");
  assert.match(r.snapshots[2].prompt, /再调整/);
  e.commands.secondary = {...e.commands.codex, protocol: "codex"};
  e.action(r.id, "followup", "保留导航", null, "@secondary:other");
  await wait(r);
  assert.equal(r.snapshots.at(-1).session, false);
  assert.match(r.snapshots.at(-1).prompt, /更新模型/);
  assert.equal(r.snapshots.at(-1).user,"保留导航");
  e.action(r.id, "followup", "继续调整", null, "@codex:new");
  await wait(r);
  assert.equal(r.snapshots.at(-1).session, true);
  assert.match(r.snapshots.at(-1).prompt, /保留导航/);
  assert.equal(r.snapshots.at(-1).modelSwitch.restored,true)
  e.action(r.id,'followup','保持同一模型',null,'@codex:new~low')
  await wait(r)
  assert.equal(r.snapshots.at(-1).modelSwitch,undefined)
});
test("工具活动合并开始与结束事件，忽略未知日志", async () => {
  const { activities, recordEvent } = await import("../lib/activity.mjs");
  const turn = {};
  for (const event of [
    {
      type: "item.started",
      item: { id: "x", type: "command_execution", command: "npm test" },
    },
    {
      type: "item.completed",
      item: {
        id: "x",
        type: "command_execution",
        command: "npm test",
        exit_code: 1,
      },
    },
    {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            name: "Read",
            id: "a",
            input: { file_path: "README.md" },
          },
        ],
      },
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "a" }] },
    },
  ])
    for (const value of activities(event)) recordEvent(turn, "activity", value);
  assert.deepEqual(
    turn.activities.map((x) => x.status),
    ["failed", "done"],
  );
  assert.deepEqual(activities({ type: "other", text: "success" }), []);
});

test("无变更自动完成，重启后追问可产生需人工审阅的差异", async (t) => {
  const { root, e, start } = fixture(t, "- @codex 分析\n");
  const script = path.join(root, ".agent-runs", "fixture.mjs");
  fs.writeFileSync(
    script,
    fs
      .readFileSync(script, "utf8")
      .replace("if(!reviewer&&!prompt.includes('为什么这样改')){", "if(!reviewer&&prompt.includes('动手')){"),
  );
  const r = start();
  for (let i = 0; i < 150 && r.status === "running"; i++) await delay(40);
  assert.equal(r.status, "completed");
  assert(!fs.existsSync(r.cwd));
  const restarted = new Engine(root, () => {}, e.commands);
  restarted.action(r.id, "followup", "动手");
  const continued = restarted.runs.get(r.id);
  await wait(continued);
  assert.equal(continued.snapshots.length, 2);
  assert.equal(fs.readFileSync(path.join(root, "code.txt"), "utf8"), "base\n");
  assert(continued.files.includes("code.txt"));
});
test("显式人工验收仍保留无变更确认", async (t) => {
  const { root, start } = fixture(t, "- @codex 分析 <!-- accept:manual -->\n");
  const script = path.join(root, ".agent-runs", "fixture.mjs");
  fs.writeFileSync(
    script,
    fs.readFileSync(script, "utf8").replace("if(!reviewer&&!prompt.includes('为什么这样改')){", "if(false){"),
  );
  const r = start();
  await wait(r);
  assert.deepEqual(r.files, []);
});

test("添加到大纲继承模型，引用保留完整原文，输入显示预算", async (t) => {
  const { root, e, start } = fixture(
    t,
    "- 工作\n  - @codex:test-model~high 分析\n  - @codex 参考任务\n",
  );
  const r = start(1);
  await wait(r);
  const call = toolsFor(root, e),
    body = "完整分析报告" + "数".repeat(8000) + "最后一段";
  const payload = {
    target: 1,
    body,
    id: r.id,
    titles: ["P1 · 整理目录", "统一公式"],
  };
  await call("capture", 1, payload);
  const plan = readPlan(root),
    child = plan.nodes.find((n) => n.title.includes("整理目录"));
  assert.equal(child.parent, 1);
  const { assignments } = await import("../lib/parse.mjs");
  assert.equal(
    assignments(plan.nodes).get(child.line).token,
    "@codex:test-model~high",
  );
  assert.equal(
    library(root).items.find((x) => x.id === child.meta.inputs).body,
    body,
  );
  assert(!plan.text.includes("最后一段"));
  const { context } = await call("inspect", child.line);
  assert.match(context.prompt, /完整分析报告/);
  assert(context.rows.some((x) => x.reason?.includes("节选")));
  await call("capture", 1, {
    ...payload,
    target: 4,
    quote: true,
    body: "选中原文",
  });
  assert.match((await call("inspect", 4)).context.prompt, /选中原文/);
  await assert.rejects(
    call("capture", 1, { ...payload, titles: ["标题\n- 插入"] }),
  );
});
test("Codex 流协议逐段输出、会话续接、只读边界和完成去重", async () => {
  const { codexStream } = await import("../lib/codex-stream.mjs");
  const calls = [],
    events = [];
  let closed = 0;
  const rpc = codexStream({
    send: (x) => calls.push(x),
    event: (...x) => events.push(x),
    close: () => closed++,
    session: "a",
    review: true,
    prompt: "分析",
    effort: "high",
  });
  rpc.receive({ id: 1, result: {} });
  assert.equal(calls.at(-1).method, "thread/resume");
  assert.equal(calls.at(-1).params.sandbox, "read-only");
  rpc.receive({ id: 2, result: { thread: { id: "a" } } });
  assert.equal(calls.at(-1).params.effort, "high");
  rpc.receive({ id: 3, result: { turn: { id: "b" } } });
  const emit = (method, p) =>
    rpc.receive({ method, params: { threadId: "a", turnId: "b", ...p } });
  for (const delta of ["结", "果"])
    emit("item/agentMessage/delta", { itemId: "m", delta });
  emit("item/completed", {
    item: { id: "m", type: "agentMessage", text: "结果" },
  });
  emit("turn/completed", { turn: { id: "b", status: "completed" } });
  rpc.ended();
  assert.equal(closed, 1);
  assert.deepEqual(events, [
    ["session", "a"],
    ["partial", "结"],
    ["partial", "结果"],
    ["message", "结果"],
  ]);
});

test("local snapshot preserves the user's index and reviews only agent edits", async t => {
  const { setup, merge, localFiles } = await import("../lib/git.mjs");
  const { root } = fixture(t, "- @codex review");
  const file = path.join(root, "新 文件.js");
  fs.writeFileSync(file, "local");
  fs.writeFileSync(path.join(root, ".env.local"), "private");
  fs.writeFileSync(path.join(root, "code.txt"), "staged");
  git(root, ["add", "code.txt"]);
  fs.writeFileSync(path.join(root, "code.txt"), "working");
  const index = git(root, ["write-tree"]);
  const head = git(root, ["rev-parse", "HEAD"]);
  assert.deepEqual(localFiles(root).sort(), ["code.txt", "新 文件.js"]);
  const r = { id: "snapshot", title: "demo", record: path.join(root, ".agent-runs", "run.json") };
  setup(root, r, undefined, true);
  assert.equal(git(root, ["write-tree"]), index);
  assert.equal(git(root, ["rev-parse", "HEAD"]), head);
  assert.equal(fs.readFileSync(path.join(r.cwd, "code.txt"), "utf8"), "working");
  assert.equal(fs.existsSync(path.join(r.cwd, ".env.local")), false);
  assert.equal(fs.readFileSync(path.join(r.cwd, "新 文件.js"), "utf8"), "local");
  assert.deepEqual(changes(r).files, []);
  fs.writeFileSync(path.join(r.cwd, "新 文件.js"), "agent");
  assert.deepEqual(changes(r).files, ["新 文件.js"]);
  git(root, ["add", "code.txt"]);
  git(root, ["commit", "-m", "local changes"]);
  assert.throws(() => merge(root, r), /本地快照/);
  git(root, ["add", "新 文件.js"]);
  git(root, ["commit", "-m", "source"]);
  merge(root, r);
  assert.equal(fs.readFileSync(file, "utf8"), "agent");
});

test("CLI profiles isolate configuration and cached models", async t => {
  const { agentConfig, modelOptions } = await import("../lib/agents.mjs");
  const { root } = fixture(t, "- task");
  const commands = {};
  for (const id of ["work", "home"]) {
    const profileDir = path.join(root, id);
    fs.mkdirSync(profileDir);
    commands[id] = { protocol: "codex", command: "codex", profileDir };
    fs.writeFileSync(path.join(profileDir, "models_cache.json"),
      JSON.stringify({ models: [{ visibility: "list", slug: id }] }));
    assert.equal(agentConfig(id, commands).env.CODEX_HOME, profileDir);
  }
  const options = modelOptions(commands);
  assert.equal(options.work.models[0].id, "work");
  assert.equal(options.home.models[0].id, "home");
  commands.other = { protocol: "claude", command: "claude", profileDir: root };
  assert.equal(agentConfig("other", commands).env.CLAUDE_CONFIG_DIR, root);
});

test("目标预览不写盘，实施与验收按依赖交接，拒绝一次后完成", async t => {
  const { workflow } = await import("../lib/workflow.mjs");
  const { goal, verification } = await import("../lib/goals.mjs");
  const { root, e } = fixture(t, "# demo\n- 收件箱\n  - 暂不执行 <!-- kind:task -->\n");
  e.commands.checker = { ...e.commands.codex, protocol: "codex" };
  const plan = readPlan(root);
  const spec = { op: "outline-goal", title: "首页优化", assignment: "@codex", revision: plan.revision };
  const draft = await goal(e, plan, {items:[]}, spec, async (_, prompt) => {
    assert.match(prompt, /首页优化/);
    return JSON.stringify({steps:["统一首页样式", "核对布局"], acceptance:"390px 下无溢出"});
  });
  assert.equal(readPlan(root).revision, plan.revision);
  const input = { ...spec, op: "goal", reviewer: "@checker", acceptance: draft.acceptance,
    steps: draft.steps.map(title => ({title})) };
  await assert.rejects(workflow(e, {...input, steps:[{title:"被篡改 <!-- kind:group -->"}]}), /单行/);
  await assert.rejects(workflow(e, {...input, reviewer:"@codebuddy"}), /只读/);
  const saved = await workflow(e, input);
  await assert.rejects(workflow(e, input), /大纲已更新/);
  const r = e.start(null, saved.revision, {auto:true, selection:[saved.line]});
  await wait(r);
  assert.equal(r.steps.length,3);
  assert.equal(r.steps[2].agent,"checker");
  assert.match(r.snapshots[0].prompt, /390px 下无溢出/);
  assert.match(r.steps[2].lastPrompt, /前置交付 · 统一首页样式/);
  assert.equal(r.retries,1);
  assert.equal(verification(r).review, "模型复核通过");
  assert.equal(fs.readFileSync(path.join(root,"code.txt"),"utf8"),"base\n");
  e.action(r.id, "merge");
  assert.equal(readPlan(root).nodes.find(n=>n.title==="暂不执行").meta.run, undefined);
  const {stale} = await import("../lib/workflow.mjs");
  assert.deepEqual(stale(e, readPlan(root)), {});
  const origin = {id:r.id,index:1,stamp:"stale"};
  const follow = {...input, origin, revision:readPlan(root).revision};
  await assert.rejects(workflow(e, follow), /来源已变化/);
  const {hash,library,sources} = await import("../lib/knowledge.mjs");
  origin.stamp=hash(r.steps[1].last);
  const next=await workflow(e,follow);
  const {nodes}=readPlan(root);
  const first=nodes.find(n=>n.parent===next.line && n.kind==="task");
  assert.match(sources(nodes,first,library(root)).prompt,/Updated code/);
});

test("验收证据保留失败记录，不将未知命令计为通过", async () => {
  const {verification}=await import("../lib/goals.mjs");
  const run = {steps:[{goal:"a"}],snapshots:[{activities:[
    {kind:"命令",label:"npm test",status:"failed"},
    {kind:"命令",label:"node --test",status:"unknown"},
    {kind:"命令",label:"git status",status:"done"},
  ]}]};
  assert.deepEqual(verification(run).checks.map(c=>c.status),["failed","unknown"]);
  assert.equal(verification(run).review,"待人工核对");
});

test("清单保留分组、依赖与多条验收条件，拒绝不合法的层级", async t => {
  const { workflow } = await import("../lib/workflow.mjs");
  const { root, e } = fixture(t, "# demo\n- 收件箱\n");
  const spec = {op:"goal", title:"优化工作区", assignment:"@codex", acceptance:["无溢出","文字可读"],
    revision:readPlan(root).revision};
  await assert.rejects(workflow(e, {...spec, steps:[{title:"跳级",depth:2}]}), /缩进/);
  await workflow(e, {...spec, steps:[
    {title:"界面"}, {title:"排版",depth:1}, {title:"图标",depth:1}, {title:"回归测试"}
  ]});
  const nodes = readPlan(root).nodes;
  const find = title => nodes.find(n=>n.title===title);
  assert.equal(find("界面").kind,"group");
  assert.equal(find("图标").parent,find("界面").line);
  assert.equal(find("图标").meta.needs,find("排版").meta.uid);
  assert.equal(find("回归测试").meta.needs,find("图标").meta.uid);
  assert.equal(JSON.parse(decodeURIComponent(nodes.find(n=>n.meta.goal).meta.criteria)).length,2)
});

test("额度与预留限制可用范围，明确指定优先，风险和历史不改写选择", async () => {
 const {choose, allowance, quotaOf, statsFor,parallelAreas}=await import('../lib/routing.mjs')
 const now=1000000
 const q=allowance({primary:{usedPercent:25,resetsAt:1200},secondary:{usedPercent:100,resetsAt:1300}},now)
 assert.equal(q.remaining,0)
 assert.equal(quotaOf({quota:q},now).blocked,true)
 assert.deepEqual(quotaOf({quota:q},1400000),{})
 assert.equal(allowance({primary:{usedPercent:-1}},now),null)
 assert.equal(choose({title:'常规'},[{agent:'a',available:true,reserve:10}]),undefined)
 assert.equal(choose({title:'常规'},[{agent:'a',available:true,reserve:10,quota:{remaining:9,at:now}}],now),undefined)
 const pool=[{agent:'work',available:true,models:['mini','reasoning-pro']},{agent:'other',available:true,models:['large'],quota:q}]
 assert.equal(choose({title:'权限迁移',level:'high'},pool,now).token,'@work:mini')
 assert.equal(choose({title:'样式',suggested:'@work:reasoning-pro'},pool,now).token,'@work:reasoning-pro')
 const stats=statsFor([{created:now,snapshots:Array.from({length:10},()=>({domain:'ui',agent:'work',model:'a',outcome:'failed',elapsed:10000}))}])
 const candidates=[{agent:'work',available:true,models:['a','b'],stats}]
 assert.equal(choose({title:'页面布局',domain:'ui'},candidates).model,'a')
 assert.equal(choose({title:'接口'},candidates).model,'a')
 const step=area=>({depth:0,title:area,hint:{title:area,independent:true,area}})
 assert.equal(parallelAreas([step('web'),step('web/src')],0),false)
 assert.equal(parallelAreas([step('web'),step('../lib')],0),false)
 assert.equal(parallelAreas([step('web'),step('lib')],0),true)
})
for(const mode of ['auto','pause'])test('额度不足且已有改动时：'+(mode==='auto'?'默认携带现场自动接力完成':'暂停开关保留现场等待确认'),async t=>{
 const {Scheduler}=await import('../lib/scheduler.mjs')
 const {workflow}=await import('../lib/workflow.mjs')
 const {root,e}=fixture(t,'# demo\n- 收件箱\n')
 const file=path.join(root,'.agent-runs','limit.cjs')
 fs.writeFileSync(file,"require('fs').writeFileSync('code.txt','partial');process.stdin.resume();process.stdin.on('end',()=>{console.error('usage limit reached');process.exitCode=1})")
 e.commands.backup={...e.commands.codex,protocol:'codex',models:[]}
 e.commands.codex={command:process.execPath,args:[file],models:[]}
 const settings={pool:[],relay:{backup:true},failover:mode,relayScope:'provider'}
 e.scheduler=new Scheduler(e,()=>settings,()=>{},()=>({}))
 e.scheduler.refresh=async()=>{}
 e.scheduler.observe('backup',{windows:[{window:'5h',remaining:65,at:Date.now()}]})
 const saved=await workflow(e,{op:'goal',revision:readPlan(root).revision,title:'改进首页',assignment:'@codex',
 mode:'balanced',pool:['codex','backup'],acceptance:'检查文件',steps:[
  {title:'样式',dynamic:true,assignment:'@codex'},{title:'复查',assignment:'@backup'}]})
 const r=e.start(null,saved.revision,{auto:true,selection:[saved.line]})
 await wait(r,mode==='pause'?'blocked':'review_ready')
 assert.equal(r.steps[1].routing,undefined)
 if(mode==='pause'){
   assert.equal(r.snapshots.length,1)
   assert.equal(r.steps[0].agent,'codex')
   assert.equal(fs.readFileSync(path.join(r.cwd,'code.txt'),'utf8'),'partial')
 }else{
   assert.equal(r.snapshots.length,3)
   assert.equal(r.steps[0].agent,'backup')
   assert.equal(r.snapshots[1].kind,'failover')
   assert.equal(r.snapshots[1].session,false)
   assert.deepEqual(r.snapshots[1].failover.files,['code.txt'])
   assert.match(r.steps[0].lastPrompt,/code\.txt/)
   assert.match(r.steps[0].lastPrompt,/partial/)
   if(r.snapshots[2].session)assert.equal(r.steps[1].session,r.steps[0].session)
   else assert.match(r.steps[1].lastPrompt,/Updated code/)
 }
})

test("计划中独立范围双路执行，汇合步骤保留两份产出",async t=>{
 const {Scheduler}=await import('../lib/scheduler.mjs')
 const {workflow}=await import('../lib/workflow.mjs')
 const {root,e}=fixture(t,'# demo\n- 收件箱\n')
 e.commands.codex.models=[]
 fs.writeFileSync(e.commands.codex.args[0],[
 "import fs from 'node:fs'",
 "let text='';for await(const c of process.stdin)text+=c",
 "const area=/只修改此范围内的文件：([ab])/.exec(text)?.[1]",
 "if(area)fs.writeFileSync(area,'test')",
 "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'交付'+area}}))"
 ].join('\n'))
 e.scheduler=new Scheduler(e,()=>({}),()=>{},()=>({}))
 const steps=['a','b','检查'].map(title=>({title,depth:0,assignment:'@codex',dynamic:true,hint:{title,independent:title!=='检查',area:title}}))
 const goal=await workflow(e,{op:'goal',revision:readPlan(root).revision,title:'优化',mode:'balanced',parallel:true,assignment:'@codex',acceptance:'检查结果',steps})
 const r=e.start(null,goal.revision,{auto:true,selection:[goal.line]})
 assert.equal(r.parallel,true)
 await wait(r)
 assert.match(r.steps[2].lastPrompt,/交付a/)
 assert.match(r.steps[2].lastPrompt,/交付b/)
 assert.deepEqual(r.files.sort(),['a','b'])
})

test("授权可撤回，新账号不会自动加入已确认的计划，失败命令不改变模型",async t=>{
 const {Scheduler}=await import('../lib/scheduler.mjs')
 const {e}=fixture(t,'# demo\n- 收件箱\n')
 const settings={pool:['backup','later']}
 for(const id of ['codex','backup','later']){
   e.commands[id]={...e.commands.codex,protocol:'codex',models:['fast-mini','reasoning-pro']}
 }
 const scheduler=new Scheduler(e,()=>settings,next=>Object.assign(settings,next),()=>({}))
 const step={agent:'codex',node:{title:'编写组件'},routing:{mode:'speed',level:'medium',domain:'ui',owner:'codex',pool:['codex','backup']}}
 scheduler.observe('codex',{primary:{usedPercent:100,resetsAt:Math.floor(Date.now()/1000)+60}})
 assert.equal(scheduler.select(step),'@backup:fast-mini')
 assert.equal(scheduler.select(step),'@backup:fast-mini')
 scheduler.configure('codex',['later'])
 assert.throws(()=>scheduler.select(step),/不可用/)
 assert.throws(()=>scheduler.configure('codex',['unregistered']),/账号/)
})

import {handoff,pending,manageGoals} from '../lib/task-actions.mjs'
test('交接继承未合入快照，独立运行且不修改来源或主目录',async t=>{
 const {root,e}=fixture(t,'')
 const original=await workflow(e,{op:'goal',title:'调整标题',assignment:'@codex',steps:[{title:'调整标题',assignment:'@codex'}],acceptance:['检查标题'],revision:readPlan(root).revision})
 const src=e.start(null,original.revision,{auto:true,selection:[original.line]})
 await wait(src)
 fs.writeFileSync(path.join(src.cwd,'marker.txt'),'original')
 const req={id:src.id,turnCount:src.snapshots.length,requestId:'request-1',title:'整理布局',steps:[{title:'整理布局',assignment:'@codex'}]}
 const next=await handoff(e,req,workflow)
 await wait(next)
 assert.equal(next.handoffFrom,src.id)
 assert.notEqual(next.cwd,src.cwd)
 assert.equal(fs.readFileSync(path.join(next.cwd,'marker.txt'),'utf8'),'original')
 assert.equal(fs.existsSync(path.join(root,'marker.txt')),false)
 assert.equal((await handoff(e,req,workflow)).id,next.id)
 assert.equal(src.status,'review_ready')
 assert.equal(next.fullAccess,undefined)
 assert.match(next.steps[0].prompt,/Updated code/)
})
test('待办可编辑和原位执行，保留分工、引用和原任务 ID',async t=>{
 const {root,e}=fixture(t,'')
 const payload={op:'goal',title:'优化页面',smart:false,assignment:'@codex',steps:[{title:'修改标题',assignment:'@codex',hint:{items:['调整字体']}},{title:'检查页面',assignment:'@codex',hint:{dependsOn:[0]}}],reference:{titles:['报告'],body:'检查内容'},acceptance:['通过验证']}
 const created=await workflow(e,{...payload,revision:readPlan(root).revision})
 const {draft}=pending(root,created.uid)
 assert.equal(draft.reference.body,'检查内容')
 assert.equal(draft.steps[1].hint.needs[0],draft.steps[0].hint.taskId)
 draft.title='优化首页'
 pending(root,created.uid,draft)
 assert.equal(pending(root,created.uid).draft.title,draft.title)
 const edit=await workflow(e,{...payload,...draft,revision:created.revision})
 assert.equal(created.uid,edit.uid)
 assert.equal(library(root).items.filter(it=>it.attachment&&it.scope===created.uid).length,1)
 assert.equal(readPlan(root).nodes.filter(n=>n.meta.goal).length,1)
 assert.throws(()=>pending(root,created.uid,draft),/变化/)
 const next=e.start(null,edit.revision,{auto:true,selection:[edit.line]})
 await wait(next)
 assert.equal(next.goalTitle,draft.title)
})

test('归档批量恢复、删除按 ID 操作，拒绝过期版本',async t=>{
 const {root,e}=fixture(t,'')
 const create=title=>workflow(e,{op:'goal',title,assignment:'@codex',steps:[{title,assignment:'@codex'}],acceptance:['通过'],revision:readPlan(root).revision})
 const a=await create('甲'),b=await create('乙')
 const {patchLine}=await import('../lib/knowledge.mjs')
 const archive=()=>{
   const p=readPlan(root),lines=p.text.split(/\r?\n/)
   for(const n of p.nodes.filter(n=>n.meta.goal))lines[n.line]=patchLine(lines[n.line],{archived:'1'})
   savePlan(root,p.revision,lines.join('\n'))
 }
 archive()
 const ids=[a.uid,b.uid]
 assert.throws(()=>manageGoals(root,{ids,revision:a.revision,action:'drop'}))
 manageGoals(root,{ids,revision:readPlan(root).revision,action:'restore'})
 assert.equal(readPlan(root).nodes.filter(n=>n.meta.archived).length,0)
 archive()
 manageGoals(root,{ids,revision:readPlan(root).revision,action:'drop'})
 assert.equal(readPlan(root).nodes.length,0)
})

test('普通文件夹交接复制未交付内容并保留原始基线',async t=>{
 const {setupFolder,folderChanges}=await import('../lib/folder.mjs')
 const {root}=fixture(t,'')
 const make=id=>({id,record:path.join(root,'.agent-runs',id,'run.json')})
 const a=make('a'),b=make('b')
 setupFolder(root,a)
 fs.writeFileSync(path.join(a.cwd,'code.txt'),'result')
 setupFolder(root,b,a)
 assert.equal(fs.readFileSync(path.join(b.cwd,'code.txt'),'utf8'),'result')
 assert.equal(b.base,a.base)
 assert.deepEqual(folderChanges(b).files,['code.txt'])
 fs.writeFileSync(path.join(b.cwd,'code.txt'),'child')
 assert.equal(fs.readFileSync(path.join(a.cwd,'code.txt'),'utf8'),'result')
})

test('跨账号能找回早期约束、历史方案和检查记录，返回原会话只补增量',async()=>{
  const {switchContext}=await import('../lib/handoff.mjs')
  const {estimate}=await import('../lib/context-budget.mjs')
  const run={goalTitle:'改造项目',readOnlyRun:true,snapshots:[
    {user:'不要修改数据库。保留登录逻辑',reply:'第二个方案是分层渲染',handoff:{checks:[['npm test','failed']]}},
    ...Array.from({length:40},(_,i)=>({user:'进度'+i,reply:'长消息'.repeat(800)})),
    {user:'调整间距',reply:'已经完成',files:['web/ui.css']}
  ]}
  const step={node:{title:'调整界面'}}
  const text=switchContext(run,step,0,{query:'继续第二个方案',window:32000})
  for(const value of ['不要修改数据库','第二个方案是分层渲染','只读','调整间距','web/ui.css','failed npm test'])assert.ok(text.includes(value),value)
  assert.ok(estimate(text)<=2400)
  const delta=switchContext(run,step,41,{query:'继续'})
  assert.ok(!delta.includes('第二个方案'))
  assert.match(delta,/已经完成/)
})
test('原生会话失效且无工具操作时仅重新连接一次',async t=>{
  const {e,start}=fixture(t,'- @codex 保持接口兼容\n')
  const run=start()
  await wait(run)
  e.action(run.id,'followup','检查接口参数',null,'@codex:next')
  await wait(run)
  const script=e.commands.codex.args[0]
  fs.writeFileSync(script,"if(process.argv.includes('resume')){ console.error('session not found'); process.exit(1) }\n"+fs.readFileSync(script,'utf8'))
  e.action(run.id,'followup','继续检查布局',null,'@codex')
  await wait(run)
  assert.equal(run.snapshots.length,4)
  assert.equal(run.snapshots[2].modelSwitch.restored,true)
  assert.equal(run.snapshots[2].sessionExpired,true)
  assert.equal(run.snapshots[3].session,false)
  assert.match(run.snapshots[3].prompt,/保持接口兼容/)
  assert.match(run.snapshots[3].prompt,/检查接口参数/)
  assert.match(run.snapshots[3].prompt,/继续检查布局/)
})

test("终端启动失败时即使目录内容恢复也不可伪造交付", async (t) => {
  const { root, e, start } = fixture(t, "- @codex 编辑\n");
  const r = start();
  await wait(r);
  assert.throws(() => e.action(r.id, "terminal"), /已移除/);
  assert.equal(r.status, "review_ready");
  const good = r.snapshots.at(-1);
  r.interactive = true;
  r.steps[0].last = "";
  for (let i = 0; i < 2; i++)
    r.snapshots.push({kind:"执行",index:0,tree:good.tree,files:[],outcome:"failed"});
  e.status(r, "failed", "CLI 退出码 1");
  const file = path.join(r.cwd, "code.txt");
  fs.writeFileSync(file, "changed");
  assert.equal(new Engine(root, () => {}, e.commands).runs.get(r.id).status, "failed");
  fs.writeFileSync(file, "edited");
  const next = new Engine(root, () => {}, e.commands);
  const restored = next.runs.get(r.id);
  assert.equal(restored.status, "failed");
  assert.throws(()=>next.action(r.id, "merge"));
  assert.equal(fs.readFileSync(path.join(root,"code.txt"),"utf8"), "base\n");



});

test("内部交接协议不进入可见回答，保留普通文本和代码示例", async () => {
  const {visibleReply,structuredReply}=await import('../lib/context-budget.mjs')
  const body='完成\n\nHANDOFF {"completed":["W1"],"remaining":[]}'
  assert.equal(visibleReply(body),'完成')
  assert.equal(visibleReply(body.slice(0,-5),true),'完成')
  assert.deepEqual(structuredReply(body).completed,['W1'])
  for(const text of ['HANDOFF 说明','HANDOFF {"other":1}','~~~\n'+body+'\n~~~'])assert.equal(visibleReply(text),text)
})

test("打包缺少产物时保留现场，续接生成的文件与代码分开交付", async t=>{
  const {e,start,root}=fixture(t,"- @codex 生成 exe 安装包 <!-- contract:%7B%22delivery%22%3A%22exe%22%7D -->\n")
  const run=start()
  await wait(run,"blocked")
  assert.match(run.error,/EXE/)
  assert.ok(fs.existsSync(run.cwd))
  const fixtureFile=path.join(root,'.agent-runs','fixture.mjs')
  fs.appendFileSync(fixtureFile,`
const pe=Buffer.alloc(256);pe.write("MZ");pe.writeUInt32LE(80,60);pe.write("PE",80)
fs.writeFileSync(process.env.FUGUE_OUTPUT_DIR+"/app.exe",pe)
`)
  e.action(run.id,'followup','继续打包')
  await wait(run)
  assert.equal(run.artifacts[0].name,'app.exe')
  assert.equal(fs.statSync(path.join(root,'out','app.exe')).size,256)
  assert.deepEqual(changes(run).files,['code.txt','new.txt'])
})

test('普通隔离任务接力保留追问、现场和原生会话，切回只补充后续进展',async t=>{
  const { Scheduler }=await import('../lib/scheduler.mjs')
  const {e,root,start}=fixture(t,'- @codex 修改布局\n')
  const target=path.join(root,'.agent-runs','switch.cjs')
  fs.writeFileSync(target,`const fs=require('fs')
    let text=''
    process.stdin.on('data',c=>text+=c)
    process.stdin.on('end',()=>{
      console.log(JSON.stringify({type:'thread.started',thread_id:'original-thread'}))
      if(text.startsWith('保留旧导航，增加快捷入口')){
        fs.writeFileSync('layout.txt','partial')
        console.error('quota exceeded')
        process.exitCode=1
      }else{
        fs.writeFileSync('first.txt','ok')
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'决策：保留原路由'}}))
      }
    })`)
  e.commands.backup={...e.commands.codex,protocol:'codex',models:['mini']}
  e.commands.codex={command:process.execPath,args:[target],transport:'exec',models:['mini']}
  e.scheduler=new Scheduler(e,()=>({pool:['backup'],relayScope:'provider'}),()=>{},()=>({}))
  e.scheduler.refresh=async()=>{}
  e.scheduler.observe('backup',{windows:[{window:'5h',remaining:65,at:Date.now()}]})
  const r=start()
  await wait(r)
  e.action(r.id,'followup','保留旧导航，增加快捷入口')
  await wait(r)
  const relay=r.snapshots.at(-1)
  assert.equal(relay.agent,'backup')
  assert.equal(relay.modelSwitch.automatic,true)
  assert.equal(relay.session,false)
  assert.match(relay.prompt,/保留原路由/)
  assert.match(relay.prompt,/保留旧导航，增加快捷入口/)
  assert.deepEqual(relay.failover.progress.requests,['保留旧导航，增加快捷入口'])
  assert(relay.failover.progress.files.includes('layout.txt'))
  assert.equal(fs.readFileSync(path.join(r.cwd,'layout.txt'),'utf8'),'partial')
  assert.equal(r.steps[0].sessionsByModel[0].id,'original-thread')
  e.action(r.id,'followup','继续核实',null,'@codex')
  await wait(r)
  assert(r.snapshots.at(-1).modelSwitch.restored)
  assert.match(r.snapshots.at(-1).prompt,/Updated code/)
})

test('合并后的追问超时、主动停止与进程重启都保留交付和大纲',async t=>{
  const {e,root,start}=fixture(t,"- @codex 修改首页\n")
  const r=start()
  await wait(r)
  e.action(r.id,'merge')
  const check=run=>{
    assert.equal(run.status,'merged')
    assert.equal(run.commit,commit)
    assert.deepEqual(run.deliveryResult,result)
    assert.deepEqual(run.files,files)
    assert.equal(run.deliveredAt,deliveredAt)
    assert.equal(readPlan(root).text,plan)
    assert.equal(run.sessionRecord.deliveries.length,1)
    assert(!fs.existsSync(run.cwd))
    assert(!run.priorDelivery)
  }
  const {commit,files,deliveredAt}=r,result=structuredClone(r.deliveryResult),plan=readPlan(root).text
  const script=path.join(root,'.agent-runs','fixture.mjs')
  fs.writeFileSync(script,"process.exit(124)")
  e.action(r.id,'followup','请解释')
  await wait(r,'merged')
  check(r)
  fs.writeFileSync(script,"setInterval(()=>{},500)")
  e.action(r.id,'followup','请解释')
  const running=fs.readFileSync(r.record,'utf8')
  assert.equal(JSON.parse(running).priorDelivery.before.commit,commit)
  e.action(r.id,'stop')
  await wait(r,'merged')
  check(r)
  const {setup}=await import('../lib/git.mjs')
  setup(root,JSON.parse(running))
  fs.writeFileSync(r.record,running)
  check(new Engine(root,()=>{},e.commands).runs.get(r.id))
})
test('复核改为建议型不硬阻断交付，测试明确失败时待审阅且支持知情交付',async t=>{
  const {e,root,start}=fixture(t,"- @codex 修改首页\n")
  const {prepareDelivery}=await import('../lib/delivery.mjs')
  const {evaluateVerificationState}=await import('../lib/check-runner.mjs')
  const r=start()
  await wait(r)
  const tree=changes(r,true).reviewTree
  r.steps.push({review:true,node:{meta:{}}})
  assert.equal(prepareDelivery(e,r,tree).reviewTree,tree)
  r.steps.pop()
  r.snapshots[0].activities=[{kind:'命令',label:'npm test',status:'failed',exitCode:1}]
  for(const goal of [undefined,'v1']){
    Object.assign(r.steps[0],{goal,selfCheck:!!goal})
    e.next(r)
    assert.equal(r.status,'review_ready')
    const summary=evaluateVerificationState(r,{currentTree:tree})
    assert.equal(summary.state,'failed')
    assert.match(summary.detail,/npm test/)
    assert.throws(()=>e.action(r.id,'merge','',tree),/未通过/)
  }
  assert.equal(fs.readFileSync(path.join(root,'code.txt'),'utf8'),'base\n')
  e.action(r.id,'merge','',tree,undefined,undefined,undefined,undefined,undefined,true)
  assert.equal(r.deliveryResult.verification,'failed')
  assert.match(r.deliveryResult.acceptedFailure,/npm test/)
})

test('只读分析交接和派生按当前授权在独立工作区启动',async t=>{
  const {root,e}=fixture(t,'# 项目\n')
  const {workflow}=await import('../lib/workflow.mjs')
  const {handoff,forkRun}=await import('../lib/task-actions.mjs')
  const src=e.dispatch({task:'@codex 检查首页',requestId:randomUUID(),readOnly:true}).run
  await wait(src,'completed')
  const assign='@codex'
  const start=(engine,created,b)=>engine.start(null,created.revision,{...b,auto:true,selection:created.selection||[created.line]})
  for(const mode of ['handoff','fork','readonly']){
    const request={id:src.id,turnCount:src.snapshots.length,title:'实施',assignment:assign,
      taskPermission:mode==='readonly'?'readonly':'default',steps:[{assignment:assign,title:'更新首页'}]}
    const r=mode==='handoff'?await handoff(e,request,workflow):await forkRun(e,request,workflow,start)
    await wait(r,mode==='readonly'?'completed':'review_ready')
    if(mode!=='readonly'){
      assert.notEqual(r.cwd,root)
      assert.equal(fs.readFileSync(path.join(r.cwd,'code.txt'),'utf8'),mode==='handoff'?'revised':'edited')
      assert(r.steps[0].criteria?.length>0)
    }
    assert.equal(fs.readFileSync(path.join(root,'code.txt'),'utf8'),'base\n')
  }
})

test('独立任务默认只派发一次原始请求，不启用自主规划和布局门禁',async t=>{
  const {e,root}=fixture(t,'# 测试\n')
  const {submitDraft}=await import('../lib/draft-submit.mjs')
  e.scheduler={settings:()=>({mode:'balanced'}),refresh:()=>assert.fail('普通任务不需要规划刷新')}
  fs.writeFileSync(path.join(root,'.agent-runs','fixture.mjs'),[
    "import fs from 'node:fs'",
    "fs.writeFileSync('app.css','body { margin: 0 }')",
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'修改完成'}}))"
  ].join('\n'))
  e.checkLayoutBeforeReview=()=>assert.fail('未要求布局实测')
  const b={title:'调整页面',usageId:randomUUID(),version:randomUUID(),revision:readPlan(root).revision,
    sourceVersion:'head',mode:'balanced',assignment:'@codex',originalRequest:'修改页面边距为零',steps:[{assignment:'@codex',title:'调整页面'}],
    smart:false,checks:[],taskPermission:'default'}
  const submit=()=>submitDraft(e,b,{checkSource:()=>{},workflow:()=>assert.fail('不应创建自主目标')})
  const {id}=await submit()
  const r=e.runs.get(id)
  await wait(r)
  assert.equal(r.steps[0].goal,undefined)
  assert.equal(r.snapshots[0].prompt.split(b.originalRequest).length,2)
  assert.deepEqual(r.files,['app.css'])
  assert.equal((await submit()).id,id)
  assert.equal(e.runs.size,1)
})

test('本地 /detail 对当前文件版本只给出一个验证结论，展示实际命令与失败用例',async t=>{
  const {execFileSync}=await import('node:child_process')
  const {Scheduler}=await import('../lib/scheduler.mjs')
  const {sessionBinding}=await import('../lib/model-sessions.mjs')
  const {root,e,start}=fixture(t,'- @codex 更新首页\n')
  const r=start()
  await wait(r)
  const action={kind:'命令',label:'npm test',status:'failed',exitCode:1,tap:{failed:['clock'],fail:1}}
  const handoff={checks:[['npm test','failed']],claimedComplete:[]}
  Object.assign(r.snapshots[0],{activities:[action],handoff})
  e.scheduler=new Scheduler(e,()=>({}),()=>{},()=>({}))
  const key=sessionBinding(e,'codex',r,r.steps[0])
  const cached={token:'@codex:gpt-5.4',protocol:'codex',id:'warm',cwd:r.cwd,binding:key,after:1,updatedAt:Date.now()}
  r.steps[0].sessionKey=key
  r.steps[0].sessionsByModel=[cached,{...cached,token:'@codex:wrong-user',binding:'old'},{...cached,token:'@codex:wrong-dir',cwd:root}]
  e.persist(r)
  const home=path.join(root,'.agent-runs','http-fixture')
  fs.mkdirSync(home)
  fs.writeFileSync(path.join(home,'agents.json'),JSON.stringify(e.commands))
  const script=[
    "import {EventEmitter} from 'node:events'",
    "import assert from 'node:assert/strict'",
    "import fs from 'node:fs'",
    "process.argv[2]=process.env.FUGUE_PROJECT",
    "const worker=process.parentPort=new EventEmitter()",
    "worker.postMessage=msg=>{if(msg.type==='ready')setImmediate(()=>check(msg.port).then(()=>process.exit(0),err=>{console.error(err);process.exit(1)}))}",
    "async function check(port){",
    "const origin='http://127.0.0.1:'+port",
    "const html=await (await fetch(origin)).text()",
    "const token=html.match(/name=\"token\" content=\"([^\"]+)\"/)[1]",
    "for(const state of ['failed','unverified']){",
    "const res=await fetch(origin+'/detail',{method:'POST',headers:{'x-fugue-token':token,'Content-Type':'application/json'},body:JSON.stringify({id:process.env.JOB_ID})})",
    "const detail=await res.json()",
    "assert(res.ok,detail.error)",
    "assert.deepEqual(detail.warmModels,['@codex','@codex:gpt-5.4'])",
    "assert.equal(detail.verificationState,state)",
    "assert.equal(detail.verificationSummary.state,state)",
    "assert.equal(detail.ledgerEntry.verificationState,state)",
    "assert.equal(detail.report.verification.state,state)",
    "assert.deepEqual(detail.turns.at(-1).handoff.checks,[['npm test','failed']])",
    "if(state==='failed'){",
    "assert.deepEqual(detail.verificationSummary.failures,[{command:'npm test',exitCode:1,cases:['clock']}])",
    "fs.appendFileSync(process.env.EDIT_FILE,'modified')",
    "}",
    "}",
    "const state=await fetch(origin+'/state',{method:'POST',headers:{'x-fugue-token':token,'Content-Type':'application/json'},body:'{}'})",
    "assert.equal((await state.json()).capabilities.sessionModelSwitch,true)",
    "}",
    "await import('./server.mjs')"
  ].join('\n')
  execFileSync(process.execPath,['--input-type=module','-e',script],{timeout:25000,windowsHide:true,
    cwd:new URL('../',import.meta.url),env:{...process.env,FUGUE_REMOTE:'0',FUGUE_PORT:'0',FUGUE_HOME:home,FUGUE_PROJECT:root,
      JOB_ID:r.id,EDIT_FILE:path.join(r.cwd,'code.txt')}})
})
