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
      if (!c || books[c.v].pdf) continue;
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
  const active = by(key)?.v ?? vol;
  return books.map((b,i) => {
    if (b.archived) return "";
    const read = b.chapters.filter(c => progress[c.id] === 100).length;
    return `<details data-volume="${i}" ontoggle="toggleVolume(this)" ${i === active ? "open" : ""}><summary>${esc(b.label)}　${esc(b.name)} <small>${read}/${b.chapters.length}</small></summary>${i === active ? chapterTree(b, key) : ""}</details>`;
  }).join("");
}
function toggleVolume(group) {
  if (!group.isConnected) return;
  const summary = group.firstElementChild;
  if (!group.open) {
    if (summary.nextElementSibling) group.replaceChildren(summary);
  } else if (!summary.nextElementSibling) {
    const key = sideIndex ? ws.side : current?.id;
    summary.insertAdjacentHTML("afterend",chapterTree(books[+group.dataset.volume],key));
  }
}
function chapterTree(b,key) {
  if (b.epub?.toc?.length) return epubToc(b,key);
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
    return `<div class="branch"><div class="treeRow ${key === c.id ? "here" : ""}">${kids.length ? `<button class="twist" aria-label="展开或收起" aria-expanded="${!!expanded}" onclick="fold(this,'${c.id}')">${svg("ChevronDown")}</button>` : '<span class="leaf"></span>'}<a href="#${c.id}" onclick="event.preventDefault();navigate('${c.id}',sideIndex,event.ctrlKey||event.metaKey)" onauxclick="if(event.button===1){event.preventDefault();navigate('${c.id}',sideIndex,true)}" title="${esc(c.title)}"><span>${esc(c.title)}</span><small data-progress="${c.id}">${esc(info)}</small></a></div>${kids.length ? `<div class="children" ${expanded ? "" : "hidden"}>${kids.map(node).join("")}</div>` : ""}</div>`;
  }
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
  return roots.map(node).join("");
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
let epubSpot = null;
function epubGo(chapter, anchor, side, openNew = false) {
  epubSpot = { chapter, anchor, side: current ? side : 0 };
  navigate(chapter, epubSpot.side, openNew);
}
document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest("a[data-epub-link],a[data-epub-chapter]");
  if (!link) return;
  event.preventDefault();
  const openNew = !!(event.ctrlKey || event.metaKey);
  if (link.dataset.epubChapter) {
    if (link.hasAttribute("data-epub-modal")) panel.close();
    epubGo(link.dataset.epubChapter, link.dataset.epubFragment, link.hasAttribute("data-epub-modal") ? 0 : sideIndex, openNew);
    return;
  }
  const pane = link.closest(".pane");
  const book = pane && bookFor(pane.dataset.key);
  if (!book?.epub) return;
  try {
    const [index, anchor] = JSON.parse(link.dataset.epubLink);
    const chapter = book.chapters[index];
    if (Number.isInteger(index) && typeof anchor === "string" && chapter)
      return epubGo(chapter.id, anchor, Number(pane.dataset.side), openNew);
  } catch {}
  tip("此书内链接无法定位");
});
function revealEpub() {
  if (!epubSpot) return false;
  const spot = epubSpot;
  epubSpot = null;
  const pane = $(`.pane[data-side="${spot.side}"]`);
  if (pane?.dataset.key !== spot.chapter) return false;
  if (!spot.anchor) { pane.scrollTop = 0; return true; }
  const anchor = [...pane.querySelectorAll("article [data-epub-anchor]")].find(el => el.dataset.epubAnchor === spot.anchor);
  if (anchor) pane.scrollTop += anchor.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  else tip("此书内链接无法定位");
  return !!anchor;
}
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
function finishLocation(epubJump = false) {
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
    (epubJump || searchSpot ||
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
let cmdActiveIndex = 0;
function quickCommandsList() {
  return [
    ["打开注释中心", "全部批注与摘录", "center()"],
    ["打开概念词典", "全局共享概念词条", "center('concept')"],
    ["打开关系图谱", "Alt + G", "graph()"],
    ["外观与皮肤设置", "8 套配色 · 双气质混搭", "appearance()"],
    [
      "切换界面气质（人文书房 / 现代工作台）",
      prefs.skin === "editorial" ? "当前：人文书房" : "当前：现代工作台",
      "panel.close();changePref('skin',prefs.skin==='editorial'?'workspace':'editorial',false)",
    ],
    ["立即执行 Obsidian 同步", scheduleConfig.restored ? "同步暂停" : "双向增量同步", "panel.close();syncNow()"],
    [ws.focus ? "退出专注模式" : "进入专注模式", "Alt + F", "panel.close();layout('focus')"],
    [ws.side ? "关闭分屏对照" : "开启左右分屏", "分屏阅读", ws.side ? "panel.close();closeSplit()" : "panel.close();if(current)split()"],
    ["打开阅读统计", "时长与分卷进度", "stats()"],
    ["打开设置与备份", "备份、迁移包与配置", "settings()"],
  ];
}
function handleCommandKey(e) {
  if (e.isComposing) return;
  if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
  const items = [...panel.querySelectorAll(".cmdItem, .match")];
  if (!items.length) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    cmdActiveIndex = (cmdActiveIndex + 1) % items.length;
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    cmdActiveIndex = (cmdActiveIndex - 1 + items.length) % items.length;
  } else if (e.key === "Enter") {
    e.preventDefault();
    const item = items[Math.min(cmdActiveIndex, items.length - 1)];
    if (e.shiftKey && item?.dataset.hit) visitHit(item.dataset.hit, Number(item.dataset.occurrence), true);
    else item?.click();
    return;
  }
  items.forEach((el, idx) => el.classList.toggle("active", idx === cmdActiveIndex));
  items[cmdActiveIndex]?.scrollIntoView({ block: "nearest" });
}
function searchBook(term = "", type = "all") {
  searchType = type;
  cmdActiveIndex = 0;
  modal(
    "命令与全局检索",
    `<input maxlength="160" id="find" aria-label="输入检索词" placeholder="搜索 ${chapters.length} 章正文、摘录、笔记、概念或 #标签（↑↓ 选择，Enter 跳转）" value="${esc(term)}" oninput="deferSearch()" onkeydown="handleCommandKey(event)">
 <div class="actions findTabs">${SEARCH_TABS.map(([, name], i) => btn(name, `searchTab(${i})`)).join("")}</div>
 <div class="actions findFilters"><select id="findBook" onchange="lookup()">${opts([["", "全部图书"], ...bookOptions()], "")}</select>
 ${bookFilters("find", "lookup()")}<select id="findLayer" onchange="lookup()">${opts([["", "可见图层"], ...layers.slice(0, indexOfLayer(activeLayer) + 1).map((l) => [l.id, layerOptionLabel(l)])], "")}</select>
 <input type="date" title="笔记起始日期" id="findStart" onchange="lookup()"><input type="date" title="笔记结束日期" id="findEnd" onchange="lookup()"></div>
 <div id="matches"></div>`,
    true,
    true,
    "command",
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
    cmdActiveIndex = 0;
    const recent = get("recentQ") || [];
    const cmds = quickCommandsList();
    box.innerHTML = `${
      recent.length
        ? `<div class="cmdSection"><div class="actions"><small class="dim">最近搜索</small>${recent.map((n, i) => btn(n, `$('#find').value=get('recentQ')[${i}];lookup()`, "chip")).join("")}${btn("清空", "save('recentQ',[]);lookup()", "push")}</div></div>`
        : ""
    }<div class="cmdSection"><small class="dim">快捷命令（↑↓ 选择，Enter 执行）</small><div class="cmdList">${cmds
      .map(
        ([label, hint, fn], idx) =>
          `<button type="button" class="cmdItem${idx === 0 ? " active" : ""}" onmouseenter="cmdActiveIndex=${idx}" onclick="${esc(fn)}"><span>${esc(label)}</span><small class="dim">${esc(hint)}</small></button>`,
      )
      .join("")}</div></div>`;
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
  cmdActiveIndex = 0;
  box.innerHTML = `<p class="dim">${
    excerpt
      ? `${items.length} 条摘录`
      : `${r.total} 处原文 · ${items.length} 条笔记与概念　${counts}`
  }</p>
 ${textSearch && (l || start || end) ? "<small>已按图层/日期限定在有匹配标记的章节内检索全文</small>" : ""}
  ${items.map((x) => `<button class="match${excerpt ? " excerptHit" : ""}"${excerpt ? ` data-kind="${inkOnly(x) ? "highlight" : "note"}"` : ""} onclick="rememberQuery();jump('${x.id}')"><small>${esc(all[x.layer]?.title || "概念")}${excerpt ? " · " + (inkOnly(x) ? "高亮摘录" : "注释摘录") : ""}</small><b>${emphasize(x.title, q)}</b>${emphasize((excerpt ? x.quote : x.text).slice(0, excerpt ? 180 : 150), q)}</button>`).join("")}
 ${r.hits.length ? '<p class="dim">选中原文后按 Shift + Enter 添加注释</p>' : ""}
 ${r.hits.map((x) => `<button class="match" data-hit="${x.id}" data-occurrence="${x.n}" aria-keyshortcuts="Shift+Enter" onclick="visitHit('${x.id}',${x.n},event.shiftKey)"><small>${esc(bookFor(x.id).name)} · ${esc(by(x.id).title)}</small>${emphasize(x.snippet, q)}</button>`).join("")}
 <div class="actions">${offset ? btn("上一页", `lookup(${offset - 60})`) : ""}${offset + 60 < r.total ? btn("下一页", `lookup(${offset + 60})`) : ""}</div>`;
  box.querySelector(".match")?.classList.add("active");
  panel.scrollTop = 0;
}
function visitHit(key, n, annotate = false) {
  rememberQuery();
  searchSpot = { key, n, q: $("#find").value.trim(), annotate };
  panel.close();
  ws.focus = false;
  navigate(key);
}
function reveal({ key, n, q, annotate }) {
  const el = pdfReader.layerFor($('.pane[data-side="' + sideIndex + '"] article'),key);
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
  if (!pdfReader.reveal(range)) paneEl.scrollTop +=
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
  if (annotate) {
    const chapter = by(key), book = bookFor(key);
    edit("", book.pdf ? pdfReader.anchorFor(book,chapter.i,el,a,b) : anchor(source,a,b,chapter));
  }
}
