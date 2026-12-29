<script setup lang="ts">
import {ref,computed,onMounted,onBeforeUnmount,watch,defineAsyncComponent} from 'vue'
import {X,Bookmark,Plus,Keyboard,FolderOpen,Download,Upload,RefreshCw,ShieldCheck,Palette,Languages} from 'lucide-vue-next'
import {useStudy,type Doc,date,day,put,defaults,themes,themeList,scope,locate} from './study'
import {call,useLibrary,read} from './bridge'
import {types,clean,anchor,tagsOf,tagMatches} from './marks'
import {TARGET_LANGUAGES,getTranslationConfig,saveTranslationConfig,getTranslationCacheStats,clearTranslationCache,isLocalEndpoint,type TranslationConfig,type TranslationCacheStats} from './plugins/translator'
import Note from './Note.vue'
import EpubToc from './EpubToc.vue'
import Picker from './Picker.vue'
const Graph=defineAsyncComponent(()=>import('./Graph.vue'))
const BookForm=defineAsyncComponent(()=>import('./BookForm.vue'))
defineEmits(['transfer'])
const resetAppearance=()=>Object.assign(p,structuredClone(defaults))
const app=useStudy(),lib=useLibrary(),el=ref<HTMLDialogElement>(),name=app.dialog,id=app.dialogId,book=lib.books[+id],item=app.docs[id],x=app.draft!,p=app.prefs
const titles:Record<string,string>={import:'添加图书',manage:'管理图书',details:book?.name||'目录',compare:'选择对照图书',search:'命令与全局检索',favorites:'我的收藏',appearance:'外观与排版',notes:'注释中心',concepts:'概念词典',stats:'阅读统计',graph:'关系图谱',settings:'设置与备份',edit:x?.kind==='concept'?'概念词条':'阅读注释',linkEdit:'编辑关联关系',sync:'Markdown 同步',versions:'版本历史',colors:'高亮类型',timeline:'时间图层与历史回放',rename:'修改名称',rematch:'确认原文位置'}
const q=ref(name==='search'?app.query:''),v=ref(''),layer=ref(''),type=ref('全部'),filter=ref('全部'),start=ref(''),end=ref(''),recent=ref(read<string[]>('recentQ',[])),hint=ref('')
const target=ref(''),relation=ref(types[0]),title=ref(lib.title),custom=ref(''),palette=ref(app.rawColors.map(a=>a.slice()))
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
function quickRange(idx:number){
 const d=new Date()
 app.to=day(+d)
 if(idx===1)d.setDate(d.getDate()-(d.getDay()+6)%7)
 if(idx>=2)d.setDate(1)
 if(idx===3)d.setMonth(0)
 app.from=day(+d)
}
function snapshot(time:number){
 const state=new Map<string,Doc>();for(const n of app.history)if(n.at!<=time)state.set(n.id,n)
 return [...state.values()].filter(n=>n.kind==='note'&&!n.deleted&&state.get(n.layer!)?.visible!==false&&!state.get(n.layer!)?.deleted)
}
const preview=computed(()=>snapshot(t.value))
const tally=computed(()=>app.notes.filter(x=>x.kind==='note'&&app.visible(x)))
const viewingPdf=computed(()=>!!app.by[app.key()]?.book.pdf)
const prefsFields=[['字号','size',14,36,1],['字重','weight',300,900,100],['行距','line',1.2,2.8,.05],['字距','space',0,5,.25],['段距','gap',0,3,.1],['宽度','width',460,1300,10],['历史层 %','fade',10,100,1],['高亮强度 %','strength',10,100,1]] as const
const fontFields=[['正文','font'],['标题','heading'],['界面','ui']] as const
const tintKeys=['paper','ink','tone','rail']
const schedule=ref({...app.schedule})
type BackupList={files:string[];portables:string[];path:string;vault:string;sizes:Record<string,number>;lastVerified?:{name:string;at:number}|null;pathError?:string}
const backup=ref<BackupList>({files:[],portables:[],path:'',vault:'',sizes:{},pathError:''})
const settingsError=ref('')
const trConfig=ref<TranslationConfig>({provider_id:'openai-compat',base_url:'http://127.0.0.1:11434/v1',model:'qwen2.5:7b',target_lang:'zh-CN',system_prompt:'',batch_chars:1500,timeout_ms:30000})
const trHasKey=ref(false),trApiKeyInput=ref(''),trBusy=ref(false)
const trStats=ref<TranslationCacheStats>({total_entries:0,chapters:0,bytes:0})
const trError=ref(''),trHint=ref('')
const trIsLocal=computed(()=>isLocalEndpoint(trConfig.value.base_url))
const currentReadingBook=computed(()=>app.by[app.key()]?.book)
async function loadTranslationSettings(){
 try{
  const [cfgRes,stats]=await Promise.all([getTranslationConfig(),getTranslationCacheStats()])
  trConfig.value={...cfgRes.config}
  trHasKey.value=cfgRes.has_api_key
  trStats.value=stats
  trError.value=''
 }catch(e){
  trError.value=e instanceof Error?e.message:String(e)
 }
}
async function saveTrConfig(clearKey=false){
 trBusy.value=true;trError.value='';trHint.value=''
 try{
  const res=await saveTranslationConfig({
   base_url:trConfig.value.base_url,
   model:trConfig.value.model,
   target_lang:trConfig.value.target_lang,
   system_prompt:trConfig.value.system_prompt,
   batch_chars:trConfig.value.batch_chars,
   timeout_ms:trConfig.value.timeout_ms,
   ...(clearKey?{clear_api_key:true}:trApiKeyInput.value.trim()?{api_key:trApiKeyInput.value.trim()}:{}),
  })
  trConfig.value={...res.config}
  trHasKey.value=res.has_api_key
  trApiKeyInput.value=''
  trHint.value=clearKey?'已清除本机密钥':'已保存翻译引擎设置'
 }catch(e){
  trError.value=e instanceof Error?e.message:String(e)
 }finally{
  trBusy.value=false
 }
}
async function clearTrCache(bookOnly=false){
 const targetBook=bookOnly?currentReadingBook.value:undefined
 const label=targetBook?`「${targetBook.name}」的译文缓存`:'全库所有译文缓存'
 if(!(await app.askConfirm(`确认清空${label}？原文、批注和已存注释不会受影响。`,{title:'清空译文缓存',confirmText:'确认清空',danger:true})))return
 trBusy.value=true;trError.value='';trHint.value=''
 try{
  const res=await clearTranslationCache(targetBook?{book_slug:targetBook.slug,chapter_ids:targetBook.chapters.map(c=>c.id)}:undefined)
  trStats.value=await getTranslationCacheStats()
  trHint.value=`已清空 ${res.deleted} 条译文缓存`
 }catch(e){
  trError.value=e instanceof Error?e.message:String(e)
 }finally{
  trBusy.value=false
 }
}
function cacheSizeLabel(n:number){
 return n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(2)+' MiB'
}
function sizeLabel(file:string){
 const n=backup.value.sizes[file]
 return n<1024?n+' B':n<1048576?Math.ceil(n/1024)+' KiB':(n/1048576).toFixed(2)+' MiB'
}
const portableBusy=ref(false)
const currentConflict=computed(()=>app.conflicts[0])
const merged=ref(''),mergeTitle=ref('')
watch(currentConflict,conflict=>{if(conflict){merged.value=app.docs[conflict.id]?.text||'';mergeTitle.value=app.docs[conflict.id]?.title||''}},{immediate:true})
function resolve(use:string){return app.sync({...currentConflict.value,use,text:merged.value,title:mergeTitle.value})}
async function settings(op='list',file=''){
 if(op==='restore'&&!(await app.askConfirm('恢复至 '+file+'？仅替换数据库，保留当前知识库文件。恢复前将自动备份，自动同步暂停到下次手动检查。',{title:'恢复数据库备份',confirmText:'确认恢复',danger:true})))return
 settingsError.value=''
 try{
  const result=await call<BackupList>({op,name:file})
  if(op==='restore'){sessionStorage.clear();location.reload();return}
  backup.value=result
  hint.value=op==='verify'?'校验通过':op==='backup'?'备份成功':''
 }catch(e){
  hint.value=''
  settingsError.value=e instanceof Error?e.message:String(e)
 }
}
async function changeBackupPath(){
 const next=(await app.askPrompt('更换备份目录',backup.value.path,{message:'输入本地或同步盘的绝对路径作为备份目录',placeholder:'例如 D:\\Backups\\StudyReader'}))?.trim()
 if(!next)return
 settingsError.value=''
 try{
  const result=await call<BackupList>({op:'path',path:next})
  backup.value=result
  hint.value='已更换备份目录并生成即时快照'
 }catch(e){
  hint.value=''
  settingsError.value=e instanceof Error?e.message:String(e)
 }
}
const includeOriginals=ref(false)
const toggleLayout=globalThis.epubToggle
const originalLayout=(slug:string)=>localStorage.getItem('epub-layout-'+slug)==='1'
async function exportPortable(){
 portableBusy.value=true;settingsError.value=''
 try{
  const res=await call<{path:string;name:string}>({op:'portable',includeOriginals:includeOriginals.value})
  hint.value='已生成并校验迁移包：'+res.path
  await settings('list')
 }catch(e){hint.value='';settingsError.value=e instanceof Error?e.message:String(e)}
 finally{portableBusy.value=false}
}
async function importPortableFromPicker(){
 portableBusy.value=true;settingsError.value=''
 try{
  const picked=await call<{path:string}>({op:'pick_portable'})
  if(!picked.path)return
  if(!(await app.askConfirm('确认导入迁移包「'+picked.path+'」？当前数据库与知识库将先自动备份归档，随后被迁移包覆盖，自动同步暂停直至手动检查。',{title:'导入整库迁移包',confirmText:'确认导入',danger:true})))return
  await call({op:'import_portable',path:picked.path})
  sessionStorage.clear();location.reload()
 }catch(e){hint.value='';settingsError.value=e instanceof Error?e.message:String(e)}
 finally{portableBusy.value=false}
}
async function importPortableByName(file:string){
 if(!(await app.askConfirm('确认导入备份目录中的迁移包「'+file+'」？当前数据库与知识库将先自动备份归档，随后被迁移包覆盖，自动同步暂停直至手动检查。',{title:'导入整库迁移包',confirmText:'确认导入',danger:true})))return
 portableBusy.value=true;settingsError.value=''
 try{
  await call({op:'import_portable',name:file})
  sessionStorage.clear();location.reload()
 }catch(e){hint.value='';settingsError.value=e instanceof Error?e.message:String(e)}
 finally{portableBusy.value=false}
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
async function remove(){if(await app.askConfirm('将这条记录移入回收站？',{title:'删除记录',confirmText:'移入回收站',danger:true})){await app.save({...x,deleted:true});app.close()}}
const filterBooks=ref({author:'',series:'',category:''})
const bookKeys=[['author','作者'],['series','系列'],['category','分类']] as const
const bookOptions=computed(()=>lib.books.map((n,i)=>({n,i})).filter(x=>!x.n.archived))
function layerLabel(l:Doc){
 const s=scope(l)
 const name=s==='ismism'?(lib.books.find(b=>!b.scope)?.series||'红色经典'):lib.books.find(b=>b.slug===s||b.scope===s)?.name||s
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
function visit(k:string,n:number,annotate=false){
 put('recentQ',[q.value,...recent.value.filter(v=>v!==q.value)].slice(0,12))
 app.go(k,app.ws.active)
 app.jumpTarget={i:app.ws.active,term:q.value.trim(),index:n,annotate,time:Date.now()}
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

// Command palette quick actions and keyboard navigation (↑ / ↓ / Enter)
const quickCommands=computed(()=>[
 {label:'打开注释中心',hint:'全部批注与摘录',run:()=>app.open('notes')},
 {label:'打开概念词典',hint:'全局共享概念词条',run:()=>app.open('concepts')},
 {label:'打开关系图谱',hint:'Alt + G',run:()=>app.open('graph')},
 {label:'外观与皮肤设置',hint:'8 套配色 · 双气质混搭',run:()=>app.open('appearance')},
 {label:'切换界面气质（人文书房 / 现代工作台）',hint:p.skin==='editorial'?'当前：人文书房':'当前：现代工作台',run:()=>{p.skin=p.skin==='editorial'?'workspace':'editorial';app.close()}},
 {label:'立即执行 Obsidian 同步',hint:app.syncLabel,run:()=>{app.close();app.sync()}},
 {label:app.ws.focus?'退出专注模式':'进入专注模式',hint:'Alt + F',run:()=>{app.ws.focus=!app.ws.focus;app.close()}},
 {label:app.ws.side?'关闭分屏对照':'开启左右分屏',hint:'分屏阅读',run:()=>{if(app.ws.side){app.ws.side='';app.activate(0)}else if(!lib.home){app.ws.side=app.ws.last;app.ws.axis='horizontal'}app.close()}},
 {label:'打开阅读统计',hint:'时长与分卷进度',run:()=>app.open('stats')},
 {label:'打开设置与备份',hint:'备份、迁移包与协议',run:()=>app.open('settings')},
])
const activeCmd=ref(0)
watch([q,type,hits,matches,excerpts],()=>{activeCmd.value=0})
function onSearchKey(e:KeyboardEvent){
 if(name!=='search'||e.isComposing||(e.target as HTMLElement).id!=='find')return
 if(!['ArrowDown','ArrowUp','Enter'].includes(e.key))return
 const items=Array.from(el.value?.querySelectorAll<HTMLElement>('.cmdItem, .match')||[])
 if(!items.length)return
 if(e.key==='ArrowDown'){e.preventDefault();activeCmd.value=(activeCmd.value+1)%items.length;items[activeCmd.value]?.scrollIntoView({block:'nearest'})}
 else if(e.key==='ArrowUp'){e.preventDefault();activeCmd.value=(activeCmd.value-1+items.length)%items.length;items[activeCmd.value]?.scrollIntoView({block:'nearest'})}
 else if(e.key==='Enter'){
   e.preventDefault()
   const item=items[Math.min(activeCmd.value,items.length-1)]
   if(e.shiftKey&&item?.dataset.hit)visit(item.dataset.hit,Number(item.dataset.occurrence),true)
   else item?.click()
 }
}
function pickTheme(i:number){
 p.mode='manual'
 p.theme=i
}
const shortcutRows=[
 ['Ctrl + K / /','打开命令与全局检索'],
 ['Shift + Enter','为选中的原文搜索结果添加注释'],
 ['Ctrl + Enter','在笔记正文中保存'],
 ['Alt + 1','开关左侧目录栏'],
 ['Alt + 2','开关右侧注释 / 图层栏'],
 ['Alt + F','切换专注模式'],
 ['Alt + G','打开关系图谱'],
 ['Alt + ← / →','返回 / 前进阅读位置'],
 ['1 ~ 6 / Delete','选词后快速高亮 / 擦除高亮'],
 ['Ctrl + Z / Y','撤销 / 重做高亮'],
 ['Esc','逐层退出气泡 / 连续高亮 / 专注模式'],
]
const isDrawer=computed(()=>name==='appearance'||name==='details')
const isCommand=computed(()=>name==='search')
const isWide=computed(()=>['notes','concepts','graph','timeline','sync','stats','settings'].includes(name))

onMounted(()=>{el.value?.showModal();if(name==='settings'){settings();app.refreshProtocol().catch(()=>{});loadTranslationSettings().catch(()=>{})}if(name==='rematch')rematch()
 if(name==='search'){find();document.querySelector<HTMLInputElement>('#find')?.focus()}
 if(name==='edit')document.querySelector<HTMLTextAreaElement>('#text')?.focus()
})
function saveFromKeyboard(e:KeyboardEvent){
 if(e.isComposing||!e.ctrlKey||e.key!=='Enter')return
 e.preventDefault()
 if(!e.repeat)(e.target as HTMLTextAreaElement).form?.requestSubmit()
}
onBeforeUnmount(()=>{clearTimeout(delay);seq++})
</script>
<template>
<dialog id="panel" ref="el" aria-labelledby="panelTitle" :closedby="['details','search','stats','compare','favorites','notes','concepts','appearance','graph','settings'].includes(name)?'any':'closerequest'" :class="{appearanceDrawer:name==='appearance',sideDrawer:isDrawer,commandPalette:isCommand,wideModal:isWide}" @close="app.close()" @keydown="onSearchKey">
<div class="heading flex"><h2 id="panelTitle">{{titles[name]}}</h2><button class="push tool closeBtn" aria-label="关闭" title="关闭 (Esc)" @click="app.close()"><X/></button></div>
<p class="warn" role="status" v-if="app.message||hint">{{app.message||hint}}</p>
<form v-if="name==='rename'" @submit.prevent="saveName"><input id="newName" maxlength="32" v-model="title" required><div class="actions"><button class="pill">保存</button><button type="button" @click="title='我的书房'">恢复默认</button></div></form>
<BookForm v-else-if="name==='import'||name==='manage'"/>
<template v-else-if="name==='details'">
<small class="dim">{{[book.series,book.author,book.publisher,book.category,book.tags,book.status].filter(Boolean).join(' · ')}}</small>
<div class="actions"><button class="pill" @click="app.go(lib.lastFor(book.slug)||book.chapters[0].id)">{{lib.lastFor(book.slug)?'继续阅读':'开始阅读'}}</button><button v-if="book.scope" @click="app.open('manage',id)">管理图书</button></div>
<p v-if="book.pdf" class="dim">PDF · {{book.chapters.length}} 页 · {{book.pdf.readable}} 页可搜索 · {{(book.pdf.size/1048576).toFixed(2)}} MiB</p>
<label v-if="book.epub"><input type="checkbox" :checked="originalLayout(book.slug)" @change="toggleLayout(book.slug,($event.target as HTMLInputElement).checked,call)">保留原书排版</label>
<EpubToc v-if="book.epub?.toc.length" :book="book" @select="(id, anchor) => app.epubGo(id, anchor, 0)"/>
<template v-else><div class="row" v-for="(c,i) in book.chapters" :key="c.id"><small class="dim">{{i+1}}</small><a role="button" tabindex=0 @keydown.enter.prevent="app.go(c.id)" @keydown.space.prevent="app.go(c.id)" @click="app.go(c.id)">{{c.title}}</a><button class="tool" :class="{active:app.favorites.includes(c.id)}" :title="book.pdf?'收藏本页':'收藏章节'" @click="app.favorite(c.id)"><Bookmark/></button></div></template>
</template>
<template v-else-if="name==='compare'"><input id="chooseTitle" placeholder="书名或作者" v-model="q"><div id="compareBooks"><button v-for="n in lib.books.filter(n=>!n.archived&&[n.name,n.author].join(' ').toLowerCase().includes(needle))" :key="n.slug" class="match" @click="app.go(n.chapters.find(c=>c.id===lib.lastFor(n.slug))?.id||n.chapters[0].id,1)">{{n.name}} · {{n.chapters.length}} {{n.pdf?'页':'章'}}</button></div></template>
<template v-else-if="name==='favorites'"><div class="row" v-for="c in app.chapters.filter(x=>app.favorites.includes(x.id))" :key="c.id"><a @click="app.go(c.id,app.ws.active)">{{c.book.name}} · {{c.title}}</a><button @click="app.favorite(c.id)">取消收藏</button></div><p v-if="!app.favorites.length" class="empty dim">暂无收藏</p></template>
<template v-else-if="['notes','concepts','search'].includes(name)">
<input id="find" aria-label="输入检索词" maxlength="160" :placeholder="name==='search'?'输入关键词搜索全文、摘录、笔记、概念或 #标签（↑↓ 选择，Enter 跳转）':'搜索原文、笔记、概念和标签'" v-model="q">
<div class="actions findTabs" v-if="name==='search'"><button v-for="n in ['全部','原文','摘录','注释','概念','标签']" :key="n" :class="{chip:type===n}" @click="type=n">{{n}}</button></div>
<div class="actions findFilters">
<Picker v-model="v" searchable aria-label="图书" :options="[{value:'',label:'全部图书'},...bookOptions.map(o=>({value:String(o.i),label:o.n.name}))]"/>
<Picker v-for="[k,label] in bookKeys" :key="k" v-model="filterBooks[k]" :aria-label="label" :options="[{value:'',label:'全部'+label},...[...new Set(lib.books.filter(b=>!b.archived).map(b=>b[k]).filter((x):x is string=>!!x))].map(n=>({value:n,label:n}))]"/>
<Picker v-model="layer" searchable aria-label="图层" :options="[{value:'',label:'所有图层'},...app.layers.map(l=>({value:l.id,label:layerLabel(l),dot:app.badge(l.id)}))]"/>
<template v-if="name!=='search'"><Picker v-model="filter" aria-label="状态筛选" :options="['全部','当前可见','待重新关联','回收站'].map(n=>({value:n,label:n}))"/>
<button class="pill" @click="app.edit(undefined,{},name==='notes'?'note':'concept')"><Plus/> 新建</button></template></div>
<div class="actions dateRow"><input type="date" title="起始日期" v-model="start"><span class="dim">至</span><input type="date" title="结束日期" v-model="end"></div>
<template v-if="name==='search'&&!needle">
<div class="cmdSection" v-if="recent.length"><div class="actions"><small class="dim">最近搜索</small><button class="chip" v-for="x in recent" :key="x" @click="q=x">{{x}}</button><button class="push" @click="recent=[];put('recentQ',[])">清空</button></div></div>
<div class="cmdSection"><small class="dim">快捷命令（↑↓ 选择，Enter 执行）</small>
<div class="cmdList"><button v-for="(cmd,idx) in quickCommands" :key="cmd.label" class="cmdItem" :class="{active:activeCmd===idx}" @mouseenter="activeCmd=idx" @click="cmd.run()"><span>{{cmd.label}}</span><small class="dim">{{cmd.hint}}</small></button></div></div>
</template>
<template v-else><div id="matches">
<p class="dim" v-if="name==='search'&&(layer||start||end)&&(type==='全部'||type==='原文')">已按图层/日期限定在有匹配标记的章节内检索全文</p>
<template v-if="type==='摘录'">
<p class="dim">{{needle ? excerpts.length+' 条摘录' : '输入关键词搜索高亮与批注的原文摘录'}}</p>
<button class="match excerpt-hit" v-for="(n,idx) in excerpts" :key="n.id" :class="{active:activeCmd===idx}" @mouseenter="activeCmd=idx" @click="app.jump(n)"><small>{{app.by[n.chapter!]?.book.name}} · {{n.chapterTitle}}</small>{{n.quote}}</button>
<p class="dim" v-if="needle&&!excerpts.length">未找到匹配的摘录</p>
</template>
<template v-else>
<p class="dim" v-if="name==='search'">{{hits.total}} 处原文 · {{matches.length}} 条笔记与概念</p>
<div id="cards"><template v-for="d in matches" :key="d.id"><div v-if="d.deleted" class="card">{{d.title}} <button @click="recover(d)">恢复</button></div><Note v-else :item="d"/></template></div>
<p class="dim" v-if="hits.hits.length">选中原文后按 Shift + Enter 添加注释</p>
<button class="match" v-for="(hit,idx) in hits.hits" :data-hit="hit.id" :data-occurrence="hit.n" aria-keyshortcuts="Shift+Enter" :key="hit.id+'-'+hit.n" :class="{active:activeCmd===idx}" @mouseenter="activeCmd=idx" @click="visit(hit.id,hit.n,$event.shiftKey)"><small>{{app.by[hit.id]?.book.name}} · {{app.title(hit.id)}}</small>{{hit.snippet}}</button>
<div class="actions"><button v-if="offset" @click="page(-60)">上一页</button><button v-if="offset+60<hits.total" @click="page(60)">下一页</button></div>
</template>
</div></template>
</template>
<template v-else-if="name==='edit'">
<form id="editor" @submit.prevent="saveDoc">
<blockquote v-if="x.quote">{{x.quote}}</blockquote><input id="title" aria-label="笔记标题" placeholder="标题" required v-model="x.title">
<div v-if="x.kind==='note'" class="actions"><small>{{app.docs[x.layer!]?.title}}</small><Picker v-model="x.color!" aria-label="高亮颜色" :options="app.colors.map(([label,col],i)=>({value:i,label,dot:col}))"/></div>
<textarea id="text" aria-label="笔记正文" aria-keyshortcuts="Control+Enter" @keydown="saveFromKeyboard" rows="7" placeholder="支持 Markdown、[[概念]] 和 #标签" v-model="x.text"></textarea>
<div class="actions"><button v-for="(e,i) in x.links" :key="i" type="button" class="chip" title="移除关联" @click="x.links?.splice(i,1)"><span>{{e.type}} · {{app.docs[e.id]?.title}}</span><X class="chipRemove"/></button></div>
<div class="actions"><Picker v-model="relation" aria-label="关系类型" :options="types.map(t=>({value:t,label:t}))"/><Picker v-model="target" searchable aria-label="关联目标" :options="[{value:'',label:'已有笔记或概念…'},...app.notes.filter(n=>n.id!==x.id&&app.visible(n)&&!app.ink(n)).map(n=>({value:n.id,label:(n.book?n.book+' · ':'')+n.title}))]"/>
<button type="button" id="addRelationBtn" @click="addRelation">添加关联</button></div>
<div class="actions"><button class="pill">保存</button><template v-if="x.rev"><button type="button" @click="remove">移入回收站</button><button type="button" @click="app.linkStart=x.id;app.close()">作为关联起点</button><button type="button" v-if="x.quote" @click="app.open('rematch',id)">重新定位</button></template></div></form></template>
<template v-else-if="name==='linkEdit'&&item">
<blockquote v-if="item.quote">{{item.quote}}</blockquote>
<p class="dim">关系笔记：{{item.title}}</p>
<div class="actions"><label>关系类型 <Picker v-model="linkType" aria-label="关系类型" :options="types.map(t=>({value:t,label:t}))"/></label>
<label>关联目标 <Picker v-model="linkTarget" searchable aria-label="关联目标" :options="[{value:'',label:'无关联目标'},...(linkTarget&&!linkTargets.some(n=>n.id===linkTarget)?[{value:linkTarget,label:(app.docs[linkTarget]?.title||linkTarget)+'（当前）'}]:[]),...linkTargets.map(n=>({value:n.id,label:(app.by[n.chapter!]?.book.name||'概念')+' · '+n.title}))]"/></label></div>
<textarea id="linkText" rows="5" placeholder="补充批注（可选，支持 Markdown、[[概念]] 和 #标签）" v-model="linkText"></textarea>
<div class="actions"><button class="pill" type="button" @click="saveLink">保存关联关系</button><button type="button" @click="app.close()">稍后再说</button></div>
</template>
<template v-else-if="name==='versions'"><section class="card" v-for="d in app.history.filter(d=>d.id===id&&(!app.at||d.at!<=app.at)).reverse()" :key="d.rev"><small>{{date(d.at)}} · v{{d.rev}}</small><h3>{{d.title}}</h3><blockquote>{{d.quote}}</blockquote><p>{{d.text}}</p><button v-if="app.editable(item)" @click="recover(d)">恢复此版本</button></section></template>
<template v-else-if="name==='rematch'"><blockquote>{{item.original||item.quote}}</blockquote><button class="pill" @click="manual">手动选择新位置</button><section class="card" v-for="c of candidate" :key="c.start">{{c.quote}}<button @click="app.save({...item,...c,pending:false,original:item.original||item.quote}).then(()=>app.close())">关联此段</button></section></template>
<Graph v-else-if="name==='graph'"/>

<template v-else-if="name==='settings'">
<p v-if="settingsError" class="warn settingsAlert" role="alert">{{settingsError}}</p>
<div class="settingsGrid">
<section class="settingCard">
 <h3><Palette/> 书房与外观</h3>
 <div class="actions"><strong>{{lib.title}}</strong><button @click="app.open('rename')" class="chip">修改名称</button><button @click="app.open('colors')">高亮类型</button><button @click="app.open('appearance')">外观与皮肤</button></div>
 <p class="dim">知识库目录：{{backup.vault}}</p>
</section>

<section class="settingCard">
 <h3><RefreshCw/> Obsidian 同步与协议</h3>
 <label><input type="checkbox" v-model="schedule.enabled"> 自动双向同步</label>
 <div class="actions"><span>同步间隔</span><input type="number" min="10" max="3600" v-model.number="schedule.interval"><span>秒</span><button class="chip" @click="app.sync()">立即同步</button></div>
 <p class="dim">最近同步 {{date(app.lastSync)}} · {{app.conflicts.length}} 项冲突</p>
 <p v-if="app.schedule.restored" class="warn">已恢复或导入数据库，手动检查后才会恢复自动同步。</p>
 <hr class="cardRule"/>
 <h4>Obsidian 回链协议</h4>
 <label><input type="checkbox" :checked="app.protocol.enabled" :disabled="protocolBusy" @change="toggleProtocol"> 启用 studyreader:// 回链协议</label>
 <p class="dim">注册状态：{{app.protocol.registered?'已注册':'未注册'}} · 程序：{{app.protocol.exe||'未知'}}</p>
 <p v-if="app.protocol.error" class="warn">{{app.protocol.error}}</p>
 <div class="actions"><button class="chip" :disabled="protocolBusy" @click="refreshProtocol">刷新协议状态</button><button class="chip" :disabled="protocolBusy" @click="cleanupProtocol">清理协议注册</button></div>
</section>

<section class="settingCard">
 <h3><ShieldCheck/> 定时备份与备份目录</h3>
 <label><input type="checkbox" v-model="schedule.backup"> 自动备份 · 每日 / 每周 / 每月</label>
 <p class="dim">程序运行时自动检查周期，启动时补建当前周期。最近检查 {{date(app.schedule.backupAt)}}</p>
 <p v-if="app.schedule.error" class="warn">{{app.schedule.error}}</p>
 <p v-if="backup.pathError" class="warn backupPathError" role="alert">{{backup.pathError}}</p>
 <p class="dim">当前备份目录：{{backup.path}}</p>
 <div class="actions"><button class="pill" @click="config">保存任务设置</button><button class="chip" @click="settings('backup')">立即备份</button><button @click="changeBackupPath"><FolderOpen/> 更改目录</button></div>
 <p class="dim">数据库快照包含书籍、批注和阅读状态。恢复快照会替换数据库，保留当前知识库文件。</p>
 <p class="dim lastVerification" role="status">最近手动校验{{backup.lastVerified?'通过 · '+backup.lastVerified.name+' · '+date(backup.lastVerified.at):' · 暂无'}}</p>
 <div class="backupList"><div class="row" v-for="f of backup.files" :key="f"><span>{{f}}<small class="backupSize">{{sizeLabel(f)}}</small></span><button @click="settings('verify',f)">校验</button><button @click="settings('restore',f)">恢复</button></div></div>
</section>

<section class="settingCard">
 <h3><Download/> 整库迁移与配置</h3>
 <p class="dim">两端书库各自独立。导入整库迁移包会替换目标端数据库和 Obsidian 知识库，导入前会备份二者。PDF 原件始终随包迁移。</p>
 <div class="actions">
  <label><input type="checkbox" v-model="includeOriginals">附带已留存的 EPUB 原件</label><button class="pill" :disabled="portableBusy" @click="exportPortable"><Download/> 生成迁移包</button>
  <button class="chip" :disabled="portableBusy" @click="importPortableFromPicker"><Upload/> 选择迁移包导入</button>
  <button @click="$emit('transfer')">界面与字体配置 JSON</button>
 </div>
 <div v-if="backup.portables.length" class="backupList">
  <small class="dim">备份目录中的迁移包</small>
  <div class="row" v-for="z of backup.portables" :key="z"><span>{{z}}<small class="backupSize">{{sizeLabel(z)}}</small></span><button :disabled="portableBusy" @click="importPortableByName(z)">导入迁移包</button></div>
 </div>
</section>

<section class="settingCard">
 <h3><Languages/> 翻译与双语引擎</h3>
 <p v-if="trError" class="warn" role="alert">{{trError}}</p>
 <p v-if="trHint" class="dim" role="status">{{trHint}}</p>
 <div class="trSettingsForm">
  <label class="trField"><span>接口地址（OpenAI 兼容 / Ollama）</span><input id="trBaseUrl" v-model="trConfig.base_url" placeholder="http://127.0.0.1:11434/v1"></label>
  <p class="privacyBadge" :data-local="trIsLocal">{{trIsLocal?'本机离线：仅连接本机回环地址，原文不会离开当前设备':'云端端点：翻译请求会将对应段落原文发送至所配置地址'}}</p>
  <div class="trFieldRow">
   <label class="trField"><span>模型名称</span><input id="trModel" v-model="trConfig.model" placeholder="qwen2.5:7b / deepseek-chat"></label>
   <label class="trField"><span>目标语言</span><Picker v-model="trConfig.target_lang" aria-label="目标语言" :options="TARGET_LANGUAGES.map(x=>({value:x.value,label:x.label}))"/></label>
  </div>
  <label class="trField"><span>API 密钥（仅存本机 local-secrets.json，不入库不迁移）</span>
   <div class="actions"><input id="trApiKey" type="password" autocomplete="off" v-model="trApiKeyInput" :placeholder="trHasKey?'已保存本机密钥（留空保持不变）':'本地 Ollama 可留空'"><button v-if="trHasKey" type="button" class="chip" :disabled="trBusy" @click="saveTrConfig(true)">清除密钥</button></div>
  </label>
  <details class="trAdvanced">
   <summary>高级选项（术语表 / 提示词、批次与超时）</summary>
   <label class="trField"><span>自定义提示词 / 术语表</span><textarea id="trPrompt" rows="3" v-model="trConfig.system_prompt" placeholder="可选：例如固定人名、概念译名对照"></textarea></label>
   <div class="trFieldRow">
    <label class="trField"><span>单批最大字符数</span><input id="trBatchChars" type="number" min="300" max="6000" v-model.number="trConfig.batch_chars"></label>
    <label class="trField"><span>请求超时（毫秒）</span><input id="trTimeoutMs" type="number" min="3000" max="120000" step="1000" v-model.number="trConfig.timeout_ms"></label>
   </div>
  </details>
  <div class="actions"><button id="saveTrConfigBtn" type="button" class="pill" :disabled="trBusy" @click="saveTrConfig(false)">保存翻译设置</button></div>
 </div>
 <hr class="cardRule"/>
 <p class="dim trCacheStats">本地译文缓存：{{trStats.total_entries}} 段 · {{trStats.chapters}} 章 · {{cacheSizeLabel(trStats.bytes)}}（不随整库迁移包导出）</p>
 <div class="actions">
  <button v-if="currentReadingBook" type="button" class="chip" :disabled="trBusy||!trStats.total_entries" @click="clearTrCache(true)">清空当前书缓存</button>
  <button type="button" class="chip" :disabled="trBusy||!trStats.total_entries" @click="clearTrCache(false)">清空全部译文缓存</button>
 </div>
</section>

<section class="settingCard">
 <h3><Keyboard/> 快捷键速查</h3>
 <div class="shortcutGrid">
  <div class="shortcutRow" v-for="[keys,desc] in shortcutRows" :key="keys"><kbd>{{keys}}</kbd><span>{{desc}}</span></div>
 </div>
</section>
</div>
</template>

<template v-else-if="name==='sync'">
<p>最近同步 {{date(app.lastSync)}} · {{app.conflicts.length}} 项冲突</p><p v-for="issue in app.issues" :key="issue">{{issue}}</p>
<template v-if="currentConflict">
<h3>{{currentConflict.path}}</h3>
<p v-if="currentConflict.contextChanged">引用区发生变化，请先将要保留的内容移入正文或合并框。</p>
<div class="pair"><div>桌面版 {{app.docs[currentConflict.id]?.title}} {{app.docs[currentConflict.id]?.deleted?'已删除':''}}<pre>{{app.docs[currentConflict.id]?.text}}</pre></div><div>Markdown · {{currentConflict.title}} {{currentConflict.deleted?'已删除':''}}<pre>{{currentConflict.text}}</pre></div></div>
<input id="mergedTitle" aria-label="合并标题" v-model="mergeTitle"><textarea id="merged" aria-label="合并正文" rows="6" v-model="merged"></textarea>
<div class="actions"><button class="chip" @click="resolve('local')">保留桌面版</button><button class="chip" @click="resolve('external')">{{currentConflict.deleted?'确认删除':'采用外部版'}}</button><button class="pill" @click="resolve('merge')">保存人工合并</button></div>
</template>
<p v-else>自动同步{{app.schedule.enabled?'已开启 · 每 '+app.schedule.interval+' 秒':'已关闭'}}。</p>
</template>
<template v-else-if="name==='colors'"><p v-if="app.themePaintOverrides" class="dim">当前主题有自定义覆写色，此处修改的是全局默认色</p><div class="row" v-for="(pair,j) in palette" :key="j"><input v-model="pair[0]"><input type="color" v-model="pair[1]"></div><button class="pill" @click="app.save({...app.docs.palette,id:'palette',kind:'colors',title:'高亮类型',colors:palette}).then(()=>app.close())">保存</button></template>
<template v-else-if="name==='appearance'">
<div class="looks">
<div class="skinSwitch">
 <small class="dim">界面气质（可与任意主题混搭）</small>
 <div class="segmented">
  <button type="button" :class="{active:p.skin==='editorial'}" @click="p.skin='editorial'">人文书房</button>
  <button type="button" :class="{active:p.skin==='workspace'}" @click="p.skin='workspace'">现代工作台</button>
 </div>
</div>
<div class="themes"><button v-for="(meta,i) in themeList" :class="{picked:app.theme===i}" :key="meta.name" :style="{background:p.tints[i]?.paper||meta.paper,color:p.tints[i]?.ink||meta.ink,borderColor:app.theme===i?(p.tints[i]?.tone||meta.tone):undefined}" @click="pickTheme(i)">文<span>{{meta.name}}</span></button></div>
<div class="actions"><Picker v-model="p.mode" aria-label="主题模式" :options="[{value:'manual',label:'手动主题'},{value:'system',label:'跟随系统'},{value:'time',label:'日夜定时'}]"/>
<template v-if="p.mode==='time'">日间<input type="time" v-model="p.daytime">夜间<input type="time" v-model="p.night"></template>
<label class="chip">导入字体<input id="fontfile" type="file" hidden @change="font" accept=".ttf,.otf,.woff,.woff2"></label></div>
<p v-if="viewingPdf" class="dim">PDF 保留原版排版。请在页面上方调整缩放或旋转。</p>
<div v-else class="preview">哲学从追问世界开始。<br>在阅读中，重新审视熟悉的概念。</div>
<div class="fontpick"><label v-for="[label,k] of viewingPdf?fontFields.filter(x=>x[1]==='ui'):fontFields" :key="k">{{label}}<Picker v-model="p[k]" searchable :aria-label="label" :options="[...new Set([p[k],...app.fonts])].map(f=>({value:f,label:f}))"/></label></div>
<div class="ranges"><label v-for="[label,k,lo,hi,step] of viewingPdf?prefsFields.slice(-2):prefsFields" :key="k">{{label}}<input type="range" :min="lo" :max="hi" :step="step" v-model.number="p[k]"><output>{{p[k]}}</output></label></div>
<div class="actions" v-if="!viewingPdf"><label><input type="checkbox" v-model="p.indent">首行缩进</label><label><input type="checkbox" v-model="p.justify">两端对齐</label></div>
<details><summary>自定义当前主题</summary><div class="actions"><label v-for="(k,i) of tintKeys" :key="k">{{['背景','文字','强调','侧栏'][i]}}<input type="color" :value="p.tints[app.theme]?.[k]||themes[app.theme][i+1]" @input="(p.tints[app.theme]??={})[k]=($event.target as HTMLInputElement).value"></label></div>
<div class="actions">高亮色 <input v-for="([n,col],i) of app.colors" :key="i" type="color" :title="n" :value="col" @input="(p.paints[app.theme]??={})[i]=($event.target as HTMLInputElement).value"></div></details>
<div class="actions"><input placeholder="阅读配置名称" id="profile" v-model="custom"><button class="pill" @click="custom.trim() && (app.profiles[custom.trim()]=JSON.parse(JSON.stringify(p)))">保存配置</button><button @click="resetAppearance">重置</button></div>
<div class="actions"><button class="chip" v-for="(v,n) of app.profiles" :key="n" @click="Object.assign(p,JSON.parse(JSON.stringify(v)))">{{n}}</button></div></div>
</template>
<template v-else-if="name==='timeline'">
<section class="settingCard">
<h3>历史回放 · 只读</h3><input type="range" :min="min" :max="max" v-model.number="t"><p>{{date(t)}} · {{preview.length}} 条标记</p>
<p v-for="x in preview.slice(-4)" :key="x.id">{{x.title}} · {{x.text?.slice(0,70)}}</p>
<div class="actions"><button class="pill" @click="app.time(t)">进入回放</button><button @click="app.time(0)">返回现在</button></div>
</section>
<section class="settingCard">
<h3>自动时间图层与日期筛选</h3>
<div class="actions"><Picker v-model="unit" aria-label="分组粒度" :options="['日','周','月','年'].map(u=>({value:u,label:'按'+u}))"/>
<button class="chip" v-for="d of intervals" :key="d.start" @click="app.from=d.start;app.to=d.end;app.close()">{{d.start}} · {{d.count}}</button></div>
<div class="actions"><input type="date" v-model="app.from"><span class="dim">至</span><input type="date" v-model="app.to"></div>
<div class="actions"><button v-for="(s,idx) in ['本日','本周','本月','本年']" :key="s" @click="quickRange(idx)">{{s}}</button><button class="chip" @click="app.close()">应用</button><button @click="app.from=app.to='';app.close()">清除</button></div>
</section>
<section class="settingCard">
<h3>时间点对比</h3><div class="actions"><input type="datetime-local" step="1" v-model="a"><input type="datetime-local" step="1" v-model="b"><button @click="diff=true">对比</button></div>
<div id="diff" v-if="diff"><div v-for="(k,i) of [a,b]" :key="i"><section class="card" v-for="d in snapshot(Date.parse(k))" :key="d.id"><small>{{date(d.at)}}</small><h3>{{d.title}}</h3><blockquote>{{d.quote}}</blockquote>{{d.text}}</section></div></div>
</section>
</template>
<template v-else-if="name==='stats'">
<div class="statTiles"><div><strong>{{elapsed(Object.values(app.log).reduce((n,r)=>n+total(r),0))}}</strong>累计阅读</div><div><strong>{{Object.keys(app.log).length}}</strong>阅读天数</div><div><strong>{{app.chapters.filter(c=>lib.progress[c.id]===100).length}} / {{app.chapters.length}}</strong>已读章节</div><div><strong>{{tally.filter(app.ink).length}} / {{tally.filter(n=>!app.ink(n)).length}}</strong>可见高亮 / 注释</div></div>
<h3>近七天</h3><div class="chart"><div v-for="d in days" :key="d"><small>{{elapsed(total(app.log[d]||{}))}}</small><i :style="{height:3+total(app.log[d]||{})*88/Math.max(1,...days.map(v=>total(app.log[v]||{})))+'px'}"/>{{d.slice(5)}}</div></div>
<h3>分卷进度</h3><div class="row" v-for="n in lib.books" :key="n.slug"><span>{{n.name}}</span><progress :value="n.chapters.reduce((sum,c)=>sum+(lib.progress[c.id]||0),0)/n.chapters.length" max="100"></progress><small>已读 {{n.chapters.filter(c=>lib.progress[c.id]===100).length}} / {{n.chapters.length}}</small></div>
</template>
</dialog></template>
