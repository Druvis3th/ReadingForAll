'use strict';
/*
 * Isolated web E2E for phase 2 fixes: raw palette editing, precise #tags,
 * excerpt search, search scope hint, association editing UX, labelled layer filters.
 * Run: node app/test_phase2_web.cjs
 */
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function loadPlaywright() {
  for (const candidate of [
    'playwright-core',
    path.join(__dirname, '..', 'desktop', 'node_modules', 'playwright-core'),
    path.join(os.tmpdir(), 'rfa-audit-tools', 'node_modules', 'playwright-core'),
  ]) {
    try { return require(candidate); } catch {}
  }
  throw Error('playwright-core is required for test_phase2_web.cjs');
}
const { chromium } = loadPlaywright();
const ROOT = path.resolve(__dirname, '..');
const PORT = 19000 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rfa-phase2-web-'));
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].filter(Boolean).find(p => fs.existsSync(p));
if (!CHROME) throw Error('Chrome/Edge executable not found; set CHROME_PATH');
const PYTHON = process.env.ISM_TEST_PYTHON || (fs.existsSync('D:/Python/python.exe') ? 'D:/Python/python.exe' : 'python');
const delay = ms => new Promise(r => setTimeout(r, ms));
const proc = spawn(PYTHON, ['app/server.py'], { cwd: ROOT, windowsHide: true, env: { ...process.env, ISM_HOME: HOME, ISM_PORT: String(PORT) }, stdio: ['ignore', 'ignore', 'pipe'] });
proc.stderr.on('data', () => {});

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/health'); if ((await r.text()) === 'ismism-reader') return; } catch {}
    await delay(200);
  }
  throw Error('isolated server did not start');
}
async function rawApi(op, extra = {}) {
  const r = await fetch(BASE + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify({ op, ...extra }) });
  const j = await r.json();
  if (j.error) throw Error(j.error);
  return j;
}
async function until(fn, timeout = 6000, label = 'condition') {
  const end = Date.now() + timeout; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await delay(100); }
  throw Error('timeout waiting for ' + label + ': ' + String(last?.message || last));
}

