// Verifies formal release packaging guardrails, ZIP manifest/privacy/hash checks,
// clean-environment Web Markdown import (without global site-packages), and offline ZIP launch.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const net = require("node:net");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright-core");

const root = path.resolve(__dirname, "../..");
const python = process.env.ISM_TEST_PYTHON || "python";
const defaultReleaseExe = path.join(root, "desktop/src-tauri/target/release/study-desktop.exe");
const releaseExe = process.env.STUDY_EXE ? path.resolve(process.env.STUDY_EXE) : defaultReleaseExe;
const ps = "powershell.exe";
const expectedEntries = [
  "StudyReader.exe",
  "study-root",
  "LICENSE",
  "README.md",
  "PDF.js-LICENSE",
  "CHANGELOG.md",
  "THIRD-PARTY.md",
  "THIRD-PARTY-NOTICES.txt",
  "dependencies.json",
];

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").toUpperCase();
}

function runSync(cmd, args, opts = {}) {
  return cp.spawnSync(cmd, args, {
    cwd: root,
    windowsHide: true,
    encoding: "utf8",
    ...opts,
  });
}

function testVersionAndDocsChecks(tmp) {
  const positive = runSync(process.execPath, [
    "app/check-version.cjs",
    "--release",
    ...(fs.existsSync(releaseExe) ? ["--exe", releaseExe] : []),
  ]);
  assert.equal(positive.status, 0, "check-version --release failed: " + positive.stderr + positive.stdout);

  // Build minimal isolated fixture to test negative version/docs rejections without touching repo.
  const fakeRoot = path.join(tmp, "fake-version-repo");
  const copyFile = rel => {
    const dest = path.join(fakeRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(root, rel), dest);
  };
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "books/manifest.json"), "utf8"));
  for (const rel of [
    "LICENSE",
    "package.json",
    "README.md",
    "books/manifest.json",
    ...manifest.books.map(b => b.file),
    "desktop/package.json",
    "desktop/package-lock.json",
    "desktop/CHANGELOG.md",
    "desktop/README.md",
    "desktop/third-party/README.md",
    "desktop/src-tauri/tauri.conf.json",
    "desktop/src-tauri/Cargo.toml",
    "desktop/src-tauri/Cargo.lock",
  ]) {
    copyFile(rel);
  }
  const ok = runSync(process.execPath, ["app/check-version.cjs", "--release", "--root", fakeRoot]);
  assert.equal(ok.status, 0, "Isolated release check should pass: " + ok.stderr);

  // 1) Version mismatch in tauri.conf.json
  const confPath = path.join(fakeRoot, "desktop/src-tauri/tauri.conf.json");
  const origConf = fs.readFileSync(confPath, "utf8");
  fs.writeFileSync(confPath, origConf.replace(/"version":\s*"[^"]+"/, '"version": "9.9.9"'));
  const badVer = runSync(process.execPath, ["app/check-version.cjs", "--release", "--root", fakeRoot]);
  assert.notEqual(badVer.status, 0, "Version mismatch must be rejected");
  fs.writeFileSync(confPath, origConf);

  // 2) Missing version heading in CHANGELOG.md
  const clPath = path.join(fakeRoot, "desktop/CHANGELOG.md");
  const origCl = fs.readFileSync(clPath, "utf8");
  fs.writeFileSync(clPath, "# ReadingForAll 0.0.1\n\n- Old notes\n");
  const badCl = runSync(process.execPath, ["app/check-version.cjs", "--release", "--root", fakeRoot]);
  assert.notEqual(badCl.status, 0, "Missing version in CHANGELOG.md must be rejected");
  fs.writeFileSync(clPath, origCl);

  // 3) Missing rollback guidance in desktop/README.md
  const readmePath = path.join(fakeRoot, "desktop/README.md");
  const origReadme = fs.readFileSync(readmePath, "utf8");
  fs.writeFileSync(readmePath, "# Desktop\nstudy-root WebView2 备份\n");
  const badReadme = runSync(process.execPath, ["app/check-version.cjs", "--release", "--root", fakeRoot]);
  assert.notEqual(badReadme.status, 0, "Missing rollback guidance in desktop/README.md must be rejected");
  fs.writeFileSync(readmePath, origReadme);

  // 4) Non-MIT LICENSE must be rejected
  const licPath = path.join(fakeRoot, "LICENSE");
  const origLic = fs.readFileSync(licPath, "utf8");
  fs.writeFileSync(licPath, "Proprietary License\n");
  const badLic = runSync(process.execPath, ["app/check-version.cjs", "--release", "--root", fakeRoot]);
  assert.notEqual(badLic.status, 0, "Non-MIT LICENSE must be rejected");
  fs.writeFileSync(licPath, origLic);

  // 5) Tampered built-in book HTML (SHA-256 mismatch) must be rejected
  const firstHtml = path.join(fakeRoot, manifest.books[0].file);
  const origHtml = fs.readFileSync(firstHtml);
  fs.writeFileSync(firstHtml, Buffer.concat([origHtml, Buffer.from("\n<!-- tampered -->")]));
  const badHtml = runSync(process.execPath, ["app/check-version.cjs", "--release", "--root", fakeRoot]);
  assert.notEqual(badHtml.status, 0, "Tampered built-in book HTML must be rejected");
  fs.writeFileSync(firstHtml, origHtml);

  // 6) Missing htmlSha256 in books/manifest.json must fail closed
  const mPath = path.join(fakeRoot, "books/manifest.json");
  const origManifest = fs.readFileSync(mPath, "utf8");
  const brokenManifest = JSON.parse(origManifest);
  brokenManifest.books[0].htmlSha256 = "";
  fs.writeFileSync(mPath, JSON.stringify(brokenManifest, null, 2));
  const missingSha = runSync(process.execPath, ["app/check-version.cjs", "--release", "--root", fakeRoot]);
  assert.notEqual(missingSha.status, 0, "Missing htmlSha256 must be rejected");
  fs.writeFileSync(mPath, origManifest);
  console.log("1. Release version, MIT license, manifest hash & docs checks (positive + negative) passed");
}

