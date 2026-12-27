// Optional local benchmark using isolated browser processes and a temporary library.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");

// Independent uncompressed RGB XObjects spread the file across all pages.
// The repeated pattern is deterministic and is not a photo decoding stress test.
function illustrated(count,megabytes,stream,build) {
  const objects=["<< /Type /Catalog /Pages 2 0 R >>","",
    "<< /Title (Field guide) >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const refs=[],w=224,h=Math.floor(megabytes*1048576/(3*w*count));
  const stripe="BQwaYmsAd".repeat(Math.ceil(w*3*h/9)).slice(0,w*3*h);
  for(let n=0;n<count;n++){
    const index=objects.length+1;
    refs.push(index+" 0 R");
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 640] /Resources << /Font << /F1 4 0 R >> /XObject << /Pic "+(index+2)+" 0 R >> >> /Contents "+(index+1)+" 0 R >>");
    objects.push(stream("q 416 0 0 500 32 48 cm /Pic Do Q BT /F1 22 Tf 32 572 Td (Example "+(n+1)+") Tj ET"));
    objects.push(stream(stripe,"/Type /XObject /Subtype /Image /Width "+w+" /Height "+h+" /ColorSpace /DeviceRGB /BitsPerComponent 8"));
  }
  objects[1]="<< /Type /Pages /Count "+count+" /Kids ["+refs.join(" ")+"] >>";
  return build(objects,{info:3,name:"illustrated.pdf"});
}

async function selectLocalFile(p,file) {
  // Playwright limits remote binary uploads to 50 MiB. Both test processes run
  // on this machine, so pass Chromium the file path exactly as a picker would.
  await p.locator(".importBtn").click();
  await p.waitForSelector("#files");
  const client=await p.context().newCDPSession(p);
  try {
    const {root}=await client.send("DOM.getDocument");
    const {nodeId}=await client.send("DOM.querySelector",{nodeId:root.nodeId,selector:"#files"});
    await client.send("DOM.setFileInputFiles",{nodeId,files:[file]});
  } finally { await client.detach(); }
  await p.click("#doImport");
}

async function meter(p,host){
  if(process.platform!=="win32") return {log(){},stop(){}};
  const session=await p.context().browser().newBrowserCDPSession();
  // Private committed bytes include the browser, worker, renderer, GPU process and server.
  // Never sample unrelated browser windows. This session owns the temporary profile.
  const proc=spawn("powershell.exe",["-NoProfile","-NonInteractive","-Command",
    "$ErrorActionPreference='Stop'; while ($null -ne ($line=[Console]::ReadLine())) {"+
    "$total=[long]0;foreach($number in $line.Split(',')){try{"+
    "$process=[Diagnostics.Process]::GetProcessById([int]$number);"+
    "$total+=$process.PrivateMemorySize64;$process.Dispose()}catch{}};"+
    "[Console]::WriteLine($total)}"],{windowsHide:true,stdio:["pipe","pipe","inherit"]});
  const closed=new Promise(resolve=>proc.on("close",resolve));
  let current=0,peak=0,first=0,reading=false,stopped=false;
  require("node:readline").createInterface({input:proc.stdout}).on("line",line=>{
    const value=+line;
    if(value>0){current=value;if(!first)first=value;peak=Math.max(peak,value);}
  });
  async function sample(){
    if(reading || stopped)return;
    reading=true;
    try{
      const {processInfo}=await session.send("SystemInfo.getProcessInfo");
      const ids=new Set([host,...processInfo.map(x=>x.id)].filter(id=>Number.isSafeInteger(id)&&id>0));
      if(!stopped)proc.stdin.write([...ids].join(",")+"\n");
    }finally{reading=false;}
  }
  const interval=setInterval(()=>sample().catch(()=>{}),300);
  const mb=n=>Math.round(n/1048576);
  return {
    log(){return {privateMiB:mb(current),peakMiB:mb(peak),initialMiB:mb(first)};},
    async stop(){clearInterval(interval);stopped=true;proc.stdin.end();await closed;await session.detach();},
  };
}

