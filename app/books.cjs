const { runWeb, python } = require("./web-fixture.cjs");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert");

async function main() {
  if (process.env.STUDY_TEST_UX === "1") {
    return runWeb(async (_, base, dir) => {
      const { chromium } = require("playwright-core");
      for (const resume of [false, true]) {
        const ctx = await chromium.launchPersistentContext(path.join(dir, "browser"), {
          executablePath: process.env.CHROME_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe",
            "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(f => fs.existsSync(f)),
        });
        try {
          const page = ctx.pages()[0];
          await page.goto(base);
          await require("../desktop/tests/ux.cjs")(page, dir, resume);
        } finally {
          await ctx.close();
        }
      }
    });
  }
  if (process.env.STUDY_TEST_RECOVERY === "1") {
    const {
      runRecoveryDrill,
      prepareInterruptedProfile,
      assertRestartRecovery,
    } = require("../desktop/tests/recovery-drill.cjs");
    await runWeb(async (b, base, dir) => {
      const p = await b.newPage({ viewport: { width: 1440, height: 940 } });
      p.setDefaultTimeout(10000);
      await p.goto(base);
      await p.waitForSelector(".libBook");
      await runRecoveryDrill(p, {
        dataDir: path.join(dir, "data"),
        backupDir: path.join(dir, "data", "backups"),
        vaultDir: path.join(dir, "vault"),
        desktop: false,
      });
    });
    for (const committed of [false, true]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ism-recover-"));
      let proc, closed, browser;
      try {
        const dataDir = path.join(dir, "data");
        const vaultDir = path.join(dir, "vault");
        prepareInterruptedProfile(dataDir, vaultDir, path.join(dataDir, "ismism.db"), committed, python);
        const { spawn } = require("node:child_process");
        const { createInterface } = require("node:readline");
        const { chromium } = require("playwright-core");
        proc = spawn(python, [path.join(__dirname, "server.py")], {
          env: { ...process.env, ISM_PORT: "0", ISM_HOME: dir },
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        closed = new Promise((resolve) => proc.once("close", resolve));
        const lines = createInterface({ input: proc.stdout });
        const base = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error("Recovery server startup timeout")), 20000);
          proc.once("error", reject);
          closed.then((code) => {
            clearTimeout(timer);
            reject(Error("Recovery server exited " + code));
          });
          lines.on("line", (line) => {
            if (/^http:\/\/127\.0\.0\.1:\d+$/.test(line)) {
              clearTimeout(timer);
              resolve(line);
            }
          });
        });
        const executablePath = process.env.CHROME_PATH || [
          "C:/Program Files/Google/Chrome/Application/chrome.exe",
          "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        ].find((file) => fs.existsSync(file));
        browser = await chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
        const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        await p.goto(base);
        await p.waitForSelector(".libBook");
        assertRestartRecovery(dataDir, vaultDir, committed);
      } finally {
        await browser?.close().catch(() => {});
        if (proc?.pid && proc.exitCode === null) proc.kill();
        await closed;
        await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
      }
    }
    console.log("Web restart crash-recovery drills passed");
    return;
  }

