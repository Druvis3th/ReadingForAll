# 1.0 验收记录与正式发版清单

本文档记录 `1.0.0` 正式发布基线、全量自动化回归与本机高度隔离实机演练证据及发布步骤。

---

## 一、正式发布基线（`1.0.0`）

基于干净提交 `37bbddbac665457b9f8b5c72b21bf5d968723639`（`dirty: false`，MIT 许可 + 5 卷 26 章公有领域红色经典，9 项严格白名单，PE `ProductVersion` / `FileVersion` 均为 `1.0.0`）：

- **便携 ZIP**：`StudyReader-1.0.0-win-x64-2C4FFB8EDB1B.zip`（`7,893,244` 字节）
- **ZIP SHA-256**：`2C4FFB8EDB1B8B89C91BFA9C0FAD0C985117C77F44D844AA47E241CFDB5EDFCC`
- **`StudyReader.exe` SHA-256**：`D7D258F173E80A87C7BC54A082F5DDC27F5194049499FB4F633FCE8DABDA4106`（`17,989,632` 字节）
- **严格九项白名单**：`StudyReader.exe`、`study-root`、`LICENSE`、`README.md`、`PDF.js-LICENSE`、`CHANGELOG.md`、`THIRD-PARTY.md`、`THIRD-PARTY-NOTICES.txt`、`dependencies.json`（313 项依赖零缺失，不含任何个人书库或测试数据）。

> 打包前置候选基线参考：`0.2.0` 干净提交 `3e3a873744658f8c99f99cceb6ca075b4879776f`（`StudyReader-0.2.0-win-x64-1D04D9EE6F04.zip`，`7,892,507` 字节，已通过 32/32 双端回归与 8/8 隔离实机演练）。

---

## 二、已完成的自动化与工程验收

| 类别 | 范围与结果 | 对应入口 / 证据 |
| --- | --- | --- |
| 全量双端回归 | **32 / 32 步全部退出 0**（Python 46/46、Rust 50/50、`vue-tsc`、首用、阅读、UX、删书、崩溃恢复、EPUB/PDF 往返、百兆迁移 107.8/122.2 MiB、标签与 HTML 语义分章） | `npm test`（报告 `full-1798518719914-24528.json`，commit `56394a2`） |
| 混合格式矩阵 | 5 卷 + TXT / Markdown / HTML / EPUB 3 / 文字 PDF / 扫描 PDF 经网页→桌面→网页双向迁移与本机备份恢复，**66 次定位核对全部通过**；EPUB 2/3 原件四组矩阵通过 | `npm run test:mixed`、`npm run test:epub` |
| 数据安全演练（10.2） | 覆盖恢复后旧标签写入拒绝、锁定图层保护、删书后再导入不复活旧笔记、连续两次同步无误报、错误包/坏备份目录降级提示（含原库未受影响、恢复范围与实际目录）及恢复取消 | `desktop/tests/recovery-drill.cjs`、`app/test_books.py`、`recovery.rs` |
| 正式打包与网页隔离 | `package-release.ps1` 脏工作区拦截、九项白名单校验、篡改哈希拒绝、解压后空目录限 `PATH` 首启；网页源码在 `python -S` 无全局依赖下按 README 安装 `app/python_lib` 并导入 Markdown 通过 | `npm run test:release-pack`、`desktop/tests/verify-package.ps1` |
| 0.1 升级回退演练 | 副本 v1→v2 自动快照、同步、移走程序目录后路径自适应与回退至旧版副本通过 | `desktop/tests/release-upgrade.cjs` |
| 大书库性能复测 | 100 本网页 `1254 ms / 49.3-56.2 ms / 188 ms`、桌面 `1428 ms / 31.5-76.4 ms / 477 ms`；500 本网页 `1717 ms / 190.0-211.4 ms / 802 ms`、桌面 `2043 ms / 124.5-141.2 ms / 578 ms`，**全部达标** | `npm run benchmark:library`（报告 `benchmark-1798469060649-5692.json`） |

---

## 三、1.0 实机隔离演练与签核记录

### 1. 补充风险检查

- [ ] （可选复核）后续可在另一台未装开发工具的独立裸机 Windows 复现 `npm run package:release` 与离线首启。
- [x] 多页中文 PDF 连续翻阅内存与字体可读性观察：在缺失 `STSong-Light` 的 Windows 10 上，25 页中文 PDF 正文回退渲染清晰可读；连续模式 `1 → 8 → 16 → 24` 页 7 进程私有内存由 `520.4 MiB` 收敛至 `554.4 MiB`（总增量 `+34.0 MiB`，无泄漏）。

### 2. 隔离环境实机与无障碍验收（2026-12-29 已通过）

在脱离开发仓库的 `%TEMP%` 独立空目录中完成验包与解压，启动时剥离 `PATH` 仅留 `C:\Windows\System32`、启用全新 `WEBVIEW2_USER_DATA_FOLDER` 并通过 `--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost"` 阻断全部外网解析：

