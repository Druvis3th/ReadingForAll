# 第 8 阶段 · 大书库性能优化与故障恢复演练设计方案

> 日期：2026-12-27  
> 适用范围：ReadingForAll 网页版（Python 3.10+）与 Windows 桌面版（Tauri 2 / Rust + Vue）  
> 前置基线：`9beb7dc`（已完成第 1–7 阶段首版及第 8 阶段测量脚手架、设置页备份元信息与底层分阶段恢复）

---

## 1. 背景与目标

第 8 阶段的目标是确保 ReadingForAll 在本地书库增长到百本乃至五百本规模时依然可流畅打开、检索与备份，同时验证在空间不足、导入取消、写入中断、坏包/坏库和备份目录不可用等真实故障下，原有书库与知识库不会被静默破坏，并能给用户提供清晰的下一步恢复指引。

2026-12-27 在当前参考机上使用 `npm run benchmark:library`（含 `STUDY_COMPARE_INDEX=1`）对 **10 / 100 / 500 本混合书库**（每本 24 节，TXT/MD/HTML/EPUB/PDF 混排，每 20 本归档 1 本，20 次重复取中位数和 P95）完成了首轮基线实测：

| 规模（DB 大小 / 章节 / 字符） | 端 | 书架就绪 | 首开 TXT | 20 次开书（中位/P95） | 最慢词检索（中位/P95） | 备份 / 校验 | 峰值私有内存 |
|---|---|---:|---:|---:|---:|---:|---:|
| 10 本（1.0 MiB / 120 / 15.2 万） | 网页 | 1,693 ms | 490 ms | 44 / 60 ms | 57.3 / 70.2 ms | 54 / 34 ms | 494 MiB |
| 10 本（1.0 MiB / 120 / 15.2 万） | 桌面 (debug) | 2,091 ms | 725 ms | 38 / 63 ms | 164.3 / 181.5 ms | 49 / 26 ms | 636 MiB |
| **100 本（17.4 MiB / 2,280 / 289 万）** | **网页** | **1,558 ms** | 431 ms | 67 / 97 ms | **127.4 / 181.6 ms** | 170 / 65 ms | 606 MiB |
| **100 本（17.4 MiB / 2,280 / 289 万）** | **桌面 (debug)** | **2,268 ms** | 673 ms | 69 / 108 ms | **319.4 / 401.3 ms** | 603 / 133 ms | 836 MiB |
| 500 本（90.6 MiB / 11,880 / 1,507 万） | 网页 | 1,985 ms | 452 ms | 135 / 238 ms | 433.6 / 571.9 ms | 726 / 206 ms | 987 MiB |
| 500 本（90.6 MiB / 11,880 / 1,507 万） | 桌面 (debug) | **3,519 ms** | 686 ms | 232 / 335 ms | **1,171.4 / 1,285.2 ms** | **2,868 / 761 ms** | 1,667 MiB |

500 本 FTS5 trigram 对照实验结果：
- 建索引耗时 **2,596 ms**，额外占用 **22.2 MiB**（数据库增大约 24%）。
- 高频词（9,504–11,304 命中）：扫描 `126.6–273.4 ms` vs trigram `115.6–292.0 ms`（基本无加速，符号词反而略慢）。
- 极稀有/未命中词（0–1 命中）：扫描 `135.2–274.0 ms` → trigram `0.4–0.6 ms`；但 trigram 无法加速 1–2 字中文短词。

**实测结论**：
1. 100 本书库两端已满足路线图初拟预算（书架 ≤ 3s、检索 ≤ 1s）。
2. 500 本书库暴露了 3 个无需改动数据库结构的明确瓶颈：
   - 桌面端检索对每本书单独执行 SQLite 查询（N+1），且中文无大小写词与 ASCII 词均走了重型 Unicode `regex`。
   - 桌面端 `store::snapshot` 与 `recovery::install` 在 SQLite 在线备份中每 256 页休眠 10 ms（Windows 时钟粒度约 15.6 ms），90 MiB 数据库纯休眠消耗 1.5–2 秒。
   - 双端书架目录加载（`app/imports.py::catalog`、`desktop/src-tauri/src/catalog.rs::books`）均存在按书 N+1 次查询章节标题。
