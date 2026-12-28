// Isolated Tauri/WebView2 E2E for phase-2 desktop frontend fixes.
// Copies exe + study-root into a temp directory; STUDY_NO_SINGLE_INSTANCE=1
// keeps protocol tests away from the real HKCU registry and real profile.
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const assert = require("assert/strict");
const { spawn, spawnSync } = require("child_process");
const { chromium } = require("playwright-core");

const desktopDir = path.resolve(__dirname, "..");
const sourceExe = process.env.STUDY_EXE || [
  path.join(desktopDir, "src-tauri", "target", "debug", "study-desktop.exe"),
  path.join(desktopDir, "StudyReader.exe"),
].filter(Boolean).find((p) => fs.existsSync(p));
if (!sourceExe || !fs.statSync(sourceExe, { throwIfNoEntry: false })?.isFile()) {
  console.error("phase2.cjs: no built desktop exe found");
  process.exit(2);
}
const COLD_KEY = "chap-manifesto-01";
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
async function waitFor(fn, label, timeout = 12000, interval = 150) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await delay(interval);
  }
  throw Error("timeout waiting for " + label + (last ? ": " + last.message : ""));
}
const clone = (v) => JSON.parse(JSON.stringify(v));

async function main() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "rfa-phase2-test-"));
  const desk = path.join(fixture, "desktop");
  fs.mkdirSync(desk, { recursive: true });
  const exe = path.join(desk, "study-desktop.exe");
  fs.copyFileSync(sourceExe, exe);
  fs.copyFileSync(path.join(desktopDir, "study-root"), path.join(desk, "study-root"));
  const port = await freePort();
  let proc, ws, browser, seq = 0, pass = 0;
  const pending = new Map();
  const ok = (name) => console.log("  ok " + (++pass) + " - " + name);
  try {
    proc = spawn(exe, ["studyreader://open/" + COLD_KEY], {
      cwd: desk,
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...process.env,
        STUDY_NO_SINGLE_INSTANCE: "1",
        WEBVIEW2_USER_DATA_FOLDER: path.join(fixture, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1",
      },
    });
    let target;
    for (let i = 0; i < 200 && !target; i++) {
      await delay(250);
      try {
        const list = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
        target = list.find((t) => t.type === "page" && String(t.url).includes("tauri.localhost"));
      } catch {}
    }
    assert.ok(target, "WebView2 CDP target");
    browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
    // Cold-start navigation can change the fragment between discovery and attach.
    const page = await waitFor(() => browser.contexts().flatMap(c => c.pages())
      .find(p => p.url().split("#")[0] === target.url.split("#")[0]),
      "Connect Playwright to the isolated WebView2 page");
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    ws.addEventListener("message", (event) => {
      const m = JSON.parse(event.data);
      if (m.method === "Runtime.exceptionThrown") {
        const text = m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text;
        if (!String(text).includes("Y.target.closest")) console.error("     [page exception]", String(text).slice(0, 500));
      }
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")
        console.error("     [page console error]", m.params.args.map((a) => a.value || a.description || "").join(" ").slice(0, 400));
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "warning" && m.params.args.some((a) => String(a.value || a.description || "").includes("protocol listener")))
        console.error("     [protocol listener warning]", m.params.args.map((a) => a.value || a.description || "").join(" ").slice(0, 400));
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
    });
    await send("Runtime.enable");
    await send("Page.enable");
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw Error("page exception: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    };
    const rawInvoke = (request) => evaluate("window.__TAURI_INTERNALS__.invoke('study',{request:" + JSON.stringify(request) + "})");
    const getState = async () => (await rawInvoke({ op: "load" })).state;
    const reload = async () => { try { await send("Page.reload", { ignoreCache: true }); } catch {} };
    const waitReady = async () => {
      await waitFor(() => evaluate("document.readyState==='complete' && !!window.__TAURI_INTERNALS__ && !document.querySelector('.loading') && (document.querySelectorAll('.libBook').length>=5 || !!document.querySelector('.pane'))"), "desktop ready", 20000, 250);
      await delay(250);
    };
    const loadDocs = async () => {
      const r = await rawInvoke({ op: "load" });
      const m = {}; for (const d of r.history) m[d.id] = d; return m;
    };
    const clickText = (selector, text) => evaluate("(()=>{const items=[...document.querySelectorAll(" + JSON.stringify(selector) + ")],t=" + JSON.stringify(text) + ";const b=items.find(x=>[x.textContent.trim(),x.getAttribute('aria-label'),x.getAttribute('title')].includes(t))||items.find(x=>(x.getAttribute('aria-label')||'').includes(t)||(x.getAttribute('title')||'').includes(t));if(!b)return false;b.click();return true})()");
    const setInput = (selector, value) => evaluate("(()=>{const e=document.querySelector(" + JSON.stringify(selector) + ");if(!e)return false;e.value=" + JSON.stringify(value) + ";e.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
    const setSelect = async (selector, value) => {
      const sel = selector.replace(/select(?=\[|$|\s)/g, ".picker");
      const native = await evaluate("(()=>{const e=document.querySelector(" + JSON.stringify(selector) + ");if(!e||e.tagName!=='SELECT')return false;e.value=" + JSON.stringify(value) + ";e.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
      if (native) return true;
      // Picker closes on ancestor scroll. Finish scrolling the trigger before opening it.
      const picker = page.locator(sel);
      await picker.scrollIntoViewIfNeeded({ timeout: 5000 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await picker.click({ timeout: 5000 });
      await page.locator('.fly [role=option][data-value=' + JSON.stringify(String(value)) + ']').click({ timeout: 5000 });
      return true;
    };
    const panelTitle = () => evaluate("document.querySelector('#panel[open] h2')?.textContent.trim()||''");
    const closePanel = async () => {
      await evaluate("(()=>{const b=document.querySelector('#panel[open] .heading button');if(b)b.click();return true})()");
      await waitFor(() => evaluate("!document.querySelector('#panel[open]')"), "panel closed");
    };

    console.log("1. cold-start protocol pending consume opens chapter without event permission");
    await waitReady();
    // Cold pending is consumed after init. In isolated mode this never touches HKCU.
    await waitFor(async () => {
      const k = await evaluate("document.querySelector('.pane[data-side=\"0\"]')?.dataset.key||''");
      return k === COLD_KEY;
    }, "cold protocol pending navigation to " + COLD_KEY, 15000, 250);
    await waitFor(() => evaluate("!!document.querySelector('article p.body-p')"), "cold target chapter rendered");
    ok("STUDY_NO_SINGLE_INSTANCE cold pending protocol URI opens target chapter");
    assert.equal(await evaluate("document.querySelector('main.quiet')===null"), true);
    await rawInvoke({ op: "schedule", enabled: false, backup: false, interval: 30 });

    const cat0 = await rawInvoke({ op: "catalog" });
    const builtin = cat0.books.find((b) => b.slug === "realism") || cat0.books[0];
    assert.ok(builtin.chapters.some((c) => c.id === COLD_KEY), "cold key must be a real chapter");
    const c1 = builtin.chapters[0].id, c2 = builtin.chapters[1].id;
    const quotes = await evaluate("(()=>{const s=document.querySelector('.pane article').textContent||'';const re=/[\\u4e00-\\u9fff]{6,30}/g;const out=[];let m;while((m=re.exec(s))&&out.length<20){const run=m[0];for(let len=Math.min(run.length,12);len>=5&&out.length<8;len--){const q=run.slice(0,len);if(s.indexOf(q)===s.lastIndexOf(q)&&!out.includes(q)){out.push(q);break}}}return out})()");
    assert.ok(quotes.length >= 2, "need two unique chapter excerpts in fixture, got " + JSON.stringify(quotes));
    const qA = quotes[0];
    const qB = quotes.find((q) => q !== qA && !q.includes(qA) && !qA.includes(q));
    assert.ok(qB, "second excerpt must not contain first");

    console.log("2. seed realistic notes / imported books / layers through real backend");
    const importBook = (name, stamp, meta = {}) => rawInvoke({
      op: "import",
      meta: { name, ...meta },
      parts: [{ source: "other.md", title: "Other Chapter", text: "Imported chapter about 外来概念 and 主体性.", body: '<section class="chapter-section"><h1 class="chapter-title">Other Chapter</h1><p class="body-p">Imported chapter about 外来概念 and 主体性.</p></section>' }],
      stamp, url: "", etag: "", paths: ["other.md"], cover: "",
    });
    const imp = await importBook("Other Book", "phase2-audit-active", { author: "Author B", series: "Series B", category: "Category B" });
    const impArch = await importBook("Archived Book", "phase2-audit-archived", { author: "Archive Author", series: "Archive Series", category: "Archive Category" });
    await rawInvoke({ op: "archive", id: impArch.id, archive: true });
    const cat = await rawInvoke({ op: "catalog" });
    const other = cat.books.find((b) => b.slug === imp.id);
    assert.ok(other && other.chapters.length === 1);
    const impChapter = other.chapters[0].id;
    let seeded = await loadDocs();
    const impLayer = Object.values(seeded).find((d) => d.kind === "layer" && d.scope === imp.id);
    assert.ok(impLayer, "imported book layer");
    const note = (id, title, text, layer, extra = {}) => ({ id, kind: "note", title, text, layer, markType: "annotation", color: 0, ...extra });
    const items = [
      { kind: "concept", id: "concept-core", title: "核心理念", text: "" },
      { kind: "concept", id: "concept-ext", title: "外部概念", text: "" },
      { kind: "concept", id: "concept-isolated", title: "孤立概念", text: "" },
      { id: "palette", kind: "colors", title: "高亮类型", colors: [["全局重点", "#aaaaaa"], ["概念定义", "#3991ef"], ["个人理解", "#46b66a"], ["疑问与批判", "#f15757"], ["跨章节关联", "#ab71eb"], ["待深入研究", "#e88730"]] },
      note("tag-ai", "AI标签笔记", "#哲学/本体论 #AI #AI/应用 讨论 [[核心理念]]", "first", { chapter: c1, chapterTitle: builtin.chapters[0].title, book: builtin.name }),
      note("tag-air", "AIR标签笔记", "#AIR #哲学 总论 #哲学/伦理学", "first", { chapter: c1, chapterTitle: builtin.chapters[0].title, book: builtin.name }),
      note("tag-fake", "伪标签笔记", "x#AI 不构成边界标签", "first", { chapter: c1, chapterTitle: builtin.chapters[0].title, book: builtin.name }),
      note("quote-hit", "摘录命中条目", "#摘录测试 仅正文标记", "first", { quote: qA, chapter: c1, chapterTitle: builtin.chapters[0].title, book: builtin.name, start: 0, prefix: "", suffix: "" }),
      note("text-only", "仅正文命中的笔记", "这里正文也提到" + qA + "但引文不包含查询词", "first", { quote: qB, chapter: c1, chapterTitle: builtin.chapters[0].title, book: builtin.name, start: 0, prefix: "", suffix: "" }),
      note("relation-target", "关系目标笔记", "用于验证添加关系去重", "first", { chapter: c1, chapterTitle: builtin.chapters[0].title, book: builtin.name }),
      note("imported-note", "导入书笔记", "跨书引用 [[外部概念]]", impLayer.id, { chapter: impChapter, chapterTitle: "Other Chapter", book: "Other Book" }),
      { kind: "layer", id: "lock-layer", title: "锁定测试层", order: 5, visible: true, opacity: 80 },
      note("locked-note", "锁定层笔记", "这条笔记在锁定层", "lock-layer", { chapter: c2, chapterTitle: builtin.chapters[1].title, book: builtin.name }),
      { kind: "layer", id: "merge-src", title: "待移动源层", order: 6, visible: true, opacity: 80 },
      note("merge-note1", "移动测试标记", "move me", "merge-src", { chapter: c1, chapterTitle: builtin.chapters[0].title, book: builtin.name }),
      { kind: "layer", id: "merge-src2", title: "待合并源层", order: 7, visible: true, opacity: 80 },
      note("merge-note2", "合并测试标记", "merge me", "merge-src2", { chapter: c1, chapterTitle: builtin.chapters[0].title, book: builtin.name }),
      { kind: "layer", id: "merge-dst", title: "目标可写层", order: 8, visible: true, opacity: 80 },
      { kind: "layer", id: "merge-dst2", title: "另一可写层", order: 9, visible: true, opacity: 80 },
    ];
    await rawInvoke({ op: "save", items });
    seeded = await loadDocs();
    await rawInvoke({ op: "save", items: [{ ...seeded["lock-layer"], locked: true }] });
    await evaluate("localStorage.setItem('appearance',JSON.stringify({theme:1,mode:'manual',paints:{1:{0:'#112233'}}}));true");
    await reload();
    await waitReady();
    if (!(await evaluate("!!document.querySelector('article p.body-p')"))) {
      await evaluate("document.querySelector('.libBook .primary').click();true");
      await waitFor(() => evaluate("!!document.querySelector('article p.body-p')"), "chapter text");
    }
    ok("fixture seeded: imported active/archived books, concepts, tags, excerpts, layers");

    console.log("3. raw palette editor ignores theme paint overrides and does not pollute paints");
    assert.equal(await clickText(".activityRail button", "设置与备份"), true);
    await waitFor(async () => (await panelTitle()) === "设置与备份", "settings dialog");
    assert.equal(await clickText("#panel[open] button", "高亮类型"), true);
    await waitFor(async () => (await panelTitle()) === "高亮类型", "colors dialog");
    assert.equal(await evaluate("document.querySelector('#panel[open]').innerText.includes('当前主题有自定义覆写色，此处修改的是全局默认色')"), true);
    const firstRaw = await evaluate("(()=>{const row=document.querySelector('#panel[open] .row');return {name:row.querySelector('input:not([type=color])').value,color:row.querySelector('input[type=color]').value}})()");
    assert.deepEqual(firstRaw, { name: "全局重点", color: "#aaaaaa" });
    await evaluate("(()=>{const row=document.querySelector('#panel[open] .row');const n=row.querySelector('input:not([type=color])');n.value='全局重点改';n.dispatchEvent(new Event('input',{bubbles:true}));const c=row.querySelector('input[type=color]');c.value='#123456';c.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
    assert.equal(await clickText("#panel[open] button", "保存"), true);
    await waitFor(async () => {
      const d = (await loadDocs()).palette;
      return d && d.colors[0][0] === "全局重点改" && d.colors[0][1] === "#123456";
    }, "raw palette saved");
    assert.deepEqual((await loadDocs()).palette.colors[0], ["全局重点改", "#123456"]);
    const appAfter = JSON.parse(await evaluate("localStorage.getItem('appearance')"));
    assert.equal(appAfter.paints["1"]["0"], "#112233", "theme paint must remain untouched");
    ok("colors dialog shows raw palette + override warning; save writes docs.palette only");

    console.log("4. precise Unicode tags (#AI/#AIR, boundary, parent tag)");
    assert.equal(await clickText(".search", "搜索全书"), true);
    await waitFor(async () => (await panelTitle()) === "命令与全局检索", "search dialog");
    assert.equal(await clickText("#panel[open] .actions button", "标签"), true);
    await setInput("#panel[open] #find", "AI");
    await waitFor(async () => (await evaluate("[...document.querySelectorAll('#panel[open] #cards .card h3')].map(x=>x.textContent.trim()).join('|')")) === "AI标签笔记", "AI tag exact");
    await setInput("#panel[open] #find", "#哲学");
    await waitFor(async () => {
      const t = await evaluate("[...document.querySelectorAll('#panel[open] #cards .card h3')].map(x=>x.textContent.trim()).sort().join('|')");
      return t === "AIR标签笔记|AI标签笔记";
    }, "parent tag matches");
    ok("#AI excludes #AIR and x#AI; #哲学 matches 哲学/本体论 and exact 哲学");
    await closePanel();

    console.log("5. excerpt-only search, direct jump, original-search filter hint/labels");
    assert.equal(await clickText(".search", "搜索全书"), true);
    await waitFor(async () => (await panelTitle()) === "命令与全局检索", "search dialog 2");
    assert.equal(await clickText("#panel[open] .actions button", "摘录"), true);
    await setInput("#panel[open] #find", qA);
    await waitFor(() => evaluate("document.querySelectorAll('#panel[open] .excerpt-hit').length===1"), "single excerpt hit");
    const hitText = await evaluate("document.querySelector('#panel[open] .excerpt-hit').textContent");
    assert.ok(hitText.includes(qA));
    assert.equal(await evaluate("document.querySelectorAll('#panel[open] .excerpt-hit').length"), 1, "only quote-hit may match, not text-only");
    await evaluate("document.querySelector('#panel[open] .excerpt-hit').click();true");
    await waitFor(() => evaluate("!document.querySelector('#panel[open]')"), "search closes after jump");
    await waitFor(() => evaluate("!!document.querySelector('article mark[data-ids~=\"quote-hit\"]')"), "excerpt jumps to exact mark");
    ok("摘录 searches only visible quote; excludes text-only match; click locates mark");

    assert.equal(await clickText(".search", "搜索全书"), true);
    await waitFor(async () => (await panelTitle()) === "命令与全局检索", "search dialog 3");
    const choices = async (label) => {
      const picker = '#panel[open] .picker[aria-label=' + JSON.stringify(label) + ']';
      assert.equal(await clickText(picker, label), true);
      const options = await waitFor(() => evaluate("(()=>{const m=document.querySelector('#panel[open] .fly');return m&&[...m.querySelectorAll('[role=option]')].map(o=>o.textContent.trim())})()"), label + " picker options");
      assert.equal(await clickText(picker, label), true);
      return options;
    };
    const labels = await choices("图层");
    assert.ok(labels.includes("红色经典 · 第一遍阅读"));
    assert.ok(labels.includes("Other Book · 第一遍阅读"));
    const vols = await choices("图书");
    assert.ok(vols.includes("Other Book"));
    assert.equal(vols.includes("Archived Book"), false, "archived book must be excluded from book dropdown");
    const pickedLayer = await setSelect('#panel[open] .picker[aria-label="图层"]', "first");
    assert.equal(pickedLayer, true);
    await setInput("#panel[open] #find", "革命");
    await waitFor(async () => (await evaluate("document.querySelector('#panel[open] #matches')?.innerText||''")).includes("已按图层/日期限定在有匹配标记的章节内检索全文"), "exact original search hint");
    await waitFor(() => evaluate("document.querySelectorAll('#panel[open] #matches .match').length>0"), "original hits remain");
    ok("book dropdown excludes archived; layers labelled 书名 · 图层名; exact filter hint shown");
    await closePanel();

    console.log("6. add relation dedupe + target clear; locked layer hides 追加");
    await evaluate("(()=>{const b=[...document.querySelectorAll('.annotations .modes button')].find(x=>x.textContent.trim()==='本章');if(b)b.click();return true})()");
    await waitFor(() => evaluate("[...document.querySelectorAll('.annotations .card h3')].some(x=>x.textContent.trim()==='摘录命中条目')"), "annotations list");
    assert.equal(await evaluate("(()=>{const c=[...document.querySelectorAll('.annotations .card')].find(x=>x.querySelector('h3')?.textContent.trim()==='摘录命中条目');return [...c.querySelectorAll('button')].some(b=>b.textContent.trim()==='追加')})()"), true, "unlocked editable note shows 追加");
    assert.equal(await evaluate("(()=>{const c=[...document.querySelectorAll('.annotations .card')].find(x=>x.querySelector('h3')?.textContent.trim()==='摘录命中条目');const b=[...c.querySelectorAll('button')].find(b=>b.textContent.trim()==='编辑');if(!b)return false;b.click();return true})()"), true);
    await waitFor(() => evaluate("!!document.querySelector('#editor')"), "edit dialog");
    await setSelect('#editor .picker[aria-label="关系类型"]', "补充");
    assert.equal(await setSelect('#editor .picker[aria-label="关联目标"]', "relation-target"), true);
    await evaluate("document.querySelector('#addRelationBtn').click();true");
    await waitFor(() => evaluate("[...document.querySelectorAll('#editor button')].some(b=>b.textContent.includes('补充 · 关系目标笔记'))"), "relation chip added");
    assert.equal(await evaluate("document.querySelector('#editor .picker[aria-label=\"关联目标\"] span').textContent"), "已有笔记或概念…", "target select cleared after add");
    assert.equal(await setSelect('#editor .picker[aria-label="关联目标"]', "relation-target"), true);
    await evaluate("document.querySelector('#addRelationBtn').click();true");
    await delay(150);
    assert.equal(await evaluate("[...document.querySelectorAll('#editor button')].filter(b=>b.textContent.includes('补充 · 关系目标笔记')).length"), 1, "same id+type must not duplicate");
    await closePanel();
    ok("relation add dedupes id+type and clears target select; unlocked note shows 追加");

    console.log("7. cross-chapter link flow opens one-click relation editor and keeps single-direction links");
    const beforeLink = await loadDocs();
    await evaluate("(()=>{const p=document.querySelector('.pane[data-side=\"0\"] article p.body-p');p.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));return true})()");
    await waitFor(() => evaluate("!!document.querySelector('#pop') && [...document.querySelectorAll('#pop button')].some(b=>b.textContent.trim()==='关联')"), "selection popup first link");
    assert.equal(await clickText("#pop button", "关联"), true);
    await waitFor(() => evaluate("document.querySelector('#toast')?.textContent.includes('已记录关联起点')"), "first link toast");
    assert.equal(await evaluate("[...document.querySelectorAll('.topControls button')].some(b=>b.textContent.trim()==='取消关联')"), true, "linkStart state visible");
    let afterFirst = await loadDocs();
    const firstNote = Object.values(afterFirst).find((d) => d.kind === "note" && !beforeLink[d.id]);
    assert.ok(firstNote && !(firstNote.links || []).length, "first link note saved without outgoing link");
    ok("first selection records explicit 已记录关联起点 + visible cancel chip");
    assert.equal(await evaluate("(()=>{const b=[...document.querySelectorAll('.pane footer button')].find(x=>x.textContent.includes('下一章'));if(!b)return false;b.click();return true})()"), true);
    await waitFor(async () => (await evaluate("document.querySelector('.pane[data-side=\"0\"]')?.dataset.key||''")) === c2, "next chapter c2");
    await waitFor(() => evaluate("!!document.querySelector('.pane[data-side=\"0\"] article p.body-p')"), "c2 paragraphs");
    await evaluate("(()=>{const p=document.querySelector('.pane[data-side=\"0\"] article p.body-p');p.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));return true})()");
    await waitFor(() => evaluate("!!document.querySelector('#pop') && [...document.querySelectorAll('#pop button')].some(b=>b.textContent.trim()==='完成关联')"), "second link popup");
    assert.equal(await clickText("#pop button", "完成关联"), true);
    await waitFor(async () => (await panelTitle()) === "编辑关联关系", "auto relation editor", 8000);
    let afterSecond = await loadDocs();
    const secondNote = Object.values(afterSecond).find((d) => d.kind === "note" && !afterFirst[d.id]);
    assert.ok(secondNote && secondNote.links?.some((l) => l.id === firstNote.id && l.type === "关联"));
    assert.equal(await setSelect('#panel[open] .picker[aria-label="关系类型"]', "反驳"), true);
    assert.equal(await evaluate("document.querySelector('#panel[open] .picker[aria-label=\"关系类型\"] span')?.textContent"), "反驳");
    assert.equal(await setInput("#linkText", "补充批注：这是跨章反驳"), true);
    assert.equal(await clickText("#panel[open] button", "保存关联关系"), true);
    await waitFor(() => evaluate("!document.querySelector('#panel[open]')"), "relation editor closed");
    const finalSecond = (await loadDocs())[secondNote.id], finalFirst = (await loadDocs())[firstNote.id];
    assert.equal(finalSecond.text, "补充批注：这是跨章反驳");
    assert.deepEqual(finalSecond.links.map((l) => ({ id: l.id, type: l.type })), [{ id: firstNote.id, type: "反驳" }]);
    assert.equal((finalFirst.links || []).length, 0, "links model remains single-direction");
    await waitFor(() => evaluate("[...document.querySelectorAll('.annotations .card')].some(c=>c.querySelector('h3')?.textContent.trim()=== " + JSON.stringify(finalSecond.title) + " && [...c.querySelectorAll('button')].some(b=>b.textContent.trim()==='编辑关联'))"), "note card 编辑关联 button");
    ok("second selection auto-opens relation editor; type/target/annotation saved; reverse side untouched");

    console.log("8. Esc priority: popup/continuous highlight first, then focus mode");
    assert.equal(await clickText(".topControls button", "专注"), true);
    await waitFor(() => evaluate("!!document.querySelector('main.quiet')"), "focus mode on");
    await evaluate("(()=>{const p=document.querySelector('.pane[data-side=\"0\"] article p.body-p');p.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));return true})()");
    await waitFor(() => evaluate("!!document.querySelector('#pop')"), "focus selection popup");
    await evaluate("(()=>{const p=document.querySelector('.pane[data-side=\"0\"] article p.body-p');p.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return true})()");
    await waitFor(() => evaluate("!document.querySelector('#pop')"), "first Esc closes popup");
    assert.equal(await evaluate("!!document.querySelector('main.quiet')"), true, "first Esc must not exit focus");
    await evaluate("(()=>{const p=document.querySelector('.pane[data-side=\"0\"] article p.body-p');p.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return true})()");
    await waitFor(() => evaluate("!document.querySelector('main.quiet')"), "second Esc exits focus");
    ok("Esc closes transient popup first, only next Esc exits focus");
    assert.equal(await clickText(".topControls button", "专注"), true);
    await waitFor(() => evaluate("!!document.querySelector('main.quiet')"), "focus mode on again");
    await evaluate("(()=>{const p=document.querySelector('.pane[data-side=\"0\"] article p.body-p');p.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));return true})()");
    await waitFor(() => evaluate("!!document.querySelector('#pop')"), "popup for continuous pen");
    assert.equal(await clickText("#pop button", "连续"), true);
    await waitFor(() => evaluate("!document.querySelector('#pop')"), "continuous pen auto highlight");
    await waitFor(() => evaluate("[...document.querySelectorAll('.topControls button')].some(b=>b.textContent.includes('退出连续高亮'))"), "pen state visible");
    await evaluate("(()=>{const p=document.querySelector('.pane[data-side=\"0\"] article p.body-p');p.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return true})()");
    await waitFor(() => evaluate("![...document.querySelectorAll('.topControls button')].some(b=>b.textContent.includes('退出连续高亮'))"), "first Esc exits continuous highlight");
    assert.equal(await evaluate("!!document.querySelector('main.quiet')"), true, "exiting pen must not exit focus");
    await evaluate("(()=>{const p=document.querySelector('.pane[data-side=\"0\"] article p.body-p');p.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));return true})()");
    await waitFor(() => evaluate("!document.querySelector('main.quiet')"), "next Esc exits focus after pen");
    ok("continuous highlight exits on first Esc without leaving focus; next Esc exits focus");

    console.log("9. layer move/merge chooses target without switching active; locked layer hides 追加");
    assert.equal(await clickText(".annotations .modes button", "图层"), true);
    await waitFor(() => evaluate("document.querySelectorAll('.layerRows .layerCard').length>=6"), "layer cards");
    const openLayerMenu = async (title, action) => {
      assert.equal(await evaluate("(()=>{const c=[...document.querySelectorAll('.layerRows .layerCard')].find(x=>x.textContent.includes(" + JSON.stringify(title) + "));if(!c)return false;[...c.querySelectorAll('button')].at(-1).click();return true})()"), true);
      await waitFor(() => evaluate("[...document.querySelectorAll('.layerRows .actions.chip button')].some(b=>b.textContent.trim()===" + JSON.stringify(action) + ")"), "layer menu action " + action);
      assert.equal(await clickText(".layerRows .actions.chip button", action), true);
      await waitFor(() => evaluate("!!document.querySelector('.layerMerge')"), "merge target chooser");
    };
    await openLayerMenu("待移动源层", "移至其他图层…");
    assert.equal(await clickText('.layerMerge .picker', '目标图层'), true);
    const targets = await waitFor(() => evaluate("(()=>{const m=document.querySelector('.fly[aria-label=\"目标图层\"]');return m&&[...m.querySelectorAll('[role=option]')].map(o=>o.dataset.value)})()"), "merge options");
    assert.equal(await clickText('.layerMerge .picker', '目标图层'), true);
    assert.equal(targets.includes("merge-src"), false, "source excluded from targets");
    assert.equal(targets.includes("lock-layer"), false, "locked layer excluded from targets");
    assert.ok(targets.includes("merge-dst"));
    assert.equal(await setSelect(".layerMerge select", "merge-dst"), true);
    assert.equal(await clickText(".layerMerge button", "确认移动"), true);
    await waitFor(async () => {
      const d = await loadDocs();
      return d["merge-note1"].layer === "merge-dst" && d["merge-src"]?.deleted !== true;
    }, "layer move persisted");
    await waitFor(() => evaluate("!document.querySelector('.layerMerge')"), "move dialog closed");
    ok("move layer picks non-active unlocked target; source layer retained");
    await openLayerMenu("待合并源层", "合并至其他图层…");
    assert.equal(await setSelect(".layerMerge select", "merge-dst"), true);
    assert.equal(await clickText(".layerMerge button", "确认合并"), true);
    await waitFor(async () => {
      const d = await loadDocs();
      return d["merge-note2"].layer === "merge-dst" && d["merge-src2"]?.deleted === true && d["merge-src2"]?.inBin === true;
    }, "layer merge persisted");
    ok("merge layer moves notes and archives source to layer bin without pre-switching active");
    assert.equal(await setSelect(".panehead .layerpick", "lock-layer"), true);
    await waitFor(() => evaluate("(()=>{const b=[...document.querySelectorAll('.annotations .modes button')].find(x=>x.textContent.trim()==='本章');if(b)b.click();return true})()"));
    await waitFor(() => evaluate("[...document.querySelectorAll('.annotations .card h3')].some(x=>x.textContent.trim()==='锁定层笔记')"), "locked layer note card");
    assert.equal(await evaluate("(()=>{const c=[...document.querySelectorAll('.annotations .card')].find(x=>x.querySelector('h3')?.textContent.trim()==='锁定层笔记');return [...c.querySelectorAll('button')].some(b=>b.textContent.trim()==='追加')})()"), false, "locked layer must not show 追加");
    ok("note in locked layer does not expose 追加");
    assert.equal(await setSelect(".panehead .layerpick", "first"), true);
    await delay(250);

    console.log("10. Graph concept-aware filters, labels, DataSet drag persistence");
    assert.equal(await clickText(".activityRail button", "关系图谱"), true);
    await waitFor(() => evaluate("!!document.querySelector('#graph canvas')"), "graph canvas", 20000);
    await waitFor(async () => (await evaluate("document.querySelector('#graph')?.dataset.nodes||''")).includes("tag-ai"), "graph default nodes");
    const nodeIds = async () => (await evaluate("document.querySelector('#graph')?.dataset.nodes||''")).split(/\s+/).filter(Boolean);
    let ns = await nodeIds();
    assert.ok(ns.includes("imported-note") && ns.includes("concept-core") && ns.includes("concept-ext"));
    assert.equal(ns.includes("concept-isolated"), false, "isolated concept must never leak");
    const gset = async (label, value) => {
      assert.equal(await setSelect("#panel[open] select[aria-label=" + JSON.stringify(label) + "]", value), true);
      await delay(180);
      return await nodeIds();
    };
    const filtered = ["imported-note", "concept-ext"].sort();
    for (const [label, value] of [["图书", imp.id], ["系列", "Series B"], ["作者", "Author B"], ["分类", "Category B"]]) {
      ns = await gset(label, value);
      assert.deepEqual([...ns].sort(), filtered, label + " filter should only expose imported note + its referenced concept");
      await gset(label, "");
    }
    ns = await gset("系列", "红色经典");
    assert.ok(ns.includes("tag-ai") && ns.includes("concept-core"));
    assert.equal(ns.includes("imported-note") || ns.includes("concept-ext"), false, "built-in series cannot leak imported graph");
    await gset("系列", "");
    ns = await gset("分类", "Category B");
    assert.deepEqual([...ns].sort(), filtered);
    await gset("分类", "");
    ns = await gset("图层", impLayer.id);
    assert.deepEqual([...ns].sort(), filtered, "layer filter excludes other layers' notes and concepts");
    await gset("图层", "");
    ok("book/series/author/category/layer filters all constrain notes + related concepts; isolated hidden");
    ns = await gset("系列", "Series B");
    assert.deepEqual([...ns].sort(), filtered);
    // Graph exposes read-only test snapshots on #graph (data-positions/data-fixed).
    await delay(1800);
    const posBefore = JSON.parse(await evaluate("document.querySelector('#graph').dataset.positions||'{}'"));
    const domBefore = JSON.parse(await evaluate("document.querySelector('#graph').dataset.domPositions||'{}'"));
    const geom = await evaluate("(()=>{const c=document.querySelector('#graph canvas');const r=c.getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height}})()");
    assert.ok(posBefore["imported-note"], "imported node has a position");
    assert.ok(Number.isFinite(posBefore["imported-note"].x));
    assert.ok(domBefore["imported-note"], "DOM coordinate for imported node");
    const startX = geom.left + domBefore["imported-note"].x, startY = geom.top + domBefore["imported-note"].y;
    const dx = 70, dy = 36;
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: startX, y: startY });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: startX, y: startY, button: "left", buttons: 1, clickCount: 1 });
    for (let step = 1; step <= 8; step++)
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: startX + dx * step / 8, y: startY + dy * step / 8, button: "left", buttons: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: startX + dx, y: startY + dy, button: "left", buttons: 0, clickCount: 1 });
    const filterKey = "graph-v3-...2.f." + encodeURIComponent(JSON.stringify(["", "Series B", "", ""]));
    await waitFor(async () => {
      const g = (await getState()).graph_layouts[filterKey];
      return g && g["imported-note"] && Number.isFinite(g["imported-note"].x) && Number.isFinite(g["imported-note"].y);
    }, "dragEnd persisted filtered layout to SQLite", 8000);
    const savedPos = (await getState()).graph_layouts[filterKey]["imported-note"];
    assert.ok(Math.abs(savedPos.x - posBefore["imported-note"].x) > 10 || Math.abs(savedPos.y - posBefore["imported-note"].y) > 10, "dragged node should move");
    await waitFor(() => evaluate("document.querySelector('#graph').dataset.fixed.split(/\\s+/).includes('imported-note')"), "dragged node fixed:true in DataSet");
    assert.ok((await evaluate("document.querySelector('#panel[open]').innerText")).includes("节点位置已固定并保存"));
    ok("DataSet dragStart unfreezes/dragEnd fixes node; positions persist under filter-complete SQLite layout key");
    await closePanel();
    await clickText(".activityRail button", "关系图谱");
    await waitFor(() => evaluate("!!document.querySelector('#graph canvas')"), "graph reopened", 20000);
    await delay(300);
    await gset("系列", "Series B");
    await waitFor(() => evaluate("document.querySelector('#graph')?.dataset.fixed.split(/\\s+/).includes('imported-note')"), "fixed position restored on reopen");
    await waitFor(async () => {
      const p = JSON.parse(await evaluate("document.querySelector('#graph')?.dataset.positions||'{}'"));
      return p["imported-note"] && Number.isFinite(p["imported-note"].x);
    }, "reopened positions snapshot");
    const reopened = JSON.parse(await evaluate("document.querySelector('#graph')?.dataset.positions||'{}'"))["imported-note"];
    assert.ok(Math.abs(reopened.x - savedPos.x) < 0.01 && Math.abs(reopened.y - savedPos.y) < 0.01);
    ok("reopened graph restores saved coordinates as fixed nodes");
    await closePanel();

    console.log("11. protocol settings UI (isolated registry simulation)");
    assert.equal(await clickText(".activityRail button", "设置与备份"), true);
    await waitFor(async () => (await panelTitle()) === "设置与备份", "settings for protocol");
    await waitFor(() => evaluate("document.querySelector('#panel[open]')?.innerText.includes('Obsidian 回链协议')"), "protocol section");
    const checkboxExpr = "(()=>{const l=[...document.querySelectorAll('#panel[open] label')].find(x=>x.textContent.includes('启用 studyreader://'));return l?l.querySelector('input[type=checkbox]'):null})()";
    await waitFor(async () => (await rawInvoke({ op: "protocol", action: "status" })).registered === true, "isolated registered initial true");
    assert.equal(await evaluate(checkboxExpr + ".checked"), true);
    await evaluate(checkboxExpr + ".click();true");
    await waitFor(async () => { const s = await rawInvoke({ op: "protocol", action: "status" }); return s.enabled === false && s.registered === false; }, "protocol disable persisted");
    await waitFor(() => evaluate("document.querySelector('#panel[open]')?.innerText.includes('未注册')"), "UI shows 未注册");
    assert.equal(await evaluate(checkboxExpr + ".checked"), false);
    await evaluate(checkboxExpr + ".click();true");
    await waitFor(async () => { const s = await rawInvoke({ op: "protocol", action: "status" }); return s.enabled === true && s.registered === true; }, "protocol enable persisted");
    assert.equal(await evaluate(checkboxExpr + ".checked"), true);
    assert.equal(await clickText("#panel[open] button", "清理协议注册"), true);
    await waitFor(async () => { const s = await rawInvoke({ op: "protocol", action: "status" }); return s.enabled === false && s.registered === false; }, "protocol cleanup persisted");
    await waitFor(() => evaluate("document.querySelector('#panel[open]')?.innerText.includes('未注册')"), "UI after cleanup");
    assert.equal(await evaluate(checkboxExpr + ".checked"), false);
    ok("settings shows protocol switch/status; enable/disable/cleanup update isolated backend state");
    assert.equal(await evaluate("document.querySelector('#panel[open]')?.innerText.includes('注册状态：')"), true);
    await closePanel();

    console.log("12. hot study://navigate Tauri event handles valid / invalid / archived keys");
    // Emit through the real Tauri event plugin to the listener registered in App.vue.
    // This verifies capability permission + payload handling without touching HKCU.
    assert.equal(await evaluate("!!document.querySelector('#panel[open]')"), false);
    await evaluate("window.__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'study://navigate',payload:{key:" + JSON.stringify(c1) + ",path:" + JSON.stringify("studyreader://open/" + c1) + "}})");
    await waitFor(async () => (await evaluate("document.querySelector('.pane[data-side=\"0\"]')?.dataset.key||''")) === c1, "hot event opens valid chapter key");
    await waitFor(() => evaluate("document.querySelector('#toast')?.textContent.includes('已打开')"), "hot event success toast");
    ok("study://navigate hot event opens valid chapter through registered listener");
    await evaluate("window.__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'study://navigate',payload:{key:'missing-key-xyz',path:'studyreader://open/missing-key-xyz'}})");
    await waitFor(() => evaluate("document.querySelector('#toast')?.textContent.includes('未找到目标章节或笔记')"), "invalid hot target toast");
    assert.equal(await evaluate("document.querySelector('.pane[data-side=\"0\"]')?.dataset.key||''"), c1, "invalid target must not navigate");
    const archivedKey = cat.books.find((b) => b.slug === impArch.id).chapters[0].id;
    await evaluate("window.__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'study://navigate',payload:{key:" + JSON.stringify(archivedKey) + ",path:" + JSON.stringify("studyreader://open/" + archivedKey) + "}})");
    await waitFor(() => evaluate("document.querySelector('#toast')?.textContent.includes('已归档')"), "archived hot target toast");
    assert.equal(await evaluate("document.querySelector('.pane[data-side=\"0\"]')?.dataset.key||''"), c1, "archived target must not navigate");
    ok("invalid and archived hot targets show explicit toast and leave current chapter untouched");

    console.log("all phase2 desktop frontend checks passed: " + pass);
  } finally {
    try { ws?.close(); } catch {}
    await browser?.close().catch(() => {});
    if (proc?.pid) { try { spawnSync("taskkill.exe", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" }); } catch {} }
    await delay(900);
    try { fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }); }
    catch (e) { console.error("warning: temp fixture cleanup incomplete:", fixture, e.message); }
  }
}

main().catch((e) => { console.error("PHASE2_TEST_FAILED", e.stack || e); process.exitCode = 1; });
