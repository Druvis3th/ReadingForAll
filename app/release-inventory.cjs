// Review inputs for a Windows build. A declared license is not a distribution approval.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const desktop = path.join(root, "desktop");
function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return null;
  const val = process.argv[index + 1];
  assert(val && !val.startsWith("--"), flag + " requires a value");
  return val;
}
const channel = argValue("--channel") || "internal";
assert(channel === "internal" || channel === "release", "Unsupported --channel: " + channel);
const outDir = path.resolve(argValue("--out") || path.join(desktop, "src-tauri/target/internal"));
const records = new Map();
const texts = new Map();
const cargoHome = process.env.CARGO_HOME || path.join(require("node:os").homedir(),".cargo");
const registry = path.join(cargoHome,"registry/src");
const registries = fs.readdirSync(registry).map(d=>path.join(registry,d));
const supplemental = new Map([
  ["alloc-stdlib-0.3.0","alloc-stdlib-LICENSE"],
  ["webview2-com-0.39.1","webview2-rs-LICENSE"],
  ["webview2-com-sys-0.39.1","webview2-rs-LICENSE"],
  ["webview2-com-macros-0.8.1","webview2-rs-LICENSE"],
  ["selectors-0.41.0","MPL-2.0"],
]);
function include(file, label) {
  const text = fs.readFileSync(file,"utf8").trim();
  assert(text && !text.includes("\0"),"Invalid notice: "+label);
  if (!texts.has(text)) texts.set(text,[]);
  texts.get(text).push(label);
}
function add(source, name, version, license, folder) {
  const key = [source,name,version].join("/");
  if (records.has(key)) return;
  if (!folder) {
    const candidates = registries.map(r=>path.join(r,name+"-"+version)).filter(f=>fs.existsSync(f));
    assert.equal(candidates.length,1,"Expected a unique cached Cargo source for "+name);
    folder=candidates[0];
  }
  const notices=fs.readdirSync(folder,{withFileTypes:true})
    .filter(f=>f.isFile() && /^(licen[cs]e|copying|notice|copyright)([._-]|$)/i.test(f.name))
    .map(f=>f.name).sort();
  for (const file of notices) include(path.join(folder,file),key+"/"+file);
  const extra=source==="desktop-cargo" && supplemental.get(name+"-"+version);
  if(extra && !notices.length){
    include(path.join(desktop,"third-party",extra),key+"/"+extra);
    notices.push(extra);
  }
  records.set(key, {source,name,version,license:license || null,notices});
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
    add(dir === root ? "offline-pdf" : "desktop-npm",pkg.name,pkg.version,pkg.license,path.dirname(file));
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
  if (/license/i.test(name)) include(path.join(__dirname,"vendor",name),"app/vendor/"+name);
  const bytes = fs.readFileSync(path.join(__dirname,"vendor",name));
  return {name,sha256:require("node:crypto").createHash("sha256").update(bytes).digest("hex")};
});
const python=fs.readFileSync(path.join(root,"requirements.txt"),"utf8").split(/\r?\n/)
  .map(line=>line.trim()).filter(line=>line && !line.startsWith("#")).map(line=>{
    assert.equal(line,"mistune==3.3.4","Review Python license before updating the inventory");
    include(path.join(desktop,"third-party/mistune-3.3.4-LICENSE"),"web-python/mistune/3.3.4/LICENSE");
    return {name:"mistune",version:"3.3.4",license:"BSD-3-Clause"};
  });
const inventory = {version:require("../desktop/package.json").version,dependencies,vendor,python};
const dir = outDir;
fs.mkdirSync(dir,{recursive:true});
const output = path.join(dir,"dependencies.json");
fs.writeFileSync(output,JSON.stringify(inventory,null,2)+"\n");
const pdf=path.join(__dirname,"public/pdfjs");
for (const file of fs.readdirSync(pdf,{recursive:true}).sort()) {
  if (path.basename(file).startsWith("LICENSE")) include(path.join(pdf,file),"pdfjs/"+file.replaceAll("\\","/"));
}
const missing=dependencies.filter(d=>!d.notices.length || !d.license);
const labels=missing.map(d=>d.name+" "+d.version+" ("+d.license+")");
const noticeHeader = channel === "release"
  ? "ReadingForAll "+inventory.version+" — Third-party licenses and notices"
  : "ReadingForAll "+inventory.version+" — Internal review only";
fs.writeFileSync(path.join(dir,"THIRD-PARTY-NOTICES.txt"),[
  noticeHeader,
  "See dependencies.json for declared licenses. Missing declarations or standalone texts: "+missing.length,
  ...labels,...Array.from(texts,([text,files])=>files.join("\n")+"\n\n"+text),
].join("\n\n========================================\n\n")+"\n");
console.log("Review missing declarations or license files:",labels.join(", ")||"none");
console.log(output,dependencies.length,"dependencies,",vendor.length,"vendor files");
for (const {name,version,license} of dependencies)
  if (!license) console.warn("Review missing license:",name,version);
if(missing.length) process.exitCode=1;
