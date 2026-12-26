import { summarize, describe, segments, compactSegments } from "/timeline.js";
import { actionMenu, icon, copyButton, iconButton } from "/ui.js";
import { agentLabel, formatModelName, mark } from "/agents.js";
import {isTextBlock,textBlock} from '/text-view.js'
import { fileIcon } from "/file-icons.js";

const FILE_EXT_RE = /\.(?:[cm]?[jt]sx?|pyw?|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|bash|zsh|ps1|bat|cmd|html?|css|scss|sass|less|vue|svelte|astro|json[cl]?|jsonl|ya?ml|toml|ini|cfg|conf|env|xml|svg|sql|graphql|proto|md|mdx|txt|rst|csv|tsv|xlsx?|ods|pdf|png|jpe?g|gif|webp|avif|bmp|ico|zip|tar|gz|lock|log|wasm|exe|dll|so|dylib|deb|dmg|gitignore|npmrc|editorconfig)$/i;
const KNOWN_DOTFILE_RE = /^(?:.*[/\\])?(?:\.gitignore|\.env(?:\.[\w.-]+)?|\.npmrc|\.editorconfig|Dockerfile|Makefile|LICENSE|README)$/i;

export function isLikelyFilePath(name) {
  const clean = String(name || "").trim();
  if (!clean || clean.length > 260 || /[\s<>|"'`()[\]{}]/.test(clean)) return false;
  const bare = clean.replace(/:(\d+)(?::\d+)?$/, "");
  if (/^v?\d+(?:\.\d+){1,3}$/i.test(bare)) return false;
  if (KNOWN_DOTFILE_RE.test(bare)) return true;
  if (!FILE_EXT_RE.test(bare)) return false;
  return true;
}

function linkIcon(target){
  const clean=String(target||'').split(/[?#]/,1)[0].replace(/:(\d+)(?::\d+)?$/,'')
  if(/\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(clean))return fileIcon(clean)
  const img=fileIcon(clean)
  img.classList.add('fileLinkIcon')
  return img
}

function reconcileProse(body, text, render) {
  let prefix = body.committed || ""
  if (!text.startsWith(prefix) || /^ {0,3}\[.+?\]:/m.test(text)) prefix = ""
  let tail = text.slice(prefix.length)
  const split = tail.lastIndexOf("\n\n")
  const safe = split > 0 && tail.slice(0, split).split("\n\n").every(
    part => /^[\p{L}][\p{L}\p{N} ，。、！？；：,.:!?]*$/u.test(part)
  )
  const next = render(tail)
  let cursor = prefix ? body.boundary?.nextSibling : body.firstChild
  for (const node of [...next.childNodes]) {
    if (cursor?.isEqualNode(node)) cursor = cursor.nextSibling
    else {
      body.insertBefore(node, cursor)
      if (cursor) { const old = cursor; cursor = old.nextSibling; old.remove() }
    }
  }
  while (cursor) { const old = cursor; cursor = old.nextSibling; old.remove() }
  if (!prefix) { body.committed = ""; body.boundary = null }
  if (safe && tail.slice(split + 2).trim() && body.lastElementChild?.previousElementSibling &&
      !tail.slice(split + 2).includes("\n") && body.lastElementChild.matches("p")) {
    body.committed = prefix + tail.slice(0, split + 2)
    body.boundary = body.lastElementChild.previousElementSibling
  }
}
let markdown;
// One draggable indicator follows the visible feed, including when the dock resizes.
let scrollRail
export function installScrollRail(surface){
  if(scrollRail)return
  const rail=document.createElement('div'),thumb=document.createElement('div')
  rail.className='chatScrollRail'
  rail.hidden=true
  rail.setAttribute('aria-hidden','true')
  rail.append(thumb)
  surface.append(rail)
  let feed,frame,drag
  function update(){
    frame=0
    const current=[...surface.querySelectorAll('.flowBody[role="log"]')].find(node=>node.clientHeight)
    if(feed!==current){
      feed=current
      drag=null
      size.disconnect()
      size.observe(surface)
      if(feed)size.observe(feed)
    }
    const range=feed?feed.scrollHeight-feed.clientHeight:0
    if(rail.hidden!==(range<=1))rail.hidden=range<=1
    if(rail.hidden)return
    const bounds=feed.getBoundingClientRect(),base=surface.getBoundingClientRect()
    const height=Math.max(0,feed.clientHeight-10)
    const length=Math.min(height,72,Math.max(28,height*feed.clientHeight/feed.scrollHeight))
    rail.style.top=bounds.top-base.top+5+'px'
    rail.style.left=bounds.right-base.left-12+'px'
    rail.style.height=height+'px'
    thumb.style.height=length+'px'
    thumb.style.transform='translateY('+Math.round((height-length)*feed.scrollTop/range)+'px)'
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(update)}
  const size=new ResizeObserver(schedule)
  const observer=new MutationObserver(schedule)
  observer.observe(surface,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','open']})
  surface.addEventListener('scroll',schedule,true)
  surface.addEventListener('load',schedule,true)
  window.addEventListener('resize',schedule)
  function move(e){
    if(!drag||!feed)return
    const delta=e.clientY-rail.getBoundingClientRect().top-drag.offset
    const travel=rail.clientHeight-thumb.offsetHeight
    if(travel>0)feed.scrollTop=Math.round(delta/travel*(feed.scrollHeight-feed.clientHeight))
  }
  rail.onpointerdown=e=>{
    if(e.button!==0||!feed)return
    e.preventDefault()
    const rect=thumb.getBoundingClientRect()
    drag={offset:e.clientY>=rect.top&&e.clientY<=rect.bottom?e.clientY-rect.top:rect.height/2}
    rail.setPointerCapture(e.pointerId)
    move(e)
  }
  rail.onpointermove=move
  rail.onlostpointercapture=()=>{drag=null}
  rail.onwheel=e=>{
    if(!feed)return
    e.preventDefault()
    feed.scrollTop+=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?feed.clientHeight:1)
  }
  scrollRail=rail
  schedule()
}

export function chatFeed(el,kind,label){
  const feed=el('div','','flowBody '+kind)
  feed.setAttribute('role','log')
  feed.setAttribute('aria-label',label)
  feed.setAttribute('tabindex','0')
  return feed
}

export function placeTimeline(feed,thread,priorHeight=0){
  requestAnimationFrame(()=>{
    if(!feed.isConnected)return
    const target=thread.focus>=0&&feed.querySelectorAll('.discussionReply')[thread.focus]
    if(target){
      target.scrollIntoView({block:'center'})
      target.classList.add('messageTarget')
      setTimeout(()=>target.classList.remove('messageTarget'),2200)
      thread.focus=-1
    }else if(priorHeight)feed.scrollTop=feed.scrollHeight-priorHeight
    else feed.scrollTop=feed.scrollHeight
  })
}

export function handoffButton(begin){
  const button=iconButton('cite','交接新任务',()=>{
    const selected=window.getSelection()
    const tools=button.closest('.answerActions')
    const body=tools?.closest('.discussionReply')?.querySelector(':scope > .prose')||tools?.previousElementSibling
    const excerpt=selected?.rangeCount&&body?.contains(selected.getRangeAt(0).commonAncestorContainer)
      ?selected.toString().trim():''
    begin(excerpt)
  })
  button.onmousedown=e=>{if(e.button===0)e.preventDefault()}
  return button
}
export function handoffChip(el,cancel){
  const chip=el('div','','handoffChip')
  const cancelHandoff=iconButton('close','取消交接',cancel)
  const sourceTitle=el('span')
  chip.append(icon('cite',14),sourceTitle,cancelHandoff)
  chip.hidden=true
  return {chip,cancelHandoff,sourceTitle}
}
function appendTime(el,actions,time){
  const date=new Date(time)
  if(time && Number.isFinite(+date)){
    const clock=el("time",date.toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false}))
    clock.dateTime=date.toISOString()
    clock.title=date.toLocaleString("zh-CN",{hour12:false})
    clock.tabIndex=0
    clock.setAttribute("aria-label",clock.title)
    actions.append(clock)
  }
}
function chatStart(el,at,previous){
  if(previous&&at-previous<30*60*1000&&new Date(previous).toDateString()===new Date(at).toDateString())return null
  const date=new Date(at)
  if(!at||!Number.isFinite(+date))return null
  const today=new Date(),yesterday=new Date(today)
  yesterday.setDate(today.getDate()-1)
  const en=document.documentElement.lang==='en',locale=en?'en-US':'zh-CN'
  const day=date.toDateString()===today.toDateString()?(en?'Today':'今天'):
    date.toDateString()===yesterday.toDateString()?(en?'Yesterday':'昨天'):
    date.toLocaleDateString(locale,{year:date.getFullYear()===today.getFullYear()?undefined:'numeric',month:'short',day:'numeric'})
  const time=el('time',day+' '+date.toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}),'chatStart')
  time.dateTime=date.toISOString()
  time.title=date.toLocaleString(locale)
  return time
}
function activityList(el,list, live) {
  const box = el("details", "", "toolList");
  const info = summarize(list, live);
  const head = el("summary");
  const activityIcon=name=>{
    const svg=icon(name==="edit"?"activityEdit":name,14)
    // The CJK ink sits slightly below the line box center. Align the strokes
    // without moving the focus target or shifting the text onto fractional pixels.
    svg.setAttribute("viewBox","0 -1 24 24")
    return svg
  }
  head.append(activityIcon(info.icon), el("span", info.label));
  const chevron=icon("right",12)
  chevron.setAttribute("viewBox","0 -1 24 24")
  head.append(chevron);
  box.append(head);
  const branch = el("div", "", "toolBranch");
  for (const a of list) {
    const line = el("details", "", "toolItem " + a.status);
    const heading = el("summary");
    const item = describe(a);
    heading.append(activityIcon(a.status === "failed" ? "failed" : item.icon), el("span", item.label));
    heading.title = (a.status === "failed" ? "执行失败 · " : "") + item.label;
    if (a.status === "failed") heading.setAttribute("aria-label", heading.title);
    line.append(heading);
    line.ontoggle = () => {
      if (line.open && !line.querySelector("pre"))
        line.append(el("pre", a.label + (a.output ? "\n" + a.output : "")));
    };
    branch.append(line);
  }
  box.append(branch);
  return box;
}
function processLog(el,items,elapsed){
  const row=el('div','','processTimeline')
  const list=activityList(el,items,elapsed==null)
  if(items.some(a=>a.kind==='规划'||a.kind==='查询')){
    const heading=list.querySelector('summary span')
    heading.textContent=items.every(a=>a.kind==='规划')?'规划过程':'工作过程'
  }
  if(elapsed>=1000)list.querySelector('summary span').append(' · '+Math.round(elapsed/1000)+' 秒')
  row.append(list)
  return row
}

