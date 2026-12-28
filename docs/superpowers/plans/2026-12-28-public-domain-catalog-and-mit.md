# Public-Domain Built-in Catalog & MIT License Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the 5 unlicensed `ismism-*` git submodules with 5 undisputed public-domain Marxist/revolutionary Chinese classics under `books/`, adopt the MIT license across the repository and release packages, and produce a verified `0.2.0` formal release candidate ZIP ready for off-machine Windows and screen-reader acceptance.

**Architecture:** Introduce `books/manifest.json` as the single source of truth for built-in volumes, series display metadata (`"红色经典"`), and SHA-256 integrity across Web (`app/library.py`, `app/server.py`), Desktop (`desktop/catalog.mjs`, Rust `sync.rs`, Vue UI), static single-file builder (`build.js` + `template.html`), and packaging (`desktop/package-release.ps1`). Keep SQLite `user_version = 2`, `ismism.db`, internal scope `"ismism"`, and `indexedDB` `"ismism-font"` unchanged so legacy 0.1/0.2 profiles upgrade cleanly with zero data loss.

**Tech Stack:** Python 3.10+ (stdlib + Mistune 3.3.4), Node.js 22+, Vue 3 / TypeScript, Rust / Tauri 2, Windows PowerShell 5.1+ / 7, Playwright.

**Spec:** [2026-12-28-public-domain-catalog-and-mit-design.md](../specs/2026-12-28-public-domain-catalog-and-mit-design.md)

## Global Constraints

- Keep project version at **`0.2.0`** across all 6 version-locked files (`desktop/package.json`, `desktop/package-lock.json`, `desktop/src-tauri/tauri.conf.json`, `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/Cargo.lock`, `desktop/CHANGELOG.md`); do NOT bump to `1.0.0` before off-machine Windows acceptance.
- Adopt **MIT** license (`2026 ReadingForAll Contributors`); add root `LICENSE` and declare `MIT` in `package.json`, `desktop/package.json`, and `desktop/src-tauri/Cargo.toml`.
- Keep SQLite `user_version = 2`, `ismism.db`, internal default scope `"ismism"`, and `indexedDB` `"ismism-font"` unchanged.
- All 5 built-in volumes must come strictly from verified public-domain `zh.wikisource.org` texts (all authors/translators deceased ≤ 1946) with `revid`, URL, death year, and SHA-256 recorded in `books/manifest.json`; zero `<script>`, zero external images, zero `ismism-*` submodules or正文 remaining in repo or packages.
- Expand formal & internal ZIP strict whitelist from 8 to **9 entries** (adding `LICENSE`): `StudyReader.exe`, `study-root`, `LICENSE`, `README.md`, `PDF.js-LICENSE`, `CHANGELOG.md`, `THIRD-PARTY.md`, `THIRD-PARTY-NOTICES.txt`, `dependencies.json`.
- Migrate `build.js` + `template.html` to `books/manifest.json` and `"红色经典"`.

## Review Focus

1. **Legacy 0.1/0.2 database with notes referencing removed `ismism` chapter IDs**: Opening and syncing a legacy DB must not crash, must preserve those old notes in history/vault, and external Markdown with legacy `book: 主义主义` frontmatter must still route cleanly to the default built-in scope (`"ismism"`). -> Pinned in Task 3 & Task 5 (`test_consistency.py` & `sync.rs`).
2. **Corrupted or hand-edited `books/*.html` out of sync with `books/manifest.json` SHA-256**: Both `desktop/catalog.mjs`, `app/check-version.cjs --release`, and `desktop/package-release.ps1` must detect hash mismatches and abort immediately instead of silently shipping altered text. -> Pinned in Task 3 & Task 4 (`release-package.cjs`).
3. **Web portable export (`op: "portable"`) on clean install without `ismism-*` submodules**: Exported portable ZIP must include `books/manifest.json`, all 5 `books/*.html`, and updated `template.html`, and must contain zero `ismism-*` entries. -> Pinned in Task 3 & Task 5 (`test_books.py`).
4. **Wikisource HTML cleanup artifacts (edit links, page numbers, nav boxes, empty sections, duplicate chapter IDs)**: Generated `books/*.html` must parse cleanly in both `app/library.py` and `desktop/catalog.mjs` with identical chapter IDs, zero `<script>` / `<style>` / `<img>` / `[编辑]` artifacts, and non-empty plain text per chapter. -> Pinned in Task 2 (`build-public-domain-books.py` verification + Task 3 parity check).
5. **ZIP verification mismatch across `package-release.ps1`, `package-internal.ps1`, `verify-package.ps1`, and `release-upgrade.cjs`**: All four must enforce the exact same 9-entry whitelist including non-empty `LICENSE`, and reject both missing `LICENSE` and extra files. -> Pinned in Task 4 & Task 5 (`release-package.cjs`).

