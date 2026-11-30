import { describe, expect, it } from 'vitest'
import { guideSchema, type Guide } from '@stepdoc/schema'
import { StorageError, type StorageAdapter } from '@stepdoc/storage'
import { recoverVersion, collectionName } from './recovery'
import { EditorController } from './controller'

const document = () =>
  guideSchema.parse({
    schema: 'stepdoc/guide@1',
    id: 'recover-guide',
    uuid: '11111111-1111-4111-8111-111111111111',
    title: 'Old title',
    version: 1,
    createdAt: '2026-11-30T00:00:00Z',
    updatedAt: '2026-11-30T00:00:00Z',
    steps: [
      {
        id: 'one',
        index: 1,
        type: 'manual',
        title: 'Old instruction',
        screenshot: {
          original: 'old-original',
          rendered: 'old-rendered',
          width: 10,
          height: 10,
        },
      },
      {
        id: 'deleted',
        index: 2,
        type: 'manual',
        title: 'Deleted instruction',
        screenshot: {
          original: 'deleted-old-original',
          rendered: 'deleted-old-rendered',
          width: 10,
          height: 10,
        },
      },
    ],
  })
function store() {
  const old = document()
  let saved: Guide = {
    ...document(),
    title: 'Current title',
    version: 4,
    status: 'published',
    publish: { isPublic: true, targets: ['link'], publicId: 'public' },
    steps: [document().steps[0]!],
  }
  saved.steps[0]!.screenshot = {
    original: 'safe-current-original',
    rendered: 'safe-current-rendered',
    width: 8,
    height: 8,
    devicePixelRatio: 1,
  }
  saved.steps[0]!.redactions = [
    {
      kind: 'field',
      source: 'manual',
      status: 'applied',
      rect: { x: 0, y: 0, width: 4, height: 4 },
    },
  ]
  saved = guideSchema.parse(saved)
  const unused = async () => {
    throw new Error('Unexpected recovery smoke operation')
  }
  const adapter: StorageAdapter = {
    capabilities: {
      target: 'browser',
      versions: true,
      readOnly: false,
      maxUploadBytes: 1024,
    },
    getVersion: async () => structuredClone(old),
    getGuide: async () => structuredClone(saved),
    listGuides: unused,
    createGuide: unused,
    deleteGuide: unused,
    listVersions: unused,
    putBlob: unused,
    getBlob: unused,
    close() {},
    saveGuide: async (input, version) => {
      const draft = guideSchema.parse(input)
      if (version !== saved.version) throw new StorageError('conflict')
      saved = { ...structuredClone(draft), version: version + 1 }
      return structuredClone(saved)
    },
  }
  return {
    adapter,
    old,
    current: () => saved,
    change: () => {
      saved.version++
    },
  }
}
describe('release recovery smoke', () => {
  it('restores content as a private new version while keeping current protected sources and removing deleted-step pixels', async () => {
    const s = store(),
      current = structuredClone(s.current())
    const controller = new EditorController(s.adapter, current)
    expect(await controller.restoreVersion(1)).toBe('restored')
    const restored = s.current()
    expect(restored.title).toBe('Old title')
    expect(restored.version).toBe(5)
    expect(restored.uuid).toBe(current.uuid)
    expect(restored.status).toBe('draft')
    expect(restored.publish?.isPublic).toBe(false)
    expect(restored.verification?.status).toBe('never-run')
    expect(restored.steps[0]!.screenshot).toEqual(current.steps[0]!.screenshot)
    expect(restored.steps[0]!.redactions).toEqual(current.steps[0]!.redactions)
    expect(restored.steps[1]!.screenshot).toBeUndefined()
    expect(JSON.stringify(restored)).not.toContain('old-original')
    expect(controller.snapshot().canUndo).toBe(true)
  })
  it('keeps edits made while an older version is loading', async () => {
    const s = store(),
      controller = new EditorController(s.adapter, s.current())
    let complete!: (guide: Guide) => void
    s.adapter.getVersion = () =>
      new Promise((done) => {
        complete = done
      })
    const pending = controller.restoreVersion(1)
    await Promise.resolve()
    await Promise.resolve()
    controller.edit((guide) => {
      guide.title = 'New local edit'
    })
    complete(s.old)
    expect(await pending).toBe('changed')
    expect(controller.snapshot().guide.title).toBe('New local edit')
    expect(s.current().version).toBe(4)
  })
  it('uses optimistic writes so a concurrent server version survives', async () => {
    const s = store(),
      controller = new EditorController(s.adapter, s.current())
    const read = s.adapter.getVersion
    s.adapter.getVersion = async (...args) => {
      s.change()
      return read(...args)
    }
    expect(await controller.restoreVersion(1)).toBe('failed')
    expect(controller.snapshot().error).toBe('conflict')
    expect(s.current().title).toBe('Current title')
    expect(s.current().version).toBe(5)
  })
  it('normalizes group names and rejects another guide snapshot', () => {
    expect(collectionName('  Customer   Support ')).toBe('customer-support')
    expect(collectionName('  ')).toBe(null)
    const current = document()
    expect(() =>
      recoverVersion({ ...current, id: 'other-guide' }, current),
    ).toThrow('version_identity')
  })
})