3. 故障恢复方面，底层分阶段提交与重启恢复已有单测，但仍需补齐端到端故障演练、统一“保留原书库 + 说明下一步”的报错文案，并定稿 1.0 性能预算与验收记录。

---

## 2. 范围、非目标与反目标

### 2.1 目标（Goals）
1. **定稿 1.0 性能预算**：基于 10 / 100 / 500 本实测前后数据确定双端正式性能预算并归档。
2. **零 Schema 变更的瓶颈优化**：消除双端书目加载与检索中的 N+1 查询，为桌面端检索补齐与 Unicode 正则 100% 等价的字面量快路径，消除桌面端在线快照的无效休眠。
3. **检索等价回归**：验证中文 1–2 字短词、中文多字词、英文大小写混合、正则元字符/标点、多字节 UTF-8（含 Emoji）摘要边界、Unicode 折叠边界（`ſ`/`K`）、归档过滤、分书/分章过滤与分页偏移两端完全一致。
4. **完整整库故障恢复演练与报错指引**：在临时库系统演练空间不足、导入取消、写入中断、坏包/坏库与备份路径不可用 5 类场景；任何失败都保留原书库与知识库不改动、不留脏临时文件，并向用户说明“原书库未受影响”及具体下一步操作。
5. **文档与回归闭环**：复测 10/100/500 本记录优化前后对照数据，将故障演练接入自动化回归，更新 [roadmap.md](../roadmap.md) 与 [docs/README.md](../README.md)。

### 2.2 非目标（Non-goals）
- **单书恢复预览**：用户已明确选定按路线图允许策略独立延期至 1.0 之后，本阶段不实现单书恢复与跨书链接局部合并。
- **SQLite FTS5 全文索引与 Schema 升级**：不引入 `user_version = 3`，不新增辅助索引表。
- **发布版构建/打包流程（`--release` 安装包、签名、许可打包）**：归属第 10 阶段。
- **空书库引导、读屏/200% 缩放/高对比度无障碍核验**：归属第 9 阶段。

### 2.3 反目标（Anti-goals）
- 任何备份、校验、恢复、迁移包导入、改备份目录失败时，**绝不允许**破坏现有数据库、覆盖或删空 Obsidian 知识库、修改 `backup-path` 或留下可被设置页列出的残缺 `.db`/`.zip`/`.tmp`/`.part` 文件。
- 检索优化**绝不允许**改变命中总数、各卷计数键（含归档卷占位的原始卷序号）、章节顺序、同章命中序号 `n` 或摘要截取边界。
- 不引入新的 Rust crate、Python 第三方包或 npm 运行时依赖，保持完全离线构建与测试能力。

---

## 3. 约束条件

- **双端并行、独立资料库**：网页版（Python 零构建）与 Windows 桌面版（Tauri 2 + Rust + Vue）须保持相同语义与一致的用户提示。
- **数据库版本与迁移兼容**：SQLite `PRAGMA user_version = 2` 不变，`study-portable-2` 迁移包格式不变。
- **Windows 文件句柄与原子性约束**：所有替换须通过临时文件校验后原子重命名或 SQLite 在线备份完成；测试结束后须彻底释放句柄并清理临时目录。
- **已验证机制保持兼容**：保留现有 `epoch` 过期写回保护、`vault_restore` 令牌 + `vault-restore.pending` 重启恢复机制、设置页备份大小/范围/最近校验时间及过期失效逻辑。

---

## 4. 方案比较与决策

### 4.1 范围决策：单书恢复取舍
- **方案 A（已选定）**：本阶段延期单书恢复预览，专注大书库性能测量/优化与整库故障恢复演练。风险低、不引入局部合并的跨书链接与 Obsidian 同步状态复杂度。
- **方案 B（未选）**：本阶段同时实现双端单书恢复预览与跨书链接冲突 UI。改动面跨 SQLite 子集提取、版本流合并与双端弹窗，风险与工期显著偏大。