---

### Task 1: MIT License & Package License Validation

**Files:**
- Create: `LICENSE`
- Modify: `package.json`, `desktop/package.json`, `desktop/src-tauri/Cargo.toml`
- Modify: `app/check-version.cjs`
- Test: `desktop/tests/release-package.cjs` (version/license negative cases updated in Task 5; verified directly here via CLI)

**Interfaces:**
- Produces: Root `LICENSE` (MIT); `app/check-version.cjs --release` validating MIT `LICENSE` + `license == "MIT"` across `package.json`, `desktop/package.json`, `desktop/src-tauri/Cargo.toml` (plus `books/manifest.json` validation added once Task 2 creates `books/manifest.json`).

- [ ] **Step 1: Create root `LICENSE` with standard MIT license text (`Copyright (c) 2026 ReadingForAll Contributors`)**
- [ ] **Step 2: Add `"license": "MIT"` to `package.json` and `desktop/package.json`, and `license = "MIT"` to `[package]` in `desktop/src-tauri/Cargo.toml`**
- [ ] **Step 3: Extend `app/check-version.cjs` (`--release` branch) to assert:**
  - Root `LICENSE` exists and contains `MIT License` + `Permission is hereby granted, free of charge`;
  - Root `package.json`, `desktop/package.json`, and `desktop/src-tauri/Cargo.toml` all declare `MIT`;
  - All 6 version-locked files remain at `0.2.0`.
- [ ] **Step 4: Run verification**
  - Run: `node app/check-version.cjs --release`
  - Expected: Exit 0, prints `Desktop version verified: 0.2.0 (release docs checked)`.

---

### Task 2: Build Public-Domain 5-Volume Corpus (`books/`) & Remove `ismism-*` Submodules

**Files:**
- Create: `scripts/build-public-domain-books.py`
- Create: `books/manifest.json`, `books/manifesto.html`, `books/lidazhao.html`, `books/fangzhimin.html`, `books/quqiubai.html`, `books/pengpai.html`
- Delete: `.gitmodules`, `ismism-realism`, `ismism-metaphysics`, `ismism-idealism`, `ismism-praxis`, `ismism-modernity`

**Interfaces:**
- Produces: `books/manifest.json` (`schema: 1`, `series: "红色经典"`, `category: "马克思主义与革命文献"`, `defaultScope: "ismism"`, `legacySeriesAliases: ["ismism", "红色经典", "主义主义"]`, `books: [{slug, file, name, label, author, deathYear, publicDomainBasis, sources: [{title, url, revid}], chaptersCount, htmlSha256}]`) and 5 self-contained semantic HTML5 files with `<section id="chap-<slug>-<NN>"><h1 id="chap-<slug>-<NN>" class="chapter-title">...</h1>...<p class="body-p">...</p></section>`.

