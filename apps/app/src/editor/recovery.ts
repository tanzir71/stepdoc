import type { Guide } from '@stepdoc/schema'
import { validDraft } from './model'
import { privatePublication } from '../publication'

/** Restore content without bringing less-redacted historical pixels back. */
export function recoverVersion(snapshot: Guide, current: Guide): Guide {
  if (snapshot.id !== current.id) throw new Error('version_identity')
  const latest = new Map(current.steps.map((step) => [step.id, step]))
  return validDraft({
    ...structuredClone(snapshot),
    id: current.id,
    uuid: current.uuid,
    version: current.version,
    createdAt: current.createdAt,
    updatedAt: current.updatedAt,
    status: 'draft',
    publish: privatePublication(current.publish),
    verification: { status: 'never-run' },
    steps: snapshot.steps.map((old) => {
      const now = latest.get(old.id)
      return {
        ...structuredClone(old),
        screenshot: now?.screenshot
          ? structuredClone(now.screenshot)
          : undefined,
        redactions: structuredClone(now?.redactions ?? old.redactions),
        edits: now ? structuredClone(now.edits) : undefined,
        click: now?.click ? structuredClone(now.click) : null,
      }
    }),
  })
}

/** Existing guide.collectionId supports named groups on every adapter. */
export function collectionName(value: string): string | null {
  return (
    value
      .trim()
      .replace(/[\s_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase() || null
  )
}
