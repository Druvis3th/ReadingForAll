# 第 8 阶段：大书库性能优化与故障恢复演练 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate N+1 SQLite catalog/search queries, add exact-equivalence fast search paths and zero-sleep online snapshots on Desktop, degrade broken backup directories gracefully on `op="list"`, unify actionable recovery error guidance across Web and Desktop, verify with end-to-end fault drills and 10/100/500 mixed-library re-benchmarks, and finalize Phase 8 docs.

**Architecture:** Both Web (Python 3.10+ HTTP server + vanilla JS) and Windows Desktop (Tauri 2 Rust IPC + Vue 3) keep their independent SQLite `user_version = 2` libraries and `study-portable-2` format unchanged. Performance gains come from single-query batch reads in catalog/search, a 3-tier exact-equivalence literal matcher in Rust `catalog::search`, and removing per-256-page 10 ms sleeps in Rust SQLite online backups; recoverability gains come from graceful `op="list"` degradation (`pathError`), unified "原书库未受影响 + 下一步" error formatting, Settings UI alert handling, and dual-client fault drills wired into `npm test`.

**Tech Stack:** Python 3.10+ (`sqlite3`, `unittest`), Rust (`rusqlite`, `regex`, `serde_json`, `cargo test`), Node.js / Playwright (`playwright-core`), Vue 3 / TypeScript (Vite + Tauri 2).

**Spec:** [docs/superpowers/specs/2026-12-27-large-library-and-recovery-design.md](../specs/2026-12-27-large-library-and-recovery-design.md)

## Global Constraints

- SQLite `PRAGMA user_version = 2` and `study-portable-2` ZIP format MUST NOT change; no FTS5 tables or schema migrations.
- No new Rust crates, Python third-party packages, or npm runtime dependencies (`Cargo.lock`, `requirements.txt`, `package-lock.json` stay offline-clean).
- Single-book restore preview is explicitly deferred post-1.0; do not implement partial DB merge.
- Search outputs (`total`, `counts` with original volume indices including archived slots, `hits` order, occurrence `n`, 32-char prefix / 52-char suffix `snippet`) MUST remain byte-for-byte identical between Web and Desktop and between fast paths and regex.
- Every backup/verify/restore/path/portable failure MUST leave live `ismism.db`, `vault/`, `backup-path.txt`, `epoch`, and `last-verified.json` intact, leave no `.tmp`/`.part` files listed by `op="list"`, and return a Chinese error naming cause + `原书库未受影响` (or recovery directory) + actionable next step (preserving existing assertions on substrings `"知识库"`, `"版本已变化"`, `"512 MB"`).
- Official 1.0 budgets (must pass on post-optimization re-benchmark):
  - 100 books: Web `shelfMs ≤ 2500`, search median/P95 `≤ 250 / 400 ms`, `backupMs ≤ 500`; Desktop (debug) `shelfMs ≤ 3000`, search median/P95 `≤ 300 / 450 ms`, `backupMs ≤ 600`.
  - 500 books: Web `shelfMs ≤ 3000`, search median/P95 `≤ 600 / 850 ms`, `backupMs ≤ 1500`; Desktop (debug) `shelfMs ≤ 4000`, search median/P95 `≤ 600 / 850 ms`, `backupMs ≤ 2000`.

## Review Focus

1. **Unicode case-folding edge cases (`ſ` U+017F / `K` U+212A) and non-overlapping matches (`"aa"` in `"aaa"`)** — Rust ASCII fast-path must fall back to regex when `q` contains `k`/`K`/`s`/`S` and text contains `ſ`/`K`, and must advance by full match length to avoid overlapping hits. (Pinned in Task 1 & Task 2 unit tests.)
2. **Multi-byte UTF-8 / Emoji characters at exact 32-char prefix / 52-char suffix snippet boundaries** — slicing must use Unicode `char` indices, never raw byte offsets, and match Python slicing identically. (Pinned in Task 1 & Task 2 unit tests.)
3. **Backup directory replaced by a regular file (or missing path) before opening 「设置与备份」** — `op="list"` must NOT fail; it must return `pathError` so Settings still opens and 「更改目录」 lets the user recover. (Pinned in Task 3, Task 4 & Task 5.)
4. **Corrupted `vault-restore.pending` marker on startup** — must refuse silent overwrite, keep `vault/` and `vault-previous-*` intact, and report the marker/backup location clearly. (Pinned in Task 3 & Task 4 unit tests.)
5. **Failing `verify` on a corrupted `.db` while an earlier valid `lastVerified` proof exists** — must fail with actionable guidance without corrupting or clearing the valid `last-verified.json` proof. (Pinned in Task 3, Task 4 & Task 5.)

---

## File Structure