- [ ] **Step 1: Write `scripts/build-public-domain-books.py`**
  - Fetches the 5 verified public-domain volumes from `https://zh.wikisource.org/w/api.php` (`action=parse`, `variant=zh-cn`, `disableeditsection=1`) using compliant `User-Agent: ReadingForAll/0.2.0 (https://github.com/Druvis3th/ReadingForAll)` with 1.5s pacing and exponential backoff on HTTP 429.
  - Strips Wikisource chrome (`.ws-noexport`, `.mw-editsection`, `.prp-page-number`, `table.headertemplate`, `div.licenseContainer`, `div.printfooter`, `<style>`, `<script>`, `<img>`, footnotes/categories) and normalizes clean paragraphs (`<p class="body-p">`), headings (`<h2>`/`<h3>`), and blockquotes into `<section id="chap-<slug>-<NN>">` chapters.
  - Splits single-page multi-chapter works (`共產黨宣言 (博古)` and `海豐農民運動報告`) along their original top-level chapter/section headings (falling back cleanly to logical sections if needed), and combines anthology essays for `lidazhao`, `fangzhimin`, `quqiubai` as 1 chapter per essay.
  - Asserts every generated volume has ≥ 2 chapters, zero `<script>` / `<img>` / `[编辑]` artifacts, non-empty text per chapter, unique `chap-*` IDs across all 5 volumes, and writes `books/<slug>.html` + `books/manifest.json` with uppercase SHA-256 `htmlSha256`.
- [ ] **Step 2: Run `python scripts/build-public-domain-books.py` and inspect generated chapter counts, sizes, and sample text of all 5 volumes**
  - Run: `python scripts/build-public-domain-books.py`
  - Expected: Exit 0; all 5 `books/*.html` and `books/manifest.json` generated cleanly with real `revid`s and verified SHA-256 hashes.
- [ ] **Step 3: Remove the 5 `ismism-*` git submodules and `.gitmodules`**
  - Run: `git submodule deinit -f --all; git rm -f ismism-realism ismism-metaphysics ismism-idealism ismism-praxis ismism-modernity .gitmodules`
  - Expected: Zero `ismism-*` directories or `.gitmodules` left in working tree.

---

### Task 3: Manifest-Driven Dual-End Catalog, UI Series Naming & Static Single-File Builder

**Files:**
- Modify: `app/library.py`, `app/server.py`, `app/modules/books.js`, `app/reader.js`
- Modify: `desktop/catalog.mjs`, `desktop/src/Graph.vue`, `desktop/src/Panels.vue`, `desktop/src-tauri/src/sync.rs`
- Modify: `build.js`, `template.html`
- Modify: `app/check-version.cjs` (add `books/manifest.json` + 5 HTML SHA-256 verification to `--release` check)

**Interfaces:**
- Consumes: `books/manifest.json` & `books/*.html` from Task 2.
- Produces:
  - `app/library.py`: `load_manifest(root) -> dict`, `series_meta(root) -> dict`, `library(root) -> (books, bodies, texts)`
  - `desktop/catalog.mjs`: writes `desktop/src-tauri/assets/catalog.json` as `[books, bodies, texts]` with `series`, `category`, `order`, `label`, `name`, `slug`, `file`, `chapters` matching `app/library.py` byte-for-byte in structure
  - `build.js`: reads `books/manifest.json` and generates standalone `index.html` from `template.html` branded with manifest `series`

- [ ] **Step 1: Update `app/library.py`**
  - Add `load_manifest(root)` reading `root / "books/manifest.json"` and `series_meta(root)` returning `series`, `defaultScope`, `legacySeriesAliases`.
  - Update `library(root)` and `parse(...)` to read `books/*.html` from manifest, verify file existence and `htmlSha256` (or verify in manifest load/check), and attach `series`, `category`, `order` to each book dict.
- [ ] **Step 2: Update `app/server.py`**
  - `page()`: use book dicts directly from `library.library(ROOT)[0]` (no hardcoded `"主义主义"`).
  - `do_GET()`: serve `books/*.html` instead of `ismism-*/*.html`.
  - `op == "portable"`: bundle `books/manifest.json`, `books/*.html`, and `template.html` (remove `ismism-*/*.html`).
  - `_resolve_book_scope()`: accept `series_meta(ROOT)["legacySeriesAliases"]` (`"ismism"`, `"红色经典"`, `"主义主义"`) and all built-in book names/slugs -> `"ismism"`.
  - Default book title fallback in vault export: use `series_meta(ROOT)["series"]` (`"红色经典"`).
