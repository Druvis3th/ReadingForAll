const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

function prepareInterruptedProfile(dataDir, vaultDir, dbPath, committed, pythonExe) {
  const token = crypto.randomBytes(16).toString("hex");
  const prevDir = path.join(path.dirname(vaultDir), "vault-previous-" + token);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(prevDir, { recursive: true });
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.writeFileSync(path.join(prevDir, "keep.md"), "before-interrupt");
  fs.writeFileSync(path.join(vaultDir, "new.md"), "after-commit");
  fs.writeFileSync(path.join(dataDir, "vault-restore.pending"), token);
  fs.writeFileSync(
    path.join(dataDir, "schedule.json"),
    JSON.stringify({ enabled: false, backup: false, restored: true }),
  );
  const res = spawnSync(
    pythonExe || "python",
    [
      "-B",
      "-c",
      "import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); " +
        "db.executescript('PRAGMA user_version=2;" +
        "CREATE TABLE IF NOT EXISTS versions(seq integer primary key,id text,doc text);" +
        "CREATE TABLE IF NOT EXISTS files(id text primary key,path text,hash text,rev integer);" +
        "CREATE TABLE IF NOT EXISTS generated(path text primary key,hash text);" +
        "CREATE TABLE IF NOT EXISTS app_state(key TEXT PRIMARY KEY,val TEXT NOT NULL,updated_at INTEGER NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS books(id text primary key,meta text not null,cover text,source text,etag text,selection text,stamp text);" +
        "CREATE TABLE IF NOT EXISTS chapters(id text primary key,book text not null,ord integer,title text,source text,checksum text,body text,plain text);');" +
        "db.execute(\"INSERT INTO versions(id,doc) VALUES('first','{\\\"id\\\":\\\"first\\\",\\\"kind\\\":\\\"layer\\\",\\\"title\\\":\\\"第一遍阅读\\\",\\\"visible\\\":true,\\\"opacity\\\":80,\\\"rev\\\":1,\\\"at\\\":1,\\\"created\\\":1}')\");" +
        "(db.execute('CREATE TABLE IF NOT EXISTS vault_restore(token text not null)'), db.execute('INSERT INTO vault_restore VALUES(?)', (sys.argv[2],))) if sys.argv[3]=='1' else None;" +
        "db.commit(); db.close()",
      dbPath,
      token,
      committed ? "1" : "0",
    ],
    { windowsHide: true, encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw Error("Failed to seed interrupted DB: " + (res.stderr || res.stdout));
  }
  return token;
}

function assertRestartRecovery(dataDir, vaultDir, committed) {
  assert.equal(fs.existsSync(path.join(dataDir, "vault-restore.pending")), false);
  if (committed) {
    assert.equal(fs.readFileSync(path.join(vaultDir, "new.md"), "utf8"), "after-commit");
    assert.equal(fs.existsSync(path.join(vaultDir, "keep.md")), false);
  } else {
    assert.equal(fs.readFileSync(path.join(vaultDir, "keep.md"), "utf8"), "before-interrupt");
    assert.equal(fs.existsSync(path.join(vaultDir, "new.md")), false);
  }
}

async function runRecoveryDrill(page, { dataDir, backupDir, vaultDir, desktop = false }) {
  const panel = page.locator("#panel");
  const alertSel = desktop ? ".settingsAlert[role='alert']" : "#settingsAlert[role='alert']";
  const pathErrSel = ".backupPathError[role='alert']";
  const call = (req) =>
    page.evaluate(
      (request) =>
        window.__TAURI_INTERNALS__
          ? window.__TAURI_INTERNALS__.invoke("study", { request })
          : api(request.op, request),
      req,
    );
  const openSettings = async () => {
    await page.locator('[aria-label="设置与备份"]').first().click();
    await panel.waitFor({ state: "visible" });
    await panel.locator(".lastVerification").waitFor({ state: "visible" });
  };
  const closeSettings = async () => {
    if (await panel.isVisible()) {
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
    }
  };
  const withConfirm = async (trigger, accept) => {
    await trigger();
    if (desktop) {
      const dlg = page.locator("#confirmDialog");
      await dlg.waitFor({ state: "visible" });
      if (accept) await dlg.locator("#confirmOk").click();
      else await dlg.locator("#confirmCancel").click();
      await dlg.waitFor({ state: "hidden" });
    } else {
      if (accept) await panel.locator("#sure").click();
      else await panel.getByRole("button", { name: "取消", exact: true }).click();
    }
  };
  const withPrompt = async (trigger, value) => {
    await trigger();
    if (desktop) {
      const dlg = page.locator("#confirmDialog");
      await dlg.waitFor({ state: "visible" });
      await dlg.locator("#confirmInput").fill(value);
      await dlg.locator("#confirmOk").click();
      await dlg.waitFor({ state: "hidden" });
    } else {
      await panel.locator("#entry").fill(value);
      await panel.locator("#textform button.pill").click();
    }
  };

  // 1. Seed sentinel state & vault file, create and verify a valid baseline backup.
  await call({ op: "state_set", patch: { favorites: ["drill-keep"] } });
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.writeFileSync(path.join(vaultDir, "keep.md"), "original-drill-vault");
  const { epoch: beforeEpoch } = await call({ op: "load" });

  await openSettings();
  await panel.getByRole("button", { name: "立即备份", exact: true }).click();
  const validRow = panel.locator(".backupList .row").filter({ hasText: "manual-" }).first();
  await validRow.waitFor();
  const validName = await validRow.locator("span").first().evaluate((el) => el.firstChild.textContent.trim());
  await validRow.getByRole("button", { name: "校验", exact: true }).click();
  await panel.locator(".lastVerification").filter({ hasText: validName }).waitFor();
  await closeSettings();

  // 2. Corrupted .db verify & restore drills (verify failure prompt shows scope + backup dir).
  fs.writeFileSync(path.join(backupDir, "corrupted-drill.db"), Buffer.from("not a valid sqlite database"));
  await openSettings();
  const badDbRow = panel.locator(".backupList .row").filter({ hasText: "corrupted-drill.db" }).first();
  await badDbRow.waitFor();
  await badDbRow.getByRole("button", { name: "校验", exact: true }).click();
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();
  const badDbVerifyMsg = await panel.locator(alertSel).innerText();
  assert.ok(badDbVerifyMsg.includes("仅替换数据库"), badDbVerifyMsg);
  assert.ok(badDbVerifyMsg.includes(backupDir), badDbVerifyMsg);
  await panel.locator(".lastVerification").filter({ hasText: validName }).waitFor();

  await withConfirm(() => badDbRow.getByRole("button", { name: "恢复", exact: true }).click(), true);
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();
  const badDbRestoreMsg = await panel.locator(alertSel).innerText();
  assert.ok(badDbRestoreMsg.includes("仅替换数据库"), badDbRestoreMsg);
  assert.ok(badDbRestoreMsg.includes(backupDir), badDbRestoreMsg);
  await panel.locator(".lastVerification").filter({ hasText: validName }).waitFor();
  await closeSettings();

  // 3. Corrupted .zip portable import drill (backup folder + Web upload).
  fs.writeFileSync(path.join(backupDir, "corrupted-drill.zip"), Buffer.from("broken zip archive"));
  await openSettings();
  const badZipRow = panel.locator(".backupList .row").filter({ hasText: "corrupted-drill.zip" }).first();
  await badZipRow.waitFor();
  await withConfirm(() => badZipRow.getByRole("button", { name: "导入迁移包", exact: true }).click(), true);
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();
  const badZipMsg = await panel.locator(alertSel).innerText();
  assert.ok(badZipMsg.includes("替换数据库和知识库"), badZipMsg);
  assert.ok(badZipMsg.includes(backupDir), badZipMsg);

  if (!desktop) {
    await withConfirm(
      () =>
        panel.locator('input[type="file"][accept*=".zip"]').setInputFiles({
          name: "uploaded-bad.zip",
          mimeType: "application/zip",
          buffer: Buffer.from("not-a-valid-zip"),
        }),
      true,
    );
    await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();
    const uploadZipMsg = await panel.locator(alertSel).innerText();
    assert.ok(uploadZipMsg.includes("替换数据库和知识库"), uploadZipMsg);
    assert.ok(uploadZipMsg.includes(backupDir), uploadZipMsg);
  }
  await closeSettings();

  // 4. Cancel restore & cancel portable import drills (verify no extra before-restore snapshots).
  const beforeCancelFiles = fs.readdirSync(backupDir).sort();
  await openSettings();
  const keepRow = panel.locator(".backupList .row").filter({ hasText: validName }).first();
  await withConfirm(() => keepRow.getByRole("button", { name: "恢复", exact: true }).click(), false);
  if (!desktop) await openSettings();
  const cancelZipRow = panel.locator(".backupList .row").filter({ hasText: "corrupted-drill.zip" }).first();
  await withConfirm(() => cancelZipRow.getByRole("button", { name: "导入迁移包", exact: true }).click(), false);
  await closeSettings();
  assert.deepEqual(fs.readdirSync(backupDir).sort(), beforeCancelFiles);

  // 5. Invalid backup path rejection + runtime broken backup dir degradation & self-recovery.
  await openSettings();
  await withPrompt(
    () => panel.getByRole("button", { name: "更改目录", exact: true }).click(),
    path.join(vaultDir, "inside-vault"),
  );
  await panel.locator(alertSel).filter({ hasText: "知识库" }).waitFor();
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();
  const insideVaultMsg = await panel.locator(alertSel).innerText();
  assert.ok(insideVaultMsg.includes(backupDir), insideVaultMsg);
  await closeSettings();

  const blocker = path.join(dataDir, "blocked-backup-dir");
  fs.writeFileSync(blocker, "regular file blocking backup directory");
  fs.writeFileSync(path.join(dataDir, "backup-path.txt"), blocker);

  await openSettings();
  await panel.locator(pathErrSel).filter({ hasText: "备份目录" }).waitFor();
  await panel.locator(pathErrSel).filter({ hasText: "更改目录" }).waitFor();
  const pathErrText = await panel.locator(pathErrSel).innerText();
  assert.ok(pathErrText.includes(blocker), pathErrText);
  assert.equal(await panel.locator(".backupList .row").count(), 0);

  await panel.getByRole("button", { name: "立即备份", exact: true }).click();
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();
  const brokenBackupMsg = await panel.locator(alertSel).innerText();
  assert.ok(brokenBackupMsg.includes("仅替换数据库"), brokenBackupMsg);
  assert.ok(brokenBackupMsg.includes(blocker), brokenBackupMsg);

  const recoveredDir = path.join(dataDir, "recovered-backups");
  await withPrompt(
    () => panel.getByRole("button", { name: "更改目录", exact: true }).click(),
    recoveredDir,
  );
  await panel.locator(pathErrSel).waitFor({ state: "detached" });
  const recoveredRow = panel.locator(".backupList .row").filter({ hasText: "manual-" }).first();
  await recoveredRow.waitFor();
  const recoveredName = await recoveredRow.locator("span").first().evaluate((el) => el.firstChild.textContent.trim());
  assert.ok(fs.existsSync(path.join(recoveredDir, recoveredName)));
  await closeSettings();

  // Verify sentinel state, vault file, and epoch survived every single fault drill untouched.
  const after = await call({ op: "load" });
  assert.equal(after.epoch, beforeEpoch);
  assert.deepEqual(after.state.favorites, ["drill-keep"]);
  assert.equal(fs.readFileSync(path.join(vaultDir, "keep.md"), "utf8"), "original-drill-vault");

  // 6. Phase 10.2 Data Safety Audit: locked layers, delete-then-reimport, twice-sync, stale writes after restore.
  const latestMap = async () => {
    const res = await call({ op: "load", since: 0 });
    const docs = Object.create(null);
    for (const d of res.history || []) docs[d.id] = d;
    return { docs, epoch: res.epoch, state: res.state };
  };
  const getCatalog = async () => {
    if (desktop) return (await call({ op: "catalog" })).books;
    await page.reload();
    await page.waitForSelector(".libBook");
    return page.evaluate(() => books);
  };
  const importTextBook = async (name, fileName, text, stamp) => {
    if (desktop) {
      return call({
        op: "import",
        meta: { name },
        stamp,
        parts: [{ title: "第一章", body: `<p>${text}</p>`, text }],
      });
    }
    return call({
      op: "import",
      meta: { name },
      files: [{ path: fileName, data: Buffer.from(text, "utf8").toString("base64") }],
    });
  };
  const findVaultFiles = (dir, out = []) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) findVaultFiles(full, out);
      else if (entry.name.endsWith(".md")) out.push(full);
    }
    return out;
  };

  const bookARes = await importTextBook("安全审计书A", "safety-a.txt", "安全审计书A正文内容", "safety-a-v1");
  const bookBRes = await importTextBook("安全审计书B", "safety-b.txt", "安全审计书B正文内容", "safety-b-v1");
  const booksList = await getCatalog();
  const bookA = booksList.find((b) => b.slug === bookARes.id);
  const bookB = booksList.find((b) => b.slug === bookBRes.id);
  assert.ok(bookA && bookB, "Both safety audit books must exist");
  const cidA = bookA.chapters[0].id;
  const cidB = bookB.chapters[0].id;

  const { docs: initDocs } = await latestMap();
  const layerA = Object.values(initDocs).find((d) => d.kind === "layer" && d.scope === bookA.slug);
  const layerB = Object.values(initDocs).find((d) => d.kind === "layer" && d.scope === bookB.slug);
  assert.ok(layerA && layerB);

  const noteAId = (await call({
    op: "save",
    items: [{
      kind: "note",
      title: "审计笔记A",
      layer: layerA.id,
      chapter: cidA,
      book: "安全审计书A",
      chapterTitle: bookA.chapters[0].title,
      text: "来自A的批注正文",
    }],
  })).saved;
  const conceptId = (await call({
    op: "save",
    items: [{ kind: "concept", title: "审计保留概念", text: "保持不变的概念" }],
  })).saved;
  const noteBId = (await call({
    op: "save",
    items: [{
      kind: "note",
      title: "审计笔记B",
      layer: layerB.id,
      chapter: cidB,
      book: "安全审计书B",
      chapterTitle: bookB.chapters[0].title,
      text: "来自B的未受影响正文",
      links: [
        { type: "关联", id: noteAId },
        { type: "引用", id: conceptId },
      ],
    }],
  })).saved;
  await call({ op: "state_set", patch: { favorites: ["drill-keep", cidA, cidB] } });

  const initialSync = await call({ op: "sync" });
  assert.deepEqual(initialSync.issues || [], []);
  assert.deepEqual(initialSync.conflicts || [], []);
  const noteAFile = findVaultFiles(vaultDir).find((f) => path.basename(f).startsWith("审计笔记A"));
  assert.ok(noteAFile, "Exported Markdown for note A must exist");
  const noteAOriginalBytes = fs.readFileSync(noteAFile);

  // 6a. Locked layer checks: block write to locked layer, block delete on own locked layer, block sync overwrite, block delete when peer book's layer is locked.
  await call({ op: "save", items: [{ ...(await latestMap()).docs[layerA.id], locked: true }] });
  await assert.rejects(
    call({ op: "save", items: [{ ...(await latestMap()).docs[noteAId], text: "不应写入锁定层" }] }),
    /解锁/,
  );
  await assert.rejects(
    call({ op: "delete_book", id: bookA.slug, previous: bookA.stamp }),
    /解锁本书图层/,
  );
  const lockedExtContent = Buffer.from(
    noteAOriginalBytes.toString("utf8").replace("来自A的批注正文", "来自A的批注正文（外部锁定改动）"),
    "utf8",
  );
  assert.notEqual(lockedExtContent.compare(noteAOriginalBytes), 0);
  fs.writeFileSync(noteAFile, lockedExtContent);
  const lockedSync = await call({ op: "sync" });
  assert.ok((lockedSync.issues || []).some((m) => m.includes("锁定")), JSON.stringify(lockedSync.issues));
  assert.equal((await latestMap()).docs[noteAId].text, "来自A的批注正文");
  assert.deepEqual(fs.readFileSync(noteAFile), lockedExtContent);
  fs.writeFileSync(noteAFile, noteAOriginalBytes);

  await call({ op: "save", items: [{ ...(await latestMap()).docs[layerA.id], locked: false }] });
  await call({ op: "save", items: [{ ...(await latestMap()).docs[layerB.id], locked: true }] });
  await assert.rejects(
    call({ op: "delete_book", id: bookA.slug, previous: bookA.stamp }),
    /其他书籍的锁定图层关联了本书/,
  );
  assert.ok((await getCatalog()).some((b) => b.slug === bookA.slug));
  await call({ op: "save", items: [{ ...(await latestMap()).docs[layerB.id], locked: false }] });

  // 6b. Delete book A with broken backup dir -> must fail safely with scope & backup path.
  fs.writeFileSync(path.join(dataDir, "backup-path.txt"), blocker);
  await assert.rejects(
    call({ op: "delete_book", id: bookA.slug, previous: bookA.stamp }),
    (err) => {
      const m = String(err?.message || err);
      return m.includes("删除未执行") && m.includes("原书库未受影响") && m.includes("回滚整个书库") && m.includes(blocker);
    },
  );
  assert.ok((await getCatalog()).some((b) => b.slug === bookA.slug));
  fs.writeFileSync(path.join(dataDir, "backup-path.txt"), recoveredDir);

  // 6c. Delete book A cleanly -> check unaffected book B, pruned link with rev+1, preserved external .md, twice-sync, unknown-ID check, and reimport.
  const noteBBeforeDelete = (await latestMap()).docs[noteBId];
  const delResult = await call({ op: "delete_book", id: bookA.slug, previous: bookA.stamp });
  const deleteSnapshot = delResult.backup;
  assert.ok(deleteSnapshot && fs.existsSync(path.join(recoveredDir, deleteSnapshot)));
  await page.reload();
  await page.waitForSelector(".libBook");

  const afterDelCatalog = await getCatalog();
  assert.equal(afterDelCatalog.some((b) => b.slug === bookA.slug), false);
  assert.equal(afterDelCatalog.some((b) => b.slug === bookB.slug), true);
  const afterDelState = await latestMap();
  assert.deepEqual(afterDelState.state.favorites, ["drill-keep", cidB]);
  assert.equal(afterDelState.docs[noteAId], undefined);
  assert.equal(afterDelState.docs[noteBId].text, "来自B的未受影响正文");
  assert.equal(afterDelState.docs[noteBId].rev, noteBBeforeDelete.rev + 1);
  assert.deepEqual(afterDelState.docs[noteBId].links, [{ type: "引用", id: conceptId }]);
  assert.deepEqual(fs.readFileSync(noteAFile), noteAOriginalBytes);

  // Consecutive two syncs after deletion: zero issues/conflicts, second sync idempotent, detached file intact.
  const syncAfterDel1 = await call({ op: "sync" });
  assert.deepEqual(syncAfterDel1.issues || [], []);
  assert.deepEqual(syncAfterDel1.conflicts || [], []);
  assert.deepEqual(fs.readFileSync(noteAFile), noteAOriginalBytes);
  const syncAfterDel2 = await call({ op: "sync" });
  assert.deepEqual(syncAfterDel2.issues || [], []);
  assert.deepEqual(syncAfterDel2.conflicts || [], []);
  assert.equal(syncAfterDel2.changed, 0);
  assert.deepEqual(fs.readFileSync(noteAFile), noteAOriginalBytes);

  // Truly unknown ID in Vault must still be reported as an issue.
  const rogueFile = path.join(path.dirname(noteAFile), "unknown-rogue-10-2.md");
  fs.writeFileSync(
    rogueFile,
    noteAOriginalBytes.toString("utf8").replace(noteAId, "unknown-id-10-2"),
    "utf8",
  );
  const rogueSync = await call({ op: "sync" });
  assert.ok((rogueSync.issues || []).some((m) => m.includes("未知")), JSON.stringify(rogueSync.issues));
  fs.unlinkSync(rogueFile);

  // Reimport the exact same book A -> new slug, no resurrected note, unaffected B links stay clean.
  const reimportedA = await importTextBook("安全审计书A", "safety-a.txt", "安全审计书A正文内容", "safety-a-v1");
  assert.notEqual(reimportedA.id, bookA.slug);
  const afterReimport = await latestMap();
  assert.equal(afterReimport.docs[noteAId], undefined);
  assert.deepEqual(afterReimport.docs[noteBId].links, [{ type: "引用", id: conceptId }]);

  // 6d. Restore pre-delete snapshot + verify stale tab / stale epoch writes are rejected across ops.
  const preRestoreEpoch = afterReimport.epoch;
  const staleTab = desktop ? null : await page.context().browser().newPage();
  if (staleTab) {
    await staleTab.goto(page.url());
    await staleTab.waitForSelector(".libBook");
  }
  await call({ op: "restore", name: deleteSnapshot });
  try {
    const stalePattern = desktop ? /版本已变化/ : /书库已变更/;
    const staleInvoke = (req) =>
      staleTab
        ? staleTab.evaluate((r) => api(r.op, r), req)
        : call({ ...req, epoch: preRestoreEpoch });
    await assert.rejects(staleInvoke({ op: "state_set", patch: { favorites: ["corrupt"] } }), stalePattern);
    await assert.rejects(
      staleInvoke({ op: "save", items: [{ kind: "concept", title: "过期概念", text: "不应写入" }] }),
      stalePattern,
    );
    await assert.rejects(staleInvoke({ op: "sync" }), stalePattern);
    await assert.rejects(
      staleInvoke({ op: "delete_book", id: bookB.slug, previous: bookB.stamp }),
      stalePattern,
    );
  } finally {
    if (staleTab) await staleTab.close();
  }

  await page.reload();
  await page.waitForSelector(".libBook");
  const restoredCatalog = await getCatalog();
  assert.ok(restoredCatalog.some((b) => b.slug === bookA.slug), "Restored snapshot must contain original book A");
  assert.ok(restoredCatalog.some((b) => b.slug === bookB.slug), "Restored snapshot must contain book B");
  assert.equal(restoredCatalog.some((b) => b.slug === reimportedA.id), false);
  const restoredState = await latestMap();
  assert.deepEqual(restoredState.state.favorites, ["drill-keep", cidA, cidB]);
  assert.equal(restoredState.docs[noteAId]?.text, "来自A的批注正文");
  assert.deepEqual(restoredState.docs[noteBId]?.links, [
    { type: "关联", id: noteAId },
    { type: "引用", id: conceptId },
  ]);
  assert.equal(
    Object.values(restoredState.docs).some((d) => d.title === "过期概念"),
    false,
  );
  console.log((desktop ? "Desktop" : "Web") + " UI fault recovery & Phase 10.2 data safety drills passed");
}

module.exports = {
  runRecoveryDrill,
  prepareInterruptedProfile,
  assertRestartRecovery,
};
