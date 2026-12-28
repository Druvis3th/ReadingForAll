const assert = require("node:assert/strict");
const { runWeb } = require("../../app/web-fixture.cjs");

const PNG_1X1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const SAMPLE_HTML = `<!doctype html><html><head><title>工程实践指南</title></head><body>
<aside><h2 class="brand-title">Side Brand</h2><nav><a href="#c1">一</a></nav></aside>
<main>
  <section class="hero"><h1>工程实践指南（完整版）</h1><p>导览说明正文。</p></section>
  <div id="search-empty">未找到匹配内容</div>
  <article class="chapter" id="c1">
    <header class="chapter-header"><span class="badge">01</span><h2 class="chapter-title">什么是智能体工程？</h2></header>
    <div class="prose">
      <h2>什么是智能体工程？</h2>
      <p>第一段正文。</p>
      <h2>核心原理</h2>
      <p>二级小节不能单开一章。<img src="${PNG_1X1}" alt="demo"></p>
      <h3>细节补充</h3>
      <p>三级小节保留在章内。</p>
    </div>
  </article>
  <article class="chapter" id="c2">
    <header class="chapter-header"><span class="badge">02</span><h2 class="chapter-title">红绿测试驱动（TDD）</h2></header>
    <div class="prose">
      <h2>红绿测试驱动</h2>
      <p>先写测试后写实现。</p>
      <h2>实践清单</h2>
      <p>保持小步快跑。</p>
    </div>
  </article>
</main></body></html>`;

