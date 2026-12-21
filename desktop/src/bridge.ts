import { invoke } from "@tauri-apps/api/core";
import { defineStore } from "pinia";
import { ref, computed, shallowRef } from "vue";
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
  label: string;
  format?: string;
  tags?: string;
  cover?: string;
  chapters: { id: string; title: string }[];
}
export const call = <T = unknown>(request: unknown) =>
  invoke<T>("study", { request });
export function read<T>(k: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(k) || "null") ?? fallback;
  } catch {
    return fallback;
  }
}
export const useLibrary = defineStore("library", () => {
  const books = shallowRef<Book[]>([]),
    home = ref(false),
    title = ref("我的书房"),
    progress = shallowRef<Record<string, number>>({}),
    last = ref(""),
    profile = ref(""),
    error = ref(""),
    started = ref(false);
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
        b.chapters.reduce((n, c) => n + (progress.value[c.id] || 0), 0) /
          Math.max(1, b.chapters.length),
      );
      const bookmark = read("last-" + b.slug, last.value);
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
      .find((c) => c.id === last.value),
  );
  async function start() {
    try {
      const result = await call<{ books: Book[]; profile: string }>({
        op: "catalog",
      });
      books.value = result.books;
      profile.value = result.profile;
      started.value=true;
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
    groups,
    filters,
    resume,
    error,
    started,
    start,
  };
});
