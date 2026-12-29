const assert = require("node:assert/strict");
function sample(padding=0) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Outlines 8 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 640] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 640] /Resources << >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream("0.1 0.3 0.4 rg BT /F1 24 Tf 32 550 Td (Portable PDF sample) Tj ET"),
    stream("0.2 0.5 0.4 rg 25 30 420 540 re f"),
    "<< /Type /Outlines /First 9 0 R /Last 9 0 R /Count 1 >>",
    "<< /Title (Second page) /Parent 8 0 R /Dest [4 0 R /Fit] >>",
    "<< /Title (Offline PDF) /Author (Sample writer) >>",
  ];
  return build(objects,{padding});
}

// Small, reproducible fixtures. All offsets and stream lengths use ASCII bytes.
function build(objects, {padding=0, info=10, trailer="", name="mixed.pdf"}={}) {
  let data = "%PDF-1.7\n"+" ".repeat(padding), offsets=[];
  objects.forEach((o,i)=>{offsets.push(data.length);data+=(i+1)+" 0 obj\n"+o+"\nendobj\n";});
  const start=data.length, size=objects.length+1;
  data+="xref\n0 "+size+"\n0000000000 65535 f \n"+offsets.map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("");
  data+="trailer\n<< /Size "+size+" /Root 1 0 R "+(info?"/Info "+info+" 0 R ":"")+trailer+">>\nstartxref\n"+start+"\n%%EOF\n";
  return {name,mimeType:"application/pdf",buffer:Buffer.from(data)};
}
function stream(data,options="") {
  return "<< /Length "+data.length+" "+options+" >>\nstream\n"+data+"\nendstream";
}
function unicode(text) {
  return "<"+Buffer.from(text,"utf16le").swap16().toString("hex")+">";
}
function manual({count=25,padding=0,size="480 640",scanOnly=false}={}) {
  const name=scanOnly?"Scanned atlas":"Field guide";
  const objects=[
    "<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /r >> 1 << /S /D /St 1 >>] >> >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [5 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /FontDescriptor << /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >> /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>",
    "<< /Title ("+name+") >>",
    "<< /Type /Annot /Subtype /Link /Rect [26 476 248 510] /Dest [13 0 R /Fit] >>",
    "<< /Type /Annot /Subtype /Link /Rect [26 416 248 450] /A << /S /URI /URI (https://example.org/reading) >> >>",
    "<< /Type /Annot /Subtype /Link /Rect [26 366 248 400] /A << /S /JavaScript /JS (app.alert) >> >>",
    stream("397A70E5BB64DDEFED223949>", "/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode"),
  ];
  const refs=[];
  for(let n=0;n<count;n++){
    refs.push(objects.length+1+" 0 R");
    const scan=scanOnly||n===2;
    const orient=n===2?" /Rotate 90":"";
    const annot=n===0&&!scan?" /Annots [7 0 R 8 0 R 9 0 R]":"";
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "+size+"] /Resources << /Font << /F1 3 0 R /CN 4 0 R >> /XObject << /Pic 10 0 R >> >> /Contents "+(objects.length+2)+" 0 R"+orient+annot+" >>");
    const content=scan?"q 400 0 0 566 40 35 cm /Pic Do Q":
      n===0?"BT /F1 20 Tf 30 575 Td (Field notes) Tj 0 -30 Td (micro-) Tj 0 -24 Td (scope) Tj 0 -32 Td (Open page two) Tj 0 -62 Td (External reference) Tj ET\n"+
        "BT /F1 16 Tf 260 575 Td (Second column) Tj 0 -23 Td (Last sentence) Tj ET":
      n===1?"BT /CN 24 Tf 30 564 Td "+unicode("中文阅读")+" Tj 0 -32 Td "+unicode("连续翻页")+" Tj ET":
      n===3?"BT /F1 6 Tf 30 540 Td ("+"item ".repeat(28)+") Tj ET":
      "BT /F1 18 Tf 30 540 Td (Section "+n+") Tj ET";
    objects.push(stream(content));
  }
  objects[1]="<< /Type /Pages /Count "+count+" /Kids ["+refs.join(" ")+"] >>";
  return build(objects,{info:6,padding,name:name+".pdf"});
}


