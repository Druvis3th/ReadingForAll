# 网页版与桌面版假功能清零及长期能力对齐设计方案

日期：2026-12-21
范围：`ReadingForAll` 网页版（`app/`）与 Windows 桌面版（`desktop/`）
定位：双端长期并行、各自独立资料库、功能与数据契约完全对等

---

## 1. 背景与目标

### 1.1 现状与意图
经全量源码审计，网页版与桌面版的核心功能均非纯空壳，但存在四类严重破坏体验和信任的问题：
1. **假功能 / 误导性实现**：如桌面版 Obsidian 回链硬编码失效的网页端端口、跨章“双向关联”实际只写单向边且导出丢反链、按图层/日期搜索原文实际只是章节级过滤且桌面端丢提示、标签搜索为子串误匹配、高亮类型管理会误覆盖全局配色、外部新建 Markdown 同步只认五卷图层等。
2. **双端能力不对称与桌面端退化**：桌面版缺少迁移包生成、自定义备份目录、快捷键速查、图谱节点拖拽固定与完整筛选、选区气泡快捷操作、时间轴快捷范围、窗格图层快捷新建等，并存在详情页续读跳错章、`Esc` 键冲突、分屏菜单固定像素错位、5 秒轮询触发全表扫描等 bug，且 `desktop/README.md` 与现状严重脱节；网页版缺少自动同步/定时备份开关配置、合并图层进入回收站、以及首页/设置内的本地配置 JSON 导出导入入口。
3. **阅读资产易丢失**：阅读进度、阅读时长统计、收藏、图谱布局、图层面板排序仅存在浏览器 / WebView2 的 `localStorage` 中，不随 SQLite 备份与迁移包保存。
4. **前端视觉与样式层债务**：阅读页顶部叠了 4 层水平条（约 194px）挤压正文视野；网页端自定义 `.picker` 与桌面端原生 `<select>` 割裂且图标/字符混用；`app/reader.css`（1615 行多层历史覆写）与 `desktop/src/reader.css` 已手工分叉；主题仅改 4 个基础色，缺乏完整 Design Token 与多样化风格气质。

### 1.2 目标（Goals）
- 清零两端所有已识别的“假功能 / 误导行为 / 明显交互 bug”。
- 将核心**阅读资产**迁入 SQLite（`user_version = 2`），实现备份、恢复、双端迁移包一次完整带走，并自动无损迁移存量 `localStorage` 数据与兼容恢复旧版 `v1` 备份。
- 实现双端在数据契约、Obsidian 双向同步、备份与互迁、图谱/搜索/图层/时间轴/设置能力上的长期对齐。
- 以**结构极简统一 + 多气质皮肤体系**升级双端前端视觉：消除样式分叉、压减阅读顶部 chrome、引入完整 Design Tokens 与人文书房 / 现代工作台（Notion · Obsidian · Linear）双气质皮肤体系、精修书架首页与三类弹窗容器。
- 补齐自动化一致性测试，更新过期文档。

### 1.3 非目标（Non-Goals）
- **不做双端实时共库**：网页版（根目录 `data/` + `vault/`）与桌面版（`desktop/profile/`）保持各自独立资料库，不做跨进程并发共享同一个 SQLite / Vault。
- **不将主题外观、窗口布局、大体积自定义字体迁入 SQLite**：这些属于设备与界面偏好，继续留在本地存储并通过 JSON 配置导出/导入。
- **不改造旧静态单文件版 `index.html`（`template.html`）**：仅保留为离线只读归档，在文档中写清边界。
- **不做前端框架统一重构**：保留网页版（Python + 原生 JS）与桌面版（Rust/Tauri + Vue 3）各自技术栈。
- **不新增跨平台（macOS/Linux）桌面端支持**：桌面端仍聚焦 Windows WebView2。

### 1.4 反目标（Anti-Goals）
- 升级或恢复旧备份时丢失任何存量笔记、高亮、概念、导入图书或已有 `localStorage` 阅读进度。
- 因为引入新 Rust/npm 外部依赖破坏离线/锁文件构建（`cargo build --locked`）。
- 桌面端自动同步或协议唤起在后台静默破坏用户的 `vault` 文件，或在已恢复数据库尚未确认时误覆盖外部 Markdown。

---

## 2. 技术约束

- **构建与依赖**：
  - 网页版保持零构建、仅依赖本地 Python 3.10+（内置 `app/python_lib/mistune` 与 `app/vendor/*`）。
  - 桌面版采用 Tauri 2 + Rust（`Cargo.lock` 锁定，`desktop/build.ps1` 使用 `cargo build --locked --features custom-protocol`）+ Vue 3 / TypeScript / Pinia（`vis-network`、`vis-data`、`fflate`、`dompurify`、`markdown-it` 已安装）。
  - **Rust 端优先零新增外部 crate**（利用 `std`、`rusqlite`、`serde_json`、`chrono`、`sha2`、`base64`、`reqwest` 及 Windows 内置 `reg.exe` / 现有依赖，如需引入 `Cargo.lock` 已存在的 `flate2` 或 `winreg` 可直接声明，避免引入需要联网拉取的新依赖破坏 `--locked` 构建）。
- **数据兼容**：
  - 所有现有 `user_version = 1` 的数据库和历史 `.db` 备份必须可被双端正确校验、恢复并自动升级至 `v2`。
  - 所有升级或覆盖写操作（schema 升级、数据库恢复、导入迁移包、仓库更新）前必须先生成校验通过的快照备份。
- **安全边界**：
  - 网页端 HTTP API 维持 `127.0.0.1`、Host/Origin 校验及 Vault 路径越界检查。
  - 桌面端自定义协议参数和迁移包 ZIP 解压必须严格做白名单字符校验、路径穿越检查（禁止 `..` 与绝对路径）和解压大小/条目上限检查。

---

## 3. 备选方案对比（Approaches）

