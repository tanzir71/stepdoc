import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzipSync } from 'fflate'
import { guideSchema } from '@stepdoc/schema'
import { prepareEditor } from './editor-helpers'
import { hook } from './helpers'

test('Day 6 site ZIP smoke: multiple guides, redaction gate, offline file views, search and mobile', async ({
  page,
  context,
}, info) => {
  test.setTimeout(90_000)
  await prepareEditor(page)
  await page.evaluate(async () => {
    const path = '/src/repository.ts'
    const repo: typeof import('../src/repository') = await import(
      /* @vite-ignore */ path
    )
    const adapter = await repo.getStorage()
    const guide = structuredClone(await adapter.getGuide('editor-guide'))
    guide.id = 'second-guide'
    guide.title = 'A manual guide'
    guide.collectionId = 'Other collection'
    guide.steps = [
      {
        id: 'manual',
        index: 1,
        type: 'manual',
        title: 'Check the local record',
        description: 'Searchable needle',
        redactions: [
          {
            kind: 'custom',
            source: 'auto',
            status: 'open',
            rect: { x: 0, y: 0, width: 2, height: 2 },
          },
        ],
        lowConfidence: false,
      },
    ]
    await adapter.createGuide(guide)
    guide.id = 'archived-guide'
    guide.status = 'archived'
    await adapter.createGuide(guide)
  })
  await hook(page, 'export-open').click()
  await hook(page, 'site-options-open').click()
  await hook(page, 'site-scope').selectOption('library')
  await hook(page, 'site-title').fill('Northwind ops guides')
  await hook(page, 'site-base-url').fill('https://example.com/project/docs/')
  let downloads = 0
  page.on('download', () => downloads++)
  await hook(page, 'site-download').click()
  await expect(hook(page, 'export-feedback')).toContainText(
    'Site download blocked:',
  )
  expect(downloads).toBe(0)
  await page.evaluate(async () => {
    const path = '/src/repository.ts'
    const repo: typeof import('../src/repository') = await import(
      /* @vite-ignore */ path
    )
    const adapter = await repo.getStorage()
    const guide = await adapter.getGuide('second-guide')
    guide.steps[0]!.redactions[0]!.status = 'applied'
    await adapter.saveGuide(guide, guide.version)
  })
  const pending = page.waitForEvent('download')
  await hook(page, 'site-download').click()
  const download = await pending
  expect(download.suggestedFilename()).toBe('stepdoc-site.zip')
  const archive = info.outputPath('stepdoc-site.zip')
  await download.saveAs(archive)
  await expect(hook(page, 'export-feedback')).toContainText(
    'Documentation site ZIP downloaded.',
  )
  const files = unzipSync(new Uint8Array(await readFile(archive)))
  const index: {
    id: string
    url: string
    json: string
    markdown: string
    replay: string
  }[] = JSON.parse(new TextDecoder().decode(files['guides/index.json']))
  expect(index).toHaveLength(2)
  expect(index.map((guide) => guide.id)).not.toContain('archived-guide')
  const selected = index.find((guide) => guide.id === 'editor-guide')!
  const exported = guideSchema.parse(
    JSON.parse(new TextDecoder().decode(files[selected.json])),
  )
  expect(exported.steps.every((step) => !step.screenshot?.original)).toBe(true)
  expect(files['sitemap.xml']).toBeDefined()
  expect(files['robots.txt']).toBeDefined()
  expect(
    await page.evaluate(async () => {
      const repoPath = '/src/repository.ts'
      const clientPath = '/src/exports/client.ts'
      const repo: typeof import('../src/repository') = await import(
        /* @vite-ignore */ repoPath
      )
      const client: typeof import('../src/exports/client') = await import(
        /* @vite-ignore */ clientPath
      )
      const adapter = await repo.getStorage()
      const source = await adapter.getGuide('second-guide')
      let reads = 0
      const changed = new Proxy(adapter, {
        get(target, property) {
          if (property === 'getGuide')
            return async (id: string) => {
              const guide = await target.getGuide(id)
              if (++reads > 1) guide.version++
              return guide
            }
          const value: unknown = Reflect.get(target, property)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      try {
        await client.prepareSite(
          changed,
          source,
          { title: 'Race guard', scope: 'guide' },
          new AbortController().signal,
        )
        return 'unexpected_success'
      } catch (error) {
        return error instanceof Error ? error.message : 'unexpected_error'
      }
    }),
  ).toBe('Site export failed: source_changed')
  const root = info.outputPath('site')
  for (const [path, bytes] of Object.entries(files)) {
    expect(path).not.toMatch(/(^\/|\\|(^|\/)\.\.(\/|$))/)
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), bytes)
  }
  const viewer = await context.newPage()
  const failures: string[] = []
  viewer.on('pageerror', () => failures.push('Published viewer runtime error'))
  viewer.on('request', (request) => {
    if (/^https?:/.test(request.url())) failures.push('External request')
  })
  await context.setOffline(true)
  const library = pathToFileURL(join(root, 'index.html')).href
  const guideUrl = pathToFileURL(join(root, selected.url)).href
  await viewer.goto(library)
  await expect(viewer.getByRole('heading', { level: 1 })).toHaveText(
    'Northwind ops guides',
  )
  await hook(viewer, 'site-search').fill('needle')
  await expect(
    hook(viewer, 'site-guide-open').filter({ visible: true }),
  ).toHaveCount(1)
  await hook(viewer, 'site-search').press('Escape')
  await expect(
    hook(viewer, 'site-guide-open').filter({ visible: true }),
  ).toHaveCount(2)
  await viewer.screenshot({
    path: info.outputPath('p04-library.png'),
    fullPage: true,
  })
  await viewer.goto(guideUrl)
  await viewer.evaluate(async () => {
    await document.fonts.ready
    await Promise.all([...document.images].map((image) => image.decode()))
  })
  expect(
    await viewer.locator('img.icon').evaluateAll((images) =>
      images.every((image) => {
        const icon = image as HTMLImageElement
        return (
          icon.naturalWidth === icon.width && icon.naturalHeight === icon.height
        )
      }),
    ),
  ).toBe(true)
  await expect(
    viewer.locator('ol.steps > li[id^="step-"][data-sd-step]'),
  ).toHaveCount(9)
  expect(await viewer.locator('h1').count()).toBe(1)
  expect(
    await viewer
      .locator('figure img')
      .first()
      .evaluate((image) => (image as HTMLImageElement).naturalWidth),
  ).toBeGreaterThan(0)
  await viewer.screenshot({
    path: info.outputPath('p01-guide.png'),
    fullPage: true,
  })
  await hook(viewer, 'site-view-text').click()
  await expect(viewer).toHaveURL(/view=text/)
  await expect(viewer.locator('figure').first()).toBeHidden()
  await expect(viewer.locator('.target-details').first()).toBeVisible()
  await viewer.screenshot({
    path: info.outputPath('p02-text.png'),
    fullPage: true,
  })
  await hook(viewer, 'site-view-json').click()
  await expect(viewer.locator('#guide-json')).toBeVisible()
  await expect(viewer.locator('#guide-replay')).toContainText('getByRole')
  await viewer.screenshot({
    path: info.outputPath('p03-json.png'),
    fullPage: true,
  })
  await hook(viewer, 'site-view-md').click()
  await expect(viewer.locator('#guide-markdown')).toContainText(
    'STEPDOC_INVOICE_EMAIL',
  )
  await viewer.goBack()
  await expect(viewer.locator('#guide-json')).toBeVisible()
  await viewer.goto(guideUrl + '?view=playwright')
  await expect(viewer.locator('#guide-replay')).toBeVisible()
  await hook(viewer, 'site-view-guide').click()
  await viewer.setViewportSize({ width: 390, height: 844 })
  expect(
    await viewer.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await viewer.screenshot({
    path: info.outputPath('p05-mobile.png'),
    fullPage: true,
  })
  // Local fixture smoke only, not full route or release qualification.
  const audit = await new AxeBuilder({ page: viewer }).analyze()
  expect(audit.violations.map((item) => item.id)).toEqual([])
  expect(failures).toEqual([])
})
