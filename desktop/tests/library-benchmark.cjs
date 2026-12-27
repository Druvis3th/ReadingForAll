// Measure the same SQLite bytes in isolated web and native sessions.
// Run with npm run benchmark:library after building the desktop app.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const {runWeb, python} = require("../../app/web-fixture.cjs");
const {meter} = require("./pdf-benchmark.cjs");
const root = path.resolve(__dirname,"../..");
const elapsed = started => Math.round(performance.now()-started);
function stats(times) {
  const a = [...times].sort((x,y)=>x-y);
  const at = fraction => Math.round(a[Math.ceil(fraction*a.length)-1]*10)/10;
  return {median:at(.5),p95:at(.95)};
}
async function measure(p,host,started,file,desktop) {
  p.setDefaultTimeout(30000);
  const sample = JSON.parse(fs.readFileSync(file.replace(/\.db$/,".json"),"utf8"));
  const runs = Number(process.env.STUDY_LIBRARY_RUNS||20);
  assert.ok(Number.isInteger(runs)&&runs>=1&&runs<=100);
  const book = label => p.locator('.libBook:has(button.book[title="'+label+'"]) .primary');
  await book("样本 001 TXT").waitFor();
  const shelfMs = elapsed(started);
  const documentMs = await p.evaluate(()=>Math.round(performance.now()));
  assert.equal(await p.locator(".libBook").count(),sample.booksOnShelf);
  const memory = await meter(p,host);
  const result = {
    client:desktop?"desktop":"web",count:sample.count,runs,
    dbBytes:sample.databaseBytes,chapters:sample.chapters,chars:sample.chars,shelfMs,documentMs,
  };
  console.log("Library ready",result.client,result.count,result.shelfMs);
  const call = req => p.evaluate(async ({op,...request})=>{
    const t=performance.now();
    const value=window.__TAURI_INTERNALS__
        ? await window.__TAURI_INTERNALS__.invoke("study",{request:{op,...request}})
        : await api(op,request);
    return {ms:performance.now()-t,value};
  },req);
  const open = async (label,selector) => {
    const t = performance.now();
    await book(label).click();
    await p.waitForSelector(selector);
    const ms = elapsed(t);
    await p.locator('.panehead button[title="返回书架"],.panehead button[title="返回书房"]').first().click();
    await book(label).waitFor();
    return ms;
  };
  try {
    const times = [];
    for(let i=0;i<runs;i++) times.push(await open("样本 001 TXT",".pane article p"));
    result.firstOpenMs = times[0];
    result.openMs = stats(times);
    result.pdfMs = await open("样本 005 PDF",".pdfText:has(span)");
    const durations = sample.cases.map(()=>[]);
    for(let i=0;i<runs;i++) {
      for(const [j,entry] of sample.cases.entries()) {
        if(i>0 && j>=4) continue;
        const {ms,value} = await call({op:"search",...entry.request});
        // Include the exact snippet, order and occurrence number in the comparison.
        assert.deepEqual(value,entry.expected,"Search mismatch "+JSON.stringify(entry.request));
        durations[j].push(ms);
      }
      if((i+1)%5===0) console.log("Compared searches",i+1,"/",runs);
    }
    result.searchMs = durations.slice(0,4).map((values,index)=>({
      q:sample.cases[index].request.q,...stats(values)
    }));
    const {ms,value} = await call({op:"backup"});
    const name = value.files.find(item=>item.startsWith("manual-"));
    assert.ok(name);
    result.backupMs = Math.round(ms);
    result.backupBytes = fs.statSync(path.join(value.path,name)).size;
    assert.equal(result.backupBytes,value.sizes[name]);
    const verified = await call({op:"verify",name});
    assert.equal(verified.value.lastVerified.name,name);
    result.verifyMs = Math.round(verified.ms);
    result.peakPrivateMiB = memory.log()?.peakMiB;
    console.log("RFA_RESULT",JSON.stringify(result));
  } finally {
    await memory.stop();
  }
}
function run(command,args,env=process.env) {
  const proc=spawnSync(command,args,{cwd:root,windowsHide:true,env,stdio:"inherit"});
  if (proc.error) throw proc.error;
  if (proc.status!==0) throw Error(command+" returned "+proc.status);
}
async function runCase(file,client="both") {
  if(client!=="desktop") await runWeb(async (browser,base,_dir,host,started)=>{
    const p=await browser.newPage({viewport:{width:1440,height:940}});
    await p.goto(base);
    await measure(p,host,started,file,false);
  },file,{benchmark:true});
  if(client!=="web") run(process.execPath,["desktop/tests/native.cjs"],{...process.env,STUDY_LIBRARY_SAMPLE:file});
}
async function main() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"rfa-library-bench-"));
  try {
    const sizes=[10,100,500];
    run(python,["-B","app/library_sample.py",dir,...sizes.map(String)]);
    for(const n of sizes) await runCase(path.join(dir,"sample-"+n+".db"));
    if(process.env.STUDY_COMPARE_INDEX==="1")
      run(python,["-B","app/library_sample.py","--compare-index",path.join(dir,"sample-500.db")]);
  } finally {
    if(path.dirname(dir)===path.resolve(os.tmpdir()) && path.basename(dir).startsWith("rfa-library-bench-"))
      await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:250});
  }
}
module.exports={measure,runCase};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