- [ ] **Step 3: Update Web frontend & Desktop frontend/backend**
  - `app/modules/books.js`: `scopeName(scope)` uses `books.find(b => !b.scope)?.series || "红色经典"` for `baseScope`.
  - `app/reader.js`: replace font-width probe literals `"主义主义 Aa 123"` / `"主义主义 ABC"` with `"书房正文 Aa 123"` / `"书房正文 ABC"`.
  - `desktop/catalog.mjs`: read `books/manifest.json`, verify every HTML file's SHA-256 against `htmlSha256`, parse `<section id="chap-...">`, emit `desktop/src-tauri/assets/catalog.json`.
  - `desktop/src/Graph.vue` & `desktop/src/Panels.vue`: replace hardcoded `'主义主义'` with `lib.books.find(b => !b.scope)?.series || '红色经典'`.
  - `desktop/src-tauri/src/sync.rs`: use built-in series name (default `"红色经典"`) in `book_title`/`book_catalog`, while keeping `"ismism"`, `"红色经典"`, and legacy `"主义主义"` all accepted in `resolve_book_scope`.
- [ ] **Step 4: Migrate `build.js` and `template.html`**
  - Update `build.js` to read `books/manifest.json`, verify each volume's SHA-256, and inject both `/*BOOKS*/` and `/*SERIES*/` into `template.html`.
  - Update `template.html` title and navbar logo to use `/*SERIES*/` (no hardcoded `主义主义`).
  - Add `books/manifest.json` + 5 HTML SHA-256 verification to `app/check-version.cjs --release`.
- [ ] **Step 5: Verify catalog parity, static build, and typecheck**
  - Run: `node desktop/catalog.mjs && node build.js && node -e "const fs=require('fs'); const s=fs.readFileSync('index.html','utf8'); if(!s.includes('红色经典')||s.includes('主义主义')) process.exit(1); fs.unlinkSync('index.html');" && node desktop/node_modules/vue-tsc/bin/vue-tsc.js --noEmit -p desktop/tsconfig.json`
  - Expected: Exit 0, zero TypeScript errors, `index.html` cleanly generated with `红色经典` and zero `主义主义` residue (and deleted afterward).

---

### Task 4: Packaging Scripts, 9-Entry MIT Whitelist & Documentation

**Files:**
- Modify: `desktop/package-release.ps1`, `desktop/package-internal.ps1`, `desktop/tests/verify-package.ps1`, `desktop/tests/release-upgrade.cjs`
- Modify: `desktop/third-party/README.md`, `README.md`, `desktop/README.md`, `desktop/CHANGELOG.md`, `docs/superpowers/plans/phase-10-release-candidate.md`

**Interfaces:**
- Consumes: `LICENSE` (Task 1) and `books/manifest.json` + `books/*.html` (Task 2).
- Produces: Consistent 9-entry strict ZIP whitelist across all packaging & verification scripts (`StudyReader.exe`, `study-root`, `LICENSE`, `README.md`, `PDF.js-LICENSE`, `CHANGELOG.md`, `THIRD-PARTY.md`, `THIRD-PARTY-NOTICES.txt`, `dependencies.json`).

- [ ] **Step 1: Update `desktop/package-release.ps1`**
  - Replace `git submodule status` 5-volume check with `books/manifest.json` check (assert 5 volumes, each HTML exists, SHA-256 matches manifest, and no `ismism-*` directories exist).
  - Add `'LICENSE' = (Join-Path $repoRoot 'LICENSE')` to `$files` (9 entries).
  - Record 5-volume provenance (`slug`, `name`, `author`, `deathYear`, `htmlFile`, `htmlSha256`, `sources`) in `.manifest.json`.
- [ ] **Step 2: Update `desktop/package-internal.ps1`, `desktop/tests/verify-package.ps1`, and `desktop/tests/release-upgrade.cjs`**
  - Add `'LICENSE'` to the strict 9-entry whitelist in all three scripts (in `package-internal.ps1` also use `.NET` SHA256 helper so it works reliably across PowerShell 5.1/7).
- [ ] **Step 3: Update user & release documentation**
  - `desktop/third-party/README.md`: document MIT license for ReadingForAll and list all 5 public-domain volumes with authors, death years, Wikisource sources, and public-domain basis.
  - `README.md`, `desktop/README.md`, `desktop/CHANGELOG.md`, `docs/superpowers/plans/phase-10-release-candidate.md`: remove `git submodule update --init` instructions, note MIT license & 5 built-in public-domain red classics, and keep version at `0.2.0`.

