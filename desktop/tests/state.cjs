// Isolated Tauri/WebView2 integration test for SQLite-backed desktop reading state.
// Never touches the real desktop profile: it copies the exe + study-root to a
// random temp directory and uses a private WebView2 data directory and CDP port.
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const assert = require("assert/strict");
const { spawn, spawnSync } = require("child_process");

const desktopDir = path.resolve(__dirname, "..");
const exeCandidates = [
  path.join(desktopDir, "src-tauri", "target", "debug", "study-desktop.exe"),
  path.join(desktopDir, "StudyReader.exe"),
].filter(Boolean);
const sourceExe = process.env.STUDY_EXE || exeCandidates.find((p) => fs.existsSync(p));
if (!sourceExe || !fs.statSync(sourceExe, { throwIfNoEntry: false })?.isFile()) {
  console.error("state.cjs: no built desktop exe found");
  process.exit(2);
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
async function waitFor(fn, label, timeout = 12000, interval = 200) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      lastError = e;
    }
    await delay(interval);
  }
  throw Error("timeout waiting for " + label + (lastError ? ": " + lastError.message : ""));
}
const clone = (v) => JSON.parse(JSON.stringify(v));
const sameJSON = (a, b, label) => assert.deepEqual(clone(a), clone(b), label);

async function main() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "rfa-state-test-"));
  const desk = path.join(fixture, "desktop");
  const downloads = path.join(fixture, "downloads");
  fs.mkdirSync(desk, { recursive: true });
  fs.mkdirSync(downloads, { recursive: true });
  const exe = path.join(desk, "study-desktop.exe");
  fs.copyFileSync(sourceExe, exe);
  fs.copyFileSync(path.join(desktopDir, "study-root"), path.join(desk, "study-root"));
  const port = await freePort();
  let proc, ws;
  let seq = 0;
  const pending = new Map();
  let pass = 0;
  const ok = (name) => console.log("  ok " + (++pass) + " - " + name);

  try {
    proc = spawn(exe, [], {
      cwd: desk,
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...process.env,
        STUDY_NO_SINGLE_INSTANCE: "1",
        WEBVIEW2_USER_DATA_FOLDER: path.join(fixture, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1",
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
    assert.ok(target, "Tauri WebView2 CDP target did not appear");
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    ws.addEventListener("message", (event) => {
      const m = JSON.parse(event.data);
      if (m.method === "Runtime.exceptionThrown")
        console.error("     [page exception]", JSON.stringify(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
      if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type))
        console.error("     [page console]", m.params.type, m.params.args.map((a) => a.value || a.description || "").join(" ").slice(0, 500));
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send("Runtime.enable");
    await send("Page.enable");
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails)
        throw Error(
          "page exception: " +
            (r.exceptionDetails.exception?.description || r.exceptionDetails.text),
        );
      return r.result.value;
    };
    const rawInvoke = (request) =>
      evaluate(
        "window.__TAURI_INTERNALS__.invoke('study',{request:" + JSON.stringify(request) + "})",
      );
    const getState = async () => {
      const r = await rawInvoke({ op: "load" });
      assert.ok(r && r.state, "load must return state");
      return r.state;
    };
    const reload = async () => {
      try {
        await send("Page.reload", { ignoreCache: true });
      } catch {}
    };
    const waitReady = async () => {
      await waitFor(
        () =>
          evaluate(
            "document.readyState==='complete' && !!window.__TAURI_INTERNALS__ && !document.querySelector('.loading') && (document.querySelectorAll('.libBook').length>=5 || !!document.querySelector('.pane'))",
          ),
        "desktop app ready",
        20000,
        250,
      );
      await delay(250);
    };

    console.log("1. fresh DB + frontend boot");
    await waitReady();
    let st = await getState();
    assert.deepEqual(Object.keys(st).sort(), [
      "favorites",
      "graph_layouts",
      "last_read",
      "layer_orders",
      "progress",
      "reading_log",
    ]);
    assert.deepEqual(st.progress, {});
    assert.deepEqual(st.favorites, []);
    assert.deepEqual(st.last_read, { global: "", byBook: {} });
    assert.equal(await evaluate("localStorage.getItem('stateMigratedV2')"), null);
    ok("fresh SQLite state has six empty keys");

    const catalog = await rawInvoke({ op: "catalog" });
    const c1 = catalog.books[0].chapters[0].id;
    const c2 = catalog.books[0].chapters[1].id;
    const c3 = catalog.books[0].chapters[2].id;
    const slug = catalog.books[0].slug;
    const today = await evaluate(
      "(()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,10)})()",
    );

    console.log("2. one-time legacy localStorage migration (merge)");
    const legacy = {
      progressV3: JSON.stringify({ [c1]: 40, [c2]: 20 }),
      readingLog: JSON.stringify({ "2026-12-20": { [c1]: 120 }, [today]: { [c1]: 15 } }),
      favorites: JSON.stringify([c2, c1, c2]),
      "graph-v3-old.layout": JSON.stringify({ n1: { x: 1.5, y: -2 } }),
      last: JSON.stringify(c1),
      ["last-" + slug]: JSON.stringify(c2),
      work: JSON.stringify({
        tabs: [c1],
        pins: [],
        axis: "horizontal",
        orders: { ismism: ["first", "second"] },
        left: true,
        right: true,
      }),
    };
    await evaluate(
      "(()=>{const v=" +
        JSON.stringify(legacy) +
        ";for(const [k,x] of Object.entries(v))localStorage.setItem(k,x);return true})()",
    );
    await reload();
    await waitReady();
    await waitFor(async () => {
      const s = await getState();
      return s.progress[c1] === 40 && (await evaluate("localStorage.getItem('stateMigratedV2')")) === "true";
    }, "legacy migration persisted");
    st = await getState();
    assert.equal(st.progress[c1], 40);
    assert.equal(st.progress[c2], 20);
    assert.equal(st.reading_log["2026-12-20"][c1], 120);
    assert.equal(st.reading_log[today][c1], 15);
    assert.deepEqual([...st.favorites].sort(), [c1, c2].sort());
    assert.deepEqual(st.graph_layouts["graph-v3-old.layout"], { n1: { x: 1.5, y: -2 } });
    assert.deepEqual(st.layer_orders.ismism, ["first", "second"]);
    assert.equal(st.last_read.global, c1);
    assert.equal(st.last_read.byBook[slug], c2);
    assert.equal(await evaluate("localStorage.getItem('favorites')"), legacy.favorites);
    assert.equal(await evaluate("localStorage.getItem('progressV3')"), legacy.progressV3);
    ok("legacy progress/log/favorites/graph/orders/last_read merged into SQLite");
    ok("old localStorage keys remain untouched as fallback");

    console.log("3. migration is idempotent (marker skips re-import)");
    const beforeRepeat = clone(st);
    await evaluate(
      "localStorage.setItem('readingLog',JSON.stringify({'2026-12-20':{" +
        JSON.stringify(c1) +
        ":9999}}));localStorage.setItem('progressV3',JSON.stringify({" +
        JSON.stringify(c1) +
        ":1}));true",
    );
    await reload();
    await waitReady();
    await delay(400);
    st = await getState();
    sameJSON(st.reading_log, beforeRepeat.reading_log, "reading_log must not be merged twice after marker");
    assert.equal(st.progress[c1], 40, "old progress edited after marker must not override SQLite");
    ok("stateMigratedV2 prevents repeated merge / double counting");
    // restore original old localStorage fixtures for later readonly assertions
    await evaluate(
      "(()=>{const v=" +
        JSON.stringify(legacy) +
        ";for(const [k,x] of Object.entries(v))localStorage.setItem(k,x);return true})()",
    );

    console.log("4. UI writes: favorites, progress, mark-read toggle, last_read");
    await evaluate("document.querySelector('.libBook .book').click();true");
    await waitFor(
      () => evaluate("!!document.querySelector('#panel[open]') && document.querySelectorAll('#panel[open] .row').length>=3"),
      "book details dialog",
    );
    await evaluate(
      "document.querySelectorAll('#panel[open] .row')[2].querySelector('button').click();true",
    );
    await waitFor(async () => (await getState()).favorites.includes(c3), "favorite write");
    st = await getState();
    assert.ok(st.favorites.includes(c3) && st.favorites.includes(c1));
    ok("favorite toggled in UI is stored in SQLite favorites");
    await evaluate("document.querySelector('#panel[open] .heading button').click();true");
    await delay(200);
    // continued reading for first book must prefer byBook (c2), not global c1
    await evaluate("document.querySelector('.libBook .primary').click();true");
    await waitFor(() => evaluate("!!document.querySelector('article p.body-p')"), "chapter rendered");
    let paneKey = await evaluate("document.querySelector('.pane[data-side=\"0\"]').dataset.key");
    assert.equal(paneKey, c2, "first book should resume its byBook chapter");
    await waitFor(async () => (await getState()).last_read.global === c2, "last_read global update");
    st = await getState();
    assert.equal(st.last_read.byBook[slug], c2);
    const logBefore = clone(st.reading_log);
    ok("opening chapter updates last_read.global + byBook in SQLite");
    // progress debounce (300ms) from scroll handler
    await evaluate(
      "(()=>{const p=document.querySelector('.pane[data-side=\"0\"]');p.scrollTop=p.scrollHeight;p.dispatchEvent(new Event('scroll'));return p.scrollTop})()",
    );
    await waitFor(async () => (await getState()).progress[c2] === 100, "debounced progress write", 5000);
    ok("scroll progress reaches SQLite after debounce");
    await evaluate(
      "(()=>{const b=[...document.querySelectorAll('.panehead button')].find(x=>x.textContent.trim()==='已读');if(!b)return false;b.click();return true})()",
    );
    await waitFor(async () => (await getState()).progress[c2] === 0, "mark unread replace", 5000);
    await evaluate(
      "(()=>{const b=[...document.querySelectorAll('.panehead button')].find(x=>x.textContent.trim()==='标为已读');if(!b)return false;b.click();return true})()",
    );
    await waitFor(async () => (await getState()).progress[c2] === 100, "mark read replace again", 5000);
    ok("mark-read toggle persists decrease/re-increase via replace");
    // 15s reading timer persists to reading_log
    try {
      await send("Emulation.setFocusEmulationEnabled", { enabled: true });
    } catch {}
    await send("Page.bringToFront");
    await evaluate("document.querySelector('article').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));true");
    console.log(
      "     timer environment:",
      await evaluate("JSON.stringify({focus:document.hasFocus(),hidden:document.hidden})"),
    );
    await waitFor(
      async () => {
        const s = await getState();
        return Object.values(s.reading_log).some((row) => ((row[c2] || 0) > (logBefore[today]?.[c2] || 0)));
      },
      "15s reading timer write",
      25000,
      500,
    );
    st = await getState();
    assert.ok(st.reading_log[today][c2] >= 15, "reading_log should add 15 seconds for c2 today");
    ok("15s reading time accumulates once in SQLite reading_log");
    // old localStorage snapshots stayed untouched (not the source of truth)
    assert.deepEqual(JSON.parse(await evaluate("localStorage.getItem('favorites')")), [c2, c1, c2]);
    assert.equal(JSON.parse(await evaluate("localStorage.getItem('progressV3')"))[c2], 20);
    assert.equal(await evaluate("localStorage.getItem('last')"), JSON.stringify(c1));
    ok("old localStorage snapshots are not overwritten by new state writes");

    console.log("5. graph layout saved through UI lands in SQLite");
    await rawInvoke({
      op: "save",
      items: [
        { kind: "concept", id: "audit-concept", title: "Audit Concept", text: "" },
        {
          kind: "note",
          id: "audit-link-note",
          title: "Audit Link Note",
          text: "see [[Audit Concept]]",
          layer: "first",
        },
      ],
    });
    // reload once before clearing localStorage: marker skips migration, SQLite state survives
    const snapBeforeReload = clone(await getState());
    await reload();
    await waitReady();
    await delay(300);
    sameJSON((await getState()).reading_log, snapBeforeReload.reading_log, "reload with marker must not re-merge old log");
    await evaluate(
      "(()=>{const b=document.querySelector('.activityRail button[aria-label=\"关系图谱\"]');if(!b)return false;b.click();return true})()",
    );
    await waitFor(() => evaluate("!!document.querySelector('#graph canvas')"), "graph canvas", 20000);
    await delay(800);
    const saveLayoutClicked = await evaluate(
      "(()=>{const b=[...document.querySelectorAll('#panel[open] button')].find(x=>x.textContent.trim()==='保存布局');if(!b)return false;b.click();return true})()",
    );
    assert.equal(saveLayoutClicked, true);
    const graphKey = ["graph-v3-" + "", "", "", 2].join(".");
    await waitFor(async () => {
      const g = (await getState()).graph_layouts[graphKey];
      return g && g["audit-concept"] && Number.isFinite(g["audit-concept"].x) && Number.isFinite(g["audit-concept"].y);
    }, "graph layout in SQLite", 8000);
    ok("graph save persists positions under state.graph_layouts");
    await evaluate("document.querySelector('#panel[open] .heading button').click();true");
    await delay(200);

    console.log("6. clearing WebView localStorage + reload restores everything from SQLite");
    await rawInvoke({
      op: "state_set",
      mode: "replace",
      patch: {
        graph_layouts: {
          ...(await getState()).graph_layouts,
          "graph-v3-merge-test": { keep: { x: 10, y: 20 } },
        },
      },
    });
    await evaluate("localStorage.clear();true");
    await reload();
    await waitReady();
    st = await getState();
    assert.equal(st.progress[c2], 100);
    assert.ok(st.favorites.includes(c3));
    assert.ok(st.reading_log[today][c2] >= 15);
    assert.equal(st.last_read.global, c2);
    assert.equal(st.last_read.byBook[slug], c2);
    assert.ok(st.graph_layouts[graphKey]["audit-concept"]);
    assert.deepEqual(st.layer_orders.ismism, ["first", "second"]);
    ok("SQLite state survives localStorage.clear() + reload");
    assert.match(
      await evaluate("document.querySelector('.libHead .pill').textContent"),
      /继续阅读/,
    );
    await evaluate("document.querySelector('.libBook .book').click();true");
    await waitFor(
      () => evaluate("document.querySelectorAll('#panel[open] .row').length>=3"),
      "details after clear",
    );
    assert.equal(
      await evaluate("document.querySelectorAll('#panel[open] .row')[2].querySelector('button').classList.contains('active')"),
      true,
    );
    await evaluate("document.querySelector('#panel[open] .heading button').click();true");
    await delay(200);
    await evaluate("document.querySelector('.libBook .primary').click();true");
    await waitFor(() => evaluate("!!document.querySelector('article p.body-p')"), "chapter after clear");
    assert.equal(
      await evaluate("document.querySelector('.pane[data-side=\"0\"]').dataset.key"),
      c2,
    );
    ok("UI after clear shows persisted favorites, resume, and byBook last chapter");

    console.log("7. v2 export excludes all reading assets and work.orders");
    await evaluate("document.querySelector('.logo').click();true");
    await waitFor(() => evaluate("!!document.querySelector('.deskLibrary')"), "home before export");
    const injected = {
      progressV3: JSON.stringify({ [c1]: 1 }),
      readingLog: JSON.stringify({ "2020-01-01": { [c1]: 9999 } }),
      favorites: JSON.stringify(["stale-only"]),
      last: JSON.stringify("stale-last"),
      ["last-" + slug]: JSON.stringify("stale-bybook"),
      "graph-v3-stale.layout": JSON.stringify({ stale: { x: 9, y: 9 } }),
      work: JSON.stringify({
        tabs: [c2],
        pins: [],
        axis: "horizontal",
        left: true,
        right: true,
        side: "",
        width: 250,
        rightWidth: 300,
        orders: { ismism: ["stale-order"] },
      }),
      appearance: JSON.stringify({ theme: 5 }),
      profiles: JSON.stringify({ Saved: { theme: 2 } }),
      recentQ: JSON.stringify(["alpha", "beta"]),
      trail: JSON.stringify([]),
      trailAt: JSON.stringify(-1),
      lastInk: JSON.stringify(4),
    };
    await evaluate(
      "(()=>{const v=" +
        JSON.stringify(injected) +
        ";for(const [k,x] of Object.entries(v))localStorage.setItem(k,x);return true})()",
    );
    await send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: downloads,
      eventsEnabled: true,
    });
    await evaluate("document.querySelector('.deskPrefs').click();true");
    await waitFor(() => evaluate("!!document.querySelector('#migration[open]')"), "migration dialog");
    await evaluate(
      "(()=>{const b=[...document.querySelectorAll('#migration button')].find(x=>x.textContent.includes('导出本机配置 JSON'));if(!b)return false;b.click();return true})()",
    );
    let files = [];
    for (let i = 0; i < 60 && !files.length; i++) {
      await delay(250);
      files = fs.readdirSync(downloads).filter((f) => f.endsWith(".json"));
    }
    assert.ok(files.length, "v2 export file should be downloaded");
    const exported = JSON.parse(fs.readFileSync(path.join(downloads, files[0]), "utf8"));
    assert.equal(exported.format, "study-preferences-2");
    assert.ok(Array.isArray(exported.fonts));
    const keys = Object.keys(exported.settings).sort();
    for (const bad of ["progressV3", "readingLog", "favorites", "last"]) {
      assert.equal(keys.includes(bad), false, bad + " must not be exported");
    }
    assert.equal(keys.some((k) => k.startsWith("last-")), false);
    assert.equal(keys.some((k) => k.startsWith("graph-v3-")), false);
    assert.equal("orders" in JSON.parse(exported.settings.work), false, "work.orders stripped");
    for (const good of ["appearance", "profiles", "work", "recentQ", "trail", "trailAt", "lastInk"]) {
      assert.ok(keys.includes(good), "missing UI preference " + good);
    }
    assert.equal(exported.settings.appearance, injected.appearance);
    assert.equal(exported.settings.recentQ, injected.recentQ);
    ok("v2 bundle contains UI prefs/fonts only; stale assets and work.orders excluded");
    assert.equal(JSON.parse(await evaluate("localStorage.getItem('work')")).orders.ismism[0], "stale-order");
    assert.equal(await evaluate("localStorage.getItem('favorites')"), injected.favorites);
    ok("export is read-only for localStorage");
    await evaluate("document.querySelector('#migration button').click();true");

    console.log("8. legacy study-preferences-1 import merges assets, applies UI only");
    await evaluate("localStorage.clear();true");
    await reload();
    await waitReady();
    const beforeImport = await getState();
    assert.equal(beforeImport.progress[c2], 100);
    const existingLog = Object.entries(beforeImport.reading_log).find(
      ([, row]) => typeof row[c2] === "number" && row[c2] > 0,
    );
    assert.ok(existingLog, "reading timer row should exist before v1 import");
    const existingDate = existingLog[0];
    const existingValue = existingLog[1][c2];
    const existingGraph = beforeImport.graph_layouts["graph-v3-merge-test"];
    assert.deepEqual(existingGraph, { keep: { x: 10, y: 20 } });
    assert.equal(beforeImport.last_read.global, c2);
    const v1 = {
      format: "study-preferences-1",
      settings: {
        appearance: JSON.stringify({ theme: 5 }),
        profiles: JSON.stringify({ LegacyProfile: { theme: 2 } }),
        recentQ: JSON.stringify(["旧查询"]),
        trail: JSON.stringify([]),
        trailAt: JSON.stringify(-1),
        lastInk: JSON.stringify(4),
        work: JSON.stringify({
          tabs: [c1],
          pins: [],
          axis: "horizontal",
          left: true,
          right: true,
          side: "",
          width: 250,
          rightWidth: 300,
          orders: { ismism: ["stale-order"], "new-scope": ["x", "y"] },
        }),
        progressV3: JSON.stringify({ [c2]: 30, [c3]: 55 }),
        readingLog: JSON.stringify({
          [existingDate]: { [c2]: 1 },
          "2030-01-02": { [c1]: 77 },
        }),
        favorites: JSON.stringify([c3, "new-fav", c3]),
        last: JSON.stringify(c1),
        ["last-" + slug]: JSON.stringify(c1),
        "last-newbook": JSON.stringify(c3),
        "graph-v3-merge-test": JSON.stringify({
          keep: { x: -999, y: -999 },
          extra: { x: 5, y: 6 },
          bad: null,
        }),
        "graph-v3-brandnew": JSON.stringify({ n: { x: 3, y: 4 } }),
      },
      fonts: [],
    };
    await evaluate("document.querySelector('.deskPrefs').click();true");
    await waitFor(() => evaluate("!!document.querySelector('#migration[open]')"), "migration dialog for import");
    await evaluate(
      "(()=>{const f=new File([" +
        JSON.stringify(JSON.stringify(v1)) +
        "],'legacy-v1.json',{type:'application/json'});const dt=new DataTransfer();dt.items.add(f);const i=document.querySelector('#migration input[type=file]');i.files=dt.files;i.dispatchEvent(new Event('change',{bubbles:true}));return i.files.length})()",
    );
    await waitFor(
      () => evaluate("(()=>{const b=[...document.querySelectorAll('#migration button')].find(x=>x.textContent.includes('导入并重载'));return !!b && !b.disabled})()"),
      "import button enabled",
    );
    await evaluate(
      "(()=>{const b=[...document.querySelectorAll('#migration button')].find(x=>x.textContent.includes('导入并重载'));b.click();return true})()",
    );
    // v1 restore routes assets through state_set(merge), then reloads the page
    await delay(800);
    await waitReady();
    const after = await getState();
    assert.equal(after.progress[c2], 100, "existing higher progress must not be overwritten by v1 merge");
    assert.equal(after.progress[c3], 55, "new v1 progress should be merged");
    assert.equal(after.reading_log[existingDate][c2], existingValue, "existing reading_log day/chapter must stay max");
    assert.equal(after.reading_log["2030-01-02"][c1], 77, "new reading_log entries should be added");
    assert.equal(after.favorites.filter((x) => x === "new-fav").length, 1);
    assert.ok(after.favorites.includes("new-fav") && after.favorites.includes(c3));
    assert.equal(new Set(after.favorites).size, after.favorites.length);
    assert.deepEqual(after.layer_orders.ismism, ["first", "second"], "existing scope order kept");
    assert.deepEqual(after.layer_orders["new-scope"], ["x", "y"], "missing scope added");
    assert.equal(after.last_read.global, c2, "existing global last_read kept");
    assert.equal(after.last_read.byBook[slug], c2, "existing byBook last_read kept");
    assert.equal(after.last_read.byBook.newbook, c3, "missing byBook last_read added");
    assert.deepEqual(after.graph_layouts["graph-v3-merge-test"], {
      keep: { x: 10, y: 20 },
      extra: { x: 5, y: 6 },
    });
    assert.deepEqual(after.graph_layouts["graph-v3-brandnew"], { n: { x: 3, y: 4 } });
    assert.ok(after.graph_layouts[graphKey]["audit-concept"], "earlier UI layout still present");
    ok("v1 reading assets safely max/union/keep-existing merged into SQLite");
    const ls = await evaluate(
      "Object.fromEntries(Object.keys(localStorage).map(k=>[k,localStorage.getItem(k)]))",
    );
    for (const forbidden of [
      "progressV3",
      "readingLog",
      "favorites",
      "last",
      "last-" + slug,
      "last-newbook",
      "graph-v3-merge-test",
      "graph-v3-brandnew",
    ])
      assert.equal(Object.prototype.hasOwnProperty.call(ls, forbidden), false, forbidden + " leaked to localStorage");
    assert.equal(Object.keys(ls).some((k) => k.startsWith("last-") || k.startsWith("graph-v3-")), false);
    assert.deepEqual(JSON.parse(ls.appearance), { theme: 5 });
    assert.ok(JSON.parse(ls.profiles).LegacyProfile);
    assert.deepEqual(JSON.parse(ls.recentQ), ["旧查询"]);
    assert.equal(ls.lastInk, "4");
    assert.ok(Array.isArray(JSON.parse(ls.trail)));
    assert.equal(JSON.parse(ls.work).width, 250);
    assert.equal("orders" in JSON.parse(ls.work), false, "work.orders stripped from UI storage");
    assert.ok(await evaluate("document.body.classList.contains('dark')"), "imported appearance should apply after reload");
    ok("v1 UI prefs applied/fonts handled; reading assets not written into localStorage");
    ok("all isolated state integration checks passed");
  } finally {
    try {
      ws?.close();
    } catch {}
    if (proc && proc.pid) {
      try {
        spawnSync("taskkill.exe", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {}
    }
    await delay(900);
    try {
      fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
    } catch (e) {
      console.error("warning: temp fixture cleanup incomplete:", fixture, e.message);
    }
  }
}

main().catch((e) => {
  console.error("STATE_TEST_FAILED", e.stack || e);
  process.exitCode = 1;
});
