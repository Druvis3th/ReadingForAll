// Check the desktop package, lockfiles, and (in --release mode) docs and PE metadata.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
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

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, "package.json"), "utf8"));
const lock = JSON.parse(fs.readFileSync(path.join(desktopDir, "package-lock.json"), "utf8"));
const config = JSON.parse(fs.readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf8"));

function cargoField(file, section, field) {
  const source = fs.readFileSync(path.join(tauriDir, file), "utf8");
  const pkgBlock = source.split(/^\[+/m).find(block => section.test(block));
  assert(pkgBlock, file + " missing desktop package");
  return pkgBlock.match(new RegExp(`^${field}\\s*=\\s*"([^"]+)"`, "m"))?.[1];
}

const versions = {
  "package-lock.json": lock.version,
  "package-lock.json root": lock.packages[""].version,
  "tauri.conf.json": config.version,
  "Cargo.toml": cargoField("Cargo.toml", /^package\]/, "version"),
  "Cargo.lock": cargoField("Cargo.lock", /^package\]\]\s+name\s*=\s*"study-desktop"/, "version"),
};

assert(pkg.version, "desktop/package.json missing version");
for (const [name, value] of Object.entries(versions))
  assert.equal(value, pkg.version, name + " must match desktop/package.json");

if (releaseMode) {
  const licensePath = path.join(repoRoot, "LICENSE");
  assert(fs.existsSync(licensePath), "LICENSE missing at repository root");
  const licenseText = fs.readFileSync(licensePath, "utf8");
  assert(
    licenseText.includes("MIT License") && licenseText.includes("Permission is hereby granted, free of charge"),
    "LICENSE must contain standard MIT License text"
  );
  assert.equal(rootPkg.license, "MIT", "package.json license must be MIT");
  assert.equal(pkg.license, "MIT", "desktop/package.json license must be MIT");
  assert.equal(cargoField("Cargo.toml", /^package\]/, "license"), "MIT", "Cargo.toml license must be MIT");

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

  const manifestPath = path.join(repoRoot, "books", "manifest.json");
  assert(fs.existsSync(manifestPath), "books/manifest.json missing");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert(Array.isArray(manifest.books) && manifest.books.length === 5, "books/manifest.json must declare 5 built-in volumes");
  for (const entry of manifest.books) {
    assert(entry.slug && entry.file && entry.name && entry.htmlSha256, "Incomplete volume entry in books/manifest.json");
    const htmlPath = path.join(repoRoot, entry.file);
    assert(fs.existsSync(htmlPath), "Built-in volume HTML missing: " + entry.file);
    const actualSha = crypto.createHash("sha256").update(fs.readFileSync(htmlPath)).digest("hex").toUpperCase();
    assert.equal(actualSha, String(entry.htmlSha256).toUpperCase(), "SHA-256 mismatch for " + entry.file);
  }
  for (const legacyDir of ["ismism-realism", "ismism-metaphysics", "ismism-idealism", "ismism-praxis", "ismism-modernity"]) {
    assert(!fs.existsSync(path.join(repoRoot, legacyDir)), "Legacy unlicensed volume directory must not exist: " + legacyDir);
  }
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
