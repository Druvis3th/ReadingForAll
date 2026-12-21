const pw = require("playwright-core"),
  fs = require("fs"),
  assert = require("assert"),
  path = require("path");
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
    await click(".pill");
    await wait("article");
    console.log(
      await ev(() => [
        chapters.length,
        current.id,
        document.querySelector(".pane").clientWidth,
      ]),
    );
    async function sel(a, b) {
      await p.evaluate(
        ([a, b]) => {
          const root = document.querySelector("article .body-p");
          const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let k = 0,
            r = document.createRange();
          while (w.nextNode()) {
            const n = w.currentNode;
            if (k <= a && a < k + n.length) r.setStart(n, a - k);
            if (k < b && b <= k + n.length) r.setEnd(n, b - k);
            k += n.length;
          }
          getSelection().removeAllRanges();
          getSelection().addRange(r);
          selection();
        },
        [a, b],
      );
      await wait(".dot");
    }
    let hl = async (a, b, c) => {
      await sel(a, b);
      await click(".dot >> nth=" + c);
      await p.waitForTimeout(150);
    };
    const count = () =>
      ev(() =>
        notes
          .filter(inkOnly)
          .map((x) => [x.quote.length, x.color])
          .sort(),
      );
    await hl(0, 12, 0);
    await hl(4, 7, 0);
    console.log("erase", await count());
    assert.equal((await count()).length, 2);
    await p.keyboard.press("Control+z");
    await p.waitForTimeout(150);
    assert.deepEqual(await count(), [[12, 0]]);
    await p.keyboard.press("Control+y");
    await p.waitForTimeout(150);
    assert.equal((await count()).length, 2);
    await hl(0, 12, 0);
    await hl(0, 12, 2);
    assert.deepEqual(await count(), [[12, 2]]);
    await sel(0, 12);
    await click('#pop button:text("注释")');
    await p.fill("#text", "**测试** [[主体性]] #标签");
    await click("#editor .pill");
    await wait('mark[data-ids*=" "]');
    await hl(0, 12, 2);
    assert.deepEqual(await count(), []);
    await wait("mark");
    await click(".layerpick");
    await shot("pre");
    await click('.fly button:has-text("新建图层")');
    await p.fill("#entry", "第二遍");
    await click("#textform button");
    await p.waitForTimeout(150);
    await hl(0, 15, 0);
    await click(".combo button");
    await wait('.pane[data-side="1"]');
    await click(".frame:last-child .layerpick");
    await click('.fly button:has-text("第一遍")');
    console.log(
      "split",
      await ev(() => [
        ws.axis,
        owner(1),
        owner(0),
        Array.from(document.querySelectorAll(".pane")).map((p) => [
          p.clientWidth,
          p.offsetLeft,
          p.querySelectorAll('mark[data-ids*=" "]').length,
        ]),
      ]),
    );
    await click(".combo .tool");
    await shot("split");
    await click('.fly button:has-text("上下分屏")');
    assert.equal(await ev(() => ws.axis), "vertical");
    await click("#theme");
    await click(".themes button >> nth=4");
    await click(".fontpick .picker");
    await shot("theme");
    await p.keyboard.press("Escape");
    await click("#panel .heading button");
    await click(".combo button");
    await p.reload();
    await wait("article");
    await shot("dark");
    console.log(await ev(() => [prefs.theme, ws.side, ws.axis, notes.length]));
    console.log(
      "style",
      await ev(() => [
        getComputedStyle(document.querySelector("mark")).textDecoration,
        getComputedStyle(document.querySelector("article")).lineHeight,
        available,
      ]),
    );
    await p.locator(".frame:last-child mark").first().hover();
    await p.waitForTimeout(450);
    console.log("hover", await p.locator("#pop").isVisible());
    await p.mouse.move(2, 2);
    await ev(() => {
      document.querySelectorAll(".pane")[0].scrollTop = 1320;
    });
    await p.waitForTimeout(250);
    console.log(
      "scroll",
      await ev(() =>
        Array.from(document.querySelectorAll(".pane"), (p) => p.scrollTop),
      ),
    );
    await click(".combo .tool");
    await click('.fly button:has-text("突出新增")');
    assert((await p.locator("mark.added").count()) > 0);
    await click("#theme");
    await p.fill("#profile", "夜读");
    await click('button:text("保存配置")');
    await click(".themes button >> nth=1");
    await click('.looks button:text("夜读")');
    assert.equal(await ev(() => prefs.theme), 4);
    await p.setInputFiles("#fontfile", "C:/Windows/Fonts/arial.ttf");
    await p.waitForTimeout(300);
    console.log("font", await ev(() => prefs.font));
    await click("#panel .heading button");
    await ev(() => {
      closeSplit();
      ws.left = ws.right = false;
      render(true);
    });
    await p.setViewportSize({ width: 375, height: 820 });
    await shot("mobile2");
    console.log("mobile", await ev(() => document.documentElement.scrollWidth));
    await ev(() => {
      center();
    });
    await click("#panel .picker");
    await p.keyboard.press("ArrowDown");
    await p.keyboard.press("Enter");
    console.log("keyboard", await ev(() => $("#volume").value));
    await ev(() => panel.close());
    console.log(
      "sync",
      await ev(async () => [
        (await api("sync")).changed,
        (await api("sync")).changed,
      ]),
    );
    const backup = process.env.ISM_FIXTURE;
    if (backup) {
      const cp = require("child_process");
      const history = JSON.parse(
        cp.execFileSync(
          process.env.USERPROFILE +
            "/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe",
          [
            "-c",
            "import sqlite3,pathlib,sys,json;db=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+'?mode=ro',uri=True);print(json.dumps([json.loads(s) for s, in db.execute('select doc from versions order by seq')]))",
            backup,
          ],
        ),
      );
      const check = await p.evaluate((h) => {
        historyData = h;
        refresh();
        let old = notes.filter(inkOnly);
        return [
          old.length,
          old.every((n) => {
            let el = document.createElement("article");
            el.innerHTML = by(n.chapter).body;
            return locate(el.textContent, n) >= 0;
          }),
        ];
      }, history);
      console.log("legacy", check);
      assert(check[1]);
    }
    console.log("done");
  } finally {
    await b.close();
    proc.kill();
  }
})().catch((e) => {
  console.error(e);
  proc.kill();
  process.exitCode = 1;
});
