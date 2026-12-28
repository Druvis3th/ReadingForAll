# 第 10 阶段 · 1.0 发布候选

从 `main` 的 `2dcbe62` 开始。当前程序版本仍为 `0.2.0`，本阶段第一批产物只供内部试装，不上传发行页。

第二批已从独立检出构建，完成双端真实样本和旧版升级回退演练。最新包、实测数据和未关闭项目见[试装验收记录](phase-10-validation.md)。

## 构建及检查

在独立 Windows 工作目录检出指定提交及子模块。按[开发环境要求](../../../desktop/README.md#开发与验证)安装工具，确认 Node、Python、Cargo 可用。在根目录运行下列命令，每步检查退出码，失败时停止。

```powershell
git submodule update --init --recursive
git submodule status
python -m pip install -r requirements.txt --target app/python_lib
npm ci
npm ci --prefix desktop
npm run test:quick
./desktop/build.ps1 -Release
npm run release:inventory
./desktop/package-internal.ps1
```

| 频率 | 内容 | 证据 |
| --- | --- | --- |
| 每次改动 | `npm run test:quick` 检查版本、离线资源、类型和两端单元测试 | 保存退出码、失败用例和本次工具版本 |
| 定期 | 在独立副本构建调试版后运行 `npm test`，另跑 `npm run benchmark:library` | 双端界面、恢复、百兆迁移与大书库测量结果。逐项确认每个测试实际使用的二进制 |
| 发布前 | 干净机器构建、无开发工具机器离线试装、旧版升级与回退、真实书籍与系统无障碍复核 | 记录提交、系统、CPU、内存、WebView2、发行包 SHA-256 和人工结论 |

保留失败日志前清理用户名、绝对路径和书库内容。使用隔离样本，不归档用户书库。网页版保留源码与五卷目录，安装 Python 3.10+ 后双击根目录的 `启动阅读器.bat`，保留服务窗口并打开 `http://127.0.0.1:8765/`。网页服务不在桌面试装包内。

## 内部试装包

Release 构建只写入 Cargo 目标目录，不替换正在使用的桌面程序。打包前核对 npm 与 Rust 的清单、锁文件、Tauri 配置及 EXE 产品和文件版本。输出目录为 `desktop/src-tauri/target/internal/`。

- 第二批 ZIP 限定为 `StudyReader.exe`、`study-root`、`README.md`、`PDF.js-LICENSE`、`CHANGELOG.md`、`THIRD-PARTY.md`、`THIRD-PARTY-NOTICES.txt` 和 `dependencies.json`。打包后逐项比较 SHA-256，另存 ZIP 校验值。
- 清单列出桌面非开发 npm 依赖、PDF.js、Cargo 普通依赖树、网页 Python 依赖和 vendor 文件摘要。打包脚本按版本收集许可原文，缺少文本时失败。清单可能包含构建用宏和未进入产物的包。详见[第三方来源](../../../desktop/third-party/README.md)和[更新记录](../../../desktop/CHANGELOG.md)。
- 试装前检查父目录，避免误复制旧数据库和知识库。旧程序与原数据保持配对，升级、恢复和回退均在副本中演练。详见[内部试装与回退](../../../desktop/README.md#内部试装与回退)。

## 第一批记录

开发机为 Windows 10 19045，Node 22.18.0、Python 3.12.14、Rust 1.100.1。版本一致性及模拟不匹配拦截通过。PDF.js 5.4.624 的 201 个离线文件、Vue 类型检查、44 项 Python 测试及 50 项 Rust 测试通过。清单记录了 253 项 Cargo、59 项桌面 npm、1 项 PDF.js 和 6 个网页 vendor 文件。

开发机 Release 优化构建通过。内部包 `StudyReader-0.2.0-internal-303575DEAB8B.zip` 的 SHA-256 为 `303575DEAB8B1C10E49C7135091E01426D01EBF640BAD20BF5D2C9E3138AB988`。四个条目逐项校验通过。解压后将 `STUDY_EXE` 指向其中的程序，设置 `STUDY_TEST_GUIDE=1`，运行 `node desktop/tests/native.cjs`，通过隔离书库首次使用引导和键盘焦点测试。该测试会复制程序和仓库中的标记文件到临时目录，尚未覆盖完整发布包的直接运行与升级。

本机五卷可生成 386 章，但 `git submodule status` 显示五个子模块未初始化。干净检出后必须重新核对各子模块提交及生成目录。发布前仍需整理完整第三方声明、更新记录、干净环境构建证据和回退演练结果，按[路线图发布判断](../../roadmap.md#发布判断)逐项确认。
