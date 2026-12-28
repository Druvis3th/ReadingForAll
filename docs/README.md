# ReadingForAll 开发文档总览与索引

本文档是 `ReadingForAll` 全部开发文档的统一入口，汇总双端架构、数据契约、接口清单、专题规范、测试命令与 1.0 路线图。面向普通读者的操作手册见根目录 [使用说明.md](../使用说明.md)。

> 第 10 阶段当前为 0.2.0 内部试装版本，最新构建与 `961b8ed` 体验/导入修复记录见[1.0 正式发布前工作计划](superpowers/plans/phase-10-release-readiness.md)与[发布验收记录](superpowers/plans/phase-10-validation.md)。

---

## 1. 文档地图

| 文档 | 定位 | 适用读者 | 当前状态 |
| --- | --- | --- | --- |
| [README.md](../README.md) | 仓库首页、快速启动与测试入口 | 所有人 | 现行 |
| [使用说明.md](../使用说明.md) | 面向读者的完整功能与操作手册（含 EPUB、PDF、同步、迁移） | 最终用户 | 现行 |
| [desktop/README.md](../desktop/README.md) | Windows 桌面版运行、构建、测试隔离环境变量说明 | 桌面版用户 / 开发者 | 现行 |
| **本文档**（`docs/README.md`） | 全部开发文档的总览、架构契约与速查索引 | 开发者 / 协作 AI | 现行 |
| [roadmap.md](roadmap.md) | 1.0 开发路线图、第 6.5 阶段修复记录与发布判断 | 规划 / 验收 | 现行 |
| [2026-12-21-web-desktop-parity-and-fixes-design.md](superpowers/specs/2026-12-21-web-desktop-parity-and-fixes-design.md) | 第 1–5 阶段设计方案：SQLite v2、协议回链、假功能清零、双端迁移包与共享 UI 重构 | 架构 / 实现追溯 | 已落地（基线规范） |
| [epub-reading-and-import-design.md](superpowers/specs/epub-reading-and-import-design.md) | 第 6 阶段设计方案：EPUB 2/3 目录与脚注、原位升级与可选原件留存 | EPUB 模块维护 | 已落地 |
| [pdf-reading-and-import-design.md](superpowers/specs/pdf-reading-and-import-design.md) | 第 7 阶段设计方案：PDF 离线渲染、分块存储、批注映射与性能基线 | PDF 模块维护 | 首版已落地，持续验收 |
| [2026-12-27-large-library-and-recovery-design.md](superpowers/specs/2026-12-27-large-library-and-recovery-design.md) | 第 8 阶段设计方案与验收记录：10/100/500 本性能预算、批量读取与快路径扫描、故障恢复演练 | 性能 / 恢复维护 | 已落地（单书恢复延期至 1.0 后） |

阅读顺序建议：
1. **接手项目或开始新任务**：先读本文档 → 再看 [roadmap.md](roadmap.md)。
2. **改动具体子系统**：对照下方「专题入口」打开对应阶段设计稿。
3. **运行构建或回归测试**：直接查看本文档第 5 节，桌面构建细节见 [desktop/README.md](../desktop/README.md)。

---

## 2. 项目定位与双端架构

- **定位**：本地优先、单人使用的多书阅读、批注与知识整理工具。
- **双端关系**：网页版与 Windows 桌面版**长期并行、各自独立资料库**（不做双端实时共库），通过标准整库迁移包（`study-portable-2`）和界面配置 JSON（`study-preferences-2`）互迁。
- **旧版静态入口**：根目录 `template.html` / `index.html` 仅保留作原五卷只读离线归档，不纳入双端能力对齐。

### 目录与模块对照

