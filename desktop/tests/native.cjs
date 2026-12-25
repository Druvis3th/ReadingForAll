// Test a disposable build and separate WebView profile. Never operate on the live profile.
const fs = require("fs"),
  os = require("os"),
  net = require("net"),
  path = require("path"),
  assert = require("assert/strict"),
  cp = require("child_process"),
  { chromium } = require("playwright-core");
const desktop = path.resolve(__dirname, ".."),
  sourceExe = process.env.STUDY_EXE || path.join(desktop, "src-tauri", "target", "debug", "study-desktop.exe"),
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rfa-native-test-")),
  dir = path.join(root, "desktop");
const exe = path.join(dir, "study-desktop.exe");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function run() {
  const port = await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
  fs.mkdirSync(dir);
  fs.copyFileSync(sourceExe, exe);
  fs.copyFileSync(path.join(desktop, 'study-root'), path.join(dir, 'study-root'));
  const proc = cp.spawn(exe, [], {
    cwd: dir,
    windowsHide: true,
    env: {
      ...process.env,
      STUDY_NO_SINGLE_INSTANCE: "1",
      WEBVIEW2_USER_DATA_FOLDER: path.join(root, "webview-" + Date.now()),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
    },
  });
  let b;
  proc.stderr.on("data", (d) => console.log(String(d).slice(0, 300)));
  try {
    for (let i = 0; i < 45 && !b; i++) {
      await delay(350);
      if (proc.exitCode !== null) throw Error("App exit " + proc.exitCode);
      try {
        b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
          timeout: 2000,
        });
      } catch {}
    }
    assert(b, "WebView2 test connection failed");
    const ctx = b.contexts()[0],
      p = ctx.pages()[0] || (await ctx.waitForEvent("page"));
    p.on("pageerror", (e) => console.error("Page error:", e.message));
    p.on("console", (m) => {
      if (m.type() === "error") console.log(m.text().slice(0, 240));
    });
    p.setDefaultTimeout(20000);
    await p.waitForURL("**://tauri.localhost/**", { timeout: 45000 });
    await delay(1800);
    await p.waitForSelector('.libBook')
    assert.equal(await p.evaluate(()=>typeof window.readerActions),'undefined')
    if (process.env.STUDY_TEST_EPUB === "1") {
      const { verifyEpubReader, verifyRestoredEpub } = require("./epub-compat.cjs");
      const call = (request) => p.evaluate((request) => window.__TAURI_INTERNALS__.invoke("study", { request }), request);
      if (process.env.STUDY_EPUB_IMPORT) {
        await call({ op: "import_portable", path: path.resolve(process.env.STUDY_EPUB_IMPORT) });
        await p.reload();
        await verifyRestoredEpub(p);
        console.log("Web EPUB migration restored in desktop reader");
        return;
      }
      await verifyEpubReader(p);
      if (process.env.STUDY_EPUB_EXPORT) {
        const result = await call({ op: "portable", includeOriginals: process.env.STUDY_EPUB_ORIGINALS === "1" });
        fs.copyFileSync(result.path, process.env.STUDY_EPUB_EXPORT);
      }
      console.log("Desktop EPUB 2/3 compatibility passed");
      return;
    }
    console.log('shelf',await p.locator('.libBook').count())
    await p.locator('.libBook .book').first().click()
    await p.waitForSelector('#panel[open] .row')
    await p.mouse.click(12,320)
    await p.waitForSelector('#panel',{state:'hidden'})
    await p.locator('.libBook .book').first().click()
    await p.locator('#panel .row a').first().click()
    await p.waitForSelector('article p.body-p')
    await p.screenshot({path:path.join(root,'read.png')})
    await p.locator('article p.body-p').first().dblclick()
    await p.click('#pop button:text("注释")')
    await p.fill('#text','Vue test [[本地自动同步测试]]')
    await p.click('#editor .pill')
    await p.waitForSelector('article mark')
    await p.waitForSelector('.annotations .card:has-text("Vue test")')
    await p.reload()
    await p.waitForSelector('.annotations .card:has-text("Vue test")')
    console.log('native annotations persisted')
    await p.locator('article p.body-p').first().dblclick()
    await p.locator('#pop .dot').first().click()
    await delay(500)
    await p.waitForTimeout(300);await p.keyboard.press('Control+z')
    await delay(600);console.log('undo',await p.locator('#toast').allTextContents())
    await p.locator('.annotations .modes').getByRole('button', { name: '图层', exact: true }).click()
    await p.waitForSelector('.layerRows .layerCard')
    await p.click('.search');await p.fill('#find','主体性');await p.waitForSelector('#matches .match')
    console.log('search',await p.locator('#matches .dim').textContent())
    await p.keyboard.press('Escape')
    await p.locator('.combo button').first().click()
    await p.waitForSelector('.frame:nth-child(3) article p')
    await p.click('.activityRail button[aria-label="关系图谱"]')
    await p.waitForSelector('#graph canvas')
    await p.keyboard.press('Escape')
    await p.click('.logo');await p.click('.deskPrefs')
    await p.setInputFiles('#migration input', {
      name: 'test-settings.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'study-preferences-2', fonts: [], settings: {
        appearance: JSON.stringify({ theme: 4, mode: 'manual', size: 23 }),
      } })),
    })
    await p.click('#migration .pill')
    await delay(2000)
    await p.waitForSelector('.libBook')
    await p.waitForSelector('body.dark')
    assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('appearance')).size),23)
    await p.click('.importBtn')
    await p.setInputFiles('#files',{name:'test.md',mimeType:'text/markdown',buffer:Buffer.from('# First\nA\n\n# Second\nB'+Date.now())})
    await p.fill('#metaname','VueBook')
    await p.click('#doImport')
    await p.waitForSelector('.libBook:has-text("VueBook")')
    console.log('graph, split, prefs, Markdown import passed')
    await p.click('.activityRail button[aria-label="设置与备份"]')
    await p.waitForSelector('#panel .row')
    console.log('backups',await p.locator('#panel .row').count())
    const vault=path.join(dir,'profile','vault','02-阅读笔记')
    fs.mkdirSync(vault,{recursive:true})
    const sample=path.join(vault,'test-auto.md')
    fs.writeFileSync(sample,'automatic update')
    await p.fill('#panel input[type=number]','10')
    await p.click('button:text("保存任务设置")')
    for(let i=0;i<25&&!fs.readFileSync(sample,'utf8').includes('ism-id:');i++)await delay(1000)
    assert(fs.readFileSync(sample,'utf8').includes('ism-id:'))
    console.log('automatic import and scheduled backups passed')
  } finally {
    if (b) await b.close().catch(() => {});
    if (proc.pid && proc.exitCode === null) cp.spawnSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
    } catch (error) {
      if (error.code !== "EBUSY") throw error;
      console.warn("WebView2 still holds the disposable test directory:", root);
    }
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
