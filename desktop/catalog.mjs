import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {decodeHTML} from 'entities'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifestPath = path.join(root, 'books', 'manifest.json')
if (!fs.existsSync(manifestPath)) throw Error('Missing books/manifest.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
if (!Array.isArray(manifest.books) || !manifest.books.length) throw Error('Invalid books/manifest.json')

const series = manifest.series || '红色经典'
const category = manifest.category || '马克思主义与革命文献'
const books = [], bodies = {}, texts = {}

for (const [i, entry] of manifest.books.entries()) {
  const fullPath = path.join(root, entry.file)
  if (!fs.existsSync(fullPath)) throw Error('Missing built-in volume: ' + entry.file)
  const bytes = fs.readFileSync(fullPath)
  const expected = String(entry.htmlSha256 || '').trim().toUpperCase()
  if (!/^[0-9A-F]{64}$/.test(expected)) {
    throw Error(`Missing or invalid htmlSha256 for ${entry.file}`)
  }
  const actual = crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase()
  if (actual !== expected) {
    throw Error(`Built-in volume SHA-256 mismatch for ${entry.file}: expected ${expected}, got ${actual}`)
  }
  const raw = bytes.toString('utf8').replace(/\r\n?/g, '\n')
  const parts = raw.slice(0, raw.lastIndexOf('</section>') + 10).split(/(?=<section id="chap-)/).slice(1)
  if (!parts.length || parts.length !== raw.match(/class="chapter-title"/g)?.length) throw Error(entry.file)
  const chapters = parts.map(body => {
    const [, id, title] = body.match(/<h1 id="([^"]+)" class="chapter-title">(.+?)<\/h1>/)
    if (id in bodies) throw Error('Duplicate chapter ' + id)
    bodies[id] = body
    texts[id] = decodeHTML(body.replace(/<[^>]+>/g, ''))
    return {id, title}
  })
  books.push({
    slug: entry.slug,
    file: entry.file,
    chapters,
    name: entry.name,
    label: entry.label,
    author: entry.author || '',
    series,
    category,
    order: i + 1,
  })
}

const dest = path.join(root, 'desktop/src-tauri/assets')
fs.mkdirSync(dest, {recursive: true})
fs.writeFileSync(path.join(dest, 'catalog.json'), JSON.stringify([books, bodies, texts]))
console.log('Volumes:', books.length, 'Chapters:', Object.keys(bodies).length)