function waiting(el,label){
  const indicator=el('span',label,'waitingThought')
  indicator.setAttribute('role','status')
  return indicator
}

// Poll only while a request is visible. Each response is a snapshot of
// actual CLI and orchestration events, scoped to this request.
export function liveChat(el,api,endpoint,params,prose){
  const row=el('div','','liveChat')
  const indicator=waiting(el,'正在处理…')
  const text=el('div','','chatPreview')
  row.append(text,indicator)
  let revision,log,prior
  async function poll(){
    if(!row.isConnected)return
    try{
      const state=await api(endpoint,{...params,op:'progress',revision})
      if(!row.isConnected||state.revision==null)return
      revision=state.revision
      const feed=row.closest('.flowBody')
      const follow=feed.scrollHeight-feed.offsetHeight-feed.scrollTop<60
      if(indicator.textContent!==state.status)indicator.textContent=state.status
      if(state.preview){
        let body=text.firstElementChild
        if(!body||!body.classList.contains('prose')){
          body=el('div','','prose')
          text.replaceChildren(body)
        }
        reconcileProse(body,state.preview,chunk=>prose(chunk,true))
      }else text.replaceChildren()
      const key=JSON.stringify(state.activities)
      if(key!==prior){
        prior=key
        const open=log?.firstChild.open
        log?.remove()
        if(state.activities?.length){
          log=processLog(el,state.activities)
          log.firstChild.open=!!open
          row.prepend(log)
        }
      }
      if(follow)feed.scrollTop=feed.scrollHeight
    }catch{/* The message request owns error reporting. */}
    finally{if(row.isConnected)setTimeout(poll,350)}
  }
  setTimeout(poll,120)
  return row
}

