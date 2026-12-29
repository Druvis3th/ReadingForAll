<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, computed } from "vue";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  Library,
  PanelLeft,
  Search,
  Bookmark,
  FileText,
  BookOpen,
  GitBranch,
  BarChart3,
  RefreshCw,
  Palette,
  Settings,
  Pencil,
  Plus,
  LayoutGrid,
  List,
  SlidersHorizontal,
  ArrowRight,
  X,
} from "lucide-vue-next";
import { useLibrary, type Book } from "./bridge";
import { useStudy } from "./study";
import { download as exportPrefs, restore } from "./preferences";
import { art } from "./art";
import Workspace from "./Workspace.vue";
import Panels from "./Panels.vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import Picker from "./Picker.vue";

const app = useStudy();
const library = useLibrary();
const filter = library.filters;
const palette = ["#1e594d", "#a24e34", "#304c74", "#805b34", "#5a4666"];
const migration = ref<HTMLDialogElement>();
const selected = ref<File>();
const status = ref("");
const busy = ref(false);
const source = "http://127.0.0.1:8765/ismism-desktop-transfer/export.html";

const catalog = computed(() => library.books.filter((b) => !b.archived));
const lists = computed(() =>
  ["series", "author", "category"].map((key, i) => {
    const values = library.books
      .map(
        (b) =>
          b[key as "series" | "author" | "category"] ||
          (i === 0 ? "独立图书" : ""),
      )
      .filter(Boolean);
    return {
      key: key as "series" | "author" | "category",
      name: ["系列", "作者", "分类"][i],
      values: [...new Set(values)],
    };
  }),
);

// Recent reading strip: up to 3 unarchived books ranked by reading_log recency & last_read
const recentBooks = computed(() => {
  const bySlug = new Map<string, { book: Book; index: number; chapterId: string; chapterTitle: string; pct: number; score: string }>();
  const lastDayForBook = new Map<string, string>();
  const chapterBook = new Map<string, string>();
  library.books.forEach((b) => {
    if (b.archived) return;
    b.chapters.forEach((c) => chapterBook.set(c.id, b.slug));
  });
  const days = Object.keys(library.state.reading_log || {}).sort().reverse();
  for (const d of days) {
    const entries = library.state.reading_log[d] || {};
    for (const [cid, sec] of Object.entries(entries)) {
      if (!sec) continue;
      const slug = chapterBook.get(cid);
      if (slug && !lastDayForBook.has(slug)) lastDayForBook.set(slug, d);
    }
  }
  library.books.forEach((book, index) => {
    if (book.archived) return;
    const saved = library.state.last_read.byBook[book.slug];
    const isGlobal = book.chapters.some((c) => c.id === library.state.last_read.global);
    const activeId = (saved && book.chapters.some((c) => c.id === saved) ? saved : isGlobal ? library.state.last_read.global : "");
    const activeDay = lastDayForBook.get(book.slug) || "";
    if (!activeId && !activeDay) return;
    const ch = book.chapters.find((c) => c.id === activeId) || book.chapters[0];
    const pct = Math.round(
      book.chapters.reduce((n, c) => n + (library.progress[c.id] || 0), 0) /
        Math.max(1, book.chapters.length),
    );
    const rank = (isGlobal ? "9999-99-99" : activeDay || "0000-00-00") + (saved ? "1" : "0");
    bySlug.set(book.slug, { book, index, chapterId: ch.id, chapterTitle: ch.title, pct, score: rank });
  });
  return [...bySlug.values()]
    .sort((a, b) => b.score.localeCompare(a.score))
    .slice(0, 3);
});

const syncBadgeCount = computed(
  () => app.issues.length + app.conflicts.length,
);

function choose(event: Event) {
  selected.value = (event.target as HTMLInputElement).files?.[0];
  status.value = "";
}
async function transfer() {
  if (!selected.value) return;
  try {
    busy.value = true;
    await restore(selected.value);
    location.replace(location.pathname);
    location.reload();
  } catch (e) {
    status.value = String(e);
  } finally {
    busy.value = false;
  }
}
async function copy() {
  try {
    await navigator.clipboard.writeText(source);
    status.value = "已复制，请粘贴到原来阅读的浏览器中。";
  } catch {
    status.value = source;
  }
}
async function download() {
  try {
    await exportPrefs();
    status.value = "已导出本机配置。";
  } catch (e) {
    status.value = String(e);
  }
}

