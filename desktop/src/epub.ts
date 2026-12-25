import { clean } from './marks'

export type EpubEntry = { title: string; chapter: number; anchor: string; depth: number }
export type EpubInfo = { version: 1; toc: EpubEntry[]; warnings: string[]; primary: number }
type Target = [number, string]
type Files = Record<string, Uint8Array>
type Chapter = { source: string; title: string; body: string; text: string }

function target(base: string, href: string): [string, string] | undefined {
  const at = href.indexOf('#')
  const raw = at < 0 ? href : href.slice(0, at)
  if (raw.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(raw) || raw.includes('?')) return
  try {
    const path = decodeURIComponent(raw)
    const anchor = at < 0 ? '' : decodeURIComponent(href.slice(at + 1))
    if (!path) return [base, anchor]
    if (path.startsWith('/') || path.includes('\\')) return
    const segments = base.split('/').slice(0, -1)
    for (const part of path.split('/')) {
      if (part === '..') {
        if (!segments.length) return
        segments.pop()
      } else if (part && part !== '.') segments.push(part)
    }
    if (segments.length) return [segments.join('/'), anchor]
  } catch { /* Invalid URL encoding. */ }
}

const tags = new Set('h1 h2 h3 h4 h5 h6 p ul ol li em strong b i u s sup sub table tbody thead tfoot tr td th caption col colgroup pre code blockquote br hr small figure figcaption a aside dl dt dd div ruby rt rp span section article hgroup header footer img'.split(' '))
const drop = 'script,style,iframe,object,head,nav,template,noscript,form,audio,video,svg,math,select,button'
const caption = (text: string | null | undefined) => (text || '').trim().replace(/\s+/g, ' ').slice(0, 240)
const children = (node: Element, tag: string) => [...node.children].filter(e => e.localName === tag)
const first = (node: Document | Element, tag: string) => node.getElementsByTagNameNS('*', tag)[0]