### 4.2 技术方案：性能优化路径
- **方案 1（已选定）**：**零 Schema 变更的批量读取、桌面端检索快路径与快照步长优化 + 完整故障恢复演练**。
  - 优点：不增大数据库与迁移包体积，无索引损坏/重建及迁移兼容风险，直接命中实测暴露的三个主要耗时点。
  - 取舍：500 本极稀有词保持在数十至数百毫秒量级，而非 FTS5 的 `< 5 ms`。
- **方案 2（未选）**：在方案 1 基础上再引入可重建的 SQLite FTS5 trigram 全文索引。
  - 取舍：仅加速 ≥ 3 字符的极稀有词，对 1–2 字中文短词和高频词无增益，却使 500 本数据库增加 ~22 MiB（+24%）、增加约 2.6 s 建索引开销及双端索引同步/重建复杂度。

---

## 5. 详细设计

### 5.1 1.0 性能预算（正式标准）

基于 2026-12-27 参考机（Windows 11）首轮实测与优化预期，制定如下 **1.0 性能预算**（用于验收通过判断，优化后须在同一参考机复测达标并写入最终报告）：

| 规模 | 指标 | 网页版预算 | 桌面版预算（debug 构建） | 备注 |
|---|---|---:|---:|---|
| 100 本（~17 MiB） | 书架可操作（`shelfMs`） | ≤ 2.5 s | ≤ 3.0 s | 对应路线图初拟 ≤ 3 s |
| 100 本（~17 MiB） | 跨书检索中位数 / P95 | ≤ 250 / 400 ms | ≤ 300 / 450 ms | 远低于路线图初拟 ≤ 1 s |
| 100 本（~17 MiB） | 单次手动备份（`backupMs`） | ≤ 500 ms | ≤ 600 ms | 含写入后全库 `verify` |
| 500 本（~91 MiB） | 书架可操作（`shelfMs`） | ≤ 3.0 s | ≤ 4.0 s | 含 ~2.1 s WebView2 冷启动与单次测量抖动余量 |
| 500 本（~91 MiB） | 跨书检索中位数 / P95 | ≤ 600 / 850 ms | ≤ 600 / 850 ms | 覆盖中文、大小写英文、符号与未命中词 |
| 500 本（~91 MiB） | 单次手动备份（`backupMs`） | ≤ 1.5 s | ≤ 2.0 s | `debug` 构建下全库 PDF SHA-256 校验本身约占 0.76 s |

> **设计裁决（范围边界）**：本阶段不修改 `Cargo.toml` 调试编译优化档位，也不引入书架虚拟列表或桌面端封面异步协议改造，仅落地 5.2 节三项零 Schema 变更优化；桌面版 `debug` 构建的 500 本 `shelfMs`/`backupMs` 预算据此预留调试期校验与 WebView2 冷启动余量，`--release` 正式版性能表现留待第 10 阶段复测记录。内存指标（`peakPrivateMiB`）继续随基准归档用于跨版本监控，不设硬性截断阈值（进程组包含 Chrome/WebView2 公共与 GPU 开销）。

### 5.2 批量读取、检索快路径与快照优化

#### A. 书目目录批量查询（消除 N+1）
- **网页版 [app/imports.py](../../../app/imports.py) `catalog(db)`**：
  - 将循环内每本书一次 `select id,title from chapters where book=? order by ord` 改为先一次性查询 `select book,id,title from chapters order by book,ord`（利用已有索引 `book_chapters(book,ord)`），按 `book` 聚合到字典后再组装每本书的 `chapters` 列表。
  - 保持返回字段、书籍 `rowid` 顺序和章节 `ord` 顺序完全不变。
