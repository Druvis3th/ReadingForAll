let continuous = false,
  lastInk = get("lastInk") ?? 0;
function storeUndo() {
  const slim = (step) => ({
    layer: step.layer,
    expected: step.expected,
    before: step.before.map((x) => [x.id, x.rev || 1, !!x.deleted]),
    after: step.after.map((x) => [x.id, x.rev || 1, !!x.deleted]),
  });
  try {
    sessionStorage.setItem(
      "strokeHistory",
      JSON.stringify([
        undoStack.slice(-50).map(slim),
        redoStack.slice(-50).map(slim),
      ]),
    );
  } catch {}
}
function loadUndo() {
  const lists = JSON.parse(sessionStorage.getItem("strokeHistory") || "[]");
  const versions = new Map(historyData.map((x) => [x.id + ":" + x.rev, x]));
  function expand([id, rev, deleted]) {
    const x = versions.get(id + ":" + rev);
    if (!x) throw Error("version");
    return { ...x, deleted };
  }
  try {
    lists.forEach((list, i) =>
      list.forEach((op) => {
        if (!all[op.layer] || all[op.layer].deleted) return;
        const t = {
          ...op,
          before: op.before.map(expand),
          after: op.after.map(expand),
        };
        (i ? redoStack : undoStack).push(t);
      }),
    );
  } catch {
    undoStack.length = redoStack.length = 0;
  }
}
function compactLayers() {
  const removed = Object.values(all).filter(
    (l) =>
      l.kind === "layer" &&
      l.deleted &&
      l.inBin &&
      scopeOf(l) === scopeOf(all[activeLayer]),
  );
  const layer = all[activeLayer];
  if (!layer) return "此时尚无图层";
  const order =
    assetState.layer_orders[paneScope(sideIndex)] || ws.layerOrder || [];
  const display = [...layers].sort(
    (a, b) =>
      (order.indexOf(a.id) < 0 ? 999 : order.indexOf(a.id)) -
      (order.indexOf(b.id) < 0 ? 999 : order.indexOf(b.id)),
  );
  return `<div class="actions layerActions">${btn("＋ 图层", "newLayer()")}${btn("管理颜色", "manageColors()")}</div>
 <small class="layerHint">拖动排列 · 数字表示阅读顺序</small>
 <div class="layerRows">${display
   .map((l) => {
     const k = l.id,
       chosen = k === activeLayer;
     return `<section data-layer="${k}" draggable="true" ondragstart="event.dataTransfer.setData('layer',this.dataset.layer)" ondragover="event.preventDefault()" ondrop="dropLayer(event,this)" oncontextmenu="event.preventDefault();layerMenu(this.lastElementChild,'${k}')" onclick="if(!event.target.closest('button'))setLayer('${k}')" class="layerCard ${chosen ? "chosen" : ""}">
 <button class="eye" title="${l.visible ? "隐藏" : "显示"}" onclick="layerChange('${k}','visible')">${svg(l.visible ? "Eye" : "EyeOff")}</button>
 <button class="layerName" aria-pressed="${chosen}" onclick="setLayer('${k}')"><i style="background:${layerColor(k)}"></i><span>${indexOfLayer(k) + 1} · ${esc(l.title)}</span></button>
 <small>${notes.filter((x) => x.layer === k).length}</small>${l.locked ? svg("Lock") : chosen ? svg("Check") : ""}
 <button type="button" class="tool" title="图层操作" aria-label="图层操作" onclick="layerMenu(this,'${k}')">${svg("MoreHorizontal")}</button></section>`;
   })
   .join("")}</div>
 <div class="layerOptions"><b>${esc(layer.title)}</b>
 <label>标识颜色<input type="color" value="${layerColor(activeLayer)}" onchange="persist({...all[activeLayer],badge:this.value})"><span></span></label>
 <label>透明度<input type="range" value="${layer.opacity}" min="0" max="100" oninput="this.nextElementSibling.value=this.value+'%'" onchange="persist({...all[activeLayer],opacity:+this.value})"><output>${layer.opacity}%</output></label>
 <label>历史层<input type="range" min="10" max="100" value="${prefs.fade}" oninput="this.nextElementSibling.value=this.value+'%'" onchange="changePref('fade',+this.value)"><output>${prefs.fade}%</output></label>
 <div class="actions">${btn(slot().solo ? "显示全部" : "独显", `solo('${activeLayer}')`)}${btn(layer.locked ? "解锁" : "锁定", `layerChange('${activeLayer}','locked')`)}<button class="removeLayer" onclick="removeLayer(activeLayer)" ${layers.length < 2 || layer.locked || cut ? "disabled" : ""}>删除</button></div></div>
 ${removed.length ? `<details class="layerBin"><summary>图层回收站 · ${removed.length}</summary>${removed.map((l) => `<div class="row"><span>${esc(l.title)}</span>${cut ? "" : btn("恢复", `restoreLayer('${l.id}')`, "chip")}</div>`).join("")}</details>` : ""}`;
}
function dropLayer(e, el) {
  e.preventDefault();
  const k = e.dataTransfer.getData("layer");
  if (!layers.some((l) => l.id === k)) return;
  const ids = [...el.parentNode.children].map((row) => row.dataset.layer),
    idx = ids.indexOf(el.dataset.layer);
  ids.splice(ids.indexOf(k), 1);
  ids.splice(idx, 0, k);
  assetState.layer_orders[paneScope(sideIndex)] = ids;
  markAsset("layer_orders", 0);
  render(true);
}
function layerMenu(el, id) {
  const x = all[id],
    i = indexOfLayer(id);
  menu(el, [
    ["Layers", "重命名", () => newLayer(id)],
    ["Plus", "复制图层", () => copyLayer(id)],
    ["Lock", x.locked ? "解锁" : "锁定", () => layerChange(id, "locked")],
    ["Eye", "仅显示该层", () => solo(id), slot().solo && activeLayer === id],
    [
      "ChevronDown",
      "阅读顺序提前",
      () => reorder(i),
      false,
      i === 0 ? "已是第一层" : false,
    ],
    [
      "ArrowLeftRight",
      "移动标记到其他层",
      () => moveMarks(id),
      false,
      x.locked ? "请先解锁" : false,
    ],
    [
      "Layers",
      "合并到其他层",
      () => mergeLayers(id),
      false,
      layers.length < 2 ? "没有其他图层" : false,
    ],
    [
      "X",
      "删除图层",
      () => removeLayer(id),
      false,
      x.locked ? "请先解锁" : layers.length < 2 ? "至少保留一层" : false,
    ],
  ]);
}
async function copyLayer(id) {
  const title = await requestText("复制图层", all[id].title + " 副本");
  if (!title) return;
  const key = crypto.randomUUID(),
    items = notes.filter((n) => n.layer === id),
    map = new Map(items.map((n) => [n.id, crypto.randomUUID()]));
  const layer = {
    kind: "layer",
    scope: scopeOf(all[activeLayer]),
    title,
    id: key,
    opacity: all[id].opacity,
    visible: true,
    order: Math.max(...layers.map((x) => x.order || 0)) + 1,
  };
  await persist(
    layer,
    ...items.map((x) => ({
      ...x,
      id: map.get(x.id),
      rev: 0,
      layer: key,
      links: x.links?.map((e) => ({ ...e, id: map.get(e.id) || e.id })),
    })),
  );
  setLayer(key);
}
function moveMarks(id) {
  modal(
    "将本层全部标记移至",
    layers
      .filter((x) => x.id !== id && !x.locked)
      .map((x) => btn(x.title, `moveAll('${id}','${x.id}')`, "chip"))
      .join("") || "没有可写目标图层",
  );
}
async function moveAll(id, target) {
  const items = notes.filter((x) => x.layer === id);
  if (!(await askConfirm(`移动 ${items.length} 条标记并保留原图层？`))) return;
  await persist(...items.map((x) => ({ ...x, layer: target })));
  setLayer(target);
}
function initExperience() {
  Object.assign(glyphs, {
    Eye: '<path d="M2 12Q12-4 22 12Q12 28 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    EyeOff:
      '<path d="M3 3l18 18M2 12q3-5 5-5m3-2q7-2 12 7l-3 4M4 15q4 5 12 3"/>',
  });
  let timer;
  function wake() {
    document.body.classList.add("chromeOn");
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!fly) document.body.classList.remove("chromeOn");
    }, 2300);
  }
  document.addEventListener("pointermove", (e) => {
    if (ws.focus && e.clientY < 95) wake();
  });
  document.addEventListener("pointerdown", (e) => {
    if (ws.focus && e.clientY < 60) wake();
  });
  document.addEventListener("keydown", (e) => {
    if (
      panel.open ||
      dlg.open ||
      fly ||
      e.target.closest("input,textarea,[contenteditable]")
    )
      return;
    if (e.key === "Escape" && ws.focus && pop.hidden) layout("focus");
    if (e.key === "Escape") {
      continuous = false;
      document.body.classList.remove("continuous");
    }
    if (
      pop.hidden ||
      pop.dataset.mode !== "edit" ||
      !picking ||
      !pop.querySelector(".dot")
    )
      return;
    if (/^[1-6]$/.test(e.key)) highlight(+e.key - 1);
    if (e.key === "Delete") highlight(-1);
  });
  window.addEventListener("blur", () => {
    continuous = false;
    document.body.classList.remove("continuous");
  });
}
function togglePen() {
  continuous = !continuous;
  pop.hidden = true;
  document.body.classList.toggle("continuous", continuous);
  if (continuous) highlight(lastInk);
}
function markMenu() {
  return (
    btn("复制", "copySelection()") +
    btn("检索", "pop.hidden=true;searchBook(picking.quote.slice(0,160))") +
    btn("连续", "togglePen()")
  );
}
async function copySelection() {
  await navigator.clipboard.writeText(picking.quote);
  pop.hidden = true;
  tip("已复制原文");
}

async function removeComment(id) {
  pop.hidden = true;
  if (await askConfirm("仅将这条注释移入回收站？原文高亮会保留。"))
    await trash(id);
}
document.addEventListener("pointerdown", (e) => {
  if (ws.focus && peek && e.target.closest(".pane")) {
    peek = "";
    render(true);
  }
});
