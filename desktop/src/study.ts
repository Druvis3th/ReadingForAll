import {computed,ref,reactive,shallowRef,watch,watchEffect} from 'vue'
import {defineStore} from 'pinia'
import {read,call,useLibrary} from './bridge'
import {fontDb} from './preferences'
export interface Link {id:string;type:string}
export interface Anchor {pdfRect?:number[];pdfBoxes?:number[][];pdfGroup?:string;pdfParts?:Anchor[];chapter:string;book:string;chapterTitle:string;quote:string;start:number;prefix:string;suffix:string}
export interface Doc extends Partial<Anchor>{
 kind:'layer'|'concept'|'note'|'preference'|'colors';id:string;rev?:number;created?:number;at?:number;title:string;
 text?:string;layer?:string;scope?:string;visible?:boolean;opacity?:number;locked?:boolean;order?:number;
 deleted?:boolean;inBin?:boolean;pending?:boolean;original?:string;badge?:string;color?:number;colors?:string[][];links?:Link[];markType?:'highlight'|'annotation'
}
export interface Pane{tabs:string[];tabIds:string[];pins:string[];activeTab:number;layer:string;savedLayers:Record<string,string>;solo:boolean;bilingualMode?:'source'|'bilingual'|'translation'}
interface Work{panes:Pane[];left:boolean;right:boolean;axis:string;side:string;last:string;focus:boolean;active:number;layers:boolean;link:boolean;diff:boolean;ratio:number;width:number;rightWidth:number;shelfView?:'grid'|'list';layerOrder?:string[];tabs:string[];pins:string[]}
type Schedule={enabled:boolean;backup:boolean;interval:number;error:string;restored:boolean;backupAt:number}
export interface Conflict{id:string;title:string;text:string;path:string;token:string;deleted:boolean;contextChanged:boolean}
export interface ProtocolStatus{enabled:boolean;registered:boolean;exe:string;pending:string;error?:string}
export interface ModalPromptRequest{kind:'confirm'|'prompt';title:string;message?:string;value?:string;placeholder?:string;confirmText?:string;cancelText?:string;danger?:boolean;resolve:(val:boolean|string|null)=>void}
interface Response{cursor:number;epoch:string;reset:boolean;history?:Doc[];state?:unknown;saved?:string;schedule?:Schedule;conflicts?:Conflict[];issues?:string[];changed?:number|boolean;at?:number;state_updated_at?:number}
export type Skin='editorial'|'workspace'
type Prefs={theme:number;skin:Skin;mode:string;daytime:string;night:string;font:string;heading:string;ui:string;size:number;weight:number;line:number;space:number;gap:number;width:number;indent:boolean;justify:boolean;fade:number;strength:number;paints:Record<number,Record<number,string>>;tints:Record<number,Record<string,string>>}
export interface ThemeMeta{name:string;paper:string;ink:string;tone:string;rail:string;isDark:boolean;skin:Skin;group:string}
export const themeList:ThemeMeta[]=[
 {name:'纯白',paper:'#ffffff',ink:'#1f2328',tone:'#2563eb',rail:'#f7f7f5',isDark:false,skin:'workspace',group:'现代工作台'},
 {name:'纸张',paper:'#f8f7f2',ink:'#292c28',tone:'#226454',rail:'#f1f0e9',isDark:false,skin:'editorial',group:'人文纸墨'},
 {name:'羊皮纸',paper:'#f3e6ce',ink:'#493a2a',tone:'#874d29',rail:'#eaddc4',isDark:false,skin:'editorial',group:'人文纸墨'},
 {name:'豆沙绿',paper:'#dce9dc',ink:'#273c30',tone:'#235744',rail:'#d1e0d1',isDark:false,skin:'editorial',group:'人文纸墨'},
 {name:'深灰',paper:'#15161a',ink:'#e1e3e8',tone:'#7dd3c0',rail:'#1c1e24',isDark:true,skin:'workspace',group:'现代工作台'},
 {name:'墨黑',paper:'#0d0e10',ink:'#cdd0d5',tone:'#8ed4be',rail:'#151619',isDark:true,skin:'editorial',group:'纯粹阅读'},
 {name:'Linear 午夜',paper:'#11131c',ink:'#e6e8f2',tone:'#818cf8',rail:'#171a26',isDark:true,skin:'workspace',group:'现代工作台'},
 {name:'墨水屏',paper:'#ffffff',ink:'#111111',tone:'#111111',rail:'#f4f4f4',isDark:false,skin:'workspace',group:'纯粹阅读'},
]
export const themes=themeList.map(t=>[t.name,t.paper,t.ink,t.tone,t.rail] as const)
export const defaults:Prefs={theme:read('dark',false)?4:1,skin:read('dark',false)?'workspace':'editorial',mode:'manual',daytime:'07:00',night:'19:00',font:'SimSun',heading:'SimSun',ui:'Microsoft YaHei',size:read('size',20),weight:400,line:1.95,space:0,gap:1.2,width:780,indent:false,justify:true,fade:60,strength:65,tints:{},paints:{}}
export const date=(n?:number)=>n?new Date(n).toLocaleString('zh-CN',{hour12:false}):'暂无'
export const shortDate=(n?:number)=>{
 if(!n)return ''
 const d=new Date(n),now=new Date(),p=(v:number)=>String(v).padStart(2,'0')
 if(d.getFullYear()===now.getFullYear()&&d.getMonth()===now.getMonth()&&d.getDate()===now.getDate())return `${p(d.getHours())}:${p(d.getMinutes())}`
 if(d.getFullYear()===now.getFullYear())return `${p(d.getMonth()+1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
 return `${d.getFullYear()}/${p(d.getMonth()+1)}/${p(d.getDate())}`
}
export const day=(n:number)=>new Date(n-new Date(n).getTimezoneOffset()*60000).toISOString().slice(0,10)
export const put=(key:string,v:unknown)=>localStorage.setItem(key,JSON.stringify(v))
export const uid=()=>crypto.randomUUID()
export const scope=(d?:Doc)=>d?.scope||'ismism'
export const locate=(s:string,x:Partial<Anchor>)=>{
 const q=x.quote;if(!q)return -1
 if(Array.isArray(x.pdfBoxes)){
   const offset=pdfReader.exactOffset(s,x)
   if(offset>=0)return offset
 }
 const first=s.indexOf(q);if(first<0||s.indexOf(q,first+1)<0)return first
 let result=-1
 for(let i=first;i>=0;i=s.indexOf(q,i+1))if(s.slice(0,i).endsWith(x.prefix||'')&&s.startsWith(x.suffix||'',i+q.length)){if(result!==-1)return -1;result=i}
 return result
}
const initPane=():Pane=>({tabs:[],tabIds:[],pins:[],activeTab:0,layer:read('layer','first'),savedLayers:{},solo:false,bilingualMode:'source'})
export const useStudy=defineStore('study',()=>{
 const lib=useLibrary(),dialog=ref(''),dialogId=ref(''),message=ref(''),messageKind=ref<'info'|'success'|'warn'|'error'>('info'),chrome=ref(false)
 const modalQueue:ModalPromptRequest[]=[]
 const modalReq=shallowRef<ModalPromptRequest|null>(null)
 function enqueueModal<T extends boolean|string|null>(req:Omit<ModalPromptRequest,'resolve'>):Promise<T>{
  return new Promise<T>(resolve=>{
   const item:ModalPromptRequest={...req,resolve:resolve as (val:boolean|string|null)=>void}
   if(!modalReq.value)modalReq.value=item
   else modalQueue.push(item)
  })
 }
 function finishModal(result:boolean|string|null){
  const cur=modalReq.value
  modalReq.value=modalQueue.shift()||null
  cur?.resolve(result)
 }
 function askConfirm(message:string,opts:{title?:string;confirmText?:string;cancelText?:string;danger?:boolean}={}){
  return enqueueModal<boolean>({kind:'confirm',title:opts.title||'请确认',message,confirmText:opts.confirmText||'确认',cancelText:opts.cancelText||'取消',danger:!!opts.danger})
 }
 function askPrompt(title:string,value='',opts:{message?:string;placeholder?:string;confirmText?:string;cancelText?:string}={}){
  return enqueueModal<string|null>({kind:'prompt',title,value,message:opts.message,placeholder:opts.placeholder,confirmText:opts.confirmText||'确定',cancelText:opts.cancelText||'取消'})
 }
 let timer=0
 function tip(s:unknown,kind:'info'|'success'|'warn'|'error'='info'){
  const text=String(s)
  message.value=text
  messageKind.value=kind!=='info'?kind:/失败|错误|无效|异常|无法|越界/.test(text)?'error':/暂停|冲突|锁定|警告|请先/.test(text)?'warn':/已保存|成功|完成|已恢复|已导入|已导出|已固定|已打开/.test(text)?'success':'info'
  clearTimeout(timer);timer=window.setTimeout(()=>message.value='',4000)
 }
 const history=shallowRef<Doc[]>([]),at=ref(0),from=ref(''),to=ref(''),prefs=reactive<Prefs>({...structuredClone(defaults),...read('appearance',{})})
 if(!['editorial','workspace'].includes(prefs.skin))prefs.skin=(themeList[prefs.theme]||themeList[1]).skin
 const profiles=ref(read<Record<string,Prefs>>('profiles',{}))
 const savedWork=read<Record<string,unknown>>('work',{})
 delete savedWork.orders
 const ws=reactive<Work>({tabs:[],pins:[],panes:[],left:true,right:true,axis:'horizontal',side:'',last:'home',focus:false,active:0,layers:false,link:true,diff:false,ratio:50,width:245,rightWidth:310,shelfView:'grid',...savedWork})
 if(ws.shelfView!=='grid'&&ws.shelfView!=='list')ws.shelfView='grid'
 ws.panes=[0,1].map(i=>({...initPane(),...(ws.panes?.[i]||(!i?{tabs:ws.tabs,pins:ws.pins}:{}))}))
 const newTabId=()=>'t-'+uid().slice(0,12)
 function ensureTabMeta(p:Pane){
  p.tabs=Array.isArray(p.tabs)?p.tabs:[]
  p.pins=Array.isArray(p.pins)?p.pins:[]
  p.tabIds=Array.isArray(p.tabIds)?p.tabIds.slice(0,p.tabs.length):[]
  while(p.tabIds.length<p.tabs.length)p.tabIds.push(newTabId())
  const idSet=new Set(p.tabIds)
  const migrated:string[]=[]
  for(const pin of p.pins){
   if(idSet.has(pin)){if(!migrated.includes(pin))migrated.push(pin)}
   else{const idx=p.tabs.indexOf(pin);if(idx>=0&&!migrated.includes(p.tabIds[idx]))migrated.push(p.tabIds[idx])}
  }
  p.pins=migrated
  if(!Number.isInteger(p.activeTab))p.activeTab=p.tabs.length?p.tabs.length-1:-1
 }
 function sortPinnedTabs(p:Pane){
  ensureTabMeta(p)
  const curTid=p.tabIds[p.activeTab]
  const pairs=p.tabs.map((k,idx)=>({k,tid:p.tabIds[idx],pin:p.pins.includes(p.tabIds[idx])}))
  pairs.sort((a,b)=>+b.pin-+a.pin)
  p.tabs=pairs.map(x=>x.k)
  p.tabIds=pairs.map(x=>x.tid)
  if(curTid){const pos=p.tabIds.indexOf(curTid);if(pos>=0)p.activeTab=pos}
 }
 function syncMirror(i:number){
  if(i===0){ws.tabs=ws.panes[0].tabs;ws.pins=ws.panes[0].pins}
 }
 const activeTabId=(i=ws.active)=>{
  const p=ws.panes[i]
  ensureTabMeta(p)
  return p.tabIds[p.activeTab]||''
 }
 ws.panes.forEach(ensureTabMeta)
 const favorites=computed(()=>lib.state.favorites),log=computed(()=>lib.state.reading_log)
 const fonts=ref(['SimSun','Microsoft YaHei','KaiTi','FangSong','SimHei','Noto Serif SC','Source Han Serif SC','Source Han Sans SC','STSong','PingFang SC','等线','Arial','Georgia','serif','sans-serif'])
 async function addFont(name:string,bytes:ArrayBuffer,save=false){
 const face=await new FontFace(name,bytes).load();document.fonts.add(face)
 if(!fonts.value.includes(name))fonts.value.unshift(name)
 if(save){const db=await fontDb();const tx=db.transaction('fonts','readwrite');tx.objectStore('fonts').put({name,bytes},name);await new Promise<void>((ok,no)=>{tx.oncomplete=()=>ok();tx.onerror=()=>no(tx.error)});db.close();prefs.font=name}
 }
 const now=ref(Date.now()),os=matchMedia('(prefers-color-scheme:dark)'),night=ref(os.matches)
 os.onchange=e=>night.value=e.matches
 const theme=computed(()=>{const t=new Date(now.value).toTimeString().slice(0,5),a=prefs.daytime,b=prefs.night
 const idx=prefs.mode==='manual'?prefs.theme:(prefs.mode==='system'?night.value:a<b?t<a||t>=b:t<a&&t>=b)?4:1
 return idx>=0&&idx<themeList.length?idx:1})
 watchEffect(()=>{
 const k=theme.value,meta=themeList[k]||themeList[1],{paper,ink,tone,rail,isDark}=meta
 const skin=prefs.skin==='workspace'?'workspace':'editorial'
 document.documentElement.style.colorScheme=isDark?'dark':'light'
 document.documentElement.dataset.theme=String(k)
 document.body.dataset.look=String(k)
 document.body.dataset.skin=skin
 document.body.classList.toggle('dark',isDark)
 const family=(s:string)=>['serif','sans-serif'].includes(s)?s:JSON.stringify(s)
 for(const [key,v] of Object.entries({paper,ink,tone,rail,...prefs.tints[k],ui:family(prefs.ui),font:family(prefs.font),heading:family(prefs.heading),size:prefs.size+'px',leading:prefs.line,weight:prefs.weight,space:prefs.space+'px',gap:prefs.gap+'em',width:prefs.width+'px',indent:prefs.indent?'2em':'0',align:prefs.justify?'justify':'start'}))document.documentElement.style.setProperty('--'+key,String(v))
 })
 const docs=computed(()=>{const map:Record<string,Doc>=Object.create(null);for(const d of history.value)if(!at.value||Number(d.at)<=at.value)map[d.id]=d;return map})
 const live=computed(()=>Object.values(docs.value).filter(x=>!x.deleted))
 const layers=computed(()=>live.value.filter(x=>x.kind==='layer').sort((a,b)=>(a.order||0)-(b.order||0)))
 const notes=computed(()=>live.value.filter(x=>x.kind==='concept'||x.kind==='note'&&!docs.value[x.layer!]?.deleted).sort((a,b)=>b.at!-a.at!))
 const defaultColors=[['重点原文','#eab308'],['概念定义','#3991ef'],['个人理解','#46b66a'],['疑问与批判','#f15757'],['跨章节关联','#ab71eb'],['待深入研究','#e88730']]
 const rawColors=computed(()=>(docs.value.palette?.colors||defaultColors).map(([n,c])=>[n,c] as [string,string]))
 const colors=computed(()=>rawColors.value.map(([n,c],i)=>[n,prefs.paints[theme.value]?.[i]||c]))
 const themePaintOverrides=computed(()=>Object.keys(prefs.paints?.[theme.value]||{}).length>0)
 const chapters=computed(()=>lib.books.flatMap((b,v)=>b.chapters.map((c,i)=>({...c,i,v,book:b}))))
 const by=computed(()=>Object.fromEntries(chapters.value.map(c=>[c.id,c])))
 const key=(i=ws.active)=>i?ws.side:ws.last
 const doc=(k:string)=>k?.startsWith('n-')?docs.value[k.slice(2)]:undefined
 const title=(k:string)=>by.value[k]?.title||doc(k)?.title||'书架'
 const bookScope=(i=ws.active)=>by.value[key(i)]?.book.scope|| (doc(key(i))?.layer?scope(docs.value[doc(key(i))!.layer!]):'ismism')
 const group=(i=ws.active)=>layers.value.filter(l=>scope(l)===bookScope(i))
 const owner=(i=ws.active,area=bookScope(i))=>{
 const p=ws.panes[i],choices=layers.value.filter(x=>scope(x)===area)
 return choices.find(x=>x.id===p.layer)||choices.find(x=>x.id===p.savedLayers[area])||choices[0]
 }
 const active=computed(()=>owner())
 function switchLayer(id:string,i=ws.active){const p=ws.panes[i];if(!id)return;p.layer=id;p.savedLayers[scope(docs.value[id])]=id;if(!at.value)put('layer',id)}
 function badge(id:string){return docs.value[id]?.badge||['#328a74','#bf7040','#5386cf','#9854a3','#aa8c24','#c35c6c'][Math.max(0,Object.values(docs.value).filter(x=>x.kind==='layer').findIndex(x=>x.id===id))%6]}
 const linked=computed(()=>new Set(notes.value.flatMap(n=>(n.links||[]).map(e=>e.id))))
 const ink=(n:Doc)=>n.kind==='note'&&!!n.quote&&!n.text&&!n.links?.length&&n.markType!=='annotation'&&!linked.value.has(n.id)
 function edges(n:Doc){
 const links=[...(n.links||[])]
 for(const m of (n.text||'').matchAll(/\[\[([^\]|]+)(?:\|.*?)?\]\]/g)){
 const y=notes.value.find(x=>x.kind==='concept'&&x.title===m[1])
 if(y&&!links.some(l=>l.id===y.id))links.push({type:'引用',id:y.id})
 }return links
 }
 function visible(n:Doc,i=ws.active):boolean{
 if(n.deleted)return false
 if(n.kind==='concept'){const related=notes.value.filter(x=>x.kind==='note'&&edges(x).some(e=>e.id===n.id));return !related.length||related.some(x=>visible(x,i))}
 const l=docs.value[n.layer!],a=owner(i,scope(l))
 return !!l&&!!a&&!l.deleted&&l.visible!==false&&layers.value.indexOf(l)<=layers.value.indexOf(a)&&(!ws.panes[i].solo||scope(l)!==bookScope(i)||l.id===a.id)&&(!from.value||day(n.created!)>=from.value)&&(!to.value||day(n.created!)<=to.value)
 }
 const editable=(d:Doc)=>!at.value&&(d.kind==='concept'||(d.layer===active.value?.id&&!active.value?.locked))
 const schedule=ref<Schedule>({enabled:true,interval:30,backup:true,restored:false,error:'',backupAt:0}),conflicts=ref<Conflict[]>([]),issues=ref<string[]>([]),lastSync=ref(0)
 const syncLabel=computed(()=>{const n=issues.value.length+conflicts.value.length;return n?'同步 · '+n:schedule.value.restored?'同步暂停':'同步'})
 let epoch='',cursor=0,queue=Promise.resolve()
 function request(op:string,extra:Record<string,unknown>={}){
  const run=queue.then(async()=>{
  await lib.flushState()
  const r=await call<Response>({op,...extra,epoch,since:cursor})
  if(r.state)lib.applyLoadedState(r.state)
  if(r.history){if(r.reset||r.history.length)history.value=r.reset?r.history:[...history.value,...r.history];epoch=r.epoch;cursor=r.cursor}
 if(r.schedule){schedule.value=r.schedule;conflicts.value=r.conflicts||[];issues.value=r.issues||[];lastSync.value=r.at||0}
 return r
 })
 queue=run.then(()=>{},()=>{})
 return run
 }
 async function save(...items:Doc[]){
 if(at.value)throw Error('历史回放为只读')
 items=items.flatMap(x=>x.pdfParts ? pdfReader.expand(x).reverse() : [x])
 const r=await request('save',{items});return r.saved!
 }
 const syncing=ref(false)
 async function sync(decision?:unknown){
 if(syncing.value)return
 if(schedule.value.restored&&!(await askConfirm('恢复后首次同步。将检查现有 Markdown 文件，差异需确认。继续吗？',{title:'恢复后首次同步',confirmText:'继续同步'})))return
 syncing.value=true
 try{const r=await request('sync',{decision});open('sync');tip('已检查知识库，更新 '+r.changed+' 个文件')}finally{syncing.value=false}
 }
 const trail=ref(read<{key:string;top:number}[][]>('trail',[])),trailAt=ref(read('trailAt',-1))
 const jumpTarget=ref<{id?:string;term?:string;index?:number;annotate?:boolean;time:number;i:number;epub?:{chapter:string;anchor:string}}>()
 function open(name:string,id=''){dialog.value=name;dialogId.value=id}
 function close(){dialog.value='';dialogId.value=''}
 function bookDialog(name:string,i:number){open(name,String(i))}
 async function archive(i:number,archive:boolean){await call({op:'archive',id:lib.books[i].slug,archive});close();await lib.start()}
 function valid(k:string){return !!by.value[k]||!!doc(k)&&!doc(k)?.deleted}
 function activate(i:number){ws.active=i;const a=owner(i);if(a&&ws.panes[i].layer!==a.id)switchLayer(a.id,i)}
 function syncPaneTab(i:number,k:string,mode:'replace'|'new'|'select'='replace',idx?:number,tid?:string){
  const p=ws.panes[i]
  ensureTabMeta(p)
  const prevTid=p.tabIds[p.activeTab]
  const keptTabs:string[]=[],keptIds:string[]=[]
  for(let n=0;n<p.tabs.length;n++){
   const v=p.tabs[n]
   if(valid(v)){keptTabs.push(v);keptIds.push(p.tabIds[n])}
  }
  p.tabs=keptTabs;p.tabIds=keptIds
  const liveIds=new Set(p.tabIds)
  p.pins=p.pins.filter(x=>liveIds.has(x))
  p.activeTab=prevTid?p.tabIds.indexOf(prevTid):-1
  if(p.activeTab<0&&p.tabs.length)p.activeTab=p.tabs.length-1
  if(!k||k==='home'){syncMirror(i);return}
  if(mode==='select'&&idx!==undefined&&p.tabs[idx]===k){
   p.activeTab=idx
  }else if(mode==='new'){
   p.tabs.push(k);p.tabIds.push(tid||newTabId());p.activeTab=p.tabs.length-1
  }else if(!p.tabs.length){
   p.tabs.push(k);p.tabIds.push(newTabId());p.activeTab=0
  }else{
   if(p.activeTab<0||p.activeTab>=p.tabs.length)p.activeTab=p.tabs.length-1
   const curTid=p.tabIds[p.activeTab]
   if(p.tabs[p.activeTab]!==k){
    if(p.pins.includes(curTid)){
     const insertAt=Math.min(p.tabs.length,p.activeTab+1)
     p.tabs.splice(insertAt,0,k);p.tabIds.splice(insertAt,0,newTabId());p.activeTab=insertAt
    }else{
     p.tabs[p.activeTab]=k
    }
   }
  }
  sortPinnedTabs(p)
  syncMirror(i)
 }
 function go(k:string,i=0,push=true,openNew=false){
 if(k!=='home'&&!valid(k))return tip('未找到原章节，可在注释中心重新定位')
 close()
 if(!lib.home&&push&&!at.value){
 const spot=Array.from(document.querySelectorAll<HTMLElement>('.pane'),p=>({key:p.dataset.key!,top:p.scrollTop}))
 if(spot.length)trail.value[trailAt.value]=spot
 }
 if(k==='home'){lib.home=true;ws.last='home';ws.active=0;return}
 if(lib.home)i=0
 lib.home=false
 if(i)ws.side=k;else ws.last=k
 const pane=ws.panes[i]
 syncPaneTab(i,k,openNew?'new':'replace')
 if(scope(docs.value[pane.layer])!==bookScope(i))pane.solo=false
 activate(i)
  const c=by.value[k];if(c&&!at.value){lib.rememberRead(k,c.book.slug).catch(tip);put('volume',c.v)}
 if(push&&!at.value){
 trail.value=trail.value.slice(0,trailAt.value+1).concat([[ws.last,ws.side].filter(Boolean).map((key,i)=>({key,top:read('scroll-'+i+key,0) }))]).slice(-100);trailAt.value=trail.value.length-1
 }
 }
 function selectTab(i:number,idx:number){
  const p=ws.panes[i]
  ensureTabMeta(p)
  if(idx<0||idx>=p.tabs.length)return
  const k=p.tabs[idx]
  if(!valid(k))return tip('未找到原章节，可在注释中心重新定位')
  close()
  lib.home=false
  if(i)ws.side=k;else ws.last=k
  syncPaneTab(i,k,'select',idx)
  if(scope(docs.value[p.layer])!==bookScope(i))p.solo=false
  activate(i)
  const c=by.value[k];if(c&&!at.value){lib.rememberRead(k,c.book.slug).catch(tip);put('volume',c.v)}
 }
 function newTab(i=ws.active){
  const k=key(i)
  if(!k||k==='home'||!valid(k))return
  const tid=newTabId()
  const paneEl=document.querySelector<HTMLElement>(`.pane[data-side="${i}"]`)
  if(paneEl&&!at.value)put('scroll-tab-'+tid,paneEl.scrollTop)
  lib.home=false
  if(i)ws.side=k;else ws.last=k
  syncPaneTab(i,k,'new',undefined,tid)
  activate(i)
 }
 function pinTab(i:number,idx:number){
  const p=ws.panes[i]
  ensureTabMeta(p)
  const tid=p.tabIds[idx]
  if(!tid)return
  p.pins=p.pins.includes(tid)?p.pins.filter(x=>x!==tid):[...p.pins,tid]
  sortPinnedTabs(p)
  syncMirror(i)
 }
 function closeTab(i:number,idx:number){
  const p=ws.panes[i]
  ensureTabMeta(p)
  if(idx<0||idx>=p.tabs.length)return
  const tid=p.tabIds[idx]
  const wasActive=idx===p.activeTab
  p.tabs.splice(idx,1);p.tabIds.splice(idx,1)
  p.pins=p.pins.filter(x=>x!==tid)
  if(!wasActive){
   if(idx<p.activeTab)p.activeTab--
   syncMirror(i)
   return
  }
  syncMirror(i)
  if(p.tabs.length){selectTab(i,Math.min(idx,p.tabs.length-1));return}
  if(i){ws.side='';activate(0);return}
  if(ws.side){
   const next=ws.side
   ws.side=''
   ws.panes.reverse()
   syncMirror(0)
   selectTab(0,Math.max(0,ws.panes[0].activeTab))
   ws.last=next
  }else go('home')
 }
 function moveTab(srcPane:number,srcIdx:number,dstPane:number,targetIdx?:number){
  const b=ws.panes[srcPane],a=ws.panes[dstPane]
  if(!a||!b)return
  ensureTabMeta(a);ensureTabMeta(b)
  if(srcIdx<0||srcIdx>=b.tabs.length)return
  if(srcPane===dstPane&&targetIdx===srcIdx)return
  const k=b.tabs[srcIdx],tid=b.tabIds[srcIdx],pinned=b.pins.includes(tid)
  if(!valid(k))return
  if(srcPane===dstPane){
   b.tabs.splice(srcIdx,1);b.tabIds.splice(srcIdx,1)
   const insertAt=targetIdx!==undefined?(targetIdx>srcIdx?targetIdx-1:targetIdx):b.tabs.length
   b.tabs.splice(insertAt,0,k);b.tabIds.splice(insertAt,0,tid);b.activeTab=insertAt
   sortPinnedTabs(b);syncMirror(dstPane)
   selectTab(dstPane,b.activeTab)
   return
  }
  const insertAt=targetIdx!==undefined?targetIdx:a.tabs.length
  a.tabs.splice(insertAt,0,k);a.tabIds.splice(insertAt,0,pinned?newTabId():tid);a.activeTab=insertAt
  if(!pinned&&b.tabs.length>1){
   b.tabs.splice(srcIdx,1);b.tabIds.splice(srcIdx,1)
   if(b.activeTab>=b.tabs.length)b.activeTab=b.tabs.length-1
   const remain=b.tabs[b.activeTab]
   if(srcPane)ws.side=remain;else ws.last=remain
   syncMirror(srcPane)
  }
  sortPinnedTabs(a);syncMirror(dstPane)
  selectTab(dstPane,a.activeTab)
 }
 function back(dir:number){
 const idx=trailAt.value+dir,t=trail.value[idx];if(!t||!valid(t[0].key))return
 trailAt.value=idx;ws.side=t[1]?.key||''
 t.forEach((x,i)=>put('scroll-'+i+x.key,x.top))
 go(t[0].key,0,false);jumpTarget.value={i:0,time:Date.now()}
 }
 function epubGo(chapter:string,anchor:string,i=ws.active,openNew=false){
 if(!by.value[chapter]?.book.epub)return
 go(chapter,i,true,openNew)
 jumpTarget.value={i:ws.active,time:Date.now(),epub:{chapter,anchor}}
 }
 const selected=ref(''),repair=ref(''),linkStart=ref(''),draft=ref<Doc>(),query=ref('')
 const protocol=ref<ProtocolStatus>({enabled:true,registered:false,exe:'',pending:'',error:''})
 async function protocolCall(action:string){
  try{
   const r=await call<Partial<ProtocolStatus>>({op:'protocol',action})
   protocol.value={...protocol.value,...r,error:r.error||''}
   return protocol.value
  }catch(e){protocol.value={...protocol.value,error:String(e)};throw e}
 }
 const refreshProtocol=()=>protocolCall('status')
 const setProtocol=(enabled:boolean)=>protocolCall(enabled?'enable':'disable')
 const cleanupProtocol=()=>protocolCall('cleanup')
 async function consumeProtocol(){const s=await protocolCall('consume');const key=s.pending||'';protocol.value={...protocol.value,pending:''};return key}
 function protocolTarget(payload:unknown):string{
  let raw=''
  if(typeof payload==='string')raw=payload
  else if(payload&&typeof payload==='object'){
   const o=payload as Record<string,unknown>
   raw=[o.key,o.path,o.url].find((x):x is string=>typeof x==='string')||''
  }
  raw=raw.trim()
  if(/^studyreader:\/\//i.test(raw)){
   try{const u=new URL(raw),part=u.pathname.split('/').filter(Boolean)[0]||''
    raw=u.hostname==='note'&&part?'n-'+part:decodeURIComponent(part)
   }catch{return ''}
  }
  return /^[A-Za-z0-9_-]{1,120}$/.test(raw)?raw:''
 }
 function navigateExternal(payload:unknown):boolean{
  const key=protocolTarget(payload)
  if(!key){tip('协议链接无效或缺少目标');return false}
  const c=by.value[key]
  if(c){
   if(c.book.archived){tip('图书已归档，无法打开：'+c.book.name);return false}
   go(key);tip('已打开：'+c.book.name+' · '+c.title);return true
  }
  const d=key.startsWith('n-')?doc(key):docs.value[key]
  if(!d||d.deleted){tip('未找到目标章节或笔记');return false}
  const book=d.chapter?by.value[d.chapter]?.book:undefined
  if(book?.archived){tip('图书已归档，无法打开：'+book.name);return false}
  if(d.chapter)jump(d);else go('n-'+d.id)
  tip('已打开：'+d.title)
  return true
 }
 function jump(d:Doc,i=ws.active){
 if(!d.chapter)return go('n-'+d.id,i)
 if(!by.value[d.chapter]||d.pending)return open('rematch',d.id)
 if(docs.value[d.layer!]?.visible===false)return tip('请先显示该图层')
 from.value=to.value='';selected.value=d.id;ws.layers=false;ws.right=true;ws.focus=false
 go(d.chapter,i);if(!visible(d,ws.active))switchLayer(d.layer!)
 jumpTarget.value={i:ws.active,time:Date.now(),id:d.id}
 }
 function edit(existing?:Doc,anchor?:Partial<Anchor>,kind:Doc['kind']='note',links:Link[]=[]){
 if(at.value||existing&&!editable(existing)||kind==='note'&&!existing&&(!active.value||active.value.locked||active.value.visible===false))return tip('请先切换到可编辑的图层')
 draft.value=existing?structuredClone(existing):{kind,id:uid(),title:anchor?.quote?.slice(0,24).replace(/\s+/g,' ')||'',text:'',links,markType:'annotation',color:0,...(kind==='note'?{layer:active.value?.id}:{}),...anchor}
 open('edit',draft.value.id)
 }
 const cache=new Map<string,string>()
 async function checkPositions(){
 const grouped=new Map<string,Doc[]>()
 for(const n of notes.value)if(n.chapter&&n.quote&&!docs.value[n.layer!]?.locked){const batch=grouped.get(n.chapter)||[];batch.push(n);grouped.set(n.chapter,batch)}
 for(const [k,list] of grouped){
 if(at.value)return
 const el=document.createElement('div')
 if(by.value[k]){const {clean}=await import('./marks');el.innerHTML=clean(await body(k))}
 const changed=list.filter(n=>docs.value[n.id]?.rev===n.rev&&!!n.pending!==(locate(el.textContent||'',n)<0)).map(n=>({...n,pending:!n.pending}))
 if(changed.length)await save(...changed)
 await new Promise(r=>setTimeout(r,20))
 }
 }
 async function body(k:string){if(!cache.has(k)){const data=await call<Record<string,string>>({op:'chapters',ids:[k]});if(!data[k])throw Error('章节不存在');cache.set(k,data[k])}return cache.get(k)!}
 let prior:Work|undefined
 function time(t:number){
 if(t&&!at.value)prior=JSON.parse(JSON.stringify(ws))
 at.value=t
 if(!t&&prior){Object.assign(ws,prior);prior=undefined}
 close()
 }
 watchEffect(()=>{lib.title=docs.value.libraryName?.title||'我的书房';document.title=lib.home?lib.title:title(key())+' · '+lib.title;document.body.classList.toggle('reading',!lib.home&&lib.started)})
 watch(ws,()=>{if(!at.value&&lib.started)put('work',ws)},{deep:true})
 watch(prefs,()=>put('appearance',prefs),{deep:true})
 watch(profiles,()=>put('profiles',profiles.value),{deep:true})
 watch([trail,trailAt],()=>{put('trail',trail.value);put('trailAt',trailAt.value)},{deep:true})
 function favorite(k:string){return lib.toggleFavorite(k)}
 async function init(){
 lib.error='';lib.home=true
 await lib.start();if(lib.error)return
  await request('load')
   let migrated=false
   try{migrated=await lib.migrateLegacyState()}catch(e){tip('旧阅读数据暂未迁入，稍后会重试：'+e)}
   if(migrated||localStorage.getItem('stateMigratedV2')==='true')put('work',ws)
 if(!valid(ws.side))ws.side=''
 if(valid(ws.last))go(ws.last,0,false)
 request('status').catch(tip)
 setTimeout(()=>checkPositions().catch(tip),800)
 const db=await fontDb();const q=db.transaction('fonts').objectStore('fonts').getAll()
 q.onsuccess=()=>q.result.forEach(f=>addFont(f.name,f.bytes).catch(tip));db.close()
 }
 let lastActivity=Date.now()
 for(const e of ['pointerdown','wheel','keydown'])document.addEventListener(e,()=>lastActivity=Date.now(),{passive:true})
 let ticks=0
 setInterval(()=>{now.value=Date.now();if(lib.started&&!at.value){request('poll').catch(tip);if(++ticks%6===0)request('status').catch(tip)}},5000)
 setInterval(()=>{if(lib.home||!document.hasFocus()||document.hidden||dialog.value||at.value||!by.value[key()]||Date.now()-lastActivity>180000)return
 lib.addReadingTime(day(Date.now()),key(),15).catch(()=>{})
 },15000)
 window.addEventListener('pagehide',()=>{void lib.flushState()})
 document.addEventListener('visibilitychange',()=>{if(document.hidden)void lib.flushState()})
 let hide=0
 document.addEventListener('pointermove',e=>{if(ws.focus&&e.clientY<90){chrome.value=true;clearTimeout(hide);hide=window.setTimeout(()=>chrome.value=false,2400)}})
 document.addEventListener('keydown',e=>{
 if(dialog.value||document.querySelector('dialog[open]')||(e.target as Element)?.closest('input,textarea,select'))return
 if(e.key==='/'||e.ctrlKey&&e.key.toLowerCase()==='k'){e.preventDefault();query.value='';open('search')}
 if(e.altKey){if(e.key==='1')ws.left=!ws.left;if(e.key==='2')ws.right=!ws.right;if(e.key.toLowerCase()==='f')ws.focus=!ws.focus;if(e.key.toLowerCase()==='g')open('graph')
 if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();back(e.key==='ArrowLeft'?-1:1)}}
 if(e.key==='Escape'){
  if(linkStart.value){linkStart.value='';tip('已取消关联起点');return}
  if(repair.value){repair.value='';return}
  ws.focus=false
 }
 })
 return {init,ws,dialog,dialogId,modalReq,finishModal,askConfirm,askPrompt,open,close,go,selectTab,newTab,pinTab,closeTab,moveTab,syncPaneTab,activeTabId,epubGo,activate,bookDialog,archive,profile:lib.profile,history,docs,live,layers,notes,rawColors,colors,themePaintOverrides,prefs,profiles,theme,fonts,addFont,at,from,to,visible,editable,edges,by,chapters,title,key,doc,active,group,owner,switchLayer,badge,ink,save,sync,schedule,request,syncLabel,syncing,issues,conflicts,lastSync,message,messageKind,tip,favorite,favorites,log,trail,trailAt,back,jump,jumpTarget,selected,repair,linkStart,protocol,refreshProtocol,setProtocol,cleanupProtocol,consumeProtocol,navigateExternal,edit,draft,query,body,time,chrome}
})
