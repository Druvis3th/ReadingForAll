# 翻译、中英文对照与受控插件骨架规格（1.0 后规划）

本文档定义 `ReadingForAll`（StudyReader）在 `1.0.0` 发布之后的 **1.1 / 1.2 阶段**扩展架构，涵盖：

1. **方案 1**：划词 / 选段即时翻译（全格式，含 PDF）与一键转注释。
2. **方案 2**：单书段内双语对照（HTML / Markdown / TXT / EPUB），支持离线缓存与三态切换。
3. **受控插件骨架**：以翻译功能作为“1 号内置插件”先行落地内部扩展边界，后续按需开放受控外部插件（L1 本地协议扩展 + L2 沙箱 JS 扩展）。

> **发布边界**：本规格明确不阻塞 `1.0.0` 发版；未启用翻译或插件时，软件仍保持 100% 离线零外联与轻量便携定位。

---

## 1. 范围与非目标（Non-Goals）

### 纳入范围
- **划词 / 选段即时翻译**：复用阅读区选词浮层 `#pop`，支持全格式（内置五卷、HTML、Markdown、TXT、EPUB、PDF 文本层），可选一键将译文存为当前图层注释。
- **单书段内双语对照**：针对结构化文本（HTML / Markdown / TXT / EPUB），在原文段落下方按需懒加载译文块，本地 SQLite 持久化缓存，支持 `原文 / 双语 / 译文` 三态切换。
- **BYOK 与本地离线引擎**：默认通过 OpenAI 兼容协议同时支持主流云端大模型与本地 `Ollama` / `LM Studio`；预留传统翻译 API 与轻量离线词典适配位。
- **受控插件骨架**：统一前后端扩展接口、权限白名单、DOM 隔离与独立存储命名空间，以桌面版为主承载。

### 明确非目标
- **不做双书自动对齐（Bitext Alignment）**：不自动对齐用户分别导入的“英文原书 + 中文译本”（译本普遍存在拆段、合段与译者注差异，对齐复杂度与维护成本过高）。
- **不做 PDF 原版画布行间插入**：PDF 为 Canvas 渲染原版页面 + 透明文本层，不强行改写原版版面；PDF 仅支持划词翻译及后续可选的右侧栏单页文本对照。
- **不做 Obsidian 式全开放主窗口插件**：禁止第三方脚本直接操作 `<article>` 原始 DOM、直接调用高危 `study` IPC（如删库/恢复）或直写核心 SQLite 表，避免破坏批注锚点与 `epoch` 数据安全承诺。
- **不内置大体积神经网络权重**：不将几百 MiB–数 GiB 的本地翻译模型打入便携包，保持桌面端轻量化（当前约 18 MiB 级）。
- **不强求纯静态网页版完整支持**：纯静态网页受浏览器 CORS 与无本地目录限制；插件加载器仅限桌面版，网页版仅在使用本地 Python 服务代理时可复用同类后端翻译能力。

---

## 2. 批注定位无损隔离机制（核心技术红线）

### 2.1 现有风险
当前桌面端 [Pane.vue](../../desktop/src/Pane.vue) 与 [marks.ts](../../desktop/src/marks.ts) 对非 PDF 正文采用**整章纯文本字符偏移**定位批注：
- 渲染后以 `raw = root.textContent || ''` 作为整章基准文本；
- 划词与 `paint()` 通过 `TreeWalker(root, NodeFilter.SHOW_TEXT)` 计算 `start`、`prefix`、`suffix`。

若直接往 `<article>` 中插入译文节点而不做遍历过滤，`root.textContent` 会混入译文字符，导致既有批注大面积偏移失效，且双语模式下新建的批注在切回单语后无法定位。

