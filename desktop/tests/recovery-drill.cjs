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
    if (desktop) {
      const wait = page.waitForEvent("dialog");
      const click = trigger();
      const dialog = await wait;
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      await click;
    } else {
      await trigger();
      if (accept) await panel.locator("#sure").click();
      else await panel.getByRole("button", { name: "取消", exact: true }).click();
    }
  };
  const withPrompt = async (trigger, value) => {
    if (desktop) {
      const wait = page.waitForEvent("dialog");
      const click = trigger();
      const dialog = await wait;
      await dialog.accept(value);
      await click;
    } else {
      await trigger();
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

  // 2. Corrupted .db verify & restore drills.
  fs.writeFileSync(path.join(backupDir, "corrupted-drill.db"), Buffer.from("not a valid sqlite database"));
  await openSettings();
  const badDbRow = panel.locator(".backupList .row").filter({ hasText: "corrupted-drill.db" }).first();
  await badDbRow.waitFor();
  await badDbRow.getByRole("button", { name: "校验", exact: true }).click();
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();
  await panel.locator(".lastVerification").filter({ hasText: validName }).waitFor();

  await withConfirm(() => badDbRow.getByRole("button", { name: "恢复", exact: true }).click(), true);
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();
  await panel.locator(".lastVerification").filter({ hasText: validName }).waitFor();
  await closeSettings();

  // 3. Corrupted .zip portable import drill (backup folder + Web upload).
  fs.writeFileSync(path.join(backupDir, "corrupted-drill.zip"), Buffer.from("broken zip archive"));
  await openSettings();
  const badZipRow = panel.locator(".backupList .row").filter({ hasText: "corrupted-drill.zip" }).first();
  await badZipRow.waitFor();
  await withConfirm(() => badZipRow.getByRole("button", { name: "导入迁移包", exact: true }).click(), true);
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();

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
  }
  await closeSettings();

  // 4. Cancel restore & cancel portable import drills.
  await openSettings();
  const keepRow = panel.locator(".backupList .row").filter({ hasText: validName }).first();
  await withConfirm(() => keepRow.getByRole("button", { name: "恢复", exact: true }).click(), false);
  if (!desktop) await openSettings();
  const cancelZipRow = panel.locator(".backupList .row").filter({ hasText: "corrupted-drill.zip" }).first();
  await withConfirm(() => cancelZipRow.getByRole("button", { name: "导入迁移包", exact: true }).click(), false);
  await closeSettings();

  // 5. Invalid backup path rejection + runtime broken backup dir degradation & self-recovery.
  await openSettings();
  await withPrompt(
    () => panel.getByRole("button", { name: "更改目录", exact: true }).click(),
    path.join(vaultDir, "inside-vault"),
  );
  await panel.locator(alertSel).filter({ hasText: "知识库" }).waitFor();
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();
  await closeSettings();

  const blocker = path.join(dataDir, "blocked-backup-dir");
  fs.writeFileSync(blocker, "regular file blocking backup directory");
  fs.writeFileSync(path.join(dataDir, "backup-path.txt"), blocker);

  await openSettings();
  await panel.locator(pathErrSel).filter({ hasText: "备份目录" }).waitFor();
  await panel.locator(pathErrSel).filter({ hasText: "更改目录" }).waitFor();
  assert.equal(await panel.locator(".backupList .row").count(), 0);

  await panel.getByRole("button", { name: "立即备份", exact: true }).click();
  await panel.locator(alertSel).filter({ hasText: "原书库未受影响" }).waitFor();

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
  console.log((desktop ? "Desktop" : "Web") + " UI fault recovery drills passed");
}

module.exports = {
  runRecoveryDrill,
  prepareInterruptedProfile,
  assertRestartRecovery,
};