async function rejectedFiles(p,start){
  const path=require("node:path");
  const panel=p.locator("#panel");
  const file=sample();
  const cases=[
    [{...file,buffer:Buffer.from("not a pdf file")},/格式无效/],
    [{...file,buffer:file.buffer.subarray(0,file.buffer.length-10)},/不完整/],
    [manual({count:1,size:"100000 100000",scanOnly:true}),/页面尺寸异常/],
    [path.join(__dirname,"fixtures","protected.pdf"),/需要密码/],
    [[file,{...file,name:"second.pdf"}],/单独导入/],
  ];
  for (const [input,why] of cases){
    await start(input);
    await panel.getByText(why).first().waitFor();
    assert.equal(await panel.locator("#confirmPdfImport").count(),0);
    await p.keyboard.press("Escape");
    await panel.waitFor({state:"hidden"});
  }
  await start(manual({count:3,scanOnly:true}));
  await panel.locator("#confirmPdfImport").waitFor();
  assert.match(await panel.innerText(),/3 页 · 0 页可搜索/);
  await p.keyboard.press("Escape");
  await panel.waitFor({state:"hidden"});
  assert.equal(await p.locator(".libBook").count(),5);
  console.log("PDF damaged, oversized, password, mixed selection and scan-only preview cases passed");
}