let unlisten: UnlistenFn | undefined;
let queuedNav: unknown;
let booted = false;
function onNavigate(payload: unknown) {
  if (!booted) {
    queuedNav = payload;
    return;
  }
  app.navigateExternal(payload);
}
async function boot() {
  booted = false;
  await app.init();
  if (library.error) return;
  try {
    await app.refreshProtocol();
  } catch {}
  let cold = "";
  try {
    cold = await app.consumeProtocol();
  } catch {}
  booted = true;
  if (cold) app.navigateExternal(cold);
  if (queuedNav !== undefined) {
    const p = queuedNav;
    queuedNav = undefined;
    app.navigateExternal(p);
  }
}
onMounted(async () => {
  try {
    unlisten = await listen("study://navigate", (event) =>
      onNavigate(event.payload),
    );
  } catch (e) {
    console.warn("protocol listener unavailable", e);
  }
  await boot();
});
onBeforeUnmount(() => {
  unlisten?.();
});
function volumeSize(books: {pdf?: unknown; chapters: unknown[]}[]) {
  let chapters = 0, pages = 0;
  for (const book of books) {
    if (book.pdf) pages += book.chapters.length;
    else chapters += book.chapters.length;
  }
  return [chapters && chapters+" 章", pages && pages+" 页"].filter(Boolean).join(" · ") || "0 章";
}
const showGuide = ref(!localStorage.getItem("libraryGuideSeen"));
function rememberGuide(event: Event) {
  if (!(event.currentTarget as HTMLDetailsElement).open) {
    showGuide.value = false;
    localStorage.setItem("libraryGuideSeen", "1");
  }
}
</script>

