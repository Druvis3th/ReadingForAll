import '../../app/modules/epub.js'
import type {Doc,Anchor} from './study'
declare global {
  var pdfReader: {
    preview(host:HTMLElement,file:File,meta:Record<string,string>,books:Book[],api:typeof call):Promise<{open?:string;id?:string}|null>
    mount(root:HTMLElement,book:Book,index:number,api:typeof call,hooks:{
      focus(index:number,previous:number):void
      paint(layer:HTMLElement,index:number):void
      notes(index:number):Doc[]
      add(index:number,rect:number[]):void
      readOnly():boolean
      confirm?(message:string):Promise<boolean>|boolean
      progress(index:number,percent:number,scroll:boolean):void
    }):Promise<void>
    selection(root:HTMLElement,range:Range,book:Book):Anchor|undefined
    layerFor(root:HTMLElement|null,id:string):HTMLElement|null
    anchorFor(book:Book,index:number,layer:HTMLElement,start:number,end:number):Anchor
    exactOffset(text:string,note:Partial<Anchor>):number
    reveal(target:Range|HTMLElement):boolean
    active(root:HTMLElement):string|undefined
    repaint(root:HTMLElement):void
    expand(doc:Doc):Doc[]
    release(root:HTMLElement):void
  }
  var epubPlan: (old:unknown, parts:unknown, notes:unknown)=>{summary:string}
  var epubLayout: (root:HTMLElement, book:string, fetchImage:typeof call)=>void
  var epubToggle: (book:string, enabled:boolean, fetchImage:typeof call)=>void
}
import { invoke } from "@tauri-apps/api/core";
import { defineStore } from "pinia";
import { ref, computed, shallowRef, reactive } from "vue";
import type { EpubInfo } from './epub'
export interface Book {
  name: string;
  slug: string;
  author?: string;
  series?: string;
  order?: number;
  scope?: string;repo?:string;stamp?:string;paths?:string[];etag?:string;status?:string;
  archived?: boolean;
  category?: string;
  publisher?: string;
  tags?: string;
  cover?: string;
  format?: string;
  epub?: EpubInfo;
  pdf?: {readable:number;size:number;pages:{title:string}[];toc:{index:number;title:string;depth:number}[]};
  label: string;
  chapters: { id: string; title: string }[];
}
// Keep the generation of this view until reload, including pagehide writes.
let viewEpoch = "";
export async function call<T = unknown>(request: unknown): Promise<T> {
  const data = request as { op: string; epoch?: string; id?: string; seq?: number };
  if (data.op === "pdf_chunk") return invoke<T>("pdf_chunk", {id:data.id, seq:data.seq});
  const result = await invoke<T>("study", { request: { epoch: viewEpoch, ...data } });
  const generation = (result as { epoch?: string } | null)?.epoch;
  if (generation && data.op === "load" && !viewEpoch) viewEpoch = generation;
  if (generation && viewEpoch && generation !== viewEpoch && data.op === "poll")
    throw Error("书库已变更，请保留未提交的编辑并重新载入");
  return result;
}
/** Restricted IPC channel for built-in/controlled plugins (never exposes destructive core ops). */
export async function pluginCall<T = unknown>(
  request: Record<string, unknown>,
): Promise<T> {
  return invoke<T>("plugin_call", { request });
}
export function read<T>(k: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(k) || "null") ?? fallback;
  } catch {
    return fallback;
  }
}

