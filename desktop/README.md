# ReadingForAll Windows 桌面版

## 内部试装与回退

文件名含 `internal` 的 ZIP 仅供本地验证。解压至独立空目录，确认上一级没有 `data/ismism.db` 或 `vault/`，以免首次启动自动复制现有资料。双击解压目录中的 `StudyReader.exe`，保留旁边的 `study-root`。试装书库保存在程序旁的 `profile/`，WebView2 界面偏好还可能位于系统用户目录。

升级演练前关闭程序，另存旧程序、`study-root` 和完整的 `profile/`，并导出整库迁移包和界面配置。只在副本上试装。回退前先保存试装期间的新数据，退出试装版，再从旧程序和对应的旧资料副本启动。不要让旧版直接打开已升级的数据库。

在 `desktop` 目录双击 `StudyReader.exe`。运行需要 Windows 和 WebView2，桌面版直接读取本机书库。保留同目录的 `study-root` 文件。构建时会把原五卷编入程序，更新这些正文后需重新构建。后来导入的图书存放于书库数据库。

## 书库与旧版本兼容

- 桌面版使用 `desktop/profile/data/ismism.db` 和 `desktop/profile/vault/`。首次启动且桌面资料库为空时，程序通过 SQLite 备份接口复制上级 `data/ismism.db` 和 `vault/`，校验后建立独立书库。后续分别编辑网页版和桌面版会形成两份独立的数据。
- 打开旧版 SQLite v1 资料库时会保留升级前快照并迁移到 v2。原章节 ID、导入书、图层、注释、高亮、版本历史及书房名称随资料库保留。旧版浏览器或 WebView2 本地保存的阅读进度、时长、收藏、续读位置、图谱布局和图层顺序会在各自环境首次打开时合并到 SQLite。
- 如果旧阅读资产只存在于浏览器，先用原来的浏览器用户配置打开原网址，等待升级完成后再生成整库迁移包。也可以导入此前保存的 `study-preferences-1` JSON，其中的旧阅读资产会合并到当前数据库。

## 双向迁移和外观配置

1. 在源端手动同步并处理冲突。从「设置与备份 → 整库迁移与配置」点「生成迁移包」，取得备份目录下的 ZIP。
2. 在目标端进入同一设置区。桌面版点「选择迁移包导入」并选 ZIP，网页版点「导入迁移包（上传 ZIP）」。两端使用 `study-portable-2` 格式。请直接选 ZIP 文件。
3. 确认后，程序校验迁移包，备份目标端当前数据库并归档当前 Obsidian 知识库，再替换目标书库。导入完成后自动同步暂停，检查两端数据后在目标端手动同步一次。目标端的定时任务设置和备份目录仍使用本机原有的设置。
4. 要带走主题、字体、排版和标签页布局，另外导出界面配置 JSON，再在目标端导入。桌面版可从设置页点「界面与字体配置 JSON」，或从书架上的「迁移配置」进入。网页版可直接在设置中操作，也可从原浏览器打开 `http://127.0.0.1:8765/ismism-desktop-transfer/export.html` 导出。

整库迁移包包含导入书籍及其正文、书房名称、注释、图层、阅读状态和 Obsidian 知识库。界面配置 JSON 使用 `study-preferences-2` 格式，包含自定义字体等本机偏好。导入新版配置 JSON 会应用同名界面设置，数据库中的阅读状态继续保留。两种文件都可能包含个人信息，请保存在可信位置。

## 同步、备份与外观

- 在 Obsidian 打开 `desktop/profile/vault/`。桌面版支持手动同步、自动同步和差异处理。启用「章节位置链接」后，桌面导出的 `studyreader://` 链接可返回阅读位置。
- 「设置与备份」中可调整自动同步间隔、自动备份和备份目录。程序运行期间检查每日、每周和每月备份周期。默认数据库快照目录为 `desktop/profile/data/backups/`。数据库恢复前会保存当前快照，知识库的归档和替换属于整库迁移流程。设置页显示大小和最近手动校验记录。请在知识库以外选择备份目录，更换目录前会用新路径试建快照。
- 整库导入会先完成暂存库的校验和升级，保留原数据库和知识库，再切换目录并提交数据库。进程中断后会在下次启动核对提交记录。若提示目录被占用，请关闭占用程序，保留 `profile/data/vault-restore.pending` 和 `profile/vault-previous-*` 后重启。上次未完成的导入目录可能保留为 `vault-interrupted-*`，请先检查再决定是否清理。
- 双端共享八套配色和「人文书房」「效率工作台」两种界面气质，两者可以搭配。阅读区支持左右或上下分屏，书架支持网格及列表，`Ctrl+K` 打开命令与全局检索。

