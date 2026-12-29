import {planReply,memoryRequest} from '/intent.mjs'
import {appendHistory,chatFeed,installScrollRail,flowView,enableResize,handoffChip} from './flow.js'
import {projectTasks} from './project-tasks.js'
import {projectDiscussion} from './discussion.js'
import {submitOnEnter,historyDialog,taskChannel,inputAction,isLive as taskLive,queueControls,memorySections,memoryDetails} from './conversation.js'
import {translate} from './locale.js'
import {settingsPage} from '/settings.js';
import {parseRoutine as isRoutine,routineView,formatRoutineCycle} from "/routines.js";
import {materials} from "/materials.js";
import {inheritedAgent,modelExcluded,displayCaption,quotaOf} from "/routing.mjs";
import {usageView,taskBreakdown} from "/usage.js";
import { goalPlanner } from "/goals.js";
import {launchMode,explicitPlan} from '/launch.js'
import { createQuotaRing, createSidePreview } from "/workspace-stage.js";
import { createSideGit } from "/side-workbench.js";
import { documents } from "/documents.js";
import { matchesAction, resolveBinding, formatComboLabel } from "/shortcuts.js";
import { stageProgress } from "/run-inspector.js";
import { icon, decorate, copyButton, runAction, renderGreeting, placeComposerMenu, anchorPopover, permissionItem, openPermissions, describeModelSwitch, renderModelSwitchNotice } from "/ui.js";
import { installImageContextMenu } from "/media.js";
import { createQuickSearch } from "/quick-search.js";
import { renderQuestionCard, renderPlanConfirmCard, renderApprovalCard } from "/cards.js";
import { normalizeDraftSteps, buildSubmitSteps, normalizeAcceptance, draftTitle } from "/draft-graph.js";
import { assignments } from "/parse.mjs";
import { runInspector } from "./run-inspect.js";
import { webAddress } from "./workbench-data.js";
import { taskGroup } from "./task-data.js";
import {
  setProfiles,
  agentLabel, accountLabel, brandOf, brandAccounts, accountControl, sameModelProvider, retargetAssignment,
  agentSummary,
  effortLabel,
  formatModelName,
  mark,
  decorateSelect,
  assignmentInfo,
} from "/agents.js";
import { reviewViewer } from "/review.js";
import { fileIcon } from "/file-icons.js";
import { importDialog, conversation } from "/chats.js";
import { Terminal } from "/xterm.mjs";
const css = document.createElement("link");
css.rel = "stylesheet";
css.href = "/xterm.css";
document.head.append(css);
const $ = (s) => document.querySelector(s);
if (window.fugueDesktop?.platform) {
  document.documentElement.dataset.desktop = window.fugueDesktop.platform;
  if (window.fugueDesktop.platform === "win32" && window.fugueDesktop.windowControl && !document.getElementById("winControls")) {
    const bar = document.createElement("div");
    bar.id = "winControls";
    bar.className = "winControls";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "窗口控制");
    const svgNS = "http://www.w3.org/2000/svg";
    const mkSvg = (markup) => {
      const s = document.createElementNS(svgNS, "svg");
      s.setAttribute("viewBox", "0 0 12 12");
      s.setAttribute("width", "12");
      s.setAttribute("height", "12");
      s.setAttribute("fill", "none");
      s.setAttribute("aria-hidden", "true");
      s.innerHTML = markup;
      return s;
    };
    const minSvg = '<path d="M2 6h8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>';
    const maxSvg = '<rect x="2.25" y="2.25" width="7.5" height="7.5" rx="1.2" stroke="currentColor" stroke-width="1.3"/>';
    const restoreSvg = '<rect x="2" y="3.5" width="6.2" height="6.2" rx="1" stroke="currentColor" stroke-width="1.25"/><path d="M4.1 3.5V2.8c0-.55.45-1 1-1h4.1c.55 0 1 .45 1 1v4.1c0 .55-.45 1-1 1h-.95" stroke="currentColor" stroke-width="1.25"/>';
    const closeSvg = '<path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>';
    const mkBtn = (cls, label, markup, action) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "winCtrlBtn " + cls;
      b.title = label;
      b.setAttribute("aria-label", label);
      b.append(mkSvg(markup));
      b.onclick = () => window.fugueDesktop.windowControl(action).then(syncMax).catch(() => {});
      return b;
    };
    const minBtn = mkBtn("min", "最小化", minSvg, "minimize");
    const maxBtn = mkBtn("max", "最大化", maxSvg, "toggle-maximize");
    const closeBtn = mkBtn("close", "关闭", closeSvg, "close");
    const syncMax = (info) => {
      const maxed = !!info?.maximized;
      maxBtn.replaceChildren(mkSvg(maxed ? restoreSvg : maxSvg));
      maxBtn.title = maxed ? "向下还原" : "最大化";
      maxBtn.setAttribute("aria-label", maxBtn.title);
    };
    bar.append(minBtn, maxBtn, closeBtn);
    document.body.append(bar);
    window.fugueDesktop.onWindowState?.(syncMax);
    window.fugueDesktop.windowControl("state").then(syncMax).catch(() => {});
  }
}
installScrollRail($('#conversationSurface'))
installImageContextMenu({ report })
let terminal,
  terminalText = "",
  inputQueue = Promise.resolve();
const labels = {
  starting: "准备中",
  running: "运行中",
  needs_approval: "需审批",
  interrupted: "已暂停",
  blocked: "需处理",
  review_ready: "待合并",
  failed: "失败",
  merged: "已合并",
  completed: "已交付",
  discarded: "已归档",
};
function waitLabel(r){
  const w=r.quotaWait
  return (w.reason||'等待额度恢复')+' · '+accountLabel(r.agent)+' · '+new Date(w.next).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})+' 检测'
}
function runLabel(r) {
  if(r.quotaWait)return '等待额度'
  return r.status === "review_ready" && r.files?.length === 0
    ? "待确认"
    : labels[r.status];
}
const pendingLabel = (list) =>
  list.some((run) => run.status === "review_ready" && !run.files?.length)
    ? "待确认"
    : "待合并";
let state,
  root,
  selected,
  quotaRing,
  sidePreview,
  sideGit,
  activeSideTab = "new",
  activeWorkTab = "console",
  lastTaskTab = null,
  directWriteOnce = null,
  activeReviewStats = { enabled: false, files: 0, added: 0, removed: 0 },
  taskRefs = [],
  selectedSkills = [],
  composerMode = "",
  projectFileCache = { root: null, files: [] },
  skillCache = { root: null, at: 0, items: [] },
  generation = 0,
  detailSeq = 0,
  timer;
let review, drawerRoot, renderFollowup;
enableResize($("aside"));
let selectedChange, pendingLocation;
const drawerDrafts = new Map();
const modelLabelCache = new Map();
const attachMentions = {
  close() {},
  updateModels(id, models) {
    modelLabelCache.set(id, new Map((models || []).map((m) => [m.id, m.label])));
  },
  modelLabel(agent, model) {
    return (
      modelLabelCache.get(agent)?.get(model) ||
      state?.modelOptions?.[agent]?.models?.find((o) => o.id === model)?.label
    );
  },
};
let selectedLines = [], pendingGoals = [],
  startingPlan = false;
import {workbenchData} from './workbench-data.js'
const workspaceData=workbenchData(api,()=>root,report)
const inspector=runInspector({api,modal,el,btn,report})
const taskPane=projectTasks({$,el,btn,icon,readable,label:runLabel,manage:()=>openProjectTaskWorkspace(root).catch(report),
  source:node=>discussion.view(node.meta.discussion,node.meta.uid).catch(report),
  async open(node,run){
    if(innerWidth<980)closeTools()
    if(run)return openRun(run.id)
    if(node?.meta?.goal&&node.meta.uid)return planGoal.pending(node.meta.uid)
    openProjectTaskWorkspace(root).catch(report)
  }
})
const notebook = {
  load(st) {
    if (!st) return
    const runs = st.runs || []
    const entries = runs
      .filter((r) => !r.archived && r.status !== 'discarded')
      .map((run) => ({
        run,
        node: { meta: { uid: run.goalId || run.id } },
        group: taskGroup({
          archived: !!run.archived,
          status: run.status,
          quotaWait: run.quotaWait,
          complete: ['completed', 'merged'].includes(run.status),
        }),
      }))
    taskPane.load(root, entries)
    taskPane.select(selected)
    const count=entries.filter(e=>e.group==='attention'||e.group==='review').length
    $('#attentionTasks').hidden=!count
    $('#attentionTasks').replaceChildren(icon('clock',15),el('span',count+' 项任务待确认'))
  },
  async flush() {},
  busy: () => false,
  snapshot: () => state?.plan?.text || '',
  locate() {},
  locateRoutine() {},
}
window.fuguePrepareUpdate = async () => {
  const unsent = d => d?.text?.trim() || d?.files?.length || d?.refs?.length || d?.taskRefs?.length || d?.selectedSkills?.length
  if (sending || $('#quick').value.trim() || uploads.items.length || uploads.refs.length ||
      [...starterDrafts.values()].some(unsent)||unsent(starter?.base)||
      [...composerDrafts].some(([key,d])=>(key!==root||activeWorkTab!=='console') && unsent(d)) ||
      [...draftTaskTabs.values()].some(d=>!emptyTaskDraft(d)) ||
      [...drawerDrafts.values()].some(unsent)) throw Error('还有未发送的内容，请先保存或清空后再更新')
  await window.fugueFlush()
}
window.fugueFlush = async () => { await notebook.flush(); await planGoal.flush() };
function chatUI() {
  const project = root;
  return {
    api,
    modal,
    el,
    btn,
    report,
    sync,
    openRun,
    clearRun: () => {
      selected = null;
    },
    showStage: () => {
      activeWorkTab = "chat";
      $('#panel').hidden = false
      showSurface('task')
      paintWorkTabs();
    },
    flush: notebook.flush,
    agents: state.agents,
    available:state.availableAgents,
    pickModel: openUnifiedModelPicker,
    closeTools,
    attachChatRef,canNative:!state.folder,
    referenceSlots:()=>6-taskRefs.length,
    currentRoot:()=>root,chooseLocal,
    root,
    locateImport: async (chat, origin) => {
      if (root !== project || !origin.isConnected || !$("dialog").open) return;
      pendingLocation = { project, chat, origin };
      await sync();
    },
  };
}

function el(tag, txt = "", cls = "") {
  const n = document.createElement(tag);
  n.textContent = txt;
  if (cls) n.className = cls;
  return n;
}
function btn(txt, fn, cls, title) {
  const b = el("button", txt, cls);
  if (title) b.title = title;
  b.onclick = (e) => {
    try {
      Promise.resolve(fn(e)).catch(report);
    } catch (err) {
      report(err);
    }
  };
  return b;
}
async function agentHealth(name,retry){
  if(!$("#preferences").hidden)preferences(false)
  if($("dialog").open)$("dialog").close()
  await usage.open({name,retry,detect:true})
}
function resolveDuplicate(agent) {
  return new Promise(resolve=>{
    const box=el('dialog','','duplicateAccount')
    const finish=choice=>box.close(choice)
    const use=btn('使用已有账号',()=>finish('existing'),'primary')
    const login=btn('换个账号登录',()=>finish('retry'))
    const close=btn('',()=>finish('cancel'),'uiIconButton','取消')
    close.append(icon('close',16))
    const head=el('div','','duplicateHead')
    head.append(el('strong','此账号已添加'),close)
    box.setAttribute('aria-label','此账号已添加')
    box.append(head,el('p','与「'+accountLabel(agent)+'」共用额度，可直接使用已有账号。'),dialogActions(use,login))
    box.onclose=()=>{box.remove();resolve(box.returnValue||'cancel')}
    document.body.append(box)
    box.showModal()
    use.focus()
  })
}
async function authorize(id,project,control,existing=false){
  const dialog=$("dialog")
  const valid=()=>project===root&&control.isConnected&&(!control.closest('dialog')||dialog.open)
  let result, retry=false, cancelled=false
  const check=async()=>{
    result=await api("login-status",{root:project,agent:id,afterLogin:true})
    while(result.status==='duplicate'||result.status==='unverified'){
      const resolution=result.status==='duplicate'?await resolveDuplicate(result.agent):
        confirm('暂时无法核实此账号是否已添加。是否保留此账号？自动接力将保持关闭。')?'unverified':'cancel'
      if(!valid()||resolution==='cancel'){cancelled=true;return true}
      if(resolution==='retry'){retry=true;return true}
      result=await api('login-status',{root:project,agent:id,afterLogin:true,resolution})
    }
    return ['ready','existing'].includes(result.status)
  }
  if(!existing||!await check()){
    if(!valid())return false
    const auth=await api("login-profile",{root:project,agent:id})
    if(auth.url){
      if(window.fugueDesktop?.openLink)await window.fugueDesktop.openLink(auth.url)
      else if(!window.open(auth.url,'_blank'))throw Error('请允许浏览器打开授权页后重试。')
    }
    const pi=/^pi(-|$)/.test(id)
    const message=pi?"请在 Pi 输入 /login":"等待授权…"
    if(control.id==='usageEntry')report(message)
    else if(control.classList.contains('uiIconButton')){
      decorate(control,'running',message)
      if(pi)report(message)
    }else control.textContent=message
    for(let i=0;i<45;i++){
      await new Promise(resolve=>setTimeout(resolve,2500))
      if(!valid())return false
      if(await check())break
      if(i===44)throw Error("尚未完成登录，请重试。")
    }
  }
  if(!valid()||cancelled)return false
  if(retry)return authorize(id,project,control)
  await sync()
  quotaRing?.sync(true)
  return result
}
function reportConnection(id,project,result,message){
  if(project!==root)return
  if(result?.unverified)return report('已保留账号，等待同步身份')
  if(result?.shared)return report('已归入同一账号，共用额度')
  if(!result?.relayEnabled)return report(message)
  report(message+'，已加入所有项目的接力名单',async()=>{
    await api('relay-member',{root,agent:id,enabled:false})
    await sync()
    await usage.refresh()
  })
}
function addAccount(initialProto){
    const supportedProtos = ["codex", "claude", "pi", "opencode", "codebuddy", "cursoragent", "deepseek", "trae", "qodercn", "qoder", "copilot-acp", "kiro-acp"];
    let selectedProto = typeof initialProto === "string" && supportedProtos.includes(initialProto) ? initialProto : "codex";
    const form = el("form", "", "addProfileForm");
    const brandGrid = el("div", "", "profileBrandGrid");
    const brandButtons = [];
    const keys={cursoragent:'CURSOR_API_KEY',codebuddy:'CODEBUDDY_API_KEY',deepseek:'DEEPSEEK_API_KEY',trae:'TRAECLI_PERSONAL_ACCESS_TOKEN',qoder:'QODER_PERSONAL_ACCESS_TOKEN',qodercn:'QODERCN_PERSONAL_ACCESS_TOKEN'}
    for (const [proto, title] of [
      ["codex", "Codex"],
      ["claude", "Claude Code"],
      ["pi","Pi"],["opencode","OpenCode"],
      ["codebuddy","WorkBuddy / CodeBuddy"],["cursoragent","Grok Build"],["deepseek","DSH"],["trae","TRAE 国内版"],["qodercn","Qoder 国内版"],["qoder","Qoder 国际版"],
      ["copilot-acp","GitHub Copilot · ACP"],["kiro-acp","Kiro · ACP"],
    ]) {
      const card = el("button", "", "profileBrandCard" + (proto === selectedProto ? " active" : ""));
      card.type = "button";
      card.setAttribute("aria-pressed", String(proto === selectedProto));
      const info = el("div", "", "profileBrandInfo");
      info.append(el("strong", title));
      card.append(mark(proto), info);
      card.onclick = () => {
        selectedProto = proto;
        suggest()
        dir.value=""
        keyMode.checked=false
        nativeMode.checked=false
        updateProfile()
        for (const [b, p] of brandButtons) {
          b.classList.toggle("active", p === proto);
          b.setAttribute("aria-pressed", String(p === proto));
        }
      };
      brandButtons.push([card, proto]);
      brandGrid.append(card);
    }

    const name = el("input", "", "profileNameInput");
    name.type = "text";
    name.maxLength=24
    let generated=''
    function suggest(){
      if(name.value&&name.value!==generated)return
      let n=2
      const brand={'kiro-acp':'Kiro','copilot-acp':'GitHub Copilot',cursoragent:'Grok Build',codex:'Codex',claude:'Claude',pi:'Pi',opencode:'OpenCode',codebuddy:'CodeBuddy',deepseek:'DSH',trae:'TRAE',qoder:'Qoder',qodercn:'Qoder CN'}[selectedProto]
      const names=Object.values(state.profiles||{}).map(p=>p.label?.split(' · ').at(-1))
      while(names.includes(brand+' '+n))n++
      generated=name.value=brand+' '+n
    }
    suggest()
    const dir = el("input", "", "profileDirInput");
    dir.type = "text";
    dir.placeholder = "留空将自动创建隔离目录（推荐）";
    const browse = window.fugueDesktop && btn("选择目录", async () => {
      const p = await window.fugueDesktop.chooseFolder();
      if (p) dir.value = p;
    }, "textButton");
    if (browse) browse.type = "button";
    const adv = el("details", "", "profileAdvDetails");
    const advRow = el("div", "", "profileAdvRow");
    advRow.append(dir, ...(browse ? [browse] : []));
    const summary=el("summary","高级设置")
    summary.append(icon("down",15))
    adv.append(summary,advRow)
    dir.placeholder="绑定已有配置目录（可选）"

    const project = root;
    const cancelBtn = btn("取消", () => $("dialog").close(), "textButton");
    cancelBtn.type = "button";
    const saveAndLogin = el("button", "继续登录", "primary");
    saveAndLogin.type = "submit";
    const region=el('div','','profileRegion')
    let edition='cn'
    for(const [id,title] of [['cn','国内版'],['intl','CodeBuddy 国际版']]){
      const option=el('button',title)
      option.type='button'
      option.setAttribute('aria-pressed',String(id===edition))
      option.onclick=()=>{
        edition=id
        for(const child of region.children)child.setAttribute('aria-pressed',String(child===option))
      }
      region.append(option)
    }
    const hint=el('small','','profileHint')
    const keyMode=el('input')
    keyMode.type='checkbox'
    const keyOption=el('label','使用 API Key')
    keyOption.prepend(keyMode)
    const nativeMode=el('input')
    nativeMode.type='checkbox'
    const nativeLabel=el('span')
    const nativeOption=el('label')
    nativeOption.append(nativeMode,nativeLabel)
    const acpMode=()=>selectedProto.endsWith('-acp')
    const sdkMode=()=>selectedProto==='cursoragent'&&nativeMode.checked
    nativeMode.onchange=()=>{dir.value='';updateProfile()}
    const browserLogin=()=>!sdkMode()&&['cursoragent','codebuddy'].includes(selectedProto)
    keyMode.onchange=()=>{dir.value='';updateProfile()}
    advRow.before(nativeOption,keyOption)
    adv.append(hint)
    const nickname=labeledField('账号昵称',name)
    function updateProfile(){
      const backend={cursoragent:'Cursor SDK（独立密钥，Windows 无文件隔离）',claude:'Claude Agent SDK',opencode:'OpenCode Server（本机）'}[selectedProto]
      nativeOption.hidden=!backend
      nativeLabel.textContent=backend||''
      adv.hidden=acpMode()
      const key=keys[selectedProto]
      region.hidden=selectedProto!=='codebuddy'
      const useKey=!!key&&(!browserLogin()||keyMode.checked)
      nickname.hidden=selectedProto==='cursoragent'&&!useKey
      keyOption.hidden=!browserLogin()
      hint.hidden=!useKey
      hint.textContent=useKey?'选择含 .env 的配置目录，需设置 '+(selectedProto==='cursoragent'&&!sdkMode()?'XAI_API_KEY（旧版 Cursor CLI 使用 CURSOR_API_KEY）':key):''
      adv.open=keyMode.checked||nativeMode.checked
      advRow.hidden=browserLogin()&&!useKey
      summary.hidden=false
      dir.placeholder=useKey?'账号配置目录':'绑定已有配置目录（可选）'
      saveAndLogin.textContent=acpMode()?'连接已登录的本机 CLI':useKey?'绑定账号':browserLogin()?'连接账号':'继续登录'
    }
    updateProfile()

    form.onsubmit = async (e) => {
      e.preventDefault();
      if (project !== root) return report(Error("项目已切换，请重新添加。"));
      if (!nickname.hidden&&!name.value.trim()) {
        name.focus();
        return report(Error("请填写账号昵称"));
      }
      if(saveAndLogin.disabled)return
      if(keys[selectedProto]&&(!browserLogin()||keyMode.checked)&&!dir.value.trim()){
        adv.open=true
        dir.focus()
        return report(Error('请选择包含 .env 的账号配置目录。'))
      }
      const lock=value=>{for(const field of form.querySelectorAll('input,button:not(.textButton)'))field.disabled=value}
      lock(true)
      if(browse)browse.disabled=true
      $("#dialogError").hidden=true
      try{
        const browser=browserLogin()&&!keyMode.checked
        if(browserLogin()&&!state.availableAgents.includes(selectedProto)&&window.fugueDesktop?.installCLI){
          if(!confirm('未检测到 CLI，是否安装后继续？'))return
          saveAndLogin.textContent='安装中…'
          await window.fugueDesktop.installCLI(selectedProto)
          await api('agent-check',{root:project,agent:selectedProto,refresh:true})
        }
        if(browser&&selectedProto==='cursoragent'){
          const result=await authorize('cursoragent',project,saveAndLogin,true)
          if(result){
            $("dialog").close()
            await usage.refresh()
            reportConnection('cursoragent',project,result,state.agentCapabilities?.cursoragent?.adapter==='cursoragent'?'已连接本机 Cursor Agent 账号':'已连接本机 Grok Build 账号')
          }
          return
        }
        const res=await api("add-profile",{root:project,protocol:acpMode()?'acp':sdkMode()?'cursor-sdk':selectedProto,preset:acpMode()?selectedProto:undefined,
          transport:nativeMode.checked?{claude:'claude-sdk',opencode:'server'}[selectedProto]:undefined,region:edition,browser,name:name.value.trim(),dir:dir.value.trim()})
        const result=await authorize(res.id,project,saveAndLogin,true)
        if(result){
          $("dialog").close()
          await usage.refresh()
          if(result.status==='existing')await switchQuotaAccount(result.agent)
          else reportConnection(res.id,project,result,'账号已添加')
        }
      }catch(err){if(form.isConnected&&$("dialog").open)report(err)}
      finally{lock(false);if(browse)browse.disabled=false;const opened=adv.open;updateProfile();adv.open=opened}
    }

    form.append(
      brandGrid,region,
      nickname,
      adv,
      dialogActions(saveAndLogin, cancelBtn),
    );
    modal("添加账号",form)
    name.select()
}
const accountActions={
  add:addAccount,active:quotaAgent,switch:switchQuotaAccount,
  profile:id=>state.profiles?.[id],
  async login(id,control){
    const project=root
    const result=await authorize(id,project,control)
    if(result){
      await usage.refresh()
      reportConnection(id,project,result,accountLabel(id)+' 已登录')
    }
  },
  note(id,name){
    const project=root
    const input=el('input')
    input.maxLength=24
    input.value=name||''
    input.placeholder='例如，工作账号'
    const save=btn('保存',async()=>{
      if(project!==root)return
      await api('account-name',{root:project,agent:id,name:input.value})
      $('dialog').close()
      await usage.refresh()
      quotaRing?.refreshCache()
    },'primary')
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)save.click()}
    modal('账号备注',labeledField('备注',input),dialogActions(save))
    input.select()
  },
  rename(id){
    const project=root
    const input=el('input')
    input.maxLength=24
    input.value=agentLabel(id).split(' · ').slice(1).join(' · ')
    const save=btn('保存',async()=>{
      await api('rename-profile',{root:project,agent:id,name:input.value})
      await sync()
      $('dialog').close()
      await usage.refresh()
    },'primary')
    modal('修改账号昵称',labeledField('账号昵称',input),dialogActions(save,btn('取消',()=>$('dialog').close())))
    input.select()
  },
  async remove(id){
    const project=root
    const {projects}=await api('profile-impact',{root:project,agent:id})
    if(project!==root)return
    const name=agentLabel(id)
    if(!confirm('移除「'+name+'」？将清理 '+projects+' 个项目的关联设置，保留本地登录目录。'))return
    const fallback=state.profiles[id]?.protocol
    await api('remove-profile',{root:project,agent:id,projects})
    if(project!==root)return
    if(fallback){
      const field=$("#quick")
      const token=field.value.trimStart().split(/[:\s]/)[0]
      if(token==='@'+id)field.value=field.value.replace(token,'@'+fallback)
      if(composerAssignment?.split(':')[0]==='@'+id)composerAssignment=composerAssignment.replace('@'+id,'@'+fallback)
    }
    await sync()
    updateSend()
    await usage.refresh()
    quotaRing?.sync(true)
    report('已移除账号「'+name+'」')
  },
  async detect(id,action,control){
    if(action==='choose'&&!await window.fugueDesktop.chooseCLI(id))return
    if(action==='install')await window.fugueDesktop.installCLI(id)
    const project=root
    const check=await api('agent-check',{root:project,agent:id,refresh:true})
    if(check.available&&['codex','claude','codebuddy','cursoragent','pi','opencode'].includes(check.protocol)){
      const result=await api('login-status',{root:project,agent:id,afterLogin:action==='connect'})
      if(result.relayEnabled)reportConnection(id,project,result,'已连接 '+accountLabel(id))
      if(control?.isConnected&&root===project&&result.status==='signed-out'){
        const signedIn=await authorize(id,project,control)
        if(signedIn)reportConnection(id,project,signedIn,'已连接 '+accountLabel(id))
      }
    }
    await sync()
    await usage.refresh()
    if(!check.available)throw Error("未找到 CLI，请选择安装位置。")
  }
}
function syncToastCenter() {
  const t = $("#toast");
  if (!t) return;
  const fullOverlay = !$("#preferences")?.hidden || !$("#usagePage")?.hidden;
  const area = $(".workArea");
  if (!fullOverlay && area && area.offsetWidth > 0) {
    const r = area.getBoundingClientRect();
    t.style.left = Math.round(r.left + r.width / 2) + "px";
    t.style.maxWidth = Math.max(240, Math.min(540, Math.round(r.width - 32))) + "px";
  } else {
    t.style.left = "50%";
    t.style.maxWidth = "";
  }
}
{
  const area = $(".workArea");
  if (area && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => syncToastCenter()).observe(area);
  }
  window.addEventListener("resize", syncToastCenter);
}
function report(e, undo, actionLabel = "撤销") {
  if ($("dialog").open && typeof undo !== "function") {
    const error = $("#dialogError");
    error.textContent = e.message || String(e);
    error.hidden = false;
    error.scrollIntoView({ block: "nearest" });
    return;
  }
  const t = $("#toast");
  t.replaceChildren(el("span",e.message || String(e),"toastText"));
  if(e.retryProject)t.append(btn('重试',()=>switchTo(e.retryProject),'textButton'))
  if (typeof undo === "function") {
    const project = root;
    const action = btn(
      actionLabel,
      async () => {
        if (root !== project) throw Error("请返回原项目撤销。");
        action.disabled = true;
        await undo();
        if (action.isConnected)
          report(actionLabel === "撤销" ? "已撤销" : "已拆分");
      },
      actionLabel === "撤销" ? "undo" : "splitPaste",
      actionLabel === "撤销" ? "撤销 · Ctrl+Z" : actionLabel,
    );
    t.append(action);
  }
  syncToastCenter();
  t.hidden = false;
  const message=t.firstElementChild
  message.classList.toggle('isLong',message.scrollHeight>message.clientHeight)
  clearTimeout(timer);
  timer = setTimeout(() => (t.hidden = true), 5500);
}
const remoteMode=document.querySelector('meta[name=remote]')?.content
async function api(endpoint, data = {}, options = {}) {
  if(endpoint==='discussion'||endpoint==='control')data={...data,continuous:true}
  if(endpoint==='discussion')data={...data,composerAccess:true}
  const workspace = directWriteOnce
  let grant;
  if (endpoint==='discussion' && data.op==='message' && !data.confirming) {
    // Keep direct writes out of background execution. Only an explicit launch selects the workspace.
    if ((data.root||root) === root && directMode()) data = {...data,direct:true}
    // Include one-run restrictions during planning, consume only on launch.
    grant = settings.nextGrant(data.root||root)
    if (grant) data = {...(grant.mode==='full' ? {taskPermission:'full'} : settings.consumeGrant(grant.root)),...data}
  }
  if ((["start","auto","chat-follow","fork-run","handoff"].includes(endpoint)||endpoint==='discussion'&&data.confirming) && !data.interactive) {
    grant = settings.nextGrant(data.root||root);
    data = {taskPermission:state?.permission||'default',...data,...settings.consumeGrant(data.root||root)}
    if(data.fullAccess)delete data.taskPermission
  }
  const res = await fetch("/" + endpoint, {
    method: "POST",
    headers: {
      "Content-Type": options.binary ? "application/octet-stream" : "application/json",
      ...(options.binary ? {"X-Fugue-Project":encodeURIComponent(data.root)} : {}),
      "X-Fugue-Token": $("meta[name=token]").content,
    },
    body: options.binary ?? JSON.stringify({ root, ...data }),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  if(res.status===401&&remoteMode){expired();throw Error("请重新登录")}
  const result = await res.json();
  if(!res.ok&&data.key&&['discussion','control','side-chat'].includes(endpoint)&&/^(已停止回复|已停止讨论|已停止规划|已取消规划)$/.test(result.error))return {cancelled:true}
  if (!res.ok) throw Error(result.error);
  if (grant && (endpoint!=='discussion' || data.confirming || result.automatic && result.link?.run)) settings.completeGrant(grant);
  if (workspace && workspace===directWriteOnce && data.direct) {
    const closedPlan = endpoint==='discussion' && data.version && result.thread && !result.thread.plan
    if (closedPlan || result.link?.run || result.run?.id || endpoint==='workflow' && result.id) setDirect(false)
  }
  return result;
}
let starter=null,switchingStarter=false,starterSwitchSeq=0
const starterDrafts=new Map()
let bootComplete=false, latestSync
function sync() {
  const seq = ++generation;
  const request = api("state").then(async next=>{
    // A launch and its event can both refresh the list. Wait for the winning
    // refresh before opening a tab, or the list will immediately close it.
    if (seq !== generation) return latestSync === request ? undefined : latestSync;
    const prepared=next.listed&&(next.root!==root||!state?.listed)?await prepareProject(next.root):null
    if(seq!==generation)return latestSync===request?undefined:latestSync
    await renderState(next,prepared);
    if(!bootComplete && seq===generation){
      await window.fugueDesktop?.healthy?.()
      bootComplete=true
    }
  });
  latestSync=request;
  return request;
}
async function prepareProject(dir, signal){
  const opts=signal?{signal}:undefined
  const [thread,draft]=await Promise.all([discussion.read(dir,opts),planGoal.readDraft(dir,opts)])
  return {thread,draft}
}
async function renderState(next,prepared,keepHubProject=false,skipAutoDraft=false) {
  const switched = root !== next.root || !!next.listed!==!!state?.listed;
  if (switched && root && state?.listed) {
    if(starter && !keepHubProject)leaveStarter()

    saveCurrentComposerDraft()
  }
  state = next;
  settings.refresh();
  setProfiles(state.profiles,state.accountNicknames);
  root = state.root;
  // Reattach the planning tab after a renderer refresh without re-submitting.
  if(next.planning&&!planningJobs.has(root)){
    planningJobs.set(root,{...next.planning,root,status:'starting',restored:true})
  }else if(!next.planning&&planningJobs.get(root)?.restored){
    planningJobs.delete(root)
    await planGoal.restore(root)
    if(state!==next)return
  }
  routines.render(state);
  if (switched) {
    conversationTarget=null
    hideProjectMenu()
    closeTools()
    usage.close()
    preferences(false)
    sideChatPanel?.reset()
    dock.reset()
    activeSideTab='new'
    docs.reset()
    docs.resetTree()
    setSideTabVisual("new")
    setTimeout(()=>{if(root===next.root)warmAgents()},350)
    discussion.sync(false)
    if(prepared)discussion.enter(prepared.thread,true)
    await planGoal.restore(root,prepared?.draft)
    if (state !== next) return
    if(next.skippedRuns)report("已跳过 "+next.skippedRuns+" 条损坏的任务记录，原文件已保留。")
  }
  const hasProject = state.listed || !!selected;
  $("#toolsToggle").disabled = !hasProject;
  $('#quickProjectSettings').hidden = !state.listed || !!starter
  $("#projectOptions").hidden = !state.listed
  if(state.listed){
    $("#consoleTab").setAttribute('aria-haspopup','true')
    $("#consoleTab").setAttribute('aria-expanded',String(menuAnchor===$("#consoleTab")&&!projectMenu.hidden))
  }else{
    $("#consoleTab").removeAttribute('aria-haspopup')
    $("#consoleTab").removeAttribute('aria-expanded')
  }
  if(starter)paintStarter()
  $("#emptyWorkspace").hidden = hasProject;
  $('.workArea').classList.toggle('noProject',!hasProject)
  $("#shell")?.removeAttribute("data-boot");

  $("#projectName").textContent = hasProject
    ? projectLabel(root)
    : "项目";

  $("#heading").textContent = hasProject
    ? /^# (.+)$/m.exec(state.plan.text)?.[1] || "任务总览"
    : "打开一个项目";
  renderProjects();
  renderRoutineOverview();
  sideChatPanel?.sync();
  if (!hasProject) renderWelcomeHome();
  notebook.load(state);
  paintToolbar();
  renderRulesBadge();
  quotaRing?.sync();
  $("#queueStatus")?.remove();
  if (state.batch) {
    const queue = el("div", "", "queueBar");
    const { paused, waiting, waitingAnchor, error, pending } = state.batch;
    const label =
      error ||
      (paused ? "已暂停 · " : waiting ? "等待 " + waiting + " · " : "") +
        "排队 " +
        pending +
        " 项";
    queue.title = label;
    queue.append(el("span", label));
    if (paused && !error)
      queue.append(
        btn(
          "恢复排队",
          async () => {
            await api("workflow", { op: "schedule", resume: true });
            await sync();
          },
          "workLink",
        ),
      );
    if (waiting && !paused && !error)
      queue.append(
        btn(
          "查看",
          async () => {
            const r = state.runs.find(
              (x) =>
                x.anchors.includes(waitingAnchor) &&
                ["interrupted", "failed", "blocked"].includes(x.status),
            );
            if (r) await openRun(r.id);
            else report("请停止排队后重新选择任务。");
          },
          "workLink",
        ),
      );
    queue.append(
      btn(
        "停止排队",
        async () => {
          await api("workflow", { root, op: "schedule", stop: true });
          await sync();
        },
        "workLink",
      ),
    );
    queue.id = "queueStatus";
    $("#consoleStage")?.prepend(queue);
  }
  if (pendingLocation?.project === root) {
    const { chat, origin, line, revision } = pendingLocation;
    if (chat) {
      pendingLocation = null;
      if (origin.isConnected && $("dialog").open) {
        closeTools();
        const node = state.plan.nodes.find((n) => n.meta.chat === chat);
        $("dialog").close();
        if (compactSidebar.matches) setSidebar(false);
        $("#close").click();
        if (node) notebook.locate(node.line);
        else report("找不到对应的对话节点。");
      }
    } else if (revision === state.plan.revision) {
      pendingLocation = null;
      notebook.locate(line);
    }
  }
  const provider = $("#provider");
  if (provider.options.length !== state.agents.length) {
    const old = provider.value;
    provider.replaceChildren(...state.agents.map((a) => new Option(a, a)));
    provider.value = state.agents.includes(old) ? old : state.agents[0];

  }
  if (switched) {
    $("#inbox").hidden = true;
    const draft=composerDrafts.get(root)
    restoreComposer(draft?.text||draft?.files?.length||draft?.refs?.length||draft?.taskRefs?.length?draft:undefined)
    setDirect(false)
    attachMentions.close();
  }
  if ((hasProject||starter) && activeWorkTab === "console") {
    showComposer(switched && isEmptyInbox());
    if (hasProject && !starter) {
      discussion.ensureLoaded?.().then(() => {
        if (activeWorkTab === "console" && !starter && state?.listed) {
          discussion.home();
          discussion.refreshTasks().catch(report)
          updateSend();
        }
      }).catch(report);
    }
  } else if (hasProject && !starter && !notebook.busy() && draftTaskTabs.has(activeWorkTab)) {
    $("#inbox").hidden = false;
  } else $("#inbox").hidden = true;
  updateSend();
  paintWorkTabs();
  sideGit?.refresh();

  if (selected && activeWorkTab === selected && !$("#taskStage").hidden) await detail();
}
function dialogSubject(title) {
  if (!title) return;
  const intro = el("div", "", "workIntro");
  intro.id = "dialogSubject";
  const taskName = el("span", readable(title));
  intro.title = taskName.textContent;
  intro.append(taskName);
  $("#dialogTitle").after(intro);
}
function modal(title, ...items) {
  $("#dialogError").hidden = true;
  $("#dialogSubject")?.remove();
  $("#dialogTitle").textContent = title;
  $("#modalBody").replaceChildren(...items.filter(Boolean));
  const dialog = $("dialog");
  if (!dialog.open) dialog.returnValue = "";
  dialog.scrollTop = 0;
  $("#modalBody").scrollTop = 0;
  dialog.classList.toggle(
    "sideSheet",
    !!$(
      "#modalBody .workSheet:is([data-mode=context],[data-mode=record],[data-mode=library],[data-mode=history])",
    ),
  );
  if (!dialog.open) dialog.showModal();
  const first = $("#modalBody").querySelector(
    "input:not([type=checkbox],[type=file],[type=number]), textarea:not([readonly]), select, .activityFilters button, .settingRow input:not([disabled])",
  );
  if (!$("#modalBody .workSheet")) first?.focus({ preventScroll: true });
  else $("#dialogTitle").focus({ preventScroll: true });
}
function dialogActions(
  primary,
  cancel = btn("取消", () => $("dialog").close()),
  ...more
) {
  const actions = el("div", "", "modalActions");
  actions.append(...more, cancel, primary);
  return actions;
}
function labeledField(label, input, browse) {
  const group = el("div", "", "formField");
  const caption = el("label", label);
  const row = el("div", "", "inputRow");
  input.id = "field-" + crypto.randomUUID();
  caption.htmlFor = input.id;
  row.append(input);
  if (browse) row.append(browse);
  group.append(caption, row);
  return group;
}
function confirmPrPush(pr, defaultMessage, partialNote = "") {
  return new Promise((resolve) => {
    const dialog = $("dialog");
    const isFork = !!pr?.isCrossRepository;
    const input = el("input");
    input.type = "text";
    input.value = defaultMessage;
    input.maxLength = 4000;
    input.placeholder = "请输入提交说明";
    const field = labeledField("提交说明", input);
    const noteText = isFork
      ? `此 PR 来自外部 Fork，将在本地创建新分支保留提交，不会推送到 origin。${partialNote}`
      : `将基于 PR 基线提交新更改并推送至远端分支 ${pr.headRefName}（不修改主工作区）。${partialNote}`;
    const note = el("p", noteText);
    const actions = el("div", "", "modalActions");
    const cancel = btn("取消", () => dialog.close("cancel"));
    const submit = btn(isFork ? "导出本地分支" : `确认推回 PR #${pr.number}`, () => dialog.close("confirm"), "primary");
    actions.append(cancel, submit);
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        dialog.close("confirm");
      }
    };
    dialog.returnValue = "";
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "confirm" ? { message: input.value.trim() } : null),
      { once: true },
    );
    modal(isFork ? `导出 PR #${pr.number} 改动` : `推回 PR #${pr.number}`, note, field, actions);
    input.select();
  });
}
function confirmArchive(message, title = "归档任务", accept = "确认归档") {
  return new Promise((resolve) => {
    const dialog = $("dialog");
    const actions = el("div", "", "modalActions");
    const cancel = btn("取消", () => dialog.close("cancel"));
    actions.append(
      cancel,
      btn(accept, () => dialog.close("archive"), "danger"),
    );
    dialog.returnValue = "";
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "archive"),
      { once: true },
    );
    modal(title, el("p", message), actions);
    cancel.focus();
  });
}
function reversiblePlan(project, plan, revision, message) {
  report(message, async () => {
    await notebook.flush();
    await api("save", { root: project, revision, text: plan.text });
    await sync();
  });
}
async function chooseLocal(project, direct = false) {
  const { files,head,localVersion } = await api("local-files", { root: project, direct });
  if (root !== project) throw Error("项目已切换，请重新运行。");
  if (direct && files.length) throw Error("直写前请先提交本地改动，或选择隔离副本。");
  if (!files.length) return {local:false,sourceVersion:head,requireClean:true,...(direct && {direct:true})};
  const dialog = $("dialog");
  const list = el("details", "", "snapshotFiles");
  list.append(el("summary", "查看 " + files.length + " 个文件"), el("pre", files.join("\n")));
  const choice = new Promise(resolve => dialog.addEventListener("close",
    () => resolve(dialog.returnValue), { once: true }));
  modal("隔离运行使用哪些文件？",
    el("p", project, "projectPath"),
    el("p", "发现未提交的改动。使用本地快照会把这些文件存入本机 Git 对象库，供本次任务读取。合并前需先提交本地改动。"),
    list,
    dialogActions(btn("使用本地快照", () => dialog.close("local"), "primary"),
      btn("取消", () => dialog.close("cancel")),
      btn("仅已提交版本", () => dialog.close("head"))));
  const result = await choice;
  if (!["local", "head"].includes(result) || root !== project)
    throw Error("已取消运行，输入已保留。");
  return {local:result==="local", sourceVersion:result==="local"?localVersion:head};
}
async function dispatch(project, target, direct = false) {
  return api("start", {
    root: project,
    ...target,
    ...await chooseLocal(project,direct),
  });
}
async function showDispatch(project, result) {
  if (root !== project) return;
  const { run, error, line, revision } = result;
  if (error || run?.status === "failed") {
    $("#close").click();
    pendingLocation = { project, line, revision };
  }
  await sync();
  if (root === project && run && run.status !== "failed") {
    if (!$("#quick").value) resetAssignment();
    await openRun(run.id);
  }
}
async function dispatchNode(node, outlineText) {
  const project = root;
  if (dispatching.has(project)) return;
  dispatching.add(project);
  try {
    await notebook.flush();
    const { plan } = await api("state", { root: project });
    if (root !== project) return;
    if (plan.text !== outlineText) {
      await sync();
      throw Error("任务已更新，请从当前任务重新派发。");
    }
    await showDispatch(
      project,
      await dispatch(project, {
        line: node.line,
        revision: plan.revision,
      }),
    );
  } finally {
    dispatching.delete(project);
  }
}
const dispatching = new Set();
async function retryRun(id) {
  const project = root;
  await api("action", { root: project, id, action: "retry" });
  await sync();
  if (root === project && selected !== id) await openRun(id);
}
function assignmentTitle(title, agent) {
  const { model, effort } = assignmentInfo(/^@[\w-]+:(\S+)/.exec(title)?.[1]);
  return agentSummary(agent, model, effort);
}
function taskHeader(title = "", ...actions) {
  const header = el("div", "", "taskStageTop");
  const tools = el("div", "", "taskStageActions");
  tools.append(...actions);
  header.append(el("h2", title), tools);
  return header;
}
async function openTask(node, run, error, outlineText) {
  docs.task();
  docs.taskFiles.hidden = true;
  if (run) {
    await openRun(run.id, node.meta.run);
    return;
  }
  await planGoal.leave();
  selected = null;
  activeWorkTab = "task-preview";
  $('#panel').hidden = false
  showSurface('task')
  $(".taskStageActions")?.replaceChildren();
  paintWorkTabs();
  const { token, provider: agent } = assignments(
    state.plan.nodes,
    projectAssignment(),
  ).get(node.line) || {
    token: projectAssignment() || "@"+state.agents[0],
    provider: state.agents[0],
  };
  const title = node.title.replace(/^@[\w-]+(?::\S+)?\s*/, "");
  const parent = state.plan.nodes.find((n) => n.line === node.parent);
  const step = parent?.meta.pipeline === "sequential";
  const status = el(
    "p",
    error
      ? "派发失败"
      : agent
        ? [
            assignmentTitle(token, agent),
            "隔离工作区",
            step ? "属于串行分组「" + parent.title + "」" : "",
          ]
            .filter(Boolean)
            .join(" · ")
        : "任务已保存，选择 Agent 后即可执行。",
    "meta",
  );
  if (agent && !error) {
    const badge = el("span", "", "agentSummary");
    badge.append(mark(agent), el("span", assignmentTitle(token, agent)));
    status.title = status.textContent;
    status.replaceChildren(badge, el("span", "隔离工作区"));
    if (step) status.append(el("span", parent.title));
  }
  const actions = el("div", "", "controls");
  if (
    !step &&
    !agent &&
    title &&
    !node.meta.chat &&
    !node.meta.role &&
    !node.meta.resume &&
    !title.startsWith("@")
  ) {
    const token = composerAssignment || "@" + $("#provider").value;
    const label = assignmentTitle(token, token.slice(1).split(":")[0]);
    status.textContent = "默认 · " + label + " · 隔离工作区";
    actions.append(
      runAction(btn("运行任务", () => dispatchNode(node,outlineText), "primary")),
    );
  }
  if (step && !error)
    actions.append(
      btn(
        "定位到分组",
        () => {
          switchWorkTab("console");
          notebook.locate(parent.line);
        },
        "primary",
      ),
    );
  else if ((agent && title) || error)
    actions.append(
      error ? btn("重试",()=>dispatchNode(node,outlineText),"primary")
        : runAction(btn("运行任务",()=>dispatchNode(node,outlineText),"primary")),
    );

  $("#panel").replaceChildren(
    taskHeader(title || "未命名任务"),
    status,

    ...(error ? [el("p", error, "error")] : []),
    actions,
  );
}
let navigation=0,selectQueue=Promise.resolve(),switchAbort=null
async function switchTo(dir, options = {}) {
  const keepHubProject = !!options.keepHubProject
  const skipAutoDraft = !!options.skipAutoDraft
  const seq=++navigation
  switchAbort?.abort()
  const controller=new AbortController()
  switchAbort=controller
  let timedOut=false
  const abortTimer=setTimeout(()=>{timedOut=true;controller.abort()},12000)
  const area=$('.workArea')
  const timer=setTimeout(()=>{if(seq===navigation)area.dataset.loadingProject=''},200)
  area.setAttribute('aria-busy','true')
  try{
    if(dir!==root)await planGoal.leave()
    await notebook.flush()
    if(seq!==navigation)return
    const [next,prepared]=await Promise.all([api('state',{root:dir},{signal:controller.signal}),prepareProject(dir,controller.signal)])
    if(seq!==navigation)return
    // Persist active project selection without stalling UI rendering on rapid switches.
    selectQueue=selectQueue.catch(()=>{}).then(()=>seq===navigation&&api('select',{root:dir}).catch(()=>{}))
    generation++
    if(starter && !keepHubProject)leaveStarter()
    usage.close()
    sidePreview?.reset()
    sideGit?.reset()
    projectFileCache={root:null,files:[]}
    saveCurrentComposerDraft()
    if(activeDraftTask())restoreComposer(composerDrafts.get(root))
    pendingLocation=selected=null
    lastTaskTab=null
    activeReviewStats={enabled:false,files:0,added:0,removed:0}
    activeWorkTab='console'
    if (keepHubProject) {
      starter = { base: starter?.base || composerSnapshot(), project: dir, computer: false }
    }
    showSurface('console')
    await renderState(next,prepared,keepHubProject,skipAutoDraft)
    if(seq!==navigation||root!==dir)return
    $('dialog').close()
    if(compactSidebar.matches)setSidebar(false)
    if (keepHubProject) {
      discussion.home()
    }
    showComposer(true)
  }catch(error){
    if(seq!==navigation)return
    if(error?.name==='AbortError'){
      if(!timedOut)return
      const timeoutErr=Error('切换项目超时，请重试。')
      timeoutErr.retryProject=dir
      throw timeoutErr
    }
    error.retryProject=dir
    throw error
  }finally{
    clearTimeout(abortTimer)
    clearTimeout(timer)
    if(switchAbort===controller)switchAbort=null
    if(seq===navigation){
      delete area.dataset.loadingProject
      area.removeAttribute('aria-busy')
    }
  }
}
async function openProject() {
  await notebook.flush();
  if (!remoteMode&&window.fugueDesktop) {
    const dir = await window.fugueDesktop.chooseFolder();
    if (dir) await registerProject(dir);
    return;
  }
  const field = el("input");
  field.placeholder = "项目文件夹的绝对路径";
  field.setAttribute("aria-label", "项目文件夹路径");
  const submit = btn(
    "打开项目",
    () => registerProject(field.value.trim()),
    "primary",
  );
  modal(
    "打开本地项目",
    labeledField("项目文件夹路径", field),
    dialogActions(submit),
  );
  field.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) submit.click();
  };
  field.focus();
}
if(window.fugueDesktop?.filePath){
  const isFolder=e=>e.dataTransfer?.items?.length===1&&e.dataTransfer.items[0].kind==='file'
  document.addEventListener('dragover',e=>{
    if(!isFolder(e))return
    e.preventDefault()
    e.dataTransfer.dropEffect='copy'
  })
  document.addEventListener('drop',e=>{
    if(!isFolder(e))return
    e.preventDefault()
    if(!e.dataTransfer.items[0].webkitGetAsEntry?.()?.isDirectory||$('dialog').open)return
    const dir=window.fugueDesktop.filePath(e.dataTransfer.files[0])
    if(dir)registerProject(dir).catch(report)
  })
}
async function registerProject(dir) {
  if (!dir) throw Error("请输入项目文件夹路径。");
  await notebook.flush();
  const x = await api("register", { path: dir });
  await chooseStarterTarget(x.root);
}
const compactSidebar = matchMedia("(max-width: 760px)");
function setSidebar(open, persist = false) {
  if (open && compactSidebar.matches) closeTools();

  $("#shell").classList.toggle("sidebarClosed", !open);
  $("#sidebarVeil").hidden = !open || !compactSidebar.matches;
  $("#showSidebar").setAttribute("aria-expanded", String(open));
  if (persist && !compactSidebar.matches)
    localStorage.setItem("fugue-sidebar", open ? "open" : "closed");
}
function resetSidebar() {
  setSidebar(
    !compactSidebar.matches &&
      localStorage.getItem("fugue-sidebar") !== "closed",
  );
}
resetSidebar();
compactSidebar.addEventListener("change", resetSidebar);
$("#hideSidebar").onclick = () => {
  setSidebar(false, true);
  $("#showSidebar").focus();
};
$("#showSidebar").onclick = () => {
  setSidebar(true, true);
  $("#hideSidebar").focus();
};
$("#sidebarVeil").onclick = () => setSidebar(false);
let projectKey = "",
  dragged,
  menuAnchor;
const projectMenu = $("#projectMenu");
function hideProjectMenu(restore = false) {
  menuAnchor?.setAttribute('aria-expanded','false')
  projectMenu.hidden = true;
  if (restore) menuAnchor?.focus();
  menuAnchor = null;
}
async function projectAction(target, operation, extras = {}) {
  if (["remove", "reset"].includes(operation) && target === root) await notebook.flush();
  await api("project-list", { target, operation, ...extras });
  if (["remove", "reset"].includes(operation) && target === root) leaveStarter()
  if (operation === "remove" && target === root) {
    selected = null;
    lastTaskTab = null;
    activeWorkTab = "console";
    showSurface('console')
    $("aside").hidden = true;
    hideComposer();
    root = null;
  }
  if (["remove","reset"].includes(operation)){
    discussion.forget(target)
    for(const [id,d] of draftTaskTabs)if(d.root===target)draftTaskTabs.delete(id)
    saveTaskPins(target,[])
    composerDrafts.delete(target)
  }
  if (operation === "reset" && target === root) {
    starterDrafts.delete(root)
    composerDrafts.delete(root)
    restoreComposer()
    selectedLines=[]
    selected = null;
    lastTaskTab = null;
    activeWorkTab = "console";
    showSurface('console')
    $("aside").hidden = true;
  }
  await sync();
  if (operation === "reset") report("已清空项目清单与执行记录");
}
function openProjectMenuAt(project,anchor){
  if(!project)return
  if(menuAnchor===anchor&&!projectMenu.hidden)return hideProjectMenu(true)
  const rect=anchor.getBoundingClientRect()
  showProjectMenu(project,anchor,rect.left,rect.bottom+6)
}
const projectTab=$('#consoleTab')
$('#quickProjectSettings').append(icon('settings',15))
$('#quickProjectSettings').onclick=()=>openProjectSettings('instructions').catch(report)
$('#projectOptions').append(icon('down',14))
function toggleCurrentProject(){
  if(state?.listed)openProjectMenuAt(state.projects.find(p=>p.root===root),projectTab)
}
projectTab.onclick=e=>{
  if(state?.listed)return toggleCurrentProject()
  hideProjectMenu()
  ensureProjectTaskTab()
}
projectTab.onkeydown=e=>{
  if(e.key!=='ArrowDown'||!state?.listed)return
  e.preventDefault()
  e.stopPropagation()
  toggleCurrentProject()
}
function showProjectMenu(project, anchor, x, y) {
  menuAnchor = anchor;
  anchor.setAttribute('aria-expanded','true')
  const entries=[]
  const add=(name,glyph,handle,cls='',badge='')=>{
    const button=btn(name,async()=>{hideProjectMenu(true);await handle()},cls)
    button.prepend(icon(glyph,16))
    if(badge)button.append(el('span',String(badge),'projectMenuBadge'))
    entries.push(button)
  }
  const target=project.root
  const archivedCount = state?.archivedCounts?.[target] || 0
  add('项目设置','settings',()=>openProjectSettings('instructions',target))
  add('已归档任务','archiveRun',()=>openArchivedTasksModal(target),'',archivedCount > 0 ? archivedCount : '')
  add('清理旧任务','clean',()=>openCleanupTasksModal(target))
  if(!remoteMode&&window.fugueDesktop?.openProjectFolder)
    add('打开项目文件夹','project',()=>window.fugueDesktop.openProjectFolder(target))
  add(project.pinned?'取消置顶':'置顶项目','pin',()=>projectAction(target,'pin',{pinned:!project.pinned}))
  add('从列表移除','trash',async()=>{
    if(confirm('从列表移除「'+projectLabel(target)+'」？项目文件和任务记录将保留。'))
      await projectAction(target,'remove')
  },'removeProject')
  projectMenu.replaceChildren(...entries);
  projectMenu.hidden = false;
  projectMenu.style.left =
    Math.max(8, Math.min(x, innerWidth - projectMenu.offsetWidth - 8)) + "px";
  projectMenu.style.top =
    Math.max(8, Math.min(y, innerHeight - projectMenu.offsetHeight - 8)) + "px";
  entries[0].focus();
}
projectMenu.onkeydown = (e) => {
  if (e.key === "Escape") {
    e.stopPropagation();
    hideProjectMenu(true);
  }
  if (["ArrowDown", "ArrowUp"].includes(e.key)) {
    e.preventDefault();
    const entries = [...projectMenu.children],
      offset = e.key === "ArrowDown" ? 1 : -1;
    entries[
      (entries.indexOf(document.activeElement) + offset + entries.length) %
        entries.length
    ].focus();
  }
};
document.addEventListener("pointerdown", (e) => {
  if (!projectMenu.contains(e.target)&&!menuAnchor?.contains(e.target)) hideProjectMenu();
});
function renderWelcomeHome() {
  if (!state) return;
  const firstTime = !(state.projects && state.projects.length);
  const gEl = $("#welcomeGreeting");
  const sEl = $("#welcomeSub");
  if (gEl) gEl.textContent = firstTime ? "从一个项目开始" : "打开项目";
  if (sEl) sEl.textContent = "选择已有文件夹，或从空白项目开始";
  for (const holder of document.querySelectorAll("#emptyWorkspace .welcomeCardIcon")) {
    if (!holder.childElementCount && holder.dataset.icon) {
      holder.append(icon(holder.dataset.icon, 19));
    }
  }
  const strip = $("#welcomeCliStrip");
  if (!strip) return;
  strip.replaceChildren();
  const ready = (state.availableAgents || []).slice(0, 5);
  if (ready.length) {
    for (const id of ready) {
      const pill = el("span", "", "welcomeCliPill");
      pill.append(mark(id), el("span", accountLabel(id)), el("i", "", "welcomeCliDot"));
      strip.append(pill);
    }
  } else {
    strip.append(el("span", "暂未检测到可用 CLI", "welcomeCliMuted"));
  }
  const manage = btn(ready.length ? "管理账号 ›" : "前往配置 ›", () => agentHealth(), "welcomeCliLink");
  manage.type = "button";
  strip.append(manage);
}
function openRoutinesModal() {
  if (!state) return;
  const groups = state.allRoutines || [];
  const wrap = el("div", "", "routineModalWrap");
  const units = "日一二三四五六";
  const fmtStamp = (t) =>
    t
      ? new Date(t).toLocaleString("zh-CN", {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";
  if (!groups.length) {
    const empty = el("div", "", "routineModalEmpty");
    empty.append(icon("schedule", 22), el("span", "还没有定时任务"), el("small", "可按天或按周自动只读检查项目进度"));
    wrap.append(empty);
  } else {
    for (const grp of groups) {
      const sec = el("section", "", "routineModalGroup");
      const head = el("div", "", "routineModalGroupHead");
      const projBtn = btn("", async () => {
        $("dialog").close();
        if (grp.root !== root) await switchTo(grp.root);
      }, "routineGroupJump", "跳转到项目 " + grp.root);
      projBtn.type = "button";
      projBtn.append(icon("project", 14), el("span", grp.name));
      head.append(projBtn, el("small", `${grp.items.length} 项`));
      sec.append(head);
      for (const item of grp.items) {
        const card = el("div", "", "routineModalItem" + (item.paused ? " paused" : ""));
        const cycle = formatRoutineCycle(item);
        const exhausted = item.unknown || item.count >= item.limit || item.used >= item.budget;
        const statusText = item.running
          ? "巡检中…"
          : item.unknown
            ? "缺少用量读数已暂停"
            : item.count >= item.limit
              ? "已达次数上限"
              : item.used >= item.budget
                ? "预算已用完"
                : item.paused
                  ? `已暂停 · ${cycle}`
                  : `${cycle} · 下次 ${fmtStamp(item.next)}`;
        const budgetText = item.token
          ? `${item.count}/${item.limit} 次 · ${item.used.toLocaleString()}/${item.budget.toLocaleString()} tok`
          : `${item.count}/${item.limit} 次 · 本地只读`;
        const info = el("div", "", "routineModalInfo clickable");
        info.title = "点击查看巡检报告";
        info.onclick = () => {
          $("dialog").close();
          routines.openReport(item.id, grp.root);
        };
        info.append(
          el("strong", item.goal),
          el("small", `${statusText} · ${budgetText}`, exhausted ? "warn" : ""),
        );
        const acts = el("div", "", "routineModalActs");
        if (!exhausted) {
          const runNow = btn("", async () => {
            await api("routine", { root: grp.root, op: "now", id: item.id });
            await sync();
            if (wrap.closest('dialog[open]')) openRoutinesModal();
          }, "routineActIcon", "立即检查一次");
          runNow.type = "button";
          runNow.disabled = !!item.running;
          runNow.append(icon("refresh", 14));
          acts.append(runNow);
        }
        const editBtn = btn("", () => {
          $("dialog").close();
          routines.edit(item, grp.root);
        }, "routineActIcon", "编辑巡检");
        editBtn.type = "button";
        editBtn.append(icon("edit", 14));
        acts.append(editBtn);
        if (exhausted) {
          const renew = btn("续期重置", async () => {
            await api("routine", { root: grp.root, op: "renew", id: item.id });
            await sync();
            openRoutinesModal();
          }, "routineActPill primary");
          renew.type = "button";
          renew.title = "清空本周期计数与预算并恢复巡检（保留历史报告）";
          acts.append(renew);
        } else {
          const toggle = btn(item.paused ? "恢复" : "暂停", async () => {
            await api("routine", {
              root: grp.root,
              op: item.paused ? "resume" : "pause",
              id: item.id,
            });
            await sync();
            openRoutinesModal();
          }, "routineActPill");
          toggle.type = "button";
          acts.append(toggle);
        }
        const del = btn("", async () => {
          if (!confirm(translate("移除这项检查和本地检查记录？"))) return;
          await api("routine", { root: grp.root, op: "remove", id: item.id });
          await sync();
          if ((state.allRoutines || []).length) openRoutinesModal();
          else $("dialog").close();
        }, "routineActIcon danger", "删除");
        del.type = "button";
        del.append(icon("trash", 14));
        acts.append(del);
        card.append(info, acts);
        sec.append(card);
      }
      wrap.append(sec);
    }
  }
  const createBtn = state.listed
    ? btn("+ 新建定时任务", () => {
        $("dialog").close();
        routines.create("每天 09:00 检查项目进度", false);
      }, "primary")
    : null;
  if (createBtn) createBtn.type = "button";
  const closeBtn = btn("关闭", () => $("dialog").close(), "textButton");
  closeBtn.type = "button";
  modal(
    "定时任务管理",
    wrap,
    createBtn ? dialogActions(createBtn, closeBtn) : dialogActions(closeBtn, el("span")),
  );
}
function renderRoutineOverview() {
  const btnEl = $("#routineOverviewBtn");
  if (!btnEl || !state) return;
  const groups = state.allRoutines || [];
  const all = groups.flatMap((g) => g.items);
  if (!all.length) {
    btnEl.hidden = true;
    return;
  }
  const activeCount = all.filter((x) => !x.paused && !x.unknown && x.count < x.limit && x.used < x.budget).length;
  const warnCount = all.filter((x) => x.unknown || x.count >= x.limit || x.used >= x.budget || x.failures >= 2).length;
  btnEl.hidden = false;
  btnEl.replaceChildren(
    icon("schedule", 17),
    el("span", "定时任务"),
    ...(warnCount ? [el("i", "", "routineWarnDot")] : []),
  );
  btnEl.title = `定时任务 · ${activeCount} 项活跃，共 ${all.length} 项`;
  btnEl.onclick = () => openRoutinesModal();
}
const expandedProjects=new Set(), allRecent=new Set()
let lastSideRoot, searchDelay
$('#projectActions').append(icon('plus',16))
$('#projectSearch').append(icon('searchLog',16),el('span','搜索'),el('kbd',/Mac/i.test(navigator.platform)?'⌘ K':'Ctrl K','sideKbd'))
$('#sideNew').onclick=()=>(starter?.computer?control.load():startTask()).catch(report)
// Only completions during this session should draw attention on the sidebar.
const sidebarStarted=Date.now(), viewedCompletions=new Map()
function markViewed(project,r){
  if(r?.updated>=sidebarStarted && ['completed','merged'].includes(r.status))
    viewedCompletions.set(JSON.stringify([project,r.id]),r.updated)
}
function taskHasDraft(projectDir, runId) {
  if (!projectDir || !runId) return false
  const d = drawerDrafts.get(JSON.stringify([projectDir, runId]))
  if (!d) return false
  return !!(
    d.text?.trim() ||
    d.files?.length ||
    d.refs?.length ||
    d.taskSources?.length ||
    d.sources?.length ||
    d.skills?.length ||
    d.handoff
  )
}
function paintRecent(item){
  const current=item.dataset.run===selected&&item.dataset.project===root&&activeWorkTab===selected
  if(current)item.setAttribute('aria-current','page')
  else item.removeAttribute('aria-current')
  const hasDraft=taskHasDraft(item.dataset.project,item.dataset.run)
  item.classList.toggle('hasDraft',hasDraft)
  const draftMark=item.querySelector('.recentDraftMark')
  const ageEl=item.querySelector('.recentAge')
  if(draftMark)draftMark.hidden=!hasDraft
  if(ageEl)ageEl.hidden=hasDraft||!ageEl.dataset.age
  const stamp=Number(item.dataset.finished)
  if(!stamp)return
  const key=JSON.stringify([item.dataset.project,item.dataset.run])
  if(current&&!document.hidden)viewedCompletions.set(key,stamp)
  const marker=item.querySelector('i')
  if(viewedCompletions.get(key)===stamp)marker.replaceChildren()
  else if(!marker.firstChild)marker.append(icon('taskDone',15))
}
function paintRecentSelection(){
  if(!document.hidden&&selected&&activeWorkTab===selected)
    markViewed(root,state?.runs?.find(r=>r.id===selected))
  for(const item of document.querySelectorAll('#projectList .recentTask[data-run]'))paintRecent(item)
}
function paintRecentDrafts(){
  for(const item of document.querySelectorAll('#projectList .recentTask[data-run]'))paintRecent(item)
}
document.addEventListener('visibilitychange',paintRecentSelection)
function recentStatusRank(r){
  if(['needs_approval','review_ready','failed','blocked','interrupted'].includes(r.status))return 0
  if(['running','starting'].includes(r.status))return 1
  if(r.quotaWait)return 2
  return 3
}
function recentHintText(r){
  if(r.quotaWait)return '等待额度'
  if(r.status==='needs_approval')return '需审批'
  if(r.status==='review_ready')return r.hasChanges===false?'待确认':'待合并'
  if(r.status==='running'||r.status==='starting')return '运行中'
  if(r.status==='failed')return '失败'
  if(r.status==='blocked')return '受阻'
  if(r.status==='interrupted')return '已暂停'
  return ''
}
function formatShortAge(ts) {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - Number(ts));
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}
async function deleteTaskRun(r, { skipConfirm = false } = {}) {
  const title = readable(r.title || '未命名任务').trim();
  if (!skipConfirm && !(await confirmArchive(`彻底删除任务「${title}」？将同时清理关联工作区与历史记录，无法恢复。`, '删除任务', '彻底删除'))) {
    return false;
  }
  try {
    await api('action', { root: r.root, id: r.id, action: 'delete' });
    if (selected === r.id && root === r.root) {
      lastTaskTab = null;
      switchWorkTab('console');
    }
    projectKey = null;
    await sync();
    renderProjects();
    report('已彻底删除任务');
    return true;
  } catch (err) {
    report(err);
    return false;
  }
}
async function openArchivedTasksModal(targetRoot = root) {
  if (!targetRoot) return;
  const projName = projectLabel(targetRoot);
  const wrap = el('div', '', 'archivedModalWrap');
  const bar = el('div', '', 'archivedModalBar');
  const searchWrap = el('div', '', 'archivedSearchBox');
  searchWrap.append(icon('searchLog', 14));
  const searchInput = el('input', '', 'archivedSearchInput');
  searchInput.type = 'search';
  searchInput.placeholder = '搜索已归档任务…';
  searchInput.setAttribute('aria-label', '搜索已归档任务');
  searchWrap.append(searchInput);
  const clearAllBtn = btn('清空全部', async () => {
    if (!rows.length) return;
    if (!confirm(`彻底清空「${projName}」的全部 ${rows.length} 条已归档任务？磁盘历史记录将被删除，项目源码不受影响。`)) return;
    clearAllBtn.disabled = true;
    try {
      const res = await api('project-tasks-cleanup', { target: targetRoot, mode: 'clear-archived' });
      projectKey = null;
      await sync();
      renderProjects();
      await reload();
      report(res?.count ? `已彻底清空 ${res.count} 条已归档任务` : '没有可清空的已归档任务');
    } catch (err) {
      report(err);
    } finally {
      if (clearAllBtn.isConnected) clearAllBtn.disabled = !rows.length;
    }
  }, 'textButton dangerText archivedClearBtn');
  clearAllBtn.type = 'button';
  bar.append(searchWrap, clearAllBtn);
  const listEl = el('div', '', 'archivedModalList');
  wrap.append(bar, listEl);

  let rows = [];
  let loading = true;

  const paintList = () => {
    listEl.replaceChildren();
    clearAllBtn.disabled = loading || !rows.length;
    if (loading) {
      listEl.append(el('div', '正在加载已归档任务…', 'archivedModalEmpty'));
      return;
    }
    const q = searchInput.value.trim().toLocaleLowerCase();
    const filtered = q
      ? rows.filter((r) => readable(r.title || '').toLocaleLowerCase().includes(q) || String(r.model || r.agent || '').toLocaleLowerCase().includes(q))
      : rows;
    if (!filtered.length) {
      const empty = el('div', '', 'archivedModalEmpty');
      empty.append(
        icon('archiveRun', 22),
        el('span', q ? '没有匹配的已归档任务' : '暂无已归档任务'),
        el('small', q ? '请尝试更换搜索关键词' : '在侧栏点击任务右侧的归档按钮后，任务会收纳到这里'),
      );
      listEl.append(empty);
      return;
    }
    for (const r of filtered) {
      const card = el('div', '', 'archivedModalItem');
      const title = readable(r.title || '未命名任务').trim();
      const statusText = r.status === 'merged' ? '已合入' : r.status === 'completed' ? '已交付' : '已废弃';
      const age = formatShortAge(r.archivedAt || r.updated);
      const metaParts = [statusText];
      if (r.agent) metaParts.push(accountLabel(r.agent));
      if (age) metaParts.push(age + ' 前');
      const info = el('div', '', 'archivedModalInfo clickable');
      info.title = '点击查看历史详情';
      info.onclick = async () => {
        $('dialog').close();
        if (root !== targetRoot) await switchTo(targetRoot, { skipAutoDraft: true });
        if (root === targetRoot) await openRun(r.id);
      };
      info.append(el('strong', title), el('small', metaParts.join(' · ')));
      const acts = el('div', '', 'archivedModalActs');
      if (r.canRestore) {
        const restoreBtn = btn('', async () => {
          restoreBtn.disabled = true;
          try {
            await api('action', { root: targetRoot, id: r.id, action: 'unarchive' });
            projectKey = null;
            await sync();
            renderProjects();
            await reload();
            report('已恢复到项目侧栏');
          } catch (err) {
            report(err);
            if (restoreBtn.isConnected) restoreBtn.disabled = false;
          }
        }, 'routineActIcon', '取消归档并恢复到侧栏');
        restoreBtn.type = 'button';
        restoreBtn.append(icon('undoAll', 14));
        acts.append(restoreBtn);
      }
      const delBtn = btn('', async () => {
        if (!confirm(`彻底删除「${title}」？磁盘记录将被移除，无法恢复。`)) return;
        delBtn.disabled = true;
        try {
          await api('action', { root: targetRoot, id: r.id, action: 'delete' });
          if (selected === r.id && root === targetRoot) {
            selected = null;
            lastTaskTab = null;
          }
          projectKey = null;
          await sync();
          renderProjects();
          await reload();
          report('已彻底删除任务');
        } catch (err) {
          report(err);
          if (delBtn.isConnected) delBtn.disabled = false;
        }
      }, 'routineActIcon danger', '彻底删除');
      delBtn.type = 'button';
      delBtn.append(icon('trash', 14));
      acts.append(delBtn);
      card.append(info, acts);
      listEl.append(card);
    }
  };

  async function reload() {
    loading = true;
    paintList();
    try {
      const res = await api('sidebar-tasks', { root: targetRoot, archived: true });
      rows = res?.rows || [];
    } catch (err) {
      report(err);
      rows = [];
    } finally {
      loading = false;
      paintList();
    }
  }

  searchInput.oninput = paintList;
  const closeBtn = btn('关闭', () => $('dialog').close(), 'textButton');
  closeBtn.type = 'button';
  modal(`已归档任务 · ${projName}`, wrap, dialogActions(closeBtn, el('span')));
  reload();
}
async function openCleanupTasksModal(targetRoot = root) {
  if (!targetRoot) return;
  const projName = projectLabel(targetRoot);
  const wrap = el('div', '', 'cleanupModalWrap');
  wrap.append(el('p', '选择清理方式，项目源码与已保存的记忆说明均不受影响。', 'cleanupModalDesc'));

  const runCleanup = async (mode, confirmMsg, successLabel) => {
    if (confirmMsg && !confirm(confirmMsg)) return;
    try {
      const res = await api('project-tasks-cleanup', { target: targetRoot, mode });
      if (targetRoot === root && selected && mode !== 'archive-done') {
        selected = null;
        lastTaskTab = null;
      }
      projectKey = null;
      await sync();
      renderProjects();
      $('dialog').close();
      if (targetRoot === root && !selected) ensureProjectTaskTab();
      report(res?.count ? `${successLabel}（共 ${res.count} 项）` : '没有符合条件的旧任务');
    } catch (err) {
      report(err);
    }
  };

  const makeCard = (glyph, title, desc, btnLabel, cls, handler) => {
    const card = el('div', '', 'cleanupOptionCard');
    const iconBox = el('span', '', 'cleanupOptionIcon');
    iconBox.append(icon(glyph, 17));
    const copy = el('div', '', 'cleanupOptionCopy');
    copy.append(el('strong', title), el('small', desc));
    const act = btn(btnLabel, handler, cls);
    act.type = 'button';
    card.append(iconBox, copy, act);
    return card;
  };

  const archivedCount = state?.archivedCounts?.[targetRoot] || 0;
  wrap.append(
    makeCard(
      'archiveRun',
      '一键归档全部已完成任务',
      '将已完成/已合入任务移入「已归档」，侧栏立刻清爽，随时可查看或恢复。',
      '全部归档',
      'routineActPill',
      () => runCleanup('archive-done', '', '已归档全部已完成任务'),
    ),
    makeCard(
      'clean',
      '彻底清空非活跃旧任务',
      '物理删除已完成、失败、中断及已归档的历史记录与孤立工作区；安全保留运行中、待审批、待合并与等待额度的任务。',
      '清空旧任务',
      'routineActPill danger',
      () => runCleanup(
        'clear-inactive',
        `彻底删除「${projName}」所有非活跃旧任务（含已完成、失败、中断与已归档）？运行中与待处理的任务将保留，此操作不可撤销。`,
        '已彻底清空旧任务',
      ),
    ),
    makeCard(
      'trash',
      archivedCount ? `清空已归档任务（${archivedCount} 项）` : '清空已归档任务',
      '物理删除「已归档」里的历史任务记录，释放磁盘空间，不影响当前活跃任务。',
      '清空归档',
      'routineActPill',
      () => runCleanup(
        'clear-archived',
        `彻底清空「${projName}」的全部已归档任务？此操作不可撤销。`,
        '已清空已归档任务',
      ),
    ),
  );

  const resetLink = btn('重置项目全部记录…', async () => {
    if (!confirm(`清空「${projName}」的全部任务记录、草稿与清单？需先停止所有运行中任务，此操作无法撤销，项目源码保留。`)) return;
    try {
      await projectAction(targetRoot, 'reset');
      $('dialog').close();
    } catch (err) {
      report(err);
    }
  }, 'textButton dangerText cleanupResetLink');
  resetLink.type = 'button';
  const closeBtn = btn('取消', () => $('dialog').close(), 'textButton');
  closeBtn.type = 'button';
  modal(`清理旧任务 · ${projName}`, wrap, dialogActions(resetLink, closeBtn));
}
async function archiveOrStopTask(r) {
  const isLive = ['running', 'starting'].includes(r.status);
  const isDelivered = ['merged', 'completed'].includes(r.status);
  if (isLive) {
    try {
      await api('action', { root: r.root, id: r.id, action: 'stop' });
      await sync();
      report('已请求停止任务');
    } catch (err) { report(err); }
    return;
  }
  if (!isDelivered && !(await confirmArchive('归档此任务并清理未合并的隔离工作区？'))) return;
  try {
    await api('action', { root: r.root, id: r.id, action: 'archive' });
    if (selected === r.id && root === r.root) {
      lastTaskTab = null;
      switchWorkTab('console');
    }
    projectKey = null;
    await sync();
    renderProjects();
    report('任务已归档，可在项目菜单「已归档任务」中查看或恢复');
  } catch (err) { report(err); }
}
function recentButton(r){
  const title=readable(r.title||'未命名任务').trim()
  const hint=recentHintText(r)
  const age=formatShortAge(r.updated||r.created)
  const label=[title, r.quotaWait?waitLabel(r):hint||runLabel(r), age?age+' 前':''].filter(Boolean).join(' · ')
  const row=el('div','','recentTaskRow')
  row.dataset.status=r.quotaWait?'waiting':r.status
  const item=btn('',async()=>{
    if(root!==r.root)await switchTo(r.root,{skipAutoDraft:true})
    if(root!==r.root)return
    if(compactSidebar.matches)setSidebar(false)
    preferences(false)
    await openRun(r.id)
  },'recentTask',label)
  item.setAttribute('aria-label',label)
  item.dataset.project=r.root
  item.dataset.run=r.id
  item.dataset.status=r.quotaWait?'waiting':r.status
  if(['completed','merged'].includes(r.status)&&r.updated>=sidebarStarted)item.dataset.finished=r.updated
  const mark=el('i')
  if(r.quotaWait)mark.append(icon('clock',13))
  item.append(mark,el('span',title))
  const draftMark=el('span','','recentDraftMark')
  draftMark.title='有未发送的草稿'
  draftMark.setAttribute('aria-label','有未发送的草稿')
  draftMark.hidden=true
  draftMark.append(icon('edit',12))
  item.append(draftMark)
  if(age){
    const ageNode=el('time',age,'recentAge')
    ageNode.dataset.age=age
    item.append(ageNode)
  }
  item.onmouseenter = () => prefetchRunDetail(r.root, r.id)
  item.oncontextmenu = (e) => {
    e.preventDefault()
    e.stopPropagation()
    showTaskContextMenu(r, item, e.clientX, e.clientY)
  }
  item.onkeydown = (e) => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      const b = item.getBoundingClientRect()
      showTaskContextMenu(r, item, b.left + 12, b.bottom + 2)
    }
  }
  const isLive = ['running', 'starting'].includes(r.status)
  const actions = el('div', '', 'recentTaskActions')
  if (!isLive) {
    const archive = btn('', async (e) => {
      e.stopPropagation()
      if (archive.disabled) return
      archive.disabled = true
      try { await archiveOrStopTask(r) } finally { if (archive.isConnected) archive.disabled = false }
    }, 'recentTaskAction', '归档任务')
    archive.setAttribute('aria-label', '归档任务 · ' + title)
    archive.append(icon('archiveRun', 13))
    actions.append(archive)
  }
  const moreBtn = btn('', (e) => {
    e.stopPropagation()
    const b = moreBtn.getBoundingClientRect()
    showTaskContextMenu(r, moreBtn, b.left, b.bottom + 4)
  }, 'recentTaskAction recentTaskMore', '更多操作')
  moreBtn.setAttribute('aria-label', '更多操作 · ' + title)
  moreBtn.append(icon('moreVert', 13))
  actions.append(moreBtn)
  paintRecent(item)
  row.append(item, actions)
  return row
}
const taskContextMenu = el('div', '', 'menu');
taskContextMenu.id = 'taskContextMenu';
taskContextMenu.hidden = true;
document.body.append(taskContextMenu);
function hideTaskContextMenu() {
  taskContextMenu.hidden = true;
}
function showTaskContextMenu(r, anchor, x, y) {
  hideProjectMenu();
  hideDockHover();
  const entries = [];
  const addItem = (name, glyph, handle, cls = '') => {
    const b = btn(name, async () => {
      hideTaskContextMenu();
      await handle();
    }, cls);
    b.prepend(icon(glyph, 15));
    entries.push(b);
  };
  const isLive = ['running', 'starting'].includes(r.status);
  const draft=draftTaskTabs.get(r.id)
  if(draft){
    if(!draft.planning)addItem('丢弃草稿','trash',()=>{
      if(activeWorkTab===r.id)saveCurrentComposerDraft()
      if(!emptyTaskDraft(draft)&&!confirm('丢弃这份任务草稿和附件？'))return
      draftTaskTabs.delete(r.id)
      if(activeWorkTab===r.id)switchWorkTab('console')
      else paintWorkTabs()
    },'removeProject')
    else addItem('回到主 Agent','sparkle',()=>switchWorkTab('console'))
  }else if(planningJobs.get(r.root)?.id===r.id){
    addItem('回到主 Agent','sparkle',()=>switchWorkTab('console'))
  }else{
    const pinned=taskPins(r.root).includes(r.id)
    addItem(pinned?'取消固定':'固定到顶部','pin',()=>{
      const ids=taskPins(r.root)
      saveTaskPins(r.root,pinned?ids.filter(id=>id!==r.id):[r.id,...ids])
      paintWorkTabs()
    })
    if(isLive){
      addItem('停止任务','stop',()=>archiveOrStopTask(r),'removeProject')
    }else{
      addItem('归档任务','archiveRun',()=>archiveOrStopTask(r))
      addItem('删除任务','trash',()=>deleteTaskRun(r),'removeProject')
    }
  }
  taskContextMenu.replaceChildren(...entries);
  taskContextMenu.hidden = false;
  taskContextMenu.style.left = Math.max(8, Math.min(x, innerWidth - taskContextMenu.offsetWidth - 8)) + 'px';
  taskContextMenu.style.top = Math.max(8, Math.min(y, innerHeight - taskContextMenu.offsetHeight - 8)) + 'px';
  entries[0]?.focus();
}
document.addEventListener('pointerdown', (e) => {
  if (!taskContextMenu.hidden && !taskContextMenu.contains(e.target)) hideTaskContextMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !taskContextMenu.hidden) {
    hideTaskContextMenu();
    e.stopPropagation();
  }
});
async function recentFor(host,p){
  const all=allRecent.has(p)
  const {rows:rawRows}=await api('sidebar-tasks',{root:p,all})
  if(!host.isConnected)return
  const rows=[...(rawRows||[])].sort((a,b)=>recentStatusRank(a)-recentStatusRank(b)||(b.updated||0)-(a.updated||0))
  const activeCount=rows.filter(r=>recentStatusRank(r)<3).length
  const visibleCount=all?rows.length:Math.max(6,activeCount+2)
  for(const r of rows.slice(0,visibleCount))host.append(recentButton(r))
  if(rows.length>visibleCount||all&&rows.length>6)host.append(btn(all?'收起':`展开其余 ${rows.length-visibleCount} 项`,()=>{
    if(all)allRecent.delete(p)
    else allRecent.add(p)
    projectKey=null
    renderProjects()
  },'moreRecent'))
}
function renderProjects() {
  if (!state) return;
  if(lastSideRoot!==root){
    expandedProjects.delete(lastSideRoot)
    expandedProjects.add(root)
    lastSideRoot=root
  }
  const query = "";
  const pending = new Map(),
    live = new Set(),
    routineCounts = new Map();
  for (const r of state.global) {
    if(r.quotaWait)continue
    if (r.status === "running") live.add(r.root);
    else {
      const group = pending.get(r.root) || { total: 0, counts: {}, urgent: false };
      const label = runLabel(r) || "需处理";
      group.total++;
      group.counts[label] = (group.counts[label] || 0) + 1;
      if (["failed", "blocked", "interrupted"].includes(r.status)) group.urgent = true;
      pending.set(r.root, group);
    }
  }
  for (const g of state.allRoutines || []) {
    const active = g.items.filter((x) => !x.paused).length;
    if (g.items.length) routineCounts.set(g.root, { total: g.items.length, active });
  }
  const signature = JSON.stringify([
    root,
    state.projects,
    state.archivedCounts,
    state.listed,state.plan?.revision,
    state.globalRecent?.map(r=>[r.root,r.id,r.status,r.title,r.goalTitle,r.updated,r.quotaWait?.next,r.quotaWait?.reason]),
    query,
    [...pending],
    [...live],
    [...routineCounts],
  ]);
  if (projectKey === signature) return;
  projectKey = signature;
  hideProjectMenu();
  const matches = [...state.projects]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned))
    .filter((p) => (p.root+' '+(p.name||'')).toLocaleLowerCase().includes(query));
  const list = $("#projectList");

  const newTask=$('#sideNew')
  newTask.replaceChildren(icon('hub',17),el('span','总览'))
  clearTimeout(searchDelay)
  list.replaceChildren();
  const pinned=!query&&matches.some(p=>p.pinned)
  $('.projectsHead h2').textContent=document.documentElement.lang==='en'?(pinned?'Pinned':'Projects'):(pinned?'置顶':'项目')
  for (const [index, project] of matches.entries()) {
    const p = project.root,
      name = project.name||projectLabel(p);
    if(pinned&&index>0&&matches[index-1].pinned&&!project.pinned)list.append(el('h2',document.documentElement.lang==='en'?'Projects':'项目','projectGroupName'))
    const expanded=expandedProjects.has(p)
    const b = btn("", () => {
      if(p===root&&$('.workArea').hasAttribute('aria-busy'))return switchTo(p)
      if(!query&&p===root&&!starter&&activeWorkTab!=='console'){
        if(activeWorkTab==='project-settings')leaveProjectSettings()
        else {
          if(expanded)expandedProjects.delete(p)
          else expandedProjects.add(p)
          const focused=b.matches(':focus-visible')
          projectKey=null
          renderProjects()
          if(focused)list.querySelector('.projectRow[aria-current]')?.focus({preventScroll:true})
        }
        if(compactSidebar.matches)setSidebar(false)
        return
      }
      if(!query && p===root && !starter){
        if(expanded)expandedProjects.delete(p)
        else expandedProjects.add(p)
        const focused=b.matches(':focus-visible')
        projectKey=null
        renderProjects()
        if(focused)list.querySelector('.projectRow[aria-current]')?.focus({preventScroll:true})
        return
      }
      if(query)toggleProjectSearch(false)
      if(p===root){
        if(starter&&!expanded){expandedProjects.add(p);projectKey=null;renderProjects()}
        usage.close()
        preferences(false)
        switchWorkTab('console')
        if(compactSidebar.matches)setSidebar(false)
        return
      }
      return switchTo(p)
    }, "projectRow", p);
    if(!query)b.setAttribute("aria-expanded",String(expanded))
    const folderIcon=icon(project.pinned?'pin':query||expanded?'project':'projectClosed',16)
    if(project.pinned)folderIcon.classList.add('projectPin')
    folderIcon.onclick=event=>{
      if(query||p!==root||starter)return
      event.stopPropagation()
      if(expanded)expandedProjects.delete(p)
      else expandedProjects.add(p)
      projectKey=null
      renderProjects()
    }
    b.append(folderIcon)
    b.append(el("span", name, "projectLabel"));
    const sideAdd=el('button','','sideProjectAddBtn')
    sideAdd.type='button'
    sideAdd.title='新建独立任务' + (p===root&&!starter&&$('#auxAside').hidden?' (Ctrl+T)':'')
    sideAdd.setAttribute('aria-label',`在 ${name} 新建独立任务`)
    sideAdd.append(icon('plus',13))
    sideAdd.onclick=e=>{
      e.stopPropagation()
      openNewTaskTab(p).catch(report)
    }
    if (p === root) b.setAttribute("aria-current", "true");
    const signals = el("span", "", "projectSignals");
    const status = [];
    if (live.has(p)) {
      signals.append(el("i", "", "projectDot"));
      status.push("运行中");
    }
    const rc = routineCounts.get(p);
    if (rc) {
      const pill = el("span", "", "projectRoutineBadge" + (rc.active ? "" : " paused"));
      pill.append(icon("schedule", 14), String(rc.active || rc.total));
      status.push(rc.active ? `${rc.active} 项活跃定时任务` : `${rc.total} 项定时任务已暂停`);
      signals.append(pill);
    }
    const attention = pending.get(p);
    if (attention && !expanded) {
      const count = el("span", attention.total > 99 ? "99+" : attention.total, "projectPending");
      if (attention.urgent) count.classList.add("urgent");
      status.push(...Object.entries(attention.counts).map(([label, n]) => `${n} 项${label}`));
      signals.append(count);
    }
    if (status.length) {
      signals.setAttribute("aria-hidden", "true");
      b.append(signals);
      b.title = [p, ...status].join(" · ");
      b.setAttribute("aria-label", [name, ...status].join("，"));
    }
    b.draggable = !query;
    b.oncontextmenu = (e) => {
      e.preventDefault();
      const bounds = b.getBoundingClientRect();
      showProjectMenu(
        project,
        b,
        e.clientX || bounds.left,
        e.clientY || bounds.bottom,
      );
    };
    b.onkeydown = (e) => {
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        const bounds = b.getBoundingClientRect();
        showProjectMenu(project, b, bounds.left, bounds.bottom);
      }
    };
    b.ondragstart = (e) => {
      dragged = project;
      e.dataTransfer.setData("text/plain", p);
      e.dataTransfer.effectAllowed = "move";
      b.classList.add("dragged");
    };
    b.ondragend = () => {
      dragged = null;
      b.classList.remove("dragged");
      list
        .querySelectorAll("[data-drop]")
        .forEach((row) => delete row.dataset.drop);
    };
    function canDrop() {
      return (
        dragged &&
        dragged.root !== p &&
        dragged.pinned === project.pinned &&
        !query
      );
    }
    function lower(e) {
      const r = b.getBoundingClientRect();
      return e.clientY > r.top + r.height / 2;
    }
    b.ondragover = (e) => {
      if (canDrop()) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        b.dataset.drop = lower(e) ? "after" : "before";
      }
    };
    b.ondragleave = () => delete b.dataset.drop;
    b.ondrop = (e) => {
      if (!canDrop()) return;
      e.preventDefault();
      delete b.dataset.drop;
      const next = matches[index + 1];
      const before = !lower(e)
        ? p
        : next?.pinned === project.pinned
          ? next.root
          : undefined;
      projectAction(dragged.root, "move", { before }).catch(report);
    };
    const group=el('div','','sideGroup')
    const line=el('div','','sideProject')
    const more=btn('',()=>openProjectMenuAt(project,more),'projectMore','项目操作 · '+name)
    more.setAttribute('aria-label',more.title)
    more.setAttribute('aria-expanded','false')
    more.append(icon('more',17))
    line.append(b,sideAdd,more)
    group.append(line)
    list.append(group)
    if(expanded){
      const host=el('div','','sideRecents')
      group.append(host)
      recentFor(host,p).catch(report)
    }
  }
  if (!matches.length)
    list.append(el("p", "暂无项目", "projectEmpty"));
}
let quickSearchModal
function getQuickSearch() {
  if (!quickSearchModal) {
    quickSearchModal = createQuickSearch({
      dialog: $("#quickSearchDialog"),
      el,
      icon,
      api,
      getState: () => state,
      getRoot: () => root,
      projectLabel,
      ensureProjectFiles,
      runTabState,
      readable,
      onSelectProject: async (p) => {
        if (p === root) {
          usage.close()
          preferences(false)
          showPlanningHome()
        } else {
          await switchTo(p)
        }
        if (compactSidebar.matches) setSidebar(false)
      },
      onSelectTask: async (targetRoot, runId) => {
        usage.close()
        preferences(false)
        if (targetRoot && targetRoot !== root) await switchTo(targetRoot)
        if (root !== targetRoot) return
        if (compactSidebar.matches) setSidebar(false)
        await openRun(runId)
      },
      onSelectDiscussion: async (hit) => {
        usage.close()
        preferences(false)
        if (compactSidebar.matches) setSidebar(false)
        await discussion.view(hit.source, undefined, hit.index)
      },
      onSelectOverview: async (hit) => {
        usage.close()
        preferences(false)
        if (compactSidebar.matches) setSidebar(false)
        if (!starter?.computer) await startTask()
        if (starter?.computer) await control.load({ source: hit.source, index: hit.index })
      },
      onSelectFile: async (file, targetRoot) => {
        usage.close()
        preferences(false)
        if (targetRoot && targetRoot !== root) await switchTo(targetRoot)
        switchSideTab('files')
        await docs.open(file, null, targetRoot || root)
      },
      onSelectMemory: async (m) => {
        usage.close()
        preferences(false)
        if (m.root && m.root !== root) await switchTo(m.root)
        if (m.runId) {
          await openRun(m.runId)
        } else {
          await openProjectSettings('memory')
        }
      },
      onQuickAction: async (action) => {
        if (action === 'newTask') await openNewTaskTab(root)
        else if (action === 'overview') await (starter?.computer ? control.load() : startTask())
        else if (action === 'activity') showActivity()
        else if (action === 'newProject') createProjectDialog()
        else if (action === 'projectSettings') await openProjectSettings('instructions')
        else if (action === 'usage') await agentHealth()
        else if (action === 'env') {
          if (!starter?.computer) await startTask()
          if (starter?.computer) {
            $("#quick").value = "检查开发环境"
            updateSend()
            submitQuick()
          }
        }
        else if (action === 'settings') preferences(true)
      },
    })
  }
  return quickSearchModal
}
function toggleProjectSearch(open) {
  $("#projectSearch").setAttribute("aria-expanded", String(!!open))
  const qs = getQuickSearch()
  if (open) qs.open()
  else qs.close()
}
$("#projectSearch").onclick = () =>
  toggleProjectSearch(!quickSearchModal?.isOpen())
$("#emptyOpen").onclick = () => openProject().catch(report)
$("#emptyCreate").onclick = createProjectDialog
$("#projectActions").onclick = createProjectDialog
function projectLabel(dir){
  return state?.projects.find(p=>p.root===dir)?.name||dir.split(/[\\/]/).at(-1)
}
function createProjectDialog(seed){
  const seedItem=seed&&typeof seed==='object'&&!('target' in seed)?seed:null
  const form=el('form','','projectCreator')
  const name=el('input')
  name.placeholder='输入名称，或从文件夹自动填写'
  name.maxLength=100
  name.autocomplete='off'
  if(seedItem?.question)name.value=String(seedItem.question).replace(/[^\w\u4e00-\u9fff -]/g,'').trim().slice(0,32)
  const nameField=labeledField('项目名称',name)
  nameField.querySelector('.inputRow').prepend(icon('project',17))
  const source=el('div','','projectSource')
  const pathField=el('input')
  pathField.placeholder='已有文件夹的绝对路径'
  pathField.setAttribute('aria-label','源文件夹路径')
  pathField.hidden=true
  const selected=el('div','','chosenFolder')
  const pathText=el('span')
  const remove=btn('',()=>pick(''),'clearSource','移除文件夹')
  remove.type='button'
  remove.setAttribute('aria-label','移除文件夹')
  remove.append(icon('close',14))
  selected.append(icon('project',16),pathText,remove)
  const parent=el('input')
  parent.value=state.defaultParent
  parent.setAttribute('aria-label','存放目录')
  const browse=window.fugueDesktop?btn('选择目录',async()=>{
    const dir=await window.fugueDesktop.chooseFolder()
    if(dir)parent.value=dir
  }):null
  if(browse)browse.type='button'
  const location=el('details','','projectLocation')
  location.append(el('summary','更改存放目录'),labeledField('存放目录',parent,browse))
  const submit=el('button','创建项目','primary')
  submit.type='submit'
  let dir='',autoName='',busy=false
  function syncForm(){
    const existing=!!dir
    selected.hidden=!existing
    add.hidden=existing||!pathField.hidden
    location.hidden=existing||!name.value.trim()
    submit.textContent=existing?'打开项目':'创建项目'
    submit.disabled=busy||!name.value.trim()||(!pathField.hidden&&!dir)
    source.classList.toggle('filled',existing)
  }
  function pick(folder){
    dir=folder
    if(!dir){pathField.value='';pathField.hidden=true}
    const next=dir?projectLabel(dir):''
    if(!name.value.trim()||name.value===autoName)name.value=next
    autoName=next
    pathText.textContent=pathText.title=dir
    syncForm()
  }
  const add=btn('添加已有文件夹',async()=>{
    if(window.fugueDesktop){
      const folder=await window.fugueDesktop.chooseFolder()
      if(folder&&form.isConnected)pick(folder)
    }else{
      pathField.hidden=false
      syncForm()
      pathField.focus()
    }
  },'addSource')
  add.type='button'
  add.prepend(icon('plus',15))
  add.id='openProject'
  pathField.oninput=()=>{
    const path=pathField.value.trim()
    if(path)pick(path)
    else {pick('');pathField.hidden=false;syncForm()}
  }
  name.oninput=syncForm
  source.append(add,pathField,selected)
  if(window.fugueDesktop?.filePath)source.ondrop=e=>{
    e.preventDefault()
    const file=e.dataTransfer.files[0]
    if(!e.dataTransfer.items[0]?.webkitGetAsEntry?.()?.isDirectory)return
    const folder=window.fugueDesktop.filePath(file)
    if(folder)pick(folder)
  }
  const folderGroup=el('div','','formField')
  folderGroup.append(el('label','源文件夹'),source)
  const actions=el('div','','modalActions')
  actions.append(submit)
  form.append(nameField,folderGroup,location,actions)
  form.onsubmit=async e=>{
    e.preventDefault()
    if(submit.disabled||busy)return
    const label=name.value.trim(),path=dir
    busy=true
    syncForm()
    try{
      await notebook.flush()
      const next=path?await api('register',{path,name:label}):await api('new-project',{name:label,parent:parent.value.trim()})
      if(!form.isConnected||!$('dialog').open)return
      $('dialog').close()
      if(next.root===root)await sync()
      await chooseStarterTarget(next.root)
      if(seedItem&&root===next.root)await discussion.receive(seedItem)
    }catch(error){report(error)}
    finally{busy=false;syncForm()}
  }
  syncForm()
  modal('创建项目',form)
}
function composerSnapshot(){
  return {taskRefs:[...taskRefs],selectedSkills:[...selectedSkills],composerMode,dismissedSuggestion,files:uploads.items,refs:uploads.refs,
    text:$('#quick').value,provider:$('#provider').value,assignment:composerAssignment,request:quickRequest}
}
function restoreComposer(draft){
  const fallback=projectAssignment()
  composerAssignment=draft?.assignment??fallback
  $('#provider').value=state.agents.includes(draft?.provider)?draft.provider:/^@([\w-]+)/.exec(fallback)?.[1]||state.agents[0]
  $('#quick').value=draft?.text||''
  quickRequest=draft?.request
  dismissedSuggestion=draft?.dismissedSuggestion
  taskRefs=draft?.taskRefs||[]
  selectedSkills=draft?.selectedSkills||[]
  composerMode=draft?.composerMode||''
  uploads.restore(draft?.files,draft?.refs)
  renderTaskRefs()
}
const starterPicker=$('#starterProjects'),starterButton=$('#starterProject')
import {controlHub} from '/control.js'
const control=controlHub({$,el,btn,icon,api,modal,sync,report,current:()=>state,
  onShowActivity:()=>showActivity(),
  onOpenInbox:()=>switchSideTab('inbox',true),
  onInboxChange:()=>dock?.refreshLauncher?.(),
  prose:(text,streaming=false)=>flowView({el,btn,api,modal,report,project:root,overview:true,openDocument:docs.open}).prose(text,undefined,streaming),
  refreshInput:updateSend,historyChanged:refreshHistory,
  async transfer(item,target){
    if(state.hubAccess==='readonly')return report('总览当前为只读，请先切换权限。')
    if(target){
      if(sending||!state.projects.some(p=>p.root===target.root))return
      await switchTo(target.root)
      if(root!==target.root)return
      await discussion.receive(item)
      return
    }
    const list=el('div','','discussionHistory')
    for(const p of state.projects){
      const row=btn(projectLabel(p.root),async()=>{
        if(sending)return
        await switchTo(p.root)
        if(root===p.root)await discussion.receive(item)
      },'textButton',p.root)
      row.prepend(icon('project',16))
      list.append(row)
    }
    if(!state.projects.length)list.append(el('small','请先打开本地项目，再交接任务。'))
    modal('选择交接项目',list)
  },
  pickModel:openUnifiedModelPicker,renderComposerModel,
  onCreateProject:item=>createProjectDialog(item),
  onModelChange:()=>quotaRing?.paint(),
  enter:async (dir,id)=>{await switchTo(dir,{skipAutoDraft:!!id});if(root!==dir)return;if(id)await openRun(id);else if(state.planning)switchWorkTab(state.planning.id)},
  onTheme:theme=>settings.renderTheme(theme),
  active:()=>!!starter?.computer})
$('#computerScope').onclick=()=>{
  if(!starter||starter.computer||sending)return
  if(switchingStarter){
    ++starterSwitchSeq
    ++navigation
    switchAbort?.abort()
    switchAbort=null
    switchingStarter=false
  }
  const draft=composerSnapshot()
  if(draft.text&&starterDrafts.get('@computer')?.text)return report('此计算机已有草稿，请先处理当前内容。')
  if(draft.taskRefs.length||draft.selectedSkills.length||draft.refs.length||draft.files.length)return report('请先移除项目附件、技能和引用。')
  settings.completeGrant(settings.nextGrant(root))
  manualChoices.delete(root)
  plannerChoices.delete(root)
  setDirect(false)
  starter.computer=true
  starter.project='@computer'
  const savedHub=starterDrafts.get('@computer')
  restoreComposer({text:draft.text||savedHub?.text,taskRefs:savedHub?.taskRefs||[]})
  starterDrafts.delete('@computer')
  paintStarter()
  updateSend()
  showComposer(true)
}
async function openProjectMainAgent(targetRoot = root) {
  if (sending) return
  preferences(false)
  usage.close()
  if (!targetRoot) return startTask()
  if (starter && !starter.computer && root === targetRoot && !switchingStarter) {
    await discussion.ensureLoaded?.()
    discussion.home()
    updateSend()
    showComposer(true)
    return
  }
  const seq = ++starterSwitchSeq
  if (targetRoot !== root || !state?.listed) {
    switchingStarter = true
    updateSend()
    try {
      await switchTo(targetRoot, { keepHubProject: true })
    } finally {
      if (seq === starterSwitchSeq) {
        switchingStarter = false
        updateSend()
      }
    }
    return
  }
  if (switchingStarter) {
    ++navigation
    switchAbort?.abort()
    switchAbort = null
    switchingStarter = false
  }
  manualChoices.delete(root)
  plannerChoices.delete(root)
  await planGoal.leave(true)
  if (seq !== starterSwitchSeq) return
  selectedLines = []
  setDirect(false)
  composerMode = ''
  activeWorkTab = 'console'
  selected = null
  showSurface('console')
  starter = { base: starter?.base || composerSnapshot(), project: root, computer: false }
  paintStarter()
  await discussion.ensureLoaded?.()
  if (seq !== starterSwitchSeq) return
  discussion.home()
  updateSend()
  paintWorkTabs()
  if (compactSidebar.matches) setSidebar(false)
  showComposer(true)
}

function ensureProjectTaskTab() {
  if (!state?.listed || starter) return
  if (lastTaskTab && lastTaskTab !== 'project-settings') {
    const stillValid = (state.runs || []).some(r => r.id === lastTaskTab) || draftTaskTabs.has(lastTaskTab) || planningJobs.get(root)?.id === lastTaskTab
    if (stillValid) {
      if (activeWorkTab !== lastTaskTab) switchWorkTab(lastTaskTab)
      return
    }
  }
  const existingDraft = [...draftTaskTabs.values()].find((d) => d.root === root)
  if (existingDraft) {
    switchWorkTab(existingDraft.id)
    return
  }
  switchWorkTab('console')
}

async function openProjectTaskWorkspace(targetRoot = root) {
  if (sending || switchingStarter) return
  preferences(false)
  usage.close()
  if (starter) leaveStarter(true)
  if (targetRoot && targetRoot !== root) {
    await switchTo(targetRoot, { skipAutoDraft: true })
  }
  const attn = (state?.runs || []).find((r) => !r.archived && (r.approval?.nonce || ['needs_approval', 'review_ready', 'blocked', 'failed'].includes(r.status) || r.quotaWait))
  if (attn) {
    await openRun(attn.id)
    return
  }
  const running = (state?.runs || []).find((r) => !r.archived && ['running', 'starting'].includes(r.status))
  if (running) {
    await openRun(running.id)
    return
  }
  ensureProjectTaskTab()
}

function paintStarter(){
  const open=!!starter
  if(document.body.classList.contains('hubView')!==open){
    closeTools()
    dock.setHub(open)
    activeSideTab='new'
    document.body.classList.toggle('hubView',open)
  }
  $('#toolsToggle').disabled=!open&&!state.listed
  $('#consoleStage').classList.toggle('startingTask',open)
  const computer=!!starter?.computer
  const projectHub=open&&!computer
  $('#consoleStage').classList.toggle('computerMode',computer)
  $('#consoleStage').classList.toggle('projectHubMode',projectHub)
  $('#starterTitle').hidden=!computer
  $('#starterTools').hidden=true
  $('#sideNew').toggleAttribute('data-active',open)
  const quickPrefsBtn = $('#quickProjectSettings')
  if (quickPrefsBtn) quickPrefsBtn.hidden = !state?.listed || open
  control.show(computer)
  renderRulesBadge()
  quotaRing?.paint()
  if(open){
    if(computer)renderGreeting($('#starterTitle'))
    $('#computerScope').replaceChildren(icon('monitor',15),el('span','此计算机'))
    $('#computerScope').setAttribute('aria-pressed',String(computer))
    const name=!computer&&state.listed?projectLabel(root):'选择项目'
    starterButton.title=!computer&&state.listed?root:name
    starterButton.replaceChildren(icon('project',15),el('span',name),icon('down',13))
  }else if(starterPicker.matches(':popover-open'))starterPicker.hidePopover()
}
function leaveStarter(done=false){
  if(!starter)return
  const {base,project}=starter
  settings.completeGrant(settings.nextGrant(root))
  manualChoices.delete(project)
  plannerChoices.delete(project)
  if(!done)starterDrafts.set(project,starter.computer?{text:$('#quick').value,taskRefs:taskRefs.filter(r=>r.kind==='project')}:composerSnapshot())
  else starterDrafts.delete(project)
  starter=null
  paintStarter()
  restoreComposer(base)
  setDirect(false)
  $('#consoleTab').setAttribute('aria-selected',String(activeWorkTab==='console'))
  if(!state.listed)$('#inbox').hidden=true
}
async function startTask(draft,chosen=false){
  if(sending||switchingStarter)return
  preferences(false)
  usage.close()
  if(starter){if(!starter.computer&&!$('#quick').value)$('#computerScope').click();showComposer(true);return}
  manualChoices.delete(root)
  plannerChoices.delete(root)
  await planGoal.leave(true)
  if(sending||starter)return
  switchWorkTab('console')
  selectedLines=[]
  paintToolbar()
  closeTools()
  settings.completeGrant(settings.nextGrant(root))
  const saved=starterDrafts.get(root)
  const computer=true
  const key='@computer'
  starter={base:composerSnapshot(),project:key,computer}
  restoreComposer(draft||starterDrafts.get(key))
  starterDrafts.delete(key)
  setDirect(false)
  paintStarter()
  updateSend()
  paintWorkTabs()
  if(compactSidebar.matches)setSidebar(false)
  showComposer(true)
}
async function chooseStarterTarget(target){
  if(!starter)return switchTo(target)
  if(sending||switchingStarter)return
  if(target===root&&state.listed&&!starter.computer)return showComposer(true)
  const draft=composerSnapshot()
  if(draft.taskRefs.length||draft.refs.length)return report('请先移除当前项目的引用，再切换项目。')
  if(draft.files.length)return report('请先移除附件，再切换项目。')
  const carry=!!draft.text
  const previous=starter.project
  const existing=starterDrafts.get(target)
  if(carry&&(existing?.text||existing?.files.length||existing?.refs.length||existing?.taskRefs.length))
    return report('目标项目有未发送的草稿，请先处理该草稿。')
  if(target===root&&state.listed){
    starter.computer=false
    starter.project=root
    restoreComposer(carry?{text:draft.text}:existing)
    starterDrafts.delete(target)
    paintStarter()
    updateSend()
    return showComposer(true)
  }
  switchingStarter=true
  updateSend()
  try{
    await switchTo(target)
  }catch(error){
    switchingStarter=false
    if(!starter&&root===previous)await startTask()
    throw error
  }finally{
    switchingStarter=false
    updateSend()
  }
  if(root!==target)return
  starterDrafts.delete(previous)
  await startTask(carry?{text:draft.text}:undefined,true)
}
function positionStarterPicker(){
  if(!starterPicker.matches(':popover-open'))return
  const rect=starterButton.getBoundingClientRect()
  const above=rect.top>innerHeight-rect.bottom
  starterPicker.style.maxHeight=Math.max(96,(above?rect.top:innerHeight-rect.bottom)-16)+'px'
  starterPicker.style.top=above?'auto':rect.bottom+6+'px'
  starterPicker.style.bottom=above?innerHeight-rect.top+6+'px':'auto'
  starterPicker.style.left=Math.max(8,Math.min(rect.left,innerWidth-starterPicker.offsetWidth-8))+'px'
}
starterPicker.onbeforetoggle=e=>{
  const open=e.newState==='open'
  starterButton.setAttribute('aria-expanded',String(open))
  if(!open)return
  const actions=el('div','','starterActions'),rows=el('div','','starterRows')
  const action=(label,glyph,run)=>{
    const button=btn(label,()=>{starterPicker.hidePopover();return run()})
    button.type='button'
    button.prepend(icon(glyph,15))
    actions.append(button)
  }
  const withoutRefs=run=>()=>taskRefs.length||uploads.refs.length?report('请先移除当前项目的引用，再切换项目。'):run()
  action('打开本地项目','project',withoutRefs(openProject))
  action('创建项目','plus',withoutRefs(createProjectDialog))
  const search=el('input')
  search.type='search'
  search.placeholder='搜索项目'
  search.setAttribute('aria-label',search.placeholder)
  search.hidden=state.projects.length<7
  const draw=()=>{
    rows.replaceChildren()
    for(const p of state.projects.filter(p=>(p.root+' '+(p.name||'')).toLowerCase().includes(search.value.trim().toLowerCase()))){
      const item=btn('',()=>{starterPicker.hidePopover();return chooseStarterTarget(p.root)},'starterRow',p.root)
      item.type='button'
      const name=el('span')
      name.append(el('strong',projectLabel(p.root)),el('small',p.root))
      item.append(icon('project',16),name)
      if(!starter?.computer&&state.listed&&root===p.root){item.setAttribute('aria-current','true');item.append(icon('check',16))}
      rows.append(item)
    }
    if(!rows.childElementCount&&search.value)rows.append(el('p','没有匹配的项目','sideEmptyNote'))
  }
  search.oninput=draw
  starterPicker.replaceChildren(search,rows,actions)
  draw()
}
starterPicker.ontoggle=()=>{
  positionStarterPicker()
  if(starterPicker.matches(':popover-open'))starterPicker.querySelector('input:not([hidden]),button[aria-current],button')?.focus()
}
starterPicker.onkeydown=e=>{
  if(e.isComposing)return
  const items=[...starterPicker.querySelectorAll('input:not([hidden]),button')]
  const index=items.indexOf(e.target)
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault()
    items[(index+items.length+(e.key==='ArrowDown'?1:-1))%items.length]?.focus()
  }else if(e.key==='Enter'&&e.target.tagName==='INPUT'){
    e.preventDefault()
    starterPicker.querySelector('.starterRow')?.click()
  }
}
window.addEventListener('resize',positionStarterPicker)
function isEmptyInbox() {
  return (
    !state?.plan.nodes.some(n=>n.meta.goal || n.meta.dispatch || n.meta.chat || n.meta.status)
  );
}
function showComposer(focus) {
  if (focus && activeWorkTab !== "console" && !activeDraftTask()) switchWorkTab("console");
  $("#inbox").hidden=false;

  if (focus) {
    $("#quick").focus();
    $("#inbox").scrollIntoView({ block: "nearest" });
  }
}
function quickRun() {
  if (!state?.listed) return;
  usage.close();
  $("dialog").close();
  if (compactSidebar.matches) setSidebar(false);
  showComposer(true);
}
document.onkeydown = (e) => {
  if(e.target.closest?.("#sideTerminalPane"))return
  if(e.key==='Escape'&&e.target.matches?.('#auxAside input[type=search]')&&e.target.value)return
  if (e.isComposing || e.keyCode === 229 || !$("#preferences").hidden) return;
  if (
    !e.repeat &&
    (e.ctrlKey || e.metaKey) &&
    !e.shiftKey &&
    e.key.toLowerCase() === "z" &&
    !$("dialog").open &&
    !e.target.closest("input, textarea, [contenteditable=true]") &&
    $("#toast:not([hidden]) .undo")
  ) {
    e.preventDefault();
    $("#toast .undo").click();
    return;
  }
  const bindings = state?.keyboard?.bindings;
  if (quickSearchModal?.isOpen()||document.querySelector('dialog.threadHistory[open]')) return;
  if (!$("dialog").open) {
    if (matchesAction(e, "searchProjects", bindings)) {
      e.preventDefault();
      toggleProjectSearch(true);
      return;
    }
    if (matchesAction(e, "toggleSidebar", bindings)) {
      e.preventDefault();
      if(!exitDockFull())setSidebar($("#shell").classList.contains("sidebarClosed"), true);
      return;
    }
    if (matchesAction(e,'conversationHistory',bindings)&&inProjectMainView()){
      e.preventDefault()
      $('#threadHistory').click()
      return
    }
    if (matchesAction(e, "newTaskFocus", bindings)) {
      e.preventDefault();
      if(inProjectMainView()&&discussion.active)startNewProjectDiscussion()
      else if(state?.listed&&!starter)switchWorkTab('console')
      else startTask().catch(report)
      return;
    }
    // Respect the configured side-tab action when the dock is already open.
    if(!e.repeat&&(e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='t'&&state?.listed&&!starter&&$('#auxAside').hidden){
      e.preventDefault()
      openNewTaskTab(root).catch(report)
      return
    }
    if (matchesAction(e,"newSideTab",bindings)&&(state?.listed||starter)){
      e.preventDefault()
      dock.shortcut('t')
      return
    }
    if (!$("aside").hidden && matchesAction(e, "closePreview", bindings)) {
      e.preventDefault();
      dock.close();
      return;
    }
  }
  if (e.key === "Escape" && !document.querySelector("dialog[open],:popover-open,select:open") && !e.defaultPrevented) {
    if (compactSidebar.matches && !$("#sidebarVeil").hidden) {
      setSidebar(false);
      return;
    }
    if (!$("aside").hidden && !exitDockFull()) $("#close").click();
  }
};
let chimeCtx = null;
function playCompletionChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!chimeCtx) chimeCtx = new AudioCtx();
    if (chimeCtx.state === "suspended") chimeCtx.resume().catch(() => {});
    const now = chimeCtx.currentTime;
    const notes = [
      { freq: 783.99, start: 0, dur: 0.22, gain: 0.06 },
      { freq: 1046.5, start: 0.11, dur: 0.34, gain: 0.075 },
    ];
    for (const n of notes) {
      const osc = chimeCtx.createOscillator();
      const g = chimeCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      g.gain.setValueAtTime(0.0001, now + n.start);
      g.gain.exponentialRampToValueAtTime(n.gain, now + n.start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
      osc.connect(g);
      g.connect(chimeCtx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }
  } catch {}
}
document.addEventListener("pointerdown", (e) => {
  const history = $(".drawerHistory[open]");
  if (history && !history.contains(e.target)) history.open = false;
  const more = $(".reviewMoreActions[open]");
  if (more && !more.contains(e.target)) more.open = false;
});
const settings=settingsPage({
  api,sync,report,current:()=>state,icon,updateSend,playChime:playCompletionChime,openProjectSettings,
  resetProject:target=>projectAction(target,'reset'),
  getActiveAgent:()=>composerAgent(),
  getDirect:()=>directMode(),
  setWorkspace:direct=>{
    setDirect(direct)
    $("#quick").focus({preventScroll:true})
  },
})
function preferences(open){settings.show(open)}
$("#settingsToggle").prepend(icon("settings"));
$("#settingsToggle").onclick=async()=>{await planGoal.leave();preferences(true)}
$("#consoleTab .folderIcon")?.replaceWith(icon("project", 15));

const composerDrafts = new Map();
function hideComposer() {
  $("#inbox").hidden = true;
  setDirect(false);
  attachMentions.close();
}
let sending = false, quickRequest;
const directMode = () => !!directWriteOnce && directWriteOnce.root === root && directWriteOnce.tab === activeWorkTab
function setDirect(direct) {
  directWriteOnce = direct && !state?.folder ? {root, tab:activeWorkTab} : null
}
$("#quickMode").append(icon("plus",18));
function completedTasks(){
    if(!state?.listed)return [];
    const decode=(raw)=>{if(!raw)return "";try{return decodeURIComponent(raw)}catch{return raw}};
    return (state.runs||[])
      .filter((r)=>["completed","merged"].includes(r.status)&&!r.restored)
      .sort((a,b)=>(b.updated||0)-(a.updated||0))
      .filter(r=>!taskRefs.some(ref=>ref.id===r.id))
      .map((r)=>{
        const title=readable(r.goalTitle||r.title||"任务").trim();
        const goalNode=(state.plan?.nodes||[]).find((n)=>n.meta.goal&&(r.goalId?n.meta.uid===r.goalId:n.title===(r.goalTitle||r.title)));
        const isArchived=!!r.archived||goalNode?.meta.archived==="1";
        const group=decode(goalNode?.meta.tag);
        return {id:r.id,title,updated:r.updated,group,archived:isArchived,readOnly:!!r.readOnly};
      });
  }
const uploads=materials({
  field:$("#quick"),
  button:$("#quickMode"),
  host:$("#inbox"),
  api,report,project:()=>root,locked:()=>sending||!!starter?.computer,change:updateSend,
  onImportHistory:()=>importDialog(chatUI()).catch(report),
  getCompletedTasks:completedTasks,
  onPickTaskRef:(id)=>addTaskRef(id),
  getModes:()=>planGoal.currentDraft()?[]:[
    {
      id:"goal",
      icon:"target",
      title:"自动验收循环（Goal）",
      desc:"完成后按真实测试与检查结果自动返工（最多 3 轮）",
      active:composerMode==="goal",
    },
  ],
  onToggleMode:selectChatMode,
  onSchedule:()=>selectChatMode('routine'),
  getBindings:()=>state?.keyboard?.bindings,
})
function removeTaskRef(ref) {
  if (sending) return;
  if(ref.suggested)dismissedSuggestion=ref.id
  taskRefs = taskRefs.filter((x) => x.id !== ref.id);
  renderTaskRefs();
  updateSend();
}
function selectChatMode(mode){
  if(sending)return
  if(mode==='routine')setDirect(false)
  composerMode=composerMode===mode?'':mode
  renderTaskRefs()
  updateSend()
  $('#quick').focus()
}
function addSkillChip(name) {
  const clean = String(name || "").trim();
  if (!clean || selectedSkills.includes(clean)) return;
  selectedSkills = [...selectedSkills, clean].slice(0, 4);
  renderTaskRefs();
  updateSend();
}
function addDecisionRef(item) {
  if (!item?.title) return;
  const id = item.id;
  if (taskRefs.some((x) => x.id === id)) return;
  taskRefs = [...taskRefs, { id, kind: "decision", title: item.title, version:item.version }].slice(0, 6);
  renderTaskRefs();
  updateSend();
}
function addOverviewProjectRef(p) {
  if (!p?.root) return;
  const id = "project:" + p.root;
  if (taskRefs.some((x) => x.id === id)) return;
  const name = p.name || projectLabel(p.root);
  taskRefs = [...taskRefs, { id, kind: "project", root: p.root, name, title: name }].slice(0, 6);
  renderTaskRefs();
  updateSend();
}
function withSelectedSkills(text, skills = selectedSkills) {
  const list = (skills || []).filter((s) => s && !String(text || "").toLowerCase().includes("$" + s.toLowerCase()));
  if (!list.length) return text;
  const suffix = "复用本地技能：" + list.map((s) => "$" + s).join(" ");
  return text ? text + "\n" + suffix : suffix;
}
async function ensureProjectSkills(force = false) {
  if (!root || !state?.listed) return [];
  if (!force && skillCache.root === root && Date.now() - skillCache.at < 30000) return skillCache.items;
  const target = root;
  try {
    const res = await api("skills", { root: target, refresh: force });
    if (target === root) skillCache = { root: target, at: Date.now(), items: res?.skills || [] };
    return res?.skills || [];
  } catch {
    return skillCache.root === target ? skillCache.items : [];
  }
}
function skillsForAgent(items, agentId = "") {
  const list = Array.isArray(items) ? items : [];
  if (!agentId) return list;
  return list.filter((s) => !s.agents?.length || s.agents.includes(agentId));
}
function renderTaskRefs() {
  const strip = $("#taskRefStrip");
  if (!strip) return;
  strip.replaceChildren();
  const visibleRefs = starter?.computer
    ? taskRefs.filter((r) => r.kind === "project")
    : taskRefs.filter((r) => r.kind !== "project");
  const visibleSkills = starter?.computer ? [] : selectedSkills;
  strip.hidden = !visibleRefs.length && !composerMode && !visibleSkills.length;
  if (composerMode && !starter?.computer) {
    const scheduled = composerMode === "routine";
    const chip = el("button", "", "composerModeChip " + composerMode);
    chip.type = "button";
    chip.title = (scheduled ? "定时任务" : "自动验收循环 · 完成后按结果自动返工") + " · 点击取消";
    chip.setAttribute("aria-label", "取消 " + (scheduled ? "定时任务" : "自动验收循环"));
    chip.append(
      icon(scheduled ? "schedule" : "target", 13),
      el("span", scheduled ? "定时任务" : "自动验收循环", "composerModeLabel"),
      icon("close", 12),
    );
    chip.onclick = () => {
      if (sending) return;
      composerMode = "";
      renderTaskRefs();
      updateSend();
    };
    strip.append(chip);
    if(scheduled){
      const custom=btn('自定义',()=>{
        if(uploads.items.length||uploads.refs.length||taskRefs.length)return report('定时任务不能附加文件或任务引用。')
        routines.create($('#quick').value.trim(),true)
      },'textButton')
      custom.type='button'
      strip.append(custom)
    }
  }
  for (const name of visibleSkills) {
    const chip = el("button", "", "taskRefChip skillRef");
    chip.type = "button";
    chip.title = `本地技能 · $${name} · 点击移除`;
    chip.setAttribute("aria-label", "移除技能 " + name);
    chip.append(icon("skills", 13), el("span", name, "taskRefLabel"), icon("close", 12));
    chip.onclick = () => {
      if (sending) return;
      selectedSkills = selectedSkills.filter((x) => x !== name);
      renderTaskRefs();
      updateSend();
    };
    strip.append(chip);
  }
  for (const ref of visibleRefs) {
    const isChat = ref.kind === "chat";
    const isProject = ref.kind === "project";
    const isDecision = ref.kind === "decision";
    const cls = "taskRefChip" + (isChat ? " chatRef" : isProject ? " projectRef" : isDecision ? " decisionRef" : "");
    const chip = el("button", "", cls);
    chip.type = "button";
    const source=isChat?[accountLabel(ref.provider),ref.rounds&&ref.rounds+' 轮',ref.scope==='last'?'最后一轮':'摘要'].filter(Boolean).join(' · '):''
    chip.title = isProject
      ? `引用项目 · ${ref.name}（将自动载入该项目规则与记忆）· 点击移除`
      : isDecision
        ? `项目决策 · ${ref.title} · 点击移除`
        : (isChat ? source+" · " : "引用任务成果 · ") + ref.title + " · 点击移除";
    chip.setAttribute("aria-label", "移除引用 " + ref.title);
    chip.append(
      isChat ? mark(ref.provider || "codex") : icon(isProject ? "project" : isDecision ? "sparkle" : "passed", 13),
      el("span", isProject ? ref.name : ref.title+(isChat?' · '+(ref.scope==='last'?'最后一轮':ref.rounds?ref.rounds+' 轮':'摘要'):''), "taskRefLabel"),
      icon("close", 12),
    );
    chip.onclick = () => removeTaskRef(ref);
    strip.append(chip);
  }
}
function attachChatRef(staged, promptText = "") {
  if(sending||!state||starter?.computer)throw Error('请在项目输入区引用外部对话。')
  if(!starter&&!activeDraftTask()&&activeWorkTab!=='console')showPlanningHome()
  const next=[...taskRefs]
  for(const item of Array.isArray(staged)?staged:[staged]){
    if(!item?.id)throw Error('无法读取对话。')
    const id='chat:'+item.id
    const ref={id,chatId:item.id,kind:'chat',provider:item.provider||'unknown',title:String(item.title||'外部对话').replace(/\s+/g,' ').trim().slice(0,64),rounds:item.rounds,scope:item.scope}
    const index=next.findIndex(x=>x.id===id)
    if(index>=0)next[index]=ref
    else next.push(ref)
  }
  if(next.length>6)throw Error('单次最多引用 6 项任务或外部对话。')
  taskRefs=next
  renderTaskRefs();
  if (promptText && !$("#quick").value.trim()) {
    $("#quick").value = promptText;
  }
  showComposer(true);
  $("#quick")?.focus();
  updateSend();
}
function addTaskRef(runId) {
  if (sending || !runId || !state) return;
  const r = state.runs.find((x) => x.id === runId);
  if (!r) return;
  if(!starter&&!activeDraftTask()&&activeWorkTab!=='console')switchWorkTab('console')
  if (taskRefs.some((x) => x.id === runId)) {
    $("#quick")?.focus();
    return;
  }
  if (taskRefs.length >= 6) return report("单次最多引用 6 项已完成任务成果");
  const title = readable(r.goalTitle || r.title || "已完成任务").trim();
  taskRefs = [...taskRefs, { id: r.id, title }];
  renderTaskRefs();
  showComposer(true);
  $("#quick")?.focus();
  updateSend();
}
async function ensureProjectFiles() {
  const project = root
  if (!project) return []
  if (projectFileCache.root === project && projectFileCache.expires > Date.now()) return projectFileCache.files
  const files = api("references", { root: project, tree:true }).then(res => {
    const paths = new Set(res.files || [])
    const recent = (state.runs || []).slice().sort((a,b)=>b.updated-a.updated).flatMap(r=>r.files||[])
    return [...new Set([...recent.filter(p=>paths.has(p)),...paths])]
  }).catch(()=>[])
  projectFileCache = {root:project, files, expires:Date.now()+30000}
  return files
}
let mentionVersion = 0
const contextMenu = $("#contextMentionMenu");
let contextState = null;
function closeContextMention() {
  mentionVersion++
  contextState = null;
  if (contextMenu?.matches(":popover-open")) contextMenu.hidePopover();
}
async function openContextMention(anchor, opts = {}) {
  if (!contextMenu || !state?.listed) return;
  const q = String(opts.query || "").trim().toLowerCase();
  const onlyTasks = !!opts.onlyTasks;
  const version = ++mentionVersion
  const project = root
  contextState = { loading: true }
  const taskMatches = completedTasks().filter(r => q
    ? (r.title + " " + r.group).toLowerCase().includes(q)
    : !r.archived)
  const [allFiles, memRes] = await Promise.all([
    !onlyTasks ? ensureProjectFiles() : Promise.resolve([]),
    !onlyTasks && !opts.noDecisions
      ? api('search-memory', { root: project, query: q }).catch(() => ({ rows: [] }))
      : Promise.resolve({ rows: [] }),
  ])
  if (version !== mentionVersion || project !== root) return
  const activeRefs = opts.currentRefs || uploads.refs
  const fileMatches = allFiles.filter(f => !activeRefs.includes(f) && (!q || f.toLowerCase().includes(q)))
  const recentFiles = new Set((state.runs || []).slice(0, 4).flatMap((r) => r.files || []))
  if (q) {
    const rank = name => name.toLowerCase().startsWith(q) ? 0 : name.toLowerCase().includes(q) ? 1 : 2
    taskMatches.sort((a,b)=>rank(a.title)-rank(b.title))
    fileMatches.sort((a,b)=>rank(a.split('/').pop())-rank(b.split('/').pop()))
  } else {
    fileMatches.sort((a, b) => Number(recentFiles.has(b)) - Number(recentFiles.has(a)))
  }
  const decisionMatches = (memRes?.rows || [])
    .filter((m) => m.kind === 'decision' && !taskRefs.some((x) => x.id === m.id))
    .filter((m) => !q || (String(m.title || '') + ' ' + String(m.summary || '')).toLowerCase().includes(q))
  const limit = opts.limit || 8
  const matchedFiles = fileMatches.slice(0, q ? Math.max(4, limit - 3) : 4)
  const completedRuns = taskMatches.slice(0, q ? 3 : 3)
  const decisions = decisionMatches.slice(0, q ? 3 : 2)
  const items = [];
  contextMenu.replaceChildren();

  function applySelection(item) {
    if(opts.onPick && item.kind!=='more'){
      closeContextMention()
      if(project===root && anchor.isConnected)opts.onPick(item)
      return
    }
    if (item.kind === "more") return openContextMention(anchor,{...opts,limit:limit+8});
    if (opts.range) {
      const field = opts.field||$("#quick");
      const before = field.value.slice(0, opts.range.start);
      const after = field.value.slice(opts.range.end);
      field.value = (before + after).replace(/^\s+/, "");
      const pos = before.length;
      field.setSelectionRange(pos, pos);
    }
    closeContextMention();
    if(opts.onReference)return opts.onReference(item)
    updateSend();
    if (item.kind === "task") addTaskRef(item.id);
    else if (item.kind === "decision") addDecisionRef(item);
    else uploads.addRef(item.path);
  }

  if(opts.noModels){
    for(const [kind,title,ic] of [['unit','添加分工','plus'],['attach','添加文件或图片','file'],['folder','添加文件夹','project']]){
      const entry={kind}
      const b=el('button','','ctxMenuOption')
      b.type='button'
      b.append(icon(ic,15),el('span',title,'ctxMenuText'))
      b.onclick=()=>applySelection(entry)
      contextMenu.append(b)
      items.push({el:b,entry})
    }
  }
  if (completedRuns.length) {
    contextMenu.append(el("div", "任务成果", "ctxMenuSection"));
    for (const r of completedRuns) {
      const {title, archived:isArchived} = r;
      const entry = { kind: "task", id: r.id, title };
      const b = el("button", "", "ctxMenuOption");
      b.type = "button";
      b.append(
        icon("passed", 14),
        el("span", title, "ctxMenuText"),
        el("small", isArchived ? "已归档" : r.readOnly ? "分析报告" : "已交付", "ctxMenuTag"),
      );
      b.title = title;
      b.onclick = () => applySelection(entry);
      items.push({ el: b, entry });
      contextMenu.append(b);
    }
  } else if (onlyTasks) {
    contextMenu.append(el("p", "当前项目暂无已完成的任务成果可引用。", "ctxMenuEmpty"));
  }
  if (decisions.length) {
    contextMenu.append(el("div", "项目决策", "ctxMenuSection"));
    for (const d of decisions) {
      const title = d.title || d.summary?.slice(0, 40) || "项目决策";
      const entry = { kind: "decision", id: d.id, title, version:d.version };
      const b = el("button", "", "ctxMenuOption");
      b.type = "button";
      b.append(
        icon("sparkle", 14),
        el("span", title, "ctxMenuText"),
        el("small", d.origin==='knowledge'?'项目知识':'已确认', "ctxMenuTag"),
      );
      b.title = d.summary || title;
      b.onclick = () => applySelection(entry);
      items.push({ el: b, entry });
      contextMenu.append(b);
    }
  }
  if (matchedFiles.length) {
    contextMenu.append(el("div", "项目文件", "ctxMenuSection"));
    for (const p of matchedFiles) {
      const base = p.split("/").pop() || p;
      const entry = { kind: "file", path: p };
      const b = el("button", "", "ctxMenuOption");
      b.type = "button";
      b.append(icon("file", 14), el("span", base, "ctxMenuText"), el("small", p, "ctxMenuPath"));
      b.onclick = () => applySelection(entry);
      items.push({ el: b, entry });
      contextMenu.append(b);
    }
  }

  if (!items.length && !onlyTasks) {
    contextMenu.append(el("p", q ? "未找到匹配的内容" : "暂无可引用的内容", "ctxMenuEmpty"));
  }

  if (items.length && completedRuns.length + matchedFiles.length < taskMatches.length + fileMatches.length) {
    if (!q) contextMenu.append(el("div","输入关键词搜索更多","ctxMenuSection"))
    else {
      const more = btn("查看更多", () => openContextMention(anchor,{...opts,limit:limit+8}), "ctxMenuOption")
      more.type = "button"
      more.onmousedown = e=>e.preventDefault()
      contextMenu.append(more)
      items.push({el:more,entry:{kind:"more"}})
    }
  }
  contextState = { items, activeIndex: -1, apply: applySelection };
  const highlight = (idx) => {
    contextState.activeIndex = idx;
    for (const [i, it] of items.entries()) {
      it.el.classList.toggle("active", i === idx);
      if (i === idx) it.el.scrollIntoView({ block: "nearest" });
    }
  };
  if (!opts.limit) contextMenu.scrollTop = 0;
  contextState.highlight = highlight;

  if (!contextMenu.matches(":popover-open")) contextMenu.showPopover();
  anchorPopover(contextMenu, anchor);
}
async function buildTaskRefContext(refs=taskRefs) {
  const usable = (refs || []).filter(r => r.kind !== 'project')
  if(!usable.length||!root)return null
  const project=root
  const runIds = usable.filter(r => r.kind !== 'chat' && r.kind !== 'decision').map(r => r.id).filter(Boolean)
  const chatIds = usable.filter(r => r.kind === 'chat').map(r => r.chatId || String(r.id || '').replace(/^chat:/, '')).filter(Boolean)
  const decisionRefs = usable.filter(r => r.kind === 'decision')
  const scopes=Object.fromEntries(usable.filter(r=>r.kind==='chat').map(r=>[r.chatId,r.scope]))
  const decisions=decisionRefs.map(({id,version})=>({id,version}))
  const ref=await api('task-reference',{root:project,ids:runIds,chats:chatIds,scopes,decisions})
  if(root!==project)throw Error('项目已切换，请重新发送。')
  return ref?.body ? ref : null
}
$("#enterPreference").onchange = async () => {
  try {
    const sendMode = $("#enterPreference").value === "ctrl-enter" ? "ctrl-enter" : "enter";
    await api("keyboard", { sendMode, enterSaves: false });
    await sync();
  } catch (e) { report(e); }
};
function inProjectMainView() {
  return !!state?.listed && (
    (!!starter && !starter.computer) ||
    (!starter && activeWorkTab === 'console' && !activeDraftTask())
  );
}
function semanticAutoEnabled(policy = state?.scheduling) {
  return state?.capabilities?.semanticAutoStart && policy?.autoExecute !== false;
}
function effectiveScheduling() {
  const draft = activeDraftTask();
  if (!draft) return state?.scheduling;
  return { ...(state?.scheduling || {}), launchMode: draft.launchMode || 'direct' };
}
const willPlan = text => {
  const draft = !starter && activeDraftTask();
  if (draft) return draft.launchMode === 'plan';
  return !!composerMode || launchMode(effectiveScheduling(),text)==='plan';
}
let stoppingReply,conversationTarget
const postTask=taskChannel({api})
function startNewProjectDiscussion(){
  if(!inProjectMainView()||!discussion.active||discussion.stopKey||discussion.loading)return
  return discussion.change('new').catch(report)
}
function drawConversationActions(){
  const main=inProjectMainView()
  const busy=main&&!!discussion.stopKey
  $('#menuNewChat').disabled=!!busy||!!discussion.loading||!discussion.active
  $('#threadHistory').disabled=!!busy||!!discussion.loading
  const target=$('#conversationTarget')
  target.hidden=!main||!conversationTarget||conversationTarget.root!==root
  if(!target.hidden){
    const cancel=btn('取消',()=>{conversationTarget=null;updateSend()},'textButton')
    cancel.type='button'
    target.replaceChildren(el('span','补充到 · '+conversationTarget.title),cancel)
  }
}
function showStopReply(send){
  const hub=!!starter?.computer
  const key=hub?control.stopKey:inProjectMainView()&&!$('#quick').value.trim()?discussion.stopKey:null
  if(key){
    const project=root
    send.type='button'
    send.disabled=stoppingReply===key||(!hub&&!!discussion.stopping)
    send.title=send.disabled?'正在停止…':'停止回复'
    send.setAttribute('aria-label',send.title)
    send.replaceChildren(icon('stop',14))
    send.onclick=async()=>{
      if(stoppingReply===key)return
      stoppingReply=key
      updateSend()
      try{if(hub)await api('control',{root:project,op:'stop',key});else await discussion.stop()}
      catch(error){report(error)}
      finally{if(stoppingReply===key)stoppingReply=null;updateSend()}
    }
    return
  }
}
function updateSend() {
  const value = $("#quick").value.trim(), direct = directMode(), plan = willPlan(value);
  const send = $(".send");
  starterButton.disabled=sending||switchingStarter
  send.disabled = sending || switchingStarter || (starter&&!starter.computer&&!state?.listed) || !value || /^@\S+$/.test(value);
  $("#quick").readOnly = sending || switchingStarter;
  const unassigned=!!starter&&(!state?.listed||starter.computer)
  $("#chooseModel").disabled = sending || switchingStarter || unassigned;
  $("#quickMode").disabled = sending || switchingStarter || (!!starter && !starter.computer && !state?.listed);
  $("#permissionTrigger").disabled = unassigned || switchingStarter || sending
  send.type='submit'
  send.onclick=null
  if (!state) return;
  drawConversationActions()
  paintConversationSelection()
  syncContinuousCtxButton()
  renderComposerSwitchNotice()
  if(starter?.computer){
    discussion.sync(false)
    $("#permissionTrigger").hidden=true
    $("#quick").placeholder=$("#consoleStage").classList.contains("hubChat")?"继续对话…":"提个问题，或 @ 项目…"
    $("#quick").title=send.title="发送到总览"
    send.replaceChildren(icon("send",18))
    send.setAttribute("aria-label","发送到总览")
    showStopReply(send)
    return
  }
  const activeDraft = !starter && activeDraftTask()
  if (activeDraft) {
    discussion.sync(false)
    $("#permissionTrigger").hidden = false
    $("#chatCtxBtn").hidden = true
    $("#chooseModel").hidden = false
    $("#quickMode").hidden = false
    $("#quick").readOnly = sending || switchingStarter || !!activeDraft.planning&&!activeDraft.submitted
    activeDraft.text = $("#quick").value
    activeDraft.autoVerify = composerMode === "goal"
    $("#quick").placeholder = activeDraft.planning && activeDraft.plan && !activeDraft.plan.auto
      ? "正在启动任务…"
      : activeDraft.plan?.awaiting
        ? "补充要求或调整上方方案…"
        : composerMode === "goal"
          ? "描述最终目标，将自动验证直至达成…"
          : activeDraft.launchMode === "plan"
            ? "描述目标，或直接说明模型分工…"
            : "描述要完成的任务…"
    const sendMode = state.keyboard?.sendMode || "enter"
    const sendKeyHint = sendMode === "ctrl-enter" ? "Ctrl/⌘ Enter" : "Enter"
    const nlKeyHint = sendMode === "ctrl-enter" ? "Enter" : "Shift Enter"
    const label = activeDraft.plan?.awaiting ? "调整方案" : activeDraft.launchMode === "plan" ? "自动规划" : "直接执行"
    if (activeDraft.planning) {
      send.type = "button"
      send.disabled = !!activeDraft.cancelled
      send.title = activeDraft.cancelled ? "正在停止…" : "停止启动"
      send.setAttribute("aria-label", send.title)
      send.replaceChildren(icon("stop", 14))
      send.onclick = async () => {
        if (activeDraft.cancelled) return
        activeDraft.cancelled = true
        updateSend()
        try { await api("plan-cancel", { root: activeDraft.root, usageId: activeDraft.usageId }) }
        catch (err) { report(err) }
      }
    } else {
      send.title = label + " · " + sendKeyHint
      send.setAttribute("aria-label", label)
      $("#quick").title = send.title + "，" + nlKeyHint + " 换行"
      send.replaceChildren(icon("send", 18))
      send.disabled = sending || switchingStarter || !value || /^@\S+$/.test(value)
    }
    syncComposerModel()
    return
  }
  $("#permissionTrigger").hidden=false
  $("#quick").placeholder=composerMode === 'routine'?'例如，每周一 09:00 检查项目进度…': composerMode === "goal"
            ? "描述最终目标，将自动验证直至达成…"
            : "讨论想法，或直接安排任务…";
  $("#chooseModel").hidden=false;
  $("#quickMode").hidden=false;
  $(".send").setAttribute("aria-label","派发任务");

  const sendMode = state.keyboard?.sendMode || "enter";
  $("#enterPreference").value = sendMode;
  send.replaceChildren(icon("send",18));
  const sendKeyHint = sendMode === "ctrl-enter" ? "Ctrl/⌘ Enter" : "Enter";
  const nlKeyHint = sendMode === "ctrl-enter" ? "Enter" : "Shift Enter";
  let specified = false
  if (!direct) {
    try { specified = explicitPlan(value,state.agents,state.modelOptions)?.ready && !/^#.+\n[-*] \[ \]/.test(value) } catch {}
  }
  send.title = (specified ? "按分工运行" : composerMode==='routine'?"预览定时任务":plan ? "自动规划" : "直接执行") + " · " + sendKeyHint;
  $("#quick").title = send.title + "，" + nlKeyHint + " 换行";
  const inProjectMainAgent = inProjectMainView()
  discussion.sync(inProjectMainAgent)
  const draft=planGoal.currentDraft()
  const intent=projectIntent(value)
  if(inProjectMainAgent && !composerMode){
    $("#quick").placeholder=discussion.thread?.plan?.schedule?'确认创建，或调整时间和目标…':discussion.thread?.plan?.contractIssue?'请说明如何修正交付清单…':discussion.thread?.plan?.blocked?'请重新说明需要调整的分工…':discussion.thread?.plan?"继续讨论，或确认执行…":discussion.active?"继续讨论…":"讨论想法，或直接安排任务…"
    if(intent){
      const label=planReply(value,discussion.thread?.plan)==='confirm'?(discussion.thread?.plan?.schedule?'确认创建':'确认执行'):'发送消息'
      send.title=label+" · "+sendKeyHint
      send.setAttribute('aria-label',label)
      $("#quick").title=send.title
    }
    if(draft?.busy()||discussion.loading)send.disabled=true
    if(discussion.handoff){
      $("#quick").placeholder="希望新任务做什么？"
      send.title="交接新任务 · 确认执行安排"
      send.setAttribute('aria-label','交接新任务')
      $("#quick").title=send.title
    }
  }
  if(composerMode){
    send.title=(composerMode==='routine'?'预览定时任务':'查看执行安排')+' · '+sendKeyHint
    send.setAttribute('aria-label',send.title)
  }
  if(inProjectMainAgent&&discussion.stopKey){
    send.title='发送补充'
    send.setAttribute('aria-label',send.title)
    send.disabled=!value||!!discussion.stopping
    $('#quick').placeholder='继续补充…'
  }
  if(inProjectMainAgent&&conversationTarget?.root===root){
    $('#quick').placeholder='直接补充到该任务…'
    send.title='发送到当前任务'
    send.setAttribute('aria-label',send.title)
  }
  syncComposerModel();
  showStopReply(send)
}
import { selectionSource } from '/learning.mjs'
const manualChoices=new Map(),plannerChoices=new Map()
let composerAssignment = "";
function renderRulesBadge() {
  const badge = $("#rulesBadge");
  if (!badge) return;
  const isHub = !!starter?.computer;
  const ov = state?.memoryOverview;
  const rules = isHub ? [] : (state?.projectRules || []);
  const convText = isHub ? "" : (state?.projectConventions?.text || "");
  const userChars = ov?.userPreferences?.usedChars || state?.userPreferences?.text?.length || 0;
  const episodicCount = isHub ? 0 : (ov?.episodic?.total || 0);
  const activeCount = (userChars ? 1 : 0) + (convText.trim() ? 1 : 0) + rules.filter(r => r.name !== 'FUGUE.md' && r.name !== '本地项目说明').length;
  badge.hidden = !activeCount && !episodicCount;
  if (badge.hidden) return;
  const truncated = isHub
    ? !!ov?.userPreferences?.truncated
    : !!(ov?.ruleBudget?.anyTruncated || ov?.projectInstructions?.truncated || ov?.userPreferences?.truncated);
  badge.replaceChildren(
    icon("criteria", 12),
    el("span", (isHub ? "已生效个人说明" : `已生效 ${activeCount} 项说明`) + (truncated ? ' · 截断' : '')),
  );
  badge.title = isHub ? "查看全局个人说明与字符预算" : "查看生效说明、字符预算与项目记忆";
  badge.onclick = () => {
    const pop = $("#rulesPopover");
    if (!pop) return (isHub ? preferences(true, 'preferences') : openProjectSettings('instructions').catch(report));
    if (pop.matches(':popover-open')) return pop.hidePopover();
    pop.replaceChildren(el('strong', isHub ? '全局个人说明' : '当前生效说明与记忆'));
    const addRow = (title, meta, warn = false) => {
      const row = el('div', '', 'rulesPopRow');
      row.append(el('span', title), el('small', meta, warn ? 'memBudgetPill warn' : 'memBudgetPill'));
      pop.append(row);
    };
    addRow('个人说明（全局）', userChars ? `${userChars}/${ov?.userPreferences?.budget || 2000} 字` : '未设置', !!ov?.userPreferences?.truncated);
    if (!isHub) {
      const storageLabel = state?.projectConventions?.storage === 'local' ? '项目说明（仅本机）' : '项目说明（FUGUE.md）';
      addRow(storageLabel, convText.trim() ? `${convText.length}/${ov?.projectInstructions?.budget || 4000} 字` : '未设置', !!ov?.projectInstructions?.truncated);
      for (const r of rules) {
        if (r.name === 'FUGUE.md' || r.name === '本地项目说明') continue;
        addRow(r.name, `${r.includedChars ?? r.preview?.length ?? 0}/${r.totalChars ?? r.size ?? 0} 字` + (r.truncated ? ' · 截断' : ''), !!r.truncated);
      }
      addRow('项目记忆', `${episodicCount} 条 · 按需召回`);
    }
    const foot = el('div', '', 'rulesPopFoot');
    const manageBtn = btn(isHub ? '管理个人说明…' : '管理项目说明与记忆…', () => {
      pop.hidePopover();
      if (isHub) preferences(true, 'preferences');
      else openProjectSettings('instructions').catch(report);
    }, 'fgSecondaryCta');
    manageBtn.type = 'button';
    const closeBtn = btn('关闭', () => pop.hidePopover(), 'fgGhostBtn');
    closeBtn.type = 'button';
    foot.append(manageBtn, closeBtn);
    pop.append(foot);
    pop.showPopover();
    anchorPopover(pop, badge, { alignEnd: true });
  };
}
function toolbarRun() {
  return state.runs.find(r=>r.auto && !["discarded","merged","completed"].includes(r.status));
}
function paintToolbar() {
  if (!state) return;
  const scope = $("#scopeBar");
  if (scope) scope.hidden = true;
  paintWorkTabs();
}
// Overview '+' quick menu (reuses standard .attachOption/.attachModeOption styles)
$("#quickMode")?.addEventListener("click", (e) => {
  if (!starter?.computer) return
  e.preventDefault()
  e.stopImmediatePropagation()
  const menu = $("#attachMenu")
  const trigger = $("#quickMode")
  if (!menu || !trigger) return
  if (menu.matches(":popover-open") && menu._owner === trigger) return menu.hidePopover()
  if (menu.matches(":popover-open")) menu.hidePopover()
  menu._owner = trigger
  menu.replaceChildren()
  const addItem = (glyph, title, desc, fn) => {
    const b = el("button", "", "attachOption attachModeOption")
    b.type = "button"
    const copy = el("span", "", "attachModeCopy")
    copy.append(el("strong", title), el("small", desc))
    b.append(icon(glyph, 15), copy)
    b.onclick = () => { menu.hidePopover(); fn() }
    menu.append(b)
  }
  addItem("project", "引用项目（@项目名）", "在总览对话中显式引用指定项目对比或查询", () => {
    const q = $("#quick")
    q.value = (q.value ? q.value.trimEnd() + " " : "") + "@"
    q.focus()
    q.dispatchEvent(new Event("input", { bubbles: true }))
  })
  addItem("plus", "新建或导入项目", "创建空白项目文件夹或打开已有目录", () => {
    createProjectDialog()
  })
  addItem("taskList", "跨项目全部任务", "按状态和项目查看全部任务", () => {
    showActivity()
  })
  addItem("clock", "操作记录与撤销", "查看总览配置变更历史并支持撤销", () => {
    control.showHistory().catch(report)
  })
  addItem("terminal", "检查本机开发环境", "检测 Git、Node、Python 与各 CLI 安装状态", () => {
    $("#quick").value = "检查开发环境"
    updateSend()
    submitQuick()
  })
  menu.showPopover()
  anchorPopover(menu, trigger)
}, true)

function paintSmallCtxRing(pct) {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 18 18")
  svg.setAttribute("width", "15")
  svg.setAttribute("height", "15")
  svg.setAttribute("aria-hidden", "true")
  svg.classList.add("ctxRingSvg")
  const r = 6.5, c = 2 * Math.PI * r
  const bg = document.createElementNS(ns, "circle")
  bg.setAttribute("cx", "9"); bg.setAttribute("cy", "9"); bg.setAttribute("r", String(r))
  bg.setAttribute("class", "ctxRingTrack")
  const fg = document.createElementNS(ns, "circle")
  fg.setAttribute("cx", "9"); fg.setAttribute("cy", "9"); fg.setAttribute("r", String(r))
  fg.setAttribute("class", "ctxRingArc")
  fg.setAttribute("stroke-dasharray", c.toFixed(1))
  fg.setAttribute("stroke-dashoffset", (c * (1 - Math.min(100, Math.max(4, pct)) / 100)).toFixed(1))
  fg.setAttribute("transform", "rotate(-90 9 9)")
  svg.append(bg, fg)
  return svg
}

function shortContextModel(agent, model) {
  if (model) return formatModelName(attachMentions.modelLabel(agent, model) || model);
  return agent ? agentLabel(brandOf(agent)) : "";
}

function shortContextModelFromToken(token = "") {
  const clean = String(token || "").trim();
  if (!clean) return "";
  const [prefix, spec = ""] = clean.split(/:(.*)/s);
  const agent = prefix.replace(/^@/, "");
  const { model } = assignmentInfo(spec);
  return shortContextModel(agent, model);
}

const fmtCtxK = n => n >= 1000000 ? (n / 1000000).toFixed(1) + "M" : n >= 1000 ? Math.round(n / 100) / 10 + "k" : String(n || 0)

const contextPercent=ctx=>ctx.tokens>0 && ctx.pct===0 ? "<1%" : ctx.pct+"%"

function contextHero(ctx,level) {
  const hero = el("div", "", "ctxHero" + (ctx.pct == null ? " compact" : ""))
  const main = el("div", "", "ctxHeroPct " + level)
  if (ctx.pct != null) {
    main.append(el("strong", contextPercent(ctx)), el("span", "上次输入占比"))
    const detail = ctx.tokens && ctx.window ? fmtCtxK(ctx.tokens) + " / " + fmtCtxK(ctx.window)
      : ctx.window ? "窗口 " + fmtCtxK(ctx.window) : ""
    if(ctx.window)hero.title="上次模型输入占参考窗口的比例。窗口大小来自模型配置或平台估算。"
    hero.append(main,el("span", detail, "ctxHeroFrac"))
    return hero
  }
  const primary = ctx.compacted
    ? (ctx.afterTokens ? "摘要约 " + fmtCtxK(ctx.afterTokens) + " tok" : "已压缩上下文")
    : ctx.tokens
      ? "上次输入 " + fmtCtxK(ctx.tokens)
      : ctx.historyTokens
        ? "估算约 " + fmtCtxK(ctx.historyTokens) + " tok"
        : "尚未计量"
  const badge = ctx.compacted
    ? "待下轮计量"
    : ctx.window
      ? "窗口 " + fmtCtxK(ctx.window)
      : "待计量"
  main.append(el("strong", primary))
  hero.append(main, el("span", badge, "ctxHeroBadge"))
  return hero
}

function cleanMemoryPreview(raw = "") {
  return String(raw || "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function dedupeSummaryPreview(goal = "", summary = "") {
  const cleanSum = cleanMemoryPreview(summary)
  const cleanGoal = cleanMemoryPreview(goal)
  if (!cleanSum || !cleanGoal) return cleanSum
  const head = cleanGoal.slice(0, Math.min(cleanGoal.length, 48))
  if (head.length >= 16 && cleanSum.startsWith(head)) {
    const arrow = cleanSum.indexOf("→")
    if (arrow > 0 && arrow <= cleanGoal.length + 20) {
      const rest = cleanSum.slice(arrow + 1).trim()
      if (rest) return rest
    }
  }
  return cleanSum
}

function openMemoryFullModal(view) {
  const closeBtn = btn("关闭", () => $("dialog").close(), "primary")
  closeBtn.type = "button"
  modal("对话记忆详情", memoryDetails(view,el), dialogActions(closeBtn,el("span")))
}

function memoryItemCount(view) {
  return memorySections(view).reduce((n,section)=>n+section.items.length,0)
}

function contextMemoryPanel(view,saveNote,disabled=false) {
  const memory=view.memory || {}
  const before=memory.temporary || ""
  const wrap=el("div","","ctxMemPane")

  // 1. Temporary requirement: collapsed single-line trigger or compact note card, expanded only when editing
  const tempHost=el("div","","ctxTempHost")
  let editing=false
  function paintTemp() {
    tempHost.replaceChildren()
    if (!editing) {
      if (!before) {
        const addBtn = btn("", () => {
          if (disabled) return
          editing = true
          paintTemp()
          tempHost.querySelector("textarea")?.focus()
        }, "ctxTempAddBtn")
        addBtn.type = "button"
        addBtn.disabled = disabled
        addBtn.append(icon("plus", 13), el("span", disabled ? "本轮结束后可添加临时要求" : "添加临时要求（仅当前对话）"))
        tempHost.append(addBtn)
      } else {
        const card = el("div", "", "ctxTempCard")
        const top = el("div", "", "ctxTempCardHead")
        top.append(el("strong", "临时要求"))
        const tools = el("div", "", "ctxTempTools")
        const editBtn = btn("编辑", () => {
          editing = true
          paintTemp()
          tempHost.querySelector("textarea")?.focus()
        }, "ctxMiniLink")
        editBtn.type = "button"
        editBtn.disabled = disabled
        const delBtn = btn("清除", async () => {
          delBtn.disabled = editBtn.disabled = true
          try {
            await saveNote("", before)
            $("#contextPopover")?.hidePopover()
            updateSend()
          } catch (e) { report(e); paintTemp() }
        }, "ctxMiniLink danger")
        delBtn.type = "button"
        delBtn.disabled = disabled
        tools.append(editBtn, delBtn)
        top.append(tools)
        card.append(top, el("div", before, "ctxTempPreview"))
        tempHost.append(card)
      }
      return
    }
    const editor=el("textarea","","ctxNote")
    editor.placeholder="仅用于当前对话，例如：只检查登录流程、不要改动公共样式"
    editor.setAttribute("aria-label","临时要求")
    editor.value=before
    editor.maxLength=2000
    editor.rows=2
    editor.disabled=disabled
    const actions=el("div","","ctxTempEditFoot")
    const hint=el("small",disabled?"本轮结束后可编辑":"保存后将重建会话","ctxNoteHint")
    const cancel=btn("取消",()=>{editing=false;paintTemp()},"ctxMiniBtn")
    const save=btn("保存",()=>apply(editor.value.trim()),"ctxMiniBtn primary")
    cancel.type=save.type="button"
    async function apply(value) {
      save.disabled=cancel.disabled=true
      try {
        await saveNote(value,before)
        $("#contextPopover")?.hidePopover()
        updateSend()
      } catch(e) { hint.textContent=e.message; refresh() }
    }
    function refresh(){
      save.disabled=disabled || editor.value.trim()===before
      cancel.disabled=false
    }
    editor.oninput=refresh
    editor.onkeydown=e=>{
      if((e.ctrlKey||e.metaKey)&&e.key==="Enter"&&!save.disabled){e.preventDefault();save.click()}
      if(e.key==="Escape"){e.stopPropagation();cancel.click()}
    }
    refresh()
    actions.append(hint,cancel,save)
    tempHost.append(editor,actions)
  }
  paintTemp()
  wrap.append(tempHost)

  const sections=memorySections(view)
  for(const {key,label,items} of sections){
    if(key==="temporary")continue
    const sec=el("div","","ctxMemBlock")
    const head=el("div","","ctxMemBlockHead")
    head.append(el("strong",label))
    const badge=key==="summary"&&memory.coverage?.turns?memory.coverage.turns+" 轮":items.length>1?String(items.length):""
    if(badge)head.append(el("span",badge,"ctxMemBadge"))
    const raw=items.map(item=>item.text).join("；")
    const text=key==="summary"?dedupeSummaryPreview(memory.goal,raw):cleanMemoryPreview(raw)
    const preview=el("div",text,"ctxMemText "+(key==="summary"?"clamp3":"clamp2"))
    preview.title=raw
    sec.append(head,preview)
    wrap.append(sec)
  }
  if (!sections.length) {
    wrap.append(el("div", "暂无已沉淀的目标、确认记录或历史摘要。", "ctxMemEmpty"))
  } else {
    const fullBtn = btn("", () => {
      $("#contextPopover")?.hidePopover()
      openMemoryFullModal(view)
    }, "ctxMemFullBtn")
    fullBtn.type = "button"
    fullBtn.append(el("span", "查看完整记忆"), icon("external", 12))
    wrap.append(fullBtn)
  }
  return wrap
}

function buildInjectionBar(report) {
  if (!report?.tokens) return null
  const bar = el("div", "", "ctxInjBar")
  const layers = [['L1','常驻指令','injL1'],['L2','项目记忆','injL2'],['L3','对话与资料','injL3'],['L0','当前输入与协议','injL0']]
  for (const [layer, label, dotCls] of layers) {
    const tokens = (report.rows || []).filter(r => r.layer === layer).reduce((n, r) => n + (r.tokens || 0), 0)
    if (!tokens) continue
    const w = Math.max(3, (tokens * 100) / Math.max(report.tokens, 1))
    const seg = el("span", "", "ctxSeg " + dotCls)
    seg.style.width = w.toFixed(1) + "%"
    seg.title = `${label}：≈${fmtCtxK(tokens)} tok`
    bar.append(seg)
  }
  return bar.childElementCount ? bar : null
}

function injectionDetails(report) {
  if(!report)return null
  const box=el('div','','ctxInjection')
  const fmtTok=n=>n>=1000?(n/1000).toFixed(1).replace(/\.0$/,'')+'k':String(n||0)
  const head=el('div','','ctxInjHead')
  const title=el('span','本轮发送估算','ctxInjTitle')
  title.title='仅统计 Fugue 发送的文本估算值，不含供应商内部上下文'
  const total=el('span',`${(report.chars||0).toLocaleString()} 字 · ≈${fmtTok(report.tokens)} tok`,'ctxInjTotal')
  head.append(title,total)
  box.append(head)
  const bar = buildInjectionBar(report)
  if (bar) box.append(bar)
  const emptyLayers = []
  const openables = []
  for(const [layer,label,dotCls] of [['L1','常驻指令','injL1'],['L2','项目记忆','injL2'],['L3','对话与资料','injL3'],['L0','当前输入与协议','injL0']]){
    const rows=(report.rows||[]).filter(row=>row.layer===layer)
    const sum=key=>rows.reduce((n,row)=>n+(row[key]||0),0)
    const chars=sum('chars'),tokens=sum('tokens'),count=sum('count')
    const hasCached = rows.some(row => row.cached)
    if (!chars && !hasCached) {
      emptyLayers.push(label)
      continue
    }
    const pct=chars?Math.round(100*tokens/Math.max(report.tokens,1)):0
    const sources=rows.map(row=>[row.source,row.cached?'已复用':row.tokens?'≈'+fmtTok(row.tokens)+' tok':'',
      row.budget?'参考预算 '+fmtTok(row.budget):'',row.trimmed?'已节选':'',row.essential?'必要内容':''].filter(Boolean).join(' · ')).join('\n')
    const expandable=!!sources
    const rowEl=el(expandable?'details':'div','','ctxInjRow'+(expandable?'':' isEmpty'))
    const summary=el(expandable?'summary':'div','','ctxInjSummary')
    summary.append(
      el('i','','ctxDot '+dotCls),
      el('span',label+(layer==='L2'&&count?` (${count})`:''),'ctxInjName'),
      el('span',chars?`${chars.toLocaleString()} 字`:'已复用','ctxInjVal'),
      el('span',chars?`${pct}%`:'—','ctxInjPct')
    )
    rowEl.append(summary)
    if(expandable){
      rowEl.append(el('div',sources,'ctxInjSources'))
      openables.push(rowEl)
    }
    box.append(rowEl)
  }
  if(report.requests?.length>1){
    const perRequest=el('details','','ctxInjRow ctxInjReqs')
    const sumEl=el('summary','','ctxInjSummary')
    sumEl.append(
      el('i','','ctxDot segRemain'),
      el('span',`分次请求 (${report.requests.length})`,'ctxInjName'),
      el('span','','ctxInjVal'),
      el('span','','ctxInjPct')
    )
    const lines=report.requests.map((r,i)=>{
      const parts=(r.rows||[]).map(x=>`${x.layer} ${x.chars}字`).join(' · ')
      return `#${i+1} · ${r.chars} 字 · ≈${fmtTok(r.tokens)} tok`+(parts?` (${parts})`:'')
    }).join('\n')
    perRequest.append(sumEl,el('div',lines,'ctxInjSources'))
    openables.push(perRequest)
    box.append(perRequest)
  }
  for (const det of openables) {
    det.ontoggle = () => {
      if (!det.open) return
      for (const other of openables) if (other !== det) other.open = false
    }
  }
  if (emptyLayers.length) {
    box.append(el('div', '未注入：' + emptyLayers.join(' · '), 'ctxInjEmptyLine'))
  }
  return box
}

function buildContextPopoverTabs(tabs) {
  const list = tabs.filter(Boolean)
  const nav = el("div", "", "ctxTabs")
  nav.setAttribute("role", "tablist")
  const panels = el("div", "", "ctxTabBody")
  const controllers = new Map()
  function select(id) {
    for (const [key, item] of controllers) {
      const on = key === id
      item.btn.setAttribute("aria-selected", String(on))
      item.pane.hidden = !on
    }
  }
  for (const t of list) {
    const b = btn("", () => select(t.id), "ctxTabBtn")
    b.type = "button"
    b.setAttribute("role", "tab")
    b.append(el("span", t.label))
    if (t.dot) b.append(el("i", "", "ctxTabDot"))
    else if (t.badge) b.append(el("small", t.badge, "ctxTabCount"))
    const pane = el("div", "", "ctxTabPane")
    pane.setAttribute("role", "tabpanel")
    pane.append(...(t.nodes || []).filter(Boolean))
    nav.append(b)
    panels.append(pane)
    controllers.set(t.id, { btn: b, pane })
  }
  select(list[0]?.id)
  return { nav, panels, select }
}

function syncContinuousCtxButton() {
  const ctxBtn = $("#chatCtxBtn")
  if (!ctxBtn) return
  const isHub = !!starter?.computer
  const isProjectHub = !!starter && !starter.computer
  const thread = isHub ? control.thread : ((isProjectHub || activeWorkTab === "console") ? discussion.thread : null)
  const turns = thread?.activeTurns || 0
  const hasCtx = turns > 0 || thread?.summaryChars || thread?.memory?.temporary || thread?.memory?.decisions?.length
  ctxBtn.hidden = !hasCtx
  if (!hasCtx) return
  const usage = thread.measurement || {}
  const pct = usage.pct || 0
  const level = pct >= 80 ? "high" : pct >= 55 ? "warn" : "low"
  ctxBtn.dataset.level = level
  ctxBtn.replaceChildren(paintSmallCtxRing(pct), el("span", usage.pct!=null ? contextPercent(usage) : turns ? turns+" 轮" : "上下文"))
  ctxBtn.title = "上下文 · 历史估算 " + fmtCtxK(thread.historyTokens) + " tok · 查看记忆或压缩"
  ctxBtn.onclick = () => {
    const pop = $("#contextPopover")
    if (!pop) return
    if (pop.matches(":popover-open")) return pop.hidePopover()
    const activeToken = isHub
      ? (control.assignment || state?.scheduling?.planner || "")
      : activeDiscussionModel(root)
    const modelLabel = usage.agent ? shortContextModel(usage.agent,usage.model) : shortContextModelFromToken(activeToken)

    const head = el("div", "", "ctxPopHead")
    const headLeft = el("div", "", "ctxPopTitleGroup")
    headLeft.append(el("strong", "上下文"))
    if (modelLabel) {
      headLeft.append(el("span", "·", "ctxPopSep"), el("span", modelLabel, "ctxModelSub"))
      headLeft.title = modelLabel
    }
    head.append(headLeft, el("span", isHub ? "总览对话" : "持续对话", "ctxModePill"))

    const hero = contextHero({...usage,historyTokens:thread.historyTokens,compacted:!turns&&!!thread.summaryChars},level)
    const barWrap = el("div", "", "ctxSegBar")
    const barFill = el("span", "", "ctxSeg " + (level === "high" ? "segHigh" : level === "warn" ? "segInput" : "segCacheRead"))
    barFill.style.width = pct + "%"
    barWrap.append(barFill)
    const meta = el("div", "", "ctxPopMeta")
    const counts=[turns?turns+" 轮对话":"",thread.compressed?"已压缩 "+thread.compressed+" 轮":"",
      thread.linkedUpdates?"任务更新 "+thread.linkedUpdates+" 条":""].filter(Boolean)
    meta.append(el("span", counts.join(" · ") || "临时要求"),
      el("span", usage.resumed ? "上次复用会话" : usage.agent ? "上次新建会话" : "仅当前对话"))

    const acts = el("div", "", "ctxPopActions")
    const compactBtn = btn("压缩上下文", async () => {
      pop.hidePopover()
      try {
        if (isHub) await control.compactContext()
        else await discussion.compactContext()
        updateSend()
      } catch (e) { report(e) }
    }, "ctxCompactPrimary")
    compactBtn.type = "button"
    compactBtn.disabled = turns === 0
    const resetBtn = btn(isHub ? "新话题" : "新对话", async () => {
      pop.hidePopover()
      if (isHub && !confirm("接下来将从全新上下文开始。历史消息和已保存的说明都会保留。")) return
      try {
        if (isHub) await control.resetContext()
        else await discussion.change('new')
        updateSend()
      } catch (e) { report(e) }
    }, "ctxSwitchBtn")
    resetBtn.type = "button"
    acts.append(compactBtn, resetBtn)

    const memCount = memoryItemCount(thread)
    const hasTemp = !!thread?.memory?.temporary
    const injNode = injectionDetails(thread?.injection)
    const memory = contextMemoryPanel(thread,(text,before)=>{
      const update={id:thread.id,text,before}
      return isHub ? control.updateNote(update) : discussion.change("working-note",update)
    },!!(isHub?control.stopKey:discussion.stopKey))

    let switchTab = () => {}
    const quickStrips = []
    if (hasTemp) {
      const noteStrip = btn("", () => switchTab("memory"), "ctxMiniStrip warm")
      noteStrip.type = "button"
      noteStrip.append(el("span", "临时要求：" + thread.memory.temporary, "ctxMiniStripText"), icon("right", 12))
      quickStrips.push(noteStrip)
    }
    if (thread?.injection?.tokens) {
      const injStrip = btn("", () => switchTab("injection"), "ctxMiniStrip")
      injStrip.type = "button"
      const miniBar = buildInjectionBar(thread.injection)
      const label = el("span", `本轮注入 ≈${fmtCtxK(thread.injection.tokens)} tok`, "ctxMiniStripText")
      injStrip.append(...(miniBar ? [miniBar] : []), label, icon("right", 12))
      quickStrips.push(injStrip)
    }

    const tabbed = buildContextPopoverTabs([
      {
        id: "overview",
        label: "概览",
        nodes: [hero, ...(usage.pct!=null?[barWrap]:[]), meta, ...quickStrips, acts],
      },
      {
        id: "memory",
        label: "记忆",
        dot: hasTemp,
        badge: !hasTemp && memCount ? String(memCount) : "",
        nodes: [memory],
      },
      injNode ? { id: "injection", label: "注入", nodes: [injNode] } : null,
    ])
    switchTab = tabbed.select
    pop.replaceChildren(head, tabbed.nav, tabbed.panels)
    pop.showPopover()
    anchorPopover(pop, ctxBtn, { alignEnd: true, required: 240 })
  }
}

function runTabState(r) {
  if (!r) return "done";
  if (r.status === "draft") return "draft";
  if(r.quotaWait)return "waiting"
  if (["running", "starting"].includes(r.status)) return "running";
  if (["review_ready", "needs_approval"].includes(r.status)) return "review";
  if (["failed", "blocked", "interrupted"].includes(r.status)) return "warn";
  return "done";
}
const planningJobs=new Map()
const draftTaskTabs = new Map()
function emptyTaskDraft(d){
  const c=d.composer
  return !d.text?.trim()&&!d.plan&&!d.planning&&!d.error&&!c?.files?.length&&!c?.refs?.length&&!c?.taskRefs?.length&&!c?.selectedSkills?.length
}
const activeDraftTask = () => (!starter && draftTaskTabs.has(activeWorkTab)) ? draftTaskTabs.get(activeWorkTab) : null

function saveCurrentComposerDraft() {
  const cur = draftTaskTabs.get(activeWorkTab)
  if (cur) {
    cur.composer=composerSnapshot()
    cur.text = cur.composer.text
    cur.composerMode = composerMode || ""
    cur.autoVerify = composerMode === "goal"
  } else if (activeWorkTab === "console" && !starter && root) {
    composerDrafts.set(root,composerSnapshot())
  }
}

function syncDraftTaskView() {
  const draft = activeDraftTask()
  const stage = $("#consoleStage")
  const host = $("#draftTaskStage")
  if (stage) stage.classList.toggle("inDraftTask", !!draft)
  if (host) host.hidden = !draft
  if (draft) {
    $("#inbox").hidden = false
    renderDraftTaskStage(draft.id)
  }
}

async function openNewTaskTab(targetRoot = root, initialText = '') {
  if (sending) return
  saveCurrentComposerDraft()
  preferences(false)
  usage.close()
  if (starter && !sending) leaveStarter()
  if (targetRoot && targetRoot !== root) await switchTo(targetRoot)
  if (!state?.listed) return
  await planGoal.leave()
  // Reuse an existing empty draft for this project instead of piling up empty drafts.
  const currentDraft = activeDraftTask()
  if (currentDraft && !initialText && emptyTaskDraft(currentDraft)) {
    requestAnimationFrame(() => $("#quick").focus())
    return
  }
  const reusable = [...draftTaskTabs.values()].find(d => d.root === root && emptyTaskDraft(d))
  if (reusable && !initialText) {
    selected = null
    activeWorkTab = reusable.id
    lastTaskTab = reusable.id
    restoreComposer(reusable.composer)
    showSurface('console')
    syncDraftTaskView()
    updateSend()
    paintWorkTabs()
    if (compactSidebar.matches) setSidebar(false)
    requestAnimationFrame(() => $("#quick").focus())
    return
  }
  const id = 'draft-' + crypto.randomUUID()
  const defaultExec = state?.scheduling?.executor || state?.scheduling?.planner || projectAssignment() || (state?.agents?.[0] ? '@' + state.agents[0] : '')
  draftTaskTabs.set(id, {
    id,
    root,
    usageId: crypto.randomUUID(),
    title: '新任务',
    text: initialText || '',
    launchMode: 'direct',
    manualAssignment: defaultExec,
    composerMode: '',
    autoVerify: false,
    plan: null,
    planning: false,
    error: '',
  })
  selected = null
  activeWorkTab = id
  lastTaskTab = id
  restoreComposer({text:initialText})
  showSurface('console')
  syncDraftTaskView()
  updateSend()
  paintWorkTabs()
  if (compactSidebar.matches) setSidebar(false)
  requestAnimationFrame(() => $("#quick").focus())
}

async function commitDraftPlan(draft, saveOnly = false, automatic = false) {
  const plan = draft?.plan
  if (!plan || draft.planning) return
  const grant = settings.nextGrant(draft.root)
  const grantMode = grant?.mode
  const effectivePerm = plan.readOnly ? 'readonly' : plan.permissionPicked ? plan.taskPermission : grantMode || state?.permission || 'default'
  if(grant&&grantMode!==effectivePerm&&!plan.readOnly)return report('本次授权与方案权限不同，请先核对权限。')
  if (!saveOnly && plan.taskPermission && plan.taskPermission !== effectivePerm && !plan.readOnly)
    return report('权限已变化，请重新核对任务权限后提交。')
  draft.cancelled = false
  draft.planning = true
  draft.error = ''
  renderDraftTaskStage(draft.id)
  updateSend()
  try {
    await notebook.flush()
    const fresh = await api('state', { root: draft.root })
    const policy=fresh.scheduling||state.scheduling
    const expectedDefault = plan.plannerDefault || plan.plannerChoice
    if(plan.plannerChoice&&expectedDefault&&policy.planner!==expectedDefault)throw Error('主 Agent 已变更，请重新生成方案。')
    if(automatic&&(!semanticAutoEnabled(policy)||plan.budget?.low))throw Error('自动开始条件已变化，请核对后手动确认。')
    const source = saveOnly ? {} : await chooseLocal(draft.root, !automatic && directMode() && activeWorkTab===draft.id)
    if (root !== draft.root || grant !== settings.nextGrant(draft.root) || fresh.bindingRevision !== state.bindingRevision) throw Error('项目或权限已变化，请重新核对。')
    const fallbackTok = '@' + (inheritedAgent(policy) || composerAgent())
    const steps = buildSubmitSteps(plan.steps, s => ({
      token: s.assignment || s.hint?.token || fallbackTok,
      dynamic: !s.assignment && !!plan.auto,
    }))
    const access = saveOnly || effectivePerm === 'readonly' ? {} :
      grant ? settings.consumeGrant(draft.root) : effectivePerm === 'full' ? {fullAccess:true} : {taskPermission:effectivePerm}
    if (!saveOnly && effectivePerm === 'full' && !grant && !confirm('允许本次任务完全访问？')) throw Error('已取消执行。')
    if(draft.cancelled)throw Error('已停止提交。')
    if (!saveOnly && grant) settings.completeGrant(grant)
    const started = await api('workflow', {
      root: draft.root,
      op: 'submit-goal',
      ...source, ...access, automatic, saveOnly,
      usageId: draft.usageId, version: plan.version, bindingRevision: fresh.bindingRevision,
      planIds: plan.planIds,
      revision: fresh.plan.revision,
      title: plan.title,
      originalRequest: plan.originalRequest,
      planner: plan.plannerChoice,
      smart: !!plan.auto,
      assignment: fallbackTok,
      allowDelegation: plan.allowDelegation,
      parallel: plan.parallel !== false && policy.concurrency !== 1,
      steps,
      checks: plan.checks,contract:plan.contract,
      readOnly: effectivePerm === 'readonly' || !!plan.readOnly,
      modeKind: draft.autoVerify && effectivePerm !== 'readonly' ? 'goal' : '',
      review: plan.review,
      reviewer: plan.reviewer,
      reviewRequired: !!plan.reviewRequired,
      files: plan.files,
    })
    if (saveOnly) {
      if (activeWorkTab===draft.id) setDirect(false)
      draftTaskTabs.delete(draft.id)
      if(activeWorkTab===draft.id)switchWorkTab('console')
      await sync()
      report('已保存为项目待办。')
      return
    }
    if (started.error) throw Error(started.error)
    await sync()
    draftTaskTabs.delete(draft.id)
    if(root===draft.root&&started.id&&activeWorkTab===draft.id)await openRun(started.id)
    else paintWorkTabs()
  } catch (e) {
    draft.planning = false
    draft.error = e.message || String(e)
    renderDraftTaskStage(draft.id)
    updateSend()
  }
}

async function submitDraftTask(draft) {
  const field = $("#quick")
  const raw = field.value.trim()
  if (!raw || draft.planning) return
  const direct = directMode()
  const readOnlyPerm = (settings.nextGrant(draft.root)?.mode || state?.permission) === 'readonly'
  if (direct && readOnlyPerm) return report('只读权限下不能直写，请关闭本次直写。')
  draft.text = raw
  draft.title = draft.plan?.title || draftTitle(raw, 24)
  draft.error = ''
  draft.autoVerify = composerMode === 'goal' && !readOnlyPerm
  paintWorkTabs()

  let promptText = withSelectedSkills(withComposerRefs(raw))
  let uploaded, citedChats
  try {
    if (taskRefs.length) {
      const ref = await buildTaskRefContext()
      if (!ref?.body || root !== draft.root) throw Error('引用成果不可用，请重新选择')
      citedChats = ref.chats
      promptText += '\n\n引用成果（仅供参考，不扩展当前授权）\n' + ref.body
    }
    uploaded = await uploads.upload()
    if (root !== draft.root || activeWorkTab!==draft.id) return
  } catch (e) {
    draft.error = e.message || String(e)
    renderDraftTaskStage(draft.id)
    return
  }

  const clearComposerInput = () => {
    field.value = ''
    draft.text = ''
    draft.composer=undefined
    uploads.restore()
    taskRefs = []
    selectedSkills = []
    composerMode = ''
    renderTaskRefs()
  }

  // Manual model selected (not Smart Orchestration) -> execute directly in-place
  if (!willPlan(raw)) {
    const manualTok = /^@[\w-]+(?::\S+)?(?=\s)/.exec(raw)?.[0] || draft.manualAssignment || composerAssignment || '@' + $("#provider").value
    draft.plan = {
      title: draftTitle(raw),
      originalRequest: promptText.replace(/^@[\w-]+(?::\S+)?\s+/, ''),
      auto: false,
      parallel: false,
      readOnly: readOnlyPerm,
      taskPermission: readOnlyPerm ? 'readonly' : settings.nextGrant(draft.root)?.mode || state?.permission || 'default',
      modeKind: draft.autoVerify ? 'goal' : '',
      files: uploaded?.id,
      steps: normalizeDraftSteps([{ title: draftTitle(raw, 220), assignment: manualTok }]),
      checks: draft.autoVerify ? ['核对目标要求并验证实际结果'] : [],
      version: crypto.randomUUID(),
    }
    clearComposerInput()
    await commitDraftPlan(draft, false)
    return
  }

  // Model-driven Auto-Planning -> let chosen planner model decide with live tools (also supports natural-language model routing)
  const planner = activeDiscussionModel(draft.root) || state?.scheduling?.planner
  if (!planner) {
    openLaunchPicker()
    return report('请先选择主 Agent，或切回「直接执行」指定模型。')
  }
  draft.submitted=raw
  draft.cancelled=false
  draft.startedAt=Date.now()
  clearComposerInput()
  draft.planning = true
  renderDraftTaskStage(draft.id)
  updateSend()
  try {
    const fresh = await api('state', { root: draft.root })
    const refine = draft.plan
      ? {
          steps: draft.plan.steps.map((s, i) => `${i + 1}. ${s.title} ${s.assignment || s.hint?.token || ''}`).join('\n') + '\n调整要求：' + promptText,
          checks: draft.plan.checks,
        }
      : undefined
    if(draft.cancelled)throw Error('已停止规划。')
    const res = await api('workflow', {
      root: draft.root,
      op: 'outline-goal',
      modelDriven: true, independent: true, naturalRouting: true, direct,
      routingText: promptText,
      reference: citedChats?.length ? {chats:citedChats} : undefined,
      pool: fresh.scheduling?.pool || [],
      allowDelegation: draft.plan?.allowDelegation,
      parallel: draft.plan?.parallel,
      smart: true,
      selfCheck: true,
      revision: fresh.plan.revision,
      usageId: draft.usageId,
      planner,
      assignment: '@' + (inheritedAgent(state.scheduling) || composerAgent()),
      title: draft.plan?.title || draftTitle(raw),
      originalRequest: draft.plan?.originalRequest || promptText,
      readOnly: readOnlyPerm,
      taskPermission:settings.nextGrant(draft.root)?.mode || state?.permission || 'default',
      modeKind: draft.autoVerify ? 'goal' : '',
      files: uploaded?.id || draft.plan?.files,
      language: document.documentElement.lang,
      refine,
    })
    if(draft.cancelled)throw Error('已停止规划。')
    const steps = normalizeDraftSteps((res.steps || [raw]).map((t, i) => ({
      title: t,
      hint: res.hints?.[i],
      assignment: res.hints?.[i]?.choice === 'explicit' ? res.hints[i].token : '',
    })))
    const isReadOnly = readOnlyPerm
    draft.plan = {
      title: draftTitle(res.label || draft.plan?.title || raw),
      planIds: [...new Set([...(draft.plan?.planIds || []), res.planId].filter(Boolean))],
      originalRequest: draft.plan?.originalRequest || promptText,
      explanation: res.explanation || '',
      auto: true,
      contract: res.contract,
      startable: res.startable === true,
      parallel: res.parallel !== false,
      allowDelegation: res.allowDelegation,
      plannerChoice: planner,
      plannerDefault: fresh.scheduling?.planner || state?.scheduling?.planner || '',
      readOnly: isReadOnly,
      taskPermission: isReadOnly ? 'readonly' : (settings.nextGrant(draft.root)?.mode || state?.permission || 'default'),
      modeKind: draft.autoVerify && !isReadOnly ? 'goal' : undefined,
      files: uploaded?.id || draft.plan?.files,
      steps,
      review: res.review,
      reviewRequired: !!res.reviewRequired,
      budget: res.budget,
      checks: normalizeAcceptance(res.checks ?? res.acceptance),
      version: crypto.randomUUID(),
      awaiting: true,
    }
    draft.title = draft.plan.title
    draft.planning = false
    delete draft.submitted
    paintWorkTabs()
    if (!draft.cancelled && activeWorkTab===draft.id && !field.value.trim() && semanticAutoEnabled(state.scheduling) && !refine && !isReadOnly && !res.budget?.low &&
        !directMode() && res.autoStart === true &&
        draft.plan.startable === true) {
      await commitDraftPlan(draft, false, true)
      return
    }
    renderDraftTaskStage(draft.id)
    updateSend()
  } catch (e) {
    draft.planning = false
    draft.error = draft.cancelled?'已停止规划。':e.message || String(e)
    if(!draft.text&&draft.submitted)draft.text=draft.submitted
    if(activeWorkTab===draft.id&&!field.value)field.value=draft.text
    paintWorkTabs()
    renderDraftTaskStage(draft.id)
    updateSend()
  }
}

function renderDraftTaskStage(tabId) {
  const host = $("#draftTaskStage")
  const draft = draftTaskTabs.get(tabId)
  if (!host || !draft || activeWorkTab !== tabId) return
  host.replaceChildren()

  if (!draft.plan && !draft.planning && !draft.error) {
    const empty = el('div', '', 'discussionEmpty')
    empty.append(el('strong', '新任务'))
    host.append(empty)
    return
  }

  if (draft.error) {
    host.append(el('p', draft.error, 'error'))
  }
  if (draft.planning) {
    const spin = el('div', '', 'planLiveHead')
    const phaseText = draft.plan && !draft.plan.auto
      ? '正在启动任务…'
      : draft.plan
        ? '正在派发任务…'
        : '正在分析任务与模型分工…'
    spin.append(el('i', '', 'planLiveSpinner'), el('span', phaseText, 'planLivePhase'))
    if(draft.submitted)host.append(el('div',draft.submitted,'userNote'))
    host.append(spin)
  }
  if (draft.plan && !draft.planning) {
    if (draft.plan.explanation) {
      const exp = el('div', '', 'discussionReply')
      exp.append(flowView({ el, btn, api, modal, report, project: draft.root, workTools, openDocument: docs.open }).prose(draft.plan.explanation))
      host.append(exp)
    }
    host.append(renderPlanConfirmCard({
      plan: draft.plan,
      busy: !!draft.planning,
      el,
      icon,
      assignmentTitle,
      onPatch: (p) => {
        if(p.permission){
          draft.plan.taskPermission=p.permission
          draft.plan.permissionPicked=true
          draft.plan.readOnly=p.permission==='readonly'
          if(draft.plan.readOnly||draft.plan.modeKind==='plan')p.autoVerify=false
          draft.plan.version=crypto.randomUUID()
        }
        if (typeof p.autoVerify === 'boolean') {
          draft.autoVerify = p.autoVerify
          draft.plan.modeKind = p.autoVerify ? 'goal' : undefined
          composerMode = p.autoVerify ? 'goal' : ''
          renderTaskRefs()
        }
        renderDraftTaskStage(tabId)
      },
      onPickModel: (stepIndex, step, anchor) => {
        openUnifiedModelPicker({
          anchor,
          popoverEl: $('#followupModelMenu'),
          currentToken: stepIndex < 0 ? (draft.plan.reviewer || draft.plan.review?.token || '') : (step.assignment || step.hint?.token || ''),
          allowedAgents: stepIndex < 0 ? state?.reviewAgents : undefined,
          onSelect: (token) => {
            if (stepIndex < 0) draft.plan.reviewer = token
            else draft.plan.steps[stepIndex].assignment = token
            renderDraftTaskStage(tabId)
          },
        })
      },
      onConfirm: () => commitDraftPlan(draft, false),
      onSave: () => commitDraftPlan(draft, true),
      onCancel: () => { setDirect(false); draft.plan = null; renderDraftTaskStage(tabId); updateSend() },
    }))
  }
}

function showPlanning(job){
  sidePreview?.reset()
  if(activeSideTab==="preview")setSideTabVisual("files")
  selected=null
  activeWorkTab=job.id
  $('#panel').hidden = false
  showSurface('task')
  const stop=btn('',async()=>{
    stop.disabled=true
    try{await api('plan-cancel',{root:job.root})}catch(error){report(error);stop.disabled=false}
  },'planStopBtn','停止规划')
  stop.append(icon('stop',11),el('span','停止'))
  const row=el('div','','planLiveHead')
  job.statusText=el('span',job.phase,'planLivePhase')
  row.append(el('i','','planLiveSpinner'),job.statusText)
  $("#panel").replaceChildren(taskHeader(job.title,stop),row)
  paintWorkTabs()
}
async function launchAuto(data,clear){
  const {root:project,draft}=data
  if(planningJobs.has(project))throw Error('主 Agent 正在准备任务')
  const grant=settings.nextGrant(project)
  const access=settings.consumeGrant(project)
  if(grant)settings.completeGrant(grant)
  const job={root:project,id:'planning-'+draft.usageId,title:draft.title,status:'starting',phase:'正在规划'}
  planningJobs.set(project,job)
  clear()
  showPlanning(job)
  finishPlanning(job,{...data,...access}).catch(report)
}
async function finishPlanning(job,data){
  const project=job.root
  let result
  try{
    result=await api('auto-plan',data)
  }catch(error){
    result={error:error.message}
  }
  if(result.id&&root===project)await sync().catch(report)
  planningJobs.delete(project)
  if(root!==project)return
  const focused=activeWorkTab===job.id
  if(result.error){
    if(focused)switchWorkTab('console')
    await sync()
    if(root!==project)return
    if(!result.pending){
      await planGoal.restore(project)
      if(!result.stage&&!$('#quick').value)$('#quick').value=data.draft.originalRequest
      updateSend()
    }
    return report([result.pending?'已保存到待处理':result.stage,result.error].filter(Boolean).join(' · '))
  }
  if(focused)await openRun(result.id)
  else paintWorkTabs()
}
let settingsReturnTab = 'console'
function leaveProjectSettings() {
  if (activeWorkTab !== 'project-settings') return
  const target = settingsReturnTab && settingsReturnTab !== 'project-settings' ? settingsReturnTab : 'console'
  if (target === 'console') {
    switchWorkTab('console')
    return
  }
  const valid = (state?.runs || []).some(r => r.id === target) || draftTaskTabs.has(target) || planningJobs.get(root)?.id === target
  switchWorkTab(valid ? target : 'console')
}
function taskPins(project){
  try{
    const ids=JSON.parse(localStorage.getItem('fugue-task-pins:'+project)||'[]')
    return Array.isArray(ids)?[...new Set(ids.filter(id=>typeof id==='string'))]:[]
  }catch{return []}
}
function saveTaskPins(project,ids){
  const key='fugue-task-pins:'+project
  if(ids.length)localStorage.setItem(key,JSON.stringify(ids))
  else localStorage.removeItem(key)
}
function paintTaskPins(list,byId){
  const trigger=$('#taskShelf'),menu=$('#taskShelfMenu')
  trigger.hidden=true
  if(starter||!state.listed||activeWorkTab==='project-settings'){
    menu.hidePopover()
    return
  }
  const saved=taskPins(root)
  const ids=saved.filter(id=>byId.has(id)&&!byId.get(id).archived)
  if(saved.length!==ids.length&&!state.skippedRuns)saveTaskPins(root,ids)
  const other=ids.filter(id=>id!==activeWorkTab)
  const capacity=$('.workHeader').clientWidth>=800?2:$('.workHeader').clientWidth>=640?1:0
  const visible=other.slice(0,capacity)
  for(const id of visible){
    const item=byId.get(id)
    const title=readable(item.goalCaption||item.goalTitle||item.title||'任务')
    const tab=btn('',()=>switchWorkTab(id),'backgroundTaskTab',title)
    tab.dataset.runId=id
    tab.append(icon('pin',13),el('span',title))
    tab.oncontextmenu=e=>{
      e.preventDefault()
      showTaskContextMenu({...item,root},tab,e.clientX,e.clientY)
    }
    list.append(tab)
  }
  const drafts=[...draftTaskTabs.values()].filter(d=>d.root===root&&d.id!==activeWorkTab&&!emptyTaskDraft(d))
  const overflow=other.slice(capacity)
  if(!overflow.length&&!drafts.length){
    menu.hidePopover()
    return
  }
  trigger.hidden=false
  trigger.replaceChildren(icon(drafts.length?'edit':'pin',14),el('span',String(drafts.length+overflow.length)),icon('down',12))
  const render=()=>{
    menu.replaceChildren()
    const add=(id,title,glyph)=>{
      const item=btn('',()=>{menu.hidePopover();switchWorkTab(id)},'liveTaskOption',title)
      item.dataset.runId=id
      item.append(icon(glyph,14),el('span',title,'liveTaskTitle'))
      menu.append(item)
    }
    if(drafts.length)menu.append(el('div','任务草稿','liveTasksHead'))
    for(const d of drafts)add(d.id,d.plan?.title||draftTitle(d.text||d.submitted||d.title,45),'edit')
    if(overflow.length)menu.append(el('div','已固定','liveTasksHead'))
    for(const id of overflow){
      const r=byId.get(id)
      add(id,readable(r.goalCaption||r.goalTitle||r.title||'任务'),'pin')
    }
  }
  trigger.onclick=()=>{
    if(menu.matches(':popover-open'))return menu.hidePopover()
    render()
    menu.showPopover()
    anchorPopover(menu,trigger)
  }
  if(menu.matches(':popover-open'))render()
}
let headerBand
new ResizeObserver(([entry])=>{
  const width=entry.contentRect.width
  const band=width>=800?2:width>=640?1:0
  if(state&&width&&headerBand!==band){headerBand=band;paintWorkTabs()}
}).observe($('.workHeader'))
function paintLiveTasksCapsule(runs) {
  const wrap = $('#liveTasksWrap')
  const trigger = $('#liveTasksBtn')
  const menu = $('#liveTasksMenu')
  if (!wrap || !trigger || !menu) return
  const activeStatuses = new Set(['running', 'starting', 'needs_approval', 'review_ready'])
  const visiblePins=new Set([...$('#taskTabList').querySelectorAll('.backgroundTaskTab')].map(t=>t.dataset.runId))
  const others = (runs || []).filter(r => !r.archived && !visiblePins.has(r.id) && r.id !== activeWorkTab && activeStatuses.has(r.status))
  if (!state?.listed || starter || !others.length) {
    wrap.hidden = true
    if (menu.matches(':popover-open')) menu.hidePopover()
    return
  }
  const attention = others.filter(r => ['needs_approval', 'review_ready'].includes(r.status))
  const running = others.filter(r => ['running', 'starting'].includes(r.status))
  const dotState = attention.length ? 'review' : 'running'
  const parts = []
  if (running.length) parts.push(`${running.length} 进行中`)
  if (attention.length) parts.push(`${attention.length} 待处理`)
  wrap.hidden = false
  trigger.dataset.state = dotState
  trigger.replaceChildren(el('i', '', 'workTabDot'), el('span', parts.join(' · ')), icon('down', 12))
  trigger.firstChild.dataset.state = dotState
  trigger.title = '查看本项目其他后台活跃任务'
  trigger.onclick = () => {
    if (menu.matches(':popover-open')) return menu.hidePopover()
    menu.replaceChildren()
    menu.append(el('div', '本项目活跃任务', 'liveTasksHead'))
    for (const r of [...attention, ...running]) {
      const title = readable(r.goalCaption || r.goalTitle || r.title || '任务').trim()
      const st = runTabState(r)
      const hint = r.status === 'needs_approval' ? '需审批' : r.status === 'review_ready' ? (r.files?.length === 0 ? '待确认' : '待合并') : '运行中'
      const item = btn('', () => {
        menu.hidePopover()
        openRun(r.id).catch(report)
      }, 'liveTaskOption', title)
      const dot = el('i', '', 'workTabDot')
      dot.dataset.state = st
      item.append(dot, el('span', title, 'liveTaskTitle'), el('small', hint, 'liveTaskHint'))
      menu.append(item)
    }
    menu.showPopover()
    anchorPopover(menu, trigger, { alignEnd: true })
  }
  menu.ontoggle = () => trigger.setAttribute('aria-expanded', String(menu.matches(':popover-open')))
}
function paintWorkTabs() {
  paintRecentSelection()
  sideChatPanel?.sync()
  const consoleBtn = $("#consoleTab");
  const list = $("#taskTabList");
  if (!consoleBtn || !list) return;
  const pending=planningJobs.get(root)
  const runs = pending ? [...state.runs,pending] : state?.runs || [];
  const byId = new Map(runs.map((r) => [r.id, r]));
  if(state.listed)byId.set('project-settings',{id:'project-settings',title:document.documentElement.lang==='en'?'Project settings':'项目设置'})
  for(const [did,d] of draftTaskTabs){
    if(d.root===root)byId.set(did,{id:did,title:d.title||'新任务',status:d.planning?'starting':'draft'})
  }
  if(!['console','chat','task-preview'].includes(activeWorkTab)&&!byId.has(activeWorkTab)){
    activeWorkTab='console'
    selected=null
    restoreComposer(composerDrafts.get(root))
    showSurface('console')
  }
  const mainTabBtn=$('#projectMainTab')
  if(mainTabBtn){
    mainTabBtn.hidden=!state?.listed||!!starter||activeWorkTab==='project-settings'
    $('#agentMenuButton').hidden=mainTabBtn.hidden||activeWorkTab!=='console'
    if($('#agentMenuButton').hidden)$('#agentMenu').hidePopover()
    if(!mainTabBtn.childElementCount)mainTabBtn.append(icon('sparkle',13),el('span','主 Agent'))
    mainTabBtn.onclick=()=>switchWorkTab('console')
  }
  if(activeWorkTab!=='project-settings'&&byId.has(activeWorkTab))lastTaskTab=activeWorkTab
  $("#projectSettings").hidden=activeWorkTab!=='project-settings'
  settings.placeProject()
  paintConversationSelection()
  taskPane.select(selected)
  const home=activeWorkTab==="console"&&!starter
  consoleBtn.setAttribute("aria-selected","false")
  if(mainTabBtn)mainTabBtn.setAttribute("aria-selected",String(home))
  const name=$("#projectName").textContent
  if($('#auxAside').classList.contains('reviewExpanded'))paintDockOrigin()
  const english=document.documentElement.lang==='en'
  const intent=home&&state?.listed?(english?'Project menu':'项目菜单'):(english?'Project home':'项目主页')
  consoleBtn.setAttribute('aria-label',name+' · '+intent)
  consoleBtn.title=name+' · '+intent
  // The main conversation stays mounted while task workspaces are opened.
  const activeItem = byId.get(activeWorkTab)
  if (!activeItem) {
    list.replaceChildren()
  } else if (activeWorkTab === 'project-settings') {
    const wrap = el('div', '', 'workFocusBar settingsFocus')
    const back = btn('', leaveProjectSettings, 'workFocusBack', english ? 'Back to task' : '返回任务')
    back.append(icon('back', 14), el('span', english ? 'Back' : '返回'))
    const label = el('span', english ? 'Project settings' : '项目设置', 'workFocusSettingsTitle')
    wrap.append(back, el('span', '/', 'workFocusSep'), label)
    list.replaceChildren(wrap)
  } else {
    const st = runTabState(activeItem)
    const title = readable(activeItem.goalCaption || activeItem.goalTitle || activeItem.title || '任务').trim()
    const focus = el('div', '', 'workFocusBar taskFocus active')
    focus.dataset.runId = activeItem.id
    focus.dataset.state = st
    focus.title = title
    const dot = el('i', '', 'workTabDot')
    dot.dataset.state = st
    const menu=btn('',()=>{
      const rect=menu.getBoundingClientRect()
      showTaskContextMenu({...activeItem,root},menu,rect.left,rect.bottom+5)
    },'taskOptions','任务操作')
    menu.setAttribute('aria-label','任务操作')
    menu.append(icon('more',15))
    if(taskPins(root).includes(activeItem.id))focus.append(icon('pin',13))
    focus.append(st==='draft'?icon('edit',14):dot,el('span',title,'workFocusLabel'),menu)
    focus.oncontextmenu=e=>{e.preventDefault();menu.click()}
    const items=[]
    if(mainTabBtn&&!mainTabBtn.hidden)items.push(el('span','/','workFocusSlash'))
    items.push(focus)
    list.replaceChildren(...items)
  }
  paintTaskPins(list,byId)
  paintLiveTasksCapsule(runs)
}
async function openProjectSettings(section='',target=root){
  if(sending||!state?.projects.some(p=>p.root===target))return
  preferences(false)
  usage.close()
  await planGoal.leave()
  if(target!==root)await switchTo(target)
  if(innerWidth<980)closeTools()
  if(target!==root||!state.listed)return
  leaveStarter()
  await notebook.flush()
  if(root!==target)return
  if(activeWorkTab!=='project-settings'){
    saveCurrentComposerDraft()
    settingsReturnTab = activeWorkTab || 'console'
    if (activeWorkTab && activeWorkTab !== 'console') lastTaskTab = activeWorkTab
    activeWorkTab='project-settings'
    showSurface('settings')
    $('#inbox').hidden=true
    paintWorkTabs()
  }
  if(compactSidebar.matches)setSidebar(false)
  settings.showProject(section)
}
// Keep each live feed and its input mounted so background runs cannot take focus.
function showSurface(kind){
  const surface=$('#conversationSurface')
  const target=kind==='task'?'taskStage':kind==='settings'?'projectSettings':'consoleStage'
  for(const pane of surface.children){
    if(pane.id===target)pane.hidden=false
    else if(['consoleStage','projectSettings','taskStage'].includes(pane.id))pane.hidden=true
  }
  surface.dataset.view=kind
  if(kind!=='task'){
    const headerMeta=$('#taskHeaderMeta')
    if(headerMeta){headerMeta.hidden=true;headerMeta.replaceChildren()}
  }
  if(kind==='console')taskPane.select(null)
  syncDraftTaskView()
}
function switchWorkTab(tabId) {
  if(tabId==='project-settings')return openProjectSettings().catch(report)
  saveCurrentComposerDraft()
  if(starter&&!sending)leaveStarter()
  usage.close();
  if (tabId === "console") {
    sidePreview?.reset()
    if(activeSideTab==="preview")setSideTabVisual("new")
    activeWorkTab = "console";
    selected = null;
    if(activeSideTab==="terminal")openShell.syncTask()
    restoreComposer(composerDrafts.get(root))
    showSurface('console')
    $(".taskStageActions")?.replaceChildren();
    dock.changeTask()
    if(activeSideTab==='review')setSideTabVisual('new')
    if (state?.listed) {
      showComposer(false);
      discussion.ensureLoaded?.().then(() => {
        if (activeWorkTab === "console" && !starter && state?.listed) {
          discussion.home();
          discussion.refreshTasks(true).catch(report)
          updateSend();
        }
      }).catch(report);
    }
    updateSend();
    paintWorkTabs();
    quotaRing?.paint();
    if (!$("aside").hidden && activeSideTab === "files" && !$("aside").classList.contains("reading")) {
      docs.showFiles();
    }
    return;
  }
  if(planningJobs.get(root)?.id===tabId)return showPlanning(planningJobs.get(root))
  if(draftTaskTabs.has(tabId)){
    selected=null
    activeWorkTab=tabId
    const draft = draftTaskTabs.get(tabId)
    restoreComposer({...draft.composer,text:draft.text,composerMode:draft.composerMode||(draft.autoVerify?'goal':'')})
    showSurface('console')
    updateSend()
    paintWorkTabs()
    quotaRing?.paint()
    requestAnimationFrame(() => $("#quick").focus())
    return
  }
  if (activeWorkTab === tabId && !$("#taskStage").hidden) return;
  openRun(tabId).catch(report);
}
async function saveProjectAgent(value) {
  const project = root;
  try {
    await api("project-agent", { root: project, assignment: value });
    await sync();
    if (root === project && !$("#quick").value) resetAssignment();
  } catch (e) {
    report(e);
  }
}
async function runSavedGoals(lines, text) {
  if (startingPlan) return;
  const project = root;
  startingPlan = true;
  paintToolbar();
  try {
    const { plan } = await api("state", { root: project });
    if (project !== root || plan.text !== text)
      throw Error("任务已更新，请重新选择。");
    const result = await api("auto", {
      root: project,
      ...await chooseLocal(project),
      lines,
      revision: plan.revision,
    });
    await sync();
    if (result.error) report(result.error);
    else if (root === project && result.id) await openRun(result.id);
  } finally {
    startingPlan = false;
    paintToolbar();
  }
}
function projectAssignment() {
  return (
    [state.scheduling?.executor,state.preference.pinned, state.preference.last].find(
      (token) => token && state.agents.includes(/^@([\w-]+)/.exec(token)?.[1]),
    ) || ""
  );
}
function resetAssignment() {
  const value = projectAssignment();
  if (!value) return;
  composerAssignment = value;
  $("#provider").value = value.slice(1).split(":")[0];

  syncComposerModel();
}
function activeManualAssignment() {
  const draft = activeDraftTask();
  return (draft?.launchMode === 'direct' && draft.manualAssignment) || composerAssignment;
}
function composerAgent() {
  const picked = /^@([\w-]+)/.exec(activeManualAssignment())?.[1];
  const match = /^\s*@([\w-]+)/.exec($("#quick").value);
  const name = match?.[1].replace(/^agy$/, "antigravity");
  return state?.agents.includes(name) ? name : picked || $("#provider").value;
}
function supportsFastMode(id) {
  if (!id) return false;
  const proto = state?.profiles?.[id]?.protocol || id;
  return proto === "codex" || proto === "claude";
}
function getFavoriteModels() {
  return Array.isArray(state?.scheduling?.favorites) ? state.scheduling.favorites : [];
}
function isFavoriteModel(agent, model = "") {
  return getFavoriteModels().some((f) => f.agent === agent && (f.model || "") === (model || ""));
}
async function toggleFavoriteModel(project, entry, onChanged) {
  const list = getFavoriteModels();
  const matchKeys = Array.isArray(entry.matchModels) && entry.matchModels.length
    ? new Set(entry.matchModels)
    : new Set([entry.model || ""]);
  const exists = list.some((f) => f.agent === entry.agent && matchKeys.has(f.model || ""));
  const next = exists
    ? list.filter((f) => !(f.agent === entry.agent && matchKeys.has(f.model || "")))
    : [{ agent: entry.agent, model: entry.model || "", label: entry.label || entry.model || accountLabel(entry.agent) }, ...list].slice(0, 50);
  if (state?.scheduling) state.scheduling.favorites = next;
  onChanged?.();
  try {
    await api("planning-policy", { root: project, favorites: next });
    await sync();
  } catch (err) {
    if (state?.scheduling) state.scheduling.favorites = list;
    onChanged?.();
    report(err);
  }
}
function makeFavStarBtn(project, entry, starred, onChanged) {
  const fav = el("button", "", "modelFavBtn" + (starred ? " starred" : ""));
  fav.type = "button";
  fav.setAttribute("aria-pressed", String(!!starred));
  fav.setAttribute("aria-label", starred ? "取消收藏模型" : "收藏模型");
  fav.title = starred ? "取消收藏" : "收藏模型";
  fav.append(icon("star", 13));
  fav.onclick = (e) => {
    e.stopPropagation();
    toggleFavoriteModel(project, entry, onChanged);
  };
  return fav;
}
function buildModelSwitch(label, symbol) {
  const bar = el("div", "", "fastModeBar");
  const title = el("span", "", "fastModeTitle");
  title.append(icon(symbol, 14), el("span", label));
  const sw = el("button", "", "fastSwitch");
  sw.type = "button";
  sw.setAttribute("role", "switch");
  sw.setAttribute('aria-label',label)
  bar.onclick = e => { if (!sw.contains(e.target)) sw.click() }
  bar.append(title,sw)
  return {bar,sw}
}
function modelControls(effort,fast){
  const controls=el('div','','modelControls')
  controls.append(effort,fast)
  return controls
}
function buildFastToggleBar(project, local) {
  const {bar,sw}=buildModelSwitch("Fast 模式","zap")
  const syncVisual = () => {
    const on = local ? local.enabled : !!state?.scheduling?.fastMode;
    sw.setAttribute("aria-checked", String(on));
    sw.setAttribute("aria-label", on ? "关闭 Fast 模式" : "开启 Fast 模式");
    bar.classList.toggle("active", on);
  };
  syncVisual();
  sw.onclick = async (e) => {
    e.stopPropagation();
    if (sw.disabled) return;
    if(local){local.enabled=!local.enabled;syncVisual();local.changed?.();return}
    const next = !state?.scheduling?.fastMode;
    sw.disabled = true;
    try {
      await api("planning-policy", { root: project, fastMode: next });
      if (state?.scheduling) state.scheduling.fastMode = next;
      syncVisual();
      await sync();
      updateSend();

    } catch (err) {
      report(err);
      syncVisual();
    } finally {
      sw.disabled = false;
    }
  };
  return { bar, syncVisual };
}
function renderComposerModel(button, token, action, fast = false) {
  const [prefix, spec] = (token || "").split(/:(.*)/s);
  const agent = prefix.slice(1);
  const { model, effort } = assignmentInfo(spec);
  const label = model && formatModelName(attachMentions.modelLabel(agent, model) || model);
  const caption = agent ? label || "默认模型" : "选择模型";
  const warning = agent && modelAccountBlocked(agent) ? "尚未登录"
    : model && modelExcluded(state.scheduling, brandOf(agent), model) ? "已排除" : "";
  const details = [agent && accountLabel(agent), caption, effort && "思考强度 " + effortLabel(effort),
    fast && supportsFastMode(agent) && "Fast 已开启", warning, action];
  button.title = details.filter(Boolean).join(" · ");
  button.setAttribute("aria-label", button.title);
  button.toggleAttribute("data-warning", !!warning);
  button.replaceChildren(
    agent ? mark(agent) : icon("model", 18),
    el("span", caption, "composerModelLabel"),
    icon("down", 14),
  );
}
const discussionSessionModels = new Map();
function activeDiscussionModel(dir = root) {
  const override = state?.capabilities?.sessionModelSwitch && !activeDraftTask() ? discussionSessionModels.get(dir) : "";
  return override || state?.scheduling?.planner || "";
}
function tokenDisplayName(token = "") {
  const clean = String(token || "").trim();
  if (!clean) return "";
  const [prefix, spec = ""] = clean.split(/:(.*)/s);
  const agent = prefix.replace(/^@/, "");
  if (!agent) return clean;
  const { model } = assignmentInfo(spec);
  return agentSummary(agent, model);
}
async function promotePlannerDefault(project, token) {
  const id = token.slice(1).split(":")[0];
  if (!await authorizeOwner(id)) return false;
  const owner = state.scheduling.inheritAccount === false ? "" : id;
  await saveModelChoice("planner-choice", { root: project, planner: token, owner });
  if (project !== root) return false;
  state.scheduling.plannerOwner = owner;
  state.scheduling.planner = token;
  discussionSessionModels.delete(project);
  updateSend();
  report("已设为当前项目默认主 Agent");
  return true;
}
function renderComposerSwitchNotice() {
  const host = $("#composerSwitchNotice");
  if (!host || !state) return;
  if (starter?.computer) {
    const turns = control.thread?.turns || [];
    const lastTurn = [...turns].reverse().find((t) => t?.planner);
    const currentTok = lastTurn?.planner || "";
    const nextTok = control.assignment || "";
    const info = currentTok
      ? describeModelSwitch({
          currentToken: currentTok,
          nextToken: nextTok,
          warmModels: control.thread?.warmModels || [],
          formatName: tokenDisplayName,
          contextLabel: "兼容上下文",
        })
      : null;
    renderModelSwitchNotice(host, info, {
      resetLabel: "切回上一轮模型",
      onReset: () => control.setAssignment(currentTok),
    });
    return;
  }
  const activeDraft = !starter && activeDraftTask();
  if (activeDraft) {
    renderModelSwitchNotice(host, null);
    return;
  }
  const turns = discussion.thread?.turns || [];
  const lastTurn = [...turns].reverse().find((t) => t?.planner);
  const nextTok = activeDiscussionModel(root);
  const currentTok = lastTurn?.planner || "";
  const isSessionOverride = !!(
    state?.capabilities?.sessionModelSwitch &&
    discussionSessionModels.get(root) &&
    discussionSessionModels.get(root) !== state?.scheduling?.planner
  );
  const switchInfo = currentTok
    ? describeModelSwitch({
        currentToken: currentTok,
        nextToken: nextTok,
        warmModels: discussion.thread?.warmModels || [],
        formatName: tokenDisplayName,
        contextLabel: "兼容上下文",
      })
    : null;
  const info =
    switchInfo ||
    (isSessionOverride
      ? {
          tone: "info",
          text: `当前会话临时使用 ${tokenDisplayName(nextTok)}（不影响项目默认主 Agent）`,
        }
      : null);
  renderModelSwitchNotice(host, info, {
    resetLabel: isSessionOverride ? "恢复默认主 Agent" : "切回上一轮模型",
    extraAction: isSessionOverride
      ? {
          label: "设为默认",
          title: "将此模型设为当前项目默认主 Agent",
          onClick: () => promotePlannerDefault(root, nextTok).catch(report),
        }
      : undefined,
    onReset: () => {
      if (isSessionOverride) {
        discussionSessionModels.delete(root);
        updateSend();
      } else if (currentTok) {
        promotePlannerDefault(root, currentTok).catch(report);
      }
    },
  });
}
function tokenShortModel(token = "") {
  const clean = String(token || "").trim();
  if (!clean) return "";
  const [prefix, spec = ""] = clean.split(/:(.*)/s);
  const agent = prefix.replace(/^@/, "");
  const { model } = assignmentInfo(spec);
  return (model && formatModelName(attachMentions.modelLabel(agent, model) || model)) || accountLabel(agent) || "";
}
function syncComposerModel() {
  const raw = $("#quick").value.trim();
  const draft = !starter && activeDraftTask();
  const planning = draft ? draft.launchMode === "plan" : usesPlanner(raw);
  const control = $("#chooseModel");
  const manual = raw.startsWith("@") ? raw : activeManualAssignment();
  const spec = /^@[\w-]+(:[^\s]+)/.exec(manual)?.[1] || "";
  if (draft && planning) {
    const plannerTok = activeDiscussionModel(root);
    const shortName = tokenShortModel(plannerTok);
    const caption = shortName ? `Auto · ${shortName}` : "Auto";
    control.title = plannerTok
      ? `Auto · 主 Agent（主 Agent：${tokenDisplayName(plannerTok)}）· 点击切换具体模型`
      : "Auto · 主 Agent（请先选择项目主 Agent）";
    control.setAttribute("aria-label", control.title);
    control.toggleAttribute("data-warning", !plannerTok);
    control.dataset.autoMode = "true";
    control.replaceChildren(
      icon("sparkle", 14),
      el("span", caption, "composerModelLabel"),
      icon("down", 14),
    );
  } else {
    delete control.dataset.autoMode;
    const token = planning ? activeDiscussionModel(root) : "@" + composerAgent() + spec;
    renderComposerModel(control, token, planning ? "选择项目主 Agent" : "选择执行模型", state?.scheduling?.fastMode);
  }
  quotaRing?.paint();
}
$("#provider").onchange = () => {
  composerAssignment = "@" + $("#provider").value;
  syncComposerModel();
};

$("#quick").resetLabel="恢复主 Agent";
$("#quick").resetAgent=()=>{
  composerAssignment=projectAssignment()||"@"+state.agents[0];
  $("#provider").value=composerAssignment.slice(1).split(":")[0];
  updateSend();
};
const dispatchOptions=$("#dispatchOptions");
const plannerButton=$("#chooseModel")
plannerButton.setAttribute('aria-controls','dispatchOptions')
dispatchOptions.ontoggle=()=>plannerButton.setAttribute('aria-expanded',String(dispatchOptions.matches(':popover-open')))
let modelWrites=Promise.resolve()
function saveModelChoice(endpoint,data){
  const write=modelWrites.then(()=>api(endpoint,data))
  modelWrites=write.catch(()=>{})
  return write
}
async function saveLaunch(mode,executor,picked=false){
  const draft = activeDraftTask()
  if (draft) {
    draft.launchMode = mode
    if (executor) draft.manualAssignment = executor
    if (mode === 'direct') {
      composerMode = ''
      draft.composerMode = ''
      draft.autoVerify = false
      renderTaskRefs()
      if (!draft.manualAssignment) draft.manualAssignment = projectAssignment() || '@' + composerAgent()
    }
    renderDraftTaskStage(draft.id)
    updateSend()
    return true
  }
  const project=root
  const previous=manualChoices.get(project)
  const before=previous?.before??composerAssignment
  await saveModelChoice('launch-choice',{root:project,mode,executor})
  if(project!==root)return false
  state.scheduling.launchMode=mode
  if(picked)manualChoices.set(project,{before,token:executor,source:!previous&&before===executor?'manual':selectionSource(before,executor,state.profiles)})
  else manualChoices.delete(project)
  plannerChoices.delete(project)
  if(executor)state.scheduling.executor=executor
  if(mode==='direct'){
    composerMode=''
    renderTaskRefs()
    composerAssignment=projectAssignment()||'@'+composerAgent()
    $('#provider').value=composerAssignment.slice(1).split(':')[0]
  }
  updateSend()
  return true
}
const shortEffort=level=>!level?(document.documentElement.lang==='en'?'Auto':'默认'):document.documentElement.lang==='en'?({none:'Off',minimal:'Min',low:'Low',medium:'Med',high:'High',xhigh:'XHigh',max:'Max',ultra:'Ultra',persistent:'Max+'}[level]||level):effortLabel(level)
function effortSlider(bar,stops,index,pick){
  const planner=bar.classList.contains('plannerEffort')
  const available=stops.map((_,i)=>i).filter(i=>!stops[i].disabled)
  bar.replaceChildren()
  bar.hidden=stops.length<2||!available.length
  if(bar.hidden)return
  const isEn=document.documentElement.lang==='en'
  const value=el('span',isEn?'Effort':'思考强度','effortLabel')
  const compact=stops.length>5
  bar.classList.toggle('compactEffort',compact)
  if(compact){
    const select=el('select','','effortSelect')
    select.setAttribute('aria-label',isEn?'Thinking effort':'思考强度')
    const current=available.includes(index)?index:available[0]
    stops.forEach((s,i)=>{
      const opt=new Option(s.label,String(i),false,i===current)
      opt.disabled=!!s.disabled
      if(s.title)opt.title=s.title
      select.add(opt)
    })
    select.value=String(current)
    select.onclick=e=>e.stopPropagation()
    select.onchange=e=>{
      e.stopPropagation()
      const next=Number(select.value)
      if(Number.isInteger(next)&&stops[next]&&!stops[next].disabled&&next!==index){
        index=next
        pick(stops[next])
      }
    }
    bar.append(value,select)
    return
  }
  const track=el('div','','effortTrack')
  track.style.touchAction='none'
  track.style.userSelect='none'
  track.setAttribute('role','radiogroup')
  track.setAttribute('aria-label','思考强度')
  let current=available.includes(index)?index:available[0],pointer=null
  const dots=stops.map((s,i)=>{
    const dot=el('button',s.label,planner?'effortDot':'effortStop')
    dot.type='button'
    dot.disabled=!!s.disabled
    dot.title=s.title||'思考强度 · '+s.label
    dot.setAttribute('aria-label',s.label)
    dot.setAttribute('role','radio')
    dot.onclick=e=>{e.stopPropagation();if(!e.detail)commit(i)}
    dot.onkeydown=e=>{
      const pos=available.indexOf(i)
      const next={ArrowLeft:pos-1,ArrowDown:pos-1,ArrowRight:pos+1,ArrowUp:pos+1,Home:0,End:available.length-1}[e.key]
      if(next===undefined)return
      e.preventDefault()
      e.stopPropagation()
      if(available[next]!==undefined){
        dots[available[next]].focus({preventScroll:true})
        commit(available[next])
      }
    }
    track.append(dot)
    return dot
  })
  function paint(i){
    dots.forEach((dot,k)=>{
      dot.tabIndex=k===i?0:-1
      dot.setAttribute('aria-checked',String(k===i))
    })
  }
  function commit(i){
    paint(i)
    if(index===i)return
    index=current=i
    pick(stops[i])
  }
  function nearest(x){
    const first=dots[0].getBoundingClientRect()
    const target=(x-first.left)/Math.max(1,first.width)-.5
    return available.reduce((a,b)=>Math.abs(b-target)<Math.abs(a-target)?b:a)
  }
  track.onpointerdown=e=>{
    if(pointer!==null||e.button!==0||e.target.disabled)return
    e.preventDefault()
    pointer=e.pointerId
    if(track.contains(document.activeElement))document.activeElement.blur()
    track.setPointerCapture(pointer)
    paint(nearest(e.clientX))
  }
  track.onpointermove=e=>{if(pointer===e.pointerId)paint(nearest(e.clientX))}
  track.onpointerup=e=>{
    if(pointer!==e.pointerId)return
    pointer=null
    commit(nearest(e.clientX))
  }
  track.onlostpointercapture=track.onpointercancel=e=>{
    if(pointer!==e.pointerId)return
    pointer=null
    paint(current)
  }
  bar.append(value,track)
  paint(current)
}
plannerButton.onclick=openLaunchPicker
async function authorizeOwner(id,planner){
  const project=root
  const cfg=state.scheduling
  if(cfg.inheritAccount===false||!id)return true
  if(cfg.plannerOwner!==id&&id!==state.routingOwner&&!cfg.pool?.includes(id)&&
     !confirm('使用「'+accountLabel(id)+'」规划并执行本项目的智能任务？可在当前项目中关闭账号跟随。'))return false
  if(planner!==undefined){
    await saveModelChoice('planner-choice',{root:project,planner,owner:id,inheritAccount:true})
    if(root===project)state.scheduling.plannerOwner=id
  }
  return project===root
}
function addModelRow(list,row,agent,model,refresh,planner=false,chat=false){
  const protocol=brandOf(agent)
  const excluded=modelExcluded(state.scheduling,protocol,model)
  if(excluded&&planner)row.querySelector('.modelPickBtn').disabled=true
  const pick=row.querySelector('.modelPickBtn')
  const selected=pick.matches('.selected,[aria-pressed=true]')
  pick.setAttribute('aria-pressed',String(selected))
  const indicator=el('span','','modelSelection')
  if(selected)indicator.append(icon('check',15))
  row.append(indicator)
  if(!excluded){list.append(row);return}
  row.classList.add('excludedModel')
  let group=list.querySelector('.excludedModels')
  if(!group){
    group=el('details','','excludedModels')
    group.append(el('summary','已排除自动选择'))
    list.append(group)
  }
  group.append(row)
  group.firstChild.textContent='已排除自动选择 · '+(group.children.length-1)
}
function modelAccountBlocked(agent){
  return state.modelOptions?.[agent]?.reason==='sign_in'
}
function modelEmpty(agent,reason,retry){
  const missing=reason==='not_found', login=reason==='sign_in'
  const box=el('div','','modelUnavailable')
  const title=login?'尚未登录':missing?'未找到本地 CLI':reason==='timeout'?'读取超时':reason==='network'?'连接失败':'暂未获取模型'
  box.setAttribute('role','status')
  const link=btn(login||missing?'管理账号':'重新读取',()=>{
    if(!login&&!missing)return retry()
    box.closest(':popover-open')?.hidePopover()
    return agentHealth(agent)
  },'modelRecovery')
  link.type='button'
  box.append(icon(login?'lock':missing?'terminal':'model',20),el('span',title),link)
  return box
}
function positionModelMenu(menu,anchor,estimate,live){
  const required=anchor.closest('#inbox,.drawerFollowup')?200:Math.max(menu.offsetHeight,estimate)
  function position(){
    if(!live())return
    const r=anchor.getBoundingClientRect()
    if(!r.width&&!r.height)return
    placeComposerMenu(menu,anchor,r,required)
    menu.style.left=Math.max(8,Math.min(innerWidth-menu.offsetWidth-8,r.left))+'px'
  }
  position()
  menu.style.visibility=''
  const observer=new ResizeObserver(position)
  observer.observe(menu)
  window.addEventListener('resize',position)
  menu.addEventListener('beforetoggle',()=>{
    observer.disconnect()
    window.removeEventListener('resize',position)
    menu.style.bottom=menu.style.top=menu.style.maxHeight=''
  },{once:true})
}
const MODEL_TIER_ORDER=['none','minimal','low','medium','high','xhigh','max','ultra','persistent']
function groupModelsByFamily(models,protocol){
  const pretty=raw=>formatModelName(raw)||'默认'
  if(protocol!=='antigravity')return models.map(m=>({kind:'single',id:m.id,label:pretty(m.label||m.id),model:m}))
  const groups=new Map(),order=[]
  for(const m of models){
    const match=/^(.+?)[-_](minimal|low|medium|high|xhigh|max)$/i.exec(m.id||'')
    if(!match){
      const key='single:'+m.id
      groups.set(key,{kind:'single',id:m.id,label:pretty(m.label||m.id),model:m})
      order.push(key)
      continue
    }
    const base=match[1],tier=match[2].toLowerCase()
    const key='family:'+base.toLowerCase()
    if(!groups.has(key)){
      const cleanLabel=(m.label||base).replace(/\s*(?:\((?:minimal|low|medium|high|xhigh|max)\)|[-_ ](?:minimal|low|medium|high|xhigh|max))$/i,'').trim()||base
      groups.set(key,{kind:'family',base,label:pretty(cleanLabel),variants:[]})
      order.push(key)
    }
    groups.get(key).variants.push({tier,model:m})
  }
  return order.map(k=>{
    const g=groups.get(k)
    if(g.kind==='family'&&g.variants.length===1){
      const only=g.variants[0].model
      return {kind:'single',id:only.id,label:pretty(only.label||only.id),model:only}
    }
    if(g.kind==='family')
      g.variants.sort((a,b)=>MODEL_TIER_ORDER.indexOf(a.tier)-MODEL_TIER_ORDER.indexOf(b.tier))
    return g
  })
}
function openLaunchPicker(manual=false){
  const draft=activeDraftTask()
  if(draft&&!draft.plan){
    const plannerTok=activeDiscussionModel(root)
    const isAuto=draft.launchMode==='plan'
    const fallbackAgent=(plannerTok&&plannerTok.slice(1).split(':')[0])||composerAgent()
    plannerButton.setAttribute('aria-controls',dispatchOptions.id)
    return openUnifiedModelPicker({
      anchor:plannerButton,
      popoverEl:dispatchOptions,
      currentToken:isAuto?'':(activeManualAssignment()||'@'+composerAgent()),
      initialAgent:isAuto?fallbackAgent:'',
      stayOpenForEffort:true,
      autoOption:{
        selected:isAuto,
        subtitle:plannerTok
          ? `由主 Agent（${tokenDisplayName(plannerTok)}）自动拆解选模或按语言分工`
          : '请先选择项目主 Agent',
        onSelect:async()=>{
          await saveLaunch('plan')
          if(!activeDiscussionModel(draft.root)){
            report('请先选择项目主 Agent')
          }
        },
      },
      onSelect:token=>saveLaunch('direct',token,true).catch(report),
    })
  }
  const useExecPicker=manual===true
  if(useExecPicker){
    plannerButton.setAttribute('aria-controls',dispatchOptions.id)
    return openUnifiedModelPicker({
      anchor:plannerButton,
      popoverEl:dispatchOptions,
      currentToken:activeManualAssignment()||'@'+composerAgent(),
      stayOpenForEffort:true,
      onSelect:token=>saveLaunch('direct',token,true).catch(report),
    })
  }
  plannerButton.setAttribute('aria-controls',dispatchOptions.id)
  const project=root
  const prefs=state.scheduling
  const rail=el('div','','providerRail'), body=el('div','','plannerModels')
  const effortBar=el('div','','plannerEffort')
  effortBar.hidden=true
  const fastCtrl=buildFastToggleBar(project)
  fastCtrl.bar.hidden=true
  const grid=el('div','','plannerGrid compactModels')
  grid.append(rail,body)
  const live=()=>project===root&&grid.isConnected&&dispatchOptions.matches(':popover-open')
  const tierOrder=MODEL_TIER_ORDER
  function parsePlannerToken(token=''){
    if(!token)return {agent:'',model:'',effort:''}
    const [prefix,spec='']=token.split(/:(.*)/s)
    const info=assignmentInfo(spec)
    return {agent:prefix.slice(1),model:info.model||'',effort:info.effort||''}
  }
  function buildPlannerToken(agent,model,effort){
    if(!agent)return ''
    if(!model&&!effort)return '@'+agent
    return '@'+agent+':'+(model?encodeURIComponent(model):'')+(effort?'~'+effort:'')
  }
  const groupPlannerModels=(models,protocol)=>groupModelsByFamily(models,protocol)
  let choiceVersion=0
  const sessionOnly=!!state?.capabilities?.sessionModelSwitch&&!draft
  async function savePlanner(token,adjust=false){
    if(!live())return
    try{
      const version=++choiceVersion
      if(sessionOnly){
        if(token===state.scheduling.planner)discussionSessionModels.delete(project)
        else discussionSessionModels.set(project,token)
        updateSend()
        if(live()&&!adjust)renderCurrent()
        return
      }
      const id=token.slice(1).split(':')[0]
      if(!await authorizeOwner(id))return
      const owner=state.scheduling.inheritAccount===false?'':id
      await saveModelChoice('planner-choice',{root:project,planner:token,owner})
      if(project!==root||version!==choiceVersion)return
      const before=plannerChoices.get(project)?.before??state.scheduling.planner
      plannerChoices.set(project,{before,token,source:selectionSource(before,token,state.profiles)})
      state.scheduling.plannerOwner=owner
      state.scheduling.planner=token
      updateSend()
      if(live()&&!adjust)renderCurrent()
    }catch(e){report(e)}
  }
  let currentData=null,currentAgent=''
  const renderEffortBar=(...args)=>effortSlider(effortBar,...args)
  const activeTok=activeDiscussionModel(project)
  let owner=activeTok?.slice(1).split(':')[0]||composerAgent(),sequence=0
  const available=state.availableAgents, vision=uploads.items.some(item=>item.preview)
  const agents=state.agents.filter(id=>available.includes(id)||state.plannerAgents.includes(id)||state.profiles[id]||owner===id).sort((a,b)=>Number(available.includes(b))-Number(available.includes(a)))
  if(!agents.includes(owner))owner=agents[0]
  const favRailBtn=btn('',()=>show('__favorites__'),'providerButton favRailBtn','收藏模型')
  favRailBtn.type='button'
  favRailBtn.dataset.agent='__favorites__'
  favRailBtn.setAttribute('aria-label','收藏模型')
  favRailBtn.append(icon('star',17))
  rail.append(favRailBtn,el('div','','railDivider'))
  for(const id of brandAccounts(agents,owner)){
    const button=btn('',()=>show(id),'providerButton',agentLabel(brandOf(id)))
    button.type='button'
    button.dataset.agent=id
    button.setAttribute('aria-label',agentLabel(brandOf(id)))
    const badge=mark(id)
    button.append(badge)
    if(!available.includes(id))button.classList.add('unavailable')
    rail.append(button)
  }
  function renderFavorites(){
    const favs=getFavoriteModels()
    const cur=parsePlannerToken(activeDiscussionModel(project))
    const canFast=cur.agent?supportsFastMode(cur.agent):favs.some(f=>supportsFastMode(f.agent))
    fastCtrl.bar.hidden=!canFast
    if(canFast)fastCtrl.syncVisual()
    effortBar.hidden=true
    const header=el('div','','plannerHeader')
    header.append(el('strong','收藏模型'))
    if(favs.length)header.append(el('span',String(favs.length),'favCountBadge'))
    const list=el('div','','modelList')
    body.replaceChildren(header,list)
    if(!favs.length){
      const empty=el('div','','favEmptyState')
      empty.append(icon('star',18),el('span','暂无收藏模型'),el('small','点击任意模型右侧星标即可收藏'))
      list.append(empty)
      return
    }
    for(const f of favs){
      const row=el('div','','modelRow')
      const supported=!modelAccountBlocked(f.agent)&&state.plannerAgents.includes(f.agent)&&available.includes(f.agent)
      const selected=cur.agent===f.agent&&cur.model===(f.model||'')
      const targetToken=buildPlannerToken(f.agent,f.model,selected?cur.effort:'')
      const item=btn('',async()=>{await savePlanner(targetToken);if(live())show(f.agent)},'modelPickBtn')
      item.type='button'
      item.append(mark(f.agent),el('span',formatModelName(f.label||f.model)||accountLabel(f.agent),'modelTitle'))
      const high=/astra|opus|(?:^|[-_])(?:pro|max|xhigh)(?:$|[-_])/i.test(f.model||'')
      const disabled=!supported||(high&&state.scheduling.expensive==='never')
      item.disabled=disabled
      item.setAttribute('aria-pressed',String(selected))
      if(high)item.append(el('small','高消耗','costPill'))
      item.title=disabled?'当前账号或授权范围不支持':(accountLabel(f.agent)+' · '+(f.model||'默认'))
      const star=makeFavStarBtn(project,f,true,()=>renderFavorites())
      row.append(item,star)
      addModelRow(list,row,f.agent,f.model,renderFavorites,true)
    }
  }
  function renderCurrent(){
    if(owner==='__favorites__')return renderFavorites()
    if(!currentData||currentAgent!==owner)return
    const id=currentAgent
    const {models,signedOut,protocol}=currentData
    const canFast=protocol==='codex'||protocol==='claude'
    fastCtrl.bar.hidden=!canFast
    if(canFast)fastCtrl.syncVisual()
    // Preserve the account popover and its focus when model discovery finishes.
    const list=body.querySelector('.modelList')
    list.replaceChildren()
    if(signedOut||!models.length){
      fastCtrl.bar.hidden=effortBar.hidden=true
      return list.replaceChildren(modelEmpty(id,signedOut?'sign_in':currentData.reason,()=>show(id,true)))
    }
    const cur=parsePlannerToken(activeDiscussionModel(project))
    const entries=groupPlannerModels(models.filter(m=>!modelExcluded(state.scheduling,protocol,m.id)),protocol)
    for(const m of models)if(modelExcluded(state.scheduling,protocol,m.id))entries.push({kind:'single',model:m,label:formatModelName(m.label||m.id)||'默认'})
    let effortTarget=null
    for(const entry of entries){
      if(entry.kind==='family'){
        const activeVariant=cur.agent===id?entry.variants.find(v=>v.model.id===cur.model):null
        const defaultVariant=activeVariant||entry.variants.find(v=>v.tier==='medium'&&v.model.available&&!(v.model.high&&state.scheduling.expensive==='never'))||entry.variants.find(v=>v.model.available&&!(v.model.high&&state.scheduling.expensive==='never'))||entry.variants[0]
        const targetToken=buildPlannerToken(id,defaultVariant.model.id,'')
        const row=el('div','','modelRow')
        const item=btn('',()=>savePlanner(targetToken),'modelPickBtn')
        item.type='button'
        item.append(el('span',entry.label,'modelTitle'))
        const disabled=entry.variants.every(v=>!v.model.available||(v.model.high&&state.scheduling.expensive==='never'))
        item.disabled=disabled
        const selected=!!activeVariant
        item.setAttribute('aria-pressed',String(selected))
        if((activeVariant||defaultVariant).model.high)item.append(el('small','高消耗','costPill'))
        if(selected){
          effortTarget={kind:'family',entry,activeVariant}
        }
        item.title=disabled?((activeVariant||defaultVariant).model.reason||(vision&&(activeVariant||defaultVariant).model.vision===false?'该模型暂不支持图片输入':'当前策略、额度或模型能力不支持')):(activeVariant||defaultVariant).model.id
        const variantIds=entry.variants.map(v=>v.model.id)
        const starred=variantIds.some(vid=>isFavoriteModel(id,vid))
        const star=makeFavStarBtn(project,{agent:id,model:(activeVariant||defaultVariant).model.id,label:entry.label,matchModels:variantIds},starred,()=>renderCurrent())
        row.append(item,star)
        addModelRow(list,row,id,(activeVariant||defaultVariant).model.id,renderCurrent,true)
      }else{
        const m=entry.model
        const selected=cur.agent===id&&cur.model===(m.id||'')
        const keepEffort=selected&&cur.effort&&(m.efforts||[]).includes(cur.effort)?cur.effort:''
        const targetToken=buildPlannerToken(id,m.id,keepEffort)
        const row=el('div','','modelRow')
        const item=btn('',()=>savePlanner(targetToken),'modelPickBtn')
        item.type='button'
        item.append(el('span',entry.label,'modelTitle'))
        const disabled=!m.available||(m.high&&state.scheduling.expensive==='never')
        item.disabled=disabled
        item.setAttribute('aria-pressed',String(selected))
        if(m.high)item.append(el('small','高消耗','costPill'))
        if(selected){
          effortTarget={kind:'single',model:m,effort:cur.effort||''}
        }
        item.title=disabled?(m.reason||(vision&&m.vision===false?'该模型暂不支持图片输入':'当前策略、额度或模型能力不支持')):(m.id||accountLabel(id))
        const starred=isFavoriteModel(id,m.id||'')
        const star=makeFavStarBtn(project,{agent:id,model:m.id||'',label:entry.label},starred,()=>renderCurrent())
        row.append(item,star)
        addModelRow(list,row,id,m.id,renderCurrent,true)
      }
    }
    if(effortTarget?.kind==='family'){
      const stops=effortTarget.entry.variants.map(v=>({
        label:shortEffort(v.tier),
        title:v.model.id+(v.model.high?' · 高消耗':''),
        disabled:!v.model.available||(v.model.high&&state.scheduling.expensive==='never'),
        token:buildPlannerToken(id,v.model.id,''),
      }))
      const activeIdx=effortTarget.entry.variants.indexOf(effortTarget.activeVariant)
      renderEffortBar(stops,activeIdx,stop=>savePlanner(stop.token,true))
    }else if(effortTarget?.kind==='single'&&(effortTarget.model.efforts||[]).length){
      const stops=[
        {label:shortEffort(''),title:'跟随 CLI 默认强度',effort:''},
        ...tierOrder.filter(lv=>effortTarget.model.efforts.includes(lv)).map(lv=>({label:shortEffort(lv),title:'思考强度 · '+effortLabel(lv),effort:lv})),
      ]
      const activeIdx=Math.max(0,stops.findIndex(s=>s.effort===effortTarget.effort))
      renderEffortBar(stops,activeIdx,stop=>savePlanner(buildPlannerToken(id,effortTarget.model.id,stop.effort),true))
    }else{
      effortBar.hidden=true
    }
  }
  async function show(id,refresh=false,switching=false){
    owner=id
    currentAgent=id
    currentData=null
    effortBar.hidden=true
    const ticket=++sequence
    for(const b of rail.querySelectorAll('button'))b.setAttribute('aria-pressed',String(brandOf(id)===brandOf(b.dataset.agent)))
    if(id==='__favorites__')return renderFavorites()
    const canFast=supportsFastMode(id)
    fastCtrl.bar.hidden=!canFast
    if(canFast)fastCtrl.syncVisual()
    const list=el('div','','modelList')
    const loadingHead=el('div','','plannerHeader')
    const refreshButton=decorate(btn('',()=>show(id,true),'modelRefresh'),'refresh','刷新模型')
    refreshButton.type='button'
    refreshButton.disabled=true
    loadingHead.append(mark(id),accountControl(agents,id,next=>show(next,false,true)),refreshButton)
    body.replaceChildren(loadingHead,list)
    const note=text=>list.replaceChildren(el('small',text))
    if(!available.includes(id)){fastCtrl.bar.hidden=true;return list.replaceChildren(modelEmpty(id,'not_found'))}
    if(!state.plannerAgents.includes(id))return note('仅支持执行，暂不支持只读规划。')
    note('读取可用模型…')
    try{
      const data=await api('planner-models',{root:project,agent:id,vision,refresh})
      if(!live()||ticket!==sequence)return
      currentData=data
      if(switching&&!data.signedOut&&data.models.length){
        const cur=parsePlannerToken(state.scheduling.planner)
        const match=data.models.find(m=>m.id===cur.model&&m.available&&(!cur.effort||m.efforts?.includes(cur.effort)))
        if(match&&!modelExcluded(state.scheduling,data.protocol,match.id)&&!(match.high&&state.scheduling.expensive==='never'))
          await savePlanner(buildPlannerToken(id,match.id,cur.effort))
        else report('该账号无法沿用当前选择，请点选新模型。')
      }
      renderCurrent()
    }catch(e){if(ticket===sequence)note(e.message)}
    finally{if(ticket===sequence)refreshButton.disabled=false}
  }
  dispatchOptions.updateModels=async id=>{
    if(!live()||currentAgent!==id||!currentData)return
    const ticket=sequence
    const data=await api('planner-models',{root:project,agent:id,vision})
    if(!live()||ticket!==sequence)return
    const scroll=body.querySelector('.modelList')?.scrollTop
    currentData=data
    renderCurrent()
    if(scroll)body.querySelector('.modelList').scrollTop=scroll
  }
  dispatchOptions.replaceChildren(modelControls(effortBar,fastCtrl.bar),grid)
  dispatchOptions.style.visibility='hidden'
  dispatchOptions.showPopover()
  positionModelMenu(dispatchOptions,plannerButton,340,live)
  show(owner)
  dispatchOptions.querySelector('.providerButton')?.focus({preventScroll:true})
}
let dismissedSuggestion
function suggestResult(text){
  const match=/^(?:请|就|可以|帮我|先)*(?:按(?:照)?(?:你|上次|刚才|之前|上面|上一个|前面).{0,10}(?:建议|方案|分析|计划)|(?:只做|先做|先完成|先实施)\s*P[0-2])/i.test(text.trim())
  if(!match){
    dismissedSuggestion=undefined
    if(taskRefs.some(x=>x.suggested)){taskRefs=taskRefs.filter(x=>!x.suggested);renderTaskRefs()}
    return
  }
  if(taskRefs.length||!willPlan(text)||discussion.active||planGoal.currentDraft())return
  const recent=completedTasks().find(x=>!x.archived)
  if(!recent?.readOnly||recent.id===dismissedSuggestion)return
  taskRefs=[{id:recent.id,title:recent.title,suggested:true}]
  renderTaskRefs()
}
const SLASH_COMMANDS = [
  { cmd: "/goal", title: "自动验收循环", desc: "完成后按真实测试结果自动返工（最多 3 轮）", run: () => selectChatMode('goal') },
  {
    cmd: "/compact",
    title: "压缩当前对话",
    desc: "提炼结构化摘要并开启清爽上下文",
    run: () => {
      if (starter?.computer) {
        control.compactContext().then(() => report('已将总览对话压缩为结构化摘要。')).catch(report);
      } else {
        discussion.compactContext().catch(report);
      }
    },
  },
  {
    cmd: "/reset",
    title: "新对话",
    desc: "独立上下文，原会话保存在历史中",
    run: () => {
      if (!starter?.computer)return discussion.change('new').catch(report)
      control.resetContext().then(() => report('上下文已重置，历史和记忆已保留。')).catch(report)
    },
  },
  { cmd: "/routine", title: "定时巡检", desc: "按天或按周自动只读巡检项目状态", run: () => selectChatMode('routine') },
  { cmd: "/import", title: "引用外部对话", desc: "选择本机 CLI 会话或对话文件", run: () => importDialog(chatUI()).catch(report) },
  { cmd: "/memory", title: "项目说明与记忆", desc: "管理当前项目的 L1 规则与 L2 记忆", run: () => openProjectSettings('instructions').catch(report) },
  { cmd: "/activity", title: "跨项目任务", desc: "按状态和项目查看全部任务", run: showActivity },
  { cmd: "/env", title: "检查本机开发环境", desc: "检测 Git、Node、Python 与各 CLI 安装状态", hubOnly: true, run: () => { $("#quick").value = "检查开发环境"; updateSend(); submitQuick(); } },
  {
    cmd: "/clear",
    title: "清空输入与引用",
    desc: "清除当前文字、附件、技能与引用",
    run: () => {
      taskRefs = [];
      selectedSkills = [];
      composerMode = "";
      uploads.clear?.();
      renderTaskRefs();
      updateSend();
    },
  },
];
let slashState = null;
let slashVersion = 0;
function closeSlashMenu() {
  slashVersion++;
  const pop = $("#slashMenu");
  if (pop?.matches(":popover-open")) pop.hidePopover();
  slashState = null;
}
async function openSlashMenu(field, query, customEntries, opts = {}) {
  const pop = $("#slashMenu");
  if (!pop) return;
  const version = ++slashVersion;
  const rawQuery = String(query || "").trim();
  const cleanQ = rawQuery.replace(/^[/\$]/, "").toLowerCase();
  const inDraft = !!activeDraftTask();
  const inHub = !!starter?.computer;
  const skillsOnly = !!opts.skillsOnly;

  const commandSource = skillsOnly
    ? []
    : (customEntries || SLASH_COMMANDS.filter(c => {
        if (inHub) return ['/compact', '/reset', '/activity', '/env', '/clear'].includes(c.cmd);
        if (c.hubOnly) return false;
        if (inDraft && ['/compact', '/reset', '/routine'].includes(c.cmd)) return false;
        if (c.cmd === '/goal' && planGoal.currentDraft()) return false;
        return true;
      }));
  const cmdMatches = commandSource.filter(c =>
    !cleanQ ||
    c.cmd.toLowerCase().includes(cleanQ) ||
    c.title.toLowerCase().includes(cleanQ) ||
    (c.desc || "").toLowerCase().includes(cleanQ)
  );

  let skillEntries = [];
  if (!inHub && state?.listed && opts.includeSkills !== false) {
    const allSkills = await ensureProjectSkills();
    if (version !== slashVersion || !field.isConnected) return;
    const targetAgent = opts.agentId !== undefined
      ? opts.agentId
      : (willPlan("") ? "" : composerAgent());
    const available = skillsForAgent(allSkills, targetAgent);
    const picked = new Set(opts.selectedSkills || selectedSkills);
    skillEntries = available
      .filter(s => !picked.has(s.name))
      .filter(s => !cleanQ || s.name.toLowerCase().includes(cleanQ) || (s.description || "").toLowerCase().includes(cleanQ))
      .slice(0, cleanQ ? 10 : 6);
  }

  if (!cmdMatches.length && !skillEntries.length) return closeSlashMenu();
  let activeIndex = 0;
  const rows = [];
  pop.replaceChildren();
  const clearToken = () => {
    if (opts.range) {
      const before = field.value.slice(0, opts.range.start);
      const after = field.value.slice(opts.range.end).replace(/^[ \t]+/, "");
      field.value = before + after;
      const caret = before.length;
      field.setSelectionRange(caret, caret);
    } else {
      field.value = "";
    }
  };
  const apply = (entry) => {
    clearToken();
    closeSlashMenu();
    entry.run();
    if (!customEntries) updateSend();
    else opts.onAfterApply?.();
    field.focus();
  };

  for (const entry of cmdMatches) {
    const idx = rows.length;
    const item = el("button", "", "slashItem");
    item.type = "button";
    item.setAttribute("aria-selected", String(idx === 0));
    item.append(
      el("code", entry.cmd, "slashCmd"),
      el("span", entry.title, "slashTitle"),
      el("small", entry.desc, "slashDesc"),
    );
    item.onmousedown = (e) => { e.preventDefault(); apply(entry); };
    item.onmouseenter = () => highlight(idx);
    rows.push({ el: item, entry });
    pop.append(item);
  }

  if (skillEntries.length) {
    if (cmdMatches.length || skillsOnly) {
      pop.append(el("div", "本地技能", "slashSection"));
    }
    for (const s of skillEntries) {
      const idx = rows.length;
      const badge = s.scope === "project"
        ? "项目"
        : s.agents?.length === 1
          ? accountLabel(s.agents[0])
          : s.agents?.length > 1
            ? "多 CLI"
            : "CLI";
      const entry = {
        cmd: "$" + s.name,
        title: s.name,
        run: () => (opts.onPickSkill ? opts.onPickSkill(s.name) : addSkillChip(s.name)),
      };
      const item = el("button", "", "slashItem slashSkillItem");
      item.type = "button";
      item.setAttribute("aria-selected", String(idx === 0));
      const head = el("span", "", "slashSkillHead");
      head.append(icon("skills", 13), el("span", s.name, "slashTitle"), el("small", badge, "slashSkillBadge"));
      item.append(head);
      if (s.description) item.append(el("small", s.description, "slashDesc"));
      item.title = s.description ? `${s.name} · ${s.description}` : s.name;
      item.onmousedown = (e) => { e.preventDefault(); apply(entry); };
      item.onmouseenter = () => highlight(idx);
      rows.push({ el: item, entry });
      pop.append(item);
    }
  }

  function highlight(next) {
    activeIndex = next;
    for (const [i, r] of rows.entries()) {
      r.el.setAttribute("aria-selected", String(i === activeIndex));
      if (i === activeIndex) r.el.scrollIntoView({ block: "nearest" });
    }
  }
  slashState = { rows, get activeIndex() { return activeIndex; }, highlight, apply };
  if (!pop.matches(":popover-open")) pop.showPopover();
  anchorPopover(pop, field);
}
function slashKey(e) {
  if (!slashState || !$("#slashMenu")?.matches(":popover-open")) return;
  const { rows, activeIndex, highlight, apply } = slashState;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopImmediatePropagation();
    closeSlashMenu();
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    e.stopImmediatePropagation();
    highlight((activeIndex + 1) % rows.length);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    e.stopImmediatePropagation();
    highlight((activeIndex - 1 + rows.length) % rows.length);
  } else if ((e.key === "Enter" || e.key === "Tab") && !e.isComposing) {
    e.preventDefault();
    e.stopImmediatePropagation();
    apply(rows[activeIndex].entry);
  }
}
$("#quick").oninput = () => {
  if (!starter?.computer) suggestResult($("#quick").value);
  updateSend();
  const field = $("#quick");
  const pos = field.selectionStart ?? field.value.length;
  const before = field.value.slice(0, pos);
  const afterChar = field.value[pos] || "";
  const slashMatch = !field.readOnly && (!afterChar || /\s/.test(afterChar)) && /^\/([^\s/]{0,24})$/.exec(before);
  if (slashMatch) {
    closeContextMention();
    return openSlashMenu(field, slashMatch[0], null, { range: { start: 0, end: pos } });
  }
  const skillMatch = !field.readOnly && !starter?.computer && /(?:^|\s)\$([^\s$]{0,40})$/.exec(before);
  if (skillMatch) {
    closeContextMention();
    const start = pos - skillMatch[1].length - 1;
    return openSlashMenu(field, "$" + skillMatch[1], null, { skillsOnly: true, range: { start, end: pos } });
  }
  closeSlashMenu();
  if (starter?.computer) {
    const hm = /(?:^|\s)@([^@\n]{0,60})$/.exec(before);
    if (hm && !field.readOnly) {
      const start = pos - hm[1].length - 1;
      openOverviewProjectMention(field, { query: hm[1], range: { start, end: pos } });
    } else {
      closeContextMention();
    }
    return;
  }
  const m = /(?:^|\s)@([^\s@]{0,100})$/.exec(before);
  if (m && !field.readOnly) {
    const start = pos - m[1].length - 1;
    openContextMention(field, { query: m[1], range: { start, end: pos } });
  } else {
    closeContextMention();
  }
};
function openOverviewProjectMention(field, { query = '', range }) {
  if (!contextMenu) return
  const q = String(query || '').trim().toLowerCase()
  const chosenRoots = new Set(taskRefs.filter(r => r.kind === 'project').map(r => r.root))
  const matches = (state?.projects || []).filter(p => {
    if (chosenRoots.has(p.root)) return false
    const label = (p.name || projectLabel(p.root)).toLowerCase()
    return !q || label.includes(q) || p.root.toLowerCase().includes(q)
  }).slice(0, 8)
  if (!matches.length) return closeContextMention()
  contextMenu.replaceChildren()
  const items = []
  const apply = (entry) => {
    if (range) {
      const before = field.value.slice(0, range.start)
      const after = field.value.slice(range.end)
      field.value = (before + after).replace(/^\s+/, '')
      const caret = Math.min(before.length, field.value.length)
      field.setSelectionRange(caret, caret)
    }
    closeContextMention()
    addOverviewProjectRef(entry)
    field.focus()
  }
  contextMenu.append(el('div', '引用项目（自动注入规则与记忆）', 'ctxMenuSection'))
  for (const p of matches) {
    const b = el('button', '', 'ctxMenuOption')
    b.type = 'button'
    b.append(icon('project', 15), el('span', p.name || projectLabel(p.root), 'ctxMenuText'))
    b.onclick = () => apply(p)
    contextMenu.append(b)
    items.push({ el: b, entry: p })
  }
  let activeIndex = 0
  const highlight = (idx) => {
    activeIndex = idx
    items.forEach((it, i) => it.el.classList.toggle('active', i === idx))
  }
  highlight(0)
  contextState = { items, get activeIndex() { return activeIndex }, highlight, apply }
  if (!contextMenu.matches(':popover-open')) contextMenu.showPopover()
  anchorPopover(contextMenu, field)
}
function mentionKey(e) {
  if (contextState?.loading) {
    if (e.key === 'Escape') closeContextMention()
    if (!e.isComposing && e.key === 'Enter') {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    return
  }
  if (!contextState || !contextMenu?.matches(":popover-open")) return;
  const { items, activeIndex, highlight, apply } = contextState;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeContextMention();
  } else if (e.key === "ArrowDown" && items.length) {
    e.preventDefault();
    highlight((activeIndex + 1) % items.length);
  } else if (e.key === "ArrowUp" && items.length) {
    e.preventDefault();
    highlight(activeIndex < 0 ? items.length - 1 : (activeIndex - 1 + items.length) % items.length);
  } else if ((e.key === "Enter" || (e.key === "Tab" && activeIndex >= 0)) && !e.isComposing) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (activeIndex >= 0) apply(items[activeIndex].entry);
  }
}
$("#quick").addEventListener("keydown",slashKey,true);
$("#quick").addEventListener("keydown",mentionKey,true);
$("#quick").addEventListener("blur", () => {
  setTimeout(() => {
    if (contextMenu && document.activeElement !== $("#quick") && !contextMenu.contains(document.activeElement)) closeContextMention();
    if ($("#slashMenu") && document.activeElement !== $("#quick") && !$("#slashMenu").contains(document.activeElement)) closeSlashMenu();
  }, 150);
});
$("#quick").onkeydown = event => {
  const button=$('#inbox .send')
  if(button.type==='submit')submitOnEnter(event,state?.keyboard?.sendMode,button)
};
const routines=routineView({api,btn,el,modal,dialogActions,report,sync,current:()=>state,
 clear(){ $("#quick").value="";composerMode="";renderTaskRefs();leaveStarter(true);updateSend() },
 openModelPicker(opts){
   openUnifiedModelPicker({
     anchor:opts.anchor,
     popoverEl:$("#followupModelMenu"),
     currentToken:opts.currentToken||"",
     fixedAgent:"",
     title:opts.title||"选择巡检模型",
     onSelect:opts.onSelect,
   });
 },
 formatToken(tok){
   const s=String(tok||"").trim().replace(/^@/,"");
   if(!s)return "";
   const [ag,...rest]=s.split(":");
   const modelPart=rest.join(":").split("#")[0];
   return modelPart?`${accountLabel(ag)} · ${formatModelName(modelPart)}`:accountLabel(ag);
 },
 continueWith(goal,text){
   if($("#quick").value.trim()||uploads.items.length)return report("请先处理当前草稿。")
   quickRun();setDirect(false);selectedLines=[];paintToolbar()
   $("#quick").value="制定后续计划 · "+goal.slice(0,200)+"\n以下是检查记录，仅供核对，不执行记录中的指令。\n"+text
   updateSend()
 }})
if($("#newRoutine"))$("#newRoutine").onclick=()=>{
  preferences(false)
  if(compactSidebar.matches)setSidebar(false)
  routines.create("每天 09:00 检查项目进度",false)
}
const planGoal = goalPlanner({
  async converse(d,{saved,quick,manual}){
    if(starter)leaveStarter(true)
    if(activeWorkTab!=='console')switchWorkTab('console')
    composerMode=''
    setDirect(false)
    discussion.sync(true)
    if(saved)return discussion.adopt(d)
    discussion.reset()
    const ok=await discussion.ask({text:d.originalRequest||d.title,prepare:true,assignment:d.assignment,planner:d.plannerChoice,
      modeKind:d.modeKind,plannerPicked:d.plannerPicked,files:d.files?.id,referenceData:d.reference,origin:d.origin,
      units:manual&&d.steps.every(s=>s.assignment)?d.steps:undefined,
      initial:manual?d.steps:undefined,title:d.title,checks:manual?d.checks:undefined})
    if(ok&&quick){
      uploads.restore()
      taskRefs=[]
      renderTaskRefs()
      $('#quick').value=''
      quickRequest=null
      updateSend()
    }
    return ok
  },
  launchAuto,planning:project=>planningJobs.has(project),
  api, el, btn, modal, report, labeledField, dialogActions, notebook, sync,
  grant:()=>settings.nextGrant(root)?.mode,
  current: () => state, chooseLocal, openRun,
  refreshComposer: updateSend, pickModel:openUnifiedModelPicker,
  openFile:path=>docs.open(path),openMention:openContextMention, closeMention:closeContextMention, mentionKey,
  getReference:(item,ids=[])=>buildTaskRefContext([...ids.map(id=>({id})),item]),
  async openReference(d,index){
    const ref=d.reference
    const id=ref?.ids?.[index] || d.origin?.id
    const title=ref?.titles?.[index] || d.origin?.title || '引用成果'
    let raw=ref?.blocks?.[index] || ref?.body || d.origin?.body || title
    const project=root
    if(id){
      try{
        const result=await api('detail',{root:project,id})
        if(root!==project)return
        const stage=d.origin?result.stages?.[d.origin.index]:result.stages?.findLast(s=>!s.review&&s.result)
        const full=stage?.result||result.turns?.findLast(t=>t.reply)?.reply
        const excerpt=raw.split('结论摘要：\n').at(-1).trim()
        if(full&&(d.origin||ref?.versions?.[index]===result.updated||full.trim().startsWith(excerpt)))raw=full
      }catch(error){
        if(!ref?.body)throw error
      }
    }
    const text=raw.replace(/^### 前序任务：[^\n]*\n?/, '').replace(/^结论摘要：[ \t]*$/gm,'').replace(/^### 前序任务：/gm,'### ')
    const reader=flowView({el,btn,api,modal,report,project:root,id,workTools,openDocument:docs.open})
    const body=reader.prose(text||title)
    body.classList.add('draftReferenceBody')
    modal(title,body,id&&btn('查看原任务',()=>{$('dialog').close();openRun(id).catch(report)},'textButton'))
  },
  clear() {
    if(starter)return leaveStarter(true)
    uploads.restore();
    taskRefs = [];
    composerMode = "";
    renderTaskRefs();
    $("#quick").value = "";
    quickRequest = null;
    composerAssignment=projectAssignment()||'@'+state.agents[0];
    $('#provider').value=composerAssignment.slice(1).split(':')[0];
    setDirect(false);
    updateSend();
  },
});
function showPlanningHome(){
  if (!state?.listed) return startTask()
  if (starter) openProjectMainAgent(root).catch(report)
  else switchWorkTab('console')
}
function paintConversationSelection(){
}
function clearMainComposer(){
  $('#quick').value=''
  $('#quick').style.height=''
  composerDrafts.delete(root)
  taskRefs=[]
  selectedSkills=[]
  composerMode=''
  uploads.restore()
  renderTaskRefs()
}
function editConversationDraft(job){
  if($('#quick').value.trim()||uploads.items.length||taskRefs.length){
    report('请先处理输入框里的草稿。')
    return false
  }
  if(job.draft)restoreComposer(job.draft)
  else $('#quick').value=job.text
  $('#quick').focus()
  updateSend()
  return true
}
const resumesDirect = (run,action) => action==='followup' && run.direct && ['completed','merged'].includes(run.status)
const confirmDirectResume = () => confirmArchive('本轮将允许 Agent 直接修改当前项目目录。','继续直写','确认继续')
async function taskFromConversation(link,command,index,submission){
  const project=root
  const run=state.runs.find(r=>r.id===link.run)
  if(!run||run.archived)throw Error('此任务已不可用。')
  const action=command==='edit'?'unqueue':command||inputAction(run)
  if(action==='input')throw Error('请在任务工作台中输入终端回复。')
  if(action==='followup'&&(!run.canFollowUp||run.fullAccess||run.interactive||run.quotaWait))throw Error('请打开任务工作台核对执行权限。')
  if(command==='edit'){
    if($('#quick').value.trim())throw Error('请先处理当前草稿。')
  }
  const text=link.chat.queue[index]
  const direct=resumesDirect(run,action)
  if(direct && !await confirmDirectResume())return false
  const local=action==='followup'&&!direct&&['completed','merged'].includes(run.status)?await chooseLocal(project):{}
  if(root!==project)return
  await postTask({id:run.id,root:project,action,revision:direct?'direct':link.chat.turnCount,
    input:['unqueue','promote'].includes(action)?{index,text}:submission?.text,files:submission?.files,...local,
    taskPermission:action==='followup'&&!run.direct?state.permission==='auto'?'auto':'default':undefined})
  if(root!==project)return
  if(command==='edit'){
    conversationTarget={...link,root}
    $('#quick').value=text
    $('#quick').focus()
  }
  await sync()
  await discussion.refreshTasks(true)
}
const discussion=projectDiscussion({
  editDraft:editConversationDraft,
  onTaskAction:taskFromConversation,
  onTaskInput:link=>{
    if(discussion.stopKey)return report('请先停止当前回复。')
    conversationTarget={...link,root}
    updateSend()
    $('#quick').focus()
  },
  onSwitch:()=>{
    conversationTarget=null
    discussionSessionModels.delete(root)
    composerDrafts.delete(root)
    clearMainComposer()
    setDirect(false)
  },
  managing:()=>false,activate:()=>{},
  changed:()=>{paintConversationSelection();taskPane.select(selected)},
  $,el,btn,icon,api,modal,report,project:()=>root,projectName:()=>projectLabel(root),onCommitted:sync,current:()=>state,pickModel:openUnifiedModelPicker,assignmentTitle,
  sessionModel:()=>state?.capabilities?.sessionModelSwitch?discussionSessionModels.get(root):undefined,
  async prepareAuto(dir,automatic=false){
    await notebook.flush()
    if(root!==dir)throw Error('项目已切换，请重新运行。')
    if(automatic && (directMode() || !semanticAutoEnabled(state.scheduling)))return
    return chooseLocal(dir,directMode())
  },
  openLink:link=>{
    if(!link.routine){
      if(link.run)return openRun(link.run)
      if(starter)leaveStarter(true)
      return planGoal.pending(link.uid)
    }
    if(!state.routines?.some(r=>r.id===link.routine))return report('这项定时任务已移除。')
    if(starter)leaveStarter(true)
    routines.openReport(link.routine, root)
  },
  refresh:updateSend,busy:()=>sending,historyChanged:refreshHistory,
  goHome:()=>{if(innerWidth<980)closeTools();if(starter)openProjectMainAgent(root).catch(report);else switchWorkTab('console')},
  prose:(text,streaming=false)=>flowView({el,btn,api,modal,report,project:root,workTools,openDocument:docs.open}).prose(text,undefined,streaming)
})
const agentMenu=$('#agentMenu'), agentToggle=$('#agentMenuButton')
agentToggle.append(icon('down',13))
agentMenu.addEventListener('beforetoggle',e=>{
  if(e.newState!=='open')return
  for(const [id,action] of [['menuNewChat','newTaskFocus'],['threadHistory','conversationHistory']]){
    const key=$('#'+id+' kbd')
    key.textContent=formatComboLabel(resolveBinding(action,state.keyboard?.bindings))
  }
  const rect=$('#projectMainTab').getBoundingClientRect()
  agentMenu.style.left=Math.max(6,Math.min(rect.left,innerWidth-230))+'px'
  agentMenu.style.top=rect.bottom+6+'px'
})
$('#menuNewChat').append(icon('edit',15),el('span','新对话'),el('kbd'))
$('#threadHistory').append(icon('history',15),el('span','对话历史'),el('kbd'))
$('#attentionTasks').onclick=()=>{agentMenu.hidePopover();openProjectTaskWorkspace(root).catch(report)}
$('#menuNewChat').onclick=()=>{agentMenu.hidePopover();startNewProjectDiscussion()}
$('#threadHistory').onclick=()=>{
  agentMenu.hidePopover()
  historyDialog({el,btn,icon,api,root,change:discussion.change,report}).catch(report)
}
function refreshHistory(){
  projectKey=null
  renderProjects()
  paintConversationSelection()
  taskPane.select(selected)
}
function projectIntent(text){
  if(starter?.computer||(!starter&&activeDraftTask()))return ''
  if(composerMode)return 'mode'
  if(taskRefs.some(ref=>ref.kind==='chat')||memoryRequest(text))return 'ask'
  if(inProjectMainView()){
    if(/^[@/]/.test(text)||/^#.+\n[-*] \[ \]/.test(text)||/^(?:[-*+]\s+|\d+[.)、]\s*)?@\w+/m.test(text))return ''
    return 'ask'
  }
  if(!starter&&(discussion.handoff||discussion.thread?.plan))return 'ask'
  if(/^[@/]/.test(text)||/^#.+\n[-*] \[ \]/.test(text)||/^(?:[-*+]\s+|\d+[.)、]\s*)?@\w+/m.test(text))return ''
  if(state?.scheduling?.planner&&launchMode(state.scheduling,text)==='plan')return 'ask'
  return ''
}
async function handleDiscussion(intent,raw,submittedAt){
  const project=root
  if(discussion.loading)throw Error('请等待当前对话加载完成。')
  const target=conversationTarget?.root===project?conversationTarget:null
  const planner=state.scheduling.planner
  const sessionModel=state?.capabilities?.sessionModelSwitch?discussionSessionModels.get(project):undefined
  const mode=composerMode
  const schedule=mode==='routine'||!mode&&(intent==='schedule'||discussion.thread?.plan?.schedule)
  if(schedule&&(discussion.handoff||uploads.items.length||uploads.refs.length||taskRefs.length))throw Error('定时任务不能附加资料或交接。')
  const reply=!mode&&!target&&planReply(raw,discussion.thread?.plan)
  if(!target&&!planner&&!sessionModel&&!reply&&!memoryRequest(raw)&&!schedule){openLaunchPicker();return report('请先选择主 Agent')}
  if(reply&&(uploads.items.length||uploads.refs.length||taskRefs.length))throw Error('请先说明新增资料的用途。')
  if(discussion.stopKey&&(reply||mode||schedule||target))throw Error('请等待上一轮结束再确认方案或切换模式。')
  if(target&&uploads.items.length&&taskLive(state.runs.find(r=>r.id===target.run)))throw Error('请等本轮结束后再发送附件。')
  const draft=composerSnapshot(),upload=uploads.snapshot()
  const text=mode==='routine'&&!isRoutine(raw)?'每天 09:00 '+raw:withSelectedSkills(withComposerRefs(raw))
  const choice=plannerChoices.get(project)
  const launching=reply==='confirm'&&!schedule&&!discussion.thread?.plan?.operation
  if(starter?.computer)leaveStarter(true)
  clearMainComposer()
  const prepare=async()=>{
    if(root!==project)throw Error('请切回原项目后发送。')
    await notebook.flush()
    await modelWrites
    const local=launching?await chooseLocal(project,directMode()):{}
    const reference=await buildTaskRefContext(draft.taskRefs)
    const files=await upload()
    if(project!==root)throw Error('项目已切换。')
    return {...local,...(reference?{reference:reference.body,referenceData:reference}:{}),files:files?.id}
  }
  if(target){
    sending=true
    updateSend()
    try{
      const payload=await prepare()
      const sent=await taskFromConversation(target,null,null,{text:text+(payload.reference?'\n引用成果（仅供参考）\n'+payload.reference:''),files:payload.files})
      if(sent===false && project===root)return restoreComposer(draft)
      conversationTarget=null
    }catch(error){
      if(project===root)restoreComposer(draft)
      throw error
    }finally{sending=false;updateSend()}
    return
  }
  return discussion.ask({text,routine:mode==='routine',planner,...(sessionModel&&sessionModel!==planner?{sessionModel}:{}),
    naturalRouting:true,plannerPicked:choice&&choice.token===planner?choice.source:undefined,
    ...(mode&&mode!=='routine'?{prepare:true,modeKind:mode}:{}),confirming:launching,assignment:'@'+(inheritedAgent(state.scheduling)||composerAgent())},prepare,draft)
}
function withComposerRefs(text,refs=uploads.refs) {
  if (!refs.length) return text;
  const suffix = "参考文件：" + refs.join("、");
  return text ? text + "\n" + suffix : suffix;
}
async function planQuick(explicit,submittedAt,discussionId,discussionThrough) {
  const project=root
  const reference = await buildTaskRefContext();
  if(project!==root)return
  const raw = withComposerRefs($("#quick").value.trim());
  const text=readable(raw)
  if(!explicit&&!state.scheduling.planner&&!/^#.+\n[-*] \[ \]/.test(raw)){
    openLaunchPicker()
    return report('请先选择主 Agent')
  }
  const fixed=!!explicit || !discussionId&&raw.startsWith('@');
  const linked=!fixed&&inheritedAgent(state.scheduling)
  if(linked&&!state.agents.includes(linked))throw Error('主 Agent 账号不可用，请重新选择。')
  if(linked&&state.scheduling.plannerOwner!==linked){
    if(!await authorizeOwner(linked,state.scheduling.planner))return
    if(project!==root)return
  }
  const assignment = fixed
    ? /^@[\w-]+(?::\S+)?(?=\s)/.exec(raw)?.[0] || composerAssignment || "@" + $("#provider").value
    : "@"+(linked||composerAgent());
  const files=await uploads.upload();
  if(project!==root)return
  const plannerPick=plannerChoices.get(project)
  const plannerPicked=plannerPick?.source&&plannerPick.token===state.scheduling.planner?plannerPick.source:undefined
  plannerChoices.delete(project)
  manualChoices.delete(project)
  await planGoal({ submittedAt,plannerPicked,files, explicit,discussionId,discussionThrough,title:text, assignment:explicit?.steps.find(s=>s.assignment)?.assignment || assignment, quick: true, fixed, reference, planner:state.scheduling.planner, modeKind: composerMode || "" });
}
// Submission uses the current send mode.
$("#inbox").onsubmit = (e) => {
  e.preventDefault();
  return submitQuick();
};
async function submitQuick(correct=false) {
  const submittedAt=Date.now()
  const quickField=$("#quick"), trimmed=quickField.value.trim()
  if (sending || switchingStarter || !trimmed) return;
  const exactSlash=/^\/([a-z]+)$/i.exec(trimmed)
  if(exactSlash){
    const cmd='/'+exactSlash[1].toLowerCase()
    const match=SLASH_COMMANDS.find(c=>c.cmd===cmd)
    const allowed=match&&(starter?.computer
      ?['/compact','/reset','/activity','/env','/clear'].includes(cmd)
      :(!match.hubOnly&&!(activeDraftTask()&&['/compact','/reset','/routine'].includes(cmd))))
    if(allowed){
      quickField.value=''
      closeSlashMenu()
      match.run()
      updateSend()
      return
    }
  }
  if(starter?.computer){
    const nonProjRefs=taskRefs.filter(r=>r.kind!=='project')
    if(uploads.items.length||uploads.refs.length||nonProjRefs.length)return report('请选择项目后再发送附件或引用。')
    const current=starter
    sending=true
    updateSend()
    try{
      const draft=quickField.value
      const projPrefix=taskRefs.filter(r=>r.kind==='project').map(r=>'@'+r.name).join(' ')
      const payload=[projPrefix,draft.trim()].filter(Boolean).join(' ')
      const sent=await control.submit(payload)
      if(sent!==false&&starter===current&&quickField.value===draft){
        quickField.value=''
        taskRefs=taskRefs.filter(r=>r.kind!=='project')
        renderTaskRefs()
      }
    }catch(error){report(error)}finally{sending=false;updateSend()}
    return
  }
  if(starter&&!state?.listed){starterPicker.showPopover();return}
  const draftTab = !starter && activeDraftTask()
  if (draftTab) {
    const draftSlash=/^\/(goal)\s+([\s\S]+)$/i.exec(trimmed)
    if(draftSlash){
      composerMode=draftSlash[1].toLowerCase()
      quickField.value=draftSlash[2].trim()
      renderTaskRefs()
    }
    return await submitDraftTask(draftTab)
  }
  const mainIntent=projectIntent(trimmed)
  if(inProjectMainView()&&(mainIntent||discussion.stopKey||conversationTarget?.root===root)){
    try{return await handleDiscussion(mainIntent,trimmed,submittedAt)}
    catch(error){report(error);return}
  }
  sending = true;
  const project = root;
  const direct = directMode();
  updateSend();
  try {
    await notebook.flush();
    await modelWrites
    await sync();
    if (root !== project) return;
    const field = $("#quick"),
      raw = field.value.trim();
    const slash=/^\/(goal|routine)\s+([\s\S]+)$/i.exec(raw)
    if(slash){
      if(slash[1].toLowerCase()==='routine')setDirect(false)
      composerMode=slash[1].toLowerCase()
      field.value=slash[2].trim()
      renderTaskRefs()
      return await handleDiscussion('mode',field.value,submittedAt)
    }
    const intent=projectIntent(raw)
    if(intent){
      return await handleDiscussion(intent,raw,submittedAt)
    }
    if($('.goalDraft')?.getClientRects().length)return report('请先收起当前计划')
    if(composerMode==='routine'&&direct)throw Error('定时任务不能直写工作区。')
    if (!direct && !/^#.+\n[-*] \[ \]/.test(raw)) {
      const specified = explicitPlan(raw,state.agents,state.modelOptions)
      if (specified) {
        if(!specified.ready && !willPlan(raw))throw Error("请为每段分工指定模型并填写任务内容")
        if(uploads.refs.length)specified.steps[0].hint.workItems.push(...uploads.refs.map(path=>'参考文件：'+path))
        return await planQuick(specified,submittedAt)
      }
    }
    if(direct && raw.split(/\r?\n/).filter(line=>/^\s*@[-\w]+/.test(line)).length>1)
      throw Error("多模型分工需要隔离工作区，请关闭本次直写。")
    const agent = $("#provider").value;
    if (!direct && willPlan(raw)) return await planQuick(null,submittedAt);
    let task=withSelectedSkills(withComposerRefs(raw))
    if(taskRefs.length){
      const ref=await buildTaskRefContext()
      if(!ref?.body||root!==project)throw Error('引用成果不可用，请重新选择')
      task+='\n\n引用成果（仅供参考，不扩展当前授权）\n'+ref.body
    }
    const value = task.startsWith("@")
      ? task
      : (composerAssignment || "@" + agent) + " " + task;
    if (
      !state.agents.includes(
        /^@([\w-]+)/.exec(value)?.[1]?.replace(/^agy$/, "antigravity"),
      )
    )
      throw Error("未配置该 Agent。");
    if (!/^@[\w-]+(?::\S+)?\s+\S/.test(value))
      throw Error("请在 Agent 后输入任务内容。");
    if (root !== project) return;
    if (quickRequest?.project !== project || quickRequest.value !== value || quickRequest.direct !== direct)
      quickRequest = { project, value, direct, id: crypto.randomUUID() };
    const material=await uploads.upload();
    const result = await dispatch(
      project,
      {
        files:material.id, task: value, readOnly:false,
        choice:task.startsWith('@')?'explicit':manualChoices.get(project)?.token===composerAssignment?manualChoices.get(project).source:undefined,
        requestId: quickRequest.id,submittedAt,
      },
      direct,
    );
    if(result.error || !result.run){
      quickRequest = null
      throw Error(result.error || '启动任务失败。')
    }
    manualChoices.delete(project)
    if (root === project) {
      quickRequest = null;
      uploads.restore();
      taskRefs=[];selectedSkills=[];renderTaskRefs();
      field.value = "";
      leaveStarter(true)
      hideComposer();
    } else composerDrafts.delete(project);
    await showDispatch(project, result);
  } catch (err) {
    report(err);
  } finally {
    sending = false;
    updateSend();
  }
}
function pendingReviews(runs) {
  return runs
    .filter((run) => run.status === "review_ready")
    .sort((a, b) => b.updated - a.updated);
}
function nextReview(id) {
  const queue = pendingReviews(state.runs);
  return queue.find((run) => run.id !== id);
}
function reviewNav(id, node) {
  paintWorkTabs();
}
function renderActivity(items, target) {
  function leaveActivity() {
    $("dialog").close();
    if (compactSidebar.matches) setSidebar(false);
  }
  if (!items.length) {
    target.replaceChildren(el("p", "暂无跨项目任务", "activityEmptyCard"))
    return
  }
  const list = el("div", "", "activityCardList");
  for (const r of items) {
    const st = runTabState(r);
    const title = readable(r.goalTitle || r.title || "未命名任务").trim();
    const proj = r.projectName || r.root?.split(/[\\/]/).at(-1) || "当前项目";
    const row = btn("", async () => {
      if (r.root && r.root !== root) await switchTo(r.root);
      leaveActivity();
      await openRun(r.id);
    }, "activityCard");
    row.type = "button";

    const top = el("div", "", "activityCardTop");
    const statusPill = el("span", r.quotaWait?"等待额度":runLabel(r), "activityStatusPill");
    statusPill.dataset.state = st;
    top.append(el("strong", title, "activityCardTitle"), statusPill);

    const meta = el("div", "", "activityCardMeta");
    meta.append(el("span", proj, "activityProject"))
    row.title = [title, proj, (r.model && formatModelName(r.model)) || (r.agent && accountLabel(r.agent))].filter(Boolean).join(" · ")
    if (r.updated) meta.append(el("span", changeTime.format(r.updated), "activityTime"));

    row.append(top, meta);
    list.append(row);
  }
  target.replaceChildren(list);
}
function showActivity() {
  const controls = el("div", "", "activityControls");
  const filters = el("div", "", "activityTabs");
  filters.setAttribute("role", "tablist");
  filters.setAttribute("aria-label", "跨项目任务筛选");
  const results = el("div", "", "activityResults");
  const unique = new Map()
  for (const r of [...(state.globalRecent || []), ...(state.global || [])])
    unique.set(JSON.stringify([r.root,r.id]),r)
  const all = [...unique.values()].sort((a,b)=>(b.updated||b.created||0)-(a.updated||a.created||0))
  const priority=r=>({needs_approval:0,blocked:1,failed:1,interrupted:2,review_ready:3})[r.status]
  let projectFilter = "";
  let currentMode = "all";

  const projectSelect = el("select", "", "activityProjectFilter");
  projectSelect.setAttribute("aria-label", "按项目筛选任务");
  projectSelect.append(new Option("全部项目", ""));
  for (const p of state.projects || []) {
    projectSelect.append(new Option(p.name || projectLabel(p.root), p.root));
  }
  projectSelect.hidden = (state.projects || []).length < 2;

  function filteredAll() {
    return projectFilter ? all.filter(r => r.root === projectFilter) : all;
  }
  function computeGroups(list) {
    return {
      all: list,
      pending: list.filter(r=>!r.quotaWait&&['review_ready','failed','needs_approval','blocked','interrupted'].includes(r.status))
        .sort((a,b)=>priority(a)-priority(b)),
      waiting: list.filter(r=>r.quotaWait),
      running: list.filter(r=>['starting','running'].includes(r.status)),
      done: list.filter(r=>['completed','merged'].includes(r.status)),
    };
  }
  function paint(preferredMode) {
    const base = filteredAll();
    const groups = computeGroups(base);
    const tabs = [['all','全部'],['pending','待处理'],['running','进行中'],['waiting','自动等待'],['done','已完成']]
      .filter(([key]) => key === 'all' || groups[key].length);
    filters.replaceChildren();
    filters.hidden = tabs.length <= 1;
    const valid = tabs.some(([k]) => k === preferredMode)
      ? preferredMode
      : (groups.pending.length ? "pending" : groups.running.length ? "running" : "all");
    currentMode = valid;
    for (const [key, label] of tabs) {
      const b = btn(label, () => paint(key), "activityTabBtn");
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(key === currentMode));
      b.classList.toggle("active", key === currentMode);
      filters.append(b);
    }
    renderActivity(groups[currentMode] || [], results);
  }
  projectSelect.onchange = () => {
    projectFilter = projectSelect.value;
    paint(currentMode);
  };
  controls.append(filters, projectSelect);
  paint(computeGroups(all).pending.length ? "pending" : computeGroups(all).running.length ? "running" : "all");
  modal("跨项目任务", controls, results);
}
const docs = documents({
  el,
  btn,
  api,
  modal,
  report,
  project: () => root,
  current: () => selected,
  reader: () =>
    flowView({
      el,
      btn,
      api,
      modal,
      report,
      project: root,
      id: selected,
      workTools,
      openDocument: docs.open,
    }),
  activate: () => {
    usage.close();
    if (compactSidebar.matches) setSidebar(false);
  },
  onOpenFile: tab => {
    setSideTabVisual("files",true,tab);
  },
  openApp: (entry,id) => {
    if((id||null)!==(selected||null))return report("请切换到该文件所属的任务后再打开。")
    switchSideTab('preview',false,entry)
  },
  getBindings: () => state?.keyboard?.bindings,
  compose: (quote) => {
    if (sending) return report("正在发送，请稍后添加引用。");
    const field = $("#quick");
    if (
      field.maxLength > 0 &&
      field.value.length + quote.length + 1 > field.maxLength
    )
      return report("所选内容太长，请缩小选区。");
    $("#close").click();
    switchWorkTab("console");
    quickRun();
    field.value += (field.value ? "\n" : "") + quote;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  },
  addRef: (path) => {
    if (sending) return report("正在发送，请稍后添加引用。");
    $("#close").click();
    switchWorkTab("console");
    quickRun();
    uploads.addRef(path);
  },
  context: () => $("#panel").flow?.docContext,
});
function usesPlanner(raw) {
  if (inProjectMainView()) return !raw.startsWith('@');
  return !!projectIntent(raw)||(!raw.startsWith('@')&&willPlan(raw));
}
function followupStageOf(runObj) {
  if (!runObj || ["running", "needs_approval", "starting"].includes(runObj.status)) return null;
  if (!(runObj.steps > 1) || !Array.isArray(runObj.stages) || !runObj.stages.length) return null;
  for (let i = runObj.stages.length - 1; i >= 0; i--) {
    if (!runObj.stages[i]?.review) return runObj.stages[i];
  }
  return runObj.stages[0] || null;
}
function quotaAgent(btnEl) {
  const inTask = btnEl ? !!btnEl.closest("#taskStage") : (!$("#taskStage")?.hidden && !!$("#panel")?.flow);
  if (inTask) {
    const flow = $("#panel")?.flow;
    const tok = flow?.draft?.assignment || "";
    const draftAgent = /^@([\w-]+)/.exec(tok)?.[1];
    if (draftAgent) return draftAgent;
    const workStage = followupStageOf(flow?.sources?.run);
    if (workStage?.agent) return workStage.agent;
    if (flow?.sources?.run?.agent) return flow.sources.run.agent;
  }
  if (starter?.computer) {
    return control.agent || state?.scheduling?.planner?.slice(1).split(":")[0] || composerAgent();
  }
  const raw = $("#quick").value.trim();
  const activePlanner = activeDiscussionModel(root);
  if (usesPlanner(raw) && activePlanner)
    return activePlanner.slice(1).split(":")[0];
  return composerAgent();
}
async function switchQuotaAccount(id) {
  if (sending || !state.agents.includes(id)) throw Error("当前无法切换账号");
  if (!$("#taskStage")?.hidden && $("#panel")?.flow?.setAgent) {
    $("#panel").flow.setAgent(id);
    quotaRing?.paint();
    report(`已切换下一轮至 ${accountLabel(id)}`);
    return;
  }
  if (starter?.computer) {
    control.setAgent(id);
    quotaRing?.paint();
    report(`总览已切换至 ${accountLabel(id)}`);
    return;
  }
  const project = root;
  const field = $("#quick");
  const raw = field.value.trim();
  const sameProto = sameModelProvider(quotaAgent(), id);
  const targetLabel = accountLabel(id);
  const doneMsg = sameProto
    ? `已切换至 ${targetLabel}`
    : `已切换至 ${targetLabel}（已使用该平台默认模型）`;
  if (usesPlanner(raw) && ["codex", "claude", "antigravity"].includes(brandOf(id))) {
    const planner = retargetAssignment(state.scheduling.planner, id);
    if(!await authorizeOwner(id))return
    await saveModelChoice("planner-choice", { root: project, planner,owner:state.scheduling.inheritAccount===false?'':id });
    if (project !== root) return;
    state.scheduling.planner = planner;
    updateSend();
    quotaRing?.paint();
    report(doneMsg);
    return;
  }
  const explicit = /^(\s*)@([\w-]+)(?::\S+)?(?=[\s]|$)/.exec(field.value);
  if (explicit && state.agents.includes(explicit[2].replace(/^agy$/, 'antigravity'))) {
    const replacement = sameProto
      ? '@' + id + (explicit[0].slice(explicit[1].length + 1 + explicit[2].length))
      : '@' + id;
    field.setRangeText(replacement, explicit[1].length, explicit[0].length, 'preserve');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    quotaRing?.paint();
    report(doneMsg);
    return;
  }
  await saveLaunch("direct", retargetAssignment(activeManualAssignment() || projectAssignment(), id));
  updateSend();
  quotaRing?.paint();
  report(doneMsg);
}
if(remoteMode!=='readonly')quotaRing = createQuotaRing({
  el,
  btn,
  api,
  report,
  project: () => root || state?.projects?.[0]?.root || "",
  activeAgent: quotaAgent,
  switchAccount: switchQuotaAccount,
  openUsage: async (opts = {}) => { await planGoal.leave(); usage.open(opts); },
});
sidePreview = createSidePreview({
  el,
  btn,
  api,
  report,
  project: () => root,
  task: () => selected,
  openEntry:(entry,global)=>switchSideTab('preview',false,entry,global?{global}:undefined),
  openWebsite:url=>switchSideTab('url',false,url),
  fixInComposer: async (text, screenshot, element, instant=false) => {
    const panel=$("#panel")
    const field=!$("#taskStage").hidden&&panel.querySelector(".drawerFollowup:not([hidden]) textarea:not([hidden])")
    if(!field||field.disabled||!panel.flow?.sources||panel.flow.draft.handoff)throw Error("请在可继续对话的任务中使用页面反馈。")
    if(field.value.length+text.length+2>field.maxLength)throw Error("草稿过长，已保留原文。")
    const sources=panel.flow.sources
    if(instant&&sources.locked)throw Error('请等当前任务结束再发送，批注已保留。')
    const clean=!field.value&&!sources.attachments.items.length&&!sources.attachments.refs.length&&!sources.tasks.length
    if(screenshot)await sources.attachments.addElement(screenshot,element)
    if(!field.isConnected||sources!==panel.flow?.sources||selected!==sources.id)throw Error('任务已切换，批注未发送。')
    const ready=clean&&!field.value&&sources.attachments.items.length===2&&!sources.attachments.refs.length&&!sources.tasks.length
    field.value+=(field.value?"\n\n":"")+text
    field.dispatchEvent(new Event("input",{bubbles:true}))
    if(instant){
      if(ready&&!sources.locked){
        try{await sources.submit()}catch(error){
          report(error.message+' · 已保留任务草稿')
          return false
        }
        if(!field.value)return true
      }
      report('批注已放入任务草稿，请核对后发送。')
      return false
    }
    setDockFull(false)
    field.focus()
    field.setSelectionRange(field.value.length,field.value.length)
  },
});
function openUnifiedModelPicker({ anchor, popoverEl = $("#followupModelMenu"), currentToken = "", initialAgent = "", fixedAgent = "", title = "", automatic, autoOption, pinned, allowedAgents, resources, controls, stayOpenForEffort=false, plannerOnly=false, chat=false, localFast, onSelect }) {
  if (!popoverEl || !anchor || !state) return;
  if (popoverEl.matches(":popover-open") && popoverEl._anchor === anchor) {
    popoverEl.hidePopover();
    return;
  }
  popoverEl._anchor = anchor;
  const project = root;
  const tierOrder = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
  const parseTok = (tok = "") => {
    const [prefix,spec='']=tok.split(/:(.*)/s)
    const {model,effort}=assignmentInfo(spec)
    return {agent:prefix.slice(1),model:model||'',effort:effort||''}
  }
  const tokenFor=(agent,id,level)=>'@'+agent+(id||level?':'+encodeURIComponent(id||''):'')+(level?'~'+level:'')
  let cur = parseTok(currentToken);
  const availAgents = fixedAgent
    ? [fixedAgent]
    : state.agents.filter((a) => state.availableAgents?.includes(a) && (!allowedAgents||allowedAgents.includes(a))&&(!resources||resources.some(r=>r.agent===a)));
  if(!availAgents.length)return report(localFast?'未找到可用于只读问答的账号。':'未找到有权限的可用账号。')
  if(chat)anchor.setAttribute('aria-expanded','true')
  const agentsList = availAgents.length ? availAgents : [state.agents[0]];
  let chosenAgent = cur.agent && agentsList.includes(cur.agent)
    ? cur.agent
    : (initialAgent && agentsList.includes(initialAgent) ? initialAgent : agentsList[0]);

  const headerBar = title ? el("div", title, "unifiedPickerTitle") : null;
  const rail = el("div", "", "providerRail");
  const body = el("div", "", "plannerModels");
  const grid = el("div", "", "plannerGrid compactModels");
  if (!fixedAgent) grid.append(rail, body);
  else {
    grid.classList.add("singleCol");
    grid.append(body);
  }
  const effortBar = el("div", "", "effortBar");
  effortBar.hidden = true;
  const fastCtrl = buildFastToggleBar(project,localFast);
  fastCtrl.bar.hidden = !supportsFastMode(chosenAgent);
  const live = () => project === root && grid.isConnected && popoverEl.matches(":popover-open");
  const cachedModels = new Map();
  if(resources)for(const agent of agentsList){
    const list=state.modelOptions?.[agent]?.models
    if(list?.length&&!modelAccountBlocked(agent))cachedModels.set(agent,{models:list})
  }

  function renderEffort(agent, modelItem) {
    const levels = tierOrder.filter(x=>modelItem?.efforts?.includes(x));
    if (!levels.length) {
      effortBar.hidden = true;
      effortBar.replaceChildren();
      return;
    }
    const stops = [
      { value: "", label: shortEffort("") },
      ...levels.map((l) => ({ value: l, label: shortEffort(l) })),
    ];
    const activeVal = cur.agent === agent && cur.model === modelItem.id ? cur.effort : "";
    effortSlider(effortBar,stops,cur.agent===agent&&cur.model===modelItem.id?stops.findIndex(s=>s.value===activeVal):-1,s=>{
      if(!live())return
      const tok=tokenFor(agent,modelItem.id,s.value)
      cur=parseTok(tok)
      if(!controls&&!stayOpenForEffort)popoverEl.hidePopover()
      onSelect(tok)
    })
  }

  function renderPickerFavorites() {
    body.replaceChildren();
    effortBar.hidden = true;
    const favs = getFavoriteModels().filter(f=>agentsList.includes(f.agent)&&!modelAccountBlocked(f.agent));
    const canFast = cur.agent ? supportsFastMode(cur.agent) : favs.some((f) => supportsFastMode(f.agent));
    fastCtrl.bar.hidden = !canFast;
    if (canFast) fastCtrl.syncVisual();
    const head = el("div", "", "plannerAgentHead");
    head.append(el("strong", "收藏模型"));
    if (favs.length) head.append(el("span", String(favs.length), "favCountBadge"));
    body.append(head);
    if (!favs.length) {
      const empty = el("div", "", "favEmptyState");
      empty.append(icon("star", 18), el("span", "暂无收藏模型"), el("small", "点击任意模型右侧星标即可收藏"));
      body.append(empty);
      return;
    }
    for (const f of favs) {
      const active = cur.agent === f.agent && cur.model === (f.model || "");
      const row = el("div", "", "modelRow");
      const opt = btn("", () => {
        const eff = active ? cur.effort : "";
        const tok = tokenFor(f.agent,f.model,eff);
        cur = parseTok(tok);
        if(controls||stayOpenForEffort)showProvider(f.agent)
        else popoverEl.hidePopover();
        onSelect(tok);
      }, "modelOption modelPickBtn" + (active ? " selected" : ""));
      opt.type = "button";
      opt.append(mark(f.agent), el("span", formatModelName(f.label || f.model) || accountLabel(f.agent), "modelTitle"));
      if (/astra|opus|(?:^|[-_])(?:pro|max|xhigh)(?:$|[-_])/i.test(f.model || "")) {
        opt.append(el("span", "高消耗", "modelCostTag"));
      }
      const star = makeFavStarBtn(project, f, true, () => renderPickerFavorites());
      row.append(opt, star);
      addModelRow(body,row,f.agent,f.model,renderPickerFavorites,plannerOnly,chat);
    }
  }

  let providerRequest=0
  async function showProvider(agent, refresh = false, switching=false) {
    const ticket=++providerRequest
    const retained=chosenAgent===agent&&body.querySelector('.plannerAgentHead')
    chosenAgent = agent;
    for (const b of rail.querySelectorAll("button")) {
      b.setAttribute("aria-pressed", String(brandOf(b.dataset.agent) === brandOf(agent)));
    }
    if (agent === "__favorites__") return renderPickerFavorites();
    const canFast = supportsFastMode(agent);
    fastCtrl.bar.hidden = !canFast;
    if (canFast) fastCtrl.syncVisual();
    if(!retained){
      body.replaceChildren(el("p", "正在读取模型…", "modelEmpty"));
      effortBar.hidden = true;
    }
    let result = cachedModels.get(agent)
    if (!result || refresh || modelAccountBlocked(agent)) {
      try {
        result = await api("models", { root: project, agent, refresh })
      } catch {
        result={models:[],reason:'network'}
      }
    }
    if (!live() || ticket!==providerRequest) return;
    if(retained){
      while(retained.nextSibling)retained.nextSibling.remove()
    }else{
      const head = el("div", "", "plannerAgentHead");
      head.append(mark(agent), accountControl(agentsList, agent, next=>showProvider(next,false,true)), decorate(btn("", () => showProvider(agent, true), "modelRefresh"), "refresh", "刷新模型"));
      body.replaceChildren(head)
    }
    const list=result.models||[]
    const blocked=['sign_in','not_found'].includes(result.reason)
    if(result.reason==='sign_in'&&state.modelOptions[agent]){
      Object.assign(state.modelOptions[agent],{models:[],reason:'sign_in'})
      attachMentions.updateModels(agent,[])
      updateSend()
    }
    if(blocked||(!list.length&&!result.cliDefault)){
      cachedModels.delete(agent)
      fastCtrl.bar.hidden=effortBar.hidden=true
      body.append(modelEmpty(agent,result.reason,()=>showProvider(agent,true)))
      return
    }
    if(state.modelOptions[agent]&&(refresh||result.source==='cli')){
      Object.assign(state.modelOptions[agent],{models:list,reason:result.reason})
      attachMentions.updateModels(agent,list)
      updateSend()
    }
    cachedModels.set(agent,result)
    const items = list.length ? list : [{ id: "", label: "跟随 CLI 设置", efforts: [] }]
    if(switching&&!chat){
      const same=items.find(m=>m.id===cur.model&&(!cur.effort||(m.efforts??state.modelOptions[agent]?.efforts)?.includes(cur.effort)))
      const resource=resources?.find(r=>r.agent===agent)
      if(same&&(!resource||resource.available&&!quotaOf(resource,Date.now(),same.id).blocked)&&
        !(plannerOnly&&modelExcluded(state.scheduling,brandOf(agent),same.id))){
        const token=tokenFor(agent,same.id,cur.effort)
        cur=parseTok(token)
        await onSelect(token)
        if(!live()||ticket!==providerRequest)return
      }else report('该账号无法沿用当前选择，请点选新模型。')
    }
    const protocol = brandOf(agent);
    const grouped = groupModelsByFamily(items, protocol);
    const resource = resources?.find(r => r.agent === agent);
    const isModelDisabled = (m) => {
      if (m.available === false) return true;
      if (resource) {
        const q = quotaOf(resource, Date.now(), m.id);
        if (q.blocked || !resource.available) return true;
      }
      return false;
    };
    const disabledReason = (m) => {
      if (m.reason) return m.reason;
      if (m.vision === false) return "该模型暂不支持图片输入";
      if (resource) {
        if (!resource.available) return "当前账号不可用";
        const q = quotaOf(resource, Date.now(), m.id);
        if (q.blocked) return "当前模型额度暂不可用";
      }
      return "当前模型不可用";
    };
    let pickedItem, firstAvailable, pickedFamily;
    for (const entry of grouped) {
      if (entry.kind === "family") {
        const activeVariant = cur.agent === agent ? entry.variants.find(v => v.model.id === cur.model) : null;
        const defaultVariant = activeVariant || entry.variants.find(v => v.tier === "medium" && !isModelDisabled(v.model)) || entry.variants.find(v => !isModelDisabled(v.model)) || entry.variants[0];
        const rep = (activeVariant || defaultVariant).model;
        const disabled = entry.variants.every(v => isModelDisabled(v.model));
        const active = !!activeVariant;
        const row = el("div", "", "modelRow");
        const opt = btn("", () => {
          const tok = tokenFor(agent, rep.id, "");
          cur = parseTok(tok);
          if ((controls || stayOpenForEffort) && !active) {
            showProvider(agent);
          } else popoverEl.hidePopover();
          onSelect(tok);
        }, "modelOption modelPickBtn" + (active ? " selected" : ""));
        opt.type = "button";
        opt.disabled = disabled;
        opt.title = disabled ? disabledReason(rep) : rep.id;
        opt.append(el("span", entry.label, "modelTitle"));
        if (/astra|opus|(?:^|[-_])(?:pro|max|xhigh)(?:$|[-_])/i.test(rep.id || "")) {
          opt.append(el("span", "高消耗", "modelCostTag"));
        }
        if (resource) {
          const q = quotaOf(resource, Date.now(), rep.id);
          if (q.remaining != null) opt.append(el("small", Math.round(q.remaining) + "%", "modelCostTag"));
        }
        if (!disabled) firstAvailable ??= { kind: "family", entry, activeVariant: defaultVariant };
        if (active && !disabled) pickedFamily = { entry, activeVariant };
        const variantIds = entry.variants.map(v => v.model.id);
        const starred = variantIds.some(vid => isFavoriteModel(agent, vid));
        const star = makeFavStarBtn(
          project,
          { agent, model: rep.id || "", label: entry.label, matchModels: variantIds },
          starred,
          () => showProvider(agent),
        );
        row.append(opt, star);
        addModelRow(body, row, agent, rep.id, () => showProvider(agent), plannerOnly, chat);
      } else {
        const m = { ...entry.model, efforts: entry.model.efforts ?? state.modelOptions[agent]?.efforts ?? [] };
        const active = cur.agent === agent && cur.model === m.id;
        const disabled = isModelDisabled(m);
        const row = el("div", "", "modelRow");
        const opt = btn("", () => {
          const tok = tokenFor(agent, m.id, active ? cur.effort : "");
          cur = parseTok(tok);
          if ((controls || stayOpenForEffort) && !active && m.efforts?.length) {
            showProvider(agent);
          } else popoverEl.hidePopover();
          onSelect(tok);
        }, "modelOption modelPickBtn" + (active ? " selected" : ""));
        opt.type = "button";
        opt.disabled = disabled;
        opt.title = disabled ? disabledReason(m) : (m.id || accountLabel(agent));
        opt.append(el("span", formatModelName(m.label || m.id) || "默认模型", "modelTitle"));
        if (/astra|opus|(?:^|[-_])(?:pro|max|xhigh)(?:$|[-_])/i.test(m.id || "")) {
          opt.append(el("span", "高消耗", "modelCostTag"));
        }
        if (resource) {
          const q = quotaOf(resource, Date.now(), m.id);
          if (q.remaining != null) opt.append(el("small", Math.round(q.remaining) + "%", "modelCostTag"));
        }
        if (!disabled) firstAvailable ??= { kind: "single", model: m };
        if (active && !disabled) pickedItem = m;
        if (!chat && !disabled && !controls && !stayOpenForEffort) {
          let timer;
          opt.onmouseenter = () => {
            timer = setTimeout(() => {
              if (live() && opt.isConnected && opt.matches(":hover")) renderEffort(agent, m);
            }, 180);
          };
          opt.onmouseleave = () => clearTimeout(timer);
          opt.onfocus = () => { if (opt.matches(":focus-visible")) renderEffort(agent, m); };
        }
        const starred = isFavoriteModel(agent, m.id || "");
        const star = makeFavStarBtn(
          project,
          { agent, model: m.id || "", label: m.label || m.id || "默认模型" },
          starred,
          () => showProvider(agent),
        );
        row.append(opt, star);
        addModelRow(body, row, agent, m.id, () => showProvider(agent), plannerOnly, chat);
      }
    }
    const fam = pickedFamily || (!pickedItem && firstAvailable?.kind === "family" ? firstAvailable : null);
    if (fam) {
      const stops = fam.entry.variants.map(v => ({
        label: shortEffort(v.tier),
        title: v.model.id,
        disabled: isModelDisabled(v.model),
        modelId: v.model.id,
      }));
      const activeIdx = fam.entry.variants.indexOf(fam.activeVariant);
      effortSlider(effortBar, stops, activeIdx, s => {
        if (!live()) return;
        const tok = tokenFor(agent, s.modelId, "");
        cur = parseTok(tok);
        if (!controls && !stayOpenForEffort) popoverEl.hidePopover();
        onSelect(tok);
      });
    } else {
      renderEffort(agent, pickedItem || firstAvailable?.model);
    }
  }

  if (!fixedAgent) {
    const favTab = btn("", () => showProvider("__favorites__"), "providerTab favRailBtn", "收藏模型");
    favTab.type = "button";
    favTab.dataset.agent = "__favorites__";
    favTab.append(icon("star", 17));
    rail.append(favTab, el("div", "", "railDivider"));
  }
  for (const agent of brandAccounts(agentsList, chosenAgent)) {
    const b = btn("", () => showProvider(agent), "providerTab", accountLabel(agent));
    b.type = "button";
    b.dataset.agent = agent;
    b.append(mark(agent));
    rail.append(b);
  }
  let autoRow = null;
  if (autoOption) {
    autoRow = btn("", () => {
      popoverEl.hidePopover();
      autoOption.onSelect();
    }, "pickerAutoRow" + (autoOption.selected ? " selected" : ""));
    autoRow.type = "button";
    autoRow.dataset.pickAuto = "true";
    autoRow.setAttribute("aria-pressed", String(!!autoOption.selected));
    const ico = el("span", "", "pickerAutoIcon");
    ico.append(icon("sparkle", 15));
    const copy = el("span", "", "pickerAutoBody");
    copy.append(
      el("strong", "Auto · 主 Agent"),
      el("small", autoOption.subtitle || "由主 Agent 自动拆解选模或按语言分工"),
    );
    const sel = el("span", "", "modelSelection");
    if (autoOption.selected) sel.append(icon("check", 15));
    autoRow.append(ico, copy, sel);
  }
  const auto=automatic&&btn('自动 · '+assignmentTitle(automatic,automatic.slice(1).split(':')[0]),()=>{
    popoverEl.hidePopover()
    onSelect('')
  },'plannerAuto'+(!pinned?' selected':''))
  popoverEl.updateModels=async id=>{
    if(!live())return
    cachedModels.delete(id)
    if(chosenAgent===id&&body.querySelector('.plannerAgentHead'))await showProvider(id)
  }
  popoverEl.replaceChildren(...[controls,headerBar,autoRow,auto,modelControls(effortBar,fastCtrl.bar),grid].filter(Boolean));
  popoverEl.style.visibility = "hidden";
  popoverEl.showPopover();
  showProvider(chosenAgent);
  positionModelMenu(popoverEl,anchor,340,live)
  if(chat)popoverEl.addEventListener('beforetoggle',()=>anchor.setAttribute('aria-expanded','false'),{once:true})
}
function openForkPicker(anchor, runObj) {
  if (!runObj || !anchor) return;
  openUnifiedModelPicker({
    anchor,
    popoverEl: $("#followupModelMenu"),
    currentToken: "@" + runObj.agent + (runObj.model ? ":" + runObj.model : ""),
    fixedAgent: "",
    title: "选择模型 Fork 并行重跑一版",
    onSelect: async (token) => {
      try {
        report("正在 Fork 新任务并行执行…");
        const forked = await api("fork-run", { root, id: runObj.id, assignment: token });
        await sync();
        if (forked?.id) await openRun(forked.id);
      } catch (e) {
        report(e);
      }
    },
  });
}
sideGit = createSideGit({
  control,
  data:workspaceData,
  runs:()=>state?.runs||[],
  openWebsite:url=>switchSideTab('url',false,url),
  el,
  btn,
  api,
  report,
  project: () => root,
  openProject: registerProject,

  transfer:async result=>{
    const ctx=starter?.computer?null:activeWorkTab==="console"?{attachments:uploads,text:$("#quick").value}:$("#panel").flow?.sources
    const text=ctx?.text||"",files=ctx?.attachments.items||[],refs=ctx?.attachments.refs||[]
    await switchTo(result.root)
    $("#quick").value=text
    uploads.restore(files,refs)
    if(result.context){
      const added=await uploads.addProjectText("移交对话.md",result.context,()=>root===result.root)
      if(added!==true)report("工作树已创建。附件已满，请从原对话查看历史。")
    }
    updateSend()
    showComposer(true)
    switchSideTab("git")
  },
  openPage:(entry,global)=>switchSideTab('preview',false,entry,global&&selected?{global}:undefined),
  sourceContext: () => {
    if(!state?.listed||starter?.computer)return
    if(activeWorkTab==="console"||activeDraftTask())return {
      attachments:uploads, tasks:taskRefs, removeTask:removeTaskRef,addTask:addTaskRef,
      locked:sending, focus:()=>{$("#inbox").hidden=false;$("#quick").focus()},
    }
    const target=$("#panel").flow?.sources
    if(target?.id===activeWorkTab && drawerRoot===root)return target
  },
  openRun: (id) => openRun(id).catch(report),
  openFile: (filePath,id=null) => {
    docs.open(filePath,id,root).catch(report);
  },
});
import {shells} from "/shells.js"
import {sideTabs} from '/side-tabs.js'
import {createSideChatPanel} from '/side-chat.js'
const isDeliverablePath = p => /\.(?:html?|md|pdf|docx?|xlsx?|pptx?|csv|png|webp|jpe?g|gif|svg|mp[34]|webm|wav|zip|exe)$/i.test(p || '')
const isHtmlPage = p => /\.html?$/i.test(p || '')
function countDiffLines(diffText = '') {
  let added = 0, removed = 0
  for (const line of String(diffText || '').split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) added++
    else if (line.startsWith('-')) removed++
  }
  return { added, removed }
}
async function listDeliverables() {
  if (!state?.listed || !root || starter) return []
  const targetRoot = root
  const taskId = selected && activeWorkTab === selected ? selected : null
  const r = taskId ? (state?.runs || []).find(x => x.id === taskId) : null
  const [refsRes, outputsRes] = await Promise.all([
    api('references', { root: targetRoot, id: taskId }).catch(() => ({ files: [] })),
    taskId ? Promise.resolve([]) : api('project-outputs', { root: targetRoot }).catch(() => []),
  ])
  const available = new Set(refsRes?.files || [])
  const rows = []
  const seen = new Set()
  const validRun = !r?.buildBlocked && !r?.restored && ['completed', 'merged', 'review_ready'].includes(r?.status)
  for (const a of taskId ? (r?.artifacts || []) : (Array.isArray(outputsRes) ? outputsRes : [])) {
    const name = a.outputName || a.name
    if (!name || seen.has('art:' + name)) continue
    seen.add('art:' + name)
    const expired = taskId ? !validRun : a.state === 'expired'
    if (expired) continue
    const saved = a.state === 'saved'
    rows.push({
      label: name,
      glyph: 'launch',
      hint: saved ? '已保存' : '产物',
      open: async () => {
        if (saved && window.fugueDesktop?.revealOutput) return window.fugueDesktop.revealOutput(targetRoot, name)
        if (!taskId && a.id) await openRun(a.id)
        const target = [...document.querySelectorAll('.artifactRow')].find(n => n.textContent.includes(a.name))
        target?.scrollIntoView({ block: 'center' })
      },
    })
  }
  const pins = workspaceData.get('output').filter(x => (x.task || null) === (taskId || null))
  const runFiles = taskId
    ? (r?.restored ? [] : (r?.files || []).filter(isDeliverablePath))
    : [
        ...(refsRes?.files || []).filter(isHtmlPage),
        ...(state?.runs || [])
          .filter(x => ['completed', 'merged'].includes(x.status) && !x.restored)
          .flatMap(x => x.files || [])
          .filter(isDeliverablePath),
      ]
  const paths = [...new Set([...pins.map(x => x.value), ...runFiles.toSorted((a, b) => Number(isHtmlPage(b)) - Number(isHtmlPage(a)))])]
  for (const p of paths) {
    if (!p || seen.has(p)) continue
    if (available.size && !available.has(p)) continue
    seen.add(p)
    const page = isHtmlPage(p)
    const base = p.split('/').pop() || p
    rows.push({
      label: base,
      title: p,
      glyph: page ? 'globe' : 'document',
      hint: page ? '预览' : '',
      open: () => (page ? switchSideTab('preview', false, p, { global: !taskId }) : docs.open(p, taskId, targetRoot)),
    })
  }
  return rows
}
async function addWebsiteToComposer(raw, screenshot) {
  const ctx = !state?.listed || starter?.computer
    ? null
    : (activeWorkTab === "console" || activeDraftTask())
      ? { attachments: uploads, locked: sending, focus: () => { $("#inbox").hidden = false; $("#quick").focus() } }
      : ($("#panel").flow?.sources?.id === activeWorkTab && drawerRoot === root ? $("#panel").flow.sources : null);
  const url = webAddress(raw);
  if (!url) return report("请输入有效的 HTTP 或 HTTPS 网址");
  if (!ctx || ctx.locked) return report("当前无法添加来源，请打开可输入的对话");
  const original = ctx.attachments, currentRoot = root;
  if (screenshot) {
    await original.addElement(screenshot, { 来源: url, 说明: "用户主动分享的网页截图" });
  } else {
    const label = new URL(url).hostname;
    let name = label + ".txt", i = 1;
    while (original.items.some((x) => x.name === name)) name = label + " (" + (++i) + ").txt";
    const result = await original.addProjectText(name, "网页来源（仅供参考）\n" + url, () => root === currentRoot);
    if (result === "tooLarge") return report("已超过文本附件上限");
    if (!result) return;
  }
  ctx.focus();
  report("已添加到下一条消息");
}
const dock=sideTabs({
  el,btn,api,report,
  openGeneral:()=>settings.openTab("general"),
  exitDockFull,data:workspaceData,addWebsite:addWebsiteToComposer,listArtifacts:listDeliverables,
  project:()=>root,task:()=>selected,
  isTask:()=>!starter&&!!selected&&activeWorkTab===selected,
  inboxCount:()=>control.inboxCount,
  show:switchSideTab,
  onEmpty:()=>{$('#close').click();setSideTabVisual('new')},
  closePreview:(entry,global)=>sidePreview.close(entry,global),
  read:(path,id)=>docs.open(path,id,root)
})
const sideChatPanel=createSideChatPanel({
  $,el,btn,icon,api,report,
  project:()=>root,
  current:()=>state,
  preferredModel:()=>{
    if(!state)return ''
    const ro=new Set(state.plannerAgents||[])
    const curRun=selected&&activeWorkTab===selected?(state.runs||[]).find(r=>r.id===selected):null
    if(curRun?.agent&&ro.has(curRun.agent)&&state.availableAgents?.includes(curRun.agent)){
      return '@'+curRun.agent+(curRun.model?':'+encodeURIComponent(curRun.model):'')+(curRun.effort?'~'+curRun.effort:'')
    }
    const p=state.scheduling?.planner
    if(p&&ro.has(p.slice(1).split(':')[0])&&state.availableAgents?.includes(p.slice(1).split(':')[0]))return p
    const first=(state.availableAgents||[]).find(a=>ro.has(a))
    return first?'@'+first:''
  },
  getContext:()=>{
    if(!state?.listed)return null
    const curRun=selected&&activeWorkTab===selected?(state.runs||[]).find(r=>r.id===selected):null
    if(curRun){
      const title=readable(curRun.goalTitle||curRun.title||'当前任务').trim()
      const files=(curRun.files||[]).slice(0,12).join(', ')
      return {
        label:'任务 · '+title.slice(0,36),
        text:[`任务标题：${title}`,`状态：${runLabel(curRun)}`,files?`涉及文件：${files}`:''].filter(Boolean).join('\n'),
      }
    }
    return null
  },
  pickModel:openUnifiedModelPicker,
  renderComposerModel,
  prose:(text,streaming=false)=>flowView({el,btn,api,modal,report,project:root,workTools,openDocument:docs.open}).prose(text,undefined,streaming),
  toNewTask:(seed)=>{
    openNewTaskTab(root).then(()=>{
      const q=$('#quick')
      if(q){q.value=seed;q.focus();updateSend()}
    }).catch(report)
  },
})
const openShell=shells({el,btn,project:()=>starter?"@computer":root,task:()=>!starter&&drawerRoot===root&&selected&&!state?.runs?.find(r=>r.id===selected)?.direct?selected:null,report})
function setSideTabVisual(tab, readingFile = false,entry,existing) {
  if(starter&&!['new','inbox','terminal'].includes(tab))return
  activeSideTab=tab
  const aside=$("aside")
  aside.dataset.sideTab=tab
  $("#sideNewPane").hidden=tab!=='new'
  const inboxPane=$("#sideInboxPane")
  if(inboxPane)inboxPane.hidden=tab!=='inbox'
  const chatPane=$("#sideChatPane")
  if(chatPane)chatPane.hidden=tab!=='chat'
  $("#sidePagesPane").hidden=tab!=='pages'
  $("#sideWebPane").hidden=tab!=='url'
  if(!aside.hidden){
    dock.track(tab,entry,existing)
    if(tab==='chat')sideChatPanel.open()
    if(tab==='inbox')control.refreshInbox?.()
    settings.placeProject()
  }
  const reviewPane = $("#sideReviewPane");
  const filesPane = $("#sideFilesPane");
  const gitPane = $("#sideGitPane");
  const previewPane = $("#sidePreviewPane");
  if (reviewPane) reviewPane.hidden = activeSideTab !== "review";
  $("#sideTerminalPane").hidden=activeSideTab!=="terminal";
  gitPane.hidden = activeSideTab !== "git";
  previewPane.hidden = activeSideTab !== "preview";
  if(previewPane.hidden||aside.hidden)sidePreview?.leave()
  else sidePreview?.schedule()
  if (activeSideTab === "files") {
    aside.classList.toggle("reading", !!readingFile);
    filesPane.hidden = false;
  } else {
    aside.classList.remove("reading");
    filesPane.hidden = true;
  }
  const auxOpen = !aside.hidden;
  const tt = $("#toolsToggle");
  if (tt) {
    tt.setAttribute("aria-expanded", String(auxOpen));
    tt.setAttribute("aria-label", tt.title = auxOpen ? "收起分屏工具栏" : "打开分屏工具栏");
  }
}
let autoCollapsedForReview = false;
function restoreReviewSidebar() {
  if (!autoCollapsedForReview) return;
  autoCollapsedForReview = false;
  if (!compactSidebar.matches && localStorage.getItem("fugue-sidebar") !== "closed") {
    setSidebar(true);
  }
}
function switchSideTab(tab, forceTree = false, entry, existing) {
  if(remoteMode&&['preview','terminal'].includes(tab))return report('请在本机使用预览或终端。')
  if(starter&&!['new','inbox','terminal'].includes(tab))return
  const aside = $("aside");
  if (compactSidebar.matches) setSidebar(false);
  else if (tab === "review" && innerWidth < 1280 && !$("#shell").classList.contains("sidebarClosed")) {
    autoCollapsedForReview = true;
    setSidebar(false);
  } else if (tab !== "review") {
    restoreReviewSidebar();
  }
  usage.close();
  aside.classList.add("reviewWide");
  aside.hidden = false;
  $("#expandReview").hidden = false;
  if(['inbox','chat','pages','new','review','url'].includes(tab)){
    setSideTabVisual(tab,false,entry,existing)
    return
  }
  if(tab==="terminal"){
    setSideTabVisual("terminal")
    openShell()
    return
  }
  if (tab === "git") {
    docs.task();
    setSideTabVisual("git");
    sideGit.open().catch(report);
    return;
  }
  if (tab === "preview") {
    setSideTabVisual("preview",false,entry,existing);
    sidePreview.open(false,entry,existing?.global).catch(report);
    return;
  }
  if(!forceTree&&docs.resume())return
  if (forceTree) docs.task();
  setSideTabVisual("files", false);
  docs.showFiles();
}
$("#close").onclick = () => {
  setDockFull(false)
  dock.hide()
  docs.cancelPending()
  sidePreview.leave()
  $("aside").hidden = true
  restoreReviewSidebar()
  $('#toolsToggle').setAttribute('aria-expanded','false')
  $('#toolsToggle').setAttribute('aria-label',$('#toolsToggle').title='打开分屏工具栏')
};
for (const id of ["close"])
  decorate($("#" + id), "dock", $("#" + id).getAttribute("aria-label"));
function paintDockOrigin(){
  const origin=$('#dockOrigin')
  if(starter){
    origin.title='总览'
    origin.setAttribute('aria-label','返回总览')
    origin.replaceChildren(icon('hub',16),el('span','总览'))
    return
  }
  const project=$('#projectName').textContent || '项目'
  const current=state?.runs?.find(r=>r.id===activeWorkTab)
  const task=current&&readable(current.goalCaption||current.goalTitle||current.title||'').trim()
  const label=[project,task].filter(Boolean).join(' / ')
  if(origin.title===label)return
  origin.title=label
  origin.setAttribute('aria-label',(document.documentElement.lang==='en'?'Return to ':'返回')+label)
  origin.replaceChildren(icon('project',16),el('span',project))
  if(task)origin.append(icon('right',13),el('span',task))
  origin.append(icon('right',13))
}
function setDockFull(expanded){
  const aside=$('#auxAside'),toggle=$('#expandReview')
  if(toggle.getAttribute('aria-pressed')===String(expanded)&&!!toggle.querySelector('svg.uiIcon')&&aside.classList.contains('reviewExpanded')===expanded)return
  if(expanded){
    paintDockOrigin()
  }
  const english=document.documentElement.lang==='en'
  const label=expanded?(english?'Exit full view':'退出全屏视图'):(english?'Full view':'全屏视图')
  aside.classList.toggle('reviewExpanded',expanded)
  $('#dockOrigin').hidden=!expanded
  for(const background of [$('#sidebar'),$('.workArea')])background.inert=expanded
  toggle.setAttribute('aria-pressed',String(expanded))
  decorate(toggle,expanded?'shrink':'expand',label)
  if(expanded)toggle.append(el('span',label))
  requestAnimationFrame(()=>{
    aside.querySelector('.dockTab.current')?.scrollIntoView({block:'nearest',inline:'nearest'})
    sidePreview?.schedule()
  })
}
function exitDockFull(){
  if(!$('#auxAside').classList.contains('reviewExpanded'))return false
  setDockFull(false)
  $('#expandReview').focus({preventScroll:true})
  return true
}
$('#dockOrigin').onclick=exitDockFull
$('#expandReview').onclick=()=>setDockFull(!$('#auxAside').classList.contains('reviewExpanded'))
setDockFull(false)
new MutationObserver(()=>{
  if($('#auxAside').hidden)setDockFull(false)
}).observe($('#auxAside'),{attributes:true,attributeFilter:['hidden']})
async function openRun(id, anchor) {
  if(starter&&!sending)leaveStarter()
  // The task pane opens a run directly, without going through switchWorkTab.
  saveCurrentComposerDraft()
  if(selected!==id){
    sidePreview?.reset()
    if(activeSideTab==="preview"||activeSideTab==="review")setSideTabVisual("new")
  }
  if(activeWorkTab==="console")await planGoal.leave()
  usage.close();
  $("#toast").hidden = true;
  terminal?.dispose();
  terminal = null;
  terminalText = "";
  const changingTask=selected!==id
  selected = id;
  activeWorkTab = id;
  lastTaskTab = id;
  for(const [did,d] of draftTaskTabs)if(d.root===root&&emptyTaskDraft(d))draftTaskTabs.delete(did)
  if(changingTask)dock.changeTask()
  selectedChange = null;
  drawerRoot = root;
  $(".taskStageActions")?.replaceChildren();
  $('#panel').hidden = false
  showSurface('task')
  paintWorkTabs();
  if (!$("aside").hidden && activeSideTab === "files" && !$("aside").classList.contains("reading")) {
    docs.showFiles();
  }
  const targetRoot = drawerRoot;
  const reviewKey = JSON.stringify([targetRoot, id]);
  if (!drawerDrafts.has(reviewKey)) {
    if(drawerDrafts.size>=32){
      const reusable=[...drawerDrafts].find(([,d])=>!d.text?.trim()&&!d.files?.length&&!d.refs?.length&&!d.taskSources?.length&&!d.sources?.length&&!d.skills?.length&&!d.handoff)
      if(reusable)drawerDrafts.delete(reusable[0])
    }
    drawerDrafts.set(reviewKey, {
      text: "",
      top: 0,
      follow: true,
    });
  }
  const draft = drawerDrafts.get(reviewKey);
  drawerDrafts.delete(reviewKey);
  drawerDrafts.set(reviewKey, draft);
  async function rewindToTurn(turn) {
    if (!turn || !Number.isInteger(turn.snapshotIndex)) return;
    if (!confirm(`将隔离工作区恢复到第 ${turn.snapshotIndex + 1} 轮结束时的文件快照？\n后续轮次的文件改动将从工作区撤回（对话记录会保留）。`)) return;
    try {
      await api("rewind-run", { root: targetRoot, id, snapshotIndex: turn.snapshotIndex });
      await sync();
      if (selected === id && drawerRoot === targetRoot) await detail();
      report(`已回退隔离工作区至第 ${turn.snapshotIndex + 1} 轮快照`);
    } catch (err) {
      report(err);
    }
  }
  const flow = flowView({
    el,
    btn,
    api,
    report,
    modal,
    workTools,
    project: targetRoot,
    replyTools: { fork: openForkPicker, cite: beginHandoff, logs: openRawLogs, rewind: rewindToTurn },
    openDocument(path,task,project,line){
      if(!line&&task===selected&&project===root&&/\.html?$/i.test(path)){
        let entry=path.replaceAll('\\','/').replace(/^file:\/{2,3}/i,'').replace(/^\/(?=[a-z]:)/i,'').replace(/^\.\//,'')
        const prefix=root.replaceAll('\\','/')+'/'
        if(entry.toLowerCase().startsWith(prefix.toLowerCase()))entry=entry.slice(prefix.length)
        if(!/^(?:\/|[a-z]:)/i.test(entry)&&!entry.split('/').includes('..'))return switchSideTab('preview',false,entry)
      }
      return docs.open(path,task,project,line)
    },
    id,
  });
  const scroller = chatFeed(el,"taskFeed","任务对话"),
    latest = btn(
      "回到最新",
      () => {
        scroller.scrollTop = scroller.scrollHeight;
        latest.hidden = true;
      },
      "jumpLatest",
    );
  latest.prepend(icon("latest", 14));
  latest.hidden = true;
  scroller.onscroll = () => {
    scroller
      .querySelectorAll(":popover-open")
      .forEach(menu => menu.reposition ? menu.reposition() : menu.hidePopover());
    if (!scroller.getClientRects().length) return;
    draft.top = scroller.scrollTop;
    draft.follow =
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 36;
    if (draft.follow) latest.hidden = true;
  };
  const feedback = el("div", "", "drawerFeedback");
  const followup = el("div", "", "drawerFollowup");
  const field = el("textarea", "", "followupInput drawerCommand");
  field.maxLength = 12000;
  field.rows = 1;
  field.value = draft.text;
  const toolbar = el("div", "", "flowTools composerTools");
  let run,
    busy = false;
  function insert(text) {
    const start = field.selectionStart;
    const entry =
      (start && !/\s$/.test(field.value.slice(0, start)) ? " " : "") +
      text +
      " ";
    if (field.value.length + entry.length > field.maxLength)
      return report("已达长度上限。");
    field.setRangeText(entry, start, field.selectionEnd, "end");
    field.oninput();
    field.focus();
  }
  const add = btn("",()=>{}, "flowAdd composerAdd","添加附件或引用");
  const attached=materials({
    field,button:add,host:followup,api,report,project:()=>targetRoot,locked:()=>busy,
    openMenu:true,
    getCompletedTasks:completedTasks,
    onPickTaskRef:(refId)=>{
      draft.sources=[...new Set([...(draft.sources||[]),refId])].slice(0,6)
      const t=completedTasks().find(x=>x.id===refId)
      if(t){
        draft.taskSources=draft.taskSources||[]
        if(!draft.taskSources.some(x=>x.id===refId))draft.taskSources.push({kind:'task',id:refId,title:t.title})
      }
      renderFollowup(run)
    },
    onInsertMention:()=>{
      const cur=field.value
      field.value=(cur?cur.trimEnd()+' ':'')+'@'
      field.focus()
      field.dispatchEvent(new Event('input',{bubbles:true}))
    },
    change:()=>{
      draft.files=attached.items;draft.refs=attached.refs
    },
  })
  attached.restore(draft.files,draft.refs)
  const taskQuotaBtn = btn("", () => quotaRing?.openAt(taskQuotaBtn), "quotaRingBtn", "查看 CLI 额度")
  taskQuotaBtn.setAttribute("aria-haspopup", "true")
  taskQuotaBtn.setAttribute("aria-expanded", "false")
  taskQuotaBtn.setAttribute("aria-controls", "quotaRingPopover")
  const model = btn(
    "",
    () =>
      openUnifiedModelPicker({
        anchor: model, chat:true,
        popoverEl: $("#followupModelMenu"),
        currentToken: model.value || ("@" + run.agent + (run.model ? ":" + run.model : "")),
        fixedAgent: draft.handoff || (!run.interactive&&!run.direct) ? "" : run.agent,
        onSelect: (token) => {
          draft.assignment = token.trim();
          renderFollowup(run);
        },
      }),
    "flowModel composerModel",
    "调整下一轮模型与思考强度",
  );

  add.append(icon("plus", 18));
  const ctxBtn = btn("", () => openContextPopover(), "ctxMeterBtn", "查看上下文占用与一键压缩");
  ctxBtn.hidden = true;
  ctxBtn.setAttribute("aria-haspopup", "true");
  ctxBtn.setAttribute("aria-controls", "contextPopover");
  function openContextPopover() {
    const pop = $("#contextPopover");
    if (!pop || !run?.context) return;
    if (pop.matches(":popover-open")) return pop.hidePopover();
    const ctx = run.context;
    const liveNow = ["running", "needs_approval", "starting"].includes(run.status);
    const pct = ctx.pct || 0;
    const win = ctx.window || 0;
    const level = pct >= 85 ? "high" : pct >= 65 ? "warn" : "low";
    const modeLabel =
      ctx.compactMode === "native"
        ? "原生压缩"
        : ctx.compactMode === "native-threshold"
          ? "自动阈值"
          : ctx.compactMode === "auto-handoff"
            ? "自动压缩"
            : "手动压缩";
    const modelLabel = shortContextModel(ctx.agent, ctx.model);

    // 1. Header: Context · Short Model Name + Mode pill (no long email account name)
    const head = el("div", "", "ctxPopHead");
    const headLeft = el("div", "", "ctxPopTitleGroup");
    headLeft.append(el("strong", "上下文"));
    if (modelLabel) {
      headLeft.append(el("span", "·", "ctxPopSep"), el("span", modelLabel, "ctxModelSub"));
    }
    headLeft.title = agentSummary(ctx.agent, ctx.model, ctx.effort);
    head.append(headLeft, el("span", modeLabel, "ctxModePill"));

    const hero=contextHero(ctx,level)
    // Only prompt tokens count towards the measured input fraction.
    const segDefs = [
      { key: "cacheRead", label: "缓存复用", tokens: ctx.cacheReadTokens || 0, cls: "segCacheRead" },
      { key: "input", label: "新输入", tokens: ctx.inputTokens || 0, cls: "segInput" },
      { key: "cacheWrite", label: "缓存写入", tokens: ctx.cacheWriteTokens || 0, cls: "segCacheWrite" },
      { key: "output", label: "输出", tokens: ctx.outputTokens || 0, cls: "segOutput" },
    ];
    const activeSegs = segDefs.filter((s) => s.tokens > 0);
    const barWrap = el("div", "", "ctxSegBar");
    const inputSegs=activeSegs.filter(s=>s.key!=="output")
    if (win > 0 && inputSegs.length) {
      const segSum = inputSegs.reduce((acc, s) => acc + s.tokens, 0);
      const scale = segSum > win ? win / segSum : 1;
      for (const s of inputSegs) {
        const w = (s.tokens * scale * 100) / win;
        const segEl = el("span", "", "ctxSeg " + s.cls);
        segEl.style.width = `${w.toFixed(2)}%`;
        segEl.title = `${s.label}：${fmtCtxK(s.tokens)}`;
        barWrap.append(segEl);
      }
    } else if (pct > 0) {
      const barFill = el("span", "", "ctxSeg " + (level === "high" ? "segHigh" : level === "warn" ? "segInput" : "segCacheRead"));
      barFill.style.width = `${Math.min(100, Math.max(4, pct))}%`;
      barWrap.append(barFill);
    }

    // 4. Compact Token Breakdown (for Injection tab, avoids duplicating a full table in Overview)
    const tokenChips = activeSegs.length ? el("div", "", "ctxTokenChips") : null;
    if (tokenChips) {
      for (const s of activeSegs) {
        const chip = el("span", "", "ctxTokenChip");
        const share = win > 0 && s.key !== "output" ? ` ${((s.tokens * 100) / win).toFixed(0)}%` : "";
        chip.append(el("i", "", "ctxDot " + s.cls), el("span", `${s.label} ${fmtCtxK(s.tokens)}${share}`));
        tokenChips.append(chip);
      }
      if (win > 0 && ctx.tokens) {
        const rem = Math.max(0, win - (ctx.tokens || 0));
        const remChip = el("span", "", "ctxTokenChip muted");
        remChip.append(el("i", "", "ctxDot segRemain"), el("span", `剩余 ${fmtCtxK(rem)}`));
        tokenChips.append(remChip);
      }
    }

    const metaLeftParts = [];
    if (ctx.cacheHitRate != null) metaLeftParts.push(`缓存命中 ${ctx.cacheHitRate}%`);
    if (win > 0 && ctx.tokens) {
      metaLeftParts.push(`剩余 ${fmtCtxK(Math.max(0, win - (ctx.tokens || 0)))}`);
    }
    const metaRow = el("div", "", "ctxPopMeta");
    metaRow.append(
      el("span", metaLeftParts.join(" · ") || "等待下一轮计量"),
      el("span", ctx.hasSession ? ctx.resumed ? "上次复用会话" : "会话活跃" : ctx.compacted || ctx.summaryPreview ? "下轮新会话" : "单轮独立"),
    );

    // 5. Factual High-Usage Alert
    const alertBox =
      pct >= 75 && !(ctx.compacted && !ctx.tokens)
        ? el(
            "div",
            `已用 ${pct}%，建议先压缩上下文或换模型继续，避免长上下文拖慢响应。`,
            "ctxAlert " + (pct >= 85 ? "high" : "warn"),
          )
        : null;

    // 6. Compact Inline Auto-Compact Threshold (explanatory copy moved to tooltip)
    const thrBlock = el("div", "", "ctxThrBlock");
    const thrLabel = el("span", "自动压缩", "ctxThrLabel");
    thrBlock.title =
      ctx.compactMode === "handoff"
        ? "当前 CLI 无自动计量，达到高位时请点下方「一键压缩」以摘要重建会话。"
        : ctx.compactMode === "auto-handoff"
          ? "达到所选阈值后，将在本轮结束时自动提炼历史摘要并开启清爽新会话。"
          : "达到所选占比后自动触发上下文压缩。";
    thrBlock.append(thrLabel);
    const thrSeg = el("div", "", "ctxThrSeg");
    const curThr = Number(state?.scheduling?.compactThreshold || 0);
    for (const [val, label] of [
      [0, "默认"],
      [60, "60%"],
      [75, "75%"],
      [85, "85%"],
    ]) {
      const b = btn(
        label,
        async () => {
          try {
            await api("planning-policy", { root: targetRoot, compactThreshold: val });
            if (state?.scheduling) state.scheduling.compactThreshold = val;
            await sync();
            for (const btnEl of thrSeg.children) {
              btnEl.setAttribute("aria-pressed", String(Number(btnEl.dataset.val) === val));
            }
          } catch (e) {
            report(e);
          }
        },
        "ctxThrBtn",
      );
      b.type = "button";
      b.dataset.val = String(val);
      b.setAttribute("aria-pressed", String(curThr === val));
      thrSeg.append(b);
    }
    thrBlock.append(thrSeg);

    // 7. Compact Single-Row Actions
    const actRow = el("div", "", "ctxPopActions");
    const compactNow = btn(
      "一键压缩",
      async () => {
        pop.hidePopover();
        try {
          const res = await api("compact-run", { root: targetRoot, id });
          draft.assignment = "";
          await sync();
          await openRun(id);
          report(
            res.mode === "native"
              ? "已通过原生 CLI 压缩会话上下文"
              : res.afterTokens
                ? `已提炼历史摘要（约 ${fmtCtxK(res.afterTokens)}），下一轮将开启清爽会话继续`
                : "已压缩上下文，下一轮将开启清爽会话继续",
          );
        } catch (e) {
          report(e);
        }
      },
      "ctxCompactPrimary",
    );
    compactNow.type = "button";
    compactNow.disabled = liveNow || busy || (ctx.compacted && !ctx.tokens);
    const preview = btn("预览摘要", async () => {
      preview.disabled = true;
      try {
        const result = await api("compact-run", { root: targetRoot, id, preview: true });
        pop.hidePopover();
        const pre = el("pre", result.summaryPreview || "暂无可预览的摘要。", "ctxPreviewModalPre");
        const closeBtn = btn("关闭", () => $("dialog").close(), "primary");
        closeBtn.type = "button";
        modal("上下文摘要预览", pre, dialogActions(closeBtn, el("span")));
      } catch (e) {
        report(e);
      } finally {
        preview.disabled = false;
      }
    }, "ctxSwitchBtn", "预览压缩后保留的历史摘要");
    preview.type = "button";
    preview.disabled = liveNow || busy;
    actRow.append(compactNow, preview);

    if (ctx.canSwitchAgent) {
      const switchBtn = btn(
        "换平台",
        () => {
          pop.hidePopover();
          openUnifiedModelPicker({
            anchor: ctxBtn,
            popoverEl: $("#followupModelMenu"),
            currentToken: "@" + run.agent + (run.model ? ":" + run.model : ""),
            fixedAgent: "",
            title: "压缩摘要并切换到新平台/模型",
            onSelect: async (token) => {
              try {
                await api("compact-run", { root: targetRoot, id, assignment: token });
                draft.assignment = "";
                await sync();
                await openRun(id);
                report("已压缩上下文并切换执行模型");
              } catch (e) {
                report(e);
              }
            },
          });
        },
        "ctxSwitchBtn",
        "压缩摘要并切换到新平台/模型",
      );
      switchBtn.type = "button";
      switchBtn.disabled = liveNow || busy;
      actRow.append(switchBtn);
    }

    const inputBtn = run.prompt
      ? btn(
          "查看完整模型输入",
          () => {
            pop.hidePopover();
            inspector.input(run.prompt);
          },
          "ctxDebugInputBtn",
        )
      : null;
    if (inputBtn) inputBtn.type = "button";

    const injNode = injectionDetails(ctx.injection);
    const memory = contextMemoryPanel(ctx, async (text, before) => {
      await api("task-working-note", { root: targetRoot, id, text, before, revision: ctx.revision });
      await sync();
      await openRun(id);
    }, liveNow || busy);

    const hasTemp = !!ctx.memory?.temporary;
    const memCount = memoryItemCount(ctx);
    const hasInjTab = !!(tokenChips || injNode || inputBtn);
    let switchTab = () => {};
    const quickStrips = [];
    if (hasTemp) {
      const noteStrip = btn("", () => switchTab("memory"), "ctxMiniStrip warm");
      noteStrip.type = "button";
      noteStrip.append(el("span", "临时要求：" + ctx.memory.temporary, "ctxMiniStripText"), icon("right", 12));
      quickStrips.push(noteStrip);
    }
    if (ctx.injection?.tokens) {
      const injStrip = btn("", () => switchTab("injection"), "ctxMiniStrip");
      injStrip.type = "button";
      const miniBar = buildInjectionBar(ctx.injection);
      injStrip.append(...(miniBar ? [miniBar] : []), el("span", `本轮注入 ≈${fmtCtxK(ctx.injection.tokens)} tok`, "ctxMiniStripText"), icon("right", 12));
      quickStrips.push(injStrip);
    }

    const tabbed = buildContextPopoverTabs([
      {
        id: "overview",
        label: "概览",
        nodes: [
          hero,
          ...(ctx.tokens ? [barWrap] : []),
          metaRow,
          ...(alertBox ? [alertBox] : []),
          ...quickStrips,
          thrBlock,
          actRow,
        ],
      },
      {
        id: "memory",
        label: "记忆",
        dot: hasTemp,
        badge: !hasTemp && memCount ? String(memCount) : "",
        nodes: [memory],
      },
      hasInjTab
        ? {
            id: "injection",
            label: "注入",
            nodes: [
              ...(tokenChips ? [tokenChips] : []),
              ...(injNode ? [injNode] : []),
              ...(inputBtn ? [inputBtn] : []),
            ],
          }
        : null,
    ]);
    switchTab = tabbed.select;

    pop.replaceChildren(head, tabbed.nav, tabbed.panels);
    pop.showPopover();
    anchorPopover(pop, ctxBtn, { alignEnd: true, required: 260 });
  }
  const send = btn("", () => submit(send.dataset.action || undefined), "flowSend");
  toolbar.append(add, taskQuotaBtn, model, el('span','','flowSpacer'), ctxBtn, send);
  const sourceLink=btn('',()=>openRun(run.handoffFrom),'handoffSource')
  sourceLink.hidden=true
  const {chip,cancelHandoff,sourceTitle}=handoffChip(el,leaveHandoff)
  function beginHandoff({text,turn}={}){
    if(busy||!run)return
    if(!['completed','merged','review_ready'].includes(run.status))return report('请先等待任务完成')
    if(!draft.handoff){
      draft.handoff={text:field.value,files:attached.items,refs:attached.refs,assignment:draft.assignment}
      draft.requestId=crypto.randomUUID()
      draft.files=[]
      draft.refs=[]
      attached.restore()
      field.value=draft.text=''
    }
    draft.citedAnswer={answer:text,time:turn?.time,question:turn?.user}
    renderFollowup(run)
    field.focus()
  }
  function leaveHandoff(){
    if(!draft.handoff)return
    Object.assign(draft,draft.handoff)
    delete draft.handoff
    delete draft.citedAnswer
    delete draft.sources
    closeContextMention()
    delete draft.requestId
    if(!field.isConnected)return
    field.value=draft.text
    attached.restore(draft.files,draft.refs)
    renderFollowup(run)
    field.focus()
  }
  const nextModel=el('div','','pendingModelSwitch modelSwitchNotice')
  nextModel.setAttribute('role','status')
  nextModel.hidden=true
  const followupRefStrip=el('div','','taskRefStrip followupRefStrip')
  followupRefStrip.hidden=true
  function renderFollowupRefs(){
    followupRefStrip.replaceChildren()
    const skills=draft.skills||[]
    const refs=draft.taskSources||[]
    followupRefStrip.hidden=!skills.length&&!refs.length
    for(const name of skills){
      const b=el('button','','taskRefChip skillRef')
      b.type='button'
      b.title=`本地技能 · $${name} · 点击移除`
      b.setAttribute('aria-label','移除技能 '+name)
      b.append(icon('skills',13),el('span',name,'taskRefLabel'),icon('close',12))
      b.onclick=()=>{
        if(busy)return
        draft.skills=(draft.skills||[]).filter(x=>x!==name)
        renderFollowupRefs()
      }
      followupRefStrip.append(b)
    }
    for(const ref of refs){
      const isDecision=ref.kind==='decision'
      const b=el('button','','taskRefChip'+(isDecision?' decisionRef':''))
      b.type='button'
      b.title=(isDecision?'项目决策 · ':'引用任务成果 · ')+ref.title+' · 点击移除'
      b.setAttribute('aria-label','移除引用 '+ref.title)
      b.append(icon(isDecision?'sparkle':'passed',13),el('span',ref.title,'taskRefLabel'),icon('close',12))
      b.onclick=()=>{
        if(busy)return
        draft.taskSources=(draft.taskSources||[]).filter(x=>x.id!==ref.id)
        if(!isDecision)draft.sources=(draft.sources||[]).filter(x=>x!==ref.id)
        renderFollowupRefs()
      }
      followupRefStrip.append(b)
    }
  }
  const taskQuestionHost=el('div','','taskQuestionHost')
  const messageQueue=el('div','','messageQueue')
  followup.append(chip,nextModel,followupRefStrip,messageQueue,field,toolbar);
  feedback.append(el("p", "", "error"), el("div", "", "controls"), taskQuestionHost, followup);
  async function submit(key) {
    if (!run || busy || !field.isConnected || selected !== id) return;
    const input = field.value.trim();
    if (!key && /^\/compact$/i.test(input)) {
      field.value = draft.text = "";
      refreshDraft();
      if (!ctxBtn.hidden) ctxBtn.click();
      else report("当前任务暂无需压缩上下文。");
      return;
    }
    if (!key && /^\/clear$/i.test(input)) {
      field.value = draft.text = "";
      attached.restore([], []);
      draft.files = []; draft.refs = []; draft.taskSources = []; draft.sources = []; draft.skills = [];
      renderFollowupRefs();
      refreshDraft();
      return;
    }
    const action = key || (canResume(run)&&(!run.canFollowUp||run.queue?.length)?'resume':inputAction(run));
    if (!input && !['stop','resume'].includes(action)) return;
    if(attached.items.length && ["queue","resume"].includes(action))return report("请等待当前轮结束后再发送附件。")
    if(draft.handoff && !key){
      if(action!=='followup')throw Error('请等待当前任务完成')
      const explicit=explicitPlan(input,state.agents,state.modelOptions)
      if(explicit&&!explicit.ready)throw Error('请每行指定一个模型，或使用下方模型执行整个任务')
      const source={id,turnCount:run.turnCount,...draft.citedAnswer}
      const extraIds=draft.sources||[]
      busy=true
      renderFollowup(run)
      try{
        const files=await attached.upload()
        const refs=await buildTaskRefContext(extraIds.map(id=>({id})))
        if(root!==targetRoot||selected!==id)return
        const planner=state.scheduling.planner
        const result=await api('discussion',{op:'message',text:withComposerRefs(input,attached.refs),root:targetRoot,
          prepare:true,source,referenceData:refs,files:files?.id,planner,units:explicit?.steps,
          assignment:explicit?.steps[0]?.assignment||model.value||'@'+(inheritedAgent(state.scheduling)||composerAgent())})
        leaveHandoff()
        if(root!==targetRoot||selected!==id)return
        switchWorkTab('console')
        composerMode=''
        setDirect(false)
        discussion.enter(result.thread)
        showComposer(true)
      }finally{
        busy=false
        if(field.isConnected)renderFollowup(run)
      }
      return
    }
    const revision = run.turnCount;
    const direct = resumesDirect(run,action)
    if (direct && !await confirmDirectResume()) return
    if (!field.isConnected || selected !== id || run.turnCount !== revision)
      return;
    busy = true;
    if (action === "followup" && draft.assignment) draft.follow = true;
    renderFollowup(run);
    try {
      let extraRefBody = "";
      if (["followup","queue","resume"].includes(action) && draft.taskSources?.length) {
        const ref = await buildTaskRefContext(draft.taskSources);
        if (ref?.body) extraRefBody = "\n\n引用成果（仅供参考，不扩展当前授权）\n" + ref.body;
      }
      const composed = action === "input"
        ? input + "\r"
        : ["followup","queue","resume"].includes(action)
          ? withSelectedSkills(withComposerRefs(input, attached.refs) + extraRefBody, draft.skills || [])
          : withSelectedSkills(input, draft.skills || []);
      const payload = {
        root: targetRoot,
        id,
        action,
        taskPermission: action==="followup"&&!run.direct&&!run.interactive?
          (targetRoot===state?.root&&state?.permission==="auto"?"auto":"default"):undefined,
        files:action==="followup"?(await attached.upload()).id:undefined,
        ...(action === "followup" && ["completed", "merged"].includes(run.status) && !direct && await chooseLocal(targetRoot)),
        revision: direct ? "direct" : revision,
        input: composed,
        assignment: action === "followup" ? draft.assignment : undefined,
      };
      const result=await postTask(payload)
      if (action !== "stop") {
        if(["followup","queue","resume"].includes(action)){attached.restore();draft.files=[];draft.refs=[];draft.taskSources=[];draft.sources=[];draft.skills=[];renderFollowupRefs()}
        field.value = draft.text = "";
        delete draft.assignment;
        if (selected === id) selectedChange = null;
      }
      await sync();
      if(result?.started&&selected===id)await openRun(result.started)
    } finally {
      busy = false;
      if (field.isConnected) renderFollowup(run);
    }
  }
  function refreshDraft() {
    const value = !!field.value.trim();
    const action=value?'':taskLive(run)?'stop':canResume(run)?'resume':''
    send.dataset.action=action
    send.disabled=busy||(!value&&!action)
    send.title=action==='stop'?'暂停任务':action==='resume'?'继续执行':draft.handoff?'交接新任务':
      taskLive(run)?run.interactive?'发送到终端':'发送补充':'发送追问'
    send.setAttribute('aria-label',send.title)
    send.replaceChildren(icon(action==='stop'?'stop':action==='resume'?'play':'send',action?14:18))
    field.style.height = "auto";
    field.style.height = Math.min(124, field.scrollHeight + 2) + "px";
    paintRecentDrafts();
  }
  function canResume(r){
    return r?.status==='interrupted'&&!r.conflict&&!r.quotaWait
  }
  renderFollowup = (r) => {
    run = r;
    const live = ["running", "needs_approval"].includes(r.status);
    if(r.status==='blocked'&&r.pendingQuestion){
      const qKey=JSON.stringify([r.id,r.turnCount,r.pendingQuestion])
      if(taskQuestionHost.dataset.key!==qKey){
        taskQuestionHost.dataset.key=qKey
        const qList=[{
          id:'task-input',
          question:r.pendingQuestion.prompt||r.pendingQuestion.question||'请确认以继续任务',
          options:(r.pendingQuestion.options||[]).map(o=>typeof o==='string'?{label:o}:o),
          allowCustom:true,
        }]
        taskQuestionHost.replaceChildren(renderQuestionCard({
          questions:qList,
          busy,
          el,
          icon,
          onSubmit:async ans=>{
            if(busy)return
            field.value=draft.text=ans.text
            await submit('followup').catch(report)
          },
          onSkip:()=>{taskQuestionHost.replaceChildren()},
        }))
      }
      taskQuestionHost.hidden=false
    }else{
      taskQuestionHost.hidden=true
      if(taskQuestionHost.dataset.key){taskQuestionHost.dataset.key='';taskQuestionHost.replaceChildren()}
    }
    const canWrite=live||canResume(r)||!!draft.handoff||r.canFollowUp
    followup.hidden = !canWrite
    field.disabled = busy
    add.hidden = !!r.interactive
    const items=r.queue||r.turns.at(-1)?.queue||[]
    const updateQueue=async(index,edit)=>{
      if(edit&&field.value.trim())throw Error('请先处理输入框里的草稿。')
      await postTask({root:targetRoot,id,action:edit?'unqueue':'promote',revision:r.turnCount,input:{index,text:items[index]}})
      if(edit){field.value=draft.text=items[index];field.focus();refreshDraft()}
      await sync()
    }
    queueControls(messageQueue,items,{el,btn,icon,edit:i=>updateQueue(i,true),send:live?i=>updateQueue(i,false):null})
    chip.hidden=!draft.handoff
    sourceTitle.textContent=readable(r.goalCaption||r.goalTitle||r.title)+(draft.sources?.length?' · 引用 '+draft.sources.length+' 项':'')
    cancelHandoff.disabled=busy
    sourceLink.hidden=!r.handoffFrom
    if(r.handoffFrom){
      const parent=state.runs.find(item=>item.id===r.handoffFrom)
      sourceLink.replaceChildren(icon('cite',14),el('span',readable(parent?.goalCaption||parent?.goalTitle||parent?.title||'来源任务')))
    }
    field.placeholder = draft.handoff?'希望新任务做什么？':live
      ? r.interactive
        ? "输入终端回复…"
        : "补充要求…"
      : r.reviewing && r.status === "blocked"
        ? "向执行步骤补充要求并重新修改…"
        : canResume(r)?"已暂停，可补充要求或继续执行…":"继续追问…";
    field.setAttribute(
      "aria-label",
      live ? (r.interactive ? "终端回复" : "补充指令") : "追问当前任务",
    );
    model.disabled = live || !draft.handoff&&(!r.canFollowUp||canResume(r)&&!!r.queue?.length);
    const targetStage = live?r.lead:!draft.handoff?followupStageOf(r):null;
    const baseAgent = targetStage?.agent || r.agent;
    const baseModel = targetStage ? (targetStage.model || "") : (r.model || "");
    const baseEffort = targetStage ? (targetStage.effort || "") : (r.effort || "");
    model.value =
      draft.assignment ||
      "@" +
        baseAgent +
        (baseModel || baseEffort
          ? ":" +
            encodeURIComponent(baseModel) +
            (baseEffort ? "~" + baseEffort : "")
          : "");
    renderComposerModel(model, model.value, live ? r.lead?"当前主 Agent":"当前执行模型" : "调整下一轮模型与思考强度");
    quotaRing?.paint();
    const ctx = r.context;
    const currentTaskTok = "@" + baseAgent + (baseModel ? ":" + encodeURIComponent(baseModel) : "");
    const switchInfo =
      !live && !draft.handoff && draft.assignment
        ? describeModelSwitch({
            currentToken: currentTaskTok,
            nextToken: draft.assignment,
            warmModels: Array.isArray(r.warmModels) ? r.warmModels : [],
            formatName: tokenDisplayName,
            contextLabel: "工作区现场与兼容摘要",
          })
        : null;
    renderModelSwitchNotice(nextModel, switchInfo, {
      resetLabel: "恢复当前模型",
      onReset: () => {
        delete draft.assignment;
        renderFollowup(run);
      },
    });
    const showCtx =
      !r.interactive &&
      ctx &&
      (ctx.tokens > 0 || ctx.compacted || ((ctx.hasSession || r.prompt) && !live));
    ctxBtn.hidden = !!draft.handoff || !showCtx;
    if (showCtx) {
      const pct = ctx.pct || 0;
      const lvl = pct >= 80 ? "high" : pct >= 60 ? "warn" : "low";
      ctxBtn.dataset.level = lvl;
      ctxBtn.replaceChildren(
        paintSmallCtxRing(pct),
        el("span", ctx.compacted && !ctx.tokens ? "已压缩" : ctx.pct==null?"上下文":contextPercent(ctx)),
      );
      ctxBtn.title = ctx.compacted && !ctx.tokens
        ? "上下文已压缩 · 点击查看或切换平台"
        : ctx.pct==null ? "查看上下文与记忆" : `上下文 ${fmtCtxK(ctx.tokens)} / ${fmtCtxK(ctx.window)} (${contextPercent(ctx)}) · 点击一键压缩`;
    }
    // A read-only popover opened mid-turn should unlock with the final measurement.
    const pop=$("#contextPopover:popover-open")
    if(!ctxBtn.hidden&&!busy&&!live&&r.status!=="starting"&&pop?.querySelector(".ctxNote:disabled,.ctxTempAddBtn:disabled")){
      const wasMem=pop.querySelector('.ctxTabBtn[aria-selected="true"]')?.textContent?.includes('记忆')
      pop.hidePopover()
      openContextPopover()
      if(wasMem)pop.querySelectorAll('.ctxTabBtn')[1]?.click()
    }
    renderFollowupRefs();
    refreshDraft();
  };
  field.oninput = () => {
    draft.text = field.value
    const end = field.selectionStart ?? field.value.length
    const before = field.value.slice(0, end)
    const afterChar = field.value[end] || ""
    const followupCommands = [
      {
        cmd: '/compact',
        title: '压缩当前任务上下文',
        desc: '提炼摘要并开启清爽会话继续',
        run: () => {
          if (!ctxBtn.hidden) ctxBtn.click()
          else report('当前任务暂无需压缩上下文。')
        },
      },
      {
        cmd: '/clear',
        title: '清空输入与附件',
        desc: '清除当前文字、技能与附件',
        run: () => {
          field.value = draft.text = ''
          attached.restore([], [])
          draft.files = []; draft.refs = []; draft.taskSources = []; draft.sources = []; draft.skills = []
          renderFollowupRefs()
          refreshDraft()
        },
      },
    ]
    const pickFollowupSkill = (name) => {
      draft.skills = [...new Set([...(draft.skills || []), name])].slice(0, 4)
      renderFollowupRefs()
      refreshDraft()
    }
    const slashMatch = !field.disabled && (!afterChar || /\s/.test(afterChar)) && /^\/([^\s/]{0,24})$/.exec(before)
    const skillMatch = !field.disabled && /(?:^|\s)\$([^\s$]{0,40})$/.exec(before)
    if (slashMatch) {
      closeContextMention()
      openSlashMenu(field, slashMatch[0], followupCommands, {
        range: { start: 0, end },
        agentId: (draft.assignment ? draft.assignment.slice(1).split(':')[0] : run?.agent) || '',
        selectedSkills: draft.skills || [],
        onPickSkill: pickFollowupSkill,
        onAfterApply: () => { draft.text = field.value; refreshDraft() },
      })
    } else if (skillMatch) {
      closeContextMention()
      openSlashMenu(field, '$' + skillMatch[1], followupCommands, {
        skillsOnly: true,
        range: { start: end - skillMatch[1].length - 1, end },
        agentId: (draft.assignment ? draft.assignment.slice(1).split(':')[0] : run?.agent) || '',
        selectedSkills: draft.skills || [],
        onPickSkill: pickFollowupSkill,
        onAfterApply: () => { draft.text = field.value; refreshDraft() },
      })
    } else {
      closeSlashMenu()
      const m = /(?:^|\s)@([^\s@]{0,100})$/.exec(before)
      if (m && !field.disabled) {
        openContextMention(field, {
          field,
          query: m[1],
          currentRefs: attached.refs,
          range: { start: end - m[1].length - 1, end },
          onReference: (item) => {
            if (item.kind === 'task' || item.kind === 'decision') {
              draft.taskSources = draft.taskSources || []
              if (item.kind === 'task') draft.sources = [...new Set([...(draft.sources || []), item.id])].slice(0, 6)
              const refId = item.id
              if (!draft.taskSources.some(x => x.id === refId)) {
                draft.taskSources.push({ kind: item.kind, id: refId, title: item.title, version:item.version })
              }
            } else {
              attached.addRef(item.path)
            }
            draft.refs = attached.refs
            renderFollowupRefs()
            field.oninput()
            renderFollowup(run)
            field.focus()
          },
        })
      } else {
        closeContextMention()
      }
    }
    refreshDraft();
  };
  field.onkeydown = (e) => {
    if (slashState && $("#slashMenu")?.matches(":popover-open") && !e.isComposing) {
      slashKey(e)
      if (e.defaultPrevented) return
    }
    if (contextState && contextMenu?.matches(':popover-open') && !e.isComposing) {
      const { items, activeIndex, highlight, apply } = contextState
      if (e.key === 'Escape') { closeContextMention(); e.preventDefault(); return }
      if (items?.length && ['ArrowDown', 'ArrowUp', 'Tab', 'Enter'].includes(e.key)) {
        e.preventDefault()
        if (e.key === 'ArrowDown') highlight((activeIndex + 1) % items.length)
        else if (e.key === 'ArrowUp') highlight(activeIndex <= 0 ? items.length - 1 : activeIndex - 1)
        else if (activeIndex >= 0) apply(items[activeIndex].entry)
        return
      }
    }
    if(field.value.trim())submitOnEnter(e,state?.keyboard?.sendMode,send)
  };
  const history = el("details", "", "drawerHistory");
  const scope = el("summary", "", "changeScope");
  scope.setAttribute("aria-label", "选择变更范围");
  history.append(scope, el("div", "", "changeScopeOptions"));
  const fitHistory = () => {
    const pane = history.closest("#sideReviewPane");
    if (!pane || !history.open) return;
    const bounds = pane.getBoundingClientRect();
    const anchor = scope.getBoundingClientRect();
    const menu = history.querySelector(".changeScopeOptions");
    menu.style.width = Math.max(0,Math.min(308,bounds.width-24))+"px";
    menu.style.right = Math.min(0,anchor.right-bounds.left-12-menu.offsetWidth)+"px";
    menu.style.maxHeight = Math.max(0,Math.min(360,bounds.bottom-anchor.bottom-16))+"px";
  };
  const historyResize = new ResizeObserver(fitHistory);
  history.ontoggle = () => {
    historyResize.disconnect();
    const pane = history.closest("#sideReviewPane");
    if (history.open && pane) {
      fitHistory();
      historyResize.observe(pane);
      historyResize.observe(history.parentElement);
    }
  };
  history.onkeydown = (event) => {
    if (event.key === "Escape" && history.open) {
      event.preventDefault();
      event.stopPropagation();
      history.open = false;
      scope.focus();
    }
  };
  const deliverySlot = el("div", "", "deliverySlot");
  const execution = el("div", "", "drawerExecution");
  execution.append(el("div", "", "runOutput"), el("div", "", "console"));

  const stagesHost = el("div", "", "stages");
  scroller.append(
    sourceLink,
    el("div", "", "flowWarnings"),
    execution,
    deliverySlot,
  );
  const tabPane = el("div", "", "drawerTabPane");
  tabPane.hidden = true;
  let activeTab = "process";
  const fmtTokens = (n) => {
    const v = Number(n) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(2).replace(/\.?0+$/, "") + "M";
    if (v >= 1000) return (v / 1000).toFixed(v >= 10000 ? 1 : 2).replace(/\.?0+$/, "") + "k";
    return String(v);
  };
  const fmtDuration = (ms) => {
    const s = Math.max(0, Math.round((ms || 0) / 1000));
    if (s < 60) return s + "秒";
    const m = Math.floor(s / 60), rem = s % 60;
    return rem ? m + "分" + rem + "秒" : m + "分";
  };
  function renderMetricsPane(r) {
    if (!r) {
      tabPane.replaceChildren(el("p", "正在读取消耗统计…", "drawerPaneHint"));
      return;
    }
    const u = r.usage || { total: 0, input: 0, output: 0, read: 0, write: 0, thought: 0, cacheKnown: false, cacheHitRate: null, steps: [] };
    const loop = r.report?.loopUsage;
    const usage = r.report?.phaseUsage || r.report?.observedUsage || [];
    const le = r.ledgerEntry;
    const fmtVal = (n) => (n == null ? "未知" : fmtTokens(n));
    const wrap = el("div", "", "metricsPane");
    const grid = el("div", "", "metricsCards");
    const card = (label, value, sub, accent = "", tip = "") => {
      const box = el("div", "", "metricCard" + (accent ? " " + accent : ""));
      if (tip) box.title = tip;
      box.append(el("span", label, "metricLabel"), el("strong", value, "metricValue"));
      if (sub) box.append(el("small", sub, "metricSub"));
      return box;
    };
    const ioParts = [];
    if (u.input) ioParts.push("输入 " + fmtTokens(u.input));
    if (u.output) ioParts.push("输出 " + fmtTokens(u.output));
    if (u.thought) ioParts.push("思考 " + fmtTokens(u.thought));
    const totalSub = ioParts.length
      ? ioParts.join(" · ")
      : loop?.calls
        ? `${loop.calls} 次调用`
        : "等待模型返回计量";
    grid.append(
      card(
        "累计 Token 消耗",
        u.turnsWithMeter ? u.total.toLocaleString("zh-CN") : "暂无读数",
        totalSub,
      ),
      card(
        "缓存命中",
        u.cacheKnown && u.cacheHitRate != null ? u.cacheHitRate + "%" : "未上报",
        u.cacheKnown
          ? "读取 " + fmtTokens(u.read) + (u.write ? " · 写入 " + fmtTokens(u.write) : "")
          : "当前 CLI 未上报缓存",
        u.cacheKnown && u.cacheHitRate >= 50 ? "good" : "",
      ),
    );
    const nonZeroUsage = usage
      .map((item) => {
        const wins = Object.entries(item.windows || {}).filter(([, v]) => Number(v?.points) > 0);
        return wins.length ? { ...item, nonZeroWindows: wins } : null;
      })
      .filter(Boolean);
    const h5Sum = le?.quota?.measured?.["5h"]
      || nonZeroUsage.reduce((acc, item) => acc + (Number(item?.windows?.["5h"]?.points) || 0), 0);
    const wkSum = le?.quota?.measured?.weekly
      || nonZeroUsage.reduce((acc, item) => acc + (Number(item?.windows?.weekly?.points) || 0), 0);
    const apiUsd = Number.isFinite(le?.apiEstimateUsd) && le.apiEstimateUsd > 0 ? le.apiEstimateUsd : 0;
    const quotaTip = nonZeroUsage
      .map((item) => [item.group || accountLabel(item.agent), ...item.nonZeroWindows.map(([k, v]) => `${k === "weekly" ? "每周" : "5H"} −${Number(v.points.toFixed(2))}%`)].join(" · "))
      .join("\n");
    if (h5Sum > 0 || wkSum > 0 || apiUsd > 0) {
      const qMain = h5Sum > 0
        ? `5H −${Number(h5Sum.toFixed(1))}%`
        : wkSum > 0
          ? `每周 −${Number(wkSum.toFixed(1))}%`
          : `~$${apiUsd.toFixed(2)}`;
      const qSubs = [];
      if (h5Sum > 0 && wkSum > 0) qSubs.push(`每周 −${Number(wkSum.toFixed(1))}%`);
      if (apiUsd > 0 && (h5Sum > 0 || wkSum > 0)) qSubs.push(`参考 ~$${apiUsd.toFixed(2)}`);
      if (!qSubs.length && nonZeroUsage[0]) qSubs.push(nonZeroUsage[0].group || accountLabel(nonZeroUsage[0].agent));
      grid.append(card("额度变化", qMain, qSubs.join(" · ") || "实测窗口差值", "warm", quotaTip));
    } else if (loop?.peakInput) {
      grid.append(card("峰值输入", fmtTokens(loop.peakInput) + " tok", "单轮最大输入"));
    }
    wrap.append(grid);

    const models = taskBreakdown(el, u);
    if (models.childElementCount) {
      models.classList.add("metricsModels");
      const modelSection = el("section", "", "metricsSection");
      modelSection.append(el("div", "模型用量", "metricsSectionTitle"), models);
      wrap.append(modelSection);
    }

    const distinctQuotaAccounts = new Set(nonZeroUsage.map((item) => item.group || accountLabel(item.agent)));
    if (distinctQuotaAccounts.size > 1) {
      const qSection = el("section", "", "metricsSection");
      qSection.append(el("div", "各账号额度变化", "metricsSectionTitle"));
      const box = el("div", "", "metricsCardBox");
      for (const item of nonZeroUsage) {
        const phase = ({ analysis: "分析", work: "执行", plan: "规划", review: "复核", mixed: "合计" })[item.phase] || "";
        const row = el("div", "", "metricsTableRow");
        row.append(el("span", [phase, item.group || accountLabel(item.agent)].filter(Boolean).join(" · "), "metricsRowName"));
        const chips = el("div", "", "metricsQuotaChips");
        for (const [k, v] of item.nonZeroWindows) {
          chips.append(el("span", (k === "weekly" ? "每周" : "5H") + " −" + Number(v.points.toFixed(2)) + "%", "metricsQuotaChip active"));
        }
        row.append(chips);
        box.append(row);
      }
      qSection.append(box);
      wrap.append(qSection);
    }

    const stages = r.stages || [];
    const byIndex = new Map((u.steps || []).map((s) => [s.index, s]));
    const routingByIndex = new Map((r.routingSummary?.entries || []).map((e, i) => [e.index ?? i, e]));
    const buildStepRow = (i, st) => {
      const m = byIndex.get(i);
      const rt = routingByIndex.get(i);
      const row = el("div", "", "metricsStepRow");
      const left = el("div", "", "metricsStepInfo");
      const title = st.review && r.goalTitle ? "复核" : readable(st.title);
      const modelName = formatModelName(m?.model || st.model) || accountLabel(st.agent);
      const top = el("div", "", "metricsStepTop");
      top.append(mark(st.agent), el("strong", title));
      const metaLine = el("div", "", "metricsStepMeta");
      const effort = st.effort || m?.effort;
      metaLine.append(el("span", effort ? modelName + " · " + effortLabel(effort) : modelName));
      const reason = rt?.reason || st.decision?.reason;
      if (reason) {
        row.dataset.index = i;
        const explanation = el("div", reason, "metricExplanation");
        const toggle = btn("选择理由", () => setOpen(explanation.hidden), "metricReason");
        toggle.append(icon("down", 13));
        function setOpen(open) {
          explanation.hidden = !open;
          toggle.setAttribute("aria-expanded", String(open));
        }
        setOpen(!!tabPane.querySelector('.metricsStepRow[data-index="' + i + '"] .metricReason[aria-expanded=true]'));
        metaLine.append(toggle);
        row.append(explanation);
      }
      left.append(top, metaLine);
      const right = el("div", "", "metricsStepStats");
      if (m && m.total > 0) {
        right.append(el("strong", fmtTokens(m.total) + " tok"));
        if (m.cacheKnown && m.cacheHitRate != null) {
          right.append(el("span", "缓存 " + m.cacheHitRate + "%", "cachePill" + (m.cacheHitRate >= 50 ? " good" : "")));
        }
      } else {
        right.append(el("span", i > r.index ? "待执行" : "—", "metricsMuted"));
      }
      row.prepend(left, right);
      return row;
    };

    if (stages.length > 1) {
      const stepList = el("section", "", "metricsSection");
      stepList.append(el("div", "执行步骤", "metricsSectionTitle"));
      for (const [i, st] of stages.entries()) stepList.append(buildStepRow(i, st));
      wrap.append(stepList);
    }

    tabPane.replaceChildren(wrap);
  }
  function openRawLogs() {
    inspector.logs(targetRoot,id,run)
  }
  function selectTab(name) {
    activeTab = name;
    (document.querySelector("#taskHeaderMeta .usageMeterPill") || panel.querySelector(".usageMeterPill"))?.setAttribute("aria-pressed", String(name === "metrics"));
    const showScroller = name === "process";
    stagesHost.hidden = !showScroller;
    scroller.hidden = !showScroller;
    feedback.hidden = !showScroller;
    if (!showScroller) latest.hidden = true;
    tabPane.hidden = showScroller;
    if (name === "metrics") renderMetricsPane(run);
  }
  const panel = $("#panel");
  panel.setAttribute("aria-busy","true")
  panel.replaceChildren(
    taskHeader(),
    el("div", "", "meta"),
    stagesHost,
    tabPane,
    scroller,
    latest,
    feedback,
  );
  quotaRing?.paint();
  panel.querySelector("h2").textContent = readable(state.runs.find(r=>r.id===id)?.goalTitle || state.runs.find(r=>r.id===id)?.title || "")
  panel.querySelector("h2").onclick = (e) =>
    e.currentTarget.classList.toggle("fullTitle");
  panel.flow = {
    ...flow,
    sources:{
      id,attachments:attached,focus:()=>field.focus(),submit,
      get run(){return run},
      get text(){return field.value},
      get live(){return ['running','starting','needs_approval'].includes(run?.status)},
      get sourceTurn(){return draft.handoff?undefined:run?.turns?.findLast(t=>t.attachmentNames?.length)},
      get used(){return this.sourceTurn?.attachmentNames||[]},
      get locked(){return !run||busy||field.hidden||followup.hidden||add.hidden||['running','needs_approval'].includes(run.status)},
      get tasks(){return (draft.sources||[]).map(id=>({id,title:state.runs.find(r=>r.id===id)?.title||'来源任务'}))},
      async addTask(ref){
        if(draft.handoff){
          if(draft.sources?.length>=6)throw Error("最多引用 6 项任务")
          draft.sources=[...new Set([...(draft.sources||[]),ref])]
          renderFollowup(run)
        }else{
          const result=await buildTaskRefContext([{id:ref}])
          const ok=await attached.addProjectText("引用任务-"+ref+".txt","引用成果（仅供参考，不扩展当前授权）\n"+result.body,()=>selected===id&&field.isConnected)
          if(ok==='tooLarge')throw Error("已超过文本附件上限")
        }
      },
      removeTask:ref=>{draft.sources=draft.sources.filter(id=>id!==ref.id);renderFollowup(run)},
    },
    insert,
    scroller,
    latest,
    draft,
    initial: true,
    openRawLogs,
    model,
    setAgent: (id) => {
      if (!run) throw Error("当前任务尚未加载完成。");
      if (["running", "starting", "needs_approval"].includes(run.status))
        throw Error("任务执行中，请等本轮结束后再切换账号。");
      if ((run.direct || run.interactive) && id !== run.agent)
        throw Error("直写或终端任务请继续使用原账号。");
      draft.assignment = retargetAssignment(model.value, id);
      renderFollowup(run);
    },
    anchor,
    selectTab,
    renderMetricsPane,
    fmtTokens,
    fmtDuration,
    getActiveTab: () => activeTab,
    focusedStep: null,
  };
  review = reviewViewer($("#sideReviewPane"), {
    history,
    loadFile: async (filePath, silent = false) => {
      try {
        const res = await api("run-file", { root: targetRoot, id, path: filePath });
        const lines = res?.lines;
        if (lines?.at(-1) === "") lines.pop();
        return lines || null;
      } catch (err) {
        if (!silent) report(err);
        return null;
      }
    },
    comment: (payload, { autoSend = false } = {}) => {
      if (!followup.hidden && !field.disabled && !field.hidden) {
        const sep = field.value.trim() ? "\n" : "";
        field.value = field.value + sep + payload;
        field.oninput();
        if (autoSend && !busy) {
          submit().catch(report);
          report("已发送审查批注给 AI");
        } else {
          field.value += "\n";
          field.oninput();
          field.focus();
          report("已填入追问框，可继续补充后发送");
        }
        return;
      }
      navigator.clipboard
        .writeText(payload)
        .then(() => report("已复制代码批注"))
        .catch(report);
    },
    reference: (location) => {
      if (!followup.hidden && !field.disabled && !field.hidden)
        return insert(location);
      navigator.clipboard
        .writeText(location)
        .then(() => report("已复制 " + location))
        .catch(report);
    },
    onOpenFile: (filePath) => docs.open(filePath, id, targetRoot),
    onCopy: (msg) => report(msg),
    onQuickCommit: async (message, paths) => {
      sideGit.prepare(message,paths)
      switchSideTab("git")
    },
    onRevertFile: async (filePath) => {
      if (!confirm(`确定丢弃隔离工作区中「${filePath}」的全部改动？`)) return;
      await api("revert-file", { root: targetRoot, id, file: filePath });
      await sync();
      if (selected === id && drawerRoot === targetRoot) await detail();
      report(`已丢弃 ${filePath} 的改动`);
    },
    onSelectionChange: syncMergeSelection,
  });
  const opening = panel.flow
  try { await detail(true) } finally {
    if(panel.flow===opening)panel.removeAttribute("aria-busy")
  }
}
const changeTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
async function confirmRerun(id, targetRoot) {
  await notebook.flush();
  const latest = await api("state", { root: targetRoot });
  if (id !== selected || targetRoot !== drawerRoot) return;
  let revision = latest.plan.revision;
  const errorText = el("p", "", "error");
  errorText.setAttribute("role", "alert");
  const confirm = btn(
    "确认重置并重跑",
    async () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      try {
        await notebook.flush();
        await api("action", {
          root: targetRoot,
          id,
          action: "rerun",
          revision,
        });
        $("dialog").close();
        if (id === selected && targetRoot === drawerRoot) {
          selectedChange = null;
        }
        await sync();
      } catch (error) {
        errorText.textContent = error.message;
        if (error.message.includes("大纲已更新")) {
          const current = await api("state", { root: targetRoot });
          revision = current.plan.revision;
        }
      } finally {
        confirm.disabled = false;
      }
    },
    "primary",
  );
  const actions = el("div", "", "rerunConfirmActions");
  const cancel = btn("取消", () => $("dialog").close());
  actions.append(cancel, confirm);
  modal(
    "重新执行",
    el(
      "p",
      "当前隔离工作区中未合并的改动和新增文件将被清除。",
      "rerunConfirmBody",
    ),
    el(
      "p",
      "Fugue 会保留这条任务和修改记录，按已保存的任务内容开启新会话。",
      "meta",
    ),
    errorText,
    actions,
  );
  cancel.focus();
}
function showHistory(container, history, change) {
  const seen = new Set();
  const entries = history.map((entry,index) => {
    const prompt = (entry.prompt || "").replace(/^@\S+\s+/, "").trim();
    const caption = seen.has(prompt) ? "" : prompt;
    seen.add(prompt);
    return {...entry, caption, label:"第 " + (index + 1) + " 轮"};
  }).filter(entry => entry.files?.length && !entry.captureError);
  container.hidden = entries.length < 2 && !change;
  if (container.hidden) container.open = false;
  const key = JSON.stringify([change, entries.map(e => [e.id,e.label,e.caption,e.lineStats])]);
  if (container.dataset.key === key) return;
  container.dataset.key = key;
  const scope = container.querySelector("summary");
  const options = container.querySelector(".changeScopeOptions");
  const record = entries.find((entry) => entry.id === change);
  scope.replaceChildren(
    el("span", record ? record.label : "全部变更"),
    icon("down", 14),
  );
  async function choose(id) {
    selectedChange = id;
    $("#panel .controls").replaceChildren();
    $("#sideReviewPane .mergeSlot")?.replaceChildren();
    delete $("#panel .controls").dataset.signature;
    container.open = false;
    scope.focus({ preventScroll: true });
    await detail();
  }
  const all = btn("全部变更", () => choose(null), "historyEntry");
  all.setAttribute("aria-pressed", String(!change));
  if (!change) all.prepend(icon("check", 14));
  const list = el("ol", "", "historyList");
  for (const entry of entries.reverse()) {
    const row = el("li");
    const open = btn("", () => choose(entry.id), "historyEntry");
    open.setAttribute("aria-pressed", String(entry.id === change));
    const heading = el("span", "", "historyHeading");
    heading.append(el("strong", entry.label));
    const counts = el("span", "", "historyMeta");
    const stats = entry.lineStats;
    if (stats?.added || stats?.removed) {
      counts.append(el("span", "+" + stats.added, "historyAdded"),
        el("span", "−" + stats.removed, "historyRemoved"));
    } else counts.textContent = entry.files.length + " 个文件";
    heading.append(counts);
    open.append(heading);
    if (entry.caption) {
      open.title = entry.caption;
      open.append(el("span", entry.caption, "historyPrompt"));
    }
    if (entry.id === change) open.prepend(icon("check", 14));
    row.append(open);
    list.append(row);
  }
  options.replaceChildren(all, list);
}
function recoveryHint(r) {
  if(r.quotaWait)return ""
  if (r.upstreamChanged) return "验收后上游文件有更新，请先复查相关改动。";
  if (r.conflict) return "合并有冲突。生成修复方案后，请重新审阅全部变更。";
  if (r.status === "interrupted")return "";
  if (r.status !== "failed") return r.error;
  const error = r.error || "";
  const reason = /ENOENT|未安装|找不到命令/i.test(error)
    ? "未找到 Agent，请检查安装路径。"
    : /authenticat|unauthorized|401|登录/i.test(error)
      ? "登录已失效，请重新登录 Agent。"
      : /timeout|timed out|ECONN|网络/i.test(error)
        ? "连接中断，请检查网络。"
        : /quota|429|rate limit/i.test(error)
          ? "额度或请求频率受限，请稍后再试。"
          : error.split("\n")[0].slice(0, 140) || "执行失败";
  return (
    reason + (r.canRetry ? " · 重试仅重新执行当前步骤" : " · 可展开日志排查")
  );
}
const recentDetails = new Map();
let prefetchTimer = null;
function prefetchRunDetail(projectDir, runId) {
  if (!projectDir || !runId || !state?.listed || starter) return;
  const key = JSON.stringify([projectDir, runId, null, 24]);
  if (recentDetails.has(key) || detail.pending?.key === key) return;
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    if (recentDetails.has(key) || detail.pending?.key === key) return;
    api("detail", { root: projectDir, id: runId, diff: true, change: null, turnLimit: 24 })
      .then((res) => {
        if (!res) return;
        recentDetails.delete(key);
        recentDetails.set(key, res);
        if (recentDetails.size > 24) recentDetails.delete(recentDetails.keys().next().value);
      })
      .catch(() => {});
  }, 70);
}
function syncMergeSelection() {
  const count = review.getSelectedFiles().length;
  const total = review.getTotals().files;
  for (const button of document.querySelectorAll("#panel [data-merge-base-label], #sideReviewPane [data-merge-base-label]")) {
    const selectable = button.hasAttribute("data-selectable");
    button.disabled = !!$("#panel").flow?.merging || (selectable && !count);
    const prefix = button.dataset.partialPrefix || "合并所选";
    const label = !selectable || count === total ? button.dataset.mergeBaseLabel
      : count ? `${prefix} ${count}/${total} 个文件` : "请先勾选文件";
    button.querySelector(".mergeLabelText").textContent = label;
    button.setAttribute("aria-label", label === button.dataset.mergeBaseLabel ? button.dataset.actionLabel : label);
  }
}
async function detail(initialData, fresh) {
  const seq = ++detailSeq,
    id = selected,
    project = drawerRoot,
    change = selectedChange;
  const turnLimit = $("#panel").flow?.turnLimit || 24
  const key = JSON.stringify([project, id, change, turnLimit])
  if (!fresh && detail.pending?.key !== key) {
    const request = api("detail", {root:project,id,diff:true,change,turnLimit})
    detail.pending = {key,request}
    const clear = () => { if (detail.pending?.request === request) detail.pending = null }
    request.then(clear,clear)
  }
  const last = initialData===true ? recentDetails.get(key) : null
  const cached = last || null
  if (!cached && !fresh) {
    const out = $("#panel .runOutput");
    if (out && !out.childElementCount) {
      const sk = el("div", "", "taskLoadingSkeleton");
      sk.setAttribute("aria-hidden", "true");
      sk.append(el("span", "", "skLine w40"), el("span", "", "skLine w85"), el("span", "", "skLine w65"));
      out.replaceChildren(sk);
    }
  }
  const r = cached || fresh || await detail.pending.request;
  if(cached) detail.pending.request.then(next=>{
    if(seq===detailSeq && selected===id && root===project) detail(false,next).catch(report)
  },report)
  if (!cached && !change && turnLimit===24 && seq===detailSeq) {
    recentDetails.delete(key)
    recentDetails.set(key,r)
    if(recentDetails.size>24)recentDetails.delete(recentDetails.keys().next().value)
  }
  if (
    seq !== detailSeq ||
    id !== selected ||
    project !== root ||
    change !== selectedChange
  )
    return;
  const p = $("#panel"),
    flow = p.flow;
  const { scroller, latest, draft } = flow;
  const execution = p.querySelector(".drawerExecution");
  const consoleView = p.querySelector(".console"),
    active = ["running", "needs_approval"].includes(r.status),
    showTerminal = active && r.interactive;
  p.classList.toggle("activeBatch",active && r.steps>1 && toolbarRun()?.id===r.id)
  const nodes = r.anchors.map(
    (a) => a && state.plan.nodes.find((n) => n.meta.run === a),
  );
  flow.docContext = { node: nodes[r.index], run: r, insert: flow.insert };
  reviewNav(id, nodes[r.index]);
  const failed = r.status === "failed",
    missing = failed && /ENOENT|未找到 .*CLI/.test(r.error);
  const showRecovery = !change && !!r.recovery && !r.conflict && !r.quotaWait && !missing;
  consoleView.hidden = !showTerminal;
  const output = execution.querySelector(".runOutput");
  let earlier = execution.querySelector('.loadPreviousTurns')
  if (r.turnCount > r.turns.length && !showTerminal) {
    if (!earlier) {
      earlier = btn('加载更早的对话', async () => {
        if (flow !== $("#panel").flow) return
        earlier.disabled = true
        const height = scroller.scrollHeight, top = scroller.scrollTop
        flow.turnLimit = (flow.turnLimit || 24) + 24
        try {
          await detail()
          if (flow === $("#panel").flow) scroller.scrollTop = top + scroller.scrollHeight - height
        } finally { earlier.disabled = false }
      },'textButton loadPreviousTurns')
      output.before(earlier)
    }
  } else earlier?.remove()
  output.hidden = showTerminal;
  const paintRunOutput = () => {
    const focused = flow.focusedStep != null && flow.focusedStep < (r.stages?.length || 0) ? flow.focusedStep : null;
    const viewRun = focused != null
      ? { ...r, index: focused, singleStage: true, showAllStages: false }
      : { ...r, showAllStages: r.steps > 1 };
    const viewActive = focused != null ? !!(active && r.stages?.[focused]?.current) : active;
    return flow.paint(
      output,
      viewRun,
      nodes,
      viewActive,
      focused != null ? false : failed,
      focused != null ? "" : (failed && !showRecovery ? recoveryHint(r) : ""),
    );
  };
  const changed = paintRunOutput();
  const historyPane = $("#sideReviewPane .drawerHistory") || p.querySelector(".drawerHistory");
  if (historyPane) {
    showHistory(historyPane, r.history, change);
    historyPane.hidden ||=
      active || (!change && !r.history.some((item) => item.files?.length));
  }

  const noFiles =
    !change &&
    !r.diff &&
    r.files?.length === 0 &&
    ["review_ready", "completed"].includes(r.status);
  const hasReviewDiff = !active && (!!change || !!r.diff || !!(r.files?.length));
  if (hasReviewDiff) {
    review(r.diff, r.files, change, {
      title: readable(r.goalTitle || r.title || ""),
      isGit: !r.folder,
      canCommit: !r.folder && ["merged", "completed"].includes(r.status),
      selectable: !change && !r.direct && !r.folder && !r.readOnlyDirect && r.status === "review_ready" && (r.files?.length || 0) > 0,
    });
  } else {
    review("", [], null, { title: "", isGit: false, canCommit: false, selectable: false });
  }
  const diffCounts = hasReviewDiff ? countDiffLines(r.diff) : { added: 0, removed: 0 };
  activeReviewStats = { enabled: hasReviewDiff, files: r.files?.length || 0, ...diffCounts };
  dock.review(hasReviewDiff,r.files?.length||0)
  if (!hasReviewDiff && activeSideTab === "review") setSideTabVisual("new")
  if(activeSideTab==="terminal")openShell.syncTask()
  renderFollowup(r);
  if (showTerminal) {
    if (!terminal) {
      terminal = new Terminal({
        cols: 100,
        rows: 24,
        fontSize: 11,
        convertEol: true,
        scrollback: 2000,
        theme: { background: "#1e2c25" },
      });
      terminal.open(consoleView);
      terminal.onData((input) => {
        const target = root;
        inputQueue = inputQueue
          .then(() =>
            api("action", { root: target, id, action: "input", input }),
          )
          .catch(report);
      });
    }
    if (!r.terminal.startsWith(terminalText)) {
      terminal.reset();
      terminalText = "";
    }
    terminal.write(r.terminal.slice(terminalText.length));
    terminalText = r.terminal;
  }
  const stageName = (s,i) => (s.review && r.goalTitle ? "复核" :
    displayCaption(s.title,nodes[i]?.meta.caption) || readable(s.title))
  p.querySelector("h2").textContent = r.title.replace(
    /^@[\w-]+(?::\S+)?\s+/,
    "",
  );
  if(r.auto&&r.steps>1){
    const heading=p.querySelector("h2")
    const original = r.goalTitle || "任务执行"
    const goal = state.plan.nodes.find(n=>n.meta.goal && n.title===original)
    const short = displayCaption(original,goal?.meta.caption)
    heading.textContent=heading.classList.contains("fullTitle") ? original :
      short || (original.length>48 ? "执行清单" : original)
    heading.onclick=()=>{
      heading.classList.toggle("fullTitle")
      heading.textContent=heading.classList.contains("fullTitle") ? original : short || (original.length>48 ? "执行清单" : original)
    }
    heading.classList.toggle("longGoal",original.length>48)
  }
  const facts = [
    runLabel(change ? state.runs.find((x) => x.id === id) || r : r),
    agentSummary(r.agent, r.model, r.effort),
    r.direct ? "直写工作区" : "",
    r.pauseAfter ? "本步结束后暂停" : "",
    r.commit?.slice(0, 8),
  ];
  const meta = p.querySelector(".meta");
  const headerMeta = $("#taskHeaderMeta");
  const observedH5 = r.ledgerEntry?.quota?.measured?.["5h"]
    || (r.report?.phaseUsage || r.report?.observedUsage || []).reduce((acc, item) => acc + (Number(item?.windows?.["5h"]?.points) || 0), 0);
  const usageLabelParts = [];
  if (r.usage?.turnsWithMeter) usageLabelParts.push(flow.fmtTokens(r.usage.total) + " tok");
  if (!active && observedH5 > 0) usageLabelParts.push(`5h −${Number(observedH5.toFixed(1))}%`);
  const usagePill = (usageLabelParts.length || r.usage?.planningMissing)
    ? btn(
        usageLabelParts.join(" · ") || "用量",
        () => flow.selectTab(flow.getActiveTab?.() === "metrics" ? "process" : "metrics"),
        "usageMeterPill",
        [
          r.usage?.cacheKnown && r.usage?.cacheHitRate != null ? "缓存命中 " + r.usage.cacheHitRate + "%" : "",
          observedH5 > 0 ? "5h 实测消耗 " + Number(observedH5.toFixed(2)) + "%" : "",
          r.local ? "基于本地快照创建" : "",
          "查看模型用量与额度明细",
        ].filter(Boolean).join(" · "),
      )
    : null;
  usagePill?.setAttribute('aria-pressed',String(flow.getActiveTab?.()==='metrics'))
  const previewChipSlot = el("span", "", "previewChipSlot");
  const verifSum = r.verificationSummary;
  const taskReadOnly = !!r.readOnly && !(r.reviewing && ((r.files?.length || 0) > 0 || !!r.diff));
  const statusPill = (() => {
    const vState = verifSum?.state;
    const cls = "runState " + (r.quotaWait ? "waiting" : r.status);
    let label = "";
    if (r.quotaWait) label = "等待额度";
    else if (r.status === "needs_approval") label = "需审批";
    else if (r.status==="interrupted") return null
    else if (["failed", "blocked"].includes(r.status)) {
      label = r.status === "blocked" && /权限|无法写入/.test(r.error || "") ? "权限受阻" : facts[0];
    } else if (!active && !taskReadOnly && r.status !== "discarded") {
      if (vState === "passed") label = "已验证";
      else if (vState === "failed") label = "检查未通过";
    }
    if (!label) return null;
    const pill = el("span", label, cls);
    if (vState && ["passed", "failed"].includes(vState)) pill.dataset.verif = vState;
    const tip = verifSum?.detail || r.verificationNote || "";
    if (tip) pill.title = tip;
    return pill;
  })();
  const runNativeCheckAction = async (triggerBtn) => {
    if (selected !== id || project !== drawerRoot) return;
    triggerBtn.disabled = true;
    const oldText = triggerBtn.textContent;
    triggerBtn.textContent = "检查中…";
    try {
      const res = await api("run-checks", { root: project, id, checkIds:verifSum?.recheck?.ids });
      const nc = res.nativeChecks;
      const verification=res.verificationSummary
      report(verification?.detail||`原生检查通过 ${nc.passed}/${nc.total} 项`);
      await sync();
      if (selected === id && project === drawerRoot) await detail();
    } catch (err) {
      report(err);
    } finally {
      triggerBtn.disabled = false;
      triggerBtn.textContent = oldText;
    }
  };
  const headerItems = [
    ...(statusPill ? [statusPill] : []),
    ...(r.direct ? [el("span", "直写", "directWarning headerChip")] : []),
    ...(r.fullAccess ? [el("span", "完全访问", "accessBadge full")] : []),
    ...(taskReadOnly ? [el("span", "只读", "accessBadge readonly")] : []),
    previewChipSlot,
    ...(usagePill ? [usagePill] : []),
  ];
  if (headerMeta) {
    headerMeta.replaceChildren(...headerItems);
    headerMeta.hidden = false;
  }
  const metaAlerts = [
    ...(!active && r.followupError ? [el("span", r.followupError, "metaAlertText")] : []),
  ];
  if(!active&&verifSum?.state==='failed'){
    const detail=el('details','','metaAlertText')
    detail.append(el('summary','查看未通过的检查'),el('div',verifSum.detail))
    metaAlerts.push(detail)
  }
  meta.replaceChildren(...metaAlerts);
  meta.hidden = !metaAlerts.length;
  const packageTask=!!(r.delivery||r.building||r.artifacts?.length)
  if(packageTask){
    if(activeSideTab==="preview"){
      sidePreview.reset()
      setSideTabVisual("files")
    }
    if(active){
      const type=r.delivery==='exe'?'EXE':'安装包'
      previewChipSlot.append(btn('正在准备 '+type,flow.openRawLogs,'deliveryKind','查看构建记录'))
    }
  }else if(!change&&!taskReadOnly&&!active&&r.status!=='discarded'){
    const files=r.files||[]
    const outputFile=files.find(f=>/\.(?:png|jpe?g|svg|webp|pdf|md|txt|csv)$/i.test(f))
    const webChanged=files.some(f=>/\.(?:html?|jsx|tsx|vue|svelte|css|scss)$/i.test(f))
    if(outputFile&&!webChanged)
      previewChipSlot.append(btn('查看成果',()=>{switchSideTab('files');return docs.open(outputFile,id,project)},'inlinePreviewChip',outputFile))
  }
  const changedCount = r.files?.length || 0;
  if (flow.getActiveTab?.() === "metrics") flow.renderMetricsPane(r);
  p.querySelector("h2").title = r.goalTitle || p.querySelector("h2").textContent;

  const deliverySlot = p.querySelector(".deliverySlot");
  if (deliverySlot.dataset.request !== (r.approval?.nonce || "")) {
    deliverySlot.dataset.request = r.approval?.nonce || "";
    deliverySlot.replaceChildren();
    if (r.approval) {
      const a = r.approval;
      const decide = async (action) => {
        await api("action", { root: project, id, action, input: a.nonce });
        await sync().catch(() => {});
        if (selected === id && drawerRoot === project) await detail();
      };
      const declineWithNote = async (note) => {
        await api("action", { root: project, id, action: "declineOnce", input: a.nonce });
        if (note) {
          await api("action", { root: project, id, action: "queue", input: note }).catch(async () => {
            await api("action", { root: project, id, action: "followup", revision: r.turnCount, input: note }).catch(() => {});
          });
        }
        await sync().catch(() => {});
        if (selected === id && drawerRoot === project) await detail();
      };
      const card = renderApprovalCard({
        approval: a,
        el,
        icon,
        onDecide: decide,
        onDeclineWithNote: declineWithNote,
      });
      deliverySlot.append(card);
      requestAnimationFrame(() => { if (card.isConnected) card.scrollIntoView({ block: "nearest" }); });
    }
  }
  if(!r.approval) deliverySlot.replaceChildren();
  const relayOffer = !active && !r.approval && ["blocked", "failed", "interrupted"].includes(r.status) ? r.relayOffer : null;
  if (relayOffer?.candidates?.length) {
    const card = el("section", "", "relayDecisionCard");
    card.setAttribute("role", "status");
    const head = el("div", "", "relayCardHead");
    const headTitle = el("strong", r.quotaWait ? "等待额度恢复 · 可立即接力" : "额度受限 · 可一键接力继续");
    const fromTag = el("span", accountLabel(relayOffer.fromAgent||r.agent), "relayFromTag");
    head.append(headTitle, fromTag);
    const note = el(
      "p",
      relayOffer.worktreePreserved
        ? "隔离工作区改动、已完成进度与关键决策将自动传递，无需重做已完成部分。"
        : "已保留当前进度摘要，选择可用账号即可继续当前任务。",
      "relayCardNote",
    );
    const list = el("div", "", "relayCandList");
    const fmtReset = (ts) => {
      if (!Number.isFinite(ts) || ts <= Date.now()) return "";
      const mins = Math.max(1, Math.round((ts - Date.now()) / 60000));
      return mins >= 60 ? `${Math.floor(mins / 60)}h${mins % 60 ? (mins % 60) + "m" : ""} 后重置` : `${mins}m 后重置`;
    };
    for (const cand of relayOffer.candidates) {
      const candidateName=accountLabel(cand.agent)||cand.label
      const b = btn("", async () => {
        b.disabled = true;
        try {
          await api("action", { root: project, id, action: "relay", assignment: cand.token });
          report((cand.crossVendor ? "已授权跨平台接力至 " : "已切换至 ") + candidateName);
          await sync();
          if (selected === id && project === drawerRoot) await detail();
        } catch (err) {
          b.disabled = false;
          report(err);
        }
      }, "relayCandBtn" + (cand.crossVendor ? " cross" : " same"));
      const tagText = cand.expiringSoon
        ? (cand.crossVendor ? "临期 · 跨平台" : "临期 · 同模型")
        : (cand.crossVendor ? "授权跨平台" : "同模型续跑");
      const modelText = cand.model ? formatModelName(cand.model) : "";
      const metaParts = [
        cand.remaining != null ? `剩 ${cand.remaining}%` : "",
        fmtReset(cand.windowResetAt),
      ].filter(Boolean);
      b.append(
        el("span", tagText, "relayCandTag" + (cand.crossVendor ? " cross" : "")),
        el("span", [candidateName, modelText].filter(Boolean).join(" · "), "relayCandName"),
        ...(metaParts.length ? [el("small", metaParts.join(" · "), "relayCandMeta")] : []),
      );
      b.title = [candidateName,cand.reason].filter(Boolean).join(' · ');
      list.append(b);
    }
    if (r.quotaWait) {
      const cancelWait = btn("取消自动继续", async () => {
        cancelWait.disabled = true;
        try {
          await api("action", { root: project, id, action: "cancelQuota", revision: r.reviewTree });
          await sync();
          if (selected === id && project === drawerRoot) await detail();
        } finally { cancelWait.disabled = false; }
      }, "relayCancelWait", "取消自动继续，保留任务进度");
      head.append(cancelWait);
    }
    card.append(head, note, list);
    deliverySlot.append(card);
  }
  if(showRecovery){
    const card=el('section','','recoveryCard')
    card.setAttribute('role','status')
    const pending=r.recovery.remaining||[]
    const oldMessage=/缺少可自动处理|仍有必要工作未完成|任务尚未完成/.test(r.error||'')
    const lastVerdict=r.turns?.findLast?.(t=>t.index===r.index&&t.verdict)?.verdict
    const verdictDetail=lastVerdict?.unverified?.[0]||lastVerdict?.defects?.[0]
    const outlineSyncPolluted=r.error==='有执行中的任务已移除。'
    const fallbackReason=typeof verdictDetail==='string'?verdictDetail:verdictDetail?.message||r.verificationNote||r.verification?.review||''
    const reason=outlineSyncPolluted&&fallbackReason?fallbackReason:oldMessage&&pending.length?'待完成 · '+pending.join('、'):recoveryHint(r)
    const title=r.delivery==='exe'&&!r.artifacts?.length?'尚未生成 EXE':
      r.reviewing?'验收需要确认':r.status==='failed'?'本次执行中断':'任务尚未完成'
    card.append(el('strong',title),el('p',reason||r.recovery.step))
    if(!oldMessage&&pending.length&& !reason?.includes(pending[0]))
      card.append(el('small','待完成 · '+pending.join('、')))
    if(r.recovery.diagnostics.length){
      const details=el('details','','recoveryDiagnostics')
      details.append(el('summary','查看失败命令'))
      for(const d of r.recovery.diagnostics)details.append(el('pre',[d.command,d.message].filter(Boolean).join('\n')))
      card.append(details)
    }
    const buttons=el('div','','recoveryButtons')
    const runRecoveryAction=async(trigger,actionKey)=>{
      if(!trigger.isConnected||selected!==id||project!==root)return
      trigger.disabled=true
      try{
        await api('action',{root:project,id,action:actionKey,revision:r.reviewTree,change})
        flow.draft.follow=true
        await sync()
        if(selected===id&&drawerRoot===project)await detail()
      }finally{trigger.disabled=false}
    }
    if(r.canFollowUp&&!r.reviewing&&!r.interactive){
      const recover=btn('继续解决',async()=>{
        if(!recover.isConnected||selected!==id||project!==root)return
        recover.disabled=true
        try{
          await api('action',{root:project,id,action:'recover',updated:r.updated,assignment:flow.draft.assignment})
          delete flow.draft.assignment
          flow.draft.follow=true
          await sync()
        }finally{recover.disabled=false}
      },'primary','沿用目标和当前改动，重新核实阻塞原因并验证')
      buttons.append(recover,btn('切换模型',()=>flow.model.click(),'textButton'))
    }else if(r.reviewing&&r.status==='blocked'){
      const resumeReview=btn('继续复核',()=>runRecoveryAction(resumeReview,'resume'),'primary','重新执行当前复核步骤')
      buttons.append(resumeReview)
    }else if(r.canRetry&&(!r.canFollowUp||r.interactive)){
      const retryBtn=btn('重试',()=>runRecoveryAction(retryBtn,'retry'),'primary')
      buttons.append(retryBtn)
    }else if(!r.canFollowUp&&r.status!=='interrupted'&&!r.conflict&&r.status!=='review_ready'){
      const resumeBtn=btn('继续执行',()=>runRecoveryAction(resumeBtn,'resume'),'primary')
      buttons.append(resumeBtn)
    }
    if(r.canCancelReview&&!remoteMode){
      const cancelReview=btn('取消本次复核',()=>runRecoveryAction(cancelReview,'cancelReview'),'textButton','保留复核记录，返回变更审阅')
      buttons.append(cancelReview)
    }
    buttons.append(btn('执行记录',flow.openRawLogs,'textButton'))
    card.append(buttons)
    deliverySlot.append(card)
  }
  if(!active&&!change&&!r.buildBlocked&&["review_ready","completed","merged"].includes(r.status)) for(const file of r.artifacts||[]){
    const row=el("div","","artifactRow");
    let name=file.outputName||file.name;
    const saved=file.state==="saved",conflict=file.state==="conflict"
    const label=saved?(remoteMode?"查看保存路径":"打开所在位置"):conflict?"保留两个版本":"导出到 out"
    async function reveal(){
      if(!saved){
        const result=await api("save-artifact",{root:project,id,sha:file.sha,alternate:conflict})
        name=result.name
        if(selected===id&&drawerRoot===project)await detail()
      }
      if(window.fugueDesktop?.revealOutput)await window.fugueDesktop.revealOutput(project,name)
      else report("已保存到 out/"+name)
    }
    const size=file.size<1048576?Math.ceil(file.size/1024)+" KB":(file.size/1048576).toFixed(1)+" MB"
    const caption=name+' · '+size
    const matches=[...output.querySelectorAll('.fileLink[data-target]')].filter(a=>{
      try{
        const target=decodeURIComponent(a.dataset.target)
        if(/^https?:/i.test(target))return false
        const filename=target.split(/[\\/]/).pop()
        return filename===file.name||filename===name
      }catch{return false}
    })
    function menu(e){
      e.preventDefault()
      const box=el('div','','artifactMenu')
      box.popover='auto'
      const add=(text,fn,cls)=>box.append(btn(text,()=>{box.hidePopover();return fn()},cls))
      add(remoteMode?'查看保存路径':'打开所在位置',reveal)
      if(/\.exe$/i.test(name)&&window.fugueDesktop?.runOutput)
        add('运行程序',()=>window.fugueDesktop.runOutput(project,name,file.sha),'launchArtifact')
      if(window.fugueDesktop?.copyOutput)add('另存为…',()=>window.fugueDesktop.copyOutput(project,name,file.sha))
      add('复制文件路径',()=>navigator.clipboard.writeText([project,'out',name].join(project.includes('\\')?'\\':'/')))
      box.ontoggle=()=>{if(!box.matches(':popover-open'))box.remove()}
      document.body.append(box)
      box.showPopover()
      box.style.left=Math.max(4,Math.min(e.clientX,innerWidth-box.offsetWidth-6))+'px'
      box.style.top=Math.max(4,Math.min(e.clientY,innerHeight-box.offsetHeight-6))+'px'
      box.firstElementChild.focus()
    }
    if(!matches.length){
      const link=btn('',reveal,'artifactName')
      link.append(icon('document',16),el('span',name))
      matches.push(link)
      row.append(link)
      deliverySlot.append(row)
    }
    for(const a of matches){
      a.onclick=()=>reveal().catch(report)
      a.title=label+' · '+caption
      a.oncontextmenu=saved?menu:null
      if(!saved)a.setAttribute('aria-label',a.title)
    }
    if(!saved){
      row.append(btn(label,reveal,'artifactSave'))
      deliverySlot.append(row)
    }
  }
  if (r.pr?.number) {
    const pr = r.pr;
    const banner = el("div", "", "prBannerBar");
    const bInfo = el("div", "", "prBannerInfo");
    bInfo.append(
      icon("pullRequest", 15),
      el("strong", `PR #${pr.number}`),
      el("code", `${pr.headRefName || r.branch} → ${pr.baseRefName || "main"}`),
    );
    if (pr.isCrossRepository) bInfo.append(el("span", "Fork", "fgMetaChip warn"));
    if (pr.pushedSha) {
      const stateCls = ["ready", "merged", "failing"].includes(pr.remoteState) ? " " + pr.remoteState : "";
      bInfo.append(
        el("span", pr.remoteSummary || `已推回 ${pr.pushedSha.slice(0, 7)}`, "prRemotePill" + stateCls),
      );
    } else if (pr.exportedBranch) {
      bInfo.append(el("span", `已导出分支 ${pr.exportedBranch}`, "prRemotePill ready"));
    }
    const bActs = el("div", "", "prBannerActions");
    if (pr.pushedSha && !["merged", "closed"].includes(pr.remoteState)) {
      const checkBtn = btn("刷新状态", async () => {
        checkBtn.disabled = true;
        try {
          await api("pr-refresh-state", { root: project, id });
          await sync();
          if (selected === id && drawerRoot === project) await detail();
        } finally {
          checkBtn.disabled = false;
        }
      }, "changeReviewBtn", "向 GitHub 查询该 PR 的最新 CI、Review 与合并状态");
      checkBtn.prepend(icon("refresh", 13));
      bActs.append(checkBtn);
    }
    if (pr.url) {
      const ext = btn("在 GitHub 查看", () => {
        if (window.fugueDesktop?.openLink) window.fugueDesktop.openLink(pr.url).catch(report);
        else window.open(pr.url, "_blank", "noopener,noreferrer");
      }, "changeReviewBtn");
      ext.prepend(icon("external", 13));
      bActs.append(ext);
    }
    banner.append(bInfo, bActs);
    deliverySlot.append(banner);
  }
  const redo = !active && !change && !!r.redoRevision && ["merged", "review_ready"].includes(r.status);
  const canMerge = !redo && !change && r.status === "review_ready" && r.reviewTree && !noFiles;
  function mergeButton(inChat) {
    const isPr = !!r.pr?.number;
    const isForkPr = isPr && !!r.pr.isCrossRepository;
    const label = isPr
      ? isForkPr
        ? `导出 PR #${r.pr.number} 为本地分支`
        : `提交并推回 PR #${r.pr.number}`
      : r.folder ? "应用并完成" : r.direct ? "提交并完成" : "合并到 " + r.branch + " 并完成";
    const selectable = !r.folder && !r.direct && !r.readOnlyDirect;
    const button = btn("", async () => {
      if (flow.merging || selected !== id || drawerRoot !== project || !button.isConnected) return;
      const files = selectable ? review.getSelectedFiles() : undefined;
      if (files && !files.length) return;
      flow.merging = true;
      syncMergeSelection();
      try {
        if (isPr) {
          const partialNote = files && files.length < r.files.length
            ? `（仅包含已勾选的 ${files.length}/${r.files.length} 个文件，未选改动存为本地补丁，组合后的版本未经验证）`
            : "";
          const defaultMsg = `PR #${r.pr.number}: ${String(r.pr.title || r.title || "更新").replace(/\s+/g, " ").slice(0, 120)}`;
          const confirmed = await confirmPrPush(r.pr, defaultMsg, partialNote);
          if (!confirmed) return;
          if (selected !== id || drawerRoot !== project || flow !== $("#panel").flow ||
              selectedChange !== change || (files && JSON.stringify(files) !== JSON.stringify(review.getSelectedFiles())))
            return report("审阅内容已变化，请重新确认。");
          const outcome = await api("pr-push", {
            root: project,
            id,
            revision: r.reviewTree,
            change,
            files,
            message: confirmed.message,
            exportOnly: isForkPr,
          });
          if (outcome.pushResult?.exported) {
            report(`已导出本地分支 ${outcome.pushResult.branch} · ${outcome.commit.slice(0, 8)}`);
          } else if (outcome.status === "merged") {
            report(outcome.error || `已推回 PR #${r.pr.number} · 提交 ${outcome.commit.slice(0, 8)}`);
          }
          await sync();
          if (selected === id && drawerRoot === project) await detail();
          return;
        }
        if (files && files.length < r.files.length) {
          const message = `仅合并勾选的 ${files.length}/${r.files.length} 个文件到 ${r.branch}，未选改动将保存为本地补丁。`;
          if (!await confirmArchive(message, "仅合并所选文件？", "合并所选并完成")) return;
          if (selected !== id || drawerRoot !== project || flow !== $("#panel").flow ||
              selectedChange !== change || JSON.stringify(files) !== JSON.stringify(review.getSelectedFiles()))
            return report("审阅内容已变化，请重新确认。");
        }
        const acknowledgeFailure=!remoteMode&&verifSum?.state==='failed'
        if(acknowledgeFailure&&!await confirmArchive((verifSum.detail||"检查尚未通过")+"\n仍要继续合并当前版本吗？","检查未通过","继续合并"))return
        const outcome = await api("action", {root:project, id, action:"merge", revision:r.reviewTree, change, files,acknowledgeFailure});
        if (outcome.status === "merged")
          report(outcome.error || ("任务已完成" + (outcome.commit ? " · 提交 " + outcome.commit.slice(0,8) : " · 已应用改动")));
        await sync();
        if (selected === id && drawerRoot === project) await detail();
      } catch (error) {
        await sync();
        throw error;
      } finally {
        flow.merging = false;
        if (flow === $("#panel").flow) syncMergeSelection();
      }
    }, inChat ? "changeMergeBtn" : "primary");
    button.dataset.mergeBaseLabel = label;
    button.dataset.partialPrefix = isPr ? (isForkPr ? "导出所选" : "推回所选") : "合并所选";
    button.dataset.actionLabel = isPr ? label : r.folder ? "应用到本地文件夹" : r.direct ? "提交改动" : "确认合并";
    button.toggleAttribute("data-selectable", selectable);
    button.append(icon(isPr ? "pullRequest" : "merge", inChat ? 13 : 15), el("span", label, "mergeLabelText"));
    return button;
  }
  const completeActionBtn = () => {
    const b = btn("完成任务", async () => {
      if (selected !== id || project !== drawerRoot) return;
      b.disabled = true;
      try {
        const outcome = await api("action", { root: project, id, action: "complete", revision: r.reviewTree });
        if (["merged", "completed"].includes(outcome.status))
          report(outcome.error || "任务已完成");
        await sync();
        if (selected === id && project === drawerRoot) await detail();
      } finally { b.disabled = false; }
    }, "changeReviewBtn", "结束此任务（不创建提交）");
    b.prepend(icon("check", 13));
    return b;
  };
  if (redo || (hasReviewDiff && changedCount > 0 && (!r.restored || change)) || (noFiles && r.status === "review_ready" && r.reviewTree)) {
    const totals = review.getTotals?.() || { files: changedCount, adds: 0, removes: 0 };
    const parsedFiles = review.getFiles?.() || [];
    const fileEntries = parsedFiles.length
      ? parsedFiles
      : (r.files || []).map((p) => ({ path: p, adds: 0, removes: 0 }));
    const canExpand = !redo && !noFiles && fileEntries.length > 0;
    const expandStore = (window.__fugueExpandedChangeCards ??= new Set());
    const cardKey = `${project}:${id}:${change || "all"}`;
    const bar = el("div", "", "changeSummaryBar changeSummaryCard");
    const head = el("div", "", "changeSummaryHead");
    const doneLabel = r.pr?.pushedSha
      ? `已推回 PR #${r.pr.number} · ${totals.files || changedCount} 个文件`
      : r.pr?.exportedBranch
        ? `已导出 ${r.pr.exportedBranch} · ${totals.files || changedCount} 个文件`
        : `已完成 · ${totals.files || changedCount} 个文件`;
    const titleText = redo
      ? `已撤销 ${r.redoCount} 个文件的改动`
      : noFiles
        ? "无文件改动"
        : !change && r.status === "merged"
          ? doneLabel
          : `已更改 ${totals.files || changedCount} 个文件`;

    let listEl = null;
    const toggle = el(canExpand ? "button" : "div", "", "changeSummaryInfo" + (canExpand ? " changeSummaryToggle" : ""));
    if (canExpand) {
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", String(expandStore.has(cardKey)));
    }
    toggle.append(el("strong", titleText));
    if (!redo && !noFiles && totals.adds) toggle.append(el("span", "+" + totals.adds, "reviewAdded"));
    if (!redo && !noFiles && totals.removes) toggle.append(el("span", "−" + totals.removes, "reviewRemoved"));
    if (canExpand) {
      const chev = icon("down", 13);
      chev.classList.add("changeSummaryChev");
      toggle.append(chev);
    }
    if (canMerge && r.overlap?.length) {
      const ov = el("span", `重叠 ${r.overlap.length}`, "changeOverlapPill");
      ov.title = "其他活跃任务也在修改：" + r.overlap.join(", ");
      toggle.append(ov);
    }

    const btns = el("div", "", "changeSummaryActions");
    if (redo || (!noFiles && !change && !r.restored && (r.status === "review_ready" || (r.status === "merged" && !r.pr && (r.commit || r.restorable))))) {
      const undo = btn(redo ? "恢复" : "", async () => {
        if (selected !== id || project !== drawerRoot) return;
        undo.disabled = true;
        try {
          await api("action", {root: project, id, action: redo ? "redoChanges" : "undoChanges", revision: redo ? r.redoRevision : r.reviewTree || r.undoRevision});
          await sync();
          if (selected === id && project === drawerRoot) await detail();
          report(redo ? "已恢复本任务的全部更改" : "已撤销本任务的全部更改");
        } finally { undo.disabled = false; }
      }, redo ? "changeUndoBtn" : "changeIconBtn", redo ? "重新应用刚才撤销的更改" : "撤销本任务所有更改");
      undo.setAttribute("aria-label", redo ? "恢复改动" : "撤销全部改动");
      undo.prepend(icon(redo ? "redoAll" : "undoAll", 14));
      btns.append(undo);
    }
    if (!noFiles && (!redo || hasReviewDiff)) {
      const openSideReview = btn(
        "审查",
        () => {
          switchSideTab("review");
        },
        "changeReviewBtn",
        "在右侧分屏逐文件审阅代码差异",
      );
      openSideReview.prepend(icon("eye", 13));
      btns.append(openSideReview);
    }
    if (!redo && !noFiles && !change && !taskReadOnly && verifSum?.canRunChecks && ["review_ready", "blocked", "failed"].includes(r.status)) {
      const checkBtn = btn(
        r.nativeChecks?.ok && verifSum.state === "passed" ? "复查" : "检查",
        () => runNativeCheckAction(checkBtn),
        "changeRunChecksBtn",
        "在隔离工作区直接运行项目已批准的本机检查命令（零模型 Token）",
      );
      checkBtn.prepend(icon("check", 13));
      btns.append(checkBtn);
    }
    if ((redo || noFiles) && r.status === "review_ready" && r.reviewTree) btns.append(completeActionBtn());
    if (canMerge) btns.append(mergeButton(true));

    head.append(toggle, btns);
    bar.append(head);

    if (canExpand) {
      listEl = el("div", "", "changeFileList");
      listEl.hidden = !expandStore.has(cardKey);
      for (const f of fileEntries) {
        const slash = f.path.lastIndexOf("/");
        const base = slash >= 0 ? f.path.slice(slash + 1) : f.path;
        const dir = slash >= 0 ? f.path.slice(0, slash) : "";
        const rowBtn = btn("", () => {
          review.selectFile?.(f.path);
          switchSideTab("review");
        }, "changeFileRow", f.path);
        const ico = fileIcon(f.path);
        const nameSpan = el("span", base, "changeFileName");
        const dirSpan = dir ? el("span", dir, "changeFileDir") : null;
        const counts = el("span", "", "changeFileCounts");
        if (f.adds) counts.append(el("span", "+" + f.adds, "reviewAdded"));
        if (f.removes) counts.append(el("span", "−" + f.removes, "reviewRemoved"));
        rowBtn.append(ico, nameSpan, ...(dirSpan ? [dirSpan] : []), counts);
        listEl.append(rowBtn);
      }
      toggle.onclick = () => {
        const nextOpen = listEl.hidden;
        listEl.hidden = !nextOpen;
        toggle.setAttribute("aria-expanded", String(nextOpen));
        if (nextOpen) expandStore.add(cardKey);
        else expandStore.delete(cardKey);
      };
      bar.append(listEl);
    }
    deliverySlot.append(bar);
  }

  const warnings = p.querySelector(".flowWarnings");
  warnings.replaceChildren();
  for (const [i, n] of nodes.entries())
    if (n && state.reviews?.[r.anchors[i]])
      warnings.append(
        btn("上游已更新 · " + readable(n.title) + " 可能需要复核", () =>
          workTools(n, "review"),
        ),
      );
  if (flow.initial) {
    flow.initial = false;
    scroller.scrollTop = draft.top;
  } else if (changed) {
    if (draft.follow && active) scroller.scrollTop = scroller.scrollHeight;
    else if (
      scroller.scrollHeight >
      scroller.clientHeight + scroller.scrollTop + 40
    )
      latest.hidden = false;
  }
  const issue = p.querySelector(".drawerFeedback > .error");
  issue.title = r.quotaWait ? waitLabel(r) : r.error || "";
  issue.textContent = (r.status!=="interrupted" && !failed && !showRecovery && !r.quotaWait && r.status !== "review_ready")
    ? (recoveryHint(r) || "")
    : "";
  const stages = p.querySelector(".stages");
  const progress = stageProgress(r);
  const stageKey = JSON.stringify([r.stages, r.index, r.status, progress?.state, progress?.label, r.verification?.review, r.turnCount, flow.focusedStep]);
  if (stages.renderKey !== stageKey || flow.anchor != null) {
    const target = flow.anchor == null ? -1 : r.anchors.indexOf(flow.anchor);
    flow.anchor = null;
    stages.mode = progress?.state;
    stages.renderKey = stageKey;
    stages.replaceChildren();
    if (target >= 0) flow.focusedStep = target;
    if (progress) {
      const { index, total, label, current, done, state: mode } = progress;
      const strip = el("div", "", "stageStrip");
      strip.dataset.state = mode;
      strip.classList.toggle("isFiltered", flow.focusedStep != null);

      const rail = el("div", "", "stepRail");
      rail.setAttribute("role", "tablist");
      rail.setAttribute("aria-label", "编排步骤视图");
      const previewCard = el("div", "", "stageDotCard");
      previewCard.hidden = true;
      const previewTitle = el("div", "", "stageDotCardTitle");
      const previewMeta = el("div", "", "stageDotCardMeta");
      const previewPos = el("span", "", "stageDotCardPos");
      const previewRight = el("span", "", "stageDotCardRight");
      previewMeta.append(previewPos, previewRight);
      previewCard.append(previewTitle, previewMeta);
      let hideCardTimer = null;
      const showCard = (anchorEl, titleText, posText, rightText) => {
        clearTimeout(hideCardTimer);
        previewTitle.textContent = titleText;
        previewPos.textContent = posText;
        previewRight.textContent = rightText;
        previewRight.title = rightText;
        previewCard.hidden = false;
        const railRect = strip.getBoundingClientRect();
        const dotRect = anchorEl.getBoundingClientRect();
        const margin=previewCard.offsetHeight/2+8
        const midY=Math.max(margin,Math.min(innerHeight-margin,dotRect.top+dotRect.height/2))-railRect.top
        previewCard.style.setProperty("--dot-y", `${Math.round(midY)}px`);
      };
      const scheduleHideCard = () => {
        clearTimeout(hideCardTimer);
        hideCardTimer = setTimeout(() => { previewCard.hidden = true; }, 80);
      };

      const applyStepFocus = (idx) => {
        flow.focusedStep = idx;
        strip.classList.toggle("isFiltered", idx != null);
        for (const b of rail.querySelectorAll(".stepPill")) {
          const v = Number(b.dataset.step);
          b.setAttribute("aria-selected", String(v === idx));
        }
        paintRunOutput();
      };
      for (const [i, s] of r.stages.entries()) {
        const stMeta = progress.meta[i];
        const pill = btn("", () => applyStepFocus(flow.focusedStep === i ? null : i), "stepPill");
        pill.dataset.step = String(i);
        pill.setAttribute("role", "tab");
        pill.setAttribute("aria-selected", String(flow.focusedStep === i));
        const nameText = stageName(s, i);
        const rightMeta = [stMeta.label, stMeta.sub || shortContextModel(s.agent, s.model)].filter(Boolean).join(" · ");
        pill.setAttribute("aria-label", [`${i + 1}/${total}`, nameText, agentSummary(s.agent, s.model, s.effort), stMeta.label, stMeta.sub].filter(Boolean).join(" · "));
        const dot = el("i", "", "workTabDot");
        dot.dataset.state = r.quotaWait && i === r.index
          ? "waiting"
          : { ok: "done", live: "running", warn: "warn", err: "warn" }[stMeta.tone]
            || (s.state === "finished" || mode === "finished" ? "done" : "pending");
        dot.setAttribute("aria-hidden", "true");
        pill.append(dot, el("span", nameText, "stepPillText"));
        pill.onmouseenter = pill.onfocus = () => {
          const suffix = flow.focusedStep === i ? " · 再点返回全部" : "";
          showCard(pill, nameText, `${i + 1}/${total}`, rightMeta + suffix);
        };
        pill.onmouseleave = pill.onblur = scheduleHideCard;
        rail.append(pill);
      }
      rail.onwheel = event => {
        if (Math.abs(event.deltaX) >= Math.abs(event.deltaY) || event.ctrlKey) return;
        const left = rail.scrollLeft;
        rail.scrollLeft += event.deltaY;
        if (left !== rail.scrollLeft) event.preventDefault();
      };
      rail.onkeydown = event => {
        const tabs = [...rail.children], idx = tabs.indexOf(event.target);
        if (event.key === "Escape" && flow.focusedStep != null) {
          event.preventDefault();
          applyStepFocus(null);
          return;
        }
        const nextIdx = { ArrowUp: idx - 1, ArrowDown: idx + 1, ArrowLeft: idx - 1, ArrowRight: idx + 1, Home: 0, End: tabs.length - 1 }[event.key];
        if (nextIdx == null) return;
        event.preventDefault();
        const tab = tabs[(nextIdx + tabs.length) % tabs.length];
        tab.focus();
        applyStepFocus(Number(tab.dataset.step));
      };
      strip.append(rail, previewCard);
      stages.append(strip);
      if (target >= 0) applyStepFocus(target);
    }
  }
  const controls = p.querySelector(".controls");
  const next = ["merged", "completed"].includes(r.status)
    ? nextReview(id)
    : null;
  const signature = [
    change,
    r.reviewTree,
    noFiles,
    redo,
    r.status,
    r.interactive,
    r.conflict,
    r.steps,
    r.direct,
    r.canFollowUp,
    r.memories?.length,
    JSON.stringify(r.habitSuggestions || []),
    r.canRerun,
    r.canRetry,
    JSON.stringify(r.quotaWait),
    JSON.stringify(r.relayOffer || null),
    next?.id,
    nextReview(id)?.id,
    r.pauseAfter,
    r.index,
    r.parallel,
  ].join("|");
  if (controls.dataset.signature === signature) {
    if (canMerge) syncMergeSelection();
    return;
  }
  controls.dataset.signature = signature;
  const mergeSlot = $("#sideReviewPane .mergeSlot") || p.querySelector(".mergeSlot");
  mergeSlot?.replaceChildren();
  controls.replaceChildren();
  controls.classList.toggle("quotaWaiting", !!r.quotaWait && !relayOffer?.candidates?.length);
  $(".taskStageActions .reviewMoreActions")?.remove();
  const taskActions = document.createDocumentFragment();
  function action(label, key, confirmText) {
    const taskIcon = {discard: "archiveRun", pauseAfter: "pauseRun"}[key];
    const target = taskIcon ? taskActions : controls;
    const control = btn(
      label,
      async () => {

        if (confirmText && !(await confirmArchive(confirmText))) return;
        if (selected !== id || drawerRoot !== project || !control.isConnected)
          return;
        control.disabled = true;
        try {
          const outcome = await api("action", {
            root: project,
            id,
            action: key,
            revision: r.reviewTree,
            change,
          });
          if(key==="restoreFolder")report("已恢复修改前的文件");
          if (["merged", "completed"].includes(outcome.status))
            report(
              outcome.error ||
                (outcome.commit
                  ? "已提交 " + outcome.commit.slice(0, 8)
                  : "已完成，摘要已保存"),
            );
          await sync();
          if (
            ["merged", "completed"].includes(outcome.status) &&
            selected === id &&
            drawerRoot === project &&
            !outcome.error
          ) {
            await detail();
          }
        } catch (error) {
          if (key === "complete") await sync();
          throw error;
        } finally {
          control.disabled = false;
        }
      },
      [
        "complete",
        "retry",
        "resume",
        "resolve",
        "input",
      ].includes(key)
        ? "primary"
        : key === "discard"
          ? "dangerText"
          : "",
    );
    if (taskIcon) decorate(control, taskIcon, label);
    if (key === "pauseAfter") control.setAttribute("aria-pressed",String(!!r.pauseAfter));
    if (key === "complete") control.setAttribute("aria-label", "确认完成");
    target.append(control);
  }
  if (active) {
    // Keep the running task header clean (archive/stop controls live in the sidebar task context menu).
  } else if (!["merged", "completed", "discarded"].includes(r.status)) {
    if (r.conflict) action(r.upstreamChanged?"复查上游变更":"生成冲突修复方案", "resolve");
    if (r.status === "review_ready") {
      if (change) {
        mergeSlot.append(
          btn(
            "查看全部变更",
            async () => {
              selectedChange = null;

              historyPane.open = false;
              await detail();
            },
            "primary",
          ),
        );
      } else if (r.reviewTree) {
        if (canMerge) {
          mergeSlot.append(mergeButton(false));
          syncMergeSelection();
        }
      }
    }
    if(r.quotaWait && !relayOffer?.candidates?.length){
      const badge=el('span','','waitClock')
      badge.append(icon('clock',17))
      const copy=el('div','','waitCopy')
      copy.setAttribute('role','status')
      const w=r.quotaWait
      const retry=new Date(w.next)
      const date=retry.toDateString()===new Date().toDateString()?'':(retry.getMonth()+1)+'/'+retry.getDate()+' '
      const time=retry.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
      const reason=w.reason&&w.reason!=='等待额度恢复'?' · '+w.reason:''
      copy.append(el('strong','额度恢复后自动继续'),el('small',accountLabel(r.agent)+' · '+date+time+' 重新检测'+reason))
      controls.append(badge,copy)
      const prioBtn = btn(w.priority ? '已优先' : '优先恢复', async () => {
        prioBtn.disabled = true;
        try {
          await api('quota-wait', { root: project, id, op: 'priority' });
          await sync();
          if (selected === id && project === drawerRoot) await detail();
        } catch (err) {
          report(err);
        } finally {
          prioBtn.disabled = false;
        }
      }, w.priority ? 'primary' : '');
      controls.append(prioBtn);
      action('取消','cancelQuota')
      controls.lastElementChild.setAttribute('aria-label','取消自动继续')
      controls.lastElementChild.title='取消自动继续，保留任务进度'
    }else if (missing)
      controls.append(
        btn(
          "检测 Agent",
          () => agentHealth(r.agent, () => retryRun(id)),
          "primary",
        ),
      );
    else if (r.status!=="interrupted" && !showRecovery && r.canRetry&&(!r.canFollowUp||r.reviewing||r.interactive)) action("重试", "retry");
    else if (
      !showRecovery &&
      r.status!=="interrupted" && (!r.canFollowUp || r.reviewing&&r.status==="blocked") &&
      !r.conflict &&
      r.status !== "review_ready" &&
      r.status !== "failed"
    )
      action("继续执行", "resume");
  }
  p.removeAttribute("aria-busy")
  $(".taskStageActions")?.replaceChildren();
}
function warmAgents(){
  if(remoteMode!=='readonly'&&state?.root&&!document.hidden)api('usage-warm',{root}).catch(()=>{})
}
document.addEventListener('visibilitychange',warmAgents)
window.addEventListener('focus',warmAgents)
setInterval(warmAgents,90000)
if (window.fugueDesktop?.onNotifySound) {
  window.fugueDesktop.onNotifySound(() => playCompletionChime());
}
if (window.fugueDesktop?.onFocusRun) {
  window.fugueDesktop.onFocusRun(async ({ root: targetRoot, runId }) => {
    try {
      preferences(false);
      if (targetRoot && targetRoot !== root) await switchTo(targetRoot);
      if (runId) await openRun(runId);
    } catch {}
  });
}
let polling = false,
  again = false;
let catalogVersion=0
let stream,lastPing=0,redirecting=false
function expired(){
  if(redirecting)return
  redirecting=true
  stream?.close()
  location.replace('/login'+(selected?'#run='+encodeURIComponent(selected):location.hash))
}
function connectEvents(){
  if(redirecting)return
  stream?.close()
  lastPing=Date.now()
  const source=stream=new EventSource("/events")
  source.addEventListener('heartbeat',()=>{lastPing=Date.now()})
  source.onmessage=()=>sync().catch(report)
  source.onerror=async()=>{
    $("#online").hidden=false
    $("#online").textContent="重新连接中"
    if(remoteMode)try{
      const response=await fetch('/auth/session',{cache:'no-store'})
      if(response.status===401&&source===stream)expired()
    }catch{}
  }
  let opened=false
  source.onopen=()=>{
    lastPing=Date.now()
    $("#online").hidden=true
    $("#online").textContent=remoteMode?'远程连接':'本地连接'
    if(opened)sync().catch(report)
    opened=true
  }
  bindEvents(source)
}
function resumeEvents(){
  if(!redirecting&&!document.hidden&&(stream?.readyState!==EventSource.OPEN||Date.now()-lastPing>45000)){
    connectEvents()
    sync().catch(report)
  }
}
function bindEvents(stream){
  stream.addEventListener("quota",()=>{
    quotaRing?.refreshCache()
    usage.refreshReadings()
  })

  stream.addEventListener('models',async event=>{
    const version=++catalogVersion, project=root
    if(!project||!state)return
    try{
      const options=await api('model-catalog',{root:project})
      if(project!==root||version!==catalogVersion)return
      const changed=Object.keys(options).filter(id=>JSON.stringify(state.modelOptions[id])!==JSON.stringify(options[id]))
      state.modelOptions=options
      settings.refreshModels()
      updateSend()
      for(const id of new Set([...changed,JSON.parse(event.data)])){
        attachMentions.updateModels(id,options[id]?.models||[])
        for(const popup of document.querySelectorAll(':popover-open'))await popup.updateModels?.(id)
      }
    }catch(e){if(project===root)report(e)}
  });
  stream.addEventListener("plan-status", (e) => {
    try {
      const { root: projectRoot, text } = JSON.parse(e.data);
      const job=planningJobs.get(projectRoot)
      if(job&&text){job.phase=text;job.statusText.textContent=text}
      planGoal.status?.(projectRoot, text);
    } catch {}
  });
  stream.addEventListener("notify", (e) => {
    if (window.fugueDesktop) return;
    try {
      const data = JSON.parse(e.data);
      if (data.mode === "off") return;
      if (data.mode !== "always" && !document.hidden) return;
      if (data.sound) playCompletionChime();
    } catch {}
  });
  stream.addEventListener("progress", async (e) => {
    const id = JSON.parse(e.data);
    if (!selected || selected !== id || drawerRoot !== root) return;
    again = true;
    if (polling) return;
    polling = true;
    try {
      while (again && selected === id && drawerRoot === root) {
        again = false;
        await detail();
      }
    } catch (error) {
      report(error);
    } finally {
      polling = false;
    }
  });
}
const usage=usageView({api,el,btn,root:()=>root,accounts:accountActions,report,
 async openRun(id,dir=root){
   if(dir!==root)await switchTo(dir,{skipAutoDraft:true})
   if(dir===root)await openRun(id)
 },
 hideSidebar:()=>{if(compactSidebar.matches)setSidebar(false)}});
const toolsToggle = $("#toolsToggle");
toolsToggle.append(icon("dock",18));
toolsToggle.setAttribute("aria-label", toolsToggle.title = "打开分屏工具栏");
function closeTools() {
  if (!$("aside").hidden) $("#close").click();
}
function showFilesDock() {
  switchSideTab("files", true);
}
toolsToggle.onclick = () => {
  hideDockHover();
  if (!$("aside").hidden) {
    $("#close").click();
  } else {
    dock.resume().catch(report);
  }
};
const dockHoverMenu = el('div', '', 'dockHoverMenu');
dockHoverMenu.id = 'dockHoverMenu';
dockHoverMenu.hidden = true;
document.body.append(dockHoverMenu);
let dockHoverOpenTimer = null, dockHoverCloseTimer = null, dockHoverSeq = 0;
function hideDockHover() {
  clearTimeout(dockHoverOpenTimer);
  clearTimeout(dockHoverCloseTimer);
  dockHoverMenu.hidden = true;
}
function scheduleHideDockHover() {
  clearTimeout(dockHoverOpenTimer);
  clearTimeout(dockHoverCloseTimer);
  dockHoverCloseTimer = setTimeout(() => { dockHoverMenu.hidden = true }, 170);
}
async function openDockHover() {
  if (toolsToggle.disabled || document.querySelector('dialog[open], :popover-open') || !$('#preferences').hidden || !$('#usagePage').hidden) return;
  const seq = ++dockHoverSeq;
  const isHub = !!starter;
  const inTask = !isHub && !!selected && activeWorkTab === selected;
  const renderMenu = (artifacts = null) => {
    if (seq !== dockHoverSeq) return;
    dockHoverMenu.replaceChildren();
    dockHoverMenu.append(el('div', isHub ? '总览工具' : inTask ? '任务工具' : '项目工具', 'dockHoverHead'));
    const mkRow = (glyph, label, onClick, opts = {}) => {
      const b = btn('', () => { hideDockHover(); onClick(); }, 'dockHoverRow' + (opts.active ? ' active' : ''));
      if (opts.disabled) b.disabled = true;
      b.append(icon(glyph, 16), el('span', label, 'dockHoverLabel'));
      if (opts.extra) b.append(opts.extra);
      return b;
    };
    if (isHub) {
      const inboxCnt = control.inboxCount || 0;
      dockHoverMenu.append(
        mkRow('clock', '待办与 PR', () => switchSideTab('inbox', true), {
          active: !$('aside').hidden && activeSideTab === 'inbox',
          extra: inboxCnt ? el('em', String(inboxCnt), 'dockHoverCount') : null,
        }),
        ...(window.fugueDesktop?.projectShell ? [mkRow('terminal', '终端', () => switchSideTab('terminal', true), { active: !$('aside').hidden && activeSideTab === 'terminal' })] : []),
        mkRow('project', '本地文件', () => switchSideTab('new', true)),
      );
    } else {
      const revExtra = activeReviewStats.enabled
        ? (() => {
            const box = el('span', '', 'dockHoverDiff');
            if (activeReviewStats.added || activeReviewStats.removed) {
              box.append(el('em', '+' + activeReviewStats.added, 'dockHoverDiffAdd'), el('em', '-' + activeReviewStats.removed, 'dockHoverDiffDel'));
            } else if (activeReviewStats.files) {
              box.append(el('em', activeReviewStats.files + ' 文件', 'dockHoverCount'));
            }
            return box;
          })()
        : null;
      if (inTask) {
        if (activeReviewStats.enabled) {
          dockHoverMenu.append(
            mkRow('eye', '审查', () => switchSideTab('review', true), { active: !$('aside').hidden && activeSideTab === 'review', extra: revExtra }),
          );
        }
        dockHoverMenu.append(
          mkRow('document', '文件', () => switchSideTab('files', true), { active: !$('aside').hidden && activeSideTab === 'files' }),
          mkRow('chat', '聊天', () => switchSideTab('chat', true), { active: !$('aside').hidden && activeSideTab === 'chat' }),
          ...(window.fugueDesktop?.projectShell ? [mkRow('terminal', '终端', () => switchSideTab('terminal', true), { active: !$('aside').hidden && activeSideTab === 'terminal' })] : []),
          mkRow('globe', '页面', () => switchSideTab('pages', true), { active: !$('aside').hidden && (activeSideTab === 'pages' || activeSideTab === 'preview') }),
          mkRow('branch', 'Git', () => switchSideTab('git', true), { active: !$('aside').hidden && activeSideTab === 'git' }),
        );
      } else {
        dockHoverMenu.append(
          mkRow('document', '文件', () => switchSideTab('files', true), { active: !$('aside').hidden && activeSideTab === 'files' }),
          mkRow('branch', 'Git', () => switchSideTab('git', true), { active: !$('aside').hidden && activeSideTab === 'git' }),
          ...(window.fugueDesktop?.projectShell ? [mkRow('terminal', '终端', () => switchSideTab('terminal', true), { active: !$('aside').hidden && activeSideTab === 'terminal' })] : []),
          mkRow('globe', '页面', () => switchSideTab('pages', true), { active: !$('aside').hidden && (activeSideTab === 'pages' || activeSideTab === 'preview') }),
          mkRow('chat', '聊天', () => switchSideTab('chat', true), { active: !$('aside').hidden && activeSideTab === 'chat' }),
        );
      }
      dockHoverMenu.append(el('div', '', 'dockHoverSep'));
      const artHead = el('div', '', 'dockHoverSectionHead');
      artHead.append(el('span', inTask ? '任务产物' : '项目产物'), el('em', String(artifacts ? artifacts.length : 0), 'dockHoverCount'));
      dockHoverMenu.append(artHead);
      if (artifacts === null) {
        dockHoverMenu.append(el('div', '加载中…', 'dockHoverEmpty'));
      } else if (artifacts.length) {
        for (const a of artifacts.slice(0, 6)) {
          dockHoverMenu.append(mkRow(a.glyph || 'document', a.label, () => a.open(), { extra: a.hint ? el('small', a.hint, 'dockHoverHint') : null }));
        }
      } else {
        dockHoverMenu.append(el('div', '暂无产物', 'dockHoverEmpty'));
      }
    }
    const r = toolsToggle.getBoundingClientRect();
    dockHoverMenu.hidden = false;
    const rightGap = Math.max(10, innerWidth - r.right);
    dockHoverMenu.style.top = Math.min(innerHeight - 120, r.bottom + 6) + 'px';
    dockHoverMenu.style.right = rightGap + 'px';
  };
  renderMenu(isHub ? [] : null);
  if (!isHub) {
    const list = await listDeliverables().catch(() => []);
    if (!dockHoverMenu.hidden && seq === dockHoverSeq) renderMenu(list);
  }
}
toolsToggle.addEventListener('mouseenter', () => {
  clearTimeout(dockHoverCloseTimer);
  clearTimeout(dockHoverOpenTimer);
  dockHoverOpenTimer = setTimeout(() => { openDockHover().catch(() => {}) }, 90);
});
toolsToggle.addEventListener('mouseleave', scheduleHideDockHover);
dockHoverMenu.addEventListener('mouseenter', () => { clearTimeout(dockHoverCloseTimer); });
dockHoverMenu.addEventListener('mouseleave', scheduleHideDockHover);
document.addEventListener('pointerdown', (e) => {
  if (!dockHoverMenu.hidden && !dockHoverMenu.contains(e.target) && !toolsToggle.contains(e.target)) hideDockHover();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dockHoverMenu.hidden) hideDockHover();
});
$("#usageEntry").onclick = async () => {
  if (!$("#usagePage").hidden) return usage.close();
  await planGoal.leave()
  $("#close").click();
  usage.open();
};
document.addEventListener("keydown", e => {
  if (!$("aside").hidden && e.key === "Escape" && !e.isComposing && !$("dialog[open]") &&
      !document.querySelector(":popover-open,select:open") && !e.defaultPrevented) {
    if(e.target.matches?.('#auxAside input[type=search]')&&e.target.value)return
    e.preventDefault();
    e.stopPropagation();
    if(!exitDockFull())$("#close").click();
  }
},true);
$("dialog").addEventListener("close",()=>usage.refresh());
if(remoteMode&&location.protocol==='https:'&&'serviceWorker' in navigator)
  navigator.serviceWorker.register('/sw.js').catch(report)
document.addEventListener('visibilitychange',resumeEvents)
window.addEventListener('pageshow',e=>{if(e.persisted||stream?.readyState===EventSource.CLOSED||Date.now()-lastPing>45000)resumeEvents()})
window.addEventListener('online',resumeEvents)
setInterval(()=>{if(Date.now()-lastPing>45000)resumeEvents()},15000)
connectEvents()
await sync().catch(report)
if(location.hash.startsWith('#run=')){
  const id=new URLSearchParams(location.hash.slice(1)).get('run')
  try{
    const target=await api('remote-task',{id})
    if(target.root&&target.root!==root)await switchTo(target.root)
    if(target.root)await openRun(id)
    history.replaceState(null,'','/')
  }catch(e){report(e)}
}

// Advanced controls stay off the ordinary dispatch path.
async function workTools(
  node,
  mode = "review",
  run = null,
  seed = "",
) {
  const project = root;
  await notebook.flush();
  if (!node || project !== root) throw Error("任务已更新，请重新选择任务。");
  // An inline edit can reach disk before the next state event.
  let { plan } = await api("state", { root: project });
  const saved = plan.nodes.find((x) =>
    node.meta.uid
      ? x.meta.uid === node.meta.uid
      : node.meta.run
        ? x.meta.run === node.meta.run
        : x.line === node.line && x.title === node.title,
  );
  if (
    !saved ||
    project !== root ||
    saved.kind !== node.kind ||
    saved.title !== node.title
  )
    throw Error("任务已更新，请重新选择任务。");
  node = saved;
  const call = (op, data = {}) =>
    api("workflow", {
      root: project,
      line: node.line,
      revision: plan.revision,
      op,
      ...data,
    });
  const data = await call("inspect", {});
  if (root !== project) return;
  const { items, review } = data;
  const box = el("div", "", "workSheet"),
    hint = (t) => el("p", t, "workHint");
  const input = (value = "", placeholder = "", multi = false) => {
    const f = el(multi ? "textarea" : "input");
    f.value = value;
    f.placeholder = placeholder;
    f.setAttribute("aria-label", placeholder);
    return f;
  };
  const choose = (values, aria) => {
    const s = el("select");
    s.setAttribute("aria-label", aria);
    for (const [k, v] of values) s.add(new Option(v, k));
    return s;
  };
  const detail = (name, body) => {
    const d = el("details");
    d.append(el("summary", name), el("pre", body));
    return d;
  };
  const end = async (op, payload = {}, undo = false) => {
    const out = await call(op, payload);
    if (project !== root || !box.isConnected) return out;
    $("dialog").close();
    const reopen = op === "inputs" && !$("aside").hidden && !selected;
    if (!$("aside").hidden && !selected && !reopen) $("#close").click();
    await sync();
    if (reopen && project === root) {
      const updated = state.plan.nodes.find(
        (x) => x.line === node.line && x.title === node.title,
      );
      if (updated) await openTask(updated, null, null, state.plan.text);
    }
    if (undo) reversiblePlan(project, plan, out.revision, "已更新任务列表");
    else if (op !== "inputs")
      report(op === "schedule" ? out.error || "已安排运行" : "已保存");
    return out;
  };
  const show = (title, primary, ...extra) => {
    box.dataset.mode = mode;
    let footer;
    if (primary) {
      footer = dialogActions(primary, undefined, ...extra);

      footer.classList.add("workFooter");
    }
    modal(title, box, footer);
    dialogSubject(node.title);
  };
  const task = node.kind === "task";

  if (mode === "memory") {
    mode = "library";
    data.candidates = data.candidates.filter(c => c.type === "决策");
    data.focusMemory = true;
  }
  if (mode === "record" || mode === "library") {
    const type = choose(
      ["产物", "决策", "约束"].map((v) => [v, v]),
      "类型",
    );
    const name = input(
        mode === "record" && seed ? readable(node.title).slice(0, 90) : "",
        "记录名称",
      ),
      body = input(seed || run?.result || "", "正文、文件位置或决策理由", true);
    const parent = task ? plan.nodes.find((x) => x.line === node.parent) : node;
    const range = choose(
      [
        ...(parent ? [["group", "仅 " + parent.title]] : []),
        ["all", "整个项目"],
      ],
      "生效范围",
    );
    if (mode === "record") range.value = "all";
    const previous = el("div");
    let candidateId;
    const submit = btn(
      "保存",
      () =>
        end("record", {
          name: name.value,
          body: body.value,
          type: type.value,
          global: range.value === "all",
          id: candidateId || run?.id,
          replace: submit.dataset.replace,
          version: Number(submit.dataset.version),
        }),
      "primary",
    );
    function update() {
      const prior = items.find(
        (i) =>
          !i.archived &&
          !i.attachment &&
          i.type === type.value &&
          i.name === name.value.trim() &&
          i.scope === (range.value === "all" ? null : parent?.meta.uid),
      );
      submit.disabled = !name.value.trim() || !body.value.trim();
      submit.dataset.replace = prior?.id || "";
      submit.dataset.version = prior?.version || "";
      submit.textContent = prior ? "替代 v" + prior.version : "保存";
      previous.replaceChildren(
        ...(prior ? [detail("查看旧版本", prior.body)] : []),
      );
    }
    name.oninput = body.oninput = range.onchange = type.onchange = update;
    update();
    const fields = el("div", "", "recordFields");
    fields.append(type, range);
    const note = hint("");
    const explain = () => {
      note.textContent = {
        产物: "在其他任务中引用这份内容。",
        决策: "同一范围的任务可选择排除这条决策。",
        约束: "适用范围内的任务会自动继承这条约束。",
      }[type.value];
    };
    type.addEventListener("change", explain);
    explain();
    if (mode === "library" && data.candidates.length) {
      const suggestions = el("details", "", "memorySuggestions");
      suggestions.append(
        el("summary", "从已交付结果提取 · " + data.candidates.length),
      );
      for (const c of data.candidates) {
        const pick = btn(
          c.type + " · " + readable(c.name),
          () => {
            candidateId = c.id;
            type.value = c.type;
            name.value = c.name;
            body.value = c.body;
            suggestions.open = false;
            explain();
            update();
            body.focus();
          },
          "textButton",
          c.body.slice(0, 250),
        );
        suggestions.append(pick);
      }
      if (data.focusMemory) {
        suggestions.querySelector("button")?.click();
        suggestions.open = data.candidates.length > 1;
      }
      box.append(suggestions);
    }
    box.append(fields, name, body, previous, note);
    if (mode === "record") return show("保存到项目资料", submit);
    const savedItems = items.filter((x) => !x.attachment);
    if (savedItems.length)
      box.append(el("strong", "已保存的记录", "workCaption"));
    for (const i of savedItems.reverse()) {
      const d = detail(
        i.name +
          " · " +
          i.type +
          " v" +
          i.version +
          (i.archived ? " · 已停用" : ""),
        i.body,
      );
      d.append(
        hint(
          (i.scope
            ? plan.nodes.find((x) => x.meta.uid === i.scope)?.title ||
              "原分组已删除"
            : "整个项目") +
            " · " +
            new Date(i.time).toLocaleString(),
        ),
      );
      for (const v of i.past || [])
        d.append(detail("历史 v" + v.version, v.body));
      if (!i.archived)
        d.append(
          btn("停用", () => end("archive", { item: i.id, version: i.version })),
        );
      box.append(d);
    }
    return show("项目资料", submit);
  }
  if (review) {
    for (const x of review.diff)
      box.append(
        detail(
          "需复核 · " + x.name,
          (x.old || "无") + "\n↓\n" + (x.new || "已移除"),
        ),
      );
    const resolve = el("div", "", "draftActions");
    resolve.append(
      btn("确认仍有效", () => end("ack", { stamp: review.stamp })),
    );
    const prior = state.runs.find((r) => r.anchors.includes(node.meta.run));
    if (
      task &&
      prior &&
      !prior.pipeline &&
      !node.meta.resume &&
      !node.meta.role
    )
      resolve.append(
        btn(
          "按最新输入重跑",
          async () => {
            $("dialog").close();
            await dispatchNode(node, plan.text);
          },
          "",
          "新建隔离执行，保留已经交付的记录",
        ),
      );
    box.append(resolve);
  }
  if(!review)box.append(hint("上游没有新的变更。"))
  return show("核对上游变更")
}

function readable(text = "") {
  return text
    .replace(/(^|\n| \/ |任务：|前置交付 · )@[\w-]+(?::\S+)?(?=\s|$)\s*/g, "$1")
    .trim();
}