| 维度 | 方案 A：契约先行的双端对称演进（**已选定**） | 方案 B：统一前端为共享 Vue SPA，后端保持 Python + Rust 并行 |
|---|---|---|
| 实现方式 | 保留 Python + 原生 JS 与 Rust + Vue 3，先定双端共享的数据与行为契约，分阶段同步落地并用一致性测试锁死 | 把 `desktop/src/` 抽成共享 Vue SPA，`app/server.py` 托管构建产物，淘汰 `app/reader.js` 与 `app/modules/*.js` |
| 优点 | 改动可控、风险低；保留网页版零构建与迁移包源码可读性；直接复用现有 4 套网页端 Playwright E2E 测试 | 从根源消灭双端 UI 漂移，后续只维护一套前端 |
| 缺点 | 后续新增大界面模块仍需双端按契约同步 | 前期迁移量与回归面大；原有网页端 E2E 选择器需整体重写；网页版失去免构建改 JS 的便利 |

**选定结论**：用户选定 **方案 A**。

---

## 4. 已决策项与默认设计决策

> 标注 `[用户已决策]` 表示对话中由用户明确拍板；标注 `[设计方默认决策]` 表示基于代码现状由设计方定稿，供用户审阅确认。

### 4.1 SQLite `v2` 数据底座与阅读资产迁移

- `[用户已决策]` 将 **阅读进度（`progressV3`）、阅读统计（`readingLog`）、收藏（`favorites`）、图谱布局（`graph-v3-*`）、图层面板排序（`ws.orders`）** 迁入 SQLite 独立状态表，不进入 `versions` 历史回放流。
- `[用户已决策]` 主题配色与排版（`appearance`、`profiles`）、当前窗口/标签页/分屏布局（`work`）、搜索历史（`recentQ`）、阅读足迹（`trail`/`trailAt`）、自定义字体（IndexedDB `ismism-font`）保留在本地存储，继续通过 JSON 配置导出/导入。
- `[设计方默认决策]` **每本书的上次阅读章节（`last` 与 `last-<slug>`）一并迁入 SQLite `app_state`**。原因：进度已进 SQLite，若“继续阅读”锚点留在 `localStorage`，换机恢复后会出现“显示已读 60% 但点继续阅读却从第 1 章开始”的割裂。

#### Schema 契约（双端完全一致）
```sql
PRAGMA user_version = 2;

CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  val TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
```
约定键空间（`key` 白名单，防止任意脏键入库）：
- `progress`：JSON 对象 `Record<chapterId, number>`（对应原 `progressV3`）
- `reading_log`：JSON 对象 `Record<"YYYY-MM-DD", Record<chapterId, number>>`（对应原 `readingLog`）
- `favorites`：JSON 字符串数组 `string[]`（对应原 `favorites`）
- `layer_orders`：JSON 对象 `Record<scope, string[]>`（对应原 `ws.orders`）
- `last_read`：JSON 对象 `{ global: string, byBook: Record<slug, string> }`（对应原 `last` 与 `last-*`）
- `graph_layouts`：JSON 对象 `Record<layoutKey, Record<nodeId, { x: number, y: number }>>`（对应原 `graph-v3-*`）

#### 升级、兼容与存量迁移契约
1. **DB 升级（`v1 -> v2`）**：
   - 双端启动打开数据库时，若 `user_version == 1`，先自动生成快照 `upgrade-<timestamp>.db`，执行 `CREATE TABLE IF NOT EXISTS app_state (...)` 并将 `PRAGMA user_version = 2`。
   - 若 `user_version > 2`，报错拒绝打开（防降级破坏）。
   - `verify()` 双端接受 `user_version IN (1, 2)`；当 `user_version == 2` 时额外校验 `app_state` 表的 JSON 可解析性。
   - `restore` 恢复 `v1` 备份时，在备份复制完成后立即执行 `v1 -> v2` 迁移，并重置 `epoch`。
2. **前端 `localStorage` 一次性无损迁入与配置 JSON 边界**：
   - `load` 响应新增 `state: Record<string, unknown>` 字段（返回 `app_state` 全量键值）。
   - 前端首次加载时，若 `app_state` 中某键为空而 `localStorage` 中存在对应旧数据，则自动批量调用 `op: "state_set"` 写入 SQLite（对 `progress`、`reading_log`、`favorites`、`graph_layouts`、`layer_orders`、`last_read` 做合并：仅在服务端缺失或本地有新增项时合并写入，且写入成功后在本地写入标记 `stateMigratedV2 = true`，旧 key 暂保留作只读回退保险，不再作为主数据源）。
   - 后续前端读写上述 6 类数据时：内存立即更新，防抖（例如阅读进度 300ms、阅读时长每 15s）调用 `op: "state_set"` 持久化至 SQLite，不再以 `localStorage` 为准。
   - `[用户已决策]` **新版 `v2` JSON 配置导出范围**：导出配置 JSON（升级为 `study-preferences-2` 或兼容 `study-preferences-1` 格式的纯净配置）**严格仅包含界面/设备偏好（`appearance`、`profiles`、`work` 中不含 `orders`、`recentQ`、`trail`/`trailAt`、`lastInk` 等）与自定义字体**，自动排除已迁入 SQLite 的 6 项阅读资产并剥离 `work.orders`，彻底杜绝导出陈旧的 pre-v2 `localStorage` 快照。
   - `[用户已决策]` **旧版 `v1` JSON 导入时的安全合并策略**：当导入的 JSON（例如从旧浏览器 `export.html` 导出的 `study-preferences-1`）包含 `progressV3`、`readingLog`、`favorites`、`last`、`last-*`、`graph-v3-*` 或 `work.orders` 时，前端将其路由写入 SQLite `app_state` 并采用**无损合并**而非覆写：
     - `progress`：按章节取 `Math.max(existing, incoming)`；
     - `favorites`：取并集去重；
     - `reading_log`：按 `日期 + 章节` 取较大值（避免重复导入同一配置翻倍累加时长）；
     - `graph_layouts`：按 `layoutKey` 与 `nodeId` 合并（仅补齐缺失节点坐标，不覆盖已有布局）；
     - `layer_orders` / `last_read`：仅在目标缺失对应书/作用域记录时补齐。
   - 桌面版首次启动复制网页版数据库时，若复制的是 `v2` 库则直接继承全部阅读资产；若是旧 `v1` 库则自动升级为 `v2`，用户仍可用旧版 `export.html` 导出并通过上述安全合并策略迁入。
