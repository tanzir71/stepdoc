import { test, expect } from '@playwright/test'
import { prepareEditor, storedGuide } from './editor-helpers'
import { hook } from './helpers'

test('duplicate-step smoke: saved masks persist, copied image edits are independent, rendered-only steps copy', async ({
  page,
}) => {
  await prepareEditor(page)
  const before = await storedGuide(page),
    source = before.steps[2]!
  await hook(page, 'editor-step-duplicate').click()
  await expect(page).toHaveURL(/step=4/)
  await expect.poll(async () => (await storedGuide(page)).steps.length).toBe(10)
  const copied = (await storedGuide(page)).steps[3]!
  expect(copied.id).not.toBe(source.id)
  expect(copied.title).toBe(source.title)
  expect(copied.redactions).toEqual(source.redactions)
  expect(copied.screenshot).toEqual(source.screenshot)
  await hook(page, 'editor-undo').click()
  await expect.poll(async () => (await storedGuide(page)).steps.length).toBe(9)
  await hook(page, 'editor-redo').click()
  await expect.poll(async () => (await storedGuide(page)).steps.length).toBe(10)
  await hook(page, 'canvas-tool-blur').click()
  await hook(page, 'canvas-add-selected-tool').click()
  await hook(page, 'canvas-layer-x').fill('0')
  await hook(page, 'canvas-layer-y').fill('0')
  await hook(page, 'canvas-layer-width').fill('100')
  await hook(page, 'canvas-layer-height').fill('100')
  await page.keyboard.press('Control+s')
  await expect(hook(page, 'editor-save-status')).toContainText('Saved ·')
  const edited = await storedGuide(page)
  expect(edited.steps[2]).toEqual(source)
  expect(edited.steps[3]!.screenshot!.original).not.toBe(
    source.screenshot!.original,
  )
  expect(edited.steps[3]!.redactions.length).toBe(source.redactions.length + 1)
  await page.evaluate(async () => {
    const path = '/src/repository.ts'
    const repo: typeof import('../src/repository') = await import(
      /* @vite-ignore */ path
    )
    const adapter = await repo.getStorage(),
      guide = await adapter.getGuide('editor-guide')
    guide.steps[0]!.screenshot!.original = null
    await adapter.saveGuide(guide, guide.version)
  })
  await page.goto('/g/editor-guide/edit?step=1')
  await hook(page, 'editor-step-duplicate').click()
  await expect.poll(async () => (await storedGuide(page)).steps.length).toBe(11)
  const rendered = await storedGuide(page)
  expect(rendered.steps[1]!.screenshot).toEqual(rendered.steps[0]!.screenshot)
  expect(rendered.steps[1]!.screenshot!.original).toBeNull()
})
