# ReadingForAll 开发文档索引

本文件是 `ReadingForAll` 的技术总览与速查入口，覆盖双端架构、数据契约、接口清单与构建测试命令。

- **普通用户手册**：[使用说明.md](../使用说明.md)
- **项目进度与路线图**：[roadmap.md](roadmap.md)
- **1.0 发布前验收与发版清单**：[release-checklist.md](release-checklist.md)（已完成全量自动化与本机隔离实机验收，已升级至 `1.0.0` 正式版）

---

## 1. 文档地图

| 文档 | 职责 | 读者 |
| --- | --- | --- |
| [README.md](../README.md) | 仓库首页、快速启动与测试入口 | 所有人 |
| [使用说明.md](../使用说明.md) | 完整阅读、EPUB/PDF、同步与迁移操作手册 | 最终用户 |
| [desktop/README.md](../desktop/README.md) | Windows 桌面版构建、试装回退与测试隔离变量 | 桌面用户 / 开发者 |
| **docs/README.md**（本文） | 架构、数据库、接口与开发命令唯一速查表 | 开发者 / 协作 AI |
| [docs/roadmap.md](roadmap.md) | 阶段 1–10 进度总览、性能预算、发布门槛与 1.0 后规划 | 维护者 / 规划 |
| [docs/release-checklist.md](release-checklist.md) | 1.0 正式发布前唯一验收清单、自动化证据与发版步骤 | 发布 / 验收 |
| [docs/specs/architecture-and-sync.md](specs/architecture-and-sync.md) | 双端对齐、SQLite v2、协议回链、Obsidian 同步与共享 UI 设计 | 架构 / 同步维护 |
| [docs/specs/epub.md](specs/epub.md) | EPUB 2/3 目录、脚注、原书排版、原位升级与可选原件迁移 | EPUB 模块维护 |
| [docs/specs/pdf.md](specs/pdf.md) | PDF 离线渲染、分块存储、文本/框选批注与性能基线 | PDF 模块维护 |
| [docs/specs/large-library-and-recovery.md](specs/large-library-and-recovery.md) | 10/100/500 本书库性能预算、批量检索优化与故障恢复演练 | 性能 / 恢复维护 |
| [docs/specs/public-domain-and-license.md](specs/public-domain-and-license.md) | MIT 开源许可、内置 5 卷公有领域红色经典与九项打包白名单 | 合规 / 打包维护 |
| [docs/specs/translation-and-plugins.md](specs/translation-and-plugins.md) | 1.0 后规划：划词/段内双语翻译、批注隔离与受控插件骨架 | 1.1+ 扩展研发 |

---

## 2. 项目定位与双端架构

- **定位**：MIT 开源、本地优先、单人使用的多书阅读、批注与知识整理工具。
- **双端关系**：网页版与 Windows 桌面版**长期并行、各自独立书库**（不做实时共库），通过整库迁移包（`study-portable-2`）和界面偏好 JSON（`study-preferences-2`）互迁。
- **内置书目**：仓库自带 5 卷公有领域红色经典（`books/manifest.json` 与 `books/*.html`，共 26 章），无需 Git 子模块。
- **历史兼容入口**：根目录 `build.js` / `template.html` 仅保留作单文件离线归档；`ismism-desktop-transfer/export.html` 仅保留供 0.1 网页用户导出旧偏好。

### 模块对照

