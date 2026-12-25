import { icon } from "/ui.js";
import { brandAccounts, brandOf, accountControl, agentLabel, mark, effortLabel } from "/agents.js";

export function mentions(getState, api, report, onPreference, openAccounts) {
  const menu = document.createElement("div");
  menu.className = "mentionMenu modelMenu";
  menu.hidden = true;
  menu.id = "agentMention";
  document.body.append(menu);
  let active;
  const handlers = new WeakMap();
  const modelLabels = new Map();
  function close() {
    active?.field.removeAttribute("aria-controls");
    active?.field.removeAttribute("aria-activedescendant");
    active = null;
    menu.hidden = true;
  }
  function place() {
    let rect = active.field.getBoundingClientRect();
    if (active.multiline) {
      const field = active.field;
      const style = getComputedStyle(field);
      const mirror = document.createElement("div");
      Object.assign(mirror.style, {
        position: "fixed",
        visibility: "hidden",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        boxSizing: "border-box",
        width: field.clientWidth + "px",
        padding: style.padding,
        font: style.font,
        tabSize: style.tabSize,
      });
      mirror.textContent = field.value.slice(0, active.range.start);
      const caret = document.createElement("span");
      caret.textContent = field.value.slice(
        active.range.start,
        active.range.start + 1,
      );
      mirror.append(caret);
      document.body.append(mirror);
      const offset =
        caret.getBoundingClientRect().top - mirror.getBoundingClientRect().top;
      mirror.remove();
      const top = Math.max(
        rect.top,
        Math.min(rect.bottom, rect.top + offset - field.scrollTop),
      );
      rect = {
        left: rect.left,
        top,
        bottom: Math.min(rect.bottom, top + parseFloat(style.lineHeight)),
      };
    }
    menu.style.left =
      Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8)) +
      "px";
    menu.style.top =
      (rect.bottom + menu.offsetHeight + 8 <= innerHeight
        ? rect.bottom + 5
        : Math.max(8, rect.top - menu.offsetHeight - 5)) + "px";
  }
  function insert(view, agent, model, effort = "") {
    const { field } = view;
    const prefix = field.value.match(/^\s*@[^\s]*/);
    const body = prefix ? field.value.slice(prefix[0].length) : field.value;
    const value =
      "@" +
      agent +
      (model || effort
        ? ":" + encodeURIComponent(model) + (effort ? "~" + effort : "")
        : "") +
      " ";
    if (view.range && handlers.has(field)) {
      const handle = handlers.get(field);
      close();
      if (handle(view.range, value, !!view.levels)) {
        changePreference(agent, model, "last");
        return;
      }
    }
    field.value = value + body.trimStart();
    close();
    field.focus();
    field.setSelectionRange(value.length, value.length);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    close();
    if (model !== undefined) changePreference(agent, model, "last");
  }
  async function changePreference(agent, model, kind, enabled) {
    try {
      const next = await api("model-preference", {
        agent,
        model,
        kind,
        enabled,
      });
      onPreference(agent, next);
      if (active?.agent === agent) paint(active);
    } catch (e) {
      report(e);
    }
  }
  function selectAgent(view, agent) {
    if (view !== active) return;
    view.agent = agent;
    view.query = "";
    view.result = null;
    paint(view);
    fetchModels(view);
  }
  async function fetchModels(view, refresh = false) {
    view.loading = true;
    paint(view);
    try {
      const agent = view.agent;
      const result = await api("models", { agent, refresh });
      if(agent!==view.agent||view!==active)return
      view.result=result
      if (view.result.models.length)
        modelLabels.set(
          agent,
          new Map(view.result.models.map((model) => [model.id, model.label])),
        );
    } catch {
      view.result = { models: [], source: "unavailable" };
    } finally {
      view.loading = false;
      if (active === view) paint(view);
    }
  }
  function highlight(view) {
    for (const [i, item] of view.items.entries())
      item.setAttribute("aria-selected", String(i === view.selected));
    const id = view.items[view.selected]?.id;
    if (id) view.field.setAttribute("aria-activedescendant", id);
    else view.field.removeAttribute("aria-activedescendant");
  }
  function paint(view) {
    if (active !== view || !view.field.isConnected) return;
    const state = getState(),
      agent = view.agent,
      settings = state.modelPreferences[agent] || { favorites: [], last: "" };
    const head = document.createElement("div");
    head.className = "mentionTitle";
    if (view.levels) {
      const back = document.createElement("button");
      back.className = "modelRefresh";
      back.type = "button";
      back.append(icon('back',20));
      back.setAttribute("aria-label", "返回模型");
      back.onpointerdown = (e) => e.preventDefault();
      back.onclick = () => {
        view.levels = null;
        paint(view);
      };
      head.append(back);
    } else if (agent) head.append(mark(agent));
    const label = document.createElement("span");
    label.textContent = agent ? agentLabel(agent) + " · 模型" : "选择 Agent";
    if (view.levels) label.textContent = "思考强度 · " + view.levels.label;
    if (agent && !view.levels && !view.field.dataset.fixedAgent &&
        state.agents.some(id => id !== agent && brandOf(id) === brandOf(agent))) {
      head.append(accountControl(state.agents,agent,id=>selectAgent(view,id)))
    } else head.append(label);
    if (agent && !view.levels) {
      const switcher = document.createElement("button");
      switcher.type = "button";
      switcher.className = "modelRefresh switchProvider";
      switcher.textContent = "切换 Agent";
      switcher.onpointerdown = (e) => e.preventDefault();
      switcher.onclick = () =>
        open(view.field, null, "", view.range, view.multiline, view.current);
      if (!view.field.dataset.fixedAgent) head.append(switcher);
      const refresh = document.createElement("button");
      refresh.type = "button";
      refresh.className = "modelRefresh";
      refresh.title = "刷新模型";
      refresh.setAttribute("aria-label", "刷新模型");
      refresh.append(icon("refresh"));
      refresh.disabled = view.loading;
      refresh.onpointerdown = (e) => e.preventDefault();
      refresh.onclick = () => fetchModels(view, true);
      head.append(refresh);
    }
    if (!agent) {
      const accounts = document.createElement("button");
      accounts.className = "modelRefresh switchProvider";
      accounts.type = "button";
      accounts.textContent = "CLI 与账号";
      accounts.onpointerdown = e => e.preventDefault();
      accounts.onclick = () => {
        close();
        openAccounts().catch(report);
      };
      head.append(accounts);
    }
    const list = document.createElement("div");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", agent ? "模型" : "Agent");
    list.className = "modelList";
    if (view.levels) list.setAttribute("aria-label", "思考强度");
    const openPicker=menu.querySelector('.accountPicker:has(.accountChoices:popover-open) .modelAccount')
    if(openPicker&&openPicker.dataset.account===agent&&head.querySelector('.accountPicker')){
      menu.querySelector('.inheritOption')?.remove()
      menu.querySelector('.modelList').replaceWith(list)
      menu.querySelector('.mentionTitle .modelRefresh:not(.switchProvider)').disabled=view.loading
    }else menu.replaceChildren(head, list);
    view.items = [];
    view.selected = 0;
    function option(label, pick, { markAgent, model } = {}) {
      const row = document.createElement("div"),
        button = document.createElement("button");
      row.className = "modelRow";
      button.type = "button";
      button.className = "modelOption";
      button.setAttribute("role", "option");
      button.id = "mention-option-" + view.items.length;
      if (markAgent) button.append(mark(markAgent));
      const title = document.createElement("span");
      title.textContent = label;
      button.append(title);
      if (model && model === settings.last) {
        const recent = document.createElement("small");
        recent.textContent = "上次";
        button.append(recent);
      }
      button.onpointerdown = (e) => e.preventDefault();
      button.onclick = pick;
      row.append(button);
      if (agent && !view.levels && state.modelOptions[agent]?.efforts?.length) {
        const id = model || "";
        const levels =
          options.find((item) => item.id === id)?.efforts ??
          state.modelOptions[agent].efforts;
        if (levels.length) {
          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.className = "effortPick";
          const chosen =
            view.current?.split("~")[0] ===
            "@" + agent + ":" + encodeURIComponent(id)
              ? view.current.split("~")[1]
              : "";
          toggle.append(
            chosen ? effortLabel(chosen) + "强度" : "强度",
            icon("right", 13),
          );
          toggle.setAttribute("aria-label", label + " · 思考强度");
          toggle.title = "选择思考强度";
          toggle.onpointerdown = (e) => e.preventDefault();
          toggle.onclick = () => {
            view.levels = { id, label, levels, chosen };
            paint(view);
          };
          row.append(toggle);
        }
      }
      if (model) {
        const star = document.createElement("button"),
          saved = settings.favorites.includes(model);
        star.type = "button";
        star.className = "modelStar";
        star.append(icon("star", 14));
        if (saved) star.firstChild.style.fill = "currentColor";
        star.setAttribute(
          "aria-label",
          (saved ? "取消收藏 " : "收藏 ") + label,
        );
        star.setAttribute("aria-pressed", String(saved));
        star.title = star.getAttribute("aria-label");
        star.onpointerdown = (e) => e.preventDefault();
        star.onclick = () => changePreference(agent, model, "favorite", !saved);
        row.append(star);
      }
      list.append(row);
      view.items.push(button);
    }
    const reason = view.result?.reason ?? (!view.result ? state.modelOptions[agent]?.reason : undefined)
    const blocked = reason==='sign_in'||reason==='not_found'
    const options = blocked ? [] : view.result?.models ?? state.modelOptions[agent]?.models ?? [];
    if (view.levels&&!blocked) {
      const { id, levels, chosen } = view.levels;
      const choices = ["", ...levels];
      for (const level of choices)
        option(level ? effortLabel(level) : "跟随 CLI 默认值", () =>
          insert(view, agent, id, level),
        );
      view.selected = Math.max(0, choices.indexOf(chosen));
      view.items[view.selected].classList.add("effortCurrent");
      view.items[view.selected].append(icon("check", 14));
    } else if (agent) {
      const rank = (model) =>
        model.id === settings.last
          ? 0
          : settings.favorites.includes(model.id)
            ? 1
            : 2;
      const matches = options.filter((m) =>
        (m.id + " " + m.label).toLowerCase().includes(view.query),
      );
      for (const model of [...matches].sort((a, b) => rank(a) - rank(b))) {
        option(model.label, () => insert(view, agent, model.id), {
          model: model.id,
        });
      }
      if (!view.query && !view.loading && !blocked && (options.length||view.result?.cliDefault))
        option("使用 CLI 默认模型", () => insert(view, agent, ""));
      const diagnostic = {
        not_found:
          agent === "antigravity"
            ? "未找到 agy。请安装 Antigravity CLI 后刷新。"
            : "未找到此 Agent 的 CLI。",
        sign_in:
          agent === "antigravity"
            ? "Antigravity CLI 尚未登录。在 agy 中登录后刷新。"
            : "请先在 CLI 中登录，再刷新。",
        timeout: "模型列表响应超时，可点击刷新重试。",
        network: "CLI 连接失败，请检查网络或代理后刷新。",
        command_failed: "CLI 未能列出模型。请在终端运行模型列表命令检查。",
      }[reason];
      const hint = view.loading
        ? "正在读取 CLI…"
        : !options.length
          ? diagnostic || "CLI 没有返回可用模型，可刷新重试。"
          : !matches.length
            ? "没有匹配的模型。"
            : view.result?.source === "cache"
              ? "本地上次读取的列表"
              : "";
      if (hint) {
        const note = document.createElement("p");
        note.className = "modelNotice";
        note.textContent = hint;
        list.append(note);
      }
    } else {
      const matches = state.agents.filter(
        (a) =>
          !view.query ||
          view.query === "agent" ||
          (a + " " + agentLabel(a)).toLowerCase().includes(view.query),
      );
      for (const name of brandAccounts(matches,view.field.recommendation)) {
        option(
          agentLabel(brandOf(name)) +
            (view.field.recommendation === name ? " · 建议" : ""),
          () => selectAgent(view, name),
          {
            markAgent: name,
          },
        );
      }
      if (!view.items.length) {
        close();
        return;
      }
    }
    if (!view.levels && view.field.resetAgent && !view.query) {
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "inheritOption";
      reset.textContent = view.field.resetLabel || "跟随项目";
      reset.onpointerdown = (e) => e.preventDefault();
      reset.onclick = () => {
        close();
        view.field.resetAgent();
      };
      menu.append(reset);
    }
    view.field.setAttribute("aria-controls", menu.id);
    menu.hidden = false;
    highlight(view);
    place();
  }
  function open(
    input,
    agent,
    query = "",
    range = null,
    multiline = false,
    current = "",
  ) {
    close();
    const view = { field: input, agent, query, range, multiline, current };
    active = view;
    paint(view);
    if (agent) fetchModels(view);
  }
  function update(input, multiline) {
    const start = input.selectionStart,
      state = getState();
    const lineStart = multiline
      ? input.value.lastIndexOf("\n", start - 1) + 1
      : 0;
    const before = input.value.slice(lineStart, start);
    const match = /(?:^|[^\w@])@([\w-]*)(?::([^\s]*))?([ \t]*)$/.exec(before);
    if (!state || !match || start !== input.selectionEnd || input.readOnly) {
      close();
      return;
    }
    const name = match[1].toLowerCase().replace(/^agy$/, "antigravity");
    const agent = state.agents.includes(name) ? name : null;
    if (
      match[3] &&
      (!agent ||
        match[2] ||
        (multiline
          ? /[^\n]/.test(input.value[start] || "")
          : start !== input.value.length))
    ) {
      close();
      return;
    }
    let query = name;
    if (agent) {
      try {
        query = decodeURIComponent(match[2] || "").toLowerCase();
      } catch {
        query = match[2] || "";
      }
    }
    const offset = lineStart + match.index + match[0].indexOf("@");
    const end =
      offset + (/^@[^\s]*/.exec(input.value.slice(offset))?.[0].length || 1);
    const range = { start: offset, end };
    if (active?.field === input && active.agent === agent) {
      active.levels = null;
      active.query = query;
      active.range = range;
      paint(active);
      return;
    }
    open(input, agent, query, range, multiline);
  }
  document.addEventListener("pointerdown", (event) => {
    if (!menu.contains(event.target) && event.target !== active?.field) close();
  });
  menu.addEventListener("focusout", (event) => {
    if (
      active &&
      event.relatedTarget !== active.field &&
      !menu.contains(event.relatedTarget)
    )
      close();
  });
  window.addEventListener("resize", () => {
    if (active) place();
  });
  document.addEventListener(
    "scroll",
    () => {
      if (active?.field.isConnected) place();
      else close();
    },
    true,
  );
  function attach(input, onMention, { multiline = false } = {}) {
    if (onMention) handlers.set(input, onMention);
    input.addEventListener("input", (event) => {
      if (!event.isComposing) update(input, multiline);
    });
    input.addEventListener("compositionend", () => update(input, multiline));
    input.addEventListener("blur", (event) => {
      if (active?.field === input && !menu.contains(event.relatedTarget))
        close();
    });
    input.addEventListener(
      "keydown",
      (event) => {
        const view = active;
        if (
          view?.field !== input ||
          menu.hidden ||
          event.isComposing ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        if (view.levels && ["ArrowLeft", "Escape"].includes(event.key)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          view.levels = null;
          paint(view);
          return;
        }
        if (
          event.key === "ArrowRight" &&
          input.selectionStart === input.value.length
        ) {
          const toggle =
            view.items[view.selected]?.parentElement.querySelector(
              ".effortPick",
            );
          if (toggle) {
            event.preventDefault();
            event.stopImmediatePropagation();
            toggle.click();
            return;
          }
        }
        if (
          !["Escape", "ArrowDown", "ArrowUp", "Enter", "Tab"].includes(
            event.key,
          )
        )
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.key === "Escape") {
          close();
          return;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          view.items[view.selected]?.click();
          return;
        }
        if (view.items.length) {
          view.selected =
            (view.selected +
              (event.key === "ArrowDown" ? 1 : -1) +
              view.items.length) %
            view.items.length;
          highlight(view);
          view.items[view.selected].scrollIntoView({ block: "nearest" });
        }
      },
      true,
    );
  }
  attach.open = (input, agent, current = "") => {
    input.focus();
    open(
      input,
      agent,
      "",
      { start: 0, end: /^@\S+/.exec(input.value)?.[0].length || 0 },
      false,
      current,
    );
  };
  attach.close = close;
  attach.updateModels = (id,models)=>{
    modelLabels.set(id,new Map(models.map(model=>[model.id,model.label])))
    if(active?.agent===id&&!active.loading){
      active.result={models,source:'cache'}
      paint(active)
    }
  }
  attach.modelLabel = (agent, model) =>
    modelLabels.get(agent)?.get(model) ||
    getState()?.modelOptions[agent]?.models.find(
      (option) => option.id === model,
    )?.label;
  return attach;
}
