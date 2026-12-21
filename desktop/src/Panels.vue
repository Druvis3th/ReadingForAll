<script setup lang="ts">
import {ref,computed,onMounted,onBeforeUnmount,watch,defineAsyncComponent} from 'vue'
import {useStudy,type Doc,date,day,put,defaults,themes,uid,scope,locate} from './study'
import {call,useLibrary,read} from './bridge'
import {types,clean,anchor,tagsOf,tagMatches} from './marks'
import Note from './Note.vue'
const Graph=defineAsyncComponent(()=>import('./Graph.vue'))
const BookForm=defineAsyncComponent(()=>import('./BookForm.vue'))
defineEmits(['transfer'])
const resetAppearance=()=>Object.assign(p,structuredClone(defaults))
const app=useStudy(),lib=useLibrary(),el=ref<HTMLDialogElement>(),name=app.dialog,id=app.dialogId,book=lib.books[+id],item=app.docs[id],x=app.draft!,p=app.prefs
const titles:Record<string,string>={import:'添加图书',manage:'管理图书',details:book?.name||'目录',compare:'选择对照图书',search:'搜索全书',favorites:'我的收藏',appearance:'外观与排版',notes:'注释中心',concepts:'概念词典',stats:'阅读统计',graph:'关系图谱',settings:'设置与备份',edit:x?.kind==='concept'?'概念词条':'阅读注释',linkEdit:'编辑关联关系',sync:'Markdown 同步',versions:'版本历史',colors:'高亮类型',timeline:'时间图层与历史回放',rename:'修改名称',rematch:'确认原文位置'}
const q=ref(name==='search'?app.query:''),v=ref(''),layer=ref(''),type=ref('全部'),filter=ref('全部'),start=ref(''),end=ref(''),recent=ref(read<string[]>('recentQ',[])),hint=ref('')
const source=ref(''),target=ref(''),relation=ref(types[0]),title=ref(lib.title),custom=ref(''),palette=ref(app.rawColors.map(a=>a.slice()))
const linkType=ref(item?.links?.[0]?.type||'关联'),linkTarget=ref(item?.links?.[0]?.id||''),linkText=ref(item?.text||'')
const linkTargets=computed(()=>app.notes.filter(n=>n.id!==id&&app.visible(n)&&(n.kind==='concept'||!app.ink(n))))
const t=ref(app.at||Date.now()),max=Date.now(),min=app.history[0]?.at||max
const dt=(n:number)=>new Date(n-new Date(n).getTimezoneOffset()*60000).toISOString().slice(0,19)
const a=ref(dt(min)),b=ref(dt(max+1000)),diff=ref(false),unit=ref('月')
const intervals=computed(()=>{
 const groups=new Map<string,{start:string;end:string;count:number}>()
 for(const x of app.notes.filter(x=>x.kind==='note')){
 let d=new Date(x.created!)
 if(unit.value==='周')d.setDate(d.getDate()-(d.getDay()+6)%7)
 if(unit.value==='年')d.setMonth(0)
 if(['年','月'].includes(unit.value))d.setDate(1)
 const label=day(+d)
 if(unit.value==='周')d.setDate(d.getDate()+6)
 if(unit.value==='月')d.setMonth(d.getMonth()+1,0)
 if(unit.value==='年')d.setMonth(11,31)
 groups.set(label,{start:label,end:day(+d),count:(groups.get(label)?.count||0)+1})
 }
 return [...groups.values()].sort((a,b)=>b.start.localeCompare(a.start))
})
function snapshot(time:number){
 const state=new Map<string,Doc>();for(const n of app.history)if(n.at!<=time)state.set(n.id,n)
 return [...state.values()].filter(n=>n.kind==='note'&&!n.deleted&&state.get(n.layer!)?.visible!==false&&!state.get(n.layer!)?.deleted)
}
const preview=computed(()=>snapshot(t.value))
const tally=computed(()=>app.notes.filter(x=>x.kind==='note'&&app.visible(x)))
const prefsFields=[['字号','size',14,36,1],['字重','weight',300,900,100],['行距','line',1.2,2.8,.05],['字距','space',0,5,.25],['段距','gap',0,3,.1],['宽度','width',460,1300,10],['历史层 %','fade',10,100,1],['高亮强度 %','strength',10,100,1]] as const
const fontFields=[['正文','font'],['标题','heading'],['界面','ui']] as const
const tintKeys=['paper','ink','tone','rail']
const schedule=ref({...app.schedule})
const backup=ref<{files:string[];path:string;vault:string}>({files:[],path:'',vault:''})
const currentConflict=computed(()=>app.conflicts[0])
const merged=ref(''),mergeTitle=ref('')
watch(currentConflict,conflict=>{if(conflict){merged.value=app.docs[conflict.id]?.text||'';mergeTitle.value=app.docs[conflict.id]?.title||''}},{immediate:true})
function resolve(use:string){return app.sync({...currentConflict.value,use,text:merged.value,title:mergeTitle.value})}
async function settings(op='list',file=''){
 if(op==='restore'&&!confirm('恢复数据库会回退到此备份。恢复前将自动备份，自动同步暂停到下次手动检查。'))return
 const result=await call<typeof backup.value>({op,name:file})
 if(op==='restore'){sessionStorage.clear();location.reload();return}
 backup.value=result;hint.value=op==='verify'?'校验通过':op==='backup'?'备份成功':''
}
async function config(){
 const result=await call<{schedule:typeof schedule.value}>({op:'schedule',...schedule.value})
 app.schedule=result.schedule;hint.value='已保存自动任务设置'
}
const protocolBusy=ref(false)
async function toggleProtocol(e:Event){
 protocolBusy.value=true
 try{await app.setProtocol((e.target as HTMLInputElement).checked);hint.value=(e.target as HTMLInputElement).checked?'已启用并注册 studyreader:// 回链':'已关闭并清理协议注册'}
 catch(err){hint.value=String(err);(e.target as HTMLInputElement).checked=app.protocol.enabled}
 finally{protocolBusy.value=false}
}
async function cleanupProtocol(){
 protocolBusy.value=true
 try{await app.cleanupProtocol();hint.value='已清理本机协议注册'}
 catch(err){hint.value=String(err)}
 finally{protocolBusy.value=false}
}
async function refreshProtocol(){
 try{await app.refreshProtocol()}catch(err){hint.value=String(err)}
}
async function font(e:Event){
 const file=(e.target as HTMLInputElement).files?.[0]
 if(file)await app.addFont(file.name.replace(/[^\w\u3400-\u9fff.-]/g,'_'),await file.arrayBuffer(),true)
}
async function saveDoc(){
 if(!x.title.trim()||x.kind==='concept'&&app.notes.some(y=>y.kind==='concept'&&x.title===y.title&&x.id!==y.id))throw Error('请填写有效标题，概念名称不可重复')
 app.selected=await app.save({...x,title:x.title.trim()})
 app.close()
}
function addRelation(){
 if(!target.value)return
 const links=(x.links??=[])
 if(!links.some(l=>l.id===target.value&&l.type===relation.value))links.push({id:target.value,type:relation.value})
 target.value=''
}
async function saveLink(){
 const cur=app.docs[id];if(!cur)return
 const rest=(cur.links||[]).slice(1).filter(l=>l.id!==linkTarget.value||l.type!==linkType.value)
 const links=linkTarget.value?[{id:linkTarget.value,type:linkType.value},...rest]:rest
 await app.save({...cur,text:linkText.value,links})
 app.selected=id;app.close();app.tip('关联关系已更新')
}
async function recover(d:Doc){
 const prev=app.docs[d.id]
 await app.save({...d,deleted:false,rev:prev?.rev});app.close()
}
async function remove(){if(confirm('将这条记录移入回收站？')){await app.save({...x,deleted:true});app.close()}}
const filterBooks=ref({author:'',series:'',category:''})
const bookKeys=[['author','作者'],['series','系列'],['category','分类']] as const
const bookOptions=computed(()=>lib.books.map((n,i)=>({n,i})).filter(x=>!x.n.archived))
function layerLabel(l:Doc){
 const s=scope(l)
 const name=s==='ismism'?'主义主义':lib.books.find(b=>b.slug===s||b.scope===s)?.name||s
 return name+' · '+l.title
}
const allowed=computed(()=>lib.books.filter((n,i)=>!n.archived&&(!v.value||+v.value===i)&&bookKeys.every(([k])=>!filterBooks.value[k]||n[k]===filterBooks.value[k])).map(n=>n.slug))
const needle=computed(()=>q.value.trim().toLowerCase())
const excerpts=computed(()=>{
 if(type.value!=='摘录'||!needle.value)return []
 return app.notes.filter(n=>{
  if(n.kind!=='note'||!n.quote||!n.chapter||!app.by[n.chapter]||!app.visible(n))return false
  if(!allowed.value.includes(app.by[n.chapter].book.slug))return false
  if(layer.value&&n.layer!==layer.value)return false
  if(start.value&&day(n.created!)<start.value||end.value&&day(n.created!)>end.value)return false
  return n.quote.toLowerCase().includes(needle.value)
 })
})
const matches=computed(()=>{
 const rows=filter.value==='回收站'?Object.values(app.docs).filter(n=>n.deleted&&n.kind!=='layer'):app.notes
 return rows.filter(n=>{
 if(!['note','concept'].includes(n.kind))return false
 if(name==='notes'&&n.kind!=='note'||name==='concepts'&&n.kind!=='concept')return false
 if(!['回收站','待重新关联'].includes(filter.value)&&app.ink(n))return false
 if(filter.value==='待重新关联'&&!n.pending)return false
 if(name==='search'||filter.value==='当前可见'){if(!app.visible(n))return false}
 else if(n.kind==='note'&&(app.docs[n.layer!]?.deleted||app.layers.indexOf(app.docs[n.layer!])>app.layers.indexOf(app.owner(app.ws.active,scope(app.docs[n.layer!])))))return false
 if((v.value||Object.values(filterBooks.value).some(Boolean))&&!allowed.value.includes(app.by[n.chapter!]?.book.slug))return false
 if(layer.value&&n.layer!==layer.value||start.value&&day(n.created!)<start.value||end.value&&day(n.created!)>end.value)return false
 if(type.value==='原文'||type.value==='摘录'||type.value==='注释'&&n.kind!=='note'||type.value==='概念'&&n.kind!=='concept')return false
 if(type.value==='标签')return tagMatches(tagsOf(n.text||''),needle.value)
 return [n.title,n.text,n.quote,n.chapterTitle].join(' ').toLowerCase().includes(needle.value)
 })
})
const offset=ref(0),hits=ref<{total:number;hits:{id:string;n:number;snippet:string}[];counts:Record<string,number>}>({total:0,hits:[],counts:{}})
let seq=0,delay=0
async function find(){
 const version=++seq;hits.value={total:0,hits:[],counts:{}}
 if(!needle.value||!['全部','原文'].includes(type.value))return
 const ids=layer.value||start.value||end.value?app.notes.filter(n=>app.visible(n)&&(!layer.value||n.layer===layer.value)&&(!start.value||day(n.created!)>=start.value)&&(!end.value||day(n.created!)<=end.value)).map(n=>n.chapter):null
 const result=await call<typeof hits.value>({op:'search',q:needle.value,books:allowed.value,offset:offset.value,ids})
 if(version===seq)hits.value=result
}
watch([q,type,v,filterBooks,layer,start,end],()=>{if(name!=='search')return;seq++;offset.value=0;clearTimeout(delay);delay=window.setTimeout(find,125)},{deep:true})
function visit(k:string,n:number){
 put('recentQ',[q.value,...recent.value.filter(v=>v!==q.value)].slice(0,12))
 app.go(k,app.ws.active)
 app.jumpTarget={i:app.ws.active,term:q.value.trim(),index:n,time:Date.now()}
}
function page(step:number){offset.value+=step;find();el.value!.scrollTop=0}
function total(s:Record<string,number>){return Object.values(s).reduce((n,x)=>n+x,0)}
const days=Array.from({length:7},(_,i)=>{const d=new Date();d.setDate(d.getDate()+i-6);return day(+d)})
function elapsed(t:number){return t<60?t+' 秒':Math.floor(t/60)+' 分钟'}
const candidate=ref<ReturnType<typeof anchor>[]>([])
async function rematch(){
 if(!app.by[item.chapter!])return
 const root=document.createElement('article');root.innerHTML=clean(await app.body(item.chapter!))
 const grams=(s:string)=>new Set([...s].map((_,i)=>s.slice(i,i+2))),old=grams(item.quote!)
 candidate.value=[...root.querySelectorAll('p,li,h2')].map(e=>{
 const text=e.textContent||'',g=grams(text),score=[...g].filter(c=>old.has(c)).length/(old.size+g.size)
 const r=new Range();r.selectNodeContents(root);r.setEndBefore(e);const idx=r.toString().length
 return {...anchor(app.by[item.chapter!],root.textContent!,idx,idx+text.length),score}
 }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,3)
}
function manual(){const k=app.by[item.chapter!]?.id||lib.books.find(b=>b.scope===scope(app.docs[item.layer!]))?.chapters[0].id
 if(k){app.repair=id;app.go(k)}else app.tip('找不到原书')}