- `app/imports.py` — Batch chapter loading in `catalog(db)` (single `SELECT book, id, title` query).
- `app/library.py` — Batch chapter scan in `query(root, request, db)` preserving book `rowid` + chapter `ord` ordering and old-SQLite fallback without `json_extract`.
- `desktop/src-tauri/src/catalog.rs` — Batch chapter loading in `books(db)`, batch chapter scan + 3-tier exact-equivalence matcher in `search(db, req)`.
- `desktop/src-tauri/src/store.rs` — Zero-sleep `Backup::run_to_completion(-1, Duration::ZERO, None)` in `snapshot()`, actionable recovery error helper.
- `desktop/src-tauri/src/recovery.rs` — Zero-sleep `Backup::run_to_completion(-1, Duration::ZERO, None)` in `install()`, actionable error guidance on restore/recovery failures.
- `desktop/src-tauri/src/portable.rs` — Actionable error guidance on bad/truncated/corrupted portable ZIP & export failures.
- `desktop/src-tauri/src/main.rs` — Graceful `list_backups()` degradation (`pathError`) when backup directory is unavailable; actionable error messages on `backup`/`verify`/`restore`/`path`/`import_portable`.
- `app/server.py` — Graceful `_backup_listing()` degradation (`pathError`); unified actionable error wrapper for recovery operations.
- `app/reader.js` — Render `r.pathError` alert in Settings backup card; ensure Settings backup/restore/path/portable handlers surface errors visibly without breaking modal context.
- `desktop/src/Panels.vue` — Render `backup.pathError` alert in Settings backup card; wrap `settings()` and `changeBackupPath()` in `try/catch` with visible `role="alert"` error banner.
- `app/test_books.py` — Search equivalence tests + Web backend 5-category fault drills.
- `desktop/tests/recovery-drill.cjs` — Shared Playwright E2E fault-recovery drill suite for both Web and Desktop.
- `app/books.cjs`, `desktop/tests/native.cjs`, `app/regression.cjs` — Wire `STUDY_TEST_RECOVERY=1` into dual-client E2E and `npm test`.
- `docs/superpowers/specs/2026-12-27-large-library-and-recovery-design.md`, `docs/roadmap.md`, `docs/README.md` — Record before/after benchmark numbers, finalize Phase 8 status, advance next step to Phase 9.

---

### Task 1: 网页版批量书目/检索查询与等价回归

**Files:**
- Modify: `app/imports.py:763-790`
- Modify: `app/library.py:45-118`
- Test: `app/test_books.py`

**Interfaces:**
- Consumes: existing `books(id, meta, cover, source, etag, selection, stamp)` and `chapters(id, book, ord, title, source, checksum, body, plain)` with index `book_chapters(book, ord)`.
- Produces: unchanged `imports.catalog(db) -> list[dict]` and `library.query(root, request, db) -> dict(hits, total, counts)`.

- [ ] **Step 1: Write failing search-equivalence & catalog-order unit tests in `app/test_books.py`**

Add `test_catalog_and_search_equivalence_edge_cases(self)` in `Library` (`app/test_books.py`) inserting 3 books (book `a`, archived `hidden`, book `c`) with chapters covering:
- 1-char and 2-char Chinese short terms (`"道"`, `"实践"`),
- overlapping pattern (`"aa"` in `"aaa"` must produce `total == 1`, `n == 0`),
- mixed-case ASCII & regex metacharacters (`"Sample+7.[x]"` vs `"sample+7.[X]"`),
- Unicode case-folding aliases (`"ſ"` matching `"s"` and `"K"` matching `"k"`),
- Emoji at exact 32-char prefix & 52-char suffix boundaries (assert exact `snippet` length and char slicing),
- `catalog(db)` preserves book `rowid` order and chapter `ord` order across multiple books,
- `query()` with `bookId`, `books`, `volume`, `ids`, `offset` preserves exact `counts` keys (e.g. `{5: ..., 7: ...}` skipping archived slot `6`) and pagination order,
- fallback path when `json_extract` raises `sqlite3.OperationalError("no such function: json_extract")`.

- [ ] **Step 2: Run the new unit test to establish baseline**

Run: `python -B -m unittest app.test_books.Library.test_catalog_and_search_equivalence_edge_cases -v`
Expected: runs and passes on current N+1 implementation (establishing exact behavioral oracle before refactoring; verify `catalog` & `query` assertions match current semantics).

- [ ] **Step 3: Refactor `imports.catalog(db)` in `app/imports.py` to batch-load chapters**

Replace per-book `db.execute("select id,title from chapters where book=? order by ord", (key,))` inside the `books` loop with a single upfront query:
`select book,id,title from chapters order by book,ord` grouped into `by_book: dict[str, list[dict]]`, then assign `chapters=by_book.get(key, [])` while iterating `select id,meta,source,stamp,length(cover) from books order by rowid`.