async function benchmark(p,host,stream,build,ready){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"rfa-pdf-bench-"));
  const count=Number(process.env.STUDY_PDF_PAGES||500);
  const megabytes=Number(process.env.STUDY_PDF_MIB||63);
  assert.ok(Number.isSafeInteger(count)&&count>=40&&count<=4000);
  assert.ok(megabytes>=4&&megabytes<=63);
  const file=path.join(temp,"benchmark.pdf");
  const clock=()=>Math.round(performance.now());
  const meterInfo=await meter(p,host);
  let workerCount=0,chunkRequests=0;
  p.on("requestfailed",req=>console.log("PDF test fetch failed",new URL(req.url()).pathname,req.failure()?.errorText));
  p.on("response",res=>{if(res.status()>=400)console.log("PDF test fetch error",res.status(),new URL(res.url()).pathname);});
  p.on("worker",worker=>{if(worker.url().includes("pdf.worker"))workerCount++;});
  p.on("request",req=>{if(req.url().endsWith("/api") && req.postData()?.includes('"op":"pdf_chunk"'))chunkRequests++;});
  const report=(event,data={})=>console.log(JSON.stringify({event,...data,workerCount,chunkRequests,...meterInfo.log()}));
  try{
    p.setDefaultTimeout(210000);
    fs.writeFileSync(file,illustrated(count,megabytes,stream,build).buffer);
    const size=fs.statSync(file).size;
    assert.ok(size<=64*1048576);
    const title=p.locator(".libBook").filter({hasText:"Field guide"});
    const before=clock();
    await selectLocalFile(p,file);
    await p.waitForSelector("#confirmPdfImport");
    report("preview",{size,count,ms:clock()-before});
    const commit=clock();
    await Promise.all([p.waitForEvent("load"),p.click("#confirmPdfImport")]);
    await title.waitFor();
    await p.keyboard.press("Escape");
    fs.unlinkSync(file);
    report("commit and reload",{ms:clock()-commit});
    const open=clock();
    await title.locator(".book").click();
    await p.locator("#panel .row a").first().click();
    await Promise.race([
      ready(1),
      p.locator(".pdfStatus[role=alert], .pdfRoot .pdfFailure").first().waitFor().then(async()=>{
        throw Error(await p.locator(".pdfStatus").first().textContent());
      }),
    ]);
    report("first page",{ms:clock()-open});
    await p.locator(".pdfBar").getByRole("button",{name:"连续",exact:true}).click();
    await ready(1);
    let maxCanvases=0,maxPixels=0;
    const times=[];
    const input=p.locator(".pdfBar input");
    for(let j=0;j<40;j++){
      const n=j===39?count:1+((j*113+37)%count);
      const t=clock();
      await input.fill(String(n));
      await input.press("Enter");
      await ready(n);
      const metrics=await p.evaluate(()=>{
        const nodes=[...document.querySelectorAll(".pdfRoot canvas")];
        return {count:nodes.length,pixels:nodes.reduce((sum,el)=>sum+el.width*el.height,0)};
      });
      times.push(clock()-t);
      maxCanvases=Math.max(maxCanvases,metrics.count);
      maxPixels=Math.max(maxPixels,metrics.pixels);
      if(j===19||j===39)report("jumps",{jumps:j+1,maxCanvases,maxPixels});
    }
    times.sort((a,b)=>a-b);
    report("render",{maxCanvases,maxPixels,medianMs:times[19],p95Ms:times[37]});
    assert.ok(maxCanvases<=8 && maxPixels<42000000);
    await p.locator('.panehead button[title="返回书架"],.panehead button[title="返回书房"]').click();
    await title.waitFor();
    await p.waitForTimeout(1500);
    assert.equal(await p.locator(".pdfRoot canvas").count(),0);
    report("leave book");
  }finally{
    await meterInfo.stop();
    if(path.dirname(temp)===path.resolve(os.tmpdir())&&path.basename(temp).startsWith("rfa-pdf-bench-"))
      await fs.promises.rm(temp,{recursive:true,force:true,maxRetries:4});
  }
}
module.exports=benchmark;
module.exports.meter=meter;