### 2.2 硬性隔离规范
1. **统一非原文标记**：所有由翻译或插件挂载进阅读区的附加块，必须由主程序统一包裹并打上固定属性 `data-non-source="1"`（例如 `<aside class="trBlock" data-non-source="1" data-para-hash="...">`）。
2. **统一原文遍历原语**：在 [marks.ts](../../desktop/src/marks.ts) 中新增并强制全局复用以下原语，禁止阅读/批注路径直接读 `article.textContent`：
   - `sourceTextWalker(root)`：使用 `document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, filter)`；遇到带 `data-non-source="1"` 的元素节点返回 `NodeFilter.FILTER_REJECT`（整棵子树直接跳过），其他元素返回 `NodeFilter.FILTER_SKIP`，文本节点返回 `NodeFilter.FILTER_ACCEPT`。
   - `sourceTextOf(root)`：仅拼接 `sourceTextWalker(root)` 产出的文本节点，保证单语/双语/译文三态下 `raw` **字节级完全一致**。
   - `sourceOffsetOf(root, container, offset)`：计算选区起止点在纯原文流中的精确偏移，取代 `pre.toString().length`。
3. **选区交互约束**：
   - 选区完全落在 `[data-non-source="1"]` 内：仅允许系统复制，不触发高亮/划线浮层；
   - 选区横跨原文与译文块：自动裁剪至原文边界或提示仅在原文上划线，避免产生非法锚点；
   - `译文` 模式下不销毁原文 DOM（仅做视觉弱化或紧凑折叠），确保批注定位、搜索跳转与历史回放始终有效。

---

## 3. 受控插件骨架设计（Dogfooding）

采用“**先内核固化接口、再按需开放外部加载**”的两阶段策略，直接以内置翻译功能作为 1 号插件验证全部扩展点，避免早期过度设计。

### 3.1 前端扩展注册表（`desktop/src/plugins/host.ts`）

第一阶段暴露 4 个极简、强类型的受控扩展点，不绑定 Vue 内部组件实例：

```ts
export interface SelectionContext {
  chapterId: string
  bookSlug: string
  quote: string
  anchor: Anchor
  isPdf: boolean
}

export interface SelectionAction {
  id: string
  label: string
  title?: string
  icon?: string
  /** 返回轻量结果卡片内容，或触发受控命令；不允许直接改写 DOM */
  run(ctx: SelectionContext, api: PluginHostApi): Promise<SelectionCardResult | void>
}

export interface BlockDecorator {
  id: string
  /** 仅返回纯文本或受控结构，由主程序 DOMPurify 清洗并包裹 data-non-source="1" */
  render(para: { chapterId: string; index: number; hash: string; text: string }): Promise<{
    text: string
    meta?: string
    state?: 'ready' | 'loading' | 'error'
  } | null>
}

export interface TranslatorProvider {
  id: string
  name: string
  translateBatch(req: {
    items: { hash: string; text: string }[]
    sourceLang: string
    targetLang: string
    contextTitle?: string
    glossary?: string
    signal?: AbortSignal
  }): Promise<{ hash: string; translated: string; model?: string }[]>
}

export interface ExporterPlugin {
  id: string
  name: string
  ext: string
  exportChapter(payload: ExportPayload): Promise<string | Uint8Array>
}
```

### 3.2 后端权限收口与安全围栏

[main.rs](../../desktop/src-tauri/src/main.rs) 的核心 `study` JSON-RPC 命令集含删书、恢复、整库导入等高危操作，**严禁直接暴露给外部插件**。插件后端通道单独收口为受限命令组：

| 受控能力 | 权限标识 | 说明与限制 |
| --- | --- | --- |
| 读取选区 / 当前章原文 | `read:selection` / `read:chapter` | 只读，不可遍历整库未打开文件 |
| 写入批注（草稿或注释） | `write:note` | 经主程序校验只读回放、图层锁定与 `epoch` 后写入，不可删改他人图层 |
| 插件独立存储 | `storage:own` | 仅可读写本插件 `plugin_id` 命名空间下的 `plugin_storage` 行 |
| 代理 HTTP 请求 | `net:<host>` | 经 Rust `reqwest` 代理，强制校验主机白名单、超时（默认 30 s）与响应体大小上限（默认 2 MiB），**不放宽前端 CSP** |

### 3.3 外部插件加载路线（1.2 按需启用）

待 1.1 内部接口稳定且有社区扩展需求后，开放两类外部接入方式（仅桌面版）：

