// Stable legacy keys are never rewritten. Additional volumes have their own layer scopes.
const baseScope = "ismism",
  scopeOf = (l) => l?.scope || baseScope;
const bookFor = (k) => books[by(k)?.v];
function volumeSize(list) {
  const pages = sum(list.map(b=>b.pdf ? b.chapters.length : 0));
  const chapters = sum(list.map(b=>b.pdf ? 0 : b.chapters.length));
  return [chapters && chapters+" 章", pages && pages+" 页"].filter(Boolean).join(" · ") || "0 章";
}
function layerOptionLabel(layer) {
  const scope = scopeOf(layer),
    owner =
      scope === baseScope
        ? books.find((b) => !b.scope)?.series || "红色经典"
        : books.find((b) => b.scope === scope)?.name || scope;
  return owner + " · " + layer.title;
}
let scopeSource, layerGroups;
function layerSet(scope) {
  if (scopeSource !== all) {
    scopeSource = all;
    layerGroups = new Map();
    for (const l of Object.values(all)
      .filter((l) => l.kind === "layer" && !l.deleted)
      .sort((a, b) => (a.order || 0) - (b.order || 0))) {
      const key = scopeOf(l);
      if (!layerGroups.has(key)) layerGroups.set(key, []);
      layerGroups.get(key).push(l);
    }
  }
  return layerGroups.get(scope) || [];
}
function paneScope(i) {
  const key = i ? ws.side : current?.id;
  if (by(key)) return scopeOf(bookFor(key));
  const doc = paneDoc(key);
  return doc?.layer ? scopeOf(all[doc.layer]) : scopeOf(all[slot(i).layer]);
}
function chosenFor(scope, i = sideIndex) {
  const a = slot(i);
  const list = layerSet(scope);
  const id = scopeOf(all[a.layer]) === scope ? a.layer : a.savedLayers?.[scope];
  return list.some((l) => l.id === id) ? id : list[0]?.id;
}
function selectScope(i) {
  const a = slot(i);
  a.savedLayers ??= {};
  if (all[a.layer] && !all[a.layer].deleted)
    a.savedLayers[scopeOf(all[a.layer])] = a.layer;
  const scope = paneScope(i);
  if (scopeOf(all[a.layer]) !== scope) a.solo = false;
  a.layer = chosenFor(scope, i);
  if (i === sideIndex) {
    layers = layerSet(scope);
    activeLayer = a.layer;
  }
}
function layerAllowed(x, i = sideIndex) {
  const l = all[x.layer],
    scope = scopeOf(l),
    list = layerSet(scope);
  if (!l || l.deleted) return false;
  const active = chosenFor(scope, i);
  return list.indexOf(l) <= list.findIndex((el) => el.id === active);
}
function bookFilters(id, fn) {
  const rows = books.filter((b) => id === "lib" || !b.archived);
  const choices = (key, title) =>
    `<select id="${id + key}" onchange="${fn}"><option value="">${title}</option>${opts(
      [...new Set(rows.map((b) => b[key]).filter(Boolean))].map((v) => [v, v]),
      "",
    )}</select>`;
  return (
    choices("series", "全部系列") +
    choices("author", "全部作者") +
    choices("category", "全部分类")
  );
}
function passesBook(b, id) {
  return ["series", "author", "category"].every((key) => {
    const v = $("#" + id + key)?.value;
    return !v || v === b?.[key];
  });
}
function bookOptions() {
  return books
    .map((b, i) => [String(i), b.name + (b.author ? " · " + b.author : "")])
    .filter(([i]) => !books[i].archived);
}
function identifyBook(x) {
  return (
    bookFor(x.chapter) ||
    books.find((b) => b.scope && b.scope === all[x.layer]?.scope)
  );
}
function displayName(x) {
  return identifyBook(x)?.name || x.book || "";
}
function bookStart(b) {
  return lastReadForBook(b) || b.chapters[0].id;
}
function openInPane() {
  modal(
    "选择对照图书",
    `<input id="chooseTitle" placeholder="书名或作者" oninput="filterCompare()"><div id="compareBooks"></div>`,
  );
  filterCompare();
}
function filterCompare() {
  const q = $("#chooseTitle").value.trim().toLowerCase();
  $("#compareBooks").innerHTML = books
    .filter(
      (b) =>
        !b.archived &&
        (b.name + " " + (b.author || "")).toLowerCase().includes(q),
    )
    .map((b) =>
      btn(
        b.name + " · " + volumeSize([b]),
        `panel.close();go('${bookStart(b)}',true)`,
        "match",
      ),
    )
    .join("");
}
function recentReadingCards() {
  const lastDayForBook = new Map(),
    chapterBook = new Map();
  for (const b of books)
    if (!b.archived) for (const c of b.chapters) chapterBook.set(c.id, b.slug);
  const days = Object.keys(assetState.reading_log || {}).sort().reverse();
  for (const d of days) {
    const entries = assetState.reading_log[d] || {};
    for (const [cid, sec] of Object.entries(entries)) {
      if (!sec) continue;
      const slug = chapterBook.get(cid);
      if (slug && !lastDayForBook.has(slug)) lastDayForBook.set(slug, d);
    }
  }
  const list = [];
  const palette = ["#1e594d", "#a24e34", "#304c74", "#805b34", "#5a4666"];
  for (const b of books) {
    if (b.archived) continue;
    const saved = assetState.last_read.byBook?.[b.slug];
    const isGlobal = b.chapters.some((c) => c.id === assetState.last_read.global);
    const activeId =
      saved && b.chapters.some((c) => c.id === saved)
        ? saved
        : isGlobal
          ? assetState.last_read.global
          : "";
    const activeDay = lastDayForBook.get(b.slug) || "";
    if (!activeId && !activeDay) continue;
    const ch = b.chapters.find((c) => c.id === activeId) || b.chapters[0];
    const pct = Math.round(
      sum(b.chapters.map((c) => progress[c.id] || 0)) / Math.max(1, b.chapters.length),
    );
    const rank =
      (isGlobal ? "9999-99-99" : activeDay || "0000-00-00") + (saved ? "1" : "0");
    list.push({ b, i: books.indexOf(b), ch, pct, rank });
  }
  list.sort((a, b) => b.rank.localeCompare(a.rank));
  const top = list.slice(0, 3);
  if (!top.length) return "";
  return `<section class="recentSection"><div class="sectionLabel"><h2>最近阅读</h2></div><div class="recentStrip">${top
    .map(
      ({ b, i, ch, pct }) => `<div class="recentCard">
  <div class="recentThumb" style="--c:${palette[i % 5]}">${b.hasCover ? `<img loading="lazy" src="/cover/${b.slug}" alt="">` : `<span>${esc(b.name.slice(0, 4))}</span>`}</div>
  <div class="recentBody"><strong>${esc(b.name)}</strong><small>${esc(ch.title)}</small><div class="recentMeta"><progress value="${pct}" max="100"></progress><small>${pct}%</small></div></div>
  <a class="chip" href="#${ch.id}">续读</a></div>`,
    )
    .join("")}</div></section>`;
}
function setShelfView(view) {
  ws.shelfView = view === "list" ? "list" : "grid";
  remember();
  document
    .querySelectorAll(".shelfSwitch button")
    .forEach((b) => b.classList.toggle("active", b.dataset.view === ws.shelfView));
  listBooks();
}
function bookHome() {
  const last = by(lastReadGlobal()),
    openBooks = books.filter((b) => !b.archived),
    resume = last && !books[last.v].archived ? last : openBooks[0]?.chapters[0] || chapters[0];
  main.innerHTML = `<header class="libHead"><div><small>个人藏书 · ${openBooks.length} 本</small><div class="homeName"><h1>${esc(libraryName())}</h1><button type="button" title="修改名称" aria-label="修改名称" onclick="renameLibrary()">${svg("Pencil")}</button></div></div>
 <div class="actions">${resume ? `<a class="pill" href="#${resume.id}"><span>${last && !books[last.v].archived ? "继续阅读" : "开始阅读"}</span>${svg("ArrowRight")}</a>` : ""}<button type="button" class="importBtn" onclick="addBook()">${svg("Plus")}<span>添加图书</span></button></div></header>
 <details class="libraryGuide" ${!books.some(b=>b.scope) && !localStorage.getItem("libraryGuideSeen") ? "open" : ""} ontoggle="if(!this.open)localStorage.setItem('libraryGuideSeen','1')">
   <summary>首次使用与书库迁移</summary>
   <p>选择“添加图书”导入本地文件。网页版和桌面版各自保存书库。</p>
   <p>换端时，在“设置与备份”生成迁移包。导入整库会替换目标端的书库和知识库，确认前请备份。</p>
   <p>Obsidian 同步处理 Markdown 笔记、概念和索引。图书原文与阅读进度请通过整库迁移带走。</p>
 </details>
 ${recentReadingCards()}
 <div class="libFilters"><input id="libraryQ" placeholder="搜索书名、作者、标签" oninput="listBooks()">${bookFilters("lib", "listBooks()")}<select id="arch" onchange="listBooks()"><option value="open">在架</option><option value="archived">已归档</option></select>
 <div class="segmented push shelfSwitch" role="group" aria-label="书架视图"><button type="button" data-view="grid" class="${ws.shelfView !== "list" ? "active" : ""}" title="封面网格视图" onclick="setShelfView('grid')">${svg("LayoutGrid")}<span>网格</span></button><button type="button" data-view="list" class="${ws.shelfView === "list" ? "active" : ""}" title="紧凑列表视图" onclick="setShelfView('list')">${svg("List")}<span>列表</span></button></div></div>
 <div id="libraryResults"></div>`;
  listBooks();
}
function bookListRow(b) {
  const i = books.indexOf(b),
    v = i % 5,
    palette = ["#1e594d", "#a24e34", "#304c74", "#805b34", "#5a4666"];
  const pct = Math.round(
    sum(b.chapters.map((c) => progress[c.id] || 0)) / Math.max(1, b.chapters.length),
  );
  return `<div class="libListRow">
  <button type="button" class="libListTitle" onclick="detailsOf(${i})"><i class="libListDot" style="background:${palette[v]}"></i><span>${esc(b.name)}</span></button>
  <span class="libListCell">${esc(b.author || b.label)}</span>
  <span class="libListCell libListHideMd">${esc([b.category, b.tags].filter(Boolean).join(" · ") || "—")}</span>
  <span class="libListCell libListHideMd">${volumeSize([b])}</span>
  <div class="libListProg"><progress value="${pct}" max="100"></progress><small>${pct}%</small></div>
  <div class="libListActions">${b.archived ? btn("恢复", `archiveBook(${i},false)`, "chip") : `<a class="primary" href="#${bookStart(b)}">${lastReadForBook(b) ? "续读" : "阅读"}</a>`}${b.scope ? tool("SlidersHorizontal", "管理图书", `manageBook(${i})`) : ""}</div></div>`;
}
function listBooks() {
  const q = $("#libraryQ").value.trim().toLowerCase(),
    arch = $("#arch").value === "archived";
  const groups = new Map();
  for (const b of books) {
    if (
      !!b.archived !== arch ||
      !passesBook(b, "lib") ||
      ![b.name, b.tags, b.series, b.author, b.publisher, b.category]
        .join(" ")
        .toLowerCase()
        .includes(q)
    )
      continue;
    const name = b.series || "独立图书";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(b);
  }
  const asList = ws.shelfView === "list";
  $("#libraryResults").innerHTML =
    [...groups.entries()]
      .map(([name, list]) => {
        const sorted = list.sort((a, b) => (+a.order || 0) - (+b.order || 0));
        return `<section class="libGroup"><div class="libTitle"><h2>${esc(name)}</h2><small>${sorted.length} 本 · ${volumeSize(sorted)}</small></div>
 ${
   asList
     ? `<div class="libList"><div class="libListHead"><span>书名</span><span>作者</span><span class="libListHideMd">分类 / 标签</span><span class="libListHideMd">篇幅</span><span>进度</span><span>操作</span></div>${sorted.map(bookListRow).join("")}</div>`
     : `<div class="libGrid">${sorted.map(bookCard).join("")}</div>`
 }</section>`;
      })
      .join("") || '<p class="empty">没有符合筛选条件的图书。</p>';
}
function bookCard(b) {
  const i = books.indexOf(b),
    v = i % 5;
  const pct = Math.round(
    sum(b.chapters.map((c) => progress[c.id] || 0)) / b.chapters.length,
  );
  const cover = b.hasCover
    ? `<img loading="lazy" src="/cover/${b.slug}" alt="">`
    : `${art(v)}<i>${esc(b.scope ? b.format : b.label)}</i><b>${esc(b.name)}</b><em>${esc(b.scope ? b.author || b.category || "个人藏书" : b.slug)}</em>`;
  return `<div class="libBook"><button class="book" title="${esc(b.name)}" onclick="detailsOf(${i})"><span class="cover" style="--c:${["#1e594d", "#a24e34", "#304c74", "#805b34", "#5a4666"][v]}">${cover}</span></button>
 <div class="libMeta"><button onclick="detailsOf(${i})">${esc(b.name)}</button>${b.scope ? tool("SlidersHorizontal", "管理图书", `manageBook(${i})`) : ""}</div>
 <small>${esc(b.author || b.label)} · ${volumeSize([b])}</small>
 <div class="libMeta"><progress value="${pct}" max="100"></progress><small>${pct}%</small></div>
 ${b.archived ? btn("恢复上架", `archiveBook(${i},false)`, "chip") : `<a class="primary" href="#${bookStart(b)}">${lastReadForBook(b) ? "继续阅读" : "开始阅读"} →</a>`}</div>`;
}
function webEpubImage(request) {
  return api("epub_image",request);
}
function epubToc(book, currentKey = "", modalLink = false) {
  const stack = [];
  const roots = [];
  for (const entry of book.epub.toc) {
    const chapter = book.chapters[entry.chapter];
    if (!chapter) continue;
    const depth = Math.max(0, Math.min(12, Number(entry.depth) || 0));
    while (stack.length && stack.at(-1).depth >= depth) stack.pop();
    const node = { chapter, entry, depth, children: [] };
    (stack.at(-1)?.children || roots).push(node);
    stack.push(node);
  }
  function containsCurrent({chapter, children}) {
    return chapter.id === currentKey || children.some(containsCurrent);
  }
  function item({ chapter, entry, children }) {
    const link = `<a href="#${esc(chapter.id)}" class="${currentKey === chapter.id ? "here" : ""}" data-epub-chapter="${esc(chapter.id)}" data-epub-fragment="${esc(entry.anchor)}"${modalLink ? ' data-epub-modal=""' : ""}>${esc(entry.title)}</a>`;
    return `<li>${children.length ? `<details ${children.some(containsCurrent) ? "open" : ""}><summary>${link}</summary><ol>${children.map(item).join("")}</ol></details>` : link}</li>`;
  }
  return `<ol class="epub-toc">${roots.map(item).join("")}</ol>`;
}
function detailsOf(i) {
  const b = books[i];
  modal(
    b.name,
    `<small>${esc([b.series, b.author, b.publisher, b.category, b.tags, b.status].filter(Boolean).join(" · "))}</small>
 <div class="actions">${b.archived ? btn("恢复上架", `archiveBook(${i},false)`) : btn(lastReadForBook(b) ? "继续阅读" : "开始阅读", `panel.close();go('${bookStart(b)}')`, "pill")}
 ${b.scope ? btn("管理图书", `manageBook(${i})`) : `<a href="${encodeURI(b.file)}" target="_blank" rel="noopener">原版 HTML ↗</a>`}</div>
 ${b.pdf ? '<p class="dim">PDF · '+volumeSize([b])+' · '+Number(b.pdf.readable)+' 页可搜索 · '+(b.pdf.size/1048576).toFixed(2)+' MiB</p>' : ""}
 ${b.epub ? `<label><input type="checkbox" ${localStorage.getItem("epub-layout-"+b.slug)==="1"?"checked":""} onchange="epubToggle(books[${i}].slug,this.checked,webEpubImage)">保留原书排版</label>` : ""}
 ${b.epub?.toc?.length ? epubToc(b, "", true) : b.chapters.map((c, n) => `<div class="row"><small>${n + 1}</small><a href="#${c.id}" onclick="panel.close()">${esc(c.title)}</a>${mark(c)}</div>`).join("")}`,
    false,
    true,
    "drawer",
  );
}
function fieldsFor(b = {}) {
  return `<div class="metadata">${[
    ["name", "书名"],
    ["author", "作者"],
    ["series", "系列"],
    ["order", "系列顺序"],
    ["publisher", "出版社"],
    ["category", "分类"],
    ["tags", "标签"],
    ["status", "阅读状态"],
  ]
    .map(
      ([key, label]) =>
        `<label>${label}<input id="meta${key}" maxlength="180" value="${esc(b[key])}" placeholder="${key === "name" ? "留空时自动识别" : "选填"}"></label>`,
    )
    .join(
      "",
    )}</div><label class="coverFile">自定义封面（选填）<input type="file" id="coverFile" accept="image/png,image/jpeg,image/webp,image/gif"></label>`;
}
async function as64(file) {
  return await new Promise((ok, no) => {
    const reader = new FileReader();
    reader.onload = () => ok(reader.result.split(",")[1]);
    reader.onerror = no;
    reader.readAsDataURL(file);
  });
}
async function readMeta() {
  const result = {};
  for (const el of panel.querySelectorAll(".metadata input"))
    result[el.id.slice(4)] = el.value.trim();
  const cover = $("#coverFile").files[0];
  if (cover) {
    if (cover.size > 3 * 1024 * 1024) throw Error("封面请控制在 3 MB 以内");
    result.cover = await as64(cover);
  }
  return result;
}
let importing = false,
  repoToken = "",
  repoFiles = [],
  epubPreviewData = null;
