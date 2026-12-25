globalThis.epubLayout = function(root, book, fetchImage) {
  const enabled = localStorage.getItem("epub-layout-" + book) === "1";
  const allowed = {
    "text-align": /^(left|right|center|justify|start|end)$/,
    "font-style": /^(italic|normal|oblique)$/,
    "font-weight": /^(bold|normal|[1-9]00)$/,
    "white-space": /^(pre-wrap|pre-line|normal)$/,
    "text-decoration": /^(underline|line-through|none)$/,
  };
  for (const key of ["text-indent","margin-top","margin-bottom","margin-left","margin-right","font-size"])
    allowed[key] = /^-?\d{1,2}(?:[.]\d{1,3})?(?:em|rem|px|%)$|^0$/;
  for (const el of root.querySelectorAll("[data-epub-style]")) {
    el.removeAttribute("style");
    if (!enabled) continue;
    for (const declaration of el.dataset.epubStyle.split(";")) {
      const [name,value] = declaration.toLowerCase().split(":").map(s=>s.trim());
      if (Object.hasOwn(allowed,name) && allowed[name].test(value)) el.style.setProperty(name,value);
    }
  }
  const requests = new Map();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const img = entry.target, digest = img.dataset.epubImage;
      observer.unobserve(img);
      if (!requests.has(digest)) requests.set(digest,fetchImage({op:"epub_image",book,digest}));
      requests.get(digest).then(({uri})=>{
        if (uri.startsWith("data:image/")) img.src=uri;
      }).catch(()=>{img.alt ||= "插图加载失败"});
    }
  }, {rootMargin:"800px"});
  root.querySelectorAll("img[data-epub-image]:not([src])").forEach(img=>observer.observe(img));
};
globalThis.epubToggle = function(book, enabled, fetchImage) {
  localStorage.setItem("epub-layout-"+book,enabled?"1":"0");
  for (const root of document.querySelectorAll("article[data-epub-book]")) {
    if (root.dataset.epubBook !== book) continue;
    const pane = root.closest(".pane"), top = pane.getBoundingClientRect().top;
    const anchor = [...root.querySelectorAll("p,h1,h2,h3,li,pre")].find(el=>el.getBoundingClientRect().bottom>top);
    const before = anchor?.getBoundingClientRect().top;
    globalThis.epubLayout(root,book,fetchImage);
    if (anchor) pane.scrollTop += anchor.getBoundingClientRect().top-before;
  }
};

globalThis.epubPlan = function(old, parts, notes) {
  const compact = text=>text.replace(/\s/g,"");
  const path = source=>source.slice(source.indexOf("!")+1);
  const texts = parts.map(part=>compact(part.text));
  const sources=parts.map(part=>path(part.source));
  const links = old.map(row=>{
    const text=compact(row.text), source=path(row.source);
    return parts.flatMap((part,index)=>{
      const other=texts[index];
      const same=source===sources[index];
      const contains=Math.min(text.length,other.length)>=8 && (text.includes(other)||other.includes(text));
      const score=(text && text===other?8:0)+(same?4:0)+(contains?2:0);
      return score?[{index,score}]:[];
    }).sort((a,b)=>b.score-a.score);
  });
  const ids=parts.map(()=>null), redirects={}, changes=[];
  const related=parts.map(()=>[]);
  links.forEach((list,i)=>list.forEach(({index})=>related[index].push(i)));
  const order=old.map((_,i)=>i).sort((a,b)=>(links[b][0]?.score||0)-(links[a][0]?.score||0));
  for(const i of order){
    const best=links[i][0];
    if(!best)continue;
    redirects[old[i].id]=best.index;
    if(!ids[best.index])ids[best.index]=old[i].id;
  }
  for(const row of old){
    const group=notes.filter(n=>n.chapter===row.id && n.quote && !n.deleted);
    let matched=0;
    for(const note of group){
      const hits=[];
      parts.forEach(({text},index)=>{
        let start=-1;
        while((start=text.indexOf(note.quote,start+1))>=0){
          const context=text.slice(0,start).endsWith(note.prefix||"") && text.slice(start+note.quote.length).startsWith(note.suffix||"");
          hits.push({index,start,context});
        }
      });
      const local=hits.filter(hit=>hit.index===redirects[row.id]);
      const scope=local.length?local:hits;
      const candidates=scope.length===1?scope:scope.filter(hit=>hit.context);
      const hit=candidates.length===1?candidates[0]:null;
      if(hit)matched++;
      changes.push({id:note.id,rev:note.rev,index:hit?.index??redirects[row.id]??0,start:hit?.start??-1});
    }
    if(group.length&&!matched)throw Error(row.title+"：整章批注无法定位，已停止升级");
  }
  if(!ids.some(Boolean))throw Error("未找到原书章节，请核对 EPUB");
  const pending=changes.filter(c=>c.start<0).length;
  const summary=["新增 "+related.filter(a=>!a.length).length,"删除 "+links.filter(a=>!a.length).length,
    "合并 "+related.filter(a=>a.length>1).length,"拆分 "+links.filter(a=>a.length>1).length,
    "批注 "+changes.length,"待重新关联 "+pending].join(" · ");
  return {ids,redirects,changes,summary};
};