1. **L1 本地协议扩展（最低门槛、语言无关）**：
   - 用户在设置中登记本地端点（`http://127.0.0.1:<port>` + 可选 Bearer Token），通过极简 JSON-RPC 接入翻译引擎、离线词典、OCR、Anki 制卡或本地 RAG 服务；
   - 进程天然隔离，社区可用 Python / Go / Rust / Node 编写，零前端构建负担。
2. **L2 沙箱 JS 插件（`profile/plugins/<id>/`）**：
   - 目录包含 `manifest.json`（声明 `id`、`name`、`version`、`apiVersion`、`permissions`、`entry`）与构建产物；
   - 纯逻辑插件（翻译/词典/导出/选词动作）运行于 **Web Worker 沙箱**，通过结构化 `postMessage` 调用 `PluginHostApi`；
   - 自定义侧栏视图运行于 `sandbox="allow-scripts"` 隔离 `<iframe>`，仅注入 `tokens.css` 主题变量，严禁访问主窗口与 Tauri IPC；
   - 用户首次启用插件时以清晰清单确认其声明权限，默认全部关闭。

---

## 4. 翻译功能详细设计

### 4.1 方案 1：划词 / 选段即时翻译（全格式，含 PDF）
- **触发入口**：[Pane.vue](../../desktop/src/Pane.vue) `#pop` 选词浮层新增「翻译」按钮（不占用已有 `1–6`、`Delete`、`Escape` 快捷键）。
- **交互卡片**：在 `#pop` 内或紧邻浮层展开轻量结果区，包含：
  - 译文文本（加载中态 + 失败重试提示）
  - 来源标识（如 `DeepSeek / 本地 Ollama · 已缓存`）
  - 动作：`复制译文`、`存为注释`、`重新翻译`
- **转存注释**：点击「存为注释」后调用现有 `app.edit(undefined, pick)`，将译文预填至注释正文框；用户确认保存后按常规 `note` 写入当前激活图层，进入正常批注与 Markdown 同步流。

### 4.2 方案 2：单书段内双语对照（HTML / Markdown / TXT / EPUB）
- **视图三态**：在阅读窗格工具栏新增双语切换控件（按窗格独立记忆）：
  - `原文`（默认，零开销）
  - `双语`（原文段落 + 下方 `.trBlock` 译文块，视觉低噪音区分，复用 `tokens.css` 次级文字色与左边细线）
  - `译文`（保留原文 DOM 折叠/弱化，主视区突出译文）
- **段落提取与稳态键**：
  - 选取 `<article>` 内语义块级元素（`p`、`li`、`blockquote`、`h1`–`h6`、`figcaption`、`td`/`th`），过滤纯空白、纯页码/标点及非文本容器；
  - 对每段纯原文做空白归一化后计算 `para_hash = sha256(normalized_text)`；仅依赖原文内容，不受主题、字号、高亮标记影响。
- **视口懒加载与批次调度**：
  - 使用 `IntersectionObserver`（`rootMargin: '400px 0px'`）监听进入视口及临近区的段落；
  - 优先查询 SQLite `translation_cache`，命中即同步渲染（断网同样秒出）；
  - 未命中段落按微批次合并请求（建议每批 3–6 段或 ≤ 1,500 字符），最大并发 `2`；
  - 切换章节、关闭双语或卸载窗格时，以递增 `ticket` + 取消信号丢弃过期回调，禁止跨章错贴。
- **分屏滚动同步增强（1.2 可选）**：
  - 当左右分屏打开同一章节且启用 `ws.link` 对照时，优先基于可见首段索引 `data-para-idx` 做锚点同步，解决中英文篇幅长度差（通常 1.3–1.5×）导致百分比滚动越滚越偏的问题。

### 4.3 引擎配置与密钥隐私红线
- **默认主力引擎（OpenAI 兼容协议）**：
  - 配置字段：`base_url`、`model`、`api_key`、`target_lang`（默认 `zh-CN`）、`system_prompt`（可附带自定义术语表）、`batch_chars`、`timeout_ms`。
  - 同一适配器覆盖云端 API（DeepSeek / 智谱 / 通义 / OpenAI 等）与本地服务（`Ollama` `http://127.0.0.1:11434/v1`、`LM Studio` 等）。
