import {locate,uid, type Doc,type Anchor,useStudy} from './study'
import {ref} from 'vue'
import {read, type Book} from './bridge'
import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'
export const clean=(s:string)=>DOMPurify.sanitize(s,{USE_PROFILES:{html:true},FORBID_TAGS:['form','input','style','button','iframe','object','script'],FORBID_ATTR:['style','srcset']})
const markdown=new MarkdownIt({html:false,breaks:true})
export const md=(s:string)=>clean(markdown.render(s))
export const types=['补充','修正','反驳','延伸','存疑','赞同','关联']
/** Unicode-aware #tag extraction: boundary (start/whitespace), tag body letters/numbers/_/-//. */
export function tagsOf(text:string){
 const out=new Set<string>()
 for(const m of text.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu))out.add(m[1].toLowerCase())
 return [...out]
}
/** Exact tag match or parent tag (哲学 matches 哲学/本体论), never substring (#AI vs #AIR). */
export function tagMatches(tags:string[],query:string){
 const q=query.trim().replace(/^#+/,"").toLowerCase()
 return !!q&&tags.some(tag=>tag===q||tag.startsWith(q+"/"))
}
export type Chapter={book:Book;id:string;title:string}
export function anchor(c:Chapter,s:string,a:number,b:number):Anchor{
 return {chapter:c.id,chapterTitle:c.title,book:c.book.name,start:a,quote:s.slice(a,b),prefix:s.slice(Math.max(0,a-32),a),suffix:s.slice(b,b+32)}
}
type Study=ReturnType<typeof useStudy>
function ranges(text:string,list:Doc[]){
 return list.map(x=>{const a=locate(text,x);return {x,a,b:a+(x.quote?.length||0)}}).filter(r=>r.a>=0)
}
export function paint(root:HTMLElement,list:Doc[],i:number,app:Study){
 const s=root.textContent||''
 const marks=ranges(s,list)
 if(!marks.length)return
 const layers=app.group(i)
 const depth=(x:Doc)=>layers.findIndex(l=>l.id===x.layer)
 const alpha=(x:Doc)=>(app.docs[x.layer!]?.opacity??80)*Math.pow(app.prefs.fade/100,Math.max(0,layers.indexOf(app.owner(i))-depth(x)))
 const color=(x:Doc)=>app.colors[x.color||0]?.[1]||'#eab308'
 const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),nodes:Text[]=[]
 while(w.nextNode())nodes.push(w.currentNode as Text)
 let end=0
 for(const node of nodes){
 const start=end;end+=node.length
 const hits=marks.filter(r=>r.a<end&&r.b>start).sort((a,b)=>depth(b.x)-depth(a.x))
 if(!hits.length)continue
 const points=[...new Set([start,end,...hits.flatMap(r=>[Math.max(start,r.a),Math.min(end,r.b)])])].sort((a,b)=>a-b)
 const frag=document.createDocumentFragment()
 for(let j=1;j<points.length;j++){
 const k=points[j-1],text=node.data.slice(k-start,points[j]-start)
 const entries=hits.filter(r=>r.a<=k&&r.b>k),group=entries.map(r=>r.x)
 if(!group.length){frag.append(text);continue}
 const mark=document.createElement('mark')
 mark.textContent=text;mark.dataset.ids=group.map(x=>x.id).join(' ')
 const fills=group.filter(app.ink),lines=group.filter(x=>!app.ink(x))
 mark.style.background=fills.length?'linear-gradient(to bottom,'+fills.map((x,n)=>`color-mix(in srgb, ${color(x)} ${alpha(x)*app.prefs.strength/100}%, transparent) ${100*n/fills.length}% ${100*(n+1)/fills.length}%`).join(',')+')':'transparent'
 if(lines.length){mark.style.textDecoration=`underline dashed color-mix(in srgb, ${color(lines[0])} ${Math.max(35,alpha(lines[0]))}%, transparent) 2px`;mark.style.textUnderlineOffset='5px'}
 const first=entries.find(e=>e.a===k)
 if(first){mark.classList.add('flag');mark.style.setProperty('--badge',app.badge(first.x.layer!));if(lines.length>1)mark.dataset.count=String(lines.length)}
 if(app.ws.side===app.ws.last&&app.ws.diff&&group.some(x=>!app.visible(x,1-i)))mark.classList.add('added')
 frag.append(mark)
 }
 node.replaceWith(frag)
 }
}
type Step={layer:string;before:Doc[];after:Doc[];expected:(number|undefined)[]}
const stacks:Step[][]=JSON.parse(sessionStorage.getItem('vueStrokes')||'[[],[]]')
export const lastInk=ref(read('lastInk',0)),pen=ref(false)
function remember(){try{sessionStorage.setItem('vueStrokes',JSON.stringify(stacks.map(s=>s.slice(-50))))}catch{sessionStorage.removeItem('vueStrokes')}}
export async function undo(reverse=false){
 const app=useStudy(),src=stacks[+reverse],dst=stacks[+!reverse],step=src.at(-1)
 if(!step)return app.tip('没有可操作的高亮')
 if(step.layer!==app.active?.id)return app.tip('请切换到上次编辑的图层')
 const items=reverse?step.after:step.before
 if(items.some((d,i)=>app.docs[d.id]?.rev!==step.expected[i]))return app.tip('记录已改变，请查看历史版本')
 await app.save(...items.map(x=>({...x,rev:app.docs[x.id].rev})))
 src.pop();dst.push(step)
 for(const t of stacks.flat())t.after.forEach((d,j)=>{if(items.some(x=>x.id===d.id))t.expected[j]=app.docs[d.id].rev})
 remember()
}
export async function stroke(c:Chapter,text:string,selection:Anchor,color:number,article?:HTMLElement){
 const app=useStudy(),layer=app.active
 if(!layer||layer.locked||layer.visible===false||app.at)return app.tip('当前图层不可写')
 if(color>=0){lastInk.value=color;localStorage.setItem('lastInk',String(color))}
 const spans=[selection,...(selection.pdfParts||[])].map(part=>{
   const page=app.by[part.chapter]
   const root=c.book.pdf?pdfReader.layerFor(article||null,part.chapter):null
   const content=root?.textContent||text
   const a=part.start,b=a+part.quote.length
   const hits=ranges(content,app.notes.filter(d=>d.layer===layer.id&&d.chapter===part.chapter&&app.ink(d)))
     .filter(r=>r.a<b&&r.b>a).sort((x,y)=>x.a-y.a)
   let edge=a
   for(const r of hits)if(r.x.color===color&&r.a<=edge)edge=Math.max(edge,r.b)
   return {page,root,content,a,b,hits,covered:edge>=b}
 })
 if(c.book.pdf&&spans.some(s=>!s.page||!s.root))return app.tip('页面已离开阅读区，请重新选择')
 const erase=color<0||spans.every(s=>s.covered)
 const prev:Doc[]=[],pieces:Doc[]=[]
 for(const {page,root,content,a,b,hits} of spans){
   function piece(start:number,end:number,col:number,group?:string){
     if(start>=end)return
     const mark=root?pdfReader.anchorFor(page.book,page.i,root,start,end):anchor(c,content,start,end)
     if(group)mark.pdfGroup=group
     pieces.push({...mark,id:uid(),title:mark.quote.trim().slice(0,22).replace(/\s+/g,' '),text:'',kind:'note',layer:layer.id,color:col,markType:'highlight'})
   }
   for(const r of hits){
     prev.push(r.x)
     piece(r.a,a,r.x.color||0,r.x.pdfGroup)
     piece(b,r.b,r.x.color||0,r.x.pdfGroup)
   }
   if(!erase)piece(a,b,color,selection.pdfGroup)
 }
 const del=(x:Doc)=>({...x,deleted:true})
 const after=[...prev.map(del),...pieces]
 if(!after.length)return
 await app.save(...after)
 stacks[0].push({layer:layer.id,before:[...prev,...pieces.map(del)],after,expected:after.map(d=>app.docs[d.id].rev)})
 stacks[1].length=0;remember()
}
