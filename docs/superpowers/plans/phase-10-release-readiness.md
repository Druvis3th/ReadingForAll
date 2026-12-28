# 1.0 正式发布前工作计划

核查基线为 `main@574f53a`。当前可交付的是 0.2.0 内部试装包。建议继续内部试用，暂缓公开发行。此计划延续阶段十，依据[路线图发布判断](../../roadmap.md#发布判断)和[试装记录](phase-10-validation.md)。

## 一、逐项核查

| 路线图条件 | 已有证据 | 还需关闭的缺口 |
| --- | --- | --- |
| 第一轮五项可重复 | 旧页面写回保护、跨书关联清理、脱离笔记处理已有实现及专项回归。独立检出可构建 | 为前三项关联具体用例与结果；第四项补无缓存跨机恢复；第五项把 EPUB 往返纳入统一回归，记录可分发样本的覆盖情况 |
| 五卷与五种格式全流程 | 五卷打开，TXT、Markdown、HTML 阅读批注，EPUB 与 PDF 兼容，扫描页框选、PDF 往返及整库迁移已有实测 | 缺少同一候选版本按格式核对迁移前后、恢复后数据的完整记录。真实样本目前验证到导入、打开、刷新和翻页操作 |
| 数据安全和错误恢复 | 已演练 v1 升级、备份恢复、冲突合并及进程中断恢复 | 核对失效请求、删除后关联、外部文件、迁移失败和恢复提示。复核已知异常并记录是否阻塞，不能仅凭测试数勾选 |
| 双端退出、性能、键盘、干净环境及隐私 | 10、100、500 本性能符合预算。键盘自动化与八项 ZIP 白名单通过 | 上次全量中断后分批补跑。还缺同一最终产物的完整回归、独立 Windows 实机及辅助技术人工记录 |

## 二、下一步开发顺序

### A. 先补回归，开发可立即开始

1. [x] **首个开发任务**。参照 [PDF 往返用例](../../../desktop/tests/pdf-roundtrip.cjs)，新增 `desktop/tests/epub-roundtrip.cjs`，复用 [EPUB 用例](../../../desktop/tests/epub-compat.cjs) 和两端的导入导出开关。接入 [统一回归](../../../app/regression.cjs)。网页到桌面、桌面到网页各测默认不带原件和显式携带原件，核对原件有无及摘要、目录、插图、脚注、检索、批注和续读。仅用合成样本，失败时清理临时包。
2. [x] 建立同一隔离库的格式验收表。逐项登记五卷和 TXT、Markdown、HTML、EPUB、PDF 的打开、检索、批注定位、双向迁移、备份恢复结果。扫描页用框选区域代替文字检索。已有证据能复用的标注测试路径，缺项补用例。
3. [x] 统一记录提交、程序版本及哈希、系统、运行时、用例、退出码和脱敏失败摘要。确保指定 `STUDY_EXE` 不存在时直接失败，避免其他构建代跑。分离每次改动的 `npm run test:quick`、定期 `npm test` 和 `npm run benchmark:library`。发布前检查一次从头到尾退出 0，保留首次失败和修复后结果。
4. [x] 复测恢复后旧标签页写入、锁定图层、删除后再导入、连续两次同步、错误包与恢复取消。核对未受影响书籍、批注、链接和外部文件，确认失败提示给出恢复范围与备份位置。出现静默覆盖、不可恢复丢失或错误关联即暂停发布。

### B. 并行确认分发范围，决定候选包内容

- [x] 项目维护者确认正式版不使用原《主义主义》五卷，改为内置 5 卷无争议公有领域马克思主义与红色经典文献（原作者与中文作者/译者均逝世于 1946 年及以前，中文维基文库溯源并登记 `revid` 与 SHA-256）；同步确定项目采用 **MIT 开源许可**（根目录 [LICENSE](../../../LICENSE) 及各包清单），并复核 [第三方声明](../../../desktop/third-party/README.md)、字体、WASM 与九项打包白名单。
- [x] 已彻底移除 5 个 `ismism-*` 子模块与 `.gitmodules`，双端目录加载（[library.py](../../../app/library.py)、[catalog.mjs](../../../desktop/catalog.mjs)）、[build.js](../../../build.js)/[template.html](../../../template.html)、外部路由与全部测试均切换至 `books/manifest.json`，保留旧库只读与历史别名兼容，并完成 32 步全量回归与性能复测（见第八节）。

### C. 生成可复验的正式候选包

- [ ] 从同一干净提交构建。当前试装程序基于 `12dfd8e`，第二批打包材料随后才合入。准备独立正式打包入口，保留内部包命令；检查历史产物不能混入，构建失败必须终止。核对 npm、Cargo、锁文件、Tauri、PE 版本、文件名、更新记录和用户说明。
- [ ] 按[构建步骤](phase-10-release-candidate.md)在干净 Windows 构建机复现，记录五卷来源和依赖。核验最终 ZIP 的清单、摘要、版本和隐私。网页源码按 README 在无全局依赖环境安装并导入 Markdown。用同一包完成 A 的发布回归和升级演练。
- [ ] 对照既有性能预算复测。低内存机器和长时间阅读作为补充风险检查，重点观察大型 PDF、连续翻页、内存增长和缺少 STSong-Light 时的中文字体显示。

### D. 实机验收和发布决策

- [ ] 在另一台无开发工具、已装 WebView2 的 Windows 上按[实机清单](phase-10-validation.md#独立-windows-机器待验收)验包、断网首启、离线阅读和检索。从旧版副本升级，跨机双向迁移并回退，逐项核对书数、批注、收藏、附件、续读位置和目录移走后的数据去向。
- [ ] 实际读屏软件、系统文件选择器和恢复确认框全键盘操作；检查高对比度、浏览器菜单 200% 缩放、焦点返回和播报。记录设备、操作、预期、实际及复测结果。
- [ ] 维护者复核四项发布判断和分发依据。确认最终 1.0.0 版本与验收包一致，变更程序或包内容后重新计算摘要并复验受影响项。通过后再创建版本标签和发布页，附校验值、更新说明、备份与回退指南。

## 三、范围控制

本轮不扩展 OCR、固定版式 EPUB、移动端、书目导出或多端并发同步。若发现新数据安全问题，优先处理并补回归。阶段 10.1 已完成回归与格式验收；后续在 `961b8ed`–`96f0616` 合入双端标签页、HTML 语义分章与右侧边栏视觉优化（网页剪藏插件作为第 3 项延期，设计见下文）；阶段 10.2 已完成第 4 项数据安全复核及完整 32 步 Release 回归（见第六节），尚未正式发布。

## 四、阶段 10.1 验收记录

本轮基于 `ba0a780` 的工作区，Windows 10.0.19045、Node 22.18.0、Python 3.12.14，桌面 Release 0.2.0 的 SHA-256 为 `99F734B15EC43BD6680BB90597609F57B431EE694A00A3FF98880B82EB9E94C2`。本轮使用现有构建，正式候选包仍需独立验收。

| 对象 | 打开 | 检索 | 批注定位 | 网页→桌面 | 桌面→网页 | 本机备份恢复 |
| --- | --- | --- | --- | --- | --- | --- |
| 内置卷 1–5（每卷各一章） | 通过 | 通过 | 通过 | 通过 | 通过 | 通过 |
| TXT | 通过 | 通过 | 通过 | 通过 | 通过 | 通过 |
| Markdown | 通过 | 通过 | 通过 | 通过 | 通过 | 通过 |
| HTML | 通过 | 通过 | 通过 | 通过 | 通过 | 通过 |
| EPUB 3 | 通过 | 通过 | 通过 | 通过 | 通过 | 通过 |
| 文字 PDF | 通过 | 通过 | 通过 | 通过 | 通过 | 通过 |
| 扫描 PDF | 通过 | 无文字层 | 框选通过 | 通过 | 通过 | 通过 |

执行 `npm run test:mixed` 或直接运行 [mixed.cjs](../../../desktop/tests/mixed.cjs)。以[阅读用例](../../../desktop/tests/reading.cjs)为基础，在网页临时库中为五卷逐卷创建批注，再导入六本合成书。由网页导出到桌面，再由桌面导出到全新的网页库。每一站都创建并校验本机数据库备份，清空收藏，再恢复 11 项收藏。每站恢复前后均逐个核对书数、批注 ID、正文、章节、检索命中与标记位置。纯扫描 PDF 比对框选坐标与实际显示的区域。合计 66 次定位核对。EPUB 2 在单独的双向迁移矩阵中覆盖，未单列为混合库的本地恢复样本。

### 运行与取证

在仓库根目录运行，完整回归和基准测试应通过 `STUDY_EXE` 指定同一 Release 可执行文件。测试使用临时目录，报告写入本地 `test-results/<模式>-<时间戳>-<进程号>.json`，不纳入 Git。报告保留 HEAD、工作区是否有改动、项目版本、程序 SHA-256、系统、运行时、各步骤耗时和退出码。失败摘要仅含用例和错误码，原始日志另行本地保管。中断时尚未写入的最终退出码为 null，不能算通过。

- 改动后执行 `npm run test:quick`。本轮直接运行等价的 `node app/regression.cjs --quick`，退出 0，版本、PDF 资源、类型检查、Python 44 项及 Rust 50 项通过。指定不存在的 `STUDY_EXE` 时，统一入口、state 和 phase2 均退出 2。
- 专项执行 `npm run test:epub`。首次退出 1，检查脚本仅识别网页包数据库路径。补充桌面包路径识别后，运行等价的 `node desktop/tests/epub-roundtrip.cjs`，四组全部通过，退出 0，临时包已清理。每组源库只为 EPUB 3 留存原件，分别验证默认不携带及显式携带时 ZIP 内数据库与目标库的原件归属、数量和 SHA-256。两本书均检查续读至第二章、目录、插图、批注锚点、脚注往返和搜索命中。
- 定期执行 `npm test` 和 `npm run benchmark:library`，本轮分别使用等价入口 `node app/regression.cjs` 和 `node app/regression.cjs --benchmark`。正式发布前需用最终产物一次完整跑通。

### 本轮完整回归

- Windows PE 文件版本与产品版本均为 0.2.0，Rust 1.100.1。完整回归从头连续执行 31 步，退出 0。快速检查单独退出 0。原始报告分别为 `full-1798425689219-5880.json`、`quick-1798425799926-29824.json`。指定不存在的程序时，`quick-1798425798734-40276.json` 退出 2，未运行任何用例。
- 混合库额外比对跨书批注链接。恢复后，从旧网页标签和带有旧版本号的桌面请求尝试清空收藏，两端均拒绝写入。另有大包测试通过，网页到桌面 111.6 MiB，桌面到网页 139.7 MiB。
- [删除与同步](../../../app/test_books.py)的 `test_delete_sync_and_stale_writes` 覆盖锁定层、关联清理、旧请求、连续两次同步、外部文件及恢复。双端 [故障演练](../../../desktop/tests/recovery-drill.cjs) 检查损坏数据库、错误 ZIP、取消恢复和备份目录故障。10.2 仍需人工核对失败提示、恢复范围及实际备份位置。
- [PDF 用例](../../../desktop/tests/pdf-compat.cjs) 在删除后主动读取无效分块并断言失败，网页出现两次 HTTP 400。桌面 PDF 导入刷新时记录一次 IPC 回退与找不到回调的警告，后续批注、分页及恢复通过，尚未确定回调警告根因。缺少 STSong-Light 的字体提示仍在，需实机检查外观。

### 性能记录

首次直接执行基准脚本，退出 0。500 本组与其他测试并行，网页检索中位数 / P95 为 684.5 / 1062.6 ms，备份 2325 ms。桌面书架 6563 ms，检索 P95 为 910.6 ms。上述值超出[路线图](../../roadmap.md)预算，脚本退出 0 只代表功能断言通过。以下单独复测使用同一 Release，每组 20 次，检索取四组查询中最大的中位数和 P95，时间单位为毫秒。

| 轮次 | 端 | 书数 | 书架 | 检索中位 / P95 | 备份 | 对照预算 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | 网页 | 10 | 2572 | 49.3 / 58.6 | 31 | 参考 |
| 1 | 桌面 | 10 | 1773 | 17.1 / 20.2 | 24 | 参考 |
| 1 | 网页 | 100 | 1245 | 131 / 181.9 | 346 | 通过 |
| 1 | 桌面 | 100 | 4197 | 74.9 / 99 | 833 | 书架超标、备份超标 |
| 1 | 网页 | 500 | 4279 | 433.1 / 505.7 | 1682 | 书架超标、备份超标 |
| 1 | 桌面 | 500 | 3448 | 303.4 / 719.4 | 1600 | 通过 |
| 2 | 网页 | 10 | 1658 | 38.8 / 47.8 | 29 | 参考 |
| 2 | 桌面 | 10 | 3030 | 19.6 / 25.3 | 25 | 参考 |
| 2 | 网页 | 100 | 1476 | 95.9 / 115.2 | 196 | 通过 |
| 2 | 桌面 | 100 | 1631 | 59.2 / 75.3 | 216 | 通过 |
| 2 | 网页 | 500 | 1832 | 356.7 / 387.8 | 883 | 通过 |
| 2 | 桌面 | 500 | 2576 | 306.7 / 429.3 | 879 | 通过 |

两次独立运行均退出 0，报告依次为 `benchmark-1798426269117-17184.json`、`benchmark-1798426485960-13228.json`。首轮桌面 100 本、网页 500 本的书架与备份超标，第二轮全部达到 100、500 本预算。两次均未修改程序。每轮书架与备份各测一次，波动原因待查，正式候选包应在参考机重复验证。

## 五、阶段 10.1 后体验与导入修复（`961b8ed`）

在 `phase-10-release-readiness` 分支按顺序完成前两项功能偏差修复并提交至 `961b8ed`，第 3 项（网页剪藏插件）已完成方案对齐但暂缓实施：

1. **双端标签页浏览器化改造**：常规点击章节在当前活动标签页原地替换，不再无节制新开标签；已固定标签页受保护，改为在其右侧新开标签；标签栏右侧新增 `+` 按钮（默认复制当前页），支持 `Ctrl/Meta`+点击与中键新开标签，允许同章多开并按标签实例独立记录滚动位置；悬停/聚焦时再展示辅助操作以精简视觉噪音，同时保持 `work.tabs` / `work.pins` 向后兼容镜像（涉及 `app/reader.js`、`app/modules/{books,navigation}.js`、`desktop/src/{study.ts,Workspace.vue,Pane.vue}`、`app/styles/layout.css`）。
2. **双端 HTML 语义分章与内嵌图保留**：优先按顶层 `<article>` / `<section class="chapter*">` 分章，过滤 `<aside>` / `<nav>` / `<footer>` / `#search-empty` / `.brand-title` 等噪声节点，剥离章节开头重复标题并保留正文内 `<h2>` / `<h3>` 层级；安全保留内嵌 `data:image/(png|jpeg|jpg|gif|webp);base64,...`（单图上限 3 MiB、整书上限 40 MiB），普通 HTML 保留保守兜底；双端导入表单新增 `singleChapter` 单章导入开关（涉及 `app/imports.py`、`app/modules/books.js`、`desktop/src/{ingest.ts,BookForm.vue}`）。

### 验证与内部构建结果

- **快速与单元测试**：`node app/regression.cjs --quick`（报告 `quick-1798441418474-11716.json`，退出 0，Node v24.22.3 / Python 3.12.14 / Rust 1.100.1，版本 `0.2.0`、PDF 离线资源、`vue-tsc` 零错误、Python 45 项（含新增 `test_html_semantic_chapter_splitting`）及 Rust 50 项通过；注：报告内 `commit` 记录为执行时工作区基线 `b064993` + `dirty: true`，随后原样提交为 `961b8ed`）。
- **端到端与专项回归**：网页端 `smoke`、`features`、`interaction`、`test_state_web`、`books` 全部通过；新增 [tabs-and-html.cjs](../../../desktop/tests/tabs-and-html.cjs) 覆盖原地跳转、固定保护、`+` 复制、`Ctrl`+点击新开、关闭标签、HTML 语义分章/内嵌图保留及 `singleChapter` 开关，并已接入 [统一回归](../../../app/regression.cjs)（全量增至 32 步）。
- **真实样本双端对照**：使用外部样本 `agentic-engineering-patterns-zh.html`（未入库）验证，网页端与桌面端 `ingest.ts` 输出完全一致：共 **20 章**（1 篇导言 + 19 个 `<article>` 章节）、保留 **5 张**内嵌图/GIF、开头重复标题已剥离；勾选 `singleChapter` 后正确合并为 **1 章**。
- **尚未重跑项**：完整 32 步 `npm test` 尚未针对 `961b8ed` 新生成的 Release 可执行文件从头重跑，正式验收前需以 `STUDY_EXE` 指向该构建完整执行一次。
- **重新构建的 0.2.0 内部试装包（基于 `961b8ed`）**：
  - `desktop/StudyReader.exe`（与 `desktop/src-tauri/target/release/study-desktop.exe` 一致）：SHA-256 `6D6538D20FC3BA2CA1304F6EF84EFF72F457C910145D424915D326D460AB5C9F`
  - `StudyReader-0.2.0-internal-847FB8FFA7E4.zip`（15,490,219 字节，313 项依赖 / 6 个 vendor 文件，八项白名单与许可校验通过）：SHA-256 `847FB8FFA7E452928B11A712128AB6E6F930150ECEBACE8C82E0C9EC6EE60AA2`

### 延期项：第 3 项网页剪藏插件（方案已锁定，待实现）

- **形态**：`extension/` 目录下的 Chrome/Edge MV3 扩展，支持「单页抓取」与「系列多页链接发现 + 预览勾选列表」，仅提取正文并过滤无关导航/页脚，图片转 Base64 内嵌，统一输出 `<article><header><h2 class="chapter-title">` 语义 HTML 以直接复用上述双端解析器；同时提供本地 HTML 下载兜底。
- **双端本地导入端点**：网页端 `127.0.0.1:8765`、桌面端 `127.0.0.1:8766`（设置 `STUDY_NO_SINGLE_INSTANCE=1` 时禁用桌面端点），默认关闭；设置页提供开关、端口与 Bearer Token 的生成/复制/重置卡片。
- **剩余发布前事项**：A.4（10.2 数据安全人工复核）、B（五卷与第三方授权确认）、C（干净环境正式候选包构建）及 D（独立 Windows 与辅助技术验收）仍保持未完成状态。

### 后续体验打磨（`a62a014`、`89c154b` 及侧栏视觉统一）

在 `964f6b0` 之后陆续完成以下双端界面打磨（不改 SQLite schema、接口或 `work.tabs` 格式）：

1. **标签页等宽与压缩及 `@layer` 宽度修复（`a62a014` / `89c154b`）**：[layout.css](../../../app/styles/layout.css) 与 [components.css](../../../app/styles/components.css) 将 `.tabs > div` / `.inlineTabs > div` 改为 `flex: 0 1 196px; min-width: 72px; max-width: 196px`（数量过多时统一压缩至 `72px`），并将标签按钮覆写迁入 `@layer components` 修正 `.tool` 宽度覆盖问题（常态标题 `<a>` `163px`，悬停 `125px`）。
2. **`+` 按钮右端常驻可见（`a62a014`）**：保留现有 `.inlineTabs > div` / `.tabs > div` DOM 结构，将 `.addTab` 改为 `position: sticky; inset-inline-end: 0` 并配所属容器不透明底色与左侧微阴影，标签少时紧贴末个标签，溢出时停靠最右端不滑出视野。
3. **右侧边栏展示文章高亮与去重时间入口（`a62a014`）**：双端「本页 / 本章」面板（[reader.js](../../../app/reader.js)、[Workspace.vue](../../../desktop/src/Workspace.vue)）改为同时展示注释与纯高亮，按原文 `start` 升序排列；新增 `全部 / 注释 / 高亮` 筛选（默认 `全部`）；网页端 `refreshMarks` 始终刷新 `.annotations` 即时同步；移除「图层」面板内重复的 `时间` 按钮，统一保留顶部 `时间轴`。
4. **右侧边栏视觉统一与图层面板去臃肿（本次提交）**：
   - **吸顶分区与低噪音工具条**：[layout.css](../../../app/styles/layout.css) 将 `.desk aside.annotations` 改为固定头部 + `.sidebarBody` 独立滚动；[components.css](../../../app/styles/components.css)（`@layer components` 内）采用 `.modesSeg` 分段切换（`本章 / 图层`）+ 右侧幽灵 `时间轴` 按钮（带 `History` 图标）以及紧凑 `.sidebarHeader`（`--ui` 600 单行标题、无边框轻筛选条 `全部 / 注释 / 高亮` 与 `:not(.active)` 修正后的高亮态、右侧图层名、`tabular-nums`）。
   - **极简扁平卡片**：`.annotations .card` 与 `.inkCard` 统一为 `1px solid var(--border-subtle)`、零左色条、零阴影，顶部统一为 `7px` 彩色圆点 + 右侧 `shortDate()` 短时间（`title` 保留完整时间）；高亮卡去除重复「定位」按钮（整卡点击即定位）和 `blockquote` 盒中盒，仅保留 `转为注释` 与 `删除` 两个无边框轻按钮；注释卡保留 `<h3>` 与既有文案并收拢为幽灵按钮，Web 端将「局部图谱」合并入底部同一操作栏（涉及 [Note.vue](../../../desktop/src/Note.vue)、[study.ts](../../../desktop/src/study.ts)、[reader.js](../../../app/reader.js)）。
   - **图层面板与菜单收紧**：Desktop 端将原本 3 行内联 `.actions.chip` 绿框药丸菜单改为 `.layerRowWrap` 内的右对齐竖排浮层下拉菜单（保留 `.layerRows .actions.chip` 类名兼容 `desktop/tests/phase2.cjs`，并补外部点击关闭）；收紧 `.layerCard`（`32px` 高、柔和选中边框）与 `.layerOptions`（三列 `grid` 对齐、底部 `独显 / 锁定 / 删除` 改为轻文字按钮），同步为 [experience.js](../../../app/modules/experience.js) 补 `.layerHint`。

- **本轮验证**：
  - `vue-tsc --noEmit` 与桌面 `vite build`：通过（0 错误）。
  - 网页端 [tabs-and-html.cjs](../../../desktop/tests/tabs-and-html.cjs)（含标签等宽、`titleW >= 140`、14 标签溢出与 `+` 常驻可见、单「时间轴」入口、高亮即时显示/筛选/转注释/删除、`inkCard` 仅 `["转为注释", "删除"]`、`1px` 左边框、零阴影与筛选选中态高亮）、`smoke.cjs`、`interaction.cjs`：全部退出 0。
  - Playwright 截图已核验浅色 `editorial`（本章/图层收起态/菜单展开态）、暗色 `workspace`（Linear Midnight）及纯黑白 `E-Ink` 四种状态。
- **最新内部试装包（0.2.0，基于本次侧栏优化构建）**：
  - `desktop/StudyReader.exe`（与 `desktop/src-tauri/target/release/study-desktop.exe` 一致）：SHA-256 `D1820A43E3B35B56BDE270657DA2180801CDAABFCB5085E8F14B464968351E91`
  - `StudyReader-0.2.0-internal-1D179BE60E4D.zip`（15,493,563 字节，313 项依赖 / 6 个 vendor 文件，无缺失声明或协议文件）：SHA-256 `1D179BE60E4DDDDEA9B1469D40A6E8D874A32416E6FE646F2DE436C7B931AB44`
  - 前序已被替代的构建记录：`89c154b`（`385BB383...` / `StudyReader-0.2.0-internal-1A6A985CD095.zip`）、`a62a014`（`92B89D6F...` / `StudyReader-0.2.0-internal-78584E3D6AA9.zip`）。
- **待办提醒**：阶段 10.2 数据安全复核与完整 32 步回归见第六节；B / C / D 发布前事项仍按上表推进。

## 六、阶段 10.2 数据安全复核与完整 32 步回归

在 `phase-10-release-readiness@96f0616` 基础上推进 A.4 数据安全复核，并在 Windows 10.0.26300（x64）、Node `v24.14.0`、Python `3.14.0`、Rust `1.100.1` 环境下完成全量 32 步 Release 回归：

### 复核发现与修复

1. **双端失败提示补齐恢复范围与实际备份目录**：[server.py](../../../app/server.py) 的 `_raise_recovery_error` / `_backup_listing` 与桌面端 [recovery.rs](../../../desktop/src-tauri/src/recovery.rs)（`format_error_with_dir` / `list_backups`）、[main.rs](../../../desktop/src-tauri/src/main.rs)、[portable.rs](../../../desktop/src-tauri/src/portable.rs)、[store.rs](../../../desktop/src-tauri/src/store.rs)、[import.rs](../../../desktop/src-tauri/src/import.rs) 统一补齐失败提示中的**恢复范围**（数据库快照仅替换数据库并保留当前知识库文件 / 整库迁移包替换数据库和知识库并在导入前自动备份二者 / 删除前需在备份目录生成整库快照，恢复备份会回滚整个书库）及**当前备份目录实际路径**；同步修复桌面端默认备份路径在 Windows 上混用正斜杠（`data/backups` → `data\backups`），并补充删除前备份失败的错误包装（保留 `原书库未受影响` 与 `删除未执行` 提示）。
2. **双端 10.2 端到端数据安全演练**：扩展 [recovery-drill.cjs](../../../desktop/tests/recovery-drill.cjs)（及 [test_books.py](../../../app/test_books.py)、[recovery.rs](../../../desktop/src-tauri/src/recovery.rs) 单测），在网页端与桌面端逐项实测并核对 A.4 全部六类场景，未发现静默覆盖、不可恢复丢失或错误关联：
   - **恢复后旧标签页写入**：恢复删前快照后，旧网页标签页与旧桌面 `epoch` 发起的 `state_set`、`save`、`sync`、`delete_book` 全部被拒绝，未受影响书籍、批注、链接与收藏保持完整。
   - **锁定图层**：阻止写入锁定图层、阻止删除本书锁定图层、阻止删除被他书锁定图层关联的图书；外部修改锁定图层笔记正文后同步仅报告锁定问题，不覆盖数据库并保留外部文件。
   - **删除后再导入**：删书 A 后未受影响书 B 的正文、批注与非 A 链接完好，指向 A 的跨书链接以 `rev + 1` 清理，A 的外部 Markdown 文件字节级保留；重新导入同源书 A 获得新书 ID，不复活旧笔记或产生错误关联；恢复删前快照完整找回书 A、A 笔记及 B 指向 A 的原链接。
   - **连续两次同步**：删书后连续两次同步均为 0 issues / 0 conflicts、第二次 `changed === 0` 且脱离文件原样保留；放入真正陌生的 `ism-id` 文件仍触发未知笔记提示。
   - **错误包与坏备份目录**：损坏 `.db` 校验/恢复、损坏 `.zip`（备份目录与上传）导入、知识库内非法路径、不可用备份目录降级、删除时备份目录失败均提示 `原书库未受影响`、恢复范围与实际备份目录路径，原库与上次校验记录完好。
   - **恢复取消**：取消数据库恢复与取消迁移包导入后，备份目录文件列表、`epoch`、收藏与知识库文件均未变化。
3. **修复 PDF 工具栏换行触发框选竞态**：首轮 32 步回归（报告 `full-1798460810751-16052.json`）在第 19 步 `desktop/tests/pdf-roundtrip.cjs` 桌面端第 2 页框选时超时。根因为切换至无文字层第 2 页后 `.pdfBar` 显示提示换行触发 `ResizeObserver`，120 ms 后重绘销毁 `.pdfSurface` 与点击「框选笔记」后的鼠标按下竞态。在 [pdf-view.js](../../../app/modules/pdf-view.js) 中改为：非 `fit` / 非连续模式下仅工具栏或高度变化时原地更新 `visibleHeight`，同时在 `boxing` 框选激活期间延迟 `resize()` 至退出框选后执行。

### 完整 32 步回归结果（修复后）

- **Release 可执行文件**：`desktop/src-tauri/target/release/study-desktop.exe`（0.2.0，零编译警告），SHA-256 `4025AC60A7154B521FDA27F3420CD9A9A1EA4C543CA6E37C34C795504C9F7714`
- **完整回归报告**：`test-results/full-1798461640374-40948.json`（保留首次失败报告 `full-1798460810751-16052.json` 供追溯）
- **结果**：**32 / 32 步全部退出 0**（总耗时约 9 分 42 秒），覆盖版本与 PDF 离线资源、`vue-tsc`、Python 45 项、Rust 50 项、双端首用/阅读/键盘与显示/删除/故障恢复与 10.2 数据安全演练、双端进程中断恢复、EPUB 与 PDF 双向往返、百兆双向整库迁移（网页→桌面 111.7 MiB / 桌面→网页 139.7 MiB）、混合库 66 项核对及标签页/HTML 语义分章回归。
- **剩余发布前事项**：B（五卷内容授权与第三方声明确认）、C（独立干净提交与干净构建机复验、低内存/长时/缺字体补充检查）、D（无开发工具 Windows 实机与辅助技术人工验收）。

## 七、阶段 10.3 正式打包入口、干净环境网页验证与性能复测

在阶段 10.2 基础上补齐 C 节所需的正式发布打包工具链与自动化验证（仍保持版本 `0.2.0`，待提交后可在干净构建环境直接复现正式候选包）：

### 工程实现

1. **独立正式打包入口 [package-release.ps1](../../../desktop/package-release.ps1)**（`npm run package:release`），完整保留原有内部试装脚本 [package-internal.ps1](../../../desktop/package-internal.ps1)：
   - 默认强制要求 Git 工作区干净且五卷子模块全部已初始化、无未提交或冲突状态（仅显式传 `-AllowDirty` 允许本地预演）；记录 `HEAD` 提交、五卷子模块提交与 HTML SHA-256。
   - 清理独立输出目录 `desktop/src-tauri/target/release-package/staging` 并在默认构建模式先删除旧 `study-desktop.exe` 再调用 [build.ps1](../../../desktop/build.ps1) `-Release`（同时修复 `build.ps1` 退出后未还原工作目录的问题），确保任何构建失败都立即终止、绝不混入历史产物；`-SkipBuild` 模式亦校验 `.exe` 不早于版本清单与 `catalog.json`。
   - 扩展 [check-version.cjs](../../../app/check-version.cjs) 支持 `--release` / `--exe` / `--root`，校验 `desktop/package.json`、`package-lock.json`、`tauri.conf.json`、`Cargo.toml`、`Cargo.lock`、`CHANGELOG.md` 当前版本标题与条目、`desktop/README.md` / 根 `README.md` 关键引导、`desktop/third-party/README.md` 及 EXE 的 PE `ProductVersion` / `FileVersion`。
   - 扩展 [release-inventory.cjs](../../../app/release-inventory.cjs) 支持 `--channel release --out <staging>`，生成正式公告头（不再标记 `Internal review only`）且保持缺失声明或文本即退出 1。
   - 严格按八项白名单生成 `StudyReader-<version>-win-x64-<shortHash>.zip`、`.sha256` 与无 BOM 的 `.manifest.json`（置于 ZIP 外以免污染白名单），并自动调用 [verify-package.ps1](../../../desktop/tests/verify-package.ps1) 完成最终包校验；`package-release.ps1` 与 `verify-package.ps1` 均改用 `.NET` `SHA256` 原生计算，规避跨 PowerShell 5.1/7 的 `Get-FileHash` 模块路径问题，并在 `verify-package.ps1` 增加条目名唯一性断言。
2. **自动化验证 [release-package.cjs](../../../desktop/tests/release-package.cjs)**（`npm run test:release-pack`）：
   - 覆盖 `check-version.cjs --release` 正向与三类反向用例（版本不匹配、`CHANGELOG.md` 缺当前版本、`desktop/README.md` 缺回退说明）。
   - **干净环境网页源码验证**：仅复制 Git 跟踪网页运行文件、`requirements.txt` 与五卷 HTML 至隔离临时目录，在 `python -S`（禁用全部全局与用户 `site-packages`）下先确认未安装依赖时准确报 `缺少 Markdown 解析依赖`，再按根 `README.md` 执行 `python -m pip install -r requirements.txt --target app/python_lib`，验证 `mistune` 仅从 `app/python_lib` 加载；以 `python -S` 启动服务，验证五卷 386 章加载、导入合成 Markdown 拆分为 2 章且正确渲染 `<strong>`/`<em>`、全文检索命中及保存批注。
   - 覆盖正式打包脚本脏工作区拦截、正式 ZIP 命名（无 `internal`）、`.sha256`/`.manifest.json`/八项白名单/正式许可头/无隐私泄漏、`verify-package.ps1` 通过与篡改哈希拒绝，以及解压至空父目录后限 `PATH` 断网首启五卷与 SQLite v2 完整性检查。

### 性能预算复测（Release `4025AC60...`）

在无并发测试干扰下执行 `npm run benchmark:library`（报告 `test-results/benchmark-1798463368530-12248.json`，退出 0，每组 20 次，检索取四组查询最大中位数 / P95，时间单位毫秒，内存单位 MiB）：

| 端 | 书数 | 书架 | 开书 P95 | 检索中位 / P95 | 备份 | 校验 | 峰值私有内存 | 对照 1.0 预算 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 网页 | 10 | 2690 | 58 | 40.5 / 50.0 | 50 | 34 | 508 | 参考 |
| 桌面 | 10 | 1775 | 122 | 12.7 / 16.1 | 28 | 11 | 639 | 参考 |
| 网页 | 100 | 1702 | 126 | 81.3 / 106.4 | 228 | 66 | 629 | 全部达标 |
| 桌面 | 100 | 1718 | 192 | 45.3 / 56.9 | 154 | 47 | 894 | 全部达标 |
| 网页 | 500 | 2268 | 326 | 228.1 / 307.0 | 876 | 236 | 1081 | 全部达标 |
| 桌面 | 500 | 2135 | 232 | 161.3 / 227.3 | 699 | 186 | 1663 | 全部达标 |

- **尚未关闭的 C / D 项**：
  - C：在另一台独立干净构建环境复现同一提交（可选复核）以及低内存、长时间连续翻页、缺少 `STSong-Light` 时的视觉人工检查。
  - D：在独立无开发工具 Windows 机器上按[实机验收清单](phase-10-validation.md#独立-windows-机器待验收)完成 `StudyReader-0.2.0-win-x64-EAEF61DF1EF6.zip` 验包、断网首启、升级回退、实际读屏/高对比度/200% 缩放人工核验；通过后升至 `1.0.0` 并重算最终校验值发布。

## 八、阶段 10.4 MIT 许可与公有领域五卷替换及正式候选包（`960964e`）

依据[设计方案](../specs/2026-12-28-public-domain-catalog-and-mit-design.md)完成项目开源许可落地、内置默认书目无争议替换与干净提交正式候选包构建（版本号按计划保持 `0.2.0`，待 D 节实机验收通过后再升至 `1.0.0`）：

### 变更摘要

1. **MIT 开源许可落地**：新增根目录 [LICENSE](../../../LICENSE)（`2026 ReadingForAll Contributors`），同步在 `package.json`、`desktop/package.json`、`desktop/src-tauri/Cargo.toml` 声明 `MIT`，并更新 [desktop/third-party/README.md](../../../desktop/third-party/README.md)；正式包、内部包、[verify-package.ps1](../../../desktop/tests/verify-package.ps1) 与 [release-upgrade.cjs](../../../desktop/tests/release-upgrade.cjs) 统一对齐为 **9 项严格白名单**（新增 `LICENSE`）。
2. **移除 `ismism-*` 子模块并切换 5 卷公有领域红色经典（`books/`）**：
   - 通过 [build-public-domain-books.py](../../../scripts/build-public-domain-books.py) 从 `zh.wikisource.org` 拉取并清洗 5 卷（共 26 章、约 466 KB，全部原作者与中文作者/译者逝世于 1946 年及以前，已去除维基文库许可模板残留并将《共产党宣言》开篇引论独立成章），登记每篇 `revid`、URL、逝世年份与 `htmlSha256` 至 [books/manifest.json](../../../books/manifest.json)：
     - 第一卷《共产党宣言（博古译本）》（9 章，含《共产党宣言（引论）》，`75CCD075095F...`）
     - 第二卷《李大钊文选》（5 章，`418FE5739841...`）
     - 第三卷《方志敏文选》（2 章，`762AC7A4E524...`）
     - 第四卷《瞿秋白文选》（5 章，`6FD35051E955...`）
     - 第五卷《海丰农民运动报告》（5 章，`3D1679CC5314...`）
   - 删除 5 个 `ismism-*` 子模块与 `.gitmodules`，开发与干净环境不再需要 `git submodule update --init`。
   - 双端目录加载（[library.py](../../../app/library.py)、[catalog.mjs](../../../desktop/catalog.mjs)）、前端界面系列展示（[books.js](../../../app/modules/books.js)、[Graph.vue](../../../desktop/src/Graph.vue)、[Panels.vue](../../../desktop/src/Panels.vue)）、外部路由（[server.py](../../../app/server.py)、[sync.rs](../../../desktop/src-tauri/src/sync.rs)）及单文件导出（[build.js](../../../build.js)、[template.html](../../../template.html)）全部切换至 `books/manifest.json`（系列名 `红色经典`），保留 SQLite `user_version = 2`、`ismism.db`、内部默认作用域 `ismism` 与旧 `book: 主义主义` 外部路由兼容。

### 验证与干净提交正式候选包证据

- **完整 32 步回归**：`test-results/full-1798469836406-15504.json`（**32 / 32 步退出 0**，含 Python 46/46、Rust 50/50、双端首用/阅读/UX/删书/10.2 数据安全/崩溃恢复、EPUB/PDF 往返、百兆双向迁移 107.8 MiB / 122.2 MiB、混合库 66 项核对、标签页与 HTML 分章）。
- **性能基准复测**：`test-results/benchmark-1798469060649-5692.json`（退出 0，每组 20 次）— 100 本网页 `1254 ms / 49.3-56.2 ms / 188 ms`、桌面 `1428 ms / 31.5-76.4 ms / 477 ms`；500 本网页 `1717 ms / 190.0-211.4 ms / 802 ms`、桌面 `2043 ms / 124.5-141.2 ms / 578 ms`，**全部达标**。
- **干净提交正式候选包（`960964efa1f19214d4676da4e56241f7840ffb54`，`dirty: false`）**：
  - 归档文件：`desktop/src-tauri/target/release-package/StudyReader-0.2.0-win-x64-EAEF61DF1EF6.zip`（7,889,089 字节）
  - ZIP SHA-256：`EAEF61DF1EF609979E3D15C82996815B11EB944504A9D472E984D0ED8B6C72F1`
  - `StudyReader.exe` SHA-256：`F1186091B5696DBE6742119516777EB3C100E90C9BBCDF1E5A515312BAA5EB49`（17,984,512 字节）
  - 随附文件：`.zip.sha256`、`.zip.manifest.json`（9 项白名单、313 项依赖零缺失、`verify-package.ps1` 与 `node desktop/tests/release-package.cjs <ZIP>` 均退出 0）。
