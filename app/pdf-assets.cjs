// Check or refresh the exact PDF.js runtime shipped with both offline apps.
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const source = path.join(root, "node_modules/pdfjs-dist");
const dest = path.join(__dirname, "public/pdfjs");
const version = require("../package.json").dependencies["pdfjs-dist"];
const write = process.argv.includes("--write");
const seen = new Set();

if (require("pdfjs-dist/package.json").version !== version)
  throw Error("PDF.js version mismatch. Run npm ci in the repository root.");
function asset(name, bytes) {
  seen.add(name);
  const target = path.join(dest,name);
  if (write) {
    fs.mkdirSync(path.dirname(target), {recursive:true});
    fs.writeFileSync(target,bytes);
  }
  if (!fs.existsSync(target) || !fs.readFileSync(target).equals(bytes))
    throw Error("Unexpected offline asset "+name+". Run npm run pdf:assets to refresh.");
}
asset("VERSION", Buffer.from("pdfjs-dist "+version+"\n"));
for (const [name, file] of [["LICENSE","LICENSE"],["pdf.js","build/pdf.min.mjs"],
                           ["pdf.worker.js","build/pdf.worker.min.mjs"]])
  asset(name,fs.readFileSync(path.join(source,file)));
for (const folder of ["cmaps","iccs","wasm","standard_fonts"]) {
  for (const file of fs.readdirSync(path.join(source,folder))) {
    const name=path.join(folder,file);
    asset(name,fs.readFileSync(path.join(source,name)));
  }
}
for (const file of fs.readdirSync(dest,{recursive:true})) {
  if (!seen.has(file) && fs.statSync(path.join(dest,file)).isFile())
    throw Error("Review stale PDF.js asset "+file);
}
console.log("PDF.js "+version+" verified "+seen.size+" local files, including licenses.");
