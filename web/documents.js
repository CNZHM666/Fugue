import {fileIcon} from "/file-icons.js"
import { icon } from "/ui.js";
import { matchesAction } from "/shortcuts.js";

export function documents({
  el,
  btn,
  api,
  modal,
  report,
  project,
  current,
  reader,
  context,
  compose,
  addRef,
  activate,
  onOpenFile,
  onShowTree,
  getBindings,
}) {
  const aside = document.querySelector("aside"),
    filesPane = aside.querySelector("#sideFilesPane"),
    strip = el("div", "", "docStrip"),
    page = el("div", "", "docPage"),
    tabs = [];
  strip.setAttribute("role", "navigation");
  strip.setAttribute("aria-label", "打开的文档");
  const split=el("div","","readerSplit"), divider=el("div","","readerDivider")
  const tabsBar=el("div","","docTabsBar")
  const menu=el("div","","uiPopup docTabsMenu")
  menu.popover="auto"
  const allFiles=btn("",()=>menu.togglePopover(),"iconButton docTabList","所有打开的文件")
  allFiles.setAttribute("aria-label",allFiles.title)
  allFiles.setAttribute("aria-haspopup","true")
  allFiles.append(icon("down",15))
  allFiles.hidden=true
  tabsBar.append(strip,allFiles,menu)
  filesPane.before(tabsBar,split)
  function choose(t){
    menu.hidePopover()
    if(t!==active)select(t)
    else epoch++
    strip.querySelector(".chosen button")?.focus()
  }
  function reveal(){
    const item=strip.querySelector(".chosen")
    if(!item)return
    const left=item.getBoundingClientRect().left-strip.getBoundingClientRect().left
    if(left<0)strip.scrollLeft+=left-8
    else if(left+item.offsetWidth>strip.clientWidth)strip.scrollLeft+=left+item.offsetWidth-strip.clientWidth+8
  }
  function fitTabs(){
    if(!tabsBar.clientWidth)return
    const overflow=tabs.length*130+12>tabsBar.clientWidth
    allFiles.hidden=!overflow
    const count=Math.max(1,Math.floor((strip.clientWidth-12)/130))
    strip.style.setProperty("--tabSize",overflow?Math.floor((strip.clientWidth-12)/count)-4+"px":"auto")
    tabsBar.classList.toggle("crowded",overflow)
    if(!overflow)menu.hidePopover()
    reveal()
  }
  new ResizeObserver(fitTabs).observe(tabsBar)
  menu.onbeforetoggle=e=>{
    allFiles.setAttribute("aria-expanded",String(e.newState==="open"))
    if(e.newState!=="open")return
    const rect=allFiles.getBoundingClientRect()
    menu.style.right=innerWidth-rect.right+"px"
    menu.style.top=rect.bottom+5+"px"
    menu.replaceChildren()
    for(const t of tabs){
      const item=btn("",()=>choose(t),"",t.area+" · "+t.path)
      item.setAttribute("aria-current",String(t===active))
      item.append(fileIcon(t.path),el("span",t.path))
      if(t===active)item.append(icon("check",14))
      menu.append(item)
    }
  }
  menu.ontoggle=e=>{if(e.newState==="open")menu.querySelector("[aria-current=true]")?.focus()}
  tabsBar.onkeydown=e=>{
    const index=tabs.indexOf(active)
    const popup=menu.matches(":popover-open")
    const pos=popup?[...menu.children].indexOf(e.target):index
    const next=({Home:0,End:tabs.length-1,...(popup?{ArrowUp:pos-1,ArrowDown:pos+1}:{ArrowLeft:pos-1,ArrowRight:pos+1})})[e.key]
    if(!Number.isInteger(next))return
    e.preventDefault()
    const i=(next+tabs.length)%tabs.length
    if(popup)menu.children[i].focus()
    else choose(tabs[i])
  }
  split.append(page,divider,filesPane)
  const positions=new Map()
  let treeId=null,railWidth=Number(localStorage.readerWidth)||204
  const treeButton=btn("",()=>{
    localStorage.readerHidden=String(localStorage.readerHidden!=="true")
    layout()
  },"docTreeToggle iconButton","文件树")
  treeButton.append(icon("tree",16))
  treeButton.setAttribute("aria-label","文件树")
  divider.tabIndex=0
  divider.setAttribute("role","separator")
  divider.setAttribute("aria-label","调整文件树宽度")
  divider.setAttribute("aria-orientation","vertical")
  divider.title="拖动调整宽度，双击恢复默认"
  const bounds=()=>Math.max(124,Math.min(420,split.clientWidth-192,Math.floor(split.clientWidth*.52)))
  function layout(){
    const visible=!active||localStorage.readerHidden!=="true"
    treeButton.hidden=!active
    treeButton.setAttribute("aria-expanded",String(visible))
    split.classList.toggle("rail",visible)
    const width=Math.max(124,Math.min(railWidth,bounds()))
    split.style.setProperty("--rail",width+"px")
    divider.setAttribute("aria-valuenow",width)
    divider.setAttribute("aria-valuemin","124")
    divider.setAttribute("aria-valuemax",bounds())
  }
  new ResizeObserver(layout).observe(split)
  function resize(value){
    railWidth=Math.max(124,Math.min(bounds(),Math.round(value)))
    layout()
  }
  let origin
  divider.onpointerdown=e=>{
    if(e.button!==0)return
    e.preventDefault()
    origin=e.clientX+filesPane.offsetWidth
    divider.setPointerCapture(e.pointerId)
  }
  divider.onpointermove=e=>{if(divider.hasPointerCapture(e.pointerId))resize(origin-e.clientX)}
  divider.onlostpointercapture=()=>localStorage.readerWidth=railWidth
  divider.ondblclick=()=>{railWidth=204;localStorage.readerWidth=railWidth;layout()}
  divider.onkeydown=e=>{
    if(!["ArrowLeft","ArrowRight"].includes(e.key))return
    e.preventDefault()
    resize(filesPane.offsetWidth+(e.key==="ArrowLeft"?12:-12))
    localStorage.readerWidth=railWidth
  }
  const remember=t=>{
    if(!t)return
    const scroller=t.editor?.view.scrollDOM
    t.top=scroller?scroller.scrollTop:page.scrollTop
    positions.set(t.key,t.top)
  }
  function markFile(){
    for(const row of tree.querySelectorAll(".treeFile"))
      row.classList.toggle("current",row.dataset.path===active?.path)
    if(!active||tree.querySelector("input")?.value)return
    for(const dir of tree.querySelectorAll("details")){
      const prefix=dir.firstChild.title
      if(prefix&&active.path.startsWith(prefix))dir.open=true
    }
    tree.querySelector(".treeFile.current:not(.fileScope:first-child *)")?.scrollIntoView({block:"nearest"})
  }
  new MutationObserver(()=>{for(const t of tabs)t.editor?.theme()}).observe(document.documentElement,{attributes:true,attributeFilter:["class","data-theme","style"]})

  aside.querySelector("#expandReview").before(treeButton)
  let active = null,
    epoch = 0,
    standalone = false;
  function select(tab) {
    epoch++
    remember(active)
    active = tab
    layout()
    if(tab && (owner!==project()||treeId!==tab.id))showFiles()
    else markFile()
    aside.querySelector(".docSource")?.remove()
    if(tab?.toggle)treeButton.before(tab.toggle)
    aside.classList.toggle("reading", !!tab);
    menu.hidePopover()
    strip.replaceChildren();
    page.replaceChildren();
    if (!tabs.length) return;
    for (const t of tabs) {

      const item = el("div", "", t === tab ? "chosen" : "");
      const b = btn(
        t.path.split("/").pop(),
        () => {
          choose(t);
        },
        "",
        t.area + " · " + t.path,
      );
      const label=b.textContent, dot=label.lastIndexOf(".")
      b.replaceChildren(fileIcon(t.path),el("span",dot>0?label.slice(0,dot):label))
      if(dot>0)b.append(el("small",label.slice(dot)))
      b.onauxclick = (e) => {
        if (e.button === 1) close(t);
      };
      const x = btn("", () => close(t), "docX", "关闭 " + t.path);
      x.setAttribute("aria-label", x.title);
      x.append(icon("close", 14));
      item.append(b, x);
      strip.append(item);
    }
    fitTabs()
    if (tab) {
      page.append(tab.view);
      tab.view.querySelector('.pdfView')?.loadPdf?.()
      page.scrollTop = tab.top || 0
      if(tab.editor){
        tab.editor.view.requestMeasure()
        tab.editor.view.scrollDOM.scrollTop=tab.top||0
      }
      onOpenFile?.();
    }
  }
  function task() {
    epoch++;
    standalone = false;
    select(null);
  }
  function reset() {
    for(const t of tabs)t.editor?.view.destroy()
    tabs.length = 0
    positions.clear()
    task();
  }
  function close(t) {
    const i = tabs.indexOf(t);
    if (i < 0) return;
    tabs.splice(i, 1);
    t.editor?.view.destroy()
    if (!tabs.length) {
      if (onShowTree) return onShowTree();
      if (standalone) return document.querySelector("#close").click();
    }
    select(t === active ? tabs[i] || tabs[i - 1] || null : active);
  }
  async function open(path, id = current(), root = project(), line = null, refreshed=null) {
    if (root !== project()) return;
    const seq = ++epoch;
    const existing=tabs.find(t=>t.path===path&&t.id===id)
    if(existing&&!refreshed){
      select(existing)
      if(line)existing.editor?.jump(line)
      return
    }
    const file = refreshed || await api("preview", { root, id, path });
    if (seq !== epoch || root !== project()) return;
    onOpenFile?.();
    if (aside.hidden || !aside.classList.contains("reviewWide")) {
      standalone = true;
      aside.hidden = false;
      aside.classList.add("reviewWide");
      document.querySelector("#expandReview").hidden = false;
    }
    const prior = tabs.find(
      (t) => t.path === file.path && t.id === id && t.area === file.area,
    );
    remember(active)
    const key=JSON.stringify([root,id,file.path,file.area])
    const order=prior?tabs.indexOf(prior):tabs.length
    if (prior) {
      prior.editor?.view.destroy()
      tabs.splice(tabs.indexOf(prior), 1);
    }
    const view = el("article", "", "docView");
    const t = {
      id,
      path: file.path,
      area: file.area,
      view,
      source:prior?.source,
      key,stamp:file.stamp,top:positions.get(key),
    };

    const flow = reader();
    const ext = file.path.split(".").pop().toLowerCase();
    const raw = () => {
      const holder=el("div","","docCode")
      import("/reader-kit.js").then(({readCode})=>{
        if(!tabs.includes(t)||!view.contains(holder))return
        const editor=t.editor=readCode(holder,file.path,file.text)
        editor.view.scrollDOM.scrollTop=t.top||0
        if(line)editor.jump(line)
      }).catch(e=>{holder.textContent=file.text;report(e)})
      return holder
    }
    let body;
    if(file.binary){
      body=el("div","","binaryInfo")
      body.append(fileIcon(file.path),el("strong",file.path.split("/").pop()),el("small",file.size.toLocaleString()+" 字节"))
      if(window.fugueDesktop?.showFile)body.append(btn("打开所在位置",()=>window.fugueDesktop.showFile(root,file.area==="项目"?null:id,file.path).catch(report)))
    }else if(ext==="txt"&&!/(^|\/)requirements[^/]*\.txt$/i.test(file.path)){
      body=el("div",file.text,"plainDoc")
    }else if(file.pdf){
      body=el("div","","pdfView")
      body.loadPdf=()=>import("/media.js").then(m=>m.pdf(body,file.pdf)).catch(report)
    }else if (file.src) {
      body = el("img");
      body.src = file.src;
      body.alt = file.path;
      body.className="docImage"
      body.onclick=()=>import("/media.js").then(m=>m.zoom(body.src,file.path))
    } else if (/^(md|markdown|mdx)$/.test(ext)) {
      body = flow.prose(file.text, (href) => {
        if (/^https?:\/\//i.test(href)) return flow.preview(href);
        const p = decodeURIComponent(href.split("#")[0]).replace(
          /:\d+(?::\d+)?$/,
          "",
        );
        if (!p) return;
        return open(
          /^(\/|[a-z]:)/i.test(p)
            ? p
            : file.path.slice(0, file.path.lastIndexOf("/") + 1) + p,
          id,
          root,
        );
      });
    } else if (/^html?$/.test(ext)) {
      const frame = el("iframe");
      frame.title = file.path;
      frame.setAttribute("sandbox", "");
      const template = el("template");
      template.innerHTML = file.text;
      template.content
        .querySelectorAll("meta,link,base,script,iframe,object,embed,form")
        .forEach((n) => n.remove());
      template.content
        .querySelectorAll("[href]")
        .forEach((n) => n.removeAttribute("href"));
      frame.srcdoc =
        "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none';style-src 'unsafe-inline'; img-src data:\">" +
        template.innerHTML;
      body = frame;
      const toggle = btn(
        "",
        () => {
          const next = body === frame ? raw() : frame;
          toggle.title = next === frame ? "源码" : "预览";
          toggle.setAttribute("aria-label", toggle.title)
          toggle.replaceChildren(icon(next===frame?"terminal":"eye",16))
          if(next===frame){t.editor?.view.destroy();t.editor=null}
          t.source=next!==frame
          body.replaceWith(next);
          body = next;
        },
        "docSource","源码"
      );
      toggle.setAttribute("aria-label",toggle.title)
      toggle.append(icon("terminal",16))
      t.toggle=toggle
      if(t.source)toggle.click()
    } else body = raw();
    view.append(body);
    if (file.text) {
      flow.selectionTools(view, null, null, null, () => {
        const ctx = current() && context();
        const run = { ...ctx?.run, document: file.path };
        return {
          node: ctx?.node,
          run,
          ask: (text) => {
            const quote =
              "引用 " + file.path + " · " + file.area + "\n" + text + "\n";
            if (
              ctx?.node &&
              !panel.querySelector(".drawerFollowup")?.hidden &&
              !panel.querySelector(".followupInput")?.hidden
            ) {
              task();
              ctx.insert(quote);
            } else compose(quote);
          },
        };
      });
    }
    tabs.splice(order,0,t)
    select(t)
  }
  let checking=false
  setInterval(async()=>{
    const t=active
    if(checking||!t||document.hidden||!t.view.getClientRects().length||!t.stamp||t.view.querySelector(".cm-panel,.binaryInfo"))return
    checking=true
    const seq=epoch,root=project()
    try{
      const data=await api("preview",{root,id:t.id,path:t.path,stamp:t.stamp,area:t.area})
      if(!data.unchanged&&data.area===t.area&&active===t&&epoch===seq&&root===project())await open(t.path,t.id,root,null,data)
    }catch{/* Keep the last readable version during atomic saves. */}
    finally{checking=false}
  },5000)
  async function search(id = null) {
    const root = project(),
      seq = ++epoch;
    if (!root) return;
    const { files, area } = await api("references", { root, id });
    if (seq !== epoch || root !== project()) return;
    const input = el("input"),
      list = el("div", "", "refList");
    input.placeholder = "输入文件名或路径";
    input.oninput = () => {
      const hits = files
        .filter((p) =>
          p.toLowerCase().includes(input.value.trim().toLowerCase()),
        )
        .slice(0, 80);
      list.replaceChildren(
        ...hits.map((p) =>
          btn(p, async () => {
            document.querySelector("dialog").close();
            activate();
            await open(p, id, root);
          }),
        ),
      );
      if (!hits.length) list.append(el("p", "没有匹配的文件", "meta"));
    };
    input.onkeydown = (e) => {
      if (!e.isComposing && ["Enter", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        list.querySelector("button")?.[e.key === "Enter" ? "click" : "focus"]();
      }
    };
    input.oninput();
    modal(area + "文件", input, list);
  }
  strip.onwheel = (e) => {
    if (e.deltaY && strip.scrollWidth > strip.clientWidth) {
      strip.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  };
  const tree = document.querySelector("#fileTree")
  const input = document.querySelector("#inbox")
  const format = "application/x-fugue-path"
  let version = 0, owner, paths = new Set()
  const expanded = new Set()
  function resetTree() {
    version++
    owner = null
    expanded.clear()
    paths.clear()
    tree.replaceChildren()
    tree.hidden = true

  }
  function add(path) {
    if (owner !== project() || !paths.has(path)) return
    activate()
    if (addRef) addRef(path)
    else compose("参考文件：" + path)
  }
  async function loadTree() {
    const root = project(), ticket = ++version
    const oldScroll = tree.parentElement.scrollTop
    if (!tree.childElementCount) tree.replaceChildren(el("small","读取中…"))
    const {files,changed=[]} = await api("references", {root,id:active?.id,tree:true})
    if (version !== ticket || root !== project()) return
    treeId=active?.id
    owner = root
    const visiblePath = p => !/(^|\/)(node_modules|dist|build|coverage|__pycache__|\.next|\.venv|\.fugue-checks)(\/|$)/i.test(p)
    paths = new Set(files.filter(visiblePath))
    const changes = new Map(changed.filter(x=>visiblePath(x.path)).map(x=>[x.path,x.state]))
    const dirs = new Map()
    for (const path of paths) {
      let dir = dirs
      const parts = path.split("/")
      for (const [i,part] of parts.entries()) {
        if (i < parts.length-1 && !(dir.get(part) instanceof Map)) dir.set(part,new Map())
        if (!dir.has(part)) dir.set(part,path)
        dir = dir.get(part)
      }
    }
    const filter = tree.querySelector("input")||el("input")
    filter.placeholder = "搜索文件名或路径"
    filter.value = tree.querySelector("input")?.value || ""
    filter.setAttribute("aria-label","查找项目文件")
    const refresh = btn("", loadTree, "", "刷新项目文件")
    refresh.setAttribute("aria-label","刷新项目文件")
    refresh.append(icon("refresh",14))
    const tools = el("div","","treeTools"), body = el("div")
    tools.append(el("i","","searchGlass"),filter,refresh)
    tree.replaceChildren(tools,body)
    function fileRow(path, label) {
      const line = el("div","","treeFile")
      const link = btn("", () => {
        if (root !== project()) return
        activate()
        return open(path,active?.id??null,root)
      }, "", path)
      line.dataset.path=path
      line.classList.toggle("current",active?.path===path)
      const glyph=fileIcon(path)
      link.append(glyph,el("span",label))
      if (changes.has(path)) link.append(el("em",changes.get(path)))
      if (!paths.has(path)) {
        link.disabled = true
        line.append(link)
        return line
      }
      link.draggable = true
      link.ondragstart = e => {
        e.dataTransfer.setData(format,path)
        e.dataTransfer.effectAllowed = "copy"
      }
      const plus = btn("", () => add(path),"treeAdd","引用到任务")
      plus.setAttribute("aria-label","引用 "+path)
      plus.append(icon("plus",14))
      line.append(link,plus)
      return line
    }
    function draw(parent, entries, prefix="") {
      const sorted = [...entries].sort(([a,x],[b,y]) => Number(y instanceof Map)-Number(x instanceof Map) || a.localeCompare(b,"zh-CN",{numeric:true}))
      for (const [name,val] of sorted) {
        if (typeof val === "string") {parent.append(fileRow(val,name));continue}
        const path = prefix + name + "/"
        const folder = el("details")
        const head = el("summary")
        head.append(icon("right",13),fileIcon(name,true),el("span",name))
        head.title = path
        const child = el("div","","treeChildren")
        folder.append(head,child)
        parent.append(folder)
        folder.ontoggle = () => {
          if (!folder.isConnected) return
          if (!folder.open) return expanded.delete(path)
          expanded.add(path)
          if (!child.childElementCount){draw(child,val,path);markFile()}
        }
        folder.open = expanded.has(path)
      }
    }
    filter.oninput = () => {
      const q = filter.value.trim().toLowerCase()
      body.replaceChildren()
      if (!q) {
        const section = (label, key, count, defaultOpen) => {
          const group = el("details","","fileScope"), head = el("summary"), content = el("div")
          group.open = expanded.has(key) ? !defaultOpen : defaultOpen
          group.ontoggle = () => {
            if (!group.isConnected) return
            if (group.open === defaultOpen) expanded.delete(key)
            else expanded.add(key)
          }
          head.append(icon("right",14),el("span",label),el("small",String(count)))
          group.append(head,content)
          body.append(group)
          return content
        }
        if (changes.size) {
          const changedList = section("已更改的文件","@changed",changes.size,false)
          for (const path of changes.keys()) changedList.append(fileRow(path,path))
          const all = section("项目文件","@all",paths.size,true)
          draw(all,dirs)
          if (!paths.size) all.append(el("small","暂无项目文件"))
        } else {
          draw(body,dirs)
          if (!paths.size) body.append(el("small","暂无项目文件"))
        }
      }
      else for (const path of paths) {
        if (path.toLowerCase().includes(q)) body.append(fileRow(path,path))
        if (body.childElementCount === 100) break
      }
      if (!body.childElementCount) body.append(el("small",q?"没有匹配的文件":"暂无项目文件"))
    }
    filter.onkeydown = e => {
      if (!e.isComposing && e.key==="Enter") body.querySelector(".treeFile button")?.click()
    }
    filter.oninput()
    tree.parentElement.scrollTop = oldScroll
    markFile()
  }
  function resume(){
    if(active){select(active);return true}
    return false
  }
  function showFiles() {
    tree.hidden = false
    if (project()) {
      const requested = project()
      loadTree().catch(e=>{
        if (requested !== project()) return
        tree.replaceChildren(el("small","读取失败，请重新打开文件"))
        report(e)
      })
    }
  }
  input.addEventListener("dragover", e => {
    if (!e.dataTransfer.types.includes(format)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = "copy"
  })
  input.addEventListener("drop", e => {
    if (!e.dataTransfer.types.includes(format)) return
    e.preventDefault()
    add(e.dataTransfer.getData(format))
  })
  const taskFiles = btn("", () => search(current()), "iconButton", "查找任务文件")
  taskFiles.append(icon("tree"))
  taskFiles.setAttribute("aria-label","查找任务文件")
  taskFiles.hidden = true
  aside.querySelector(".drawerHeadActions").prepend(taskFiles)
  document.addEventListener(
    "keydown",
    (e) => {
      if (document.querySelector("dialog[open],#preferences:not([hidden])") || e.isComposing) return;
      if(menu.matches(":popover-open")||e.target.closest("#sideTerminalPane"))return
      if(active?.editor && aside.dataset.sideTab==="files" && e.key==="Escape" && active.editor.closeSearch()){
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }
      const bindings = getBindings?.();
      if(active?.editor && aside.dataset.sideTab==="files" && (e.ctrlKey||e.metaKey) && !e.shiftKey && ["f","g"].includes(e.key.toLowerCase())){
        e.preventDefault()
        e.stopImmediatePropagation()
        if(e.key.toLowerCase()==="f")active.editor.find()
        else active.editor.goto()
        return
      }
      if (matchesAction(e, "searchFiles", bindings)) {
        e.preventDefault();
        search().catch(report);
      } else if (
        active && aside.dataset.sideTab==="files" &&
        !e.target.closest(".cm-panel") &&
        (matchesAction(e, "closePreview", bindings) || e.key === "Escape")
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        close(active);
      }
    },
    true,
  );
  return { open, task, reset, resetTree, taskFiles, showFiles,resume };
}
