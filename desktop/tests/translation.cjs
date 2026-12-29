// End-to-end desktop WebView2 verification for 1.1a (selection translation + settings + secret isolation)
// and 1.1b (inline bilingual view + SQLite v3 offline cache + 0-drift annotations + error retry).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const cp = require("node:child_process");
const { sample: samplePdf } = require("./pdf-compat.cjs");

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function startMockOpenAI() {
  const state = { mode: "ok", hits: 0, lastAuth: "" };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", async () => {
      state.hits++;
      state.lastAuth = req.headers.authorization || "";
      if (state.mode === "slow") {
        await delay(1400);
      }
      if (state.mode === "error500") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "mock upstream error" }));
        return;
      }
      let content = "";
      try {
        const body = JSON.parse(raw);
        const userText = body.messages?.[1]?.content || "";
        let parsed = null;
        try {
          parsed = JSON.parse(userText);
        } catch {}
        if (Array.isArray(parsed)) {
          content = JSON.stringify({
            translations: parsed.map((item) => ({
              i: item.i,
              text: "【译】" + item.text,
            })),
          });
        } else {
          content = "【译】" + userText;
        }
      } catch {
        content = "【译】fallback";
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/v1`,
        state,
        close: () => new Promise((ok) => server.close(() => ok())),
      });
    });
  });
}

async function selectSubstring(page, selector, needle) {
  const ok = await page.evaluate(
    ({ selector, needle }) => {
      const root = document.querySelector(selector);
      if (!root) return false;
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) {
        const node = w.currentNode;
        const idx = node.data.indexOf(needle);
        if (idx >= 0) {
          const r = document.createRange();
          r.setStart(node, idx);
          r.setEnd(node, idx + needle.length);
          const sel = getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
          const rect = r.getBoundingClientRect();
          root.dispatchEvent(
            new PointerEvent("pointerup", {
              bubbles: true,
              clientX: rect.left + 4,
              clientY: rect.top + 4,
            }),
          );
          return true;
        }
      }
      return false;
    },
    { selector, needle },
  );
  assert.equal(ok, true, `Could not select "${needle}" in ${selector}`);
}

async function runTranslationSuite(page, profileDir) {
  const call = (request) =>
    page.evaluate((r) => window.__TAURI_INTERNALS__.invoke("study", { request: r }), request);
  const pluginCall = (request) =>
    page.evaluate((r) => window.__TAURI_INTERNALS__.invoke("plugin_call", { request: r }), request);

  const mock = await startMockOpenAI();
  const secretKey = "sk-e2e-secret-" + Date.now() + "-xyz";

  try {
    // 1. Settings UI: cloud vs local privacy notice, masked key save, secret isolation
    await page.locator('[aria-label="设置与备份"]').click();
    await page.waitForSelector("#trBaseUrl");
    await page.fill("#trBaseUrl", "https://api.example.com/v1");
    assert.match(await page.locator(".privacyBadge").innerText(), /云端端点/);
    await page.fill("#trBaseUrl", mock.url);
    assert.match(await page.locator(".privacyBadge").innerText(), /本机离线/);
    await page.fill("#trModel", "mock-gpt");
    await page.fill("#trApiKey", secretKey);
    await page.click("#saveTrConfigBtn");
    await page.waitForFunction(() => document.querySelector("#trApiKey")?.value === "");
    assert.match(
      await page.locator("#trApiKey").getAttribute("placeholder"),
      /已保存本机密钥/,
    );
    await page.locator("#panel .closeBtn").click();

    // Verify local-secrets.json exists and no plaintext key leaks to IPC, localStorage, config, DB, or portable ZIP
    const secretsFile = path.join(profileDir, "local-secrets.json");
    assert.equal(fs.existsSync(secretsFile), true, "local-secrets.json should exist");
    assert.ok(fs.readFileSync(secretsFile, "utf8").includes(secretKey));
    const cfgRaw = fs.readFileSync(path.join(profileDir, "data", "translation-config.json"), "utf8");
    assert.equal(cfgRaw.includes(secretKey), false, "config file must not contain api_key");
    const ipcCfg = await pluginCall({ op: "translate_config_get" });
    assert.equal(JSON.stringify(ipcCfg).includes(secretKey), false, "IPC config must not return plaintext api_key");
    assert.equal(ipcCfg.has_api_key, true);
    const lsDump = await page.evaluate(() => JSON.stringify(localStorage));
    assert.equal(lsDump.includes(secretKey), false, "localStorage must not contain api_key");

    // Verify plugin_call rejects destructive core ops
    await assert.rejects(pluginCall({ op: "delete_book", id: "b0" }), /不允许的操作/);

    // 2. Import a clean 2-chapter English text book for deterministic 1.1a & 1.1b testing
    const imported = await call({
      op: "import",
      meta: { name: "Bilingual Test Book", author: "Tester" },
      stamp: "tr-test-v1",
      parts: [
        {
          title: "Chapter One",
          source: "ch1.html",
          body: `<p>Alpha sentence one is clear.</p><p>Alpha sentence two follows closely.</p><ul><li>List item gamma here.</li></ul>`,
          text: "Alpha sentence one is clear.Alpha sentence two follows closely.List item gamma here.",
        },
        {
          title: "Chapter Two",
          source: "ch2.html",
          body: `<p>Beta chapter first paragraph.</p><p>Beta chapter second paragraph.</p>`,
          text: "Beta chapter first paragraph.Beta chapter second paragraph.",
        },
      ],
    });
    const bookId = imported.id;
    await page.reload();
    await page.waitForSelector(".libBook");
    await page.locator(".libBook", { hasText: "Bilingual Test Book" }).locator(".primary").click();
    await page.waitForSelector("article p");

    // 3. 1.1a: Selection instant translation -> save as note on text book
    await selectSubstring(page, "article", "Alpha sentence one");
    await page.waitForSelector("#pop .popTranslateBtn");
    await page.click("#pop .popTranslateBtn");
    await page.waitForSelector("#pop .popTranslateText");
    const selTr = await page.locator("#pop .popTranslateText").innerText();
    assert.equal(selTr, "【译】Alpha sentence one");
    assert.equal(mock.state.lastAuth, `Bearer ${secretKey}`);
    assert.match(await page.locator("#pop .popTranslateMeta").innerText(), /本机离线/);

    // One-click save as note
    await page.locator("#pop .popTranslateActions").getByRole("button", { name: "存为注释" }).click();
    await page.waitForSelector("#editor #text");
    assert.equal(await page.locator("#editor #text").inputValue(), "【译】Alpha sentence one");
    await page.locator("#editor button.pill").click();
    await page.waitForSelector("article mark[data-ids]");

    const pureSource = () =>
      page.evaluate(() => {
        const art = document.querySelector("article");
        const w = document.createTreeWalker(art, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
          acceptNode(n) {
            if (n.nodeType === 1) return n.getAttribute("data-non-source") === "1" ? 2 : 3;
            return 1;
          },
        });
        let s = "";
        while (w.nextNode()) s += w.currentNode.data;
        return s;
      });
    const markTexts = () =>
      page.evaluate(() => [...document.querySelectorAll("article mark[data-ids]")].map((m) => m.textContent));

    const baselineSource = await pureSource();
    assert.deepEqual(await markTexts(), ["Alpha sentence one"]);

    // 4. 1.1b: Switch to 双语 mode -> verify lazy render, 0-drift marks, repaint coexistence
    await page.click('.bilingualToggle button[data-mode="bilingual"]');
    await page.waitForFunction(
      () => document.querySelectorAll('article .trBlock[data-non-source="1"][data-state="ready"]').length >= 3,
    );
    assert.equal(await pureSource(), baselineSource, "sourceText must stay byte-identical in bilingual mode");
    assert.deepEqual(await markTexts(), ["Alpha sentence one"], "existing mark drifted in bilingual mode");
    assert.equal(
      await page.locator('article [data-non-source="1"] mark').count(),
      0,
      "no <mark> may exist inside translation blocks",
    );

    // Add a NEW highlight while in 双语 mode (triggers repaint)
    await selectSubstring(page, "article", "Alpha sentence two");
    await page.waitForSelector("#pop .dot");
    await page.locator("#pop .dot").first().click();
    await page.waitForFunction(() => document.querySelectorAll("article mark[data-ids]").length >= 2);
    await page.waitForFunction(
      () => document.querySelectorAll('article .trBlock[data-non-source="1"][data-state="ready"]').length >= 3,
    );
    assert.deepEqual(await markTexts(), ["Alpha sentence one", "Alpha sentence two"]);

    // Click existing <mark> located AFTER a .trBlock in 双语 mode: must show active color check,
    // recolor cleanly without offset drift, keep pure source prefix/suffix, and erase cleanly.
    await page.locator("article mark[data-ids]", { hasText: "Alpha sentence two" }).click();
    await page.waitForSelector("#pop .dot svg");
    assert.equal(
      await page.locator("#pop .dot").first().locator("svg").count(),
      1,
      "Active highlight color checkmark must match on clicked mark in bilingual mode",
    );
    await page.locator("#pop .dot").nth(1).click();
    await page.waitForFunction(
      () => document.querySelectorAll('article .trBlock[data-non-source="1"][data-state="ready"]').length >= 3,
    );
    assert.deepEqual(await markTexts(), ["Alpha sentence one", "Alpha sentence two"]);
    const loadedAfterRecolor = await call({ op: "load", since: 0 });
    const latestMap = new Map();
    for (const d of loadedAfterRecolor.history) latestMap.set(d.id, d);
    const recolored = [...latestMap.values()].find(
      (d) => !d.deleted && d.quote === "Alpha sentence two",
    );
    assert.ok(recolored, "Recolored mark should exist");
    assert.equal(recolored.color, 1, "Recolored mark should have new color 1");
    assert.equal(
      baselineSource.slice(recolored.start, recolored.start + recolored.quote.length),
      "Alpha sentence two",
      "Recolored mark start offset must stay pure source",
    );
    assert.equal((recolored.prefix || "").includes("【译】"), false, "prefix must not contain translation text");
    assert.equal((recolored.suffix || "").includes("【译】"), false, "suffix must not contain translation text");

    // Erase the clicked mark in 双语 mode and then re-apply highlight for downstream checks
    await page.locator("article mark[data-ids]", { hasText: "Alpha sentence two" }).click();
    await page.waitForSelector('#pop button[title="擦除当前图层高亮"]');
    await page.click('#pop button[title="擦除当前图层高亮"]');
    await page.waitForFunction(() => document.querySelectorAll("article mark[data-ids]").length === 1);
    assert.deepEqual(await markTexts(), ["Alpha sentence one"]);
    await selectSubstring(page, "article", "Alpha sentence two");
    await page.waitForSelector("#pop .dot");
    await page.locator("#pop .dot").first().click();
    await page.waitForFunction(() => document.querySelectorAll("article mark[data-ids]").length === 2);
    await page.waitForFunction(
      () => document.querySelectorAll('article .trBlock[data-non-source="1"][data-state="ready"]').length >= 3,
    );

    // Toggle 双语 -> 译文 -> 原文 -> 双语 and verify 0-drift across all modes
    await page.click('.bilingualToggle button[data-mode="translation"]');
    assert.equal(await page.locator("article").getAttribute("data-bilingual-mode"), "translation");
    assert.equal(await pureSource(), baselineSource, "source DOM must stay intact in translation mode");
    assert.deepEqual(await markTexts(), ["Alpha sentence one", "Alpha sentence two"]);

    await page.click('.bilingualToggle button[data-mode="source"]');
    assert.equal(await page.locator('article .trBlock[data-non-source="1"]').count(), 0);
    assert.equal(await pureSource(), baselineSource);
    assert.deepEqual(await markTexts(), ["Alpha sentence one", "Alpha sentence two"]);

    await page.click('.bilingualToggle button[data-mode="bilingual"]');
    await page.waitForFunction(
      () => document.querySelectorAll('article .trBlock[data-non-source="1"][data-state="ready"]').length >= 3,
    );

    // 5. Review Focus #1: Selection wholly inside .trBlock must NOT open #pop; cross-boundary clips to source
    await page.evaluate(() => {
      const tr = document.querySelector('article .trBlock[data-non-source="1"]');
      const r = document.createRange();
      r.selectNodeContents(tr);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.querySelector("article").dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    });
    await delay(120);
    assert.equal(await page.locator("#pop").count(), 0, "Selection inside .trBlock must not open #pop");

    await page.evaluate(() => {
      const p1 = document.querySelector("article p");
      const tr = document.querySelector('article .trBlock[data-non-source="1"]');
      const w1 = document.createTreeWalker(p1, NodeFilter.SHOW_TEXT);
      let lastText = null;
      while (w1.nextNode()) lastText = w1.currentNode;
      const w2 = document.createTreeWalker(tr, NodeFilter.SHOW_TEXT);
      w2.nextNode();
      const r = document.createRange();
      r.setStart(lastText, 0);
      r.setEnd(w2.currentNode, Math.min(3, w2.currentNode.length));
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.querySelector("article").dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    });
    await page.waitForSelector("#pop .popTranslateBtn");
    await page.locator("#pop .swatches").getByRole("button", { name: "注释" }).click();
    await page.waitForSelector("#editor blockquote");
    const clippedQuote = await page.locator("#editor blockquote").innerText();
    assert.equal(clippedQuote.includes("【译】"), false, "Cross-boundary anchor must clip translation text out");
    assert.ok(clippedQuote.includes("is clear."), `Unexpected clipped quote: ${clippedQuote}`);
    await page.locator("#panel .closeBtn").click();

    // 6. Review Focus #3: Rapid chapter switch while slow request is in flight must not misplace translations
    mock.state.mode = "slow";
    await page.locator("footer button", { hasText: "下一章" }).click();
    await page.waitForFunction(() => document.querySelector("article")?.textContent?.includes("Beta chapter"));
    await delay(180);
    await page.locator("footer button", { hasText: "上一章" }).click();
    await page.waitForFunction(() => document.querySelector("article")?.textContent?.includes("Alpha sentence"));
    await delay(1600);
    const ch1TrTexts = await page.evaluate(() =>
      [...document.querySelectorAll('article .trBlock[data-non-source="1"]')].map((e) => e.textContent),
    );
    assert.ok(ch1TrTexts.every((t) => !t.includes("Beta")), `Stale Ch2 translation leaked into Ch1: ${ch1TrTexts}`);

    // 7. Review Focus #4: Verify study-portable-2 strips translation_cache, plugin_storage, local-secrets and stays v2
    const portable = await call({ op: "portable", includeOriginals: false });
    const zipBytes = fs.readFileSync(portable.path);
    assert.equal(zipBytes.includes(Buffer.from(secretKey)), false, "Portable ZIP leaked api_key");
    const py = process.env.ISM_TEST_PYTHON || "python";
    const zipCheck = cp.spawnSync(
      py,
      [
        "-c",
        `import sys, zipfile, tempfile, sqlite3, pathlib
with zipfile.ZipFile(sys.argv[1]) as z:
    names = z.namelist()
    assert not any("local-secrets" in n for n in names), names
    with tempfile.TemporaryDirectory() as d:
        dbp = pathlib.Path(d) / "ismism.db"
        dbp.write_bytes(z.read("profile/data/ismism.db"))
        c = sqlite3.connect(dbp)
        try:
            assert c.execute("pragma user_version").fetchone()[0] == 2
            tables = {r[0] for r in c.execute("select name from sqlite_master where type='table'")}
            assert "translation_cache" not in tables, tables
            assert "plugin_storage" not in tables, tables
        finally:
            c.close()`,
        portable.path,
      ],
      { encoding: "utf8" },
    );
    assert.equal(zipCheck.status, 0, "Portable schema check failed: " + zipCheck.stderr);

    // 8. Offline cache hit: stop mock server completely, toggle 原文 -> 双语 -> must render cached blocks offline
    await mock.close();
    await page.click('.bilingualToggle button[data-mode="source"]');
    assert.equal(await page.locator('article .trBlock[data-non-source="1"]').count(), 0);
    await page.click('.bilingualToggle button[data-mode="bilingual"]');
    await page.waitForFunction(
      () => document.querySelectorAll('article .trBlock[data-non-source="1"][data-state="ready"]').length >= 3,
    );

    // 9. Review Focus #5: Upstream error + non-blocking poll + inline retry
    const mock2 = await startMockOpenAI();
    try {
      const cat = await call({ op: "catalog" });
      const ch2Id = cat.books.find((b) => b.slug === bookId).chapters[1].id;
      await pluginCall({ op: "translate_cache_clear", chapter_id: ch2Id });
      await pluginCall({ op: "translate_config_set", base_url: mock2.url });
      mock2.state.mode = "error500";
      await page.locator("footer button", { hasText: "下一章" }).click();
      await page.waitForSelector('article .trBlock[data-state="error"] .trRetryBtn');
      const pollRes = await call({ op: "poll", since: 0 });
      assert.ok(typeof pollRes.cursor === "number", "Core study IPC poll must stay responsive");
      mock2.state.mode = "ok";
      await page.locator('article .trBlock[data-state="error"] .trRetryBtn').first().click();
      await page.waitForFunction(
        () => document.querySelectorAll('article .trBlock[data-state="ready"]').length >= 1,
      );

      // 10. 1.1a on PDF: import sample PDF, confirm NO bilingual toggle, confirm selection translation + save-to-note
      await page.locator(".logo").click();
      await page.waitForSelector(".importBtn");
      await page.click(".importBtn");
      await page.setInputFiles("#files", samplePdf());
      await page.click("#doImport");
      await page.waitForSelector("#confirmPdfImport");
      await Promise.all([page.waitForEvent("load"), page.click("#confirmPdfImport")]);
      await page.waitForSelector(".libBook", { timeout: 20000 });
      await page.locator(".libBook", { hasText: "Offline PDF" }).locator(".primary").click();
      await page.waitForSelector(".pdfText span");
      assert.equal(
        await page.locator(".bilingualToggle").count(),
        0,
        "PDF chapters must not render inline bilingual toggle",
      );
      await selectSubstring(page, ".pdfText", "Portable PDF sample");
      await page.waitForSelector("#pop .popTranslateBtn");
      await page.click("#pop .popTranslateBtn");
      await page.waitForSelector("#pop .popTranslateText");
      assert.equal(await page.locator("#pop .popTranslateText").innerText(), "【译】Portable PDF sample");
      await page.locator("#pop .popTranslateActions").getByRole("button", { name: "存为注释" }).click();
      await page.waitForSelector("#editor #text");
      assert.equal(await page.locator("#editor #text").inputValue(), "【译】Portable PDF sample");
      await page.locator("#editor button.pill").click();
      await page.waitForSelector(".pdfText mark");

      // 11. Settings cache stats & clear, plus delete_book cascade cleanup
      const statsBefore = await pluginCall({ op: "translate_cache_stats" });
      assert.ok(statsBefore.total_entries >= 4, `Expected cached translations, got ${statsBefore.total_entries}`);
      await page.locator('[aria-label="设置与备份"]').click();
      await page.waitForSelector(".trCacheStats");
      await page.getByRole("button", { name: "清空全部译文缓存" }).click();
      await page.locator("#confirmDialog button.danger, #confirmDialog button.pill").first().click();
      await page.waitForFunction(() =>
        (document.querySelector(".trCacheStats")?.textContent || "").includes("0 段"),
      );
      await page.locator("#panel .closeBtn").click();

      // Re-populate bookId cache then delete_book and verify cascade deletion
      await page.locator(".logo").click();
      await page.waitForSelector(".libBook");
      await page.locator(".libBook", { hasText: "Bilingual Test Book" }).locator(".primary").click();
      await page.waitForFunction(
        () => document.querySelectorAll('article .trBlock[data-non-source="1"][data-state="ready"]').length >= 2,
      );
      const statsMid = await pluginCall({ op: "translate_cache_stats" });
      assert.ok(statsMid.total_entries >= 2);
      await call({ op: "delete_book", id: bookId, previous: "tr-test-v1" });
      const statsFinal = await pluginCall({ op: "translate_cache_stats" });
      assert.equal(statsFinal.total_entries, 0, "delete_book must cascade-delete translation_cache");
    } finally {
      await mock2.close();
    }

    console.log("Desktop 1.1a & 1.1b translation, bilingual, cache, PDF and secret-isolation E2E passed");
  } finally {
    await mock.close().catch(() => {});
  }
}

module.exports = { runTranslationSuite };