| 区域 | 网页版（零构建） | Windows 桌面版（Tauri 2） | 共享资源 / 说明 |
| --- | --- | --- | --- |
| 入口与服务 | `app/server.py`（Python 3.10+ HTTP 服务，`127.0.0.1:8765`） | `desktop/src-tauri/src/main.rs`（Rust IPC `study`） | 均支持动态隔离目录与版本 `epoch` 校验 |
| 数据库与状态 | `app/server.py`、`data/ismism.db` | `desktop/src-tauri/src/store.rs`、`desktop/profile/data/ismism.db` | 统一 SQLite `user_version = 2` |
| 书目与检索 | `app/library.py` | `desktop/src-tauri/src/catalog.rs` | 五卷内置 + SQLite 导入书跨书检索 |
| 导入与 EPUB | `app/imports.py`、`app/modules/epub.js` | `desktop/src-tauri/src/import.rs`、`desktop/src/epub.ts`、`desktop/src/ingest.ts` | 支持 HTML / Markdown / TXT / EPUB 2 & 3 / GitHub 仓库 |
| PDF | `app/pdf_store.py`、`app/modules/pdf*.js` | `desktop/src-tauri/src/pdf.rs` | 共用离线 `app/public/pdfjs/`（`pdfjs-dist@5.4.624`） |
| Obsidian 同步 | `app/server.py`（`sync` / `schedule.json`） | `desktop/src-tauri/src/sync.rs`、`schedule.rs`、`protocol.rs` | 桌面端额外支持 `studyreader://` 协议回链与单实例唤起 |
| 备份与迁移 | `app/server.py`（`portable` / `POST /api/import-portable`） | `desktop/src-tauri/src/portable.rs`、`recovery.rs` | `study-portable-2` 双向整库迁移 + 中断恢复记录 |
| 前端界面 | `app/reader.js`、`app/modules/*.js` | `desktop/src/*.vue`、`desktop/src/{bridge,study,marks,preferences}.ts` | `app/styles/{tokens,base,layout,components,pdf}.css` 为唯一共享样式源 |
| 原书子模块 | `ismism-{realism,metaphysics,idealism,praxis,modernity}/` | 构建时由 `desktop/catalog.mjs` 编译进 `assets/catalog.json` | 5 个 Git 子模块，只读来源 |
| 旧版迁移页 | `ismism-desktop-transfer/export.html` | 首页「迁移配置」与设置页内嵌入口 | 兼容导出旧浏览器 `study-preferences-1` JSON |

---

## 3. 统一数据与文件格式契约

### 3.1 SQLite 表结构（`PRAGMA user_version = 2`）

两端启动时均自动将旧版 `v1` 备份并升级至 `v2`；`verify()` 兼容校验 `v1` 与 `v2`；恢复 `v1` 备份后自动升至 `v2` 并重置 `epoch`。

| 表名 | 用途 | 备注 |
| --- | --- | --- |
| `versions` | 笔记、概念、图层、调色板、`libraryName` 的不可变版本历史流 | `seq` 主键，支持时间轴回放与乐观并发校验 |
| `files` | 已同步至 Obsidian Vault 的笔记跟踪记录（路径、哈希、`rev`） | 恢复/导入迁移包后置 `rev = -1` |
| `generated` | 自动生成的索引 Markdown 哈希（首页、摘录、标签索引、待确认） | 防止覆盖用户手工改动 |
| `app_state` | `v2` 新增的独立阅读资产键值表（不污染 `versions`） | 白名单见下 |
| `sync_context` | 上次生成的引用区哈希快照 | 区分系统更新引用区与用户手改冲突 |
| `detached_notes` | 随导入书删除而保留在外部 Vault 的已同步笔记 ID | 避免后续同步反复报告“未知 ID” |
| `vault_restore` | 整库导入/迁移切换时的恢复提交令牌 | 进程中断后下次启动据此核对恢复目录 |
| `books` | 导入图书元数据（`meta` JSON、封面、仓库地址、etag、摘要等） | PDF 额外元数据存于 `meta.pdf` |
| `chapters` | 导入图书章节 / PDF 页面索引记录 | `ord` 维持原书阅读顺序 |
| `epub_images` | EPUB 按书去重后的插图资源 | 默认包含在标准迁移包内 |
| `epub_originals` | 用户勾选留存的 EPUB 原件二进制 | 默认**不**随迁移包导出，需显式勾选 |
| `pdf_chunks` | PDF 原件分块二进制（每块 ≤ 1 MiB） | **始终**随整库迁移包导出 |
| `pdf_positions` | 每本 PDF 上次阅读页面 ID、相对位置与视图设置 | 独立于通用滚动进度 |

**`app_state` 允许的 6 个键**：`progress`（章节进度）、`reading_log`（按日按章时长）、`favorites`（收藏列表）、`layer_orders`（图层面板排序）、`last_read`（`{ global, byBook }` 续读锚点）、`graph_layouts`（图谱节点坐标）。

### 3.2 导出/迁移文件格式

- **整库迁移包 `study-portable-2`（ZIP）**：包含 `manifest.json`、SQLite 数据库与 Vault；网页端和桌面端均可导出与互导，文件与数据子集上限均为 **512 MiB**、数据条目上限 **20,000**；兼容无 `manifest.json` 的旧版网页迁移包。导入前自动备份当前数据库并归档原 Vault，导入后置 `restored: true` 暂停自动同步直至手动检查。
- **界面偏好 JSON `study-preferences-2`**：仅包含设备/界面偏好（主题 `0–7`、气质 `editorial`/`workspace`、排版、分屏/标签页、搜索历史、书架视图 `grid`/`list`）与自定义字体（IndexedDB）；不再导出陈旧的 `localStorage` 阅读资产。导入旧版 `study-preferences-1` 时，将其中的阅读资产安全合并进 SQLite `app_state`。

