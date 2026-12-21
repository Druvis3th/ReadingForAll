import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {decodeHTML} from 'entities'
const root=fileURLToPath(new URL('../',import.meta.url))
const books=[],bodies={},texts={}
for(const [i,slug] of ['realism','metaphysics','idealism','praxis','modernity'].entries()){
 const dir='ismism-'+slug
 const file=fs.readdirSync(path.join(root,dir)).find(f=>f.endsWith('.html'))
 if(!file)throw Error('Missing '+dir+': git submodule update --init')
 const raw=fs.readFileSync(path.join(root,dir,file),'utf8').replace(/\r\n?/g,'\n')
 const parts=raw.slice(0,raw.lastIndexOf('</section>')+10).split(/(?=<section id="chap-)/).slice(1)
 if(!parts.length||parts.length!==raw.match(/class="chapter-title"/g)?.length)throw Error(file)
 const chapters=parts.map(body=>{
 const [,id,title]=body.match(/<h1 id="([^"]+)" class="chapter-title">(.+?)<\/h1>/)
 if(id in bodies)throw Error('Duplicate chapter '+id)
 bodies[id]=body
 texts[id]=decodeHTML(body.replace(/<[^>]+>/g,''))
 return {id,title}
 })
 books.push({slug,file:dir+'/'+file,chapters,name:['实在论','形而上学','观念论','实践','现代性'][i],label:i===4?'番外篇':'第'+'一二三四'[i]+'卷',series:'主义主义',order:i+1,category:'哲学'})
}
const dest=path.join(root,'desktop/src-tauri/assets')
fs.mkdirSync(dest,{recursive:true})
fs.writeFileSync(path.join(dest,'catalog.json'),JSON.stringify([books,bodies,texts]))
console.log('Chapters:',Object.keys(bodies).length)
