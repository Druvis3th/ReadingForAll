// Keep both clients on the same generated samples and portable backups.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawnSync} = require("node:child_process");

function run(target,flags) {
  const env = {...process.env};
  for (const key of Object.keys(env)) {
    if (key.startsWith("STUDY_PDF_") || key.startsWith("STUDY_TEST_") ||
        ["LEGACY_DB", "ISM_FIXTURE"].includes(key)) delete env[key];
  }
  const result = spawnSync(process.execPath,[target],{
    cwd:path.resolve(__dirname,"../.."), windowsHide:true, stdio:"inherit",
    env:{...env,STUDY_TEST_PDF:"1",...flags},
  });
  if (result.error) throw result.error;
  if (result.status!==0) throw Error(target+" failed with exit code "+result.status);
}

const web="app/books.cjs", native="desktop/tests/native.cjs";
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"rfa-pdf-test-"));
const fromWeb=path.join(dir,"web.zip"),fromDesktop=path.join(dir,"desktop.zip");
try {
  console.log("PDF web -> desktop -> web");
  run(web,{STUDY_PDF_EXPORT:fromWeb});
  run(native,{STUDY_PDF_IMPORT:fromWeb,STUDY_PDF_EXPORT:fromDesktop});
  run(web,{STUDY_PDF_IMPORT:fromDesktop});
  console.log("PDF native import");
  run(native,{});
  for (const client of [web,native]) {
    console.log("PDF extended cases",client);
    run(client,{STUDY_PDF_ADVANCED:"1"});
  }
} finally {
  if (path.dirname(dir)===path.resolve(os.tmpdir()) && path.basename(dir).startsWith("rfa-pdf-test-"))
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});
}
