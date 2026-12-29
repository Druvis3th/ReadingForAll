<script setup lang="ts">
import {computed,ref,onMounted,onBeforeUnmount,watch,nextTick} from 'vue'
import Pane from './Pane.vue'
import EpubToc from './EpubToc.vue'
import Note from './Note.vue'
import Picker from './Picker.vue'
import {useLibrary,read} from './bridge'
import {useStudy,uid,put,date,shortDate,scope,type Doc} from './study'
import {pen,undo} from './marks'
import {ArrowLeft,ArrowRight,ArrowUp,ArrowLeftRight,ChevronDown,ChevronRight,MoreHorizontal,PanelLeft,PanelRight,Columns2,Rows2,SlidersHorizontal,Link2,Sparkles,Undo2,Redo2,Maximize,Eye,EyeOff,Lock,Unlock,Check,Plus,Pin,PinOff,X,History,Pencil,Copy,Layers,Trash2} from 'lucide-vue-next'
const app=useStudy(),lib=useLibrary(),ws=app.ws,menu=ref(false),more=ref(''),peek=ref(''),pages=ref<HTMLElement>()
const splitBtn=ref<HTMLElement>(),splitTrigger=ref<HTMLButtonElement>(),splitMenuEl=ref<HTMLElement>(),splitMenuStyle=ref<Record<string,string>>({})
const layerMenuEl=ref<HTMLElement[]|HTMLElement>(),layerMenuStyle=ref<Record<string,string>>({})
function soloLayer(l:Doc){
 const isSoloHere=ws.panes[ws.active].solo&&app.active?.id===l.id
 app.switchLayer(l.id)
 ws.panes[ws.active].solo=!isSoloHere
}
let layerTrigger:HTMLElement|null=null
function placeFlyout(anchorRect:{left:number;right:number;top:number;bottom:number;width:number},box:HTMLElement,alignEnd=false){
 const spaceBelow=window.innerHeight-anchorRect.bottom-10
 const spaceAbove=anchorRect.top-10
 const naturalH=box.scrollHeight||220
 const down=spaceBelow>=Math.min(naturalH+12,320)||spaceBelow>=spaceAbove
 const maxH=Math.max(110,Math.min(340,down?spaceBelow:spaceAbove))
 const width=Math.max(180,box.offsetWidth||180)
 const rawLeft=alignEnd?anchorRect.right-width:anchorRect.left
 const left=Math.max(8,Math.min(rawLeft,window.innerWidth-width-8))
 const top=down?anchorRect.bottom+5:Math.max(8,anchorRect.top-Math.min(naturalH,maxH)-5)
 return {left:left+'px',top:top+'px',maxHeight:maxH+'px'}
}
function closeSplitMenu(restoreFocus=false){
 if(!menu.value)return
 menu.value=false
 if(restoreFocus)splitTrigger.value?.focus({preventScroll:true})
}
function closeLayerMenu(restoreFocus=false){
 if(!more.value)return
 more.value=''
 if(restoreFocus)layerTrigger?.focus({preventScroll:true})
 layerTrigger=null
}
async function toggleSplitMenu(){
 if(menu.value){closeSplitMenu(true);return}
 closeLayerMenu(false)
 menu.value=true
 await nextTick()
 const r=splitBtn.value?.getBoundingClientRect()
 if(r&&splitMenuEl.value)splitMenuStyle.value=placeFlyout(r,splitMenuEl.value,false)
 await nextTick()
 if(r&&splitMenuEl.value){
  splitMenuStyle.value=placeFlyout(r,splitMenuEl.value,false)
  splitMenuEl.value.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true})
 }
}
async function openLayerMenu(id:string,e?:MouseEvent){
 if(more.value===id&&e?.type!=='contextmenu'){closeLayerMenu(true);return}
 closeSplitMenu(false)
 const btn=(e?.currentTarget as HTMLElement|null)?.closest('button') as HTMLElement|null
 layerTrigger=btn
 const pointRect=e&&e.type==='contextmenu'
  ? {left:e.clientX,right:e.clientX,top:e.clientY,bottom:e.clientY,width:0}
  : (btn||e?.currentTarget as HTMLElement|null)?.getBoundingClientRect()
 more.value=id
 await nextTick()
 const box=Array.isArray(layerMenuEl.value)?layerMenuEl.value[0]:layerMenuEl.value
 if(pointRect&&box)layerMenuStyle.value=placeFlyout(pointRect,box,e?.type!=='contextmenu')
 await nextTick()
 const readyBox=Array.isArray(layerMenuEl.value)?layerMenuEl.value[0]:layerMenuEl.value
 if(pointRect&&readyBox){
  layerMenuStyle.value=placeFlyout(pointRect,readyBox,e?.type!=='contextmenu')
  readyBox.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true})
 }
}
function onMenuKey(e:KeyboardEvent,boxRef:HTMLElement|HTMLElement[]|undefined,closeFn:(restore:boolean)=>void){
 const box=Array.isArray(boxRef)?boxRef[0]:boxRef
 if(!box)return
 if(e.key==='Tab'){closeFn(false);return}
 if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeFn(true);return}
 if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return
 const buttons=Array.from(box.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
 if(!buttons.length)return
 e.preventDefault();e.stopPropagation()
 const idx=buttons.indexOf(document.activeElement as HTMLButtonElement)
 const next=e.key==='Home'?0:e.key==='End'?buttons.length-1:idx<0?(e.key==='ArrowDown'?0:buttons.length-1):(idx+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length
 buttons[next]?.focus({preventScroll:true})
}
const noteFilter=ref<'all'|'note'|'highlight'>('all')
const allMarks=computed(()=>app.notes
 .filter(x=>x.chapter===app.key()&&app.visible(x))
 .sort((a,b)=>(a.start??Infinity)-(b.start??Infinity)||(a.created||0)-(b.created||0)))
const noteCount=computed(()=>allMarks.value.filter(x=>!app.ink(x)).length)
const inkCount=computed(()=>allMarks.value.length-noteCount.value)
const list=computed(()=>noteFilter.value==='note'?allMarks.value.filter(x=>!app.ink(x)):noteFilter.value==='highlight'?allMarks.value.filter(x=>app.ink(x)):allMarks.value)
function convertHighlight(d:Doc){app.edit({...d,markType:'annotation'})}
async function removeHighlight(d:Doc){
 if(!app.editable(d))return app.tip('请先切换到可编辑的图层')
 await app.save({...d,deleted:true})
 app.tip('已移入回收站')
}
const layers=computed(()=>{const order=lib.state.layer_orders[scope(app.active)]||ws.layerOrder||[]
return [...app.group()].sort((a,b)=>(order.includes(a.id)?order.indexOf(a.id):999)-(order.includes(b.id)?order.indexOf(b.id):999))})
const bin=computed(()=>Object.values(app.docs).filter(x=>x.kind==='layer'&&x.inBin&&x.deleted&&scope(x)===scope(app.active)))
function split(axis='horizontal'){
 menu.value=false
 if(!ws.side){
  put('scroll-1'+ws.last,document.querySelector('.pane')?.scrollTop||0)
  ws.side=ws.last
  ws.panes[1].tabs=[ws.last]
  ws.panes[1].tabIds=['t-'+uid().slice(0,12)]
  ws.panes[1].pins=[]
  ws.panes[1].activeTab=0
  ws.panes[1].layer=ws.panes[0].layer
  ws.link=true
 }
 ws.axis=axis
}
function swap(){const a=ws.last;ws.last=ws.side;ws.side=a;ws.panes.reverse();app.activate(1-ws.active);menu.value=false}
function closeSplit(){ws.side='';app.activate(0);menu.value=false}
function drag(e:PointerEvent,key:string){
 const b=e.currentTarget as HTMLElement;b.setPointerCapture(e.pointerId)
 const r=pages.value!.getBoundingClientRect()
 b.onpointermove=ev=>{if(key==='ratio'){const pct=ws.axis==='vertical'?(ev.clientY-r.top)/r.height:(ev.clientX-r.left)/r.width;ws.ratio=Math.max(22,Math.min(78,100*pct))}
 else if(key==='width')ws.width=Math.max(180,Math.min(innerWidth*.38,ev.clientX));else ws.rightWidth=Math.max(220,Math.min(innerWidth*.4,innerWidth-ev.clientX))}
 b.onlostpointercapture=()=>b.onpointermove=null
}
function toggle(k:'left'|'right'){
 if(ws.focus){peek.value=peek.value===k?'':k;return}
 ws[k]=!ws[k];if(innerWidth<1000&&ws[k])ws[k==='left'?'right':'left']=false
}
async function newLayer(copy?:Doc){
 const name=(await app.askPrompt(copy?'复制图层':'新建图层',copy?copy.title+' 副本':'',{placeholder:'输入图层名称'}))?.trim();if(!name)return
 const id=uid(),g=app.group(),items=copy?app.notes.filter(x=>x.layer===copy.id):[],map=new Map(items.map(x=>[x.id,uid()]))
 await app.save({kind:'layer',title:name,id,order:Math.max(0,...g.map(x=>x.order||0))+1,scope:g[0]?.scope,opacity:copy?.opacity??80,visible:true},...items.map(x=>({...x,id:map.get(x.id)!,layer:id,rev:0,links:x.links?.map(e=>({...e,id:map.get(e.id)||e.id}))})))
 app.switchLayer(id);more.value=''
}
async function remove(x:Doc){
 if(x.locked||layers.value.length<2)return app.tip('请先解锁并保留一个图层')
 const items=app.notes.filter(d=>d.layer===x.id)
 if(!(await app.askConfirm('将「'+x.title+'」和 '+items.length+' 条标记移入图层回收站？',{title:'删除图层',confirmText:'移入回收站',danger:true})))return
 await app.save({...x,inBin:true,deleted:true})
 if(app.active)app.switchLayer(app.active.id)
}
async function rearrange(x:Doc){
 const g=app.group(),idx=g.indexOf(x)
 if(idx<1)return
 g.splice(idx,1);g.splice(idx-1,0,x)
 await app.save(...g.map((n,order)=>({...n,order})))
}
const mergeSource=ref<Doc|null>(null),mergeMode=ref<'move'|'merge'>('move'),mergeTarget=ref('')
const mergeTargets=computed(()=>mergeSource.value?app.layers.filter(l=>l.id!==mergeSource.value!.id&&!l.locked&&scope(l)===scope(mergeSource.value!)):[])
function openMerge(x:Doc,mode:'move'|'merge'){
 if(x.locked)return app.tip('请先解锁源图层')
 mergeSource.value=x;mergeMode.value=mode;mergeTarget.value='';more.value=''
}
async function confirmMerge(){
 const src=mergeSource.value,target=app.layers.find(l=>l.id===mergeTarget.value)
 if(!src||!target)return app.tip('请选择目标图层')
 if(target.id===src.id||target.locked)return app.tip('请选择另一个可写目标图层')
 const wasActive=app.active?.id===src.id
 const items=app.notes.filter(d=>d.layer===src.id).map(d=>({...d,layer:target.id}))
 if(mergeMode.value==='merge')items.push({...src,layer:target.id,deleted:true,inBin:true})
 await app.save(...items)
 if(wasActive)app.switchLayer(target.id)
 mergeSource.value=null;mergeTarget.value=''
 app.tip('已'+(mergeMode.value==='merge'?'合并':'移动')+'到「'+target.title+'」')
}
function order(e:DragEvent,k:string){const ids=layers.value.map(x=>x.id),source=e.dataTransfer?.getData('layer')||'',idx=ids.indexOf(k);if(!ids.includes(source))return;ids.splice(ids.indexOf(source),1);ids.splice(idx,0,source);lib.setLayerOrder(scope(app.active),ids)}
async function rename(l:Doc){const title=(await app.askPrompt('重命名图层',l.title,{placeholder:'输入新名称'}))?.trim();if(title)await app.save({...l,title})}
const expanded=ref(read<Record<string,boolean>>('treeOpen',{}))
const leftTab=ref<'toc'|'books'>('toc')
const readTotals=computed(()=>{
 const totals=new Map<string,number>()
 for(const [key,percent] of Object.entries(lib.progress)){
   const slug=app.by[key]?.book.slug
   if(slug&&percent===100)totals.set(slug,(totals.get(slug)||0)+1)
 }
 return totals
})
const activeBooks=computed(()=>lib.books.filter(b=>!b.archived))
const currentBook=computed(()=>app.by[app.key()]?.book)
const currentNodes=computed(()=>{
 const b=currentBook.value
 if(!b||b.epub?.toc.length)return []
 const stack:{code:string;id:string}[]=[]
 return b.chapters.map(c=>{
  const code=c.title.match(/^[\d＄$]+(?:-\d+)*/)?.[0]||''
  while(stack.length&&code!==stack.at(-1)?.code&&!code.startsWith(stack.at(-1)!.code+'-'))stack.pop()
  const path=stack.map(x=>x.id)
  if(code&&stack.at(-1)?.code!==code)stack.push({code,id:c.id})
  return {...c,path}
 })
})
function openBookFromRail(b:typeof activeBooks.value[number],openNew=false){
 const target=lib.lastFor(b.slug)||b.chapters[0]?.id
 if(!target)return
 app.go(target,ws.active,true,openNew)
 leftTab.value='toc'
 peek.value=''
}
const counts=computed(()=>{const m:Record<string,number[]>={};for(const n of app.notes)if(n.chapter&&app.visible(n)){const a=m[n.chapter]??=[0,0,0];a[app.ink(n)?0:1]++;if(n.links?.some(l=>l.type==='存疑')||/#疑问|#待解决/.test(n.text||''))a[2]++}return m})
function info(id:string){const a=counts.value[id]||[0,0,0],p=lib.progress[id];return [p?p+'%':'',a[0]?a[0]+' 高亮':'',a[1]?a[1]+' 注释':'',a[2]?a[2]+' 存疑':''].filter(Boolean).join(' · ')}
watch(()=>app.key(),async k=>{
 const chapter=currentNodes.value.find(n=>n.id===k)
 chapter?.path.forEach(id=>expanded.value[id]=true)
 await nextTick()
 document.querySelector('.toc .here')?.scrollIntoView({block:'nearest'})
},{immediate:true})
function fold(id:string){expanded.value[id]=!expanded.value[id];put('treeOpen',expanded.value)}
function keydown(e:KeyboardEvent){if(!app.dialog&&e.ctrlKey&&['z','y'].includes(e.key.toLowerCase())){e.preventDefault();undo(e.shiftKey||e.key==='y').catch(app.tip)}}
function fullscreen(){if(document.fullscreenElement)document.exitFullscreen();else document.documentElement.requestFullscreen()}
function dropSingleTab(e:DragEvent,targetIdx?:number){
 const raw=e.dataTransfer?.getData('study-tab')
 if(!raw)return
 try{
  const parsed=JSON.parse(raw)
  if(Array.isArray(parsed)&&Number.isInteger(parsed[0])&&Number.isInteger(parsed[1]))
   app.moveTab(parsed[0],parsed[1],0,targetIdx)
 }catch{}
}
function outside(e:Event){const el=e.target as HTMLElement;if(!el.closest('.combo,.splitOptions'))closeSplitMenu(false);if(!el.closest('.layerCard,.layerMenu'))closeLayerMenu(false)}
function onViewportChange(e?:Event){
 const t=e?.target as Node|null
 if(menu.value&&(!t||!splitMenuEl.value?.contains(t)))closeSplitMenu(false)
 const box=Array.isArray(layerMenuEl.value)?layerMenuEl.value[0]:layerMenuEl.value
 if(more.value&&(!t||!box?.contains(t)))closeLayerMenu(false)
}
onMounted(()=>{document.addEventListener('keydown',keydown);document.addEventListener('pointerdown',outside);document.addEventListener('scroll',onViewportChange,true);window.addEventListener('resize',onViewportChange)})
onBeforeUnmount(()=>{document.removeEventListener('keydown',keydown);document.removeEventListener('pointerdown',outside);document.removeEventListener('scroll',onViewportChange,true);window.removeEventListener('resize',onViewportChange)})
</script>
<template>
<main :class="{quiet:ws.focus}">
<div class="toolbar tools" :class="{chromeVisible:app.chrome}">
<div v-if="!ws.side" class="inlineTabs" @dragover.prevent @drop.prevent="dropSingleTab($event)">
 <div v-for="(k,idx) in ws.panes[0].tabs" :key="ws.panes[0].tabIds[idx]||idx" :data-tab="k" :data-index="idx" :class="{here:idx===ws.panes[0].activeTab}" draggable="true" @dragstart="$event.dataTransfer?.setData('study-tab',JSON.stringify([0,idx]))" @drop.prevent.stop="dropSingleTab($event,idx)">
  <button class="tool tabAction" :class="{active:ws.panes[0].pins.includes(ws.panes[0].tabIds[idx])}" :title="ws.panes[0].pins.includes(ws.panes[0].tabIds[idx])?'取消固定':'固定'" @click="app.pinTab(0,idx)"><PinOff v-if="ws.panes[0].pins.includes(ws.panes[0].tabIds[idx])"/><Pin v-else/></button>
  <a :title="app.title(k)" @click="app.selectTab(0,idx)">{{app.title(k)}}</a>
  <button class="tool tabAction" title="在右侧对照打开" @click="app.go(k,1)"><Columns2/></button>
  <button v-if="!ws.panes[0].pins.includes(ws.panes[0].tabIds[idx])" class="tool tabAction tabClose" title="关闭标签页" @click="app.closeTab(0,idx)"><X/></button>
 </div>
 <button type="button" class="tool addTab" title="新建标签页（复制当前页面）" aria-label="新建标签页" @click="app.newTab(0)"><Plus/></button>
</div>
<div class="topControls">
<button class="tool backStep" :disabled="app.trailAt<=0||!!app.at" title="返回上个位置 (Alt+←)" aria-label="返回上个位置" @click="app.back(-1)"><ArrowLeft/></button>
<button class="tool nextStep" :disabled="app.trailAt>=app.trail.length-1||!!app.at" title="前往下个位置 (Alt+→)" aria-label="前往下个位置" @click="app.back(1)"><ArrowRight/></button>
<button @click="toggle('left')" title="目录 (Alt+1)"><PanelLeft/><span>目录</span></button>
<div class="combo" ref="splitBtn"><button @click="split()"><Columns2/><span>分屏</span></button><button ref="splitTrigger" class="tool" title="选择分屏模式" aria-label="选择分屏模式" aria-haspopup="menu" :aria-expanded="menu" @click="toggleSplitMenu"><ChevronDown/></button></div>
<button class="chooseCompare" @click="app.open('compare')">对照选书</button>
<button @click="ws.focus=!ws.focus;peek=''" title="专注模式 (Alt+F)">{{ws.focus?'退出专注':'专注'}}</button>
<button class="tool" title="全屏" aria-label="全屏" @click="fullscreen"><Maximize/></button>
<button class="tool" @click="undo()" title="撤销高亮 (Ctrl+Z)" aria-label="撤销高亮"><Undo2/></button><button class="tool" @click="undo(true)" title="重做高亮 (Ctrl+Y)" aria-label="重做高亮"><Redo2/></button>
<button v-if="pen" class="chip" @click="pen=false">退出连续高亮</button>
<button v-if="app.at" class="chip" @click="app.time(0)">回放 {{date(app.at)}} · 返回现在</button>
<button v-if="app.repair" class="chip" @click="app.repair=''">取消重新定位</button>
<button v-if="app.linkStart" class="chip" @click="app.linkStart=''">取消关联</button>
<button @click="toggle('right')" title="注释 / 图层 (Alt+2)"><PanelRight/><span>注释 / 图层</span></button>
</div>
</div>
<Teleport to="body"><div v-if="menu" ref="splitMenuEl" class="fly splitOptions" role="menu" aria-label="分屏模式" :style="splitMenuStyle" @keydown="onMenuKey($event,splitMenuEl,closeSplitMenu)">
<button type="button" role="menuitem" :aria-selected="!!ws.side&&ws.axis==='horizontal'" @click="split()"><Columns2/><span>左右分屏</span><Check v-if="ws.side&&ws.axis==='horizontal'" class="flyCheck"/></button>
<button type="button" role="menuitem" :aria-selected="!!ws.side&&ws.axis==='vertical'" @click="split('vertical')"><Rows2/><span>上下分屏</span><Check v-if="ws.side&&ws.axis==='vertical'" class="flyCheck"/></button>
<template v-if="ws.side"><hr class="flyDivider">
<button type="button" role="menuitem" @click="swap"><ArrowLeftRight/><span>交换窗格</span></button>
<button type="button" role="menuitem" @click="ws.ratio=50;closeSplitMenu(true)"><SlidersHorizontal/><span>均分窗格</span></button>
<button type="button" role="menuitem" :disabled="ws.last!==ws.side" :aria-selected="ws.link" @click="ws.link=!ws.link;closeSplitMenu(true)"><Link2/><span>同步滚动</span><Check v-if="ws.link" class="flyCheck"/></button>
<button type="button" role="menuitem" :disabled="ws.last!==ws.side" :aria-selected="ws.diff" @click="ws.diff=!ws.diff;closeSplitMenu(true)"><Sparkles/><span>突出新增标记</span><Check v-if="ws.diff" class="flyCheck"/></button>
<hr class="flyDivider">
<button type="button" role="menuitem" class="dangerAction" @click="closeSplit"><X/><span>关闭分屏</span></button></template></div></Teleport>
<div class="desk" :style="{'--l':ws.width+'px','--r':ws.rightWidth+'px'}">
<template v-if="ws.focus?peek==='left':ws.left"><aside class="toc tocSplit">
<div class="modes">
 <div class="modesSeg" role="tablist" aria-label="左侧栏视图">
  <button type="button" role="tab" data-tab="toc" :aria-selected="leftTab==='toc'" :class="{active:leftTab==='toc'}" @click="leftTab='toc'">目录</button>
  <button type="button" role="tab" data-tab="books" :aria-selected="leftTab==='books'" :class="{active:leftTab==='books'}" @click="leftTab='books'">书目</button>
 </div>
 <small class="tocCount">{{ leftTab === 'toc' && currentBook ? (readTotals.get(currentBook.slug) || 0) + '/' + currentBook.chapters.length : activeBooks.length + ' 本' }}</small>
</div>
<template v-if="leftTab==='toc'">
 <div v-if="currentBook" class="tocBookHead">
  <strong :title="currentBook.name">{{currentBook.name}}</strong>
  <small class="dim">{{currentBook.label}}</small>
 </div>
 <div class="tocBody">
  <template v-if="currentBook">
   <EpubToc v-if="currentBook.epub?.toc.length" :book="currentBook" :current="app.key()" @select="(id, anchor) => {app.epubGo(id, anchor);peek=''}"/>
   <template v-else>
    <div v-for="(n,j) in currentNodes" v-show="n.path.every(id=>expanded[id])" :key="n.id" class="branch">
     <div class="treeRow" :class="{here:n.id===app.key()}" :style="{marginLeft:Math.min(5,n.path.length)*10+'px'}">
      <button v-if="currentNodes[j+1]?.path.includes(n.id)" class="twist" aria-label="展开或收起" :aria-expanded="!!expanded[n.id]" @click="fold(n.id)"><ChevronDown v-if="expanded[n.id]"/><ChevronRight v-else/></button><span v-else class="leaf"></span>
      <a :title="n.title" role="link" tabindex="0" @keydown.enter.prevent="app.go(n.id,ws.active);peek=''" @click="app.go(n.id,ws.active,true,$event.ctrlKey||$event.metaKey);peek=''" @auxclick.middle.prevent="app.go(n.id,ws.active,true,true);peek=''"><span>{{n.title}}</span><small>{{info(n.id)}}</small></a>
     </div>
    </div>
   </template>
  </template>
  <p v-else class="empty dim">当前正在查看独立笔记，可切换至「书目」选择图书。</p>
 </div>
</template>
<div v-else class="tocBody tocBooksList">
 <button v-for="b in activeBooks" :key="b.slug" type="button" class="tocBookItem" :class="{here:currentBook?.slug===b.slug}" :title="b.name" @click="openBookFromRail(b,$event.ctrlKey||$event.metaKey)" @auxclick.middle.prevent="openBookFromRail(b,true)">
  <span class="tocBookMeta"><strong>{{b.name}}</strong><small>{{b.label}}{{b.author?' · '+b.author:''}}</small></span>
  <small class="tocBookProg">{{readTotals.get(b.slug)||0}}/{{b.chapters.length}}</small>
 </button>
</div>
</aside><div class="grip" @pointerdown="drag($event,'width')"></div></template>
<div ref="pages" class="pages" :class="ws.axis" :style="{'--ratio':ws.ratio+'%'}" @pointerdown="peek=''">
<Pane :i="0"/><template v-if="ws.side"><div class="divider" @pointerdown="drag($event,'ratio')"></div><Pane :i="1"/></template></div>
<template v-if="ws.focus?peek==='right':ws.right"><div class="grip" @pointerdown="drag($event,'rightWidth')"></div>
<aside class="annotations">
<div class="modes"><div class="modesSeg"><button :class="{active:!ws.layers}" @click="ws.layers=false">{{app.by[app.key()]?.book.pdf?'本页':'本章'}}</button><button :class="{active:ws.layers}" @click="ws.layers=true">图层</button></div><button class="modeAction" @click="app.open('timeline')"><History/>时间轴</button></div>
<template v-if="ws.layers"><div class="sidebarBody">
<div class="actions layerActions"><button @click="newLayer()"><Plus/> 图层</button><button @click="app.open('colors')">管理颜色</button></div>
<small class="layerHint">拖动排列 · 数字表示阅读顺序</small>
<div class="layerRows"><div v-for="l in layers" :key="l.id" class="layerRowWrap">
<section draggable="true" class="layerCard" :class="{chosen:l.id===app.active?.id}" @dragstart="$event.dataTransfer?.setData('layer',l.id)" @dragover.prevent @drop.prevent="order($event,l.id)" @contextmenu.prevent="openLayerMenu(l.id,$event)" @click="app.switchLayer(l.id)">
<button class="tool" :title="l.visible===false?'显示图层':'隐藏图层'" @click.stop="app.save({...l,visible:l.visible===false})"><EyeOff v-if="l.visible===false"/><Eye v-else/></button>
<button class="layerName"><i :style="{background:app.badge(l.id)}"></i><span>{{app.group().indexOf(l)+1}} · {{l.title}}</span></button>
<small>{{app.notes.filter(n=>n.layer===l.id).length}}</small><Lock v-if="l.locked"/><Check v-else-if="l.id===app.active?.id"/>
<button class="tool" title="更多操作" aria-haspopup="menu" :aria-expanded="more===l.id" @click.stop="openLayerMenu(l.id,$event)"><MoreHorizontal/></button>
</section>
<div v-if="more===l.id" ref="layerMenuEl" class="actions chip layerMenu" role="menu" :aria-label="l.title+' 操作'" :style="layerMenuStyle" @keydown="onMenuKey($event,layerMenuEl,closeLayerMenu)">
<button type="button" role="menuitem" @click="closeLayerMenu(false);rename(l)"><Pencil/><span>重命名</span></button>
<button type="button" role="menuitem" @click="closeLayerMenu(false);newLayer(l)"><Copy/><span>复制</span></button>
<button type="button" role="menuitem" @click="closeLayerMenu(true);app.save({...l,locked:!l.locked})"><Unlock v-if="l.locked"/><Lock v-else/><span>{{l.locked?'解锁':'锁定'}}</span></button>
<button type="button" role="menuitem" :aria-selected="ws.panes[ws.active].solo&&app.active?.id===l.id" @click="closeLayerMenu(true);soloLayer(l)"><Eye/><span>{{ws.panes[ws.active].solo&&app.active?.id===l.id?'显示全部':'仅显示该层'}}</span></button>
<hr class="flyDivider">
<button type="button" role="menuitem" :disabled="app.group().indexOf(l)<1" @click="closeLayerMenu(true);rearrange(l)"><ArrowUp/><span>阅读顺序提前</span></button>
<button type="button" role="menuitem" :disabled="!!l.locked" @click="openMerge(l,'move')"><ArrowRightLeft/><span>移至其他图层…</span></button>
<button type="button" role="menuitem" :disabled="!!l.locked||layers.length<2" @click="openMerge(l,'merge')"><Layers/><span>合并至其他图层…</span></button>
<hr class="flyDivider">
<button type="button" role="menuitem" class="dangerAction" :disabled="!!l.locked||layers.length<2" @click="closeLayerMenu(false);remove(l)"><Trash2/><span>删除</span></button>
</div>
</div></div>
<div class="layerMerge card" v-if="mergeSource" role="dialog" aria-label="移动或合并图层">
 <b>{{mergeMode==='merge'?'合并':'移动'}}图层「{{mergeSource.title}}」</b>
 <p class="dim">共 {{app.notes.filter(n=>n.layer===mergeSource?.id).length}} 条标记{{mergeMode==='merge'?'，操作后源图层归档至回收站':'，源图层保留'}}。</p>
 <Picker v-model="mergeTarget" aria-label="目标图层" :options="[{value:'',label:'选择可写的目标图层…'},...mergeTargets.map(l=>({value:l.id,label:l.title,dot:app.badge(l.id)}))]"/>
 <div class="actions"><button class="pill" :disabled="!mergeTarget" @click="confirmMerge">确认{{mergeMode==='merge'?'合并':'移动'}}</button><button @click="mergeSource=null;mergeTarget=''">取消</button></div>
 <p class="dim" v-if="!mergeTargets.length">没有其他可写的目标图层，请先解锁或新建图层。</p>
</div>
<div class="layerOptions" v-if="app.active"><b>{{app.active.title}}</b>
<label>标识颜色<input type="color" :value="app.badge(app.active.id)" @change="app.save({...app.active,badge:($event.target as HTMLInputElement).value})"><span></span></label>
<label>透明度<input type="range" :value="app.active.opacity" @change="app.save({...app.active,opacity:+($event.target as HTMLInputElement).value})"><span>{{app.active.opacity}}%</span></label>
<label>历史层<input type="range" min="10" v-model.number="app.prefs.fade"><span>{{app.prefs.fade}}%</span></label>
<div class="actions"><button @click="ws.panes[ws.active].solo=!ws.panes[ws.active].solo">{{ws.panes[ws.active].solo?'显示全部':'独显'}}</button>
<button @click="app.save({...app.active,locked:!app.active.locked})">{{app.active.locked?'解锁':'锁定'}}</button>
<button class="removeLayer" :disabled="app.active.locked||layers.length===1" @click="remove(app.active)">删除</button></div></div>
<details class="layerBin" v-if="bin.length"><summary>图层回收站 · {{bin.length}}</summary><div v-for="l in bin" :key="l.id" class="row">{{l.title}} <button @click="app.save({...l,inBin:false,deleted:false}).then(()=>app.switchLayer(l.id))">恢复</button></div></details>
</div></template>
<template v-else><div class="sidebarHeader">
<div class="railTitle" :title="app.title(app.key())">{{app.title(app.key())}}</div>
<div class="sidebarFilterRow">
 <div class="sidebarFilter"><button :class="{active:noteFilter==='all'}" @click="noteFilter='all'">全部 {{allMarks.length}}</button><button :class="{active:noteFilter==='note'}" @click="noteFilter='note'">注释 {{noteCount}}</button><button :class="{active:noteFilter==='highlight'}" @click="noteFilter='highlight'">高亮 {{inkCount}}</button></div>
 <span class="sidebarLayerTag" :title="app.active?.title">{{app.active?.title}}</span>
</div></div>
<div class="sidebarBody">
<template v-for="n in list" :key="n.id">
<section v-if="app.ink(n)" :data-id="n.id" class="card inkCard" :class="{chosen:app.selected===n.id}" @click="!($event.target as HTMLElement).closest('button') && app.jump(n)">
 <small class="inkMeta"><span class="metaLead"><i class="inkDot" :style="{background:app.colors[n.color||0]?.[1]||'#888'}"></i><span>{{app.colors[n.color||0]?.[0]||'高亮'}} · {{app.docs[n.layer!]?.title||''}}</span></span><time class="metaTime" :title="date(n.at)">{{shortDate(n.at)}}</time></small>
 <blockquote>{{n.quote}}</blockquote>
 <div v-if="app.editable(n)" class="actions"><button @click="convertHighlight(n)">转为注释</button><button class="dangerAction" @click="removeHighlight(n)">删除</button></div>
</section>
<Note v-else :item="n" full/>
</template>
<p v-if="!list.length" class="empty dim">{{noteFilter==='note'?'暂无注释，选中文字可添加注释。':noteFilter==='highlight'?'暂无高亮，选中文字选择颜色即可高亮。':'选中文字添加注释或高亮，双击选择整段。'}}</p>
</div></template>
</aside></template></div>
</main></template>
