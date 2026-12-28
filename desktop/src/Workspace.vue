<script setup lang="ts">
import {computed,ref,onMounted,onBeforeUnmount,watch,nextTick} from 'vue'
import Pane from './Pane.vue'
import EpubToc from './EpubToc.vue'
import Note from './Note.vue'
import Picker from './Picker.vue'
import {useLibrary,read} from './bridge'
import {useStudy,uid,put,date,shortDate,scope,type Doc} from './study'
import {pen,undo} from './marks'
import {ArrowLeft,ArrowRight,ChevronDown,ChevronRight,MoreHorizontal,PanelLeft,PanelRight,Columns2,Undo2,Redo2,Maximize,Eye,EyeOff,Lock,Check,Plus,Pin,PinOff,X,History} from 'lucide-vue-next'
const app=useStudy(),lib=useLibrary(),ws=app.ws,menu=ref(false),more=ref(''),peek=ref(''),pages=ref<HTMLElement>()
const splitBtn=ref<HTMLElement>(),splitMenuStyle=ref<Record<string,string>>({})
async function toggleSplitMenu(){
 menu.value=!menu.value
 if(!menu.value)return
 await nextTick()
 const r=splitBtn.value?.getBoundingClientRect()
 if(!r)return
 const left=Math.max(8,Math.min(r.left,window.innerWidth-210))
 const top=Math.min(window.innerHeight-220,r.bottom+5)
 splitMenuStyle.value={left:left+'px',top:top+'px'}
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
 const name=prompt('图层名称',copy?copy.title+' 副本':'')?.trim();if(!name)return
 const id=uid(),g=app.group(),items=copy?app.notes.filter(x=>x.layer===copy.id):[],map=new Map(items.map(x=>[x.id,uid()]))
 await app.save({kind:'layer',title:name,id,order:Math.max(0,...g.map(x=>x.order||0))+1,scope:g[0]?.scope,opacity:copy?.opacity??80,visible:true},...items.map(x=>({...x,id:map.get(x.id)!,layer:id,rev:0,links:x.links?.map(e=>({...e,id:map.get(e.id)||e.id}))})))
 app.switchLayer(id);more.value=''
}
async function remove(x:Doc){
 if(x.locked||layers.value.length<2)return app.tip('请先解锁并保留一个图层')
 const items=app.notes.filter(d=>d.layer===x.id)
 if(!confirm('将「'+x.title+'」和 '+items.length+' 条标记移入图层回收站？'))return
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
function rename(l:Doc){const title=prompt('重命名',l.title)?.trim();if(title)app.save({...l,title})}
const expanded=ref(read<Record<string,boolean>>('treeOpen',{}))
const openBooks=ref(new Set<string>())
function toggleVolume(event:Event,slug:string){
 const group=event.target as HTMLDetailsElement
 if(!group.isConnected)return
 if(group.open)openBooks.value.add(slug)
 else openBooks.value.delete(slug)
}
const readTotals=computed(()=>{
 const totals=new Map<string,number>()
 for(const [key,percent] of Object.entries(lib.progress)){
   const slug=app.by[key]?.book.slug
   if(slug&&percent===100)totals.set(slug,(totals.get(slug)||0)+1)
 }
 return totals
})
const tree=computed(()=>lib.books.filter(b=>!b.archived).map(b=>{
 if(!openBooks.value.has(b.slug)||b.epub?.toc.length)return {b,nodes:[]}
 const stack:{code:string;id:string}[]=[]
 return {b,nodes:b.chapters.map(c=>{
 const code=c.title.match(/^[\d＄$]+(?:-\d+)*/)?.[0]||''
 while(stack.length&&code!==stack.at(-1)?.code&&!code.startsWith(stack.at(-1)!.code+'-'))stack.pop()
 const path=stack.map(x=>x.id)
 if(code&&stack.at(-1)?.code!==code)stack.push({code,id:c.id})
 return {...c,path}
 })}
}))
const counts=computed(()=>{const m:Record<string,number[]>={};for(const n of app.notes)if(n.chapter&&app.visible(n)){const a=m[n.chapter]??=[0,0,0];a[app.ink(n)?0:1]++;if(n.links?.some(l=>l.type==='存疑')||/#疑问|#待解决/.test(n.text||''))a[2]++}return m})
function info(id:string){const a=counts.value[id]||[0,0,0],p=lib.progress[id];return [p?p+'%':'',a[0]?a[0]+' 高亮':'',a[1]?a[1]+' 注释':'',a[2]?a[2]+' 存疑':''].filter(Boolean).join(' · ')}
watch(()=>app.key(),async k=>{
 const slug=app.by[k]?.book.slug
 if(!slug)return
 openBooks.value.add(slug)
 const chapter=tree.value.find(g=>g.b.slug===slug)?.nodes.find(n=>n.id===k)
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
function outside(e:Event){const el=e.target as HTMLElement;if(!el.closest('.combo,.splitOptions'))menu.value=false;if(!el.closest('.layerCard,.layerMenu'))more.value=''}
onMounted(()=>{document.addEventListener('keydown',keydown);document.addEventListener('pointerdown',outside)})
onBeforeUnmount(()=>{document.removeEventListener('keydown',keydown);document.removeEventListener('pointerdown',outside)})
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
<div class="combo" ref="splitBtn"><button @click="split()"><Columns2/><span>分屏</span></button><button class="tool" title="选择分屏模式" aria-label="选择分屏模式" @click="toggleSplitMenu"><ChevronDown/></button></div>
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
<Teleport to="body"><div v-if="menu" class="fly splitOptions" :style="splitMenuStyle"><button @click="split()">左右分屏</button><button @click="split('vertical')">上下分屏</button>
<template v-if="ws.side"><button @click="swap">交换窗格</button><button @click="ws.ratio=50;menu=false">均分窗格</button>
<button :disabled="ws.last!==ws.side" @click="ws.link=!ws.link;menu=false"><span>同步滚动</span><Check v-if="ws.link"/></button>
<button :disabled="ws.last!==ws.side" @click="ws.diff=!ws.diff;menu=false"><span>突出新增标记</span><Check v-if="ws.diff"/></button>
<button @click="closeSplit">关闭分屏</button></template></div></Teleport>
<div class="desk" :style="{'--l':ws.width+'px','--r':ws.rightWidth+'px'}">
<template v-if="ws.focus?peek==='left':ws.left"><aside class="toc">
<template v-for="{b,nodes} in tree" :key="b.slug"><details :open="openBooks.has(b.slug)" @toggle="toggleVolume($event,b.slug)">
<summary>{{b.label}}　{{b.name}} <small>{{readTotals.get(b.slug)||0}}/{{b.chapters.length}}</small></summary>
<EpubToc v-if="openBooks.has(b.slug)&&b.epub?.toc.length" :book="b" :current="app.key()" @select="(id, anchor) => {app.epubGo(id, anchor);peek=''}"/>
<template v-else>
<div v-for="(n,j) in nodes" v-show="n.path.every(id=>expanded[id])" :key="n.id" class="branch">
<div class="treeRow" :class="{here:n.id===app.key()}" :style="{marginLeft:Math.min(5,n.path.length)*10+'px'}">
<button v-if="nodes[j+1]?.path.includes(n.id)" class="twist" aria-label="展开或收起" :aria-expanded="!!expanded[n.id]" @click="fold(n.id)"><ChevronDown v-if="expanded[n.id]"/><ChevronRight v-else/></button><span v-else class="leaf"></span>
<a :title="n.title" role="link" tabindex="0" @keydown.enter.prevent="app.go(n.id,ws.active);peek=''" @click="app.go(n.id,ws.active,true,$event.ctrlKey||$event.metaKey);peek=''" @auxclick.middle.prevent="app.go(n.id,ws.active,true,true);peek=''"><span>{{n.title}}</span><small>{{info(n.id)}}</small></a>
</div></div></template></details></template></aside><div class="grip" @pointerdown="drag($event,'width')"></div></template>
<div ref="pages" class="pages" :class="ws.axis" :style="{'--ratio':ws.ratio+'%'}" @pointerdown="peek=''">
<Pane :i="0"/><template v-if="ws.side"><div class="divider" @pointerdown="drag($event,'ratio')"></div><Pane :i="1"/></template></div>
<template v-if="ws.focus?peek==='right':ws.right"><div class="grip" @pointerdown="drag($event,'rightWidth')"></div>
<aside class="annotations">
<div class="modes"><div class="modesSeg"><button :class="{active:!ws.layers}" @click="ws.layers=false">{{app.by[app.key()]?.book.pdf?'本页':'本章'}}</button><button :class="{active:ws.layers}" @click="ws.layers=true">图层</button></div><button class="modeAction" @click="app.open('timeline')"><History/>时间轴</button></div>
<template v-if="ws.layers"><div class="sidebarBody">
<div class="actions layerActions"><button @click="newLayer()"><Plus/> 图层</button><button @click="app.open('colors')">管理颜色</button></div>
<small class="layerHint">拖动排列 · 数字表示阅读顺序</small>
<div class="layerRows"><div v-for="l in layers" :key="l.id" class="layerRowWrap">
<section draggable="true" class="layerCard" :class="{chosen:l.id===app.active?.id}" @dragstart="$event.dataTransfer?.setData('layer',l.id)" @dragover.prevent @drop.prevent="order($event,l.id)" @contextmenu.prevent="more=l.id" @click="app.switchLayer(l.id)">
<button class="tool" @click.stop="app.save({...l,visible:l.visible===false})"><EyeOff v-if="l.visible===false"/><Eye v-else/></button>
<button class="layerName"><i :style="{background:app.badge(l.id)}"></i><span>{{app.group().indexOf(l)+1}} · {{l.title}}</span></button>
<small>{{app.notes.filter(n=>n.layer===l.id).length}}</small><Lock v-if="l.locked"/><Check v-else-if="l.id===app.active?.id"/>
<button class="tool" title="更多操作" @click.stop="more=more===l.id?'':l.id"><MoreHorizontal/></button>
</section>
<div v-if="more===l.id" class="actions chip layerMenu" @click="more=''"><button @click="rename(l)">重命名</button><button @click="newLayer(l)">复制</button><button @click="rearrange(l)">阅读顺序提前</button><button @click="openMerge(l,'move')">移至其他图层…</button><button @click="openMerge(l,'merge')">合并至其他图层…</button><hr class="flyDivider"><button class="dangerAction" @click="remove(l)">删除</button></div>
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