- **桌面版 [desktop/src-tauri/src/catalog.rs](../../../desktop/src-tauri/src/catalog.rs) `books(db)`**：
  - 同样改为单次 `select book,id,title from chapters order by book,ord`，聚合成 `HashMap<String, Vec<V>>` 后再遍历 `books` 组装，消除循环内重复 `db.prepare`。

#### B. 跨书检索批量读取与桌面端快路径
- **单次查询读取待检索章节**：
  - 网页版 [app/library.py](../../../app/library.py) `query()` 与桌面版 [desktop/src-tauri/src/catalog.rs](../../../desktop/src-tauri/src/catalog.rs) `search()`：
    - 先一次性读取所有导入书 `(id, archived)`（按 `rowid` 顺序）并计算其原始卷序号（`builtins.len() + row_index`），筛选出满足未归档、`bookId`、`books`、`volume` 条件的有效书目映射 `slug -> volume_index`（及其原始顺序）。
    - 当无有效导入书时直接跳过 `chapters` 查询；当只命中单本书（如 `bookId` 或单卷 `volume`）时仍带 `where book=? order by ord` 走索引；当检索多本书时改为单次 `select book,id,plain from chapters order by book,ord`（或按原书 `rowid` 顺序遍历按书分组/关联排序：`select c.book, c.id, c.plain from chapters c join books b on b.id = c.book where coalesce(json_extract(b.meta,'$.archived'),0)!=1 order by b.rowid, c.ord`），**严格保持与原循环一致的「按书 `rowid` → 书内章节 `ord`」输出顺序**，从而保证分页 `offset` 与前 60 条 `hits` 完全一致。
    - 网页端兼容无 `json_extract` 的老旧 SQLite 构建：若 `json_extract` 不可用，回退到先在 Python 过滤 `books` 再 `select c.book, c.id, c.plain from chapters c join books b on b.id = c.book order by b.rowid, c.ord` 并在 Python 中按允许书集合过滤。
- **桌面端 [desktop/src-tauri/src/catalog.rs](../../../desktop/src-tauri/src/catalog.rs) 检索匹配快路径**：
  - 在保持与 `RegexBuilder::new(&regex::escape(&q)).case_insensitive(true)` 100% 等价的前提下，按查询词特征分三条路径：
    1. **无大小写非 ASCII 字面量路径**（覆盖几乎所有纯中文检索词，如 `"星湾手札"`、`"道"`）：条件为 `q.chars().all(|c| !c.is_ascii() && c.to_lowercase().eq(c.to_uppercase()))`。直接使用 `text.match_indices(&q)` 做非重叠子串查找（与 regex `find_iter` 一致，天然按字节边界推进，零正则引擎开销）。
    2. **纯 ASCII 不区分大小写字面量路径**（覆盖英文、数字、混合符号如 `"fIeLdLoG"`、`"Sample+7"`）：条件为 `q.is_ascii()`。预计算小写字节序列 `needle_lower`；对每章文本，若 `needle_lower` 不包含 `b'k'` 与 `b's'`，或文本不含 Unicode 折叠等价字符 `'\u{017f}'`（`ſ`）和 `'\u{212a}'`（`K`），直接执行非重叠 ASCII 不区分大小写字节扫描（基于 `eq_ignore_ascii_case` / 首字节过滤，跳过匹配长度避免重叠）；仅当出现 `ſ`/`K` 折叠边界时回退到预编译的 `Regex`。
    3. **通用 Unicode 正则路径**：含非 ASCII 有大小写字母（如德语 `ß`/重音字母/西里尔/希腊字母）时，继续使用原有 `RegexBuilder::case_insensitive(true)`。
  - **摘要与计数边界**：三条路径共用同一套计数与按字符截取逻辑（命中共计 `total`、同章第 `n` 次、命中前 32 字符至命中后 52 字符），确保 `n`、`total`、`counts` 和 `snippet` 与 Python 端逐字节一致。

