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

    const start = await ev(() => current.id);
    await ev(() => {
      $(".pane").scrollTop = 870;
    });
    await p.keyboard.press("Control+k");
    await wait("#find");
    await p.fill("#find", "主体性");
    await wait("#matches .match");
    assert.equal(await ev(() => $("#findBook").value), "");
    console.log("search", await ev(() => $("#matches .dim").textContent));
    await ev(async () => {
      $("#findBook").value = "2";
      await lookup();
    });
    await click("#matches .match");
    await p.waitForFunction(
      () => current.v === 2 && CSS.highlights.has("match"),
    );
    await click(".backStep");
    await p.waitForFunction((id) => current.id === id, start);
    assert.equal(await ev(() => $(".pane").scrollTop), 870);
    await wait(".toc .branch");
    console.log("search, tree and return passed");
    assert.equal(
      await ev(() => document.querySelectorAll(".toc .treeRow").length),
      386,
    );
    assert(
      await ev(
        () =>
          document
            .querySelector('[data-progress="v1_02-sec-1"]')
            .closest(".branch")
            .querySelector('[data-progress="v1_04-sec-1"]') !== null,
      ),
    );
    await p.locator("article .body-p").first().dblclick();
    await wait(".dot");
    await p.keyboard.press("3");
    await wait("mark");
    await p.reload();
    await wait("mark");
    await p.keyboard.press("Control+z");
    await p.waitForFunction(() => !document.querySelector("article mark"));
    await p.keyboard.press("Control+y");
    await wait("mark");
    await ev(async () => {
      const x = notes[0];
      await persist({
        ...draft({
          chapter: x.chapter,
          quote: x.quote,
          start: x.start,
          prefix: x.prefix,
          suffix: x.suffix,
        }),
        text: "[[主体性]] 甲",
      });
      let id = await persist({
        id: "new",
        kind: "layer",
        visible: true,
        order: 1,
        opacity: 80,
        title: "第二遍",
      });
      setLayer(id);
      await persist({
        ...draft({
          chapter: x.chapter,
          quote: x.quote,
          start: x.start,
          prefix: x.prefix,
          suffix: x.suffix,
        }),
        text: "乙",
      });
    });
    await wait(".card details");
    await ev(() => graph(notes.find((n) => n.kind === "concept").id));
    await wait("#graph canvas");
    assert.equal(await ev(() => graphNodes.length), 2);
    await ev(() => {
      saveGraph();
      panel.close();
      ws.layers = true;
      render(true);
    });
    await wait(".layerRows");
    await click(".layerRows .layerName");
    assert.equal(await ev(() => activeLayer), "first");
    await p.locator(".layerRows .layerName").last().click();
    await click(".removeLayer");
    await click("#sure");
    await wait(".layerBin");
    assert.equal(await ev(() => activeLayer), "first");
    await click(".layerBin summary");
    await click(".layerBin button");
    await p.waitForFunction(() => activeLayer === "new");
    await ev(() => {
      setTime(live.first.at);
      setTime(0);
    });
    assert.equal(await ev(() => activeLayer), "new");
    await click('.activityRail button[aria-label="阅读统计"]');
    await wait(".statTiles");
    await click("#panel .heading button");
    await shot("v3layers");
    console.log(
      "undo reload, concept graph, layer recycle, time restore, statistics passed",
    );
  } finally {
    await b.close();
    proc.kill();
  }
})().catch((e) => {
  console.error(e);
  proc.kill();
  process.exitCode = 1;
});
