# ReadingForAll
本地阅读、批注与整理工具，采用 MIT 开源许可（见 [LICENSE](LICENSE)），提供网页版和 Windows 桌面版，内置 5 卷公有领域马克思主义与红色经典书目（`books/`）。

## 首次运行网页版

使用 Python 3.10 或更高版本，在仓库根目录运行以下命令。依赖安装到项目内，生成网页版迁移包时会一并打包，解压后可离线使用。

```powershell
python -m pip install -r requirements.txt --target app/python_lib
python app/server.py
```

以后可直接运行根目录下的 `启动阅读器.bat`。请勿把私人书库、备份或测试数据放入 `app/python_lib`。

## PDF 阅读

网页端和 Windows 桌面端均可离线导入单个本地 PDF。支持书签、页内跳转、连续滚动、缩放、旋转、页内续读、文字检索、跨页高亮和区域笔记。单文件上限 64 MiB、4,000 页。扫描页可框选，暂不提供 OCR。整库迁移始终包含 PDF 原件。详见[使用说明](使用说明.md#导入和阅读-pdf)。

## 开发与验证

完成[桌面版构建](desktop/README.md)后，在仓库根目录运行 `npm ci` 安装锁定的测试依赖，再运行 `npm test`，依次执行单元测试、删除、EPUB 和 PDF 兼容测试、双端界面回归和大包迁移。使用临时书库。需要 Chrome、WebView2 和足够的临时磁盘空间。可通过 `ISM_TEST_PYTHON` 指定解释器，通过 `STUDY_EXE` 指定已构建的桌面程序。

运行 `npm run benchmark:library` 可测量 10、100 和 500 本混合书库的启动、开书、检索、备份和内存占用。此命令会生成独立临时样本。

单独验证 PDF 可运行 `npm run test:pdf`。`npm run pdf:assets` 会按根目录锁定的 `pdfjs-dist` 版本刷新两端共用的离线资源。更新该依赖时请同时提交 `package-lock.json` 和 `app/public/pdfjs` 的变更。

## 文档

- [开发文档总览与索引（架构、契约、接口、测试速查）](docs/README.md)
- [使用说明](使用说明.md)
- [项目差距、下一步与 1.0 验收计划](docs/roadmap.md)
- [桌面端构建与测试](desktop/README.md)
- [第 1–5 阶段开发方案：双端能力对齐、假功能清零与界面升级](docs/superpowers/specs/2026-12-21-web-desktop-parity-and-fixes-design.md)
- [第 6 阶段开发方案：EPUB 导入与阅读体验](docs/superpowers/specs/epub-reading-and-import-design.md)
- [第 7 阶段 PDF 导入、阅读与验收](docs/superpowers/specs/pdf-reading-and-import-design.md)