- [ ] **Step 4: Refactor `library.query(root, request, db)` in `app/library.py` to batch-scan chapters**

Keep built-in book scan unchanged. For imported books:
1. Build `selected_extra: list[tuple[int, str]]` (preserving original volume index `len(books) + idx`, skipping archived or filtered-out books).
2. If `len(selected_extra) == 1`, query `select id,plain from chapters where book=? order by ord` for that single slug.
3. If `len(selected_extra) > 1`, map `vol_by_book = {slug: vol for vol, slug in selected_extra}` and run a single query:
   - Try `select c.book,c.id,c.plain from chapters c join books b on b.id=c.book where coalesce(json_extract(b.meta,'$.archived'),0)!=1 order by b.rowid,c.ord` (falling back to the same join without the `json_extract` `WHERE` clause if `no such function: json_extract`), skipping rows whose `book` is not in `vol_by_book`.
4. Feed `(key, s)` into the existing `literal` (`str.count`/`str.find`) or `pattern.finditer` matcher, updating `total`, `hits` (capped at 60 from `offset`), and `counts[vol]`.

- [ ] **Step 5: Run Python unit tests to verify equivalence**

Run: `python -B -m unittest discover -s app -p "test_*.py" -v`
Expected: ALL tests PASS (including `test_catalog_and_search_equivalence_edge_cases` and `test_search_preserves_offsets_and_filtered_volume_numbers`).

- [ ] **Step 6: Commit Task 1**

```bash
git add app/imports.py app/library.py app/test_books.py
git commit -m "perf(web): batch catalog and search chapter queries with equivalence tests"
```

---

### Task 2: 桌面版批量读取、检索快路径与快照步长优化

**Files:**
- Modify: `desktop/src-tauri/src/catalog.rs:25-206`
- Modify: `desktop/src-tauri/src/store.rs:433-451`
- Modify: `desktop/src-tauri/src/recovery.rs:101-110`

**Interfaces:**
- Consumes: SQLite `books`, `chapters` tables and `book_chapters(book, ord)` index.
- Produces: unchanged `catalog::books(db: &Connection) -> Result<Vec<V>>`, `catalog::search(db: &Connection, req: &V) -> Result<V>`, `store::snapshot(source: &Path, dest: &Path) -> Result<()>`, `recovery::install(...) -> Result<()>`.

- [ ] **Step 1: Write failing equivalence unit tests in `desktop/src-tauri/src/catalog.rs`**

Add `#[test] fn fast_search_paths_match_unicode_regex_on_all_edge_cases() -> Result<()>` and `#[test] fn books_batch_preserves_order() -> Result<()>` in `catalog::tests`:
- Assert `books(&db)` preserves book `rowid` order and chapter `ord` order across multiple imported books (including a book with 0 chapters).
- Assert `search(&db, ...)` against an inline reference `RegexBuilder::new(&regex::escape(q)).case_insensitive(true)` oracle across:
  - 1-char & 2-char Chinese (`"道"`, `"实践"`), multi-char Chinese (`"星湾手札"`),
  - overlapping ASCII & Chinese (`"aa"` in `"aaa"`, `"人人"` in `"人人人"`),
  - mixed-case ASCII & regex metacharacters (`"fIeLdLoG"`, `"Sample+7.[x]"`),
  - Unicode case-folding edge cases (`"s"` matching `"ſ"` U+017F, `"k"` matching `"K"` U+212A, and non-ASCII cased `"straße"` / `"ÉCOLE"`),
  - Emoji / 4-byte UTF-8 characters sitting right across the 32-char prefix and 52-char suffix snippet cut points,
  - archived book volume-index preservation, `bookId`, `books`, `volume`, `ids`, `offset` pagination.

- [ ] **Step 2: Run `cargo test` to verify new tests compile & check baseline**

Run: `cargo test --locked --features custom-protocol --manifest-path desktop/src-tauri/Cargo.toml catalog::tests`
Expected: PASS against current regex-only implementation (locking the exact oracle before adding fast paths).

- [ ] **Step 3: Implement batch chapter load in `catalog::books(db)` (`desktop/src-tauri/src/catalog.rs`)**

Query `select book,id,title from chapters order by book,ord` once into `HashMap<String, Vec<V>>`, then pop/remove each book's chapter vec when iterating `select id,meta,source,stamp,cover,etag,selection from books order by rowid`.

- [ ] **Step 4: Implement batch scan + 3-tier exact-equivalence matcher in `catalog::search(db, req)` (`desktop/src-tauri/src/catalog.rs`)**

