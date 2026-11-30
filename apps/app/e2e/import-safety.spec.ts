import { test, expect } from '@playwright/test'
import { prepare, hook } from './helpers'
import { storedGuide } from './editor-helpers'

test('import smoke: published JSON becomes a private unverified draft without foreign image references', async ({
  page,
}) => {
  await prepare(page, false)
  await hook(page, 'library-import-file').setInputFiles({
    name: 'published.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        schema: 'stepdoc/guide@1',
        id: 'imported-published',
        title: 'Imported published guide',
        status: 'published',
        version: 8,
        createdAt: '2026-11-30T00:00:00Z',
        updatedAt: '2026-11-30T00:00:00Z',
        publish: {
          isPublic: true,
          publicId: 'old-public-id',
          targets: ['link'],
        },
        verification: { status: 'passed' },
        steps: [
          {
            id: 'one',
            index: 1,
            type: 'manual',
            title: 'Keep the instruction',
            screenshot: {
              original: 'foreign-original',
              rendered: 'foreign-rendered',
              width: 10,
              height: 10,
            },
          },
        ],
      }),
    ),
  })
  await expect(hook(page, 'library-guide-open')).toHaveCount(1)
  const guide = await storedGuide(page, 'imported-published')
  expect(guide.status).toBe('draft')
  expect(guide.publish).toEqual({
    publicId: null,
    isPublic: false,
    targets: [],
  })
  expect(guide.verification?.status).toBe('never-run')
  expect(guide.steps[0]!.screenshot).toBeUndefined()
  expect(guide.steps[0]!.title).toBe('Keep the instruction')
})