async function testCleanWebMarkdownImport(tmp) {
  const webRoot = path.join(tmp, "web-clean-source");
  const webHome = path.join(tmp, "web-clean-home");
  fs.mkdirSync(path.join(webRoot, "app"), { recursive: true });
  fs.mkdirSync(webHome, { recursive: true });

  // Copy only tracked Web runtime files (no app/python_lib, no data, no vault).
  fs.copyFileSync(path.join(root, "requirements.txt"), path.join(webRoot, "requirements.txt"));
  for (const name of fs.readdirSync(path.join(root, "app"))) {
    if (name === "python_lib" || name === "__pycache__" || name.startsWith("test_") || name.endsWith(".cjs")) continue;
    const src = path.join(root, "app", name);
    const dest = path.join(webRoot, "app", name);
    fs.cpSync(src, dest, { recursive: true, filter: p => path.basename(p) !== "__pycache__" });
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "books/manifest.json"), "utf8"));
  fs.cpSync(path.join(root, "books"), path.join(webRoot, "books"), { recursive: true });

  // Confirm isolated Python (-S: no site-packages at all) fails with the exact dependency message before installing requirements.txt.
  const preCheck = runSync(
    python,
    ["-S", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import imports", path.join(webRoot, "app")],
    { cwd: webRoot, env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONPATH: "" } }
  );
  assert.notEqual(preCheck.status, 0, "Importing app/imports.py without app/python_lib must fail in no-site-packages Python");
  assert.match(preCheck.stderr, /缺少 Markdown 解析依赖/, "Unexpected pre-install error: " + preCheck.stderr);

  // Follow README verbatim: python -m pip install -r requirements.txt --target app/python_lib
  const pip = runSync(
    python,
    ["-m", "pip", "install", "--no-input", "-r", "requirements.txt", "--target", "app/python_lib"],
    { cwd: webRoot, env: { ...process.env, PYTHONNOUSERSITE: "1" } }
  );
  assert.equal(pip.status, 0, "Clean-env pip install failed:\n" + pip.stdout + "\n" + pip.stderr);
  assert(fs.existsSync(path.join(webRoot, "app/python_lib/mistune")), "mistune not installed into app/python_lib");

  // Verify mistune now resolves strictly from <webRoot>/app/python_lib under python -S.
  const postCheck = runSync(
    python,
    ["-S", "-c", "import sys, pathlib; sys.path.insert(0, sys.argv[1]); import imports, mistune; print(pathlib.Path(mistune.__file__).resolve())", path.join(webRoot, "app")],
    { cwd: webRoot, env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONPATH: "" } }
  );
  assert.equal(postCheck.status, 0, "Post-install import failed: " + postCheck.stderr);
  assert(
    path.resolve(postCheck.stdout.trim()).toLowerCase().startsWith(path.resolve(webRoot, "app/python_lib").toLowerCase()),
    "mistune did not load from app/python_lib: " + postCheck.stdout
  );

  // Launch Web server with -S (no global or user site-packages) and verify built-ins + Markdown import + search + note.
  const proc = cp.spawn(python, ["-S", path.join(webRoot, "app/server.py")], {
    cwd: webRoot,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONPATH: "", ISM_PORT: "0", ISM_HOME: webHome },
  });
  const closed = new Promise(resolve => proc.once("close", resolve));
  let stderr = "";
  proc.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4096); });
  try {
    const lines = createInterface({ input: proc.stdout });
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Clean web server startup timeout: " + stderr)), 30000);
      proc.once("error", reject);
      closed.then(code => { clearTimeout(timer); reject(Error("Clean web server exited " + code + ": " + stderr)); });
      lines.on("line", line => {
        if (/^http:\/\/127\.0\.0\.1:\d+$/.test(line)) {
          clearTimeout(timer);
          resolve(line);
        }
      });
    });

    const postApi = async body => {
      const res = await fetch(base + "/api", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      assert.equal(res.status, 200, "API failed for " + body.op + ": " + JSON.stringify(json));
      return json;
    };

    const fetchBooks = async () => {
      const res = await fetch(base + "/");
      assert.equal(res.status, 200, "GET / failed with status " + res.status);
      const html = await res.text();
      const match = html.match(/const books=(\[[\s\S]*?\]);\r?\nconst \$=/);
      assert(match, "Could not locate embedded books catalog in GET /");
      return JSON.parse(match[1]);
    };

    const initialBooks = await fetchBooks();
    assert.equal(initialBooks.length, 5, "Expected 5 built-in volumes in clean web server");
    const expectedChapters = manifest.books.reduce((n, b) => n + b.chaptersCount, 0);
    const builtInChapters = initialBooks.reduce((n, b) => n + b.chapters.length, 0);
    assert.equal(builtInChapters, expectedChapters, "Expected " + expectedChapters + " built-in chapters");

    const mdContent = [
      "# 干净环境导言",
      "",
      "第一段包含独特检索词 干净环境验证标记 与 **粗体重点** 和 *斜体示例*。",
      "",
      "# 第二章 实测正文",
      "",
      "第二章用于确认干净环境下多章节 Markdown 拆分与检索正常。",
    ].join("\n");
    const imported = await postApi({
      op: "import",
      name: "干净环境验证样本",
      files: [{ path: "clean-sample.md", data: Buffer.from(mdContent, "utf8").toString("base64") }],
    });
    assert(imported.id, "Imported book ID missing");

    const afterBooks = await fetchBooks();
    const book = afterBooks.find(b => b.slug === imported.id);
    assert(book, "Imported Markdown book missing from catalog");
    assert.equal(book.chapters.length, 2, "Expected 2 chapters from Markdown headings");

    const chapters = await postApi({ op: "chapters", ids: [book.chapters[0].id] });
    const html = chapters[book.chapters[0].id] || "";
    assert(html.includes("<strong>粗体重点</strong>"), "Mistune bold rendering missing: " + html);
    assert(html.includes("<em>斜体示例</em>"), "Mistune italic rendering missing: " + html);

    const search = await postApi({ op: "search", q: "干净环境验证标记", bookId: book.slug });
    assert(search.hits && search.hits.length >= 1, "Search did not find imported Markdown text");
    assert.equal(search.hits[0].id, book.chapters[0].id);

    const layerId = "clean-layer-" + book.slug;
    const saved = await postApi({
      op: "save",
      items: [
        { kind: "layer", id: layerId, name: "干净环境图层", scope: book.slug },
        {
          kind: "note",
          id: "clean-web-note-1",
          title: "干净环境批注",
          layer: layerId,
          chapter: book.chapters[0].id,
          book: book.name,
          text: "验证保存成功",
        },
      ],
    });
    assert(saved.history || saved.epoch, "Save response invalid");
    console.log("2. Clean-environment Web pip install + Markdown import/render/search passed");
  } finally {
    if (proc.exitCode === null) proc.kill();
    await closed;
  }
}

