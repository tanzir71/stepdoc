import { writeArtifact as writeFile } from './archive.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { checkRelease } from './package.mjs'
import { extract, workspace, unzip, json } from './archive.mjs'
import { extensionWorker } from '../../apps/extension/scripts/extension-worker.mjs'

const { chromium, expect } = createRequire(
  join(workspace, 'apps/app/package.json'),
)('@playwright/test')
const distribution = join(workspace, 'site/downloads')
await checkRelease()
const candidate = JSON.parse(
  await readFile(join(distribution, 'release.json'), 'utf8'),
)
const receipt = {
  format: 'stepdoc/release-smoke@1',
  version: candidate.version,
  bundleSha256: candidate.bundle.sha256,
  runtimeSourceSha256: candidate.runtimeSourceSha256,
  packagingSourceSha256: candidate.packagingSourceSha256,
  level: 'smoke-only',
  scope: 'essential-features-only',
  status: 'running',
  checkedAt: new Date().toISOString(),
  skipped: [
    'broad export/PDF matrix',
    'backend contract suites',
    'cross-browser runtime matrix',
  ],
  steps: [],
}
async function save() {
  for (const directory of [distribution, join(workspace, 'dist')]) {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'smoke-results.json'), json(receipt))
  }
}
await save()
async function step(name, action) {
  const result = { name, status: 'running', elapsedMs: 0 },
    at = Date.now()
  receipt.steps.push(result)
  await save()
  try {
    await action()
    result.status = 'passed'
  } catch (error) {
    result.status = 'failed'
    throw error
  } finally {
    result.elapsedMs = Date.now() - at
    await save()
  }
  console.log(`Essential release smoke passed: ${name}`)
}
const guide = {
  schema: 'stepdoc/guide@1',
  id: 'essential-guide',
  title: 'Essential workflow',
  version: 1,
  createdAt: '2026-11-30T00:00:00Z',
  updatedAt: '2026-11-30T00:00:00Z',
  steps: [
    { id: 'first', index: 1, type: 'manual', title: 'Original instruction' },
  ],
}
async function workflow(page, url) {
  await page.goto(url)
  await page.locator('[data-sd=library-import-file]').setInputFiles({
    name: 'essential.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(guide)),
  })
  await page.getByText('Essential workflow', { exact: true }).click()
  await page.locator('[data-sd=guide-edit]').click()
  const hook = (name) => page.locator(`[data-sd="${name}"]`)
  await expect(hook('step-title')).toHaveValue('Original instruction')
  const version = async () =>
    Number(
      (await hook('editor-save-status').textContent()).match(
        /Saved · v(\d+)/,
      )?.[1] ?? -1,
    )
  await expect.poll(version).toBeGreaterThan(0)
  const initial = await version()
  await hook('step-title').fill('Later instruction')
  await page.keyboard.press('Control+s')
  await expect.poll(version).toBeGreaterThan(initial)
  await hook('inspector-history').click()
  await page
    .getByRole('button', { name: `Restore version ${initial}`, exact: true })
    .click()
  await expect(
    page.getByRole('dialog', { name: `Restore version ${initial}?` }),
  ).toBeVisible()
  const before = await version()
  await hook('history-restore-confirm').click()
  await expect(hook('step-title')).toHaveValue('Original instruction')
  await expect.poll(version).toBeGreaterThan(before)
  const row = page
    .getByRole('list', { name: 'Saved versions' })
    .getByRole('listitem')
    .filter({ has: page.getByText(`Version ${initial}`, { exact: true }) })
  const downloading = page.waitForEvent('download')
  await row.locator('[data-sd=history-download]').click()
  const download = await downloading
  const snapshot = JSON.parse(await readFile(await download.path(), 'utf8'))
  assert.equal(snapshot.steps[0].title, 'Original instruction')
  await page.reload()
  await hook('editor-guide-details').click()
  await hook('editor-guide-collection').fill('Customer Support')
  const beforeGroup = await version()
  await hook('editor-guide-details-close').click()
  await page.keyboard.press('Control+s')
  await expect.poll(version).toBeGreaterThan(beforeGroup)
  await expect(hook('editor-collection')).toHaveText('Customer support')
  await hook('editor-collection').click()
  await page.getByText('Essential workflow', { exact: true }).click()
  await page.locator('[data-sd=guide-edit]').click()
  await hook('editor-guide-details').click()
  await expect(hook('editor-guide-collection')).toHaveValue('Customer support')
  await hook('editor-guide-collection').fill('')
  const beforeRemove = await version()
  await hook('editor-guide-details-close').click()
  await page.keyboard.press('Control+s')
  await expect.poll(version).toBeGreaterThan(beforeRemove)
  await expect(hook('editor-collection')).toHaveText('Library')
  await hook('editor-guide-details').click()
  await hook('editor-duplicate').click()
  await expect(hook('editor-guide-details')).toHaveText(
    'Essential workflow (copy)',
  )
  await expect(hook('step-title')).toHaveValue('Original instruction')
  await hook('editor-guide-details').click()
  await hook('editor-guide-collection').fill('Release checks')
  await hook('editor-guide-details-close').click()
  await page.keyboard.press('Control+s')
  await expect(hook('editor-collection')).toHaveText('Release checks')
  await hook('editor-collection').click()
  await hook('collection-manage-current').click()
  await hook('collection-name').fill('Release copies')
  await hook('collection-rename').click()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Release copies' }),
  ).toBeVisible()
  await hook('library-create').click()
  await hook('guide-create-title').fill('Inherited member')
  await hook('guide-create-instruction').fill('Keep this member')
  await hook('guide-create-submit').click()
  await hook('guide-edit').click()
  await expect(hook('editor-collection')).toHaveText('Release copies')
  await hook('editor-guide-details').click()
  await hook('editor-archive').click()
  await expect(hook('editor-save-status')).toContainText('Saved ·')
  await hook('editor-guide-details').click()
  await expect(hook('editor-archive')).toHaveText('Restore draft')
  await hook('editor-archive').click()
  await expect(hook('editor-save-status')).toContainText('Saved ·')
  await hook('editor-collection').click()
  await hook('collection-manage-current').click()
  await hook('collection-ungroup').click()
  await expect(hook('collection-manage-current')).toHaveCount(0)
  await expect(
    page.getByRole('heading', {
      level: 2,
      name: 'Essential workflow',
      exact: true,
    }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', {
      level: 2,
      name: 'Essential workflow (copy)',
      exact: true,
    }),
  ).toBeVisible()
}
let context, serving
try {
  await step('distribution-integrity', checkRelease)
  await step('compiled-capture-start-retry', async () => {
    const log = [],
      child = spawn(
        process.execPath,
        [join(workspace, 'apps/extension/scripts/verify-start-smoke.mjs')],
        {
          cwd: workspace,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (bytes) => log.push(bytes))
    const code = await new Promise((done, fail) => {
      child.once('exit', done)
      child.once('error', fail)
    })
    await writeFile(
      join(workspace, 'test-results/essential-compiled-capture.log'),
      Buffer.concat(log),
    )
    assert.equal(code, 0)
  })
  const directory = await mkdtemp(
    join(workspace, 'test-results/essential-kit-'),
  )
  const kit = unzip(await readFile(join(distribution, 'stepdoc-offline.zip')))
  const extension = join(directory, 'chrome'),
    browser = join(directory, 'browser')
  await extract(kit['extensions/stepdoc-chrome.zip'], extension)
  await extract(kit['browser/stepdoc-browser.zip'], browser)
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    acceptDownloads: true,
    downloadsPath: join(directory, 'downloads'),
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  })
  context.setDefaultTimeout(20000)
  const worker = await extensionWorker(context),
    workerUrl = new URL(worker.url())
  const page = await context.newPage()
  await step('compiled-extension-recovery-organization-copy-history-json', () =>
    workflow(page, `${workerUrl.protocol}//${workerUrl.host}/app.html`),
  )
  const server = await import(pathToFileURL(join(browser, 'serve.mjs')).href)
  serving = await server.serveBrowser({ port: 0 })
  const browserPage = await context.newPage()
  await step('compiled-browser-recovery-organization-copy-history-json', () =>
    workflow(browserPage, serving.origin),
  )
  await step('distribution-integrity-after-smoke', checkRelease)
  receipt.status = 'passed'
} catch (error) {
  receipt.status = 'failed'
  throw error
} finally {
  await context?.close()
  await serving?.close()
  await save()
}
