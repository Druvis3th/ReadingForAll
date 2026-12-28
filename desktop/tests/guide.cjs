const assert = require("node:assert/strict");

module.exports = async function checkGuide(page) {
  const guide = page.locator(".libraryGuide");
  await guide.locator("p").first().waitFor();
  assert.match(await guide.innerText(), /替换目标端的书库和知识库/);
  await guide.locator("summary").press("Enter");
  await page.waitForFunction(() => localStorage.getItem("libraryGuideSeen") === "1");
  await page.reload();
  await guide.waitFor();
  assert.equal(await guide.evaluate(el => el.open), false);
  await guide.locator("summary").press("Space");
  await guide.locator("p").first().waitFor();
  await page.locator(".importBtn").press("Enter");
  await page.getByLabel("选择书稿").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#panel[open]").waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement.matches(".importBtn"));
  console.log("Library guide and keyboard focus passed");
};