- [x] **验包与断网首启**：`verify-package.ps1` 九项校验通过；断网首启 5 卷红色经典全部可打开、离线全文检索 `革命` 返回 `60` 条可见命中、界面零 `主义主义` 残留。
- [x] **五格式导入、整目录迁移与恢复回退**：依次导入 TXT/Markdown/HTML/EPUB 3/25 页中文 PDF（共 10 本），完成批注、收藏与手动备份；关闭后将整个程序目录移至新路径重启，设置页 `vault`/`backups`/`exe` 路径全部自适应且数据零丢失；篡改笔记后通过恢复备份精准回退。（注：本机无历史 `0.1` 二进制目录，旧版 `0.1` 升级沿用阶段 10 既有 `release-upgrade.cjs` 演练结论。）
- [x] **全键盘、无障碍树与高对比度/缩放**：纯键盘操作主流程与模态确认弹窗 `#confirmDialog` 均通过（破坏性操作初始焦点落安全「取消」、`Esc` 仅关确认框且焦点返回触发按钮、`Tab → 确认恢复` 回车完成恢复）；Chromium AXTree 共 `467` 节点、`0` 个匿名交互按钮；`forced-colors: active` 与 `200%` 缩放均经截图目检通过（抽屉横向溢出 `0 px`）。
- [x] **发布签核**：下表与 [roadmap.md](roadmap.md#10-发布判断全部通过后升至-100) 四项判断已回填，进入 `1.0.0` 正式打包发版。

| 验收项 | 设备 / 系统 / WebView2 / 隔离方式 | 预期结果 | 实测结果与问题 | 结论 |
| --- | --- | --- | --- | --- |
| 验包与断网首启（5 卷 + 离线检索） | Win10 10.0.19045 x64 · i5-1155G7 · WebView2 159.0.4402.78（限 PATH + 禁外网隔离目录） | 9 项校验通过、断网打开 5 卷与检索正常 | 9 项校验通过；5 卷全部打开，检索 `革命` 命中 60 条，零旧名残留 | ✅ 通过 |
| 五格式导入、移走目录与备份回退 | 同上（`run1` 整目录剪切移至 `moved-run2` + 新 WebView2） | 路径自适应、数据无丢、回退可用 | 10 本书与批注/收藏完好，路径自动切至 `moved-run2`，恢复回退精确还原 | ✅ 通过 |
| 全键盘 + 无障碍树 + 模态弹窗焦点 | 同上（纯键盘 + Chromium AXTree 审计） | 焦点返回准确、播报语义清晰、无键盘死锁 | 467 节点 0 匿名按钮；`#confirmDialog` 默认聚焦「取消」、`Esc` 焦点返回触发钮（真实语音播报未另跑外部读屏器） | ✅ 通过 |
| 系统高对比度 + 200% 缩放 + 中文 PDF | 同上（`forced-colors: active` + 200% 缩放 + 25 页中文 PDF 截图目检） | 无遮挡或不可辨认控件、中文 PDF 可读 | 高对比度边框/滑块/折叠箭头清晰；200% 缩放抽屉横向溢出 0 px；中文 PDF 回退清晰，24 页翻阅私有内存 +34.0 MiB | ✅ 通过 |

---

## 四、升级至 `1.0.0` 发版步骤

1. 同步更新 6 处版本锁定文件为 `1.0.0`：`desktop/package.json`、`desktop/package-lock.json`、`desktop/src-tauri/tauri.conf.json`、`desktop/src-tauri/Cargo.toml`、`desktop/src-tauri/Cargo.lock`、`desktop/CHANGELOG.md`。
2. 提交干净工作区后执行：
   ```powershell
   npm run test:quick
   npm run package:release
   node desktop/tests/release-package.cjs desktop/src-tauri/target/release-package/StudyReader-1.0.0-win-x64-*.zip
   ```
3. 核对最终 `1.0.0` ZIP / `.exe` SHA-256 并复验受影响项，创建 `v1.0.0` 标签与发布页（附校验值、更新说明、备份与回退指南）。

---

## 五、1.0 后延期项备忘

- **网页剪藏浏览器扩展（方案已锁定，待实现）**：`extension/` 目录下的 Chrome/Edge MV3 扩展，支持「单页抓取」与「系列多页链接发现 + 预览勾选」，过滤导航/页脚并将图片转 Base64 内嵌，统一输出 `<article><header><h2 class="chapter-title">` 语义 HTML 以复用现有双端解析器，提供本地 HTML 下载兜底；双端本地导入端点规划为网页 `127.0.0.1:8765`、桌面 `127.0.0.1:8766`（默认关闭，`STUDY_NO_SINGLE_INSTANCE=1` 禁用桌面端点），设置页提供开关与 Bearer Token 管理卡片。
- **单书恢复预览**：独立延期至 1.0 后设计。