/** Reading assets that live in SQLite app_state instead of WebView localStorage. */
export interface GraphPoint { x: number; y: number }
export type GraphLayouts = Record<string, Record<string, GraphPoint>>;
export interface LastRead { global: string; byBook: Record<string, string> }
export interface ReadingState {
  progress: Record<string, number>;
  reading_log: Record<string, Record<string, number>>;
  favorites: string[];
  layer_orders: Record<string, string[]>;
  last_read: LastRead;
  graph_layouts: GraphLayouts;
}
export type StateKey = keyof ReadingState;
export const STATE_KEYS: StateKey[] = [
  "progress",
  "reading_log",
  "favorites",
  "layer_orders",
  "last_read",
  "graph_layouts",
];
type LegacyAssetPatch = {
  progress?: Record<string, number>;
  reading_log?: Record<string, Record<string, number>>;
  favorites?: string[];
  layer_orders?: Record<string, string[]>;
  last_read?: { global?: string; byBook?: Record<string, string> };
  graph_layouts?: GraphLayouts;
};
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const emptyState = (): ReadingState => ({
  progress: {},
  reading_log: {},
  favorites: [],
  layer_orders: {},
  last_read: { global: "", byBook: {} },
  graph_layouts: {},
});
function normalizeProgress(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (isObj(v)) for (const [k, n] of Object.entries(v)) if (finite(n)) out[k] = n;
  return out;
}
function normalizeLog(v: unknown): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  if (isObj(v))
    for (const [day, row] of Object.entries(v)) {
      if (!isObj(row)) continue;
      const inner: Record<string, number> = {};
      for (const [k, n] of Object.entries(row)) if (finite(n)) inner[k] = n;
      out[day] = inner;
    }
  return out;
}
function normalizeFavorites(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === "string"))];
}
function normalizeLayerOrders(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (isObj(v))
    for (const [k, ids] of Object.entries(v))
      if (Array.isArray(ids) && ids.every((x) => typeof x === "string"))
        out[k] = [...ids] as string[];
  return out;
}
function normalizeLastRead(v: unknown): LastRead {
  if (!isObj(v)) return { global: "", byBook: {} };
  const byBook: Record<string, string> = {};
  if (isObj(v.byBook))
    for (const [slug, key] of Object.entries(v.byBook))
      if (typeof key === "string") byBook[slug] = key;
  return {
    global: typeof v.global === "string" ? v.global : "",
    byBook,
  };
}
function normalizePositions(v: unknown): Record<string, GraphPoint> {
  const out: Record<string, GraphPoint> = {};
  if (isObj(v))
    for (const [id, p] of Object.entries(v))
      if (isObj(p) && finite(p.x) && finite(p.y)) out[id] = { x: p.x, y: p.y };
  return out;
}
function normalizeGraphs(v: unknown): GraphLayouts {
  const out: GraphLayouts = {};
  if (isObj(v))
    for (const [key, layout] of Object.entries(v))
      if (isObj(layout)) out[key] = normalizePositions(layout);
  return out;
}
function normalizeState(raw: unknown): ReadingState {
  const v = isObj(raw) ? raw : {};
  return {
    progress: normalizeProgress(v.progress),
    reading_log: normalizeLog(v.reading_log),
    favorites: normalizeFavorites(v.favorites),
    layer_orders: normalizeLayerOrders(v.layer_orders),
    last_read: normalizeLastRead(v.last_read),
    graph_layouts: normalizeGraphs(v.graph_layouts),
  };
}

function parseLegacy(value: string, name: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw Error("旧配置项 " + name + " 不是有效 JSON，暂保留原数据");
  }
}

