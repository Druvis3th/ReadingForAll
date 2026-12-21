<script setup lang="ts">
import {computed,ref,watch,onBeforeUnmount} from 'vue'
import {Network} from 'vis-network/standalone'
import {read,useLibrary} from './bridge'
import {put,useStudy} from './study'
import {types} from './marks'
const app=useStudy(),lib=useLibrary(),canvas=ref<HTMLElement>(),query=ref(''),layer=ref(''),root=ref(app.dialogId),depth=ref(2),kind=ref(''),book=ref(''),info=ref('')
let net:Network|undefined
const candidates=computed(()=>app.notes.filter(n=>!app.ink(n)&&app.visible(n)))
const layoutKey=computed(()=>['graph-v3-'+root.value,layer.value,kind.value,depth.value].join('.'))
const graph=computed(()=>{
 let items=candidates.value.filter(x=>x.kind==='concept'||(!book.value||app.by[x.chapter!]?.book.slug===book.value)&&(!layer.value||x.layer===layer.value))
 const allowed=new Set(items.map(n=>n.id))
 let links=items.flatMap(n=>app.edges(n).filter(e=>allowed.has(e.id)&&(!kind.value||e.type===kind.value)).map(e=>({from:n.id,to:e.id,label:e.type,arrows:'to'})))
 if(root.value){
 const ids=new Set([root.value])
 for(let i=0;i<depth.value;i++){const prev=new Set(ids);for(const e of links)if(prev.has(e.from)||prev.has(e.to)){ids.add(e.from);ids.add(e.to)}}
 items=items.filter(n=>ids.has(n.id));links=links.filter(l=>ids.has(l.from)&&ids.has(l.to))
 }else if(kind.value||book.value||layer.value){
 const ids=new Set(links.flatMap(e=>[e.from,e.to]));items=items.filter(n=>ids.has(n.id)||!kind.value&&n.kind!=='concept')
 }
 return {items,links}
})
function draw(){
 net?.destroy();if(!canvas.value)return
 const {items,links}=graph.value
 const saved=read<Record<string,{x:number;y:number}>>(layoutKey.value,{})
 net=new Network(canvas.value,{nodes:items.map(n=>({id:n.id,label:n.title.slice(0,22),color:n.kind==='concept'?'#b3dfce':'#f4d798',shape:'box',...saved[n.id],fixed:!!saved[n.id]})),edges:links},{physics:{stabilization:{iterations:100}}})
 net.on('click',e=>{if(e.nodes.length)info.value=app.docs[e.nodes[0]].title+' · 反向引用 '+links.filter(l=>l.to===e.nodes[0]).length})
 net.on('doubleClick',e=>{if(e.nodes.length)app.go('n-'+e.nodes[0],app.ws.active)})
}
watch([canvas,graph],draw,{flush:'post'})
onBeforeUnmount(()=>net?.destroy())
function find(){const x=graph.value.items.find(x=>x.title.includes(query.value));if(x){net?.selectNodes([x.id]);net?.focus(x.id,{scale:1,animation:true})}}
</script>
<template>
<div class="actions">
<select v-model="root"><option value="">全局图谱</option><option v-for="n in candidates" :value="n.id" :key="n.id">{{n.title}}</option></select>
<select v-model.number="depth"><option v-for="n in 3" :key="n" :value="n">{{n}} 层</option></select>
<select v-model="kind"><option value="">全部关系</option><option v-for="n in [...types,'引用']" :key="n">{{n}}</option></select>
<select v-model="book"><option value="">全部图书</option><option v-for="b in lib.books" :key="b.slug" :value="b.slug">{{b.name}}</option></select>
<select v-model="layer"><option value="">可见图层</option><option v-for="l in app.layers" :key="l.id" :value="l.id">{{l.title}}</option></select></div>
<div class="actions"><input v-model="query" placeholder="定位节点" @keydown.enter="find"><button @click="find">定位</button><button @click="net?.fit()">适应画布</button><button @click="put(layoutKey,net?.getPositions());info='已保存布局'">保存布局</button><button @click="put(layoutKey,{});draw()">重排</button><button @click="app.open('timeline')">时间轴</button></div>
<small>{{info||'单击查看反向引用，双击打开'}}</small><div ref="canvas" id="graph"></div>
</template>


