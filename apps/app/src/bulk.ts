import { StorageError, type StorageAdapter } from '@stepdoc/storage'
import { privatePublication } from './publication'

export type BulkAction =
  | { kind: 'collection'; target: string | null }
  | { kind: 'archive' | 'restore' }
export interface BulkResult {
  total: number
  updated: number
  skipped: number
  pending: number
}
export function selectedGuides(search: string): string[] {
  return [
    ...new Set((new URLSearchParams(search).get('selected') ?? '').split(',')),
  ]
    .filter((id) => /^[a-z0-9][a-z0-9-]{2,80}$/.test(id))
    .slice(0, 50)
}
/** Metadata-only, per-record optimistic saves. Never retry a stale payload. */
export async function updateGuideSet(
  adapter: StorageAdapter,
  ids: readonly string[],
  action: BulkAction,
  options: {
    signal?: AbortSignal
    progress?: (result: BulkResult) => void
  } = {},
): Promise<BulkResult> {
  const unique = [...new Set(ids)]
  if (!unique.length || unique.length > 50 || adapter.capabilities.readOnly)
    throw new StorageError('invalid_options')
  const result = {
    total: unique.length,
    updated: 0,
    skipped: 0,
    pending: unique.length,
  }
  for (const id of unique) {
    if (options.signal?.aborted) break
    try {
      const guide = await adapter.getGuide(id)
      if (options.signal?.aborted) break
      if (action.kind === 'collection') {
        if ((guide.collectionId ?? null) === action.target) {
          result.skipped++
          continue
        }
        guide.collectionId = action.target
      } else {
        const status = action.kind === 'archive' ? 'archived' : 'draft'
        if (
          guide.status === status &&
          !guide.publish?.isPublic &&
          !guide.publish?.targets.length
        ) {
          result.skipped++
          continue
        }
        guide.status = status
        guide.publish = privatePublication(guide.publish)
        guide.verification = { status: 'never-run' }
      }
      await adapter.saveGuide(guide, guide.version)
      result.updated++
    } catch (error) {
      if (error instanceof StorageError && error.code === 'not_found')
        result.skipped++
      else if (!(error instanceof StorageError && error.code === 'conflict'))
        break
    } finally {
      result.pending = result.total - result.updated - result.skipped
      options.progress?.({ ...result })
    }
  }
  return result
}