export function chatReply(el,report,item,prose,begin){
  const reply=el('article','','discussionReply')
  const tools=el('div','','discussionActions answerActions')
  tools.title=item.planner?.slice(1).replace(':',' · ')||''
  tools.append(copyButton('复制回答',item.answer,report),handoffButton(begin))
  appendTime(el,tools,item.time)
  if(item.activities?.length)reply.append(processLog(el,item.activities,Math.max(0,item.time-item.sentAt)))
  reply.append(prose(item.answer),tools)
  return reply
}
export function sentMessage(el,report,text,time,previous){
  const stamp=chatStart(el,time,previous)
  const row=el("div","","sentMessage"), actions=el("div","","sentActions")
  actions.append(copyButton("复制消息",text,report))
  appendTime(el,actions,time)
  row.append(el("div",text,"userNote"),actions)
  if(!stamp)return row
  const group=document.createDocumentFragment()
  group.append(stamp,row)
  return group
}
export function imageLabels(labels){
  const parsed=labels.map(raw=>{
    const match=raw.match(/[\s，,·（(]*([1-9]\d{1,4})\s*(?:px|像素(?:宽)?|[×xX]\s*\d{2,5}(?:\s*px)?)\s*[）)]?$/i)
    const name=(match?raw.slice(0,match.index):raw).trim()
      .replace(/^(?:点击)?查看(?=.+(?:截图|效果图|预览图))/, '')
      .replace(/^(?:[^，。()（）]{1,24}(?:清单|应用|网站|系统|项目|App))?(桌面|手机|平板)(?:端|版)?(?:效果)?截图$/, '$1端截图')
    return {raw,name:name||raw,width:match?.[1]}
  })
  return parsed.map(({raw,name,width})=>{
    const same=parsed.filter(v=>v.name===name)
    if(same.length===1)return name
    return width&&same.filter(v=>v.width===width).length===1?name+' '+width+'px':raw
  })
}

export function protectTables(text) {
  const lines = text.split("\n");
  let fence = "",
    table = false;
  return lines
    .map((line, i) => {
      const match = line.match(/^\s*(\x60{3,}|~{3,})/);
      if (match)
        fence = fence ? (match[1].startsWith(fence) ? "" : fence) : match[1];
      if (fence || !line.includes("|")) {
        table = false;
        return line;
      }
      if (/^\s*\|?\s*:?-+[:\s]*\|/.test(lines[i + 1] || "")) table = true;
      return table
        ? line.replace(/\$[^$\n]+\$|\\\(.+?\\\)|\x60[^\x60]+\x60/g, (x) =>
            x.replace(/(?<!\\)\|/g, "\\|"),
          )
        : line;
    })
    .join("\n");
}