(async () => {
  let browser;
  try {
    await waitHealth();
    const imported = await rawApi('import', { name: '阶段二测试书', files: [{ path: 'phase2-book.md', data: Buffer.from('# 阶段二首章\n\n导入书内容 主体性').toString('base64') }] });
    assert.equal(imported.added, 1);
    const importedId = imported.id;
    browser = await chromium.launch({ executablePath: CHROME, headless: true });

    // Seed one chapter with tagged annotations, an annotation quote and a pure highlight.
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
    const p = await ctx.newPage();
    p.setDefaultTimeout(12000);
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    p.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE ' + m.text()); });
    await p.goto(BASE + '/#v1_01-sec-1');
    await p.waitForSelector('article p.body-p');
    await p.waitForTimeout(700);
    const setup = await p.evaluate(async () => {
      await loadChapters(['v1_01-sec-1']);
      const c = by('v1_01-sec-1');
      const el = document.createElement('article'); el.innerHTML = c.body;
      const text = el.textContent;
      const a = anchor(text, 10, 30, c);
      const add = (id, title, body) => persist({ ...draft(a), id, title, text: body });
      await add('tagAI', '标签AI', '#AI 大写精确命中');
      await add('tagLower', '标签小写', '#ai 小写精确命中');
      await add('tagAIR', '标签AIR', '#AIR 长标签不应命中 AI');
      await add('tagFake', '伪标签', 'x#AI 前无空白不是标签');
      await add('tagPhilo', '哲学标签', '#哲学 精确父标签');
      await add('tagPhiloSub', '哲学子标签', '#哲学/本体论 子标签');
      await add('tagTech', '技术标签', '#技术_2/子-分支 技术标签');
      const root = document.querySelector('.pane[data-side="0"] article');
      const bodyText = root.textContent;
      const take = (slice, len) => (slice.match(new RegExp('[\\u4e00-\\u9fff]{' + len + ',}')) || [slice.trim().slice(0, len)])[0];
      const quoteH = bodyText.slice(60, 84);
      picking = anchor(bodyText, 60, 84, by(current.id));
      const before = new Set(notes.map(n => n.id));
      await highlight(2);
      const hl = notes.find(n => inkOnly(n) && !before.has(n.id));
      const quoteN = bodyText.slice(120, 150);
      await persist({ ...draft(anchor(bodyText, 120, 150, c)), id: 'exNote', title: '摘录注释', text: '普通笔记正文独有词 ZZONLY' });
      const later = bodyText.slice(2000, 2120);
      const bodyOnly = (later.match(/[\u4e00-\u9fff]{5,}/) || [later.trim().slice(0, 6)])[0];
      return { highlightId: hl.id, highlightQuote: hl.quote, quoteN, highlightTerm: take(quoteH, 2), annotationTerm: take(quoteN, 3), bodyOnly, textLength: bodyText.length };
    });
    assert.ok(setup.textLength > 4000, 'chapter body is long enough for isolated selections');
    assert.ok(setup.highlightQuote.includes(setup.highlightTerm), 'highlight term comes from its quote');
    assert.ok(setup.quoteN.includes(setup.annotationTerm), 'annotation term comes from its quote');

    async function closePanel() {
      if (await p.evaluate(() => panel.open)) await p.evaluate(() => panel.close());
      if (await p.evaluate(() => dlg.open)) await p.keyboard.press('Escape');
    }
    async function search(query, tabName) {
      await closePanel();
      await p.locator('body').click({ position: { x: 2, y: 2 } }).catch(() => {});
      await p.keyboard.press('Control+k');
      await p.waitForSelector('#find');
      if (tabName) await p.locator('.findTabs button', { hasText: tabName }).first().click();
      await p.fill('#find', query);
      await p.waitForTimeout(350);
      return p.evaluate(() => ({
        text: $('#matches').innerText,
        ids: [...document.querySelectorAll('#matches .match')].map(b => (b.getAttribute('onclick') || '').match(/jump\('([^']+)'\)/)?.[1]).filter(Boolean),
        excerpts: document.querySelectorAll('#matches .excerptHit').length,
      }));
    }
    const sortIds = a => [...a].sort();

    // 1) Precise tag search.
    let r = await search('#AI', '标签');
    assert.deepEqual(sortIds(r.ids), ['tagAI', 'tagLower'], '#AI matches exact AI tags only, case-insensitive');
    assert.equal(r.ids.includes('tagAIR'), false, '#AI must never match #AIR');
    assert.equal(r.ids.includes('tagFake'), false, 'x#AI is not a tag boundary');
    r = await search('哲学', '标签');
    assert.deepEqual(sortIds(r.ids), ['tagPhilo', 'tagPhiloSub'], 'parent tag matches exact tag and slash child');
    r = await search('#哲学/', '标签');
    assert.deepEqual(sortIds(r.ids), ['tagPhilo', 'tagPhiloSub'], 'trailing slash on parent query is normalized');
    r = await search('#技术_2', '标签');
    assert.deepEqual(r.ids, ['tagTech'], 'digits underscore slash and hyphen tags supported');
    r = await search('AIR', '标签');
    assert.deepEqual(sortIds(r.ids), ['tagAIR'], 'exact long tag still matches its own name');
    console.log('PASS precise #tag search (#AI not #AIR, parent prefix, punctuation/case)');

    // 2) Excerpt search includes annotations + pure highlights, and only searches quote text.
    r = await search(setup.highlightTerm, '摘录');
    assert.ok(r.ids.includes(setup.highlightId), 'pure inkOnly highlight quote is found in 摘录 mode');
    assert.equal(r.excerpts, r.ids.length, 'excerpt results are explicitly marked');
    assert.match(r.text, /高亮摘录/);
    const hlBtn = await p.evaluate(id => {
      const b = [...document.querySelectorAll('#matches .match')].find(x => (x.getAttribute('onclick') || '').includes(`jump('${id}')`));
      if (!b) return false; b.click(); return true;
    }, setup.highlightId);
    assert.equal(hlBtn, true);
    await p.waitForFunction(id => !panel.open && !!document.querySelector(`article mark[data-ids~="${id}"]`), setup.highlightId);
    r = await search(setup.annotationTerm, '摘录');
    assert.ok(r.ids.includes('exNote'), 'annotation quote is found in 摘录 mode');
    r = await search(setup.bodyOnly, '摘录');
    assert.equal(r.ids.length, 0, 'body text outside all quotes is not matched by 摘录 mode');
    assert.match(r.text, /0 条摘录/);
    r = await search(setup.bodyOnly, '原文');
    assert.ok(/[1-9]\d* 处原文/.test(r.text), 'same body-only term is still found by full-text search');
    r = await search('ZZONLY', '摘录');
    assert.equal(r.ids.length, 0, 'note prose is not excerpt quote');
    r = await search('ZZONLY', '注释');
    assert.ok(r.ids.includes('exNote'), 'plain note text search still works in 注释 mode');
    // Excerpt search honours book/date scope.
    r = await search(setup.highlightTerm, '摘录');
    assert.ok(r.ids.includes(setup.highlightId));
    await p.evaluate(async () => { $('#findBook').value = '1'; await lookup(); });
    await p.waitForTimeout(250);
    assert.equal(await p.locator('#matches .excerptHit').count(), 0, '摘录 respects book filter');
    await p.evaluate(async () => { $('#findBook').value = ''; $('#findStart').value = '2099-01-01'; await lookup(); });
    await p.waitForTimeout(250);
    assert.equal(await p.locator('#matches .excerptHit').count(), 0, '摘录 respects date filter');
    console.log('PASS 摘录 search: highlight + annotation, quote-only, click locates mark, filters apply, text search retained');

    // 3) Exact scope hint for full-text search with layer/date filter.
    r = await search('主体性', '原文');
    assert.match(r.text, /处原文/);
    assert.equal(r.text.includes('已按图层/日期限定在有匹配标记的章节内检索全文'), false, 'no scope hint without layer/date filter');
    await p.evaluate(async () => { $('#findLayer').value = 'first'; await lookup(); });
    await p.waitForFunction(() => $('#matches')?.innerText.includes('已按图层/日期限定在有匹配标记的章节内检索全文'));
    assert.match(await p.locator('#matches').innerText(), /[1-9]\d* 处原文/, 'layer-limited full-text search still returns real hits');
    await p.evaluate(async () => { $('#findLayer').value = ''; $('#findStart').value = '2099-01-01'; await lookup(); });
    await p.waitForFunction(() => $('#matches')?.innerText.includes('已按图层/日期限定在有匹配标记的章节内检索全文'));
    await closePanel();
    console.log('PASS explicit layer/date full-text search scope hint');

    // 4) Raw palette manager must not read or dirty computed paints.
    const ctxB = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
    const pb = await ctxB.newPage();
    const paletteErrors = [];
    pb.on('pageerror', e => paletteErrors.push(e.message));
    await pb.goto(BASE + '/');
    await pb.waitForSelector('.libBook');
    await pb.waitForTimeout(700);
    await pb.evaluate(() => { prefs.paints[themeId()] = { 0: '#123456' }; redrawStyle(); });
    assert.equal(await pb.evaluate(() => colors[0][1]), '#123456', 'computed color has current-theme override');
    await pb.evaluate(() => manageColors());
    await pb.waitForSelector('#panel[open] #name0');
    const paletteModal = await pb.evaluate(() => ({ text: panel.innerText, name: $('#name0').value, color: $('#col0').value, raw: all.palette?.colors || palette }));
    assert.ok(paletteModal.text.includes('当前主题有自定义覆写色，此处修改的是全局默认色'), 'override hint is shown');
    assert.equal(paletteModal.name, '重点原文', 'manager reads raw palette name, not computed paints');
    assert.equal(paletteModal.color, '#eab308', 'manager reads raw palette color, not computed override');
    await pb.fill('#name0', '审计主色');
    await pb.locator('#col0').fill('#112233');
    await pb.locator('#panel button', { hasText: '保存' }).last().click();
    await pb.waitForFunction(() => !panel.open);
    let palette = await pb.evaluate(() => ({ raw: all.palette?.colors, paints: prefs.paints[themeId()], computed: colors[0][1], palette: palette[0] }));
    assert.deepEqual(palette.raw[0], ['审计主色', '#112233'], 'edited global default saved to raw palette');
    assert.deepEqual(palette.paints, { 0: '#123456' }, 'saveColors does not overwrite or dirty theme paints');
    assert.equal(palette.computed, '#123456', 'current theme override still wins after saving');
    await pb.reload();
    await pb.waitForSelector('.libBook');
    await pb.waitForTimeout(700);
    palette = await pb.evaluate(() => ({ raw: all.palette?.colors, paints: prefs.paints[themeId()], computed: colors[0][1] }));
    assert.deepEqual(palette.raw[0], ['审计主色', '#112233'], 'raw palette persists in SQLite history');
    assert.deepEqual(palette.paints, { 0: '#123456' });
    assert.equal(palette.computed, '#123456');
    // A theme without paints gets no hint and is not given a paints entry by saving.
    await pb.evaluate(() => { prefs.theme = 2; prefs.mode = 'manual'; redrawStyle(); manageColors(); });
    await pb.waitForSelector('#panel[open] #name0');
    assert.equal((await pb.locator('#panel').innerText()).includes('当前主题有自定义覆写色'), false, 'no override hint for unmodified theme');
    await pb.locator('#panel button', { hasText: '保存' }).last().click();
    await pb.waitForFunction(() => !panel.open);
    assert.equal(await pb.evaluate(() => Object.prototype.hasOwnProperty.call(prefs.paints, '2')), false, 'saving without override does not create/dirty paints entry');
    assert.deepEqual(paletteErrors, []);
    await ctxB.close();
    console.log('PASS raw global palette editing, override hint, paints untouched and still effective');

    // 5) Cross-chapter association: state visibility, cancel, completion dialog, one-click edit.
    const pc = await ctx.newPage();
    const assocErrors = [];
    pc.on('pageerror', e => assocErrors.push(e.message));
    await pc.goto(BASE + '/#v1_01-sec-1');
    await pc.waitForSelector('article p.body-p');
    await pc.waitForTimeout(800);
    async function selectRange(a, b) {
      await pc.evaluate(([a, b]) => {
        const root = document.querySelector('.pane[data-side="0"] article');
        const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let k = 0, r = document.createRange();
        while (w.nextNode()) {
          const n = w.currentNode;
          if (k <= a && a < k + n.length) r.setStart(n, a - k);
          if (k < b && b <= k + n.length) r.setEnd(n, b - k);
          k += n.length;
        }
        getSelection().removeAllRanges(); getSelection().addRange(r); selection();
      }, [a, b]);
      await pc.waitForSelector('#pop .dot');
    }
    async function clickPop(name) {
      const ok = await pc.evaluate(name => {
        const b = [...document.querySelectorAll('#pop button')].find(x => x.textContent.trim() === name);
        if (!b) return false; b.click(); return true;
      }, name);
      assert.equal(ok, true, 'popup button exists: ' + name);
    }
    const a1 = Math.floor(setup.textLength * 0.30), b1 = a1 + 18;
    const a2 = a1 + 140, b2 = a2 + 22;
    await selectRange(a1, b1);
    await clickPop('关联');
    await pc.waitForFunction(() => toast.textContent.includes('已记录关联起点') && !!linkSource);
    assert.equal(await pc.locator('.linkSource').innerText(), '已记录关联起点 · 取消', 'linkSource state is visible in toolbar');
    const firstSource = await pc.evaluate(() => linkSource);
    await pc.locator('.linkSource').click();
    await pc.waitForFunction(() => linkSource === '');
    assert.match(await pc.evaluate(() => toast.textContent), /已取消关联起点/);
    assert.equal(await pc.locator('.linkSource').count(), 0, 'cancel clears visible linkSource state');

    await selectRange(a1, b1);
    await clickPop('关联');
    await pc.waitForFunction(() => !!linkSource && toast.textContent.includes('已记录关联起点'));
    const sourceId = await pc.evaluate(() => linkSource);
    assert.notEqual(firstSource, undefined);
    await selectRange(a2, b2);
    await pc.waitForFunction(() => $('#pop')?.innerText.includes('完成关联'));
    await clickPop('完成关联');
    await pc.waitForFunction(() => panel.open && panel.querySelector('h2')?.textContent === '关联已建立');
    assert.equal(await pc.evaluate(() => linkSource), '', 'linkSource cleared after completion');
    const done = await pc.evaluate(() => ({ text: panel.innerText, buttons: [...panel.querySelectorAll('button')].map(b => ({ text: b.innerText.trim(), onclick: b.getAttribute('onclick') })) }));
    assert.match(done.text, /编辑关联笔记/);
    assert.match(done.text, /编辑起点笔记/);
    assert.equal(done.buttons.some(b => b.text.includes('编辑关联笔记') && b.onclick?.includes('edit(')), true);
    const linkedId = (done.buttons.find(b => b.text.includes('编辑关联笔记')).onclick.match(/edit\('([^']+)'\)/) || [])[1];
    assert.ok(linkedId, 'one-click edit target exists');
    let linked = await pc.evaluate(id => ({ note: all[id] }), linkedId);
    assert.deepEqual(linked.note.links, [{ id: sourceId, type: '关联' }], 'single directed link remains the data model');
    assert.equal((await pc.evaluate(id => (all[id].links || []).length, sourceId)), 0, 'source record does not get a duplicated reverse link');
    // Click the prominent button; the genuine editor opens for the newly created linked note.
    await pc.locator('#panel button', { hasText: '编辑关联笔记' }).click();
    await pc.waitForSelector('#panel[open] #editor');
    assert.equal(await pc.evaluate(() => editing.id), linkedId);
    assert.equal(await pc.locator('#links select').first().inputValue(), '关联');
    // Edit relation type through the custom picker and add a real annotation body.
    await pc.locator('#links .picker').first().click();
    await pc.locator('.fly button', { hasText: '延伸' }).first().click();
    assert.equal(await pc.evaluate(() => editing.links[0].type), '延伸', 'relation type editable inline');
    await pc.fill('#text', '补充批注：关联体验测试');
    await pc.locator('#editor button.pill').click();
    await pc.waitForFunction(() => !panel.open);
    await until(async () => (await pc.evaluate(id => all[id].links?.[0]?.type, linkedId)) === '延伸', 4000, 'edited relation persisted');
    linked = await pc.evaluate(([id, sourceId]) => ({ note: all[id], source: all[sourceId], incoming: noteIndex.incoming.get(sourceId).map(e => [e.node.id, e.type]) }), [linkedId, sourceId]);
    assert.equal(linked.note.text, '补充批注：关联体验测试');
    assert.deepEqual(linked.note.links, [{ id: sourceId, type: '延伸' }]);
    assert.equal((linked.source.links || []).length, 0, 'still only one directed persisted edge');
    assert.deepEqual(linked.incoming.find(x => x[0] === linkedId), [linkedId, '延伸'], 'reverse reference is derived for display only');
    await pc.reload();
    await pc.waitForSelector('article p.body-p');
    await pc.waitForTimeout(700);
    const persistedLink = await pc.evaluate(id => ({ text: all[id].text, links: all[id].links }), linkedId);
    assert.equal(persistedLink.text, '补充批注：关联体验测试');
    assert.deepEqual(persistedLink.links, [{ id: sourceId, type: '延伸' }], 'edited relation and annotation survive reload');
    assert.deepEqual(assocErrors, []);
    await pc.close();
    console.log('PASS association: visible/cancel linkSource, completion modal, one-click edit relation type + annotation, one-way persisted');

    // 6) Layer option labels include the book/series; archived books stay out of book dropdowns.
    const ctxD = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
    const pd = await ctxD.newPage();
    const labelErrors = [];
    pd.on('pageerror', e => labelErrors.push(e.message));
    await pd.goto(BASE + '/');
    await pd.waitForSelector('.libBook');
    await pd.waitForTimeout(700);
    await pd.keyboard.press('Control+k');
    await pd.waitForSelector('#findLayer', { state: 'attached' });
    let opts = await pd.evaluate(() => [...$('#findLayer').options].map(o => o.textContent));
    assert.ok(opts.includes('主义主义 · 第一遍阅读'), 'base volumes show 主义主义 prefix: ' + JSON.stringify(opts));
    assert.equal(opts.includes('第一遍阅读'), false, 'no ambiguous bare layer label');
    await pd.evaluate(() => panel.close());
    await pd.locator('.activityRail button[aria-label="关系图谱"]').click();
    await pd.waitForSelector('#gl', { state: 'attached' });
    opts = await pd.evaluate(() => [...$('#gl').options].map(o => o.textContent));
    assert.ok(opts.includes('主义主义 · 第一遍阅读'), 'graph layer filter uses labelled layer too');
    await pd.evaluate(() => panel.close());

    const importedChapter = await pd.evaluate(id => books.find(b => b.scope === id).chapters[0].id, importedId);
    await pd.evaluate(id => { location.hash = id; }, importedChapter);
    await pd.waitForSelector('article p.body-p');
    await pd.waitForTimeout(700);
    await pd.keyboard.press('Control+k');
    await pd.waitForSelector('#findLayer', { state: 'attached' });
    opts = await pd.evaluate(() => [...$('#findLayer').options].map(o => o.textContent));
    assert.ok(opts.includes('阶段二测试书 · 第一遍阅读'), 'imported book layer shows its own book name: ' + JSON.stringify(opts));
    assert.equal(opts.some(x => x.startsWith('主义主义 ·')), false, 'imported scope options are not mislabeled as base volumes');
    await pd.evaluate(() => panel.close());
    await pd.locator('.activityRail button[aria-label="关系图谱"]').click();
    await pd.waitForSelector('#gl', { state: 'attached' });
    opts = await pd.evaluate(() => [...$('#gl').options].map(o => o.textContent));
    assert.ok(opts.includes('阶段二测试书 · 第一遍阅读'), 'graph imported layer option labelled with imported book');
    await pd.evaluate(() => panel.close());

    await rawApi('archive', { id: importedId, archive: true });
    await pd.goto(BASE + '/?archived-check=1#home');
    await pd.waitForSelector('.libBook');
    await pd.waitForTimeout(600);
    await pd.keyboard.press('Control+k');
    await pd.waitForSelector('#findBook', { state: 'attached' });
    const booksOpts = await pd.evaluate(() => [...$('#findBook').options].map(o => o.textContent));
    assert.equal(booksOpts.some(x => x.includes('阶段二测试书')), false, 'archived book excluded from search book dropdown');
    await pd.evaluate(() => searchTab(0));
    await pd.evaluate(() => panel.close());
    await pd.locator('.activityRail button[aria-label="关系图谱"]').click();
    await pd.waitForSelector('#graphBook', { state: 'attached' });
    const graphBooks = await pd.evaluate(() => [...$('#graphBook').options].map(o => o.textContent));
    assert.equal(graphBooks.some(x => x.includes('阶段二测试书')), false, 'archived book excluded from graph book dropdown');
    assert.deepEqual(labelErrors, []);
    await ctxD.close();
    console.log('PASS layer filter labels (base = 主义主义 · 层名, imported = 书名 · 层名) and archived book exclusion');

    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('ALL PHASE 2 WEB TESTS PASSED (isolated home: ' + HOME + ')');
  } finally {
    if (browser) await browser.close().catch(() => {});
    proc.kill();
    await delay(250);
    try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
  }
})().catch(e => { console.error(e && e.stack || e); process.exitCode = 1; });
