// Runs in desktop WebView. Exports only device/UI preferences and fonts.
// Reading assets (progress, reading log, favorites, layouts, orders, last read)
// live in SQLite app_state and must never be read from or written to this JSON.
import { useLibrary } from "./bridge";
interface FontRow {name:string;bytes:ArrayBuffer}
interface SavedFont {name:string;data:string}
type PrefFormat = "study-preferences-1" | "study-preferences-2";

// v2 whitelist: purely visual / device-local preferences.
// Deliberately excludes progressV3, readingLog, favorites, last, last-*,
// graph-v3-*, work.orders and all other reading assets.
const uiKeys = new Set(
  "appearance profiles work recentQ trail trailAt lastInk".split(" "),
);
const legacyUiKeys = new Set([
  ...uiKeys,
  "layer",
  "dark",
  "size",
  "volume",
  "libraryName",
  "treeOpen",
]);
const isUiKey = (k: string) => uiKeys.has(k);
const isLegacyUiKey = (k: string) =>
  legacyUiKeys.has(k) || /^scroll-[01]/.test(k);
const isLegacyAssetKey = (k: string) =>
  k === "progressV3" ||
  k === "readingLog" ||
  k === "favorites" ||
  k === "last" ||
  k.startsWith("last-") ||
  k.startsWith("graph-v3-");
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export async function fontDb() {
  const db = await new Promise<IDBDatabase>((ok, no) => {
    const q = indexedDB.open("ismism-font", 1);
    q.onupgradeneeded = () => q.result.createObjectStore("fonts");
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  });
  return db;
}
async function readFonts() {
  if (
    indexedDB.databases &&
    !(await indexedDB.databases()).some((x) => x.name === "ismism-font")
  )
    return [];
  const db = await fontDb();
  const rows = await new Promise<FontRow[]>((ok, no) => {
    const q = db.transaction("fonts").objectStore("fonts").getAll();
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  });
  db.close();
  return Promise.all(
    rows.map(async (x) => {
      const data = await new Promise<string>((ok, no) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.onerror = () => no(r.error);
        r.readAsDataURL(new Blob([x.bytes]));
      });
      return { name: x.name, data: data.split(",")[1] };
    }),
  );
}
/** Interface preferences currently in localStorage, with work.orders stripped. */
function settings() {
  const out: Record<string, string> = {};
  for (const k of Object.keys(localStorage)) {
    if (!isUiKey(k)) continue;
    let v = localStorage[k];
    if (k === "work") {
      try {
        const val = JSON.parse(v);
        if (!isObject(val)) continue;
        const { orders: _orders, ...rest } = val;
        v = JSON.stringify(rest);
      } catch {
        continue;
      }
    }
    out[k] = v;
  }
  return out;
}
export async function download() {
  const bundle = {
    format: "study-preferences-2" as PrefFormat,
    settings: settings(),
    fonts: await readFonts(),
  };
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(bundle)], { type: "application/json" }),
  );
  link.download = "书房配置-" + Date.now() + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  return bundle.fonts.length;
}
function validateWork(val: unknown) {
  if (!isObject(val)) throw Error("工作区配置损坏");
  if ("panes" in val && val.panes !== undefined && !Array.isArray(val.panes))
    throw Error("工作区配置损坏");
  for (const panel of [val, ...(Array.isArray(val.panes) ? val.panes : [])]) {
    if (!isObject(panel) || !Array.isArray(panel.tabs) || !Array.isArray(panel.pins))
      throw Error("工作区配置损坏");
    for (const id of [...panel.tabs, ...panel.pins])
      if (typeof id !== "string" || !/^[\w-]+$/.test(id))
        throw Error("标签页 ID 无效");
  }
  for (const key of ["width", "rightWidth", "ratio", "active"])
    if (key in val && !Number.isFinite(val[key])) throw Error("布局参数无效");
  if (!["horizontal", "vertical"].includes(val.axis as string))
    throw Error("分屏配置无效");
  if (
    "shelfView" in val &&
    val.shelfView !== undefined &&
    val.shelfView !== "grid" &&
    val.shelfView !== "list"
  )
    throw Error("书架视图参数无效");
}
export async function restore(file: File) {
  const bundle = JSON.parse(await file.text());
  const format = bundle?.format as PrefFormat;
  if (
    (format !== "study-preferences-1" &&
      format !== "study-preferences-2") ||
    !Array.isArray(bundle.fonts) ||
    !isObject(bundle.settings)
  )
    throw Error("请选择由本书房导出的配置");
  const raw = Object.entries(bundle.settings as Record<string, unknown>);
  const ui: [string, string][] = [];
  let legacyAssetCount = 0;
  for (const [k, v] of raw) {
    if (typeof v !== "string" || /[<>]/.test(k)) throw Error("未知配置项");
    if (
      (format === "study-preferences-2" && isUiKey(k)) ||
      (format === "study-preferences-1" && isLegacyUiKey(k))
    ) {
      const val = JSON.parse(v);
      if (k === "work") {
        validateWork(val);
        const { orders: _orders, ...rest } = val as Record<string, unknown>;
        // work.orders is a reading asset: route to SQLite (v1 only) and never
        // keep it in the device/UI preference stored locally.
        ui.push([k, JSON.stringify(rest)]);
      } else {
        if (k === "appearance" && isObject(val)) {
          if (
            /[<>"']/.test(
              Object.values(val)
                .filter((x) => typeof x === "string")
                .join(""),
            )
          )
            throw Error("外观参数无效");
          if (
            "skin" in val &&
            val.skin !== undefined &&
            val.skin !== "editorial" &&
            val.skin !== "workspace"
          )
            throw Error("外观气质参数无效");
          if (
            "theme" in val &&
            val.theme !== undefined &&
            (typeof val.theme !== "number" ||
              !Number.isInteger(val.theme) ||
              val.theme < 0 ||
              val.theme > 7)
          )
            throw Error("主题编号无效");
        }
        ui.push([k, v]);
      }
    } else if (format === "study-preferences-1" && isLegacyAssetKey(k)) {
      legacyAssetCount++;
    } else {
      throw Error("未知配置项");
    }
  }
  const fonts = bundle.fonts.map(({ name, data }: SavedFont) => {
    if (!/^[\w\u3400-\u9fff.-]+$/.test(name)) throw Error("字体名称无效");
    if (typeof data !== "string") throw Error("字体数据无效");
    return {
      name,
      bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
    };
  });
  if (!ui.length && !fonts.length && !legacyAssetCount)
    throw Error("该配置为空，请在原来阅读的浏览器里导出。");

  // v1 JSON may contain pre-v2 reading assets. Merge them into SQLite without
  // overwriting existing values before touching device preferences.
  if (format === "study-preferences-1") {
    const lib = useLibrary();
    await lib.mergeLegacySettings(bundle.settings as Record<string, string>);
  }

  const old = settings();
  try {
    ui.forEach(([k, v]) => localStorage.setItem(k, v));
    if (fonts.length) {
      const db = await fontDb();
      await new Promise<void>((ok, no) => {
        const tx = db.transaction("fonts", "readwrite");
        tx.oncomplete = () => ok();
        tx.onabort = () => no(tx.error);
        for (const f of fonts) tx.objectStore("fonts").put(f, f.name);
      });
      db.close();
    }
  } catch (e) {
    for (const [k] of ui) localStorage.removeItem(k);
    for (const [k, v] of Object.entries(old)) localStorage.setItem(k, v);
    throw e;
  }
}
