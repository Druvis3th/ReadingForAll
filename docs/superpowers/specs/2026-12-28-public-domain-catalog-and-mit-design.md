# 设计方案：公有领域默认书目替换与 MIT 开源许可落地

日期：2026-12-28  
目标分支：`phase-10-release-readiness`  
关联计划：[1.0 正式发布前工作计划](../plans/phase-10-release-readiness.md)（B 节与 C/D 节前置）

## 一、背景与目标

当前仓库内置的五卷《主义主义》来自 5 个无独立 `LICENSE` 的外部 Git 子模块（`ismism-*`），无法在 1.0 正式版中合法公开分发；同时仓库根目录与各包清单尚未声明项目自身的开源协议。

本方案一次性完成两项发布阻塞项：
1. **项目开源许可**：采用 **MIT** 许可协议，在根目录落地 `LICENSE`，同步声明各包清单与正式发行包内的许可文件。
2. **正式版默认书目替换**：彻底移除 5 个无授权 `ismism-*` 子模块，改为在仓库内提供配置驱动的 **5 卷无争议公有领域马克思主义与红色经典文献（`books/`）**，两端统一从单一清单 `books/manifest.json` 加载，使开发版、网页源码版、桌面正式包与干净环境构建完全一致、开箱即用。

### 非目标与反目标
- **非目标**：本轮保持版本号为 **`0.2.0`**（不提前升至 `1.0.0`，待独立无开发工具 Windows 实机与读屏验收通过后再统一升至 `1.0.0` 并重算校验值）；不修改 SQLite `user_version = 2` 表结构、不改 `ismism.db` 文件名、不改内部默认图层作用域键 `"ismism"` 与 `indexedDB` 名称 `"ismism-font"`；不扩展 OCR / 网页剪藏插件 / 并发同步。
- **反目标**：不得引入任何存在版权或现代出版注释/汇编权争议的文本；不得破坏旧版 0.1/0.2 书库升级与旧批注安全留存；不得在正式发行包或源码仓库中残留 `ismism-*` 正文或未迁移的 `主义主义` 品牌展示。

## 二、方案比选

已向项目维护者呈现并对比三套方案：
- **方案 A（已选定）**：在仓库内新建 `books/manifest.json` 与 5 卷公有领域红色经典 HTML，双端统一读取该清单，彻底移除 `ismism-*` 子模块与外部未授权内容，保留旧库只读兼容。优点是单轨维护、干净环境免子模块初始化、首启即完整展示多卷书架与跨书批注。
- **方案 B（未采用）**：通过环境变量维持内部版（`ismism-*`）与正式版（`books/`）双书目通道。未采用原因：主仓库仍须挂载 5 个无授权子模块，测试、打包与文档维护负担翻倍。
- **方案 C（未采用）**：仅内置 1 卷精简合集。未采用原因：首启书架无法直接演示多卷系列与跨书批注体验。

## 三、公有领域默认书目清单与版权核验

所有 5 卷均选用**原作者与中文作者/译者全部逝世于 1946 年及以前（距今 80 年以上）**的经典文献，按中国《著作权法》（作者终生 + 50 年）与国际通行标准均已进入公有领域。正文通过中文维基文库（`zh.wikisource.org`）官方 MediaWiki API 拉取简体转换原文（`variant=zh-cn`），剔除维基界面噪声与现代后人注释，仅保留原始历史正文与标点，并在 `books/manifest.json` 与 `desktop/third-party/README.md` 精确记录每篇来源 URL、维基文库 `revid`、作者/译者逝世年份及 SHA-256：

| 卷次 | `slug` | 书名 | 作者 / 译者（逝世年份） | 收录篇目 / 结构 | 维基文库底本 |
| --- | --- | --- | --- | --- | --- |
| 第一卷 | `manifesto` | 共产党宣言（博古译本） | 马克思（1883）、恩格斯（1895）；博古译（1946） | 序言及正文分章（按 1949 中原新华书店重印博古译本原章节拆章） | `共產黨宣言 (博古)` |
| 第二卷 | `lidazhao` | 李大钊文选 | 李大钊（1927） | 《青春》《庶民的胜利》《Bolshevism 的胜利》《我的马克思主义观》《再论问题与主义》 | `青春 (李大釗)` 等 5 篇 |
| 第三卷 | `fangzhimin` | 方志敏文选 | 方志敏（1935） | 《我从事革命斗争的略述》《可爱的中国》《清贫》 | `我從事革命鬥爭的略述` 等 3 篇 |
| 第四卷 | `quqiubai` | 瞿秋白文选 | 瞿秋白（1935） | 《国际歌》《帝国主义侵略中国之各种方式》《中国资产阶级的发展》《实验主义与革命哲学》《中国国民革命与戴季陶主义》 | `國際歌 (瞿秋白)` 等 5 篇 |
| 第五卷 | `pengpai` | 海丰农民运动报告 | 彭湃（1929） | 1926 年《农民运动丛书》原版《海丰农民运动报告》全篇按原目分章，附《关于海丰农民运动的一封信》 | `海豐農民運動報告` 等 |

