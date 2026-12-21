const chaptersById = new Map(chapters.map((c) => [c.id, c]));
const md = markdownit({ breaks: true }),
  esc = (s) => md.utils.escapeHtml(String(s ?? "")),
  by = (id) => chaptersById.get(id);
const date = (t) => new Date(t).toLocaleString("zh-CN", { hour12: false }),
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
    if (!assetRetryTimer)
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
};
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
function tip(s) {
  toast.textContent = s;
  toast.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (toast.hidden = true), 3800);
}
toast.hidden = pop.hidden = true;
function modal(title, html, wide = false, dismissOutside = false) {
  panel.setAttribute("closedby", dismissOutside ? "any" : "closerequest");
  panel.className =
    title === "外观与排版" ? "appearanceDrawer" : wide ? "wideModal" : "";
  panel.innerHTML = `<div class="flex heading"><h2>${esc(title)}</h2><button class="push" onclick="panel.close()">关闭 ×</button></div>${html}`;
  if (!panel.open) panel.showModal();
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
let epoch = "",
  cursor = 0,
  requestQueue = Promise.resolve();
function api(op, data = {}) {
  if (op === "chapters" || op === "search") return requestApi(op, data);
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
  });
  let r = await res.json();
  if (r.error) throw Error(r.error);
  if (r.state && op !== "state_set" && (op === "load" || op === "restore" || r.reset))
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
    if (!keys.has(k)) continue;
    const root = pane.querySelector("article");
    if (!root) return false;
    for (const mark of root.querySelectorAll("mark[data-ids]"))
      mark.replaceWith(document.createTextNode(mark.textContent));
    root.normalize();
    paint(pane, k);
    updateTreeStats(k);
  }
  if (ws.layers && $(".annotations")) $(".annotations").innerHTML = sidebar();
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
function docHtml(x) {
  return `<div class="prose">${md.render(x.text || "")}</div><div class="actions">${refs(x)}${btn("局部图谱", `graph('${x.id}')`)}${x.kind === "concept" ? btn("全书出现位置", `conceptSearch('${x.id}')`) : ""}</div>${chain(x)}${evolution(x)}`;
}
function card(x, full = false) {
  let c = by(x.chapter);
  return `<section class="card ${selected === x.id ? "chosen" : ""}" data-id="${x.id}" style="--color:${colors[x.color || 0]?.[1] || "#888"}" onclick="if(!event.target.closest('button,a,summary,details'))jump('${x.id}')">
 <small>${esc(displayName(x))} ${esc(all[x.layer]?.title || "概念")} · ${date(x.at)}</small>
 <h3>${esc(x.title)}</h3>
 ${c ? `<small>${esc(c.title.slice(0, 42))}</small>` : ""}
 ${x.quote ? `<blockquote>${esc(full ? x.quote : x.quote.slice(0, 120))}</blockquote>` : ""}
 ${full ? (x.text.length > 220 && by(sideIndex ? ws.side : current?.id) ? `<details><summary>展开长注释 · ${x.text.length} 字</summary>${docHtml(x)}</details>` : docHtml(x)) : `<div class="brief">${esc(x.text)}</div>`}
 <div class="actions">${c ? btn("定位", `jump('${x.id}')`) + btn("对照", `jump('${x.id}',!sideIndex,true)`) : ""}${btn("打开", `openDoc('${x.id}')`)}${editable(x) && !inkOnly(x) ? btn("编辑", `edit('${x.id}')`) + btn("追加", `follow('${x.id}')`) : ""}${btn("历史", `versions('${x.id}')`)}${x.pending ? btn("待关联", `rematch('${x.id}')`) : ""}</div></section>`;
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
    seq = by(id)
      ? bookFor(id).scope
        ? bookFor(id).chapters
        : chapters.filter((c) => !books[c.v].scope)
      : [],
    n = seq.indexOf(c);
  const target = (k) => `go('${k}',${second})`;
  return `<div class="pane" data-key="${id}" data-side="${+second}"><div class="read">${n >= 0 ? `<article>${c.body}</article><footer>${n ? btn("← 上一章", target(seq[n - 1].id)) : ""}${seq[n + 1] ? btn("下一章 →", target(seq[n + 1].id)) : ""}</footer>` : !visible(c, +second) ? "<p>此笔记在当前图层不可见</p>" : card(c, true) + (!cut ? btn("建立关联", `startLink('${c.id}')`) : "")}</div></div>`;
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
  const row = $('.toc [data-progress="' + key + '"]')?.closest(".treeRow");
  $(".toc .here")?.classList.remove("here");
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
  const initial = location.hash.slice(1) || ws.last;
  const missing = [initial, ws.side].filter((k) => by(k) && !by(k).body);
  if (missing.length)
    return loadChapters(missing).then(() => {
      if (ticket === drawTicket) render(keep);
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
    a.tabs = a.tabs.filter(
      (v) =>
        paneDoc(v) &&
        !paneDoc(v).deleted &&
        (!v.startsWith("n-") || visible(paneDoc(v), i)),
    );
    if (
      k &&
      (!k.startsWith("n-") || visible(paneDoc(k), i)) &&
      !a.tabs.includes(k)
    )
      a.tabs.push(k);
    a.tabs.sort((u, v) => +a.pins.includes(v) - +a.pins.includes(u));
  }
  pop.hidden = true;
  remember();
  document.body.classList.toggle("reading", !!current);
  document.body.classList.toggle("immersive", !!current && !!ws.focus);
  const name = libraryName();
  const logo = $(".logo");
  if (!logo.querySelector(".brandName"))
    logo.lastChild.replaceWith(
      Object.assign(document.createElement("span"), { className: "brandName" }),
    );
  logo.querySelector(".brandName").textContent = name;
  logo.title = name;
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
      if (frameNode.querySelector(".pane").dataset.key !== key)
        frameNode.outerHTML = frame(key, i);
      else frameNode.classList.toggle("focused", i === sideIndex);
    }
    if (right) $(".annotations").innerHTML = sidebar();
    if (left) focusTree();
  } else {
    main.innerHTML = `<div class="toolbar tools">${btn("←", "trailMove(-1)", "backStep")}${btn("→", "trailMove(1)", "nextStep")}<button onclick="layout('left')">${svg("PanelLeft")} 目录</button>
 <div class="combo"><button onclick="split()">${svg("Columns2")} 分屏</button>${tool("ChevronDown", "选择分屏模式", "splitMenu(this)")}</div>
 ${btn("对照选书", "openInPane()", "chooseCompare")}${btn(ws.focus ? "退出专注" : "专注", "layout('focus')")}${tool("Maximize", "全屏", "fullScreen()")}${tool("Undo2", "撤销高亮 Ctrl+Z", "replay(true)")}${tool("Redo2", "重做高亮 Ctrl+Y", "replay(false)")}${cut ? btn("回放 " + date(cut) + " · 返回现在", "setTime(0)", "chip") : ""}${repair ? btn("取消重新关联", "repair='';render(true)") : ""}${linkSource ? btn("已记录关联起点 · 取消", "cancelLinkSource()", "chip linkSource") : ""}<span class="push"></span>${btn("注释 / 图层", "layout('right')")}</div>
 <div class="desk" style="--l:${ws.width}px;--r:${ws.rightWidth}px">
 ${left ? `<aside class="toc">${treeHTML()}</aside><div class="grip" onpointerdown="dragWidth(event,false)"></div>` : ""}
 <div class="pages ${ws.axis}" style="--ratio:${ws.ratio || 50}%">${frame(id, 0)}${ws.side ? '<div class="divider" onpointerdown="sizePages(event)"></div>' + frame(ws.side, 1) : ""}</div>
 ${right ? `<div class="grip" onpointerdown="dragWidth(event,true)"></div><aside class="annotations">${sidebar()}</aside>` : ""}</div>`;
  }
  navStamp = navigationStamp(left, right);
  document.querySelectorAll(".pane").forEach((p) => {
    if (reuse && p.onscroll) return;
    const k = p.dataset.key;
    if (by(k)) paint(p, k);
    p.onscroll = () => onPaneScroll(p, k);
    p.scrollTop =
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
  finishLocation();
  warmAdjacent();
  $(".tabs .here")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  if (pendingScroll) {
    const k = pendingScroll;
    pendingScroll = "";
    const markEl = $(
      '.pane[data-side="' + sideIndex + '"] mark[data-ids~="' + k + '"]',
    );
    if (markEl) {
      markEl.scrollIntoView({ block: "center" });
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
function paint(p, k) {
  let root = p.querySelector("article"),
    s = root.textContent;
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
  const pre = r.cloneRange();
  pre.selectNodeContents(root);
  pre.setEnd(r.startContainer, r.startOffset);
  const start = pre.toString().length;
  picking = anchor(
    root.textContent,
    start,
    start + r.toString().length,
    by(root.closest(".pane").dataset.key),
  );
  const rect = r.getBoundingClientRect();
  if (continuous && !repair) return highlight(lastInk);
  const ranges = strokes(root.textContent);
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
  let { chapter, book, chapterTitle, start, quote, prefix, suffix } = all[id];
  edit("", {
    chapter,
    book,
    chapterTitle,
    start,
    quote,
    prefix,
    suffix,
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
 <input id="title" placeholder="标题" required value="${esc(x.title)}">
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
 <textarea id="text" rows="7" placeholder="支持 Markdown、[[概念词条]] 和 #标签">${esc(x.text)}</textarea>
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
    if (background && by(x.chapter) && !by(x.chapter).body) continue;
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
  modal(
    kind === "concept" ? "概念词典" : "注释中心",
    `<div class="actions"><input placeholder="搜索原文、笔记、#标签、章节" id="q" oninput="filterNotes()"><select id="volume" onchange="filterNotes()"><option value="">全部图书</option>${opts(bookOptions())}</select><select id="scope" onchange="filterNotes()">${opts(
      [
        ["all", "截至当前层 · 全部日期"],
        ["visible", "当前图层与时间"],
        ["pending", "待重新关联"],
        ["deleted", "回收站"],
      ],
    )}</select>${btn("＋ 新建", `edit('',{},'${kind}')`, "pill")}</div><div id="cards" data-kind="${kind}"></div>`,
    true,
  );
  filterNotes();
}
function filterNotes() {
  let q = $("#q").value.toLowerCase(),
    scope = $("#scope").value,
    b = $("#volume").value;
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
      .join("") || "<p>暂无条目</p>";
}
async function syncNow(show = true, decision = {}) {
  if (busy || cut) return;
  busy = true;
  try {
    const before = cursor;
    const r = await api("sync", { decision, automatic: !show });
    conflicts = r.conflicts;
    issues = r.issues;
    if (r.reset || cursor !== before) render(true);
    $("#sync").textContent =
      "同步" +
      (conflicts.length + issues.length
        ? " • " + (conflicts.length + issues.length)
        : "");
    if (show) {
      const c = conflicts[0],
        x = c && live[c.id];
      modal(
        "Obsidian · 增量同步",
        `<p>写入 ${r.changed} 个文件 · ${conflicts.length} 个冲突</p><p>${esc(issues.join(" · "))}</p>
 ${
   c
     ? `<h3>${esc(c.path)}</h3><div class="pair"><div>网站 · ${esc(x.title)} ${x.deleted ? "已删除" : ""}<pre>${esc(x.text)}</pre></div><div>外部 · ${esc(c.title)} ${c.deleted ? "已删除" : ""}<pre>${esc(c.text)}</pre></div></div>
 <input id="mergedTitle" value="${esc(x.title)}"><textarea id="merged" rows="6">${esc(x.text)}</textarea><div class="actions">${["local", "external", "merge"].map((k, i) => btn(["保留网站版", "采用外部版", "保存人工合并"][i], `resolveConflict('${k}')`, "chip")).join("")}</div>`
     : "同步完成。服务运行且页面打开时每 30 秒检查一次。"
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
async function portable() {
  const r = await api("portable");
  modal(
    "迁移包已校验",
    "<p>" +
      esc(r.path) +
      "</p><p>包含阅读器、五卷 HTML、数据库和知识库。在新目录解压后使用 Python 3.10 或更高版本启动。</p>",
  );
}
async function settings(op = "list", data = {}) {
  let r = await api(op, data);
  if (op === "restore") {
    location.reload();
    return;
  }
  modal(
    "设置与备份",
    `<div class="actions">${btn("修改名称", "renameLibrary()", "chip")}<strong>${esc(libraryName())}</strong></div><p>知识库　${esc(r.vault)}</p><p>备份目录　${esc(r.path)}</p>
 <div class="actions">${btn("生成迁移包", "portable()")}${btn("更改目录", "changePath()")}${btn("立即备份", "settings('backup')", "chip")}${btn("高亮类型", "manageColors()")}${btn("同步笔记", "syncNow()")}</div>
 <p class="dim">/ 搜索　Alt + 1 目录　Alt + 2 注释　Alt + F 专注　Alt + G 图谱</p>
 <h3>SQLite 备份 · 日 / 周 / 月</h3>${op === "verify" ? "完整性校验通过" : ""}
 ${r.files.map((f, i) => `<div class="row"><span>${esc(f)}</span>${btn("校验", `settings('verify',{name:${JSON.stringify(f)}})`)}${btn("恢复", `restore(${JSON.stringify(f)})`)}</div>`).join("")}`,
  );
}
async function changePath() {
  let path = await requestText("本地或同步盘的绝对路径", "");
  if (path) settings("path", { path });
}
async function restore(name) {
  if (await askConfirm("恢复数据库至 " + name + "？恢复前将自动备份当前版本。"))
    settings("restore", { name });
}
$("nav").insertAdjacentHTML(
  "beforeend",
  `<div class="toolsNav">${btn("注释中心", "center()")}${btn("概念词典", "center('concept')")}${btn("关系图谱", "graph()")}<button id="sync" onclick="syncNow()">同步</button>${btn("统计", "stats()")}${btn("设置", "settings()")}</div>`,
);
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
  } else baseKey(e);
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
  setInterval(() => {
    if (!panel.open && !busy && !conflicts.length && !cut && !document.hidden)
      syncNow(false).catch((e) => tip("同步失败 " + e.message));
  }, 30000);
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
};
const state = (ws.panes ??= [
  { tabs: ws.tabs, pins: ws.pins, layer: activeLayer },
  { tabs: ws.side ? [ws.side] : [], pins: [], layer: activeLayer },
]);
let sideIndex = ws.side ? ws.active || 0 : 0;
const slot = (i = sideIndex) => state[i];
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
function go(id, second = false) {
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
function navigate(id, i = sideIndex) {
  go(id, !!i);
}
function paneDoc(id) {
  return id?.startsWith("n-") ? all[id.slice(2)] : by(id);
}
function tabName(id) {
  return paneDoc(id)?.title || "未找到";
}
function tabs(i, id) {
  const a = slot(i);
  return `<div class="tabs" data-slot="${i}" ondragover="event.preventDefault()" ondrop="dropTab(event,${i})">${a.tabs
    .map(
      (
        k,
      ) => `<div draggable="true" data-tab="${k}" ondragstart="event.dataTransfer.setData('text/plain',JSON.stringify([${i},'${k}']))" class="${id === k ? "here" : ""}">
 ${tool(a.pins.includes(k) ? "PinOff" : "Pin", a.pins.includes(k) ? "取消固定" : "固定", `pin(${i},'${k}')`)}<a href="#${k}" onclick="event.preventDefault();navigate('${k}',${i})" title="${esc(tabName(k))}">${esc(tabName(k))}</a>${tool("Columns2", "在另一侧打开", `navigate('${k}',${1 - i})`)}${a.pins.includes(k) ? "" : tool("X", "关闭", `closeTab(${i},'${k}')`)}</div>`,
    )
    .join("")}</div>`;
}
function pin(i, k) {
  let a = slot(i);
  a.pins = a.pins.includes(k) ? a.pins.filter((v) => v !== k) : [...a.pins, k];
  render(true);
}
function closeTab(i, k) {
  let a = slot(i);
  a.tabs = a.tabs.filter((v) => v !== k);
  if ((i ? ws.side : current.id) !== k) return render(true);
  if (a.tabs.length) return navigate(a.tabs.at(-1), i);
  if (i) return closeSplit();
  if (ws.side) {
    state.reverse();
    const next = ws.side;
    ws.side = "";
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
  const [j, k] = data,
    a = slot(i),
    b = slot(j);
  if (!b?.tabs.includes(k)) return;
  if (k.startsWith("n-") && !visible(paneDoc(k), i))
    return tip("请先切换目标图层");
  const target = e.target.closest("[data-tab]")?.dataset.tab;
  if (j === i && target === k) return;
  a.tabs = a.tabs.filter((v) => v !== k);
  a.tabs.splice(target ? a.tabs.indexOf(target) : a.tabs.length, 0, k);
  if (i !== j && !b.pins.includes(k) && b.tabs.length === 1) {
    const prev = i ? ws.side : current.id;
    if (prev !== k) b.tabs.push(prev);
  }
  if (i !== j && !b.pins.includes(k) && b.tabs.length > 1) {
    b.tabs = b.tabs.filter((v) => v !== k);
    if (j && ws.side === k) ws.side = b.tabs.at(-1);
    if (!j && current.id === k) {
      history.replaceState(null, "", "#" + b.tabs.at(-1));
    }
  }
  navigate(k, i);
}
function closeSplit() {
  ws.side = "";
  sideIndex = ws.active = 0;
  render(true);
}
function split(axis = "horizontal") {
  if (!ws.side) {
    ws.side = current.id;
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
  return `<section class="frame ${i === sideIndex ? "focused" : ""}" data-slot="${i}" onpointerdown="if(sideIndex!==${i})activate(${i})">${tabs(i, id)}
 <div class="toolbar panehead">${i ? tool("X", "关闭对照", "closeSplit()") : tool("Library", "返回书架", "go('home')")}
 <small class="bookHint">${esc(bookFor(id)?.name || "笔记")}</small><button class="layerpick" onclick="chooseLayer(this,${i})"><i style="background:${layerColor(owner(i))}"></i><span>${esc(title)}</span>${svg("ChevronDown")}</button>
 <span class="push"></span>${by(id) ? btn(progress[id] === 100 ? "已读" : "标为已读", "setReadingStatus()", "readStatus") : ""}${by(id) ? mark(by(id)) : ""}<small class="percent"></small></div>
 ${pane(id, !!i)}<div class="positionBar"></div></section>`;
}
function sidebar() {
  const k = sideIndex ? ws.side : current.id;
  const list = (noteIndex.byChapter.get(k) || []).filter(
    (x) => visible(x) && !inkOnly(x),
  );
  return `<div class="actions modes">${btn("本章", "ws.layers=false;render(true)", ws.layers ? "" : "chip")}${btn("图层", "ws.layers=true;render(true)", ws.layers ? "chip" : "")}${btn("时间轴", "timeline()")}</div>
 ${ws.layers ? layerHtml() : `<div class="railTitle">${esc(tabName(k).slice(0, 28))}</div><small>${esc(all[activeLayer]?.title)} · ${list.length} 条注释</small>${list.map((x) => card(x, true)).join("") || '<p class="dim empty">选中文字写注释。高亮独立保留在原文中。</p>'}`}`;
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

const themes = [
  ["纯白", "#ffffff", "#242424", "#235f56", "#f6f7f8"],
  ["纸张", "#f8f7f2", "#292c28", "#226454", "#f1f0e9"],
  ["羊皮纸", "#f3e6ce", "#493a2a", "#874d29", "#eaddc4"],
  ["豆沙绿", "#dce9dc", "#273c30", "#235744", "#d1e0d1"],
  ["深灰", "#252629", "#d7d8db", "#95d7c4", "#1d1e21"],
  ["墨黑", "#101112", "#c8c9cc", "#8ed4be", "#18191b"],
];
const defaults = {
  theme: get("dark") ? 4 : 1,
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
let prefs = get("appearance") || structuredClone(defaults),
  profiles = get("profiles") || {};
const osTheme = matchMedia("(prefers-color-scheme: dark)");
function themeId() {
  const now = new Date().toTimeString().slice(0, 5);
  const a = prefs.daytime,
    b = prefs.night;
  const light = a < b ? now >= a && now < b : now >= a || now < b;
  return prefs.mode === "manual"
    ? prefs.theme
    : (prefs.mode === "system" ? osTheme.matches : !light)
      ? 4
      : 1;
}
function family(name) {
  return ["serif", "sans-serif"].includes(name) ? name : JSON.stringify(name);
}
function applyStyle() {
  const k = themeId(),
    [name, paper, ink, tone, rail] = themes[k],
    v = prefs.tints[k] || { paper, ink, tone, rail };
  document.body.dataset.look = k;
  document.body.classList.toggle("dark", k >= 4);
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
          return ctx.measureText("主义主义 Aa 123").width;
        };
        return ["serif", "monospace"].some(
          (base) => measure('"' + f + '",' + base) !== measure(base),
        );
      }),
  );
  for (const font of ["楷体", "仿宋", "黑体", "等线", "Microsoft JhengHei"]) {
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = "32px monospace";
    const w = ctx.measureText("主义主义 ABC").width;
    ctx.font = '32px "' + font + '",monospace';
    if (ctx.measureText("主义主义 ABC").width !== w) available.push(font);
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
function appearance() {
  const k = themeId();
  modal(
    "外观与排版",
    `<div class="looks"><div class="themes">${themes.map(([n, b, c], i) => `<button class="${k === i ? "picked" : ""}" onclick="prefs.mode='manual';changePref('theme',${i},true)" style="background:${prefs.tints[i]?.paper || b};color:${prefs.tints[i]?.ink || c}">文<span>${n}</span></button>`).join("")}</div>
 <div class="actions"><select onchange="changePref('mode',this.value,true)">${opts(
   [
     ["manual", "手动主题"],
     ["system", "跟随系统"],
     ["time", "日夜定时"],
   ],
   prefs.mode,
 )}</select>
 ${prefs.mode === "time" ? `日间<input type="time" value="${prefs.daytime}" onchange="changePref('daytime',this.value,true)">夜间<input type="time" value="${prefs.night}" onchange="changePref('night',this.value,true)">` : ""}
 ${btn("导入字体", "$('#fontfile').click()")}</div>
 <div class="preview">哲学从追问世界开始。<br>在阅读中，重新审视熟悉的概念。</div>
 <div class="fontpick">${fontPicker("正文", "font")}${fontPicker("标题", "heading")}${fontPicker("界面", "ui")}</div>
 <div class="ranges">${range("字号", "size", 14, 36)}${range("字重", "weight", 300, 900, 100)}${range("行距", "line", 1.2, 2.8, 0.05)}${range("字距", "space", 0, 5, 0.25)}${range("段距", "gap", 0, 3, 0.1)}${range("宽度", "width", 460, 1300, 10)}${range("历史保留 %", "fade", 10, 100)}${range("高亮强度 %", "strength", 10, 100)}</div>
 <div class="actions">${["indent", "justify"].map((key, i) => `<label><input type="checkbox" onchange="changePref('${key}',this.checked)" ${prefs[key] ? "checked" : ""}>${["首行缩进", "两端对齐"][i]}</label>`).join("")}</div>
 <details><summary>自定义当前主题</summary><div class="actions">${["paper", "ink", "tone", "rail"].map((key, i) => `<label>${["背景", "文字", "强调", "侧栏"][i]}<input type="color" value="${prefs.tints[k]?.[key] || themes[k][1 + i]}" oninput="tint('${key}',this.value)"></label>`).join("")}</div>
 高亮色 <div class="actions">${colors.map(([n, c], i) => `<input title="${esc(n)}" type="color" value="${c}" oninput="(prefs.paints[${k}]??={})[${i}]=this.value;redrawStyle()">`).join("")}</div></details>
 <div class="actions"><input id="profile" placeholder="阅读配置名称">${btn("保存配置", "saveProfile()", "pill")}${btn("重置", "prefs=structuredClone(defaults);redrawStyle();appearance()")}</div>
 <div class="actions">${Object.keys(profiles)
   .map((name, i) => btn(name, `loadProfile(${i})`, "chip"))
   .join("")}</div></div>`,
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
  applyStyle();
  $("#theme").innerHTML = svg("Type") + " 外观";
  $("#theme").title = "外观与排版";
  $("#theme").setAttribute("aria-label", "外观与排版");
  $("#theme").onclick = appearance;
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