#### C. 桌面端在线快照步长优化
- 在 [desktop/src-tauri/src/store.rs](../../../desktop/src-tauri/src/store.rs) `snapshot()` 与 [desktop/src-tauri/src/recovery.rs](../../../desktop/src-tauri/src/recovery.rs) `install()` 中：
  - 将 `Backup::new(&src, &mut dst)?.run_to_completion(256, Duration::from_millis(10), None)?` 改为 `run_to_completion(-1, Duration::ZERO, None)?`。
  - 理由：桌面端所有写操作均在 `App` 独占锁内执行，且 `snapshot()` 写入的是独立 `.part` 临时文件，`install()` 写入目标库时已有全局互斥锁，不需要每 256 页休眠 10 ms（实测 Windows 定时粒度导致 90 MiB 库虚耗近 2 秒）。这与网页版 Python `source.backup(target)` 默认全页零休眠行为一致。

### 5.3 故障恢复演练与报错“下一步指引”

#### A. 故障场景与安全不变量矩阵

所有故障均须满足四条安全不变量：
1. **原数据库完好**：`ismism.db` 内容、`app_state`、导入书和 `epoch` 均未改变。
2. **原知识库完好**：`vault/` 下的用户笔记未被删改或清空。
3. **备份配置与列表干净**：原 `backup-path` 不变；不残留可被 `list` 返回的残缺 `.db`/`.zip`/`.part`/`.tmp` 文件。
4. **报错明确且可操作**：返回给前端的错误文案清晰说明**原因、原书库未受影响（或恢复目标路径）以及下一步建议**。

| 故障类别 | 模拟方式（双端） | 预期结果与不变量 | 报错下一步指引要求 |
|---|---|---|---|
| **1. 空间不足 / 写入失败** | 备份、导出迁移包、导入迁移包、切换备份目录或恢复提交阶段注入写满/IO 错误 | 原 DB、原 Vault、原备份目录保持不变；无 `.tmp`/`.part` 残留；`restored` 状态不误置 | 说明当前书库未受影响，提示释放磁盘空间或更换空间充足的备份目录后重试 |
| **2. 导入取消** | 取消书本导入预览 / 取消 PDF 分块上传 / 取消迁移包文件选择或二次确认 / 取消备份恢复确认 | 零写入、无半本书、原 `epoch` 与列表不变、已暂存分块/缓存释放 | 正常返回原界面，不报错或给出明确取消提示 |
| **3. 写入中断 / 崩溃恢复** | (a) 模拟 `vault` 切换后、SQLite 提交前进程退出（无 `vault_restore` 回执）；(b) 模拟 SQLite 已提交后、删除 `vault-restore.pending` 前进程退出（有 `vault_restore` 回执）；(c) 模拟存在损坏的 `vault-restore.pending` | (a) 重启自动还原 `vault-previous-*` 并保留中断目录供排查；(b) 重启保留新 `vault` 并清理标记；(c) 阻止静默覆盖并明确指出备份与标记文件位置 | 重启后状态一致；异常标记时指明备份目录与标记路径以便人工核对 |
| **4. 坏包与坏库** | 端到端尝试校验/恢复截断 `.db`、缺表 `.db`、未来高版本 `user_version=99` 的 `.db`；端到端导入截断 `.zip`、非 ZIP 文件、坏 CRC、缺 `ismism.db`、含越界路径/符号链接或内嵌损坏 DB 的 `.zip` | 校验/恢复/导入均在暂存区被拦截；原 DB、原 Vault、最近校验状态均不受影响 | 明确指出文件损坏或格式不兼容、原书库未变动，建议改用其他已校验备份或重新导出迁移包 |
| **5. 备份路径不可用** | (a) 切换备份路径为知识库内部目录、相对路径、已存在的普通文件路径或不可写入路径；(b) 现有备份目录在运行期变为不可用（如被文件占位/只读/无权限）时打开设置页并执行备份、恢复或导出迁移包 | (a) 拒绝切换，原备份路径与现有备份完好；(b) 打开「设置与备份」仍可正常展示当前失效路径与错误提示，用户可直接点击「更改目录」修复；执行备份/恢复/导出迁移包时明确失败，原 DB 与 Vault 完好 | 明确提示备份目录不可用/权限不足、原书库未受影响，并引导在「设置与备份」中更换为知识库外可写的本地目录后重试 |