| 区域 | 网页版（零构建） | Windows 桌面版（Tauri 2） | 共享资源 / 说明 |
| --- | --- | --- | --- |
| 入口与服务 | `app/server.py`（Python 3.10+，`127.0.0.1:8765`） | `desktop/src-tauri/src/main.rs`（Rust IPC `study` / `plugin_call`） | 均支持隔离目录与 `epoch` 乐观并发校验 |
| 数据库与状态 | `app/server.py`、`data/ismism.db` | `desktop/src-tauri/src/store.rs`、`desktop/profile/data/ismism.db` | 网页 `user_version = 2`；桌面 `user_version = 3`（导出迁移包自动降回 `v2` 兼容互通） |
| 翻译与插件骨架 | —（1.1 为桌面端承载） | `desktop/src-tauri/src/translate.rs`、`desktop/src/plugins/{host,translator,bilingual}.ts` | OpenAI 兼容 / Ollama 代理、`local-secrets.json` 密钥隔离、批注无损 `[data-non-source="1"]` 隔离 |
| 书目与检索 | `app/library.py` | `desktop/src-tauri/src/catalog.rs` | 内置 5 卷 + SQLite 导入书批量跨书检索 |
| 导入与 EPUB | `app/imports.py`、`app/modules/epub.js` | `desktop/src-tauri/src/import.rs`、`desktop/src/{epub,ingest}.ts` | 支持 HTML 语义分章 / Markdown / TXT / EPUB 2 & 3 / GitHub |
| PDF | `app/pdf_store.py`、`app/modules/pdf*.js` | `desktop/src-tauri/src/pdf.rs` | 共用离线 `app/public/pdfjs/`（`pdfjs-dist@5.4.624`）与 `app/modules/pdf*.js` |
| Obsidian 同步 | `app/server.py`（`sync` / `schedule.json`） | `desktop/src-tauri/src/{sync,schedule,protocol}.rs` | 桌面端额外支持 `studyreader://` 用户级协议回链 |
| 备份与迁移 | `app/server.py`（`portable` / `POST /api/import-portable`） | `desktop/src-tauri/src/{portable,recovery}.rs` | `study-portable-2` 双向整库迁移 + 崩溃恢复令牌 |
| 前端界面 | `app/reader.js`、`app/modules/*.js` | `desktop/src/*.vue`、`desktop/src/*.ts` | `app/styles/{tokens,base,layout,components,pdf}.css` 为唯一共享样式源 |

---

## 3. 数据与文件格式契约

### 3.1 SQLite 表结构（`PRAGMA user_version = 2`）

启动时自动备份旧 `v1` 库并升级至 `v2`；恢复 `v1` 快照后自动升至 `v2` 并重置 `epoch`。

| 表名 | 用途 | 备注 |
| --- | --- | --- |
| `versions` | 笔记、概念、图层、调色板、`libraryName` 的不可变版本历史流 | `seq` 主键，支持时间轴回放 |
| `files` | 已同步至 Obsidian Vault 的笔记跟踪（路径、哈希、`rev`） | 恢复或迁移导入后置 `rev = -1` |
| `generated` | 自动生成索引 Markdown 的哈希（首页、摘录、标签、待确认） | 防止覆盖手工修改 |
| `app_state` | 独立阅读资产键值表（不污染 `versions`） | 白名单 6 键见下 |
| `sync_context` | 上次生成引用区的哈希快照 | 区分系统更新与用户手改冲突 |
| `detached_notes` | 随导入书删除而留在外部 Vault 的已同步笔记 ID | 避免后续同步重复报未知 ID |
| `vault_restore` | 整库迁移切换时的恢复提交令牌 | 进程中断后下次启动据此核对恢复 |
| `books` | 导入书元数据（`meta` JSON、封面、来源、摘要） | PDF 元数据存于 `meta.pdf` |
| `chapters` | 导入书章节 / PDF 页面索引 | `ord` 维持阅读顺序 |
| `epub_images` | EPUB 按书去重后的插图资源 | 默认随迁移包导出 |
| `epub_originals` | 用户勾选留存的 EPUB 原件二进制 | 默认不随迁移包导出，需显式勾选 |
| `pdf_chunks` | PDF 原件分块二进制（单块 ≤ 1 MiB） | 始终随整库迁移包导出 |
| `pdf_positions` | PDF 上次阅读页、相对位置与视图设置 | 独立于通用滚动进度 |
| `translation_cache` | 桌面端 1.1+ 段落/选区译文离线缓存（SQLite v3） | 不随 `study-portable-2` 导出；删书/改章级联清理 |
| `plugin_storage` | 桌面端受控插件独立键值命名空间（SQLite v3） | 按 `(plugin_id, ns, key)` 隔离，不随迁移包导出 |

**`app_state` 白名单（6 键）**：`progress`、`reading_log`、`favorites`、`layer_orders`、`last_read`（`{ global, byBook }`）、`graph_layouts`。

### 3.2 迁移与偏好格式

- **整库迁移包 `study-portable-2`（ZIP）**：含 `manifest.json`、SQLite 数据库与 Vault；文件与数据上限均为 **512 MiB**、条目上限 **20,000**；导入前自动备份当前库并归档原 Vault，导入后暂停自动同步直至手动检查。
- **界面偏好 `study-preferences-2`（JSON）**：仅含本机界面偏好（8 套主题、2 种气质、排版、标签/分屏、搜索历史、书架视图与 IndexedDB 自定义字体）；兼容导入旧版 `study-preferences-1` 并将阅读资产合并进 `app_state`。

