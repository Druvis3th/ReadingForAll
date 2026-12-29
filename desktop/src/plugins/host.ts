import { pluginCall } from '../bridge'
import { NON_SOURCE_ATTR } from '../marks'
import type { Anchor } from '../study'

export interface SelectionContext {
  chapterId: string
  bookSlug: string
  bookTitle?: string
  chapterTitle?: string
  quote: string
  anchor: Anchor
  isPdf: boolean
  force?: boolean
}

export interface SelectionCardResult {
  text: string
  meta?: string
  cached?: boolean
  isLocal?: boolean
  model?: string
}

export interface PluginHostApi {
  callPlugin<T = unknown>(request: Record<string, unknown>): Promise<T>
  storageGet(pluginId: string, ns: string, key: string): Promise<string | null>
  storageSet(pluginId: string, ns: string, key: string, value: string): Promise<void>
  storageDelete(pluginId: string, ns: string, key: string): Promise<void>
}

export interface SelectionAction {
  id: string
  label: string
  title?: string
  icon?: string
  /** Returns lightweight result card content; never mutates reader DOM directly. */
  run(ctx: SelectionContext, api: PluginHostApi): Promise<SelectionCardResult | void>
}

export interface BlockDecoratorResult {
  text: string
  meta?: string
  state?: 'ready' | 'loading' | 'error'
}

export interface BlockDecorator {
  id: string
  /** Returns plain text / structured status; host wraps inside data-non-source="1". */
  render(para: {
    chapterId: string
    index: number
    hash: string
    text: string
  }): Promise<BlockDecoratorResult | null>
}

export interface TranslatorProvider {
  id: string
  name: string
  translateBatch(req: {
    items: { hash: string; text: string }[]
    sourceLang?: string
    targetLang?: string
    contextTitle?: string
    glossary?: string
    chapterId?: string
    useCache?: boolean
    force?: boolean
    signal?: AbortSignal
  }): Promise<{
    providerId: string
    model: string
    targetLang: string
    isLocal: boolean
    items: { hash: string; translated: string; cached: boolean; model?: string }[]
  }>
}

export interface ExportPayload {
  chapterId: string
  bookTitle: string
  chapterTitle: string
  text: string
}

export interface ExporterPlugin {
  id: string
  name: string
  ext: string
  exportChapter(payload: ExportPayload): Promise<string | Uint8Array>
}

export const defaultHostApi: PluginHostApi = {
  callPlugin: <T = unknown>(request: Record<string, unknown>) => pluginCall<T>(request),
  async storageGet(pluginId: string, ns: string, key: string) {
    const res = await pluginCall<{ value: string | null }>({
      op: 'plugin_storage_get',
      plugin_id: pluginId,
      ns,
      key,
    })
    return res?.value ?? null
  },
  async storageSet(pluginId: string, ns: string, key: string, value: string) {
    await pluginCall({
      op: 'plugin_storage_set',
      plugin_id: pluginId,
      ns,
      key,
      value,
    })
  },
  async storageDelete(pluginId: string, ns: string, key: string) {
    await pluginCall({
      op: 'plugin_storage_delete',
      plugin_id: pluginId,
      ns,
      key,
    })
  },
}

/**
 * Create a sanitized, annotation-isolated non-source block element.
 * All text is inserted as text nodes (zero raw HTML injection) and tagged
 * with data-non-source="1" so sourceTextWalker skips the entire subtree.
 */
export function createNonSourceBlock(
  decoratorId: string,
  paraHash: string,
  result: BlockDecoratorResult,
  onRetry?: () => void,
): HTMLElement {
  const aside = document.createElement('aside')
  aside.className = 'trBlock'
  aside.setAttribute(NON_SOURCE_ATTR, '1')
  aside.dataset.decoratorId = decoratorId
  aside.dataset.paraHash = paraHash
  aside.dataset.state = result.state || 'ready'
  updateNonSourceBlock(aside, result, onRetry)
  return aside
}

export function updateNonSourceBlock(
  aside: HTMLElement,
  result: BlockDecoratorResult,
  onRetry?: () => void,
): void {
  aside.dataset.state = result.state || 'ready'
  aside.textContent = ''
  const body = document.createElement('span')
  body.className = 'trBlockText'
  body.textContent = result.text
  aside.appendChild(body)
  if (result.state === 'error' && onRetry) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'trRetryBtn'
    btn.textContent = '重试'
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      onRetry()
    })
    aside.appendChild(btn)
  }
  if (result.meta) {
    const meta = document.createElement('small')
    meta.className = 'trBlockMeta'
    meta.textContent = result.meta
    aside.appendChild(meta)
  }
}

class PluginHost {
  private _selectionActions = new Map<string, SelectionAction>()
  private _blockDecorators = new Map<string, BlockDecorator>()
  private _translators = new Map<string, TranslatorProvider>()
  private _exporters = new Map<string, ExporterPlugin>()

  registerSelectionAction(action: SelectionAction) {
    this._selectionActions.set(action.id, action)
  }
  selectionActions(): SelectionAction[] {
    return [...this._selectionActions.values()]
  }
  getSelectionAction(id: string): SelectionAction | undefined {
    return this._selectionActions.get(id)
  }

  registerBlockDecorator(decorator: BlockDecorator) {
    this._blockDecorators.set(decorator.id, decorator)
  }
  blockDecorators(): BlockDecorator[] {
    return [...this._blockDecorators.values()]
  }

  registerTranslator(provider: TranslatorProvider) {
    this._translators.set(provider.id, provider)
  }
  translators(): TranslatorProvider[] {
    return [...this._translators.values()]
  }
  defaultTranslator(): TranslatorProvider | undefined {
    return this._translators.values().next().value
  }

  registerExporter(exporter: ExporterPlugin) {
    this._exporters.set(exporter.id, exporter)
  }
  exporters(): ExporterPlugin[] {
    return [...this._exporters.values()]
  }
}

export const pluginHost = new PluginHost()
