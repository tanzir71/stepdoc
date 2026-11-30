import { test, expect } from '@playwright/test'
import { prepare, hook } from './helpers'
import { storedGuide } from './editor-helpers'
import { fixture } from './fixtures'
import { readFile } from 'node:fs/promises'
import { importWorkspace } from '@stepdoc/core/export/workspace'
import AxeBuilder from '@axe-core/playwright'
import { unzipSync } from 'fflate'

test('bulk smoke: URL selection, collection assignment, archive and private restore keep an unselected guide', async ({
  page,
}) => {
  await prepare(page, false)
  for (const id of ['bulk-one', 'bulk-two', 'bulk-three']) {
    await hook(page, 'library-import-file').setInputFiles({
      name: `${id}.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...fixture(id), title: id })),
    })
    await expect(
      page.getByRole('heading', { name: id, exact: true }),
    ).toBeVisible()
  }
  await hook(page, 'library-select').click()
  await page
    .locator('[data-sd=library-select-guide][data-sd-guide=bulk-one]')
    .check()
  await page
    .locator('[data-sd=library-select-guide][data-sd-guide=bulk-two]')
    .check()
  await page.reload()
  await expect(
    page.locator('[data-sd=library-select-guide]:checked'),
  ).toHaveCount(2)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.setViewportSize({ width: 1440, height: 900 })
  await hook(page, 'library-bulk-open').click()
  await expect(
    page.getByRole('list', { name: 'Selected guides' }),
  ).toContainText('bulk-one')
  expect(
    (
      await new AxeBuilder({ page }).include('dialog[open]').analyze()
    ).violations.filter(
      (item) => item.impact === 'serious' || item.impact === 'critical',
    ),
  ).toEqual([])
  await hook(page, 'library-bulk-collection').fill('Support')
  await page.reload()
  await expect(hook(page, 'library-bulk-collection')).toHaveValue('Support')
  await hook(page, 'library-bulk-confirm').click()
  await expect(
    page.getByRole('dialog', { name: 'Manage 2 selected guides' }),
  ).not.toBeVisible()
  expect((await storedGuide(page, 'bulk-one')).collectionId).toBe('support')
  expect((await storedGuide(page, 'bulk-two')).collectionId).toBe('support')
  const untouched = await storedGuide(page, 'bulk-three')
  expect(untouched.collectionId ?? null).toBeNull()
  await page.goto('/?select=1&selected=bulk-one,bulk-two&bulk=manage')
  await hook(page, 'library-bulk-action').selectOption('backup')
  const downloading = page.waitForEvent('download')
  await hook(page, 'library-bulk-confirm').click()
  const backup = await downloading
  const copies = await importWorkspace(
    new Uint8Array(await readFile((await backup.path())!)),
  )
  expect(copies.map((item) => item.guide.id).sort()).toEqual([
    'bulk-one',
    'bulk-two',
  ])
  await hook(page, 'library-bulk-open').click()
  await hook(page, 'library-bulk-action').selectOption('site')
  await hook(page, 'library-bulk-site-title').fill('Selected instructions')
  const siteDownloading = page.waitForEvent('download')
  await hook(page, 'library-bulk-confirm').click()
  const site = await siteDownloading
  const files = unzipSync(new Uint8Array(await readFile((await site.path())!)))
  const llms = new TextDecoder().decode(files['llms.txt'])
  expect(llms).toContain('bulk-one')
  expect(llms).toContain('bulk-two')
  expect(llms).not.toContain('bulk-three')
  await page.evaluate(async () => {
    const path = '/src/repository.ts'
    const repo: typeof import('../src/repository') = await import(
      /* @vite-ignore */ path
    )
    const adapter = await repo.getStorage(),
      guide = await adapter.getGuide('bulk-two')
    guide.steps[0]!.redactions.push({
      kind: 'field',
      source: 'manual',
      status: 'open',
      rect: { x: 0, y: 0, width: 10, height: 10 },
    })
    await adapter.saveGuide(guide, guide.version)
  })
  await hook(page, 'library-bulk-open').click()
  await hook(page, 'library-bulk-action').selectOption('site')
  await hook(page, 'library-bulk-confirm').click()
  await expect(page.getByRole('alert')).toContainText('open redactions')
  await hook(page, 'library-bulk-cancel').click()
  await page.goto('/?select=1&selected=bulk-one,bulk-two&bulk=manage')
  await hook(page, 'library-bulk-action').selectOption('archive')
  await page.reload()
  await expect(hook(page, 'library-bulk-action')).toHaveValue('archive')
  await hook(page, 'library-bulk-confirm').click()
  await expect
    .poll(async () => (await storedGuide(page, 'bulk-two')).status)
    .toBe('archived')
  await page.goto('/?status=archived')
  await expect(hook(page, 'library-guide-open')).toHaveCount(2)
  await page.goto('/?status=archived&selected=bulk-one,bulk-two&bulk=manage')
  await hook(page, 'library-bulk-action').selectOption('restore')
  await hook(page, 'library-bulk-confirm').click()
  await expect
    .poll(async () => (await storedGuide(page, 'bulk-two')).status)
    .toBe('draft')
  expect((await storedGuide(page, 'bulk-one')).publish?.isPublic).toBe(false)
  expect(await storedGuide(page, 'bulk-three')).toEqual(untouched)
})
