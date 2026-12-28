const assert = require("node:assert/strict");
const { zipSync, strToU8 } = require("../node_modules/fflate");

function epubFixture(version, missing = false) {
  const bookName = `EPUB ${version} 兼容验收`;
  const xml = (body) => `<html xmlns="http://www.w3.org/1999/xhtml"
    xmlns:epub="http://www.idpf.org/2007/ops"><head><title>测试</title><style>.excerpt {text-align:center}</style></head><body>${body}</body></html>`;
  const pause = "<p>这是用于检查阅读位置和滚动的测试段落。</p>".repeat(50);
  const entries = {
    "mimetype": "application/epub+zip",
    "META-INF/container.xml": '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
    "OPS/book.opf": `<package version="${version}.0"><metadata><title>${bookName}</title></metadata>
      <manifest>
        <item id="first" href="first.xhtml" media-type="application/xhtml+xml"/>
        <item id="second" href="second.xhtml" media-type="application/xhtml+xml"/>
        <item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
        ${version === 3
          ? '<item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
          : '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'}
      </manifest>
      <spine toc="toc"><itemref idref="first"/><itemref idref="second"/><itemref idref="first"/></spine>
    </package>`,
    "OPS/first.xhtml": xml(`<h1 id="start">正文一</h1>${pause}<h2 id="附节">附节精准定位</h2>
      <p id="ref">跨文档脚注<a href="notes.xhtml#note">读脚注</a></p><p id="quote" class="excerpt" style="text-indent:1em">双端迁移的唯一摘录</p>
      <p><a href="notes.xhtml#gone">失效的脚注</a></p>
      <figure><img src="image.png" alt="测试插图"/><img src="missing.png"/><figcaption>缺图图注</figcaption></figure>
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="image.png"/></svg>
      <table><caption>对照表</caption><tbody><tr><td colspan="2">表格正文</td></tr></tbody></table>
      <pre>诗歌第一行
诗歌第二行</pre>${pause}`),
    "OPS/notes.xhtml": xml('<aside id="note">脚注正文 <a href="first.xhtml#ref">返回引用</a></aside>'),
  };
  if (!missing) entries["OPS/second.xhtml"] = xml("<h1>正文二</h1><p>阅读顺序</p>");
  if (version === 3) {
    entries["OPS/nav.xhtml"] = xml(`<nav epub:type="toc"><ol><li><a href="second.xhtml">正文二</a></li>
      <li><a href="first.xhtml#start">正文一</a><ol><li><a href="first.xhtml#%E9%99%84%E8%8A%82">附节定位</a></li></ol></li></ol></nav>`);
  } else {
    entries["OPS/toc.ncx"] = `<ncx><navMap>
      <navPoint><navLabel><text>正文二</text></navLabel><content src="second.xhtml"/></navPoint>
      <navPoint><navLabel><text>正文一</text></navLabel><content src="first.xhtml#start"/>
        <navPoint><navLabel><text>附节定位</text></navLabel><content src="first.xhtml#%E9%99%84%E8%8A%82"/></navPoint>
      </navPoint></navMap></ncx>`;
  }
  return { name: `compat-${version}.epub`, mimeType: "application/epub+zip",
    buffer: Buffer.from(zipSync({
      ...Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, strToU8(value)])),
      "OPS/image.png": Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=", "base64"),
    }, { mtime: new Date(2020, 0, 1) })) };
}

// ZIP timestamps are fixed so the two processes can recreate identical EPUB bytes.
function checkOriginals(file, included) {
  const expected = require("node:crypto").createHash("sha256").update(epubFixture(3).buffer).digest("hex");
  require("node:child_process").execFileSync(process.env.ISM_TEST_PYTHON || "python", [require("node:path").join(__dirname, "check-epub-originals.py"), file, included ? expected : ""], { windowsHide: true });
}

