const pendingChapters = new Map();
async function loadChapters(keys) {
  const allIds = [...new Set(keys.filter((k) => by(k) && !by(k).body))];
  const ids = allIds.filter((k) => !pendingChapters.has(k));
  if (ids.length) {
    const task = api("chapters", { ids })
      .then((bodies) => {
        for (const k of ids) {
          if (!bodies[k]) throw Error("章节已改变，请刷新书架");
          by(k).body = bodies[k];
        }
      })
      .finally(() => ids.forEach((k) => pendingChapters.delete(k)));
    ids.forEach((k) => pendingChapters.set(k, task));
  }
  await Promise.all(new Set(allIds.map((k) => pendingChapters.get(k))));
}
let preloadTimer;
function warmAdjacent() {
  clearTimeout(preloadTimer);
  preloadTimer = setTimeout(() => {
    const keys = [];
    for (const id of [current?.id, ws.side]) {
      const c = by(id);
      if (!c) continue;
      const group = books[c.v].chapters;
      for (const j of [c.i - 1, c.i + 1]) if (group[j]) keys.push(group[j].id);
    }
    if (keys.length && !document.hidden) loadChapters(keys).catch(() => {});
  }, 250);
}
const progress = assetState.progress,
  expansion = get("treeOpen") || {};
function treeHTML() {
  const key = sideIndex ? ws.side : current?.id;
  const stats = {};
  for (const n of notes)
    if (n.chapter && visible(n)) {
      let a = (stats[n.chapter] ??= [0, 0, 0]);
      a[inkOnly(n) ? 0 : 1]++;
      if (
        /#疑问|#待解决/.test(n.text) ||
        n.links?.some((e) => e.type === "存疑")
      )
        a[2]++;
    }
  function node(x) {
    const { c, kids } = x,
      a = stats[c.id] || [0, 0, 0],
      pct = progress[c.id] || 0;
    const expanded = expansion[c.id] ?? x.on;
    const info = [
      pct === 100 ? "已读" : pct ? pct + "%" : "",
      a[0] ? a[0] + " 高亮" : "",
      a[1] ? a[1] + " 注释" : "",
      a[2] ? a[2] + " 存疑" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return `<div class="branch"><div class="treeRow ${key === c.id ? "here" : ""}">${kids.length ? `<button class="twist" aria-label="展开或收起" aria-expanded="${!!expanded}" onclick="fold(this,'${c.id}')">${svg("ChevronDown")}</button>` : '<span class="leaf"></span>'}<a href="#${c.id}" onclick="event.preventDefault();navigate('${c.id}')" title="${esc(c.title)}"><span>${esc(c.title)}</span><small data-progress="${c.id}">${esc(info)}</small></a></div>${kids.length ? `<div class="children" ${expanded ? "" : "hidden"}>${kids.map(node).join("")}</div>` : ""}</div>`;
  }
  return books
    .map((b, i) => {
      if (b.archived) return "";
      const roots = [],
        stack = [];
      for (const c of b.chapters) {
        const code = c.title.match(/^[\d＄$]+(?:-\d+)*/)?.[0] || "";
        while (
          stack.length &&
          code !== stack.at(-1).code &&
          !code.startsWith(stack.at(-1).code + "-")
        )
          stack.pop();
        const same = stack.at(-1)?.code === code;
        const x = { c, code, kids: [], on: key === c.id };
        if (x.on)
          stack.forEach((parent) => {
            parent.on = true;
            if (key !== lastTree) delete expansion[parent.c.id];
          });
        (stack.at(-1)?.kids || roots).push(x);
        if (code && !same) stack.push(x);
      }
      const read = b.chapters.filter((c) => progress[c.id] === 100).length;
      return `<details ${i === (by(key)?.v ?? vol) ? "open" : ""}><summary>${esc(b.label)}　${esc(b.name)} <small>${read}/${b.chapters.length}</small></summary>${roots.map(node).join("")}</details>`;
    })
    .join("");
}
let lastTree;
function fold(b, id) {
  const children = b.parentElement.nextElementSibling;
  children.hidden = !children.hidden;
  expansion[id] = !children.hidden;
  b.setAttribute("aria-expanded", !children.hidden);
  save("treeOpen", expansion);
}
let trail = get("trail") || [],
  trailAt = get("trailAt") ?? trail.length - 1,
  restoreSpot = null,
  searchSpot = null;
function snapshot() {
  return Array.from(document.querySelectorAll(".pane"), (p) => ({
    key: p.dataset.key,
    top: p.scrollTop,
  }));
}
function captureLocation() {
  if (cut || restoreSpot || trailAt < 0) return;
  const old = snapshot();
  if (old.length && old[0].key === trail[trailAt]?.[0].key)
    trail[trailAt] = old;
}
function finishLocation() {
  const here = snapshot();
  if (!here.length) return;
  lastTree = sideIndex ? ws.side : current.id;
  if (restoreSpot) {
    document.querySelectorAll(".pane").forEach((p, i) => {
      p.scrollTop = restoreSpot[i]?.top || 0;
    });
    restoreSpot = null;
  } else if (
    !cut &&
    (searchSpot ||
      pendingScroll ||
      trail[trailAt]?.map((x) => x.key).join("|") !==
        here.map((x) => x.key).join("|"))
  ) {
    trail = trail
      .slice(0, trailAt + 1)
      .concat([here])
      .slice(-100);
    trailAt = trail.length - 1;
  }
  if (!cut) {
    save("trail", trail);
    save("trailAt", trailAt);
  }
  for (const [key, disabled, label] of [
    ["backStep", trailAt <= 0, "返回上个位置"],
    ["nextStep", trailAt >= trail.length - 1, "前往下个位置"],
  ]) {
    const b = $("." + key);
    b.disabled = disabled || !!cut;
    b.title = label;
  }
  if (searchSpot) {
    const spot = searchSpot;
    searchSpot = null;
    requestAnimationFrame(() => reveal(spot));
  }
}
function trailMove(dir) {
  if (cut) return;
  let j = trailAt + dir;
  while (
    trail[j] &&
    (!paneDoc(trail[j][0].key) || paneDoc(trail[j][0].key).deleted)
  )
    j += dir;
  if (!trail[j]) return;
  captureLocation();
  trailAt = j;
  restoreSpot = trail[j];
  ws.side = restoreSpot[1]?.key || "";
  go(restoreSpot[0].key);
}
window.addEventListener("pagehide", () => {
  if (!cut) {
    captureLocation();
    save("trail", trail);
  }
});
function updateTreeStats(k) {
  const m = $('[data-progress="' + k + '"]');
  if (!m) return;
  const entries = (noteIndex.byChapter.get(k) || []).filter((n) => visible(n));
  const count = entries.filter(inkOnly).length;
  const doubts = entries.filter(
    (n) =>
      /#疑问|#待解决/.test(n.text) || n.links?.some((e) => e.type === "存疑"),
  ).length;
  const pct = progress[k];
  m.textContent = [
    pct === 100 ? "已读" : pct ? pct + "%" : "",
    count ? count + " 高亮" : "",
    entries.length - count ? entries.length - count + " 注释" : "",
    doubts ? doubts + " 存疑" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function recordProgress(p, value) {
  const k = p.dataset.key;
  if (!by(k) || value <= (progress[k] || 0)) return;
  progress[k] = value;
  markAsset("progress", 300);
  updateTreeStats(k);
}
let searchSerial = 0,
  searchDelay,
  searchType = "all";
const SEARCH_TABS = [
  ["all", "全部"],
  ["body", "原文"],
  ["excerpt", "摘录"],
  ["note", "注释"],
  ["concept", "概念"],
  ["tag", "标签"],
];
function tagsOf(text) {
  const found = new Set();
  for (const match of String(text ?? "").matchAll(
    /(?:^|\s)#([\p{L}\p{N}_/-]+)/gu,
  ))
    found.add(match[1].toLowerCase());
  return found;
}
function tagMatches(text, query) {
  let wanted = String(query ?? "").trim().toLowerCase();
  while (wanted.startsWith("#")) wanted = wanted.slice(1);
  wanted = wanted.replace(/\/+$/, "");
  if (!wanted) return false;
  for (const tag of tagsOf(text))
    if (tag === wanted || tag.startsWith(wanted + "/")) return true;
  return false;
}
function initNavigation() {
  $(".search").onclick = () => searchBook();
  $(".search").innerHTML =
    icon("search") + "<span>搜索全书</span><kbd>Ctrl K</kbd>";
  $(".search").setAttribute("aria-label", "搜索全书");
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.target.closest("input,textarea,[contenteditable]") || dlg.open)
        return;
      if (
        (e.key === "/" && !panel.open) ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !panel.open)
      ) {
        e.preventDefault();
        searchBook();
      }
      if (
        e.altKey &&
        ["ArrowLeft", "ArrowRight"].includes(e.key) &&
        !panel.open
      ) {
        e.preventDefault();
        trailMove(e.key === "ArrowLeft" ? -1 : 1);
      }
    },
    true,
  );
}
function searchBook(term = "", type = "all") {
  searchType = type;
  modal(
    "搜索全书",
    `<input maxlength="160" id="find" placeholder="搜索 ${chapters.length} 章正文、笔记、概念、#标签或原文摘录" value="${esc(term)}" oninput="deferSearch()">
 <div class="actions findTabs">${SEARCH_TABS.map(([, name], i) => btn(name, `searchTab(${i})`)).join("")}</div>
 <div class="actions findFilters"><select id="findBook" onchange="lookup()">${opts([["", "全部图书"], ...bookOptions()], "")}</select>
 ${bookFilters("find", "lookup()")}<select id="findLayer" onchange="lookup()">${opts([["", "可见图层"], ...layers.slice(0, indexOfLayer(activeLayer) + 1).map((l) => [l.id, layerOptionLabel(l)])], "")}</select>
 <input type="date" title="笔记起始日期" id="findStart" onchange="lookup()"><input type="date" title="笔记结束日期" id="findEnd" onchange="lookup()"></div>
 <div id="matches"></div>`,
    true,
  );
  $("#find").focus();
  $("#find").select();
  lookup();
}
function deferSearch() {
  clearTimeout(searchDelay);
  searchSerial++;
  searchDelay = setTimeout(() => lookup(), 125);
}
function searchTab(n) {
  searchType = SEARCH_TABS[n]?.[0] || "all";
  lookup();
}
function lit(s, q) {
  const e = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(e, "gi");
}
function emphasize(s, q) {
  let i = 0,
    out = "";
  for (const m of s.matchAll(lit(s, q))) {
    out += esc(s.slice(i, m.index)) + "<mark>" + esc(m[0]) + "</mark>";
    i = m.index + m[0].length;
  }
  return out + esc(s.slice(i));
}
function rememberQuery() {
  const q = $("#find")?.value.trim();
  if (q)
    save(
      "recentQ",
      [q, ...(get("recentQ") || []).filter((x) => x !== q)].slice(0, 12),
    );
}
async function lookup(offset = 0) {
  if (!$("#find")) return;
  const seq = ++searchSerial,
    q = $("#find").value.trim(),
    v = $("#findBook").value,
    l = $("#findLayer").value,
    start = $("#findStart").value,
    end = $("#findEnd").value;
  const box = $("#matches");
  document
    .querySelectorAll(".findTabs button")
    .forEach((b, i) =>
      b.classList.toggle(
        "chip",
        SEARCH_TABS[i]?.[0] === searchType,
      ),
    );
  if (!q) {
    box.innerHTML = `<div class="actions">最近搜索 ${(get("recentQ") || []).map((n, i) => btn(n, `$('#find').value=get('recentQ')[${i}];lookup()`, "chip")).join("")}${btn("清空", "save('recentQ',[]);lookup()")}</div>`;
    return;
  }
  box.textContent = "正在查找…";
  const textSearch = ["body", "all"].includes(searchType);
  const matching =
    l || start || end
      ? [
          ...new Set(
            notes
              .filter(
                (n) =>
                  visible(n) &&
                  (!l || l === n.layer) &&
                  (!start || day(n.created) >= start) &&
                  (!end || day(n.created) <= end),
              )
              .map((n) => n.chapter)
              .filter(Boolean),
          ),
        ]
      : null;
  const r = textSearch
    ? await api("search", {
        q,
        volume: v,
        books: books.filter((b) => passesBook(b, "find")).map((b) => b.slug),
        offset,
        ids: l || start || end ? matching : null,
      })
    : { hits: [], total: 0, counts: {} };
  if (seq !== searchSerial || !box.isConnected) return;
  const lower = q.toLowerCase();
  const common = (x) =>
    (!l || x.layer === l) &&
    (!start || day(x.created) >= start) &&
    (!end || day(x.created) <= end) &&
    passesBook(identifyBook(x), "find") &&
    (!v || identifyBook(x) === books[+v]);
  let items = [];
  if (searchType === "body") items = [];
  else if (searchType === "excerpt")
    items = notes.filter(
      (x) =>
        x.kind === "note" &&
        !!x.quote &&
        !x.pending &&
        visible(x) &&
        common(x) &&
        x.quote.toLowerCase().includes(lower),
    );
  else if (searchType === "tag")
    items = notes.filter(
      (x) => visible(x) && !inkOnly(x) && common(x) && tagMatches(x.text, q),
    );
  else
    items = notes.filter(
      (x) =>
        visible(x) &&
        !inkOnly(x) &&
        common(x) &&
        ["all", x.kind].includes(searchType) &&
        [x.title, x.text, x.quote].join(" ").toLowerCase().includes(lower),
    );
  const counts = Object.entries(r.counts)
    .map(([k, n]) => esc(books[k].name) + " " + n)
    .join("　");
  const excerpt = searchType === "excerpt";
  box.innerHTML = `<p class="dim">${
    excerpt
      ? `${items.length} 条摘录`
      : `${r.total} 处原文 · ${items.length} 条笔记与概念　${counts}`
  }</p>
 ${textSearch && (l || start || end) ? "<small>已按图层/日期限定在有匹配标记的章节内检索全文</small>" : ""}
  ${items.map((x) => `<button class="match${excerpt ? " excerptHit" : ""}"${excerpt ? ` data-kind="${inkOnly(x) ? "highlight" : "note"}"` : ""} onclick="rememberQuery();jump('${x.id}')"><small>${esc(all[x.layer]?.title || "概念")}${excerpt ? " · " + (inkOnly(x) ? "高亮摘录" : "注释摘录") : ""}</small><b>${emphasize(x.title, q)}</b>${emphasize((excerpt ? x.quote : x.text).slice(0, excerpt ? 180 : 150), q)}</button>`).join("")}
 ${r.hits.map((x) => `<button class="match" onclick="visitHit('${x.id}',${x.n})"><small>${esc(bookFor(x.id).name)} · ${esc(by(x.id).title)}</small>${emphasize(x.snippet, q)}</button>`).join("")}
 <div class="actions">${offset ? btn("上一页", `lookup(${offset - 60})`) : ""}${offset + 60 < r.total ? btn("下一页", `lookup(${offset + 60})`) : ""}</div>`;
  panel.scrollTop = 0;
}
function visitHit(key, n) {
  rememberQuery();
  searchSpot = { key, n, q: $("#find").value.trim() };
  panel.close();
  ws.focus = false;
  navigate(key);
}
function reveal({ key, n, q }) {
  const el = $('.pane[data-side="' + sideIndex + '"] article');
  if (!el || !q) return;
  let match;
  const pattern = lit("", q),
    source = el.textContent;
  for (let i = 0; i <= n; i++) {
    match = pattern.exec(source);
    if (!match) break;
  }
  if (!match) return tip("原文已更新，请重新搜索");
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT),
    range = document.createRange();
  let offset = 0,
    a = match.index,
    b = a + match[0].length;
  while (walk.nextNode()) {
    const node = walk.currentNode;
    if (offset <= a && a < offset + node.length)
      range.setStart(node, a - offset);
    if (offset < b && b <= offset + node.length) {
      range.setEnd(node, b - offset);
      break;
    }
    offset += node.length;
  }
  const paneEl = el.closest(".pane");
  paneEl.scrollTop +=
    range.getBoundingClientRect().top -
    paneEl.getBoundingClientRect().top -
    paneEl.clientHeight * 0.35;
  if (window.Highlight) {
    const h = new Highlight(range);
    CSS.highlights.set("match", h);
    setTimeout(() => {
      if (CSS.highlights.get("match") === h) CSS.highlights.delete("match");
    }, 8000);
  } else getSelection().selectAllChildren(range.startContainer);
}
