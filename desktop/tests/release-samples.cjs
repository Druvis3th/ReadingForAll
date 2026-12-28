// Explicit opt-in only. Do not write book contents or screenshots to the report.
const assert = require("node:assert/strict");
const path = require("node:path");
module.exports = async function samples(p) {
  p.setDefaultTimeout(90000);
  const files=JSON.parse(process.env.STUDY_RELEASE_SAMPLES);
  assert(Array.isArray(files) && files.length);
  const panel=p.locator("#panel");
  for(const [i,file] of files.entries()){
    const ext=path.extname(file).toLowerCase();
    assert([".epub",".pdf"].includes(ext));
    const label="验收样本"+(i+1);
    await p.click(".importBtn");
    await p.setInputFiles("#files",file);
    await p.fill("#metaname",label);
    await p.click("#doImport");
    if(ext===".pdf")
      await Promise.all([p.waitForEvent("load"),p.click("#confirmPdfImport")]);
    else
      await panel.getByRole("button",{name:"确认导入"}).click();
    const card=p.locator(".libBook").filter({hasText:label});
    await card.waitFor();
    await p.keyboard.press("Escape");
    await card.locator(".book").click();
    await panel.getByRole("button",{name:"开始阅读"}).click();
    const body=p.locator(ext===".pdf"?".pdfSurface":"article").first();
    await body.waitFor();
    await p.reload();
    await body.waitFor();
    if(ext===".pdf") await p.locator(".pdfBar").getByText("下页",{exact:true}).click();
    else await p.getByRole("button",{name:/下一章/}).first().click();
    await body.waitFor();
    await p.click(".logo");
    await card.waitFor();
    console.log("Release sample",i+1,ext,"import, open and reload passed");
  }
};