async function verifyEpubReader(page) {
  const open = async (file) => {
    await page.locator(".importBtn").click();
    await page.setInputFiles("#files", file);
    await page.locator("#doImport").click();
  };
  const panel = page.locator("#panel");
  const pane = page.locator(".pane[data-side='0']");
  const atAnchor = (anchor) => page.waitForFunction((anchor) => {
    const pane = document.querySelector('.pane[data-side="0"]');
    const el = pane && Array.from(pane.querySelectorAll("[data-epub-anchor]")).find((node) => node.dataset.epubAnchor === anchor);
    return el && Math.abs(el.getBoundingClientRect().top - pane.getBoundingClientRect().top) < 5;
  }, anchor);
  const existing = await page.locator(".libBook").count();
  await open(epubFixture(3, true));
  await panel.getByText(/EPUB 缺少正文文档/).waitFor();
  assert.equal(await page.locator(".libBook").count(), existing);
  await page.keyboard.press("Escape");
  for (const version of [2, 3]) {
    await open(epubFixture(version));
    await panel.getByText(/图片无法显示/).waitFor();
    await panel.getByText(/2 个正文文档/).waitFor();
    assert.equal(await page.locator(".libBook").count(), existing + version - 2);
    if(version===3)await panel.getByLabel("在本机留存原件").check();
    await panel.getByRole("button", { name: "确认导入" }).click();
    const card = page.locator(".libBook").filter({ hasText: `EPUB ${version} 兼容验收` });
    await card.waitFor();
    await page.keyboard.press("Escape");
    await card.locator(".book").click();
    await panel.getByLabel("保留原书排版").check();
    const toc = panel.locator(".epub-toc");
    const summary = toc.locator("summary");
    if (await summary.count()) {
      await summary.focus();
      await summary.press("Space");
    } else await toc.getByRole("button", { name: "展开或收起" }).click();
    await toc.getByText("附节定位").click();
    await atAnchor("附节");
    assert.equal(await pane.locator("article img[data-epub-image]").count(), 2);
    assert.equal(await pane.getByText("失效的脚注").getAttribute("href"), null);
    const image = pane.getByAltText("测试插图");
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('img[alt="测试插图"]')?.naturalWidth === 1);
    await pane.getByText("读脚注").click();
    await pane.getByText("脚注正文").waitFor();
    assert.equal(await pane.getByRole("button", { name: /下一章/ }).count(), 0);
    await pane.getByText("返回引用").click();
    await atAnchor("ref");
    await pane.getByText("对照表").waitFor();
    assert.match(await pane.locator("pre").textContent(), /第一行\s+诗歌第二行/);
    assert.equal(await pane.locator('[data-epub-anchor="quote"]').evaluate(el=>el.style.textAlign),"center");
    await pane.locator('[data-epub-anchor="quote"]').dblclick();
    await page.locator('#pop button:text("注释")').click();
    await page.locator("#text").fill(`EPUB ${version} 批注迁移`);
    await page.locator("#editor .pill").click();
    await pane.locator('[data-epub-anchor="quote"] mark').waitFor();
    await pane.getByRole("button", { name: /下一章/ }).click();
    await pane.getByRole("heading", { name: "正文二" }).waitFor();
    await page.locator(".logo").click();
    await card.waitFor();
    if(version===3){
      await card.locator(".book").click();
      await panel.getByText("管理图书",{exact:true}).click();
      await panel.getByLabel("原位升级 EPUB").setInputFiles(epubFixture(3));
      await panel.getByText(/批注 1 · 待重新关联 0/).waitFor();
      await Promise.all([page.waitForEvent("load"), panel.getByRole("button",{name:"确认更新"}).click()]);
      await card.waitFor();
      await page.keyboard.press("Escape");
      await card.locator(".book").click();
      await panel.locator(".epub-toc").getByText("正文一").click();
      await pane.locator('[data-epub-anchor="quote"] mark').waitFor();
      await pane.getByRole("button", { name: /下一章/ }).click();
      await pane.getByRole("heading", { name: "正文二" }).waitFor();
      await page.locator(".logo").click();
      await card.waitFor();
    }
  }
}

async function verifyRestoredEpub(page, db) {
  checkOriginals(db, process.env.STUDY_EPUB_ORIGINALS === "1");
  const pane = page.locator(".pane[data-side='0']");
  for (const version of [2, 3]) {
    const card = page.locator(".libBook").filter({ hasText: `EPUB ${version} 兼容验收` });
    await card.locator(".primary").filter({ hasText: "继续阅读" }).click();
    await pane.getByRole("heading", { name: "正文二" }).waitFor();
    await page.locator(".logo").click();
    await card.locator(".book").click();
    const toc = page.locator("#panel .epub-toc");
    await toc.getByText("正文一").click();
    await pane.locator('[data-epub-anchor="quote"] mark').waitFor();
    await pane.getByAltText("测试插图").scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('img[alt="测试插图"]')?.naturalWidth === 1);
    await pane.getByText("读脚注").click();
    await pane.getByText("脚注正文").waitFor();
    await pane.getByText("返回引用").click();
    await pane.locator('[data-epub-anchor="ref"]').waitFor();
    await page.locator(".search").click();
    await page.locator("#find").fill("双端迁移的唯一摘录");
    await page.locator("#matches .match[data-hit]").first().waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".logo").click();
  }
}

module.exports = { verifyEpubReader, verifyRestoredEpub, epubFixture, checkOriginals };
