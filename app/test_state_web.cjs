'use strict';
/*
 * Isolated web E2E for SQLite app_state reading assets.
 * Run: node app/test_state_web.cjs
 * Requires playwright-core (desktop/node_modules or %TEMP%/rfa-audit-tools/node_modules)
 * and a Chromium/Chrome executable. Never points at the real data directory.
 */
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function loadPlaywright() {
  const candidates = [
    'playwright-core',
    path.join(__dirname, '..', 'desktop', 'node_modules', 'playwright-core'),
    path.join(os.tmpdir(), 'rfa-audit-tools', 'node_modules', 'playwright-core'),
  ];
  for (const candidate of candidates) {
    try { return require(candidate); } catch {}
  }
  throw Error('playwright-core is required for test_state_web.cjs');
}
const { chromium } = loadPlaywright();
const ROOT = path.resolve(__dirname, '..');
const PORT = 18900 + Math.floor(Math.random() * 700);
const BASE = `http://127.0.0.1:${PORT}`;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rfa-state-web-'));
const CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean).find(p => fs.existsSync(p));
if (!CHROME) throw Error('Chrome/Edge executable not found; set CHROME_PATH');
const PYTHON = process.env.ISM_TEST_PYTHON || (fs.existsSync('D:/Python/python.exe') ? 'D:/Python/python.exe' : 'python');
const delay = ms => new Promise(r => setTimeout(r, ms));

function startServer() {
  const proc = spawn(PYTHON, ['app/server.py'], {
    cwd: ROOT, windowsHide: true,
    env: { ...process.env, ISM_HOME: HOME, ISM_PORT: String(PORT) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  proc.stderr.on('data', () => {});
  return proc;
}
async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + '/health');
      if ((await r.text()) === 'ismism-reader') return;
    } catch {}
    await delay(200);
  }
  throw Error('isolated server did not start');
}
async function rawApi(op, extra = {}) {
  const r = await fetch(BASE + '/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ op, ...extra }),
  });
  const j = await r.json();
  if (j.error) throw Error(j.error);
  return j;
}
const getState = async () => (await rawApi('load')).state;
async function setState(patch) {
  const r = await rawApi('state_set', { patch, mode: 'replace' });
  assert.equal(r.ok, true);
  return r.state;
}
async function until(fn, timeout = 6000, label = 'condition') {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await delay(100);
  }
  throw Error('timeout waiting for ' + label + ': ' + String(last && last.message || last));
}
const empty = {
  progress: {}, reading_log: {}, favorites: [], layer_orders: {},
  last_read: { global: '', byBook: {} }, graph_layouts: {},
};
const LEGACY = {
  progress: { 'v1_01-sec-1': 37, 'v1_02-sec-1': 100 },
  reading_log: { '2026-12-20': { 'v1_01-sec-1': 60 }, '2026-12-21': { 'v1_01-sec-1': 120, 'v1_02-sec-1': 5 } },
  favorites: ['v1_01-sec-1', 'v1_02-sec-1'],
  layer_orders: { ismism: ['first'] },
  last_read: { global: 'v1_01-sec-1', byBook: { realism: 'v1_01-sec-1' } },
  graph_layouts: { 'graph-v3-test': { a: { x: 1, y: 2 } } },
};
function legacySeed() {
  localStorage.setItem('progressV3', JSON.stringify({ 'v1_01-sec-1': 37, 'v1_02-sec-1': 100 }));
  localStorage.setItem('readingLog', JSON.stringify({ '2026-12-20': { 'v1_01-sec-1': 60 }, '2026-12-21': { 'v1_01-sec-1': 120, 'v1_02-sec-1': 5 } }));
  localStorage.setItem('favorites', JSON.stringify(['v1_01-sec-1', 'v1_02-sec-1']));
  localStorage.setItem('work', JSON.stringify({ tabs: [], pins: [], left: true, right: true, axis: 'horizontal', side: '', width: 245, rightWidth: 310, orders: { ismism: ['first'] } }));
  localStorage.setItem('last', JSON.stringify('v1_01-sec-1'));
  localStorage.setItem('last-realism', JSON.stringify('v1_01-sec-1'));
  localStorage.setItem('graph-v3-test', JSON.stringify({ a: { x: 1, y: 2 } }));
  localStorage.setItem('__legacy_seeded', '1');
}

