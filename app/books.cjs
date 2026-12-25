const pw = require("playwright-core"),
  fs = require("fs"),
  assert = require("assert"),
  path = require("path");
const dir = fs.mkdtempSync(path.join(process.env.TEMP, "ism-check"));
if (process.env.LEGACY_DB) {
  fs.mkdirSync(path.join(dir, "data"));
  fs.copyFileSync(process.env.LEGACY_DB, path.join(dir, "data", "ismism.db"));
}
let proc = require("child_process").spawn(
  process.env.USERPROFILE +
    "/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe",
  ["app/server.py"],
  { env: { ...process.env, ISM_PORT: 18765, ISM_HOME: dir } },
);
proc.stderr.on("data", (d) => {
  if (!String(d).includes("200")) console.log(String(d));
});
(async () => {
  let b = await pw.chromium.launch({ channel: "chrome" });
  try {
    let p = await b.newPage({
      viewport: { width: 1440, height: 940 },
      deviceScaleFactor: 0.62,
    });
    p.setDefaultTimeout(8000);
    p.on("pageerror", (e) => console.log("ERROR", e.stack));
    await p.waitForTimeout(1400);
    await p.goto("http://127.0.0.1:18765");
    const ev = (fn) => p.evaluate(fn),
      click = (s) => p.locator(s).first().click(),
      wait = (s) => p.waitForSelector(s),
      shot = (n) =>
        p.screenshot({ path: process.env.TEMP + "/ismtest/" + n + ".png" });

    await wait(".libBook");
    if (process.env.STUDY_TEST_EPUB === "1") {
      const { verifyEpubReader, verifyRestoredEpub } = require("../desktop/tests/epub-compat.cjs");
      if (process.env.STUDY_EPUB_IMPORT) {
        const response = await p.request.post(new URL("/api/import-portable", p.url()).href, {
          headers: { "Content-Type": "application/zip", Origin: new URL(p.url()).origin },
          data: fs.readFileSync(process.env.STUDY_EPUB_IMPORT),
        });
        assert(response.ok(), await response.text());
        await p.reload();
        await verifyRestoredEpub(p);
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
    const legacy = await ev(() => JSON.stringify(historyData));
    const original = await ev(() => chapters.map((c) => c.id));
    assert.equal(original.length, 386);
    await ev(() => {
      toggleFavorite(null, chapters[1].id);
      save("scroll-0" + chapters[0].id, 600);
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
      await ev(() => chapters.slice(0, 386).map((c) => c.id)),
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
    assert.equal(await ev(() => $(".pane").scrollTop), 600);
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
  } finally {
    await b.close();
    proc.kill();
  }
})().catch((e) => {
  console.error(e);
  proc.kill();
  process.exitCode = 1;
});