async function launchOfflineZip(dir) {
  const port = await new Promise((resolve, reject) => {
    const server = net.createServer().on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const n = server.address().port;
      server.close(() => resolve(n));
    });
  });
  const proc = cp.spawn(path.join(dir, "StudyReader.exe"), [], {
    cwd: dir,
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      STUDY_NO_SINGLE_INSTANCE: "1",
      STUDY_NO_PROTOCOL_REGISTRY: "1",
      PATH: path.join(process.env.SystemRoot, "System32"),
      NODE_PATH: "",
      CARGO_HOME: "",
      WEBVIEW2_USER_DATA_FOLDER: path.join(path.dirname(dir), "webview-" + path.basename(dir)),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost" --remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port,
    },
  });
  let browser;
  try {
    for (let i = 0; i < 80 && !browser; i++) {
      await delay(400);
      assert.equal(proc.exitCode, null, "Unexpected release app exit");
      try {
        browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, { timeout: 1800 });
      } catch {}
    }
    assert(browser, "WebView2 startup failed for release ZIP");
    const ctx = browser.contexts()[0];
    const p = ctx.pages()[0] || await ctx.waitForEvent("page");
    await p.waitForURL("**://tauri.localhost/**");
    await p.waitForFunction(() => !!window.__TAURI_INTERNALS__);
    const call = (op, args = {}) =>
      p.evaluate(request => window.__TAURI_INTERNALS__.invoke("study", { request }), { op, ...args });
    const cat = await call("catalog");
    assert.equal(cat.books.length, 5, "Release ZIP should expose 5 built-in volumes");
    await p.waitForSelector(".libBook");
    assert.equal(await p.locator(".libBook").count(), 5);
    await p.locator(".libBook .book").first().click();
    await p.locator("#panel .row a").first().click();
    await p.waitForSelector("article p.body-p");
  } finally {
    await browser?.close().catch(() => {});
    if (proc.pid && proc.exitCode === null) {
      const exited = new Promise(resolve => proc.once("exit", resolve));
      cp.spawnSync(ps, ["-NoProfile", "-Command", `(Get-Process -Id ${proc.pid}).CloseMainWindow()`], { windowsHide: true });
      for (let n = 0; n < 50 && proc.exitCode === null; n++) await delay(200);
      if (proc.exitCode === null) {
        cp.spawnSync("taskkill.exe", ["/PID", String(proc.pid), "/T", "/F"], { windowsHide: true });
        await exited;
        throw Error("Normal release app exit failed");
      }
      assert.equal(proc.exitCode, 0, "Release app exited with non-zero code: " + proc.exitCode);
    }
  }
}

