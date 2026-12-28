# 第三方组件与内容来源

本包限内部试装。程序包含五卷正文，公开分发前须核对并留存正文及素材的授权依据。以下清单不代替授权。

## 组件及许可文本

随包的 `dependencies.json` 按组件列出名称、版本、许可声明和文本文件名。对应原文收录于 `THIRD-PARTY-NOTICES.txt`，内容相同的文本合并列出各自来源。范围包括桌面 npm 非开发依赖、Cargo 普通依赖树、PDF.js 及离线字体、字符映射、WASM 相关声明，以及网页版静态库清单。部分工具、宏和网页组件仅用于构建或网页端。

桌面界面使用 Vue、Pinia、Lucide、Markdown-it、DOMPurify、vis-network 等组件，Windows 端使用 Tauri 和系统 WebView2，数据库由 rusqlite 访问。PDF.js 的主许可证另见 `PDF.js-LICENSE`。网页静态文件按摘要列于 `vendor` 字段。

## 补充许可来源

网页端 Python 依赖 [Mistune 3.3.4](https://pypi.org/project/mistune/3.3.4/) 的 BSD-3-Clause 文本取自该版本 wheel 的 dist-info/licenses/LICENSE，列于清单的 python 字段。

以下版本的 Cargo 包根目录未附独立文本。上游提交取自各包的 `.cargo_vcs_info.json`。

- alloc-stdlib 0.3.0 的 [BSD-3-Clause 原文](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE)。
- webview2-com 与 webview2-com-sys 0.39.1 的 [MIT 原文](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE)，与 [webview2-com-macros 0.8.1](https://github.com/wravery/webview2-rs/blob/dffa41a8a46d3f5565eefbff2de57d38d399f158/LICENSE) 的许可文本相同。
- [selectors 0.41.0 源码](https://github.com/servo/stylo/tree/34d25f741765a0bdb894f8271852e633299352d8/selectors) 的 lib.rs 声明使用 MPL 2.0。随附的 MPL 2.0 通用文本取自同许可的 cssparser 0.38.0。

Rust 组件的对应源码可按清单版本在 [crates.io](https://crates.io/) 获取，例如 [cssparser](https://crates.io/crates/cssparser/0.38.0)、[cssparser-macros](https://crates.io/crates/cssparser-macros/0.7.1)、[selectors](https://crates.io/crates/selectors/0.41.0)、[dtoa-short](https://crates.io/crates/dtoa-short/0.3.5) 和 [option-ext](https://crates.io/crates/option-ext/0.2.0)。

## 内置内容

五卷来自仓库 `.gitmodules` 中的 ismism-realism、ismism-metaphysics、ismism-idealism、ismism-praxis、ismism-modernity。包内只编入生成目录及阅读内容，用户导入的图书、书库、知识库和测试样本不属于发行内容。
