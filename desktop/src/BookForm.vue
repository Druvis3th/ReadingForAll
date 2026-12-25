<script setup lang="ts">
import {ref,reactive,shallowRef} from 'vue'
import {call,useLibrary} from './bridge'
import {useStudy} from './study'
import {encode,supported,github,cover,prepareBook} from './ingest'
const app=useStudy(),lib=useLibrary()
const book=app.dialog==='manage'?lib.books[+app.dialogId]:undefined
const mode=ref('本地文件'),files=shallowRef<Record<string,Uint8Array>>({}),url=ref(''),etag=ref(''),paths=ref<string[]>([]),busy=ref(false),status=ref('')
const keepOriginal=ref(false)
const prepared=shallowRef<Awaited<ReturnType<typeof prepareBook>>>()
const fields={name:'书名',author:'作者',series:'系列',order:'系列顺序',publisher:'出版社',category:'分类',tags:'标签',status:'阅读状态'}
const meta=reactive<Record<string,string>>({})
for(const k of Object.keys(fields) as (keyof typeof fields)[])meta[k]=String(book?.[k]??'')
async function choose(e:Event){
 const list=Array.from((e.target as HTMLInputElement).files||[]).filter(f=>supported(f.name))
 files.value={};paths.value=[]
 if(list.reduce((n,f)=>n+f.size,0)>64*1024*1024){status.value='文件超过 64 MB';return}
 busy.value=true
 prepared.value=undefined
 try{const map:Record<string,Uint8Array>=Object.create(null)
 for(const f of list)map[f.webkitRelativePath||f.name]=new Uint8Array(await f.arrayBuffer())
 files.value=map;paths.value=Object.keys(map);status.value='已选择 '+paths.value.length+' 个文件'
 }catch(e){status.value=String(e)}finally{busy.value=false}
}
async function image(e:Event){
 const f=(e.target as HTMLInputElement).files?.[0]
 if(f){meta.cover=cover(new Uint8Array(await f.arrayBuffer()));if(!meta.cover)throw Error('封面请使用 3 MB 以内的图片')}
}
async function repo(){
 busy.value=true;status.value='正在读取…'
 try{const r=await github(url.value.trim());if(!r)return
 files.value=r.files;etag.value=r.etag;paths.value=[Object.keys(r.files).find(k=>/\.html?$/i.test(k))||Object.keys(r.files)[0]];status.value='请选择书稿'
 }catch(e){status.value=String(e)}finally{busy.value=false}
}
const upgrade=shallowRef<{plan:{summary:string};revision:number}>()
async function previewUpgrade(event:Event){
 if(!book)return
 await choose(event)
 if(!paths.value.length)return
 busy.value=true
 try{
  const result=await prepareBook(files.value,{...meta},'',book.etag,book,true)
  if(!result.preview)throw Error('请选择 EPUB')
  const snapshot=await call<{old:unknown;revision:number}>({op:'upgrade_source',id:book.slug})
  upgrade.value={plan:epubPlan(snapshot.old,result.request.parts,app.notes),revision:snapshot.revision}
  prepared.value=result
  status.value=''
 }catch(e){status.value=String(e)}finally{busy.value=false}
}
async function submit(update=false){
 upgrade.value=undefined
 busy.value=true;status.value='处理中…'
 try{
 if(book&&!update){const {cover,...data}=meta;await call({op:'metadata',id:book.slug,meta:data,cover});await lib.start();app.close();return}
 if(update&&book){
 const r=await github(book.repo!,book.etag)
 if(!r){status.value='没有更新';return}
 files.value=r.files;paths.value=book.paths||[];etag.value=r.etag
 }
 if(paths.value.some(p=>!files.value[p]))throw Error('原文件路径已改变，未更新')
 const result=await prepareBook(Object.fromEntries(paths.value.map(p=>[p,files.value[p]])),{...meta},book?.repo||url.value.trim(),etag.value,book)
 if(result.preview){prepared.value=result;status.value='';return}
 await commit(result.request)
 }catch(e){status.value=String(e)}finally{busy.value=false}
}
async function commit(request:Awaited<ReturnType<typeof prepareBook>>['request'],confirmed=false){
 if(upgrade.value){
   const fresh=await call<{old:unknown;revision:number}>({op:'upgrade_source',id:request.id})
   if(fresh.revision!==upgrade.value.revision || JSON.stringify(epubPlan(fresh.old,request.parts,app.notes))!==JSON.stringify(upgrade.value.plan))
     throw Error('匹配结果已变化，请重新预览')
 }
 const r=await call<{id:string;unchanged?:boolean}>({...request,...upgrade.value,original:keepOriginal.value&&request.epub?encode(files.value[paths.value[0]]):undefined,confirmEpubWarnings:confirmed})
 if(r.unchanged){status.value='没有更新';return}
 sessionStorage.setItem('lastImported',r.id)
 location.reload()
}
async function confirmPreview(){
 if(!prepared.value)return
 busy.value=true;status.value='正在写入书库…'
 try{await commit(prepared.value.request,true)}catch(e){status.value=String(e)}finally{busy.value=false}
}
</script>
<template>
<template v-if="prepared?.preview">
<p v-if="upgrade">{{upgrade.plan.summary}}</p><h3>EPUB {{book?'更新':'导入'}}预览</h3>
<p>{{prepared.preview.title}} · {{prepared.preview.primary}} 个正文文档</p>
<blockquote v-if="prepared.preview.excerpt">{{prepared.preview.excerpt}}</blockquote>
<details v-if="prepared.preview.warnings.length" open><summary>导入提示 · {{prepared.preview.warnings.length}} 条</summary><ul><li v-for="warning of prepared.preview.warnings" :key="warning">{{warning}}</li></ul></details>
<details open><summary>目录 · {{prepared.preview.toc.length}} 项</summary>
<ol class="epub-preview"><li v-for="(entry,i) of prepared.preview.toc" :key="i" :data-depth="Math.min(5,entry.depth)">{{entry.title}}</li></ol></details>
<label><input type="checkbox" v-model="keepOriginal">在本机留存原件</label><div class="actions"><button class="pill" :disabled="busy" @click="confirmPreview">确认{{book?'更新':'导入'}}</button><button :disabled="busy" @click="prepared=undefined;status=''">返回</button></div><p role="status">{{status}}</p>
</template>
<template v-else>
<template v-if="!book">
<div class="actions"><button v-for="name in ['本地文件','文件夹','GitHub 仓库']" :key="name" :class="{chip:name===mode}" :disabled="busy" @click="mode=name;files={};paths=[];url='';status=''">{{name}}</button></div>
<template v-if="mode==='GitHub 仓库'">
<div class="actions"><input placeholder="https://github.com/作者/仓库" v-model="url" :disabled="busy" @input="files={};paths=[]"><button class="chip" :disabled="busy" @click="repo">读取仓库</button></div>
<div id="sources"><label v-for="p in Object.keys(files)" :key="p"><input type="checkbox" v-model="paths" :value="p">{{p}}</label></div>
</template>
<input v-else :key="mode" type="file" multiple :webkitdirectory="mode==='文件夹'?true:undefined" id="files" accept=".md,.markdown,.txt,.html,.htm,.xhtml,.epub" @change="choose">
<p class="dim">支持 HTML、EPUB、Markdown 和 TXT，多个文件按自然顺序合并。总计不超过 64 MB。</p></template>
<label v-if="book?.format?.toUpperCase()==='EPUB'">原位升级 EPUB<input type="file" accept=".epub" :disabled="busy" @change="previewUpgrade"></label>
<div class="metadata"><label v-for="(label,key) of fields" :key="key">{{label}}<input :id="'meta'+key" maxlength="180" v-model="meta[key]" :placeholder="key==='name'?'自动识别':'选填'"></label></div>
<label class="coverFile">封面<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" @change="image"></label>
<p class="dim">{{book?.repo}}</p>
<div class="actions"><button id="doImport" class="pill" :disabled="busy" @click="submit()">{{book?'保存修改':'导入图书'}}</button>
<button v-if="book?.repo" :disabled="busy" @click="submit(true)">检查更新</button>
<button v-if="book" @click="app.archive(+app.dialogId,!book.archived)">{{book.archived?'恢复上架':'归档并保留笔记'}}</button></div><p>{{status}}</p>
</template>
</template>

