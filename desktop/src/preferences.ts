// Runs in the source browser or desktop WebView. Only reader-owned keys are transferable.
interface FontRow {name:string;bytes:ArrayBuffer}
interface SavedFont {name:string;data:string}
  const fixed = new Set(
    "work layer favorites dark size last volume appearance profiles lastInk libraryName progressV3 treeOpen trail trailAt recentQ readingLog".split(
      " ",
    ),
  );
  const ours = (k:string) => fixed.has(k) || /^(last-|scroll-[01]|graph-v3-)/.test(k);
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
  function settings() {
    return Object.fromEntries(
      Object.keys(localStorage)
        .filter(ours)
        .map((k) => [k, localStorage[k]]),
    );
  }
  export async function download() {
    const bundle = {
      format: "study-preferences-1",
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
  export async function restore(file:File) {
    const bundle = JSON.parse(await file.text());
    if (
      bundle?.format !== "study-preferences-1" ||
      !Array.isArray(bundle.fonts)
    )
      throw Error("请选择由本书房导出的配置");
    const data = Object.entries(bundle.settings as Record<string,string>);
    for (const [k, v] of data) {
      if (!ours(k) || typeof v !== "string" || /[<>]/.test(k))
        throw Error("未知配置项");
      const val = JSON.parse(v);
      if (k === "work") {
        for (const panel of [val, ...(val.panes || [])]) {
          if (!Array.isArray(panel.tabs) || !Array.isArray(panel.pins))
            throw Error("工作区配置损坏");
          for (const id of [...panel.tabs, ...panel.pins])
            if (!/^[\w-]+$/.test(id)) throw Error("标签页 ID 无效");
        }
        for (const key of ["width", "rightWidth", "ratio", "active"])
          if (key in val && !Number.isFinite(val[key]))
            throw Error("布局参数无效");
        if (!["horizontal", "vertical"].includes(val.axis))
          throw Error("分屏配置无效");
      }
      if (
        k === "appearance" &&
        /[<>"']/.test(
          Object.values(val)
            .filter((x) => typeof x === "string")
            .join(""),
        )
      )
        throw Error("外观参数无效");
    }
    const fonts = bundle.fonts.map(({ name, data }:SavedFont) => {
      if (!/^[\w\u3400-\u9fff.-]+$/.test(name)) throw Error("字体名称无效");
      return {
        name,
        bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
      };
    });
    if (!data.length && !fonts.length)
      throw Error("该配置为空，请在原来阅读的浏览器里导出。");
    const old = settings();
    try {
      data.forEach(([k, v]) => localStorage.setItem(k, v));
      if (fonts.length) {
        const db = await fontDb();
        await new Promise((ok, no) => {
          const tx = db.transaction("fonts", "readwrite");
          tx.oncomplete = ok;
          tx.onabort = () => no(tx.error);
          for (const f of fonts) tx.objectStore("fonts").put(f, f.name);
        });
        db.close();
      }
    } catch (e) {
      data.forEach(([k]) => localStorage.removeItem(k));
      for (const [k, v] of Object.entries(old)) localStorage.setItem(k, v);
      throw e;
    }
  }