3. **API / IPC 契约（双端对齐）**：
   - `op: "load"` / `"save"` / `"sync"` / `"restore"` 维持原返回结构，并在 `load` 与 `reset: true` 时一并返回 `state`。
   - 新增 `op: "state_set"`：`{ op: "state_set", patch: Record<allowedKey, unknown>, mode?: "replace" | "merge" }`，原子事务更新 `app_state`（按 `key` 校验白名单，`mode: "merge"` 用于首次迁移与旧 JSON 导入的安全合并，返回 `{ ok: true, state? }`）。
   - `[设计方默认决策]` 拆分桌面版后台状态轮询：新增轻量 `op: "poll"`（或 `op: "status"` 仅在 `cursor` 变化时才返回增量 `history`，不每次全表扫描 `versions`），避免每 5 秒轮询拖慢大库性能。

---

### 4.2 桌面版 Obsidian 自定义协议回链（`studyreader://`）

- `[用户已决策]` 桌面版采用用户级自定义协议 `studyreader://open/<chapterId>`（无需管理员权限，支持单实例唤起跳转，设置中可开关与清理）。

#### 协议与安全规范
1. **URI 格式**：
   - `studyreader://open/<chapterId>`（可选支持 `studyreader://note/<noteId>` 用于无章节关联的独立笔记/概念，或统一使用 `studyreader://open/<key>`，其中 `<key>` 为章节 ID 或 `n-<docId>`）。
   - 参数白名单校验：`<key>` 仅允许 `[A-Za-z0-9_-]{1,120}`，拒绝任何非法字符或未知 host/path。
2. **Windows 用户级注册表管理（`HKCU`，免管理员权限）**：
   - 写入路径：
     - `HKCU\Software\Classes\studyreader` 默认值 = `"URL:Study Reader Protocol"`，字符串值 `"URL Protocol" = ""`
     - `HKCU\Software\Classes\studyreader\shell\open\command` 默认值 = `"\"<StudyReader.exe 绝对路径>\" \"%1\""`
   - 持久化开关：存入 `profile/data/schedule.json` 的 `protocolEnabled: boolean`（默认 `true`）。
   - 启动时若 `protocolEnabled == true`，自动幂等同步当前可执行文件路径到注册表（解决用户移动目录后路径失效问题）；用户在设置中关闭或点“清理协议注册”时，删除 `HKCU\Software\Classes\studyreader`。
   - 暴露 IPC：`op: "protocol"`（查询状态 / 开启注册 / 关闭并删除注册表项）。
3. **单实例唤起与导航**：
   - 桌面版启动时解析命令行参数 `std::env::args()`，若发现 `studyreader://...` 参数：
     - 先尝试连接正在运行的主实例（主实例启动时在 `127.0.0.1:0` 绑定仅本机监听的轻量化唤醒 socket，将 `{ port, token }` 写入 `profile/data/instance.json`，退出时清理；次实例校验 token 并发送协议 URI，若发送成功则次实例直接退出）。
     - 主实例收到合法 URI 后，取消最小化并置前主窗口，通过 Tauri 事件（如 `study://navigate`）通知 Vue 前端调用 `app.go(key)` 并高亮提示；若章节在归档书或已不存在，给出明确 toast 提示。
     - 若主实例未运行，则直接正常启动，并在 `init()` 完成目录与数据库加载后跳转到该 URI 目标。
   - **测试隔离保护**：当环境变量（如 `STUDY_NO_SINGLE_INSTANCE=1`）或测试隔离目录运行时，测试流程可通过环境变量跳过修改真实 `HKCU` 注册表，确保 `tests/native.cjs` 不污染宿主机注册表。
4. **Obsidian Markdown 生成对齐**：
   - 桌面版 `sync.rs`：`encode()` 中当存在 `chapter` 时，若 `protocolEnabled == true` 输出 `[章节名](studyreader://open/<chapterId>)`；若用户关闭了协议注册，则改为纯文本 `原文出处：书名 · 章节名（<chapterId>）`，不再输出失效的 `http://127.0.0.1:8765/...`。
   - 网页版 `server.py`：维持 `[章节名](http://127.0.0.1:<PORT>/#<chapterId>)`。
   - 同步变更迁移处理：当桌面版 `encode` 格式更新导致引用区（`<!-- ism-context -->` 下方）变化时，若正文区未发生外部冲突，应自动刷新引用区而非误报“引用区已修改”冲突（仅当外部用户**主动修改了引用区且和旧生成版本不同**时才提示冲突）。

---

### 4.3 “假功能 / 误导性实现”双端清零契约

以下 6 项在网页版与桌面版同步实施：

1. **双向关联与 Obsidian 引用区真实化**
   - 保持数据模型为单向有向边（避免双写边造成编辑冲突和重复），但：
     - 双端 `encode()` 在 `<!-- ism-context -->` 下方同时输出：
       - 正向引用：`{type} [[path|title]]`
       - 反向引用（来自所有未删除且指向当前记录的笔记/概念）：`被引用（{type}） [[path|title]]`
     - 当某条记录的关联发生变化（新增/删除/修改关联目标）时，同步引擎重新计算受影响对端文件的引用区并更新（若对端无外部冲突）。
     - 跨章关联体验优化：在选中第一段点“关联”后，弹窗/提示明确显示“已记录关联起点”，完成关联后提供按钮一键编辑关联关系类型或补充批注，避免只留两条空正文记录。
2. **精准 `#标签` 匹配（双端检索与同步统一）**
   - 统一提取正则为：前置行首或空白字符，后接 `#`，标签体为 `[\p{L}\p{N}_/-]+`（Python 用 `r"(?:^|\s)#([\w/-]+)"`，JS/TS 用 `/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu`，Rust 用 Unicode 字母数字 + `_` `/` `-` 且要求前一位为行首或空白、不包含空格——注意修正目前 `sync.rs:398` 允许空格 `"_- /".contains(*c)` 的小 bug！）。
   - 双端在“标签”筛选模式下，改为提取文档的标签集合做精准匹配（若输入带 `#` 则剥离前导 `#`，支持精准匹配及以 `/` 分层的父标签前缀匹配如 `#哲学` 命中 `#哲学/本体论`，但不让 `#AI` 误命中 `#AIR`）。
3. **高亮类型管理不污染全局默认色**
   - 双端“高亮类型”管理弹窗读取 SQLite 原始 `docs.palette?.colors`（缺省为内置 6 色默认值），**不再**读取叠加了 `prefs.paints[theme]` 后的计算数组。
   - 若当前主题存在自定义高亮覆写色，在弹窗内给出简短提示（“当前主题有自定义覆写色，此处修改的是全局默认色”）。
