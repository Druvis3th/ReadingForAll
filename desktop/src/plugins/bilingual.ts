import { isNonSourceNode, NON_SOURCE_ATTR, sourceTextOf } from '../marks'
import { createNonSourceBlock, updateNonSourceBlock } from './host'
import {
  getCachedTranslations,
  getTranslationConfig,
  normalizeParaText,
  sha256Hex,
  translateBatchViaBackend,
} from './translator'

export type BilingualMode = 'source' | 'bilingual' | 'translation'

export interface TranslatableBlock {
  el: HTMLElement
  index: number
  text: string
  hash: string
}

const BLOCK_SELECTOR = 'p, li, blockquote, h1, h2, h3, h4, h5, h6, figcaption, td, th'
const MAX_BATCH_BLOCKS = 6
const MAX_CONCURRENCY = 2
const CHILD_HOST_TAGS = new Set(['LI', 'TD', 'TH'])

export async function extractTranslatableBlocks(
  root: HTMLElement,
): Promise<TranslatableBlock[]> {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR))
  const blocks: TranslatableBlock[] = []
  let idx = 0
  for (const el of candidates) {
    if (isNonSourceNode(el)) continue
    // Only translate leaf semantic blocks so <blockquote><p> or <li><p> are not duplicated.
    if (el.querySelector(BLOCK_SELECTOR)) continue
    const text = normalizeParaText(sourceTextOf(el))
    if (!text || !/[\p{L}\p{N}]/u.test(text) || /^\d+$/.test(text)) continue
    el.dataset.paraIdx = String(idx)
    const hash = await sha256Hex(text)
    blocks.push({ el, index: idx, text, hash })
    idx++
  }
  return blocks
}

function attachAside(host: HTMLElement, aside: HTMLElement): void {
  if (CHILD_HOST_TAGS.has(host.tagName)) {
    host.appendChild(aside)
  } else {
    host.insertAdjacentElement('afterend', aside)
  }
}

export class BilingualController {
  private ticket = 0
  private observer: IntersectionObserver | null = null
  private flushTimer = 0
  private activeRequests = 0
  private pendingQueue: TranslatableBlock[] = []
  private queuedHashes = new Set<string>()
  private blocksByHash = new Map<string, TranslatableBlock[]>()
  private asideByBlock = new WeakMap<HTMLElement, HTMLElement>()
  private paneEl: HTMLElement | null = null
  private articleEl: HTMLElement | null = null
  private chapterId = ''
  private bookTitle = ''
  private mode: BilingualMode = 'source'
  private batchChars = 1500
  private mounted = false

  private clearAsync(): void {
    this.ticket++
    if (this.observer) {
      this.observer.disconnect()
      this.observer = null
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = 0
    }
    this.pendingQueue = []
    this.queuedHashes.clear()
    this.activeRequests = 0
  }

  private removeBlocks(root: HTMLElement | null): void {
    if (!root) return
    for (const el of root.querySelectorAll(`[${NON_SOURCE_ATTR}="1"]`)) {
      el.remove()
    }
    delete root.dataset.bilingualMode
  }

  /** Stop observer & pending fetches without wiping mode state (used before repaint). */
  detach(): void {
    this.clearAsync()
    this.mounted = false
  }

  destroy(): void {
    this.clearAsync()
    this.removeBlocks(this.articleEl)
    this.blocksByHash.clear()
    this.paneEl = null
    this.articleEl = null
    this.chapterId = ''
    this.bookTitle = ''
    this.mode = 'source'
    this.mounted = false
  }

  setMode(
    paneEl: HTMLElement | null,
    articleEl: HTMLElement | null,
    chapterId: string,
    mode: BilingualMode,
    bookTitle: string,
  ): void {
    if (mode === 'source') {
      this.clearAsync()
      this.removeBlocks(articleEl || this.articleEl)
      this.mode = 'source'
      this.mounted = false
      return
    }
    if (
      this.mounted &&
      this.articleEl === articleEl &&
      this.chapterId === chapterId &&
      articleEl
    ) {
      this.mode = mode
      articleEl.dataset.bilingualMode = mode
      return
    }
    if (paneEl && articleEl && chapterId) {
      void this.mount(paneEl, articleEl, chapterId, mode, bookTitle)
    }
  }

