import { summarize, describe, segments, compactSegments } from "/timeline.js";
import { actionMenu, icon, copyButton, iconButton } from "/ui.js";
import { agentLabel, formatModelName, mark } from "/agents.js";

let markdown;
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
    const decoded = decodeURIComponent(href.split("#")[0]);
    const lineMatch = /:(\d+)(?::\d+)?$/.exec(decoded);
    const line = lineMatch ? Number(lineMatch[1]) : null;
    const path = decoded.replace(/:\d+(?::\d+)?$/, "");
    return openDocument(path, id, project, line);
  }
  function cleanWorktreePaths(text) {
    return String(text || '')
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
    const localMedia=openFn===preview&&!/^https?:/i.test(target)&&/\.(pdf|png|jpe?g|gif|webp)$/i.test(target)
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
        if(file.pdf){
          box.classList.add('pdfView')
          await media.pdf(box,file.pdf)
        }else{
          const image=new Image()
          image.src=file.src
          image.alt=file.path
          image.onclick=()=>media.zoom(image.src,file.path)
          box.append(image)
        }
        b.inline=box
        b.setAttribute('aria-expanded','true')
      }catch(e){box.remove();throw e}finally{b.disabled=false}
    }, "fileLink", target);
    if (!/^https?:\/\//i.test(target)) b.append(icon("document",16));
    b.dataset.target=target
    b.append(el("span", label, "fileLinkText"));
    return b;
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
    for (const a of node.querySelectorAll("a")) {
      const url = a.getAttribute("href") || "";
      a.removeAttribute("href");
      a.replaceWith(makeFileLink(a.textContent, url, open));
    }
    for (const code of node.querySelectorAll(":not(pre)>code")) {
      const name = code.textContent;
      if (/^[^\s<>|]+\.[\w]{1,8}(?::\d+)?$/.test(name))
        code.replaceWith(makeFileLink(name, name, open));
    }
    for (const table of node.querySelectorAll("table")) {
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
      bar.append(
        el(
          "span",
          pre
            .querySelector("code")
            ?.className.match(/language-([\w+-]+)/)?.[1] || "代码",
        ),
        copyButton("复制代码", text, report),
      );
      pre.prepend(bar);
      if(!streaming&&pre.querySelector("code.language-mermaid")){
        import("/media.js").then(m=>m.diagram(pre,text,bar,report)).catch(report)
      }
    }
    return node;
  }
  function tools(list, live) {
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
      if (block.tools.length) host.append(tools(block.tools, live));
    }
    line.append(timeline);
  }
  function actions(node, text, run, target, turn) {
    const row = el("div", "", "answerActions");
    row.append(copyButton("复制回答", text, report));
    if (replyTools) {
      row.append(
        iconButton("fork", "Fork 换模型重跑一版", e => replyTools.fork(e.currentTarget, run)),
        iconButton("cite", "交接新任务", replyTools.cite),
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
      row.append(actionMenu("更多", [["terminal", "查看原始日志", replyTools.logs]], report));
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
    // Commit only plain, closed paragraphs. Lists, fences and reference links
    // can change earlier markdown, so reconcile those as a single tail.
    let prefix = body.committed || ""
    if (!text.startsWith(prefix) || /^ {0,3}\[.+?\]:/m.test(text)) prefix = ""
    let tail = text.slice(prefix.length)
    const split = tail.lastIndexOf("\n\n")
    const safe = split > 0 && tail.slice(0,split).split("\n\n").every(
      part => /^[\p{L}][\p{L}\p{N} ，。、！？；：,.:!?]*$/u.test(part)
    )
    const next = prose(tail,preview,true)
    let cursor = prefix ? body.boundary?.nextSibling : body.firstChild
    for (const node of [...next.childNodes]) {
      if (cursor?.isEqualNode(node)) cursor=cursor.nextSibling
      else {
        body.insertBefore(node,cursor)
        if(cursor){const old=cursor;cursor=old.nextSibling;old.remove()}
      }
    }
    while(cursor){const old=cursor;cursor=old.nextSibling;old.remove()}
    if (!prefix) {body.committed="";body.boundary=null}
    if(safe && tail.slice(split+2).trim() && body.lastElementChild?.previousElementSibling &&
        !tail.slice(split+2).includes("\n") && body.lastElementChild.matches("p")) {
      body.committed=prefix+tail.slice(0,split+2)
      body.boundary=body.lastElementChild.previousElementSibling
    }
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
          return endpoint.model?(change.from.agent===change.to.agent?'':name+' · ')+formatModelName(endpoint.model):name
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
      if (t.user) {
        const row=el("div","","sentMessage"), actions=el("div","","sentActions")
        actions.append(copyButton("复制消息",t.user,report))
        const date=new Date(t.time)
        if(t.time && Number.isFinite(+date)){
          const clock=el("time",date.toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hour12:false}))
          clock.dateTime=date.toISOString()
          clock.title=date.toLocaleString("zh-CN",{hour12:false})
          clock.tabIndex=0
          clock.setAttribute("aria-label",clock.title)
          actions.append(clock)
        }
        row.append(el("div",t.user,"userNote"),actions)
        line.append(row)
      }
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
        const label = busy ? "正在执行…" : text ? "正在生成…" : "正在思考…";
        const indicator = el("span", label, "waitingThought");
        indicator.setAttribute("role", "status");
        if(!busy||!line.querySelector(".toolList,.toolItem"))line.append(indicator);
      }
      if (last && failed) line.append(el("p", hint, "flowAlert"));
      if(last&&!active&&!r.singleStage&&['review_ready','blocked','merged','completed'].includes(r.status)){
        const audit=r.verification?.process, layout=r.verification?.visual
        const usage=r.report?.phaseUsage||r.report?.observedUsage||[]
        if(audit?.names.length||layout||['unsupported','existence'].includes(r.report?.localCoverage)||usage.length||r.report?.avoidedPromptTokens||r.report?.localChecks?.length||r.report?.adjustments?.length){
          const detail=el('details','','planRationale')
          const title=el('summary','验收详情')
          title.append(icon('down',13))
          detail.append(title)
          if(audit?.names.length)detail.append(el('p','已核对 '+audit.commands+' 条命令记录。无法证明全程未进行以下操作：'+audit.names.join('、')))
          if(r.report?.localCoverage==='unsupported')detail.append(el('p','本地规则未覆盖该数据格式，需另行核对内容'))
          if(r.report?.localCoverage==='existence')detail.append(el('p','仅核对了交付文件是否存在'))
          for(const c of r.report?.localChecks||[])detail.append(el('p',c.label+' · '+(c.ok?'通过':'未通过')))
          for(const change of r.report?.adjustments||[])detail.append(el('p',[change.kind,change.reason,...change.tasks].join(' · ')))
          if(layout?.manual)detail.append(el('p',layout.manual))
          for(const shot of r.layoutShots||[]){
            const row=el('details')
            const item=layout?.results?.find(x=>x.width===shot.width)
            row.append(el('summary',shot.width+' px · '+(item?.ok?'布局检查通过':'需核实布局')))
            const img=el('img')
            img.alt='验收截图 '+shot.width+'px'
            img.loading='lazy'
            img.style.maxWidth='100%'
            img.src=shot.url
            row.append(img)
            detail.append(row)
          }
          for(const u of usage)detail.append(el('p',[({analysis:'分析',work:'执行',plan:'规划',review:'复核',mixed:'跨阶段合计'})[u.phase],u.group||agentLabel(u.agent)].filter(Boolean).join(' · ')+' · 观测扣减 '+Object.entries(u.windows)
            .map(([k,v])=>(k==='weekly'?'每周':'5H')+' '+v.points.toFixed(2)+' 个百分点（'+v.samples+' 次采样'+(v.calls>v.samples?'，覆盖 '+v.calls+' 次调用':'')+'）').join(' · ')))
          if(r.report?.avoidedPromptTokens)detail.append(el('p','续轮提示词估计减少 '+r.report.avoidedPromptTokens+' Token'))
          line.append(detail)
        }
      }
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
export function enableResize(aside) {
  const bar = document.createElement("div");
  bar.className = "flowHandle";
  bar.setAttribute("role", "separator");
  bar.setAttribute("aria-label", "调整任务面板宽度");
  bar.setAttribute("aria-orientation", "vertical");
  bar.tabIndex = 0;
  aside.prepend(bar);
  function size(width) {
    const maxW = Math.max(760, Math.round(innerWidth * 0.72));
    const value = Math.round(Math.max(320, Math.min(width, maxW)));
    document.documentElement.style.setProperty("--flow-width", value + "px");
    bar.setAttribute("aria-valuenow", value);
  }
  size(+localStorage.getItem("fugue.flowWidth") || 460);
  const save = () =>
    localStorage.setItem("fugue.flowWidth", bar.getAttribute("aria-valuenow"));
  bar.onpointerdown = (e) => {
    aside.classList.remove("reviewExpanded");
    document.querySelector("#expandReview")?.setAttribute("aria-pressed", "false");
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
