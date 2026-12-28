const assert = require("node:assert/strict");

module.exports = async function verifyReading(page) {
  page.setDefaultTimeout(8000);
  const panel = page.locator("#panel");
  async function link(title) {
    await panel.getByRole("button",{name:"关联目标"}).click();
    await page.getByRole("option").filter({hasText:title}).click();
    await panel.getByRole("button", { name: "添加关联" }).click();
  }
  async function follow(saved, title, text) {
    await saved.getByRole("button", { name: "打开", exact: true }).click();
    await page.locator(".prose + .actions button").filter({ hasText: title }).first().click();
    const target = page.locator(".card").filter({ has: page.locator(".prose", { hasText: text }) });
    await target.getByRole("button", { name: "定位", exact: true }).first().click();
  }
  for (const [ext, mimeType, format] of [
    ["txt", "text/plain", (h, p) => h + "\n" + p],
    ["md", "text/markdown", (h, p) => "# " + h + "\n\n" + p],
    ["html", "text/html", (h, p) => "<h1>" + h + "</h1><p>" + p + "</p>"],
  ]) {
    const title = "海岸手记" + ext;
    const phrase = "灯塔夜航" + ext;
    const note = "航线批注" + ext;
    const source = [format("第一章 出港", "潮水正在上涨。"),
                    format("第二章 夜色", phrase + "，看见归船。")].join("\n\n");
    await page.click(".importBtn");
    await page.setInputFiles("#files", { name: title + "." + ext, mimeType, buffer: Buffer.from(source) });
    await page.fill("#metaname", title);
    await page.click("#doImport");
    const card = page.locator(".libBook").filter({ hasText: title });
    await card.waitFor();
    await page.keyboard.press("Escape");
    await card.locator(".book").click();
    const chapters = panel.locator(".row a");
    await chapters.first().waitFor();
    assert.deepEqual(await chapters.allTextContents(), ["第一章 出港", "第二章 夜色"]);
    await panel.locator(".actions .pill").focus();
    for (let i = 0; i < 5 && !(await chapters.first().evaluate(el => el.matches(":focus"))); i++)
      await page.keyboard.press("Tab");
    assert(await chapters.first().evaluate(el => el.matches(":focus")), "目录首章应可通过 Tab 到达");
    await page.keyboard.press("Enter");
    await page.locator("article").getByText("潮水正在上涨。").waitFor();
    await page.click(".search");
    await page.fill("#find", phrase);
    await page.locator("#matches .match").filter({ hasText: phrase }).first().click();
    const paragraph = page.locator("article p").filter({ hasText: phrase });
    await paragraph.dblclick();
    await page.click('#pop button:text("注释")');
    await page.fill("#text", note);
    await page.fill("#editor #title", "航标" + ext);
    if (ext === "html") await link("航标txt");
    await page.click("#editor .pill");
    const mark = paragraph.locator("mark").first();
    await mark.waitFor();
    const selection = await mark.textContent();
    assert(selection.trim());
    await page.click(".logo");
    await card.waitFor();
    await page.reload();
    await card.locator(".book").click();
    await panel.getByRole("button", { name: "继续阅读" }).click();
    await mark.waitFor();
    assert.equal(await mark.textContent(), selection);
    const saved = page.locator(".annotations .card").filter({ hasText: note });
    await saved.waitFor();
    if (ext === "html") {
      await follow(saved, "航标txt", "航线批注txt");
      await page.locator("article p").filter({ hasText: "灯塔夜航txt" }).locator("mark").first().waitFor();
      console.log("HTML to TXT annotation navigation passed");
    }
    await page.click(".logo");
    console.log(ext, "TOC, search, note and resume passed");
  }
  page.setDefaultTimeout(20000);
  async function preview(file) {
    await page.click(".importBtn");
    await page.setInputFiles("#files",file);
    await page.click("#doImport");
  }
  await preview(require("./epub-compat.cjs").epubFixture(3));
  await panel.getByRole("button",{name:"确认导入"}).click();
  const epub = page.locator(".libBook").filter({hasText:"EPUB 3 兼容验收"});
  await epub.waitFor();
  await page.keyboard.press("Escape");
  await epub.locator(".book").click();
  await panel.locator(".epub-toc").getByText("正文一").click();
  const quote = page.locator('[data-epub-anchor="quote"]');
  await quote.waitFor();
  await page.click(".search");
  await page.fill("#find","双端迁移的唯一摘录");
  await page.locator("#matches .match[data-hit]").first().waitFor();
  await page.keyboard.press("Shift+Enter");
  await page.getByLabel("笔记标题").fill("航标EPUB");
  await page.fill("#text","跨格式摘录");
  await page.click("#editor .pill");
  await quote.locator("mark").first().waitFor();
  await page.click(".logo");
  await epub.waitFor();
  await page.reload();
  await epub.locator(".book").click();
  await panel.getByRole("button",{name:"继续阅读"}).click();
  await quote.locator("mark").first().waitFor();
  await page.click(".search");
  await page.fill("#find","双端迁移的唯一摘录");
  await page.locator("#matches .match[data-hit]").first().click();
  await quote.waitFor();
  await page.click(".logo");
  await preview(require("./pdf-compat.cjs").sample());
  await Promise.all([page.waitForEvent("load"),page.click("#confirmPdfImport")]);
  await page.locator(".libBook").first().waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.fill("#find","Portable PDF sample");
  await page.locator("#matches .match[data-hit]").first().waitFor();
  await page.keyboard.press("Shift+Enter");
  await page.fill("#text","航线图纸");
  await link("航标EPUB");
  await page.click("#editor .pill");
  await page.locator(".pdfText mark").first().waitFor();
  await page.reload();
  await follow(page.locator(".annotations .card").filter({hasText:"航线图纸"}),"航标EPUB","跨格式摘录");
  await quote.locator("mark").first().waitFor();
  console.log("EPUB resume, search and PDF to EPUB annotation navigation passed");
};