#### B. `op="list"` 降级契约、错误文案统一与前端展示补齐
- **`op="list"` 在备份目录不可用时的安全降级（设计裁决）**：
  - 现状中，网页端 `settings()` 在打开弹窗前先 `await api("list")`，而双端 `list` 都会对备份目录执行 `mkdir`/`iterdir` 并直接报错，会导致用户在备份目录失效后**无法打开「设置与备份」去更换目录**。
  - 改为：双端 `op="list"` 在创建或遍历备份目录失败时**不抛错阻断**，而是正常返回已配置的 `path`、`vault`、空列表 `files: []`/`portables: []`/`sizes: {}`、`lastVerified: null` 及新增可选字段 `pathError: "<明确原因与更换目录指引>"`；而写操作/读取操作（`backup`、`verify`、`restore`、`portable`、`import_portable`、`path`）仍按原语义明确返回错误。
  - 双端设置页（[app/reader.js](../../../app/reader.js) 与 [desktop/src/Panels.vue](../../../desktop/src/Panels.vue)）在存在 `pathError` 时于「定时备份与备份目录」卡片顶部醒目展示（`role="alert"` / `.warn`），同时保持「更改目录」按钮可用，确保用户可自助恢复。
- **后端错误文案梳理**（[app/server.py](../../../app/server.py)、[desktop/src-tauri/src/store.rs](../../../desktop/src-tauri/src/store.rs)、[desktop/src-tauri/src/portable.rs](../../../desktop/src-tauri/src/portable.rs)、[desktop/src-tauri/src/recovery.rs](../../../desktop/src-tauri/src/recovery.rs)、[desktop/src-tauri/src/main.rs](../../../desktop/src-tauri/src/main.rs)）：
  - 在 `verify`、`backup`、`restore`、`path`、`portable`、`import_portable` 等恢复相关入口统一把底层 `OSError` / `io::Error` / `sqlite3.Error` / `BadZipFile` 包装或补充为包含「原因 + 原书库未改动 + 下一步建议」的中文提示（如磁盘空间不足/权限受限时提示检查空间或更换备份目录；坏包/坏库时提示选择其他已校验备份或重新导出迁移包；切回/校验失败时保留关键定位信息，同时兼容既有测试对关键子串如 `"知识库"`、`"版本已变化"`、`"512 MB"` 的断言）。
- **前端错误呈现核对**（[app/reader.js](../../../app/reader.js) 与 [desktop/src/Panels.vue](../../../desktop/src/Panels.vue)）：
  - 核查设置页 `backup` / `verify` / `restore` / `path` / `portable` / `import_portable` 每一条交互：
    - 桌面端 [desktop/src/Panels.vue](../../../desktop/src/Panels.vue) 中 `settings()` 和 `changeBackupPath()` 当前未 `try/catch` 到面板提示区 `hint`，应补齐错误捕获并在设置页清晰展示（`role="alert"`），避免异常只停留在未捕获 Promise。
    - 网页端 [app/reader.js](../../../app/reader.js) 中 `settings()`、`changePath()`、`restore()`、`importPortableUpload()`、`importPortableFile()` 同样确保在错误发生时通过统一的错误提示反馈给用户，且不关闭或破坏当前设置上下文，便于用户立即按提示更换备份目录或改选其他备份。

#### C. 自动化演练覆盖
1. **后端单元演练**（[app/test_books.py](../../../app/test_books.py) 与 Rust `cargo test`）：
   - 补齐上述 5 类故障的对称覆盖（重点补足：备份路径被普通文件占位/不可写时的 `backup`/`restore`/`portable`/`path` 失败保护、坏 ZIP / 截断 ZIP / 坏 CRC / 损坏内嵌 DB 拒绝导入且原库原 Vault 无损、导入取消与 PDF 分块取消清理、磁盘写满错误文案包含下一步指引）。
   - 补齐检索等价性单元测试：1–2 字中文短词、多字中文、大小写英文、正则元字符、Emoji 边界摘要、`ſ`/`K` 折叠边界、归档卷与卷号占位、分页偏移。
