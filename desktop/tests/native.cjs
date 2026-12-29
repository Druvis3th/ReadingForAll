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
async function run(resume = false) {
  const port = await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
  if (!resume) fs.mkdirSync(dir);
  if (!resume) fs.copyFileSync(sourceExe, exe);
  fs.copyFileSync(path.join(desktop, 'study-root'), path.join(dir, 'study-root'));
  const benchmarkFile = process.env.STUDY_LIBRARY_SAMPLE;
  const recoveryStage = process.env.STUDY_RECOVERY_STAGE;
  if (benchmarkFile) {
    const data = path.join(dir,"profile","data");
    fs.mkdirSync(data,{recursive:true});
    fs.mkdirSync(path.join(dir,"profile","vault"));
    fs.copyFileSync(benchmarkFile,path.join(data,"ismism.db"));
    fs.writeFileSync(path.join(data,"schedule.json"),JSON.stringify({enabled:false,backup:false}));
  } else if (recoveryStage === "uncommitted" || recoveryStage === "committed") {
    const { prepareInterruptedProfile } = require("./recovery-drill.cjs");
    const data = path.join(dir, "profile", "data");
    const vault = path.join(dir, "profile", "vault");
    prepareInterruptedProfile(data, vault, path.join(data, "ismism.db"), recoveryStage === "committed", process.env.ISM_TEST_PYTHON);
  }
  const started = performance.now();
  const proc = cp.spawn(exe, [], {
    cwd: dir,
    windowsHide: true,
    env: {
      ...process.env,
      STUDY_NO_SINGLE_INSTANCE: "1",
      WEBVIEW2_USER_DATA_FOLDER: path.join(root, "webview"),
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
    if (benchmarkFile) return await require("./library-benchmark.cjs").measure(p,proc.pid,started,benchmarkFile,true);
    await delay(1800);
    if (process.env.STUDY_TEST_UX === "1") {
      await require("./ux.cjs")(p, path.join(dir, "profile"), resume);
      if (!resume) {
        const closed = new Promise(resolve => proc.once("exit", resolve));
        cp.execFileSync("powershell.exe", ["-NoProfile", "-Command",
          `if (!(Get-Process -Id ${proc.pid}).CloseMainWindow()) {exit 1}`], {windowsHide:true});
        await Promise.race([closed, delay(8000)]);
        assert.equal(proc.exitCode, 0, "Desktop did not exit normally");
      }
      return;
    }
    await p.waitForSelector('.libBook')
    if (process.env.STUDY_RELEASE_SAMPLES)
      return await require("./release-samples.cjs")(p);
    if (process.env.STUDY_TEST_MIXED) return await require("./mixed.cjs")(p);
    if (process.env.STUDY_TEST_READING === "1") {
      return await require("./reading.cjs")(p);
    }
    if (process.env.STUDY_TEST_GUIDE === "1") {
      await require("./guide.cjs")(p);
      return;
    }
    if (process.env.STUDY_TEST_TRANSLATION === "1") {
      await require("./translation.cjs").runTranslationSuite(p, path.join(dir, "profile"));
      return;
    }
    assert.equal(await p.evaluate(()=>typeof window.readerActions),'undefined')
    if (process.env.STUDY_TEST_PDF === "1") {
      await require("./pdf-compat.cjs").check(p,proc.pid);
      return;
    }
    if (recoveryStage === "uncommitted" || recoveryStage === "committed") {
      const { assertRestartRecovery } = require("./recovery-drill.cjs");
      assertRestartRecovery(
        path.join(dir, "profile", "data"),
        path.join(dir, "profile", "vault"),
        recoveryStage === "committed",
      );
      console.log("Desktop restart crash-recovery passed (" + recoveryStage + ")");
      return;
    }
    if (process.env.STUDY_TEST_RECOVERY === "1") {
      const { runRecoveryDrill } = require("./recovery-drill.cjs");
      await runRecoveryDrill(p, {
        dataDir: path.join(dir, "profile", "data"),
        backupDir: path.join(dir, "profile", "data", "backups"),
        vaultDir: path.join(dir, "profile", "vault"),
        desktop: true,
      });
      return;
    }
    if (process.env.STUDY_TEST_DELETE === "1") {
      const call = request => p.evaluate(request => window.__TAURI_INTERNALS__.invoke("study", {request}), request);
      const { epoch } = await call({op:"load"});
      const sample = {op:"import", meta:{name:"Delete sample"}, stamp:"sample",
        parts:[{title:"One",body:"Body",text:"Body"}]};
      const {id} = await call(sample);
      await p.reload();
      await p.locator('[title="管理图书"]').first().click();
      await p.getByRole("button", {name:"删除图书", exact:true}).click();
      await p.getByRole("button", {name:"取消", exact:true}).click();
      await p.getByRole("button", {name:"删除图书", exact:true}).click();
      await Promise.all([p.waitForEvent("load"), p.click("#confirmDeleteBook")]);
      await p.waitForSelector(".libBook");
      assert.equal((await call({op:"catalog"})).books.some(book => book.slug === id), false);
      await assert.rejects(call({op:"state_set",epoch,patch:{favorites:["old"]}}), /版本已变化/);
      assert.notEqual((await call(sample)).id,id);
      await require("./library-compat.cjs")(p,path.join(dir,"profile","data","backups"),true);
      console.log("Desktop delete, cancel, stale generation and reimport passed");
      return;
    }
    if (process.env.STUDY_TEST_EPUB === "1") {
      const { verifyEpubReader, verifyRestoredEpub } = require("./epub-compat.cjs");
      const call = (request) => p.evaluate((request) => window.__TAURI_INTERNALS__.invoke("study", { request }), request);
      if (process.env.STUDY_EPUB_IMPORT) {
        await call({ op: "import_portable", path: path.resolve(process.env.STUDY_EPUB_IMPORT) });
        await p.reload();
        await verifyRestoredEpub(p, path.join(dir, "profile", "data", "ismism.db"));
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
    await p.locator('article p.body-p').first().scrollIntoViewIfNeeded()
    await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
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
    await p.click('.search');await p.fill('#find','革命');await p.waitForSelector('#matches .match')
    console.log('search',await p.locator('#matches .dim').first().textContent())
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
    if (proc.pid && proc.exitCode === null && !proc.signalCode) {
      const closed = new Promise(resolve => proc.once("close", resolve));
      cp.spawnSync("taskkill.exe", ["/PID", String(proc.pid), "/T", "/F"], {stdio:"ignore",windowsHide:true});
      await Promise.race([closed, delay(5000)]);
    }
  }
}
async function main() {
  try {
    await run();
    if (process.env.STUDY_TEST_UX === "1") await run(true);
  } finally {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("rfa-native-test-"))
      throw Error("Unexpected test path");
    await fs.promises.rm(root, { recursive:true, force:true, maxRetries:10, retryDelay:250 });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
