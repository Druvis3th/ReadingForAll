const fs=require('fs')
const books=['realism','metaphysics','idealism','praxis','modernity'].map((slug,i)=>{
 const dir='ismism-'+slug+'/',file=dir+fs.readdirSync(dir).find(x=>x.endsWith('.html'))
 const html=fs.readFileSync(file,'utf8')
 const parts=html.slice(0,html.lastIndexOf('</section>')+10).split(/(?=<section id="chap-)/).slice(1)
 const chapters=parts.map(body=>{
 const [,id,title]=body.match(/<h1 id="([^"]+)" class="chapter-title">(.+?)<\/h1>/)
 return {id,title,body}
 })
 console.log(slug,parts.length,html.match(/class="chapter-title"/g).length,parts.filter(p=>/<script|<a |<img/.test(p)).length)
 if(!parts.length||parts.length!==html.match(/class="chapter-title"/g).length)throw Error(file)
 return {file,slug,name:['实在论','形而上学','观念论','实践','现代性'][i],label:i===4?'番外篇':'第'+'一二三四'[i]+'卷',chapters}
})
fs.writeFileSync('index.html',fs.readFileSync('template.html','utf8').replace('/*BOOKS*/',()=>JSON.stringify(books).replace(/</g,'\\u003c')))
