// Validate the actual export helper from an empty browser profile using synthetic settings.
const { chromium } = require("playwright-core"),
  assert = require("node:assert/strict"),
  fs = require("fs"),
  path = require("node:path");
(async () => {
  const b = await chromium.launch({ channel: "chrome" });
  try {
    const p = await b.newPage();
    const url = "http://reader-export.test/ismism-desktop-transfer/export.html";
    await p.route(url, route => route.fulfill({ path: path.resolve(__dirname, '../../ismism-desktop-transfer/export.html') }));
    await p.goto(url);
    await p.evaluate(async () => {
      localStorage.setItem("favorites", JSON.stringify(["v1_01-sec-1"]));
      localStorage.setItem("progressV3", JSON.stringify({ "v1_01-sec-1": 73 }));
      localStorage.setItem(
        "appearance",
        JSON.stringify({
          theme: 4,
          mode: "manual",
          daytime: "07:00",
          night: "19:00",
          font: "ExampleFont",
          heading: "SimSun",
          ui: "Microsoft YaHei",
          size: 23,
          weight: 400,
          line: 1.95,
          space: 0,
          gap: 1.2,
          width: 780,
          indent: false,
          justify: true,
          fade: 60,
          strength: 65,
          tints: {},
          paints: {},
        }),
      );
      localStorage.setItem(
        "work",
        JSON.stringify({
          tabs: ["v1_01-sec-1"],
          pins: [],
          left: true,
          right: true,
          axis: "horizontal",
          side: "",
          width: 245,
          rightWidth: 310,
          last: "home",
        }),
      );
      localStorage.setItem("unrelated", "private");
    });
    await p.evaluate(
      async (data) => {
        const db = await new Promise((ok, no) => {
          const q = indexedDB.open("ismism-font", 1);
          q.onupgradeneeded = () => q.result.createObjectStore("fonts");
          q.onsuccess = () => ok(q.result);
          q.onerror = no;
        });
        await new Promise((ok, no) => {
          const t = db.transaction("fonts", "readwrite");
          t.objectStore("fonts").put(
            {
              name: "ExampleFont",
              bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
            },
            "ExampleFont",
          );
          t.oncomplete = ok;
          t.onerror = no;
        });
        db.close();
      },
      fs.readFileSync("C:/Windows/Fonts/arial.ttf", "base64"),
    );
    await p.reload();
    const task = p.waitForEvent("download", { timeout: 45000 });
    await p.click("#download");
    const d = await task;
    const data = JSON.parse(
      fs.readFileSync(await d.path(), "utf8"),
    );
    assert.equal(data.format, "study-preferences-2");
    assert.equal(data.fonts.length, 1);
    assert.equal("unrelated" in data.settings, false);
    assert.equal("favorites" in data.settings, false);
    assert.equal("progressV3" in data.settings, false);
    console.log(
      "Exported settings",
      Object.keys(data.settings),
      "fonts",
      data.fonts.length,
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