2. **双端端到端界面故障演练**（扩展 [desktop/tests/library-compat.cjs](../../../desktop/tests/library-compat.cjs) 或新增 `desktop/tests/recovery-drill.cjs` 并由 `app/regression.cjs` 串联）：
   - 在隔离临时书库中通过真实界面操作双端验证：
     - 放一个损坏 `.db` 到备份目录，在设置页点击「校验」与「恢复」，确认弹出含“原书库未改动/下一步”的清晰提示且原书与笔记完好；
     - 放一个损坏 `.zip` 到备份目录（以及网页端上传损坏 `.zip`），点击导入迁移包，确认拦截、提示清晰且原书库与知识库完好；
     - 在设置页输入无效/知识库内/被文件占用的备份路径，确认拒绝且原备份路径不变；
     - 模拟重启恢复（写入 `vault-restore.pending` 未提交与已提交两种状态后启动应用），确认双端启动后知识库状态正确且可正常打开书架；
     - 验证导入取消（关闭/取消恢复或导入）无副作用。

### 5.4 验收与文档更新
1. 重新构建桌面端（`desktop/build.ps1`）。
2. 运行完整 `npm test`（`app/regression.cjs`，包含 Python 单测、Rust `cargo test`、删除/EPUB/PDF 专项、全部双端 E2E 及新增故障演练），要求全部退出 `0` 且无残留进程或临时目录。
3. 在同一参考机复测 `npm run benchmark:library`（10 / 100 / 500 本 × 20 次），核对所有指标满足 5.1 节正式性能预算，并在本设计稿末尾或验收小节记录优化前后实测对比表。
4. 更新 [docs/roadmap.md](../roadmap.md)（标记第 8 阶段完成、记录实测结果与正式预算、标注单书恢复延期决定、下一步指向第 9 阶段）和 [docs/README.md](../README.md)（更新阶段状态表与基线说明）。

---

## 6. 留给实现者的决定

- 桌面端 ASCII 不区分大小写扫描的具体内部实现细节（例如按字节窗口扫描或预分配小写缓冲区），只要保持无额外 crate、无重叠匹配且通过所有等价回归测试即可。
- 网页端与桌面端错误格式化辅助函数的拆分位置与命名。
- 端到端故障演练是并入 `desktop/tests/library-compat.cjs` 还是拆分为独立 `desktop/tests/recovery-drill.cjs` 再接入 `app/regression.cjs`。
- 具体报错提示的中文措辞微调，只要每条恢复类报错均清楚说明“失败原因 + 原书库未受影响 + 下一步建议”且不破坏现有测试断言。

---

## 7. 优化后复测结果与验收记录

2026-12-27 在同一参考机上完成优化实现（提交 `41f2399`）并重新运行 `npm run benchmark:library`（10 / 100 / 500 本 × 20 次重复）与全量 `npm test`：

### 7.1 优化前后实测对比（均满足 5.1 节 1.0 正式预算）

