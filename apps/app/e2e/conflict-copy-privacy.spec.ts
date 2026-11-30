import { test, expect } from '@playwright/test'
import { prepareEditor, storedGuide } from './editor-helpers'
import { hook } from './helpers'

test('conflict-copy smoke: pending masks are applied before the first copy upload and a newer source survives', async ({
  page,
}) => {
  test.setTimeout(60000)
  await prepareEditor(page)
  await page.evaluate(async () => {
    const path = '/src/repository.ts'
    const repo: typeof import('../src/repository') = await import(
      /* @vite-ignore */ path
    )
    const adapter = await repo.getStorage(),
      remote = await adapter.getGuide('editor-guide')
    const old = await crypto.subtle.digest(
      'SHA-256',
      await (
        await adapter.getBlob(remote.steps[2]!.screenshot!.original!)
      ).arrayBuffer(),
    )
    const digest = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].join(',')
    const oldHash = digest(old)
    const fixture = window as typeof window & { __sdCopyProtected: boolean[] }
    fixture.__sdCopyProtected = []
    const put = adapter.putBlob.bind(adapter)
    adapter.putBlob = async (id, input) => {
      if (
        id !== 'editor-guide' &&
        input.stepId === 'editor-step-3' &&
        input.kind === 'original'
      )
        fixture.__sdCopyProtected.push(
          digest(
            await crypto.subtle.digest(
              'SHA-256',
              await input.file.arrayBuffer(),
            ),
          ) !== oldHash,
        )
      return put(id, input)
    }
    remote.title = 'Newer source title'
    await adapter.saveGuide(remote, remote.version)
  })
  const remote = await storedGuide(page)
  await hook(page, 'canvas-tool-blur').click()
  await hook(page, 'canvas-add-selected-tool').click()
  await hook(page, 'canvas-layer-x').fill('0')
  await hook(page, 'canvas-layer-y').fill('0')
  await hook(page, 'canvas-layer-width').fill('200')
  await hook(page, 'canvas-layer-height').fill('120')
  await page.keyboard.press('Control+s')
  await expect(hook(page, 'editor-conflict-copy')).toBeVisible()
  await hook(page, 'editor-conflict-copy').click()
  await expect(page).toHaveURL(/\/g\/(?!editor-guide\/)[^/]+\/edit/)
  const checks = await page.evaluate(
    () =>
      (window as typeof window & { __sdCopyProtected: boolean[] })
        .__sdCopyProtected,
  )
  expect(checks.length).toBeGreaterThan(0)
  expect(checks.every(Boolean)).toBe(true)
  const id = new URL(page.url()).pathname.split('/')[2]!,
    copy = await storedGuide(page, id)
  expect(copy.steps[2]!.redactions.length).toBe(
    remote.steps[2]!.redactions.length + 1,
  )
  expect(copy.status).toBe('draft')
  expect(copy.publish?.isPublic).toBe(false)
  expect(copy.verification?.status).toBe('never-run')
  expect(await storedGuide(page)).toEqual(remote)
})