---

### Task 5: Update Unit & E2E Tests, Rebuild Release Binary & Run Full Verification

**Files:**
- Modify: `app/test_books.py`, `app/test_consistency.py`
- Modify: `desktop/src-tauri/src/sync.rs` (unit tests), `desktop/src-tauri/src/schedule.rs` (unit tests)
- Modify: `app/books.cjs`, `app/features.cjs`, `app/test_phase2_web.cjs`, `app/test_state_web.cjs`
- Modify: `desktop/tests/native.cjs`, `desktop/tests/phase2.cjs`, `desktop/tests/release-package.cjs`

**Interfaces:**
- Consumes: Manifest-driven catalog & 9-entry packaging from Tasks 1–4.

- [ ] **Step 1: Update unit tests (`app/test_books.py`, `app/test_consistency.py`, `sync.rs`, `schedule.rs`)**
  - Replace hardcoded `实在论` / `ismism-` references with manifest-driven volume names / `books/` assertions, and keep explicit tests verifying legacy `book: 主义主义` external routing & detached legacy chapter IDs still work cleanly without error.
- [ ] **Step 2: Update E2E tests (`books.cjs`, `features.cjs`, `test_phase2_web.cjs`, `test_state_web.cjs`, `native.cjs`, `phase2.cjs`, `release-package.cjs`)**
  - Derive built-in total chapter count & first book name dynamically from `books/manifest.json` / `catalog` instead of hardcoding `386` or `实在论` / `主义主义`.
  - Update search term in `features.cjs` and `native.cjs` from `"主体性"` to a verified term present in Volume 1 (e.g. `"无产阶级"`).
  - Update `release-package.cjs` to: (a) copy `books/` instead of `ismism-*` for clean-env Web test, (b) verify 9-entry whitelist including `LICENSE`, (c) test negative rejection of tampered `books/manifest.json` SHA-256 and missing MIT `LICENSE`.
- [ ] **Step 3: Rebuild fresh Release binary and run `npm run test:quick` & `npm run test:release-pack`**
  - Run: `./desktop/build.ps1 -Release`
  - Run: `$env:STUDY_EXE='F:\ReadingProject\ReadingForAll\desktop\src-tauri\target\release\study-desktop.exe'; npm run test:quick; npm run test:release-pack`
  - Expected: Exit 0 across all checks (Python, Rust, `vue-tsc`, release packaging, clean-env Web Markdown import).
- [ ] **Step 4: Run full 32-step `npm test` and `npm run benchmark:library` against the fresh Release binary**
  - Run: `$env:STUDY_EXE='F:\ReadingProject\ReadingForAll\desktop\src-tauri\target\release\study-desktop.exe'; npm test`
  - Run: `$env:STUDY_EXE='F:\ReadingProject\ReadingForAll\desktop\src-tauri\target\release\study-desktop.exe'; npm run benchmark:library`
  - Expected: 32/32 steps exit 0; 100 & 500-book benchmarks meet all 1.0 budgets.

---

### Task 6: Clean-Commit Release Candidate Packaging & Off-Machine Acceptance Kit

**Files:**
- Modify: `docs/superpowers/plans/phase-10-release-readiness.md`, `docs/superpowers/plans/phase-10-validation.md`

- [ ] **Step 1: Commit all Task 1–5 changes cleanly on `phase-10-release-readiness`**
  - Verify `git status --porcelain` is empty.
- [ ] **Step 2: Run strict `npm run package:release` (without `-AllowDirty`, full clean build)**
  - Run: `npm run package:release`
  - Expected: Exit 0, outputs `desktop/src-tauri/target/release-package/StudyReader-0.2.0-win-x64-<hash>.zip`, `.sha256`, `.manifest.json`; `verify-package.ps1` passes automatically.
- [ ] **Step 3: Verify the produced ZIP end-to-end with `node desktop/tests/release-package.cjs <zip>`**
  - Expected: Exit 0.
- [ ] **Step 4: Record final candidate SHA-256, 5-volume provenance, and ready-to-run independent Windows & screen-reader acceptance checklist in `phase-10-release-readiness.md` and `phase-10-validation.md`, then commit the doc update.**