| 规模 | 端 | 指标 | 优化前 (`9beb7dc`) | 优化后 (`41f2399`) | 1.0 正式预算 | 结论 |
|---|---|---|---:|---:|---:|:---:|
| 10 本（1.0 MiB） | 网页 | 书架 / 最慢词中位 / 备份 | 1,693 / 57.3 / 54 ms | 1,901 / 44.0 / 61 ms | — | 参考基线 |
| 10 本（1.0 MiB） | 桌面 (debug) | 书架 / 最慢词中位 / 备份 | 2,091 / 164.3 / 49 ms | 2,408 / 71.2 / 42 ms | — | 参考基线 |
| **100 本（17.5 MiB）** | **网页** | 书架就绪 (`shelfMs`) | 1,558 ms | **1,721 ms** | ≤ 2,500 ms | ✅ 达标 |
| **100 本（17.5 MiB）** | **网页** | 最慢词检索（中位 / P95） | 127.4 / 181.6 ms | **81.1 / 107.9 ms** | ≤ 250 / 400 ms | ✅ 达标 |
| **100 本（17.5 MiB）** | **网页** | 手动备份 (`backupMs`) | 170 ms | **228 ms** | ≤ 500 ms | ✅ 达标 |
| **100 本（17.5 MiB）** | **桌面 (debug)** | 书架就绪 (`shelfMs`) | 2,268 ms | **2,507 ms** | ≤ 3,000 ms | ✅ 达标 |
| **100 本（17.5 MiB）** | **桌面 (debug)** | 最慢词检索（中位 / P95） | 319.4 / 401.3 ms | **169.4 / 206.8 ms** | ≤ 300 / 450 ms | ✅ 达标 |
| **100 本（17.5 MiB）** | **桌面 (debug)** | 手动备份 (`backupMs`) | 603 ms | **480 ms** | ≤ 600 ms | ✅ 达标 |
| **500 本（90.6 MiB）** | **网页** | 书架就绪 (`shelfMs`) | 1,985 ms | **2,164 ms** | ≤ 3,000 ms | ✅ 达标 |
| **500 本（90.6 MiB）** | **网页** | 最慢词检索（中位 / P95） | 433.6 / 571.9 ms | **228.9 / 287.5 ms** | ≤ 600 / 850 ms | ✅ 达标（提速 1.9×） |
| **500 本（90.6 MiB）** | **网页** | 手动备份 (`backupMs`) | 726 ms | **800 ms** | ≤ 1,500 ms | ✅ 达标 |
| **500 本（90.6 MiB）** | **桌面 (debug)** | 书架就绪 (`shelfMs`) | 3,519 ms | **3,232 ms** | ≤ 4,000 ms | ✅ 达标 |
| **500 本（90.6 MiB）** | **桌面 (debug)** | 最慢词检索（中位 / P95） | 1,171.4 / 1,285.2 ms | **257.7 / 379.6 ms** | ≤ 600 / 850 ms | ✅ 达标（提速 4.5×） |
| **500 本（90.6 MiB）** | **桌面 (debug)** | 手动备份 (`backupMs`) | 2,868 ms | **756 ms** | ≤ 2,000 ms | ✅ 达标（提速 3.8×） |

其他复测观测值（500 本）：
- 开书 20 次中位 / P95：网页 `140 / 263 ms`、桌面 `214 / 282 ms`；PDF 打开：网页 `517 ms`、桌面 `327 ms`。
- 手动校验 (`verifyMs`)：网页 `206 ms`、桌面 (debug) `329 ms`。
- 进程组峰值私有提交量 (`peakPrivateMiB`)：100 本 网页 `646 MiB` / 桌面 `836 MiB`；500 本 网页 `993 MiB` / 桌面 `1,698 MiB`。

### 7.2 全量回归与演练结论

- **全量 `npm test` 单次连续通过（退出码 `0`，耗时 7 分 42 秒）**：
  - 离线 PDF.js 资源校验（201 文件）、Python 单元测试 **44/44**、Rust `cargo test` **50/50** 全部通过。
  - 双端删除/EPUB/PDF 往返与扩展用例、双端状态/第 2 阶段/双向迁移（111.7 MiB & 144.9 MiB）全部通过。
  - 双端界面故障恢复演练（[recovery-drill.cjs](../../../desktop/tests/recovery-drill.cjs)）与未提交/已提交两种崩溃重启恢复演练全部通过，确认坏库/坏包/取消/失效备份目录均保持原库原知识库完好、不破坏既有校验记录，且用户可直接通过设置页「更改目录」自助恢复。
- **单书恢复预览**：按既定方案 A 独立延期至 1.0 之后再单独设计。