async function saveName(){if(!title.value.trim())return;await app.save({...app.docs.libraryName,id:'libraryName',kind:'preference',title:title.value.trim()});app.close()}
onMounted(()=>{el.value?.showModal();if(name==='settings'){settings();app.refreshProtocol().catch(()=>{})}if(name==='rematch')rematch()
 if(name==='search'){find();document.querySelector<HTMLInputElement>('#find')?.focus()}})
onBeforeUnmount(()=>{clearTimeout(delay);seq++})
</script>
<template>
<dialog id="panel" ref="el" :closedby="['details','search','stats','compare','favorites','notes','concepts','appearance','graph'].includes(name)?'any':'closerequest'" :class="{appearanceDrawer:name==='appearance',wideModal:['notes','concepts','graph','timeline','sync','search','stats'].includes(name)}" @close="app.close()">
<div class="heading flex"><h2>{{titles[name]}}</h2><button class="push" @click="app.close()">关闭 ×</button></div>
<p class="warn" role="status">{{app.message||hint}}</p>
<form v-if="name==='rename'" @submit.prevent="saveName"><input id="newName" maxlength="32" v-model="title" required><div class="actions"><button class="pill">保存</button><button type="button" @click="title='我的书房'">恢复默认</button></div></form>
<BookForm v-else-if="name==='import'||name==='manage'"/>
<template v-else-if="name==='details'">
<small>{{[book.series,book.author,book.publisher,book.category,book.tags,book.status].filter(Boolean).join(' · ')}}</small>
 <div class="actions"><button class="pill" @click="app.go(lib.lastFor(book.slug)||book.chapters[0].id)">开始阅读</button><button v-if="book.scope" @click="app.open('manage',id)">管理图书</button></div>