async function advanced(p,call,start,ready,desktop) {
  await rejectedFiles(p,start);
  const panel=p.locator("#panel"),bar=p.locator(".pdfBar").first();
  const tool=name=>bar.getByRole("button",{name, exact:true});
  const jump=async n=>{
    const input=bar.locator('input');
    await input.fill(String(n));
    await input.press("Enter");
    await ready(n);
    await p.waitForFunction(n=>Number(document.querySelector(".pdfBar input")?.value)===n,n);
  };
  const checkText=async (n,term)=>assert.ok((await p.locator('[data-pdf-page="'+n+'"] .pdfText').textContent()).includes(term));
  const shot=async name=>{
    if(process.env.STUDY_PDF_SCREEN) await p.screenshot({path:process.env.STUDY_PDF_SCREEN+"-"+name+".png",scale:"css"});
  };
  const file=manual();
  const card=p.locator(".libBook").filter({hasText:"Field guide"});
  await start(file);
  await p.waitForSelector("#confirmPdfImport");
  assert.match(await panel.innerText(),/25 页 · 24 页可搜索/);
  await Promise.all([p.waitForEvent("load"),p.click("#confirmPdfImport")]);
  await card.waitFor();
  await p.keyboard.press("Escape");
  await card.locator(".book").click();
  await panel.locator(".row a").first().click();
  await ready(1);
  await shot("first");
  assert.equal(await bar.locator(".pdfLabel").textContent(),"i");
  await checkText(1,"microscope");
  const term="中文阅读连续翻页", hit=(await call("search",{q:term})).hits;
  assert.equal(hit.length,1,"Chinese search spanning a line wrap");
  assert.equal((await call("search",{q:"microscope"})).hits.length,1);
  assert.equal(await p.locator(".pdfLink").count(),2);
  await p.locator(".pdfLink[title^=https]").click();
  if (desktop) {
    const confirmDlg = p.locator("#confirmDialog");
    await confirmDlg.waitFor({state:"visible"});
    assert.match(await confirmDlg.innerText(),/example\.org/);
    await confirmDlg.locator("#confirmCancel").click();
    await confirmDlg.waitFor({state:"hidden"});
  } else {
    await panel.waitFor({state:"visible"});
    assert.match(await panel.innerText(),/example\.org/);
    await panel.getByRole("button",{name:"取消",exact:true}).click();
    await panel.waitFor({state:"hidden"});
  }
  await p.locator('.pdfLink[title="前往文档中的位置"]').click();
  await ready(2);
  await shot("second");
  await checkText(2,term);
  assert.equal(await bar.locator(".pdfLabel").textContent(),"1");
  assert.equal(await p.locator(".pane").first().getAttribute("data-key"),hit[0].id);
  await tool("连续").click();
  await ready(2);
  await ready(1);
  await ready(3);
  assert.ok(await p.locator(".pdfRoot canvas").count()<9);
  const pick=async()=>{
    await p.evaluate(()=>{
      const from=document.querySelector('[data-pdf-page="1"] .pdfText span:last-of-type');
      const to=document.querySelector('[data-pdf-page="2"] .pdfText span');
      const r=new Range();
      r.setStart(from.firstChild,0);
      r.setEnd(to.firstChild,to.firstChild.length);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      to.dispatchEvent(new PointerEvent("pointerup",{bubbles:true}));
    });
    await p.waitForSelector("#pop .swatches");
  };
  await pick();
  await p.locator("#pop .swatches .dot").first().click();
  await p.waitForFunction(()=>document.querySelectorAll(".pdfPage:has(.pdfText mark)").length===2);
  const groups=(await call("load",{since:0})).history.filter(x=>x.pdfGroup);
  assert.equal(groups.length,2);
  assert.equal(groups[0].pdfGroup,groups[1].pdfGroup);
  assert.ok(groups.every(x=>x.pdfBoxes.length && x.pdfBoxes.flat().every(n=>n>=0&&n<=1)));
  assert.notEqual(groups[0].chapter,groups[1].chapter);
  await p.keyboard.press("Control+z");
  await p.waitForFunction(()=>!document.querySelector(".pdfText mark"));
  await pick();
  await p.locator('#pop button:text("注释")').click();
  await p.fill("#text","Across pages");
  await p.locator("#editor .pill").click();
  await p.waitForFunction(()=>document.querySelectorAll(".pdfPage:has(.pdfText mark)").length===2);
  const annotations=(await call("load",{since:0})).history.filter(x=>x.text==="Across pages");
  assert.equal(annotations.length,2);
  assert.ok(annotations[0].pdfGroup&&annotations[0].pdfGroup===annotations[1].pdfGroup);
  await tool("放大").click();
  await ready(2);
  await shot("marks");
  await jump(3);
  await tool("框选笔记").click();
  await p.keyboard.press("Escape");
  assert.equal(await tool("框选笔记").getAttribute("aria-pressed"),"false");
  await p.getByText("此页无文字层，暂不可检索").waitFor();
  assert.ok(await p.locator('[data-pdf-page="3"]').evaluate(el=>el.offsetWidth>el.offsetHeight));
  // Multiple matches have identical 32-character contexts on this page.
  await jump(4);
  const repeated=p.locator('[data-pdf-page="4"] .pdfText');
  await repeated.evaluate(layer=>{
    const node=layer.querySelector("span").firstChild;
    const r=new Range();
    r.setStart(node,60);
    r.setEnd(node,64);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    node.parentElement.dispatchEvent(new PointerEvent("pointerup",{bubbles:true}));
  });
  await p.locator("#pop .swatches .dot").nth(1).click();
  const marked=repeated.locator("mark");
  await marked.waitFor({timeout:4000});
  assert.equal(await marked.textContent(),"item");
  assert.equal(await marked.evaluate(el=>{
    const r=new Range();
    r.selectNodeContents(el.closest(".pdfText"));
    r.setEndBefore(el);
    return r.toString().length;
  }),60,"same phrase must appear at the selected offset");
  await p.keyboard.press("Control+z");
  await marked.waitFor({state:"detached"});
  await jump(23);
  await p.waitForFunction(()=>!document.querySelector('[data-pdf-page="1"]'));
  await p.locator(".pane").first().evaluate(el=>{
    const page=el.querySelector('[data-pdf-page="23"]');
    el.scrollTop=page.offsetTop+page.offsetHeight*1.29+14;
  });
  await p.waitForFunction(()=>document.querySelector(".pdfBar input").value==="24");
  const info=await p.locator(".pane").first().getAttribute("data-key");
  const id=info.split("_")[0];
  await p.waitForFunction(()=>document.querySelector('.pdfPage[data-pdf-page="24"] canvas[data-ready]'));
  await p.waitForTimeout(650);
  const pos=await call("pdf_resume",{id});
  assert.equal(pos.chapter,info);
  assert.ok(Math.abs(pos.fraction-.29)<.02,JSON.stringify(pos));
  assert.ok(await p.locator(".pdfRoot canvas").count()<9);
  await p.reload();
  await p.waitForSelector(".libBook, .pdfBar");
  if(await card.isVisible())await card.locator(".book").click();
  if(await panel.isVisible())await panel.locator(".row a").first().click();
  await ready(24);
  const restored=await p.locator(".pane").first().evaluate(el=>{
    const page=el.querySelector('[data-pdf-page="24"]');
    return (el.scrollTop-page.offsetTop)/page.offsetHeight;
  });
  assert.ok(Math.abs(restored-.29)<.02,"restored fraction "+restored);
  console.log("PDF links, CJK, columns, labels, cross-page highlights, undo, annotations, virtual scroll and resume passed");
  const keyboard=await require("./library-compat.cjs").keyboardNote(p,"microscope");
  assert.ok(keyboard.pdfBoxes?.length>=2,"line wrap geometry was lost");
  await p.locator('[aria-label="搜索全书"]').click();
  await p.fill("#find",term);
  await panel.locator("button.match").filter({hasText:"Field guide"}).first().click();
  await ready(2);
  await p.waitForFunction(()=>CSS.highlights.has("match"));
  const match=await p.evaluate(()=>{
    const [range]=CSS.highlights.get("match");
    return [range.toString(),range.startContainer.parentElement.closest(".pdfPage").dataset.pdfPage];
  });
  assert.deepEqual(match,[term,"2"]);
  await p.waitForTimeout(250);
  assert.equal(await p.locator(".pane").first().getAttribute("data-key"),hit[0].id,"search must keep the matching page active");
  await p.locator(".tools button, .topControls button").filter({hasText:/^分屏$/}).first().click();
  await p.waitForFunction(()=>document.querySelectorAll('.pane [data-pdf-page="2"] canvas[data-ready]').length===2);
  const right=p.locator('.pane[data-side="1"]');
  await right.locator(".pdfBar").getByRole("button",{name:"下页",exact:true}).click();
  await right.locator('[data-pdf-page="3"] canvas[data-ready]').waitFor();
  await p.waitForFunction(()=>document.querySelector('.pane[data-side="1"] .pdfBar input').value==="3");
  assert.equal(await p.locator('.pane[data-side="0"] .pdfBar input').inputValue(),"2");
  assert.equal(await p.locator('.pane[data-side="0"] .pdfPage[data-pdf-page="2"] mark').count(),1);
  await shot("split");
  const rightPage=await right.getAttribute("data-key");
  await p.waitForTimeout(600);
  assert.equal((await call("pdf_resume",{id})).chapter,rightPage);
  // Resizing the other pane should not overwrite the last navigation.
  const left=p.locator('.pane[data-side="0"]');
  await left.evaluate(el=>{el.style.maxWidth=(el.clientWidth-25)+"px";});
  await p.waitForTimeout(650);
  assert.equal((await call("pdf_resume",{id})).chapter,rightPage);
  await left.evaluate(el=>el.style.removeProperty("max-width"));
  console.log("PDF search selection, repeated text and independent split reading passed");

}