## PDF 阅读和验证

PDF.js、Worker、字符映射、字体、WASM 和许可证位于 `app/public/pdfjs/`。Vite 构建时复制这些资源，运行时无需从网络下载。阅读逻辑在 `app/modules/pdf*.js`，本地存储与备份校验在 `src-tauri/src/pdf.rs`。PDF 原件随整库包迁移，与 EPUB 原件选项独立。旧客户端无法显示 PDF 原版，请先升级双端。

从仓库根目录执行 `npm ci`，构建桌面端后运行 `npm run test:pdf`。该命令会检查离线资源、在独立临时库运行双端交互，并完成网页到桌面再返回网页的迁移。测试使用自制样本，`tests/fixtures/protected.pdf` 为只有一张空白页的加密测试文件，只用于验证导入器拒绝需要密码的文件。性能测试命令和测量范围见 [PDF 验收记录](../docs/superpowers/specs/pdf-reading-and-import-design.md)。

## 开发与验证

在仓库根目录和 `desktop` 分别执行 `npm ci` 后，可从根目录运行 `npm run test:quick`。执行 `./desktop/build.ps1 -Release` 生成优化版，再执行 `./desktop/package-internal.ps1` 在 `desktop/src-tauri/target/internal/` 下生成带校验文件的内部 ZIP。保留开发目录中已有的 `StudyReader.exe`。正式候选包请从干净 Git 提交运行 `npm run package:release`（即 `./desktop/package-release.ps1`，在 `desktop/src-tauri/target/release-package/` 下生成不带 `internal` 的九项白名单 ZIP（含 MIT `LICENSE`）、`.sha256` 与 `.manifest.json`，并自动执行 `verify-package.ps1`）；可运行 `npm run test:release-pack` 校验版本文档、MIT 许可、内置公有领域书目哈希、干净环境网页安装导入 Markdown 及正式打包流程。构建和打包命令均在失败时终止，避免误用旧产物。

开发环境需要 Node.js 22.12+、npm、Rust MSVC、Visual Studio C++ 工具链及 Windows SDK。网页版和网页版回归另外需要 Python 3.10+。内置 5 卷公有领域红色经典已随仓库 `books/` 目录提供，无需拉取外部子模块；进入 `desktop` 运行 `./build.ps1` 即可通过 `catalog.mjs` 生成书目目录、检查 Vue 类型、构建前端，并输出桌面程序。`src/` 是 Vue 3 / TypeScript 界面，`src-tauri/src/` 实现 Rust 后端。双端样式位于仓库根目录的 `app/styles/`。

- 在仓库根目录运行 `python -m unittest discover -s app -p "test_*.py"`。网页版回归入口为 `app/smoke.cjs`、`app/features.cjs`、`app/interaction.cjs`、`app/books.cjs`、`app/test_state_web.cjs` 和 `app/test_phase2_web.cjs`。
- 在 `desktop/src-tauri` 运行 `cargo test --locked --features custom-protocol`。在仓库根目录通过 `node` 运行 `desktop/tests/export.cjs`、`desktop/tests/native.cjs`、`desktop/tests/state.cjs` 和 `desktop/tests/phase2.cjs` 验证导出助手、桌面阅读与备份、旧阅读状态迁移和界面操作。
- 从仓库根目录运行 `node desktop/tests/portable.cjs` 可验证真实双向迁移。测试会建立临时书库及独立浏览器和 WebView2 配置，生成双向均超过 100 MiB 的真实 ZIP，核对注释历史、阅读状态、图书、附件校验值和单独导入的界面配置。需要 `playwright-core` 可被 Node.js 找到、Chrome 或 Edge 以及已构建的桌面程序。可用 `ISM_TEST_PYTHON`、`CHROME_PATH` 和 `STUDY_EXE` 指定测试程序路径。
- 桌面端测试隔离环境变量：`STUDY_NO_SINGLE_INSTANCE=1` 跳过单实例监听与 `HKCU` 注册表读写（在内存中模拟协议状态）；`STUDY_NO_PROTOCOL_REGISTRY=1` 保留单实例唤起测试但跳过修改宿主机 `HKCU` 注册表；`STUDY_PICK_PORTABLE=<zip路径>` 覆盖原生文件选择框返回值，便于自动化测试导入迁移包。
