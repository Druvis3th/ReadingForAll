const readingLog = assetState.reading_log;
let lastTick = Date.now(),
  activity = Date.now();
function countReading() {
  const now = Date.now(),
    seconds = Math.floor((now - lastTick) / 1000);
  if (seconds < 1) return;
  lastTick = now;
  if (
    !current ||
    cut ||
    panel.open ||
    document.hidden ||
    !document.hasFocus() ||
    now - activity > 180000 ||
    seconds > 35
  )
    return;
  const k = sideIndex ? ws.side : current.id;
  if (!by(k)) return;
  const today = (readingLog[day(now)] ??= {});
  today[k] = (today[k] || 0) + seconds;
  markAsset("reading_log", 15000, false);
}
for (const event of ["pointerdown", "keydown", "wheel", "touchstart"])
  document.addEventListener(event, () => (activity = Date.now()), {
    passive: true,
  });
setInterval(countReading, 15000);
window.addEventListener("pagehide", countReading);
const sum = (a) => a.reduce((x, y) => x + y, 0);
function elapsed(n) {
  return n < 60 ? n + " 秒" : Math.floor(n / 60) + " 分钟";
}
function stats() {
  countReading();
  const total = sum(
    Object.values(readingLog).map((t) => sum(Object.values(t))),
  );
  const list = notes.filter((x) => x.kind === "note" && visible(x));
  const count = list.filter(inkOnly).length;
  const recent = Array.from({ length: 7 }, (_, i) => {
    let d = new Date();
    d.setDate(d.getDate() - 6 + i);
    let k = day(+d);
    return [k, sum(Object.values(readingLog[k] || {}))];
  });
  const max = Math.max(1, ...recent.map((x) => x[1]));
  modal(
    "阅读统计",
    `<div class="statTiles">
 ${[
   [elapsed(total), "累计阅读"],
   [Object.keys(readingLog).length, "阅读天数"],
   [
     chapters.filter((c) => progress[c.id] === 100).length +
       " / " +
       chapters.length,
     "已读章节",
   ],
   [count + " / " + (list.length - count), "可见高亮 / 注释"],
 ]
   .map(
     ([n, label]) => `<div><strong>${n}</strong><small>${label}</small></div>`,
   )
   .join("")}</div>
 <h3>近七天</h3><div class="chart">${recent.map(([k, n]) => `<div><small>${elapsed(n)}</small><i style="height:${3 + (n / max) * 88}px"></i><span>${k.slice(5)}</span></div>`).join("")}</div>
 <h3>分卷进度</h3>${books
   .map((b, i) => {
     const done = b.chapters.filter((c) => progress[c.id] === 100).length,
       avg = Math.round(
         sum(b.chapters.map((c) => progress[c.id] || 0)) / b.chapters.length,
       );
     return `<div class="row"><span>${esc(b.name)}</span><progress max="100" value="${avg}"></progress><small>${avg}% · 已读 ${done}/${b.chapters.length}</small></div>`;
   })
   .join(
     "",
   )}<p class="dim">进度按每章到达的最远位置估算。从本版开始在当前浏览器计时，页面失焦、弹窗开启或连续三分钟无操作时暂停。高亮与注释遵循当前图层和日期筛选。</p>`,
    true,
  );
}
function setReadingStatus() {
  const k = sideIndex ? ws.side : current.id;
  if (!by(k)) return;
  progress[k] = progress[k] === 100 ? 0 : 100;
  markAsset("progress", 300);
  render(true);
}
