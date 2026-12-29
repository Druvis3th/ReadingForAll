import { pluginCall } from '../bridge'
import { pluginHost, type SelectionContext, type TranslatorProvider } from './host'

export interface TranslationConfig {
  provider_id: string
  base_url: string
  model: string
  target_lang: string
  system_prompt: string
  batch_chars: number
  timeout_ms: number
}

export interface TranslationConfigResponse {
  config: TranslationConfig
  has_api_key: boolean
  is_local: boolean
}

export interface TranslationCacheStats {
  total_entries: number
  chapters: number
  bytes: number
}

export interface TranslateBatchBackendResponse {
  provider_id: string
  model: string
  target_lang: string
  is_local: boolean
  items: { hash: string; translated: string; cached: boolean; model?: string }[]
}

export const TARGET_LANGUAGES = [
  { value: 'zh-CN', label: '简体中文 (zh-CN)' },
  { value: 'zh-TW', label: '繁體中文 (zh-TW)' },
  { value: 'en', label: 'English (en)' },
  { value: 'ja', label: '日本語 (ja)' },
  { value: 'de', label: 'Deutsch (de)' },
  { value: 'fr', label: 'Français (fr)' },
  { value: 'ru', label: 'Русский (ru)' },
] as const

export function normalizeParaText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function isLocalEndpoint(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim())
    const host = u.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
  } catch {
    return false
  }
}

export function getTranslationConfig(): Promise<TranslationConfigResponse> {
  return pluginCall<TranslationConfigResponse>({ op: 'translate_config_get' })
}

export function saveTranslationConfig(
  patch: Partial<TranslationConfig> & { api_key?: string; clear_api_key?: boolean },
): Promise<TranslationConfigResponse> {
  return pluginCall<TranslationConfigResponse>({
    op: 'translate_config_set',
    ...patch,
  })
}

export function getTranslationCacheStats(): Promise<TranslationCacheStats> {
  return pluginCall<TranslationCacheStats>({ op: 'translate_cache_stats' })
}

export function clearTranslationCache(
  filter?: { book_slug?: string; chapter_id?: string; chapter_ids?: string[] },
): Promise<{ deleted: number }> {
  return pluginCall<{ deleted: number }>({
    op: 'translate_cache_clear',
    ...(filter || {}),
  })
}

export function getCachedTranslations(
  chapterId: string,
  hashes: string[],
  opts?: { targetLang?: string; providerId?: string; model?: string },
): Promise<{
  provider_id: string
  model: string
  target_lang: string
  hits: Record<string, string>
}> {
  return pluginCall({
    op: 'translate_cache_get',
    chapter_id: chapterId,
    hashes,
    ...(opts?.targetLang ? { target_lang: opts.targetLang } : {}),
    ...(opts?.providerId ? { provider_id: opts.providerId } : {}),
    ...(opts?.model ? { model: opts.model } : {}),
  })
}

export async function translateBatchViaBackend(req: {
  items: { hash: string; text: string }[]
  sourceLang?: string
  targetLang?: string
  contextTitle?: string
  glossary?: string
  chapterId?: string
  useCache?: boolean
  force?: boolean
}): Promise<{
  providerId: string
  model: string
  targetLang: string
  isLocal: boolean
  items: { hash: string; translated: string; cached: boolean; model?: string }[]
}> {
  const res = await pluginCall<TranslateBatchBackendResponse>({
    op: 'translate_batch',
    items: req.items,
    source_lang: req.sourceLang || 'auto',
    target_lang: req.targetLang || '',
    context_title: req.contextTitle || '',
    glossary: req.glossary || '',
    chapter_id: req.chapterId || '',
    use_cache: req.useCache !== false,
    force: !!req.force,
  })
  return {
    providerId: res.provider_id,
    model: res.model,
    targetLang: res.target_lang,
    isLocal: res.is_local,
    items: res.items,
  }
}

let registered = false

export function registerBuiltinTranslator(): void {
  if (registered) return
  registered = true

  const provider: TranslatorProvider = {
    id: 'openai-compat',
    name: 'OpenAI 兼容 / 本地模型',
    translateBatch: (req) => translateBatchViaBackend(req),
  }
  pluginHost.registerTranslator(provider)

  pluginHost.registerSelectionAction({
    id: 'translate-selection',
    label: '翻译',
    title: '翻译选中原文',
    async run(ctx: SelectionContext) {
      const normalized = normalizeParaText(ctx.quote)
      if (!normalized) return
      const hash = await sha256Hex('sel:' + normalized)
      const res = await provider.translateBatch({
        items: [{ hash, text: normalized }],
        chapterId: ctx.chapterId,
        contextTitle: [ctx.bookTitle, ctx.chapterTitle].filter(Boolean).join(' · '),
        useCache: true,
        force: !!ctx.force,
      })
      const item = res.items[0]
      if (!item?.translated) throw Error('未收到有效译文')
      const origin = res.isLocal ? '本机离线' : '云端接口'
      const meta = [res.model, origin, item.cached ? '已缓存' : '实时译文'].filter(Boolean).join(' · ')
      return {
        text: item.translated,
        meta,
        cached: item.cached,
        isLocal: res.isLocal,
        model: res.model,
      }
    },
  })
}
