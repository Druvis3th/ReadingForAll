// Both renderers use this module. PDF bytes never become a navigable URL.
globalThis.pdfCore = (() => {
  const chunkSize = 1 << 20, maxBytes = 64 * chunkSize;
  const base = new URL("/pdfjs/", location.href).href;
  let library;
  async function pdfjs() {
    if (!library) {
      const url = base + "pdf.js";
      library = import(/* @vite-ignore */ url).then(lib => {
        lib.GlobalWorkerOptions.workerSrc = base + "pdf.worker.js";
        return lib;
      });
    }
    return library;
  }
  const settings = {
    cMapUrl: base + "cmaps/", cMapPacked: true, standardFontDataUrl: base + "standard_fonts/",
    wasmUrl: base + "wasm/", iccUrl: base + "iccs/", isEvalSupported: false,
    enableXfa: false, maxImageSize: 32000000, canvasMaxAreaInBytes: 48000000,
    useWorkerFetch: true, stopAtErrors: true,
  };
  function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  function button(text, action) {
    const el = node("button", text);
    el.type = "button";
    el.onclick = action;
    return el;
  }
  async function timeout(job, ms = 30000) {
    let timer;
    try {
      return await Promise.race([job, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("PDF 处理超时，请检查文件或减少页数")), ms);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function outline(doc) {
    const entries = [];
    async function visit(items, depth) {
      if (depth > 12) return;
      for (const entry of items || []) {
        if (entries.length >= 4000) return;
        try {
          const dest = await pdfTextMap.pageLinks(doc,entry.dest);
          if (dest) entries.push({...dest, title:String(entry.title||"").slice(0,180), depth});
        } catch { /* An invalid bookmark need not discard the document. */ }
        await visit(entry.items, depth + 1);
      }
    }
    await visit(await doc.getOutline().catch(() => []), 0);
    return entries;
  }
  function validPage(view) {
    if (![view.width, view.height].every(x => Number.isFinite(x) && x > 0 && x <= 32000) ||
        Math.max(view.width/view.height, view.height/view.width) > 30)
      throw Error("页面尺寸异常，无法安全渲染");
  }
  async function analyze(file, progress, signal) {
    if (file.size < 8 || file.size > maxBytes) throw Error("请选择 64 MiB 以内的单个 PDF");
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    if (String.fromCharCode(...bytes.slice(0,5)) !== "%PDF-" ||
        !new TextDecoder().decode(bytes.slice(-65536)).includes("%%EOF"))
      throw Error("PDF 文件不完整或格式无效");
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      x => x.toString(16).padStart(2,"0")).join("");
    signal.throwIfAborted();
    const lib = await pdfjs();
    signal.throwIfAborted();
    const task = lib.getDocument({ ...settings, data: bytes });
    const cancel = () => task.destroy().catch(() => {});
    signal.addEventListener("abort", cancel, { once:true });
    try {
      const doc = await timeout(task.promise);
      if (doc.numPages < 1 || doc.numPages > 4000) throw Error("PDF 页数须为 1 至 4000 页");
      const [metadata, labels, toc] = await timeout(Promise.all([
        doc.getMetadata().catch(() => null), doc.getPageLabels().catch(() => null), outline(doc)
      ]));
      const pages = [], texts = [];
      let cover, chars = 0, readable = 0;
      const start = performance.now();
      for (let i=0; i<doc.numPages; i++) {
        signal.throwIfAborted();
        if (performance.now() - start > 180000) throw Error("索引超时，请分卷导入");
        progress("正在读取 PDF · " + (i+1) + " / " + doc.numPages);
        const page = await timeout(doc.getPage(i+1));
        const view = page.getViewport({scale:1});
        validPage(view);
        const content = await timeout(page.getTextContent());
        const text = pdfTextMap.normalize(content.items).join("");
        chars += text.length;
        if (chars > 12000000 || content.items.length > 90000) throw Error("PDF 文字层过大，请分卷导入");
        texts.push(text);
        if (text.trim()) readable++;
        const label = String(labels?.[i] || (i+1)).slice(0,40);
        const title = "第 " + label + " 页";
        pages.push({ title, label, width:view.width, height:view.height, rotation:page.rotate, text:!!text.trim() });
        if (!i) {
          const canvas = node("canvas");
          const vp = page.getViewport({scale:Math.min(280/view.width, 400/view.height)});
          canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
          await timeout(page.render({canvas, viewport:vp, annotationMode:0}).promise);
          cover = canvas.toDataURL("image/jpeg", .84);
          canvas.width = canvas.height = 0;
        }
        page.cleanup();
      }
      return {pdf:{version:1,textVersion:2,size:file.size,digest,pages,toc,readable}, texts, cover,
        title:metadata?.info?.Title || file.name.replace(/\.pdf$/i,""), author:metadata?.info?.Author || ""};
    } catch (e) {
      if (e.name === "PasswordException") throw Error("暂不支持需要密码的 PDF");
      if (e.name === "InvalidPDFException") throw Error("无法读取 PDF，请检查文件是否损坏");
      throw e;
    } finally {
      signal.removeEventListener("abort",cancel);
      await task.destroy().catch(() => {});
    }
  }
  async function commit(file, data, call, progress, signal) {
    const {token} = await call({op:"pdf_begin"});
    try {
      for (let pos=0; pos<file.size; pos+=chunkSize) {
        signal.throwIfAborted();
        const blob = file.slice(pos,pos+chunkSize);
        const encoded = await new Promise((resolve,reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(",")[1]);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        await call({op:"pdf_append",token,seq:pos/chunkSize,data:encoded});
        progress("正在写入 · " + Math.round(100*Math.min(file.size,pos+chunkSize)/file.size) + "%");
      }
      signal.throwIfAborted();
      progress("正在提交，请稍候…", true);
      return await call({op:"pdf_import",token,...data});
    } catch (e) {
      await call({op:"pdf_cancel",token}).catch(()=>{});
      throw e;
    }
  }
  // A detached dialog never confirms an upload. Share preview and validation on both clients.
  async function preview(host, file, meta, books, call) {
    const dialog = host.closest("dialog");
    const ctrl = new AbortController(), signal = ctrl.signal;
    const status = node("p","正在读取 PDF…");
    status.setAttribute("role","status");
    const cancel = button("取消",()=>ctrl.abort());
    const body = node("div",null,"pdfPreview");
    host.replaceChildren(body,status,cancel);
    const visible = () => { if (!host.isConnected || (dialog && !dialog.open)) ctrl.abort(); };
    const observer = new MutationObserver(visible);
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:["open"]});
    const update = (value, committing = false) => { status.textContent = value; cancel.disabled = committing; };
    try {
      const data = await analyze(file, update, signal);
      signal.throwIfAborted();
      const { pdf, texts, cover } = data;
      const existing = books.find(b=>b.stamp==="pdf:"+pdf.digest);
      const image = node("img");
      image.src = cover; image.alt = "PDF 首页预览";
      body.append(image,node("h3","PDF 导入预览"));
      const name = node("input"), author = node("input");
      for (const [el,label,value] of [[name,"书名",meta.name||data.title],[author,"作者",meta.author||data.author]]) {
        el.value = String(value).slice(0,180); el.maxLength = 180;
        const row = node("label",label); row.append(el); body.append(row);
      }
      body.append(node("p",pdf.pages.length+" 页 · "+pdf.readable+" 页可搜索 · "+
        (file.size/1048576).toFixed(2)+" MiB。书库和迁移包均会保存 PDF 原件，迁移前请将目标端升级到支持 PDF 的版本。"));
      if (pdf.readable < pdf.pages.length) body.append(node("p","无文字层的页面可查看和框选，暂不支持文字检索。"));
      const details = node("details");
      details.append(node("summary",pdf.toc.length ? "书签目录 · "+pdf.toc.length : "页码目录"));
      for (const item of pdf.toc.length ? pdf.toc : pdf.pages) {
        const line = node("div",item.title + (item.index == null ? "" : " · " + pdf.pages[item.index].title));
        line.style.paddingLeft = (item.depth||0)*12+"px"; details.append(line);
      }
      body.append(details);
      if (existing?.archived) throw Error("已归档，请在“已归档”中恢复《"+existing.name+"》");
      update(existing ? "书库已有《"+existing.name+"》，不会重复导入。" : "");
      const accept = button(existing?"打开已有图书":"确认导入",null);
      accept.className = "pill"; accept.id = "confirmPdfImport";
      body.append(accept);
      await new Promise((resolve,reject) => {
        signal.addEventListener("abort",()=>reject(signal.reason),{once:true});
        accept.onclick = () => {
          if (!existing && !name.value.trim()) return update("请填写书名");
          resolve();
        };
      });
      if (existing) return {open:existing.chapters[0].id};
      accept.disabled = name.disabled = author.disabled = true;
      const {cover:custom,...fields} = meta;
      return await commit(file,{pdf,texts,cover:custom ? (custom.startsWith("data:")?custom:"data:image/jpeg;base64,"+custom) : cover,
        meta:{...fields,name:name.value.trim(),author:author.value.trim()}},call,update,signal);
    } catch (e) {
      if (!signal.aborted) throw e;
      return null;
    } finally {
      observer.disconnect();
      host.replaceChildren();
    }
  }
  return {preview,chunkSize,maxBytes,pdfjs,node,button,settings,timeout,validPage};
})();
