// Check the desktop package and both lockfiles before producing release binaries.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "../desktop/src-tauri");
const pkg = require("../desktop/package.json");
const lock = require("../desktop/package-lock.json");
const config = require("../desktop/src-tauri/tauri.conf.json");
function version(file, section) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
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
console.log("Desktop version verified:", pkg.version);