/** Build an app_state merge patch from legacy localStorage-style string values. */
export function legacyAssetPatch(entries: Record<string, string>): {
  patch: LegacyAssetPatch;
  sources: string[];
} {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(entries, k);
  const patch: LegacyAssetPatch = {};
  const sources: string[] = [];
  if (has("progressV3")) {
    const raw = parseLegacy(entries.progressV3, "progressV3");
    if (!isObj(raw) || !Object.values(raw).every(finite))
      throw Error("旧阅读进度格式无效，暂保留原数据");
    patch.progress = normalizeProgress(raw);
    sources.push("progressV3");
  }
  if (has("readingLog")) {
    const raw = parseLegacy(entries.readingLog, "readingLog");
    if (
      !isObj(raw) ||
      !Object.values(raw).every(
        (row) => isObj(row) && Object.values(row).every(finite),
      )
    )
      throw Error("旧阅读时长格式无效，暂保留原数据");
    patch.reading_log = normalizeLog(raw);
    sources.push("readingLog");
  }
  if (has("favorites")) {
    const raw = parseLegacy(entries.favorites, "favorites");
    if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string"))
      throw Error("旧收藏格式无效，暂保留原数据");
    patch.favorites = normalizeFavorites(raw);
    sources.push("favorites");
  }
  if (has("work")) {
    const work = parseLegacy(entries.work, "work");
    if (isObj(work) && isObj(work.orders)) {
      if (
        !Object.values(work.orders).every(
          (ids) => Array.isArray(ids) && ids.every((x) => typeof x === "string"),
        )
      )
        throw Error("旧图层排序格式无效，暂保留原数据");
      patch.layer_orders = normalizeLayerOrders(work.orders);
      sources.push("work.orders");
    }
  }
  const last: { global?: string; byBook?: Record<string, string> } = {};
  let hasLast = false;
  if (has("last")) {
    const v = parseLegacy(entries.last, "last");
    if (typeof v !== "string") throw Error("旧上次阅读格式无效，暂保留原数据");
    last.global = v;
    hasLast = true;
    sources.push("last");
  }
  const byBook: Record<string, string> = {};
  for (const key of Object.keys(entries).filter((k) => k.startsWith("last-"))) {
    const v = parseLegacy(entries[key], key);
    if (typeof v !== "string") throw Error("旧上次阅读格式无效，暂保留原数据");
    byBook[key.slice(5)] = v;
    hasLast = true;
    sources.push(key);
  }
  if (Object.keys(byBook).length) last.byBook = byBook;
  if (hasLast) patch.last_read = last;
  const layouts: GraphLayouts = {};
  for (const key of Object.keys(entries).filter((k) =>
    k.startsWith("graph-v3-"),
  )) {
    layouts[key] = normalizePositions(parseLegacy(entries[key], key));
    sources.push(key);
  }
  if (Object.keys(layouts).length) patch.graph_layouts = layouts;
  return { patch, sources };
}
const LEGACY_STATE_KEYS = new Set([
  "progressV3",
  "readingLog",
  "favorites",
  "last",
  "work",
]);
function isLegacyStateKey(k: string): boolean {
  return (
    LEGACY_STATE_KEYS.has(k) || k.startsWith("last-") || k.startsWith("graph-v3-")
  );
}

