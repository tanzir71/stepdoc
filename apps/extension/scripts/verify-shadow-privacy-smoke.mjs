import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { extensionWorker } from './extension-worker.mjs'
import { unzip, workspace } from '../../../scripts/release/archive.mjs'

// Only the recorded rich-text -> shadow transition and a frame privacy boundary.
await mkdir(join(workspace, 'test-results'), { recursive: true })
const directory = await mkdtemp(
  join(workspace, 'test-results/shadow-privacy-smoke-'),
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
const style =
  'width:200px;height:32px;background:repeating-linear-gradient(90deg,black 0px,black 1px,white 1px,white 2px)'
const child = (name) =>
  `<!doctype html><html lang="en"><head><title>Frame fixture</title></head><body><div id="frame-shadow"></div><script>document.querySelector('#frame-shadow').attachShadow({mode:'open'}).innerHTML='<label>${name} shadow field <input id="frame-input" style="${style}"></label><button id="frame-action">${name} shadow action</button>'</script></body></html>`
const other = createServer((_request, response) =>
  response.writeHead(200, { 'content-type': 'text/html' }).end(child('Cross')),
)
await new Promise((done) => other.listen(0, '127.0.0.1', done))
const cross = `http://127.0.0.1:${other.address().port}`
const server = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html' })
  if (request.url.startsWith('/same')) {
    response.end(child('Same'))
    return
  }
  response.end(
    `<!doctype html><html lang="en"><head><title>Shadow privacy fixture</title><style>body{margin:16px}iframe{display:block;width:700px;height:150px;margin-top:16px}#rich{width:300px;min-height:32px;border:1px solid}</style></head><body><main><div id="rich" role="textbox" contenteditable="true" aria-label="Rich notes"></div><button id="next">Next action</button><div id="shadow"></div><iframe id="same" title="Same-origin fixture" src="/same"></iframe><iframe id="cross" title="Cross-origin fixture" src="${cross}/cross"></iframe></main><script>document.querySelector('#shadow').attachShadow({mode:'open'}).innerHTML='<label>Shadow field <input id="shadow-input" style="${style}"></label><button id="shadow-action">Shadow action</button>'</script></body></html>`,
  )
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
let context, worker, panel
let phase = 'bootstrap'
const budget = 20000
try {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1100, height: 1000 },
    args: [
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
  await source.goto(`http://127.0.0.1:${server.address().port}/source`)
  await expect(
    source.frameLocator('#cross').getByLabel('Cross shadow field'),
  ).toBeVisible()
  const command = (type) =>
    panel.evaluate((type) => chrome.runtime.sendMessage({ type }), type)
  const state = () =>
    worker.evaluate(async () => {
      const s = await chrome.storage.local.get([
        'captureReview',
        'recording',
        'captureError',
        'capturedSteps',
      ])
      return {
        phase: s.captureReview?.phase,
        recording: !!s.recording,
        failed: !!s.captureError,
        count: s.capturedSteps?.length ?? 0,
      }
    })
  const press = async (hook) => {
    const button = panel.locator(`[data-sd="${hook}"]`)
    await expect(button).toBeEnabled()
    await button.evaluate((button) => button.click())
  }
  await worker.evaluate(() => {
    globalThis.sdPrivacySend = chrome.tabs.sendMessage.bind(chrome.tabs)
    globalThis.sdPrivacyHistory = []
    chrome.tabs.sendMessage = (tabId, message, options) => {
      if (message.type === 'STATE') {
        globalThis.sdPrivacyHistory.push({ tabId, message })
        globalThis.sdPrivacyHistory = globalThis.sdPrivacyHistory.slice(-60)
      }
      return globalThis.sdPrivacySend(tabId, message, options)
    }
  })
  async function start(replay = false) {
    assert.equal((await command('CANCEL')).ok, true)
    await source.bringToFront()
    await press('capture-start')
    await expect
      .poll(async () => (await state()).phase, { timeout: budget })
      .toBe('recording')
    // Wait for the actual Start command to settle before the trusted input.
    await expect(panel.locator('[data-sd=capture-review]')).toBeEnabled()
    if (replay) {
      const result = await worker.evaluate(async () => {
        const s = await chrome.storage.local.get([
          'captureTabId',
          'captureSessionId',
          'captureStateRevision',
        ])
        const old = globalThis.sdPrivacyHistory.filter(
          (h) =>
            h.tabId === s.captureTabId &&
            h.message.stateRevision < s.captureStateRevision,
        )
        const stopped = old.findLast((h) => !h.message.recording)
        const retired = old.findLast(
          (h) =>
            h.message.recording && h.message.sessionId !== s.captureSessionId,
        )
        if (!stopped || !retired)
          throw new Error('Missing actual old recorder snapshots')
        const frames = await chrome.webNavigation.getAllFrames({
          tabId: s.captureTabId,
        })
        let rejected = 0
        for (const h of [stopped, retired])
          for (const frame of frames) {
            const reply = await globalThis.sdPrivacySend(
              s.captureTabId,
              h.message,
              { frameId: frame.frameId },
            )
            if (reply?.ok === false) rejected++
          }
        return { frames: frames.length, rejected }
      })
      assert.equal(result.frames, 3)
      assert.equal(result.rejected, 6)
    }
    await source.bringToFront()
  }
  async function finish(
    fieldName,
    actionName,
    field,
    expectedFrame = [],
    expectedShadow = [],
  ) {
    await expect
      .poll(
        async () => ((await state()).failed ? 'failed' : (await state()).count),
        { timeout: budget },
      )
      .toBe(2)
    const bounds = await field.boundingBox(),
      width = await source.evaluate(() => innerWidth)
    assert(bounds)
    const result = await worker.evaluate(
      async ({ bounds, width }) => {
        const s = await chrome.storage.local.get(['capturedSteps', 'steps'])
        const first = s.capturedSteps[0]
        const image = await createImageBitmap(
          await (await fetch(s.steps[0].screenshot)).blob(),
        )
        const ratio = image.width / width
        const x = Math.floor((bounds.x + bounds.width / 2) * ratio),
          y = Math.floor((bounds.y + bounds.height / 2) * ratio)
        const canvas = new OffscreenCanvas(image.width, image.height),
          ctx = canvas.getContext('2d')
        ctx.drawImage(image, 0, 0)
        image.close()
        const pixels = ctx.getImageData(x, y, 4, 1).data
        return {
          actions: s.capturedSteps.map((step) => [
            step.action,
            step.target?.name,
          ]),
          frame: first.target?.frame ?? [],
          shadow: first.target?.shadowPath ?? [],
          reference:
            ['variable', 'secret'].includes(first.value?.kind) &&
            !('literal' in first.value),
          privateData: JSON.stringify(s).includes('PRIVATE_FOCUSED_'),
          aligned: s.steps.length === s.capturedSteps.length,
          masked: first.redactions.some(
            (r) =>
              r.status === 'applied' &&
              r.rect.x <= x &&
              r.rect.y <= y &&
              r.rect.x + r.rect.width > x &&
              r.rect.y + r.rect.height > y,
          ),
          // WebP is lossy: equal source tiles need not decode to equal RGB.
          // The raw fixture alternates black/white pixels; masking removes
          // those sharp edges, even across neighbouring pixelation tiles.
          pixelated: [4, 8, 12].every((at) =>
            [0, 1, 2].every(
              (c) => Math.abs(pixels[at + c] - pixels[at - 4 + c]) < 128,
            ),
          ),
        }
      },
      { bounds, width },
    )
    assert.deepEqual(result.actions, [
      ['fill', fieldName],
      ['click', actionName],
    ])
    assert.deepEqual(result.frame, expectedFrame)
    assert.deepEqual(result.shadow, expectedShadow)
    if (
      !result.reference ||
      result.privateData ||
      !result.aligned ||
      !result.masked ||
      !result.pixelated
    )
      console.error('Privacy check flags', {
        reference: result.reference,
        privateData: result.privateData,
        aligned: result.aligned,
        masked: result.masked,
        pixelated: result.pixelated,
      })
    assert.equal(result.reference, true, 'Fill uses a runtime reference')
    assert.equal(result.privateData, false, 'Typed data is absent')
    assert.equal(result.aligned, true, 'Images and metadata align')
    assert.equal(result.masked, true, 'The field is covered by an applied mask')
    assert.equal(result.pixelated, true, 'The field sample is pixelated')
    await press('capture-review')
    await expect
      .poll(async () => (await state()).phase, { timeout: budget })
      .toBe('review')
  }
  phase = 'prior-contenteditable'
  await start()
  await source
    .getByRole('textbox', { name: 'Rich notes' })
    .fill('PRIVATE_FOCUSED_RICH')
  await source.getByRole('button', { name: 'Next action' }).click()
  await finish('Rich notes', 'Next action', source.locator('#rich'))

  phase = 'shadow-after-stale-frame-states'
  await start(true)
  await source
    .getByLabel('Shadow field', { exact: true })
    .fill('PRIVATE_FOCUSED_SHADOW')
  await source
    .getByRole('button', { name: 'Shadow action', exact: true })
    .click()
  await finish(
    'Shadow field',
    'Shadow action',
    source.locator('#shadow-input'),
    [],
    ['#shadow'],
  )
  console.log(
    'PASS recorded contenteditable-to-shadow transition with rejected stale states in all three frames, ordered references and masked pixels',
  )

  phase = 'cross-origin-shadow'
  await start()
  const child = source.frameLocator('#cross')
  await child.getByLabel('Cross shadow field').fill('PRIVATE_FOCUSED_CROSS')
  await child.getByRole('button', { name: 'Cross shadow action' }).click()
  await finish(
    'Cross shadow field',
    'Cross shadow action',
    child.locator('#frame-input'),
    ['#cross'],
    ['#frame-shadow'],
  )
  console.log(
    'PASS cross-origin shadow field metadata, fill-before-click order and top-image privacy mask',
  )

  phase = 'unavailable-frame-metadata'
  assert.equal((await command('CANCEL')).ok, true)
  await worker.evaluate(() => {
    chrome.tabs.sendMessage = (tabId, message, options) => {
      if (message.type === 'FRAME_SNAPSHOT' && options?.frameId === 0) {
        globalThis.sdPrivacyDenied = true
        return Promise.resolve({ nonce: message.nonce })
      }
      return globalThis.sdPrivacySend(tabId, message, options)
    }
  })
  await source.bringToFront()
  assert.equal((await command('START_CAPTURE')).ok, false)
  assert.equal(await worker.evaluate(() => !!globalThis.sdPrivacyDenied), true)
  const blocked = await state()
  assert.equal(blocked.recording, false)
  assert.equal(blocked.count, 0)
  await worker.evaluate(() => {
    chrome.tabs.sendMessage = globalThis.sdPrivacySend
    delete globalThis.sdPrivacySend
    delete globalThis.sdPrivacyHistory
    delete globalThis.sdPrivacyDenied
  })
  console.log(
    'PASS missing top-frame metadata blocks capture without recording steps',
  )
} catch (error) {
  console.error('Shadow privacy smoke failure metadata', {
    phase,
    ...(await worker
      ?.evaluate(async () => {
        const s = await chrome.storage.local.get([
          'captureReview',
          'recording',
          'captureError',
          'capturedSteps',
        ])
        return {
          reviewPhase: s.captureReview?.phase,
          recording: !!s.recording,
          failed: !!s.captureError,
          count: s.capturedSteps?.length ?? 0,
        }
      })
      .catch(() => ({ workerUnavailable: true }))),
  })
  throw error
} finally {
  await context?.close()
  for (const item of [server, other]) {
    item.closeAllConnections()
    await new Promise((done) => item.close(done))
  }
}
