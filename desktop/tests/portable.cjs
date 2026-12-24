// Run on Windows against a freshly built desktop executable and an isolated web server.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const desktop = path.resolve(__dirname, '..');
const root = path.dirname(desktop);
const sourceExe = process.env.STUDY_EXE || path.join(desktop, 'src-tauri', 'target', 'debug', 'study-desktop.exe');
const python = process.env.ISM_TEST_PYTHON || 'python';
const chapter = 'v1_01-sec-1';
const attachment = 'attachments/迁移校验.bin';
const MiB = 1024 * 1024;

function freePort() {
  return new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.on('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
}

async function waitFor(check, label) {
  const deadline = Date.now() + 45000;
  let error;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (e) { error = e; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}`, { cause: error });
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function fontDigest(page, name) {
  const bytes = await page.evaluate(name => new Promise((resolve, reject) => {
    const request = indexedDB.open('ismism-font', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const get = db.transaction('fonts').objectStore('fonts').get(name);
      get.onerror = () => reject(get.error);
      get.onsuccess = () => {
        db.close();
        resolve(get.result && Array.from(new Uint8Array(get.result.bytes)));
      };
    };
  }), name);
  assert.ok(bytes?.length, `Missing imported font ${name}`);
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

async function seedPrefs(page, theme, size, shelfView, font, fontBytes) {
  await page.evaluate(async ({ theme, size, shelfView, font, data }) => {
    localStorage.setItem('appearance', JSON.stringify({ theme, size, skin: 'workspace', font }));
    const work = JSON.parse(localStorage.getItem('work') || '{}');
    localStorage.setItem('work', JSON.stringify({ tabs: [], pins: [], axis: 'horizontal', ...work, shelfView }));
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('ismism-font', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('fonts');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('fonts', 'readwrite');
      const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0)).buffer;
      transaction.objectStore('fonts').put({ name: font, bytes }, font);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  }, { theme, size, shelfView, font, data: fontBytes.toString('base64') });
}

async function applyPrefs(page, selector, file, theme, size, shelfView, font) {
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await page.locator(selector).setInputFiles(file);
  if (selector.startsWith('#migration')) {
    await page.getByRole('button', { name: '导入并重载' }).click();
  }
  const result = await page.waitForFunction(({ timeOrigin, theme, size }) => {
    const error = document.querySelector('#migration[open] .warn')?.textContent;
    if (error) return error;
    const prefs = JSON.parse(localStorage.getItem('appearance') || '{}');
    return performance.timeOrigin !== timeOrigin && prefs.theme === theme && prefs.size === size && !!document.querySelector('.libBook, .libList');
  }, { timeOrigin, theme, size }, { timeout: 15000 });
  assert.equal(await result.jsonValue(), true, 'preferences import must reload the library successfully');
  assert.deepEqual(await page.evaluate(() => {
    const { theme, size, skin, font } = JSON.parse(localStorage.getItem('appearance'));
    const { shelfView } = JSON.parse(localStorage.getItem('work'));
    return { theme, size, skin, font, shelfView };
  }), { theme, size, skin: 'workspace', font, shelfView });
}

async function run() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'rfa-portable-'));
  const webHome = path.join(fixture, 'web');
  const deskHome = path.join(fixture, 'desktop');
  const deskProfile = path.join(deskHome, 'profile');
  const webVault = path.join(webHome, 'vault');
  const deskVault = path.join(deskProfile, 'vault');
  const locals = [];
  let browser, deskBrowser, server, app;
  try {
    fs.mkdirSync(deskHome);
    const exe = path.join(deskHome, 'study-desktop.exe');
    fs.copyFileSync(sourceExe, exe);
    fs.copyFileSync(path.join(desktop, 'study-root'), path.join(deskHome, 'study-root'));
    const [webPort, deskPort] = await Promise.all([freePort(), freePort()]);
    const base = `http://127.0.0.1:${webPort}`;
    const cdp = `http://127.0.0.1:${deskPort}`;
    server = spawn(python, ['app/server.py'], {
      cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, ISM_HOME: webHome, ISM_PORT: String(webPort) },
    });
    app = spawn(exe, [], {
      cwd: deskHome, windowsHide: true, stdio: 'ignore',
      env: {
        ...process.env, STUDY_NO_SINGLE_INSTANCE: '1',
        WEBVIEW2_USER_DATA_FOLDER: path.join(fixture, 'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${deskPort} --remote-debugging-address=127.0.0.1`,
      },
    });
    for (const child of [server, app]) child.on('error', error => locals.push(error));
    await waitFor(async () => (await (await fetch(base + '/health')).text()) === 'ismism-reader', 'web health');
    await waitFor(async () => (await fetch(cdp + '/json/version')).ok, 'WebView2');
    deskBrowser = await chromium.connectOverCDP(cdp);
    const [deskContext] = deskBrowser.contexts();
    const deskPage = deskContext.pages()[0] || await deskContext.waitForEvent('page');
    await deskPage.waitForSelector('.libBook');
    const executablePath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(file => file && fs.existsSync(file));
    assert.ok(executablePath, 'Set CHROME_PATH to a Chromium browser executable');
    browser = await chromium.launch({ executablePath });
    const webPage = await browser.newPage({ viewport: { width: 1400, height: 950 } });
    for (const page of [webPage, deskPage]) page.on('pageerror', error => locals.push(error));
    const deskApi = (op, extra) => deskPage.evaluate(request => window.__TAURI_INTERNALS__.invoke('study', { request }), { op, ...extra });
    const webApi = async (op, extra) => {
      const response = await fetch(base + '/api', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ op, ...extra }),
      });
      const data = await response.json();
      assert.ok(response.ok && !data.error, `${op}: ${data.error || response.status}`);
      return data;
    };
    await Promise.all([webApi('schedule', { enabled: false, backup: false }), deskApi('schedule', { enabled: false, backup: false })]);
    const imported = await webApi('import', {
      name: '阶段五测试书', files: [{ path: 'test.md', data: Buffer.from('# 合成章节\n\n仅用于迁移测试。').toString('base64') }],
    });
    const layer = { id: 'phase-five-layer', kind: 'layer', title: '迁移图层', visible: true, opacity: 67 };
    const book = (await deskApi('catalog')).books.find(entry => entry.slug === 'realism');
    const chapterTitle = book.chapters.find(entry => entry.id === chapter).title;
    const note = { id: 'phase-five-note', kind: 'note', layer: layer.id, chapter,
      book: book.name, chapterTitle, title: '迁移注释', text: '原始注释 [[迁移概念]] #验收' };
    await webApi('save', { items: [layer, note,
      { id: 'libraryName', kind: 'preference', title: '隔离测试书房' },
    ] });
    const state = {
      progress: { [chapter]: 63 }, favorites: [chapter], reading_log: { '2025-01-03': { [chapter]: 42 } },
      last_read: { global: chapter, byBook: { realism: chapter } }, layer_orders: { ismism: ['first', layer.id] },
      graph_layouts: { 'graph-v3-test': { [note.id]: { x: 12, y: 4 } } },
    };
    await webApi('state_set', { mode: 'replace', patch: state });
    const syncedWeb = await webApi('sync');
    assert.deepEqual(syncedWeb.conflicts, []);
    const seeded = await webApi('load');
    assert.deepEqual(seeded.state, state);
    const file = path.join(webVault, attachment);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fileHandle = fs.openSync(file, 'wx');
    try {
      // Incompressible data makes the actual ZIP exceed 100 MiB in both directions.
      for (let i = 0; i < 105; i++) fs.writeFileSync(fileHandle, randomBytes(MiB));
    } finally { fs.closeSync(fileHandle); }
    const expectedHash = await digest(file);

    const webPackage = await webApi('portable');
    const webSize = fs.statSync(webPackage.path).size;
    assert.ok(webSize > 100 * MiB, 'web archive must exceed 100 MiB');
    await deskApi('save', { items: [{ ...note, id: 'desktop-before', layer: 'first' }] });
    // Use the same absolute-path command as the Windows file picker after it selects a ZIP.
    const restoredDesk = await deskApi('import_portable', { path: webPackage.path });
    assert.equal(restoredDesk.source, 'web');
    assert.equal(restoredDesk.schedule.restored, true);
    assert.deepEqual(restoredDesk.history, seeded.history);
    assert.deepEqual(restoredDesk.state, state);
    assert.ok(restoredDesk.files.some(name => name.startsWith('before-import-')));
    assert.equal(await digest(path.join(deskVault, attachment)), expectedHash);
    assert.ok((await deskApi('catalog')).books.some(book => book.slug === imported.id));
    console.log(`PASS web → desktop (${(webSize / MiB).toFixed(1)} MiB), reading state, history, catalog and vault`);

    const syncedDesk = await deskApi('sync');
    assert.deepEqual(syncedDesk.conflicts, []);
    assert.equal(syncedDesk.schedule.restored, false);
    const currentNote = (await deskApi('load')).history.findLast(item => item.id === note.id);
    await deskApi('save', { items: [{ ...currentNote, text: '桌面更新后的注释' }] });
    state.progress[chapter] = 78;
    await deskApi('state_set', { mode: 'replace', patch: { progress: state.progress } });
    const deskSeed = await deskApi('load');
    const deskPackage = await deskApi('portable');
    const deskSize = fs.statSync(deskPackage.path).size;
    assert.ok(deskSize > 100 * MiB, 'desktop archive must exceed 100 MiB');
    await webPage.goto(base + '/#home');
    await webPage.locator('#railSettings').click();
    const upload = webPage.waitForResponse(response => response.url().endsWith('/api/import-portable'), { timeout: 120000 });
    await webPage.locator('#panel input[accept=".zip,application/zip"]').setInputFiles(deskPackage.path);
    await webPage.getByRole('button', { name: '确认', exact: true }).click();
    const response = await upload;
    assert.ok(response.ok(), `portable upload failed (${response.status()})`);
    await webPage.waitForSelector('.libBook:has-text("阶段五测试书")');
    const restoredWeb = await webApi('load');
    assert.equal(restoredWeb.schedule.restored, true);
    assert.deepEqual(restoredWeb.history, deskSeed.history);
    assert.deepEqual(restoredWeb.state, state);
    assert.ok((await webApi('list')).files.some(name => name.startsWith('before-import-')));
    assert.equal(await digest(file), expectedHash);
    assert.equal((await webApi('sync', { automatic: true })).paused, true);
    const resumedWeb = await webApi('sync');
    assert.deepEqual(resumedWeb.conflicts, []);
    assert.equal(resumedWeb.schedule.restored, false);
    assert.equal((await webApi('load')).history.findLast(item => item.id === note.id).text, '桌面更新后的注释');
    console.log(`PASS desktop → web (${(deskSize / MiB).toFixed(1)} MiB), streamed browser upload and updated notes`);

    // Export a real, independent preference bundle in each UI and import it into the other.
    const fontBytes = fs.readFileSync(path.join(process.env.WINDIR || 'C:/Windows', 'Fonts/arial.ttf'));
    const expectedFontHash = createHash('sha256').update(fontBytes).digest('hex');
    await seedPrefs(webPage, 6, 23, 'list', 'TestWebFont', fontBytes);
    await webPage.locator('#railSettings').click();
    const webDownload = webPage.waitForEvent('download');
    await webPage.getByRole('button', { name: '导出界面配置 JSON' }).click();
    const webPrefs = path.join(fixture, 'web-prefs.json');
    await (await webDownload).saveAs(webPrefs);
    await deskPage.reload();
    await deskPage.locator('.deskPrefs').click();
    await applyPrefs(deskPage, '#migration[open] input[type=file]', webPrefs, 6, 23, 'list', 'TestWebFont');
    assert.equal(await fontDigest(deskPage, 'TestWebFont'), expectedFontHash);

    await seedPrefs(deskPage, 7, 26, 'grid', 'TestDesktopFont', fontBytes);
    await deskPage.locator('.deskPrefs').click();
    const prefsDir = path.join(fixture, 'desk-downloads');
    fs.mkdirSync(prefsDir);
    const downloadSession = await deskBrowser.newBrowserCDPSession();
    await downloadSession.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: prefsDir });
    await deskPage.getByRole('button', { name: '导出本机配置 JSON' }).click();
    const prefsName = await waitFor(() => fs.readdirSync(prefsDir).find(name => name.endsWith('.json')), 'desktop preferences file');
    await webPage.reload();
    await webPage.locator('#railSettings').click();
    await applyPrefs(webPage, '#panel input[accept=".json,application/json"]', path.join(prefsDir, prefsName), 7, 26, 'grid', 'TestDesktopFont');
    assert.equal(await fontDigest(webPage, 'TestDesktopFont'), expectedFontHash);
    assert.deepEqual((await webApi('load')).state, state);
    assert.deepEqual((await deskApi('load')).state, state);
    assert.deepEqual(locals, []);
    console.log('PASS UI settings JSON migrated in both directions with SQLite state preserved');
  } finally {
    await browser?.close().catch(() => {});
    await deskBrowser?.close().catch(() => {});
    for (const child of [app, server]) {
      if (child?.pid && child.exitCode === null) {
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }
    fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