1. Build `Matcher` enum:
   - `Literal(String)` when `q.chars().all(|c| !c.is_ascii() && c.to_lowercase().eq(c.to_uppercase()))` — scan via `text.match_indices(needle)`.
   - `AsciiCi { lower: Vec<u8>, has_fold_alias: bool, fallback: Option<regex::Regex> }` when `q.is_ascii()` (`has_fold_alias = lower.iter().any(|&b| b == b'k' || b == b's')`) — if `has_fold_alias && (text.contains('\u{017f}') || text.contains('\u{212a}'))`, run `fallback` regex; otherwise scan `text.as_bytes()` non-overlapping by matching first byte (`b.to_ascii_lowercase() == first`) and `slice.eq_ignore_ascii_case(&lower)`, advancing `pos += lower.len()` on match (UTF-8 safe because every byte in `lower` is ASCII `< 0x80`, so matches can only begin and end on valid UTF-8 char boundaries).
   - `Unicode(regex::Regex)` for all other queries (e.g. non-ASCII cased letters).
2. Share one `record_match(id, text, m_start, m_end, ...)` closure for all 3 tiers so `total`, `n`, and char-based `[32 chars before .. 52 chars after]` snippet slicing are identical.
3. Batch-read imported chapters: collect selected imported books `(vol_index, slug)` in `rowid` order; if 0 selected skip DB chapter scan; if 1 selected query `select id,plain from chapters where book=? order by ord`; if >1 selected map `slug -> vol_index` and stream a single `select c.book,c.id,c.plain from chapters c join books b on b.id=c.book where coalesce(json_extract(b.meta,'$.archived'),0)!=1 order by b.rowid,c.ord`, accumulating `counts` per volume index.

- [ ] **Step 5: Remove artificial 10 ms sleep in `store::snapshot()` and `recovery::install()`**

In `desktop/src-tauri/src/store.rs:440` and `desktop/src-tauri/src/recovery.rs:106`, replace:
`Backup::new(&src, &mut dst)?.run_to_completion(256, Duration::from_millis(10), None)?;`
with:
`Backup::new(&src, &mut dst)?.run_to_completion(-1, Duration::ZERO, None)?;`

- [ ] **Step 6: Run all Rust tests**

Run: `cargo test --locked --features custom-protocol --manifest-path desktop/src-tauri/Cargo.toml`
Expected: ALL Rust tests PASS with zero warnings.

- [ ] **Step 7: Commit Task 2**

```bash
git add desktop/src-tauri/src/catalog.rs desktop/src-tauri/src/store.rs desktop/src-tauri/src/recovery.rs
git commit -m "perf(desktop): batch catalog/search, add fast literal scan, remove backup sleep"
```

---

### Task 3: 网页版 `op="list"` 失效降级、恢复错误指引与后端故障演练

**Files:**
- Modify: `app/server.py:148-180,1115-1365,1480-1610,1850-1915`
- Modify: `app/reader.js:1590-1645,1835-1915`
- Test: `app/test_books.py`

**Interfaces:**
- Produces (Web API `op="list"`):
  `{ path: str, vault: str, files: list[str], portables: list[str], sizes: dict[str, int], lastVerified: dict | None, pathError: str, schedule: dict }` — never throws solely because the configured backup directory cannot be created or listed (`pathError` is `""` when healthy, non-empty actionable Chinese message when unavailable).
- Produces (Web error responses on `backup`, `verify`, `restore`, `path`, `portable`, `import_portable`, `POST /api/import-portable`):
  JSON `{"error": "<cause + 原书库未受影响 + 下一步建议>"}` with HTTP 400.

- [ ] **Step 1: Write failing backend fault-drill tests in `app/test_books.py`**

Add tests to `Library` in `app/test_books.py`:
1. `test_unavailable_backup_path_degrades_list_and_protects_writes`:
   - Write a regular file `blocker = r.DATA / "not-a-dir"`, point `backup-path.txt` to it.
   - Assert `r.api({"op": "list"})` succeeds with `files == []`, `portables == []`, `path == str(blocker)`, `vault == str(r.VAULT)`, and `pathError` mentioning `"备份目录"` and `"更改目录"` (or `"更换"`).
   - Assert `r.api({"op": "backup"})`, `r.api({"op": "portable"})`, `r.api({"op": "path", "path": str(blocker)})` raise errors mentioning `"原书库未受影响"` and actionable next step, while existing DB & Vault remain untouched.
