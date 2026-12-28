import {unzipSync,strFromU8} from 'fflate'
import {call,type Book} from './bridge'
import {readEpub, type EpubInfo} from './epub'
import {clean,md} from './marks'
type FileMap=Record<string,Uint8Array>
export type Meta=Record<string,string>
const limit=64*1024*1024
export const supported=(s:string)=>/\.(x?html?|epub|md|markdown|txt)$/i.test(s)
function zip(bytes:Uint8Array){
 if(bytes.length>limit)throw Error('压缩包超过 64 MB')
 let total=0,count=0
 return unzipSync(bytes,{filter(x){total+=x.originalSize
 if(++count>8000||total>160*1024*1024)throw Error('压缩包内容超出限制')
 return !x.name.endsWith('/')&&!x.name.split('/').includes('..')}})
}
function decode(bytes:Uint8Array){
 if(!bytes)throw Error('电子书缺少必要文件')
 if(bytes[0]===255&&bytes[1]===254)return new TextDecoder('utf-16le').decode(bytes)
 if(bytes[0]===254&&bytes[1]===255)return new TextDecoder('utf-16be').decode(bytes)
 for(const enc of ['utf-8','gb18030','big5'])try{return new TextDecoder(enc,{fatal:true}).decode(bytes)}catch{}
 return strFromU8(bytes)
}
export function encode(bytes:Uint8Array){
 let out='';for(let i=0;i<bytes.length;i+=16384)out+=String.fromCharCode(...bytes.subarray(i,i+16384))
 return btoa(out)
}
export function cover(bytes?:Uint8Array){
 if(!bytes||bytes.length>3*1024*1024)return ''
 const t=bytes[0]===137?'png':bytes[0]===255?'jpeg':bytes[0]===71?'gif':bytes[0]===82?'webp':''
 return t?'data:image/'+t+';base64,'+encode(bytes):''
}
function relative(path:string,next:string){
 return decodeURIComponent(new URL(next,'https://book.local/'+path).pathname.slice(1))
}
const basename=(p:string)=>p.split('/').at(-1)?.replace(/\.[^.]+$/,'')||'未命名'
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const normHeading=(s:string)=>s.replace(/\s+/g,' ').trim().toLowerCase()
const baseHeading=(s:string)=>normHeading(s.replace(/[（(][^）)]{1,80}[）)]/g,''))
const headingMatches=(a:string,b:string)=>{
 const na=normHeading(a),nb=normHeading(b)
 if(!na||!nb)return false
 if(na===nb)return true
 const ba=baseHeading(a),bb=baseHeading(b)
 return !!(ba&&bb&&(ba===bb||ba===nb||na===bb))
}
function inlineDataImage(used:{n:number},maxTotal=40*1024*1024){
 return (src:string)=>{
  const m=(src||'').trim().match(/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/i)
  if(!m||used.n>maxTotal)return ''
  try{
   const bin=atob(m[1].replace(/\s+/g,''))
   const bytes=new Uint8Array(bin.length)
   for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i)
   const uri=cover(bytes)
   if(!uri||used.n+uri.length>maxTotal)return ''
   used.n+=uri.length
   return uri
  }catch{return ''}
 }
}
function sanitizeRoot(root:HTMLElement,images?:(s:string)=>string){
 root.querySelectorAll('nav,aside,header.web-topbar,footer,template,noscript,script,video,audio,form,[hidden],#search-empty,.brand-title,.site-title,.nav-title').forEach(n=>n.remove())
 for(const img of root.querySelectorAll('img')){
  const url=images?.(img.getAttribute('src')||'')
  if(!url){img.remove();continue}
  img.src=url;img.loading='lazy'
 }
 for(const elem of root.querySelectorAll('*')){
  for(const attr of [...elem.attributes])if(!['src','loading','colspan','rowspan','alt'].includes(attr.name))elem.removeAttribute(attr.name)
  if(elem.tagName==='P')elem.className='body-p'
 }
}
function stripLeadingDupHeading(section:HTMLElement,title:string){
 const h=section.querySelector('h1,h2,h3')
 if(!h||!headingMatches(h.textContent||'',title))return
 const r=new Range();r.selectNodeContents(section);r.setEndBefore(h)
 const before=document.createElement('div');before.append(r.cloneContents())
 if(!before.querySelector('p,ul,ol,pre,table,blockquote,img'))h.remove()
}
function makeChapter(source:string,fallback:string,rawTitle:string,bodyNode:DocumentFragment|HTMLElement){
 const section=document.createElement('section');section.className='chapter-section'
 if(bodyNode instanceof DocumentFragment)section.append(bodyNode)
 else section.append(...bodyNode.childNodes)
 const title=(rawTitle||fallback).replace(/\s+/g,' ').trim().slice(0,240)||fallback
 stripLeadingDupHeading(section,title)
 const h=document.createElement('h1');h.className='chapter-title';h.textContent=title
 section.prepend(h,'\n')
 return {source,title,text:section.textContent||'',body:section.outerHTML}
}
function htmlSections(raw:string,source:string,fallback:string,images?:(s:string)=>string,singleChapter=false){
 const el=document.createElement('div')
 el.innerHTML=clean(raw)
 const root=(el.querySelector('main')||el) as HTMLElement
 root.querySelectorAll('nav,aside,header.web-topbar,footer,template,noscript,script,video,audio,form,[hidden],#search-empty,.brand-title,.site-title,.nav-title').forEach(n=>n.remove())
 if(singleChapter){
  const firstH=root.querySelector('h1,h2,h3')
  const title=firstH?.textContent?.trim()||fallback
  sanitizeRoot(root,images)
  if(!root.textContent?.trim()&&!root.querySelector('img'))return []
  return [makeChapter(source,fallback,title,root)]
 }
 const isChapterContainer=(node:Element)=>{
  if(node.tagName==='ARTICLE')return true
  if(node.tagName==='SECTION'){
   const cls=(node.getAttribute('class')||'').toLowerCase()
   const id=(node.getAttribute('id')||'').toLowerCase()
   return /\b(?:chapter|chap|book-chapter|part)\b/.test(cls)||/^(?:chap|chapter|ch)-/.test(id)
  }
  return false
 }
 const containers=[...root.querySelectorAll('article,section')].filter(node=>{
  if(!isChapterContainer(node))return false
  let p=node.parentElement
  while(p&&p!==root){if(isChapterContainer(p))return false;p=p.parentElement}
  return !!(node.textContent?.trim()||node.querySelector('img'))
 })
 if(containers.length>=2){
  const parts:Array<{source:string;title:string;text:string;body:string}>=[]
  const preRange=new Range();preRange.selectNodeContents(root);preRange.setEndBefore(containers[0])
  const preDiv=document.createElement('div');preDiv.append(preRange.cloneContents())
  sanitizeRoot(preDiv,images)
  if(preDiv.textContent?.trim()||preDiv.querySelector('img')){
   const preH=preDiv.querySelector('h1,h2,h3')
   const preTitle=preH?.textContent?.trim()||fallback
   if(preH)preH.remove()
   if(preDiv.textContent?.trim()||preDiv.querySelector('img'))parts.push(makeChapter(source,fallback,preTitle,preDiv))
  }
  containers.forEach((node,idx)=>{
   const clone=node.cloneNode(true) as HTMLElement
   const explicit=clone.querySelector('h1.chapter-title,h2.chapter-title,h3.chapter-title,h1.chap-title,h2.chap-title,h3.chap-title,h1.article-title,h2.article-title,h3.article-title,h1.entry-title,h2.entry-title,h3.entry-title,h1.post-title,h2.post-title,h3.post-title')
   const firstH=explicit||clone.querySelector('h1,h2,h3')
   const title=firstH?.textContent?.trim()||node.getAttribute('data-title')?.trim()||node.getAttribute('aria-label')?.trim()||`${fallback} ${idx+1}`
   if(firstH)firstH.remove()
   sanitizeRoot(clone,images)
   if(clone.textContent?.trim()||clone.querySelector('img'))parts.push(makeChapter(source,fallback,title,clone))
   if(parts.length>4000)throw Error('章节过多，请分卷导入')
  })
  return parts
 }
 const explicitHeads=[...root.querySelectorAll('h1.chapter-title,h2.chapter-title,h3.chapter-title,h1.chap-title,h2.chap-title,h3.chap-title')]
 if(explicitHeads.length>=2){
  const markers=explicitHeads.map(h=>h)
  const parts:Array<{source:string;title:string;text:string;body:string}>=[]
  for(let i=-1;i<markers.length;i++){
   const range=new Range();range.selectNodeContents(root)
   if(i>=0)range.setStartAfter(markers[i])
   if(markers[i+1])range.setEndBefore(markers[i+1])
   const box=document.createElement('div');box.append(range.cloneContents())
   sanitizeRoot(box,images)
   if(!box.textContent?.trim()&&!box.querySelector('img'))continue
   const title=i>=0?(markers[i].textContent?.trim()||fallback):fallback
   parts.push(makeChapter(source,fallback,title,box))
   if(parts.length>4000)throw Error('章节过多，请分卷导入')
  }
  if(parts.length)return parts
 }
 sanitizeRoot(root,images)
 if(!root.textContent?.trim()&&!root.querySelector('img'))return []
 let top:Element[]=[]
 for(let level=1;level<=3;level++){
  const list=[...root.querySelectorAll('h'+level)]
  if(list.length){top=list;break}
 }
 if(top.length<=1){
  const h=top[0]
  const title=h?.textContent?.trim()||fallback
  if(h)h.remove()
  return [makeChapter(source,fallback,title,root)]
 }
 top=top.sort((a,b)=>a.compareDocumentPosition(b)&4?-1:1)
 const parts:Array<{source:string;title:string;text:string;body:string}>=[]
 for(let i=-1;i<top.length;i++){
  const range=new Range();range.selectNodeContents(root)
  if(i>=0)range.setStartAfter(top[i])
  if(top[i+1])range.setEndBefore(top[i+1])
  const box=document.createElement('div');box.append(range.cloneContents())
  if(!box.textContent?.trim()&&!box.querySelector('img'))continue
  const title=(top[i]?.textContent?.trim()||fallback)
  parts.push(makeChapter(source,fallback,title,box))
  if(parts.length>4000)throw Error('章节过多，请分卷导入')
 }
 return parts.length?parts:[makeChapter(source,fallback,fallback,root)]
}
function sections(raw:string,source:string,fallback:string,images?:(s:string)=>string){
 const el=document.createElement('div')
 el.innerHTML=clean(raw)
 const root=el.querySelector('main')||el
 sanitizeRoot(root as HTMLElement,images)
 let heads:Element[]=[]
 for(let level=1;level<=3;level++){
 heads.push(...root.querySelectorAll('h'+level))
 if(heads.length>1)break
 }
 heads=heads.sort((a,b)=>a.compareDocumentPosition(b)&4?-1:1)
 const parts=[]
 for(let i=-1;i<heads.length;i++){
 const range=new Range();range.selectNodeContents(root)
 if(i>=0)range.setStartAfter(heads[i])
 if(heads[i+1])range.setEndBefore(heads[i+1])
 const section=document.createElement('section');section.className='chapter-section'
 section.append(range.cloneContents())
 if(i===-1&&!section.textContent?.trim()&&!section.querySelector('img'))continue
 const title=(heads[i]?.textContent?.trim()||fallback).replace(/\s+/g,' ').slice(0,240)
 const h=document.createElement('h1');h.className='chapter-title';h.textContent=title
 section.prepend(h,'\n')
 parts.push({source,title,text:section.textContent,body:section.outerHTML})
 if(parts.length>4000)throw Error('章节过多，请分卷导入')
 }
 return parts
}
function epub(source:string,bytes:Uint8Array,meta:Meta){
 const z=zip(bytes)
 const parse=(path:string)=>new DOMParser().parseFromString(decode(z[path]),'application/xml')
 const path=parse('META-INF/container.xml').querySelector('rootfile')?.getAttribute('full-path')
 if(!path)throw Error('无效 EPUB')
 const pkg=parse(path),manifest=new Map<string,{href:string;props:string}>()
 for(const [k,tag] of [['name','title'],['author','creator'],['publisher','publisher']])meta[k] ||=pkg.getElementsByTagNameNS('*',tag)[0]?.textContent?.trim()||''
 const old=pkg.querySelector('meta[name=cover]')?.getAttribute('content'),labels=new Map<string,string>()
 for(const node of pkg.querySelectorAll('manifest item')){
 const href=relative(path,node.getAttribute('href')||''),props=node.getAttribute('properties')||''
 manifest.set(node.id,{href,props})
 if(props.includes('cover-image')||node.id===old||basename(href)==='cover')meta.cover ||=cover(z[href])
 if(props.split(' ').includes('nav')||href.endsWith('.ncx')){
 for(const a of parse(href).querySelectorAll('a,navPoint content')){
 const target=relative(href,a.getAttribute('href')||a.getAttribute('src')||'')
 if(!labels.has(target))labels.set(target,a.textContent?.trim()||a.parentNode?.querySelector('navLabel')?.textContent?.trim()||'')
 }
 }
 }
 let used=0
 return [...pkg.querySelectorAll('spine itemref')].flatMap(node=>{
 const m=manifest.get(node.getAttribute('idref')||'')
 if(!m||m.props.includes('nav')||node.getAttribute('linear')==='no')return []
 return sections(decode(z[m.href]),source+'!'+m.href,labels.get(m.href)||basename(m.href),url=>{
 const data=cover(z[relative(m.href,url)]);used+=data.length;return used<=20*1024*1024?data:''
 })
 })
}
export async function github(url:string,etag=''){
 const data=await call<{zip?:string;etag:string;unchanged?:boolean}>({op:'repo',url,etag})
 if(data.unchanged)return
 const files:FileMap=Object.create(null)
 for(const [p,bytes] of Object.entries(zip(Uint8Array.from(atob(data.zip!),c=>c.charCodeAt(0))))){
 if(supported(p)&&!p.split('/').some(k=>k.startsWith('.')))files[p.slice(p.indexOf('/')+1)]=bytes
 }
 if(!Object.keys(files).length)throw Error('未找到支持的文件')
 return {files,etag:data.etag}
}
async function digest(data:Uint8Array){
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(data))),x=>x.toString(16).padStart(2,'0')).join('')
}
export async function prepareBook(files:FileMap,meta:Meta,url='',etag='',prev?:Book,upgrade=false,singleChapter=false){
 const paths=Object.keys(files)
 if(!paths.length||paths.reduce((sum,k)=>sum+files[k].length,0)>limit)throw Error('请选择 64 MB 以内的文件')
 const pairs=await Promise.all([...paths].sort().map(async k=>JSON.stringify([k,await digest(files[k])]).replace('","','", "')))
 const stamp=await digest(new TextEncoder().encode('['+pairs.join(', ')+']'))
 const resources=new Map<string,string>()
 const imgUsed={n:0}
 let info:EpubInfo|undefined
 const parts=paths.sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true})).flatMap(p=>{
 if(paths.length===1&&/\.epub$/i.test(p)&&(!prev||prev.epub||upgrade)){
  const result=readEpub(p,zip(files[p]),decode,cover,meta,resources)
  info=result.info
  return result.parts
 }
 if(/\.epub$/i.test(p))return epub(p,files[p],meta)
 let text=decode(files[p]).replace(/\r\n?/g,'\n')
 if(/\.(md|markdown)$/i.test(p)){text=md(text);return sections(text,p,basename(p))}
 if(/\.txt$/i.test(p)){text=text.split('\n').map(s=>s.trim()).filter(Boolean).map(s=>{const tag=s.length<100&&/^(第[零〇一二三四五六七八九十百千万两\d]+[部篇卷章节回讲]|chapter\s+\d+|序言|前言|后记|尾声|\d+[.、])/i.test(s)?'h1':'p';return '<'+tag+'>'+escape(s)+'</'+tag+'>'}).join('\n');return sections(text,p,basename(p))}
 const title=text.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim()
 if(title&&paths.length===1)meta.name ||=title
 if(text.includes('<section id="chap-'))text=text.slice(text.indexOf('<section id="chap-'),text.lastIndexOf('</section>')+10)
 return htmlSections(text,p,meta.name||basename(p),inlineDataImage(imgUsed),singleChapter)
 })
 meta.name ||=basename(paths[0]);meta.format=paths.length>1?'合集':paths[0].split('.').at(-1)!.toUpperCase()
 const {cover:img,...fields}=meta
 const images:Record<string,string>={}
 const keys=new Map<string,string>()
 for(const [path,uri] of resources){
   const key=await digest(new TextEncoder().encode(uri))
   keys.set(encodeURIComponent(path),key)
   images[key]=uri
 }
 if(info)for(const part of parts)part.body=part.body.replace(/data-epub-image="([^"]+)"/g,(_,path)=>'data-epub-image="'+keys.get(path)+'"')
 const request={images,op:upgrade?'upgrade':prev?'update':'import',id:prev?.slug,previous:prev?.stamp,meta:prev?{}:fields,parts,stamp,url,etag,paths,cover:img||'',epub:info}
 return {request, preview: info && {title:meta.name, chapters:parts.length, excerpt:parts[0].text.trim().replace(/\s+/g,' ').slice(0,240), ...info}}
}

