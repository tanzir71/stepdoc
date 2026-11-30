import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { extensionWorker } from './extension-worker.mjs'
import { unzip, workspace } from '../../../scripts/release/archive.mjs'

// One reported boundary only: private bootstrap, Start reply/cancel and retry.
// Load the actual delivered Chrome ZIP; do not invoke the foundation suite.
await mkdir(join(workspace, 'test-results'), { recursive: true })
const directory = await mkdtemp(join(workspace, 'test-results/start-smoke-'))
const extension = join(directory, 'extension')
for (const [name, bytes] of Object.entries(
  unzip(await readFile(join(workspace, 'site/downloads/stepdoc-chrome.zip'))),
)) {
  const target = resolve(extension, name)
  assert(
    target.startsWith(resolve(extension) + sep) &&
      !name.includes('\\') &&
      !name.split('/').includes('..'),
  )
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, bytes)
}
const server = createServer((_request, response) => {
  response
    .writeHead(200, { 'content-type': 'text/html' })
    .end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Start smoke</title></head><body><main><h1>Start fixture</h1><label>Password <input type="password" autocomplete="current-password" style="width:200px;height:40px;background:repeating-linear-gradient(90deg,black 0px,black 1px,white 1px,white 2px)"></label><button id="continue">Continue</button></main></body></html>`,
    )
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
let context, worker, panel
let phase = 'bootstrap'
const budget = 15000
async function bounded(promise) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Start smoke command timed out')),
          budget,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
try {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1000, height: 750 },
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  })
  context.setDefaultTimeout(budget)
  // Exercise the real installed-ID/private-page fallback, without depending on
  // an already-observed worker. Only hide the first inventory read, not events.
  const inventory = context.serviceWorkers.bind(context)
  let first = true
  context.serviceWorkers = () => {
    if (first) {
      first = false
      return []
    }
    return inventory()
  }
  worker = await extensionWorker(context)
  context.serviceWorkers = inventory
  const workerUrl = new URL(worker.url())
  const origin = `${workerUrl.protocol}//${workerUrl.host}`
  panel = await context.newPage()
  await panel.goto(`${origin}/sidepanel.html`)
  await expect(panel.locator('[data-sd=capture-start]')).toBeEnabled()
  const fixture = await context.newPage()
  const base = `http://127.0.0.1:${server.address().port}`
  await fixture.goto(base)
  await expect(fixture.getByRole('button', { name: 'Continue' })).toBeVisible()
  const state = () =>
    worker.evaluate(async () => {
      const s = await chrome.storage.local.get([
        'recording',
        'captureReview',
        'captureError',
        'capturedSteps',
      ])
      return {
        recording: !!s.recording,
        phase: s.captureReview?.phase ?? 'idle',
        failed: !!s.captureError,
        count: s.capturedSteps?.length ?? 0,
      }
    })
  const command = (type) =>
    bounded(
      panel.evaluate((type) => chrome.runtime.sendMessage({ type }), type),
    )
  phase = 'normal-start'
  await fixture.bringToFront()
  assert.deepEqual(await command('START'), { ok: true })
  assert.equal((await state()).recording, true)
  assert.deepEqual(await command('CANCEL'), { ok: true })
  console.log('PASS private-page bootstrap and normal Start reply')

  phase = 'held-start'
  await fixture.goto(`${base}/next`)
  await expect(fixture.getByRole('button', { name: 'Continue' })).toBeVisible()
  await worker.evaluate(() => {
    const send = chrome.tabs.sendMessage.bind(chrome.tabs)
    globalThis.sdStartRestore = () => {
      chrome.tabs.sendMessage = send
    }
    chrome.tabs.sendMessage = async (tab, message, options) => {
      const result = await send(tab, message, options)
      if (
        message.type === 'STATE' &&
        message.recording &&
        options?.frameId === 0
      ) {
        globalThis.sdStartHeld = true
        return new Promise((resolve) => {
          globalThis.sdStartRelease = resolve
        })
      }
      return result
    }
  })
  const pending = command('START')
  // Observe failures immediately while the source-readiness assertion runs.
  void pending.catch(() => {})
  await expect
    .poll(() => worker.evaluate(() => !!globalThis.sdStartHeld), {
      timeout: budget,
    })
    .toBe(true)
  const cancel = command('CANCEL')
  void cancel.catch(() => {})
  assert.deepEqual(await pending, {
    ok: false,
    error: 'Capture operation failed',
  })
  assert.deepEqual(await cancel, { ok: true })
  await worker.evaluate(() => {
    globalThis.sdStartRestore()
    globalThis.sdStartRelease({ ok: true })
    delete globalThis.sdStartRestore
    delete globalThis.sdStartRelease
    delete globalThis.sdStartHeld
  })
  assert.deepEqual(await state(), {
    recording: false,
    phase: 'idle',
    failed: false,
    count: 0,
  })
  console.log(
    'PASS held Start reply, bounded failure, cancellation and ignored late acknowledgement',
  )

  phase = 'retry-capture'
  await fixture.bringToFront()
  // Dispatch the real panel button without activating this private test tab.
  await expect(panel.locator('[data-sd=capture-start]')).toBeEnabled()
  await panel
    .locator('[data-sd=capture-start]')
    .evaluate((button) => button.click())
  await expect
    .poll(async () => (await state()).phase, { timeout: budget })
    .toBe('recording')
  const width = await fixture.evaluate(() => innerWidth)
  const field = await fixture.getByLabel('Password').boundingBox()
  assert(field)
  await fixture.getByRole('button', { name: 'Continue' }).click()
  await expect
    .poll(async () => (await state()).count, { timeout: budget })
    .toBe(1)
  const privacy = await worker.evaluate(
    async ({ field, width }) => {
      const s = await chrome.storage.local.get(['capturedSteps', 'steps'])
      const step = s.capturedSteps[0],
        data = s.steps[0].screenshot
      const image = await createImageBitmap(await (await fetch(data)).blob())
      const ratio = image.width / width
      const x = Math.floor((field.x + field.width / 2) * ratio),
        y = Math.floor((field.y + field.height / 2) * ratio)
      const canvas = new OffscreenCanvas(image.width, image.height),
        ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0)
      image.close()
      const pixels = ctx.getImageData(x, y, 4, 1).data
      return {
        masked: step.redactions.some(
          (r) =>
            r.status === 'applied' &&
            r.rect.x <= x &&
            r.rect.y <= y &&
            r.rect.x + r.rect.width > x &&
            r.rect.y + r.rect.height > y,
        ),
        uniform: [4, 8, 12].every((at) =>
          [0, 1, 2].every((c) => pixels[at + c] === pixels[c]),
        ),
      }
    },
    { field, width },
  )
  assert.equal(privacy.masked, true)
  assert.equal(privacy.uniform, true)
  phase = 'retained-review'
  await panel
    .locator('[data-sd=capture-review]')
    .evaluate((button) => button.click())
  await expect
    .poll(async () => (await state()).phase, { timeout: budget })
    .toBe('review')
  await expect(
    panel.getByRole('textbox', { name: 'Guide title' }),
  ).toBeVisible()
  await panel.reload()
  await expect(
    panel.getByRole('textbox', { name: 'Guide title' }),
  ).toBeVisible()
  assert.deepEqual(await state(), {
    recording: false,
    phase: 'review',
    failed: false,
    count: 1,
  })
  console.log(
    'PASS actual panel retry captures one masked step and retains visible review after reload',
  )
} catch (error) {
  console.error('Start smoke failure metadata', {
    phase,
    panelClosed: panel?.isClosed() ?? true,
    ...(await bounded(
      worker?.evaluate(async () => {
        const s = await chrome.storage.local.get([
          'recording',
          'captureReview',
          'captureError',
          'capturedSteps',
        ])
        return {
          recording: !!s.recording,
          reviewPhase: s.captureReview?.phase,
          failed: !!s.captureError,
          count: s.capturedSteps?.length ?? 0,
        }
      }),
    ).catch(() => ({ workerUnavailable: true }))),
  })
  throw error
} finally {
  await context?.close()
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
}
