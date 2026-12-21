# 我的书房 · Windows 桌面预览版

双击本目录 StudyReader.exe。请将程序放在 desktop 目录，保留 compat 子目录。日常打开书架、阅读、搜索和编辑批注无需开启网页服务或安装 Node.js。桌面版使用系统 WebView2。书房名仍可在首页编辑。

## 第一次使用

- 首次运行会用 SQLite 在线备份 API 只读复制上级 data/ismism.db 及 vault 目录，校验后放在 desktop/profile。原有导入书、章节 ID、图层、注释、历史、概念引用、删除状态和书房名称一并保留。
- 复制完成后两个版本独立。桌面写入只在 desktop/profile 发生。不会自动合并两边后续的更改。请选一个版本作为日常编辑入口。
- 保留旧版“启动阅读器.bat”和书架 http://127.0.0.1:8765/#home 。需要回退时直接打开旧版。桌面首次导入的只读来源快照保存在 profile/data/backups/baseline.db。后续可在桌面设置中手动备份、校验和恢复。恢复会先备份当前版本。
- 桌面版使用独立的 profile/vault，需要在 Obsidian 打开这个目录。当前采用手动同步。请勿将两个版本的知识库目录互相覆盖。
- 原五卷在构建时打包。更新五卷后需重新构建桌面版。导入的其他书以独立数据库为准。

## 浏览器配置迁移

1. 启动网页版，在平时阅读的同一个浏览器和用户配置中打开 http://127.0.0.1:8765/ismism-desktop-transfer/export.html 。如果日常使用的是内置浏览器，请直接在该浏览器内打开。
2. 点击“导出配置”。文件包含浏览器本地保存的进度、收藏、滚动位置、标签页和分屏、图层选择、主题、阅读配置、字体、统计、图谱布局与搜索历史。只在本机下载，请妥善保管。
3. 桌面版首页点“迁移配置”，选择自己导出的 JSON，点击“导入并重载”。会覆盖同名设置，不会覆盖 SQLite。已有桌面偏好时可以先“导出桌面配置”。请勿导入第三方提供的配置。
4. 桌面端的偏好存放在独立 WebView2 本地存储。备份数据库时建议另存一份配置。

## 实现边界

- Tauri 2 本地窗口和 Rust IPC。Rust 使用 rusqlite 处理数据库、备份恢复和版本冲突，提供书目、正文与搜索。Vue 3、TypeScript、Pinia 实现桌面书架、筛选和配置迁移页面。
- 为保留原有阅读行为，正文、图层编辑、工作区和图谱仍复用 compat 中冻结的 JavaScript 组件。导书、GitHub 更新及 Markdown 同步由 Rust 通过标准输入输出按需启动 Python 3.10+ 兼容进程，不监听 HTTP 端口。Python 查找本机 Codex 环境或 PATH。
- 此版本不是安装包。暂未启用桌面自动同步、定时备份及整库迁移包。网页服务仍保留原功能。

## 开发

在 desktop 目录运行 .\build.ps1。脚本优先使用 .tools 的本地工具链；其他机器需要 Rust MSVC、Visual Studio C++ 工具链、Windows SDK、Node.js 22.12+、npm、Python 3.10+。构建时会读取上级五个原仓库。先关闭需要替换的 StudyReader.exe。
- prepare.py 生成五卷目录和阅读器兼容资源。
- src/ 是 Vue 界面与 IPC 桥，src-tauri/src/ 是 Rust 代码。Cargo.lock 和 package-lock.json 固定依赖。
- src-tauri 下运行 cargo test --locked --features custom-protocol 进行数据库隔离与事务测试。
- tests/export.cjs 和 tests/native.cjs 使用隔离浏览器配置与临时资料，不应指向正式桌面目录。
