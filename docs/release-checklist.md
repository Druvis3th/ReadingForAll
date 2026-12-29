# 1.0 发布前验收与发版清单

本文档是第 10 阶段的唯一活文档，汇总当前 `0.2.0` 正式候选包基线、已通过的自动化证据、剩余人工/实机待办及正式升级 `1.0.0` 步骤。

---

## 一、当前正式候选包基线（`0.2.0`）

基于干净提交 `3e3a873744658f8c99f99cceb6ca075b4879776f`（`dirty: false`，MIT 许可 + 5 卷 26 章公有领域红色经典，9 项严格白名单，版本维持 `0.2.0` 直至实机验收通过）：

- **便携 ZIP**：`StudyReader-0.2.0-win-x64-1D04D9EE6F04.zip`（`7,892,507` 字节）
- **ZIP SHA-256**：`1D04D9EE6F04318A644110810F1EB69422640AFB4E20F9B5921B18CB13567FDD`
- **`StudyReader.exe` SHA-256**：`565622A31BF326849F2466646FD377DE5B04DA99C826C0F9BD88FA9944542459`（`17,989,632` 字节）
- **严格九项白名单**：`StudyReader.exe`、`study-root`、`LICENSE`、`README.md`、`PDF.js-LICENSE`、`CHANGELOG.md`、`THIRD-PARTY.md`、`THIRD-PARTY-NOTICES.txt`、`dependencies.json`（313 项依赖零缺失，不含任何个人书库或测试数据）。

> 注：若后续在发版前提交了新改动（如 `.gitattributes` 换行修正或文档/代码更新），需在干净提交上重跑 `npm run package:release` 并更新上方校验值。

---

## 二、已完成的自动化与工程验收

| 类别 | 范围与结果 | 对应入口 / 证据 |
| --- | --- | --- |
| 全量双端回归 | **32 / 32 步全部退出 0**（Python 46/46、Rust 50/50、`vue-tsc`、首用、阅读、UX、删书、崩溃恢复、EPUB/PDF 往返、百兆迁移 107.8/122.2 MiB、标签与 HTML 语义分章） | `npm test`（报告 `full-1798469836406-15504.json`） |
| 混合格式矩阵 | 5 卷 + TXT / Markdown / HTML / EPUB 3 / 文字 PDF / 扫描 PDF 经网页→桌面→网页双向迁移与本机备份恢复，**66 次定位核对全部通过**；EPUB 2/3 原件四组矩阵通过 | `npm run test:mixed`、`npm run test:epub` |
| 数据安全演练（10.2） | 覆盖恢复后旧标签写入拒绝、锁定图层保护、删书后再导入不复活旧笔记、连续两次同步无误报、错误包/坏备份目录降级提示（含原库未受影响、恢复范围与实际目录）及恢复取消 | `desktop/tests/recovery-drill.cjs`、`app/test_books.py`、`recovery.rs` |
| 正式打包与网页隔离 | `package-release.ps1` 脏工作区拦截、九项白名单校验、篡改哈希拒绝、解压后空目录限 `PATH` 首启；网页源码在 `python -S` 无全局依赖下按 README 安装 `app/python_lib` 并导入 Markdown 通过 | `npm run test:release-pack`、`desktop/tests/verify-package.ps1` |
| 0.1 升级回退演练 | 副本 v1→v2 自动快照、同步、移走程序目录后路径自适应与回退至旧版副本通过 | `desktop/tests/release-upgrade.cjs` |
| 大书库性能复测 | 100 本网页 `1254 ms / 49.3-56.2 ms / 188 ms`、桌面 `1428 ms / 31.5-76.4 ms / 477 ms`；500 本网页 `1717 ms / 190.0-211.4 ms / 802 ms`、桌面 `2043 ms / 124.5-141.2 ms / 578 ms`，**全部达标** | `npm run benchmark:library`（报告 `benchmark-1798469060649-5692.json`） |

---

## 三、1.0 发布前剩余待办

### 1. 补充风险检查

- [ ] （可选复核）在另一台独立干净 Windows 构建机从同一干净提交复现 `npm run package:release`。
- [ ] 低内存机器与长时间连续阅读观察：重点检查大型 PDF 连续翻页内存增长，以及本机缺少 `STSong-Light` 时中文 PDF 的实际字体可读性。

### 2. 独立无开发工具 Windows 实机与无障碍验收

在未安装 Node/Python/Rust、已装 WebView2 的干净 Windows 上，将待验 ZIP 与 [verify-package.ps1](../desktop/tests/verify-package.ps1) 放入空目录先验包：

```powershell
$zip = '.\StudyReader-0.2.0-win-x64-1D04D9EE6F04.zip'
$hash = '1D04D9EE6F04318A644110810F1EB69422640AFB4E20F9B5921B18CB13567FDD'
.\verify-package.ps1 -Archive $zip -ExpectedHash $hash
```

- [ ] **验包与断网首启**：9 项校验通过；物理断网后解压至独立子目录（上级无 `data/ismism.db` 或 `vault/`），双击 `StudyReader.exe` 首启；5 卷红色经典全部可打开、离线全文检索（如搜 `革命`）正常、界面无 `主义主义` 残留。
- [ ] **旧版升级、双向迁移与回退**：旧版书库副本自动保留升级快照并打开；导入 TXT/Markdown/HTML/EPUB/PDF 核对书数、批注、收藏、附件与续读位置；跨机双向整库迁移并演练回退；移走整个目录后重启核对资料路径自适应及卸载前残留（外部备份、协议开关、WebView2）。
- [ ] **读屏软件、全键盘与高对比度/缩放**：使用 NVDA 或 Windows 讲述人配合纯键盘操作主流程（含系统文件选择器与模态恢复确认弹窗），核对朗读名称与弹窗焦点返回；测试 Windows 高对比度主题、200% 缩放与中文 PDF 字体可读性。
- [ ] **发布签核**：回填下表与 [roadmap.md](roadmap.md#10-发布判断全部通过后升至-100) 四项判断，完成第四节发版操作。

| 验收项 | 设备 / 系统 / WebView2 / 读屏版本 | 预期结果 | 实测结果与问题 | 结论 |
| --- | --- | --- | --- | --- |
| 验包与断网首启（5 卷 + 离线检索） | 待填写 | 9 项校验通过、断网打开 5 卷与检索正常 | 待填写 | 待测 |
| 旧版副本升级、迁移、移走与回退 | 待填写 | 升级快照完好、数据无丢、回退可用 | 待填写 | 待测 |
| 读屏 + 全键盘（含系统文件/确认弹窗） | 待填写 | 焦点返回准确、播报语义清晰、无键盘死锁 | 待填写 | 待测 |
| 系统高对比度 + 200% 缩放 + PDF 中文字体 | 待填写 | 无遮挡或不可辨认控件、中文 PDF 可读 | 待填写 | 待测 |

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
