import type { Guide } from '@stepdoc/schema'
import type { StorageAdapter } from '@stepdoc/storage'
import {
  assertSiteRedactions,
  SITE_LIMITS,
  SiteExportError,
  type SiteGuide,
} from '@stepdoc/publish'
import { loadSiteAssets } from '@stepdoc/publish/browser-assets'
import {
  ARCHIVE_LIMITS,
  ArchiveError,
  type GuideAssets,
  type StepAssets,
} from '@stepdoc/core/export/archive'
import { ImageProcessor, imageOptions } from '../editor/images'
import { importedGuide } from '../imports'
import type { ExportFormat } from './model'
import { WORKSPACE_GUIDE_LIMIT } from '@stepdoc/schema/workspace'
import ExportWorker from './worker?worker'
import sans from '../../../../packages/ui/assets/fonts/GeistSans.woff2?url'
import mono from '../../../../packages/ui/assets/fonts/GeistMono.woff2?url'
import type {
  ExportRequest,
  ExportResult,
  ParsedBundle,
  DownloadFile,
} from './worker'

export type { ExportResult, ParsedBundle }
const fontUrls = { sans, mono }
let fontData: Promise<{ sans: string; mono: string }> | undefined
function fonts() {
  return (fontData ??= Promise.all(
    Object.values(fontUrls).map(async (url) => {
      const response = await fetch(url)
      if (!response.ok) throw new Error('font_failed')
      const data = new Uint8Array(await response.arrayBuffer())
      let binary = ''
      for (let at = 0; at < data.length; at += 8192)
        binary += String.fromCharCode(...data.subarray(at, at + 8192))
      return `data:font/woff2;base64,${btoa(binary)}`
    }),
  )
    .then(([sans, mono]) => ({ sans: sans!, mono: mono! }))
    .catch(() => {
      fontData = undefined
      throw new Error('font_failed')
    }))
}
function runWorker<T>(
  request: ExportRequest,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new ExportWorker()
    const close = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      worker.terminate()
    }
    const abort = () => {
      close()
      reject(new Error('export_cancelled'))
    }
    const timer = setTimeout(() => {
      close()
      reject(new Error('export_timeout'))
    }, 60_000)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) {
      abort()
      return
    }
    worker.onmessage = (
      event: MessageEvent<{ result?: T; error?: string }>,
    ) => {
      close()
      if (event.data.result) resolve(event.data.result)
      else if (
        event.data.error === 'redaction_open' ||
        event.data.error === 'site_limit' ||
        event.data.error === 'invalid_site'
      )
        reject(new SiteExportError(event.data.error))
      else reject(new Error('export_failed'))
    }
    worker.onerror = () => {
      close()
      reject(new Error('export_failed'))
    }
    const transfer: ArrayBuffer[] =
      request.type === 'parse' || request.type === 'parse-portable'
        ? [request.bytes.buffer as ArrayBuffer]
        : request.type === 'workspace'
          ? request.bundles.map((bytes) => bytes.buffer as ArrayBuffer)
          : request.type === 'site'
            ? request.guides.flatMap(({ assets }) =>
                Object.values(assets).map(
                  (asset) => asset.rendered.data.buffer as ArrayBuffer,
                ),
              )
            : (Object.values(request.assets).flatMap((asset) => [
                asset.rendered.data.buffer,
                ...(asset.original ? [asset.original.data.buffer] : []),
              ]) as ArrayBuffer[])
    try {
      worker.postMessage(request, [...new Set(transfer)])
    } catch {
      close()
      reject(new Error('export_failed'))
    }
  })
}
function flattenedOptions(step: Guide['steps'][number]) {
  // An imported JSON document can have only its already-flattened render. Do not
  // reapply annotations/clicks; translate any review masks into the cropped view.
  const crop = step.edits?.crop
  const x = Math.max(0, Math.floor(crop?.x ?? 0)),
    y = Math.max(0, Math.floor(crop?.y ?? 0))
  return {
    format: 'image/png' as const,
    redactions: step.redactions
      .filter((item) => item.status !== 'kept')
      .map((item) => ({
        ...item.rect,
        x: item.rect.x - x,
        y: item.rect.y - y,
      })),
  }
}
async function collectAssets(
  adapter: StorageAdapter,
  input: Guide,
  originals: boolean,
  signal?: AbortSignal,
) {
  const guide = structuredClone(input)
  if (!guide.steps.some((step) => step.screenshot)) return { guide, assets: {} }
  const processor = new ImageProcessor()
  const assets: Record<string, StepAssets> = Object.create(null)
  let bytes = 0
  const abort = () => processor.close()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    for (const step of guide.steps)
      if (step.screenshot) {
        if (signal?.aborted) throw new Error('export_cancelled')
        const hasSource = !!step.screenshot.original
        const file = await adapter.getBlob(
          step.screenshot.original ?? step.screenshot.rendered,
        )
        const capture = await processor.process(
          file,
          hasSource ? imageOptions(step) : flattenedOptions(step),
        )
        step.screenshot.width = capture.rendered.width
        step.screenshot.height = capture.rendered.height
        const rendered = {
          mime: 'image/png' as const,
          data: new Uint8Array(await capture.rendered.blob.arrayBuffer()),
        }
        const original =
          originals && hasSource
            ? {
                mime: 'image/png' as const,
                data: new Uint8Array(await capture.original.blob.arrayBuffer()),
              }
            : undefined
        bytes += rendered.data.length + (original?.data.length ?? 0)
        if (bytes > ARCHIVE_LIMITS.bytes)
          throw new ArchiveError('archive_limit')
        assets[step.id] = { rendered, ...(original ? { original } : {}) }
      }
    return { guide, assets }
  } finally {
    signal?.removeEventListener('abort', abort)
    processor.close()
  }
}
export async function prepareDownload(
  adapter: StorageAdapter,
  guide: Guide,
  formats: readonly ExportFormat[],
  signal?: AbortSignal,
): Promise<ExportResult> {
  const needsImages = formats.some(
    (format) => !['json', 'playwright'].includes(format),
  )
  const captures = needsImages
    ? await collectAssets(adapter, guide, formats.includes('bundle'), signal)
    : { guide: structuredClone(guide), assets: {} }
  const localFonts = formats.some(
    (format) => format === 'pdf' || format === 'html',
  )
    ? await fonts()
    : undefined
  return runWorker<ExportResult>(
    { type: 'build', ...captures, formats, fonts: localFonts },
    signal,
  )
}
export type SiteScope = 'guide' | 'collection' | 'library'
/** Snapshot selected current records, flatten in the client, then check the snapshot again. */
export async function prepareSite(
  adapter: StorageAdapter,
  source: Guide,
  options: {
    title: string
    baseUrl?: string
    scope: SiteScope
    selection?: readonly string[]
  },
  signal: AbortSignal,
): Promise<DownloadFile> {
  const selected = options.selection
    ? [...new Set(options.selection)].sort()
    : null
  if (selected && (!selected.length || selected.length > 50))
    throw new SiteExportError('site_limit')
  const list = async () => {
    if (selected) {
      const eligible: string[] = []
      for (const id of selected) {
        signal.throwIfAborted()
        if ((await adapter.getGuide(id)).status !== 'archived')
          eligible.push(id)
      }
      return eligible
    }
    if (options.scope === 'guide') return [source.id]
    const result: string[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      signal.throwIfAborted()
      const page = await adapter.listGuides({
        ...(options.scope === 'collection'
          ? { collection: source.collectionId ?? null }
          : {}),
        cursor,
      })
      for (const guide of page.items)
        if (guide.status !== 'archived') result.push(guide.id)
      if (
        result.length > SITE_LIMITS.guides ||
        cursors.size > SITE_LIMITS.guides
      )
        throw new SiteExportError('site_limit')
      cursor = page.nextCursor ?? undefined
      if (cursor && cursors.has(cursor))
        throw new SiteExportError('source_changed')
      if (cursor) cursors.add(cursor)
    } while (cursor)
    if (new Set(result).size !== result.length)
      throw new SiteExportError('source_changed')
    return result.sort()
  }
  const ids = await list()
  if (!ids.length) throw new SiteExportError('invalid_site')
  const records: Guide[] = []
  for (const id of ids) {
    signal.throwIfAborted()
    const guide = await adapter.getGuide(id)
    if (id === source.id && JSON.stringify(guide) !== JSON.stringify(source))
      throw new SiteExportError('source_changed')
    assertSiteRedactions(guide)
    records.push(guide)
  }
  const guides: SiteGuide[] = []
  let bytes = 0
  for (const guide of records) {
    signal.throwIfAborted()
    const item = await collectAssets(adapter, guide, false, signal)
    bytes += Object.values(item.assets).reduce(
      (total, asset) => total + asset.rendered.data.length,
      0,
    )
    if (bytes > ARCHIVE_LIMITS.bytes) throw new SiteExportError('site_limit')
    guides.push(item)
  }
  signal.throwIfAborted()
  const assets = await loadSiteAssets()
  const file = await runWorker<DownloadFile>(
    {
      type: 'site',
      guides,
      options: { title: options.title, baseUrl: options.baseUrl, assets },
    },
    signal,
  )
  if (JSON.stringify(ids) !== JSON.stringify(await list()))
    throw new SiteExportError('source_changed')
  for (const guide of records) {
    signal.throwIfAborted()
    if (
      JSON.stringify(guide) !== JSON.stringify(await adapter.getGuide(guide.id))
    )
      throw new SiteExportError('source_changed')
  }
  signal.throwIfAborted()
  return file
}
export async function parseBundle(
  file: Blob,
  signal?: AbortSignal,
): Promise<ParsedBundle> {
  if (file.size > ARCHIVE_LIMITS.bytes) throw new ArchiveError('archive_limit')
  return runWorker<ParsedBundle>(
    { type: 'parse', bytes: new Uint8Array(await file.arrayBuffer()) },
    signal,
  )
}
export async function parsePortable(file: Blob, signal?: AbortSignal) {
  if (file.size > ARCHIVE_LIMITS.bytes) throw new ArchiveError('archive_limit')
  return runWorker<{ bundle?: ParsedBundle; workspace?: ParsedBundle[] }>(
    { type: 'parse-portable', bytes: new Uint8Array(await file.arrayBuffer()) },
    signal,
  )
}

