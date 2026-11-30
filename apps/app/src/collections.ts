import { StorageError, type StorageAdapter } from '@stepdoc/storage'

export interface CollectionMove {
  total: number
  updated: number
  skipped: number
  pending: number
}
/** Move current members with ordinary CAS writes; never roll back newer edits. */
export async function moveCollection(
  adapter: StorageAdapter,
  source: string,
  target: string | null,
  options: {
    signal?: AbortSignal
    progress?: (result: CollectionMove) => void
  } = {},
): Promise<CollectionMove> {
  if (!source || target === source || adapter.capabilities.readOnly)
    throw new StorageError('invalid_options')
  const ids = new Set<string>(),
    cursors = new Set<string>()
  let cursor: string | undefined
  do {
    if (options.signal?.aborted) throw new StorageError('closed')
    const page = await adapter.listGuides({ collection: source, cursor })
    for (const guide of page.items) ids.add(guide.id)
    if (ids.size > 500) throw new StorageError('upload_too_large')
    cursor = page.nextCursor ?? undefined
    if (cursor && cursors.has(cursor)) throw new StorageError('corrupt_data')
    if (cursor) cursors.add(cursor)
  } while (cursor)
  const result = { total: ids.size, updated: 0, skipped: 0, pending: ids.size }
  for (const id of ids) {
    if (options.signal?.aborted) break
    try {
      const guide = await adapter.getGuide(id)
      if (options.signal?.aborted) break
      if (guide.collectionId !== source) result.skipped++
      else {
        await adapter.saveGuide(
          { ...guide, collectionId: target },
          guide.version,
        )
        result.updated++
      }
    } catch (error) {
      if (error instanceof StorageError && error.code === 'not_found')
        result.skipped++
      else if (!(error instanceof StorageError && error.code === 'conflict'))
        break
    }
    result.pending = result.total - result.updated - result.skipped
    options.progress?.({ ...result })
  }
  result.pending = result.total - result.updated - result.skipped
  return result
}
