function conceptSearch(id) {
  searchBook(all[id].title, "body");
}
function evolution(x) {
  if (!x.quote || !by(x.chapter)?.body || inkOnly(x)) return "";
  const c = by(x.chapter);
  if (!c.plain) {
    const el = document.createElement("article");
    el.innerHTML = c.body;
    c.plain = el.textContent;
  }
  const start = locate(c.plain, x);
  if (start < 0) return "";
  const group = (noteIndex.byChapter.get(x.chapter) || [])
    .filter((n) => {
      if (!visible(n) || n.chapter !== x.chapter || !n.quote || inkOnly(n))
        return false;
      const i = locate(c.plain, n);
      return i >= 0 && i < start + x.quote.length && i + n.quote.length > start;
    })
    .sort((a, b) => a.created - b.created);
  if (group.length < 2) return "";
  return `<details><summary>同一原文的思考 · ${group.length}</summary>${group.map((n) => `<div class="step"><small>${esc(all[n.layer]?.title)} · ${date(n.created)}</small><p>${esc(n.text)}</p>${btn("查看", `openDoc('${n.id}')`)}</div>`).join("")}</details>`;
}
function graph(root = "") {
  const candidates = notes.filter((n) => visible(n) && !inkOnly(n));
  const kinds = [
    ...new Set(candidates.flatMap((n) => edges(n).map((e) => e.type))),
  ];
  modal(
    "关系图谱",
    `<div class="actions">
 <select id="centerId" onchange="plot()">${opts([["", "全局图谱"], ...candidates.map((n) => [n.id, n.title])], root)}</select>
 <select id="depth" onchange="plot()">${opts(
   [
     [1, "一层"],
     [2, "两层"],
     [3, "三层"],
   ],
   2,
 )}</select>
 <select id="relation" onchange="plot()">${opts([["", "全部关系"], ...kinds.map((t) => [t, t])], "")}</select>
 <select id="graphBook" onchange="plot()">${opts([["", "全部图书"], ...bookOptions()], "")}</select>${bookFilters("graph", "plot()")}<select id="gl" onchange="plot()">${opts([["", "可见图层"], ...layers.slice(0, indexOfLayer(activeLayer) + 1).map((l) => [l.id, layerOptionLabel(l)])], "")}</select>
 </div><div class="actions"><input id="locateNode" placeholder="按名称定位节点" onkeydown="if(event.key==='Enter')focusNode()">${btn("定位", "focusNode()")}${btn("适应画布", "net?.fit()")}${btn("保存布局", "saveGraph()")}${btn("重排", "resetGraph()")}${btn("时间轴", "timeline()")}</div>
 <small id="graphInfo">单击查看引用 · 双击打开 · 拖动后固定</small><div id="graph"></div>`,
    true,
  );
  plot();
}
let graphNodes = [],
  graphKey = "";
function graphInfo(s) {
  $("#graphInfo").textContent = s;
}
function focusNode() {
  const term = $("#locateNode").value.trim().toLowerCase(),
    x = graphNodes.find((n) => n.title.toLowerCase().includes(term));
  if (!x) return graphInfo("没有找到匹配节点");
  net.selectNodes([x.id]);
  net.focus(x.id, { scale: 1.15, animation: true });
  graphInfo(x.title);
}
function saveGraph() {
  if (!net) return;
  assetState.graph_layouts[graphKey] = net.getPositions();
  markAsset("graph_layouts", 0);
  graphInfo("布局已保存");
}
function resetGraph() {
  assetState.graph_layouts[graphKey] = {};
  markAsset("graph_layouts", 0);
  plot();
}
let networkScript;
function loadNetwork() {
  if (window.vis) return Promise.resolve();
  if (!networkScript)
    networkScript = new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = "/vis-network.min.js";
      tag.onload = resolve;
      tag.onerror = () => {
        networkScript = null;
        reject(Error("图谱组件加载失败，请重试"));
      };
      document.head.append(tag);
    });
  return networkScript;
}
async function plot() {
  if (!window.vis) {
    const canvas = $("#graph");
    canvas.textContent = "正在加载图谱…";
    await loadNetwork();
    if (!canvas.isConnected || !panel.open) return;
    canvas.textContent = "";
  }

  net?.destroy();
  net = null;
  const root = $("#centerId").value,
    kind = $("#relation").value,
    l = $("#gl").value;
  let items = notes.filter(
    (x) =>
      (x.kind === "concept" ||
        (passesBook(identifyBook(x), "graph") &&
          (!$("#graphBook").value ||
            identifyBook(x) === books[+$("#graphBook").value]))) &&
      visible(x) &&
      !inkOnly(x) &&
      (!l || x.layer === l || x.kind === "concept"),
  );
  const allowed = new Set(items.map((n) => n.id));
  let links = items.flatMap((n) =>
    edges(n)
      .filter((e) => allowed.has(e.id) && (!kind || e.type === kind))
      .map((e) => ({ from: n.id, to: e.id, label: e.type, arrows: "to" })),
  );
  if (root) {
    const ids = new Set([root]);
    for (let i = 0; i < +$("#depth").value; i++) {
      const before = new Set(ids);
      for (const e of links)
        if (before.has(e.from) || before.has(e.to)) {
          ids.add(e.from);
          ids.add(e.to);
        }
    }
    items = items.filter((n) => ids.has(n.id));
    links = links.filter((e) => ids.has(e.from) && ids.has(e.to));
  } else if (kind) {
    const ids = new Set(links.flatMap((e) => [e.from, e.to]));
    items = items.filter((n) => ids.has(n.id));
  }
  graphNodes = items;
  if (!items.length) {
    $("#graph").textContent =
      "暂无匹配节点。可在注释中使用 [[概念]] 建立关联。";
    return;
  }
  graphKey = "graph-v3-" + [root, l, kind, $("#depth").value].join(".");
  const positions = assetState.graph_layouts[graphKey] || {},
    style = getComputedStyle(document.body);
  const nodes = new vis.DataSet(
    items.map((n) => ({
      id: n.id,
      label:
        (displayName(n) ? displayName(n).slice(0, 12) + "\n" : "") +
        n.title.slice(0, 19),
      shape: "box",
      margin: 9,
      borderWidth: n.id === root ? 3 : 1,
      color: {
        background: n.kind === "concept" ? "#b3dfce" : "#f4d798",
        border: style.getPropertyValue("--tone"),
      },
      font: { color: "#1b2621" },
      fixed: !!positions[n.id],
      ...positions[n.id],
    })),
  );
  net = new vis.Network(
    $("#graph"),
    { nodes, edges: links },
    {
      physics: { stabilization: { iterations: 130 } },
      edges: {
        color: style.getPropertyValue("--tone").trim(),
        font: { color: style.color, strokeColor: style.backgroundColor },
      },
    },
  );
  net.on("dragStart", (e) =>
    e.nodes.forEach((id) => nodes.update({ id, fixed: false })),
  );
  net.on("dragEnd", (e) =>
    e.nodes.forEach((id) =>
      nodes.update({ id, ...net.getPosition(id), fixed: true }),
    ),
  );
  net.on("click", (e) => {
    if (e.nodes.length) {
      const id = e.nodes[0];
      graphInfo(
        all[id].title +
          " · 反向引用 " +
          links.filter((y) => y.to === id).length +
          " · 双击打开",
      );
    }
  });
  net.on("doubleClick", (e) => {
    if (e.nodes.length) openDoc(e.nodes[0]);
  });
}
panel.addEventListener("close", () => {
  if (!panel.open) {
    net?.destroy();
    net = null;
  }
});
