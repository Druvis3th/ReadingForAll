const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

// The caller provides the backup directory of its isolated library.
async function checkBackups(page, folder, desktop) {
  const panel = page.locator("#panel");
  const open = () => page.locator('[aria-label="设置与备份"]').first().click();
  const status = panel.locator(".lastVerification");
  const close = async () => {
    await page.keyboard.press("Escape");
    await panel.waitFor({state:"hidden"});
  };
  await open();
  await panel.getByRole("button", {name:"立即备份",exact:true}).click();
  const row = panel.locator(".backupList .row").filter({hasText:"manual-"}).first();
  await row.waitFor();
  const name = await row.locator("span").first().evaluate(el=>el.firstChild.textContent.trim());
  assert.match(name,/^manual-[0-9-]+\.db$/);
  assert.match(await row.locator(".backupSize").innerText(),/[\d.]+ (KiB|MiB)/);
  assert.ok(fs.statSync(path.join(folder,name)).size > 0);
  assert.match(await panel.innerText(),/保留当前知识库文件/);
  assert.match(await panel.innerText(),/替换目标端数据库/);
  await row.getByRole("button", {name:"校验", exact:true}).click();
  await status.filter({hasText:name}).waitFor();
  await close();
  await open();
  await status.filter({hasText:name}).waitFor();
  if (desktop) {
    await row.getByRole("button",{name:"恢复", exact:true}).click();
    const confirmDlg = page.locator("#confirmDialog");
    await confirmDlg.waitFor({state:"visible"});
    assert.ok((await confirmDlg.innerText()).includes(name));
    await confirmDlg.locator("#confirmCancel").click();
    await confirmDlg.waitFor({state:"hidden"});
    await close();
  } else {
    await row.getByRole("button",{name:"恢复", exact:true}).click();
    await panel.getByRole("button",{name:"取消",exact:true}).click();
    await panel.waitFor({state:"hidden"});
  }
  const past = new Date(Date.now()-60000);
  fs.utimesSync(path.join(folder,name),past,past);
  await open();
  await status.filter({hasText:"暂无"}).waitFor();
  assert.equal(await status.filter({hasText:name}).count(),0);
  await close();
  console.log("Backup size, scope, verification persistence, invalidation and restore cancellation passed");
}

async function checkToc(p, desktop = false) {
  await p.locator(".libBook .primary").first().click();
  if (desktop) {
    // Desktop left sidebar defaults to 目录 tab showing ONLY the currently opened book
    await p.waitForSelector('.toc.tocSplit .modesSeg button[data-tab="toc"].active');
    await p.waitForSelector(".toc.tocSplit .treeRow.here");
    assert.equal(await p.locator(".toc.tocSplit .tocBookItem").count(), 0, "default TOC tab must not list other books");
    const firstBookTitle = await p.locator(".toc.tocSplit .tocBookHead strong").innerText();
    // Switch to 书目 tab, open second book via keyboard Enter, and verify 目录 tab updates automatically
    await p.locator('.toc.tocSplit .modesSeg button[data-tab="books"]').click();
    const secondBook = p.locator(".toc.tocSplit .tocBookItem").nth(1);
    await secondBook.waitFor();
    await secondBook.press("Enter");
    await p.waitForSelector('.toc.tocSplit .modesSeg button[data-tab="toc"].active');
    await p.waitForSelector(".toc.tocSplit .treeRow.here");
    const secondBookTitle = await p.locator(".toc.tocSplit .tocBookHead strong").innerText();
    assert.notEqual(secondBookTitle, firstBookTitle, "selecting second book should switch TOC to that book");
    const rows = p.locator(".toc.tocSplit .treeRow a");
    const targetRow = rows.nth(Math.min(1, (await rows.count()) - 1));
    const expectedTitle = await targetRow.getAttribute("title");
    await targetRow.press("Enter");
    await p.waitForSelector(".toc.tocSplit .treeRow.here");
    assert.equal(await p.locator(".toc.tocSplit .treeRow.here a").getAttribute("title"), expectedTitle);
    console.log("Desktop two-tab sidebar (目录 default / 书目 switch), keyboard navigation and chapter selection passed");
    return;
  }
  await p.waitForSelector(".toc details[open] .treeRow.here");
  const second = p.locator(".toc > details").nth(1);
  const summary = second.locator("summary").first();
  const rows = second.locator(".treeRow");
  assert.equal(await rows.count(),0,"closed books do not build chapter menus");
  await summary.press("Enter");
  await rows.first().waitFor();
  await rows.first().locator("a").press("Enter");
  await second.locator(".treeRow.here").waitFor();
  const title = await second.locator(".treeRow.here a").getAttribute("title");
  assert.ok(title);
  await summary.press("Enter");
  await rows.first().waitFor({state:"detached"});
  await summary.press("Enter");
  await second.locator(".treeRow.here").waitFor();
  assert.equal(await second.locator(".treeRow.here a").getAttribute("title"),title);
  console.log("Lazy book menus, keyboard navigation and chapter selection passed");
}

module.exports = async function checkLibrary(page, folder, desktop = false) {
  await checkBackups(page,folder,desktop);
  await checkToc(page, desktop);
  await keyboardNote(page,"革命",1);
};

async function keyboardNote(p,term,index=0) {
  await p.keyboard.press("Control+k");
  const input=p.locator("#find"), editor=p.locator("#editor");
  await input.waitFor();
  assert.ok(await input.evaluate(el=>el===document.activeElement));
  await p.keyboard.insertText(term);
  const result=p.locator("#panel .match[data-hit]").nth(index);
  await result.waitFor();
  const chapter=await result.getAttribute("data-hit");
  for(let i=0;i<index;i++) await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Shift+Enter");
  await editor.waitFor();
  assert.equal(await editor.locator("blockquote").textContent(),term);
  const textarea=editor.locator("#text");
  assert.ok(await textarea.evaluate(el=>el===document.activeElement));
  await p.keyboard.insertText("Keyboard note "+term);
  await textarea.dispatchEvent("keydown",{key:"Enter",ctrlKey:true,isComposing:true});
  assert.ok(await editor.isVisible());
  await p.keyboard.press("Control+Enter");
  await editor.waitFor({state:"hidden"});
  const history=await p.evaluate(async()=>window.__TAURI_INTERNALS__
    ? (await window.__TAURI_INTERNALS__.invoke("study",{request:{op:"load",since:0}})).history
    : (await api("load",{since:0})).history);
  const docs=history.filter(n=>n.text==="Keyboard note "+term);
  assert.equal(docs.length,1);
  assert.equal(docs[0].chapter,chapter);
  assert.equal(docs[0].quote,term);
  const marks=p.locator('.pane[data-key="'+chapter+'"] mark[data-ids~="'+docs[0].id+'"]');
  await marks.first().waitFor();
  assert.equal((await marks.allTextContents()).join(""),term,"all rendered segments must match the quote");
  console.log("Keyboard search, annotate and save passed",term);
  return docs[0];
}
module.exports.keyboardNote=keyboardNote;
