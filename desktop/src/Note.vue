<script setup lang="ts">
import {computed} from 'vue'
import {useStudy, date, shortDate, type Doc} from './study'
import {md} from './marks'
const {item,full=false}=defineProps<{item:Doc;full?:boolean}>()
const app=useStudy()
const refs=computed(()=>app.notes.filter(n=>n.id!==item.id&&app.visible(n)).flatMap(n=>{
 const a=app.edges(item).find(l=>l.id===n.id),b=app.edges(n).find(l=>l.id===item.id)
 return a||b?[{n,label:a?a.type+' → ':'← '+b!.type}]:[]
}))
const chain=computed(()=>{
 const ids=new Set([item.id])
 for(const id of ids)for(const x of app.notes.filter(n=>app.visible(n)))for(const l of x.links||[])if(l.type!=='关联'&&(x.id===id||l.id===id)){ids.add(l.id);ids.add(x.id)}
 return app.notes.filter(x=>x.id!==item.id&&app.visible(x)&&(ids.has(x.id)||x.chapter&&x.chapter===item.chapter&&x.quote&&item.quote&&!app.ink(x)&&x.start!<item.start!+item.quote.length&&item.start!<x.start!+x.quote.length)).reverse()
})
function follow(){
 const {chapter,book,chapterTitle,quote,start,prefix,suffix,pdfBoxes,pdfRect}=item
 app.edit(undefined,{chapter,book,chapterTitle,quote,start,prefix,suffix,pdfBoxes,pdfRect},'note',[{id:item.id,type:'补充'}])
}
</script>
<template>
<section :data-id="item.id" class="card" :class="{chosen:app.selected===item.id}" @click="!($event.target as HTMLElement).closest('a,button,details') && app.jump(item)">
<small class="cardMeta"><span class="metaLead"><i class="inkDot" :style="{background:app.colors[item.color||0]?.[1]||'var(--accent)'}"></i><span>{{item.book}} · {{app.docs[item.layer!]?.title||'概念'}}</span></span><time class="metaTime" :title="date(item.at)">{{shortDate(item.at)}}</time></small>
<h3>{{item.title}}</h3><small>{{item.chapterTitle?.slice(0,50)}}</small>
<blockquote v-if="item.quote">{{full?item.quote:item.quote.slice(0,130)}}</blockquote>
<div v-if="full" class="prose" v-html="md(item.text||'')"></div><p v-else>{{item.text?.slice(0,160)}}</p>
<div v-if="full" class="actions"><button class="chip" v-for="{n,label} in refs" :key="n.id" @click="app.go('n-'+n.id,app.ws.active)">{{label}}{{n.title}}</button></div>
<details v-if="full&&chain.length"><summary>思想演变与同段思考 · {{chain.length}}</summary><div v-for="n in chain" :key="n.id" class="step"><small>{{date(n.created)}}</small><button @click="app.go('n-'+n.id)">{{n.title}}</button><p>{{n.text}}</p></div></details>
<div class="actions">
<button v-if="item.chapter" @click="app.jump(item)">定位</button><button v-if="item.chapter" @click="app.jump(item,1-app.ws.active)">对照</button>
<button @click="app.go('n-'+item.id,app.ws.active)">打开</button>
<button v-if="app.editable(item)" @click="app.edit(item)">编辑</button>
<button v-if="item.kind==='note'&&app.editable(item)" @click="follow">追加</button>
<button v-if="app.editable(item)&&item.links?.length" @click="app.open('linkEdit',item.id)">编辑关联</button>
<button @click="app.open('versions',item.id)">历史</button><button @click="app.open('graph',item.id)">局部图谱</button>
<button v-if="item.kind==='concept'" @click="app.query=item.title;app.open('search')">全书位置</button>
<button v-if="item.pending" @click="app.open('rematch',item.id)">待关联</button></div>
</section></template>
