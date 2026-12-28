<script setup lang="ts">
import {computed,ref,watch,onBeforeUnmount} from 'vue'
import {Network} from 'vis-network/standalone'
import {DataSet} from 'vis-data'
import {useLibrary} from './bridge'
import {useStudy,scope,type Doc} from './study'
import {types} from './marks'
import Picker from './Picker.vue'
const app=useStudy(),lib=useLibrary(),canvas=ref<HTMLElement>(),query=ref(''),layer=ref(''),root=ref(app.dialogId),depth=ref(2),kind=ref(''),book=ref(''),series=ref(''),author=ref(''),category=ref(''),info=ref('')
const positionsDump=ref('{}'),domPositionsDump=ref('{}'),fixedDump=ref('')
let net:Network|undefined
let nodes:DataSet<any>|undefined
const allVisible=computed(()=>app.notes.filter(n=>!app.ink(n)&&app.visible(n)))
const visibleConcepts=computed(()=>allVisible.value.filter(n=>n.kind==='concept'))
const scopedNotes=computed(()=>allVisible.value.filter(n=>{
 if(n.kind!=='note')return false
 if(layer.value&&n.layer!==layer.value)return false
 if(book.value||series.value||author.value||category.value){
  const b=app.by[n.chapter!]?.book
  if(!b)return false
  if(book.value&&b.slug!==book.value)return false
  if(series.value&&b.series!==series.value)return false
  if(author.value&&b.author!==author.value)return false
  if(category.value&&b.category!==category.value)return false
 }
 return true
}))
// Concepts are global documents: only show one when an in-range note directly
// references it (or the concept links directly to such a note). Isolated
// concepts are never leaked into a filtered graph.
const relatedConcepts=computed(()=>{
 const ids=new Set<string>(),noteIds=new Set(scopedNotes.value.map(n=>n.id))
 for(const n of scopedNotes.value)for(const e of app.edges(n))if(e.id!==n.id)ids.add(e.id)
 for(const c of visibleConcepts.value){
  if(ids.has(c.id))continue
  if(app.edges(c).some(e=>noteIds.has(e.id)))ids.add(c.id)
 }
 return ids
})
const baseItems=computed(()=>[...scopedNotes.value,...visibleConcepts.value.filter(c=>relatedConcepts.value.has(c.id))])
const graph=computed(()=>{
 let items=baseItems.value
 const allowed=new Set(items.map(n=>n.id))
 let links=items.flatMap(n=>app.edges(n).filter(e=>allowed.has(e.id)&&(!kind.value||e.type===kind.value)).map(e=>({from:n.id,to:e.id,label:e.type,arrows:'to'})))
 if(root.value){
  const ids=new Set([root.value])
  for(let i=0;i<depth.value;i++){const prev=new Set(ids);for(const e of links)if(prev.has(e.from)||prev.has(e.to)){ids.add(e.from);ids.add(e.to)}}
  items=items.filter(n=>ids.has(n.id));links=links.filter(l=>ids.has(l.from)&&ids.has(l.to))
 }else if(kind.value){
  const ids=new Set(links.flatMap(e=>[e.from,e.to]));items=items.filter(n=>ids.has(n.id))
 }
 return {items,links}
})
watch([book,series,author,category,layer],()=>{if(root.value&&!baseItems.value.some(n=>n.id===root.value))root.value=''})
const layoutKey=computed(()=>{
 const base=['graph-v3-'+root.value,layer.value,kind.value,depth.value].join('.')
 const extra=[book.value,series.value,author.value,category.value]
 return extra.some(Boolean)?base+'.f.'+encodeURIComponent(JSON.stringify(extra)):base
})
const optionsOf=(key:'series'|'author'|'category')=>[...new Set(lib.books.filter(b=>!b.archived).map(b=>b[key]).filter((x):x is string=>!!x))]
const openBooks=computed(()=>lib.books.filter(b=>!b.archived))
const seriesOptions=computed(()=>optionsOf('series')),authorOptions=computed(()=>optionsOf('author')),categoryOptions=computed(()=>optionsOf('category'))
function layerLabel(l:Doc){
 const s=scope(l)
 const name=s==='ismism'?(lib.books.find(b=>!b.scope)?.series||'红色经典'):lib.books.find(b=>b.slug===s||b.scope===s)?.name||s
 return name+' · '+l.title
}
function nodeBook(n:any){return app.by[n.chapter!]?.book.name||n.book||''}
function nodeLabel(n:any){return n.kind==='concept'?'概念 · '+n.title.slice(0,22):(nodeBook(n)?nodeBook(n)+' · ':'')+n.title.slice(0,22)}
function syncDebug(){
 if(!net)return
 try{
  const positions=net.getPositions()||{}
  positionsDump.value=JSON.stringify(positions)
  const dom:Record<string,{x:number;y:number}>={}
  for(const [id,p] of Object.entries(positions))if(p)dom[id]=net.canvasToDOM(p)
  domPositionsDump.value=JSON.stringify(dom)
  fixedDump.value=((nodes?.get() as any[])||[]).filter(n=>n.fixed===true).map(n=>n.id).join(' ')
 }catch{}
}
function draw(){
 net?.destroy();(nodes as any)?.destroy?.();net=undefined;nodes=undefined;if(!canvas.value)return
 const {items,links}=graph.value
 const saved=lib.graphLayout(layoutKey.value)
 const nodeData=items.map(n=>{
  const pos=saved[n.id]
  return {id:n.id,label:nodeLabel(n),title:(nodeBook(n)?nodeBook(n)+' · ':'')+n.title,color:n.kind==='concept'?'#b3dfce':'#f4d798',shape:'box',...(pos||{}),fixed:!!pos,physics:!pos}
 })
 nodes=new DataSet(nodeData)
 const edgeData=links.map((l,i)=>({id:'e'+i,...l}))
 const edges=new DataSet(edgeData)
 net=new Network(canvas.value,{nodes,edges},{physics:{stabilization:{iterations:100}}})
 net.once('stabilized',syncDebug)
 net.on('click',(e:any)=>{if(e.nodes.length)info.value=app.docs[e.nodes[0]].title+' · 反向引用 '+links.filter(l=>l.to===e.nodes[0]).length})
 net.on('doubleClick',(e:any)=>{if(e.nodes.length)app.go('n-'+e.nodes[0],app.ws.active)})
 net.on('dragStart',(e:any)=>{for(const id of e.nodes||[])nodes?.update({id,fixed:false,physics:false});syncDebug()})
 net.on('dragEnd',(e:any)=>{
  const ids:(string|number)[]=e.nodes||[];if(!ids.length)return
  for(const id of ids)nodes?.update({id,fixed:true,physics:true})
  const positions=(net?.getPositions(ids)||{}) as Record<string,{x:number;y:number}>
  lib.saveGraphLayout(layoutKey.value,{...lib.graphLayout(layoutKey.value),...positions}).catch(err=>{info.value=String(err)})
  info.value='节点位置已固定并保存'
  syncDebug()
 })
}
watch([canvas,graph],draw,{flush:'post'})
onBeforeUnmount(()=>{net?.destroy();(nodes as any)?.destroy?.();net=undefined;nodes=undefined})
function find(){const x=graph.value.items.find(x=>x.title.includes(query.value));if(x){net?.selectNodes([x.id]);net?.focus(x.id,{scale:1,animation:true})}}
</script>
<template>
<div class="actions">
<Picker v-model="root" searchable aria-label="根节点" :options="[{value:'',label:'全局图谱'},...baseItems.map(n=>({value:n.id,label:nodeLabel(n)}))]"/>
<Picker v-model="depth" aria-label="扩展层数" :options="[1,2,3].map(n=>({value:n,label:n+' 层'}))"/>
<Picker v-model="kind" aria-label="关系类型" :options="[{value:'',label:'全部关系'},...[...types,'引用'].map(n=>({value:n,label:n}))]"/>
<Picker v-model="book" searchable aria-label="图书" :options="[{value:'',label:'全部图书'},...openBooks.map(b=>({value:b.slug,label:b.name}))]"/>
<Picker v-model="series" aria-label="系列" :options="[{value:'',label:'全部系列'},...seriesOptions.map(s=>({value:s,label:s}))]"/>
<Picker v-model="author" aria-label="作者" :options="[{value:'',label:'全部作者'},...authorOptions.map(s=>({value:s,label:s}))]"/>
<Picker v-model="category" aria-label="分类" :options="[{value:'',label:'全部分类'},...categoryOptions.map(s=>({value:s,label:s}))]"/>
<Picker v-model="layer" searchable aria-label="图层" :options="[{value:'',label:'可见图层'},...app.layers.map(l=>({value:l.id,label:layerLabel(l),dot:app.badge(l.id)}))]"/></div>
<div class="actions"><input v-model="query" placeholder="定位节点" @keydown.enter="find"><button @click="find">定位</button><button @click="net?.fit()">适应画布</button><button @click="lib.saveGraphLayout(layoutKey,net?.getPositions());info='已保存布局'">保存布局</button><button @click="lib.clearGraphLayout(layoutKey);draw()">重排</button><button @click="app.open('timeline')">时间轴</button></div>
<small>{{info||'单击查看反向引用，双击打开；拖动节点后松开自动固定并保存'}} · {{graph.items.length}} 节点 / {{graph.links.length}} 关系</small><div ref="canvas" id="graph" :data-nodes="graph.items.map(n=>n.id).join(' ')" :data-links="graph.links.length" :data-positions="positionsDump" :data-dom-positions="domPositionsDump" :data-fixed="fixedDump"></div>
</template>