---

## 4. 接口速查

- **网页版 HTTP 路由（`app/server.py`）**：`GET /`、`/bundle.js`、`/reader.css`、`/cover/<bookId>`、`/pdfjs/*`、`/health`、`/ismism-desktop-transfer/export.html`；`POST /api`（校验 Host/Origin）；`POST /api/import-portable`（流式二进制 ZIP 上传）。
- **双端统一操作（`op`）**：
  - **读写与状态**：`load`、`save`、`state_set`、`chapters`、`search`、`poll`（桌面）/ `status`（网页）
  - **图书管理**：`repo`、`import`、`metadata`、`archive`、`update`、`upgrade`、`delete_book`、`epub_image`、`preview_epub`（网页）/ `upgrade_source`（桌面）、`catalog`（桌面）
  - **PDF**：`pdf_begin`、`pdf_append`、`pdf_cancel`、`pdf_import`、`pdf_position`、`pdf_resume`
  - **同步与协议**：`sync`、`schedule`、`protocol`（仅桌面 `studyreader://`）
  - **备份与迁移**：`list`（备份目录失效时降级返回 `pathError`）、`backup`、`verify`、`restore`、`path`、`portable`、`import_portable`
- **桌面端受限插件通道（`plugin_call`，不暴露高危核心操作）**：`translate_config_get`、`translate_config_set`（密钥仅存本机 `profile/local-secrets.json`）、`translate_batch`、`translate_cache_get`、`translate_cache_clear`、`translate_cache_stats`、`plugin_storage_get`、`plugin_storage_set`、`plugin_storage_delete`。

---

## 5. 开发、构建与验证命令

### 环境准备
```powershell
python -m pip install -r requirements.txt --target app/python_lib
npm ci
npm ci --prefix desktop
```
- **网页版**：`python app/server.py`（或双击 `启动阅读器.bat`）。
- **桌面版构建**（Node 22.12+、Rust MSVC、VS C++ 工具链、Windows SDK）：`./desktop/build.ps1`（Debug）或 `./desktop/build.ps1 -Release`（优化版）。

### 常用命令（仓库根目录）

| 命令 | 用途 |
| --- | --- |
| `npm run test:quick` | 版本与文档、PDF 离线资源、`vue-tsc`、Python 46 项与 Rust 50 项单元测试 |
| `npm test` | 完整 32 步双端回归（首用、阅读、UX、删书、恢复、EPUB/PDF 往返、百兆迁移、混合库、标签/HTML 分章） |
| `npm run benchmark:library` | 10 / 100 / 500 本混合书库冷启动、开书、检索、备份与内存基准 |
| `npm run test:epub` / `test:pdf` / `test:mixed` | 单独运行 EPUB 往返、PDF 往返、五卷+六格式混合库回归 |
| `npm run package:release` | 干净提交正式构建并输出九项白名单便携 ZIP（含 `.sha256`、`.manifest.json` 并自动验包） |
| `npm run test:release-pack` | 验证版本/MIT 许可/书目哈希、干净环境网页安装导入 Markdown 与正式打包流程 |
| `npm run release:inventory` | 生成第三方依赖与许可清单 |
| `npm run pdf:assets` | 校验（加 `-- --write` 同步）`app/public/pdfjs/` 201 个离线资源 |

### 常用测试隔离环境变量
- `ISM_HOME`、`ISM_PORT`、`ISM_TEST_PYTHON`：网页端隔离目录、端口与 Python 解释器。
- `STUDY_EXE`、`CHROME_PATH`：指定桌面可执行文件与浏览器路径。
- `STUDY_NO_SINGLE_INSTANCE=1` / `STUDY_NO_PROTOCOL_REGISTRY=1` / `STUDY_PICK_PORTABLE=<zip>`：桌面测试隔离与文件框覆写（详见 [desktop/README.md](../desktop/README.md)）。

> **文档维护约定**：新增子系统设计稿放入 `docs/specs/`；调整数据契约、接口或命令同步更新本文；发布前验收与版本签核统一维护在 [release-checklist.md](release-checklist.md)。
