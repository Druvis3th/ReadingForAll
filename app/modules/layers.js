function layerHtml() {
  return compactLayers();
}
async function removeLayer(id) {
  const layer = all[id];
  if (cut || layer.locked || layer.deleted || layers.length === 1) return;
  const items = notes.filter((x) => x.layer === id);
  const count = items.filter(inkOnly).length;
  if (
    !(await askConfirm(
      `将「${layer.title}」移入图层回收站？其中的 ${count} 处高亮和 ${items.length - count} 条注释将一起隐藏，可随图层恢复。已导出的 Markdown 文件会保留。`,
    ))
  )
    return;
  const others = layers.filter((l) => l.id !== id);
  const next =
    others.findLast(
      (l) => l.visible !== false && indexOfLayer(l.id) < indexOfLayer(id),
    ) ||
    others.find((l) => l.visible !== false) ||
    others[0];
  await api("save", { items: [{ ...layer, deleted: true, inBin: true }] });
  for (const pane of state)
    if (pane.savedLayers?.[scopeOf(layer)] === id)
      pane.savedLayers[scopeOf(layer)] = next.id;
  for (const pane of state)
    if (pane.layer === id) {
      pane.layer = next.id;
      pane.solo = false;
    }
  setLayer(owner(sideIndex));
  tip("已移入图层回收站");
}
async function restoreLayer(id) {
  const layer = all[id];
  if (!layer?.inBin || cut) return;
  await persist({ ...layer, deleted: false, inBin: false });
  setLayer(id);
  tip("已恢复图层及其标记");
}
async function layerChange(id, key) {
  let l = all[id];
  selected = "";
  await persist({ ...l, [key]: !l[key] });
}
async function newLayer(id) {
  let title = await requestText("图层名称", all[id]?.title || "");
  if (title)
    setLayer(
      await persist({
        kind: "layer",
        scope: scopeOf(all[activeLayer]),
        visible: true,
        opacity: 80,
        order: Math.max(0, ...layers.map((l) => l.order || 0)) + 1,
        ...all[id],
        title,
      }),
    );
}
function reorder(i) {
  let a = layers.slice();
  a.splice(i - 1, 0, a.splice(i, 1)[0]);
  return persist(...a.map((x, order) => ({ ...x, order })));
}
function mergeLayers(id) {
  modal(
    "将本图层的注释移入…",
    layers
      .filter((l) => l.id !== id && !l.locked)
      .map((x) => btn(x.title, `mergeInto('${id}','${x.id}')`, "chip"))
      .join("") || "没有可用的目标图层",
  );
}
async function mergeInto(id, target) {
  if (!(await askConfirm("确认合并？原图层将移入图层回收站。"))) return;
  await persist(
    ...notes
      .filter((x) => x.layer === id)
      .map((x) => ({ ...x, layer: target })),
    { ...all[id], deleted: true, inBin: true },
  );
  only = "";
  slot().solo = false;
  panel.close();
  setLayer(target);
}
