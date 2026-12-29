// Verify data-non-source="1" DOM isolation primitives in desktop/src/marks.ts inside real Chromium.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");
const esbuild = require(path.resolve(__dirname, "../node_modules/esbuild"));

async function main() {
  const bundled = await esbuild.build({
    entryPoints: [path.resolve(__dirname, "../src/marks.ts")],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "MarksMod",
    platform: "browser",
    target: "es2022",
    define: { "import.meta.env": "{}" },
  });
  const code = bundled.outputFiles[0].text;

  const launchOpts = process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: "chrome" };
  const browser = await chromium.launch(launchOpts);
  try {
    const page = await browser.newPage();
    page.on("pageerror", (e) => console.error("Page error:", e));
    const url = "http://marks-test.local/";
    await page.route(url, (route) =>
      route.fulfill({ contentType: "text/html", body: `<!doctype html><html><body><article id="art"></article></body></html>` }),
    );
    await page.goto(url);
    await page.addScriptTag({ content: code });

    const res = await page.evaluate(() => {
      const m = window.MarksMod;
      if (
        typeof m.sourceTextWalker !== "function" ||
        typeof m.sourceTextOf !== "function" ||
        typeof m.sourceOffsetOf !== "function" ||
        typeof m.sourceSelectionRange !== "function" ||
        typeof m.isNonSourceNode !== "function"
      ) {
        return { missing: true };
      }

      const art = document.getElementById("art");
      art.innerHTML = `<p id="p1">First paragraph text.</p><p id="p2">Second paragraph text.</p><ul><li id="li1">List item alpha.</li></ul>`;
      const baseline = m.sourceTextOf(art);

      // Inject sibling and child non-source translation blocks
      const tr1 = document.createElement("aside");
      tr1.className = "trBlock";
      tr1.setAttribute("data-non-source", "1");
      tr1.textContent = "第一段译文内容。";
      document.getElementById("p1").insertAdjacentElement("afterend", tr1);

      const trLi = document.createElement("aside");
      trLi.className = "trBlock";
      trLi.setAttribute("data-non-source", "1");
      trLi.textContent = "列表项译文。";
      document.getElementById("li1").appendChild(trLi);

      const withTr = m.sourceTextOf(art);
      const p2Text = document.getElementById("p2").firstChild;
      const offsetP2 = m.sourceOffsetOf(art, p2Text, 7); // "paragraph" start in p2
      const expectedOffsetP2 = baseline.indexOf("paragraph", 10);

      // 1. Selection wholly inside data-non-source -> null
      const rInside = document.createRange();
      rInside.setStart(tr1.firstChild, 1);
      rInside.setEnd(tr1.firstChild, 4);
      const insideSel = m.sourceSelectionRange(art, rInside);

      // 2. Selection from p1 into tr1 -> clipped to p1 end
      const p1Text = document.getElementById("p1").firstChild;
      const rCrossOut = document.createRange();
      rCrossOut.setStart(p1Text, 6);
      rCrossOut.setEnd(tr1.firstChild, 3);
      const crossOut = m.sourceSelectionRange(art, rCrossOut);

      // 3. Selection from tr1 into p2 -> clipped to p2 start
      const rCrossIn = document.createRange();
      rCrossIn.setStart(tr1.firstChild, 2);
      rCrossIn.setEnd(p2Text, 6);
      const crossIn = m.sourceSelectionRange(art, rCrossIn);

      // 4. Selection spanning p1 -> tr1 -> p2 -> clipped pure source slice
      const rSpan = document.createRange();
      rSpan.setStart(p1Text, 16); // "text."
      rSpan.setEnd(p2Text, 6); // "Second"
      const spanSel = m.sourceSelectionRange(art, rSpan);

      // 5. paint() highlights exact source substrings and never paints inside data-non-source
      const fakeApp = {
        group: () => [{ id: "L1", opacity: 80 }],
        owner: () => ({ id: "L1" }),
        docs: { L1: { id: "L1", opacity: 80 } },
        prefs: { fade: 60, strength: 65 },
        colors: [["重点", "#eab308"]],
        ink: () => true,
        badge: () => "#328a74",
        ws: { side: "", last: "c1", diff: false },
        visible: () => true,
      };
      m.paint(
        art,
        [
          { id: "n1", layer: "L1", color: 0, quote: "First", start: 0, prefix: "", suffix: " paragraph" },
          { id: "n2", layer: "L1", color: 0, quote: "Second", start: baseline.indexOf("Second"), prefix: "text.", suffix: " paragraph" },
          { id: "n3", layer: "L1", color: 0, quote: "alpha", start: baseline.indexOf("alpha"), prefix: "item ", suffix: "." },
        ],
        0,
        fakeApp,
      );
      const paintedMarks = [...art.querySelectorAll("mark[data-ids]")].map((el) => ({
        ids: el.dataset.ids,
        text: el.textContent,
        inNonSource: m.isNonSourceNode(el),
      }));
      const marksInsideTr = art.querySelectorAll('[data-non-source="1"] mark').length;
      const afterPaintSource = m.sourceTextOf(art);

      return {
        missing: false,
        baseline,
        withTr,
        afterPaintSource,
        offsetP2,
        expectedOffsetP2,
        insideSel,
        crossOut,
        crossIn,
        spanSel,
        paintedMarks,
        marksInsideTr,
      };
    });

    assert.equal(res.missing, false, "Isolation primitives missing from marks.ts");
    assert.equal(res.withTr, res.baseline, "sourceTextOf drifted after adding data-non-source blocks");
    assert.equal(res.afterPaintSource, res.baseline, "sourceTextOf drifted after paint()");
    assert.equal(res.offsetP2, res.expectedOffsetP2, "sourceOffsetOf shifted across non-source block");
    assert.equal(res.insideSel, null, "Selection inside data-non-source must return null");
    assert.equal(res.crossOut.clipped, true);
    assert.equal(res.crossOut.quote, "paragraph text.");
    assert.equal(res.baseline.slice(res.crossOut.start, res.crossOut.end), res.crossOut.quote);
    assert.equal(res.crossIn.clipped, true);
    assert.equal(res.crossIn.quote, "Second");
    assert.equal(res.baseline.slice(res.crossIn.start, res.crossIn.end), res.crossIn.quote);
    assert.equal(res.spanSel.clipped, true);
    assert.equal(res.spanSel.quote, "text.Second");
    assert.equal(res.baseline.slice(res.spanSel.start, res.spanSel.end), res.spanSel.quote);
    assert.equal(res.marksInsideTr, 0, "No <mark> may be painted inside data-non-source");
    assert.deepEqual(
      res.paintedMarks,
      [
        { ids: "n1", text: "First", inNonSource: false },
        { ids: "n2", text: "Second", inNonSource: false },
        { ids: "n3", text: "alpha", inNonSource: false },
      ],
    );
    console.log("marks-isolation DOM tests passed");
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
