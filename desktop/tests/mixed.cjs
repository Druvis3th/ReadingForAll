const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");

async function mixed(p) {
  const dir = process.env.STUDY_TEST_MIXED;
  const native = await p.evaluate(() => !!window.__TAURI_INTERNALS__);
  const call = (op, args = {}) => p.evaluate(({op,args}) => window.__TAURI_INTERNALS__
    ? window.__TAURI_INTERNALS__.invoke("study",{request:{op,...args}})
    : api(op,args), {op,args});
  const web = path.join(dir,"web.zip"), desktop = path.join(dir,"desktop.zip");
  const manifest = path.join(dir,"checks.json");
  const home = async () => {
    await p.click(".logo");
    await p.waitForSelector(".libBook");
  };
  const save = async text => {
    await p.fill("#text",text);
    await p.click("#editor .pill");
    await p.waitForSelector("#editor",{state:"hidden"});
  };
  const history = async () => (await call("load",{since:0})).history;
  const shelf = p.locator(".libBook");
  if (!native && !fs.existsSync(desktop)) {
    const queries = {};
    await p.keyboard.press("Escape");
    const titles = await shelf.locator(".book").evaluateAll(nodes => nodes.map(n=>n.title));
    assert.equal(new Set(titles).size,5);
    for (const [i,title] of titles.entries()) {
      const note = "卷内标记" + (i+1);
      await shelf.locator(".book").filter({hasText:title}).first().click();
      await p.locator("#panel .row a").first().click();
      const para = p.locator("article p.body-p").filter({hasText:/[一-鿿]{10}/}).first();
      queries[note] = (await para.innerText()).match(/[一-鿿]{10}/)[0];
      await para.scrollIntoViewIfNeeded();
      await p.evaluate(() => new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      await para.dblclick();
      await p.click('#pop button:text("注释")');
      await save(note);
      await para.locator("mark").first().waitFor();
      await home();
      console.log(note,"saved");
    }
    await require("./reading.cjs")(p);
    await home();
    for (const ext of ["txt","md","html"]) queries["航线批注"+ext]="灯塔夜航"+ext;
    queries["跨格式摘录"]="双端迁移的唯一摘录";
    queries["航线图纸"]="Portable PDF sample";
    await p.click(".importBtn");
    await p.setInputFiles("#files",require("./pdf-compat.cjs").manual({count:1,scanOnly:true}));
    await p.click("#doImport");
    await Promise.all([p.waitForEvent("load"),p.click("#confirmPdfImport")]);
    await shelf.first().waitFor();
    await p.keyboard.press("Escape");
    await shelf.filter({hasText:"Scanned atlas"}).locator(".primary").click();
    await p.waitForSelector("canvas[data-ready=true]");
    await p.locator(".pdfBar").getByText("框选笔记").click();
    const {x,y}=await p.locator(".pdfSurface").boundingBox();
    await p.mouse.move(x+70,y+100);
    await p.mouse.down();
    await p.mouse.move(x+170,y+160,{steps:5});
    await p.mouse.up();
    await save("扫描框选");
    await p.waitForSelector(".pdfRegion");
    await home();
    queries["扫描框选"]=null;
    const rows=await history();
    const checks=Object.entries(queries).map(([text,q])=>{
      const note=rows.findLast(n=>n.text===text);
      assert.ok(note,text);
      return {text,q,id:note.id,chapter:note.chapter,rect:note.pdfRect,links:note.links};
    });
    assert.equal(new Set(checks.map(c=>c.chapter)).size,11);
    fs.writeFileSync(manifest,JSON.stringify(checks));
  } else {
    if (native) await call("import_portable",{path:web});
    else {
      const response=await p.request.post(new URL("/api/import-portable",p.url()).href,{
        headers:{"Content-Type":"application/zip",Origin:new URL(p.url()).origin},
        data:fs.readFileSync(desktop),
      });
      assert.ok(response.ok(),await response.text());
    }
    await p.reload();
  }
  p.setDefaultTimeout(15000);
  const checks=JSON.parse(fs.readFileSync(manifest));
  async function verify(stage) {
    await shelf.first().waitFor();
    await p.keyboard.press("Escape");
    assert.equal(await shelf.count(),11);
    const rows=await history();
    for (const {text,q,id,chapter,rect,links} of checks) {
      const n=rows.findLast(n=>n.id===id);
      assert.equal(n.text,text);
      assert.equal(n.chapter,chapter);
      assert.deepEqual(n.links,links);
      if (q) {
        await p.keyboard.press("Control+k");
        await p.fill("#find",q);
        await p.locator('#matches [data-hit="'+chapter+'"]').first().click();
        await p.locator('mark[data-ids~="'+id+'"]').first().waitFor();
      } else {
        assert.equal(rect.length,4);
        assert.deepEqual(n.pdfRect,rect);
        await shelf.filter({hasText:"Scanned atlas"}).locator(".primary").click();
        await p.locator('.pdfRegion[data-ids~="'+id+'"]').waitFor();
      }
      await home();
      console.log(stage,text,"OK");
    }
  }
  await verify("baseline");
  const favorites=checks.map(n=>n.chapter);
  await call("state_set",{patch:{favorites}});
  const name=(await call("backup")).files.find(n=>n.startsWith("manual-"));
  assert.ok(name);
  await call("verify",{name});
  await call("state_set",{patch:{favorites:[]}});
  assert.deepEqual((await call("load")).state.favorites,[]);
  // Keep a real old web tab and the pre-restore native request token.
  const oldEpoch=(await call("load")).epoch;
  const stale=native ? null : await p.context().newPage();
  if (stale) {
    await stale.goto(p.url());
    await stale.waitForSelector(".libBook");
  }
  await call("restore",{name});
  if (stale) {
    try {
      await assert.rejects(stale.evaluate(()=>api("state_set",{patch:{favorites:[]}})),/书库已变更/);
    } finally {
      await stale.close();
    }
  } else {
    await assert.rejects(call("state_set",{epoch:oldEpoch,patch:{favorites:[]}}),/版本已变化/);
  }
  await p.reload();
  await shelf.first().waitFor();
  assert.deepEqual((await call("load")).state.favorites,favorites);
  await verify("restored");
  if (!fs.existsSync(desktop)) fs.copyFileSync((await call("portable")).path,native?desktop:web);
}
module.exports=mixed;

if (require.main===module) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"rfa-mixed-"));
  try {
    const env={...process.env};
    for (const k of Object.keys(env)) if (/^STUDY_(TEST_|PDF_|EPUB_|LIBRARY_SAMPLE|RELEASE_SAMPLES|RECOVERY_STAGE)|^(ISM_FIXTURE|LEGACY_DB)$/.test(k)) delete env[k];
    for (const file of ["app/books.cjs","desktop/tests/native.cjs","app/books.cjs"]) {
      console.log("Mixed library",file);
      execFileSync(process.execPath,[file],{cwd:path.resolve(__dirname,"../.."),windowsHide:true,stdio:"inherit",env:{...env,STUDY_TEST_MIXED:dir}});
    }
  } finally {
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
}