> 注：构建期提供一次性可复现脚本（例如 `scripts/build-public-domain-books.py`）负责从 `zh.wikisource.org`（合规 `User-Agent` + 节流退避）抓取并清洗为统一语义 HTML 写入 `books/*.html`，同时生成 `books/manifest.json` 中的 `revid`、`chapters` 统计与 `htmlSha256`。提交入库后，常规开发、测试、离线运行和正式打包**完全离线**，不再访问网络。

### 统一语义 HTML 契约
每个 `books/<slug>.html` 均遵循两端现有内置解析器契约（零渲染差异）：
- 顶层完整 HTML5 文档，含 `<meta charset="utf-8">`、标题及扉页公有领域说明注释；
- 每一章为 `<section id="chap-<slug>-<NN>"><h1 id="chap-<slug>-<NN>" class="chapter-title">章节标题</h1>...<p class="body-p">正文段落</p>...</section>`；
- 不含任何 `<script>`、外链资源、追踪器或未授权图片；保留历史文本中的合理小节标题 `<h2>`/`<h3>` 与引用块 `<blockquote>`。

## 四、技术架构与代码改造设计

### 1. 单一清单 `books/manifest.json`
置于仓库根目录 `books/manifest.json`，作为 Web、Desktop、打包与验证脚本的唯一事实来源：

```json
{
  "schema": 1,
  "series": "红色经典",
  "category": "马克思主义与革命文献",
  "defaultScope": "ismism",
  "legacySeriesAliases": ["ismism", "红色经典", "主义主义"],
  "books": [
    {
      "slug": "manifesto",
      "file": "books/manifesto.html",
      "name": "共产党宣言（博古译本）",
      "label": "第一卷",
      "author": "马克思、恩格斯 著；博古 译",
      "deathYear": 1946,
      "publicDomainBasis": "原著作者逝世于 1883/1895 年，译者博古逝世于 1946 年，均已超过 50/70 年进入公有领域",
      "sources": [
        { "title": "共產黨宣言 (博古)", "url": "https://zh.wikisource.org/wiki/...", "revid": 0 }
      ],
      "htmlSha256": "..."
    }
  ]
}
```

