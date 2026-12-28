// Run from the repository root after desktop/build.ps1.
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const cwd = path.resolve(__dirname, "..");
const env = { ...process.env };
for (const name of ["LEGACY_DB", "ISM_FIXTURE", "STUDY_LIBRARY_SAMPLE", "STUDY_TEST_DELETE", "STUDY_TEST_EPUB",
                    "STUDY_TEST_GUIDE", "STUDY_TEST_READING", "STUDY_TEST_PDF", "STUDY_TEST_RECOVERY", "STUDY_RECOVERY_STAGE", "STUDY_PDF_ADVANCED",
                    "STUDY_PDF_IMPORT", "STUDY_PDF_EXPORT", "STUDY_EPUB_IMPORT", "STUDY_EPUB_EXPORT",
                    "STUDY_EPUB_ORIGINALS", "STUDY_TEST_UX", "STUDY_RELEASE_SAMPLES"])
  delete env[name];
function run(command, args, flags = {}) {
  console.log(">", command, ...args, ...Object.keys(flags));
  const result = spawnSync(command, args, {
    cwd, env: { ...env, ...flags }, stdio: "inherit", windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
run(process.execPath, ["app/check-version.cjs"]);
run(process.execPath, ["app/pdf-assets.cjs"]);
run(process.execPath, ["desktop/node_modules/vue-tsc/bin/vue-tsc.js", "--noEmit", "-p", "desktop/tsconfig.json"]);
run(env.ISM_TEST_PYTHON || "python", ["-B", "-m", "unittest", "discover", "-s", "app", "-p", "test_*.py"]);
run("cargo", ["test", "--locked", "--features", "custom-protocol", "--manifest-path", "desktop/src-tauri/Cargo.toml"]);
if (process.argv.includes("--quick")) {
  console.log("Quick checks passed. UI and migration suites excluded.");
  process.exit(0);
}
for (const target of ["app/books.cjs", "desktop/tests/native.cjs"]) {
  run(process.execPath, [target], {STUDY_TEST_GUIDE: "1"});
  run(process.execPath, [target], {STUDY_TEST_READING: "1"});
  run(process.execPath, [target], {STUDY_TEST_UX: "1"});
  run(process.execPath, [target], {STUDY_TEST_DELETE: "1"});
  run(process.execPath, [target], {STUDY_TEST_EPUB: "1"});
  run(process.execPath, [target], {STUDY_TEST_RECOVERY: "1"});
}
for (const stage of ["uncommitted", "committed"]) {
  run(process.execPath, ["desktop/tests/native.cjs"], {STUDY_RECOVERY_STAGE: stage});
}
run(process.execPath, ["desktop/tests/pdf-roundtrip.cjs"]);
for (const name of ["app/smoke", "app/features", "app/interaction", "app/books",
                    "app/test_state_web", "app/test_phase2_web", "desktop/tests/export",
                    "desktop/tests/native", "desktop/tests/state", "desktop/tests/phase2",
                    "desktop/tests/portable"])
  run(process.execPath, [name + ".cjs"]);