async function check(p,host) {
  const fs=require("node:fs");
  const desktop=await p.evaluate(()=>!!window.__TAURI_INTERNALS__);
  const call=(op,args={})=>p.evaluate(({op,args})=>window.__TAURI_INTERNALS__
    ? window.__TAURI_INTERNALS__.invoke("study",{request:{op,...args}})
    : api(op,args),{op,args});
  const chunkSize=(id,seq)=>p.evaluate(async({id,seq})=>{
    const data=window.__TAURI_INTERNALS__
      ? await window.__TAURI_INTERNALS__.invoke("pdf_chunk",{id,seq})
      : await api("pdf_chunk",{id,seq});
    return new Uint8Array(data).length;
  },{id,seq});
  const expectedDigest=require("node:crypto").createHash("sha256").update(sample(1100000).buffer).digest("hex");
  const card=p.locator(".libBook").filter({hasText:"Offline PDF"});
  const ready=n=>p.waitForSelector('[data-pdf-page="'+n+'"] canvas[data-ready=true]');
  const verify=async()=>{
    const response=await call("search",{q:"Portable PDF sample"});
    assert.equal(response.hits.length,1);
    const result=await call("load",{since:0});
    assert.ok(result.history.some(n=>n.text==="PDF annotation" && n.chapter===response.hits[0].id));
    assert.ok(result.history.some(n=>n.text==="PDF region" && n.pdfRect?.length===4));
    const id=response.hits[0].id.split("_")[0];
    const textNote=result.history.find(n=>n.text==="PDF annotation");
    const region=result.history.find(n=>n.text==="PDF region");
    assert.ok(textNote.pdfBoxes?.length);
    if (!desktop) {
      await p.goto(new URL("/#"+textNote.chapter+"?mark="+textNote.id,p.url()).href);
      await p.waitForSelector('.annotations .chosen[data-id="'+textNote.id+'"]');
      await p.waitForSelector('.pdfText mark[data-ids~="'+textNote.id+'"]');
      await p.goto(new URL("/#"+region.chapter+"?mark="+region.id,p.url()).href);
      await p.waitForSelector('.annotations .chosen[data-id="'+region.id+'"]');
      await p.waitForSelector('.pdfRegion[data-ids~="'+region.id+'"]');
    }
    const available=desktop?(await call("catalog")).books:await p.evaluate(()=>books);
    const pdfBook=available.find(b=>b.slug===id);
    assert.equal(pdfBook.pdf.digest,expectedDigest);
    assert.equal(pdfBook.chapters.length,2);
    assert.equal(pdfBook.pdf.readable,1);
    await p.locator('.panehead button[title="返回书架"],.panehead button[title="返回书房"]').first().click();
    await card.waitFor();
    const restoredPosition=await call("pdf_resume",{id});
    assert.equal(restoredPosition.chapter,region.chapter);
    assert.equal(restoredPosition.view.turn,90);
    if(process.env.STUDY_PDF_EXPORT){
      const out=await call("portable");
      fs.copyFileSync(out.path,process.env.STUDY_PDF_EXPORT);
    }
    await call("archive",{id,archive:true});
    assert.equal((await call("search",{q:"Portable PDF sample"})).hits.length,0);
    await call("archive",{id,archive:false});
    const books=desktop?(await call("catalog")).books:await p.evaluate(()=>books);
    const book=books.find(b=>b.slug===id);
    const removed=await call("delete_book",{id,previous:book.stamp});
    assert.equal((await call("search",{q:"Portable PDF sample"})).hits.length,0);
    await assert.rejects(chunkSize(id,0));
    assert.deepEqual(await call("pdf_resume",{id}),{});
    await p.reload();
    await p.waitForSelector(".libBook");
    await call("restore",{name:removed.backup});
    assert.equal((await call("search",{q:"Portable PDF sample"})).hits.length,1);
    assert.ok(await chunkSize(id,1)>0);
    assert.deepEqual(await call("pdf_resume",{id}),restoredPosition);
    console.log("PDF search, archive, delete, chunk removal and restoration passed");
  };
  const panel=p.locator("#panel");
  p.setDefaultTimeout(14000);
  p.on("console",m=>{if (["warning","error"].includes(m.type()))console.log(m.text().slice(0,200));});
  p.on("pageerror",e=>console.log(e.message));
  const start=async file=>{
    await p.locator(".importBtn").click();
    await p.setInputFiles("#files",file);
    await p.click("#doImport");
  };
  try {
    if(process.env.STUDY_PDF_BENCH) return await require('./pdf-benchmark.cjs')(p,host,stream,build,ready);
    if(process.env.STUDY_PDF_ADVANCED) return await advanced(p,call,start,ready,desktop);
    if(process.env.STUDY_PDF_IMPORT){
      const path=process.env.STUDY_PDF_IMPORT;
      if(desktop) await call("import_portable",{path});
      else {
        const res=await p.request.post(new URL("/api/import-portable",p.url()).href,{
          headers:{"Content-Type":"application/zip",Origin:new URL(p.url()).origin},
          data:fs.readFileSync(path)
        });
        assert.ok(res.ok(),await res.text());
      }
      await p.reload();
      await card.waitFor();
      const found=(await call("search",{q:"Portable PDF sample"})).hits;
      const id=found[0].id.split("_")[0];
      const saved=await call("pdf_resume",{id});
      const stored=(await call("load",{since:0})).history;
      assert.equal(saved.chapter,stored.find(n=>n.text==="PDF region").chapter);
      assert.equal(saved.view.turn,90);
      await card.locator(".book").click();
      await panel.locator(".row a").first().click();
      await ready(1);
      await p.waitForSelector(".pdfText mark");
      await p.locator(".pdfBar").getByText("下页").click();
      await ready(2);
      await p.waitForSelector(".pdfRegion");
      console.log("PDF migration, annotations and regions passed");
      await verify();
      return;
    }
    const file=sample(1100000);
    await start(file);
    await p.waitForSelector("#confirmPdfImport");
    assert.match(await panel.innerText(),/2 页 · 1 页可搜索/);
    await panel.getByRole("button",{name:"取消",exact:true}).click();
    await p.keyboard.press("Escape");
    assert.equal(await p.locator(".libBook").count(),5);
    await start(file);
    await Promise.all([p.waitForEvent("load"),p.click("#confirmPdfImport")]);
    await card.waitFor();
    await p.keyboard.press("Escape");
    await start(file);
    await panel.getByRole("button",{name:"打开已有图书"}).click();
    assert.equal((await call("search",{q:"Portable PDF sample"})).hits.length,1);
    await ready(1);
    assert.equal(await p.locator(".pdfText").textContent(),"Portable PDF sample");
    await p.locator(".pdfText span").first().evaluate(el=>{
      getSelection().selectAllChildren(el);
      el.dispatchEvent(new PointerEvent("pointerup",{bubbles:true}));
    });
    await p.locator('#pop button:text("注释")').click();
    await p.fill("#text","PDF annotation");
    await p.locator("#editor .pill").click();
    await p.waitForSelector(".pdfText mark");
    await p.locator(".pdfBar").getByText("旋转",{exact:true}).click();
    await ready(1);
    assert.ok(await p.locator(".pdfRoot").evaluate(el=>el.offsetWidth>el.offsetHeight));
    await p.locator(".pdfBar").getByText("书签目录").click();
    await p.locator(".pdfBookmarks button").first().click();
    await ready(2);
    await p.getByText("此页无文字层，暂不可检索").waitFor();
    await p.locator(".pdfBar").getByText("框选笔记").click();
    await ready(2);
    let bounds=await p.locator(".pdfSurface").boundingBox();
    if (!bounds) {
      await ready(2);
      bounds=await p.locator(".pdfSurface").boundingBox();
    }
    const x=bounds.x+40,y=bounds.y+80;
    await p.mouse.move(x,y);
    await p.mouse.down();
    // A late layout resize must not discard the element holding pointer capture.
    await p.locator(".pane").first().evaluate(el=>{el.style.maxWidth=(el.clientWidth-10)+"px";});
    await p.waitForTimeout(220);
    await p.mouse.move(x+90,y+40,{steps:4});
    await p.mouse.up();
    await p.locator(".pane").first().evaluate(el=>el.style.removeProperty("max-width"));
    await p.fill("#text","PDF region",{timeout:3500});
    await p.locator("#editor .pill").click();
    await p.waitForSelector(".pdfRegion");
    await p.locator(".pdfBar").getByText("上页").click();
    await ready(1);
    await p.waitForSelector(".pdfText mark");
    await p.reload();
    await p.waitForSelector(".libBook, .pdfBar");
    if (await card.isVisible()) await card.locator(".book").click();
    if (await panel.isVisible()) await panel.locator(".row a").first().click();
    await ready(1);
    await p.waitForSelector(".pdfText mark");
    await p.locator(".pdfBar").getByText("下页").click();
    await ready(2);
    await p.waitForSelector(".pdfRegion");
    console.log("PDF preview, cancel, import, annotations, rotation, bookmark, region and reload passed");
    await verify();
  } catch(e) {
    console.log((await p.locator("body").innerText()).slice(-180));
    throw e;
  }
}
module.exports={check,sample,manual};
