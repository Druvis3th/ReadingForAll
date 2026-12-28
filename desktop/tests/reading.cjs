const assert = require("node:assert/strict");

module.exports = async function verifyReading(page) {
  page.setDefaultTimeout(8000);
  const panel = page.locator("#panel");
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
    if (ext === "html") {
      await panel.locator('#dest + .picker, button[aria-label="关联目标"]').click();
      await page.getByRole("option", { name: /航标txt/ }).click();
      await panel.getByRole("button", { name: "添加关联" }).click();
    }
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
      await saved.getByRole("button", { name: "打开", exact: true }).click();
      await page.locator(".prose + .actions button").filter({ hasText: "航标txt" }).first().click();
      const target = page.locator(".card").filter({ has: page.locator(".prose", { hasText: "航线批注txt" }) });
      await target.getByRole("button", { name: "定位", exact: true }).first().click();
      await page.locator("article p").filter({ hasText: "灯塔夜航txt" }).locator("mark").first().waitFor();
      console.log("HTML to TXT annotation navigation passed");
    }
    await page.click(".logo");
    console.log(ext, "TOC, search, note and resume passed");
  }
};