function addBook(kind = "file") {
  if (importing) return;
  epubPreviewData = null;
  repoToken = "";
  modal(
    "添加图书",
    `<div class="actions">${[
      ["file", "本地文件"],
      ["folder", "文件夹"],
      ["github", "GitHub 仓库"],
    ]
      .map(([k, title]) =>
        btn(title, `addBook('${k}')`, kind === k ? "chip" : ""),
      )
      .join("")}</div>
 ${kind === "github" ? `<div class="actions"><input id="repo" placeholder="https://github.com/作者/仓库">${btn("读取仓库", "readRepo()", "chip")}</div><div id="sources"></div>` : `<input type="file" multiple id="files" aria-label="选择书稿" ${kind === "folder" ? "webkitdirectory" : ""} accept=".html,.htm,.xhtml,.txt,.epub,.pdf,.md,.markdown">`}
 <p class="dim">支持 HTML、EPUB、Markdown、TXT 和单个 PDF。选中的多个文件按文件名自然排序合成一本，单次上限 64 MB。</p>
 <label><input type="checkbox" id="singleChapter">HTML 整篇作为单章导入（不自动拆章）</label>
 ${fieldsFor()}<div id="pdfPreview"></div><div class="actions"><button class="pill" id="doImport" onclick="importBook()">导入图书</button><small id="feedback"></small></div>`,
  );
}
async function readRepo() {
  const el = $("#sources"),
    url = $("#repo").value.trim();
  el.textContent = "正在读取公开仓库…";
  repoToken = "";
  try {
    const result = await api("repo", { url });
    if (!el.isConnected || $("#repo").value.trim() !== url) return;
    repoToken = result.token;
    repoFiles = result.files;
    const choice = Math.max(
      0,
      repoFiles.findIndex((p) => /\.html?$/i.test(p)),
    );
    el.innerHTML = repoFiles
      .map(
        (p, i) =>
          `<label><input type="checkbox" value="${i}" ${i === choice ? "checked" : ""}>${esc(p)}</label>`,
      )
      .join("");
    $("#repo").oninput = () => {
      repoToken = "";
      el.innerHTML = "";
    };
  } catch (e) {
    el.textContent = e.message;
  }
}
async function pdfApi({op,...data}) {
  if (op === "pdf_chunk") {
    // A transient loopback failure is safe to retry for this immutable read.
    for (let attempt=0; attempt<2; attempt++) {
      try {
        return await requestApi(op,data,{signal:AbortSignal.timeout(9000)});
      } catch (error) {
        if (error.name!=="TypeError" && error.name!=="TimeoutError") throw error;
        if (attempt) throw Error("无法读取本地 PDF，请检查阅读器服务后重试");
      }
    }
  }
  if (op === "pdf_position") return requestApi(op,data,{keepalive:true});
  return api(op,data);
}
function mountPdfPane(p, key) {
  const book = bookFor(key), side = Number(p.dataset.side);
  const frame = p.closest(".frame");
  return pdfReader.mount(p.querySelector("article"),book,by(key).i,pdfApi,{
    readOnly: () => !!cut,
    confirm: msg => askConfirm(msg),
    paint: (root,index) => paint(p,book.chapters[index].id,root),
    notes: index => (noteIndex.byChapter.get(book.chapters[index].id)||[]).filter(n=>visible(n,side)),
    inspect: (note,box,layer) => inspect(box,[note],side,layer,true),
    add(index,rect) {
      const page = book.chapters[index];
      activate(side);
      edit("",{chapter:page.id,book:book.name,chapterTitle:page.title,title:page.title,pdfRect:rect});
    },
    focus(index,old) {
      if (!p.isConnected) return;
      const id = book.chapters[index].id, previous = book.chapters[old].id;
      p.dataset.key = id;
      if (side) ws.side = id;
      else {
        current = {...by(id), id};
        ws.last = id;
        history.replaceState(null,"","#"+id);
        document.title = [current.title,book.name,libraryName()].join(" · ");
      }
      const s = slot(side);
      syncPaneTabs(s, side, id, null);
      if (side === 0) { ws.tabs = s.tabs; ws.pins = s.pins; }
      const bar = ws.side ? frame.querySelector(".tabs") : $(".inlineTabs");
      if (bar) bar.outerHTML = tabs(side, id, !ws.side);
      remember();
      if (!cut) setLastRead(book,id);
      const fav = frame.querySelector(".panehead .readStatus + button");
      if (fav) fav.outerHTML = mark(by(id));
      if (side === sideIndex) {
        focusTree();
        if ($(".annotations")) $(".annotations").innerHTML = sidebar();
      }
    },
    progress(index,percent,scroll) {
      if (!p.isConnected || p.dataset.key !== book.chapters[index].id) return;
      if (scroll && !cut) recordProgress(p,percent);
      frame.querySelector(".readStatus").textContent = progress[p.dataset.key] === 100 ? "已读" : "标为已读";
      frame.querySelector(".percent").textContent = percent+"%";
      frame.querySelector(".positionBar").style.transform = "scaleX("+percent/100+")";
    },
  });
}
async function importBook() {
  if (importing) return;
  importing = true;
  const el = $("#feedback");
  try {
    el.textContent = "正在读取并建立目录…";
    const data = await readMeta();
    if ($("#singleChapter")?.checked) data.singleChapter = true;
    if ($("#repo")) {
      if (!repoToken) throw Error("请先读取仓库并选择文件");
      data.token = repoToken;
      data.paths = [...panel.querySelectorAll("#sources input:checked")].map(
        (e) => repoFiles[+e.value],
      );
    } else {
      const files = [...$("#files").files].filter((f) =>
        /\.(html?|xhtml|md|markdown|txt|epub|pdf)$/i.test(f.name),
      );
      if (!files.length || sum(files.map((f) => f.size)) > 64 * 1024 * 1024)
        throw Error("请选择支持的文件，合计不超过 64 MB");
      if (files.some(f => /\.pdf$/i.test(f.name))) {
        if ($("#files").files.length !== 1) throw Error("PDF 请单独导入");
        const host = $("#pdfPreview");
        const hidden = [...panel.querySelectorAll(".metadata,.coverFile,#files,#doImport")];
        for (const item of hidden) item.style.display = "none";
        el.textContent = "";
        try {
          const result = await pdfReader.preview(host, files[0], data, books, pdfApi);
          if (result?.open) { panel.close(); go(result.open); }
          else if (result?.id) reloadLibrary(result.id, "PDF 已导入");
        } finally {
          for (const item of hidden) item.style.removeProperty("display");
        }
        return;
      }
      data.files = [];
      for (const f of files)
        data.files.push({
          path: f.webkitRelativePath || f.name,
          data: await as64(f),
        });
    }
    if (!el.isConnected) return;
    const selected = data.files?.map((file) => file.path) || data.paths || [];
    if (selected.length === 1 && /\.epub$/i.test(selected[0])) {
      const r = await api("preview_epub", data);
      if (!el.isConnected) return;
      showEpubPreview(data, r);
      return;
    }
    const r = await api("import", data);
    reloadLibrary(r.id, "已导入 " + r.added + " 章");
  } catch (e) {
    if (el.isConnected) el.textContent = e.message;
    else tip(e.message);
  } finally {
    importing = false;
  }
}
function showEpubPreview(data, r, bookIndex) {
  const updating = bookIndex !== undefined;
  const action = updating ? "更新" : "导入";
  epubPreviewData = { ...data, epubPreviewStamp: r.stamp };
  modal(`EPUB ${action}预览`, `<p>${esc(data.name || r.title)} · ${r.epub.primary} 个正文文档</p>
    <p>${esc(data.plan?.summary || "")}</p>${r.excerpt ? `<blockquote>${esc(r.excerpt)}</blockquote>` : ""}
    ${r.epub.warnings.length ? `<details open><summary>${action}提示 · ${r.epub.warnings.length} 条</summary><ul>${r.epub.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></details>` : ""}
    <details open><summary>目录 · ${r.epub.toc.length} 项</summary><ol class="epub-preview">${r.epub.toc.map((entry) => `<li data-depth="${Math.min(5, entry.depth)}">${esc(entry.title)}</li>`).join("")}</ol></details>
    <label><input id="keepOriginal" type="checkbox">在本机留存原件</label><div class="actions">${btn("确认" + action, "confirmEpubImport()", "pill")}${btn("返回", updating ? `manageBook(${bookIndex})` : "addBook()")}</div><p id="epub-feedback" role="status"></p>`);
}
async function confirmEpubImport() {
  if (importing || !epubPreviewData) return;
  const status = $("#epub-feedback");
  importing = true;
  try {
    status.textContent = "正在写入书库…";
    const updating = !!epubPreviewData.id;
    if (epubPreviewData.plan) {
      const {id, files, revision, plan} = epubPreviewData;
      const fresh = await api("preview_epub", {id, files});
      if (revision !== fresh.revision || JSON.stringify(plan) !== JSON.stringify(epubPlan(fresh.old,fresh.parts,notes)))
        throw Error("匹配结果已变化，请重新预览");
    }
    const r = await api(epubPreviewData.plan ? "upgrade" : updating ? "update" : "import", { ...epubPreviewData, keepOriginal: $("#keepOriginal").checked, confirmEpubWarnings: true });
    epubPreviewData = null;
    if (updating)
      reloadLibrary(r.id, r.unchanged === true ? "当前已是最新版本。" : `新增 ${r.added} 章，修改 ${r.modified} 章，移除 ${r.removed} 章。请检查待关联笔记。`);
    else reloadLibrary(r.id, "已导入 " + r.added + " 章");
  } catch (e) {
    status.textContent = e.message;
  } finally {
    importing = false;
  }
}
function reloadLibrary(id, msg) {
  sessionStorage.setItem("libraryNotice", JSON.stringify({ id, msg }));
  history.replaceState(null, "", "#home");
  location.reload();
}
async function upgradeBook(i,file) {
  if(!file)return;
  const status=$("#updateInfo");
  try {
    const data={id:books[i].slug,files:[{path:file.name,data:await as64(file)}]};
    const preview=await api("preview_epub",data);
    const plan=epubPlan(preview.old,preview.parts,notes);
    showEpubPreview({...data,plan,revision:preview.revision,previous:preview.previous},preview,i);
  }catch(e){status.textContent=e.message}
}
function manageBook(i) {
  const b = books[i];
  modal(
    "管理图书",
    `${b.format?.toUpperCase()==="EPUB"?`<label>原位升级 EPUB<input type="file" accept=".epub" onchange="upgradeBook(${i},this.files[0])"></label>`:""}${fieldsFor(b)}
 <div class="actions">${btn("保存修改", `saveMeta(${i})`, "pill")}${b.repo ? btn("检查更新", `updateRepo(${i})`, "chip") : ""}${btn(b.archived ? "恢复上架" : "归档并保留笔记", `archiveBook(${i},${!b.archived})`)}${btn("删除图书", `deleteBook(${i})`)}</div>
 <small>${esc(b.repo || "本地导入")}　${volumeSize([b])}</small><p id="updateInfo"></p>`,
  );
}
async function deleteBook(i) {
  const book = books[i];
  if (!book?.scope || importing) return;
  const docs = Object.values(live);
  const removed = new Set(docs.filter(d => d.kind === "note" && live[d.layer]?.scope === book.slug).map(d => d.id));
  const incoming = docs.reduce((n, d) => n + (removed.has(d.id) ? 0 :
    (d.links || []).filter(link => removed.has(link.id)).length), 0);
  modal("删除图书", `<p>确定删除《${esc(book.name)}》吗？正文、留存原件、图层、笔记和阅读记录将从书库删除。磁盘源文件和 Obsidian 文件会保留。</p>
    <p>本书共 ${removed.size} 条笔记（含历史删除记录），将移除其他笔记中的 ${incoming} 条关联。已导出的 Markdown 文件会保留并停止同步。</p>
    <p>删除前自动备份。恢复备份会回滚整个书库。只想隐藏此书，请使用归档。</p>
    <div class="actions">${btn("取消", `manageBook(${i})`, "chip")}<button id="confirmDeleteBook">确认删除</button></div>
    <p role="status" id="deleteStatus"></p>`);
  const button = $("#confirmDeleteBook"), status = $("#deleteStatus");
  button.onclick = async () => {
    if (importing) return;
    importing = button.disabled = true;
    status.textContent = "正在备份并删除…";
    try {
      await flushAssets();
      await api("delete_book", { id: book.slug, previous: book.stamp });
      localStorage.removeItem("epub-layout-" + book.slug);
      sessionStorage.removeItem("strokeHistory");
      reloadLibrary("", "已备份并删除图书");
    } catch (e) {
      status.textContent = e.message;
      importing = button.disabled = false;
    }
  };
}
async function saveMeta(i) {
  const r = await api("metadata", { id: books[i].slug, ...(await readMeta()) });
  reloadLibrary(r.id, "图书信息已保存");
}
async function archiveBook(i, archive) {
  if (
    archive &&
    !(await askConfirm(
      "归档后将从书架与原文搜索中隐藏，保留正文、图层和笔记。可从已归档中恢复。",
    ))
  )
    return;
  await api("archive", { id: books[i].slug, archive });
  reloadLibrary("", archive ? "已归档" : "已恢复");
}
async function updateRepo(i) {
  const el = $("#updateInfo");
  const book = books[i];
  if (importing) return;
  importing = true;
  try {
    el.textContent = "正在检查仓库版本…";
    const r = await api(book.epub ? "preview_epub" : "update", { id: book.slug });
    if (r.unchanged === true) el.textContent = "当前已是最新版本，无内容变化。";
    else if (book.epub) {
      if (el.isConnected) showEpubPreview({ id: book.slug, previous: r.previous, name: book.name }, r, i);
    } else reloadLibrary(
        r.id,
        `新增 ${r.added} 章，修改 ${r.modified} 章，移除 ${r.removed} 章，保留 ${r.unchanged} 章。请检查待关联笔记。`,
      );
  } catch (e) {
    el.textContent = e.message;
  } finally {
    importing = false;
  }
}
function libraryInit() {
  const logo = document.querySelector(".logo");
  if (logo)
    logo.onclick = () => {
      if (location.hash === "#home" || !current) render();
      else go("home");
    };
  const msg = JSON.parse(sessionStorage.getItem("libraryNotice") || "null");
  if (msg) {
    sessionStorage.removeItem("libraryNotice");
    tip(msg.msg);
    const i = books.findIndex((b) => b.slug === msg.id);
    if (i >= 0) detailsOf(i);
  }
}

const defaultLibraryName = "我的书房";
function libraryName() {
  return live.libraryName?.title || defaultLibraryName;
}
function renameLibrary() {
  modal("修改名称", `<form id="nameForm">
    <label>书房名称<input id="newName" maxlength="32" required value="${esc(libraryName())}" /></label>
    <div class="actions"><button class="pill">保存</button>
    <button type="button" id="defaultName">恢复默认</button></div>
    <small>最多 32 个字符，名称会随本地数据库备份。</small></form>`);
  const field = $("#newName");
  field.select();
  field.oninput = () => field.setCustomValidity("");
  $("#defaultName").onclick = () => {
    field.value = defaultLibraryName;
    field.setCustomValidity("");
    field.focus();
  };
  $("#nameForm").onsubmit = async (event) => {
    event.preventDefault();
    const title = field.value.trim();
    if (!title) {
      field.setCustomValidity("请输入名称");
      return field.reportValidity();
    }
    if (title !== libraryName()) {
      await persist({...live.libraryName, id:"libraryName", kind:"preference", title});
    }
    panel.close();
  };
}
