let returnView;
function setTime(t) {
  if (!cut && t)
    returnView = {
      panes: structuredClone(state),
      side: sideIndex,
      layout: structuredClone(ws),
      from,
      to,
      hash: location.hash,
    };
  if (!t && returnView) {
    const v = returnView;
    Object.assign(ws, v.layout);
    state.splice(0, 2, ...v.panes);
    ws.panes = state;
    sideIndex = v.side;
    from = v.from;
    to = v.to;
    history.replaceState(null, "", location.pathname + (v.hash || ""));
    returnView = null;
  }
  cut = t;
  selected = "";
  refresh();
  panel.close();
  render(true);
}
function groupsBy(unit) {
  const periods = new Map();
  for (const n of notes.filter((n) => n.kind === "note")) {
    let d = new Date(n.created);
    if (unit === 1) d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    if (unit >= 2) d.setDate(1);
    if (unit === 3) d.setMonth(0);
    const start = day(+d);
    if (unit === 1) d.setDate(d.getDate() + 6);
    if (unit === 2) d.setMonth(d.getMonth() + 1, 0);
    if (unit === 3) d.setMonth(11, 31);
    const end = day(+d);
    periods.set(start, [end, (periods.get(start)?.[1] || 0) + 1]);
  }
  $("#periods").innerHTML = [...periods]
    .sort()
    .reverse()
    .map(([a, [b, count]]) =>
      btn(
        a.slice(0, [10, 10, 7, 4][unit]) +
          (unit === 1 ? " 周" : "") +
          " · " +
          count,
        `from='${a}';to='${b}';selected='';panel.close();render(true)`,
        "chip",
      ),
    )
    .join("");
}
function timeline() {
  const min = historyData[0].at,
    max = Date.now();
  modal(
    "时间图层 · 历史回放",
    `<p>拖动查看历史状态，回放期间只读</p>
 <input type="range" id="slider" min="${min}" max="${max}" value="${cut || max}" oninput="previewTime(+this.value)">
 <p id="when"></p><div id="preview"></div><div class="actions">${btn("进入回放", "setTime(+$('#slider').value)", "pill")}${btn("返回现在", "setTime(0)")}</div>
 <h3>自动时间图层</h3><select onchange="groupsBy(+this.value)"><option value="2">按月</option><option value="0">按日</option><option value="1">按周</option><option value="3">按年</option></select><div class="actions" id="periods"></div><h3>按创建日期筛选</h3><div class="actions"><input type="date" id="from" value="${from}">至<input type="date" id="to" value="${to}"></div>
 <div class="actions">${["日", "周", "月", "年"].map((s, i) => btn("本" + s, `period(${i})`)).join("")}${btn("应用", "from=$('#from').value;to=$('#to').value;selected='';panel.close();render(true)", "chip")}${btn("清除", "from=to=only='';panel.close();render(true)")}</div>
 <h3>两个时间点对比</h3><div class="actions"><input type="datetime-local" step="1" id="a"><input type="datetime-local" step="1" id="b">${btn("对比", "compare()")}</div><div id="diff"></div>`,
    true,
  );
  groupsBy(2);
  previewTime(cut || max);
  const dt = (t) =>
    new Date(t - new Date(t).getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 19);
  $("#a").value = dt(min);
  $("#b").value = dt(max + 1000);
}
function atTime(x, snapshot) {
  const layer = snapshot[x.layer];
  return (
    x.kind === "note" &&
    !x.deleted &&
    layer &&
    !layer.deleted &&
    layer.visible !== false
  );
}
function previewTime(t) {
  let a = {};
  for (let x of historyData) if (x.at <= t) a[x.id] = x;
  $("#when").textContent =
    date(t) +
    " · " +
    Object.values(a).filter((x) => atTime(x, a)).length +
    " 条注释";
  $("#preview").innerHTML = Object.values(a)
    .filter((x) => atTime(x, a))
    .slice(-4)
    .reverse()
    .map(
      (x) => "<p>" + esc(x.title) + " · " + esc(x.text.slice(0, 70)) + "</p>",
    )
    .join("");
}
function period(i) {
  let d = new Date();
  $("#to").value = day(+d);
  if (i === 1) d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (i >= 2) d.setDate(1);
  if (i === 3) d.setMonth(0);
  $("#from").value = day(+d);
}
function compare() {
  $("#diff").innerHTML = ["a", "b"]
    .map((k) => {
      let arr = {};
      for (let x of historyData)
        if (x.at <= Date.parse($("#" + k).value)) arr[x.id] = x;
      return (
        "<div>" +
        Object.values(arr)
          .filter((x) => atTime(x, arr))
          .map(
            (x) =>
              `<section class="card"><small>${esc(arr[x.layer].title)} · ${date(x.at)}</small><h3>${esc(x.title)}</h3><blockquote>${esc(x.quote)}</blockquote>${esc(x.text)}</section>`,
          )
          .join("") +
        "</div>"
      );
    })
    .join("");
}