2. `test_corrupted_backup_and_portable_rejections_keep_library_and_last_verified`:
   - Take a valid backup `good`, call `verify` on `good`, verify `lastVerified["name"] == good`.
   - Write a truncated `.db` (`bad.db`), a `user_version=99` `.db` (`future.db`), a non-ZIP `.zip` (`bad.zip`), a ZIP with a corrupted `data/ismism.db` (`bad-db.zip`).
   - Assert `verify`/`restore` on `bad.db` & `future.db` and `import_portable` on `bad.zip` & `bad-db.zip` all fail with `"原书库未受影响"` + next-step guidance, while `lastVerified["name"]` is still `good`, DB state and `vault/` are unchanged, and `epoch` is unchanged.
3. `test_corrupted_pending_marker_keeps_vault_and_explains_recovery`:
   - Write invalid content `"corrupted"` into `r.DATA / "vault-restore.pending"` alongside `r.VAULT / "keep.md"`.
   - Assert `r.init()` raises `ValueError` referencing both `"备份"` and `vault-restore.pending`, and `keep.md` is untouched.

- [ ] **Step 2: Run the new Python tests to verify they fail**

Run: `python -B -m unittest app.test_books.Library.test_unavailable_backup_path_degrades_list_and_protects_writes app.test_books.Library.test_corrupted_backup_and_portable_rejections_keep_library_and_last_verified app.test_books.Library.test_corrupted_pending_marker_keeps_vault_and_explains_recovery -v`
Expected: FAIL (`_backup_listing` currently raises `FileExistsError`/`OSError`, and errors lack `原书库未受影响` / next-step wording).

- [ ] **Step 3: Implement graceful `_backup_listing()` degradation and unified recovery error guidance in `app/server.py`**

1. In `_backup_listing(verified=None)`:
   - Return `"pathError": ""` on normal execution.
   - When `verified is None` and `base.mkdir(...)` or `base.iterdir()` fails with `OSError`, catch it and return `{ path: str(base), files: [], portables: [], sizes: {}, lastVerified: None, vault: str(VAULT), pathError: f"当前备份目录不可用（{e}）。原书库未受影响，请在「设置与备份」点击「更改目录」选择知识库外可写的本地目录。" }`.
2. Add `_format_recovery_error(action, err)` in `app/server.py` to normalize recovery-path `OSError`, `sqlite3.Error`, `zipfile.BadZipFile`, and `ValueError` messages on `verify`, `backup`, `restore`, `path`, `portable`, `import_portable`, and `POST /api/import-portable` so every failure preserves key existing phrases (`"知识库"`, `"512 MB"`, `"版本"`) and appends `"原书库未受影响，请..."` with a concrete next step matching the failure category (disk space/IO → check space or change backup dir; bad DB/ZIP → pick another verified backup or re-export; bad path → choose writable directory outside vault).
   - Keep `test_backup_failures_keep_existing_files_and_path` and `test_interrupted_package_is_not_listed` passing (preserve exception types where unit tests assert `OSError`/`sqlite3.OperationalError`/`ValueError`, or raise `ValueError` at HTTP/API boundary — specifically format in `Handler.do_POST` AND in `api()`/`verify()`/`import_portable_zip()` while keeping `OSError` subclass or `ValueError` consistent with existing unit tests!). Note: check lines 318–360 of `app/test_books.py`:
     - `test_backup_failures_keep_existing_files_and_path` asserts `assertRaises(OSError)` on `r.backup("working")` and `r.api({"op": "path", ...})`, and `assertRaisesRegex(ValueError, "知识库")` on vault-inside path!
     - `test_interrupted_package_is_not_listed` asserts `assertRaises(OSError)` on `r.api({"op": "portable"})`!
     - `test_failed_import_keeps_database_and_vault_together` asserts `assertRaises(OSError)` and `assertRaisesRegex(sqlite3.OperationalError, "disk is full")`!
     - **Important**: When wrapping `OSError` or `sqlite3.OperationalError`, re-raise the **same exception type** (e.g. `OSError(formatted_msg) from e`, `sqlite3.OperationalError(formatted_msg) from e`, `ValueError(formatted_msg) from e`) preserving original detail text inside the formatted message! That keeps 100% compatibility with all existing unit tests while giving every caller and HTTP response the rich actionable message!

- [ ] **Step 4: Update Web Settings UI in `app/reader.js`**

1. In `settings(op = "list", data = {})`:
   - Render `${r.pathError ? `<p class="warn backupPathError" role="alert">${esc(r.pathError)}</p>` : ""}` inside the 「定时备份与备份目录」 card above `当前备份目录：...`, keeping 「更改目录」 clickable.
   - Wrap non-`list` calls triggered from Settings buttons (`backup`, `verify`, `restore`, `path`, `portable`, `importPortableUpload`, `importPortableFile`) so errors call `tip(err.message || String(err), "error")` AND display in a persistent `role="alert"` area inside `#panel` (`#settingsAlert`) without closing the Settings modal.

