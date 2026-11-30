import { describe, expect, it } from 'vitest'
import { guideSchema } from '@stepdoc/schema'
import { StorageError, type StorageAdapter } from '@stepdoc/storage'
import { moveCollection } from './collections'

function fixture() {
  const guides = new Map(
    ['one', 'two', 'three'].map((id) => [
      id,
      guideSchema.parse({
        schema: 'stepdoc/guide@1',
        id,
        title: id,
        collectionId: 'old',
        version: 1,
        createdAt: '2026-11-30T00:00:00Z',
        updatedAt: '2026-11-30T00:00:00Z',
        steps: [
          { id: 'step', index: 1, type: 'manual', title: 'Keep this content' },
        ],
      }),
    ]),
  )
  const unused = async () => {
    throw new Error('Unexpected collection operation')
  }
  const adapter: StorageAdapter = {
    capabilities: {
      target: 'browser',
      versions: true,
      readOnly: false,
      maxUploadBytes: 1024,
    },
    listGuides: async (query) => ({
      items: [...guides.values()]
        .filter((g) => g.collectionId === query?.collection)
        .map((g) => ({
          id: g.id,
          title: g.title,
          status: g.status,
          stepCount: 1,
          openRedactions: 0,
          verification: 'never-run',
          collectionId: g.collectionId ?? null,
          thumb: null,
          updatedAt: g.updatedAt,
        })),
      nextCursor: null,
    }),
    getGuide: async (id) => structuredClone(guides.get(id)!),
    saveGuide: async (input, version) => {
      if (version !== guides.get(input.id)!.version)
        throw new StorageError('conflict')
      const saved = guideSchema.parse({ ...input, version: version + 1 })
      guides.set(saved.id, structuredClone(saved))
      return saved
    },
    createGuide: unused,
    deleteGuide: unused,
    listVersions: unused,
    getVersion: unused,
    putBlob: unused,
    getBlob: unused,
    close() {},
  }
  return { guides, adapter }
}
describe('collection management smoke', () => {
  it('cancels between writes while keeping the completed move', async () => {
    const { guides, adapter } = fixture(),
      controller = new AbortController()
    const result = await moveCollection(adapter, 'old', 'new', {
      signal: controller.signal,
      progress: () => controller.abort(),
    })
    expect(result).toEqual({ total: 3, updated: 1, skipped: 0, pending: 2 })
    expect(guides.get('one')!.collectionId).toBe('new')
    expect(guides.get('two')!.collectionId).toBe('old')
  })
  it('keeps concurrent edits and completed moves; retry moves only remaining members', async () => {
    const { guides, adapter } = fixture(),
      save = adapter.saveGuide
    adapter.saveGuide = async (input, version) => {
      if (input.id === 'two') {
        guides.get('two')!.version++
        guides.get('two')!.title = 'Concurrent edit'
      }
      return save(input, version)
    }
    expect(await moveCollection(adapter, 'old', 'new')).toEqual({
      total: 3,
      updated: 2,
      skipped: 0,
      pending: 1,
    })
    expect(guides.get('two')!.title).toBe('Concurrent edit')
    expect(guides.get('two')!.collectionId).toBe('old')
    adapter.saveGuide = save
    expect(await moveCollection(adapter, 'old', 'new')).toEqual({
      total: 1,
      updated: 1,
      skipped: 0,
      pending: 0,
    })
    expect(guides.get('one')!.version).toBe(2)
    expect(guides.get('two')!.version).toBe(3)
    expect(guides.get('two')!.steps[0]!.title).toBe('Keep this content')
  })
  it('stops on a connection failure and reports unsaved members without rolling back', async () => {
    const { guides, adapter } = fixture(),
      save = adapter.saveGuide
    adapter.saveGuide = async (input, version) => {
      if (input.id === 'two') throw new StorageError('storage_unavailable')
      return save(input, version)
    }
    expect(await moveCollection(adapter, 'old', null)).toEqual({
      total: 3,
      updated: 1,
      skipped: 0,
      pending: 2,
    })
    expect(guides.get('one')!.collectionId).toBe(null)
    expect(guides.get('three')!.collectionId).toBe('old')
    adapter.saveGuide = save
    expect((await moveCollection(adapter, 'old', null)).updated).toBe(2)
  })
})
