import { test, expect } from '@playwright/test'
import { hook } from './helpers'
import { prepareEditor, storedGuide } from './editor-helpers'

test('release smoke: recover content privately, preserve current masks, and group/remove a guide', async ({
  page,
}) => {
  await prepareEditor(page)
  const initial = await storedGuide(page)
  const version = initial.version
  // Prepare a later saved version through the real client image worker/adapter.
  await page.evaluate(async () => {
    const repoPath = '/src/repository.ts',
      imagesPath = '/src/editor/images.ts'
    const repo: typeof import('../src/repository') = await import(
      /* @vite-ignore */ repoPath
    )
    const images: typeof import('../src/editor/images') = await import(
      /* @vite-ignore */ imagesPath
    )
    const adapter = await repo.getStorage(),
      old = await adapter.getGuide('editor-guide')
    const draft = structuredClone(old)
    draft.title = 'Later saved content'
    draft.steps[0]!.redactions.push({
      kind: 'field',
      source: 'manual',
      status: 'applied',
      rect: { x: 10, y: 10, width: 40, height: 40 },
    })
    draft.steps.pop()
    const processor = new images.ImageProcessor()
    try {
      await adapter.saveGuide(
        await images.materializeImages(adapter, processor, draft, old),
        old.version,
      )
    } finally {
      processor.close()
    }
  })
  await page.reload()
  const protectedGuide = await storedGuide(page)
  await hook(page, 'inspector-history').click()
  await page.evaluate(async () => {
    const path = '/src/repository.ts'
    const repo: typeof import('../src/repository') = await import(
      /* @vite-ignore */ path
    )
    const adapter = await repo.getStorage(),
      read = adapter.getVersion.bind(adapter)
    let first = true
    adapter.getVersion = async (...args) => {
      if (first) {
        first = false
        throw new Error('Fixture preview read unavailable')
      }
      return read(...args)
    }
  })
  await page
    .getByRole('button', { name: `Restore version ${version}`, exact: true })
    .click()
  await expect(page).toHaveURL(new RegExp(`restore=${version}`))
  await expect(
    page.getByRole('dialog', { name: `Restore version ${version}?` }),
  ).toBeVisible()
  await expect(hook(page, 'history-restore-confirm')).toBeDisabled()
  await expect(hook(page, 'history-preview-retry')).toBeVisible()
  expect(await storedGuide(page)).toEqual(protectedGuide)
  await hook(page, 'history-preview-retry').click()
  await expect(hook(page, 'history-restore-preview')).toContainText(
    initial.title,
  )
  await expect(hook(page, 'history-restore-preview')).toContainText(
    initial.steps[0]!.title,
  )
  await expect(hook(page, 'history-restore-preview')).toContainText(
    'Returns without screenshot',
  )
  await hook(page, 'history-restore-confirm').click()
  await expect
    .poll(async () => (await storedGuide(page)).version)
    .toBe(protectedGuide.version + 1)
  const restored = await storedGuide(page)
  expect(restored.title).toBe(initial.title)
  expect(restored.status).toBe('draft')
  expect(restored.publish?.isPublic ?? false).toBe(false)
  expect(restored.steps[0]!.screenshot).toEqual(
    protectedGuide.steps[0]!.screenshot,
  )
  expect(restored.steps[0]!.redactions).toEqual(
    protectedGuide.steps[0]!.redactions,
  )
  expect(restored.steps.at(-1)!.screenshot).toBeUndefined()
  await page.reload()
  await hook(page, 'editor-guide-details').click()
  await hook(page, 'editor-guide-collection').fill('  Customer   Support ')
  await hook(page, 'editor-guide-details-close').click()
  await expect
    .poll(async () => (await storedGuide(page)).collectionId)
    .toBe('customer-support')
  await expect(hook(page, 'editor-save-status')).toContainText('Saved ·')
  await page.goto('/?collection=customer-support')
  await expect(page.locator('[data-sd=library-results]')).toHaveAttribute(
    'aria-busy',
    'false',
  )
  await expect(
    page.getByText(initial.title, { exact: true }).first(),
  ).toBeVisible()
  await page.goto('/g/editor-guide/edit?step=1')
  await hook(page, 'editor-guide-details').click()
  await hook(page, 'editor-guide-collection').fill('')
  await hook(page, 'editor-guide-details-close').click()
  await expect
    .poll(async () => (await storedGuide(page)).collectionId)
    .toBe(null)
  await expect(hook(page, 'editor-save-status')).toContainText('Saved ·')
})