- **密钥隔离红线（强制）**：
  - **严禁将 `api_key` 或任何认证令牌写入 `ismism.db`、Obsidian Vault、`study-preferences-2` 或 `study-portable-2` 迁移包**；
  - 密钥仅存于本机独立文件 `profile/local-secrets.json`（打包白名单、自动备份与整库迁移均显式排除；后续可升级为 Windows DPAPI / Credential Manager 保护）；
  - UI 中对云端端点明确提示“翻译请求会将对应段落原文发送至所配置地址”，本地 `127.0.0.1` / `localhost` 标注为“本机离线”。

---

## 5. 数据模型与升级契约

### 5.1 SQLite 架构升级（`PRAGMA user_version = 3`）
遵循 `v1 -> v2` 同等安全策略：打开旧库升级至 `v3` 前先创建备份快照；恢复旧版备份后自动补建缺失表并刷新 `epoch`。

新增两张**非资产缓存/插件表**（不写入 `versions`，不参与 Obsidian Markdown 同步）：

```sql
CREATE TABLE IF NOT EXISTS translation_cache (
  chapter_id   TEXT NOT NULL,
  para_hash    TEXT NOT NULL,
  target_lang  TEXT NOT NULL,
  provider_id  TEXT NOT NULL,
  model        TEXT NOT NULL,
  translated   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (chapter_id, para_hash, target_lang, provider_id, model)
);
CREATE INDEX IF NOT EXISTS idx_tr_cache_chapter ON translation_cache(chapter_id);

CREATE TABLE IF NOT EXISTS plugin_storage (
  plugin_id   TEXT NOT NULL,
  ns          TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (plugin_id, ns, key)
);
```

### 5.2 生命周期与迁移边界
- **级联清理**：执行 `delete_book` 或 `upgrade`（替换章节正文）时，同步清理对应 `chapter_id` 的 `translation_cache` 记录；设置页提供按书/全库一键清空译文缓存。
- **迁移包策略**：`study-portable-2` 默认**不导出** `translation_cache` 与 `plugin_storage`，保持迁移包轻量且不含第三方插件脏状态；仅用户主动“存为注释”生成的 `note` 随核心数据迁移与同步。

---

## 6. 分期落地与验收门槛

| 阶段 | 核心交付 | 必须通过的自动化 / 人工验证 |
| --- | --- | --- |
| **1.1a（MVP，2–3 天）** | `marks.ts` 原文遍历隔离原语 + `PluginHost` 内部骨架 + Rust `reqwest` OpenAI 兼容代理 + `local-secrets.json` 隔离 + `#pop` 划词翻译与转注释 | 1. 既有全量回归 `npm test` 零退化；<br>2. 密钥文件不出现在备份、`study-preferences-2`、`study-portable-2` 中；<br>3. PDF 与文本书划词翻译及“存为注释”往返通过。 |
| **1.1b（段内双语，3–5 天）** | `translation_cache`（SQLite v3）+ 段落哈希提取 + `IntersectionObserver` 懒翻译批次调度 + `原文/双语/译文` 三态切换 + 缓存管理 | 1. 单语/双语反复切换下，既有高亮、注释、重叠标记、历史回放 **0 偏移**；<br>2. 断网状态下已译章节从缓存秒开；<br>3. 快切章节无过期译文错贴，删书正确清理缓存。 |
| **1.2（受控外部插件，按需）** | L1 本地 HTTP 协议扩展 + L2 `profile/plugins/` 扫描、权限确认、Worker/iframe 沙箱加载 + 段落锚点分屏同步 + 示例插件模板 | 1. 沙箱插件无法访问主窗口 DOM、Tauri `study` 高危 `op` 与未授权域名；<br>2. 异常/超时插件崩溃不拖垮主阅读区；<br>3. 提供一个独立可运行的翻译/导出示例插件。 |
