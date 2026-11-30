import { guideSchema, type GuideInput } from '@stepdoc/schema'
import { newId } from './model'

/** Imported records do not inherit publication or verification in this workspace. */
export function importedGuide(
  input: GuideInput,
  { copy = false, images = false }: { copy?: boolean; images?: boolean } = {},
) {
  const guide = guideSchema.parse(input)
  guide.status = 'draft'
  guide.version = 1
  guide.publish = { publicId: null, isPublic: false, targets: [] }
  guide.verification = { status: 'never-run' }
  if (copy) {
    guide.id = newId(guide.title)
    guide.uuid = crypto.randomUUID()
    guide.createdAt = guide.updatedAt = new Date().toISOString()
  }
  // JSON carries no image payload. Never borrow blob keys from another guide.
  if (!images) for (const step of guide.steps) step.screenshot = undefined
  return guide
}