runWeb(async (browser, base) => {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));

  await p.goto(base + "/#chap-manifesto-01");
  await p.waitForSelector(".inlineTabs > div");

  // 1. In-place chapter switch within the same book does NOT open a new tab
  assert.equal(await p.locator(".inlineTabs > div").count(), 1, "initial tab count = 1");
  assert.equal(await p.locator(".inlineTabs > div.here").getAttribute("data-tab"), "chap-manifesto-01");

  const tocLinks = p.locator(".toc .treeRow a");
  const secondHref = await tocLinks.nth(1).getAttribute("href");
  const secondId = secondHref.slice(1);
  await tocLinks.nth(1).click();
  await p.waitForFunction((k) => document.querySelector(".pane")?.dataset.key === k, secondId);
  assert.equal(await p.locator(".inlineTabs > div").count(), 1, "clicking another chapter replaces in-place");
  assert.equal(await p.locator(".inlineTabs > div.here").getAttribute("data-tab"), secondId);

  // Next chapter button also replaces in-place
  await p.locator("footer button", { hasText: "下一章" }).click();
  await p.waitForFunction((k) => document.querySelector(".pane")?.dataset.key !== k, secondId);
  const thirdId = await p.locator(".pane").getAttribute("data-key");
  assert.equal(await p.locator(".inlineTabs > div").count(), 1, "next chapter replaces in-place");
  assert.equal(await p.locator(".inlineTabs > div.here").getAttribute("data-tab"), thirdId);

  // 2. Clicking '+' button duplicates the current page into a second tab
  await p.locator(".inlineTabs .addTab").click();
  await p.waitForFunction(() => document.querySelectorAll(".inlineTabs > div").length === 2);
  const tabKeysAfterAdd = await p.locator(".inlineTabs > div").evaluateAll((els) => els.map((e) => e.dataset.tab));
  assert.deepEqual(tabKeysAfterAdd, [thirdId, thirdId], "+ button duplicates current page");
  assert.equal(await p.locator(".inlineTabs > div.here").getAttribute("data-index"), "1");

  // Navigating in tab #2 leaves tab #1 untouched
  await tocLinks.nth(0).click();
  await p.waitForFunction(() => document.querySelector(".pane")?.dataset.key === "chap-manifesto-01");
  const tabKeysAfterNav = await p.locator(".inlineTabs > div").evaluateAll((els) => els.map((e) => e.dataset.tab));
  assert.deepEqual(tabKeysAfterNav, [thirdId, "chap-manifesto-01"]);

  // 3. Pinned tab stays intact when clicking another chapter (opens adjacent new tab)
  const firstTab = p.locator(".inlineTabs > div").nth(0);
  await firstTab.locator("a").click();
  await p.waitForFunction((k) => document.querySelector(".pane")?.dataset.key === k, thirdId);
  const titleW = await firstTab.locator("a").evaluate((el) => Math.round(el.getBoundingClientRect().width));
  assert.ok(titleW >= 140, "active tab title has enough room for 8-10+ CJK chars: " + titleW);
  await firstTab.hover();
  await firstTab.locator('button[title="固定"]').click();
  await p.waitForSelector('.inlineTabs > div button[title="取消固定"]');
  await tocLinks.nth(1).click();
  await p.waitForFunction((k) => document.querySelector(".pane")?.dataset.key === k, secondId);
  const tabKeysAfterPinned = await p.locator(".inlineTabs > div").evaluateAll((els) => els.map((e) => e.dataset.tab));
  assert.deepEqual(tabKeysAfterPinned, [thirdId, secondId, "chap-manifesto-01"]);

  // 4. Ctrl+Click in TOC opens a new tab explicitly
  await tocLinks.nth(0).click({ modifiers: ["Control"] });
  await p.waitForFunction(() => document.querySelectorAll(".inlineTabs > div").length === 4);

  // 4b. Equal tab widths regardless of title length + sticky '+' stays visible on overflow
  const widths4 = await p.locator(".inlineTabs > div").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
  assert.ok(Math.max(...widths4) - Math.min(...widths4) <= 2, "tabs share equal width: " + JSON.stringify(widths4));

  // Open enough tabs to force compression + horizontal overflow
  for (let i = 0; i < 10; i++) {
    await p.locator(".inlineTabs .addTab").click();
  }
  await p.waitForFunction(() => document.querySelectorAll(".inlineTabs > div").length === 14);
  const overflowCheck = await p.evaluate(() => {
    const bar = document.querySelector(".inlineTabs");
    const add = bar.querySelector(".addTab");
    const barRect = bar.getBoundingClientRect();
    const addRect = add.getBoundingClientRect();
    const widths = [...bar.querySelectorAll(":scope > div")].map((e) => Math.round(e.getBoundingClientRect().width));
    return {
      overflowing: bar.scrollWidth > bar.clientWidth + 1,
      addVisible: addRect.right <= barRect.right + 2 && addRect.left >= barRect.left - 1,
      minW: Math.min(...widths),
      maxW: Math.max(...widths),
    };
  });
  assert.equal(overflowCheck.overflowing, true, "14 tabs overflow inlineTabs");
  assert.equal(overflowCheck.addVisible, true, "sticky '+' stays visible inside right edge when overflowing");
  assert.ok(overflowCheck.minW >= 70 && overflowCheck.maxW - overflowCheck.minW <= 2, "compressed tabs keep equal width >= 72px: " + JSON.stringify(overflowCheck));

  // Close extra tabs back to 3
  for (let i = 0; i < 11; i++) {
    await p.locator(".inlineTabs > div.here .tabClose").click({ force: true });
  }
  await p.waitForFunction(() => document.querySelectorAll(".inlineTabs > div").length === 3);

  // 4c. Right sidebar: single '时间轴' entry (no duplicate '时间' button inside 图层)
  assert.equal(await p.locator('.annotations .modes button', { hasText: /^时间轴$/ }).count(), 1, "top mode bar keeps 时间轴");
  await p.locator('.annotations .modes button', { hasText: /^图层$/ }).click();
  await p.waitForSelector(".annotations .layerRows");
  assert.equal(await p.locator(".annotations button", { hasText: /^时间$/ }).count(), 0, "duplicate 时间 button removed from 图层 tab");
  await p.locator('.annotations .modes button', { hasText: /^(本章|本页)$/ }).click();
  await p.waitForSelector(".annotations .sidebarFilter");

  // 4d. Right sidebar: highlight appears immediately, filterable, convertible to note, deletable
  await p.evaluate(async () => {
    const art = document.querySelector(".pane article p");
    const txt = art?.textContent || "";
    const quote = txt.trim().slice(0, 8);
    await persist({
      ...draft({ chapter: current.id, book: bookFor(current.id).name, chapterTitle: current.title, quote, start: document.querySelector(".pane article").textContent.indexOf(quote), prefix: "", suffix: "" }, "note"),
      id: "test-ink-1",
      markType: "highlight",
      color: 1,
    });
  });
  await p.waitForSelector('.annotations .card.inkCard[data-id="test-ink-1"]');
  const inkCardCheck = await p.evaluate(() => {
    const c = document.querySelector('.annotations .card.inkCard[data-id="test-ink-1"]');
    const cs = getComputedStyle(c);
    const activeFilter = document.querySelector(".annotations .sidebarFilter button.active");
    return {
      btns: [...c.querySelectorAll("button")].map((b) => b.textContent.trim()),
      borderLeftWidth: cs.borderLeftWidth,
      boxShadow: cs.boxShadow,
      activeBg: activeFilter ? getComputedStyle(activeFilter).backgroundColor : "",
    };
  });
  assert.deepEqual(inkCardCheck.btns, ["转为注释", "删除"], "inkCard omits redundant 定位 button");
  assert.equal(inkCardCheck.borderLeftWidth, "1px", "inkCard has no thick left color stripe");
  assert.equal(inkCardCheck.boxShadow, "none", "inkCard is flat without shadow");
  assert.notEqual(inkCardCheck.activeBg, "rgba(0, 0, 0, 0)", "active filter button shows highlight background");
  await p.locator(".annotations .sidebarFilter button", { hasText: /^高亮 / }).click();
  assert.equal(await p.locator('.annotations .card.inkCard[data-id="test-ink-1"]').count(), 1, "highlight filter shows inkCard");
  await p.locator(".annotations .sidebarFilter button", { hasText: /^注释 / }).click();
  assert.equal(await p.locator('.annotations .card.inkCard[data-id="test-ink-1"]').count(), 0, "note filter hides pure highlight");
  await p.locator(".annotations .sidebarFilter button", { hasText: /^全部 / }).click();
  await p.waitForSelector('.annotations .card.inkCard[data-id="test-ink-1"]');

  // Convert highlight to note
  await p.locator('.annotations .card.inkCard[data-id="test-ink-1"] button', { hasText: "转为注释" }).click();
  await p.waitForSelector("#editor");
  await p.fill("#editor #text", "转为注释测试正文");
  await p.locator("#editor .pill").click();
  await p.waitForSelector('.annotations .card:not(.inkCard)[data-id="test-ink-1"]');

  // Add second highlight and delete from sidebar
  await p.evaluate(async () => {
    const art = document.querySelector(".pane article");
    const quote = art.textContent.trim().slice(10, 18);
    await persist({
      ...draft({ chapter: current.id, book: bookFor(current.id).name, chapterTitle: current.title, quote, start: art.textContent.indexOf(quote), prefix: "", suffix: "" }, "note"),
      id: "test-ink-2",
      markType: "highlight",
      color: 2,
    });
  });
  await p.waitForSelector('.annotations .card.inkCard[data-id="test-ink-2"]');
  await p.locator('.annotations .card.inkCard[data-id="test-ink-2"] button', { hasText: "删除" }).click();
  await p.waitForFunction(() => !document.querySelector('.annotations .card[data-id="test-ink-2"]'));

  // 5. HTML semantic import via Web UI
  await p.locator('button[title="返回书架"]').click();
  await p.waitForSelector(".importBtn");
  await p.locator(".importBtn").click();
  await p.waitForSelector("#files");
  await p.setInputFiles("#files", {
    name: "guide.html",
    mimeType: "text/html",
    buffer: Buffer.from(SAMPLE_HTML, "utf8"),
  });
  await p.locator("#doImport").click();
  await p.waitForFunction(() => books.some((b) => b.name === "工程实践指南"));
  await p.waitForSelector("#panel[open]");
  await p.locator("#panel .pill").click();
  await p.waitForSelector(".pane article");

  // Should have exactly 3 chapters (1 intro + 2 articles), NOT split by inner h2s
  const bookDetails = await p.evaluate(() => {
    const b = books.find((x) => x.name === "工程实践指南");
    return { count: b?.chapters.length, titles: b?.chapters.map((c) => c.title) };
  });
  assert.deepEqual(bookDetails, {
    count: 3,
    titles: ["工程实践指南（完整版）", "什么是智能体工程？", "红绿测试驱动（TDD）"],
  });

  // Open chapter 2 and verify inline image + inner h2 preserved + duplicate leading h2 removed
  const ch2Id = await p.evaluate(() => books.find((x) => x.name === "工程实践指南").chapters[1].id);
  await p.evaluate((id) => navigate(id), ch2Id);
  await p.waitForFunction((id) => document.querySelector(".pane")?.dataset.key === id, ch2Id);
  const ch2Check = await p.evaluate(() => {
    const art = document.querySelector(".pane article");
    return {
      h2s: [...art.querySelectorAll("h2")].map((h) => h.textContent.trim()),
      h3s: [...art.querySelectorAll("h3")].map((h) => h.textContent.trim()),
      imgs: [...art.querySelectorAll("img")].map((i) => i.src.slice(0, 22)),
    };
  });
  assert.deepEqual(ch2Check.h2s, ["核心原理"]);
  assert.deepEqual(ch2Check.h3s, ["细节补充"]);
  assert.deepEqual(ch2Check.imgs, ["data:image/png;base64,"]);

  // 6. singleChapter option imports whole HTML as 1 chapter
  await p.locator('button[title="返回书架"]').click();
  await p.waitForSelector(".importBtn");
  await p.locator(".importBtn").click();
  await p.waitForSelector("#singleChapter");
  await p.check("#singleChapter");
  await p.setInputFiles("#files", {
    name: "guide-single.html",
    mimeType: "text/html",
    buffer: Buffer.from(SAMPLE_HTML + "\n<!-- single -->", "utf8"),
  });
  await p.fill("#metaname", "单章测试书");
  await p.locator("#doImport").click();
  await p.waitForFunction(() => document.body.textContent.includes("单章测试书"));
  const singleCount = await p.evaluate(() => books.find((x) => x.name === "单章测试书")?.chapters.length);
  assert.equal(singleCount, 1, "singleChapter checkbox keeps HTML as 1 chapter");

  assert.deepEqual(errors, [], "no page errors");
  await ctx.close();
  console.log("PASS tabs-and-html web E2E (in-place tabs, + duplicate, pin, Ctrl+click, HTML semantic split & singleChapter)");
}).catch((e) => {
  console.error(e && e.stack || e);
  process.exitCode = 1;
});
