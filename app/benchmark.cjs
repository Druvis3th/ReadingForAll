const { runWeb } = require("./web-fixture.cjs");

runWeb(async (b, base, dir) => {
    let p = await b.newPage({
      viewport: { width: 1440, height: 940 },
      deviceScaleFactor: 0.62,
    });
    p.setDefaultTimeout(8000);
    p.on("pageerror", (e) => console.log("ERROR", e.stack));
    const measure = await p.goto(base);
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
}).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
