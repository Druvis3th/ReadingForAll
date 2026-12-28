const chaptersById = new Map(chapters.map((c) => [c.id, c]));
const md = markdownit({ breaks: true }),
  esc = (s) => md.utils.escapeHtml(String(s ?? "")),
  by = (id) => chaptersById.get(id);
const date = (t) => new Date(t).toLocaleString("zh-CN", { hour12: false }),
  shortDate = (t) => {
    if (!t) return "";
    const d = new Date(t),
      now = new Date(),
      p = (v) => String(v).padStart(2, "0");
    if (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    )
      return `${p(d.getHours())}:${p(d.getMinutes())}`;
    if (d.getFullYear() === now.getFullYear())
      return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}`;
  },
  day = (t) =>
    new Date(t - new Date(t).getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10);
md.renderer.rules.image = (tokens, i) => esc(tokens[i].content);
const types = ["补充", "修正", "反驳", "延伸", "存疑", "赞同", "关联"];
const palette = [
  ["重点原文", "#eab308"],
  ["概念定义", "#3991ef"],
  ["个人理解", "#46b66a"],
  ["疑问与批判", "#f15757"],
  ["跨章节关联", "#ab71eb"],
  ["待深入研究", "#e88730"],
];
// SQLite app_state is the single source of truth for reading assets. localStorage
// keys with the old names are only read once by migrateLegacyAssets().
const ASSET_KEYS = [
  "progress",
  "reading_log",
  "favorites",
  "layer_orders",
  "last_read",
  "graph_layouts",
];
const assetState = {
  progress: {},
  reading_log: {},
  favorites: [],
  layer_orders: {},
  last_read: { global: "", byBook: {} },
  graph_layouts: {},
};
// The pre-v2 template declares `let fav` in the same global lexical scope and
// #marks/details call toggle()/mark(). Keep that array as the live state array.
fav = assetState.favorites;
const assetGen = Object.fromEntries(ASSET_KEYS.map((key) => [key, 0]));
const assetTimers = {};
let assetDirty = new Set(),
  assetInflight = null,
  assetRetryTimer = null;

function assetObject(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}
function setAssetKey(key, value) {
  if (key === "favorites") {
    const list = Array.isArray(value)
      ? [...new Set(value.filter((id) => typeof id === "string"))]
      : [];
    assetState.favorites.splice(0, assetState.favorites.length, ...list);
    return;
  }
  if (key === "last_read") {
    const source = assetObject(value);
    assetState.last_read.global =
      typeof source.global === "string" ? source.global : "";
    const byBook = {};
    for (const [slug, id] of Object.entries(assetObject(source.byBook)))
      if (typeof id === "string" && id) byBook[slug] = id;
    assetState.last_read.byBook = byBook;
    return;
  }
  if (["progress", "reading_log", "layer_orders", "graph_layouts"].includes(key)) {
    const target = assetState[key],
      source = assetObject(value);
    for (const k of Object.keys(target)) delete target[k];
    Object.assign(target, structuredClone(source));
  }
}
function adoptAssetState(serverState, full = false) {
  if (!serverState || typeof serverState !== "object") return;
  for (const key of ASSET_KEYS) {
    if (Object.prototype.hasOwnProperty.call(serverState, key))
      setAssetKey(key, serverState[key]);
    else if (full) setAssetKey(key, undefined);
  }
}
function markAsset(key, delay = 0, reset = true) {
  assetGen[key]++;
  assetDirty.add(key);
  if (assetTimers[key] && (!reset || delay === 0)) return;
  clearTimeout(assetTimers[key]);
  const fire = () => {
    clearTimeout(assetTimers[key]);
    assetTimers[key] = null;
    flushAssets().catch(() => {});
  };
  assetTimers[key] = setTimeout(fire, delay);
}
async function flushAssets({ keepalive = false } = {}) {
  while (assetInflight) {
    try {
      await assetInflight;
    } catch {}
  }
  if (staleLibrary) throw Error("书库已变更，请保留未提交的编辑并刷新页面");
  if (!assetDirty.size) return;
  for (const key of ASSET_KEYS) {
    clearTimeout(assetTimers[key]);
    assetTimers[key] = null;
  }
  const run = (async () => {
    while (assetDirty.size) {
      const keys = [...assetDirty];
      assetDirty = new Set();
      const sent = {},
        patch = {};
      for (const key of keys) {
        sent[key] = assetGen[key];
        patch[key] = structuredClone(assetState[key]);
      }
      let result;
      try {
        result = await requestApi(
          "state_set",
          { patch, mode: "replace" },
          { keepalive },
        );
      } catch (error) {
        if (keepalive) {
          try {
            result = await requestApi("state_set", { patch, mode: "replace" });
          } catch (fallbackError) {
            error = fallbackError;
          }
        }
        if (result) {
          // handled below exactly like the keepalive response
        } else {
        for (const key of keys)
          if (assetGen[key] === sent[key]) assetDirty.add(key);
        throw error;
        }
      }
      if (result?.state) {
        for (const key of keys) {
          if (
            Object.prototype.hasOwnProperty.call(result.state, key) &&
            assetGen[key] === sent[key]
          )
            setAssetKey(key, result.state[key]);
        }
      }
    }
  })();
  assetInflight = run;
  try {
    await run;
  } catch (error) {
    if (!staleLibrary && !assetRetryTimer)
      assetRetryTimer = setTimeout(() => {
        assetRetryTimer = null;
        flushAssets().catch(() => {});
      }, 2500);
    throw error;
  } finally {
    if (assetInflight === run) assetInflight = null;
  }
}
function lastReadForBook(book) {
  const state = assetState.last_read,
    has = (id) => !!id && book.chapters.some((c) => c.id === id);
  const own = state.byBook?.[book.slug];
  return has(own) ? own : has(state.global) ? state.global : "";
}
function lastReadGlobal() {
  const state = assetState.last_read;
  if (by(state.global)) return state.global;
  for (const id of Object.values(state.byBook || {})) if (by(id)) return id;
  return "";
}
function setLastRead(book, id) {
  const state = assetState.last_read;
  state.byBook ??= {};
  if (state.global === id && state.byBook[book.slug] === id) return;
  state.global = id;
  state.byBook[book.slug] = id;
  markAsset("last_read", 0);
}
function toggleFavorite(el, id) {
  const list = assetState.favorites,
    at = list.indexOf(id);
  if (at >= 0) list.splice(at, 1);
  else list.push(id);
  fav = assetState.favorites;
  markAsset("favorites", 0);
  if (el?.isConnected) el.outerHTML = mark({ id });
}
window.toggle = toggleFavorite;
window.applyImportedAssetState = (incoming) => adoptAssetState(incoming, true);

function legacyAssetPatch() {
  const patch = {};
  const read = (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const parsed = (raw) => {
    if (raw == null) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  };
  const plain = (x) => !!x && typeof x === "object" && !Array.isArray(x);
  let p = parsed(read("progressV3"));
  if (plain(p)) {
    const out = {};
    for (const [id, value] of Object.entries(p))
      if (typeof value === "number" && Number.isFinite(value)) out[id] = value;
    patch.progress = out;
  }
  let log = parsed(read("readingLog"));
  if (plain(log)) {
    const out = {};
    for (const [date, entries] of Object.entries(log)) {
      if (!plain(entries)) continue;
      const day = {};
      for (const [id, value] of Object.entries(entries))
        if (typeof value === "number" && Number.isFinite(value)) day[id] = value;
      out[date] = day;
    }
    patch.reading_log = out;
  }
  let favorites = parsed(read("favorites"));
  if (Array.isArray(favorites))
    patch.favorites = [
      ...new Set(favorites.filter((id) => typeof id === "string")),
    ];
  let work = parsed(read("work"));
  if (plain(work) && plain(work.orders)) {
    const orders = {};
    for (const [scope, list] of Object.entries(work.orders))
      if (Array.isArray(list))
        orders[scope] = list.filter((id) => typeof id === "string");
    patch.layer_orders = orders;
  }
  let last = parsed(read("last"));
  const byBook = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("last-")) continue;
      const id = parsed(localStorage.getItem(key));
      if (typeof id === "string" && id) byBook[key.slice(5)] = id;
    }
  } catch {}
  if (typeof last === "string" || Object.keys(byBook).length)
    patch.last_read = {
      global: typeof last === "string" ? last : "",
      byBook,
    };
  const layouts = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("graph-v3-")) continue;
      const value = parsed(localStorage.getItem(key));
      if (plain(value)) layouts[key] = value;
    }
  } catch {}
  if (Object.keys(layouts).length) patch.graph_layouts = layouts;
  return patch;
}
let migrationRunning = false,
  assetUiReady = false;
async function migrateLegacyAssets() {
  if (migrationRunning) return false;
  let migrated = false;
  try {
    migrated = localStorage.getItem("stateMigratedV2") === "true";
  } catch {}
  if (migrated) {
    if (ws.orders !== undefined) {
      delete ws.orders;
      save("work", ws);
    }
    return true;
  }
  const patch = legacyAssetPatch();
  const keys = Object.keys(patch);
  migrationRunning = true;
  try {
    if (keys.length) {
      const result = await requestApi("state_set", { patch, mode: "merge" });
      if (result?.state) adoptAssetState(result.state, true);
      else adoptAssetState(patch);
      // work.orders is now an SQLite asset; keep the old raw key until the
      // merge above has really succeeded, then stop rewriting it inside work.
      delete ws.orders;
      save("work", ws);
    }
    localStorage.setItem("stateMigratedV2", "true");
    if (assetUiReady) render(true);
    return true;
  } catch (error) {
    if (typeof tip === "function") tip("阅读状态迁移失败，将重试：" + error.message);
    setTimeout(() => migrateLegacyAssets().catch(() => {}), 5000);
    return false;
  } finally {
    migrationRunning = false;
  }
}
let historyData = [],
  all = {},
  live = {},
  notes = [],
  layers = [],
  colors = palette,
  activeLayer = get("layer") || "first",
  cut = 0,
  from = "",
  to = "",
  only = "",
  picking = null,
  selected = "",
  conflicts = [],
  issues = [],
  net,
  repair = "",
  linkSource = "",
  pendingScroll = "",
  busy = false;
let ws = get("work") || {
  tabs: [],
  pins: [],
  left: true,
  right: true,
  axis: "horizontal",
  side: "",
  width: 245,
  rightWidth: 310,
  shelfView: "grid",
};
if (ws.shelfView !== "grid" && ws.shelfView !== "list") ws.shelfView = "grid";
const scheduleConfig = {
  enabled: true,
  backup: true,
  interval: 30,
  restored: false,
  backupAt: 0,
  error: "",
};
let lastSyncAt = 0,
  autoSyncTimer = null;
const remember = () => {
  if (!cut) save("work", ws);
};
const addUI = (tag, id) => {
  let e = document.createElement(tag);
  e.id = id;
  document.body.append(e);
  return e;
};
const panel = addUI("dialog", "panel"),
  pop = addUI("div", "pop"),
  toast = addUI("div", "toast");
let timer;
function tip(s, kind = "info") {
  const text = String(s ?? "");
  const resolved =
    kind !== "info"
      ? kind
      : /失败|错误|无效|异常|无法|越界/.test(text)
        ? "error"
        : /暂停|冲突|锁定|警告|请先/.test(text)
          ? "warn"
          : /已保存|成功|完成|已恢复|已导入|已导出|已建立|已复制/.test(text)
            ? "success"
            : "info";
  toast.dataset.kind = resolved;
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (toast.hidden = true), 3800);
}
toast.hidden = pop.hidden = true;
function modal(title, html, wide = false, dismissOutside = false, kind = "") {
  panel.setAttribute("closedby", dismissOutside ? "any" : "closerequest");
  const isAppearance = title === "外观与排版";
  const isCommand = kind === "command" || title === "搜索全书" || title === "命令与全局检索";
  const isDrawer = isAppearance || kind === "drawer";
  panel.className = [
    isAppearance ? "appearanceDrawer" : "",
    isDrawer ? "sideDrawer" : "",
    isCommand ? "commandPalette" : "",
    wide && !isDrawer && !isCommand ? "wideModal" : "",
  ]
    .filter(Boolean)
    .join(" ");
  panel.setAttribute("aria-labelledby","panelTitle");
  panel.innerHTML = `<div class="flex heading"><h2 id="panelTitle">${esc(title)}</h2><button type="button" class="push tool closeBtn" aria-label="关闭" title="关闭 (Esc)" onclick="panel.close()">${svg("X")}</button></div>${html}`;
  if (!panel.open) panel.showModal();
  else panel.querySelector(".closeBtn")?.focus({ preventScroll: true });
}
// Older browsers dispatch backdrop clicks on the dialog itself.
if (!("closedBy" in panel)) {
  const outside = (event) => {
    if (event.target !== panel || panel.getAttribute("closedby") !== "any")
      return false;
    const r = panel.getBoundingClientRect();
    return (
      event.clientX < r.left ||
      event.clientX >= r.right ||
      event.clientY < r.top ||
      event.clientY >= r.bottom
    );
  };
  let startedOutside = false;
  panel.addEventListener("pointerdown", (event) => {
    startedOutside = outside(event);
  });
  panel.addEventListener("click", (event) => {
    if (startedOutside && outside(event)) panel.close();
    startedOutside = false;
  });
}
function btn(t, fn, cls = "") {
  return `<button class="${cls}" onclick="${esc(fn)}">${esc(t)}</button>`;
}
function opts(arr, value) {
  return arr
    .map(
      ([k, v]) =>
        `<option value="${esc(k)}" ${String(k) === String(value) ? "selected" : ""}>${esc(v)}</option>`,
    )
    .join("");
}
let noteIndex;
function indexNotes() {
  const byChapter = new Map(),
    incoming = new Map(),
    outgoing = new Map(),
    linked = new Set(),
    names = new Map(),
    related = new Map();
  const append = (map, k, v) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(v);
  };
  for (const x of notes) {
    if (!names.has(x.title)) names.set(x.title, x);
    if (x.chapter) append(byChapter, x.chapter, x);
  }
  for (const x of notes) {
    const links = [...(x.links || [])];
    for (const e of links) {
      linked.add(e.id);
      if (e.type !== "关联") {
        append(related, e.id, x.id);
        append(related, x.id, e.id);
      }
    }
    for (const [, title] of (x.text || "").matchAll(
      /\[\[([^\]|]+)(?:\|.*?)?\]\]/g,
    )) {
      const target = names.get(title);
      if (target && !links.some((e) => e.id === target.id))
        links.push({ id: target.id, type: "引用" });
    }
    outgoing.set(x.id, links);
    for (const e of links) append(incoming, e.id, { node: x, type: e.type });
  }
  const layerColors = new Map(
    Object.values(all)
      .filter((l) => l.kind === "layer")
      .map((l, i) => [l.id, i]),
  );
  noteIndex = {
    paletteRev: all.palette?.rev,
    byChapter,
    incoming,
    outgoing,
    linked,
    related,
    layerColors,
  };
}
function refresh(delta) {
  if (!delta) {
    live = {};
    all = {};
  } else all = { ...all };
  for (const x of delta || historyData) {
    live[x.id] = x;
    if (!cut || x.at <= cut) all[x.id] = x;
  }
  const docs = Object.values(all).filter((x) => !x.deleted);
  layers = docs
    .filter(
      (x) => x.kind === "layer" && scopeOf(x) === scopeOf(all[activeLayer]),
    )
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  if (!layers.some((l) => l.id === activeLayer))
    activeLayer = layers[0]?.id || "first";
  if (!noteIndex || all.palette?.rev !== noteIndex.paletteRev) applyStyle();
  notes = docs
    .filter(
      (x) =>
        x.kind === "concept" || (x.kind === "note" && !all[x.layer]?.deleted),
    )
    .sort((a, b) => b.at - a.at);
  indexNotes();
}
let staleLibrary = false;
let epoch = "",
  cursor = 0,
  requestQueue = Promise.resolve();
function api(op, data = {}) {
  if (op === "chapters" || op === "search" || op === "pdf_chunk") return requestApi(op, data);
  const promise = requestQueue.then(() => requestApi(op, data));
  requestQueue = promise.catch(() => {});
  return promise;
}
async function requestApi(op, data, options = {}) {
  let res = await fetch("/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op, epoch, since: cursor, ...data }),
    keepalive: !!options.keepalive,
    signal: options.signal,
  });
  if (op === "pdf_chunk" && res.ok) return res.arrayBuffer();
  let r = await res.json();
  if (r.error?.startsWith("书库已变更，请保留") ||
      (epoch && r.epoch && r.epoch !== epoch && !["restore", "import_portable"].includes(op))) {
    staleLibrary = true;
    clearInterval(autoSyncTimer);
    const message = "书库已变更，请保留未提交的编辑并刷新页面";
    tip(message, "error");
    throw Error(message);
  }
  if (r.error) throw Error(r.error);
  if (r.schedule) {
    Object.assign(scheduleConfig, r.schedule);
    if (Array.isArray(r.conflicts)) conflicts = r.conflicts;
    if (Array.isArray(r.issues)) issues = r.issues;
    if (typeof r.at === "number") lastSyncAt = r.at;
    updateSyncBadge();
    resetAutoSyncTimer();
  }
  if (r.state && op !== "state_set" && (op === "load" || op === "restore" || op === "import_portable" || r.reset))
    adoptAssetState(r.state, true);
  if (r.history) {
    epoch = r.epoch;
    cursor = r.cursor;
    if (r.reset || r.history.length) {
      if (r.reset && op === "restore") {
        sessionStorage.removeItem("strokeHistory");
        undoStack.length = redoStack.length = 0;
      }
      if (r.reset) historyData = r.history;
      else {
        for (const item of r.history) historyData.push(item);
      }
      refresh(r.reset ? null : r.history);
    }
  }
  return r;
}
window.addEventListener("unhandledrejection", (e) => {
  tip(e.reason.message);
  if (panel.open) {
    let a = $("#error") || document.createElement("p");
    a.id = "error";
    a.textContent = e.reason.message;
    panel.prepend(a);
  }
});
async function persist(...items) {
  if (cut) throw Error("历史回放为只读，请返回现在");
  items = items.flatMap(x => x.pdfParts ? pdfReader.expand(x).reverse() : [x]);
  const r = await api("save", { items });
  if (!refreshMarks(r, items)) render(true);
  return r.saved;
}
// A stroke only changes painted text and counts. Keep the scroll containers and tabs.
function refreshMarks(result, items) {
  if (
    !current ||
    result.reset ||
    !items.length ||
    result.history.length !== items.length ||
    !items.every(
      (x) =>
        x.markType === "highlight" && x.chapter && !x.text && !x.links?.length,
    )
  )
    return false;
  const keys = new Set(items.map((x) => x.chapter));
  for (const pane of document.querySelectorAll(".pane")) {
    const k = pane.dataset.key;
    const root = pane.querySelector("article");
    if (root?.classList.contains("pdfRoot")) {
      pdfReader.repaint(root);
      for (const key of keys) updateTreeStats(key);
      continue;
    }
    if (!keys.has(k)) continue;
    if (!root) return false;
    for (const mark of root.querySelectorAll("mark[data-ids]:not(.pdfRegion)"))
      mark.replaceWith(document.createTextNode(mark.textContent));
    root.normalize();
    paint(pane, k);
    updateTreeStats(k);
  }
  if ($(".annotations")) $(".annotations").innerHTML = sidebar();
  if (navStamp) navStamp = null;
  return true;
}
function edges(x) {
  return noteIndex.outgoing.get(x.id) || [];
}
function refs(x) {
  const both = edges(x).map((e) => [e.id, e.type + " → "]);
  for (const { node, type } of noteIndex.incoming.get(x.id) || [])
    if (visible(node)) both.push([node.id, "← " + type + " "]);
  return both
    .filter(([id]) => all[id] && visible(all[id]) && !all[id].deleted)
    .map(([id, t]) =>
      btn(
        t + [displayName(all[id]), all[id].title].filter(Boolean).join(" · "),
        `openDoc('${id}')`,
        "chip",
      ),
    )
    .join("");
}
function chain(x) {
  const ids = new Set([x.id]);
  for (const id of ids) {
    for (const other of noteIndex.related.get(id) || []) {
      if (
        !ids.has(other) &&
        all[other] &&
        !all[other].deleted &&
        visible(all[other])
      )
        ids.add(other);
    }
  }
  if (ids.size < 2) return "";
  const list = Array.from(ids, (id) => all[id]).sort(
    (a, b) => a.created - b.created,
  );
  return list.length < 2
    ? ""
    : `<details><summary>思想演变 · ${list.length} 条</summary>${list
        .map(
          (n) =>
            `<div class="step"><small>${date(n.created)}</small><br>${btn(
              (n.links || [])
                .filter((e) => ids.has(e.id))
                .map((e) => e.type)
                .join(" ") +
                " " +
                n.title,
              `openDoc('${n.id}')`,
              "chip",
            )}<p>${esc(n.text)}</p></div>`,
        )
        .join("")}</details>`;
}
function docHtml(x, inlineActions = false) {
  const rels = refs(x);
  return `<div class="prose">${md.render(x.text || "")}</div>${inlineActions ? (rels ? `<div class="actions">${rels}</div>` : "") : `<div class="actions">${rels}${btn("局部图谱", `graph('${x.id}')`)}${x.kind === "concept" ? btn("全书出现位置", `conceptSearch('${x.id}')`) : ""}</div>`}${chain(x)}${evolution(x)}`;
}
function card(x, full = false) {
  let c = by(x.chapter);
  const dotColor = colors[x.color || 0]?.[1] || "var(--accent)";
  return `<section class="card ${selected === x.id ? "chosen" : ""}" data-id="${x.id}" onclick="if(!event.target.closest('button,a,summary,details'))jump('${x.id}')">
 <small class="cardMeta"><span class="metaLead"><i class="inkDot" style="background:${dotColor}"></i><span>${esc(displayName(x))} · ${esc(all[x.layer]?.title || "概念")}</span></span><time class="metaTime" title="${date(x.at)}">${shortDate(x.at)}</time></small>
 <h3>${esc(x.title)}</h3>
 ${c ? `<small>${esc(c.title.slice(0, 42))}</small>` : ""}
 ${x.quote ? `<blockquote>${esc(full ? x.quote : x.quote.slice(0, 120))}</blockquote>` : ""}
 ${full ? (x.text.length > 220 && by(sideIndex ? ws.side : current?.id) ? `<details><summary>展开长注释 · ${x.text.length} 字</summary>${docHtml(x, true)}</details>` : docHtml(x, true)) : `<div class="brief">${esc(x.text)}</div>`}
 <div class="actions">${c ? btn("定位", `jump('${x.id}')`) + btn("对照", `jump('${x.id}',!sideIndex,true)`) : ""}${btn("打开", `openDoc('${x.id}')`)}${editable(x) && !inkOnly(x) ? btn("编辑", `edit('${x.id}')`) + btn("追加", `follow('${x.id}')`) : ""}${btn("历史", `versions('${x.id}')`)}${full ? btn("局部图谱", `graph('${x.id}')`) + (x.kind === "concept" ? btn("全书出现位置", `conceptSearch('${x.id}')`) : "") : ""}${x.pending ? btn("待关联", `rematch('${x.id}')`) : ""}</div></section>`;
}
function openDoc(id) {
  panel.close();
  navigate("n-" + id);
}
function jump(id, side = false, explicit = false) {
  const x = all[id];
  if (!x.chapter) return openDoc(id);
  if (!by(x.chapter) || x.pending) {
    return rematch(id);
  }
  if (!explicit && !side && sideIndex && current) side = true;
  const target = side && current ? 1 : 0;
  if (!visible(x, target)) {
    if (all[x.layer]?.visible === false) return tip("请先显示该图层");
    const a = slot(target);
    a.savedLayers ??= {};
    a.savedLayers[scopeOf(all[x.layer])] = x.layer;
    if (scopeOf(all[a.layer]) === scopeOf(all[x.layer])) a.layer = x.layer;
    slot(target).solo = false;
    from = to = "";
  }
  selected = id;
  ws.right = true;
  ws.layers = false;
  ws.focus = false;
  panel.close();
  pendingScroll = id;
  go(x.chapter, side);
}
let peek = "";
function layout(k) {
  if (ws.focus && k !== "focus") {
    peek = peek === k ? "" : k;
    render(true);
    return;
  }
  peek = "";

  ws[k] = !ws[k];
  if (innerWidth <= 1000 && ws[k] && k !== "focus")
    ws[k === "left" ? "right" : "left"] = false;
  if (k !== "focus" && ws.focus) {
    ws.focus = false;
    ws[k] = true;
  }
  render(true);
}
function fullScreen() {
  return document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen();
}
function dragWidth(e, right) {
  e.target.setPointerCapture(e.pointerId);
  e.target.onpointermove = (m) => {
    const v = Math.max(
      180,
      Math.min(innerWidth * 0.4, right ? innerWidth - m.clientX : m.clientX),
    );
    ws[right ? "rightWidth" : "width"] = v;
    $(".desk").style.setProperty(right ? "--r" : "--l", v + "px");
  };
  e.target.onpointerup = () => {
    e.target.onpointermove = null;
    remember();
  };
}
function pane(id, second = false) {
  const c = paneDoc(id),
    book = by(id) && bookFor(id),
    seq = by(id)
      ? book.scope
        ? book.chapters.slice(0, book.epub?.primary ?? book.chapters.length)
        : chapters.filter((c) => !books[c.v].scope)
      : [],
    n = seq.indexOf(c);
  const target = (k) => `go('${k}',${second},event&&(event.ctrlKey||event.metaKey))`;
  const tid = activeTabId(+second);
  return `<div class="pane" data-key="${id}" data-side="${+second}" data-tid="${esc(tid)}"><div class="read">${book ? `<article>${book.pdf ? "" : c.body}</article><footer>${n > 0 ? btn("← 上一章", target(seq[n - 1].id)) : ""}${n >= 0 && seq[n + 1] ? btn("下一章 →", target(seq[n + 1].id)) : ""}</footer>` : !visible(c, +second) ? "<p>此笔记在当前图层不可见</p>" : card(c, true) + (!cut ? btn("建立关联", `startLink('${c.id}')`) : "")}</div></div>`;
}
let drawTicket = 0,
  navStamp;
function navigationStamp(left, right) {
  return JSON.stringify([
    left,
    right,
    !!ws.side,
    ws.axis,
    ws.focus,
    cut,
    repair,
    cursor,
    from,
    to,
    sideIndex,
    ws.diff,
    state.map((a) => [a.layer, a.solo]),
  ]);
}
function focusTree() {
  const key = sideIndex ? ws.side : current.id;
  const group = $('.toc details[data-volume="' + by(key)?.v + '"]');
  if (group) {
    group.open = true;
    toggleVolume(group);
  }
  for (const link of document.querySelectorAll(".toc [data-epub-chapter]")) {
    const active = link.dataset.epubChapter === key;
    link.classList.toggle("here", active);
    if (active)
      for (let parent = link.parentElement; parent && !parent.matches(".toc"); parent = parent.parentElement)
        if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  const row = $('.toc [data-progress="' + key + '"]')?.closest(".treeRow");
  $(".toc .treeRow.here")?.classList.remove("here");
  if (!row) return;
  row.classList.add("here");
  row.closest("details").open = true;
  for (
    let p = row.parentElement;
    p && !p.matches("aside");
    p = p.parentElement
  ) {
    if (p.classList.contains("children") && p.hidden)
      fold(
        p.previousElementSibling.querySelector(".twist"),
        p.previousElementSibling.querySelector("small").dataset.progress,
      );
  }
}

function render(keep = false) {
  const ticket = ++drawTicket;
  const linked = /^#([\w-]+)\?mark=([\w-]+)$/.exec(location.hash);
  if (linked) {
    const [,page,id] = linked, note = all[id];
    history.replaceState(null,"","#"+page);
    if (bookFor(page)?.pdf && !bookFor(page).archived && note && !note.deleted && note.chapter===page
        && !note.pending && all[note.layer]?.visible!==false) {
      return jump(id,false,true);
    }
    tip("批注已移动、隐藏或删除，请检查图层与书库");
  }
  const initial = location.hash.slice(1) || ws.last;
  const missing = [initial, ws.side].filter((k) => by(k) && !bookFor(k).pdf && !by(k).body);
  if (missing.length)
    return loadChapters(missing).then(() => {
      if (ticket === drawTicket) return render(keep);
    });
  flushPositions();
  captureLocation();

  if (innerWidth <= 1000 && !keep) ws.left = false;
  const oldPos = new Map(
    [...document.querySelectorAll(".pane,aside,.tabs")].map((p) => [
      p.dataset.key ? p.dataset.side + p.dataset.key : p.className,
      [p.scrollTop, p.scrollLeft],
    ]),
  );
  let id = location.hash.slice(1) || ws.last || "home";
  const obj = paneDoc(id);
  current = obj && !obj.deleted ? { ...obj, id } : null;
  ws.last = current ? id : "home";
  if (!paneDoc(ws.side) || paneDoc(ws.side).deleted) ws.side = "";
  if (!ws.side || !current) sideIndex = 0;
  ws.active = sideIndex;
  selectScope(sideIndex);
  if (ws.side) selectScope(1 - sideIndex);
  for (let i = 0; i < 2; i++) {
    const a = slot(i),
      k = i ? ws.side : current?.id;
    syncPaneTabs(a, i, k, pendingTabAction[i]);
    pendingTabAction[i] = null;
  }
  ws.tabs = state[0].tabs;
  ws.pins = state[0].pins;
  pop.hidden = true;
  remember();
  document.body.classList.toggle("reading", !!current);
  document.body.classList.toggle("immersive", !!current && !!ws.focus);
  const name = libraryName();
  const logo = $(".logo");
  if (logo) logo.title = name + " · 书架";
  updateRailState();
  document.title = current
    ? [current.title, bookFor(id)?.name, name].filter(Boolean).join(" · ")
    : name;
  if (!current) {
    bookHome();
    finishLocation();
    if (cut)
      main.insertAdjacentHTML(
        "afterbegin",
        btn("退出历史回放", "setTime(0)", "chip"),
      );
    return;
  }
  if (by(id) && !cut) {
    vol = current.v;
    save("volume", vol);
    setLastRead(books[current.v], id);
  }
  const left = (ws.left && !ws.focus) || (ws.focus && peek === "left"),
    right = (ws.right && !ws.focus) || (ws.focus && peek === "right");
  const reuse =
    !keep && $(".desk") && navStamp === navigationStamp(left, right);
  if (reuse) {
    for (const [i, frameNode] of [
      ...main.querySelectorAll(".frame"),
    ].entries()) {
      const key = i ? ws.side : id;
      const tid = activeTabId(i);
      const paneEl = frameNode.querySelector(".pane");
      if (paneEl.dataset.key !== key)
        frameNode.outerHTML = frame(key, i);
      else {
        frameNode.classList.toggle("focused", i === sideIndex);
        if (paneEl.dataset.tid !== tid) {
          paneEl.dataset.tid = tid;
          paneEl.scrollTop = get("scroll-tab-" + tid) ?? get("scroll-" + i + key) ?? 0;
          percent(paneEl);
        }
        if (ws.side && frameNode.querySelector(".tabs"))
          frameNode.querySelector(".tabs").outerHTML = tabs(i, key);
      }
    }
    if (!ws.side && $(".inlineTabs"))
      $(".inlineTabs").outerHTML = tabs(0, id, true);
    if (right) $(".annotations").innerHTML = sidebar();
    if (left) focusTree();
  } else {
    main.innerHTML = `<div class="toolbar tools">${!ws.side ? tabs(0, id, true) : ""}<div class="topControls"><button type="button" class="tool backStep" title="返回上个位置 (Alt+←)" aria-label="返回上个位置" onclick="trailMove(-1)">${svg("ArrowLeft")}</button><button type="button" class="tool nextStep" title="前往下个位置 (Alt+→)" aria-label="前往下个位置" onclick="trailMove(1)">${svg("ArrowRight")}</button><button type="button" onclick="layout('left')" title="目录 (Alt+1)">${svg("PanelLeft")}<span>目录</span></button>
 <div class="combo"><button type="button" onclick="split()">${svg("Columns2")}<span>分屏</span></button>${tool("ChevronDown", "选择分屏模式", "splitMenu(this)")}</div>
 ${btn("对照选书", "openInPane()", "chooseCompare")}${btn(ws.focus ? "退出专注" : "专注", "layout('focus')")}${tool("Maximize", "全屏", "fullScreen()")}${tool("Undo2", "撤销高亮 Ctrl+Z", "replay(true)")}${tool("Redo2", "重做高亮 Ctrl+Y", "replay(false)")}${cut ? btn("回放 " + date(cut) + " · 返回现在", "setTime(0)", "chip") : ""}${repair ? btn("取消重新关联", "repair='';render(true)", "chip") : ""}${linkSource ? btn("已记录关联起点 · 取消", "cancelLinkSource()", "chip linkSource") : ""}<button type="button" onclick="layout('right')" title="注释 / 图层 (Alt+2)">${svg("PanelRight")}<span>注释 / 图层</span></button></div></div>
 <div class="desk" style="--l:${ws.width}px;--r:${ws.rightWidth}px">
 ${left ? `<aside class="toc">${treeHTML()}</aside><div class="grip" onpointerdown="dragWidth(event,false)"></div>` : ""}
 <div class="pages ${ws.axis}" style="--ratio:${ws.ratio || 50}%">${frame(id, 0)}${ws.side ? '<div class="divider" onpointerdown="sizePages(event)"></div>' + frame(ws.side, 1) : ""}</div>
 ${right ? `<div class="grip" onpointerdown="dragWidth(event,true)"></div><aside class="annotations">${sidebar()}</aside>` : ""}</div>`;
  }
  navStamp = navigationStamp(left, right);
  const pdfJobs = [];
  document.querySelectorAll(".pane").forEach((p) => {
    if (reuse && p.onscroll) return;
    const k = p.dataset.key;
    if (by(k) && bookFor(k).pdf) {
      pdfJobs.push(mountPdfPane(p,k));
      p.onscroll = () => syncScroll(p);
      return;
    } else if (by(k)) paint(p, k);
    if (by(k) && bookFor(k).epub) {
      const root=p.querySelector("article");
      root.dataset.epubBook=bookFor(k).slug;
      epubLayout(root,bookFor(k).slug,webEpubImage);
    }
    p.onscroll = () => onPaneScroll(p, k);
    const tid = p.dataset.tid;
    p.scrollTop =
      (tid ? get("scroll-tab-" + tid) : undefined) ??
      oldPos.get(p.dataset.side + k)?.[0] ??
      get("scroll-" + p.dataset.side + k) ??
      0;
    percent(p);
  });
  if (keep)
    for (const p of document.querySelectorAll("aside,.tabs")) {
      let pos = oldPos.get(p.className);
      if (pos) p.scrollTo(pos[1], pos[0]);
    }
  else $(".toc .here")?.scrollIntoView({ block: "center" });
  if (pdfJobs.length) return Promise.all(pdfJobs).then(()=>{
    if (ticket === drawTicket) completeReadingView();
  });
  completeReadingView();
}
function completeReadingView() {
  finishLocation(revealEpub());
  warmAdjacent();
  $(".tabs .here")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  if (pendingScroll) {
    const k = pendingScroll;
    pendingScroll = "";
    const markEl = $(
      '.pane[data-side="' + sideIndex + '"] mark[data-ids~="' + k + '"]',
    );
    if (markEl) {
      if (!pdfReader.reveal(markEl)) markEl.scrollIntoView({ block: "center" });
      flash(k);
    } else rematch(k);
  }
}
const pendingPositions = new Map();
let saveTimer;
function flushPositions() {
  for (const [key, val] of pendingPositions) save(key, val);
  pendingPositions.clear();
}
function onPaneScroll(p, k) {
  if (!p.isConnected) return;
  const value = percent(p);
  if (!cut) {
    pendingPositions.set("scroll-" + p.dataset.side + k, p.scrollTop);
    if (p.dataset.tid) pendingPositions.set("scroll-tab-" + p.dataset.tid, p.scrollTop);
    recordProgress(p, value);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushPositions, 160);
  }
  syncScroll(p);
}
window.addEventListener("pagehide", flushPositions);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushPositions();
});
function percent(p) {
  const value = Math.min(
    100,
    Math.max(
      0,
      Math.round(
        (100 * p.scrollTop) / Math.max(1, p.scrollHeight - p.clientHeight),
      ),
    ),
  );
  if (p.progressValue !== value) {
    p.progressValue = value;
    const f = p.closest(".frame");
    f.querySelector(".positionBar").style.transform =
      "scaleX(" + value / 100 + ")";
    f.querySelector(".percent").textContent = value + "%";
  }
  return value;
}
function flash(id) {
  document
    .querySelectorAll(".chosen")
    .forEach((el) => el.classList.remove("chosen"));
  const el = $('.annotations [data-id="' + id + '"]');
  el?.classList.add("chosen");
  el?.scrollIntoView({ block: "nearest" });
  document
    .querySelectorAll('mark[data-ids~="' + id + '"]')
    .forEach((e) =>
      e.animate(
        [
          { outline: "3px solid #db8c23" },
          { outline: "3px solid transparent" },
        ],
        1500,
      ),
    );
}

function anchor(text, start, end, c) {
  return {
    chapter: c.id,
    book: books[c.v].name,
    chapterTitle: c.title,
    start,
    quote: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - 32), start),
    suffix: text.slice(end, end + 32),
  };
}
function locate(s, x) {
  if (!x.quote) return -1;
  if (Array.isArray(x.pdfBoxes)) {
    const offset = pdfReader.exactOffset(s, x);
    if (offset >= 0) return offset;
  }
  let hits = [],
    i = -1;
  while ((i = s.indexOf(x.quote, i + 1)) >= 0) hits.push(i);
  if (hits.length === 1) return hits[0];
  const match = hits.filter(
    (i) =>
      s.slice(0, i).endsWith(x.prefix) &&
      s.slice(i + x.quote.length).startsWith(x.suffix),
  );
  return match.length === 1 ? match[0] : -1;
}
function paint(p, k, root = p.querySelector("article")) {
  const s = root.textContent;
  root.original = s;
  by(k).plain = s;
  const i = +p.dataset.side;
  let ranges = (noteIndex.byChapter.get(k) || [])
    .filter((x) => visible(x, i))
    .map((x) => ({ x, i: locate(s, x) }))
    .filter((a) => a.i >= 0);
  if (!ranges.length) return;
  root.markStarts = new Map(ranges.map((r) => [r.x.id, r.i]));
  ranges.sort((a, b) => a.i - b.i);
  let cursor = 0,
    hits = [];
  let walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT),
    nodes = [],
    offset = 0;
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (let node of nodes) {
    let start = offset;
    offset += node.length;
    hits = hits.filter((r) => r.i + r.x.quote.length > start);
    while (cursor < ranges.length && ranges[cursor].i < offset)
      hits.push(ranges[cursor++]);
    if (!hits.length) continue;
    let cuts = [
      ...new Set([
        start,
        offset,
        ...hits.flatMap(({ i, x }) => [
          Math.max(i, start),
          Math.min(i + x.quote.length, offset),
        ]),
      ]),
    ].sort((a, b) => a - b);
    let frag = document.createDocumentFragment();
    for (let j = 1; j < cuts.length; j++) {
      let a = cuts[j - 1],
        txt = node.data.slice(a - start, cuts[j] - start),
        group = hits
          .filter(({ i, x }) => a >= i && a < i + x.quote.length)
          .map((r) => r.x);
      if (!group.length) {
        frag.append(txt);
        continue;
      }
      let m = document.createElement("mark");
      m.textContent = txt;
      m.dataset.ids = group.map((x) => x.id).join(" ");
      decorate(m, group, i, a, root);
      frag.append(m);
    }
    node.replaceWith(frag);
  }
}
document.addEventListener("pointerdown", (e) => {
  if (!pop.contains(e.target)) pop.hidden = true;
});
document.addEventListener("dblclick", (e) => {
  const para = e.target.closest("article p,article li,article h2");
  if (para) {
    getSelection().selectAllChildren(para);
    selection();
  }
});
function selection() {
  const sel = getSelection();
  if (sel.isCollapsed || panel.open || cut) return;
  const r = sel.getRangeAt(0),
    root = r.startContainer.parentElement.closest("article");
  if (!root || !root.contains(r.endContainer) || !r.toString().trim()) return;
  const key = root.closest(".pane").dataset.key;
  if (root.classList.contains("pdfRoot")) {
    picking = pdfReader.selection(root, r, bookFor(key));
    if (!picking) return;
  } else {
    const pre = r.cloneRange();
    pre.selectNodeContents(root);
    pre.setEnd(r.startContainer, r.startOffset);
    const start = pre.toString().length;
    picking = anchor(root.textContent, start, start + r.toString().length, by(key));
  }
  const rect = r.getBoundingClientRect();
  if (continuous && !repair) return highlight(lastInk);
  const ranges = strokes(pdfReader.layerFor(root, picking.chapter).textContent);
  pop.innerHTML = repair
    ? btn("确认重新关联", "rebind()")
    : paintButtons(colors.findIndex((_, i) => covered(ranges, i)));
  place(rect, "edit");
}
document.addEventListener("pointerup", (e) => {
  if (e.target.closest("article")) setTimeout(selection, 15);
});
document.addEventListener("selectionchange", () => {
  if (
    getSelection().isCollapsed &&
    !pop.matches(":hover") &&
    pop.dataset.mode !== "edit"
  )
    pop.hidden = true;
});
function draft(a = {}, kind = "note") {
  return {
    kind,
    markType: "annotation",
    title: a.quote?.trim().slice(0, 22).replace(/\s+/g, " ") || "",
    text: "",
    links: [],
    color: 0,
    ...(kind === "note" ? { layer: activeLayer } : {}),
    ...a,
  };
}
async function connectSelection() {
  pop.hidden = true;
  if (!linkSource) {
    linkSource = await persist(draft(picking));
    tip("已记录关联起点，请选取另一段原文并点击“完成关联”");
    render(true);
    return;
  }
  const source = linkSource;
  const linked = await persist({
    ...draft(picking),
    links: [{ id: source, type: "关联" }],
  });
  linkSource = "";
  tip("双向关联已建立");
  linkedNoteDialog(linked, source);
}
function startLink(id) {
  if (!all[id]) return;
  if (panel.open) panel.close();
  pop.hidden = true;
  linkSource = id;
  render(true);
  tip("已记录关联起点，请选择另一段原文并点击“完成关联”");
}
function cancelLinkSource() {
  linkSource = "";
  render(true);
  tip("已取消关联起点");
}
function linkedNoteDialog(id, sourceId) {
  const source = all[sourceId];
  modal(
    "关联已建立",
    `<p>已把这条摘录与${source ? "「" + esc(source.title || "关联起点") + "」" : "关联起点"}连接。可立即修改关系类型、链接目标，或补充批注内容。</p>
 <div class="actions">${btn("编辑关联笔记（关系类型/批注）", `edit('${id}')`, "pill")}${btn("编辑起点笔记", `edit('${sourceId}')`)}${btn("查看关联笔记", `openDoc('${id}')`)}</div>`,
  );
}
function follow(id) {
  const { chapter, book, chapterTitle, start, quote, prefix, suffix, pdfBoxes, pdfRect } = all[id];
  edit("", {
    chapter,
    book,
    chapterTitle,
    start,
    quote,
    prefix,
    suffix,
    pdfBoxes,
    pdfRect,
    links: [{ id, type: "补充" }],
  });
}
let editing;
function edit(id = "", a = {}, kind = "note") {
  pop.hidden = true;
  if (
    !id &&
    kind === "note" &&
    (!editable({ layer: activeLayer }) || all[activeLayer]?.visible === false)
  )
    return tip("请选择可见且未锁定的图层");
  if (id && !editable(all[id])) return tip("请先切换到该图层并解锁");
  editing = id ? structuredClone(all[id]) : draft(a, kind);
  let x = editing;
  modal(
    x.kind === "concept" ? "概念词条" : "阅读注释",
    `<form id="editor">
 ${x.quote ? `<blockquote>${esc(x.quote)}</blockquote>` : ""}
 <input id="title" aria-label="笔记标题" placeholder="标题" required value="${esc(x.title)}">
 ${
   x.kind === "note"
     ? `<div class="actions"><select id="layer">${opts(
         layers.filter((l) => l.id === activeLayer).map((l) => [l.id, l.title]),
         x.layer,
       )}</select><select id="color">${opts(
         colors.map(([s], i) => [i, s]),
         x.color,
       )}</select></div>`
     : ""
 }
 <textarea id="text" aria-label="笔记正文" aria-keyshortcuts="Control+Enter" rows="7" placeholder="支持 Markdown、[[概念词条]] 和 #标签">${esc(x.text)}</textarea>
 <div id="links"></div><div class="actions"><select id="rel">${opts(types.map((t) => [t, t]))}</select><select id="dest"><option value="">关联已有笔记或概念…</option>${opts(notes.filter((n) => n.id !== id && visible(n) && !inkOnly(n)).map((n) => [n.id, [displayName(n), n.title].filter(Boolean).join(" · ")]))}</select><button type="button" onclick="addLink()">添加关联</button></div>
 <div class="actions"><button class="pill">保存</button></div></form>
 <div class="actions">${id ? btn("移入回收站", `trash('${id}')`) + btn("作为关联起点", `startLink('${id}')`) : ""}${x.chapter && id ? btn("重新定位", `manual('${id}')`) : ""}</div>`,
  );
  drawLinks();
  $("#editor").onsubmit = async (e) => {
    e.preventDefault();
    const t = $("#title").value.trim();
    if (
      !t ||
      notes.some(
        (y) =>
          y.id !== id &&
          y.kind === "concept" &&
          y.title === t &&
          x.kind === "concept",
      )
    )
      throw Error("请填写不重复的概念名或有效标题");
    const data = { ...x, title: t, text: $("#text").value };
    if ($("#layer"))
      Object.assign(data, {
        layer: $("#layer").value,
        color: +$("#color").value,
      });
    selected = await persist(data);
    panel.close();
    flash(selected);
    tip("已保存");
  };
  $("#text").onkeydown = e => {
    if (!e.isComposing && e.ctrlKey && e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) e.target.form.requestSubmit();
    }
  };
  $("#text").focus();
}
function drawLinks() {
  $("#links").innerHTML = (editing.links || [])
    .map(
      (e, i) =>
        `<div class="row linkEdit"><select aria-label="关联类型" onchange="editing.links[${i}].type=this.value">${opts(types.map((t) => [t, t]), e.type)}</select>${btn(`${all[e.id]?.title || "已删除"} ×`, `event.preventDefault();editing.links.splice(${i},1);drawLinks()`, "chip")}</div>`,
    )
    .join("");
}
function addLink() {
  const id = $("#dest").value,
    type = $("#rel").value;
  if (!id) return;
  editing.links ??= [];
  if (!editing.links.some((e) => e.id === id && e.type === type)) {
    editing.links.push({ id, type });
    drawLinks();
  }
  const dest = $("#dest");
  dest.value = "";
  dest.dispatchEvent(new Event("change", { bubbles: true }));
}
async function trash(id) {
  await persist({ ...all[id], deleted: true });
  panel.close();
  tip("已移入回收站");
}
function versions(id) {
  modal(
    "版本历史",
    historyData
      .filter((x) => x.id === id && (!cut || x.at <= cut))
      .reverse()
      .map(
        (x) =>
          `<section class="card"><small>${date(x.at)} · v${x.rev}</small><h3>${esc(x.title)}</h3><p>${esc(x.text)}</p>${cut ? "" : btn("恢复此版本", `recover('${id}',${x.rev})`)}</section>`,
      )
      .join(""),
  );
}
async function recover(id, rev) {
  if (!editable(live[id])) throw Error("请切换到该图层并解锁");
  const x = historyData.find((x) => x.id === id && x.rev === rev);
  await persist({ ...x, rev: live[id].rev, deleted: false });
  panel.close();
}
async function checkAnchors(background = false) {
  const keys = [...new Set(notes.filter((x) => x.quote).map((x) => x.chapter))];
  for (let i = 0; i < keys.length; i += 8) {
    await loadChapters(keys.slice(i, i + 8));
    if (background) await new Promise((resolve) => setTimeout(resolve, 12));
  }
  const cache = {},
    items = [];
  for (const x of notes.filter((x) => x.quote)) {
    if (background && by(x.chapter) && !by(x.chapter).body && !by(x.chapter).plain) continue;
    if (!cache[x.chapter] && by(x.chapter)?.plain)
      cache[x.chapter] = by(x.chapter).plain;
    if (!cache[x.chapter]) {
      let el = document.createElement("article");
      el.innerHTML = by(x.chapter)?.body || "";
      cache[x.chapter] = el.textContent;
    }
    let pending = locate(cache[x.chapter], x) < 0;
    if (pending !== !!x.pending && !all[x.layer]?.locked)
      items.push({ ...x, pending });
  }
  if (items.length && !cut) return persist(...items);
}
let candidates = [];
async function rematch(id) {
  await loadChapters([all[id].chapter]);
  if (cut || all[live[id].layer]?.locked) throw Error("请退出回放并解锁图层");
  const x = all[id],
    c = by(x.chapter);
  candidates = [];
  if (c) {
    let div = document.createElement("div");
    div.innerHTML = c.body;
    let grams = (s) => new Set([...s].map((a, i) => s.slice(i, i + 2))),
      a = grams(x.quote);
    candidates = [...div.querySelectorAll("p,h2,li")]
      .map((el) => {
        const b = grams(el.textContent),
          score = [...b].filter((g) => a.has(g)).length / (a.size + b.size);
        let r = document.createRange();
        r.selectNodeContents(div);
        r.setEndBefore(el);
        const i = r.toString().length;
        return {
          score,
          ...anchor(div.textContent, i, i + el.textContent.length, c),
        };
      })
      .filter((y) => y.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  }
  modal(
    "确认原文位置",
    `<blockquote>${esc(x.original || x.quote)}</blockquote>${btn("手动选择新位置", `manual('${id}')`, "pill")}<p>相似段落 · 确认后关联整段</p>${candidates.map((y, i) => `<section class="card">${esc(y.quote)}${btn("关联此段", `repair='${id}';rebind(candidates[${i}])`)}</section>`).join("")}`,
  );
}
function manual(id) {
  repair = id;
  panel.close();
  const b = identifyBook(all[id]);
  if (by(all[id].chapter)) go(all[id].chapter);
  else if (b) go(bookStart(b));
  tip("在正文中重新选择词句或段落");
}
async function rebind(a = picking) {
  let x = all[repair];
  if (scopeOf(bookFor(a.chapter)) !== scopeOf(all[x.layer]))
    return tip("请在原图书的章节内选择位置");
  await persist({
    ...x,
    ...a,
    pending: false,
    original: x.original || x.quote,
  });
  repair = "";
  pop.hidden = true;
  panel.close();
  render(true);
}

function manageColors() {
  const raw = all.palette?.colors || palette,
    theme = themeId(),
    painted = Object.keys(prefs.paints?.[theme] || {}).length > 0;
  modal(
    "高亮类型",
    `${
      painted
        ? '<p class="dim paletteHint">当前主题有自定义覆写色，此处修改的是全局默认色</p>'
        : ""
    }` +
      raw
      .map(
        ([n, c], i) =>
          `<div class="row"><input id="name${i}" value="${esc(n)}"><input type="color" id="col${i}" value="${c}"></div>`,
      )
      .join("") + btn("保存", "saveColors()", "pill"),
  );
}
async function saveColors() {
  const raw = all.palette?.colors || palette;
  await persist({
    ...all.palette,
    id: "palette",
    kind: "colors",
    colors: raw.map((_, i) => [$("#name" + i).value, $("#col" + i).value]),
  });
  panel.close();
}
function center(kind = "note") {
  const allLayers = Object.values(all)
    .filter((l) => l.kind === "layer" && !l.deleted)
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  modal(
    kind === "concept" ? "概念词典" : "注释中心",
    `<div class="actions"><input placeholder="搜索原文、笔记、#标签、章节" id="q" oninput="filterNotes()"><select id="volume" onchange="filterNotes()"><option value="">全部图书</option>${opts(bookOptions())}</select><select id="centerLayer" onchange="filterNotes()"><option value="">所有图层</option>${opts(allLayers.map((l) => [l.id, layerOptionLabel(l)]))}</select><select id="scope" onchange="filterNotes()">${opts(
      [
        ["all", "截至当前层 · 全部日期"],
        ["visible", "当前图层与时间"],
        ["pending", "待重新关联"],
        ["deleted", "回收站"],
      ],
    )}</select>${btn("＋ 新建", `edit('',{},'${kind}')`, "pill")}</div><div id="cards" data-kind="${kind}"></div>`,
    true,
    true,
  );
  filterNotes();
}
function filterNotes() {
  let q = $("#q").value.toLowerCase(),
    scope = $("#scope").value,
    b = $("#volume").value,
    l = $("#centerLayer")?.value || "";
  let list = Object.values(all)
    .filter(
      (x) =>
        (x.kind === "concept" || (!all[x.layer]?.deleted && layerAllowed(x))) &&
        (!inkOnly(x) || scope === "pending" || scope === "deleted"),
    )
    .filter(
      (x) =>
        x.kind === $("#cards").dataset.kind &&
        (!b || identifyBook(x) === books[+b]) &&
        (!l || x.layer === l) &&
        [x.title, x.text, x.quote, x.chapterTitle]
          .join(" ")
          .toLowerCase()
          .includes(q) &&
        (scope === "deleted"
          ? x.deleted
          : !x.deleted &&
            (scope === "visible"
              ? visible(x)
              : scope === "pending"
                ? x.pending
                : true)),
    );
  $("#cards").innerHTML =
    list
      .sort((a, b) => b.at - a.at)
      .map((x) =>
        scope === "deleted"
          ? `<div class="card">${esc(x.title)} ${btn("恢复", `recover('${x.id}',${x.rev})`)}</div>`
          : card(x),
      )
      .join("") || '<p class="empty dim">暂无条目</p>';
}
function updateSyncBadge() {
  const btnEl = $("#sync");
  if (!btnEl) return;
  const count = conflicts.length + issues.length;
  const label = count
    ? "同步 · " + count
    : scheduleConfig.restored
      ? "同步暂停"
      : "同步";
  btnEl.title = label;
  btnEl.setAttribute("aria-label", label);
  const badgeEl = btnEl.querySelector(".railBadge");
  if (badgeEl) {
    badgeEl.textContent = count ? String(count) : scheduleConfig.restored ? "!" : "";
    badgeEl.hidden = !count && !scheduleConfig.restored;
  } else {
    btnEl.textContent = label;
  }
}
function resetAutoSyncTimer() {
  if (autoSyncTimer) {
    clearInterval(autoSyncTimer);
    autoSyncTimer = null;
  }
  if (!scheduleConfig.enabled || scheduleConfig.restored) return;
  const ms = Math.max(10, Math.min(3600, Number(scheduleConfig.interval) || 30)) * 1000;
  autoSyncTimer = setInterval(() => {
    if (
      scheduleConfig.enabled &&
      !scheduleConfig.restored &&
      !panel.open &&
      !busy &&
      !conflicts.length &&
      !cut &&
      !document.hidden
    )
      syncNow(false).catch((e) => tip("同步失败 " + e.message, "error"));
  }, ms);
}
async function syncNow(show = true, decision = {}) {
  if (busy || cut) return;
  if (!show && scheduleConfig.restored) return;
  if (
    show &&
    scheduleConfig.restored &&
    !Object.keys(decision || {}).length &&
    !(await askConfirm(
      "恢复或导入后首次同步。将检查现有 Markdown 文件，差异需确认。继续吗？",
    ))
  )
    return;
  busy = true;
  try {
    const before = cursor;
    const r = await api("sync", { decision, automatic: !show });
    conflicts = r.conflicts || [];
    issues = r.issues || [];
    if (r.reset || cursor !== before) render(true);
    updateSyncBadge();
    if (show) {
      const c = conflicts[0],
        x = c && live[c.id];
      modal(
        "Obsidian · 增量同步",
        `<p>写入 ${r.changed} 个文件 · ${conflicts.length} 个冲突</p><p>${esc(issues.join(" · "))}</p>
 ${
   c
     ? `<h3>${esc(c.path)}</h3><div class="pair"><div>网站 · ${esc(x.title)} ${x.deleted ? "已删除" : ""}<pre>${esc(x.text)}</pre></div><div>外部 · ${esc(c.title)} ${c.deleted ? "已删除" : ""}<pre>${esc(c.text)}</pre></div></div>
 <input id="mergedTitle" aria-label="合并标题" value="${esc(x.title)}"><textarea id="merged" aria-label="合并正文" rows="6">${esc(x.text)}</textarea><div class="actions">${["local", "external", "merge"].map((k, i) => btn(["保留网站版", "采用外部版", "保存人工合并"][i], `resolveConflict('${k}')`, "chip")).join("")}</div>`
     : `同步完成。${scheduleConfig.enabled ? "自动同步已开启 · 每 " + scheduleConfig.interval + " 秒检查一次。" : "自动同步已关闭，可在设置中开启。"}`
 }`,
        true,
      );
    }
  } finally {
    busy = false;
  }
}
function resolveConflict(use) {
  return syncNow(true, {
    ...conflicts[0],
    use,
    text: $("#merged").value,
    title: $("#mergedTitle").value,
  });
}
async function showSettingsError(err) {
  const msg = err?.message || String(err);
  tip(msg, "error");
  const alertEl = $("#settingsAlert");
  if (alertEl && panel.open) {
    alertEl.textContent = msg;
    alertEl.hidden = false;
    alertEl.scrollIntoView({ block: "nearest" });
  } else {
    try {
      await settings("list", {}, msg);
    } catch {}
  }
}
async function portable() {
  try {
    const r = await api("portable", {includeOriginals: !!$("#includeOriginals")?.checked});
    modal(
      "迁移包已校验",
      "<p>" +
        esc(r.path) +
        "</p><p>标准迁移包（study-portable-2）包含 SQLite 数据库、知识库与网页程序，可在网页版或桌面版直接导入互迁。</p>",
    );
  } catch (err) {
    showSettingsError(err);
  }
}
async function importPortableUpload(input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (
    !(await askConfirm(
      `确认导入迁移包「${file.name}」？当前数据库与知识库将先自动备份归档，导入后自动同步将暂停直至手动检查。`,
    ))
  )
    return;
  try {
    tip("正在上传并校验迁移包…");
    const res = await fetch("/api/import-portable", {
      method: "POST",
      headers: { "Content-Type": "application/zip", "X-Study-Epoch": epoch },
      body: file,
    });
    const r = await res.json();
    if (!res.ok || r.error) throw Error(r.error || "迁移包导入失败");
    sessionStorage.clear();
    tip("迁移包导入成功，即将刷新…", "success");
    location.reload();
  } catch (err) {
    showSettingsError(err);
  }
}
async function importPortableFile(name) {
  if (
    !(await askConfirm(
      `确认导入备份目录中的迁移包「${name}」？当前数据库与知识库将先自动备份归档，导入后自动同步将暂停直至手动检查。`,
    ))
  )
    return;
  try {
    await api("import_portable", { name });
    sessionStorage.clear();
    location.reload();
  } catch (err) {
    showSettingsError(err);
  }
}
async function saveSchedule() {
  const enabled = !!$("#autoSyncEnabled")?.checked;
  const backup = !!$("#autoBackupEnabled")?.checked;
  const interval = Math.max(
    10,
    Math.min(3600, parseInt($("#autoSyncInterval")?.value || "30", 10) || 30),
  );
  await api("schedule", { enabled, backup, interval });
  tip("已保存自动任务设置", "success");
  settings();
}
const PREF_UI_KEYS = [
  "appearance",
  "profiles",
  "work",
  "recentQ",
  "trail",
  "trailAt",
  "lastInk",
];
const PREF_LEGACY_UI = new Set([
  ...PREF_UI_KEYS,
  "layer",
  "dark",
  "size",
  "volume",
  "libraryName",
  "treeOpen",
]);
function collectUiPrefs() {
  const out = {};
  for (const key of PREF_UI_KEYS) {
    let raw;
    try {
      raw = localStorage.getItem(key);
    } catch {
      raw = null;
    }
    if (raw === null) continue;
    if (key === "work") {
      try {
        const w = JSON.parse(raw);
        if (w && typeof w === "object" && !Array.isArray(w)) {
          delete w.orders;
          out[key] = JSON.stringify(w);
        }
      } catch {}
    } else out[key] = raw;
  }
  return out;
}
async function readCustomFontsForExport() {
  if (
    !window.indexedDB ||
    (indexedDB.databases &&
      !(await indexedDB.databases()).some((x) => x.name === "ismism-font"))
  )
    return [];
  const db = await new Promise((ok, no) => {
    const q = indexedDB.open("ismism-font", 1);
    q.onupgradeneeded = () => q.result.createObjectStore("fonts");
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  });
  const rows = await new Promise((ok, no) => {
    const q = db.transaction("fonts").objectStore("fonts").getAll();
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  });
  db.close();
  return Promise.all(
    rows.map(
      (x) =>
        new Promise((ok, no) => {
          const r = new FileReader();
          r.onload = () => ok({ name: x.name, data: String(r.result).split(",")[1] });
          r.onerror = () => no(r.error);
          r.readAsDataURL(new Blob([x.bytes]));
        }),
    ),
  );
}
async function exportPrefsJson() {
  const bundle = {
    format: "study-preferences-2",
    settings: collectUiPrefs(),
    fonts: await readCustomFontsForExport(),
  };
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(bundle)], { type: "application/json" }),
  );
  link.download = "书房配置-" + Date.now() + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  tip(`已导出界面配置 JSON（含 ${bundle.fonts.length} 个字体）`, "success");
}
async function importPrefsJson(input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const bundle = JSON.parse(await file.text());
  const format = bundle?.format;
  if (
    !["study-preferences-1", "study-preferences-2"].includes(format) ||
    !Array.isArray(bundle.fonts) ||
    !bundle.settings ||
    typeof bundle.settings !== "object" ||
    Array.isArray(bundle.settings)
  )
    throw Error("请选择由本书房导出的配置文件");
  const plain = (x) => !!x && typeof x === "object" && !Array.isArray(x);
  const parse = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const isScroll = (k) => /^scroll-[01]/.test(k);
  const isLegacyLast = (k) => /^last-/.test(k) && k !== "lastInk";
  const isGraph = (k) => /^graph-v3-/.test(k);
  const patch = {};
  const writes = [];
  for (const [k, raw] of Object.entries(bundle.settings)) {
    if (typeof raw !== "string" || /[<>]/.test(k)) throw Error("未知配置项");
    const val = parse(raw);
    if (k === "work") {
      if (!plain(val)) throw Error("工作区配置损坏");
      if (val.shelfView !== undefined && !["grid", "list"].includes(val.shelfView))
        throw Error("书架视图参数无效");
      if (format === "study-preferences-1" && plain(val.orders))
        patch.layer_orders = val.orders;
      const copy = { ...val };
      delete copy.orders;
      writes.push([k, JSON.stringify(copy)]);
      continue;
    }
    if (k === "appearance" && plain(val)) {
      if (
        /[<>"']/.test(
          Object.values(val)
            .filter((x) => typeof x === "string")
            .join(""),
        )
      )
        throw Error("外观参数无效");
      if (val.skin !== undefined && !["editorial", "workspace"].includes(val.skin))
        throw Error("外观气质参数无效");
      if (
        val.theme !== undefined &&
        (!Number.isInteger(val.theme) || val.theme < 0 || val.theme > 7)
      )
        throw Error("主题编号无效");
    }
    if (format === "study-preferences-2") {
      if (!PREF_UI_KEYS.includes(k)) throw Error("新版配置只能包含界面偏好：" + k);
      writes.push([k, raw]);
    } else {
      if (k === "progressV3" && plain(val)) patch.progress = val;
      else if (k === "readingLog" && plain(val)) patch.reading_log = val;
      else if (k === "favorites" && Array.isArray(val)) patch.favorites = val;
      else if (k === "last" && typeof val === "string")
        patch.last_read = { ...(patch.last_read || { global: "", byBook: {} }), global: val };
      else if (isLegacyLast(k) && typeof val === "string") {
        patch.last_read ??= { global: "", byBook: {} };
        patch.last_read.byBook[k.slice(5)] = val;
      } else if (isGraph(k) && plain(val)) {
        patch.graph_layouts ??= {};
        patch.graph_layouts[k] = val;
      } else if (PREF_LEGACY_UI.has(k) || isScroll(k)) {
        writes.push([k, raw]);
      } else throw Error("未知配置项：" + k);
    }
  }
  const fontsToSave = bundle.fonts.map(({ name, data }) => {
    if (typeof name !== "string" || typeof data !== "string" || !/^[\w\u3400-\u9fff.-]+$/.test(name))
      throw Error("字体名称无效");
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    return { name, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  });
  if (Object.keys(patch).length) {
    const res = await api("state_set", { patch, mode: "merge" });
    if (res?.state) adoptAssetState(res.state, true);
  }
  for (const [k, v] of writes) localStorage.setItem(k, v);
  if (fontsToSave.length && window.indexedDB) {
    const db = await new Promise((ok, no) => {
      const q = indexedDB.open("ismism-font", 1);
      q.onupgradeneeded = () => q.result.createObjectStore("fonts");
      q.onsuccess = () => ok(q.result);
      q.onerror = () => no(q.error);
    });
    await new Promise((ok, no) => {
      const tx = db.transaction("fonts", "readwrite");
      tx.oncomplete = ok;
      tx.onabort = () => no(tx.error);
      for (const f of fontsToSave) tx.objectStore("fonts").put(f, f.name);
    });
    db.close();
  }
  tip("界面配置已导入，即将刷新生效", "success");
  location.reload();
}
async function settings(op = "list", data = {}, alertMessage = "") {
  let r;
  try {
    r = await api(op, data);
  } catch (err) {
    if (op !== "list") {
      await showSettingsError(err);
      return;
    }
    throw err;
  }
  if (op === "restore") {
    sessionStorage.clear();
    location.reload();
    return;
  }
  if (op === "verify") tip("校验通过", "success");
  else if (op === "backup") tip("备份成功", "success");
  else if (op === "path") tip("已更换备份目录并生成即时快照", "success");
  const shortcuts = [
    ["Ctrl + K / /", "打开命令与全局检索"],
    ["Shift + Enter", "为选中的原文搜索结果添加注释"],
    ["Ctrl + Enter", "在笔记正文中保存"],
    ["Alt + 1", "开关左侧目录栏"],
    ["Alt + 2", "开关右侧注释 / 图层栏"],
    ["Alt + F", "切换专注模式"],
    ["Alt + G", "打开关系图谱"],
    ["Alt + ← / →", "返回 / 前进阅读位置"],
    ["1 ~ 6 / Delete", "选词后快速高亮 / 擦除高亮"],
    ["Ctrl + Z / Y", "撤销 / 重做高亮"],
    ["Esc", "逐层退出气泡 / 连续高亮 / 专注模式"],
  ];
  const portables = r.portables || [];
  const sizeLabel = name => {
    const n = r.sizes[name];
    return n < 1024 ? n+" B" : n < 1048576 ? Math.ceil(n/1024)+" KiB" : (n/1048576).toFixed(2)+" MiB";
  };
  modal(
    "设置与备份",
    `<p id="settingsAlert" class="warn" role="alert"${alertMessage ? "" : " hidden"}>${esc(alertMessage)}</p><div class="settingsGrid">
 <section class="settingCard">
  <h3>书房与外观</h3>
  <div class="actions"><strong>${esc(libraryName())}</strong>${btn("修改名称", "renameLibrary()", "chip")}${btn("高亮类型", "manageColors()")}${btn("外观与皮肤", "appearance()")}</div>
  <p class="dim">知识库目录：${esc(r.vault)}</p>
 </section>
 <section class="settingCard">
  <h3>Obsidian 同步</h3>
  <label><input type="checkbox" id="autoSyncEnabled" ${scheduleConfig.enabled ? "checked" : ""}> 自动双向同步</label>
  <div class="actions"><span>同步间隔</span><input type="number" id="autoSyncInterval" min="10" max="3600" value="${scheduleConfig.interval}"><span>秒</span>${btn("立即同步", "syncNow()", "chip")}</div>
  <p class="dim">最近同步 ${lastSyncAt ? date(lastSyncAt) : "暂无"} · ${conflicts.length} 项冲突</p>
  ${scheduleConfig.restored ? '<p class="warn">已恢复或导入数据库，手动检查后才会恢复自动同步。</p>' : ""}
 </section>
 <section class="settingCard">
  <h3>定时备份与备份目录</h3>
  <label><input type="checkbox" id="autoBackupEnabled" ${scheduleConfig.backup ? "checked" : ""}> 自动备份 · 每日 / 每周 / 每月</label>
  <p class="dim">服务运行时自动检查周期，启动时补建当前周期。最近检查 ${scheduleConfig.backupAt ? date(scheduleConfig.backupAt) : "暂无"}</p>
  ${scheduleConfig.error ? `<p class="warn">${esc(scheduleConfig.error)}</p>` : ""}
  ${r.pathError ? `<p class="warn backupPathError" role="alert">${esc(r.pathError)}</p>` : ""}
  <p class="dim">当前备份目录：${esc(r.path)}</p>
  <div class="actions">${btn("保存任务设置", "saveSchedule()", "pill")}${btn("立即备份", "settings('backup')", "chip")}${btn("更改目录", "changePath()")}</div>
  <p class="dim">数据库快照包含书籍、批注和阅读状态。恢复快照会替换数据库，保留当前知识库文件。</p>
  <p class="dim lastVerification" role="status">最近手动校验${r.lastVerified ? "通过 · "+esc(r.lastVerified.name)+" · "+date(r.lastVerified.at) : " · 暂无"}</p>
  <div class="backupList">${r.files.map((f) => `<div class="row"><span>${esc(f)}<small class="backupSize">${sizeLabel(f)}</small></span>${btn("校验", `settings('verify',{name:${JSON.stringify(f)}})`)}${btn("恢复", `restore(${JSON.stringify(f)})`)}</div>`).join("")}</div>
 </section>
 <section class="settingCard">
  <h3>整库迁移与配置</h3>
  <p class="dim">两端书库各自独立。导入整库迁移包会替换目标端数据库和 Obsidian 知识库，导入前会备份二者。PDF 原件始终随包迁移。</p>
  <label><input type="checkbox" id="includeOriginals">附带已留存的 EPUB 原件</label><div class="actions">${btn("生成迁移包", "portable()", "pill")}<label class="chip" role="button" tabindex="0">导入迁移包（上传 ZIP）<input type="file" accept=".zip,application/zip" hidden onchange="importPortableUpload(this)"></label>${btn("导出界面配置 JSON", "exportPrefsJson()")}<label class="buttonLike" role="button" tabindex="0">导入界面配置 JSON<input type="file" accept=".json,application/json" hidden onchange="importPrefsJson(this)"></label></div>
  ${portables.length ? `<div class="backupList"><small class="dim">备份目录中的迁移包</small>${portables.map((z) => `<div class="row"><span>${esc(z)}<small class="backupSize">${sizeLabel(z)}</small></span>${btn("导入迁移包", `importPortableFile(${JSON.stringify(z)})`)}</div>`).join("")}</div>` : ""}
 </section>
 <section class="settingCard">
  <h3>快捷键速查</h3>
  <div class="shortcutGrid">${shortcuts.map(([k, d]) => `<div class="shortcutRow"><kbd>${esc(k)}</kbd><span>${esc(d)}</span></div>`).join("")}</div>
 </section>
