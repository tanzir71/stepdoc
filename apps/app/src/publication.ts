import type { Guide } from '@stepdoc/schema'

/** Preserve already-private metadata exactly: server PUTs cannot change publication. */
export function privatePublication(
  publish: Guide['publish'],
): Guide['publish'] {
  if (!publish?.isPublic && !publish?.targets.length)
    return structuredClone(publish)
  return { publicId: null, isPublic: false, targets: [] }
}
