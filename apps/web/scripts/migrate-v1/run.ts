import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile, rm, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { guideSchema, type Rect } from '@stepdoc/schema'
import {
  migrateV1ToGuide1,
  type V1Guide,
} from '@stepdoc/schema/migrations/v1-to-guide1'
import { CaptureHttpClient } from '@stepdoc/storage/http'
import { StorageError } from '@stepdoc/storage'
import { imageClient } from './client'
import { legacySource, MAX_IMAGE } from './source'
import {
  migrationConfigSchema,
  type MigrationFailure,
  type MigrationReport,
} from './types'

const knownErrors: readonly MigrationFailure[] = [
  'source_invalid',
  'source_unavailable',
  'source_image_invalid',
  'source_image_missing',
  'source_input_rect_missing',
  'client_unavailable',
]
function failure(error: unknown): MigrationFailure {
  if (error instanceof StorageError)
    return error.code === 'conflict' ? 'target_conflict' : 'target_unavailable'
  if (
    error instanceof Error &&
    knownErrors.includes(error.message as MigrationFailure)
  )
    return error.message as MigrationFailure
  return 'source_invalid'
}
function masks(source: V1Guide, dpr: number): Rect[] {
  if (!source.steps.some((step) => step.screenshot_path || step.rendered_path))
    return []
  return source.steps
    .filter((step) => step.element_meta?.event === 'input')
    .map((step) => {
      const rect = step.element_meta?.rect
      if (!rect || rect.width <= 0 || rect.height <= 0)
        throw new Error('source_input_rect_missing')
      return {
        x: rect.x * dpr,
        y: rect.y * dpr,
        width: rect.width * dpr,
        height: rect.height * dpr,
      }
    })
}
function cropped(rects: Rect[], crop: Rect | null): Rect[] {
  if (!crop) return rects
  return rects.flatMap((r) => {
    const x = Math.max(r.x, crop.x),
      y = Math.max(r.y, crop.y)
    const right = Math.min(r.x + r.width, crop.x + crop.width)
    const bottom = Math.min(r.y + r.height, crop.y + crop.height)
    return right > x && bottom > y
      ? [{ x: x - crop.x, y: y - crop.y, width: right - x, height: bottom - y }]
      : []
  })
}
function identity(value: string) {
  const bytes = createHash('sha256')
    .update('stepdoc/node-v1-migration@1\0')
    .update(value)
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6]! & 15) | 80
  bytes[8] = (bytes[8]! & 63) | 128
  const h = bytes.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** Private operator CLI: reads v1; uses a browser client; writes only via Storage API. */
