// Review inputs for a Windows build. A declared license is not a distribution approval.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const desktop = path.join(root, "desktop");
const records = new Map();
function add(source, name, version, license) {
  const key = [source,name,version].join("/");
  records.set(key, {source,name,version,license:license || null});
}
for (const dir of [root, desktop]) {
  const packages = require(path.join(dir,"package-lock.json")).packages;
  for (const [location, entry] of Object.entries(packages)) {
    if (!location || entry.dev) continue;
    if (dir === root && location !== "node_modules/pdfjs-dist") continue;
    const file = path.join(dir,location,"package.json");
    if (entry.optional && !fs.existsSync(file)) continue;
    const pkg = require(file);
    assert.equal(pkg.version,entry.version,location + " differs from lockfile");
    add(dir === root ? "offline-pdf" : "desktop-npm",pkg.name,pkg.version,pkg.license);
  }
}
const tree = execFileSync("cargo", [
  "tree","--locked","--offline","--features","custom-protocol","--edges","normal",
  "--prefix","none","--format","{p}|{l}",
], {cwd:path.join(desktop,"src-tauri"),encoding:"utf8"});
for (const line of tree.trimEnd().split(/\r?\n/).slice(1)) {
  const fields = line.replace(/ \(\*\)$/,"").match(/^([\w-]+) v([^\s|]+)(?: \(proc-macro\))?\|(.*)$/);
  assert(fields,"Review unexpected Cargo dependency " + line);
  add("desktop-cargo",...fields.slice(1));
}
const dependencies = [...records.entries()].sort(([a],[b])=>a.localeCompare(b,"en")).map(([,v])=>v);
const vendor = fs.readdirSync(path.join(__dirname,"vendor")).sort().map(name=>{
  const bytes = fs.readFileSync(path.join(__dirname,"vendor",name));
  return {name,sha256:require("node:crypto").createHash("sha256").update(bytes).digest("hex")};
});
const inventory = {version:require("../desktop/package.json").version,dependencies,vendor};
const dir = path.join(desktop,"src-tauri/target/internal");
fs.mkdirSync(dir,{recursive:true});
const output = path.join(dir,"dependencies.json");
fs.writeFileSync(output,JSON.stringify(inventory,null,2)+"\n");
console.log(output,dependencies.length,"dependencies,",vendor.length,"vendor files");
for (const {name,version,license} of dependencies)
  if (!license) console.warn("Review missing license:",name,version);