- [ ] **Step 5: Run Python unit tests**

Run: `python -B -m unittest discover -s app -p "test_*.py" -v`
Expected: ALL Python tests PASS.

- [ ] **Step 6: Commit Task 3**

```bash
git add app/server.py app/reader.js app/test_books.py
git commit -m "feat(web): degrade broken backup path in list and unify recovery error guidance"
```

---

### Task 4: 桌面版 `op="list"` 失效降级、恢复错误指引与后端故障演练

**Files:**
- Modify: `desktop/src-tauri/src/main.rs:60-245`
- Modify: `desktop/src-tauri/src/store.rs:50-80,410-460`
- Modify: `desktop/src-tauri/src/portable.rs:390-480,750-895`
- Modify: `desktop/src-tauri/src/recovery.rs:20-165`
- Modify: `desktop/src/Panels.vue:50-130,375-425`

**Interfaces:**
- Produces (Desktop IPC `op="list"`):
  Same schema as Web: `{ path, vault, files, portables, sizes, lastVerified, pathError }` (`pathError: ""` when healthy, actionable message when backup dir is unavailable).
- Produces (Desktop Settings UI):
  Displays `backup.pathError` and `settingsError` with `role="alert"` inside Settings modal without unhandled promise rejections.

- [ ] **Step 1: Write failing Rust fault-drill tests in `desktop/src-tauri/src/recovery.rs` and `desktop/src-tauri/src/portable.rs`**

Add tests:
1. In `recovery.rs::tests`:
   - `unavailable_backup_dir_degrades_list_and_protects_library`: point `backup-path.txt` to a regular file; assert `list_backups_in(&profile, &backups)` (extracted helper called by `App::list_backups`) succeeds with empty `files`/`portables` and non-empty `pathError` mentioning `"备份目录"` and `"更改目录"`; assert `store::set_backup_dir` and `restore` fail with `"原书库未受影响"`, leaving DB, Vault, and `backup-path.txt` untouched.
   - `corrupted_pending_marker_fails_without_touching_vault`: write `"bad-token"` to `data/vault-restore.pending`; assert `recover(&profile, &db)` returns `Err` mentioning `"备份"` and `vault-restore.pending` while `vault/keep.md` stays intact.
   - `failed_verify_preserves_previous_last_verified_proof`: verify a valid backup, write `last-verified.json`, then verify a corrupted `.db`; assert error contains `"原书库未受影响"` and `last-verified.json` still references the valid backup.
2. In `portable.rs::tests`:
   - `rejects_corrupted_truncated_and_bad_inner_db_zips`: test non-ZIP bytes, truncated ZIP, ZIP with corrupted CRC, and ZIP containing invalid SQLite bytes in `data/ismism.db`; assert `import_portable` fails with `"原书库未受影响"` + next-step guidance, and target DB + target `vault/` remain completely unchanged.

- [ ] **Step 2: Run `cargo test` to verify new tests fail**

Run: `cargo test --locked --features custom-protocol --manifest-path desktop/src-tauri/Cargo.toml`
Expected: FAIL on the newly added tests.

- [ ] **Step 3: Implement `list_backups_in` graceful degradation & actionable recovery error formatting in Rust**

1. Extract `pub fn list_backups(profile: &Path, backups: &Path) -> V` (in `recovery.rs` or `store.rs`, called by `App::list_backups` in `main.rs`) that returns `"pathError": ""` when healthy, and on `create_dir_all`/`read_dir` error returns empty `files`/`portables`/`sizes`, `lastVerified: null`, `path`, `vault`, and `pathError: format!("当前备份目录不可用（{e}）。原书库未受影响，请在「设置与备份」点击「更改目录」选择知识库外可写的本地目录。")`.
2. In `main.rs`, for `op == "list"`, call `list_backups` directly **without** an earlier `fs::create_dir_all(&active_backups)?` failing the request! Only require `fs::create_dir_all` for `backup` / `restore` / `verify` / `path` / `portable`!
3. Standardize recovery error messages in `store.rs`, `recovery.rs`, `portable.rs`, and `main.rs` so every failure on `backup`, `verify`, `restore`, `path`, `portable`, `import_portable` includes cause + `"原书库未受影响"` + actionable next step (while keeping existing messages for `"知识库"`, `"数据版本已变化"`, `"512 MB"` / `"512 MiB"` compatible).

- [ ] **Step 4: Update Desktop Settings UI in `desktop/src/Panels.vue`**