### 2. 网页端（Python + 前端 JS）
- [app/library.py](file:///F:/ReadingProject/ReadingForAll/app/library.py)：
  - 移除硬编码 `SLUGS` 与 `ismism-*` 路径查找，新增 `load_manifest(root)` 读取 `books/manifest.json`；
  - `library(root)` 返回 `(books, bodies, texts)`（每本含 `slug`, `file`, `chapters`, `name`, `label`, `series`, `category`, `order`），并以 `(manifest_mtime_ns, manifest_size, *(file, mtime_ns, size))` 作为 `lru_cache` 键；
  - 导出 `series_meta(root)` 供 `app/server.py` 获取当前内置系列名与路由别名。
- [app/server.py](file:///F:/ReadingProject/ReadingForAll/app/server.py)：
  - `page()` 直接使用 `library.library(ROOT)[0]` 里的 `series`/`category`/`order`；
  - `do_GET` 静态路由改为提供 `books/*.html`（移除 `ismism-*/*.html`）；
  - 便携迁移包导出（`op == "portable"`）改为打包 `books/manifest.json` 与 `books/*.html`；
  - 外部笔记路由 `_resolve_book_scope` 匹配 `books/manifest.json` 中的全部书名、`slug` 以及 `legacySeriesAliases`（含 `"红色经典"`、`"ismism"` 及向后兼容的 `"主义主义"`）。
- [app/modules/books.js](file:///F:/ReadingProject/ReadingForAll/app/modules/books.js) & [app/reader.js](file:///F:/ReadingProject/ReadingForAll/app/reader.js)：
  - `baseScope = "ismism"` 内部键保持不变；
  - `scopeName(scope)` 在 `scope === baseScope` 时读取 `books.find(b => !b.scope)?.series || "红色经典"`（不再硬编码 `"主义主义"`）；
  - `reader.js` 字体宽度探测样本字符串 `"主义主义 Aa 123"` / `"主义主义 ABC"` 替换为中性中文样本 `"书房正文 Aa 123"` / `"书房正文 ABC"`。

### 3. 桌面端（Catalog 构建 + Vue UI + Rust 后端）
- [desktop/catalog.mjs](file:///F:/ReadingProject/ReadingForAll/desktop/catalog.mjs)：
  - 读取 `books/manifest.json`，校验每卷文件存在且实际内容 SHA-256 与清单一致（不匹配时直接失败），按同一 `<section id="chap-...">` 规则解析并输出 `desktop/src-tauri/assets/catalog.json`（保持 `[books, bodies, texts]` 格式不变）。
- [desktop/src/Graph.vue](file:///F:/ReadingProject/ReadingForAll/desktop/src/Graph.vue) & [desktop/src/Panels.vue](file:///F:/ReadingProject/ReadingForAll/desktop/src/Panels.vue)：
  - 将 `s === 'ismism' ? '主义主义' : ...` 改为读取内置书的 `series` 字段（兜底 `"红色经典"`）。
- [desktop/src-tauri/src/sync.rs](file:///F:/ReadingProject/ReadingForAll/desktop/src-tauri/src/sync.rs)：
  - `book_title` 与 `book_catalog` 中默认系列兜底名优先取内置书的 `series`（兜底 `"红色经典"`）；
  - `resolve_book_scope` 接受 `"ismism"`、当前内置 `series`（`"红色经典"`）、所有内置书名/`slug` 以及向后兼容别名 `"主义主义"`，全部映射到内部默认 `scope = "ismism"`。

### 4. 单文件只读入口（`build.js` + `template.html`）同步迁移
- [build.js](file:///F:/ReadingProject/ReadingForAll/build.js) 改为读取 `books/manifest.json`（校验每卷 HTML 存在与 SHA-256），动态替换 `template.html` 中的系列标题与书目数据生成只读 `index.html`；
- [template.html](file:///F:/ReadingProject/ReadingForAll/template.html) 将 `<title>` 与顶部 Logo 文案改为动态占位或默认 `红色经典 · 在线书架` / `红色经典`，彻底去除硬编码 `主义主义`；
- 网页便携包导出继续保留 `template.html`（及 `books/manifest.json`、`books/*.html`），确保离线单页只读能力完整可用。

### 5. MIT 开源许可、子模块移除与打包校验
- **版本号策略**：本轮保持 `0.2.0` 不变（所有 6 处版本锁定文件均保持 `0.2.0`），待独立无开发工具 Windows 机器实机与读屏验收通过后再执行 `1.0.0` 升版与最终校验值复验。
- **MIT 许可文件**：
  - 根目录新增标准 MIT [LICENSE](file:///F:/ReadingProject/ReadingForAll/LICENSE)（版权年份 `2026`，权利人留为 `ReadingForAll Contributors` 或维护者指定名称）；
  - [package.json](file:///F:/ReadingProject/ReadingForAll/package.json)、[desktop/package.json](file:///F:/ReadingProject/ReadingForAll/desktop/package.json) 添加 `"license": "MIT"`，[desktop/src-tauri/Cargo.toml](file:///F:/ReadingProject/ReadingForAll/desktop/src-tauri/Cargo.toml) 添加 `license = "MIT"`；
  - [desktop/third-party/README.md](file:///F:/ReadingProject/ReadingForAll/desktop/third-party/README.md) 更新「内置内容」章节，列明 5 卷公有领域红色经典的作者、逝世年份、维基文库来源与公有领域依据，声明项目本体采用 MIT 协议、全部第三方组件均为兼容许可。
- **移除 `ismism-*` 子模块**：
  - 使用 `git rm` 移除 5 个 `ismism-*` 子模块目录及 `.gitmodules`，清理 `.git/modules/ismism-*` 映射，确认仓库内零《主义主义》正文残留。
- **构建与打包脚本更新**：
  - [desktop/package-release.ps1](file:///F:/ReadingProject/ReadingForAll/desktop/package-release.ps1)：
    - 移除 `git submodule status` 五卷检查，改为校验 `books/manifest.json` 完整存在、5 份 `books/*.html` 均存在且 SHA-256 与清单一致、且仓库内不存在任何 `ismism-*` 打包输入；
    - 在 ZIP 白名单中加入根目录 `LICENSE`（由 8 项扩展为 **9 项严格白名单**：`StudyReader.exe`、`study-root`、`LICENSE`、`README.md`、`PDF.js-LICENSE`、`CHANGELOG.md`、`THIRD-PARTY.md`、`THIRD-PARTY-NOTICES.txt`、`dependencies.json`）；
    - `.manifest.json` 的 `volumes` 字段记录 5 卷 `slug`、`name`、`author`、`deathYear`、`htmlFile`、`htmlSha256`、`sources`。
  - [desktop/package-internal.ps1](file:///F:/ReadingProject/ReadingForAll/desktop/package-internal.ps1)、[desktop/tests/verify-package.ps1](file:///F:/ReadingProject/ReadingForAll/desktop/tests/verify-package.ps1)、[desktop/tests/release-upgrade.cjs](file:///F:/ReadingProject/ReadingForAll/desktop/tests/release-upgrade.cjs)：同步对齐 **9 项白名单**（含 `LICENSE`）。
  - [app/check-version.cjs](file:///F:/ReadingProject/ReadingForAll/app/check-version.cjs)：`--release` 模式增加检查根目录 `LICENSE` 存在且含 MIT 文本、`package.json`/`desktop/package.json`/`Cargo.toml` 声明 `MIT`、`books/manifest.json` 有效且每卷 HTML 哈希一致。
  - [README.md](file:///F:/ReadingProject/ReadingForAll/README.md)、[desktop/README.md](file:///F:/ReadingProject/ReadingForAll/desktop/README.md)、[desktop/CHANGELOG.md](file:///F:/ReadingProject/ReadingForAll/desktop/CHANGELOG.md)、[docs/superpowers/plans/phase-10-release-candidate.md](file:///F:/ReadingProject/ReadingForAll/docs/superpowers/plans/phase-10-release-candidate.md)：移除 `git submodule update --init` 前置步骤，说明内置 5 卷公有领域红色经典与 MIT 许可。

### 6. 旧数据与旧章节 ID 兼容性
- 保持 SQLite `user_version = 2`、数据库名 `ismism.db`、内部默认作用域 `"ismism"` 与 `indexedDB` 名 `"ismism-font"` 不变；
- 旧版 0.1/0.2 书库升级打开时，原有的导入书、图层、批注、高亮、收藏、进度全部保留；原指向已下线 `ismism` 章节的旧批注不会导致启动或同步崩溃，仍保留在数据库历史与 Obsidian 知识库中供用户查阅或迁移，且若用户外部 Markdown 仍带有 `book: 主义主义` 头信息，依然可平滑映射到默认内置作用域。

### 7. 测试与验收范围更新
- 更新所有引用旧卷名/旧章 ID/子模块的测试（[app/test_books.py](file:///F:/ReadingProject/ReadingForAll/app/test_books.py)、[app/test_consistency.py](file:///F:/ReadingProject/ReadingForAll/app/test_consistency.py)、[desktop/src-tauri/src/sync.rs](file:///F:/ReadingProject/ReadingForAll/desktop/src-tauri/src/sync.rs)、[desktop/src-tauri/src/schedule.rs](file:///F:/ReadingProject/ReadingForAll/desktop/src-tauri/src/schedule.rs)、[desktop/tests/release-package.cjs](file:///F:/ReadingProject/ReadingForAll/desktop/tests/release-package.cjs)、[desktop/tests/release-upgrade.cjs](file:///F:/ReadingProject/ReadingForAll/desktop/tests/release-upgrade.cjs) 及双端 E2E 用例），优先通过动态读取 `books/manifest.json` 或目录首卷避免未来再次硬编码书名；同时验证 `node build.js` 能无错误生成不含 `主义主义` 残留的 `index.html`（不提交生成产物）；
- 全量验证：`npm run test:quick`、`npm run test:release-pack`、`npm run benchmark:library`、Release 构建与 32 步全量 `npm test` 全部退出 0；
- 最终从干净提交执行 `npm run package:release` 生成 `0.2.0` 正式候选包，并输出可直接拷往独立无开发工具 Windows 机器的验收指引与记录表（含 `verify-package.ps1` 命令、预期 SHA-256、升级回退与读屏/高对比度/200% 缩放检查项）。

## 五、交由实施阶段确认的细节
- `books/manifest.json` 中每卷具体章节数与字节大小以 `zh.wikisource.org` 实际拉取的完整公有领域页面为准；若单卷篇目过多导致 HTML 体积偏大或某篇目在维基文库未完整校对，优先选取同作者在维基文库中已完整校对的公有领域代表作并在 `books/manifest.json` 注明完整来源。
- 根目录 MIT `LICENSE` 的版权归属默认署名 `ReadingForAll Contributors`（维护者可随时要求改为个人或组织名称）。