---

## 4. 接口与操作速查

### 4.1 HTTP 路由（仅网页版 `app/server.py`）

- `GET /`（主页面）、`/bundle.js`、`/reader.css`（合并 `app/styles/*.css`）、`/cover/<bookId>`、`/pdfjs/*`、`/health`、`/ismism-desktop-transfer/export.html`
- `POST /api`（JSON 操作分发，校验 Host/Origin）
- `POST /api/import-portable`（流式二进制 ZIP 上传，上限 512 MiB，避免 JSON/base64 内存膨胀）

### 4.2 双端统一操作（`op`）

| 类别 | 操作名 | 说明 |
| --- | --- | --- |
| 读写与状态 | `load`、`save`、`state_set`、`chapters`、`search`、`poll`（桌面）/ `status` | 涉及写入的操作校验 `epoch`，防止旧标签页覆盖新书库 |
| 图书管理 | `repo`、`import`、`metadata`、`archive`、`update`、`upgrade`、`delete_book`、`epub_image`、`preview_epub`（网页）/ `upgrade_source`（桌面）、`catalog`（桌面） | 删除前强制整库快照并清理受影响跨书关联 |
| PDF | `pdf_begin`、`pdf_append`、`pdf_cancel`、`pdf_import`、`pdf_position`、`pdf_resume` | 分块上传（单块 ≤ 1 MiB）与按范围读取 |
| 同步与协议 | `sync`、`schedule`、`protocol`（仅桌面：`studyreader://` 注册/开关/清理） | 自动同步与周期备份配置持久化于 `schedule.json` |
| 备份与迁移 | `list`、`backup`、`verify`、`restore`、`path`、`portable`、`import_portable` | `list` 返回文件大小与最近手动校验记录；备份目录失效时降级返回 `pathError` 保持设置页可打开 |

---

## 5. 开发、构建与验证命令

### 环境准备
```powershell
git submodule update --init
python -m pip install -r requirements.txt --target app/python_lib
npm ci
```
- 网页版运行：`python app/server.py`（或双击 `启动阅读器.bat`）。
- 桌面版构建（需 Node.js 22.12+、Rust MSVC、VS C++ 工具链、Windows SDK）：进入 `desktop/` 执行 `./build.ps1`。

### 常用测试与基准命令（仓库根目录）

| 命令 | 覆盖范围 |
| --- | --- |
| `npm run test:quick` | 版本一致性、PDF 离线资源、Vue 类型、Python 和 Rust 单元测试 |
| `npm test` | 快速检查、首次使用、五种格式阅读、键盘与恢复、双端界面回归及大包迁移（`app/regression.cjs`） |
| `npm run release:inventory` | 生成本机依赖与网页静态库清单，供发布前复核 |
| `npm run test:pdf` | 校验 `app/public/pdfjs`（201 个文件）并运行双端 PDF 往返迁移用例 |
| `npm run pdf:assets` | 按根目录锁定的 `pdfjs-dist` 刷新 `app/public/pdfjs` |
| `npm run benchmark:library` | 测量 10 / 100 / 500 本混合书库的冷启动、开书、检索、备份与内存 |
| `python -B -m unittest discover -s app -p "test_*.py"` | 单独运行网页版 Python 单元与一致性测试 |
| `cargo test --locked --features custom-protocol --manifest-path desktop/src-tauri/Cargo.toml` | 单独运行桌面版 Rust 单元与事务测试 |

### 常用隔离与专项环境变量
- `ISM_HOME` / `ISM_PORT` / `ISM_TEST_PYTHON`：指定网页端隔离数据目录、端口与测试 Python。
- `STUDY_EXE` / `CHROME_PATH`：指定桌面可执行文件与浏览器路径。
- `STUDY_NO_SINGLE_INSTANCE=1`：跳过单实例监听与 `HKCU` 注册表读写（测试用）。
- `STUDY_NO_PROTOCOL_REGISTRY=1`：保留单实例唤起测试，跳过宿主机 `HKCU` 注册表修改。
- `STUDY_PICK_PORTABLE=<zip路径>`：覆盖桌面原生文件选择框返回值，供自动化测试使用。
- 专项测试开关：`STUDY_TEST_DELETE=1`、`STUDY_TEST_EPUB=1`、`STUDY_EPUB_EXPORT` / `STUDY_EPUB_IMPORT` / `STUDY_EPUB_ORIGINALS=1`、`STUDY_TEST_PDF=1`、`STUDY_PDF_BENCH=1`、`STUDY_TEST_RECOVERY=1`、`STUDY_RECOVERY_STAGE=uncommitted|committed`（详请见各专题规范与 [desktop/README.md](../desktop/README.md)）。