1. Extend `BackupList` type with `pathError?: string` and add `settingsError = ref('')`.
2. Render `<p v-if="backup.pathError" class="warn backupPathError" role="alert">{{backup.pathError}}</p>` inside the 「定时备份与备份目录」 card, and `<p v-if="settingsError" class="warn settingsAlert" role="alert">{{settingsError}}</p>` at the top of `settingsGrid` (or inside the card).
3. Wrap `settings()`, `changeBackupPath()`, `exportPortable()`, `importPortableFromPicker()`, `importPortableByName()` in `try/catch`: clear `settingsError` on start, populate `settingsError` on error (also clear stale `hint`), so Settings never fails silently or crashes on broken paths / corrupted backups / bad ZIPs.

- [ ] **Step 5: Run Rust tests and TypeScript / Vite typecheck**

Run:
- `cargo test --locked --features custom-protocol --manifest-path desktop/src-tauri/Cargo.toml`
- `npm --prefix desktop run build`
Expected: ALL Rust tests PASS and Vue/Vite build succeeds with 0 errors.

- [ ] **Step 6: Commit Task 4**

```bash
git add desktop/src-tauri/src/main.rs desktop/src-tauri/src/store.rs desktop/src-tauri/src/portable.rs desktop/src-tauri/src/recovery.rs desktop/src/Panels.vue
git commit -m "feat(desktop): degrade broken backup path in list and unify recovery error UI"
```

---

### Task 5: 双端端到端界面故障恢复演练与回归串联

**Files:**
- Create: `desktop/tests/recovery-drill.cjs`
- Modify: `app/books.cjs`
- Modify: `desktop/tests/native.cjs`
- Modify: `app/regression.cjs`

**Interfaces:**
- Produces: `desktop/tests/recovery-drill.cjs` exporting `runRecoveryDrill(page, { dataDir, backupDir, vaultDir, desktop, reopen })` + standalone runner `runRestartRecovery({ web, desktop })`.
- Consumes: Web & Desktop Settings UI (`.backupPathError`, `[role="alert"]`, `.lastVerification`, `.backupList`, 「更改目录」, 「立即备份」, 「校验」, 「恢复」, 「导入迁移包」) and `STUDY_TEST_RECOVERY=1` env flag.

- [ ] **Step 1: Create `desktop/tests/recovery-drill.cjs`**

Implement end-to-end Playwright assertions (shared across Web & Desktop):
1. **Valid baseline**: import or verify an existing note + create a valid manual backup and click 「校验」, confirming `.lastVerification` shows the valid backup name.
2. **Corrupted `.db` drill**: place `corrupted-drill.db` (truncated junk bytes) into `backupDir`, open Settings, click 「校验」 and 「恢复」 (accepting confirm dialog) → assert visible `[role="alert"]` error mentions `"原书库未受影响"`, `.lastVerification` still shows the earlier valid backup, and DB state / vault file remain intact.
3. **Corrupted `.zip` drill**: place `corrupted-drill.zip` (invalid ZIP bytes) into `backupDir`, open Settings, click 「导入迁移包」 (accepting confirm) → assert visible `[role="alert"]` error mentions `"原书库未受影响"`, DB & vault file remain intact; on Web also upload a corrupted `.zip` via `#panel input[type=file][accept*=".zip"]` and assert the same.
4. **Cancel drills**: click 「恢复」 on valid backup and cancel confirmation; click 「导入迁移包」 and cancel confirmation → assert `epoch` and state unchanged.
5. **Runtime broken backup directory & self-recovery drill**:
   - Create a regular file `blocker` in `dataDir`, write its path to `backup-path.txt`, reload / reopen Settings → assert Settings STILL opens, `.backupPathError[role="alert"]` is visible and mentions `"更改目录"`, `backupList` is empty.
   - Click 「立即备份」 while path is broken → assert `[role="alert"]` reports failure and DB/vault remain intact.
   - Click 「更改目录」, enter a new valid temp directory outside `vault` → assert `.backupPathError` clears and a new `manual-*.db` snapshot appears in the new directory!
6. **Restart crash-recovery E2E drill** (exported helper):
   - Launch isolated Web server & isolated Desktop app against two pre-staged temp profiles:
     - Profile A: `vault-restore.pending` present + `vault-previous-<token>` containing `keep.md`, `vault/` containing `interrupted.md`, DB has NO `vault_restore` receipt → start app, assert shelf renders, `vault/keep.md` restored, `vault-restore.pending` removed.
     - Profile B: `vault-restore.pending` present + `vault-previous-<token>` containing `old.md`, `vault/` containing `committed.md`, DB HAS matching `vault_restore(token)` receipt → start app, assert shelf renders, `vault/committed.md` kept, `vault-restore.pending` removed.

- [ ] **Step 2: Wire `STUDY_TEST_RECOVERY=1` into `app/books.cjs`, `desktop/tests/native.cjs`, and `app/regression.cjs`**