export function readEpub(source: string, files: Files, decode: (bytes: Uint8Array) => string,
  image: (bytes?: Uint8Array) => string, meta: Record<string, string>, resources: Map<string,string>): { parts: Chapter[]; info: EpubInfo } {
  const xml = (path: string) => {
    const bytes = files[path]
    if (!bytes || bytes.length > 6 * 1024 * 1024) throw Error('EPUB 目录文件缺失或过大：' + path)
    const text = decode(bytes)
    if (/<!ENTITY/i.test(text)) throw Error('电子书目录 XML 内容异常')
    const doc = new DOMParser().parseFromString(text, 'application/xml')
    if (first(doc, 'parsererror')) throw Error('电子书目录 XML 内容异常：' + path)
    return doc
  }
  const packagePath = first(xml('META-INF/container.xml'), 'rootfile')?.getAttribute('full-path')
  if (!packagePath) throw Error('无效 EPUB：缺少书籍清单')
  const pkg = xml(packagePath)
  const metadata = first(pkg, 'metadata')
  const metaTags = metadata ? children(metadata, 'meta') : []
  if (metaTags.some(n => n.getAttribute('property') === 'rendition:layout' && n.textContent?.trim() === 'pre-paginated')) {
    throw Error('当前仅支持可重排 EPUB')
  }
  for (const [key, tag] of [['name', 'title'], ['author', 'creator'], ['publisher', 'publisher']]) {
    if (metadata) meta[key] ||= caption(first(metadata, tag)?.textContent).slice(0, 200)
  }
  const oldCover = metaTags.find(n => n.getAttribute('name') === 'cover')?.getAttribute('content')
  const manifest = new Map<string, { path: string; props: string[] }>()
  const textFiles = new Set<string>()
  for (const item of Array.from(first(pkg, 'manifest')?.children || [])) {
    if (item.localName !== 'item') continue
    const id = item.getAttribute('id') || ''
    if (!id || manifest.has(id)) throw Error('EPUB 资源编号缺失或重复')
    const href = item.getAttribute('href')
    const path = href && target(packagePath, href)?.[0] || ''
    const props = (item.getAttribute('properties') || '').split(/\s+/)
    manifest.set(id, { path, props })
    if (files[path] && !props.includes('nav') && ['application/xhtml+xml', 'text/html'].includes(item.getAttribute('media-type') || '')) {
      textFiles.add(path)
    }
    if (id === oldCover || props.includes('cover-image') || /(?:^|\/)cover\.[^.]+$/i.test(path)) {
      meta.cover ||= image(files[path])
    }
  }
  const warnings = new Set<string>()
  const warn = (issue: string) => { if (warnings.size < 60) warnings.add(issue) }
  const primary = new Set<string>(), auxiliary = new Set<string>()
  const readingOrder = first(pkg, 'spine')
  for (const ref of Array.from(readingOrder?.children || [])) {
    if (ref.localName !== 'itemref') continue
    const id = ref.getAttribute('idref') || ''
    const item = manifest.get(id)
    const optional = ref.getAttribute('linear') === 'no'
    if (!item?.path || !files[item.path]) {
      if (!optional) throw Error('EPUB 缺少正文文档：' + id)
      warn('缺少辅助文档：' + id)
    } else if (!item.props.includes('nav')) {
      (optional ? auxiliary : primary).add(item.path)
    }
  }
  const spine = [...new Set([...primary, ...auxiliary])]
  if (!primary.size || spine.length > 4000) {
    throw Error('EPUB 正文为空或超出章节上限')
  }
  const indices = new Map(spine.map((path, index) => [path, index]))
  const fragments: Set<string>[] = []
  const outgoing: Target[][] = []
  let used = 0
  const parts: Chapter[] = []
  for (const [index, path] of spine.entries()) {
    const anchors = new Set<string>(), links: Target[] = []
    fragments.push(anchors)
    outgoing.push(links)
    const section = document.createElement('section')
    section.className = 'chapter-section epub-content'
    const raw = document.createElement('template')
    raw.innerHTML = decode(files[path])
    const rules = new Map<string,string>()
    const sheets:string[]=[]
    for(const link of raw.content.querySelectorAll('link[rel~="stylesheet"]')){
      const dest=target(path,link.getAttribute('href')||'')
      const bytes=dest && files[dest[0]]
      if(bytes && bytes.length<=512*1024)sheets.push(decode(bytes))
      else warn(path+'：样式表缺失或无法读取')
    }
    for(const style of raw.content.querySelectorAll('style'))sheets.push(style.textContent||'')
    for(const sheet of sheets){
      for(const [,names,declarations] of sheet.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(/([^{}]+)\{([^{}]*)\}/g)){
        for(const name of names.split(',')){
          const key=name.trim()
          if(/^[\w.-]+$/.test(key))rules.set(key,((rules.get(key)||'')+';'+declarations).slice(0,1024))
        }
      }
    }
    // Extract only image references into the inert template, never render SVG markup.
    for (const svg of raw.content.querySelectorAll('svg')) {
      for (const image of svg.querySelectorAll('image')) {
        const img = raw.content.ownerDocument.createElement('img')
        img.setAttribute('src', image.getAttribute('href') || image.getAttribute('xlink:href') || '')
        svg.before(img)
      }
    }
    raw.content.querySelectorAll(drop).forEach(el => el.remove())

    function append(parent: HTMLElement, nodes: NodeListOf<ChildNode>) {
      for (const node of nodes) {
        if (node.nodeType === Node.TEXT_NODE) parent.append(node.textContent || '')
        if (!(node instanceof Element)) continue
        const tag = node.localName
        if (!tags.has(tag)) {
          append(parent, node.childNodes)
          continue
        }
        const element = document.createElement(tag)
        const selectors=[tag,...[...node.classList].flatMap(name=>['.'+name,tag+'.'+name])]
        const css=selectors.map(key=>rules.get(key)).filter(Boolean).join(';')
        const style = (css?css+';':'') + (node.hasAttribute('align') ? 'text-align:'+node.getAttribute('align')+';' : '') + (node.getAttribute('style') || '')
        if(style && tag!=='a') element.dataset.epubStyle=style.slice(0,1024)
        const id = node.getAttribute('id') || (tag === 'a' ? node.getAttribute('name') : '')
        if (id && !anchors.has(id)) {
          anchors.add(id)
          element.dataset.epubAnchor = id
        }
        if (tag === 'p') element.className = 'body-p'
        const href = tag === 'a' && node.getAttribute('href')
        if (href) {
          const dest = target(path, href)
          if (dest) {
            if (!indices.has(dest[0]) && textFiles.has(dest[0]) && spine.length < 4000) {
              indices.set(dest[0], spine.length)
              spine.push(dest[0])
            }
            const chapter = indices.get(dest[0])
            if (chapter === undefined) warn(path + '：有书内链接指向未导入的文档')
            else {
              const link: Target = [chapter, dest[1]]
              element.dataset.epubPending = String(links.length)
              links.push(link)
            }
          }
        }
        if (tag === 'img') {
          const dest = target(path, node.getAttribute('src') || '')
          const key = dest?.[0] || ''
          const data = resources.get(key) || image(files[key])
          if (!data || !resources.has(key) && used + data.length > 20 * 1024 * 1024) {
            warn(path + '：图片无法显示或超出大小限制')
            if (element.dataset.epubAnchor) {
              const placeholder = document.createElement('span')
              placeholder.dataset.epubAnchor = element.dataset.epubAnchor
              parent.append(placeholder)
            }
            continue
          }
          if (!resources.has(key)) used += data.length
          resources.set(key, data)
          element.dataset.epubImage = encodeURIComponent(key)
          element.setAttribute('alt', node.getAttribute('alt') || '')
          element.setAttribute('loading', 'lazy')
        }
        if (tag === 'td' || tag === 'th') {
          for (const key of ['colspan', 'rowspan']) {
            const value = node.getAttribute(key)
            if (value && /^[1-9][0-9]{0,2}$/.test(value)) element.setAttribute(key, value)
          }
        }
        append(element, node.childNodes)
        parent.append(element)
        if (['p', 'li', 'tr', 'div'].includes(tag)) parent.append('\n')
      }
    }

    append(section, raw.content.childNodes)
    if (!section.textContent?.trim() && !section.querySelector('img')) {
      if (index < primary.size) throw Error('EPUB 正文文档为空或无法识别：' + path)
      warn(path + '：辅助文档没有可显示内容')
    }
    parts.push({
      title: caption(section.querySelector('h1,h2,h3')?.textContent) || path.split('/').at(-1)!.replace(/\.[^.]+$/, ''),
      text: section.textContent || '', body: clean(section.outerHTML), source: source + '!' + path,
    })
  }
  for (const [index, links] of outgoing.entries()) {
    parts[index].body = parts[index].body.replace(/(<a(?: data-epub-anchor="[^"]*")?) data-epub-pending="(\d+)"/g, (_, prefix: string, id: string) => {
      const [chapter, anchor] = links[Number(id)]
      if (anchor && !fragments[chapter].has(anchor)) {
        warn(spine[index] + '：有脚注或链接无法定位到原文')
        return prefix
      }
      const serialized = JSON.stringify([chapter, anchor]).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
      return prefix + ' href="#" data-epub-link="' + serialized + '"'
    })
  }
  function entry(path: string, href: string, title: string, depth: number): EpubEntry | undefined {
    const dest = target(path, href)
    if (!title || !dest) return
    const chapter = indices.get(dest[0])
    if (chapter === undefined || (dest[1] && !fragments[chapter].has(dest[1]))) {
      warn('目录项无法定位：' + title.slice(0, 120))
      return
    }
    return { title, chapter, anchor: dest[1], depth: Math.min(depth, 12) }
  }
  let toc: EpubEntry[] = []
  const ncx = manifest.get(readingOrder?.getAttribute('toc') || '')?.path
  const priority = (m: { path: string; props: string[] }) => m.props.includes('nav') ? 0 : m.path === ncx ? 1 : 2
  const candidates = [...manifest.values()]
    .filter(m => m.path && (priority(m) < 2 || /\.ncx$/i.test(m.path)))
    .sort((a, b) => priority(a) - priority(b))
  for (const { path, props } of candidates) {
    try {
      const doc = xml(path)
      const entries: EpubEntry[] = []
      function walk(node: Element, depth: number, ncx: boolean) {
        for (const item of children(node, ncx ? 'navPoint' : 'li')) {
          const link = children(item, ncx ? 'content' : 'a')[0]
          const label = ncx ? first(item, 'navLabel')?.textContent : link?.textContent
          const found = link && entry(path, link.getAttribute(ncx ? 'src' : 'href') || '', caption(label), depth)
          if (found) entries.push(found)
          for (const child of ncx ? [item] : [...children(item, 'ol'), ...children(item, 'ul')]) walk(child, depth + 1, ncx)
        }
      }
      if (props.includes('nav')) {
        const navs = [...doc.getElementsByTagNameNS('*', 'nav')]
        const nav = navs.find(n => n.getAttributeNS('http://www.idpf.org/2007/ops', 'type')?.split(/\s+/).includes('toc') || n.getAttribute('role') === 'doc-toc') || navs[0]
        if (nav) for (const list of [...children(nav, 'ol'), ...children(nav, 'ul')]) walk(list, 0, false)
      } else {
        const navMap = first(doc, 'navMap')
        if (navMap) walk(navMap, 0, true)
      }
      if (entries.length) {
        toc = entries.slice(0, 16000)
        break
      }
    } catch { warn('无法读取原书目录：' + path) }
  }
  if (!toc.length) toc = parts.slice(0, primary.size).map(({ title }, chapter) => ({ title, chapter, anchor: '', depth: 0 }))
  return { parts, info: { version: 1, toc, warnings: [...warnings], primary: primary.size } }
}