(async () => {
  const proc = startServer();
  let browser;
  try {
    await waitHealth();
    assert.deepEqual(await getState(), empty, 'fresh v2 database has empty state');
    browser = await chromium.launch({ executablePath: CHROME, headless: true });

    // 1) first load migrates legacy data. The first state_set is aborted: old keys,
    // marker and server state must stay untouched, then the scheduled retry succeeds.
    {
      const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 } });
      await ctx.addInitScript(legacySeed);
      const p = await ctx.newPage();
      const errors = [];
      p.on('pageerror', e => errors.push(e.message));
      let failOnce = true, attempts = 0;
      await p.route('**/api', async route => {
        const req = route.request();
        if (req.method() === 'POST') {
          let data = null;
          try { data = JSON.parse(req.postData() || '{}'); } catch {}
          if (data?.op === 'state_set') {
            attempts++;
            if (failOnce && data.mode === 'merge') { failOnce = false; return route.abort('failed'); }
          }
        }
        return route.continue();
      });
      await p.goto(BASE + '/');
      await p.waitForSelector('.libBook');
      await p.waitForTimeout(700);
      assert.equal(attempts, 1, 'first migration attempt was made and failed');
      assert.equal(await p.evaluate(() => localStorage.getItem('stateMigratedV2')), null, 'failed migration is not marked done');
      assert.deepEqual(await getState(), empty, 'failed migration wrote nothing');
      assert.equal(await p.evaluate(() => localStorage.getItem('progressV3') !== null && localStorage.getItem('readingLog') !== null), true, 'legacy keys survive failure');
      await p.waitForFunction(() => localStorage.getItem('stateMigratedV2') === 'true', null, { timeout: 9000 });
      assert.ok(attempts >= 2, 'failed migration retried');
      assert.deepEqual((await p.evaluate(() => assetState)), LEGACY, 'memory adopts merged SQLite state after retry');
      assert.deepEqual(await getState(), LEGACY, 'SQLite state equals legacy assets after retry');
      assert.equal(await p.locator('a.pill').first().getAttribute('href'), '#v1_01-sec-1', 'home retry render reflects restored last read');
      const local = await p.evaluate(() => Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])));
      assert.equal(local.stateMigratedV2, 'true');
      assert.equal('orders' in JSON.parse(local.work), false, 'work.orders is removed from UI prefs after successful migration');
      assert.equal(local.progressV3, JSON.stringify({ 'v1_01-sec-1': 37, 'v1_02-sec-1': 100 }), 'old keys kept as read-only fallback');
      // Reloading with the legacy keys and marker still present must not merge again.
      await p.reload();
      await p.waitForSelector('.libBook');
      await p.waitForTimeout(500);
      assert.deepEqual(await getState(), LEGACY, 'repeat load with old keys is idempotent');
      assert.deepEqual(errors, [], 'no page errors during failed attempt and retry');
      await ctx.close();
    }
    console.log('PASS migration, failure retry, idempotence');

    // 2) Fresh browser profile (empty localStorage): SQLite is now the only source.
    {
      const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 } });
      const p = await ctx.newPage();
      const errors = [];
      p.on('pageerror', e => errors.push(e.message));
      await p.goto(BASE + '/');
      await p.waitForSelector('.libBook');
      await p.waitForTimeout(800);
      assert.deepEqual(await p.evaluate(() => assetState), LEGACY, 'state restored from SQLite after localStorage loss');
      assert.deepEqual(Object.keys(await p.evaluate(() => ({ ...localStorage }))).sort(), ['appearance', 'dark', 'stateMigratedV2', 'work']);
      assert.equal(await p.locator('a.pill').first().getAttribute('href'), '#v1_01-sec-1', 'continue reading uses SQLite last_read');
      assert.match(await p.locator('.libBook').first().innerText(), /2%/, 'home progress comes from SQLite progress');
      await p.click('#marks');
      const marksText = await p.locator('dialog[open]').first().innerText();
      assert.match(marksText, /实在论/);
      assert.equal((marksText.match(/第一卷 · 实在论/g) || []).length, 2, 'legacy #marks popup reads SQLite favorites');
      await p.keyboard.press('Escape');

      // Runtime progress + last_read + favorite toggles.
      await p.goto(BASE + '/#v1_03-sec-1');
      await p.waitForSelector('article p.body-p');
      await p.waitForTimeout(500);
      await until(async () => (await getState()).last_read.global === 'v1_03-sec-1', 3000, 'last_read persist');
      assert.equal((await getState()).last_read.byBook.realism, 'v1_03-sec-1');
      assert.equal(await p.locator('.panehead button[title="收藏章节"]').getAttribute('class'), 'icon ', 'new chapter starts unfavorited');
      await p.locator('.panehead button[title="收藏章节"]').click();
      await until(async () => (await getState()).favorites.includes('v1_03-sec-1'), 3000, 'favorite add replace');
      assert.equal(await p.evaluate(() => localStorage.getItem('favorites')), null, 'favorites not written to legacy localStorage');
      await p.locator('.panehead button[title="收藏章节"]').click();
      await until(async () => !(await getState()).favorites.includes('v1_03-sec-1'), 3000, 'favorite removal replace');
      assert.deepEqual((await getState()).favorites, ['v1_01-sec-1', 'v1_02-sec-1'], 'favorite removal persisted, not just memory');
      await p.locator('.panehead button[title="收藏章节"]').click();
      await until(async () => (await getState()).favorites.includes('v1_03-sec-1'), 3000, 'favorite readd');

      await p.evaluate(() => {
        const el = document.querySelector('.pane');
        el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * 0.42);
        el.dispatchEvent(new Event('scroll'));
      });
      const progressed = await until(async () => {
        const v = (await getState()).progress['v1_03-sec-1'];
        return v > 0 ? v : null;
      }, 4000, 'debounced progress persist');
      assert.equal(await p.evaluate(() => localStorage.getItem('progressV3')), null, 'progress not written to legacy key');
      assert.ok(progressed >= 30, 'progress is a meaningful scroll percentage');
      await p.locator('.pane button', { hasText: '下一章' }).first().click();
      await p.waitForTimeout(700);
      const nextId = await p.evaluate(() => current.id);
      await p.locator('.readStatus').click();
      await until(async () => (await getState()).progress[nextId] === 100, 3000, 'manual read status persist');
      await p.locator('.panehead button[title="收藏章节"]').click();
      await until(async () => (await getState()).favorites.includes(nextId), 3000, 'favorite next chapter');

      // Reading time: a simulated 16 second tick marks reading_log dirty; the 15s timer persists it.
      const nowChapter = await p.evaluate(() => current.id);
      const today = await p.evaluate(() => day(Date.now()));
      await p.evaluate(() => { lastTick = Date.now() - 16050; activity = Date.now(); countReading(); });
      assert.equal(await p.evaluate(() => localStorage.getItem('readingLog')), null, 'reading time not written to legacy key');
      const logged = await until(async () => {
        const s = await getState();
        return (s.reading_log[today] || {})[nowChapter] || null;
      }, 19000, '15s reading_log timer');
      assert.ok(logged >= 15, 'reading seconds persisted by the 15s timer');
      const savedLog = (await getState()).reading_log;
      await delay(300);
      assert.deepEqual((await getState()).reading_log, savedLog, 'no duplicate accumulation within same interval');

      // Graph layout save/clear -> graph_layouts replace.
      await p.evaluate(async () => {
        graph();
        await new Promise(r => setTimeout(r, 250));
        net = { getPositions: () => ({ nodeA: { x: 12.5, y: 34.5 } }), destroy() {} };
        graphKey = 'graph-v3-audit';
        saveGraph();
      });
      await until(async () => (await getState()).graph_layouts['graph-v3-audit']?.nodeA?.x === 12.5, 3000, 'graph_layouts save');
      assert.equal(await p.evaluate(() => localStorage.getItem('graph-v3-audit')), null, 'graph layout not written to legacy key');
      await p.evaluate(() => { resetGraph(); });
      await until(async () => Object.keys((await getState()).graph_layouts['graph-v3-audit'] || {}).length === 0, 3000, 'graph layout clear is replace');
      assert.deepEqual(Object.keys((await getState()).graph_layouts).sort(), ['graph-v3-audit', 'graph-v3-test'], 'reset removes only its own saved layout');
      await p.evaluate(() => panel.close());

      // Layer panel ordering -> layer_orders replace, no ws.orders.
      await p.evaluate(async () => {
        await persist({ kind: 'layer', id: 'audit-second', title: '第二遍', visible: true, opacity: 80, order: 1 });
        ws.layers = true;
        render(true);
      });
      await p.waitForSelector('.layerRows .layerCard');
      const newOrder = await p.evaluate(() => {
        const rows = [...document.querySelectorAll('.layerRows .layerCard')];
        dropLayer({ preventDefault() {}, dataTransfer: { getData: () => rows[1].dataset.layer } }, rows[0]);
        return assetState.layer_orders.ismism;
      });
      assert.deepEqual(newOrder, ['audit-second', 'first'], 'dropLayer writes state.layer_orders');
      await until(async () => JSON.stringify((await getState()).layer_orders.ismism) === JSON.stringify(['audit-second', 'first']), 3000, 'layer_orders persist');
      assert.equal('orders' in await p.evaluate(() => get('work')), false, 'work.orders is not written to localStorage');
      assert.equal(await p.evaluate(() => get('work').layerOrder), undefined);

      // Drop localStorage in this live profile, reload: 6 assets survive from SQLite.
      const beforeClear = await getState();
      await p.evaluate(() => localStorage.clear());
      await p.reload();
      await p.waitForSelector('article p.body-p');
      await p.waitForTimeout(900);
      const afterClear = await p.evaluate(() => assetState);
      for (const key of ['progress', 'favorites', 'layer_orders', 'last_read', 'graph_layouts'])
        assert.deepEqual(afterClear[key], beforeClear[key], key + ' restored from SQLite after clearing live localStorage');
      // The foreground timer may have legitimately added a few more seconds
      // between the snapshot and the reload; it must never reset or decrease.
      for (const [day, entries] of Object.entries(beforeClear.reading_log))
        for (const [chapter, seconds] of Object.entries(entries))
          assert.ok(afterClear.reading_log[day][chapter] >= seconds, 'reading_log monotonic across clear/reload');
      assert.equal(await p.locator('.panehead button[title="收藏章节"]').getAttribute('class'), 'icon active', 'favorite star restored after clearing localStorage');
      assert.deepEqual(errors, [], 'no page errors during runtime state checks');
      await p.locator('button[title="返回书架"]').first().click();
      await p.waitForSelector('.libBook');
      await p.waitForTimeout(500);
      assert.equal(await p.locator('a.pill').first().getAttribute('href'), '#' + nextId, 'last_read after clear/reload drives continue-reading');
      await ctx.close();
    }
    console.log('PASS SQLite restore, favorites, progress, last_read, reading_log timer, graph/layer layout, localStorage clear');

    // 3) study-preferences-2 export boundary and legacy v1 idempotent merge.
    {
      const ctx = await browser.newContext({ acceptDownloads: true });
      const p = await ctx.newPage();
      await p.goto(BASE + '/ismism-desktop-transfer/export.html');
      await p.evaluate(async () => {
        const work = { tabs: ['v1_01-sec-1'], pins: ['v1_01-sec-1'], left: true, right: true, axis: 'horizontal', side: '', width: 245, rightWidth: 310, active: 0, last: 'home', orders: { ismism: ['first'] } };
        localStorage.setItem('appearance', JSON.stringify({ theme: 4, mode: 'manual' }));
        localStorage.setItem('profiles', JSON.stringify({ 夜读: { theme: 4 } }));
        localStorage.setItem('work', JSON.stringify(work));
        localStorage.setItem('recentQ', JSON.stringify(['主体性']));
        localStorage.setItem('trail', JSON.stringify([]));
        localStorage.setItem('trailAt', '-1');
        localStorage.setItem('lastInk', '3');
        localStorage.setItem('progressV3', JSON.stringify({ 'v1_01-sec-1': 88 }));
        localStorage.setItem('readingLog', JSON.stringify({ '2026-12-21': { 'v1_01-sec-1': 999 } }));
        localStorage.setItem('favorites', JSON.stringify(['v1_01-sec-1']));
        localStorage.setItem('last', JSON.stringify('v1_01-sec-1'));
        localStorage.setItem('last-realism', JSON.stringify('v1_01-sec-1'));
        localStorage.setItem('graph-v3-a', JSON.stringify({ n: { x: 1, y: 1 } }));
        localStorage.setItem('layer', 'first'); localStorage.setItem('volume', '2'); localStorage.setItem('unrelated', 'private');
        const db = await new Promise((ok, no) => { const q = indexedDB.open('ismism-font', 1); q.onupgradeneeded = () => q.result.createObjectStore('fonts'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
        await new Promise((ok, no) => { const tx = db.transaction('fonts', 'readwrite'); tx.objectStore('fonts').put({ name: 'AuditFont', bytes: new Uint8Array([1, 2, 3, 4]).buffer }, 'AuditFont'); tx.oncomplete = ok; tx.onerror = () => no(tx.error); });
        db.close();
      });
      await p.reload();
      const clean = await p.evaluate(() => window.studyPrefs.settings());
      assert.deepEqual(Object.keys(clean).sort(), ['appearance', 'lastInk', 'profiles', 'recentQ', 'trail', 'trailAt', 'work'].sort());
      assert.equal('orders' in JSON.parse(clean.work), false);
      const dlPromise = p.waitForEvent('download');
      await p.click('#download');
      const downloaded = JSON.parse(fs.readFileSync(await (await dlPromise).path(), 'utf8'));
      assert.equal(downloaded.format, 'study-preferences-2');
      assert.deepEqual(Object.keys(downloaded.settings).sort(), ['appearance', 'lastInk', 'profiles', 'recentQ', 'trail', 'trailAt', 'work'].sort());
      assert.equal('orders' in JSON.parse(downloaded.settings.work), false);
      assert.deepEqual(downloaded.fonts.map(f => f.name), ['AuditFont']);
      for (const forbidden of ['progressV3', 'readingLog', 'favorites', 'last', 'last-realism', 'graph-v3-a', 'layer', 'volume', 'unrelated'])
        assert.equal(forbidden in downloaded.settings, false, 'v2 export must not include ' + forbidden);
      assert.equal(JSON.stringify(downloaded).includes('progress'), false, 'no stale progress snapshot anywhere in v2 JSON');
      await ctx.close();

      const baseline = {
        progress: { 'v1_01-sec-1': 80 },
        reading_log: { '2026-12-20': { 'v1_01-sec-1': 100 }, '2026-12-21': { 'v1_01-sec-1': 50 } },
        favorites: ['v1_01-sec-1'], layer_orders: { ismism: ['first'] },
        last_read: { global: 'v1_01-sec-1', byBook: { realism: 'v1_01-sec-1' } },
        graph_layouts: { 'graph-v3-a': { n0: { x: 0, y: 0 } } },
      };
      await setState(baseline);
      const ctx2 = await browser.newContext();
      const q = await ctx2.newPage();
      const errors2 = [];
      q.on('pageerror', e => errors2.push(e.message));
      await q.goto(BASE + '/ismism-desktop-transfer/export.html');
      const old = {
        format: 'study-preferences-1', fonts: [], settings: {
          appearance: JSON.stringify({ theme: 4, mode: 'manual', font: 'SimSun' }),
          profiles: JSON.stringify({ 夜读: { theme: 4 } }),
          work: JSON.stringify({ tabs: ['v1_01-sec-1'], pins: [], left: true, right: true, axis: 'horizontal', side: '', width: 245, rightWidth: 310, last: 'home', active: 0, orders: { ismism: ['incoming'], bookX: ['l1', 'l2'] } }),
          recentQ: JSON.stringify(['主体性']), trail: JSON.stringify([]), trailAt: '-1', lastInk: '3',
          layer: 'first', dark: 'true', size: '22', volume: '2', treeOpen: '{}', libraryName: '旧名',
          progressV3: JSON.stringify({ 'v1_01-sec-1': 40, 'v1_02-sec-1': 75 }),
          readingLog: JSON.stringify({ '2026-12-20': { 'v1_01-sec-1': 200 }, '2026-12-21': { 'v1_01-sec-1': 10, 'v1_02-sec-1': 30 }, '2026-12-22': { 'v1_03-sec-1': 25 } }),
          favorites: JSON.stringify(['v1_01-sec-1', 'v1_02-sec-1']),
          last: JSON.stringify('v1_02-sec-1'), 'last-realism': JSON.stringify('v1_03-sec-1'), 'last-metaphysics': JSON.stringify('v1_05-sec-1'),
          'graph-v3-a': JSON.stringify({ n0: { x: 9, y: 9 }, n1: { x: 1, y: 1 } }),
          'graph-v3-b': JSON.stringify({ m0: { x: 5, y: 6 } }),
        },
      };
      const first = await q.evaluate(async text => window.studyPrefs.restore(new File([text], 'old-v1.json', { type: 'application/json' })), JSON.stringify(old));
      const expected = {
        progress: { 'v1_01-sec-1': 80, 'v1_02-sec-1': 75 },
        reading_log: { '2026-12-20': { 'v1_01-sec-1': 200 }, '2026-12-21': { 'v1_01-sec-1': 50, 'v1_02-sec-1': 30 }, '2026-12-22': { 'v1_03-sec-1': 25 } },
        favorites: ['v1_01-sec-1', 'v1_02-sec-1'],
        layer_orders: { ismism: ['first'], bookX: ['l1', 'l2'] },
        last_read: { global: 'v1_01-sec-1', byBook: { realism: 'v1_01-sec-1', metaphysics: 'v1_05-sec-1' } },
        graph_layouts: { 'graph-v3-a': { n0: { x: 0, y: 0 }, n1: { x: 1, y: 1 } }, 'graph-v3-b': { m0: { x: 5, y: 6 } } },
      };
      assert.equal(first.format, 'study-preferences-1');
      assert.deepEqual(first.state, expected, 'v1 import merges max/union/missing-only into SQLite');
      assert.deepEqual(await getState(), expected);
      const localKeys = await q.evaluate(() => Object.keys(localStorage).sort());
      for (const forbidden of ['progressV3', 'readingLog', 'favorites', 'last', 'last-realism', 'graph-v3-a', 'graph-v3-b'])
        assert.equal(localKeys.includes(forbidden), false, 'v1 import must not write legacy asset into localStorage: ' + forbidden);
      const importedWork = JSON.parse(await q.evaluate(() => localStorage.getItem('work')));
      assert.equal('orders' in importedWork, false, 'imported work is stripped of orders');
      assert.deepEqual(importedWork.tabs, ['v1_01-sec-1'], 'UI work preference still imported');
      assert.equal(JSON.parse(await q.evaluate(() => localStorage.getItem('appearance'))).theme, 4, 'UI appearance still imported');
      const second = await q.evaluate(async text => window.studyPrefs.restore(new File([text], 'old-v1.json', { type: 'application/json' })), JSON.stringify(old));
      assert.deepEqual(second.state, first.state, 'importing the same v1 twice is idempotent, no doubled durations or overwritten assets');
      // A v2 bundle cannot smuggle reading assets back into the UI-only import path.
      const badV2 = { format: 'study-preferences-2', fonts: [], settings: { progressV3: JSON.stringify({ x: 1 }) } };
      await assert.rejects(() => q.evaluate(async text => window.studyPrefs.restore(new File([text], 'bad-v2.json', { type: 'application/json' })), JSON.stringify(badV2)), /界面与设备偏好/);
      assert.deepEqual(await getState(), expected, 'rejected v2 bundle changed nothing');
      assert.deepEqual(errors2, []);
      await ctx2.close();
    }
    console.log('PASS study-preferences-2 export boundary, v1 idempotent merge, UI preference import');
    console.log('ALL STATE WEB TESTS PASSED (isolated home: ' + HOME + ')');
  } finally {
    if (browser) await browser.close().catch(() => {});
    proc.kill();
    await delay(300);
    try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
  }
})().catch(e => { console.error(e && e.stack || e); process.exitCode = 1; });
