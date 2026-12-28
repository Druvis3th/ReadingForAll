const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { checkOriginals } = require("./epub-compat.cjs");

const cwd = path.resolve(__dirname, "../..");
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^STUDY_(TEST_|EPUB_|PDF_|LIBRARY_SAMPLE|RECOVERY_STAGE|RELEASE_SAMPLES)/.test(key) ||
      ["LEGACY_DB", "ISM_FIXTURE"].includes(key)) delete env[key];
}
function run(target, options) {
  execFileSync(process.execPath, [target], {
    cwd, windowsHide: true, stdio: "inherit",
    env: { ...env, STUDY_TEST_EPUB: "1", ...options },
  });
}

const web = "app/books.cjs", desktop = "desktop/tests/native.cjs";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rfa-epub-test-"));
try {
  for (const [source, destination] of [[web, desktop], [desktop, web]]) {
    for (const originals of [false, true]) {
      console.log(source, "->", destination, { originals });
      const file = path.join(dir, path.basename(source) + "-" + originals + ".zip");
      const flags = originals ? { STUDY_EPUB_ORIGINALS: "1" } : {};
      run(source, { ...flags, STUDY_EPUB_EXPORT: file });
      checkOriginals(file, originals);
      run(destination, { ...flags, STUDY_EPUB_IMPORT: file });
    }
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