async function testFormalReleasePackaging(tmp, providedArchive) {
  assert(fs.existsSync(path.join(root, "desktop/package-internal.ps1")), "package-internal.ps1 must be preserved");
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, "desktop/package.json"), "utf8")).version;
  const isDirty = runSync("git", ["status", "--porcelain"]).stdout.trim().length > 0;

  let archivePath = providedArchive ? path.resolve(providedArchive) : null;
  if (!archivePath) {
    assert(fs.existsSync(releaseExe), "Release executable missing at " + releaseExe + " — run desktop/build.ps1 -Release first");
    const outDir = path.join(tmp, "release-out");
    if (isDirty) {
      const rejected = runSync(ps, [
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
        path.join(root, "desktop/package-release.ps1"),
        "-SkipBuild", "-OutDir", outDir,
      ]);
      assert.notEqual(rejected.status, 0, "package-release.ps1 must reject dirty tree without -AllowDirty");
      assert.match(rejected.stderr + rejected.stdout, /uncommitted changes/i);
    }
    const built = runSync(ps, [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
      path.join(root, "desktop/package-release.ps1"),
      "-SkipBuild",
      ...(isDirty ? ["-AllowDirty"] : []),
      "-OutDir", outDir,
    ]);
    assert.equal(built.status, 0, "package-release.ps1 failed:\n" + built.stdout + "\n" + built.stderr);
    const lines = built.stdout.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    archivePath = lines.at(-1);
    assert(!fs.existsSync(path.join(outDir, "staging")), "Staging directory must be removed after packaging");
  }

  assert(fs.existsSync(archivePath), "Release archive not found: " + archivePath);
  const archiveName = path.basename(archivePath);
  const escapedVersion = pkgVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(
    archiveName,
    new RegExp(`^StudyReader-${escapedVersion}-win-x64-[A-F0-9]{12}\\.zip$`),
    "Unexpected release archive name: " + archiveName
  );
  assert(!archiveName.includes("internal"), "Release archive filename must not include 'internal'");

  const actualHash = sha256File(archivePath);
  const shaFile = fs.readFileSync(archivePath + ".sha256", "utf8").trim();
  assert.equal(shaFile, `${actualHash}  ${archiveName}`, ".sha256 file mismatch");

  // Verify manifest (no UTF-8 BOM, complete metadata, 5 submodules, 8 entries).
  const manifestRaw = fs.readFileSync(archivePath + ".manifest.json");
  assert(!(manifestRaw[0] === 0xef && manifestRaw[1] === 0xbb && manifestRaw[2] === 0xbf), "manifest.json must not have UTF-8 BOM");
  const manifest = JSON.parse(manifestRaw.toString("utf8"));
  assert.equal(manifest.channel, "release");
  assert.equal(manifest.version, pkgVersion);
  assert.equal(manifest.productVersion, pkgVersion);
  assert.equal(manifest.fileVersion, pkgVersion);
  assert.equal(manifest.sha256, actualHash);
  assert.equal(manifest.volumes.length, 5);
  for (const vol of manifest.volumes) {
    assert(vol.slug && vol.name && vol.author, "Incomplete volume metadata in manifest");
    assert(vol.deathYear <= 1946, "Volume author/translator deathYear must be <= 1946: " + vol.slug);
    assert.match(vol.htmlSha256, /^[A-F0-9]{64}$/);
    assert(Array.isArray(vol.sources) && vol.sources.length >= 1 && vol.sources.every(s => s.revid > 0));
  }
  assert.deepEqual(manifest.entries.map(e => e.name), expectedEntries);

  // Verify verify-package.ps1 accepts exact hash and rejects tampered hash.
  const verifyOk = runSync(ps, [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    path.join(root, "desktop/tests/verify-package.ps1"),
    "-Archive", archivePath, "-ExpectedHash", actualHash,
  ]);
  assert.equal(verifyOk.status, 0, "verify-package.ps1 failed:\n" + verifyOk.stdout + "\n" + verifyOk.stderr);
  const verified = JSON.parse(verifyOk.stdout);
  assert.equal(verified.version, pkgVersion);
  assert.equal(verified.sha256, actualHash);
  assert.equal(verified.executableSha256, manifest.executableSha256);
  assert.equal(verified.entries, 9);

  const wrongHash = (actualHash[0] === "0" ? "1" : "0") + actualHash.slice(1);
  const verifyBad = runSync(ps, [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    path.join(root, "desktop/tests/verify-package.ps1"),
    "-Archive", archivePath, "-ExpectedHash", wrongHash,
  ]);
  assert.notEqual(verifyBad.status, 0, "verify-package.ps1 must reject mismatched hash");

  // Inspect ZIP contents for privacy and release notice header, then extract and launch offline.
  const extracted = path.join(tmp, "empty-parent", "fresh");
  fs.mkdirSync(extracted, { recursive: true });
  const inspect = runSync(python, [
    "-c",
    `import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    names = z.namelist()
    assert names == json.loads(sys.argv[3]), f"Unexpected entries: {names}"
    lic = z.read("LICENSE").decode("utf-8")
    assert "MIT License" in lic
    notices = z.read("THIRD-PARTY-NOTICES.txt").decode("utf-8")
    assert "Third-party licenses and notices" in notices.splitlines()[0], notices.splitlines()[0]
    assert "Internal review only" not in notices.splitlines()[0]
    inv = json.loads(z.read("dependencies.json").decode("utf-8"))
    assert inv["version"] == sys.argv[4]
    assert all(d.get("license") and d.get("notices") for d in inv["dependencies"])
    z.extractall(sys.argv[2])`,
    archivePath,
    extracted,
    JSON.stringify(expectedEntries),
    pkgVersion,
  ]);
  assert.equal(inspect.status, 0, "ZIP content inspection failed:\n" + inspect.stdout + "\n" + inspect.stderr);

  await launchOfflineZip(extracted);
  const dbPath = path.join(extracted, "profile/data/ismism.db");
  assert(fs.existsSync(dbPath), "Fresh release launch did not create profile/data/ismism.db");
  const dbCheck = runSync(python, [
    "-c",
    "import sqlite3, sys; db=sqlite3.connect(sys.argv[1]); assert db.execute('pragma integrity_check').fetchone()[0]=='ok'; assert db.execute('pragma user_version').fetchone()[0]==3",
    dbPath,
  ]);
  assert.equal(dbCheck.status, 0, "Fresh release SQLite check failed: " + dbCheck.stderr);
  console.log("3. Formal release packaging, manifest, verify-package.ps1, privacy & offline launch passed");
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rfa-release-pack-"));
  try {
    testVersionAndDocsChecks(tmp);
    await testCleanWebMarkdownImport(tmp);
    await testFormalReleasePackaging(tmp, process.argv[2]);
  } finally {
    assert.equal(path.dirname(tmp), path.resolve(os.tmpdir()));
    assert(path.basename(tmp).startsWith("rfa-release-pack-"));
    await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

main().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
