import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { extensionWorker } from './extension-worker.mjs'
import { unzip, workspace } from '../../../scripts/release/archive.mjs'

// Isolate the existing 24-step large-review fixture, not the controls matrix.
await mkdir(join(workspace, 'test-results'), { recursive: true })
const directory = await mkdtemp(
  join(workspace, 'test-results/review-ack-smoke-'),
)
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
      '<!doctype html><html lang="en"><head><title>Large review fixture</title><link rel="icon" href="data:,"></head><body><canvas id="noise" style="position:fixed;inset:0;z-index:-1"></canvas><main><label>Private email<input type="email"></label><button id="action">Apply settings</button></main></body></html>',
    )
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
let context, worker, panel
let phase = 'bootstrap'
const budget = 20000
const command = (type, extra = {}) =>
  panel.evaluate(
    ({ type, extra }) => chrome.runtime.sendMessage({ type, ...extra }),
    { type, extra },
  )
const state = () =>
  worker.evaluate(async () => {
    const s = await chrome.storage.local.get([
      'capturedSteps',
      'captureReview',
      'captureSessionId',
    ])
    return {
      session: s.captureSessionId,
      phase: s.captureReview?.phase,
      revision: s.captureReview?.revision,
      title: s.captureReview?.title,
      saved: s.captureReview?.savedId,
      ids: (s.capturedSteps ?? []).map((step) => step.id),
    }
  })