</div>`,
    true,
    true,
  );
}
async function changePath() {
  let path = await requestText("本地或同步盘的绝对路径", "");
  if (path) {
    try {
      await settings("path", { path });
    } catch (err) {
      showSettingsError(err);
    }
  }
}
async function restore(name) {
  if (await askConfirm("恢复数据库至 " + name + "？仅替换数据库，保留当前知识库文件。恢复前会备份当前版本，自动同步暂停至下次手动检查。"))
    await settings("restore", { name });
}
function initRail() {
  const rail = $("#rail");
  if (!rail) return;
  rail.innerHTML = `<div class="railGroup">
    <button type="button" class="railBtn logo" id="railHome" title="书架首页" aria-label="书架首页" onclick="go('home')">${svg("Library")}</button>
    <button type="button" class="railBtn" id="railToc" title="目录栏 (Alt+1)" aria-label="开关目录栏" onclick="layout('left')">${svg("PanelLeft")}</button>
    <button type="button" class="railBtn search" id="railSearch" title="命令与全局检索 (Ctrl+K)" aria-label="搜索全书" onclick="searchBook()">${svg("Search")}</button>
    <button type="button" class="railBtn" id="marks" title="我的收藏" aria-label="我的收藏" onclick="show('marks')">${svg("Bookmark")}</button>
  </div>
  <div class="railGroup">
    <span class="railDivider"></span>
    <button type="button" class="railBtn" id="railNotes" title="注释中心" aria-label="注释中心" onclick="center()">${svg("FileText")}</button>
    <button type="button" class="railBtn" id="railConcepts" title="概念词典" aria-label="概念词典" onclick="center('concept')">${svg("BookOpen")}</button>
    <button type="button" class="railBtn" id="railGraph" title="关系图谱 (Alt+G)" aria-label="关系图谱" onclick="graph()">${svg("GitBranch")}</button>
    <button type="button" class="railBtn" id="railStats" title="阅读统计" aria-label="阅读统计" onclick="stats()">${svg("BarChart3")}</button>
  </div>
  <div class="railGroup">
    <span class="railDivider"></span>
    <button type="button" class="railBtn" id="sync" title="Obsidian 同步" aria-label="同步" onclick="syncNow()">${svg("RefreshCw")}<span class="railBadge" hidden></span></button>
    <button type="button" class="railBtn" id="theme" title="外观与皮肤" aria-label="外观与排版" onclick="appearance()">${svg("Palette")}</button>
    <button type="button" class="railBtn" id="railSettings" title="设置与备份" aria-label="设置与备份" onclick="settings()">${svg("Settings")}</button>
  </div>`;
  updateRailState();
  updateSyncBadge();
}
function updateRailState() {
  const homeBtn = $("#railHome");
  const tocBtn = $("#railToc");
  if (homeBtn) homeBtn.classList.toggle("active", !current && !panel.open);
  if (tocBtn) {
    tocBtn.disabled = !current;
    tocBtn.classList.toggle("active", !!current && !!ws.left);
  }
}
const baseKey = document.onkeydown;
document.onkeydown = (e) => {
  if (panel.open || dlg.open || e.defaultPrevented) return;
  if (e.altKey) {
    const f = {
      1: () => layout("left"),
      2: () => layout("right"),
      f: () => layout("focus"),
      g: graph,
    }[e.key];
    if (f) {
      e.preventDefault();
      f();
    }
  } else if (baseKey) baseKey(e);
};
window.onhashchange = () => {
  dlg.close();
  pop.hidden = true;
  render();
};
history.scrollRestoration = "manual";
async function boot() {
  uiInit();
  initNavigation();
  initExperience();
  await api("load");
  await migrateLegacyAssets();
  const flushAssetsOnHide = () => flushAssets({ keepalive: true }).catch(() => {});
  window.addEventListener("pagehide", flushAssetsOnHide);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushAssetsOnHide();
  });
  loadUndo();
  if (innerWidth < 850 && !get("work")) ws.left = ws.right = false;
  await render();
  assetUiReady = true;
  libraryInit();
  const review = () => checkAnchors(true).catch((e) => tip(e.message));
  if (window.requestIdleCallback)
    requestIdleCallback(review, { timeout: 1500 });
  else setTimeout(review, 300);
  updateSyncBadge();
  resetAutoSyncTimer();
}
const glyphs = {
  PinOff:
    '<path d="M12 17v5"/><path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89"/><path d="m2 2 20 20"/><path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11"/>',
  Pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  Columns2:
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/>',
  Rows2:
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 12h18"/>',
  X: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  ArrowLeftRight:
    '<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
  Equal:
    '<line x1="5" x2="19" y1="9" y2="9"/><line x1="5" x2="19" y1="15" y2="15"/>',
  Link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  Diff: '<path d="M12 3v14"/><path d="M5 10h14"/><path d="M5 21h14"/>',
  Library:
    '<path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/>',
  Layers:
    '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>',
  ChevronDown: '<path d="m6 9 6 6 6-6"/>',
  Lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  Plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  SlidersHorizontal:
    '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  ChevronRight: '<path d="m9 18 6-6-6-6"/>',
  Check: '<path d="M20 6 9 17l-5-5"/>',
  Eraser:
    '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  Type: '<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" x2="15" y1="20" y2="20"/><line x1="12" x2="12" y1="4" y2="20"/>',
  PanelLeft:
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  PanelRight:
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
  Maximize:
    '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  Scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/>',
  Undo2:
    '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
  Redo2:
    '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/>',
  ArrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  ArrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  Search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  Bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  FileText:
    '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  BookOpen:
    '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  GitBranch:
    '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  BarChart3:
    '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  RefreshCw:
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  Palette:
    '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
  Settings:
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  LayoutGrid:
    '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  List: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
  Pencil:
    '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  History:
    '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  MoreHorizontal:
    '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
};
const state = (ws.panes ??= [
  { tabs: ws.tabs, pins: ws.pins, tabIds: [], activeTab: 0, layer: activeLayer },
  { tabs: ws.side ? [ws.side] : [], pins: [], tabIds: [], activeTab: 0, layer: activeLayer },
]);
let sideIndex = ws.side ? ws.active || 0 : 0;
const slot = (i = sideIndex) => state[i];
const pendingTabAction = [null, null];
function newTabId() {
  return "t-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}
function ensureTabMeta(a) {
  a.tabs = Array.isArray(a.tabs) ? a.tabs : [];
  a.pins = Array.isArray(a.pins) ? a.pins : [];
  a.tabIds = Array.isArray(a.tabIds) ? a.tabIds.slice(0, a.tabs.length) : [];
  while (a.tabIds.length < a.tabs.length) a.tabIds.push(newTabId());
  const idSet = new Set(a.tabIds);
  const migratedPins = [];
  for (const p of a.pins) {
    if (idSet.has(p)) {
      if (!migratedPins.includes(p)) migratedPins.push(p);
    } else {
      const idx = a.tabs.indexOf(p);
      if (idx >= 0 && !migratedPins.includes(a.tabIds[idx]))
        migratedPins.push(a.tabIds[idx]);
    }
  }
  a.pins = migratedPins;
  if (!Number.isInteger(a.activeTab)) a.activeTab = a.tabs.length ? a.tabs.length - 1 : -1;
}
function activeTabId(i = sideIndex) {
  const a = slot(i);
  ensureTabMeta(a);
  return a.tabIds[a.activeTab] || "";
}
function sortPinnedTabs(a) {
  ensureTabMeta(a);
  const activeTid = a.tabIds[a.activeTab];
  const pairs = a.tabs.map((k, idx) => ({ k, tid: a.tabIds[idx], pin: a.pins.includes(a.tabIds[idx]) }));
  pairs.sort((u, v) => +v.pin - +u.pin);
  a.tabs = pairs.map((x) => x.k);
  a.tabIds = pairs.map((x) => x.tid);
  if (activeTid) {
    const pos = a.tabIds.indexOf(activeTid);
    if (pos >= 0) a.activeTab = pos;
  }
}
function syncPaneTabs(a, i, k, action) {
  ensureTabMeta(a);
  const prevActiveTid = a.tabIds[a.activeTab];
  const keptTabs = [],
    keptIds = [];
  for (let idx = 0; idx < a.tabs.length; idx++) {
    const v = a.tabs[idx];
    if (paneDoc(v) && !paneDoc(v).deleted && (!v.startsWith("n-") || visible(paneDoc(v), i))) {
      keptTabs.push(v);
      keptIds.push(a.tabIds[idx]);
    }
  }
  a.tabs = keptTabs;
  a.tabIds = keptIds;
  const liveIds = new Set(a.tabIds);
  a.pins = a.pins.filter((p) => liveIds.has(p));
  a.activeTab = prevActiveTid ? a.tabIds.indexOf(prevActiveTid) : -1;
  if (a.activeTab < 0 && a.tabs.length) a.activeTab = Math.min(a.tabs.length - 1, Math.max(0, a.activeTab));
  const allowed = k && (!k.startsWith("n-") || visible(paneDoc(k), i));
  if (!allowed) return;
  if (action?.type === "select" && Number.isInteger(action.idx) && a.tabs[action.idx] === k) {
    a.activeTab = action.idx;
  } else if (action?.type === "new") {
    const tid = action.tid || newTabId();
    a.tabs.push(k);
    a.tabIds.push(tid);
    a.activeTab = a.tabs.length - 1;
  } else if (!a.tabs.length) {
    a.tabs.push(k);
    a.tabIds.push(newTabId());
    a.activeTab = 0;
  } else {
    if (a.activeTab < 0 || a.activeTab >= a.tabs.length) a.activeTab = a.tabs.length - 1;
    const curTid = a.tabIds[a.activeTab];
    if (a.tabs[a.activeTab] !== k) {
      if (a.pins.includes(curTid)) {
        const insertAt = Math.min(a.tabs.length, a.activeTab + 1);
        a.tabs.splice(insertAt, 0, k);
        a.tabIds.splice(insertAt, 0, newTabId());
        a.activeTab = insertAt;
      } else {
        a.tabs[a.activeTab] = k;
      }
    }
  }
  sortPinnedTabs(a);
}
const indexOfLayer = (id) =>
  layerSet(scopeOf(all[id])).findIndex((x) => x.id === id);
const inkOnly = (x) =>
  x.kind === "note" &&
  !!x.quote &&
  !x.text &&
  !x.links?.length &&
  x.markType !== "annotation" &&
  !noteIndex.linked.has(x.id);
const owner = (i) => chosenFor(paneScope(i), i);
function visible(x, i = sideIndex) {
  if (x.kind === "concept") {
    const linked = (noteIndex.incoming.get(x.id) || []).filter(
      (e) => e.node.kind === "note",
    );
    return !linked.length || linked.some((e) => visible(e.node, i));
  }
  const l = all[x.layer];
  return (
    !!l &&
    !l.deleted &&
    layerAllowed(x, i) &&
    (!slot(i).solo || scopeOf(l) !== paneScope(i) || owner(i) === x.layer) &&
    l.visible !== false &&
    (!from || day(x.created) >= from) &&
    (!to || day(x.created) <= to)
  );
}
function editable(x) {
  return (
    !cut &&
    (x.kind === "concept" || (x.layer === activeLayer && !all[x.layer]?.locked))
  );
}
function activate(i) {
  sideIndex = ws.active = i;
  selectScope(i);
  if (!cut) save("layer", activeLayer);
  remember();
  document
    .querySelectorAll(".frame")
    .forEach((f, j) => f.classList.toggle("focused", i === j));
  if ($(".annotations")) $(".annotations").innerHTML = sidebar();
  if ($(".toc")) {
    if (ws.side && owner(0) === owner(1) && slot(0).solo === slot(1).solo)
      focusTree();
    else $(".toc").innerHTML = treeHTML();
  }
}
function go(id, second = false, openNew = false) {
  const paneIdx = second && current ? 1 : 0;
  if (openNew) pendingTabAction[paneIdx] = { type: "new" };
  if (second && current) {
    ws.side = id;
    sideIndex = ws.active = 1;
    render(true);
  } else {
    sideIndex = ws.active = 0;
    if (location.hash === "#" + id) render(true);
    else location.hash = id;
  }
}
function navigate(id, i = sideIndex, openNew = false) {
  go(id, !!i, openNew);
}
function selectTab(i, idx) {
  const a = slot(i);
  ensureTabMeta(a);
  if (idx < 0 || idx >= a.tabs.length) return;
  const k = a.tabs[idx];
  a.activeTab = idx;
  pendingTabAction[i] = { type: "select", idx };
  if (i && current) {
    ws.side = k;
    sideIndex = ws.active = 1;
    render(true);
  } else {
    sideIndex = ws.active = 0;
    if (location.hash === "#" + k) render(true);
    else location.hash = k;
  }
}
function newTab(i = sideIndex) {
  const a = slot(i);
  ensureTabMeta(a);
  const k = i ? ws.side : current?.id;
  if (!k) return;
  const tid = newTabId();
  const paneEl = $(`.pane[data-side="${i}"]`);
  if (paneEl && !cut) save("scroll-tab-" + tid, paneEl.scrollTop);
  pendingTabAction[i] = { type: "new", tid };
  if (i && current) {
    ws.side = k;
    sideIndex = ws.active = 1;
    render(true);
  } else {
    sideIndex = ws.active = 0;
    render(true);
  }
}
function paneDoc(id) {
  return id?.startsWith("n-") ? all[id.slice(2)] : by(id);
}
function tabName(id) {
  return paneDoc(id)?.title || "未找到";
}
function tabs(i, id, inline = false) {
  const a = slot(i);
  ensureTabMeta(a);
  const activeIdx = a.activeTab >= 0 && a.activeTab < a.tabs.length ? a.activeTab : a.tabs.indexOf(id);
  const addBtn = `<button type="button" class="tool addTab" title="新建标签页（复制当前页面）" aria-label="新建标签页" onclick="newTab(${i})">${svg("Plus")}</button>`;
  return `<div class="${inline ? "inlineTabs" : "tabs"}" data-slot="${i}" ondragover="event.preventDefault()" ondrop="dropTab(event,${i})">${a.tabs
    .map((k, idx) => {
      const tid = a.tabIds[idx];
      const pinned = a.pins.includes(tid);
      const isHere = idx === activeIdx;
      return `<div draggable="true" data-tab="${k}" data-tid="${esc(tid)}" data-index="${idx}" ondragstart="event.dataTransfer.setData('text/plain',JSON.stringify([${i},${idx}]))" class="${isHere ? "here" : ""}">
 <button type="button" class="tool tabAction${pinned ? " active" : ""}" title="${pinned ? "取消固定" : "固定"}" aria-label="${pinned ? "取消固定" : "固定"}" onclick="pin(${i},${idx})">${svg(pinned ? "PinOff" : "Pin")}</button><a href="#${k}" onclick="event.preventDefault();selectTab(${i},${idx})" title="${esc(tabName(k))}">${esc(tabName(k))}</a><button type="button" class="tool tabAction" title="在另一侧打开" aria-label="在另一侧打开" onclick="navigate('${k}',${1 - i})">${svg("Columns2")}</button>${pinned ? "" : `<button type="button" class="tool tabAction tabClose" title="关闭" aria-label="关闭" onclick="closeTab(${i},${idx})">${svg("X")}</button>`}</div>`;
    })
    .join("")}${addBtn}</div>`;
}
function pin(i, idx) {
  const a = slot(i);
  ensureTabMeta(a);
  const tid = a.tabIds[idx];
  if (!tid) return;
  a.pins = a.pins.includes(tid) ? a.pins.filter((v) => v !== tid) : [...a.pins, tid];
  sortPinnedTabs(a);
  pendingTabAction[i] = { type: "select", idx: a.activeTab };
  render(true);
}
function closeTab(i, idx) {
  const a = slot(i);
  ensureTabMeta(a);
  if (idx < 0 || idx >= a.tabs.length) return;
  const tid = a.tabIds[idx];
  const wasActive = idx === a.activeTab;
  a.tabs.splice(idx, 1);
  a.tabIds.splice(idx, 1);
  a.pins = a.pins.filter((v) => v !== tid);
  if (!wasActive) {
    if (idx < a.activeTab) a.activeTab--;
    pendingTabAction[i] = { type: "select", idx: a.activeTab };
    return render(true);
  }
  if (a.tabs.length) {
    const nextIdx = Math.min(idx, a.tabs.length - 1);
    return selectTab(i, nextIdx);
  }
  if (i) return closeSplit();
  if (ws.side) {
    state.reverse();
    const next = ws.side;
    ws.side = "";
    pendingTabAction[0] = { type: "select", idx: Math.max(0, state[0].activeTab) };
    go(next);
  } else go("home");
}
function dropTab(e, i) {
  e.preventDefault();
  let data;
  try {
    data = JSON.parse(e.dataTransfer.getData("text/plain"));
  } catch {
    return;
  }
  if (!Array.isArray(data)) return;
  const [j, srcIdx] = data,
    a = slot(i),
    b = slot(j);
  ensureTabMeta(a);
  ensureTabMeta(b);
  if (!Number.isInteger(srcIdx) || srcIdx < 0 || srcIdx >= b.tabs.length) return;
  const k = b.tabs[srcIdx],
    tid = b.tabIds[srcIdx],
    pinned = b.pins.includes(tid);
  if (k.startsWith("n-") && !visible(paneDoc(k), i))
    return tip("请先切换目标图层");
  const targetEl = e.target.closest("[data-index]");
  const targetIdx = targetEl ? Number(targetEl.dataset.index) : -1;
  if (j === i && targetIdx === srcIdx) return;
  if (j === i) {
    b.tabs.splice(srcIdx, 1);
    b.tabIds.splice(srcIdx, 1);
    const insertAt = targetIdx >= 0 ? (targetIdx > srcIdx ? targetIdx - 1 : targetIdx) : b.tabs.length;
    b.tabs.splice(insertAt, 0, k);
    b.tabIds.splice(insertAt, 0, tid);
    b.activeTab = insertAt;
    sortPinnedTabs(b);
    return selectTab(i, b.activeTab);
  }
  const insertAt = targetIdx >= 0 ? targetIdx : a.tabs.length;
  const movedTid = pinned ? newTabId() : tid;
  a.tabs.splice(insertAt, 0, k);
  a.tabIds.splice(insertAt, 0, movedTid);
  a.activeTab = insertAt;
  if (!pinned && b.tabs.length > 1) {
    b.tabs.splice(srcIdx, 1);
    b.tabIds.splice(srcIdx, 1);
    if (b.activeTab >= b.tabs.length) b.activeTab = b.tabs.length - 1;
    const remain = b.tabs[b.activeTab];
    if (j) ws.side = remain;
    else history.replaceState(null, "", "#" + remain);
  }
  sortPinnedTabs(a);
  selectTab(i, a.activeTab);
}
function closeSplit() {
  ws.side = "";
  sideIndex = ws.active = 0;
  render(true);
}
function split(axis = "horizontal") {
  if (!ws.side) {
    ws.side = current.id;
    slot(1).tabs = [current.id];
    slot(1).tabIds = [newTabId()];
    slot(1).pins = [];
    slot(1).activeTab = 0;
    (slot(1).savedLayers ??= {})[scopeOf(all[slot(1).layer])] = slot(1).layer;
    slot(1).layer = activeLayer;
    slot(1).solo = slot().solo;
    ws.link = true;
    save("scroll-1" + current.id, $(".pane").scrollTop);
  }
  ws.axis = axis;
  render(true);
}
function swap() {
  const a = $('.pane[data-side="0"]').scrollTop,
    b = $('.pane[data-side="1"]').scrollTop;
  const next = ws.side;
  ws.side = current.id;
  state.reverse();
  sideIndex = ws.active = 1 - sideIndex;
  history.replaceState(null, "", "#" + next);
  render(true);
  $('.pane[data-side="0"]').scrollTop = b;
  $('.pane[data-side="1"]').scrollTop = a;
}
function splitMenu(el) {
  const enabled = !!ws.side,
    same = enabled && current.id === ws.side;
  menu(el, [
    [
      "Columns2",
      "左右分屏",
      () => split(),
      enabled && ws.axis === "horizontal",
    ],
    [
      "Rows2",
      "上下分屏",
      () => split("vertical"),
      enabled && ws.axis === "vertical",
    ],
    ["ArrowLeftRight", "交换窗格", swap, false, !enabled],
    [
      "Equal",
      "均分窗格",
      () => {
        ws.ratio = 50;
        render(true);
      },
      false,
      !enabled,
    ],
    [
      "Link",
      "同步滚动",
      () => {
        ws.link = !ws.link;
        render(true);
      },
      same && ws.link,
      !same,
    ],
    [
      "Diff",
      "突出新增标记",
      () => {
        ws.diff = !ws.diff;
        render(true);
      },
      same && ws.diff,
      !same,
    ],
    ["X", "关闭分屏", closeSplit, false, !enabled],
  ]);
}
function sizePages(e) {
  const el = e.currentTarget,
    box = $(".pages"),
    r = box.getBoundingClientRect();
  el.setPointerCapture(e.pointerId);
  el.onpointermove = (m) => {
    const n =
      ws.axis === "horizontal"
        ? (m.clientX - r.left) / r.width
        : (m.clientY - r.top) / r.height;
    ws.ratio = Math.min(78, Math.max(22, n * 100));
    box.style.setProperty("--ratio", ws.ratio + "%");
  };
  el.onlostpointercapture = () => {
    el.onpointermove = null;
    remember();
  };
}
function frame(id, i) {
  const title =
    (all[owner(i)]?.title || "图层") + (slot(i).solo ? " · 独显" : "");
  return `<section class="frame ${i === sideIndex ? "focused" : ""}" data-slot="${i}" onpointerdown="if(sideIndex!==${i})activate(${i})">${ws.side ? tabs(i, id) : ""}
 <div class="toolbar panehead">${i ? tool("X", "关闭对照", "closeSplit()") : tool("Library", "返回书架", "go('home')")}
 <small class="bookHint">${esc(bookFor(id)?.name || "笔记")}</small><button class="layerpick" onclick="chooseLayer(this,${i})"><i style="background:${layerColor(owner(i))}"></i><span>${esc(title)}</span>${svg("ChevronDown")}</button>
 <span class="push"></span>${by(id) ? btn(progress[id] === 100 ? "已读" : "标为已读", "setReadingStatus()", "readStatus") : ""}${by(id) ? mark(by(id)) : ""}<small class="percent"></small></div>
 ${pane(id, !!i)}<div class="positionBar"></div></section>`;
}
let sidebarFilter = "all";
function setSidebarFilter(f) {
  sidebarFilter = f;
  if ($(".annotations")) $(".annotations").innerHTML = sidebar();
}
function convertHighlight(id) {
  edit(id);
  if (editing) editing.markType = "annotation";
}
async function removeHighlight(id) {
  if (!editable(all[id])) return tip("请先切换到该图层并解锁");
  await trash(id);
}
function inkCard(x) {
  const [colName, colHex] = colors[x.color || 0] || ["高亮", "#888"];
  const canEdit = editable(x);
  return `<section class="card inkCard ${selected === x.id ? "chosen" : ""}" data-id="${x.id}" onclick="if(!event.target.closest('button'))jump('${x.id}')">
 <small class="inkMeta"><span class="metaLead"><i class="inkDot" style="background:${colHex}"></i><span>${esc(colName)} · ${esc(all[x.layer]?.title || "")}</span></span><time class="metaTime" title="${date(x.at)}">${shortDate(x.at)}</time></small>
 <blockquote>${esc(x.quote || "")}</blockquote>
 ${canEdit ? `<div class="actions">${btn("转为注释", `convertHighlight('${x.id}')`)}${btn("删除", `removeHighlight('${x.id}')`, "dangerAction")}</div>` : ""}</section>`;
}
function sidebar() {
  const k = sideIndex ? ws.side : current.id;
  const allMarks = (noteIndex.byChapter.get(k) || [])
    .filter((x) => visible(x))
    .sort(
      (a, b) =>
        (a.start ?? Infinity) - (b.start ?? Infinity) ||
        (a.created || 0) - (b.created || 0),
    );
  const noteCount = allMarks.filter((x) => !inkOnly(x)).length;
  const inkCount = allMarks.length - noteCount;
  const list =
    sidebarFilter === "note"
      ? allMarks.filter((x) => !inkOnly(x))
      : sidebarFilter === "highlight"
        ? allMarks.filter((x) => inkOnly(x))
        : allMarks;
  const emptyText =
    sidebarFilter === "note"
      ? "暂无注释，选中文字可添加注释。"
      : sidebarFilter === "highlight"
        ? "暂无高亮，选中文字选择颜色即可高亮。"
        : "选中文字添加注释或高亮。";
  return `<div class="modes"><div class="modesSeg">${btn(bookFor(k)?.pdf ? "本页" : "本章", "ws.layers=false;render(true)", ws.layers ? "" : "active")}${btn("图层", "ws.layers=true;render(true)", ws.layers ? "active" : "")}</div><button type="button" class="modeAction" onclick="timeline()">${svg("History")}时间轴</button></div>
 ${ws.layers ? `<div class="sidebarBody">${layerHtml()}</div>` : `<div class="sidebarHeader"><div class="railTitle" title="${esc(tabName(k))}">${esc(tabName(k))}</div><div class="sidebarFilterRow"><div class="sidebarFilter">${btn(`全部 ${allMarks.length}`, "setSidebarFilter('all')", sidebarFilter === "all" ? "active" : "")}${btn(`注释 ${noteCount}`, "setSidebarFilter('note')", sidebarFilter === "note" ? "active" : "")}${btn(`高亮 ${inkCount}`, "setSidebarFilter('highlight')", sidebarFilter === "highlight" ? "active" : "")}</div><span class="sidebarLayerTag" title="${esc(all[activeLayer]?.title || "")}">${esc(all[activeLayer]?.title || "")}</span></div></div><div class="sidebarBody">${list.map((x) => (inkOnly(x) ? inkCard(x) : card(x, true))).join("") || `<p class="dim empty">${emptyText}</p>`}</div>`}`;
}
function chooseLayer(el, i) {
  if (sideIndex !== i) activate(i);
  menu(el, [
    ...layers.map((l, j) => [
      l.locked ? "Lock" : "Layers",
      l.title + " · " + notes.filter((x) => x.layer === l.id).length,
      () => setLayer(l.id),
      activeLayer === l.id,
      false,
      layerColor(l.id),
    ]),
    ["Plus", "新建图层", () => newLayer()],
    [
      "SlidersHorizontal",
      "管理图层",
      () => {
        ws.right = ws.layers = true;
        ws.focus = false;
        render(true);
      },
    ],
  ]);
}
function layerColor(id) {
  return (
    all[id]?.badge ||
    ["#328a74", "#bf7040", "#5386cf", "#9854a3", "#aa8c24", "#c35c6c"][
      (noteIndex.layerColors.get(id) || 0) % 6
    ]
  );
}
function solo(id) {
  slot().solo = !(slot().solo && owner(sideIndex) === id);
  setLayer(id);
}
function setLayer(id) {
  selected = "";
  slot().layer = activeLayer = id;
  (slot().savedLayers ??= {})[scopeOf(all[id])] = id;
  if (!cut) save("layer", id);
  pop.hidden = true;

  render(true);
}
function syncScroll(p) {
  if (!ws.side || ws.side !== current.id || !ws.link) return;
  const other = $('.pane[data-side="' + (1 - Number(p.dataset.side)) + '"]');
  if (!other || !other.clientHeight || !p.clientHeight) return;
  const next =
    (p.scrollTop / Math.max(1, p.scrollHeight - p.clientHeight)) *
    (other.scrollHeight - other.clientHeight);
  if (Math.abs(other.scrollTop - next) > 1) other.scrollTop = next;
}
function svg(key) {
  return `<svg class="glyph" aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${glyphs[key] || ""}</svg>`;
}
function tool(key, title, fn) {
  return `<button type="button" class="tool" title="${esc(title)}" aria-label="${esc(title)}" onclick="${esc(fn)}">${svg(key)}</button>`;
}
let fly;
function closeMenu() {
  fly?.remove();
  fly = null;
}
function menu(el, items, searchable = false) {
  closeMenu();
  pop.hidden = true;
  const box = (fly = document.createElement("div"));
  box.className = "fly";
  box.role = "listbox";
  (el.closest("dialog") || document.body).append(box);
  if (searchable && items.length > 7)
    box.innerHTML = '<input placeholder="搜索选项" aria-label="搜索选项">';
  const buttons = items.map(([ic, name, fn, on, disabled, dot]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.role = "option";
    b.setAttribute("aria-selected", !!on);
    b.disabled = !!disabled;
    if (disabled)
      b.title = typeof disabled === "string" ? disabled : "请先对照同一章节";
    b.innerHTML =
      (dot ? `<i style="background:${dot}"></i>` : ic ? svg(ic) : "") +
      `<span>${esc(name)}</span>` +
      (on ? svg("Check") : "");
    b.onclick = () => {
      closeMenu();
      el.focus({ preventScroll: true });
      fn();
    };
    box.append(b);
    return b;
  });
  const r = el.getBoundingClientRect();
  box.style.minWidth = Math.min(innerWidth - 20, Math.max(192, r.width)) + "px";
  const down =
    innerHeight - r.bottom > Math.min(box.scrollHeight + 12, 330) ||
    r.top < innerHeight - r.bottom;
  box.style.maxHeight =
    Math.max(90, Math.min(340, (down ? innerHeight - r.bottom : r.top) - 12)) +
    "px";
  box.style.left =
    Math.max(6, Math.min(r.left, innerWidth - box.offsetWidth - 8)) + "px";
  box.style.top = (down ? r.bottom + 5 : r.top - box.offsetHeight - 5) + "px";
  const input = box.querySelector("input");
  if (input)
    input.oninput = () =>
      buttons.forEach(
        (b) =>
          (b.hidden = !b.textContent
            .toLowerCase()
            .includes(input.value.toLowerCase())),
      );
  (
    input ||
    buttons.find((b) => !b.disabled && b.ariaSelected === "true") ||
    buttons.find((b) => !b.disabled)
  )?.focus({ preventScroll: true });
  box.onkeydown = (e) => {
    const choices = buttons.filter((b) => !b.hidden && !b.disabled),
      i = choices.indexOf(document.activeElement);
    if (e.key === "Tab") {
      closeMenu();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Escape", "Enter"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") {
      closeMenu();
      el.focus();
      return;
    }
    if (e.key === "Enter") return choices[Math.max(0, i)]?.click();
    choices[
      (i + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length
    ]?.focus();
  };
}
document.addEventListener(
  "pointerdown",
  (e) => {
    if (fly && !fly.contains(e.target)) closeMenu();
  },
  true,
);
document.addEventListener(
  "scroll",
  (e) => {
    if (fly && !fly.contains(e.target)) closeMenu();
  },
  true,
);
window.addEventListener("resize", closeMenu);
panel.addEventListener("close", closeMenu);
function enhance(root) {
  for (const s of root.querySelectorAll("select:not([data-custom])")) {
    s.dataset.custom = "1";
    s.hidden = true;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "picker";
    if (s.id === "dest") b.setAttribute("aria-label", "关联目标");
    if (s.id === "rel") b.setAttribute("aria-label", "关系类型");
    s.after(b);
    const update = () => {
      b.innerHTML =
        "<span>" +
        esc(s.selectedOptions[0]?.textContent || "请选择") +
        "</span>" +
        svg("ChevronDown");
      b.disabled = s.disabled;
    };
    s.addEventListener("change", update);
    b.onclick = () =>
      menu(
        b,
        [...s.options].map((o, i) => [
          "",
          o.textContent,
          () => {
            s.selectedIndex = i;
            update();
            s.dispatchEvent(new Event("change", { bubbles: true }));
          },
          o.selected,
          o.disabled,
        ]),
        true,
      );
    update();
  }
}
new MutationObserver((records) => {
  for (const record of records)
    for (const node of record.addedNodes) {
      if (node.nodeType !== 1 || !node.isConnected) continue;
      if (node.matches("select")) enhance(node.parentElement);
      else if (
        node.childElementCount &&
        node.querySelector("select:not([data-custom])")
      )
        enhance(node);
    }
}).observe(document.body, {
  childList: true,
  subtree: true,
});

const themeList = [
  { name: "纯白", paper: "#ffffff", ink: "#1f2328", tone: "#2563eb", rail: "#f7f7f5", isDark: false, skin: "workspace" },
  { name: "纸张", paper: "#f8f7f2", ink: "#292c28", tone: "#226454", rail: "#f1f0e9", isDark: false, skin: "editorial" },
  { name: "羊皮纸", paper: "#f3e6ce", ink: "#493a2a", tone: "#874d29", rail: "#eaddc4", isDark: false, skin: "editorial" },
  { name: "豆沙绿", paper: "#dce9dc", ink: "#273c30", tone: "#235744", rail: "#d1e0d1", isDark: false, skin: "editorial" },
  { name: "深灰", paper: "#15161a", ink: "#e1e3e8", tone: "#7dd3c0", rail: "#1c1e24", isDark: true, skin: "workspace" },
  { name: "墨黑", paper: "#0d0e10", ink: "#cdd0d5", tone: "#8ed4be", rail: "#151619", isDark: true, skin: "editorial" },
  { name: "Linear 午夜", paper: "#11131c", ink: "#e6e8f2", tone: "#818cf8", rail: "#171a26", isDark: true, skin: "workspace" },
  { name: "墨水屏", paper: "#ffffff", ink: "#111111", tone: "#111111", rail: "#f4f4f4", isDark: false, skin: "workspace" },
];
const themes = themeList.map((t) => [t.name, t.paper, t.ink, t.tone, t.rail]);
const defaults = {
  theme: get("dark") ? 4 : 1,
  skin: get("dark") ? "workspace" : "editorial",
  mode: "manual",
  daytime: "07:00",
  night: "19:00",
  font: "SimSun",
  heading: "SimSun",
  ui: "Microsoft YaHei",
  size: get("size") || 20,
  weight: 400,
  line: 1.95,
  space: 0,
  gap: 1.2,
  width: 780,
  indent: false,
  justify: true,
  fade: 60,
  strength: 65,
  tints: {},
  paints: {},
};
let prefs = { ...structuredClone(defaults), ...(get("appearance") || {}) },
  profiles = get("profiles") || {};
if (!["editorial", "workspace"].includes(prefs.skin))
  prefs.skin = (themeList[prefs.theme] || themeList[1]).skin;
const osTheme = matchMedia("(prefers-color-scheme: dark)");
function themeId() {
  const now = new Date().toTimeString().slice(0, 5);
  const a = prefs.daytime,
    b = prefs.night;
  const light = a < b ? now >= a && now < b : now >= a || now < b;
  const idx =
    prefs.mode === "manual"
      ? prefs.theme
      : (prefs.mode === "system" ? osTheme.matches : !light)
        ? 4
        : 1;
  return idx >= 0 && idx < themeList.length ? idx : 1;
}
function family(name) {
  return ["serif", "sans-serif"].includes(name) ? name : JSON.stringify(name);
}
function applyStyle() {
  const k = themeId(),
    meta = themeList[k] || themeList[1],
    { paper, ink, tone, rail, isDark } = meta,
    v = { paper, ink, tone, rail, ...(prefs.tints[k] || {}) },
    skin = prefs.skin === "workspace" ? "workspace" : "editorial";
  document.documentElement.style.colorScheme = isDark ? "dark" : "light";
  document.documentElement.dataset.theme = String(k);
  document.body.dataset.look = String(k);
  document.body.dataset.skin = skin;
  document.body.classList.toggle("dark", isDark);
  for (const [key, value] of Object.entries({
    ...v,
    ui: family(prefs.ui),
    font: family(prefs.font),
    heading: family(prefs.heading),
    size: prefs.size + "px",
    leading: prefs.line,
    weight: prefs.weight,
    space: prefs.space + "px",
    gap: prefs.gap + "em",
    width: prefs.width + "px",
    indent: prefs.indent ? "2em" : "0",
    align: prefs.justify ? "justify" : "start",
  }))
    document.body.style.setProperty("--" + key, value);
  colors = (all.palette?.colors || palette).map(([n, c], i) => [
    n,
    prefs.paints[k]?.[i] || c,
  ]);
  save("appearance", prefs);
}
let styleFrame;
function redrawStyle() {
  const previous = colors;
  applyStyle();
  if (!current) return;
  if (colors.some((c, i) => c[1] !== previous[i]?.[1])) return render(true);
  cancelAnimationFrame(styleFrame);
  styleFrame = requestAnimationFrame(() => {
    for (const p of document.querySelectorAll(".pane")) {
      percent(p);
      for (const m of p.querySelectorAll("article mark[data-ids]")) {
        const group = m.dataset.ids.split(" ").map((id) => all[id]);
        if (group.every(Boolean)) styleMark(m, group, +p.dataset.side);
      }
    }
  });
}
function changePref(key, value, again = false) {
  prefs[key] = value;
  redrawStyle();
  if (again) appearance();
}
const fonts = [
  "SimSun",
  "Microsoft YaHei",
  "KaiTi",
  "FangSong",
  "SimHei",
  "Noto Serif SC",
  "Source Han Serif SC",
  "Source Han Sans SC",
  "STSong",
  "PingFang SC",
  "Arial",
  "Georgia",
  "serif",
  "sans-serif",
];
const names = [
  "宋体",
  "微软雅黑",
  "楷体",
  "仿宋",
  "黑体",
  "思源宋体 SC",
  "思源宋体",
  "思源黑体",
  "华文宋体",
  "苹方",
];
let available = [];
async function initFonts() {
  available = fonts.filter(
    (f, i) =>
      i >= 12 ||
      [document.createElement("canvas").getContext("2d")].some((ctx) => {
        const measure = (q) => {
          ctx.font = "32px " + q;
          return ctx.measureText("书房正文 Aa 123").width;
        };
        return ["serif", "monospace"].some(
          (base) => measure('"' + f + '",' + base) !== measure(base),
        );
      }),
  );
  for (const font of ["楷体", "仿宋", "黑体", "等线", "Microsoft JhengHei"]) {
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = "32px monospace";
    const w = ctx.measureText("书房正文 ABC").width;
    ctx.font = '32px "' + font + '",monospace';
    if (ctx.measureText("书房正文 ABC").width !== w) available.push(font);
  }
  const probes = fonts.slice(0, 12).filter((f) => !available.includes(f));
  await Promise.allSettled(
    probes.map(async (f) => {
      await new FontFace("ism-probe", 'local("' + f + '")').load();
      available.push(f);
    }),
  );
  if (!window.indexedDB) return;
  const db = await new Promise((ok, no) => {
    const req = indexedDB.open("ismism-font", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("fonts");
    req.onsuccess = () => ok(req.result);
    req.onerror = () => no(req.error);
  });
  const req = db.transaction("fonts").objectStore("fonts").getAll();
  req.onsuccess = () => req.result.forEach(loadFont);
  $("#fontfile").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const data = {
      name: f.name.replace(/[^\w\u3400-\u9fff.-]/g, "_"),
      bytes: await f.arrayBuffer(),
    };
    await loadFont(data);
    const put = db
      .transaction("fonts", "readwrite")
      .objectStore("fonts")
      .put(data, data.name);
    put.onsuccess = () => changePref("font", data.name, true);
    put.onerror = () => modal("字体存储失败", "请检查可用空间后重试");
  };
}
async function loadFont(d) {
  const face = await new FontFace(d.name, d.bytes).load();
  document.fonts.add(face);
  if (!available.includes(d.name)) available.unshift(d.name);
}
function fontPicker(label, key) {
  return `<label>${label}<select onchange="changePref('${key}',this.value)">${opts(
    [...new Set([prefs[key], ...available])].map((f) => [
      f,
      names[fonts.indexOf(f)] || f,
    ]),
    prefs[key],
  )}</select></label>`;
}
let sliderTimer;
function previewRange(input, key, commit) {
  const value = +input.value;
  input.nextElementSibling.value = value;
  const preview = $(".looks .preview");
  const spec = {
    size: ["fontSize", "px"],
    weight: ["fontWeight", ""],
    line: ["lineHeight", ""],
    space: ["letterSpacing", "px"],
    width: ["maxWidth", "px"],
    gap: ["paddingBlock", "em"],
  }[key];
  if (spec && preview) preview.style[spec[0]] = value + spec[1];
  clearTimeout(sliderTimer);
  if (commit || !spec) {
    if (prefs[key] !== value) changePref(key, value);
    return;
  }
  sliderTimer = setTimeout(() => {
    if (input.isConnected && prefs[key] !== value) changePref(key, value);
  }, 100);
}
function range(label, key, min, max, step = 1) {
  return `<label>${label}<input type="range" min="${min}" max="${max}" step="${step}" value="${prefs[key]}" oninput="previewRange(this,'${key}',false)" onchange="previewRange(this,'${key}',true)"><output>${prefs[key]}</output></label>`;
}
function tint(key, value) {
  let k = themeId();
  (prefs.tints[k] ??= {
    paper: themes[k][1],
    ink: themes[k][2],
    tone: themes[k][3],
    rail: themes[k][4],
  })[key] = value;
  redrawStyle();
}
function pickTheme(i) {
  prefs.mode = "manual";
  prefs.theme = i;
  prefs.skin = (themeList[i] || themeList[1]).skin;
  redrawStyle();
  appearance();
}
function appearance() {
  const k = themeId(), pdf = !!bookFor(sideIndex ? ws.side : current?.id)?.pdf;
  modal(
    "外观与排版",
    `<div class="looks">
 <div class="skinSwitch">
  <small class="dim">界面气质（可与任意主题混搭）</small>
  <div class="segmented">
   <button type="button" class="${prefs.skin === "editorial" ? "active" : ""}" onclick="changePref('skin','editorial',true)">人文书房</button>
   <button type="button" class="${prefs.skin === "workspace" ? "active" : ""}" onclick="changePref('skin','workspace',true)">现代工作台</button>
  </div>
 </div>
 <div class="themes">${themeList.map((m, i) => `<button class="${k === i ? "picked" : ""}" onclick="pickTheme(${i})" style="background:${prefs.tints[i]?.paper || m.paper};color:${prefs.tints[i]?.ink || m.ink}">文<span>${esc(m.name)}</span></button>`).join("")}</div>
 <div class="actions"><select onchange="changePref('mode',this.value,true)">${opts(
   [
     ["manual", "手动主题"],
     ["system", "跟随系统"],
     ["time", "日夜定时"],
   ],
   prefs.mode,
 )}</select>
 ${prefs.mode === "time" ? `日间<input type="time" value="${prefs.daytime}" onchange="changePref('daytime',this.value,true)">夜间<input type="time" value="${prefs.night}" onchange="changePref('night',this.value,true)">` : ""}
 ${btn("导入字体", "$('#fontfile').click()", "chip")}</div>
 ${pdf ? '<p class="dim">PDF 保留原版排版。请在页面上方调整缩放或旋转。</p>' : '<div class="preview">哲学从追问世界开始。<br>在阅读中，重新审视熟悉的概念。</div>'}
 <div class="fontpick">${pdf ? "" : fontPicker("正文", "font")+fontPicker("标题", "heading")}${fontPicker("界面", "ui")}</div>
 <div class="ranges">${pdf ? "" : `${range("字号", "size", 14, 36)}${range("字重", "weight", 300, 900, 100)}${range("行距", "line", 1.2, 2.8, 0.05)}${range("字距", "space", 0, 5, 0.25)}${range("段距", "gap", 0, 3, 0.1)}${range("宽度", "width", 460, 1300, 10)}`}${range("历史保留 %", "fade", 10, 100)}${range("高亮强度 %", "strength", 10, 100)}</div>
 ${pdf ? "" : `<div class="actions">${["indent", "justify"].map((key, i) => `<label><input type="checkbox" onchange="changePref('${key}',this.checked)" ${prefs[key] ? "checked" : ""}>${["首行缩进", "两端对齐"][i]}</label>`).join("")}</div>`}
 <details><summary>自定义当前主题</summary><div class="actions">${["paper", "ink", "tone", "rail"].map((key, i) => `<label>${["背景", "文字", "强调", "侧栏"][i]}<input type="color" value="${prefs.tints[k]?.[key] || themes[k][1 + i]}" oninput="tint('${key}',this.value)"></label>`).join("")}</div>
 高亮色 <div class="actions">${colors.map(([n, c], i) => `<input title="${esc(n)}" type="color" value="${c}" oninput="(prefs.paints[${k}]??={})[${i}]=this.value;redrawStyle()">`).join("")}</div></details>
 <div class="actions"><input id="profile" placeholder="阅读配置名称">${btn("保存配置", "saveProfile()", "pill")}${btn("重置", "prefs=structuredClone(defaults);redrawStyle();appearance()")}</div>
 <div class="actions">${Object.keys(profiles)
   .map((name, i) => btn(name, `loadProfile(${i})`, "chip"))
   .join("")}</div></div>`,
    false,
    true,
    "drawer",
  );
}
function saveProfile() {
  const name = $("#profile").value.trim();
  if (!name) return $("#profile").focus();
  profiles[name] = structuredClone(prefs);
  save("profiles", profiles);
  appearance();
}
function loadProfile(i) {
  prefs = structuredClone(Object.values(profiles)[i]);
  redrawStyle();
  appearance();
}
const fontFile = addUI("input", "fontfile");
fontFile.type = "file";
fontFile.hidden = true;
fontFile.accept = ".ttf,.otf,.woff,.woff2";
const prepareFonts = () =>
  initFonts().catch(() => tip("此浏览器未启用字体存储"));
if (window.requestIdleCallback)
  requestIdleCallback(prepareFonts, { timeout: 350 });
else setTimeout(prepareFonts, 0);
osTheme.addEventListener("change", () => {
  if (prefs.mode === "system") redrawStyle();
});
setInterval(() => {
  if (prefs.mode === "time" && themeId() !== +document.body.dataset.look)
    redrawStyle();
}, 60000);
function uiInit() {
  initRail();
  applyStyle();
}

function askConfirm(question) {
  return new Promise((resolve) => {
    modal(
      "请确认",
      "<p>" +
        esc(question) +
        '</p><div class="actions"><button class="pill" id="sure">确认</button><button onclick="panel.close()">取消</button></div>',
    );
    $("#sure").onclick = () => {
      resolve(true);
      panel.close();
    };
    panel.addEventListener("close", () => resolve(false), { once: true });
  });
}
function requestText(title, value) {
  return new Promise((resolve) => {
    modal(
      title,
      '<form id="textform"><input required id="entry" value="' +
        esc(value) +
        '"><div class="actions"><button class="pill">确定</button></div></form>',
    );
    $("#entry").focus();
    $("#entry").select();
    $("#textform").onsubmit = (e) => {
      e.preventDefault();
      resolve($("#entry").value.trim());
      panel.close();
    };
    panel.addEventListener("close", () => resolve(null), { once: true });
  });
}