export const useLibrary = defineStore("library", () => {
  const books = shallowRef<Book[]>([]),
    home = ref(false),
    title = ref("我的书房"),
    profile = ref(""),
    error = ref(""),
    started = ref(false);
  const state = reactive<ReadingState>(emptyState());
  const stateError = ref("");
  const progress = computed(() => state.progress);
  const last = computed(() => state.last_read.global);
  const filters = ref({
    q: "",
    series: "",
    author: "",
    category: "",
    archived: false,
  });
  const groups = computed(() => {
    const map = new Map<
      string,
      { book: Book; i: number; pct: number; key: string; started: boolean }[]
    >();
    const f = filters.value;
    books.value.forEach((b, i) => {
      const group = b.series || "独立图书";
      if (
        !!b.archived !== f.archived ||
        (f.series && f.series !== group) ||
        (f.author && f.author !== b.author) ||
        (f.category && f.category !== b.category)
      )
        return;
      if (
        ![b.name, b.author, b.tags, b.category, b.publisher, b.series]
          .join(" ")
          .toLowerCase()
          .includes(f.q.trim().toLowerCase())
      )
        return;
      const pct = Math.round(
        b.chapters.reduce((n, c) => n + (state.progress[c.id] || 0), 0) /
          Math.max(1, b.chapters.length),
      );
      const bookmark =
        state.last_read.byBook[b.slug] || state.last_read.global;
      const key = b.chapters.find((c) => c.id === bookmark)?.id;
      if (!map.has(group)) map.set(group, []);
      map
        .get(group)!
        .push({
          book: b,
          i,
          pct,
          key: key || b.chapters[0].id,
          started: !!key,
        });
    });
    return Array.from(map, ([name, items]) => ({
      name,
      items: items.sort(
        (a, b) => Number(a.book.order || 0) - Number(b.book.order || 0),
      ),
    }));
  });
  const resume = computed(() =>
    books.value
      .flatMap((b) => (b.archived ? [] : b.chapters))
      .find((c) => c.id === state.last_read.global),
  );

  // ---- SQLite-backed reading state persistence ---------------------------
  const revisions: Record<StateKey, number> = {
    progress: 0,
    reading_log: 0,
    favorites: 0,
    layer_orders: 0,
    last_read: 0,
    graph_layouts: 0,
  };
  const dirty = new Set<StateKey>();
  const timers = new Map<StateKey, number>();
  let stateChain: Promise<void> = Promise.resolve();

  function assignKey(key: StateKey, raw: unknown) {
    switch (key) {
      case "progress":
        state.progress = normalizeProgress(raw);
        break;
      case "reading_log":
        state.reading_log = normalizeLog(raw);
        break;
      case "favorites":
        state.favorites = normalizeFavorites(raw);
        break;
      case "layer_orders":
        state.layer_orders = normalizeLayerOrders(raw);
        break;
      case "last_read":
        state.last_read = normalizeLastRead(raw);
        break;
      case "graph_layouts":
        state.graph_layouts = normalizeGraphs(raw);
        break;
    }
  }
  /** Apply the canonical six-key state returned by load / restore / poll reset. */
  function applyLoadedState(raw: unknown) {
    const next = normalizeState(raw);
    state.progress = next.progress;
    state.reading_log = next.reading_log;
    state.favorites = next.favorites;
    state.layer_orders = next.layer_orders;
    state.last_read = next.last_read;
    state.graph_layouts = next.graph_layouts;
    for (const key of STATE_KEYS) revisions[key]++;
  }
  function applyResponseState(
    raw: unknown,
    captured: Partial<Record<StateKey, number>>,
  ) {
    if (!isObj(raw)) return;
    for (const key of Object.keys(captured) as StateKey[]) {
      if (
        revisions[key] === captured[key] &&
        Object.prototype.hasOwnProperty.call(raw, key)
      )
        assignKey(key, raw[key]);
    }
  }
  function postState(
    patch: Record<string, unknown>,
    mode: "replace" | "merge",
    captured: Partial<Record<StateKey, number>>,
  ): Promise<void> {
    const run = stateChain.then(async () => {
      const r = await call<{ ok: boolean; state?: unknown }>({
        op: "state_set",
        patch,
        mode,
      });
      if (r?.state) applyResponseState(r.state, captured);
      stateError.value = "";
    });
    stateChain = run.catch(() => {});
    return run;
  }
  function flushKey(key: StateKey): Promise<void> {
    const timer = timers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(key);
    }
    if (!dirty.has(key)) return stateChain;
    dirty.delete(key);
    const patch: Record<string, unknown> = { [key]: clone(state[key]) };
    const captured: Partial<Record<StateKey, number>> = {
      [key]: revisions[key],
    };
    const done = postState(patch, "replace", captured).catch((e) => {
      dirty.add(key);
      stateError.value = String(e);
      throw e;
    });
    // Keep the internal chain non-rejecting; callers that need errors still get `done`.
    stateChain = stateChain.then(() => done.catch(() => {}));
    return done;
  }
  function scheduleKey(key: StateKey, delay: number): Promise<void> {
    revisions[key]++;
    dirty.add(key);
    const old = timers.get(key);
    if (old !== undefined) {
      clearTimeout(old);
      timers.delete(key);
    }
    if (delay <= 0) return flushKey(key);
    timers.set(
      key,
      window.setTimeout(() => {
        timers.delete(key);
        flushKey(key).catch((e) => {
          stateError.value = String(e);
        });
      }, delay),
    );
    return Promise.resolve();
  }
  /** Flush every debounced key and wait for all queued state_set calls. */
  function flushState(): Promise<void> {
    for (const [key, timer] of [...timers]) {
      clearTimeout(timer);
      timers.delete(key);
    }
    for (const key of [...dirty]) {
      flushKey(key).catch((e) => {
        stateError.value = String(e);
      });
    }
    return stateChain;
  }
  async function mergeLegacyEntries(
    entries: Record<string, string>,
  ): Promise<LegacyAssetPatch | null> {
    const { patch } = legacyAssetPatch(entries);
    const keys = Object.keys(patch) as StateKey[];
    if (!keys.length) return null;
    await flushState();
    const captured: Partial<Record<StateKey, number>> = {};
    for (const key of keys) captured[key] = revisions[key];
    try {
      await postState(
        patch as Record<string, unknown>,
        "merge",
        captured,
      );
    } catch (e) {
      stateError.value = String(e);
      throw e;
    }
    return patch;
  }
  /**
   * One-time lossless migration of pre-v2 localStorage reading assets.
   * Old keys are kept untouched as a read-only fallback; the marker is only
   * written after SQLite confirms the merge, so failures can retry on reload.
   */
  async function migrateLegacyState(): Promise<boolean> {
    if (localStorage.getItem("stateMigratedV2") === "true") return false;
    const entries: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !isLegacyStateKey(key)) continue;
      const value = localStorage.getItem(key);
      if (value !== null) entries[key] = value;
    }
    const { patch } = legacyAssetPatch(entries);
    if (!Object.keys(patch).length) return false;
    await mergeLegacyEntries(entries);
    localStorage.setItem("stateMigratedV2", "true");
    return true;
  }
  /** Route reading assets from an old study-preferences-1 JSON into SQLite (merge only). */
  async function mergeLegacySettings(
    settings: Record<string, string>,
  ): Promise<boolean> {
    const { patch } = legacyAssetPatch(settings);
    if (!Object.keys(patch).length) return false;
    await mergeLegacyEntries(settings);
    return true;
  }

  function advanceProgress(id: string, value: number): Promise<void> | undefined {
    if (!finite(value) || value <= (state.progress[id] ?? 0)) return;
    state.progress[id] = value;
    return scheduleKey("progress", 300);
  }
  function setProgress(id: string, value: number): Promise<void> {
    if (!finite(value)) return Promise.resolve();
    state.progress[id] = value;
    return scheduleKey("progress", 300);
  }
  function toggleRead(id: string): Promise<void> {
    return setProgress(id, state.progress[id] === 100 ? 0 : 100);
  }
  function toggleFavorite(id: string): Promise<void> {
    const i = state.favorites.indexOf(id);
    if (i >= 0) state.favorites.splice(i, 1);
    else state.favorites.push(id);
    return scheduleKey("favorites", 0);
  }
  function addReadingTime(
    date: string,
    chapter: string,
    seconds = 15,
  ): Promise<void> {
    const row = (state.reading_log[date] ??= {});
    row[chapter] = (row[chapter] || 0) + seconds;
    return scheduleKey("reading_log", 0);
  }
  function rememberRead(key: string, slug?: string): Promise<void> {
    state.last_read.global = key;
    if (slug) state.last_read.byBook[slug] = key;
    return scheduleKey("last_read", 0);
  }
  function lastFor(slug: string): string {
    return state.last_read.byBook[slug] || "";
  }
  function setLayerOrder(scopeName: string, ids: string[]): Promise<void> {
    state.layer_orders[scopeName] = [...ids];
    return scheduleKey("layer_orders", 0);
  }
  function graphLayout(key: string): Record<string, GraphPoint> {
    return state.graph_layouts[key] || {};
  }
  function saveGraphLayout(key: string, positions: unknown): Promise<void> {
    if (positions !== undefined) {
      state.graph_layouts = {
        ...state.graph_layouts,
        [key]: normalizePositions(positions),
      };
    }
    return scheduleKey("graph_layouts", 0);
  }
  function clearGraphLayout(key: string): Promise<void> {
    if (!(key in state.graph_layouts)) return Promise.resolve();
    const next = { ...state.graph_layouts };
    delete next[key];
    state.graph_layouts = next;
    return scheduleKey("graph_layouts", 0);
  }

  async function start() {
    try {
      const result = await call<{ books: Book[]; profile: string }>({
        op: "catalog",
      });
      books.value = result.books;
      profile.value = result.profile;
      started.value = true;
    } catch (e) {
      error.value = String(e);
    }
  }
  return {
    books,
    home,
    title,
    progress,
    last,
    profile,
    error,
    started,
    groups,
    filters,
    resume,
    start,
    state,
    stateError,
    applyLoadedState,
    migrateLegacyState,
    mergeLegacySettings,
    flushState,
    advanceProgress,
    setProgress,
    toggleRead,
    toggleFavorite,
    addReadingTime,
    rememberRead,
    lastFor,
    setLayerOrder,
    graphLayout,
    saveGraphLayout,
    clearGraphLayout,
  };
});
