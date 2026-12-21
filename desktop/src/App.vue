<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, computed } from "vue";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useLibrary } from "./bridge";
import {useStudy} from './study'
import {download as exportPrefs,restore} from './preferences'
import {art} from './art'
import Workspace from './Workspace.vue'
import Panels from './Panels.vue'
const app=useStudy()
const library=useLibrary()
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
let unlisten:UnlistenFn|undefined
let queuedNav:unknown
let booted=false
function onNavigate(payload:unknown){
 if(!booted){queuedNav=payload;return}
 app.navigateExternal(payload)
}
async function boot(){
 booted=false
 await app.init()
 if(library.error)return
 try{await app.refreshProtocol()}catch{}
 let cold=''
 try{cold=await app.consumeProtocol()}catch{}
 booted=true
 if(cold)app.navigateExternal(cold)
 if(queuedNav!==undefined){const p=queuedNav;queuedNav=undefined;app.navigateExternal(p)}
}
onMounted(async()=>{
 try{unlisten=await listen('study://navigate',event=>onNavigate(event.payload))}catch(e){console.warn('protocol listener unavailable',e)}
 await boot()
})
onBeforeUnmount(()=>{unlisten?.()})
</script>
<template>
  <div id="bar" v-if="library.started&&(!app.ws.focus||library.home||app.chrome)">
    <nav><button class="logo" @click="app.go('home')"><svg width="28" height="28" viewBox="0 0 30 30" fill="currentColor"><path d="M1 5Q8 4 14 9V27Q8 22 1 23M29 5Q22 4 16 9V27Q22 22 29 23M6 1Q12 2 15 5Q18 2 24 1V3Q19 4 15 7Q11 4 6 3"/></svg><span class="brandName">{{library.title}}</span></button>
    <button class="push search" @click="app.open('search')">搜索全书 <kbd>Ctrl K</kbd></button>
    <button id="marks" @click="app.open('favorites')">收藏</button><button id="theme" @click="app.open('appearance')">外观</button>
    <div class="toolsNav"><button @click="app.open('notes')">注释中心</button><button @click="app.open('concepts')">概念词典</button><button @click="app.open('graph')">关系图谱</button>
    <button id="sync" @click="app.sync()">{{app.syncLabel}}</button><button @click="app.open('stats')">统计</button><button @click="app.open('settings')">设置</button></div></nav>
  </div>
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
        <small>桌面版　/　{{ catalog.length }} 本藏书</small>
        <div class="homeName">
          <h1>{{ library.title }}</h1>
          <button
            aria-label="修改名称"
            title="修改名称"
            @click="app.open('rename')"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
            >
              <path d="M3 21l5-1L21 7l-4-4L4 16zM14 6l4 4" />
            </svg>
          </button>
        </div>
      </div>
      <div class="actions">
        <button class="deskPrefs" @click="migration?.showModal()">
          迁移配置</button
        ><button
          class="pill"
          @click="app.go(library.resume?.id || catalog[0].chapters[0].id)"
        >
          {{ library.resume ? "继续阅读" : "开始阅读" }}　→</button
        ><button class="importBtn" @click="app.open('import')">
          ＋ 添加图书
        </button>
      </div>
    </header>
    <div class="libFilters actions">
      <input v-model="filter.q" placeholder="搜索书名、作者、标签" />
      <label v-for="item in lists" :key="item.key" class="filterMenu"
        ><select
          v-model="filter[item.key]"
          data-custom="vue"
          :aria-label="item.name"
        >
          <option value="">全部{{ item.name }}</option>
          <option v-for="value in item.values" :key="value">{{ value }}</option>
        </select></label
      >
      <label class="filterMenu"
        ><select
          data-custom="vue"
          aria-label="藏书状态"
          v-model="filter.archived"
        >
          <option :value="false">在架</option>
          <option :value="true">已归档</option>
        </select></label
      >
    </div>
    <div v-if="!library.groups.length" class="empty">
      没有符合筛选条件的图书。
    </div>
    <section v-for="group in library.groups" :key="group.name" class="libGroup">
      <div class="libTitle">
        <h2>{{ group.name }}</h2>
        <small
          >{{ group.items.length }} 本 ·
          {{
            group.items.reduce((n, x) => n + x.book.chapters.length, 0)
          }}
          章</small
        >
      </div>
      <div class="libGrid">
        <div
          v-for="{ book, i, key, pct, started } in group.items"
          :key="book.slug"
          class="libBook"
        >
          <button
            class="book"
            :title="book.name"
            @click="app.bookDialog('details',i)"
          >
            <span class="cover" :style="{ '--c': palette[i % 5] }">
              <img v-if="book.cover" :src="book.cover" alt="" loading="lazy" />
              <template v-else
                ><span v-html="art(i % 5)"></span
                ><i>{{ book.format || book.label }}</i
                ><b>{{ book.name }}</b
                ><em>{{
                  book.scope
                    ? book.author || book.category || "个人藏书"
                    : book.slug
                }}</em></template
              >
            </span>
          </button>
          <div class="libMeta">
            <button @click="app.bookDialog('details',i)">{{ book.name }}</button
            ><button
              v-if="book.scope"
              class="tool"
              title="管理图书"
              @click="app.bookDialog('manage',i)"
            >
              •••
            </button>
          </div>
          <small
            >{{ book.author || book.label }} ·
            {{ book.chapters.length }} 章</small
          >
          <div class="libMeta">
            <progress :value="pct" max="100"></progress
            ><small>{{ pct }}%</small>
          </div>
          <button
            class="primary"
            v-if="book.archived"
            @click="app.archive(i,false)"
          >
            恢复上架
          </button>
          <button class="primary" v-else @click="app.go(key)">
            {{ started ? "继续阅读" : "开始阅读" }} →
          </button>
        </div>
      </div>
    </section>
    <footer class="libraryFooter">
      <small>独立资料库 · 网页版不会随此处的修改而变化</small
      ><button @click="migration?.showModal()">数据与配置</button>
    </footer>
  </section>
  <Workspace v-if="library.started&&!library.home"/>
  <Panels v-if="app.dialog" :key="app.dialog+app.dialogId" @transfer="app.close();migration?.showModal()"/>
  <div v-if="app.message" id="toast">{{app.message}}</div>
  <dialog ref="migration" id="migration" closedby="any">
    <div class="heading flex">
      <h2>数据与配置</h2>
      <button class="push" @click="migration?.close()">关闭 ×</button>
    </div>
    <p>桌面版首次启动时已复制网页版本地数据库和知识库，此后两边独立保存。</p>
    <code>{{ library.profile }}</code>
    <h3>从原浏览器迁移</h3>
    <ol>
      <li>
        启动阅读器，使用原来的浏览器打开下面的本机地址，点击「导出配置」。
        新版只导出外观、布局、搜索记录、足迹、最近用色与自定义字体；阅读进度、时长、收藏、图谱布局、图层排序和上次阅读已保存在 SQLite，随数据库一起备份和恢复。
      </li>
      <li>
        选择导出的 JSON
        文件，导入界面偏好与字体。旧版导出的 v1 配置仍可导入：其中的阅读进度、时长、收藏、图谱布局、图层排序和上次阅读会安全合并到 SQLite，只补缺失或取较大值，不覆盖已有个人数据。仅导入自己导出的可信文件。
      </li>
    </ol>
    <button class="transferPath" @click="copy">{{ source }}　复制</button>
    <input type="file" accept=".json" @change="choose" />
    <p class="dim">导入会覆盖同名界面偏好并重新加载桌面版；书籍、注释和 SQLite 中的阅读资产不会被配置覆盖。</p>
    <div class="actions">
      <button class="pill" :disabled="!selected || busy" @click="transfer">
        导入并重载</button
      ><button @click="download">导出桌面配置</button>
    </div>
    <p role="status">{{ status }}</p>
  </dialog>
</template>
