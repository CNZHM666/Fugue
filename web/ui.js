// Shared line icons and keyboard-accessible actions. Paths use a 24-unit grid.
const circle = "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0";
const paths = {
  branch:"M6 8v8M6 16c0-7 12 0 12-8M3 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M3 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  commit:"M2 12h5m10 0h5M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0",
  pullRequest:"M5 8v8m-3-11a3 3 0 1 0 6 0 3 3 0 1 0-6 0m0 14a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M19 16V9q0-4-4-4h-3m3-3-3 3 3 3",
  publish:"M5 17a4 4 0 0 1 0-8 7 7 0 0 1 14 0 4 4 0 0 1 0 8M12 21V10m-4 4 4-4 4 4",
  external:"M5 19 19 5M7 5h12v12",
  monitor:"M3 4h18v12H3zM8 20h8M12 16v4",
  pin:"M14 3l7 7-3 1-4 5-.4 4-9.6-9.6 4-.4 5-4zM9 15l-6 6",
  document:"M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v5a1 1 0 0 0 1 1h5",
  reveal:"M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18",
  fork: "M6 8v2a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8M12 12v4M9 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M15 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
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
  sparkle:"M10 3Q10 11 2 12Q10 13 10 21Q11 13 19 12Q11 11 10 3ZM19 2v6m-3-3h6",
  upload:"M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5",
  dock: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM15 4v16",
  project: "M3 17V6a2 2 0 0 1 2-2h5l2 2h6a2 2 0 0 1 2 2v1M3 18l2-8h17l-2 8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  history: "M5 17a4 4 0 0 1-2-3V8a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-7l-5 3ZM8 9h8m-8 4h5",
  tree: "M4 4v12a2 2 0 0 0 2 2h4M4 7h6m1-3h9v6h-9zm0 11h9v6h-9z",
  file: "M6 3h8l5 5v13H6zM14 3v6h5",
  settings: "M3 7h4m6 0h8M3 17h9m6 0h3M7 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0",

  plus: "M5 12h14M12 5v14",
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
  criteria: "M9 5H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8M8 16h5",
  passed: "M5.5 12.4 10 16.8 18.7 7.6",
  check: "M4 12l5 5L20 6",
  done: circle + "M7.8 12l2.8 2.8 5.6-5.6",
  failed: circle + "M12 7v6m0 3.5v.1",
  paused: circle + "M9.5 9v6M14.5 9v6",
  clock: circle + "M12 6.5V12l3.5 2",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  waiting: circle,
  running: "M21 12a9 9 0 1 1-9-9",
  copy: "M10 9h9q2 0 2 2v8q0 2-2 2h-9q-2 0-2-2v-8q0-2 2-2ZM15 5q0-2-2-2H5Q3 3 3 5v8q0 2 2 2",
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
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  zap: "M13 2L4 14h7l-1 8 9-12h-7l1-8Z",
  target: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M17.5 12a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0M13.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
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
    "stroke-width": name === "more" ? 3.6 : 1.75,
    "aria-hidden": "true",
    class: "uiIcon ui-" + name,
  }))
    svg.setAttribute(attr, value);
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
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
export function actionMenu(label, actions, report) {
  const wrapper = document.createElement("span");
  wrapper.className = "uiMenu";
  const popup = document.createElement("div");
  popup.className = "uiPopup";
  popup.popover = "auto";
  const trigger = iconButton("more", label, () => {
    if (popup.matches(":popover-open")) return popup.hidePopover();
    popup.style.visibility = "hidden";
    popup.showPopover();
    popup.reposition();
    popup.style.visibility = "";
  });
  trigger.setAttribute("aria-haspopup", "true");
  for (const [name, title, fn, disabledReason] of actions) {
    const item = document.createElement("button");
    item.type = "button";
    if (disabledReason) {
      item.disabled = true;
      item.title = disabledReason;
    }
    item.append(icon(name), title);
    item.onclick = () => {
      popup.hidePopover();
      Promise.resolve().then(fn).catch(report);
    };
    popup.append(item);
  }
  popup.onbeforetoggle = (e) => {
    trigger.setAttribute("aria-expanded", String(e.newState === "open"));
    if (e.newState !== "open") popup.style.visibility = "";
  };
  popup.reposition = () => {
    const r = trigger.getBoundingClientRect();
    const bounds = trigger.closest(".flowBody")?.getBoundingClientRect();
    if (bounds && (r.bottom < bounds.top || r.top > bounds.bottom)) return popup.hidePopover();
    popup.style.left =
      Math.max(8, Math.min(innerWidth - popup.offsetWidth - 8, r.left)) + "px";
    popup.style.top =
      Math.max(
        8,
        r.bottom + popup.offsetHeight + 10 < innerHeight
          ? r.bottom + 4
          : r.top - popup.offsetHeight - 4,
      ) + "px";
  };
  popup.ontoggle = e => {
    if (e.newState !== "open") return;
    popup.reposition();
    popup.style.visibility = "";
    popup.querySelector("button:enabled")?.focus({ preventScroll: true });
  };
  popup.onkeydown = (e) => {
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