1. In `app/books.cjs`: when `process.env.STUDY_TEST_RECOVERY === "1"`, run `recovery-drill.cjs` against the isolated Web session (and run Web restart crash-recovery drill).
2. In `desktop/tests/native.cjs`: when `process.env.STUDY_TEST_RECOVERY === "1"`, run `recovery-drill.cjs` against the isolated Desktop session (and run Desktop restart crash-recovery drill).
3. In `app/regression.cjs`: add `STUDY_TEST_RECOVERY` to the env cleanup list and run `app/books.cjs` and `desktop/tests/native.cjs` with `{ STUDY_TEST_RECOVERY: "1" }`.

- [ ] **Step 3: Rebuild Desktop and run `STUDY_TEST_RECOVERY=1` on both clients**

Run:
- `pwsh -NoProfile -File desktop/build.ps1` (in `ReadingForAll`)
- `$env:STUDY_TEST_RECOVERY='1'; node app/books.cjs`
- `$env:STUDY_TEST_RECOVERY='1'; node desktop/tests/native.cjs`
Expected: BOTH exit 0 with all 5 fault classes verified end-to-end and zero residual temp directories.

- [ ] **Step 4: Commit Task 5**

```bash
git add desktop/tests/recovery-drill.cjs app/books.cjs desktop/tests/native.cjs app/regression.cjs
git commit -m "test: add dual-client end-to-end fault recovery drills to regression suite"
```

---

### Task 6: 全量回归、10/100/500 复测验收与文档定稿

**Files:**
- Modify: `docs/superpowers/specs/2026-12-27-large-library-and-recovery-design.md`
- Modify: `docs/roadmap.md`
- Modify: `docs/README.md`

**Interfaces:**
- Consumes: built `desktop/src-tauri/target/debug/study-desktop.exe` from Task 5, `npm test`, `npm run benchmark:library`.
- Produces: verified benchmark comparison table, passing full regression log, updated roadmap & docs index pointing to Phase 9.

- [ ] **Step 1: Run full regression suite (`npm test`)**

Run: `npm test` (in `ReadingForAll`)
Expected: exit 0; Python tests, Rust `cargo test`, DELETE / EPUB / RECOVERY / PDF roundtrip, smoke / features / interaction / state / phase2 / portable all PASS with zero leaked processes or temp dirs.

- [ ] **Step 2: Re-run 10 / 100 / 500 mixed-library benchmark (`npm run benchmark:library`)**

Run: `npm run benchmark:library` (in `ReadingForAll`)
Expected: exit 0; every 100-book and 500-book metric for both Web and Desktop (debug) passes the official §5.1 performance budgets:
- 100 books: Web `shelfMs ≤ 2500`, search median/P95 `≤ 250 / 400 ms`, `backupMs ≤ 500`; Desktop `shelfMs ≤ 3000`, search median/P95 `≤ 300 / 450 ms`, `backupMs ≤ 600`.
- 500 books: Web `shelfMs ≤ 3000`, search median/P95 `≤ 600 / 850 ms`, `backupMs ≤ 1500`; Desktop `shelfMs ≤ 4000`, search median/P95 `≤ 600 / 850 ms`, `backupMs ≤ 2000`.

- [ ] **Step 3: Record before/after benchmark results and update Phase 8 documentation**

1. Append **§7 优化后复测结果与验收记录** to `docs/superpowers/specs/2026-12-27-large-library-and-recovery-design.md` with exact before/after numbers for 10/100/500 books (Web + Desktop), confirming every §5.1 budget is met and `npm test` passed.
2. Update `docs/roadmap.md`:
   - Update top status banner: Phase 8 completed, next step is **第 9 阶段 · 体验与双端一致性**.
   - Update Phase 8 section with concrete measurement highlights, official 1.0 budgets, batch/fast-scan/snapshot optimization summary, completed 5-category fault recovery drills, and explicit deferral note for single-book restore preview (post-1.0).
3. Update `docs/README.md`:
   - Add `docs/superpowers/specs/2026-12-27-large-library-and-recovery-design.md` to the Document Map.
   - Update `op="list"` notes (`pathError` graceful degradation) and the Phase Status table (Phase 8 ✅ 已完成, Phase 9 ⏳ 下一步).

- [ ] **Step 4: Verify clean git status and commit docs**

Run: `git status -s` and `git diff --stat`
Expected: only intended Phase 8 documentation updates (plus any previously pending `README.md` / `docs/README.md` docs cleanly committed if appropriate — check before staging).

```bash
git add docs/superpowers/specs/2026-12-27-large-library-and-recovery-design.md docs/roadmap.md docs/README.md
git commit -m "docs: record phase 8 benchmark results, budgets, and recovery verification"
```
