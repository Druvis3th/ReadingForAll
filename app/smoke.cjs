const pw = require("playwright-core"),
  fs = require("fs"),
  path = require("path"),
  assert = require("assert");
const dir = fs.mkdtempSync(path.join(process.env.TEMP, "ism-check"));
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
    let p = await b.newPage({ viewport: { width: 1440, height: 920 } });
    p.setDefaultTimeout(8000);
    p.on("pageerror", (e) => console.log("ERROR", e.message));
    await p.waitForTimeout(1300);
    await p.goto("http://127.0.0.1:18765");
    const ev = (fn) => p.evaluate(fn),
      click = (s) => p.locator(s).first().click(),
      wait = (s) => p.waitForSelector(s);
    await click(".pill");
    await wait("article");
    console.log(
      await ev(() => [
        chapters.length,
        current.id,
        document.querySelector(".pane").clientWidth,
      ]),
    );
    await p.locator("article p.body-p").first().dblclick();
    await click('#pop button:text("注释")');
    await p.fill("#text", "**测试** [[主体性]] #标签");
    await click("#editor .pill");
    await wait("mark");
    console.log(await ev(() => notes.map((x) => [x.title, x.kind])));
    await click("mark");
    await click('.card button:text("定位")');
    await p.locator("article p.body-p").first().dblclick();
    await click(".dot");
    await wait('mark[data-ids*=" "]');
    await click("mark");
    await wait("#pop .detail");
    await p.keyboard.press("Escape");
    await click('button:text("关系图谱")');
    await wait("#graph canvas");
    await click("#panel .heading button");

    await ev(() => {
      ws.layers = true;
      render(true);
    });
    await wait(".annotations input[type=range]");
    await ev(() => {
      ws.layers = false;
      go(chapters[4].id, true);
    });
    await wait('.pane[data-side="1"] article');
    await p.locator('.pane[data-side="1"] .body-p').first().dblclick();
    await click(".dot");
    await wait('.pane[data-side="1"] mark');
    await p.reload();
    await wait('.pane[data-side="1"] mark');
    console.log("workspace restored");
    await p.screenshot({ path: dir + "/shot.png" });
    console.log(
      await ev(async () => {
        let r = await api("sync");
        return [r.changed, (await api("sync")).changed];
      }),
    );
    let folder = dir + "/vault/02-阅读笔记/",
      file =
        folder +
        fs
          .readdirSync(folder)
          .find((f) => fs.readFileSync(folder + f, "utf8").includes("测试"));
    fs.writeFileSync(
      file,
      fs.readFileSync(file, "utf8").replace("测试", "外部"),
    );
    console.log(
      "external",
      await ev(async () => {
        await api("sync");
        return notes.some((x) => x.text.includes("外部"));
      }),
    );
    await ev(async () => {
      let x = notes.find((x) => x.text.includes("外部"));
      await persist({ ...x, text: "网站" });
    });
    fs.writeFileSync(
      file,
      fs.readFileSync(file, "utf8").replace("外部", "冲突"),
    );
    await ev(() => syncNow());
    await wait("#merged");
    await p.fill("#merged", "合并");
    await click('button:text("保存人工合并")');
    await p.waitForTimeout(300);
    assert(fs.readFileSync(file, "utf8").includes("合并"));
    console.log(
      "restore",
      await ev(async () => {
        const name = (await api("backup")).files[0];
        await api("verify", { name });
        let len = notes.length;
        await api("save", { items: [draft({ title: "temporary" })] });
        await api("restore", { name });
        return notes.length === len;
      }),
    );
    await ev(() => panel.close());
    console.log(
      "layer checks",
      await ev(async () => {
        let x = notes.find((x) => x.quote),
          t = x.at;
        await layerChange("first", "locked");
        let locked = false;
        try {
          await persist({ ...x, text: "locked" });
        } catch (e) {
          locked = true;
        }
        await layerChange("first", "locked");
        await layerChange("first", "visible");
        const hidden = !document.querySelector("mark");
        await layerChange("first", "visible");
        setTime(t);
        let prior = notes.length;
        setTime(0);
        timeline();
        groupsBy(1);
        compare();
        panel.close();
        return { locked, hidden, prior };
      }),
    );
    console.log(
      "rematch",
      await ev(async () => {
        let x = notes.find((n) => n.quote),
          c = by(x.chapter),
          prev = c.body;
        c.body = c.body
          .replace("四维结构体系", "结构体系新版本")
          .replace(x.quote.slice(0, 10), "模拟测试改动");
        await checkAnchors();
        if (!all[x.id].pending) {
          await persist({ ...x, quote: "原文版本已变动" + x.quote });
          await checkAnchors();
        }
        await rematch(x.id);
        let n = candidates.length;
        if (!n) throw Error("no candidate");
        repair = x.id;
        await rebind(candidates[0]);
        c.body = prev;
        return [n, all[x.id].pending, !!all[x.id].original];
      }),
    );
    let zip = await ev(async () => (await api("portable")).path);
    assert(fs.existsSync(zip));
    await p.setViewportSize({ width: 375, height: 800 });
    await ev(() => {
      ws.left = ws.right = false;
      ws.side = "";
      render(true);
    });
    console.log("mobile", await ev(() => document.documentElement.scrollWidth));
    console.log("complete");
  } finally {
    await b.close();
    proc.kill();
  }
})().catch((e) => {
  console.error(e);
  proc.kill();
  process.exitCode = 1;
});