4. **外部新建 Markdown 自动导入图层路由与多行 YAML 保留**
   - 允许外部新文件在顶部可选写 YAML frontmatter 指定归属（若无 `ism-id`）：
     ```yaml
     ---
     book: 书名或slug（选填）
     layer: 图层名或id（选填）
     ---
     ```
   - `[用户已决策]` **严格显式指定 vs 缺省自动回退**：
     - **当文件显式写了 `book:` 或 `layer:` 时**：严格按指定匹配（同时写了 `book` 与 `layer` 时在该书作用域内匹配图层；只写 `layer` 时按 id 精确匹配，或按标题在全库查找——若跨多本书重名如多个“第一遍阅读”则视为歧义）。若目标图书/图层**不存在、已删除、已锁定或存在歧义**，**立即中止导入该文件、记录 `issue` 并保持磁盘原 `.md` 文件完全不动**，绝不静默误导到其他书或覆盖原文件。
     - **仅当文件未指定 `book:` 且未指定 `layer:` 时**：走自动回退链——优先选择五卷（`ismism`）下首个可见且未锁定的图层；若五卷全锁定，则回退到全库首个可见且未锁定的图层；若全库均锁定，再报 `issue` 并保留原文件不动。
   - `[用户已决策]` **多行 YAML Frontmatter 原样保留**：
     - 双端 `encode()` / `parse()` 升级为支持标准多行 YAML frontmatter 块（`---\n...\n---`，完全向后兼容原有单行 `---\nism-id: <id>\n---`）。
     - 外部新建或编辑 `.md` 时，除 `ism-id`（由系统管理）及一次性路由字段 `book`/`layer`（导入成功绑定图层后移除，避免用户误以为改 frontmatter 可迁移图层）之外，**其余所有用户自定义 Obsidian YAML 属性（如 `tags:`、`aliases:`、`date:` 等）随记录原样保存并在后续 `encode()` 回写时保留在 frontmatter 中**。
   - 概念词典目录（`03-概念词典`）新建文件仍作为全局 `concept` 导入，不绑定图层（同样保留自定义 YAML 属性）。
5. **按图层/日期搜索原文：消除误导 + 新增“仅搜标注摘录”**
   - 双端搜索面板保留现有“原文（含筛选时为：有匹配标记的章节全文）”能力，并在**双端**都显式提示：`已按图层/日期限定在有匹配标记的章节内检索全文`。
   - 双端搜索类型标签栏新增 **「摘录」**（或勾选“仅搜高亮与批注的原文摘录”），专门搜索当前可见（及符合图层/日期/图书筛选）的**高亮 + 注释**的 `quote` 原文内容，点击结果直接定位到对应章节与标记。
