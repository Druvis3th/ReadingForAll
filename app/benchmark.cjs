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

    const measure = await p.goto("http://127.0.0.1:18765");
    await p.waitForSelector(".libBook");
    console.log(
      "shelf ms, resources",
      await p.evaluate(() => [
        Math.round(performance.now()),
        performance
          .getEntriesByType("resource")
          .reduce((n, r) => n + r.decodedBodySize, 0),
      ]),
    );
    await p.click(".pill");
    await p.waitForSelector("article");
    console.log(
      await p.evaluate(async () => {
        const median = (xs) =>
          +xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)].toFixed(1);
        async function times(run, n = 7) {
          const a = [];
          for (let i = 0; i < n; i++) {
            const t = performance.now();
            await run(i);
            void document.body.offsetHeight;
            a.push(performance.now() - t);
          }
          return median(a);
        }
        const search = await times(async () => {
          let r = await api("search", { q: "主体性" });
          if (r.total !== 1148) throw Error("search count");
        });
        const cs = chapters.slice(0, 20);
        await loadChapters(cs.map((c) => c.id));
        const items = cs.flatMap((c) => {
          let el = document.createElement("article");
          el.innerHTML = c.body;
          return Array.from({ length: 20 }, (_, j) =>
            draft({
              ...anchor(el.textContent, 80 + j * 60, 110 + j * 60, c),
              text: "[[概念" + j + "]] " + c.title,
            }),
          );
        });
        await persist(...items);
        const chapter = await times((i) => {
          history.replaceState(null, "", "#" + cs[i].id);
          render();
        });
        const text = $("article").textContent;
        const highlightMs = await times(async (i) => {
          picking = anchor(text, 1420 + i * 12, 1430 + i * 12, by(current.id));
          await highlight(i % 6);
        });
        const size = await times((i) => changePref("size", 17 + i));
        return { search, chapter, highlightMs, size };
      }),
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