  async mount(
    paneEl: HTMLElement,
    articleEl: HTMLElement,
    chapterId: string,
    mode: BilingualMode,
    bookTitle: string,
  ): Promise<void> {
    this.clearAsync()
    this.paneEl = paneEl
    this.articleEl = articleEl
    this.chapterId = chapterId
    this.bookTitle = bookTitle
    this.mode = mode

    if (mode === 'source') {
      this.removeBlocks(articleEl)
      this.mounted = false
      return
    }

    const seq = this.ticket
    this.removeBlocks(articleEl)
    articleEl.dataset.bilingualMode = mode
    this.mounted = true

    const [cfgRes, blocks] = await Promise.all([
      getTranslationConfig().catch(() => null),
      extractTranslatableBlocks(articleEl),
    ])
    if (seq !== this.ticket || !articleEl.isConnected) return
    if (cfgRes?.config?.batch_chars) {
      this.batchChars = Math.max(300, Math.min(6000, cfgRes.config.batch_chars))
    }

    this.blocksByHash.clear()
    for (const block of blocks) {
      const list = this.blocksByHash.get(block.hash) || []
      list.push(block)
      this.blocksByHash.set(block.hash, list)
    }
    const uniqueHashes = [...this.blocksByHash.keys()]
    if (!uniqueHashes.length) return

    // 1. Hydrate every cached paragraph immediately (works 100% offline).
    let hits: Record<string, string> = {}
    try {
      const cached = await getCachedTranslations(chapterId, uniqueHashes)
      hits = cached.hits || {}
    } catch {
      hits = {}
    }
    if (seq !== this.ticket || !articleEl.isConnected) return

    const uncached: TranslatableBlock[] = []
    for (const block of blocks) {
      const hit = hits[block.hash]
      if (hit) {
        this.renderBlock(block, { text: hit, state: 'ready' }, seq)
      } else {
        uncached.push(block)
      }
    }
    if (!uncached.length) return

    // 2. Lazily observe uncached blocks entering viewport (+400px margin).
    const blockByEl = new WeakMap<Element, TranslatableBlock>()
    for (const b of uncached) blockByEl.set(b.el, b)

    const obs = new IntersectionObserver(
      (entries) => {
        if (seq !== this.ticket || !articleEl.isConnected) return
        let added = false
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const block = blockByEl.get(entry.target)
          obs.unobserve(entry.target)
          if (!block) continue
          if (this.queuedHashes.has(block.hash)) continue
          this.queuedHashes.add(block.hash)
          for (const twin of this.blocksByHash.get(block.hash) || [block]) {
            this.renderBlock(twin, { text: '正在翻译…', state: 'loading' }, seq)
          }
          this.pendingQueue.push(block)
          added = true
        }
        if (added) this.scheduleFlush(seq)
      },
      { root: paneEl, rootMargin: '400px 0px' },
    )
    this.observer = obs
    for (const b of uncached) obs.observe(b.el)
  }

  private renderBlock(
    block: TranslatableBlock,
    result: { text: string; state: 'ready' | 'loading' | 'error'; meta?: string },
    seq: number,
  ): void {
    if (seq !== this.ticket || !block.el.isConnected) return
    const onRetry =
      result.state === 'error'
        ? () => {
            void this.retryBlock(block, seq)
          }
        : undefined
    const existing = this.asideByBlock.get(block.el)
    if (existing && existing.isConnected) {
      updateNonSourceBlock(existing, result, onRetry)
      return
    }
    const aside = createNonSourceBlock('bilingual-translator', block.hash, result, onRetry)
    attachAside(block.el, aside)
    this.asideByBlock.set(block.el, aside)
  }

  private scheduleFlush(seq: number): void {
    if (this.flushTimer) return
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = 0
      this.pumpQueue(seq)
    }, 40)
  }

  private pumpQueue(seq: number): void {
    if (seq !== this.ticket || !this.articleEl?.isConnected) return
    while (this.activeRequests < MAX_CONCURRENCY && this.pendingQueue.length > 0) {
      const batch: TranslatableBlock[] = []
      let chars = 0
      while (this.pendingQueue.length > 0 && batch.length < MAX_BATCH_BLOCKS) {
        const next = this.pendingQueue[0]
        if (batch.length > 0 && chars + next.text.length > this.batchChars) break
        batch.push(this.pendingQueue.shift()!)
        chars += next.text.length
      }
      if (!batch.length) break
      this.activeRequests++
      void this.runBatch(batch, seq, false).finally(() => {
        if (seq === this.ticket) {
          this.activeRequests = Math.max(0, this.activeRequests - 1)
          this.pumpQueue(seq)
        }
      })
    }
  }

  private async runBatch(
    batch: TranslatableBlock[],
    seq: number,
    force: boolean,
  ): Promise<void> {
    try {
      const res = await translateBatchViaBackend({
        items: batch.map((b) => ({ hash: b.hash, text: b.text })),
        chapterId: this.chapterId,
        contextTitle: this.bookTitle,
        useCache: true,
        force,
      })
      if (seq !== this.ticket || !this.articleEl?.isConnected) return
      const byHash = new Map(res.items.map((it) => [it.hash, it.translated]))
      for (const b of batch) {
        const tr = byHash.get(b.hash)
        const twins = this.blocksByHash.get(b.hash) || [b]
        if (tr) {
          for (const twin of twins) {
            this.renderBlock(twin, { text: tr, state: 'ready' }, seq)
          }
        } else {
          for (const twin of twins) {
            this.renderBlock(twin, { text: '未返回该段译文', state: 'error' }, seq)
          }
        }
      }
    } catch (e) {
      if (seq !== this.ticket || !this.articleEl?.isConnected) return
      const msg = e instanceof Error ? e.message : String(e)
      for (const b of batch) {
        for (const twin of this.blocksByHash.get(b.hash) || [b]) {
          this.renderBlock(twin, { text: '翻译失败：' + msg, state: 'error' }, seq)
        }
      }
    }
  }

  private async retryBlock(block: TranslatableBlock, seq: number): Promise<void> {
    if (seq !== this.ticket || !this.articleEl?.isConnected) return
    for (const twin of this.blocksByHash.get(block.hash) || [block]) {
      this.renderBlock(twin, { text: '正在重试翻译…', state: 'loading' }, seq)
    }
    await this.runBatch([block], seq, true)
  }
}
