const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const manifestPath = path.join(__dirname, 'books', 'manifest.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
const series = manifest.series || '红色经典'
const books = manifest.books.map(entry => {
  const fullPath = path.join(__dirname, entry.file)
  const bytes = fs.readFileSync(fullPath)
  if (entry.htmlSha256) {
    const actual = crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase()
    if (actual !== String(entry.htmlSha256).toUpperCase()) {
      throw Error(`Built-in volume SHA-256 mismatch for ${entry.file}`)
    }
  }
  const html = bytes.toString('utf8').replace(/\r\n?/g, '\n')
  const parts = html.slice(0, html.lastIndexOf('</section>') + 10).split(/(?=<section id="chap-)/).slice(1)
  const chapters = parts.map(body => {
    const [, id, title] = body.match(/<h1 id="([^"]+)" class="chapter-title">(.+?)<\/h1>/)
    return {id, title, body}
  })
  console.log(entry.slug, parts.length, html.match(/class="chapter-title"/g).length, parts.filter(p => /<script|<a |<img/.test(p)).length)
  if (!parts.length || parts.length !== html.match(/class="chapter-title"/g).length) throw Error(entry.file)
  return {file: entry.file, slug: entry.slug, name: entry.name, label: entry.label, chapters}
})
const rendered = fs.readFileSync(path.join(__dirname, 'template.html'), 'utf8')
  .replaceAll('/*SERIES*/', series)
  .replace('/*BOOKS*/', () => JSON.stringify(books).replace(/</g, '\\u003c'))
fs.writeFileSync(path.join(__dirname, 'index.html'), rendered)
