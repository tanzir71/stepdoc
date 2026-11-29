import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { extensionWorker } from '../../apps/extension/scripts/extension-worker.mjs'
import { checkRelease } from './package.mjs'
import { extract, unzip, workspace } from './archive.mjs'

const { chromium, expect } = createRequire(
  join(workspace, 'apps/extension/package.json'),
)('@playwright/test')
await checkRelease()
await mkdir(join(workspace, 'test-results'), { recursive: true })
const directory = await mkdtemp(
  join(workspace, 'test-results/release-capture-'),
)
const kit = unzip(
  await readFile(join(workspace, 'site/downloads/stepdoc-offline.zip')),
)
await extract(kit['extensions/stepdoc-chrome.zip'], directory)
let requests = 0
const server = createServer((request, response) => {
  if (request.url.startsWith('/api/')) requests++
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Release capture fixture</title><link rel="icon" href="data:,"></head><body><main><h1>Local release capture</h1><button id="open">Open settings</button><label>Password <input type="password" autocomplete="current-password" id="private"></label><button id="apply">Apply settings</button><button id="paused">Paused action</button><button id="confirm">Confirm settings</button></main></body></html>',
  )
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
let context
try {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1200, height: 800 },
    args: [
      `--disable-extensions-except=${directory}`,
      `--load-extension=${directory}`,
    ],
  })
  context.setDefaultTimeout(20_000)
  const worker = await extensionWorker(context)
  const workerUrl = new URL(worker.url()),
    origin = `${workerUrl.protocol}//${workerUrl.host}`
  const failures = []
  context.on('page', (page) =>
    page.on('pageerror', () => failures.push('Capture runtime failure')),
  )
  await context.route(/^https?:\/\//, (route) => {
    if (
      route
        .request()
        .url()
        .startsWith(base + '/')
    )
      return route.continue()
    failures.push('Nonlocal capture request')
    return route.abort()
  })
  const source = await context.newPage()
  await source.goto(base + '/workflow?release_private=query#fragment')
  const panel = await context.newPage()
  await panel.goto(origin + '/sidepanel.html')
  const state = () =>
    worker.evaluate(async () => {
      const state = await chrome.storage.local.get([
        'captureReview',
        'capturedSteps',
        'captureError',
      ])
      return {
        phase: state.captureReview?.phase,
        count: state.capturedSteps?.length ?? 0,
        failed: !!state.captureError,
      }
    })
  const phase = (value) =>
    expect
      .poll(async () => (await state()).phase, { timeout: 20_000 })
      .toBe(value)
  await source.bringToFront()
  await source.keyboard.press('Alt+Shift+s')
  await phase('recording')
  await source.locator('#open').click()
  await expect.poll(async () => (await state()).count).toBeGreaterThanOrEqual(1)
  await source.locator('#private').fill('RELEASE_SMOKE_PRIVATE_INPUT')
  await source.locator('#apply').click()
  await expect
    .poll(async () => (await state()).count, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(3)
  await panel.locator('[data-sd=capture-pause]').click()
  await phase('paused')
  const paused = (await state()).count
  await source.locator('#paused').click()
  await source.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  )
  assert.equal((await state()).count, paused)
  await panel.locator('[data-sd=capture-pause]').click()
  await phase('recording')
  await source.locator('#confirm').click()
  await expect
    .poll(async () => (await state()).count, { timeout: 20_000 })
    .toBeGreaterThan(paused)
  await panel.locator('[data-sd=capture-review]').click()
  await phase('review')
  await panel.locator('[data-sd=capture-title]').fill('Release smoke capture')
  const opened = context.waitForEvent('page')
  await panel.locator('[data-sd=capture-save]').click()
  const editor = await opened
  await expect(editor.locator('[data-sd=export-open]')).toBeVisible()
  await editor.reload()
  await expect(editor.locator('[data-sd=export-open]')).toBeVisible()
  await editor.locator('[data-sd=export-open]').click()
  await editor.locator('[data-sd=export-format-pdf]').uncheck()
  await editor.locator('[data-sd=export-format-markdown]').uncheck()
  await editor.locator('[data-sd=export-format-json]').check()
  const pending = editor.waitForEvent('download')
  await editor.locator('[data-sd=export-download]').click()
  const json = JSON.parse(
    (await readFile(await (await pending).path())).toString('utf8'),
  )
  assert.equal(json.schema, 'stepdoc/guide@1')
  assert.equal(json.title, 'Release smoke capture')
  assert(json.steps.length >= 4)
  assert(
    json.steps.some(
      (step) => step.action === 'fill' && step.value?.kind === 'secret',
    ),
  )
  assert(
    json.steps.some((step) =>
      step.redactions.some(
        (mask) =>
          ['password', 'field'].includes(mask.kind) &&
          mask.status === 'applied',
      ),
    ),
  )
  assert(
    json.steps
      .filter((step) => step.type !== 'section')
      .every((step) => step.screenshot?.rendered && !step.screenshot.original),
  )
  assert.equal(
    JSON.stringify(json).includes('RELEASE_SMOKE_PRIVATE_INPUT'),
    false,
    'Typed fixture data must not enter guide JSON',
  )
  assert.equal(
    JSON.stringify(json).includes('release_private'),
    false,
    'Capture query must be stripped',
  )
  assert.equal((await state()).failed, false)
  assert.equal(requests, 0)
  assert.deepEqual(failures, [])
  console.log(
    'Delivered Chrome capture smoke passed: trusted capture, secret reference and applied masks, pause/resume, review/local save, editor reload and sanitized JSON; no backend requests.',
  )
} finally {
  await context?.close()
  await new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  })
}