<div class="row" v-for="(c,i) in book.chapters" :key="c.id"><small>{{i+1}}</small><a @click="app.go(c.id)">{{c.title}}</a><button @click="app.favorite(c.id)">{{app.favorites.includes(c.id)?'★':'☆'}}</button></div>
</template>
 <template v-else-if="name==='compare'"><input id="chooseTitle" placeholder="书名或作者" v-model="q"><div id="compareBooks"><button v-for="n in lib.books.filter(n=>!n.archived&&[n.name,n.author].join(' ').toLowerCase().includes(needle))" :key="n.slug" class="match" @click="app.go(n.chapters.find(c=>c.id===lib.lastFor(n.slug))?.id||n.chapters[0].id,1)">{{n.name}} · {{n.chapters.length}} 章</button></div></template>
<template v-else-if="name==='favorites'"><div class="row" v-for="c in app.chapters.filter(x=>app.favorites.includes(x.id))" :key="c.id"><a @click="app.go(c.id,app.ws.active)">{{c.book.name}} · {{c.title}}</a><button @click="app.favorite(c.id)">取消收藏</button></div><p v-if="!app.favorites.length">暂无收藏</p></template>
<template v-else-if="['notes','concepts','search'].includes(name)">
<input id="find" maxlength="160" placeholder="搜索原文、笔记、概念和标签" v-model="q">
<div class="actions" v-if="name==='search'"><button v-for="n in ['全部','原文','摘录','注释','概念','标签']" :key="n" :class="{chip:type===n}" @click="type=n">{{n}}</button></div>
<div class="actions">
<select id="volume" v-model="v"><option value="">全部图书</option><option v-for="o of bookOptions" :key="o.n.slug" :value="String(o.i)">{{o.n.name}}</option></select>
<select v-for="[k,label] in bookKeys" :key="k" v-model="filterBooks[k]"><option value="">全部{{label}}</option><option v-for="n of new Set(lib.books.map(b=>b[k]).filter(Boolean))" :key="n">{{n}}</option></select>
<select v-model="layer"><option value="">所有图层</option><option v-for="l of app.layers" :key="l.id" :value="l.id">{{layerLabel(l)}}</option></select>
<template v-if="name!=='search'"><select v-model="filter"><option v-for="n of ['全部','当前可见','待重新关联','回收站']" :key="n">{{n}}</option></select>
<button class="pill" @click="app.edit(undefined,{},name==='notes'?'note':'concept')">＋ 新建</button></template></div>
<div class="actions"><input type="date" title="起始日期" v-model="start">至<input type="date" title="结束日期" v-model="end"></div>
<div class="actions" v-if="name==='search'&&!needle">最近搜索<button class="chip" v-for="x in recent" :key="x" @click="q=x">{{x}}</button><button @click="recent=[];put('recentQ',[])">清空</button></div>
<template v-else><div id="matches">
<p class="dim" v-if="name==='search'&&(layer||start||end)&&(type==='全部'||type==='原文')">已按图层/日期限定在有匹配标记的章节内检索全文</p>
<template v-if="type==='摘录'">
<p class="dim">{{needle ? excerpts.length+' 条摘录' : '输入关键词搜索高亮与批注的原文摘录'}}</p>
<button class="match excerpt-hit" v-for="n in excerpts" :key="n.id" @click="app.jump(n)"><small>{{app.by[n.chapter!]?.book.name}} · {{n.chapterTitle}}</small>{{n.quote}}</button>
<p class="dim" v-if="needle&&!excerpts.length">未找到匹配的摘录</p>
</template>
<template v-else>
<p class="dim" v-if="name==='search'">{{hits.total}} 处原文 · {{matches.length}} 条笔记与概念</p>
<div id="cards"><template v-for="d in matches" :key="d.id"><div v-if="d.deleted" class="card">{{d.title}} <button @click="recover(d)">恢复</button></div><Note v-else :item="d"/></template></div>
<button class="match" v-for="hit in hits.hits" :key="hit.id+'-'+hit.n" @click="visit(hit.id,hit.n)"><small>{{app.by[hit.id]?.book.name}} · {{app.title(hit.id)}}</small>{{hit.snippet}}</button>
<div class="actions"><button v-if="offset" @click="page(-60)">上一页</button><button v-if="offset+60<hits.total" @click="page(60)">下一页</button></div>
</template>
</div></template>
</template>
<template v-else-if="name==='edit'">
<form id="editor" @submit.prevent="saveDoc">
<blockquote v-if="x.quote">{{x.quote}}</blockquote><input id="title" placeholder="标题" required v-model="x.title">
<div v-if="x.kind==='note'" class="actions"><small>{{app.docs[x.layer!]?.title}}</small><select v-model.number="x.color"><option v-for="([label],i) of app.colors" :value="i" :key="i">{{label}}</option></select></div>
<textarea id="text" rows="7" placeholder="支持 Markdown、[[概念]] 和 #标签" v-model="x.text"></textarea>
<div class="actions"><button v-for="(e,i) in x.links" :key="i" type="button" class="chip" @click="x.links?.splice(i,1)">{{e.type}} · {{app.docs[e.id]?.title}} ×</button></div>
<div class="actions"><select id="relationType" v-model="relation"><option v-for="t of types" :key="t">{{t}}</option></select><select id="relationTarget" v-model="target"><option value="">已有笔记或概念…</option><option v-for="n of app.notes.filter(n=>n.id!==x.id&&app.visible(n)&&!app.ink(n))" :value="n.id" :key="n.id">{{n.book}} {{n.title}}</option></select><button type="button" id="addRelationBtn" @click="addRelation">添加关联</button></div>
<div class="actions"><button class="pill">保存</button><template v-if="x.rev"><button type="button" @click="remove">移入回收站</button><button type="button" @click="app.linkStart=x.id;app.close()">作为关联起点</button><button type="button" v-if="x.quote" @click="app.open('rematch',id)">重新定位</button></template></div></form></template>
<template v-else-if="name==='linkEdit'&&item">
<blockquote v-if="item.quote">{{item.quote}}</blockquote>
<p class="dim">关系笔记：{{item.title}}</p>
<label>关系类型 <select id="linkType" v-model="linkType"><option v-for="t of types" :key="t">{{t}}</option></select></label>
<label>关联目标 <select id="linkTarget" v-model="linkTarget"><option value="">无关联目标</option><option v-if="linkTarget&&!linkTargets.some(n=>n.id===linkTarget)" :value="linkTarget">{{app.docs[linkTarget]?.title||linkTarget}}（当前）</option><option v-for="n in linkTargets" :key="n.id" :value="n.id">{{app.by[n.chapter!]?.book.name||'概念'}} · {{n.title}}</option></select></label>
<textarea id="linkText" rows="5" placeholder="补充批注（可选，支持 Markdown、[[概念]] 和 #标签）" v-model="linkText"></textarea>
<div class="actions"><button class="pill" type="button" @click="saveLink">保存关联关系</button><button type="button" @click="app.close()">稍后再说</button></div>
</template>
<template v-else-if="name==='versions'"><section class="card" v-for="d in app.history.filter(d=>d.id===id&&(!app.at||d.at!<=app.at)).reverse()" :key="d.rev"><small>{{date(d.at)}} · v{{d.rev}}</small><h3>{{d.title}}</h3><blockquote>{{d.quote}}</blockquote><p>{{d.text}}</p><button v-if="app.editable(item)" @click="recover(d)">恢复此版本</button></section></template>
<template v-else-if="name==='rematch'"><blockquote>{{item.original||item.quote}}</blockquote><button class="pill" @click="manual">手动选择新位置</button><section class="card" v-for="c of candidate" :key="c.start">{{c.quote}}<button @click="app.save({...item,...c,pending:false,original:item.original||item.quote}).then(()=>app.close())">关联此段</button></section></template>
<Graph v-else-if="name==='graph'"/>