/** Latest visible guides only; fail closed if the source changes during the read. */
export async function prepareWorkspace(
  adapter: StorageAdapter,
  signal: AbortSignal,
  progress: (count: number) => void,
  selection?: readonly string[],
) {
  const selected = selection ? [...new Set(selection)].sort() : null
  if (selected && (!selected.length || selected.length > 50))
    throw new ArchiveError('archive_limit')
  const list = async () => {
    if (selected) {
      const guides: Guide[] = []
      for (const id of selected) {
        signal.throwIfAborted()
        guides.push(await adapter.getGuide(id))
      }
      return guides
    }
    const guides = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    let pages = 0
    do {
      signal.throwIfAborted()
      if (++pages > WORKSPACE_GUIDE_LIMIT + 1)
        throw new ArchiveError('archive_limit')
      const page = await adapter.listGuides({ cursor })
      guides.push(...page.items)
      if (guides.length > WORKSPACE_GUIDE_LIMIT)
        throw new ArchiveError('archive_limit')
      cursor = page.nextCursor ?? undefined
      if (cursor && cursors.has(cursor)) throw new Error('workspace_changed')
      if (cursor) cursors.add(cursor)
    } while (cursor)
    if (new Set(guides.map((guide) => guide.id)).size !== guides.length)
      throw new Error('workspace_changed')
    return guides.sort((a, b) => a.id.localeCompare(b.id))
  }
  const before = await list()
  const bundles: Uint8Array[] = []
  const versions = new Map<string, number>()
  let bytes = 0
  for (const summary of before) {
    signal.throwIfAborted()
    const guide = await adapter.getGuide(summary.id)
    const result = await prepareDownload(adapter, guide, ['bundle'], signal)
    if (!result.file) throw new Error('export_failed')
    bytes += result.file.bytes.length
    if (bytes > ARCHIVE_LIMITS.bytes) throw new ArchiveError('archive_limit')
    bundles.push(result.file.bytes)
    versions.set(guide.id, guide.version)
    progress(bundles.length)
  }
  if (JSON.stringify(before) !== JSON.stringify(await list()))
    throw new Error('workspace_changed')
  for (const [id, version] of versions) {
    signal.throwIfAborted()
    if ((await adapter.getGuide(id)).version !== version)
      throw new Error('workspace_changed')
  }
  return runWorker<DownloadFile>({ type: 'workspace', bundles }, signal)
}
export async function saveBundle(
  adapter: StorageAdapter,
  bundle: ParsedBundle,
  copy = false,
  signal?: AbortSignal,
): Promise<Guide> {
  const guide = importedGuide(bundle.guide, { copy, images: true })
  const processor = guide.steps.some((step) => step.screenshot)
    ? new ImageProcessor()
    : null
  const abort = () => processor?.close()
  signal?.addEventListener('abort', abort, { once: true })
  const check = () => {
    if (signal?.aborted) throw new Error('import_cancelled')
  }
  const prepared = new Map<
    string,
    Awaited<ReturnType<ImageProcessor['process']>>
  >()
  try {
    // Validate/decode and redact every source before creating any native record.
    for (const step of guide.steps)
      if (step.screenshot) {
        check()
        const assets = bundle.assets[step.id]!,
          source = assets.original ?? assets.rendered
        prepared.set(
          step.id,
          await processor!.process(
            new Blob([new Uint8Array(source.data)], { type: source.mime }),
            assets.original ? imageOptions(step) : flattenedOptions(step),
          ),
        )
      }
    check()
    let stored = await adapter.createGuide({
      ...guide,
      steps: guide.steps.map((step) => ({ ...step, screenshot: undefined })),
    })
    try {
      check()
      for (const step of guide.steps)
        if (step.screenshot) {
          const capture = prepared.get(step.id)!
          const original = bundle.assets[step.id]!.original
            ? (
                await adapter.putBlob(stored.id, {
                  file: capture.original.blob,
                  kind: 'original',
                  stepId: step.id,
                })
              ).key
            : null
          const rendered = (
            await adapter.putBlob(stored.id, {
              file: capture.rendered.blob,
              kind: 'rendered',
              stepId: step.id,
            })
          ).key
          check()
          stored.steps.find((item) => item.id === step.id)!.screenshot = {
            ...step.screenshot,
            original,
            rendered,
            width: capture.rendered.width,
            height: capture.rendered.height,
          }
        }
      stored = await adapter.saveGuide(stored, stored.version)
      check()
      return stored
    } catch (error) {
      await adapter.deleteGuide(stored.id).catch(() => {})
      throw error
    }
  } finally {
    signal?.removeEventListener('abort', abort)
    processor?.close()
  }
}
/** Make an independent private copy through the same client-redacted bundle path. */
export async function duplicateGuide(
  adapter: StorageAdapter,
  guide: Guide,
  signal?: AbortSignal,
): Promise<Guide> {
  const exported = await prepareDownload(adapter, guide, ['bundle'], signal)
  if (!exported.file) throw new Error('export_failed')
  const bundle = await parseBundle(
    new Blob([new Uint8Array(exported.file.bytes)], {
      type: exported.file.mime,
    }),
    signal,
  )
  const now = new Date().toISOString()
  bundle.guide = {
    ...bundle.guide,
    title: `${guide.title.slice(0, 193)} (copy)`,
    status: 'draft',
    version: 1,
    createdAt: now,
    updatedAt: now,
    publish: { isPublic: false, targets: [] },
    verification: { status: 'never-run' },
  }
  return saveBundle(adapter, bundle, true, signal)
}
export function download(file: DownloadFile) {
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(file.bytes)], { type: file.mime }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
export async function printDocument(html: string, signal?: AbortSignal) {
  const frame = document.createElement('iframe')
  frame.title = 'Printable guide'
  frame.className = 'export-print-frame'
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals')
  frame.srcdoc = html
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      frame.onload = null
    }
    const abort = () => {
      cleanup()
      frame.remove()
      reject(new Error('export_cancelled'))
    }
    const timer = setTimeout(() => {
      cleanup()
      frame.remove()
      reject(new Error('print_failed'))
    }, 30_000)
    frame.onload = () => {
      cleanup()
      resolve()
    }
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) {
      abort()
      return
    }
    document.body.append(frame)
  })
  try {
    if (signal?.aborted) return
    const doc = frame.contentDocument,
      view = frame.contentWindow
    if (!doc || !view) throw new Error('print_failed')
    await doc.fonts.ready
    await Promise.all(Array.from(doc.images, (image) => image.decode()))
    if (!signal?.aborted) {
      view.addEventListener('afterprint', () => frame.remove(), { once: true })
      view.focus()
      view.print()
    }
  } finally {
    if (frame.isConnected) setTimeout(() => frame.remove(), 60_000)
  }
}
