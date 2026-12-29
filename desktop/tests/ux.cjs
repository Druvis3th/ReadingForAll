const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async function ux(p, home, resume) {
  p.setDefaultTimeout(20000);
  const desktop = await p.evaluate(() => !!window.__TAURI_INTERNALS__);
  const key = k => p.keyboard.press(k);
  const panel = p.locator("#panel");
  async function dismiss() {
    await key("Escape");
    await panel.waitFor({state:desktop ? "detached" : "hidden"});
  }
  const button = name => panel.getByRole("button", { name, exact: true });
  const card = p.locator(".libBook").filter({ hasText: "远洋日记" });
  const pane = p.locator(".pane").first();
  const api = (op, args = {}) => p.evaluate(({op,args}) => window.__TAURI_INTERNALS__
    ? window.__TAURI_INTERNALS__.invoke("study", {request:{op,...args}})
    : window.api(op,args), {op,args});
  async function tab(target, activate = true) {
    await target.waitFor();
    const seen = new Set();
    for (let i = 0; i < 100; i++) {
      if (await target.evaluate(el => el === document.activeElement)) {
        if (activate) await key("Enter");
        return;
      }
      const current = await p.evaluate(() => {
        const e = document.activeElement;
        return e.tagName + "." + e.className + "#" + e.id + ":" + (e.title || e.innerText || "").slice(0, 18);
      });
      seen.add(current);
      await key("Tab");
    }
    throw Error("Tab failed: " + target + " via " + [...seen].join(", "));
  }
  if (!resume) {
    await p.locator(".importBtn").waitFor();
    await api("schedule", {enabled:false,backup:false});
    await tab(p.locator(".importBtn"));
    await tab(p.getByLabel("选择书稿"), false);
    const [chooser] = await Promise.all([p.waitForEvent("filechooser"), key("Space")]);
    await chooser.setFiles({ name: "远洋日记.md", mimeType: "text/markdown",
      buffer: Buffer.from("# 第一章 启程\n\n岸边。\n\n# 第二章 海上\n\n夜航测深仪\n\n" + "潮汐观测记录。\n\n".repeat(140)) });
    await tab(p.locator("#doImport"));
    await card.waitFor();
    await dismiss();
    await tab(card.locator(".book"));
    await tab(button("管理图书"));
    await tab(button("删除图书"));
    await tab(button("取消"));
    await button("删除图书").waitFor();
    await dismiss();
    await card.waitFor();
    await require("./library-compat.cjs").keyboardNote(p, "夜航测深仪");
    await pane.evaluate(el => { el.scrollTop = 950; });
    await p.waitForFunction(() => Object.keys(localStorage).some(k =>
      k.startsWith("scroll-0") && Number(localStorage.getItem(k)) === 950));
    // Allow the browser to commit its storage batch before a normal exit.
    await p.waitForTimeout(2500);
    assert.equal(await pane.evaluate(el=>el.scrollTop),950);
    console.log("Keyboard import, deletion cancellation and progress saved");
    return;
  }
  await p.locator(".libBook, .pane").first().waitFor();
  if (await card.isVisible()) {
    await tab(card.locator(".book"));
    await tab(button("继续阅读"));
  }
  await p.locator("article mark").filter({hasText:"夜航测深仪"}).first().waitFor();
  await p.waitForFunction(() => Math.abs(document.querySelector(".pane").scrollTop - 950) < 2);
  console.log("Process restart restored chapter, mark and scroll position");
  await api("sync");
  const original = "Keyboard note 夜航测深仪";
  const vault = path.join(home,"vault");
  const file = fs.readdirSync(vault,{recursive:true}).map(f=>path.join(vault,f))
    .find(f=>f.endsWith(".md") && fs.readFileSync(f,"utf8").includes(original));
  assert(file,"Markdown export missing");
  const note = (await api("load",{since:0})).history.find(n=>n.text===original);
  fs.writeFileSync(file,fs.readFileSync(file,"utf8").replace(original,"外部航线"));
  await api("save",{items:[{...note,text:"本地航线"}]});
  await tab(p.locator("#sync"));
  await panel.locator(".pair pre").filter({hasText:"本地航线"}).waitFor();
  await panel.locator(".pair pre").filter({hasText:"外部航线"}).waitFor();
  await panel.getByLabel("合并标题").waitFor();
  await tab(panel.getByLabel("合并正文"), false);
  await key("Control+a");
  await p.keyboard.insertText("合并后的航线");
  await tab(button("保存人工合并"));
  await panel.locator("#merged").waitFor({state:"hidden"});
  assert.match(fs.readFileSync(file,"utf8"),/合并后的航线/);
  await dismiss();
  console.log("Markdown conflict and manual merge passed");
  await tab(p.locator('[aria-label="设置与备份"]').first());
  await tab(button("立即备份"));
  const row = panel.locator(".backupList .row").filter({hasText:"manual-"}).first();
  const restore = row.getByRole("button", {name:"恢复", exact:true});
  await restore.waitFor();
  const currentNote = async () => (await api("load",{since:0})).history.filter(n=>n.id===note.id)
    .sort((a,b)=>b.rev-a.rev)[0];
  const merged = await currentNote();
  assert.equal(merged.text,"合并后的航线");
  await api("save",{items:[{...merged,text:"备份后的临时改动"}]});
  assert.equal((await currentNote()).text,"备份后的临时改动");
  await tab(restore, false);
  const loaded = p.waitForEvent("load");
  if (desktop) {
    await key("Enter");
    const confirmDlg = p.locator("#confirmDialog");
    await confirmDlg.waitFor({state:"visible"});
    assert.match(await confirmDlg.innerText(), /manual-/);
    await tab(confirmDlg.locator("#confirmOk"));
  } else {
    await key("Enter");
    await tab(p.locator("#sure"));
  }
  await loaded;
  await p.locator(".libBook, .pane").first().waitFor();
  assert.equal((await currentNote()).text,"合并后的航线");
  console.log("Backup restore passed");
  if (!await card.isVisible()) await tab(p.locator(".logo"));
  await card.waitFor();
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("Emulation.setPageScaleFactor",{pageScaleFactor:2});
  await p.waitForFunction(()=>Math.abs(visualViewport.scale-2)<0.01);
  await tab(p.locator(".importBtn"));
  await p.getByLabel("选择书稿").waitFor();
  await dismiss();
  await cdp.send("Emulation.setPageScaleFactor",{pageScaleFactor:1});
  console.log("200% visual viewport zoom passed");
  for (const [width,height,scale] of [[640,450,2],[375,812,1]]) {
    await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:scale,mobile:false});
    await p.emulateMedia({forcedColors:"active"});
    await p.waitForFunction(w => innerWidth===w && matchMedia("(forced-colors: active)").matches,width);
    const add = p.getByRole("button",{name:"添加图书",exact:true});
    await tab(add,false);
    assert(await add.evaluate(el=>getComputedStyle(el).outlineStyle!=="none"),"missing focus outline");
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth));
    await key("Enter");
    await p.getByLabel("选择书稿").waitFor();
    assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1),"dialog horizontal overflow at "+width);
    await dismiss();
    await p.waitForFunction(()=>document.activeElement.matches(".importBtn"));
    console.log("Forced colors, shelf and import dialog passed",width,scale);
  }
};