<template v-else-if="name==='settings'">
<div class="actions"><button @click="app.open('rename')" class="chip">修改名称</button>{{lib.title}}<button @click="$emit('transfer')">迁移配置</button><button @click="app.open('colors')">高亮类型</button></div>
<h3>后台任务</h3>
<label><input type="checkbox" v-model="schedule.enabled"> 自动双向同步</label>
<div class="actions">间隔 <input type="number" min="10" max="3600" v-model.number="schedule.interval"> 秒 <button class="chip" @click="app.sync()">立即同步</button></div>
<p>最近同步 {{date(app.lastSync)}} · {{app.conflicts.length}} 项冲突</p>
<label><input type="checkbox" v-model="schedule.backup"> 自动备份 · 每日 / 每周 / 每月</label>
<p class="dim">程序运行时每分钟检查是否需要备份，启动时补建当前周期。最近检查 {{date(app.schedule.backupAt)}}</p>
<p v-if="app.schedule.error" class="warn">{{app.schedule.error}}</p>
<p v-if="app.schedule.restored">已恢复数据库，手动检查后才会恢复自动同步。</p>
<div class="actions"><button class="pill" @click="config">保存任务设置</button></div>
<h3>Obsidian 回链协议</h3>
<label><input type="checkbox" :checked="app.protocol.enabled" :disabled="protocolBusy" @change="toggleProtocol"> 启用 studyreader:// 回链</label>
<p class="dim">注册状态：{{app.protocol.registered?'已注册':'未注册'}} · 程序：{{app.protocol.exe||'未知'}}</p>
<p class="dim">开启后，桌面版同步到 Obsidian 的原文回链可直接唤起并定位章节或笔记；隔离测试模式不会写入系统注册表。</p>
<p v-if="app.protocol.error" class="warn">{{app.protocol.error}}</p>
<div class="actions"><button class="chip" :disabled="protocolBusy" @click="refreshProtocol">刷新协议状态</button><button class="chip" :disabled="protocolBusy" @click="cleanupProtocol">清理协议注册</button></div>
<p>知识库　{{backup.vault}}</p><p>备份目录　{{backup.path}}</p>
<div class="actions"><h3>数据库备份</h3><button class="chip" @click="settings('backup')">立即备份</button></div>
<div class="row" v-for="f of backup.files" :key="f"><span>{{f}}</span><button @click="settings('verify',f)">校验</button><button @click="settings('restore',f)">恢复</button></div>
</template>
<template v-else-if="name==='sync'">
<p>最近同步 {{date(app.lastSync)}} · {{app.conflicts.length}} 项冲突</p><p v-for="issue in app.issues" :key="issue">{{issue}}</p>
<template v-if="currentConflict">
<h3>{{currentConflict.path}}</h3>
<p v-if="currentConflict.contextChanged">引用区发生变化，请先将要保留的内容移入正文或合并框。</p>
<div class="pair"><div>桌面版 {{app.docs[currentConflict.id]?.title}} {{app.docs[currentConflict.id]?.deleted?'已删除':''}}<pre>{{app.docs[currentConflict.id]?.text}}</pre></div><div>Markdown · {{currentConflict.title}} {{currentConflict.deleted?'已删除':''}}<pre>{{currentConflict.text}}</pre></div></div>
<input id="mergedTitle" v-model="mergeTitle"><textarea id="merged" rows="6" v-model="merged"></textarea>
<div class="actions"><button class="chip" @click="resolve('local')">保留桌面版</button><button class="chip" @click="resolve('external')">{{currentConflict.deleted?'确认删除':'采用外部版'}}</button><button class="pill" @click="resolve('merge')">保存人工合并</button></div>
</template>
<p v-else>自动同步{{app.schedule.enabled?'已开启 · 每 '+app.schedule.interval+' 秒':'已关闭'}}。</p>
</template>
<template v-else-if="name==='colors'"><p v-if="app.themePaintOverrides" class="dim">当前主题有自定义覆写色，此处修改的是全局默认色</p><div class="row" v-for="(pair,j) in palette" :key="j"><input v-model="pair[0]"><input type="color" v-model="pair[1]"></div><button class="pill" @click="app.save({...app.docs.palette,id:'palette',kind:'colors',title:'高亮类型',colors:palette}).then(()=>app.close())">保存</button></template>
<template v-else-if="name==='appearance'">
<div class="looks"><div class="themes"><button v-for="([n,b,c],i) in themes" :class="{picked:app.theme===i}" :key="n" :style="{background:p.tints[i]?.paper||b,color:p.tints[i]?.ink||c}" @click="p.mode='manual';p.theme=i">文<span>{{n}}</span></button></div>
<div class="actions"><select v-model="p.mode"><option value="manual">手动主题</option><option value="system">跟随系统</option><option value="time">日夜定时</option></select>
<template v-if="p.mode==='time'">日间<input type="time" v-model="p.daytime">夜间<input type="time" v-model="p.night"></template>
<label class="chip">导入字体<input id="fontfile" type="file" hidden @change="font" accept=".ttf,.otf,.woff,.woff2"></label></div>
<div class="preview">哲学从追问世界开始。<br>在阅读中，重新审视熟悉的概念。</div>
<div class="fontpick"><label v-for="[label,k] of fontFields" :key="k">{{label}}<select v-model="p[k]"><option v-for="f of new Set([p[k],...app.fonts])" :key="f">{{f}}</option></select></label></div>
<div class="ranges"><label v-for="[label,k,lo,hi,step] of prefsFields" :key="k">{{label}}<input type="range" :min="lo" :max="hi" :step="step" v-model.number="p[k]"><output>{{p[k]}}</output></label></div>
<div class="actions"><label><input type="checkbox" v-model="p.indent">首行缩进</label><label><input type="checkbox" v-model="p.justify">两端对齐</label></div>
<details><summary>自定义当前主题</summary><div class="actions"><label v-for="(k,i) of tintKeys" :key="k">{{['背景','文字','强调','侧栏'][i]}}<input type="color" :value="p.tints[app.theme]?.[k]||themes[app.theme][i+1]" @input="(p.tints[app.theme]??={})[k]=($event.target as HTMLInputElement).value"></label></div>
<div class="actions">高亮色 <input v-for="([n,col],i) of app.colors" :key="i" type="color" :title="n" :value="col" @input="(p.paints[app.theme]??={})[i]=($event.target as HTMLInputElement).value"></div></details>
<div class="actions"><input placeholder="阅读配置名称" id="profile" v-model="custom"><button class="pill" @click="custom.trim() && (app.profiles[custom.trim()]=JSON.parse(JSON.stringify(p)))">保存配置</button><button @click="resetAppearance">重置</button></div>
<div class="actions"><button class="chip" v-for="(v,n) of app.profiles" :key="n" @click="Object.assign(p,JSON.parse(JSON.stringify(v)))">{{n}}</button></div></div>
</template>
<template v-else-if="name==='timeline'">
<h3>历史回放 · 只读</h3><input type="range" :min="min" :max="max" v-model.number="t"><p>{{date(t)}} · {{preview.length}} 条标记</p>
<p v-for="x in preview.slice(-4)" :key="x.id">{{x.title}} · {{x.text?.slice(0,70)}}</p>
<div class="actions"><button class="pill" @click="app.time(t)">进入回放</button><button @click="app.time(0)">返回现在</button></div>
<h3>自动时间图层</h3><div class="actions"><select v-model="unit"><option v-for="u of ['日','周','月','年']" :key="u">{{u}}</option></select>
<button class="chip" v-for="d of intervals" :key="d.start" @click="app.from=d.start;app.to=d.end;app.close()">{{d.start}} · {{d.count}}</button></div>
<div class="actions"><input type="date" v-model="app.from">至<input type="date" v-model="app.to"><button @click="app.close()">应用</button><button @click="app.from=app.to='';app.close()">清除</button></div>
<h3>时间点对比</h3><div class="actions"><input type="datetime-local" step="1" v-model="a"><input type="datetime-local" step="1" v-model="b"><button @click="diff=true">对比</button></div>
<div id="diff" v-if="diff"><div v-for="(k,i) of [a,b]" :key="i"><section class="card" v-for="d in snapshot(Date.parse(k))" :key="d.id"><small>{{date(d.at)}}</small><h3>{{d.title}}</h3><blockquote>{{d.quote}}</blockquote>{{d.text}}</section></div></div>
</template>
<template v-else-if="name==='stats'">
<div class="statTiles"><div><strong>{{elapsed(Object.values(app.log).reduce((n,r)=>n+total(r),0))}}</strong>累计阅读</div><div><strong>{{Object.keys(app.log).length}}</strong>阅读天数</div><div><strong>{{app.chapters.filter(c=>lib.progress[c.id]===100).length}} / {{app.chapters.length}}</strong>已读章节</div><div><strong>{{tally.filter(app.ink).length}} / {{tally.filter(n=>!app.ink(n)).length}}</strong>可见高亮 / 注释</div></div>
<h3>近七天</h3><div class="chart"><div v-for="d in days" :key="d"><small>{{elapsed(total(app.log[d]||{}))}}</small><i :style="{height:3+total(app.log[d]||{})*88/Math.max(1,...days.map(v=>total(app.log[v]||{})))+'px'}"/>{{d.slice(5)}}</div></div>
<h3>分卷进度</h3><div class="row" v-for="n in lib.books" :key="n.slug"><span>{{n.name}}</span><progress :value="n.chapters.reduce((sum,c)=>sum+(lib.progress[c.id]||0),0)/n.chapters.length" max="100"></progress><small>已读 {{n.chapters.filter(c=>lib.progress[c.id]===100).length}} / {{n.chapters.length}}</small></div>
</template>
</dialog></template>
