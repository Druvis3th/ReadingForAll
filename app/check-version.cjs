// Check the desktop package, lockfiles, and (in --release mode) docs and PE metadata.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return null;
  const val = process.argv[index + 1];
  assert(val && !val.startsWith("--"), flag + " requires a value");
  return val;
}

const repoRoot = path.resolve(argValue("--root") || path.join(__dirname, ".."));
const desktopDir = path.join(repoRoot, "desktop");
const tauriDir = path.join(desktopDir, "src-tauri");
const releaseMode = process.argv.includes("--release");
const exeArg = argValue("--exe");

const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, "package.json"), "utf8"));
const lock = JSON.parse(fs.readFileSync(path.join(desktopDir, "package-lock.json"), "utf8"));
const config = JSON.parse(fs.readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf8"));

function version(file, section) {
  const source = fs.readFileSync(path.join(tauriDir, file), "utf8");
  const pkgBlock = source.split(/^\[+/m).find(block => section.test(block));
  assert(pkgBlock, file + " missing desktop package");
  return pkgBlock.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
}

const versions = {
  "package-lock.json": lock.version,
  "package-lock.json root": lock.packages[""].version,
  "tauri.conf.json": config.version,
  "Cargo.toml": version("Cargo.toml", /^package\]/),
  "Cargo.lock": version("Cargo.lock", /^package\]\]\s+name\s*=\s*"study-desktop"/),
};

assert(pkg.version, "desktop/package.json missing version");
for (const [name, value] of Object.entries(versions))
  assert.equal(value, pkg.version, name + " must match desktop/package.json");

if (releaseMode) {
  const changelogPath = path.join(desktopDir, "CHANGELOG.md");
  assert(fs.existsSync(changelogPath), "desktop/CHANGELOG.md missing");
  const changelog = fs.readFileSync(changelogPath, "utf8");
  const escapedVersion = pkg.version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert(
    new RegExp(`^#{1,2}\\s+.*\\b${escapedVersion}\\b`, "m").test(changelog),
    `desktop/CHANGELOG.md must contain a heading for version ${pkg.version}`
  );
  assert(/^\s*-\s+\S+/m.test(changelog), "desktop/CHANGELOG.md must contain release notes entries");

  const desktopReadmePath = path.join(desktopDir, "README.md");
  assert(fs.existsSync(desktopReadmePath), "desktop/README.md missing");
  const desktopReadme = fs.readFileSync(desktopReadmePath, "utf8");
  for (const required of ["study-root", "WebView2", "回退", "备份"]) {
    assert(desktopReadme.includes(required), `desktop/README.md missing required guidance: ${required}`);
  }

  const rootReadmePath = path.join(repoRoot, "README.md");
  assert(fs.existsSync(rootReadmePath), "README.md missing");
  const rootReadme = fs.readFileSync(rootReadmePath, "utf8");
  for (const required of ["requirements.txt", "app/python_lib", "app/server.py"]) {
    assert(rootReadme.includes(required), `README.md missing required web setup guidance: ${required}`);
  }

  const thirdPartyPath = path.join(desktopDir, "third-party", "README.md");
  assert(fs.existsSync(thirdPartyPath), "desktop/third-party/README.md missing");
  assert(fs.readFileSync(thirdPartyPath, "utf8").trim().length > 0, "desktop/third-party/README.md is empty");
}

if (exeArg) {
  const exePath = path.resolve(exeArg);
  assert(fs.existsSync(exePath), "Executable not found: " + exePath);
  if (process.platform === "win32") {
    const raw = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `$v=(Get-Item -LiteralPath $env:RFA_CHECK_EXE).VersionInfo; @{product=$v.ProductVersion;file=$v.FileVersion}|ConvertTo-Json -Compress`,
      ],
      { env: { ...process.env, RFA_CHECK_EXE: exePath }, encoding: "utf8", windowsHide: true }
    ).trim();
    const info = JSON.parse(raw);
    assert.equal(info.product, pkg.version, "PE ProductVersion must match desktop/package.json");
    assert.equal(info.file, pkg.version, "PE FileVersion must match desktop/package.json");
  }
}

console.log(
  "Desktop version verified:",
  pkg.version + (releaseMode ? " (release docs checked)" : "") + (exeArg ? " (PE checked)" : "")
);
