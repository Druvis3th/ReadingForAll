// Run from the repository root after desktop/build.ps1.
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const cwd = path.resolve(__dirname, "..");
const env = { ...process.env };
if (env.STUDY_EXE) env.STUDY_EXE = path.resolve(env.STUDY_EXE);
for (const name of ["STUDY_TEST_MIXED", "LEGACY_DB", "ISM_FIXTURE", "STUDY_LIBRARY_SAMPLE", "STUDY_TEST_DELETE", "STUDY_TEST_EPUB",
                    "STUDY_TEST_GUIDE", "STUDY_TEST_READING", "STUDY_TEST_PDF", "STUDY_TEST_RECOVERY", "STUDY_RECOVERY_STAGE", "STUDY_PDF_ADVANCED",
                    "STUDY_PDF_IMPORT", "STUDY_PDF_EXPORT", "STUDY_EPUB_IMPORT", "STUDY_EPUB_EXPORT",
                    "STUDY_EPUB_ORIGINALS", "STUDY_TEST_UX", "STUDY_RELEASE_SAMPLES", "STUDY_TEST_TRANSLATION"])
  delete env[name];
const fs = require("node:fs");
const os = require("node:os");
const quick = process.argv.includes("--quick");
const benchmark = process.argv.includes("--benchmark");
const mode = quick ? "quick" : benchmark ? "benchmark" : "full";
const metadata = (cmd, ...args) => {
  const r = spawnSync(cmd, args, { cwd, env, windowsHide: true, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};
if (!quick && !env.STUDY_EXE)
  env.STUDY_EXE = path.join(cwd, "desktop/src-tauri/target/debug/study-desktop.exe");
const report = {
  mode, started: new Date().toISOString(), commit: metadata("git", "rev-parse", "HEAD"),
  dirty: !!metadata("git", "status", "--porcelain"), version: require("../desktop/package.json").version,
  sha256: env.STUDY_EXE && fs.statSync(env.STUDY_EXE, { throwIfNoEntry: false })?.isFile()
    ? require("node:crypto").createHash("sha256").update(fs.readFileSync(env.STUDY_EXE)).digest("hex") : null,
  platform: [os.platform(), os.release(), os.arch()], node: process.version,
  python: metadata(env.ISM_TEST_PYTHON || "python", "--version"), rust: metadata("rustc", "--version"),
  cases: [], exitCode: null,
};
const folder = path.join(cwd, "test-results");
fs.mkdirSync(folder, { recursive: true });
const file = path.join(folder, mode + "-" + Date.now() + "-" + process.pid + ".json");
console.log("Report", path.basename(file));
const write = () => fs.writeFileSync(file, JSON.stringify(report, null, 2));
write();
process.on("exit", code => {
  report.exitCode = code;
  report.finished = new Date().toISOString();
  write();
});
if (env.STUDY_EXE && !report.sha256) {
  report.failure = "STUDY_EXE missing or invalid";
  console.error(report.failure);
  process.exit(2);
}
function run(command, args, flags = {}) {
  console.log(">", command, ...args, ...Object.keys(flags));
  const start = Date.now();
  const result = spawnSync(command, args, {
    cwd, env: { ...env, ...flags }, windowsHide: true,
    stdio: benchmark ? ["ignore", "pipe", "inherit"] : "inherit", encoding: "utf8",
  });
  if (benchmark) {
    process.stdout.write(result.stdout || "");
    report.measurements = (result.stdout || "").split(/\r?\n/)
      .filter(line => line.startsWith("RFA_RESULT "))
      .map(line => JSON.parse(line.slice("RFA_RESULT ".length)));
  }
  const task = [command === process.execPath ? args[0] : path.basename(command), ...Object.keys(flags), flags.STUDY_RECOVERY_STAGE].filter(Boolean).join(" ");
  report.cases.push({ task, ms: Date.now() - start, exitCode: result.status });
  if (result.status !== 0)
    report.failure = task + " failed (" + (result.error?.code || result.signal || result.status) + ")";
  write();
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
if (benchmark) {
  run(process.execPath, ["desktop/tests/library-benchmark.cjs"]);
  process.exit(0);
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
  run(process.execPath, [target], {STUDY_TEST_RECOVERY: "1"});
}
for (const stage of ["uncommitted", "committed"]) {
  run(process.execPath, ["desktop/tests/native.cjs"], {STUDY_RECOVERY_STAGE: stage});
}
run(process.execPath, ["desktop/tests/epub-roundtrip.cjs"]);
run(process.execPath, ["desktop/tests/pdf-roundtrip.cjs"]);
for (const name of ["app/smoke", "app/features", "app/interaction", "app/books",
                    "app/test_state_web", "app/test_phase2_web", "desktop/tests/export",
                    "desktop/tests/native", "desktop/tests/state", "desktop/tests/phase2",
                    "desktop/tests/portable"])
  run(process.execPath, [name + ".cjs"]);
run(process.execPath, ["desktop/tests/mixed.cjs"]);
run(process.execPath, ["desktop/tests/tabs-and-html.cjs"]);
run(process.execPath, ["desktop/tests/marks-isolation.cjs"]);
run(process.execPath, ["desktop/tests/native.cjs"], {STUDY_TEST_TRANSLATION: "1"});
