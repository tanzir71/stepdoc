import { test, expect } from '@playwright/test'
import { hook } from './helpers'
import { prepareEditor, storedGuide } from './editor-helpers'

test('collection smoke: create inside a group, rename its members, then ungroup without losing content', async ({
  page,
}) => {
  await prepareEditor(page)
  const original = await storedGuide(page)
  await page.goto('/?collection=finance-ops')
  await hook(page, 'library-create').click()
  await hook(page, 'guide-create-title').fill('Collection member')
  await hook(page, 'guide-create-instruction').fill('Keep this instruction')
  await hook(page, 'guide-create-submit').click()
  await expect(page).toHaveURL(/\/g\/collection-member-/)
  const id = new URL(page.url()).pathname.split('/')[2]!
  expect((await storedGuide(page, id)).collectionId).toBe('finance-ops')
  await page.goto('/?collection=finance-ops')
  await hook(page, 'collection-manage-current').click()
  await hook(page, 'collection-name').fill('Customer Support')
  await hook(page, 'collection-rename').click()
  await expect(page).toHaveURL('/?collection=customer-support')
  expect((await storedGuide(page)).collectionId).toBe('customer-support')
  expect((await storedGuide(page, id)).collectionId).toBe('customer-support')
  expect((await storedGuide(page)).steps).toEqual(original.steps)
  await page.reload()
  await hook(page, 'collection-manage-current').click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await hook(page, 'collection-manage-current').click()
  await hook(page, 'collection-ungroup').click()
  await expect(page).toHaveURL('/')
  expect((await storedGuide(page)).collectionId).toBe(null)
  expect((await storedGuide(page, id)).steps[0]!.title).toBe(
    'Keep this instruction',
  )
  expect((await storedGuide(page, id)).collectionId).toBe(null)
  // Archive is reversible and keeps the same record/history.
  await page.goto(`/g/${id}/edit?step=1`)
  await hook(page, 'editor-guide-details').click()
  await hook(page, 'editor-archive').click()
  await expect
    .poll(async () => (await storedGuide(page, id)).status)
    .toBe('archived')
  await page.goto('/?status=archived')
  await expect(
    page.getByText('Collection member', { exact: true }),
  ).toBeVisible()
  await page.getByText('Collection member', { exact: true }).click()
  await hook(page, 'guide-edit').click()
  await hook(page, 'editor-guide-details').click()
  await hook(page, 'editor-archive').click()
  await expect
    .poll(async () => (await storedGuide(page, id)).status)
    .toBe('draft')
  const restored = await storedGuide(page, id)
  expect(restored.steps[0]!.title).toBe('Keep this instruction')
  expect(restored.publish?.isPublic ?? false).toBe(false)
})

test('duplicate smoke: independent private draft, preserved image masks, unchanged original', async ({
  page,
}) => {
  await prepareEditor(page)
  // A single real masked screenshot keeps this a focused copy check.
  await page.evaluate(async () => {
    const path = '/src/repository.ts'
    const repo: typeof import('../src/repository') = await import(
      /* @vite-ignore */ path
    )
    const adapter = await repo.getStorage(),
      guide = await adapter.getGuide('editor-guide')
    guide.steps = [{ ...guide.steps[2]!, index: 1 }]
    guide.status = 'published'
    guide.publish = {
      isPublic: true,
      publicId: 'old-public',
      targets: ['link'],
    }
    await adapter.saveGuide(guide, guide.version)
  })
  await page.reload()
  const original = await storedGuide(page)
  await hook(page, 'editor-guide-details').click()
  await hook(page, 'editor-duplicate').click()
  await expect(page).toHaveURL(/\/g\/(?!editor-guide\/)[^/]+\/edit\?step=1/)
  const id = new URL(page.url()).pathname.split('/')[2]!,
    copy = await storedGuide(page, id)
  expect(copy.id).not.toBe(original.id)
  expect(copy.uuid).not.toBe(original.uuid)
  expect(copy.title).toBe(`${original.title} (copy)`)
  expect(copy.status).toBe('draft')
  expect(copy.publish?.isPublic).toBe(false)
  expect(copy.publish?.publicId).toBeNull()
  expect(copy.publish?.targets).toEqual([])
  expect(copy.verification?.status).toBe('never-run')
  expect(copy.collectionId).toBe(original.collectionId)
  expect(copy.steps[0]!.redactions).toEqual(original.steps[0]!.redactions)
  expect(copy.steps[0]!.screenshot!.original).not.toBe(
    original.steps[0]!.screenshot!.original,
  )
  expect(copy.steps[0]!.screenshot!.rendered).not.toBe(
    original.steps[0]!.screenshot!.rendered,
  )
  const pixels = await page.evaluate(async (id) => {
    const path = '/src/repository.ts'
    const repo: typeof import('../src/repository') = await import(
      /* @vite-ignore */ path
    )
    const adapter = await repo.getStorage(),
      guide = await adapter.getGuide(id),
      step = guide.steps[0]!
    const image = await createImageBitmap(
      await adapter.getBlob(step.screenshot!.original!),
    )
    const canvas = new OffscreenCanvas(image.width, image.height),
      context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    image.close()
    const mask = step.redactions[0]!.rect
    return [...context.getImageData(mask.x + 5, mask.y + 5, 2, 2).data]
  }, id)
  expect(pixels.slice(0, 4)).toEqual(pixels.slice(4, 8))
  expect(pixels.slice(0, 4)).toEqual(pixels.slice(12, 16))
  expect(await storedGuide(page)).toEqual(original)
  await hook(page, 'step-title').fill('Copy-only edit')
  await page.keyboard.press('Control+s')
  await expect(hook(page, 'editor-save-status')).toContainText('Saved ·')
  expect((await storedGuide(page)).steps[0]!.title).toBe(
    original.steps[0]!.title,
  )
})
