// Windows release rehearsal. Only synthetic content enters the disposable profile.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");
const assert = require("node:assert/strict");
const net = require("node:net");
const { chromium } = require("playwright-core");
const { setTimeout: delay } = require("node:timers/promises");
const python = process.env.ISM_TEST_PYTHON || "python";
const old = process.env.STUDY_PREVIOUS || path.resolve(__dirname,"../previous-0.1");
const archive = path.resolve(process.argv[2]);
const exe = "StudyReader.exe";
const marker = "release-check-01";

async function launch(dir, run) {
  const port = await new Promise((resolve,reject)=>{
    const server = net.createServer().on("error",reject);
    server.listen(0,"127.0.0.1",()=>{
      const n=server.address().port;
      server.close(()=>resolve(n));
    });
  });
  const proc = cp.spawn(path.join(dir,exe),[],{cwd:dir,windowsHide:true,stdio:"ignore",
    env:{...process.env,STUDY_NO_SINGLE_INSTANCE:"1",STUDY_NO_PROTOCOL_REGISTRY:"1",
      PATH:path.join(process.env.SystemRoot,"System32"),NODE_PATH:"",CARGO_HOME:"",
      WEBVIEW2_USER_DATA_FOLDER:path.join(path.dirname(dir),"webview-"+path.basename(dir)),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost" --remote-debugging-address=127.0.0.1 --remote-debugging-port='+port}});
  let browser;
  try {
    for(let i=0;i<80 && !browser;i++){
      await delay(400);
      assert.equal(proc.exitCode,null,"Unexpected app exit");
      try {browser=await chromium.connectOverCDP("http://127.0.0.1:"+port,{timeout:1800});} catch {}
    }
    assert(browser,"WebView2 startup failed");
    const ctx=browser.contexts()[0];
    const p=ctx.pages()[0] || await ctx.waitForEvent("page");
    await p.waitForURL("**://tauri.localhost/**");
    await p.waitForFunction(()=>!!window.__TAURI_INTERNALS__);
    const call=(op,args={})=>p.evaluate(request=>window.__TAURI_INTERNALS__.invoke("study",{request}),{op,...args});
    assert.equal((await call("catalog")).books.length,5);
    await run(call,p);
  } finally {
    await browser?.close().catch(()=>{});
    if(proc.pid && proc.exitCode===null){
      const exited=new Promise(resolve=>proc.once("exit",resolve));
      cp.spawnSync("powershell.exe",["-NoProfile","-Command",`(Get-Process -Id ${proc.pid}).CloseMainWindow()`],{windowsHide:true});
      for(let n=0;n<50 && proc.exitCode===null;n++) await delay(200);
      if(proc.exitCode===null){
        cp.spawnSync("taskkill.exe",["/PID",String(proc.pid),"/T","/F"],{windowsHide:true});
        await exited;
        throw Error("Normal application exit failed");
      }
      assert.equal(proc.exitCode,0);
    }
  }
}
async function main(){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),"rfa-upgrade-"));
  const legacy=path.join(base,"legacy"), next=path.join(base,"candidate");
  const profile=d=>path.join(d,"profile");
  const db=d=>path.join(profile(d),"data","ismism.db");
  const schema=file=>Number(cp.execFileSync(python,["-c",
    "import sqlite3,sys;db=sqlite3.connect(sys.argv[1]);assert db.execute('pragma integrity_check').fetchone()[0]=='ok';print(db.execute('pragma user_version').fetchone()[0])",file]));
  const latest=async call=>(await call("load",{since:0})).history.filter(n=>n.id===marker).at(-1);
  try {
    fs.mkdirSync(legacy);
    fs.copyFileSync(path.join(old,exe),path.join(legacy,exe));
    fs.cpSync(path.join(old,"compat"),path.join(legacy,"compat"),{recursive:true,
      filter:f=>!["profile","data","vault","__pycache__"].includes(path.basename(f))});
    cp.execFileSync(python,["-B","-c","import server; server.init()"],{
      cwd:path.join(legacy,"compat","app"),env:{...process.env,ISM_HOME:base}});
    fs.writeFileSync(path.join(base,"vault","test.md"),"synthetic vault");
    fs.writeFileSync(path.join(base,"vault","attachment.bin"),Buffer.from([0,42,255]));
    await launch(legacy,async call=>{
      const book=(await call("catalog")).books[0];
      await call("save",{items:[{kind:"note",id:marker,title:"Upgrade",layer:"first",
        chapter:book.chapters[0].id,book:book.name,text:"before"}]});
      assert.equal((await latest(call)).text,"before");
    });
    assert.equal(schema(db(legacy)),1);
    console.log("0.1 isolated v1 profile ready");
    cp.execFileSync(python,["-c",`import hashlib,sys,zipfile,pathlib
f=pathlib.Path(sys.argv[1])
assert hashlib.sha256(f.read_bytes()).hexdigest()==pathlib.Path(str(f)+'.sha256').read_text().split()[0].lower()
with zipfile.ZipFile(f) as z:
    expected={'StudyReader.exe','study-root','LICENSE','README.md','PDF.js-LICENSE','CHANGELOG.md','THIRD-PARTY.md','THIRD-PARTY-NOTICES.txt','dependencies.json'}
    assert set(z.namelist())==expected and len(z.namelist())==len(expected)
    z.extractall(sys.argv[2])`,archive,next]);
    const fresh=path.join(base,"empty-parent","fresh");
    fs.cpSync(next,fresh,{recursive:true});
    await launch(fresh,async (call,p)=>{
      await p.waitForSelector(".libBook");
      assert.equal(await p.locator(".libBook").count(),5);
      assert.equal(await latest(call),undefined);
      for(let i=0;i<5;i++){
        await p.locator(".libBook .book").nth(i).click();
        await p.locator("#panel .row a").first().click();
        await p.waitForSelector("article p.body-p");
        await p.locator(".logo").click();
      }
    });
    assert.equal(schema(db(fresh)),2);
    console.log("Fresh profile and all five built-in volumes passed");
    fs.cpSync(profile(legacy),profile(next),{recursive:true});
    await launch(next,async (call,p)=>{
      await p.waitForSelector(".libBook");
      const note=await latest(call);
      assert.equal(note.text,"before");
      assert.equal(schema(db(next)),2);
      const folder=path.join(profile(next),"data","backups");
      const upgrade=fs.readdirSync(folder).find(n=>/^upgrade-\d+\.db$/.test(n));
      assert(upgrade);
      assert.equal(schema(path.join(folder,upgrade)),1);
      const name=(await call("backup")).files.find(n=>n.startsWith("manual-"));
      assert(name);
      await call("verify",{name});
      await call("save",{items:[{...note,text:"after"}]});
      assert.equal((await latest(call)).text,"after");
      await call("restore",{name});
      assert.equal((await latest(call)).text,"before");
      await p.locator(".libBook .book").first().click();
      await p.locator("#panel .row a").first().click();
      await p.waitForSelector("article p.body-p");
    });
    assert.match(fs.readFileSync(path.join(profile(next),"vault","test.md"),"utf8"),/^synthetic vault$/m);
    assert.deepEqual(fs.readFileSync(path.join(profile(next),"vault","attachment.bin")),Buffer.from([0,42,255]));
    console.log("ZIP startup, v2 migration, v1 snapshot, manual backup, restore and reading passed");
    const moved=path.join(base,"moved");
    fs.renameSync(next,moved);
    await launch(moved,async (call,p)=>{
      assert.equal((await latest(call)).text,"before");
      assert.equal(path.resolve((await call("catalog")).profile),profile(moved));
      await p.waitForSelector(".libBook, article p.body-p");
    });
    await launch(legacy,async call=>assert.equal((await latest(call)).text,"before"));
    assert.equal(schema(db(legacy)),1);
    console.log("Moved profile and rollback to original 0.1 copy passed");
  } finally {
    assert.equal(path.dirname(base),path.resolve(os.tmpdir()));
    assert(path.basename(base).startsWith("rfa-upgrade-"));
    await fs.promises.rm(base,{recursive:true,force:true,maxRetries:10,retryDelay:300});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
