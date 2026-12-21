function styleMark(m, group, i) {
  const sorted = group.sort(
    (a, b) => indexOfLayer(b.layer) - indexOfLayer(a.layer),
  );
  const fills = sorted.filter(inkOnly),
    lines = sorted.filter((x) => !inkOnly(x));
  const opacity = (x) =>
    (all[x.layer].opacity / 100) *
    Math.pow(prefs.fade / 100, indexOfLayer(owner(i)) - indexOfLayer(x.layer));
  const color = (x) => colors[x.color || 0][1];
  const fillsCss = fills.map(
    (x, n) =>
      `color-mix(in srgb,${color(x)} ${opacity(x) * prefs.strength}% ,transparent) ${(n * 100) / fills.length}% ${((n + 1) * 100) / fills.length}%`,
  );
  m.style.background = fills.length
    ? "linear-gradient(to bottom," + fillsCss.join(",") + ")"
    : "transparent";
  if (lines.length) {
    m.style.textDecoration = `underline dashed color-mix(in srgb,${color(lines[0])} ${Math.max(35, opacity(lines[0]) * 115)}%,transparent) 2px`;
    m.style.textUnderlineOffset = "5px";
  }
  if (
    ws.diff &&
    ws.side === current.id &&
    group.some((x) => !visible(x, 1 - i))
  )
    m.classList.add("added");
  return lines;
}
function decorate(m, group, i, idx, root) {
  const lines = styleMark(m, group, i);
  const first = group.filter((x) => root.markStarts.get(x.id) === idx);
  if (first.length) {
    m.style.setProperty("--badge", layerColor(first[0].layer));
    m.classList.add("flag");
    if (lines.length > 1) m.dataset.count = lines.length;
  }
  m.onmouseenter = () => {
    clearTimeout(hoverWait);
    hoverWait = setTimeout(() => {
      if (
        !getSelection().isCollapsed ||
        (!pop.hidden && pop.dataset.mode === "edit") ||
        fly ||
        panel.open
      )
        return;
      inspect(m, group, i, root, false);
    }, 300);
  };
  m.onmouseleave = () => {
    clearTimeout(hoverWait);
    if (pop.dataset.mode === "hover")
      hoverWait = setTimeout(() => (pop.hidden = true), 280);
  };
  m.onclick = () => {
    if (getSelection().isCollapsed) inspect(m, group, i, root, true);
  };
}
let hoverWait;
pop.onmouseenter = () => clearTimeout(hoverWait);
pop.addEventListener("pointerdown", (e) => e.stopPropagation());
document.addEventListener(
  "wheel",
  () => {
    clearTimeout(hoverWait);
    if (!pop.matches(":hover")) pop.hidden = true;
  },
  { passive: true },
);
pop.onmouseleave = () => {
  if (pop.dataset.mode === "hover") pop.hidden = true;
};
function place(rect, mode) {
  pop.hidden = false;
  pop.dataset.mode = mode;
  pop.style.left =
    Math.max(6, Math.min(innerWidth - pop.offsetWidth - 6, rect.left)) + "px";
  pop.style.top =
    Math.max(
      4,
      rect.top > pop.offsetHeight + 10
        ? rect.top - pop.offsetHeight - 6
        : Math.min(innerHeight - pop.offsetHeight - 6, rect.bottom + 5),
    ) + "px";
}
function inspect(m, group, i, root, clicked) {
  if (!m.isConnected) return;
  const fill = group.find((x) => inkOnly(x) && x.layer === owner(i));
  const note = group.find((x) => !inkOnly(x));
  if (clicked && note) {
    selected = note.id;
    ws.layers = false;
    ws.right = true;
    ws.focus = false;
    activate(i);
    if (!$(".annotations")) {
      render(true);
      flash(selected);
      return;
    }
    flash(selected);
  }
  pop.innerHTML = group
    .map(
      (x) =>
        `<button class="detail" onclick="inspectItem('${x.id}',${i})"><i style="background:${layerColor(x.layer)}"></i><span><b>${esc(all[x.layer].title)}</b> · ${owner(i) === x.layer ? "当前" : "历史"} · ${inkOnly(x) ? esc(colors[x.color][0]) : "注释"}<small>${date(x.created)}　${esc(x.text.slice(0, 44))}</small></span>${svg("ChevronRight")}</button>`,
    )
    .join("");
  if (clicked && note && editable(note))
    pop.innerHTML +=
      '<div class="actions">' +
      btn("编辑", `edit('${note.id}')`) +
      btn("追加", `follow('${note.id}')`) +
      btn("删除注释", `removeComment('${note.id}')`) +
      "</div>";
  if (clicked && fill && editable(fill)) {
    picking = anchor(
      root.textContent,
      locate(root.textContent, fill),
      locate(root.textContent, fill) + fill.quote.length,
      by(fill.chapter),
    );
    pop.innerHTML += paintButtons(fill.color);
  }
  place(m.getBoundingClientRect(), clicked ? "edit" : "hover");
}
function inspectItem(id, i) {
  pop.hidden = true;
  activate(i);
  const x = all[id];
  if (owner(i) !== x.layer) setLayer(x.layer);
  if (!inkOnly(x)) jump(id, !!i);
  else flash(id);
}
function paintButtons(chosen = -1) {
  return `<div class="swatches">${colors.map(([n, c], i) => `<button title="${esc(n)}" aria-label="${esc(n)}" class="dot" style="background:${c}" data-last="${lastInk === i}" onclick="highlight(${i})">${chosen === i ? svg("Check") : ""}</button>`).join("")}${tool("Eraser", "擦除当前图层高亮", "highlight(-1)")}${btn("注释", "edit('',picking)")}${btn(linkSource ? "完成关联" : "关联", "connectSelection()")}${markMenu()}</div>`;
}
const undoStack = [],
  redoStack = [];
