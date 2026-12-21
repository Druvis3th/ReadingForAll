// Stable legacy keys are never rewritten. Additional volumes have their own layer scopes.
const baseScope = "ismism",
  scopeOf = (l) => l?.scope || baseScope;
const bookFor = (k) => books[by(k)?.v];
function layerOptionLabel(layer) {
  const scope = scopeOf(layer),
    owner =
      scope === baseScope
        ? "主义主义"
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
        b.name + " · " + b.chapters.length + " 章",
        `panel.close();go('${bookStart(b)}',true)`,
        "match",
      ),
    )
    .join("");
}
function bookHome() {
  const last = by(lastReadGlobal()),
    resume = last && !books[last.v].archived ? last : chapters[0];
  main.innerHTML = `<header class="libHead"><div><small>个人藏书　/　${books.filter((b) => !b.archived).length} 本</small><div class="homeName"><h1>${esc(libraryName())}</h1><button type="button" title="修改名称" aria-label="修改名称" onclick="renameLibrary()"><svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 16 17 3l4 4L8 20l-5 1Z M14 6l4 4"/></svg></button></div></div>
 <div class="actions"><a class="pill" href="#${resume.id}">${last && !books[last.v].archived ? "继续阅读" : "开始阅读"}　→</a>${btn("＋ 添加图书", "addBook()", "importBtn")}</div></header>
 <div class="libFilters actions"><input id="libraryQ" placeholder="搜索书名、作者、标签" oninput="listBooks()">${bookFilters("lib", "listBooks()")}<select id="arch" onchange="listBooks()"><option value="open">在架</option><option value="archived">已归档</option></select></div>
 <div id="libraryResults"></div>`;
  listBooks();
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
  $("#libraryResults").innerHTML =
    [...groups.entries()]
      .map(
        ([
          name,
          list,
        ]) => `<section class="libGroup"><div class="libTitle"><h2>${esc(name)}</h2><small>${list.length} 本 · ${sum(list.map((b) => b.chapters.length))} 章</small></div>
 <div class="libGrid">${list
   .sort((a, b) => (+a.order || 0) - (+b.order || 0))
   .map(bookCard)
   .join("")}</div></section>`,
      )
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
 <small>${esc(b.author || b.label)} · ${b.chapters.length} 章</small>
 <div class="libMeta"><progress value="${pct}" max="100"></progress><small>${pct}%</small></div>
 ${b.archived ? btn("恢复上架", `archiveBook(${i},false)`, "chip") : `<a class="primary" href="#${bookStart(b)}">${lastReadForBook(b) ? "继续阅读" : "开始阅读"} →</a>`}</div>`;
}
function detailsOf(i) {
  const b = books[i];
  modal(
    b.name,
    `<small>${esc([b.series, b.author, b.publisher, b.category, b.tags, b.status].filter(Boolean).join(" · "))}</small>
 <div class="actions">${b.archived ? btn("恢复上架", `archiveBook(${i},false)`) : btn("开始阅读", `panel.close();go('${bookStart(b)}')`, "pill")}
 ${b.scope ? btn("管理图书", `manageBook(${i})`) : `<a href="${encodeURI(b.file)}" target="_blank" rel="noopener">原版 HTML ↗</a>`}</div>
 ${b.chapters.map((c, n) => `<div class="row"><small>${n + 1}</small><a href="#${c.id}" onclick="panel.close()">${esc(c.title)}</a>${mark(c)}</div>`).join("")}`,
    false,
    true,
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
  repoFiles = [];
function addBook(kind = "file") {
  if (importing) return;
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
 ${kind === "github" ? `<div class="actions"><input id="repo" placeholder="https://github.com/作者/仓库">${btn("读取仓库", "readRepo()", "chip")}</div><div id="sources"></div>` : `<input type="file" multiple id="files" ${kind === "folder" ? "webkitdirectory" : ""} accept=".html,.htm,.xhtml,.txt,.epub,.md,.markdown">`}
 <p class="dim">支持 HTML、EPUB、Markdown 和 TXT。选中的多个文件按文件名自然排序合成一本，单次上限 64 MB。</p>
 ${fieldsFor()}<div class="actions"><button class="pill" id="doImport" onclick="importBook()">导入图书</button><small id="feedback"></small></div>`,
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
async function importBook() {
  if (importing) return;
  importing = true;
  const el = $("#feedback");
  try {
    el.textContent = "正在读取并建立目录…";
    const data = await readMeta();
    if ($("#repo")) {
      if (!repoToken) throw Error("请先读取仓库并选择文件");
      data.token = repoToken;
      data.paths = [...panel.querySelectorAll("#sources input:checked")].map(
        (e) => repoFiles[+e.value],
      );
    } else {
      const files = [...$("#files").files].filter((f) =>
        /\.(html?|xhtml|md|markdown|txt|epub)$/i.test(f.name),
      );
      if (!files.length || sum(files.map((f) => f.size)) > 64 * 1024 * 1024)
        throw Error("请选择支持的文件，合计不超过 64 MB");
      data.files = [];
      for (const f of files)
        data.files.push({
          path: f.webkitRelativePath || f.name,
          data: await as64(f),
        });
    }
    if (!el.isConnected) return;
    const r = await api("import", data);
    reloadLibrary(r.id, "已导入 " + r.added + " 章");
  } catch (e) {
    if (el.isConnected) el.textContent = e.message;
    else tip(e.message);
  } finally {
    importing = false;
  }
}
function reloadLibrary(id, msg) {
  sessionStorage.setItem("libraryNotice", JSON.stringify({ id, msg }));
  history.replaceState(null, "", "#home");
  location.reload();
}
function manageBook(i) {
  const b = books[i];
  modal(
    "管理图书",
    `${fieldsFor(b)}
 <div class="actions">${btn("保存修改", `saveMeta(${i})`, "pill")}${b.repo ? btn("检查更新", `updateRepo(${i})`, "chip") : ""}${btn(b.archived ? "恢复上架" : "归档并保留笔记", `archiveBook(${i},${!b.archived})`)}</div>
 <small>${esc(b.repo || "本地导入")}　${b.chapters.length} 章</small><p id="updateInfo"></p>`,
  );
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
  el.textContent = "正在检查仓库版本…";
  const r = await api("update", { id: books[i].slug });
  if (r.unchanged) el.textContent = "当前已是最新版本，无内容变化。";
  else
    reloadLibrary(
      r.id,
      `新增 ${r.added} 章，修改 ${r.modified} 章，移除 ${r.removed} 章，保留 ${r.unchanged} 章。请检查待关联笔记。`,
    );
}
function libraryInit() {

  document.querySelector(".logo").onclick = () => {
    if (location.hash === "#home") render();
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
