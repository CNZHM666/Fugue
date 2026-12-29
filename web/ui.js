// Native Electron views draw over DOM layers, including the status message.
export function previewBounds(surface){
  const box=surface.getBoundingClientRect()
  const toast=document.getElementById('toast')
  if(!toast||toast.hidden)return box
  const note=toast.getBoundingClientRect()
  if(note.left>=box.right||note.right<=box.left||note.top>=box.bottom||note.bottom<=box.top)return box
  return new DOMRect(box.x,box.y,box.width,Math.max(0,note.top-box.top-8))
}

// Only an overlapping floating layer needs to suppress a native WebContentsView.
export function previewBlocked(box){
  if(document.querySelector('dialog[open]:not(.briefSheet),#preferences:not([hidden]),#usagePage:not([hidden])'))return true
  return [...document.querySelectorAll('dialog.briefSheet[open],:popover-open')].some(node=>{
    const r=node.getBoundingClientRect()
    return r.left<box.right&&r.right>box.left&&r.top<box.bottom&&r.bottom>box.top
  })
}

// Shared line icons and keyboard-accessible actions. Paths use a 24-unit grid.
const circle = "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0";
const paths = {
  model:'m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10',
  hub:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM17.5 14v7M14 17.5h7',
  taskList:"M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11",
  taskSelect:"M19 12v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10M8 11l4 4L21 5",
  taskBoard:"M3 5h4v14H3zM10 5h4v9h-4zM17 5h4v12h-4z",
  filter:"M3 6h18M6 12h12M9 18h6",
  branch:"M6 8v8M6 16c0-7 12 0 12-8M3 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M3 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  commit:"M2 12h5m10 0h5M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0",
  pullRequest:"M5 8v8m-3-11a3 3 0 1 0 6 0 3 3 0 1 0-6 0m0 14a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M19 16V9q0-4-4-4h-3m3-3-3 3 3 3",
  publish:"M5 17a4 4 0 0 1 0-8 7 7 0 0 1 14 0 4 4 0 0 1 0 8M12 21V10m-4 4 4-4 4 4",
  external:"M5 19 19 5M7 5h12v12",
  monitor:"M3 4h18v12H3zM8 20h8M12 16v4",
  pin:"M14 3l7 7-3 1-4 5-.4 4-9.6-9.6 4-.4 5-4zM9 15l-6 6",
  codeFile:"M5.5 5.5 1.8 12l3.7 6.5M18.5 5.5l3.7 6.5-3.7 6.5M14.5 4l-5 16",
  picture:"M7 3h10q4 0 4 4v10q0 4-4 4H7q-4 0-4-4V7q0-4 4-4ZM3 15l4-4q1-1 2 0l9.5 9.5M17.5 8.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  sheetFile:"M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 9h18M3 15h18M10 9v12",
  document:"M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v5a1 1 0 0 0 1 1h5",
  reveal:"M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18",
  fork: "M6 8v2a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8M12 12v4M9 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M15 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  attachment: "M20 12.2l-7.7 7.7a6 6 0 0 1-8.5-8.5l8.5-8.5a4 4 0 0 1 5.7 5.7L9.5 17a2 2 0 0 1-2.8-2.8l7.6-7.6",
  cite: "M10 17H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5M13 17h8m-4-4v8",
  redoAll: "M15 5l6 6-6 6M21 11H10a6 6 0 0 0-6 6v2",
  undoAll: "M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6v2",
  searchLog: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  groupTag: "M3 4h9l9 9-8 8-10-10zM8 8h.1",
  archiveRun: "M3 4h18v5H3zM5 9v11h14V9M10 13h4",
  skills: "M9 4H5a1 1 0 0 0-1 1v4a2.7 2.7 0 1 1 0 5v5a1 1 0 0 0 1 1h5a2.7 2.7 0 1 1 5 0h4a1 1 0 0 0 1-1v-5a2.7 2.7 0 1 0 0-5V5a1 1 0 0 0-1-1h-5a2.7 2.7 0 1 0-5 0Z",
  pauseRun: "M8 5v14M16 5v14",
  keyboard:"M3 5h18v14H3zM6 9h.5m3 0h.5m3 0h.5m3 0h.5M6 12h.5m3 0h.5m3 0h.5m3 0h.5M9 15h6",
  capture:"M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M8 8h8v8H8z",
  activityEdit: "M12 3H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-6M17 4l3 3M9 15l4-1 8-8a2.12 2.12 0 0 0-3-3l-8 8Z",
  edit: "M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M16.5 4.5l3 3M9 15l3.7-.8L21 5.9a1.55 1.55 0 0 0 0-2.2l-.7-.7a1.55 1.55 0 0 0-2.2 0L9.8 11.3Z",
  launch: "M7 5.3Q7 3.5 8.6 4.5L19 11Q20.6 12 19 13L8.6 19.5Q7 20.5 7 18.7Z",
  play: "M6.5 5.3Q6.5 3.3 8.3 4.3L20 11Q21.7 12 20 13L8.3 19.7Q6.5 20.7 6.5 18.7Z",
  excludeModel:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M6 6l12 12",
  restoreModel:"M3 4v6h6M3 10a9 9 0 1 1 2 8",
  sparkle:"M10 3Q10 11 2 12Q10 13 10 21Q11 13 19 12Q11 11 10 3ZM19 2v6m-3-3h6",
  upload:"M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5",
  dock: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM15 4v16",
  projectClosed: "M3 18V6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18",
  project: "M3 17V6a2 2 0 0 1 2-2h5l2 2h6a2 2 0 0 1 2 2v1M3 18l2-8h17l-2 8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  history: "M5 17a4 4 0 0 1-2-3V8a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-7l-5 3ZM8 9h8m-8 4h5",
  tree: "M4 4v12a2 2 0 0 0 2 2h4M4 7h6m1-3h9v6h-9zm0 11h9v6h-9z",
  file: "M6 3h8l5 5v13H6zM14 3v6h5",
  settings: "M3 7h4m6 0h8M3 17h9m6 0h3M7 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0",

  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  fitWidth: "M3 5v14M21 5v14M6 12h12M9 9l-3 3 3 3m6-6 3 3-3 3",
  close: "M6 6l12 12M6 18 18 6",
  back: "M20 12H4m7-7-7 7 7 7",
  left: "M15 6l-6 6 6 6",
  right: "M9 6l6 6-6 6",
  down: "M6 9l6 6 6-6",
  up: "M6 15l6-6 6 6",
  trend:"M3 4v16h18 M6 15l5-6 4 3 6-8",
  usage:"M21 12a9 9 0 1 1-9-9v9z M16 3.9A9 9 0 0 1 20.1 8H16z",
  send: "M12 20V4M5 11l7-7 7 7",
  latest: "M12 4v16m-7-7 7 7 7-7",
  stop: "M7 6h10q1 0 1 1v10q0 1-1 1H7q-1 0-1-1V7q0-1 1-1Z",
  more: "M5 12h.1m6.9 0h.1m6.9 0h.1",
  moreVert: "M12 5v.1m0 6.9v.1m0 6.9v.1",
  chat: "M4 6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 4V6Z",
  clean: "M3 20h7m4-16 6 6-8.5 8.5a2.5 2.5 0 0 1-3.5 0L5.5 16a2.5 2.5 0 0 1 0-3.5L14 4Zm-3.5 3.5 6 6",
  criteria: "M9 5H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8M8 16h5",
  passed: circle,
  check: "M4 12l5 5L20 6",
  done: circle + "M7.8 12l2.8 2.8 5.6-5.6",
  failed: circle + "M12 7v6m0 3.5v.1",
  paused: circle + "M9.5 9v6M14.5 9v6",
  clock: circle + "M12 6.5V12l3.5 2",
  schedule: "M9 20H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3v2M7.5 2v4m8-4v4M3 9h12m7 7.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 1 1 11 0ZM16.5 14v2.5l1.7 1",
  sunrise: "M3 17h18M7 21h10M7 17a5 5 0 0 1 10 0M12 4v4M3.5 9l2 2m15-2-2 2",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  moon: "M20.8 14A9 9 0 1 1 10 3.2 7.8 7.8 0 0 0 20.8 14ZM17.5 3v5M15 5.5h5",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  waiting: circle,
  running: "M21 12a9 9 0 1 1-9-9",
  copy: "M10 9h9q2 0 2 2v8q0 2-2 2h-9q-2 0-2-2v-8q0-2 2-2ZM15 5q0-2-2-2H5Q3 3 3 5v8q0 2 2 2",
  summary:"M9 6h12M9 12h12M9 18h12M3 6a1 1 0 1 1 2 0 1 1 0 1 1-2 0M3 12a1 1 0 1 1 2 0 1 1 0 1 1-2 0M3 18a1 1 0 1 1 2 0 1 1 0 1 1-2 0",
  artifact:"M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3ZM12 12l8-4.5M12 12v9M12 12L4 7.5",
  sliders:"M3 6h4m4 0h10M3 18h10m4 0h4M3 12h12m4 0h2M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  taskBox:"M7 3.5h10A3.5 3.5 0 0 1 20.5 7v10a3.5 3.5 0 0 1-3.5 3.5H7A3.5 3.5 0 0 1 3.5 17V7A3.5 3.5 0 0 1 7 3.5Z",
  taskDone:circle,
  outline: "M4 5h16M4 11h9M4 17h6M18 13v8m-4-4h8",
  save: "M6 5q0-2 2-2h8q2 0 2 2v16l-6-4-6 4Z",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  merge:
    "M6 8v8M3 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M3 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M6 8q0 6 9 6m0 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  terminal: "M4 6l6 6-6 6M12 18h8",
  star: "M12 2l3 6.5 7 1-5 5 1 7-6-3.4L6 21.5l1-7-5-5 7-1Z",
  accountLogin: "M14 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M3 12h12m-5-5 5 5-5 5",
  accountConnect: "M10 13a5 5 0 0 0 7.5.5l2.5-2.5a5 5 0 0 0-7-7l-1.5 1.5M14 11a5 5 0 0 0-7.5-.5L4 13a5 5 0 0 0 7 7l1.5-1.5",
  accountSwitch: "M4 7h16l-4-4M20 17H4l4 4",
  refresh: "M21 9a9 9 0 1 0-.6 7M21 3.5V9h-5.5",
  bell: "M18 9a6 6 0 0 0-12 0c0 4-1 5-2 7h16c-1-2-2-3-2-7M10 20q2 2 4 0",
  expand: "M4 10V4h6M20 14v6h-6M4 4l6 6m4 4 6 6",
  shrink: "M10 4v6H4m10 10v-6h6M4 4l6 6m4 4 6 6",
  lock: "M7 11V7a5 5 0 0 1 10 0v4M6 11h12a1 1 0 0 1 1 1v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7a1 1 0 0 1 1-1Z",
  unlock: "M7 11V7a5 5 0 0 1 9.5-2M6 11h12a1 1 0 0 1 1 1v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7a1 1 0 0 1 1-1Z",
  shield: "M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3ZM9.5 12l1.8 1.8L15 10",
  globe:"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  zap: "M13 2L4 14h7l-1 8 9-12h-7l1-8Z",
  target: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M17.5 12a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0M13.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  ask: "M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20ZM9.3 9.3a2.8 2.8 0 0 1 5.4.9c0 1.9-2.7 2.4-2.7 4M12 17.5h.01",
  compact: "M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7",
  shieldAlert: "M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3ZM12 8.5v4M12 15.5h.01",
  info: "M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20ZM12 16v-4M12 8h.01",
};
export function icon(name, size = 16) {
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg"),
    path = document.createElementNS(ns, "path");
  for (const [attr, value] of Object.entries({
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: name === "stop" ? "currentColor" : "none",
    stroke: "currentColor",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "stroke-width": name === "more" || name === "moreVert" ? 3.2 : 1.75,
    "aria-hidden": "true",
    class: "uiIcon ui-" + name,
  }))
    svg.setAttribute(attr, value);
  path.setAttribute("d", paths[name]);
  svg.append(path);
  if(['taskBox','taskDone','passed'].includes(name)){
    const mark=document.createElementNS(ns,'path')
    mark.setAttribute('d','M7.7 12.1l2.9 2.9 5.9-6.1')
    mark.setAttribute('stroke-width',name==='taskBox'?2.3:2.9)
    if(name!=='taskBox'){
      path.setAttribute('stroke-width',1)
      path.setAttribute('fill','currentColor')
      mark.setAttribute('stroke','var(--surface)')
    }
    svg.append(mark)
  }
  return svg;
}
export function sideEmpty(glyph, label, detail) {
  const empty = document.createElement('div');
  empty.className = 'sideEmptyNote toolEmpty';
  const title = document.createElement('span');
  title.textContent = label;
  empty.append(icon(glyph, 21), title);
  if (detail) {
    const caption = document.createElement('span');
    caption.className = 'toolEmptyDetail';
    caption.textContent = detail;
    empty.append(caption);
  }
  return empty;
}
// Both menus clear the composer border, even when their buttons differ in height.
export function placeComposerMenu(menu,anchor,rect,required=200){
  const box=anchor.closest('#inbox,.drawerFollowup')?.getBoundingClientRect()||rect
  const bottom=box.bottom,top=box.top>required+14?box.top:rect.top
  const below=innerHeight-bottom-14,above=top-14
  const upward=below<required&&above>below
  menu.style.top=upward?'auto':Math.max(8,bottom+6)+'px'
  menu.style.bottom=upward?Math.max(8,innerHeight-top+6)+'px':'auto'
  menu.style.maxHeight=Math.max(0,upward?above:below)+'px'
}
export function anchorPopover(menu,anchor,{alignEnd=false,required=200}={}){
  if(!menu||!anchor)return
  const r=anchor.getBoundingClientRect()
  if(!r.width&&!r.height)return
  placeComposerMenu(menu,anchor,r,required)
  const w=menu.offsetWidth||240
  const rawLeft=alignEnd?r.right-w:r.left
  menu.style.left=Math.max(8,Math.min(innerWidth-w-8,rawLeft))+'px'
}
export function openPermissions(anchor,menu,alignEnd=false){
  const position=()=>{
    const r=anchor.getBoundingClientRect()
    if(!r.width||!r.height){menu.hidePopover();return}
    placeComposerMenu(menu,anchor,r)
    menu.style.left=Math.max(8,Math.min(innerWidth-menu.offsetWidth-8,alignEnd?r.right-menu.offsetWidth:r.left))+'px'
  }
  menu.onkeydown=e=>{
    if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return
    e.preventDefault()
    const items=[...menu.querySelectorAll('button:enabled')]
    const i=items.indexOf(document.activeElement)
    const index={ArrowDown:(i+1)%items.length,ArrowUp:(i-1+items.length)%items.length,Home:0,End:items.length-1}[e.key]
    items[index]?.focus()
  }
  const scroll=e=>{if(!menu.contains(e.target))position()}
  menu.showPopover({source:anchor})
  anchor.setAttribute('aria-expanded','true')
  position()
  if(anchor.matches(':focus-visible'))menu.querySelector('[aria-pressed=true]:enabled')?.focus({preventScroll:true})
  window.addEventListener('resize',position)
  document.addEventListener('scroll',scroll,true)
  menu.addEventListener('beforetoggle',()=>{
    anchor.setAttribute('aria-expanded','false')
    window.removeEventListener('resize',position)
    document.removeEventListener('scroll',scroll,true)
  },{once:true})
}
export function permissionItem(mode,title,desc,selected,onClick,opts={}){
  const item=document.createElement('button')
  item.type='button'
  item.className='permOption'+(opts.icon?' permRich':'')
  item.dataset.mode=mode
  item.setAttribute('aria-pressed',String(selected))
  const top=document.createElement('span'),label=document.createElement('strong'),detail=document.createElement('small')
  top.className='permOptionHead'
  label.textContent=title
  detail.textContent=desc
  top.append(label)
  if(opts.badge){
    const pill=document.createElement('span')
    pill.className='permSourcePill'
    pill.textContent=opts.badge
    if(opts.badgeInfo){
      pill.append(icon('info',11))
      pill.title=opts.badgeInfo
    }
    top.append(pill)
  }
  if(selected)top.append(icon('check',16))
  if(opts.icon){
    const glyph=document.createElement('span')
    glyph.className='permIconCol'
    glyph.append(icon(opts.icon,17))
    const copy=document.createElement('span')
    copy.className='permCopyCol'
    copy.append(top,detail)
    item.append(glyph,copy)
  }else{
    item.append(top,detail)
  }
  if(opts.tooltip)item.title=opts.tooltip
  item.onclick=onClick
  return item
}
export function renderGreeting(node, firstTime = false, now = new Date()) {
  const minutes = now.getHours() * 60 + now.getMinutes();
  const [text, glyph] = firstTime ? ["初次见面，多多指教", "sparkle"]
    : minutes < 300 || minutes >= 1320 ? ["夜深了，注意休息，我们慢慢来", "moon"]
    : minutes < 540 ? ["早上好，新的一天慢慢开始", "sunrise"]
    : minutes < 690 ? ["上午好，今天想先推进哪一块？"]
    : minutes < 840 ? ["中午好，一起继续吧", "sun"]
    : minutes < 1080 ? ["下午好，手头有什么新想法？"]
    : ["晚上好，今晚想搞定哪件事？"];
  if (node.textContent === text && (!glyph || node.querySelector(".ui-" + glyph))) return;
  node.replaceChildren(text);
  if (glyph) node.append(icon(glyph, "0.92em"));
}
export function decorate(button, name, label) {
  button.replaceChildren(icon(name));
  button.title = label;
  button.setAttribute("aria-label", label);
  return button;
}
export function iconButton(name, label, onClick) {
  const b = decorate(document.createElement("button"), name, label);
  b.type = "button";
  b.className = "uiIconButton";
  b.onclick = onClick;
  return b;
}
export function actionMenu(label, actions, report, glyph="more") {
  const wrapper = document.createElement("span");
  wrapper.className = "uiMenu";
  const popup = document.createElement("div");
  popup.className = "uiPopup";
  popup.popover = "auto";
  const trigger = iconButton(glyph, label, () => {
    if (popup.matches(":popover-open")) return popup.hidePopover();
    popup.style.visibility = "hidden";
    popup.showPopover();
    popup.reposition();
    popup.style.visibility = "";
  });
  trigger.setAttribute("aria-haspopup", "true");
  let nested = false;
  const showItems = (items) => {
    nested = items !== actions;
    popup.replaceChildren();
    for (const [name, title, fn, disabledReason] of items) {
      const item = document.createElement("button");
      item.type = "button";
      if (disabledReason) {
        item.disabled = true;
        item.title = disabledReason;
      }
      item.append(icon(name), title);
      if (Array.isArray(fn)) {
        if (fn === actions) item.className = "menuReturn";
        else item.append(icon("right", 14));
        item.onclick = () => {
          showItems(fn === actions ? actions : [["back", title, actions], ...fn]);
          popup.reposition();
          popup.querySelector("button:enabled")?.focus({ preventScroll: true });
        };
      } else {
        item.onclick = () => {
          popup.hidePopover();
          Promise.resolve().then(fn).catch(report);
        };
      }
      popup.append(item);
    }
  };
  showItems(actions);
  popup.onbeforetoggle = (e) => {
    trigger.setAttribute("aria-expanded", String(e.newState === "open"));
    if (e.newState !== "open") {
      popup.style.visibility = "";
      if (nested) showItems(actions);
    }
  };
  popup.reposition = () => {
    const r = trigger.getBoundingClientRect();
    const bounds = trigger.closest(".flowBody")?.getBoundingClientRect();
    if (bounds && (r.bottom < bounds.top || r.top > bounds.bottom)) return popup.hidePopover();
    const host = trigger.closest("#inbox,.drawerFollowup,.workHeader")?.getBoundingClientRect();
    const maxRight = host ? Math.min(innerWidth - 8, host.right) : innerWidth - 8;
    const rawLeft = r.left + popup.offsetWidth > maxRight ? r.right - popup.offsetWidth : r.left;
    popup.style.left = Math.max(8, Math.min(innerWidth - popup.offsetWidth - 8, rawLeft)) + "px";
    const inComposer = !!trigger.closest("#inbox,.drawerFollowup");
    const openUp = inComposer
      ? r.top - popup.offsetHeight - 10 > 8
      : r.bottom + popup.offsetHeight + 10 >= innerHeight;
    popup.style.top =
      Math.max(
        8,
        openUp ? r.top - popup.offsetHeight - 6 : r.bottom + 4,
      ) + "px";
  };
  popup.ontoggle = e => {
    if (e.newState !== "open") return;
    popup.reposition();
    popup.style.visibility = "";
    popup.querySelector("button:enabled")?.focus({ preventScroll: true });
  };
  popup.onkeydown = (e) => {
    if (e.key === "ArrowLeft" && nested) {
      e.preventDefault();
      popup.querySelector(".menuReturn")?.click();
      return;
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      popup.hidePopover();
      trigger.focus();
    }
    if (["ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      const list = [...popup.querySelectorAll("button:enabled")];
      if (!list.length) return;
      list[
        (list.indexOf(e.target) +
          (e.key === "ArrowDown" ? 1 : -1) +
          list.length) %
          list.length
      ].focus();
    }
  };
  wrapper.append(trigger, popup);
  return wrapper;
}
export function copyButton(label, text, report) {
  const button = iconButton("copy", label, async () => {
    try {
      await navigator.clipboard.writeText(text);
      decorate(button, "check", "已复制");
      setTimeout(() => decorate(button, "copy", label), 1350);
    } catch (err) {
      report(err);
    }
  });
  return button;
}

export function runAction(button,label=button.textContent,busy=false){
  button.classList.add('runAction')
  const glyph=icon(busy?'refresh':'launch',16)
  if(busy)glyph.classList.add('runSpinner')
  button.replaceChildren(glyph)
  if(label){
    const text=document.createElement('span')
    text.textContent=label
    button.append(text)
  }
  return button
}

function normalizeModelSlot(token=''){
  const clean=String(token||'').trim()
  if(!clean)return ''
  const [base]=clean.split('~')
  const [prefix,spec='']=base.split(/:(.*)/s)
  const agent=prefix.replace(/^@/,'')
  if(!agent)return ''
  let model=''
  try{model=spec?decodeURIComponent(spec):''}catch{model=spec}
  return '@'+agent+(model?':'+model:'')
}

export function describeModelSwitch({currentToken='',nextToken='',warmModels=[],formatName,contextLabel='兼容上下文'}={}){
  const fromSlot=normalizeModelSlot(currentToken)
  const toSlot=normalizeModelSlot(nextToken)
  if(!fromSlot||!toSlot||fromSlot===toSlot)return null
  const fromAgent=fromSlot.slice(1).split(':')[0]
  const toAgent=toSlot.slice(1).split(':')[0]
  const fromLabel=formatName?formatName(currentToken):fromSlot.slice(1)
  const toLabel=formatName?formatName(nextToken):toSlot.slice(1)
  const warmSet=new Set((Array.isArray(warmModels)?warmModels:[]).map(normalizeModelSlot).filter(Boolean))
  if(warmSet.has(toSlot)){
    return {
      tone:'ok',
      kind:'cache-hit',
      from:fromLabel,
      to:toLabel,
      text:`切回保留缓存的模型（${toLabel}），发送时将优先复用原会话缓存。`,
    }
  }
  if(fromAgent&&toAgent&&fromAgent!==toAgent){
    return {
      tone:'info',
      kind:'cross-agent',
      from:fromLabel,
      to:toLabel,
      text:`跨平台切换 · ${fromLabel} → ${toLabel}（将通过${contextLabel}延续，切回原模型可复用缓存）`,
    }
  }
  return {
    tone:'warn',
    kind:'same-agent',
    from:fromLabel,
    to:toLabel,
    text:`切换模型 · ${fromLabel} → ${toLabel}（可能失去当前前缀缓存，可继续发送）`,
  }
}

export function renderModelSwitchNotice(host,info,{onReset,resetLabel='恢复原模型',extraAction}={}){
  if(!host)return
  if(!info){
    host.hidden=true
    host.removeAttribute('data-tone')
    host.replaceChildren()
    return
  }
  host.hidden=false
  host.dataset.tone=info.tone||'info'
  const glyph=info.tone==='ok'?'check':info.tone==='warn'?'shieldAlert':'info'
  const copy=document.createElement('span')
  copy.className='modelSwitchCopy'
  copy.textContent=info.text
  copy.title=info.text
  const children=[icon(glyph,13),copy]
  if(extraAction?.label&&typeof extraAction.onClick==='function'){
    const act=document.createElement('button')
    act.type='button'
    act.className='modelSwitchAction'
    act.textContent=extraAction.label
    if(extraAction.title)act.title=extraAction.title
    act.onclick=extraAction.onClick
    children.push(act)
  }
  if(typeof onReset==='function'){
    const reset=document.createElement('button')
    reset.type='button'
    reset.className='modelSwitchReset'
    reset.title=resetLabel
    reset.setAttribute('aria-label',resetLabel)
    reset.append(icon('close',12))
    reset.onclick=onReset
    children.push(reset)
  }
  host.replaceChildren(...children)
}