await runWeb(async (b, base, dir, serverPid) => {
    const context = await b.newContext({
      viewport: { width: 1440, height: 940 },
      deviceScaleFactor: process.env.STUDY_PDF_BENCH ? 1 : 0.62,
    });
    const p = await context.newPage();
    p.setDefaultTimeout(8000);
    p.on("pageerror", (e) => console.log("ERROR", e.stack));
    await p.goto(base);
    const ev = (fn) => p.evaluate(fn),
      click = (s) => p.locator(s).first().click(),
      wait = (s) => p.waitForSelector(s),
      shot = (n) =>
        p.screenshot({ path: process.env.TEMP + "/ismtest/" + n + ".png" });

    await wait(".libBook");
    if (process.env.STUDY_RELEASE_SAMPLES)
      return await require("../desktop/tests/release-samples.cjs")(p);
    if (process.env.STUDY_TEST_MIXED) return await require("../desktop/tests/mixed.cjs")(p);
    if (process.env.STUDY_TEST_READING === "1") {
      return await require("../desktop/tests/reading.cjs")(p);
    }
    if (process.env.STUDY_TEST_GUIDE === "1") {
      await require("../desktop/tests/guide.cjs")(p);
      return;
    }
    if (process.env.STUDY_TEST_PDF === "1") {
      await require("../desktop/tests/pdf-compat.cjs").check(p,serverPid);
      return;
    }
    if (process.env.STUDY_TEST_DELETE === "1") {
      assert.equal(await ev(() => books.filter(b => b.scope).length), 0);
      const source = {files: [{path: "sample.txt", data: Buffer.from("Sample body").toString("base64")}]};
      const imported = await p.evaluate(data => api("import", data), source);
      await p.reload();
      await wait(".libBook");
      const stale = await p.context().newPage();
      await stale.goto(p.url());
      await stale.waitForSelector(".libBook");
      const cid = await stale.evaluate(() => books.find(b => b.scope).chapters[0].id);
      await p.evaluate(id => manageBook(books.findIndex(b => b.slug === id)), imported.id);
      await click('button:text-is("删除图书")');
      await click('dialog[open] button:text-is("取消")');
      await click('button:text-is("删除图书")');
      await Promise.all([p.waitForEvent("load"), click("#confirmDeleteBook")]);
      await wait(".libBook");
      assert.equal(await ev(() => books.filter(b => b.scope).length), 0);
      assert.equal(await ev(() => books.length), 5);
      await p.evaluate(() => api("state_set", {patch:{favorites:["keep"]}}));
      await assert.rejects(stale.evaluate(id => api("state_set",{patch:{favorites:[id]}}),cid), /书库已变更/);
      assert.deepEqual(await ev(async () => (await api("load")).state.favorites), ["keep"]);
      await stale.close();
      await require("../desktop/tests/library-compat.cjs")(p,require("node:path").join(dir,"data","backups"));
      console.log("Delete cancellation, confirmation and stale tab protection passed");
      return;
    }
    if (process.env.STUDY_TEST_EPUB === "1") {
      const { verifyEpubReader, verifyRestoredEpub } = require("../desktop/tests/epub-compat.cjs");
      if (process.env.STUDY_EPUB_IMPORT) {
        const response = await p.request.post(new URL("/api/import-portable", p.url()).href, {
          headers: { "Content-Type": "application/zip", Origin: new URL(p.url()).origin },
          data: fs.readFileSync(process.env.STUDY_EPUB_IMPORT),
        });
        assert(response.ok(), await response.text());
        await p.reload();
        await verifyRestoredEpub(p, path.join(dir, "data", "ismism.db"));
        console.log("Desktop EPUB migration restored in web reader");
        return;
      }
      await verifyEpubReader(p);
      if (process.env.STUDY_EPUB_EXPORT) {
        const result = await p.evaluate(includeOriginals => api("portable",{includeOriginals}), process.env.STUDY_EPUB_ORIGINALS === "1");
        fs.copyFileSync(result.path, process.env.STUDY_EPUB_EXPORT);
      }
      console.log("Web EPUB 2/3 compatibility passed");
      return;
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../books/manifest.json"), "utf8"));
    const builtinChapters = manifest.books.reduce((n, b) => n + b.chaptersCount, 0);
    const legacy = await ev(() => JSON.stringify(historyData));
    const original = await ev(() => chapters.map((c) => c.id));
    assert.equal(original.length, builtinChapters);
    await ev(() => {
      toggleFavorite(null, chapters[1].id);
      save("scroll-0" + chapters[0].id, 120);
    });
    await shot("shelf4");
    await click(".importBtn");
    await p.setInputFiles("#files", {
      name: "test.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(
        "# 认识与实践\n\n第一段跨书引用。\n\n# 第二部\n\n独特文字。",
      ),
    });
    await p.fill("#metaname", "我的阅读手记");
    await p.fill("#metaauthor", "示例作者");
    await p.fill("#metaseries", "读书笔记");
    await click("#doImport");
    await p.waitForFunction(
      () => books.length === 6 && document.querySelector("#panel[open]"),
    );
    assert.deepEqual(
      original,
      await p.evaluate((n) => chapters.slice(0, n).map((c) => c.id), builtinChapters),
    );
    assert.equal(
      legacy,
      await ev(() => JSON.stringify(historyData.slice(0, -1))),
    );
    assert(await ev(() => fav.includes(chapters[1].id)));
    await click("#panel .heading button");
    await p.setViewportSize({ width: 1440, height: 1500 });
    await shot("shelf4b");
    await click(".pill");
    await wait("article");
    assert.equal(await ev(() => $(".pane").scrollTop), 120);
    const oldLayer = await ev(() => activeLayer);
    await click(".chooseCompare");
    await click('#compareBooks button:has-text("我的阅读手记")');
    await wait('.pane[data-side="1"] .body-p');
    const id = await ev(() => activeLayer);
    assert.notEqual(id, oldLayer);
    assert(await ev(() => all[activeLayer].scope === books[5].slug));
    await p.locator(".frame:last-child article p").first().dblclick();
    await click('#pop button:text("注释")');
    await p.fill("#text", "[[主体性]] #概念");
    await click("#editor .pill");
    await wait(".frame:last-child mark");
    const note = await ev(
      () => notes.find((n) => n.chapter === books[5].chapters[0].id).id,
    );
    await p.locator(".frame:first-child .body-p").first().click();
    assert.equal(await ev(() => activeLayer), oldLayer);
    await ev(() => {
      const root = $("article");
      picking = anchor(root.textContent, 12, 22, by(current.id));
    });
    await p.evaluate(async (id) => {
      await persist(draft({ ...picking, links: [{ id, type: "关联" }] }));
    }, note);
    assert(await p.evaluate((id) => refs(all[id]).includes("关联"), note));
    await p.evaluate((id) => jump(id), note);
    await p.waitForFunction(() => current.v === 5);
    assert.equal(await ev(() => activeLayer), id);
    await p.reload();
    await wait("mark");
    assert.equal(await ev(() => activeLayer), id);
    console.log(
      "legacy rows and chapter keys intact; import, progress, split layers, notes, backlinks, jump and reload passed",
    );
    await ev(() => searchBook("独特文字"));
    await wait("#matches .match");
    await click("#matches .match");
    await p.waitForFunction(() => current.i === 1 && current.v === 5);
    await ev(() => go("home"));
    await wait(".libGrid");
    await p.setViewportSize({ width: 375, height: 820 });
    await shot("mobile4");
    assert.equal(await ev(() => document.documentElement.scrollWidth), 375);
    console.log("new book search and mobile layout passed");
}, process.env.LEGACY_DB);
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