export async function migrateLegacy(
  input: unknown,
  checkOnly = false,
): Promise<MigrationReport> {
  const config = migrationConfigSchema.parse(input)
  const report: MigrationReport = {
    schema: 'stepdoc/node-v1-migration@1',
    checkOnly,
    results: [],
  }
  const source = await legacySource(config.source)
  let client: Awaited<ReturnType<typeof imageClient>> | undefined
  let target: CaptureHttpClient | undefined
  try {
    target = await CaptureHttpClient.open(config.target.server, {
      token: async () => config.target.token,
    })
    if (target.capabilities.target !== 'node-postgres')
      throw new Error('target_unavailable')
    for (const selected of config.guideIds) {
      const id = selected.toLowerCase()
      let directory: string | undefined
      try {
        const legacy = await source.guide(id)
        const fields = masks(legacy, config.source.devicePixelRatio)
        directory = await mkdtemp(join(tmpdir(), 'stepdoc-v1-migration-'))
        await chmod(directory, 0o700)
        const dimensions: Record<
          string,
          { width: number; height: number; devicePixelRatio: number }
        > = {}
        const images = new Map<string, { original: string; rendered: string }>()
        const hashes: string[] = []
        let total = 0
        for (const [index, step] of legacy.steps.entries()) {
          if (!step.screenshot_path && !step.rendered_path) continue
          const raw = await source.image(legacy, step)
          hashes.push(createHash('sha256').update(raw.bytes).digest('hex'))
          const baked = !step.screenshot_path
          const field =
            step.element_meta?.event === 'input'
              ? step.element_meta.rect
              : undefined
          const scaledField = field
            ? {
                x: field.x * config.source.devicePixelRatio,
                y: field.y * config.source.devicePixelRatio,
                width: field.width * config.source.devicePixelRatio,
                height: field.height * config.source.devicePixelRatio,
              }
            : undefined
          // v1's renderer rounded the crop origin after clipping to the source.
          const crop = step.edits.crop
            ? {
                ...step.edits.crop,
                x: Math.max(0, Math.round(step.edits.crop.x)),
                y: Math.max(0, Math.round(step.edits.crop.y)),
              }
            : null
          const redactions = baked
            ? cropped([...step.edits.blur, ...fields], crop)
            : [...step.edits.blur, ...fields]
          if (baked) {
            // Rendered-only fallback is already cropped/annotated. Keep its pixels,
            // reapply masks in cropped coordinates, and do not bake layers twice.
            step.click = null
            step.edits = { blur: redactions, crop: null, annotations: [] }
          } else step.edits.blur = redactions
          client ??= await imageClient()
          const prepared = await client
            .prepare({
              bytes: raw.bytes.toString('base64'),
              mime: raw.mime,
              requiredRect: baked
                ? scaledField
                  ? cropped([scaledField], crop)[0]
                  : undefined
                : scaledField,
              options: { redactions, edits: step.edits, click: step.click },
            })
            .catch(() => {
              throw new Error('source_image_invalid')
            })
          const files = {
            original: join(directory, `${index}-original.png`),
            rendered: join(directory, `${index}-rendered.png`),
          }
          for (const kind of ['original', 'rendered'] as const) {
            const bytes = Buffer.from(prepared[kind], 'base64')
            total += bytes.length
            if (
              !bytes.length ||
              bytes.length >
                Math.min(MAX_IMAGE, target.capabilities.maxUploadBytes) ||
              total > 512 * 1024 * 1024
            )
              throw new Error('source_image_invalid')
            // Only the browser client's masked outputs enter this private cache.
            await writeFile(files[kind], bytes, { mode: 0o600, flag: 'wx' })
          }
          images.set(step.id, files)
          dimensions[step.id] = {
            width: prepared.width,
            height: prepared.height,
            devicePixelRatio: config.source.devicePixelRatio,
          }
          step.screenshot_path = `migration/${index}-original.png`
          step.rendered_path = `migration/${index}-rendered.png`
        }
        const guide = migrateV1ToGuide1(legacy, { screenshots: dimensions })
        // A migration never recreates old publication grants/URLs automatically.
        guide.status = 'draft'
        guide.publish = { isPublic: false, targets: [] }
        guide.uuid = identity(
          JSON.stringify([guide, hashes, config.source.devicePixelRatio]),
        )
        guideSchema.parse(guide)
        if (checkOnly) {
          report.results.push({ id, status: 'checked' })
          continue
        }
        let writing = false
        const result = await target.uploadPrepared(
          guide,
          async (step) => {
            const files = images.get(step.id)
            const size = dimensions[step.id]
            if (!files || !size) throw new Error('source_image_invalid')
            return {
              ...size,
              original: new Blob(
                [new Uint8Array(await readFile(files.original))],
                {
                  type: 'image/png',
                },
              ),
              rendered: new Blob(
                [new Uint8Array(await readFile(files.rendered))],
                {
                  type: 'image/png',
                },
              ),
            }
          },
          async () => {
            writing = true
          },
        )
        if (result.guide.uuid !== guide.uuid) throw new Error('target_conflict')
        report.results.push({ id, status: writing ? 'imported' : 'preserved' })
      } catch (error) {
        report.results.push({ id, status: 'failed', code: failure(error) })
      } finally {
        if (directory) {
          // Resolve and verify this exact owned temp directory before recursion.
          const path = resolve(directory),
            base = resolve(tmpdir()) + sep
          if (
            path.startsWith(base) &&
            path.slice(base.length).startsWith('stepdoc-v1-migration-') &&
            !path.slice(base.length).includes(sep)
          )
            await rm(path, { recursive: true, force: true })
        }
      }
    }
    return report
  } finally {
    target?.close()
    try {
      await client?.close()
    } finally {
      await source.close()
    }
  }
}
