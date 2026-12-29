// The viewer owns one bounded render window per reading pane.
globalThis.pdfReader = (() => {
  const {preview,chunkSize,maxBytes,pdfjs,node,button,settings,timeout,validPage}=pdfCore;
  const {coords,bounds,selection,expand,layerFor,anchorFor,pageLinks}=pdfTextMap;
  const sessions = new Map(), views = new Map(), preferences = new Map();
  function closeSession(slug,session) {
    if (sessions.get(slug)!==session) return;
    clearTimeout(session.timer);
    sessions.delete(slug);
    session.task.destroy().catch(()=>{});
  }

  function release(root) {
    const v = views.get(root);
    if (!v) return;
    views.delete(root);
    v.stop();
    v.bar.remove();
    root.classList.remove("pdfRoot");
    root.style.removeProperty("width");
    root.style.removeProperty("height");
    root.closest(".read")?.classList.remove("pdfRead");
    const session = sessions.get(v.slug);
    if (session && ![...views.values()].some(other => other.slug===v.slug)) {
      session.timer = setTimeout(() => closeSession(v.slug,session), 800);
    }
  }
  new MutationObserver(() => {
    for (const root of views.keys()) if (!root.isConnected) release(root);
  }).observe(document.body, {childList:true,subtree:true});

  async function documentFor(lib, book, call) {
    const slug = book.slug;
    let session = sessions.get(slug);
    if (session) {
      clearTimeout(session.timer);
      return session.doc;
    }
    const size = book.pdf.size;
    if (!(Number.isSafeInteger(size) && size > 0 && size <= maxBytes)) throw Error("PDF 大小无效");
    let fail;
    const failed = new Promise((_,reject)=>{ fail=reject; });
    class Ranges extends lib.PDFDataRangeTransport {
      abort() { this.stopped = true; }
      async requestDataRange(begin,end) {
        try {
          let result;
          for (let i=Math.floor(begin/chunkSize); i*chunkSize<end; i++) {
            if (this.stopped) return;
            const raw = new Uint8Array(await call({op:"pdf_chunk",id:slug,seq:i}));
            if (raw.length!==Math.min(chunkSize,size-i*chunkSize)) throw Error("PDF 分块不完整");
            const start = Math.max(begin,i*chunkSize), stop = Math.min(end,(i+1)*chunkSize);
            if (begin===i*chunkSize && end-begin===raw.length) result=raw;
            else {
              result ??= new Uint8Array(end-begin);
              result.set(raw.subarray(start-i*chunkSize,stop-i*chunkSize),start-begin);
            }
          }
          if (!this.stopped) this.onDataRange(begin,result);
        } catch(e) {
          if (this.stopped || sessions.get(slug)!==session) return;
          fail(e);
          closeSession(slug,session);
        }
      }
    }
    const task=lib.getDocument({...settings,range:new Ranges(size,new Uint8Array(0)),
      rangeChunkSize:chunkSize,disableStream:true,disableAutoFetch:true});
    session = {task,doc:Promise.race([task.promise,failed])};
    sessions.set(slug,session);
    session.doc.catch(()=>closeSession(slug,session));
    return session.doc;
  }

  function region(surface, rect, id) {
    const box=node("mark",null,"pdfRegion");
    if (id) box.dataset.ids=id;
    const [x,y,w,h]=rect;
    Object.assign(box.style,{left:x*100+"%",top:y*100+"%",width:w*100+"%",height:h*100+"%"});
    surface.append(box);
    return box;
  }
  const clamp = (n, min=0, max=1) => Math.max(min,Math.min(max,n));
  const resume = new Map();
  const pageUsers = new WeakMap();

  // PDF.js may give two panes the same page proxy. Only dispose the last use.
  function hold(page) {
    pageUsers.set(page,(pageUsers.get(page)||0)+1);
    return () => {
      const left = pageUsers.get(page)-1;
      pageUsers.set(page,left);
      if (!left) page.cleanup();
    };
  }

  function picking(surface, view, index) {
    let from, box;
    const point = e => coords(surface,e.clientX,e.clientY);
    surface.onpointerdown = e => {
      if (!view.boxing || e.button!==0) return;
      e.preventDefault();
      getSelection()?.removeAllRanges();
      surface.setPointerCapture(e.pointerId);
      view.dragging=true;
      view.cancelDrag=releasePointer;
      from = point(e);
    };
    surface.onpointermove = e => {
      if (!from) return;
      box?.remove();
      box = region(surface,bounds(from,point(e)));
    };
    const releasePointer = () => {
      from=null;
      box?.remove();
      view.dragging=false;
      view.cancelDrag=null;
      if (view.deferredResize && !view.boxing) view.resize();
    };
    surface.onpointercancel = surface.onlostpointercapture = () => {
      if (from) releasePointer();
    };
    surface.onpointerup = e => {
      if (!from) return;
      e.stopPropagation();
      const rect = bounds(from,point(e));
      releasePointer();
      view.toggleBox(false);
      if (rect[2]>.005 && rect[3]>.005) view.hooks.add(index,rect);
    };
  }

  // Only handle explicit PDF Link annotations. Never execute document actions,
  // open attachments or use an untrusted URL as an image or frame source.
  async function linkLayer(view, slot, page, viewport) {
    const links = await page.getAnnotations({intent:"display"}).catch(()=>[]);
    for (const entry of links) {
      if (slot.dead) return;
      if (entry.subtype!=="Link" || !entry.rect || entry.action || entry.attachment || entry.hasJSActions) continue;
      let uri;
      if (entry.url) {
        try { uri = new URL(entry.url); } catch { continue; }
        if (!["https:","http:"].includes(uri.protocol) || uri.username || uri.password) continue;
      }
      if (!entry.dest && !uri) continue;
      const [a,b,c,d] = viewport.convertToViewportRectangle(entry.rect);
      const link = button("",async () => {
        if (entry.dest) {
          try {
            const dest = await pageLinks(view.doc,entry.dest);
            if (dest && !slot.dead) return view.jump(dest.index,dest.top);
          } catch { /* User-visible fallback below. */ }
          view.message("无法定位文档中的链接");
        } else if (uri) {
          const msg = "是否在浏览器打开外部链接？\n"+uri.href;
          const ok = view.hooks?.confirm
            ? await view.hooks.confirm(msg)
            : typeof globalThis.askConfirm === "function"
              ? await globalThis.askConfirm(msg)
              : confirm(msg);
          if (ok) window.open(uri.href,"_blank","noopener,noreferrer");
        }
      });
      link.className="pdfLink";
      link.title=uri?.href || "前往文档中的位置";
      link.setAttribute("aria-label",link.title);
      Object.assign(link.style,{left:Math.min(a,c)+"px",top:Math.min(b,d)+"px",
        width:Math.abs(c-a)+"px",height:Math.abs(d-b)+"px"});
      slot.surface.append(link);
    }
  }

  function toolbar(view) {
    const bar = node("div",null,"pdfBar");
    bar.setAttribute("role","toolbar");
    bar.setAttribute("aria-label","PDF 阅读工具");
    const input = node("input");
    input.type="number"; input.min=1; input.max=view.pages.length;
    input.setAttribute("aria-label","跳转到物理页");
    input.onkeydown = e => {
      e.stopPropagation();
      if(e.key==="Enter") { view.jump(input.valueAsNumber-1); input.blur(); }
    };
    input.onblur = () => { input.value = view.index+1; };
    const prev=button("上页",()=>view.jump(view.index-1));
    const next=button("下页",()=>view.jump(view.index+1));
    const label=node("span",null,"pdfLabel");
    const tool=button("框选笔记",()=>view.toggleBox(!view.boxing));
    const flow=button("连续",()=>{
      view.prefs.flow=!view.prefs.flow;
      view.resize();
    });
    flow.title="切换连续滚动与单页阅读";
    const zoom=button("100%",()=>view.zoom("custom",1));
    zoom.title="恢复原始大小";
    const minus=button("−",()=>view.zoom("custom",view.scale/1.2));
    const plus=button("＋",()=>view.zoom("custom",view.scale*1.2));
    minus.setAttribute("aria-label","缩小");
    plus.setAttribute("aria-label","放大");
    bar.append(prev,input,node("span","/ "+view.pages.length),label,next);
    const toc=view.book.pdf.toc;
    if (toc?.length) {
      const menu=node("div",null,"pdfBookmarks");
      menu.popover="auto";
      const toggle=button("书签目录",()=>{
        if (menu.matches(":popover-open")) return menu.hidePopover();
        const box=toggle.getBoundingClientRect();
        menu.style.left=Math.max(8,Math.min(box.left,innerWidth-300))+"px";
        menu.style.top=Math.min(box.bottom+5,innerHeight*.52)+"px";
        menu.showPopover();
      });
      toggle.setAttribute("aria-haspopup","true");
      for (const item of toc) {
        const entry=button(item.title,()=>{menu.hidePopover();view.jump(item.index,item.top);});
        entry.style.paddingLeft=10+clamp(item.depth,0,12)*13+"px";
        entry.title="物理页 "+(item.index+1);
        menu.append(entry);
      }
      bar.append(toggle,menu);
    }
    const width=button("适宽",()=>view.zoom("width"));
    const fit=button("整页",()=>view.zoom("fit"));
    const state=node("small",null,"pdfStatus");
    state.setAttribute("role","status");
    bar.append(flow,width,fit,minus,zoom,plus,
      button("旋转",()=>{view.prefs.turn=(view.prefs.turn+90)%360; view.resize();}),
      tool,button("页笔记",()=>view.hooks.add(view.index,[.025,.025,.95,.035])),state);
    return {bar,tool,state,refresh(){
      const info=view.pages[view.index];
      prev.disabled=view.index===0;
      next.disabled=view.index===view.pages.length-1;
      if (document.activeElement!==input) input.value=view.index+1;
      label.textContent=String(info.label)===String(view.index+1)?"":info.label;
      label.title="原书页码 "+info.label;
      zoom.textContent=Math.round(view.scale*100)+"%";
      tool.setAttribute("aria-pressed",String(view.boxing));
      flow.setAttribute("aria-pressed",String(view.prefs.flow));
      width.setAttribute("aria-pressed",String(view.prefs.mode==="width"));
      fit.setAttribute("aria-pressed",String(view.prefs.mode==="fit"));
    }};
  }

  class View {
    constructor(root,book,index,call,hooks) {
      this.root=root;
      this.pane=root.closest(".pane");
      this.book=book;
      this.slug=book.slug;
      this.pages=book.pdf.pages;
      this.index=index;
      this.call=call;
      this.hooks=hooks;
      this.key=book.slug+":"+this.pane.dataset.side;
      this.prefs=preferences.get(this.key)||{mode:"width",scale:1,turn:0,flow:false};
      preferences.set(this.key,this.prefs);
      this.slots=new Map();
      this.jobs=[];
      this.running=0;
      this.boxing=false;
      this.controls=toolbar(this);
      this.bar=this.controls.bar;
      root.before(this.bar);
      root.closest(".read").classList.add("pdfRead");
      root.classList.add("pdfRoot");
      root.replaceChildren();
      this.onScroll=()=>{
        if (!this.frame) this.frame=requestAnimationFrame(()=>{
          this.frame=0;
          if (!this.stopped && this.layout) this.scroll();
        });
      };
      this.flush=()=>this.savePosition(true);
      this.cancelBox=e=>{
        if (e.key==="Escape" && this.boxing) {
          this.toggleBox(false);
          e.preventDefault();
          e.stopPropagation();
        }
      };
      window.addEventListener("keydown",this.cancelBox,true);
      this.pane.addEventListener("scroll",this.onScroll,{passive:true});
      window.addEventListener("pagehide",this.flush);
    }

    get scale(){return this.layout?.[this.index]?.scale || 1;}
    message(text){this.controls.state.textContent=text;this.controls.state.title=text;}
    status(){
      const slot=this.slots.get(this.index);
      this.message(slot?.error || (!slot?.ready ? "正在绘制…" :
        this.pages[this.index].text ? "" : "此页无文字层，暂不可检索"));
    }

    toggleBox(value) {
      this.boxing=value;
      this.root.classList.toggle("pdfBoxing",value);
      if (!value) {
        this.cancelDrag?.();
        if (!this.dragging && this.deferredResize) this.resize();
      }
      this.controls.refresh();
    }

    jump(index,top=null) {
      if (!Number.isInteger(index)||!this.pages[index]) return this.controls.refresh();
      if (!this.layout || !this.doc) return;
      this.toggleBox(false);
      if (!this.prefs.flow && index!==this.index) {
        this.focus(index);
        this.layoutPages();
      }
      this.move({index,top}).catch(e=>this.error(e));
    }

    async move(target) {
      if (this.stopped || !this.layout) return;
      const step=this.moving=Symbol();
      const {index,top}=target;
      const box=this.layout[index];
      let fraction=target.fraction || 0;
      if (Number.isFinite(top)) {
        const page=await timeout(this.doc.getPage(index+1));
        if(this.stopped || step!==this.moving) return;
        const vp=page.getViewport({scale:1,rotation:box.turn});
        const [,y]=vp.convertToViewportPoint(page.view[0],top);
        fraction=clamp(y/vp.height-.04);
      }
      if(this.stopped) return;
      this.focus(index);
      const offset=box.y+fraction*box.h;
      this.pane.scrollTop=offset;
      this.pane.scrollLeft=(target.left||0)*this.root.clientWidth;
      this.movedTo=[this.pane.scrollTop,this.pane.scrollLeft];
      this.window();
      this.report(false);
      await this.slots.get(this.index)?.done;
    }

    focus(index) {
      if(index===this.index) return;
      const old=this.index;
      this.index=index;
      this.hooks.focus(index,old);
      this.controls.refresh();
      this.status();
    }

    position() {
      const box=this.layout[this.index];
      return {index:this.index,fraction:clamp((this.pane.scrollTop-box.y)/box.h),
        left:this.pane.scrollLeft/Math.max(1,this.root.clientWidth)};
    }

    savePosition(immediate=false) {
      clearTimeout(this.saveTimer);
      const current=this.lastPosition;
      if (!current || this.hooks.readOnly() || !this.dirty) return;
      if (!immediate) {
        this.saveTimer=setTimeout(()=>this.savePosition(true),350);
        return;
      }
      this.dirty=false;
      this.call({op:"pdf_position",id:this.slug,chapter:this.book.chapters[current.index].id,
        fraction:current.fraction,view:{...this.prefs,left:current.left}}).catch(e=>{
        this.dirty=true;
        if (!this.stopped) this.message("无法保存页内位置 · "+(e.message||e));
      });
    }

    report(userScroll) {
      const box=this.layout[this.index];
      const position=this.position();
      const span=Math.max(0,box.h-this.visibleHeight);
      let percent=span ? Math.round(100*clamp((this.pane.scrollTop-box.y)/span)) : 100;
      if(this.prefs.flow && this.pane.scrollTop+this.visibleHeight<box.y+box.h-1 && !span) percent=0;
      if (!this.hooks.readOnly()) {
        resume.set(this.key,position);
        // The two panes keep separate live views, but only one reading
        // position per book is persisted. A passive reflow must not take it.
        const other=[...views.values()].find(v=>v!==this && v.slug===this.slug && v.root.isConnected);
        if (!other || userScroll || this.pane.closest(".frame.focused")) {
          if (other) {
            other.dirty=false;
            clearTimeout(other.saveTimer);
          }
          this.dirty=true;
          this.lastPosition=position;
          this.savePosition();
        }
      }
      this.hooks.progress(this.index,percent,userScroll);
    }

    scroll() {
      const moved=this.movedTo;
      this.movedTo=null;
      if (moved && moved[0]===this.pane.scrollTop && moved[1]===this.pane.scrollLeft) return;
      if (this.prefs.flow && !this.dragging) {
        const y=this.pane.scrollTop;
        const index=this.indexAt(y+Math.min(48,this.visibleHeight*.14));
        this.focus(index);
        this.window();
      }
      this.report(true);
    }

    indexAt(y) {
      let left=0,right=this.pages.length-1;
      while(left<right){
        const mid=(left+right+1)>>1;
        if (this.layout[mid].y<=y) left=mid;
        else right=mid-1;
      }
      return left;
    }

    zoom(mode,scale) {
      this.prefs.mode=mode;
      if (scale) this.prefs.scale=clamp(scale,.15,5);
      this.resize();
    }

    resize() {
      if (!this.doc || !this.layout || this.stopped) return;
      if (this.dragging || this.boxing) {
        this.deferredResize=true;
        return;
      }
      this.deferredResize=false;
      clearTimeout(this.resizeTimer);
      const position=this.position();
      this.layoutPages();
      this.move(position).catch(e=>this.error(e));
    }

    layoutPages() {
      for(const slot of this.slots.values()) this.remove(slot);
      const width=Math.max(120,this.pane.clientWidth-32);
      const height=this.visibleHeight=Math.max(96,this.pane.clientHeight-this.bar.offsetHeight-24);
      this.layout=[];
      let y=0,maxWidth=0;
      const prefs=this.prefs;
      const from=prefs.flow?0:this.index;
      const end=prefs.flow?this.pages.length:this.index+1;
      for (let i=from;i<end;i++) {
        const data=this.pages[i];
        validPage(data);
        const [w,h]=prefs.turn%180 ? [data.height,data.width] : [data.width,data.height];
        const desired=prefs.mode==="width"?width/w:prefs.mode==="fit"?Math.min(width/w,height/h):prefs.scale;
        const scale=Math.min(desired,12000/Math.max(w,h),Math.sqrt(12000000/(w*h)));
        const turn=(data.rotation+prefs.turn)%360;
        this.layout[i]={y,w:w*scale,h:h*scale,turn,scale};
        maxWidth=Math.max(maxWidth,w*scale);
        y+=h*scale+14;
      }
      const last=this.layout[end-1];
      const bottom=prefs.flow?Math.max(height-last.h,0):0;
      this.root.style.width=maxWidth+"px";
      this.root.style.height=(y-14+bottom)+"px";
      this.root.classList.toggle("pdfFlow",prefs.flow);
      this.controls.refresh();
    }

    window() {
      let start=this.index, end=start;
      if (this.prefs.flow) {
        const y=this.pane.scrollTop;
        start=Math.min(start,Math.max(0,this.indexAt(y)-1));
        end=Math.max(end,Math.min(this.pages.length-1,this.indexAt(y+this.visibleHeight)+1));
      }
      // Retain selected text while dragging between neighboring pages.
      const selection=getSelection();
      for(const [index,slot] of this.slots) {
        if (index>=start && index<=end) continue;
        if (this.slots.size<12 && !selection?.isCollapsed && selection?.containsNode(slot.el,true)) continue;
        this.remove(slot);
      }
      const list=[];
      for(let i=start;i<=end;i++) list.push(i);
      list.sort((a,b)=>Math.abs(a-this.index)-Math.abs(b-this.index));
      for(const i of list) if(!this.slots.has(i)) this.insert(i);
      this.status();
    }

    insert(i) {
      const box=this.layout[i],chapter=this.book.chapters[i];
      const el=node("div",null,"pdfPage");
      el.dataset.pdfPage=i+1;
      el.dataset.key=chapter.id;
      el.setAttribute("role","group");
      el.setAttribute("aria-label",chapter.title);
      Object.assign(el.style,{top:box.y+"px",width:box.w+"px",height:box.h+"px"});
      let finish;
      const done=new Promise(resolve=>{finish=resolve;});
      const slot={el,index:i,box,done,finish};
      this.slots.set(i,slot);
      const before=Array.from(this.root.children).find(x=>Number(x.dataset.pdfPage)>i+1);
      this.root.insertBefore(el,before||null);
      this.jobs.push(slot);
      this.pump();
    }

    remove(slot) {
      slot.dead=true;
      slot.render?.cancel();
      slot.layer?.cancel();
      slot.el.remove();
      if (slot.canvas) slot.canvas.width=slot.canvas.height=0;
      slot.drop?.();
      slot.finish();
      this.slots.delete(slot.index);
    }

    pump() {
      while(!this.stopped && this.running<2 && this.jobs.length) {
        const slot=this.jobs.shift();
        if(slot.dead) continue;
        this.running++;
        this.render(slot).catch(e=>{
          if (!slot.dead) {
            slot.error="无法绘制第 "+(slot.index+1)+" 页 · "+(e.message||e);
            slot.el.replaceChildren(node("p",slot.error,"pdfFailure"));
            if (slot.index===this.index) this.status();
          }
        }).finally(()=>{
          slot.finish();
          this.running--;
          this.pump();
        });
      }
    }
    async render(slot) {
      const {box,index}=slot;
      const page=await timeout(this.doc.getPage(index+1));
      if(slot.dead) return;
      slot.drop=hold(page);
      const vp=page.getViewport({scale:box.scale,rotation:0});
      validPage(page.getViewport({scale:1}));
      const surface=slot.surface=node("div",null,"pdfSurface");
      surface.dataset.rotation=box.turn;
      const translate=["","translateY(-100%)","translate(-100%,-100%)","translateX(-100%)"];
      Object.assign(surface.style,{width:vp.width+"px",height:vp.height+"px",
        transform:"rotate("+box.turn+"deg) "+translate[box.turn/90]});
      const canvas=slot.canvas=node("canvas");
      const text=slot.text=node("div",null,"pdfText");
      const limit=this.prefs.flow?5000000:12000000;
      const dpr=Math.min(devicePixelRatio||1,2,Math.sqrt(limit/(vp.width*vp.height)),15000/Math.max(vp.width,vp.height));
      canvas.width=Math.ceil(vp.width*dpr);
      canvas.height=Math.ceil(vp.height*dpr);
      canvas.setAttribute("aria-hidden","true");
      text.style.setProperty("--total-scale-factor",String(box.scale*page.userUnit));
      surface.append(canvas,text);
      slot.el.append(surface);
      picking(surface,this,index);
      const render=slot.render=page.render({canvas,viewport:vp,transform:[dpr,0,0,dpr,0,0],annotationMode:0});
      const prepareText=async()=>{
        const content=await page.getTextContent();
        if(slot.dead) return;
        const layer=slot.layer=new this.lib.TextLayer({textContentSource:content,container:text,viewport:vp});
        await layer.render();
        if (slot.dead) return;
        if (this.book.pdf.textVersion===2) {
          const parts=pdfTextMap.normalize(content.items);
          for (let i=0;i<layer.textDivs.length;i++) {
            if (layer.textDivs[i].textContent!==parts[i]) layer.textDivs[i].textContent=parts[i];
          }
        }
      };
      await timeout(Promise.all([render.promise,prepareText(),linkLayer(this,slot,page,vp)]));
      if (slot.dead) return;
      slot.ready=true;
      this.repaint(slot);
      canvas.dataset.ready="true";
      if (index===this.index) this.status();
    }

    repaint(slot) {
      if(!slot) {
        for (const page of this.slots.values()) if(page.ready) this.repaint(page);
        return;
      }
      const {text,surface,index}=slot;
      for (const mark of text.querySelectorAll("mark[data-ids]")) mark.replaceWith(mark.textContent);
      text.normalize();
      for (const rect of surface.querySelectorAll(".pdfRegion[data-ids]")) rect.remove();
      this.hooks.paint(text,index);
      for (const note of this.hooks.notes(index)) {
        if (note.pdfRect?.length!==4 || !note.pdfRect.every(Number.isFinite)) continue;
        const box=region(surface,note.pdfRect,note.id);
        box.title=note.title;
        if(this.hooks.inspect) box.onclick=()=>this.hooks.inspect(note,box,text);
      }
    }

    async start() {
      this.message("正在载入 PDF…");
      try {
        this.lib=await pdfjs();
        if (this.stopped) return;
        const local=resume.get(this.key);
        const [doc,saved]=await timeout(Promise.all([
          documentFor(this.lib,this.book,this.call),
          local ? null : this.call({op:"pdf_resume",id:this.slug}),
        ]));
        if (this.stopped) return;
        this.doc=doc;
        if (doc.numPages!==this.pages.length || this.pages.length!==this.book.chapters.length)
          throw Error("PDF 页索引与原件不符");
        const view=saved?.view;
        if (view && ["width","fit","custom"].includes(view.mode) && Number.isFinite(view.scale)
            && [0,90,180,270].includes(view.turn)) {
          Object.assign(this.prefs,{mode:view.mode,scale:clamp(view.scale,.15,5),
            turn:view.turn,flow:view.flow===true});
        }
        this.layoutPages();
        let target={index:this.index};
        if (local?.index===this.index) target=local;
        else if (saved?.chapter===this.book.chapters[this.index].id) {
          target.fraction=clamp(saved.fraction);
          if (Number.isFinite(view?.left)) target.left=clamp(view.left);
        }
        await this.move(target);
        if (this.stopped) return;
        let width=this.pane.clientWidth,height=this.pane.clientHeight,barHeight=this.bar.offsetHeight;
        this.observer=new ResizeObserver(()=>{
          const nextW=this.pane.clientWidth,nextH=this.pane.clientHeight,nextBar=this.bar.offsetHeight;
          if (width===nextW && height===nextH && barHeight===nextBar) return;
          const widthChanged=width!==nextW;
          width=nextW;
          height=nextH;
          barHeight=nextBar;
          if (!widthChanged && this.prefs.mode!=="fit" && !this.prefs.flow) {
            this.visibleHeight=Math.max(96,height-barHeight-24);
            return;
          }
          clearTimeout(this.resizeTimer);
          this.resizeTimer=setTimeout(()=>this.resize(),120);
        });
        this.observer.observe(this.pane);
        this.observer.observe(this.bar);
      } catch(e) {this.error(e);}
    }
    error(e) {
      if (this.stopped) return;
      this.message("无法显示 PDF · "+(e.message||e));
      this.controls.state.setAttribute("role","alert");
    }
    stop() {
      this.savePosition(true);
      this.stopped=true;
      clearTimeout(this.resizeTimer);
      cancelAnimationFrame(this.frame);
      this.observer?.disconnect();
      this.pane.removeEventListener("scroll",this.onScroll);
      window.removeEventListener("pagehide",this.flush);
      window.removeEventListener("keydown",this.cancelBox,true);
      for(const slot of this.slots.values()) this.remove(slot);
      this.jobs.length=0;
      this.root.classList.remove("pdfFlow","pdfBoxing");
    }
  }

  function mount(root,book,index,call,hooks) {
    release(root);
    const view=new View(root,book,index,call,hooks);
    views.set(root,view);
    return view.start();
  }
  function repaint(root) {
    views.get(root)?.repaint();
  }
  // Center only as far as the top of the target page. The active page and
  // sidebar must not switch to the preceding page for matches near the top.
  function reveal(target) {
    const el=target instanceof Range ? target.startContainer.parentElement : target;
    const page=el?.closest(".pdfPage");
    const view=views.get(page?.closest(".pdfRoot"));
    if (!view || !view.layout) return false;
    const index=Number(page.dataset.pdfPage)-1, box=view.layout[index];
    if (!box) return false;
    const pane=view.pane, bounds=pane.getBoundingClientRect();
    const rect=target.getClientRects()[0] || target.getBoundingClientRect();
    const offset=pane.scrollTop + rect.top-bounds.top-view.bar.offsetHeight-view.visibleHeight*.33;
    view.focus(index);
    pane.scrollTop=clamp(offset,box.y,box.y+Math.max(0,box.h-50));
    if (rect.left<bounds.left || rect.right>bounds.right)
      pane.scrollLeft+=rect.left-bounds.left-Math.max(12,(pane.clientWidth-rect.width)/2);
    view.movedTo=[pane.scrollTop,pane.scrollLeft];
    view.window();
    view.report(false);
    return true;
  }
  function active(root) {
    const view=views.get(root);
    return view?.book.chapters[view.index]?.id;
  }
  return {preview,mount,release,repaint,reveal,active,selection,expand,layerFor,anchorFor,exactOffset:pdfTextMap.exactOffset};
})();