<template>
  <div class="appShell">
    <aside
      v-if="library.started && (library.home || !app.ws.focus)"
      class="activityRail"
      aria-label="主导航"
    >
      <div class="railGroup">
        <button
          class="railBtn logo"
          :class="{ active: library.home && !app.dialog }"
          :title="library.title + ' · 书架'"
          aria-label="书架首页"
          @click="app.go('home')"
        >
          <Library />
        </button>
        <button
          class="railBtn"
          :class="{ active: !library.home && app.ws.left }"
          :disabled="library.home"
          title="目录栏 (Alt+1)"
          aria-label="开关目录栏"
          @click="app.ws.left = !app.ws.left"
        >
          <PanelLeft />
        </button>
        <button
          class="railBtn search"
          :class="{ active: app.dialog === 'search' }"
          title="命令与全局检索 (Ctrl+K)"
          aria-label="搜索全书"
          @click="app.open('search')"
        >
          <Search />
        </button>
        <button
          id="marks"
          class="railBtn"
          :class="{ active: app.dialog === 'favorites' }"
          title="我的收藏"
          aria-label="我的收藏"
          @click="app.open('favorites')"
        >
          <Bookmark />
        </button>
      </div>

      <div class="railGroup">
        <span class="railDivider"></span>
        <button
          class="railBtn"
          :class="{ active: app.dialog === 'notes' }"
          title="注释中心"
          aria-label="注释中心"
          @click="app.open('notes')"
        >
          <FileText />
        </button>
        <button
          class="railBtn"
          :class="{ active: app.dialog === 'concepts' }"
          title="概念词典"
          aria-label="概念词典"
          @click="app.open('concepts')"
        >
          <BookOpen />
        </button>
        <button
          class="railBtn"
          :class="{ active: app.dialog === 'graph' }"
          title="关系图谱 (Alt+G)"
          aria-label="关系图谱"
          @click="app.open('graph')"
        >
          <GitBranch />
        </button>
        <button
          class="railBtn"
          :class="{ active: app.dialog === 'stats' }"
          title="阅读统计"
          aria-label="阅读统计"
          @click="app.open('stats')"
        >
          <BarChart3 />
        </button>
      </div>

      <div class="railGroup">
        <span class="railDivider"></span>
        <button
          id="sync"
          class="railBtn"
          :class="{ active: app.dialog === 'sync' }"
          :title="app.syncLabel"
          :aria-label="app.syncLabel"
          @click="app.sync()"
        >
          <RefreshCw />
          <span
            v-if="syncBadgeCount || app.schedule.restored"
            class="railBadge"
          >{{ syncBadgeCount || "!" }}</span>
        </button>
        <button
          id="theme"
          class="railBtn"
          :class="{ active: app.dialog === 'appearance' }"
          title="外观与皮肤"
          aria-label="外观与排版"
          @click="app.open('appearance')"
        >
          <Palette />
        </button>
        <button
          class="railBtn"
          :class="{ active: app.dialog === 'settings' }"
          title="设置与备份"
          aria-label="设置与备份"
          @click="app.open('settings')"
        >
          <Settings />
        </button>
      </div>
    </aside>

    <div class="appMain">
      <div v-if="library.error" class="loading">
        <h2>无法打开书房</h2>
        <p>{{ library.error }}</p>
        <button class="pill" @click="boot">重试</button>
      </div>
      <div v-else-if="!library.started" class="loading">
        <h1>我的书房</h1>
        <p>正在校验本地资料…</p>
      </div>

      <section v-else-if="library.home" class="deskLibrary">
        <header class="libHead">
          <div>
            <small>桌面版 · {{ catalog.length }} 本藏书</small>
            <div class="homeName">
              <h1>{{ library.title }}</h1>
              <button
                aria-label="修改名称"
                title="修改名称"
                @click="app.open('rename')"
              >
                <Pencil />
              </button>
            </div>
          </div>
          <div class="actions">
            <button class="deskPrefs" @click="migration?.showModal()">
              迁移配置
            </button>
            <button
              v-if="catalog.length"
              class="pill"
              @click="app.go(library.resume?.id || catalog[0].chapters[0].id)"
            >
              <span>{{ library.resume ? "继续阅读" : "开始阅读" }}</span>
              <ArrowRight />
            </button>
            <button class="importBtn" @click="app.open('import')">
              <Plus />
              <span>添加图书</span>
            </button>
          </div>
        </header>

        <details class="libraryGuide" :open="showGuide && !library.books.some(book => book.scope)" @toggle="rememberGuide">
          <summary>首次使用与书库迁移</summary>
          <p>选择“添加图书”导入本地文件。网页版和桌面版各自保存书库。</p>
          <p>换端时，在“设置与备份”生成迁移包。导入整库会替换目标端的书库和知识库，确认前请备份。</p>
          <p>Obsidian 同步处理 Markdown 笔记、概念和索引。图书原文与阅读进度请通过整库迁移带走。</p>
        </details>
        <section v-if="recentBooks.length" class="recentSection">
          <div class="sectionLabel">
            <h2>最近阅读</h2>
          </div>
          <div class="recentStrip">
            <div
              v-for="item in recentBooks"
              :key="item.book.slug"
              class="recentCard"
            >
              <div
                class="recentThumb"
                :style="{ '--c': palette[item.index % 5] }"
              >
                <img
                  v-if="item.book.cover"
                  :src="item.book.cover"
                  alt=""
                  loading="lazy"
                />
                <span v-else>{{ item.book.name.slice(0, 4) }}</span>
              </div>
              <div class="recentBody">
                <strong>{{ item.book.name }}</strong>
                <small>{{ item.chapterTitle }}</small>
                <div class="recentMeta">
                  <progress :value="item.pct" max="100"></progress>
                  <small>{{ item.pct }}%</small>
                </div>
              </div>
              <button class="chip" @click="app.go(item.chapterId)">续读</button>
            </div>
          </div>
        </section>

        <div class="libFilters">
          <input v-model="filter.q" placeholder="搜索书名、作者、标签" />
          <Picker
            v-for="item in lists"
            :key="item.key"
            v-model="filter[item.key]"
            :aria-label="item.name"
            :options="[
              { value: '', label: '全部' + item.name },
              ...item.values.map((v) => ({ value: v, label: v })),
            ]"
          />
          <Picker
            v-model="filter.archived"
            aria-label="藏书状态"
            :options="[
              { value: false, label: '在架' },
              { value: true, label: '已归档' },
            ]"
          />
          <div class="segmented push" role="group" aria-label="书架视图">
            <button
              type="button"
              :class="{ active: app.ws.shelfView !== 'list' }"
              title="封面网格视图"
              @click="app.ws.shelfView = 'grid'"
            >
              <LayoutGrid /><span>网格</span>
            </button>
            <button
              type="button"
              :class="{ active: app.ws.shelfView === 'list' }"
              title="紧凑列表视图"
              @click="app.ws.shelfView = 'list'"
            >
              <List /><span>列表</span>
            </button>
          </div>
        </div>

        <div v-if="!library.groups.length" class="empty">
          没有符合筛选条件的图书。
        </div>

        <section
          v-for="group in library.groups"
          :key="group.name"
          class="libGroup"
        >
          <div class="libTitle">
            <h2>{{ group.name }}</h2>
            <small>
              {{ group.items.length }} 本 ·
              {{ volumeSize(group.items.map(x => x.book)) }}
            </small>
          </div>

          <div v-if="app.ws.shelfView === 'list'" class="libList">
            <div class="libListHead">
              <span>书名</span>
              <span>作者</span>
              <span class="libListHideMd">分类 / 标签</span>
              <span class="libListHideMd">篇幅</span>
              <span>进度</span>
              <span>操作</span>
            </div>
            <div
              v-for="{ book, i, key, pct, started } in group.items"
              :key="book.slug"
              class="libListRow"
            >
              <button
                class="libListTitle"
                @click="app.bookDialog('details', i)"
              >
                <i
                  class="libListDot"
                  :style="{ background: palette[i % 5] }"
                ></i>
                <span>{{ book.name }}</span>
              </button>
              <span class="libListCell">{{ book.author || book.label }}</span>
              <span class="libListCell libListHideMd">{{
                [book.category, book.tags].filter(Boolean).join(" · ") || "—"
              }}</span>
              <span class="libListCell libListHideMd">{{
                volumeSize([book])
              }}</span>
              <div class="libListProg">
                <progress :value="pct" max="100"></progress>
                <small>{{ pct }}%</small>
              </div>
              <div class="libListActions">
                <button
                  v-if="book.archived"
                  class="chip"
                  @click="app.archive(i, false)"
                >
                  恢复
                </button>
                <button v-else class="primary" @click="app.go(key)">
                  {{ started ? "续读" : "阅读" }}
                </button>
                <button
                  v-if="book.scope"
                  class="tool"
                  title="管理图书"
                  @click="app.bookDialog('manage', i)"
                >
                  <SlidersHorizontal />
                </button>
              </div>
            </div>
          </div>

          <div v-else class="libGrid">
            <div
              v-for="{ book, i, key, pct, started } in group.items"
              :key="book.slug"
              class="libBook"
            >
              <button
                class="book"
                :title="book.name"
                @click="app.bookDialog('details', i)"
              >
                <span class="cover" :style="{ '--c': palette[i % 5] }">
                  <img
                    v-if="book.cover"
                    :src="book.cover"
                    alt=""
                    loading="lazy"
                  />
                  <template v-else>
                    <span v-html="art(i % 5)"></span>
                    <i>{{ book.format || book.label }}</i>
                    <b>{{ book.name }}</b>
                    <em>{{
                      book.scope
                        ? book.author || book.category || "个人藏书"
                        : book.slug
                    }}</em>
                  </template>
                </span>
              </button>
              <div class="libMeta">
                <button @click="app.bookDialog('details', i)">
                  {{ book.name }}
                </button>
                <button
                  v-if="book.scope"
                  class="tool"
                  title="管理图书"
                  @click="app.bookDialog('manage', i)"
                >
                  <SlidersHorizontal />
                </button>
              </div>
              <small
                >{{ book.author || book.label }} ·
                {{ volumeSize([book]) }}</small
              >
              <div class="libMeta">
                <progress :value="pct" max="100"></progress>
                <small>{{ pct }}%</small>
              </div>
              <button
                v-if="book.archived"
                class="primary"
                @click="app.archive(i, false)"
              >
                恢复上架
              </button>
              <button v-else class="primary" @click="app.go(key)">
                <span>{{ started ? "继续阅读" : "开始阅读" }}</span>
                <ArrowRight />
              </button>
            </div>
          </div>
        </section>

        <footer class="libraryFooter">
          <small>独立资料库 · 双端支持标准迁移包互迁</small>
          <button @click="migration?.showModal()">数据与配置</button>
        </footer>
      </section>

      <Workspace v-if="library.started && !library.home" />
    </div>
  </div>

  <Panels
    v-if="app.dialog"
    :key="app.dialog + app.dialogId"
    @transfer="
      app.close();
      migration?.showModal();
    "
  />
  <div v-if="app.message" id="toast" :data-kind="app.messageKind">
    {{ app.message }}
  </div>

  <dialog ref="migration" id="migration" closedby="any">
    <div class="heading flex">
      <h2>界面与字体配置迁移</h2>
      <button
        class="push tool"
        aria-label="关闭"
        @click="migration?.close()"
      >
        <X />
      </button>
    </div>
    <p class="dim">
      阅读进度、时长统计、收藏、图谱布局与图层排序已保存在 SQLite 中，请通过「设置与备份 → 整库迁移」导出或导入。本处仅迁移主题、排版、标签页布局与自定义字体（也兼容旧版
      <code>study-preferences-1</code> JSON，会无损合并其中的阅读资产）。
    </p>
    <code class="transferPath">{{ source }}</code>
    <div class="actions">
      <button @click="copy">复制网页版导出地址</button>
      <button @click="download">导出本机配置 JSON</button>
    </div>
    <p>
      <input type="file" accept=".json,application/json" @change="choose" />
    </p>
    <p v-if="status" class="warn">{{ status }}</p>
    <div class="actions">
      <button class="pill" :disabled="!selected || busy" @click="transfer">
        {{ busy ? "正在导入…" : "导入并重载" }}
      </button>
      <button @click="migration?.close()">取消</button>
    </div>
  </dialog>

  <ConfirmDialog />
</template>