let painting = false;
function strokes(text) {
  return (noteIndex.byChapter.get(picking.chapter) || [])
    .filter(
      (x) =>
        x.chapter === picking.chapter && x.layer === activeLayer && inkOnly(x),
    )
    .map((x) => {
      const a = locate(text, x);
      return { a, b: a + x.quote.length, x };
    })
    .filter(
      (r) =>
        r.a >= 0 &&
        r.a < picking.start + picking.quote.length &&
        r.b > picking.start,
    );
}
function covered(ranges, color) {
  let edge = picking.start;
  for (const r of ranges
    .filter((r) => r.x.color === color)
    .sort((x, y) => x.a - y.a))
    if (r.a <= edge) edge = Math.max(edge, r.b);
  return edge >= picking.start + picking.quote.length;
}
async function highlight(color) {
  if (painting) return;
  if (color >= 0) {
    lastInk = color;
    save("lastInk", color);
  }
  const root = $('.pane[data-side="' + sideIndex + '"] article');
  if (!root || root.closest(".pane").dataset.key !== picking.chapter) return;
  if (!editable({ layer: activeLayer }) || all[activeLayer].visible === false)
    return tip("请选择可见、未锁定的图层");
  const s = root.textContent,
    a = picking.start,
    b = a + picking.quote.length;
  const hits = strokes(s),
    erase = color === -1 || covered(hits, color);
  const pieces = [];
  function fragment(start, end, col) {
    if (end <= start) return;
    const x = draft(anchor(s, start, end, by(picking.chapter)));
    pieces.push({
      ...x,
      id: crypto.randomUUID(),
      markType: "highlight",
      color: col,
    });
  }
  for (const r of hits) {
    fragment(r.a, a, r.x.color);
    fragment(b, r.b, r.x.color);
  }
  if (!erase) fragment(a, b, color);
  pop.hidden = true;
  getSelection().removeAllRanges();
  if (!hits.length && !pieces.length) return;
  const old = hits.map((r) => r.x),
    del = (x) => ({ ...x, deleted: true });
  const step = {
    layer: activeLayer,
    before: [...old, ...pieces.map(del)],
    after: [...old.map(del), ...pieces],
  };
  painting = true;
  try {
    await persist(...step.after);
    step.expected = step.after.map((x) => live[x.id].rev);
    undoStack.push(step);
    redoStack.length = 0;
    storeUndo();
    tip(erase ? "已擦除高亮 · Ctrl+Z 撤销" : "高亮已保存 · Ctrl+Z 撤销");
  } finally {
    painting = false;
  }
}
async function replay(undo) {
  const src = undo ? undoStack : redoStack,
    dst = undo ? redoStack : undoStack,
    t = src.at(-1);
  if (painting || !t) return tip("没有可操作的高亮");
  if (t.layer !== activeLayer)
    return tip("请切换至 " + (all[t.layer]?.title || "原图层"));
  const docs = undo ? t.before : t.after;
  if (docs.some((x, i) => live[x.id]?.rev !== t.expected[i]))
    return tip("标记已在其他操作中变化，无法覆盖");
  painting = true;
  try {
    await persist(...docs.map((x) => ({ ...x, rev: live[x.id].rev })));
    src.pop();
    dst.push(t);
    for (const stack of [src, dst])
      for (const op of stack)
        op.after.forEach((x, j) => {
          if (docs.some((y) => y.id === x.id)) op.expected[j] = live[x.id].rev;
        });
    storeUndo();
    tip(undo ? "已撤销高亮操作" : "已重做高亮操作");
  } finally {
    painting = false;
  }
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") pop.hidden = true;
  if (
    !(e.ctrlKey || e.metaKey) ||
    panel.open ||
    dlg.open ||
    e.target.closest("input,textarea,[contenteditable]")
  )
    return;
  if (["z", "y"].includes(e.key.toLowerCase())) {
    e.preventDefault();
    replay(e.key.toLowerCase() === "z" && !e.shiftKey);
  }
});