---

## 6. 核心专题要点速查

1. **假功能清零与同步契约**（详见 [第 1–5 阶段设计稿](superpowers/specs/2026-12-21-web-desktop-parity-and-fixes-design.md)）
   - 桌面端 `studyreader://open/<key>` / `studyreader://note/<id>` 用户级 `HKCU` 注册 + 单实例唤起；关闭开关则输出纯文本出处。
   - 关联数据保持单向有向边，但 Obsidian 导出引用区同时生成正反向链接。
   - 外部新建 `.md` 支持多行 YAML frontmatter 原样保留；显式指定无效/锁定/歧义 `book:` 或 `layer:` 时中止导入并报 `issue`（保留原文件不动）。
   - `#标签` 搜索改为精准边界匹配（支持 `/` 分层前缀），搜索新增「摘录」模式，高亮类型管理读取原始 `palette`。
2. **共享 UI 设计系统**（详见 [第 1–5 阶段设计稿 §4.5](superpowers/specs/2026-12-21-web-desktop-parity-and-fixes-design.md#45-前端视觉体系与交互升级结构极简统一--多气质皮肤体系)）
   - 8 套配色（显式 `isDark`，含 Notion 亮白、Obsidian 深灰、Linear 午夜、墨水屏）+ 2 套可混搭界面气质（`editorial` / `workspace`）。
   - 全站常驻 44px 左侧功能条、两层精简阅读顶栏、书架最近阅读区 + 网格/列表双视图、三类弹窗容器（`Ctrl+K` 命令面板 / 右侧抽屉 / 分组模态框）。
3. **EPUB 阅读与原位升级**（详见 [epub-reading-and-import-design.md](superpowers/specs/epub-reading-and-import-design.md)）
   - 支持 EPUB 2/3 多级目录、同文件片段定位、重复 spine 条目、SVG 包裹图片、跨文件脚注往返、单书「保留原书排版」开关、带批注影响预览的原位升级与可选留存原件。
4. **PDF 阅读首版**（详见 [pdf-reading-and-import-design.md](superpowers/specs/pdf-reading-and-import-design.md)）
   - 上限 64 MiB / 4,000 页 / 1,200 万 UTF-16 代码单元；支持书签、页码标签、连续滚动、缩放旋转、分屏、检索、跨页高亮与区域框选；**暂不含** OCR、密码输入、正文重排、原件替换或写回 PDF。
5. **删除与恢复安全**（详见 [roadmap.md](roadmap.md)）
   - 删除导入书前强制整库快照、阻止删除锁定图层、事务清理其他笔记指向该书的链接、记录 `detached_notes`；整库导入通过 `vault_restore` 令牌支持中断后自动核对恢复。

---

## 7. 阶段状态与后续计划（摘要）

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| 第 1–5 阶段 | SQLite v2、协议回链、假功能清零、双端迁移包、共享 UI 与回归 | ✅ 已完成 |
| 第 6 阶段 | EPUB 2/3 分级目录、原书排版、原位升级与可选原件迁移 | ✅ 已完成（含重复 spine 与 SVG 图片修复） |
| 第 6.5 阶段 | 旧 `epoch` 写回保护、跨书关联清理、脱离笔记追踪、测试依赖锁定 | ✅ 基线回归已通过 |
| 第 7 阶段 | PDF 导入、离线原版阅读、批注框选、双向迁移 | ✅ 首版完成（待补真实书与低内存/干净机器验收） |
| 第 8 阶段 | 10 / 100 / 500 本大书库性能测量与瓶颈优化、故障恢复演练 | ✅ 已完成（单书恢复延期至 1.0 后，详见 [第 8 阶段方案](superpowers/specs/2026-12-27-large-library-and-recovery-design.md)） |
| 第 9 阶段 | 空书库首用引导、键盘及显示体验 | [双端自动化通过](superpowers/plans/phase-9-user-experience.md) |
| 第 10 阶段 | 正式版打包、依赖与许可声明、干净 Windows 升级/回退演练 | [试装结果](superpowers/plans/phase-10-validation.md) · [1.0 发布前计划](superpowers/plans/phase-10-release-readiness.md) |

> **文档更新约定**：以后新增阶段设计稿放入 `docs/superpowers/specs/`；调整状态、数据表、接口或测试命令时，同步更新本文档与 [roadmap.md](roadmap.md)。