const press = async (hook) => {
  const button = panel.locator(`[data-sd="${hook}"]`)
  await expect(button).toBeEnabled()
  await button.evaluate((button) => button.click())
}
async function hashes() {
  return worker.evaluate(async () => {
    const s = await chrome.storage.local.get(['capturedSteps', 'steps'])
    const result = {}
    for (const [index, step] of s.capturedSteps.entries()) {
      const bytes = await (
        await (await fetch(s.steps[index].screenshot)).blob()
      ).arrayBuffer()
      result[step.id] = [
        ...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      ]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    }
    return result
  })
}
try {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1800, height: 1800 },
    args: [
      '--js-flags=--expose-gc',
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  })
  context.setDefaultTimeout(budget)
  worker = await extensionWorker(context)
  const workerUrl = new URL(worker.url()),
    origin = `${workerUrl.protocol}//${workerUrl.host}`
  panel = await context.newPage()
  await panel.goto(`${origin}/sidepanel.html`)
  await expect(panel.locator('[data-sd=capture-start]')).toBeEnabled()
  const source = await context.newPage()
  await source.goto(`http://127.0.0.1:${server.address().port}`)
  await source.evaluate(() => {
    const canvas = document.querySelector('#noise')
    canvas.width = innerWidth
    canvas.height = innerHeight
    const ctx = canvas.getContext('2d'),
      pixels = ctx.createImageData(canvas.width, canvas.height)
    let seed = 1234567
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      pixels.data[i] = seed & 255
      pixels.data[i + 1] = (seed >>> 8) & 255
      pixels.data[i + 2] = (seed >>> 16) & 255
      pixels.data[i + 3] = 255
    }
    ctx.putImageData(pixels, 0, 0)
  })
  phase = 'large-capture'
  await press('capture-start')
  await expect
    .poll(async () => (await state()).phase, { timeout: budget })
    .toBe('recording')
  for (let index = 0; index < 24; index++) {
    await source.getByRole('button', { name: 'Apply settings' }).click()
    await expect
      .poll(async () => (await state()).ids.length, { timeout: budget })
      .toBe(index + 1)
    if ((index + 1) % 8 === 0)
      console.log(`Captured ${index + 1} large masked steps`)
  }
  const retained = await worker.evaluate(async () => {
    const s = await chrome.storage.local.get(['steps', 'capturedSteps'])
    return {
      bytes: s.steps.reduce((total, step) => total + step.screenshot.length, 0),
      allMasked: s.capturedSteps.every((step) =>
        step.redactions.some((r) => r.status === 'applied'),
      ),
    }
  })
  assert(
    retained.bytes > 64 * 1024 * 1024,
    'Exercise the existing runtime-message size boundary',
  )
  assert(retained.allMasked)
  const originalHashes = await hashes()
  await press('capture-review')
  await expect
    .poll(async () => (await state()).phase, { timeout: budget })
    .toBe('review')
  await expect(panel.locator('#status')).toHaveText(
    'Capture stopped. Review before saving.',
    { timeout: budget },
  )
  const before = await state()

  phase = 'large-write-acknowledgement'
  await worker.evaluate(() => {
    globalThis.sdReviewSet = chrome.storage.local.set
    const set = chrome.storage.local.set.bind(chrome.storage.local)
    chrome.storage.local.set = (patch) => {
      const large =
        patch.captureReview?.revision === 1 && patch.steps?.length === 24
      if (large) {
        globalThis.sdReviewWriting = true
        globalThis.gc()
      }
      const pending = set(patch)
      if (large) globalThis.gc()
      return pending
    }
  })
  await panel
    .locator('[data-sd-step="1"] [data-sd=capture-select-step]')
    .focus()
  await panel.keyboard.press('Alt+ArrowDown')
  await expect
    .poll(() => worker.evaluate(() => !!globalThis.sdReviewWriting), {
      timeout: budget,
    })
    .toBe(true)
  await worker.evaluate(() => {
    for (let i = 0; i < 3; i++) globalThis.gc()
  })
  await expect(panel.locator('#status')).toHaveText('Review updated.', {
    timeout: budget,
  })
  await worker.evaluate(() => {
    chrome.storage.local.set = globalThis.sdReviewSet
    delete globalThis.sdReviewSet
    delete globalThis.sdReviewWriting
  })
  assert.equal((await state()).ids[1], before.ids[0])
  assert.equal((await state()).revision, 1)
  assert.deepEqual(await hashes(), originalHashes)
  console.log(
    'PASS large reorder acknowledgement during forced GC, committed order and all source hashes',
  )

  phase = 'lost-edit-acknowledgement'
  await panel.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime)
    chrome.runtime.sendMessage = async (message, ...rest) => {
      const reply = await send(message, ...rest)
      if (
        message.type === 'EDIT_REVIEW' &&
        reply.ok &&
        !globalThis.sdReviewDropped
      ) {
        globalThis.sdReviewDropped = true
        globalThis.sdReviewRequest = message
        throw new Error('Simulated lost review acknowledgement')
      }
      return reply
    }
  })
  await panel
    .locator('[data-sd-step="1"] [data-sd=capture-select-step]')
    .focus()
  await panel.keyboard.press('Alt+ArrowDown')
  await expect
    .poll(async () => (await state()).revision, { timeout: budget })
    .toBe(2)
  await expect(panel.locator('#status')).toHaveText(
    'Operation could not finish. The capture is retained; refresh and retry.',
    { timeout: budget },
  )
  const oldRequest = await panel.evaluate(() => globalThis.sdReviewRequest)
  const committed = await state()
  await panel.reload()
  await expect(
    panel.getByRole('textbox', { name: 'Guide title' }),
  ).toBeVisible()
  const stale = await panel.evaluate(
    (request) => chrome.runtime.sendMessage(request),
    oldRequest,
  )
  assert.equal(stale.ok, false)
  assert.deepEqual((await state()).ids, committed.ids)
  assert.equal((await state()).revision, 2)
  assert.deepEqual(await hashes(), originalHashes)
  const later = await command('EDIT_REVIEW', {
    sessionId: committed.session,
    revision: 2,
    edit: { operation: 'title', title: 'Later reviewed title' },
  })
  assert.equal(later.ok, true)
  assert.equal(
    (
      await panel.evaluate(
        (request) => chrome.runtime.sendMessage(request),
        oldRequest,
      )
    ).ok,
    false,
  )
  assert.equal((await state()).title, 'Later reviewed title')
  assert.equal((await state()).revision, 3)
  console.log(
    'PASS deliberately lost edit reply, reopened order, rejected duplicate and preserved later edit',
  )

  phase = 'save-acknowledgement'
  // The guide title change must reach the actual controls before saving.
  await expect(panel.getByRole('textbox', { name: 'Guide title' })).toHaveValue(
    'Later reviewed title',
  )
  await panel.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime)
    chrome.runtime.sendMessage = async (message, ...rest) => {
      const reply = await send(message, ...rest)
      if (message.type === 'SAVE_CAPTURE' && reply.ok) {
        globalThis.sdSaveRequest = message
        globalThis.sdSavedId = reply.id
        throw new Error('Simulated lost save acknowledgement')
      }
      return reply
    }
  })
  await press('capture-save')
  await expect
    .poll(async () => (await state()).phase, { timeout: 60000 })
    .toBe('idle')
  await expect
    .poll(() => panel.evaluate(() => !!globalThis.sdSavedId), {
      timeout: budget,
    })
    .toBe(true)
  const saveRequest = await panel.evaluate(() => globalThis.sdSaveRequest)
  const savedId = await panel.evaluate(() => globalThis.sdSavedId)
  assert.equal(savedId, `capture-${before.session}`)
  await panel.reload()
  await expect(panel.locator('[data-sd=capture-start]')).toBeEnabled()
  assert.equal(
    (
      await panel.evaluate(
        (request) => chrome.runtime.sendMessage(request),
        saveRequest,
      )
    ).ok,
    false,
  )
  assert.equal((await state()).saved, savedId)
  console.log(
    'PASS deliberately lost save reply, durable saved identity and no duplicate capture retry',
  )
} catch (error) {
  console.error('Review acknowledgement smoke failure metadata', {
    phase,
    ...(await state()
      .then((s) => ({
        reviewPhase: s.phase,
        revision: s.revision,
        count: s.ids.length,
        saved: !!s.saved,
      }))
      .catch(() => ({ workerUnavailable: true }))),
    ...(panel && !panel.isClosed()
      ? {
          status: await panel
            .locator('#status')
            .textContent()
            .catch(() => 'unavailable'),
        }
      : {}),
  })
  throw error
} finally {
  await context?.close()
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
}