6. **修复桌面端独立失效点**
   - **图书详情页续读**：[Panels.vue](file:///f:/ReadingProject/ReadingForAll/desktop/src/Panels.vue#L136) 改用 `app_state.last_read.byBook[book.slug]`（回退 `chapters[0].id`），与首页卡片和网页版完全一致。
   - **`Esc` 键优先级**：[study.ts](file:///f:/ReadingProject/ReadingForAll/desktop/src/study.ts#L217) 与 [Pane.vue](file:///f:/ReadingProject/ReadingForAll/desktop/src/Pane.vue#L133) 协同：按 `Esc` 依次执行 ① 关选区气泡 / 退出连续高亮 → ② 退出专注模式（单次 `Esc` 不再越级退出专注模式）。
   - **图谱拖拽与筛选**：[Graph.vue](file:///f:/ReadingProject/ReadingForAll/desktop/src/Graph.vue) 改用 `vis-data` 的 `DataSet`，监听 `dragStart`（临时解冻）与 `dragEnd`（写入坐标并 `fixed: true`）；节点标签补齐所属书名；筛选栏补齐系列、作者、分类筛选；布局坐标改为读写 SQLite `app_state.graph_layouts`。

---

### 4.4 双端能力对等补齐清单

#### A. 标准迁移包（双端可导出、双端可导入互迁）
- **导出（`op: "portable"`）**：
  - 网页版继续生成包含可独立运行网页版源码 + `data/ismism.db` + `vault/` + `manifest.json` 的 ZIP。
  - 桌面版新增 `op: "portable"`，生成包含 `StudyReader.exe` + `study-root` + `profile/data/ismism.db` + `profile/vault/` + `manifest.json` 的 ZIP，并进行解压完整性校验。
  - `[设计方默认决策]` `manifest.json` 格式统一为：
    ```json
    {
      "format": "study-portable-2",
      "source": "web | desktop",
      "schema": 2,
      "createdAt": 1766315000000,
      "dbPath": "data/ismism.db 或 profile/data/ismism.db",
      "vaultPath": "vault 或 profile/vault"
    }
    ```
  - 导出的 ZIP 既可以解压直接运行对应端，也可以作为跨端互迁的数据包被另一端导入。
- **导入（`import_portable`）**：
  - `[用户已确认]` **大体积 ZIP 传输与安全边界**（考虑 `StudyReader.exe` 单文件已约 33.8 MB、加上书库与导入图书可达 50–150+ MB）：
    - **网页端**：新增独立流式二进制接口 `POST /api/import-portable`（校验 Host/Origin、接受 `application/zip` 或 `application/octet-stream`，上限 **512 MB**，服务端流式写入临时文件后再用 `zipfile` 校验，不经过 JSON/base64 内存解码，避免触碰 `/api` 的 96 MB JSON 上限与内存峰值）。
    - **桌面端**：新增原生文件选择能力（复用 `Cargo.lock` 已存在的 `windows-sys` 调用 Win32 `GetOpenFileNameW`），由前端触发选文件后直接把本地路径传给 Rust 读盘校验，不经 Tauri JSON IPC 传输大二进制；同时两端均支持直接选择当前备份目录中已存在的 `.zip` 迁移包。
    - **按需解压与安全上限**：导入流程**只读取并解压 `manifest.json`、`dbPath` 与 `vaultPath` 子集**（忽略包内 `StudyReader.exe`、脚本及静态 HTML 等运行文件）。安全限制仅作用于该数据子集：ZIP 文件 ≤ **512 MB**、数据子集总解压 ≤ **512 MB**、条目数 ≤ **20,000**、严格拦截 `..`、绝对路径与符号链接越界。
  - **导入执行步骤**（双端一致）：
    1. 校验 ZIP 与 `manifest.json`（兼容无 manifest 的旧版网页迁移包：自动探测 `data/ismism.db` + `vault/`）；
    2. 将数据子集解压到临时目录，对 SQLite 执行 `verify()`（支持 `v1` 和 `v2`）；
    3. 先对本端当前数据库生成 `before-import-<timestamp>.db` 备份，并将现有 `vault` 重命名归档至备份目录 `vault-before-import-<timestamp>`；
    4. 覆盖写入新数据库（若为 `v1` 则自动升级至 `v2`）与 `vault`，重置 `files.rev = -1`、刷新 `epoch`，并置 `restored: true` 暂停自动同步直至用户手动检查；
    5. 前端清空临时会话栈并重载。

#### B. 桌面版补齐网页版已有功能
1. **自定义备份目录（`op: "path"`）**：在 `profile/data/backup-path.txt` 记录绝对路径（默认 `profile/data/backups`）；定时备份、手动备份、校验、恢复、迁移包输出统一读取此目录，更换目录后自动写入一次即时备份。
2. **设置页快捷键速查**：补充 `/ / Ctrl+K`、`Alt+1/2/F/G`、`Alt+←/→`、`1-6 / Delete`、`Ctrl+Z/Y` 说明。
3. **选区与标记气泡对齐**（[Pane.vue](file:///f:/ReadingProject/ReadingForAll/desktop/src/Pane.vue)）：
   - 点击已有注释标记时，在气泡下方展示「编辑」「追加」「删除注释」快捷按钮（受 `editable` 与锁定状态控制）。
   - 色点为当前覆盖色显示勾选图标。
4. **窗格顶栏图层选择器对齐**：支持直接「新建图层」与「管理图层（打开右侧图层栏）」。
5. **工作区工具栏与菜单对齐**（[Workspace.vue](file:///f:/ReadingProject/ReadingForAll/desktop/src/Workspace.vue) & [style.css](file:///f:/ReadingProject/ReadingForAll/desktop/src/style.css)）：
   - `← / →` 按钮根据 `trailAt` 与回放状态正确设置 `disabled` 与 `title`。
   - 分屏下拉菜单 `.splitOptions` 改为基于触发按钮 `getBoundingClientRect()` 动态定位（移除写死 `top:107px;left:130px`）。
6. **时间轴补齐快捷日期范围**：新增「本日」「本周」「本月」「本年」按钮。
7. **筛选与编辑体验修复**：
   - 搜索/注释中心图书下拉排除已归档图书；图层下拉显示 `书名 · 图层名`（五卷显示 `主义主义 · 图层名`）以区分多本图书同名“第一遍阅读”。
   - 添加关联时去重（相同 `id + type` 不重复插入）并在添加后清空目标下拉框。
   - `Note.vue` 锁定图层不展示「追加」按钮。
   - `Workspace.vue` 合并/移动图层改为弹窗/下拉选择目标层（不再强制用户先切到目标层再点源层菜单）。
8. **轮询轻量化**：前端 5 秒定时检查改调轻量 `status`（仅在数据库 `seq` 变化或后台同步状态变化时下发增量 `history`），消除无变化时的全表扫描。

#### C. 网页版补齐桌面版已有功能
1. **自动同步与定时备份配置（`op: "schedule"` + `data/schedule.json`）**：
   - 网页版设置页补齐“自动双向同步开关 + 同步间隔（10~3600 秒）”、“自动备份开关（日/周/月）+ 最近检查时间与错误状态”配置表单，持久化至 `data/schedule.json`；前端定时同步改读服务端配置间隔，不再写死 30 秒且无法关闭。
   - 恢复数据库或导入迁移包后，同样设置 `restored: true` 暂停自动同步，直到用户确认手动同步，与桌面版安全模型完全一致。
2. **界面与字体配置导入/导出入口内嵌**：
   - 将 [export.html](file:///f:/ReadingProject/ReadingForAll/ismism-desktop-transfer/export.html) 的配置导出/导入逻辑直接暴露到网页版「设置与备份」弹窗（保留 `export.html` 兼容旧链接），用户可以一键在设置里导出/导入主题、排版、字体 JSON，而无需手动访问隐藏路径。
3. **合并图层进入回收站**：
   - [layers.js](file:///f:/ReadingProject/ReadingForAll/app/modules/layers.js#L81) 合并图层归档原层时补上 `inBin: true`，与桌面版一致，可在图层回收站恢复。
4. **图层筛选下拉带书名**：与桌面版同步，在全库检索与注释中心图层下拉中标明所属书名。

---

### 4.5 前端视觉体系与交互升级（结构极简统一 + 多气质皮肤体系）

- `[用户已决策]` 整体美学路线采用**结构极简统一 + 多气质皮肤体系**，将 Notion / Obsidian / Linear 风格的现代工具工作台纳入原生主题与气质预设。
- `[用户已决策]` 阅读工作区采用 **布局 1（左侧 44px 极窄功能图标条 + 顶部两层精简栏）**。
- `[用户已决策]` 首页书架采用 **方向 A（克制精修：最近阅读续读区 + 封面网格/紧凑列表视图切换 + 精修卡片与留白）**。
- `[用户已确认]` 落地三类弹窗容器、双端控件/图标统一，以及单一共享样式源码架构。

#### 4.5.1 单一共享样式架构（消除双端 CSS 分叉）
- 废除现有 1615 行层叠补丁式的 `app/reader.css` 以及手工复制分叉的 `desktop/src/reader.css`，重建为清晰分层的单一共享样式目录 `app/styles/`：
  - `app/styles/tokens.css`：全部基础色板、8 套主题变量、2 套气质（`data-skin`）密度/圆角/描边/字体变量、语义状态色与 `z-index` 层级变量。
  - `app/styles/base.css`：reset、滚动条、焦点环（`:focus-visible`）、排版基础、动效与 `prefers-reduced-motion` 兜底。
  - `app/styles/layout.css`：首页书架（网格/列表/最近阅读区）、阅读工作区（44px 左侧功能条 + 顶部两层 + 分屏与抽屉 + 专注模式 + 窄屏响应式）。
  - `app/styles/components.css`：按钮、统一自定义下拉/菜单、卡片、选区气泡、三类弹窗容器（命令面板 / 侧滑抽屉 / 分组模态框）、高亮/批注标记、统计图与语义 Toast。
- **双端引用方式与构建解耦**：
  - 网页端：`app/server.py` 将 `app/styles/*.css` 合并为 `/reader.css`（保持原有 URL 与 ETag/Gzip 缓存），并在 `portable` 打包清单中纳入 `app/styles/*.css`；同时 `[设计方默认决策]` `app/server.py:page()` 与旧版静态 `template.html` 的内联 `<style>` / 旧 `#bar` 解耦（改用干净的网页版 HTML 壳层），避免旧样式污染新设计系统，旧 `template.html` / `index.html` 保持原样只读归档。
  - 桌面端：`desktop/vite.config.ts` 配置 `server.fs.allow` 放行 `../app/styles`，`desktop/src/main.ts` 直接通过相对路径（`../../app/styles/*.css`）引入共享样式源码，删除 `desktop/src/reader.css` 副本；`desktop/src/style.css` 仅保留极少量桌面独有组件样式（如迁移对话框 `#migration`）。
  - 配置校验同步：`desktop/src/preferences.ts`（及网页端对应导出/导入模块）放行 `appearance.skin`（白名单 `"editorial" | "workspace"`）、`work.shelfView`（白名单 `"grid" | "list"`）与主题索引 `0~7`。
- **测试选择器兼容**：重构 DOM 骨架时，明确同步更新网页端与桌面端 E2E 测试（`app/*.cjs`、`desktop/tests/native.cjs`），尽量沿用核心语义类名（`.libBook`、`.pane`、`.annotations`、`.layerCard`、`#panel`、`#pop`、`#toast`、`#graph`）减少无谓破坏。

#### 4.5.2 完整 Design Token 体系与多气质皮肤
- **Token 分层规范**：
  - 表面层级：`--bg-canvas`（画布/阅读底）、`--bg-surface`（卡片/面板底）、`--bg-elevated`（浮层/命令面板/气泡）、`--bg-rail`（侧栏与功能条）、`--bg-hover` / `--bg-active`
  - 文字层级：`--ink-primary`、`--ink-secondary`、`--ink-muted`
  - 强调与状态：`--accent`、`--accent-soft`、`--accent-ink`、`--danger`、`--warn`、`--success`（替换散落各处的 `#d54b45` / `#bc5545` / `#dc8930` / `#243934`）
  - 描边与阴影：`--border-subtle`、`--border-strong`、`--shadow-sm`、`--shadow-md`、`--shadow-lg`
  - 形态与密度：`--radius-xs` / `sm` / `md` / `lg`、`--control-h`、`--rail-w`（44px）、`--topbar-h`（42px）、`--panehead-h`（34px）
  - 统一 `z-index` 阶梯：`--z-sticky: 10`、`--z-drawer: 20`、`--z-popover: 30`、`--z-menu: 40`、`--z-toast: 50`（弹窗使用原生 `<dialog>` Top Layer，下拉/气泡位于弹窗内或 Top Layer 正确层级）
- **8 套内置配色主题（100% 兼容原有 `prefs.theme` 索引 `0~5`，新增 `6~7`）**：
  - `[设计方默认决策]` 废除原先的 `k >= 4` 深色判断逻辑，改为每套主题显式声明 `isDark` 布尔元数据（仅 `4`、`5`、`6` 为 `isDark: true`，`0`、`1`、`2`、`3` 与 `7 墨水屏` 均为 `isDark: false`），驱动 `body.dark` 与 `color-scheme`。
  | 索引 | 名称 | 明暗 | 风格归属 | 默认联动气质 | 视觉要点 |
  |---|---|---|---|---|---|
  | `0` | 纯白（Notion 亮白） | 浅色 | 现代工作台系 | `workspace` | 纯白画布、冷灰侧栏、1px 细腻边框、克制石板蓝/中性强调 |
  | `1` | 纸张（默认） | 浅色 | 人文纸墨系 | `editorial` | 暖米纸 `#f8f7f2`、墨绿强调 `#226454`、温润书卷感 |
  | `2` | 羊皮纸 | 浅色 | 人文纸墨系 | `editorial` | 复古暖黄纸底、棕褐墨色、柔和护眼 |
  | `3` | 豆沙绿 | 浅色 | 人文纸墨系 | `editorial` | 淡青绿护眼底色、深松绿强调 |
  | `4` | 深灰（Obsidian 石墨） | 深色 | 现代工作台系 | `workspace` | 深石板灰底 `#15161a` + 分层表面 `#1c1e24` + 极细亮边 + 冷静青蓝强调（系统深色/定时夜间默认） |
  | `5` | 墨黑 | 深色 | 纯粹阅读系 | `editorial` | OLED 极低眩光深黑底、柔和浅灰字 |
  | `6` | Linear 午夜 | 深色 | 现代工作台系 | `workspace` | 深靛灰画布、冷紫蓝强调、微光细描边、高对比锐利层级 |
  | `7` | 墨水屏 | 浅色 | 纯粹阅读系 | `workspace` | 极致黑白灰高对比、零阴影、纯线条分隔，适合长时精读 |
- **2 套可联动也可混搭的「界面气质（`prefs.skin`）」**：
  - `editorial`（人文书房，`body[data-skin="editorial"]`）：较舒展的留白与控件高度、温和圆角（8~14px）、衬线标题与纸感卡片微影；
  - `workspace`（现代工作台，`body[data-skin="workspace"]`）：紧凑高密度、锐利小圆角（4~8px）、1px 清晰描边优先于投影、无衬线 UI 排版、高辨识度 `<kbd>` 快捷键徽标；
  - 选择任意主题预设时自动联动其默认气质，用户也可在外观抽屉中独立切换气质实现自由混搭（如“纸张配色 + 现代工作台密度”）；`prefs.skin` 存入 `appearance` 本地偏好（受原有字符串白名单保护，兼容 `study-preferences` JSON 导出/导入）。
  - 保留并兼容单主题自定义 4 色微调（`tints`）与单主题高亮覆写色（`paints`）。

#### 4.5.3 全站根壳层与阅读工作区布局（布局 1）
```text
┌──┬─────────────────────────────────────────────────────────┐
│书│ [Tab 1 ×] [Tab 2 ×]  │  ← →  分屏  专注  [Ctrl+K] 同步  │ ← 合并顶栏 (~42px)
│目├──────────┬───────────────────────────────┬──────────────┤
│搜│ 左侧目录 │  书名 · 图层选择      已读 ★ 42%│  右侧面板     │ ← 轻量窗格头 (~34px)
│注│          │                               │ (本章 / 图层 │
│概│          │          阅读正文区            │  / 时间轴)   │
│图│          │                               │              │
│外│          │                               │              │
│设│          │                               │              │
└──┴──────────┴───────────────────────────────┴──────────────┘
```
- `[用户已决策]` **全站常驻 44px 左侧功能条（Activity Rail），彻底移除顶部 `#bar`**：
  - 根级壳层统一包裹**首页书架**与**阅读工作区**（桌面端在 `App.vue` 顶层渲染，网页端在根容器常驻），进出书架时全局导航入口位置保持恒定、零跳变。
  - 顶部组：返回书架、目录栏开关（处于首页时隐藏或置灰禁用）、全局命令/搜索（`Ctrl+K`）、收藏；
  - 中部组：注释中心、概念词典、关系图谱、阅读统计；
  - 底部组：Obsidian 同步（带冲突/待处理红点或数字徽标）、外观抽屉、设置与备份；
  - 所有图标带清晰 `title` 与快捷键提示，当前激活状态有左侧强调指示条。
- **阅读区顶部由 4 层（~194px）压减为 2 层（~76px）**：
  - **第一层（合并工作区顶栏，~42px）**：单屏阅读时左侧直接融合当前打开的标签页，右侧承载前进/后退、分屏组合菜单、对照选书、撤销/重做、专注模式、全屏、右侧栏开关，以及连续高亮 / 历史回放 / 重新定位 / 关联起点的醒目状态胶囊；**分屏阅读时**，顶栏承载全局阅读工具与状态胶囊，左右两个窗格各自保留独立紧凑标签条以完整支持双侧独立开页与跨窗格拖拽标签；
  - **第二层（极薄窗格头，~34px）**：书名提示、图层下拉选择器（含颜色圆点、新建图层与管理图层入口）、已读切换、收藏星标、阅读百分比。
- **专注模式与窄屏适配**：
  - 进入专注模式时隐藏左侧 44px 功能条、顶栏与窗格头；指针移至窗口顶部 80px 内时平滑淡入悬浮顶栏；目录/注释临时以滑入抽屉形式浮现。
  - 窄屏（`<= 760px`）自动将全站常驻的左侧 44px 功能条统一降级为底部精简导航栏（首页与阅读态共用同一套响应式规则），保证正文阅读宽度不受挤压。

#### 4.5.4 首页书架精修（方向 A）
- 首页内容渲染于左侧 44px 功能条右侧的主内容区（无顶部 `#bar`），顶部保留精简书房头部：书房名 + 轻量修改图标、藏书计数、右侧主按钮「继续阅读 / 开始阅读」与「＋ 添加图书」（桌面端保留「迁移配置」入口）。
- **新增「最近阅读」续读区**：
  - 基于 `app_state.last_read` 与 `reading_log` 按最近阅读活跃度展示最多 3 本未归档图书的紧凑横卡（缩略封面、书名、上次阅读章节名、进度条与一键续读）；若尚无阅读记录则整块自动隐藏，保持空白期极简。
- **筛选栏与双视图切换**：
  - 搜索框 + 系列 / 作者 / 分类 / 在架·已归档筛选器整理为单行（窄屏优雅折行）；右侧增加 **「封面网格 / 紧凑列表」** 视图切换按钮（偏好持久化至本地 `work.shelfView`）。
  - **封面网格视图**：精修 SVG/图片封面光影与比例，管理入口收至 hover/轻量图标按钮，弱化卡片底部重复数字噪音。
  - **紧凑列表视图（Notion Database 风格）**：单行表格式呈现书名、作者、系列、分类/标签、章节数、细长进度条、阅读状态与续读/管理操作，适合藏书超过 10 本时快速检索。

#### 4.5.5 三类弹窗容器、统一控件与微交互
- **三类明确容器形态**：
  1. **居中命令与全局检索面板（`Ctrl+K` / `/`）**：顶部居中浮层，支持 `↑`/`↓`/`Enter`/`Esc` 全键盘操作；输入关键词时实时切换「全部 / 原文 / 摘录 / 注释 / 概念 / 标签」并展示高亮片段与筛选条；空输入时展示最近搜索 + 快捷命令入口（跳各中心、切主题/气质、立即同步、开关分屏/专注）。
  2. **右侧滑入抽屉（外观与排版、图书详情目录）**：弱化背景遮罩、不完全挡住正文，调字体/字号/主题/气质时实时预览正文排版变化。
  3. **分组卡片宽模态框（设置与备份、注释中心、概念词典、关系图谱、阅读统计、时间轴、同步冲突）**：使用清晰的分区标题与卡片区块（例如设置页清晰分为「书房与外观」「Obsidian 同步与协议」「定时备份与备份目录」「整库迁移与配置」「快捷键速查」五组卡片），彻底消除长表单堆砌感。
- **双端控件与图标统一**：
  - 全站统一 Lucide 风格 1.75px 线性 SVG 图标：网页端补齐 `glyphs` 图标表（统一替换 `←` `→` `＋` `−` 等文本符号），桌面端全量改用 `lucide-vue-next` 组件（消除 `←` `→` `⌄` `•••` `★` 字符混杂）。
  - 桌面端封装轻量自定义下拉组件（复用与网页端 `.picker` / `.fly` 一致的样式与键盘导航，并基于 `getBoundingClientRect()` 动态计算视口内弹层位置，根治 `.splitOptions` 固定像素错位和原生 `<select>` 割裂问题）。
  - 重构语义 `#toast`：使用 `--bg-elevated` + 左侧状态色条（info/success/warn/error），自动适配全部 8 套主题与墨水屏，彻底移除硬编码的 `#243934`。
  - **克制微交互**：弹窗淡入缩放、抽屉滑入、气泡出现、目录折叠箭头旋转与专注顶栏唤出统一使用 `120ms~180ms` 缓动过渡，并通过 `@media (prefers-reduced-motion: reduce)` 一键关闭所有动画。

---

## 5. 分阶段实施路线图

1. **阶段 1：数据底座升级（SQLite `v2` + `app_state`）**
   - Python 与 Rust 同步实现 `app_state` 表、`v1 -> v2` 自动迁移、`verify`/`restore` 兼容、`state_set`（含 `merge` 模式）与轻量 `status`。
   - 双端前端接入 `app_state` 读写、首次启动从 `localStorage` 无损迁移，以及新版 `v2` 纯界面配置 JSON 导出与旧版 `v1` 安全合并导入。
2. **阶段 2：“假功能”清零与协议闭环**
   - 桌面版实现 `studyreader://` `HKCU` 注册、单实例唤起与导航、`sync.rs` 协议回链。
   - 双端实现双向引用区导出、外部 Markdown 严格 frontmatter 路由与多行 YAML 保留、精准 `#标签` 搜索、搜索“摘录”模式与提示、`palette` 原始色修复、桌面版续读/Esc/图谱 `DataSet` 拖拽固定修复。
3. **阶段 3：双端能力对等补齐**
   - 双端实现统一标准 `portable` 导出与流式/原生选框 `import_portable` 互迁导入。
   - 桌面版补齐自定义备份目录、快捷键、气泡快捷操作、窗格图层菜单、时间轴快捷范围、下拉体验优化与合并图层目标选择。
   - 网页版补齐 `schedule.json` 自动同步/备份配置、恢复后暂停自动同步、设置内 JSON 配置导出导入、合并图层 `inBin: true`。
4. **阶段 4：共享设计系统、布局 1 与双端 UI 精修**
   - 建立 `app/styles/{tokens,base,layout,components}.css` 单一共享样式源，消除桌面端 `reader.css` 分叉。
   - 落地 8 套配色主题（兼容 `0~5`）+ 2 套可混搭界面气质（`editorial` / `workspace`）。
   - 双端同步重构阅读工作区为布局 1（44px 左侧功能条 + 顶部两层）、精修首页书架（最近阅读区 + 网格/列表双视图）、升级三类弹窗容器（含 `Ctrl+K` 命令面板）、统一双端图标与自定义下拉组件及微动效。
5. **阶段 5：双端一致性验收与文档更新**
   - 扩充 Rust `cargo test`、Python `test_consistency.py` / `test_books.py`、新增跨端契约校验用例（同一份 `.db` 与迁移包在 Python 与 Rust 间交叉读写/校验/同步），同步更新并运行双端 E2E 测试。
   - 彻底更新 `desktop/README.md` 与 `使用说明.md`，删除过时实现描述，写清双端独立与互迁方式、新主题/气质体系以及旧 `index.html` 的只读定位。

---

## 6. 验证标准

- **数据库与迁移**：旧 `v1` 备份在双端均可 `verify` 与 `restore` 且自动升至 `v2`；存量 `localStorage` 进度/统计/收藏/图谱布局/图层排序/上次阅读首次打开无损迁入 SQLite，清浏览器缓存后刷新不丢失。
- **假功能清零**：
  - 桌面版导出 Markdown 不再包含 `127.0.0.1:8765`，点击 `studyreader://open/<id>` 可唤起桌面窗口并精准定位章节；关闭协议开关后自动清除注册表并切换为纯文本定位。
  - 跨章关联导出后双方 `.md` 均含引用区互指链接。
  - `#AI` 不再命中 `#AIR`；修改高亮类型名不再覆盖全局默认色；搜索“摘录”可搜到纯高亮原文。
  - 桌面版图谱拖动后节点固定、保存重载位置还原；详情页续读进入该书上次章节；`Esc` 逐层退出。
- **外部 Markdown 与配置安全**：
  - 显式指定了无效、已锁定或重名歧义 `book:`/`layer:` 的外部 `.md` 会中止导入、报 `issue` 且原文件字节不变；未知 Obsidian YAML 属性（`tags:`、`aliases:` 等）导入及同步后完整保留。
  - 新版 `v2` 导出的配置 JSON 不包含陈旧的 6 项阅读资产；导入旧版 `v1` JSON 时对 `app_state` 做安全无损合并。
- **双端互迁与对齐**：网页版导出的迁移包（含 >100 MB 大包）可直接在桌面版通过原生选择框导入恢复，桌面版导出的迁移包也可在网页版通过流式接口导入恢复；两边设置页开关、备份目录、回收站与交互能力完全对等。
- **视觉与 UI 验收**：
  - 双端共用同一份 `app/styles/*.css` 源码；阅读工作区采用左侧 44px 功能条 + 顶部两层（顶部高度 ≤ 80px），窄屏与专注模式切换无错位溢出。
  - 8 套配色主题与 2 套界面气质（`editorial` / `workspace`）在双端显示一致，旧 `theme: 0~5` 配置升级后不错乱；首页「最近阅读」与网格/列表双视图切换正常；`Ctrl+K` 命令面板支持全键盘操作；桌面端无原生 `<select>` 割裂与固定坐标菜单错位。
- **自动化回归**：Python 单元测试、网页端 `smoke.cjs`/`features.cjs`/`interaction.cjs`/`books.cjs`、Rust `cargo test --locked --features custom-protocol`、桌面端 `vue-tsc` + 构建与 `native.cjs` 全部通过。

---

## 7. 留给实现者（Builder）自行决定的细节

- 桌面版单实例本地唤醒通信的具体协议封装细节（如本地 loopback TCP + 随机 token 文件，或 Windows Named Pipe），只要不引入联网新 crate、不阻塞主线程、支持测试隔离即可。
- 桌面版 `portable` ZIP 打包的具体实现方式（使用已有 `flate2` + 轻量 Rust ZIP 封装，或纯标准 ZIP 写入），只要生成的 ZIP 符合标准可被 Python `zipfile` 与 Windows 资源管理器正常解压并通过 CRC 校验即可。
- 8 套主题与 2 套气质的具体十六进制微调色值、动效贝塞尔曲线、图标具体选型与防抖时间窗口。
- 网页端/桌面端自定义下拉组件的内部实现方式（以及 E2E 测试中对应的选择器适配方式）。
- 测试隔离环境变量命名与测试夹具目录组织。