function parser() {
  const md = window.markdownit({
    html: false,
    breaks: true,
    linkify: false,
    highlight(code, lang) {
      if (lang && code.length < 60000 && window.hljs?.getLanguage(lang))
        return window.hljs.highlight(code, { language: lang }).value;
      return "";
    },
  });
  // Never load remote media from model output. Open references on explicit click.
  md.renderer.rules.image = (tokens, i) => {
    const token = tokens[i],
      escape = md.utils.escapeHtml;
    return (
      '<a href="' +
      escape(token.attrGet("src") || "") +
      '">' +
      escape(token.content || "预览图片") +
      "</a>"
    );
  };
  md.inline.ruler.before("escape", "formula", (state, silent) => {
    const start = state.pos,
      src = state.src;
    const delim = ["$$", "\\[", "\\(", "$"].find((d) =>
      src.startsWith(d, start),
    );
    if (!delim) return false;
    const end = src.indexOf(
      { "\\[": "\\]", "\\(": "\\)" }[delim] || delim,
      start + delim.length,
    );
    if (end < 0 || end >= state.posMax || end - start > 4096) return false;
    const raw = src.slice(start + delim.length, end);
    if (
      !raw.trim() ||
      (delim === "$" && (/^\s|\s$/.test(raw) || raw.includes("\n")))
    )
      return false;
    if (!silent) {
      const t = state.push("formula", "", 0);
      t.content = raw;
      t.block = delim === "$$" || delim === "\\[";
    }
    state.pos = end + delim.length;
    return true;
  });
  md.renderer.rules.formula = (tokens, i) => {
    const t = tokens[i];
    try {
      return window.katex.renderToString(t.content, {
        displayMode: t.block,
        trust: false,
        maxSize: 20,
        maxExpand: 300,
        throwOnError: true,
      });
    } catch {
      return md.utils.escapeHtml(t.content);
    }
  };
  return md;
}
export function suggestions(text) {
  markdown ??= parser();
  const tokens = markdown.parse(protectTables(text), {});
  const titles = [],
    headings = [],
    rows = [];
  const clean = (value) =>
    value
      .replace(/<!--.*?-->/g, "")
      .replace(/^\s*(?:\[[ xX]\]\s*|@\S+\s+)/, "")
      .replace(/\s+/g, " ")
      .trim();
  const plain = (t) =>
    clean(
      t.children
        .map((x) => (x.type === "softbreak" ? " " : x.content))
        .join(""),
    );
  let headers = [],
    cells = [],
    item = false;
  for (const [i, t] of tokens.entries()) {
    if (t.type === "table_open") headers = [];
    if (t.type === "tr_open") cells = [];
    if (t.type === "list_item_open") item = true;
    if (t.type === "list_item_close") item = false;
    if (t.type === "inline") {
      const v = plain(t),
        prev = tokens[i - 1]?.type;
      if (!v && prev !== "th_open" && prev !== "td_open") continue;
      if (prev === "heading_open") headings.push(v);
      else if (prev === "th_open") headers.push(v);
      else if (prev === "td_open") cells.push(v);
      else if (item) {
        titles.push(v);
        item = false;
      }
    }
    if (t.type === "tr_close" && cells.length) {
      const index = headers.findIndex((h) =>
        /建议|方案|行动|任务|todo|action|recommendation|suggestion/i.test(h),
      );
      if (index >= 0 && cells[index])
        rows.push(
          [cells.find((c) => /^P[0-3]$/i.test(c)), cells[index]]
            .filter(Boolean)
            .join(" · "),
        );
    }
  }
  const values = [...titles, ...rows];
  if (!values.length) values.push(...headings);
  if (!values.length)
    values.push(
      plain(tokens.find((t) => t.type === "inline") || { children: [] }) ||
        "整理所选资料",
    );
  return [...new Set(values)]
    .map((x) => {
      const s = x
        .replace(/\|/g, "｜")
        .replace(/<!--/g, "")
        .replace(/^@/, "＠")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .trim();
      const first = s.split(/\n/)[0] || s;
      const chars = Array.from(first);
      return chars.length > 140 ? chars.slice(0, 139).join("") + "…" : first;
    })
    .filter((x) => x && !/^(?:变更[：:]\s*无|全程只读)/.test(x));
}
export function flowView({
  el,
  btn,
  api,
  report,
  modal,
  workTools,
  project,
  overview=false,
  id,
  replyTools,
  openDocument,
}) {
  const copy = async (text) => {
    await navigator.clipboard.writeText(text);
    report("已复制");
  };
  async function preview(href) {
    if (/^https?:\/\//i.test(href)) {
      const link = new URL(href);
      modal(
        "外部链接",
        el("p", link.href),
        btn("复制链接", () => copy(link.href)),
        btn(
          "打开链接",
          async () => {
            if (window.fugueDesktop)
              await window.fugueDesktop.openLink(link.href);
            else window.open(link.href, "_blank", "noopener,noreferrer");
            document.querySelector("dialog").close();
          },
          "primary",
        ),
      );
      return;
    }
    if(href.startsWith('/fugue-file/')){
      const asset=await api('chat-asset',{root:project,overview,ref:href})
      return openDocument(asset.path,asset.id,asset.root)
    }
    if(href.startsWith('/fugue-shot/')){
      const asset=await api('chat-asset',{root:project,overview,ref:href})
      return (await import('/media.js')).zoom(asset.src,'验收截图')
    }
    const decoded = decodeURIComponent(href.split("#")[0]);
    const lineMatch = /:(\d+)(?::\d+)?$/.exec(decoded);
    const line = lineMatch ? Number(lineMatch[1]) : null;
    const path = decoded.replace(/:\d+(?::\d+)?$/, "");
    return openDocument(path, id??null, project, line);
  }
  function cleanWorktreePaths(text) {
    return String(text || '')
      .replace(/\]\(<([^>\n]+)>\)/g,(_,url)=>']('+url.replaceAll(' ','%20').replaceAll('(','%28').replaceAll(')','%29')+')')
      .replace(/\[([^\]]+)\]\((?:file:\/\/\/?|\/)?(?:[A-Za-z]:)?[^)\r\n]*?[\\/]\.agent-runs[\\/]worktrees[\\/][0-9a-f-]+[\\/]([^)\r\n]+)\)/gi, '[$1]($2)')
      .replace(/(?:file:\/\/\/?|\/)?(?:[A-Za-z]:)?[^\s)"'`\r\n]*?[\\/]\.agent-runs[\\/]worktrees[\\/][0-9a-f-]+[\\/]/gi, '');
  }
  function fixCjkBold(text) {
    // CommonMark fails to close ** when preceded by CJK punctuation (e.g. **影响：**签到).
    return text
      .split(/(```[\s\S]*?```|`[^`\n]+`)/g)
      .map((seg, i) =>
        i % 2 === 1
          ? seg
          : seg.replace(/\*\*([^*\n]+?[：:。！？，；）】》】])\*\*(?=[^\s*])/g, "**$1** "),
      )
      .join("");
  }
  function makeFileLink(label, target, openFn) {
    const localMedia=openFn===preview&&!target.startsWith('/fugue-')&&!/^https?:/i.test(target)&&/\.pdf$/i.test(target)
    const b = btn("", async() => {
      if(!localMedia)return openFn(target)
      const parent=b.closest('.prose')
      if(!parent)return openFn(target)
      if(b.inline?.isConnected){b.inline.remove();b.setAttribute('aria-expanded','false');return}
      b.disabled=true
      const box=el("div","","inlineMedia")
      try{
        const file=await api("preview",{root:project,id,path:decodeURIComponent(target)})
        if(!b.isConnected)return
        const media=await import("/media.js")
        let block=b
        while(block.parentElement&&block.parentElement!==parent)block=block.parentElement
        block.after(box)
        if(!file.pdf)throw Error('PDF 文件不可用')
        box.classList.add('pdfView')
        await media.pdf(box,file.pdf)
        b.inline=box
        b.setAttribute('aria-expanded','true')
      }catch(e){box.remove();throw e}finally{b.disabled=false}
    }, "fileLink", target);
    if (!/^https?:\/\//i.test(target)) b.append(linkIcon(target));
    b.dataset.target=target
    b.append(el("span", label, "fileLinkText"));
    return b;
  }
  function answerMedia(label,target){
    const node=btn('',()=>show(),'fileLink',label)
    node.dataset.imageRef=target
    const load=async()=>{
      const asset=target.startsWith('/fugue-')?await api('chat-asset',{root:project,overview,ref:target}):null
      const file=asset?.src?asset:await api('preview',asset||{root:project,id,path:decodeURIComponent(target)})
      if(!file.src)throw Error('图片不可用')
      return file.src
    }
    node.picture={title:label,load}
    async function show(){
      const group=new Map()
      for(const item of node.closest('.prose').querySelectorAll('[data-image-ref]'))group.set(item.dataset.imageRef,item.picture)
      const index=[...group.keys()].indexOf(target)
      if(index>=0)(await import('/media.js')).zoom(null,label,[...group.values()],index)
    }
    node.append(linkIcon(target),el('span',label,'fileLinkText'))
    return node
  }
  function groupImages(node){
    let row
    for(const p of [...node.children]){
      const links=[...p.children].filter(child=>child.hasAttribute('data-image-ref'))
      if(p.tagName!=='P'||!links.length||![...p.childNodes].every(child=>
        child.nodeType===3 ? (!child.textContent.trim()||links.length>1&&/^[·、|\s]+$/.test(child.textContent)) : child.matches('br,[data-image-ref]')
      )){
        row=null
        continue
      }
      if(!row){
        row=p
        row.classList.add('imageLinks')
        row.replaceChildren(...links)
      }else{
        row.append(...links)
        p.remove()
      }
    }
  }
  function prose(text, open = preview, streaming=false) {
    const node = el("div", "", "prose");
    const cleaned = fixCjkBold(cleanWorktreePaths(text));
    try {
      markdown ??= parser();
      node.innerHTML = markdown.render(
        protectTables(cleaned)
          .replace(/\n?\s*VERDICT:\s*(?:PASS|REJECT|REWORK|UNVERIFIED|BLOCKED)\s*$/i, "")
          .trim(),
      );
    } catch {
      node.textContent = cleaned;
    }
    function link(label,url){
      const picture=open===preview&&
        !/^(?:[a-z]{2,}:|[\/\\]{2})/i.test(url)&&/\.(png|jpe?g|webp|gif)$/i.test(url)&&
        (!overview||url.startsWith('/fugue-'))
      return picture?answerMedia(label||'查看图片',url):makeFileLink(label,url,open)
    }
    for (const a of node.querySelectorAll("a")) {
      a.replaceWith(link(a.textContent,a.getAttribute("href")||""))
    }
    for (const code of node.querySelectorAll(":not(pre)>code")) {
      const name = code.textContent;
      if (isLikelyFilePath(name))
        code.replaceWith(link(name,name));
    }
    const calloutTitles = { NOTE: "说明", TIP: "提示", IMPORTANT: "重点", WARNING: "注意", CAUTION: "警告" };
    for (const bq of node.querySelectorAll("blockquote")) {
      const firstP = bq.firstElementChild;
      if (!firstP || firstP.tagName !== "P") continue;
      const m = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?:\n|$)/i.exec(firstP.textContent || "");
      if (!m) continue;
      const kind = m[1].toUpperCase();
      bq.classList.add("callout", "callout-" + kind.toLowerCase());
      const walker = document.createTreeWalker(firstP, NodeFilter.SHOW_TEXT);
      const firstText = walker.nextNode();
      if (firstText) firstText.textContent = firstText.textContent.replace(/^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i, "");
      if (firstP.firstChild?.nodeName === "BR") firstP.firstChild.remove();
      if (!firstP.textContent.trim() && !firstP.children.length) firstP.remove();
      const head = el("div", calloutTitles[kind] || kind, "calloutHead");
      bq.prepend(head);
    }
    const pictures=[...node.querySelectorAll('[data-image-ref]')]
    imageLabels(pictures.map(p=>p.picture.title)).forEach((name,i)=>{
      pictures[i].querySelector('.fileLinkText').textContent=name
    })
    if(pictures.length)groupImages(node)
    for (const table of node.querySelectorAll("table")) {
      const rows=[...table.querySelectorAll('tbody tr')]
      for(const [i,head] of [...(table.tHead?.rows[0]?.cells||[])].entries()){
        if(!head.style.textAlign&&rows.length&&rows.every(row=>/^[+−↓↑-]?\s*\d[\d.,\s]*(?:%|ms|秒|次|项|px|分\d+秒)?$/.test(row.cells[i]?.textContent.trim()))){
          for(const row of table.rows)row.cells[i]?.classList.add('numberCell')
        }
      }
      const wrapper = el("div", "", "tableScroll");
      table.replaceWith(wrapper);
      wrapper.append(table);
      const copy=copyButton("复制表格",Array.from(table.rows,row=>Array.from(row.cells,c=>c.textContent).join("\t")).join("\n"),report)
      copy.classList.add("tableCopy")
      wrapper.prepend(copy)
    }
    for (const pre of node.querySelectorAll("pre")) {
      const text = pre.textContent;
      const bar = el("div", "", "codeBar");
      const actions = el("div", "", "codeBarActions");
      const wrapBtn = el("button", "换行", "codeWrapBtn");
      wrapBtn.type = "button";
      wrapBtn.title = "切换为自动换行";
      wrapBtn.setAttribute("aria-pressed", "false");
      wrapBtn.onclick = () => {
        const wrapped = pre.classList.toggle("wrapped");
        wrapBtn.setAttribute("aria-pressed", String(wrapped));
        wrapBtn.title = wrapped ? "切换为横向滚动" : "切换为自动换行";
      };
      actions.append(wrapBtn, copyButton("复制代码", text, report));
      const code=pre.querySelector("code")
      const language=code?.className.match(/language-([\w+-]+)/)?.[1]||""
      const plain=!!code&&isTextBlock(language,text)
      bar.append(el("span",language||(plain?"TXT":"代码")),actions)
      if(plain)textBlock(pre,actions,wrapBtn,text,report)
      pre.prepend(bar);
      if(!streaming&&pre.querySelector("code.language-mermaid")){
        import("/media.js").then(m=>m.diagram(pre,text,bar,report)).catch(report)
      }
    }
    return node;
  }
  function appendProcess(line, blocks, live) {
    if (!blocks.length) return;
    const timeline = el("div", "", "processTimeline");
    const cutoff = !live && blocks.length > 4 ? blocks.length - 2 : 0;
    const earlier = el("details", "", "earlierProcess");
    if (cutoff) {
      const head = el("summary", "查看早期执行记录");
      head.append(icon("right", 13));
      earlier.append(head);
      timeline.append(earlier);
    }
    for (const [index, block] of blocks.entries()) {
      const host = index < cutoff ? earlier : timeline;
      if (block.note) {
        const note = prose(block.note);
        note.classList.add("processNote");
        host.append(note);
      }
      if (block.tools.length) host.append(activityList(el,block.tools, live));
    }
    line.append(timeline);
  }
  function actions(node, text, run, target, turn) {
    const row = el("div", "", "answerActions");
    row.append(copyButton("复制回答", text, report));
    if (replyTools) {
      row.append(
        iconButton("fork", "Fork 换模型重跑一版", e => replyTools.fork(e.currentTarget, run)),
        handoffButton(excerpt=>replyTools.cite({text:excerpt||text,turn})),
      );
      if (turn?.canRewind && replyTools.rewind) {
        const rw = document.createElement("button");
        rw.type = "button";
        rw.className = "turnRewindBtn";
        rw.title = `将隔离工作区恢复到第 ${turn.snapshotIndex + 1} 轮结束时的文件快照`;
        rw.textContent = "回退到此轮";
        rw.onclick = () => replyTools.rewind(turn);
        row.append(rw);
      }
      row.append(actionMenu("更多", [["terminal", "运行日志", replyTools.logs]], report));
      appendTime(el,row,turn?.end||turn?.time)
    }
    return row;
  }
  function selectionTools(body, node, run, ask, resolve) {
    body.onmouseup = body.onkeyup = () => {
      if (resolve) ({ node, run, ask } = resolve());
      const selection = getSelection();
      if (
        !selection.rangeCount ||
        selection.isCollapsed ||
        !body.contains(selection.anchorNode) ||
        !body.contains(selection.focusNode)
      )
        return;
      const text = selection.toString().trim();
      if (!text) return;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      const bar = el("div", "", "selectionTools");
      bar.popover = "auto";
      if (!resolve && run?.canFollowUp) {
        const panel = body.closest("#panel");
        if (panel?.flow?.insert) ask = value => panel.flow.insert("「" + value + "」");
      }
      bar.append(copyButton("复制所选内容", text, report));
      if (ask) bar.append(btn(node ? "追问" : "带入输入框", () => ask(text)));
      if (node) bar.append(btn("保存到项目资料", () => workTools(node, "record", run, text)));
      bar.onpointerdown = (e) => e.preventDefault();
      bar.onclick = () => bar.hidePopover();
      bar.ontoggle = (e) => {
        if (e.newState === "closed") bar.remove();
      };
      body.after(bar);
      bar.showPopover();
      bar.style.left =
        Math.max(8, Math.min(rect.left, innerWidth - bar.offsetWidth - 8)) +
        "px";
      bar.style.top = Math.max(6, rect.top - bar.offsetHeight - 6) + "px";
    };
  }
  function streamBody(body, text) {
    reconcileProse(body, text, tail => prose(tail, preview, true))
  }
  function paint(target, r, nodes, active, failed, hint) {
    const turns = r.turns.filter(t => r.steps === 1 || t.index === r.index);
    const relevant = !r.singleStage && r.stages[r.index]?.review ? r.turns : turns;
    const key = JSON.stringify([
      active, r.interactive, r.singleStage, r.verification, r.stages[r.index]?.review ? r.stages.map(s=>s.result) : r.stages[r.index]?.result,
      relevant.map(({ partial, ...rest }) => rest),
      r.status,
      r.index,
      r.result,
      hint,
      nodes.map((n) => n?.title),
    ]);
    const delta =
      active && r.turns.findLast((t) => t.index === r.index)?.partial;
    const same = target.key === key;
    if (same && target.delta === delta) return false;
    target.delta = delta;
    if (same && delta && target.live?.isConnected) {
      streamBody(target.live,delta);
      return true;
    }
    target.live = null;
    const toggles = new Map(
      [...target.querySelectorAll("details")].map((x, i) => [i, x.open]),
    );
    const keep = target.index === r.index && target.firstTurn === turns[0]?.time;
    target.firstTurn = turns[0]?.time;
    target.index = r.index;
    target.key = key;
    target.replaceChildren();

    if (!turns.length) turns.push({ index: r.index, agent: r.agent });
    for (const [i, t] of turns.entries()) {
      const last = i === turns.length - 1,
        live = active && last;
      if (t.kind === "rewind") {
        const info = t.rewindInfo || {};
        const div = el("div", "", "compactionDivider rewindDivider");
        div.append(
          el(
            "span",
            `已回退隔离工作区至第 ${info.toTurn || "?"} 轮快照` +
              (info.fileCount != null ? ` · 当前改动 ${info.fileCount} 个文件` : ""),
          ),
        );
        target.append(div);
        continue;
      }
      if (t.kind === "compaction") {
        const info = t.compactInfo || {};
        const fmtK = (n) =>
          n >= 1000000
            ? (n / 1000000).toFixed(1) + "M"
            : n >= 1000
              ? (n >= 10000 ? Math.round(n / 1000) : (n / 1000).toFixed(1).replace(/\.0$/, "")) + "K"
              : String(n);
        const savedSuffix =
          info.beforeTokens && info.afterTokens && info.beforeTokens > info.afterTokens
            ? ` · ${fmtK(info.beforeTokens)} → 约 ${fmtK(info.afterTokens)}（省 ${Math.round(((info.beforeTokens - info.afterTokens) * 100) / info.beforeTokens)}%）`
            : info.beforeTokens
              ? ` · 压缩前 ${fmtK(info.beforeTokens)}`
              : info.afterTokens
                ? ` · 摘要约 ${fmtK(info.afterTokens)}`
                : "";
        let label = "已压缩上下文" + savedSuffix;
        if (info.mode === "switch") {
          const toName =
            formatModelName(info.toModel) || agentLabel(info.toAgent || t.agent);
          const fromName = formatModelName(info.fromModel) || agentLabel(info.fromAgent);
          if (info.fromAgent !== info.toAgent || info.fromModel !== info.toModel)
            label = `已压缩上下文 · 切换模型 ${fromName} → ${toName}` + savedSuffix;
        } else if (info.mode === "auto-native") {
          label =
            "已自动压缩上下文" +
            (info.beforeTokens ? ` · 压缩前 ${fmtK(info.beforeTokens)}` : "");
        } else if (info.mode === "auto-handoff") {
          label = "已自动交接压缩上下文" + savedSuffix;
        }
        const wrap = el("div", "", "compactionWrap");
        const div = el("div", "", "compactionDivider");
        div.append(el("span", label));
        wrap.append(div);
        if (info.summaryPreview) {
          const details = el("details", "", "compactionDetails");
          details.append(
            el("summary", "查看带入下一轮的摘要"),
            el("pre", info.summaryPreview, "compactionPreview"),
          );
          wrap.append(details);
        }
        target.append(wrap);
        continue;
      }
      if (
        !last &&
        !t.user &&
        !t.modelSwitch && !t.failover && !t.adjustment &&
        !t.reply &&
        !t.partial &&
        !t.notes?.length &&
        !t.activities?.length &&
        !t.queue?.length
      )
        continue;
      const line = el("section");
      if(t.adjustment&&!t.modelSwitch){
        const {kind,reason,tasks}=t.adjustment
        const detail=el('details','','modelSwitch')
        const heading=el('summary','','switchCaption')
        heading.append(el('span',kind),icon('down',13))
        const body=el('div','','switchProgress')
        body.append(el('strong','原因'),el('span',reason))
        const items=tasks?.filter(v=>v!==reason)
        if(items?.length)body.append(el('strong','调整'),el('span',items.join('\n')))
        detail.append(heading,body)
        line.append(detail)
      }
      if(t.modelSwitch||t.failover){
        const change=t.modelSwitch
        const label=side=>{
          const endpoint=change?.[side]
          if(!endpoint)return t.failover[side]
          const name=agentLabel(endpoint.agent)
          return endpoint.model?(change.from.agent===change.to.agent?'':name+' · ')+formatModelName(endpoint.model)+(endpoint.effort?' · '+endpoint.effort:''):name
        }
        const message=(t.failover?'额度不足，自动接力':t.adjustment?'自动升级模型':'手动切换模型')+' · '+label('from')+' → '+label('to')
        const progress=t.failover?.progress || (t.adjustment?{current:t.adjustment.reason}:null)
        const divider=el(progress?'details':'div','','modelSwitch')
        const heading=el(progress?'summary':'div','','switchCaption')
        heading.append(el('span',message))
        heading.title=message
        if(progress)heading.append(icon('down',13))
        divider.append(heading)
        if(progress){
          const body=el('div','','switchProgress')
          for(const [key,items] of [['当前步骤',[progress.current]],['用户补充',progress.requests],
            ['涉及文件',progress.files],['已有决策',progress.decisions],
            ['历史检查',progress.checks?.map(([cmd,status])=>cmd+' · '+status)],['待核实',progress.remaining]]){
            if(items?.length)body.append(el('strong',key),el('span',items.join('\n')))
          }
          divider.append(body)
        }
        line.append(divider)
      }
      if (t.user) line.append(sentMessage(el,report,t.user,t.time,turns[i-1]?.end||turns[i-1]?.time))
      const actor = el("div", "", "actor");
      actor.append(mark(t.agent), el("strong", agentLabel(t.agent)));
      if (
        r.stages.some((s) => s.agent !== t.agent) ||
        (i > 0 && turns[i - 1].agent !== t.agent)
      )
        line.append(actor);
      const text = t.partial || (!live && (t.reply || (last ? r.stages[t.index]?.result : "")));
      const blocks = i === 0 && !r.singleStage && r.steps > 1 && r.stages[t.index]?.review
        ? r.turns.filter(other => other.index < t.index && !r.stages[other.index]?.review)
            .flatMap(previous => segments(previous, false))
        : [];
      blocks.push(...segments(t, live));
      appendProcess(line, compactSegments(blocks), live);
      const verdictOnly = !live && r.verification && r.stages[t.index]?.review &&
        /^\s*VERDICT:\s*PASS\s*$/i.test(text);
      if (verdictOnly) {
        const index = r.stages.findLastIndex(s => !s.review && s.result);
        if (index >= 0) {
          const result = r.stages[index].result;
          const body = prose(result);
          line.append(body, actions(nodes[index], result, r, target));
          selectionTools(body, nodes[index], r);
        }
      } else if (text) {
        const body = prose(text,preview,live);
        line.append(body);
        if (live && t.partial) target.live = body;
        if (!live) selectionTools(body, nodes[t.index], r);
        if (!live) line.append(actions(nodes[t.index], text, r, target, t));
      }
      if (!live && last && !text && !failed && !t.activities?.length)
        line.append(
          el(
            "p",
            r.quotaWait ? "已保存当前进度" : r.status === "interrupted" ? "已暂停" : "本轮未返回文字回复",
            "meta",
          ),
        );
      if (live && r.status !== "needs_approval" && !r.interactive) {
        const busy = t.activities?.some(a => a.status === "running");
        const label = busy ? "正在执行…" : t.thinking ? "正在思考…" : text ? "正在生成…" : "等待模型响应…";
        const indicator = waiting(el,label);
        if(!busy||!line.querySelector(".toolList,.toolItem"))line.append(indicator);
      }
      if (last && failed) line.append(el("p", hint, "flowAlert"));
      if (t.queue?.length)
        line.append(
          el(
            "div",
            (live ? "排队中" : "未发送") + " · " + t.queue.join("\n"),
            "userNote",
          ),
        );
      target.append(line);
    }
    if (keep && target.wasActive === active)
      target.querySelectorAll("details").forEach((x, i) => {
        if (toggles.has(i)) x.open = toggles.get(i);
      });
    target.wasActive = active;
    return true;
  }
  return { paint, prose, actions, selectionTools, preview };
}
export function enableResize(aside, summary=false) {
  const key=()=>summary?(['tasks','hubTasks'].includes(aside.dataset.sideTab)?'fugue.taskWidth':'fugue.summaryWidth'):'fugue.flowWidth'
  const bar = document.createElement("div");
  bar.className = "flowHandle";
  bar.setAttribute("role", "separator");
  bar.setAttribute("aria-label", summary?"调整摘要面板宽度":"调整分屏宽度");
  bar.setAttribute("aria-orientation", "vertical");
  bar.tabIndex = 0;
  aside.prepend(bar);
  function size(width) {
    const shell = document.querySelector("#shell");
    const left = shell?.classList.contains("sidebarClosed") ? 0 : document.querySelector("#sidebar")?.offsetWidth || 0;
    const maxW = innerWidth >= 980 ? Math.max(320, innerWidth - left - 380) : innerWidth;
    bar.setAttribute("aria-valuemin", "320");
    bar.setAttribute("aria-valuemax", maxW);
    const value = Math.round(Math.max(320, Math.min(width, maxW)));
    document.documentElement.style.setProperty(summary?"--summary-width":"--flow-width", value + "px");
    bar.setAttribute("aria-valuenow", value);
  }
  let currentKey
  const restore=()=>{
    if(currentKey===key())return
    currentKey=key()
    size(+localStorage.getItem(currentKey)||(summary||currentKey==='fugue.taskWidth'?340:460))
  }
  restore()
  if(summary)new MutationObserver(restore).observe(aside,{attributes:true,attributeFilter:['data-side-tab']})
  const save = () =>
    localStorage.setItem(key(), bar.getAttribute("aria-valuenow"));
  bar.onpointerdown = (e) => {
    if(!summary&&aside.classList.contains('reviewExpanded'))document.querySelector('#expandReview')?.click()
    bar.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  bar.onpointermove = (e) => {
    if (bar.hasPointerCapture(e.pointerId)) size(innerWidth - e.clientX);
  };
  bar.onlostpointercapture = save;
  bar.onkeydown = (e) => {
    if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
      size(aside.offsetWidth + (e.key === "ArrowLeft" ? 20 : -20));
      save();
    }
  };
  bar.ondblclick = () => {
    size(520);
    save();
  };
}
