import { describe, expect, it } from 'vitest'
import { guideSchema } from '@stepdoc/schema'
import { StorageError, type StorageAdapter } from '@stepdoc/storage'
import { updateGuideSet, selectedGuides } from './bulk'

function fixture() {
  const guides = new Map(
    ['one', 'two'].map((id) => [
      id,
      guideSchema.parse({
        schema: 'stepdoc/guide@1',
        id,
        title: id,
        version: 1,
        status: 'published',
        publish: {
          isPublic: true,
          publicId: `public-${id}`,
          targets: ['link'],
        },
        verification: { status: 'passed' },
        createdAt: '2026-11-30T00:00:00Z',
        updatedAt: '2026-11-30T00:00:00Z',
        steps: [
          {
            id: 'step',
            index: 1,
            type: 'manual',
            title: 'Keep instruction',
            screenshot: {
              original: 'safe-original',
              rendered: 'safe-rendered',
              width: 10,
              height: 10,
            },
          },
        ],
      }),
    ]),
  )
  const unused = async () => {
    throw new Error('Unexpected bulk operation')
  }
  const adapter: StorageAdapter = {
    capabilities: {
      target: 'browser',
      versions: true,
      readOnly: false,
      maxUploadBytes: 1024,
    },
    getGuide: async (id) => structuredClone(guides.get(id)!),
    saveGuide: async (input, version) => {
      if (version !== guides.get(input.id)!.version)
        throw new StorageError('conflict')
      const saved = guideSchema.parse({ ...input, version: version + 1 })
      guides.set(saved.id, saved)
      return structuredClone(saved)
    },
    createGuide: unused,
    listGuides: unused,
    deleteGuide: unused,
    listVersions: unused,
    getVersion: unused,
    putBlob: unused,
    getBlob: unused,
    close() {},
  }
  return { guides, adapter }
}
describe('bulk metadata smoke', () => {
  it('retries partial changes using current records and keeps newer content/images', async () => {
    const { guides, adapter } = fixture(),
      save = adapter.saveGuide
    adapter.saveGuide = async (input, version) => {
      if (input.id === 'two') {
        guides.get('two')!.version++
        guides.get('two')!.title = 'Concurrent title'
      }
      return save(input, version)
    }
    expect(
      await updateGuideSet(adapter, ['one', 'two'], {
        kind: 'collection',
        target: 'support',
      }),
    ).toEqual({ total: 2, updated: 1, skipped: 0, pending: 1 })
    adapter.saveGuide = save
    expect(
      await updateGuideSet(adapter, ['one', 'two'], {
        kind: 'collection',
        target: 'support',
      }),
    ).toEqual({ total: 2, updated: 1, skipped: 1, pending: 0 })
    expect(guides.get('one')!.version).toBe(2)
    expect(guides.get('two')!.title).toBe('Concurrent title')
    expect(guides.get('two')!.steps[0]!.screenshot!.original).toBe(
      'safe-original',
    )
  })
  it('cancels after a confirmed archive and restores as a private draft', async () => {
    const { guides, adapter } = fixture(),
      controller = new AbortController()
    expect(
      await updateGuideSet(
        adapter,
        ['one', 'two'],
        { kind: 'archive' },
        {
          signal: controller.signal,
          progress: () => controller.abort(),
        },
      ),
    ).toEqual({ total: 2, updated: 1, skipped: 0, pending: 1 })
    expect(guides.get('one')!.status).toBe('archived')
    expect(guides.get('two')!.status).toBe('published')
    await updateGuideSet(adapter, ['one'], { kind: 'restore' })
    expect(guides.get('one')!.publish?.isPublic).toBe(false)
    expect(guides.get('one')!.status).toBe('draft')
    expect(guides.get('one')!.verification?.status).toBe('never-run')
  })
  it('bounds and deduplicates URL selection', () => {
    expect(selectedGuides('?selected=one,two,one,../bad')).toEqual([
      'one',
      'two',
    ])
    expect(
      selectedGuides(
        '?selected=' +
          Array.from({ length: 60 }, (_, i) => `guide-${i}`).join(','),
      ),
    ).toHaveLength(50)
  })
})
