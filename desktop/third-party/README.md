# 开源许可、第三方组件与内置内容来源

ReadingForAll 项目本体采用 **MIT 开源许可协议**（全文见随包 `LICENSE`）。全部第三方依赖均为宽松许可或文件级弱传染 MPL-2.0（已附许可原文与源码获取地址），与 MIT 协议完全兼容。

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

## 内置公有领域内容（红色经典五卷）

内置默认书目位于仓库 `books/` 目录，由 `books/manifest.json` 统一登记出处与 SHA-256 校验值。全部 5 卷所收作品的原作者及中文作者/译者均逝世于 1946 年及以前（距今超过 80 年），按中国《著作权法》及国际通行期限均已无争议进入公有领域；正文源自中文维基文库（`zh.wikisource.org`）对应历史底本，不附带现代出版社受保护注释：

1. **第一卷《共产党宣言（博古译本）》**（`books/manifesto.html`）：卡尔·马克思（1883）、弗里德里希·恩格斯（1895）著，博古（秦邦宪，1946）译，依据 1949 年中原新华书店再版博古译本（维基文库 `共產黨宣言 (博古)`）。
2. **第二卷《李大钊文选》**（`books/lidazhao.html`）：李大钊（1927）著，收录《青春》《庶民的胜利》《Bolshevism 的胜利》《我的马克思主义观》《再论问题与主义》（1916–1919 年原刊原文）。
3. **第三卷《方志敏文选》**（`books/fangzhimin.html`）：方志敏（1935）著，收录《可爱的中国》《清贫》。
4. **第四卷《瞿秋白文选》**（`books/quqiubai.html`）：瞿秋白（1935）著，收录《国际歌（中文译词）》《帝国主义侵略中国之各种方式》《中国资产阶级的发展》《实验主义与革命哲学》《中国国民革命与戴季陶主义》（1923–1925 年原文）。
5. **第五卷《海丰农民运动报告》**（`books/pengpai.html`）：彭湃（1929）著，收录 1926 年《农民运动丛书》原版《海丰农民运动报告》及《关于海丰农民运动的一封信》（原版 1926 年印本第三章即自“（三）粮业维持会之压迫农民”起排，且维基文库底本对原印墨损字保留为“□”）。

包内仅编入上述内置公有领域目录与阅读正文，用户导入的图书、书库、知识库和测试样本不属于发行内容。
