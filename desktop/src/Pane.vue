<script setup lang="ts">
import {computed,ref,nextTick,watch,onMounted,onBeforeUnmount} from 'vue'
import {Bookmark,Library,Columns2,X,Pin,PinOff,Plus,Check,Eraser} from 'lucide-vue-next'
import {useStudy,put,uid,date,locate,type Doc,type Anchor} from './study'
import {call,useLibrary,read} from './bridge'
import {clean,anchor,stroke,paint,pen,lastInk,sourceTextOf,sourceTextWalker,sourceSelectionRange,isNonSourceNode} from './marks'
import {pluginHost,defaultHostApi,type SelectionAction} from './plugins/host'
import {BilingualController,type BilingualMode} from './plugins/bilingual'
import Note from './Note.vue'
import Picker, {type PickerOption} from './Picker.vue'
const {i}=defineProps<{i:number}>()
const app=useStudy(),lib=useLibrary(),ws=app.ws
const slot=ws.panes[i],key=computed(()=>app.key(i)),activeTid=computed(()=>app.activeTabId(i)),c=computed(()=>app.by[key.value])
const bilingual=new BilingualController()
const bilingualMode=computed<BilingualMode>({
 get:()=>slot.bilingualMode==='bilingual'||slot.bilingualMode==='translation'?slot.bilingualMode:'source',
 set:(v)=>{slot.bilingualMode=v}
})
const bilingualModes:[BilingualMode,string][]=[['source','原文'],['bilingual','双语'],['translation','译文']]
const pane=ref<HTMLElement>(),article=ref<HTMLElement>(),pct=ref(0),source=ref(''),busy=ref(false)
const marks=computed(()=>app.notes.filter(x=>x.chapter===key.value&&app.visible(x,i)))
const pages=computed(()=>app.chapters.filter(x=>(x.book.scope||'ismism')===(c.value?.book.scope||'ismism')&&!x.book.archived&&(!x.book.epub||x.i<x.book.epub.primary)))
const pos=computed(()=>pages.value.findIndex(x=>x.id===key.value))
const pop=ref<HTMLElement>(),pick=ref<Anchor>(),related=ref<Doc[]>([]),fixed=ref(false)
const editableNote=computed(()=>fixed.value?related.value.find(x=>!app.ink(x)&&app.editable(x)):undefined)
const coveredColor=computed(()=>{
 if(!pick.value||!c.value)return -1
 const a=pick.value.start,b=a+pick.value.quote.length,id=pick.value.chapter
 const text=c.value.book.pdf?(pdfReader.layerFor(article.value||null,id)?.textContent||raw):raw
 const activeId=app.owner(i)?.id
 if(!activeId)return -1
 const hits=app.notes
  .filter(d=>d.layer===activeId&&d.chapter===id&&app.ink(d))
  .map(x=>{const s=locate(text,x);return {x,a:s,b:s+(x.quote?.length||0)}})
  .filter(r=>r.a>=0&&r.a<b&&r.b>a)
 return app.colors.findIndex((_,col)=>{
  let edge=a
  for(const r of hits.filter(r=>(r.x.color||0)===col).sort((u,v)=>u.a-v.a))
   if(r.a<=edge)edge=Math.max(edge,r.b)
  return edge>=b
 })
})
function followNote(d:Doc){
 const {chapter,book,chapterTitle,quote,start,prefix,suffix,pdfBoxes,pdfRect}=d
 hide()
 app.edit(undefined,{chapter,book,chapterTitle,quote,start,prefix,suffix,pdfBoxes,pdfRect},'note',[{id:d.id,type:'补充'}])
}
async function removeNoteComment(d:Doc){
 hide()
 if(!(await app.askConfirm('仅将这条注释移入回收站？原文高亮会保留。',{title:'删除注释',confirmText:'移入回收站',danger:true})))return
 await app.save({...d,deleted:true})
 app.tip('已移入回收站')
}
async function createPaneLayer(){
 const name=(await app.askPrompt('新建图层','',{placeholder:'输入图层名称'}))?.trim();if(!name)return
 const g=app.group(i),id=uid()
 await app.save({kind:'layer',title:name,id,order:Math.max(0,...g.map(x=>x.order||0))+1,scope:g[0]?.scope,opacity:80,visible:true})
 app.switchLayer(id,i)
}
const layerOptions=computed<PickerOption[]>(()=>[
 ...app.group(i).map(l=>({
  value:l.id,
  label:l.title+(l.locked?' · 已锁定':'')+' · '+app.notes.filter(n=>n.layer===l.id).length,
  dot:app.badge(l.id),
 })),
 {value:'__new__',label:'＋ 新建图层',divider:true,action:()=>{void createPaneLayer()}},
 {value:'__manage__',label:'管理图层',action:()=>{ws.right=true;ws.layers=true;ws.focus=false}},
])
let wait=0,selWait=0,saveTimer=0,lastKey='',lastTid='',ticket=0,raw='',top=0,trTicket=0,lastRect:DOMRect|null=null
const selectionActions=computed(()=>pluginHost.selectionActions())
const trCard=ref<{state:'loading'|'ready'|'error';text:string;meta:string;error:string}|null>(null)
function later(){clearTimeout(selWait);selWait=window.setTimeout(selection,18)}
function cancel(){clearTimeout(wait)}
function copy(){if(pick.value)navigator.clipboard.writeText(pick.value.quote);hide()}
function hide(){clearTimeout(wait);clearTimeout(selWait);trTicket++;trCard.value=null;lastRect=null;pick.value=undefined;related.value=[]}
function dismiss(e:Event){if(!pop.value?.contains(e.target as Node))hide()}
function place(rect:DOMRect){
 lastRect=rect
 nextTick(()=>{const el=pop.value;if(!el)return
 el.style.left=Math.max(6,Math.min(innerWidth-el.offsetWidth-6,rect.left))+'px'
 el.style.top=Math.max(6,rect.top>el.offsetHeight+12?rect.top-el.offsetHeight-6:Math.min(rect.bottom+6,innerHeight-el.offsetHeight-6))+'px'})
}
async function runSelectionAction(action:SelectionAction,force=false){
 const a=pick.value,chapter=c.value
 if(!a||!chapter)return
 const seq=++trTicket
 trCard.value={state:'loading',text:'',meta:'正在翻译…',error:''}
 if(lastRect)place(lastRect)
 try{
  const res=await action.run({
   chapterId:a.chapter,
   bookSlug:chapter.book.slug,
   bookTitle:chapter.book.name,
   chapterTitle:a.chapterTitle,
   quote:a.quote,
   anchor:a,
   isPdf:!!chapter.book.pdf,
   force,
  },defaultHostApi)
  if(seq!==trTicket)return
  if(!res){trCard.value=null;return}
  trCard.value={state:'ready',text:res.text,meta:res.meta||'',error:''}
  if(lastRect)place(lastRect)
 }catch(e){
  if(seq!==trTicket)return
  trCard.value={state:'error',text:'',meta:'',error:e instanceof Error?e.message:String(e)}
  if(lastRect)place(lastRect)
 }
}
async function copyTranslation(){
 if(!trCard.value?.text)return
 await navigator.clipboard.writeText(trCard.value.text)
 app.tip('已复制译文','success')
}
function saveTranslationAsNote(){
 const a=pick.value,translated=trCard.value?.text||''
 if(!a||!translated)return
 hide()
 app.edit(undefined,a)
 if(app.draft)app.draft.text=translated
}
function selection(){
 if(app.dialog||app.at||!article.value)return
 const sel=getSelection()
 if(!sel||!sel.rangeCount||sel.isCollapsed)return
 const r=sel.getRangeAt(0)
 if(!article.value.contains(r.startContainer)||!article.value.contains(r.endContainer)||!r.toString().trim())return
 clearTimeout(wait)
 trTicket++;trCard.value=null
 if(c.value.book.pdf){
   pick.value=pdfReader.selection(article.value,r,c.value.book)
   if(!pick.value)return
 }else{
   const selRange=sourceSelectionRange(article.value,r)
   if(!selRange){hide();return}
   pick.value=anchor(c.value,raw,selRange.start,selRange.end)
 }
 fixed.value=true;related.value=[]
 if(pen.value&&!app.repair)return color(lastInk.value)
 place(r.getBoundingClientRect())
}
function paragraph(e:MouseEvent){
 if(isNonSourceNode(e.target as Node))return
 const el=(e.target as HTMLElement).closest('p,li,h2')
 if(el&&!isNonSourceNode(el)){getSelection()?.selectAllChildren(el);selection()}
}
async function color(n:number){
 if(!pick.value||busy.value)return
 const a=pick.value;busy.value=true;hide();getSelection()?.removeAllRanges()
 try{await stroke(c.value,raw,a,n,article.value)}finally{busy.value=false}
}
function inspect(e:MouseEvent,clicked=false){
 const el=(e.target as HTMLElement).closest('mark[data-ids]') as HTMLElement|null
 if(!el||!getSelection()?.isCollapsed||!clicked&&fixed.value&&(pick.value||related.value.length))return
 clearTimeout(wait)
 const show=()=>{
 if(!el.isConnected||!getSelection()?.isCollapsed)return
 related.value=el.dataset.ids!.split(' ').map(k=>app.docs[k]).filter(Boolean)
 fixed.value=clicked
 const note=related.value.find(x=>!app.ink(x)),fill=related.value.find(x=>app.ink(x)&&x.layer===app.owner(i)?.id)
 if(clicked&&note){app.selected=note.id;ws.layers=false;ws.right=true;nextTick(()=>document.querySelector('.annotations .chosen')?.scrollIntoView({block:'nearest'}))}
 if(clicked&&fill&&app.editable(fill)&&fill.chapter){
   const page=app.by[fill.chapter],layer=pdfReader.layerFor(article.value||null,fill.chapter)
   const text=page.book.pdf?(layer?.textContent||raw):raw,start=locate(text,fill),end=start+fill.quote!.length
   pick.value=page.book.pdf&&layer?pdfReader.anchorFor(page.book,page.i,layer,start,end):anchor(page,text,start,end)
 }
 place(el.getBoundingClientRect())
 }
 if(clicked)show();else wait=window.setTimeout(show,300)
}
function leave(){clearTimeout(wait);if(!fixed.value)wait=window.setTimeout(hide,230)}
async function connect(){
 const a=pick.value;if(!a)return
 const target=app.linkStart
 const id=uid()
 const saved=await app.save({...a,id,kind:'note',title:a.quote.slice(0,24).replace(/\s/g,' '),text:'',markType:'annotation',layer:app.active.id,links:target?[{id:target,type:'关联'}]:[]})
 if(!target){app.linkStart=saved||id;app.tip('已记录关联起点，请在目标原文选词并完成关联');hide();return}
 app.linkStart='';app.selected=saved||id;hide()
 app.tip('关联已建立，请确认关系类型或补充批注')
 app.open('linkEdit',saved||id)
}
async function rebind(){
 const x=app.docs[app.repair]
 if(!app.group(i).some(l=>l.id===x.layer))return app.tip('请回到原书重新选择')
 await app.save({...x,...pick.value,pending:false,original:x.original||x.quote})
 app.repair='';hide()
}
function repaint(){
 const root=article.value,chapter=c.value
 if(!root||!chapter)return
 if(chapter.book.pdf){
   bilingual.destroy()
   if(pdfReader.active(root)===chapter.id){pdfReader.repaint(root);return}
   const book=chapter.book
   const notes=(index:number)=>app.notes.filter(x=>x.chapter===book.chapters[index].id&&app.visible(x,i))
   delete root.dataset.epubBook
   return pdfReader.mount(root,book,chapter.i,call,{
     readOnly:()=>!!app.at,
     confirm:(msg:string)=>app.askConfirm(msg,{title:'打开外部链接',confirmText:'在浏览器打开'}),
     notes,
     paint(layer,index){
       if(book.chapters[index].id===key.value)raw=layer.textContent||''
       paint(layer,notes(index),i,app)
     },
     add(index,rect){
       const page=book.chapters[index]
       app.activate(i)
       app.edit(undefined,{chapter:page.id,book:book.name,chapterTitle:page.title,pdfRect:rect})
       if(app.draft)app.draft.title=page.title
     },
     focus(index){
       if(!root.isConnected)return
       const id=book.chapters[index].id
       if(i)ws.side=id;else ws.last=id
       app.syncPaneTab(i,id,'replace')
       if(!app.at)lib.rememberRead(id,book.slug).catch(app.tip)
     },
     progress(index,percent,scroll){
       const id=book.chapters[index].id
       if(id!==key.value)return
       pct.value=percent
       if(scroll&&!app.at&&percent>(lib.progress[id]||0))lib.advanceProgress(id,percent)
     }
   })
 }
 pdfReader.release(root)
 bilingual.detach()
 root.innerHTML=source.value;raw=sourceTextOf(root)
 paint(root,marks.value,i,app)
 if(c.value?.book.epub){
   root.dataset.epubBook=c.value.book.slug
   epubLayout(root,c.value.book.slug,call)
 }else delete root.dataset.epubBook
 if(pane.value&&bilingualMode.value!=='source'){
   void bilingual.mount(pane.value,root,chapter.id,bilingualMode.value,chapter.book.name)
 }
}
function flush(){
 if(lastKey&&!app.at&&!app.by[lastKey]?.book.pdf){
  put('scroll-'+i+lastKey,top)
  if(lastTid)put('scroll-tab-'+lastTid,top)
 }
}
function scroll(){
 const p=pane.value;if(!p||!lastKey)return
 hide();top=p.scrollTop
 const ratio=top/Math.max(1,p.scrollHeight-p.clientHeight)
 if(!c.value?.book.pdf){
 pct.value=Math.min(100,Math.round(100*ratio))
 if(!app.at){if(c.value&&pct.value>(lib.progress[lastKey]||0))lib.advanceProgress(lastKey,pct.value)
 clearTimeout(saveTimer);saveTimer=window.setTimeout(flush,180)}
 }
 if(ws.side===ws.last&&ws.link){
 const other=document.querySelector<HTMLElement>('.pane[data-side="'+(1-i)+'"]')
 if(other){const target=ratio*(other.scrollHeight-other.clientHeight);if(Math.abs(other.scrollTop-target)>1)other.scrollTop=target}
 }
}
function reveal(){
 const root=article.value,p=pane.value,t=app.jumpTarget
 if(!p||!root||!t||t.i!==i)return
 if(t.epub){
 if(t.epub.chapter===key.value){
 const anchor=t.epub.anchor
 const dest=anchor&&[...root.querySelectorAll<HTMLElement>('[data-epub-anchor]')].find(el=>el.dataset.epubAnchor===anchor)
 if(dest)p.scrollTop+=dest.getBoundingClientRect().top-p.getBoundingClientRect().top
 else if(!anchor)p.scrollTop=0
 else app.tip('此书内链接无法定位')
 }
 }else if(t.id){
 const mark=root.querySelector<HTMLElement>('mark[data-ids~="'+CSS.escape(t.id)+'"]')
 if(mark){if(!pdfReader.reveal(mark))mark.scrollIntoView({block:'center'});mark.animate([{outline:'3px solid #dc8930'},{outline:'3px solid transparent'}],1600)}
 else app.open('rematch',t.id)
 }else if(t.term){
 const layer=pdfReader.layerFor(root,key.value)
 if(!layer)return
 let k=-1;const plain=sourceTextOf(layer),text=plain.toLowerCase(),q=t.term.toLowerCase()
 for(let n=0;n<=(t.index||0);n++){k=text.indexOf(q,k<0?0:k+q.length);if(k<0)return}
 const w=sourceTextWalker(layer),r=new Range();let off=0
 while(w.nextNode()){const node=w.currentNode as Text
 if(k>=off&&k<off+node.length)r.setStart(node,k-off)
 if(k+q.length>off&&k+q.length<=off+node.length){r.setEnd(node,k+q.length-off);break}
 off+=node.length}
 if(!pdfReader.reveal(r))p.scrollTop+=r.getBoundingClientRect().top-p.getBoundingClientRect().top-p.clientHeight*.35
 const highlight=new Highlight(r)
 CSS.highlights.set('match',highlight)
 setTimeout(()=>{if(CSS.highlights.get('match')===highlight)CSS.highlights.delete('match')},8000)
 if(t.annotate){
   const page=c.value
   app.edit(undefined,page.book.pdf?pdfReader.anchorFor(page.book,page.i,layer,k,k+q.length):anchor(page,plain,k,k+q.length))
 }
 }else p.scrollTop=read('scroll-'+i+key.value,0)
 app.jumpTarget=undefined
}
function articleClick(e:MouseEvent){
 const link=(e.target as Element).closest<HTMLAnchorElement>('a[data-epub-link]')
 const book=c.value?.book
 if(!link||!book?.epub)return inspect(e,true)
 e.preventDefault()
 try{
 const [index,anchor]=JSON.parse(link.dataset.epubLink!)
 if(Number.isInteger(index)&&typeof anchor==='string'&&book.chapters[index]){
 app.epubGo(book.chapters[index].id,anchor,i)
 return
 }
 }catch{}
 app.tip('此书内链接无法定位')
}
let loading=false
async function load(k:string){
 if(article.value&&pdfReader.active(article.value)===k){
   lastKey=k
   raw=pdfReader.layerFor(article.value,k)?.textContent||''
   return
 }
 const seq=++ticket;flush();hide();bilingual.destroy();lastKey='';source.value='';loading=true
 if(article.value)pdfReader.release(article.value)
 const page=app.by[k]
 if(!page){loading=false;return}
 if(!page.book.pdf){
   const html=await app.body(k)
   if(seq!==ticket)return
   source.value=clean(html)
 }
 await nextTick()
 if(seq!==ticket||!pane.value)return
 await repaint()
 if(seq!==ticket||!pane.value)return
 lastKey=key.value;lastTid=activeTid.value
 if(!page.book.pdf){
   const savedTab=lastTid?read<number|null>('scroll-tab-'+lastTid,null):null
   top=savedTab!==null?savedTab:read('scroll-'+i+k,0);pane.value.scrollTop=top
   pct.value=Math.round(100*top/Math.max(1,pane.value.scrollHeight-pane.value.clientHeight))
 }
 loading=false;reveal()
}
watch(key,load)
watch(activeTid,(tid)=>{
 if(!tid||tid===lastTid||loading||!pane.value)return
 flush()
 lastTid=tid
 if(!c.value?.book.pdf){
  const savedTab=read<number|null>('scroll-tab-'+tid,null)
  top=savedTab!==null?savedTab:read('scroll-'+i+key.value,0)
  pane.value.scrollTop=top
  pct.value=Math.round(100*top/Math.max(1,pane.value.scrollHeight-pane.value.clientHeight))
 }
})
watch(bilingualMode,(mode)=>{
 if(loading||!pane.value||!article.value||!c.value||c.value.book.pdf)return
 bilingual.setMode(pane.value,article.value,c.value.id,mode,c.value.book.name)
})
watch(()=>app.jumpTarget,()=>nextTick(()=>{if(!loading)reveal()}))
watch([marks,()=>app.colors,()=>app.prefs.fade,()=>app.prefs.strength,()=>ws.diff,()=>ws.panes.map(x=>x.layer)],()=>{if(!loading)repaint()},{flush:'post'})
function keys(e:KeyboardEvent){
 if(e.key==='Escape'){
  const had=!!pick.value||related.value.length>0||pen.value
  hide();pen.value=false
  if(had){e.preventDefault();e.stopImmediatePropagation()}
  return
 }
 if(i!==ws.active||app.dialog||!pick.value)return
 if(/^[1-6]$/.test(e.key))color(+e.key-1)
 if(e.key==='Delete')color(-1)
}
onMounted(()=>{load(key.value);document.addEventListener('pointerdown',dismiss);document.addEventListener('keydown',keys,true);window.addEventListener('pagehide',flush)})
onBeforeUnmount(()=>{bilingual.destroy();if(article.value)pdfReader.release(article.value);ticket++;flush();clearTimeout(wait);clearTimeout(selWait);clearTimeout(saveTimer);document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',keys,true);window.removeEventListener('pagehide',flush)})
function closeSide(){ws.side='';app.activate(0)}
function drop(e:DragEvent,targetIdx?:number){
 const raw=e.dataTransfer?.getData('study-tab')
 if(!raw)return
 try{
  const parsed=JSON.parse(raw)
  if(Array.isArray(parsed)&&Number.isInteger(parsed[0])&&Number.isInteger(parsed[1]))
   app.moveTab(parsed[0],parsed[1],i,targetIdx)
 }catch{}
}
</script>
<template>
<section class="frame" :class="{focused:i===ws.active}" @pointerdown="app.activate(i)">
<div v-if="ws.side" class="tabs" @dragover.prevent @drop.prevent="drop($event)">
<div v-for="(k,idx) in slot.tabs" :key="slot.tabIds[idx]||idx" :data-tab="k" :data-index="idx" :class="{here:idx===slot.activeTab}" draggable="true" @dragstart="$event.dataTransfer?.setData('study-tab',JSON.stringify([i,idx]))" @drop.prevent.stop="drop($event,idx)">
<button class="tool tabAction" :class="{active:slot.pins.includes(slot.tabIds[idx])}" :title="slot.pins.includes(slot.tabIds[idx])?'取消固定':'固定'" @click="app.pinTab(i,idx)"><PinOff v-if="slot.pins.includes(slot.tabIds[idx])"/><Pin v-else/></button>
<a :title="app.title(k)" @click="app.selectTab(i,idx)">{{app.title(k)}}</a><button class="tool tabAction" title="对照" @click="app.go(k,1-i)"><Columns2/></button>
<button v-if="!slot.pins.includes(slot.tabIds[idx])" class="tool tabAction tabClose" title="关闭标签页" @click="app.closeTab(i,idx)"><X/></button></div>
<button type="button" class="tool addTab" title="新建标签页（复制当前页面）" aria-label="新建标签页" @click="app.newTab(i)"><Plus/></button></div>
<div class="toolbar panehead"><button v-if="i" class="tool" title="关闭分屏" @click="closeSide"><X/></button><button v-else class="tool" @click="app.go('home')" title="返回书房"><Library/></button>
<small class="bookHint">{{c?.book.name||'笔记'}}</small>
<Picker :model-value="app.owner(i)?.id||''" :options="layerOptions" :dot="app.owner(i)?app.badge(app.owner(i)!.id):''" trigger-class="layerpick" aria-label="切换图层" @update:model-value="app.switchLayer(String($event),i)"/>
 <span class="push"></span>
 <div v-if="c&&!c.book.pdf" class="segmented bilingualToggle" role="group" aria-label="对照视图">
  <button v-for="[m,label] in bilingualModes" :key="m" type="button" :data-mode="m" :class="{active:bilingualMode===m}" :aria-pressed="bilingualMode===m" @click="bilingualMode=m">{{label}}</button>
 </div>
 <button v-if="c" class="readStatus" @click="lib.toggleRead(key)">{{lib.progress[key]===100?'已读':'标为已读'}}</button>
<button v-if="c" class="tool" :title="c.book.pdf?'收藏本页':'收藏章节'" @click="app.favorite(key)" :class="{active:app.favorites.includes(key)}"><Bookmark/></button><small class="percent">{{pct}}%</small></div>
<div class="pane" ref="pane" :data-side="i" :data-key="key" @scroll.passive="scroll"><div class="read">
<article v-if="c" ref="article" @pointerup="later" @dblclick="paragraph" @mouseover="inspect($event)" @mouseout="leave" @click="articleClick"></article>
<Note v-else-if="app.doc(key)&&app.visible(app.doc(key)!,i)" :item="app.doc(key)!" full/>
<footer v-if="pos>=0"><button v-if="pos>0" @click="app.go(pages[pos-1].id,i,true,$event.ctrlKey||$event.metaKey)" @auxclick.middle.prevent="app.go(pages[pos-1].id,i,true,true)">← 上一章</button><button v-if="pages[pos+1]" @click="app.go(pages[pos+1].id,i,true,$event.ctrlKey||$event.metaKey)" @auxclick.middle.prevent="app.go(pages[pos+1].id,i,true,true)">下一章 →</button></footer>
</div></div><div class="positionBar" :style="{transform:'scaleX('+pct/100+')'}"></div>
<Teleport to="body"><div v-if="pick||related.length" ref="pop" id="pop" @mouseenter="cancel" @mouseleave="leave">
<button class="detail" v-for="d in related" :key="d.id" @click="app.switchLayer(d.layer!,i);if(!app.ink(d))app.jump(d,i);hide()"><i :style="{background:app.badge(d.layer!)}"/><span><b>{{app.docs[d.layer!]?.title}}</b> · {{app.owner(i)?.id===d.layer?'当前':'历史'}} · {{app.ink(d)?app.colors[d.color||0][0]:'注释'}}<small>{{date(d.created)}}　{{d.text?.slice(0,45)}}</small></span></button>
<div v-if="editableNote" class="actions popNoteActions"><button @click="app.edit(editableNote);hide()">编辑</button><button @click="followNote(editableNote)">追加</button><button @click="removeNoteComment(editableNote)">删除注释</button></div>
<div v-if="pick" class="swatches"><button v-if="app.repair" @click="rebind">确认重新定位</button>
<template v-else><button class="dot" v-for="([name,col],j) in app.colors" :key="j" :style="{background:col}" :title="name" :data-last="lastInk===j" @click="color(j)"><Check v-if="coveredColor===j"/></button>
<button class="tool" title="擦除当前图层高亮" @click="color(-1)"><Eraser/></button><button @click="app.edit(undefined,pick);hide()">注释</button><button @click="connect">{{app.linkStart?'完成关联':'关联'}}</button>
<button @click="copy">复制</button><button @click="app.query=pick.quote.slice(0,160);app.open('search');hide()">检索</button><button v-for="act in selectionActions" :key="act.id" class="popTranslateBtn" :title="act.title||act.label" @click="runSelectionAction(act)">{{act.label}}</button><button @click="pen=true;color(lastInk)">连续</button></template></div>
<div v-if="trCard" class="popTranslate" role="region" aria-label="翻译结果" aria-live="polite">
 <p v-if="trCard.state==='loading'" class="popTranslateStatus">正在翻译…</p>
 <template v-else-if="trCard.state==='error'">
  <p class="popTranslateError">{{trCard.error}}</p>
  <div class="actions popTranslateActions"><button type="button" @click="selectionActions[0]&&runSelectionAction(selectionActions[0],true)">重试</button><button type="button" @click="hide();app.open('settings')">前往设置</button></div>
 </template>
 <template v-else>
  <small v-if="trCard.meta" class="popTranslateMeta">{{trCard.meta}}</small>
  <p class="popTranslateText">{{trCard.text}}</p>
  <div class="actions popTranslateActions"><button type="button" @click="copyTranslation">复制译文</button><button type="button" class="pill" @click="saveTranslationAsNote">存为注释</button><button type="button" @click="selectionActions[0]&&runSelectionAction(selectionActions[0],true)">重新翻译</button></div>
 </template>
</div>
</div></Teleport>
</section>
</template>
