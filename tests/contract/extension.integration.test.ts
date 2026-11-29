import { beforeAll, afterAll, it, expect } from 'vitest'
import {
  chromium,
  expect as browserExpect,
  type BrowserContext,
} from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import AxeBuilder from '@axe-core/playwright'
import { readFile, writeFile } from 'node:fs/promises'
import { guideSchema } from '@stepdoc/schema'
import {
  apiDevicesSchema,
  apiPairingCodeSchema,
} from '@stepdoc/schema/storage-api'
import { phpFixture } from './php-fixture'
import { extensionWorker } from '../../apps/extension/scripts/extension-worker.mjs'
import { smtpFixture } from './smtp-fixture'
import { mailBindingFixture } from './mail-binding-fixture'
import type { workerFixture } from './worker-fixture'
import type { nodeFixture } from './node-fixture'

let fixture:
  | Awaited<ReturnType<typeof phpFixture>>
  | Awaited<ReturnType<typeof workerFixture>>
  | Awaited<ReturnType<typeof nodeFixture>>
let context: BrowserContext | undefined
let smtp:
  | Awaited<ReturnType<typeof smtpFixture>>
  | Awaited<ReturnType<typeof mailBindingFixture>>
const ownerEmail = 'owner@native-fixture.test'
let aiRequests = 0
let aiEndpoint = ''
const aiProvider = createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += String(chunk)
  const parsed = JSON.parse(body) as {
    messages: Array<{ role: string; content: string }>
  }
  const context = JSON.parse(
    parsed.messages.find((item) => item.role === 'user')!.content,
  ) as { steps: object[] }
  expect(context.steps.length).toBeGreaterThan(0)
  expect(body.includes('PRIVATE_TYPED_NATIVE_CAPTURE')).toBe(false)
  expect(JSON.stringify(context).includes('"screenshot"')).toBe(false)
  expect(body.includes('data:image/')).toBe(false)
  aiRequests++
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(
    JSON.stringify({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({
              suggestions: [
                {
                  kind: 'rewrite',
                  steps: [1],
                  title:
                    aiRequests === 1
                      ? 'AI-cleaned capture'
                      : 'AI-cleaned editor',
                  description: 'Review the next action.',
                },
              ],
            }),
          },
        },
      ],
    }),
  )
})
interface FixtureBrowserApi {
  storage: {
    local: { get(keys: string[]): Promise<Record<string, unknown>> }
  }
  tabs: {
    query(
      query: object,
    ): Promise<Array<{ id: number; windowId: number; url?: string }>>
    update(id: number, options: object): Promise<unknown>
  }
  windows: { update(id: number, options: object): Promise<unknown> }
}
beforeAll(async () => {
  await new Promise<void>((resolve) =>
    aiProvider.listen(0, '127.0.0.1', resolve),
  )
  const address = aiProvider.address()
  if (!address || typeof address === 'string')
    throw new Error('Missing local AI fixture')
  aiEndpoint = `http://127.0.0.1:${address.port}/v1/`
  if (process.env.STEPDOC_CONTRACT_TARGET === 'worker') {
    const { workerFixture } = await import('./worker-fixture')
    const mail = await mailBindingFixture()
    smtp = mail
    fixture = await workerFixture({
      hostname: 'localhost',
      mail,
      maxUploadBytes: 16 * 1024 * 1024,
    })
    await fixture.member(ownerEmail, 'owner', 'Native owner')
    return
  }
  smtp = await smtpFixture()
  if (process.env.STEPDOC_CONTRACT_TARGET === 'node') {
    const { nodeFixture } = await import('./node-fixture')
    fixture = await nodeFixture({
      hostname: 'localhost',
      smtpPort: smtp.port,
      maxUploadBytes: 16 * 1024 * 1024,
    })
    await fixture.member(ownerEmail, 'owner', 'Native owner')
    return
  }
  fixture = await phpFixture({
    hostname: 'localhost',
    smtpPort: smtp.port,
    maxUploadBytes: 16 * 1024 * 1024,
  })
  fixture.member(ownerEmail, 'owner', 'Native owner')
})
afterAll(async () => {
  await context?.close()
  await fixture?.close()
  await smtp?.close()
  await new Promise<void>((resolve) => aiProvider.close(() => resolve()))
})

it('pairs the real extension to the target, saves a large masked capture with scoped uploads, reopens and revokes its connection', async () => {
  const dir = fileURLToPath(
    new URL('../../apps/extension/.output/chrome-mv3/', import.meta.url),
  )
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1800, height: 1800 },
    args: [
      '--disable-gpu',
      `--disable-extensions-except=${dir}`,
      `--load-extension=${dir}`,
    ],
  })
  context.setDefaultTimeout(15000)
  const worker = await extensionWorker(context)
  await worker.evaluate(() => {
    const root = globalThis as unknown as Record<string, unknown>
    const chromeApi = root.chrome as {
      tabs: Record<string, (...args: unknown[]) => Promise<unknown>>
    }
    const trace: Array<{
      label: string
      started: number
      elapsed?: number
    }> = []
    const restore: Array<() => void> = []
    root.restoreCaptureStartupTrace = () => {
      for (const operation of restore) operation()
    }
    root.captureStartupTrace = () =>
      trace.map((item) => ({
        label: item.label,
        elapsed: item.elapsed ?? Date.now() - item.started,
        pending: item.elapsed === undefined,
      }))
    for (const method of ['sendMessage', 'captureVisibleTab', 'create']) {
      const raw = chromeApi.tabs[method]!
      const original = raw.bind(chromeApi.tabs)
      restore.push(() => {
        chromeApi.tabs[method] = raw
      })
      chromeApi.tabs[method] = async (...args) => {
        const record = {
          label:
            method === 'sendMessage'
              ? String((args[1] as { type?: string })?.type)
              : method,
          started: Date.now(),
          elapsed: undefined as number | undefined,
        }
        trace.push(record)
        if (trace.length > 64) trace.shift()
        try {
          return await original(...args)
        } finally {
          record.elapsed = Date.now() - record.started
        }
      }
    }
    const rawBitmap = createImageBitmap
    const bitmap = rawBitmap.bind(globalThis)
    restore.push(() => {
      root.createImageBitmap = rawBitmap
    })
    root.createImageBitmap = async (
      ...args: Parameters<typeof createImageBitmap>
    ) => {
      const record = {
        label: 'bitmap',
        started: Date.now(),
        elapsed: undefined as number | undefined,
      }
      trace.push(record)
      if (trace.length > 64) trace.shift()
      try {
        return await bitmap(...args)
      } finally {
        record.elapsed = Date.now() - record.started
      }
    }
    const convert = OffscreenCanvas.prototype.convertToBlob
    restore.push(() => {
      OffscreenCanvas.prototype.convertToBlob = convert
    })
    OffscreenCanvas.prototype.convertToBlob = async function (options) {
      const record = {
        label: 'encode:' + options?.type,
        started: Date.now(),
        elapsed: undefined as number | undefined,
      }
      trace.push(record)
      if (trace.length > 64) trace.shift()
      try {
        return await convert.call(this, options)
      } finally {
        record.elapsed = Date.now() - record.started
      }
    }
  })
  const workerUrl = new URL(worker.url()),
    origin = `${workerUrl.protocol}//${workerUrl.host}`
  const sourceUrl = 'http://127.0.0.1:48931/source'
  const source = await context.newPage()
  await source.route('http://127.0.0.1:48931/**', async (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><head><link rel="icon" href="data:,"></head><body><canvas id="noise" style="position:fixed;inset:0;z-index:-1"></canvas><main><label>Email <input id="email" type="email"></label><button id="one">One</button><button id="two">Two</button><button id="three">Three</button><button id="four">Four</button><button id="five">Five</button></main></body></html>',
    }),
  )
  await source.goto(sourceUrl)
  await source.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#noise')!
    canvas.width = innerWidth
    canvas.height = innerHeight
    const ctx = canvas.getContext('2d')!,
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
  const panel = await context.newPage()
  await panel.goto(`${origin}/sidepanel.html?view=pair`)
  await browserExpect(panel.locator('[data-sd=pair-server]')).toBeEnabled()
  const admin = (path: string, method = 'GET', body?: object) =>
    fetch(fixture.server.api + path, {
      method,
      headers: {
        Authorization: `Bearer ${fixture.owner.token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000),
    })
  const before = apiDevicesSchema.parse(await (await admin('devices')).json())
  const issued = await admin('pairing/codes', 'POST')
  expect(issued.status).toBe(201)
  const code = apiPairingCodeSchema
    .parse(await issued.json())
    .code.replace('-', '')
  await panel.locator('[data-sd=pair-server]').fill(fixture.server.api)
  for (let i = 0; i < 6; i++)
    await panel.locator(`[data-sd=pair-code-${i + 1}]`).fill(code[i]!)
  await panel.locator('[data-sd=pair-submit]').click()
  await browserExpect(
    panel.getByRole('heading', { name: 'Server paired', exact: true }),
  ).toBeVisible()
  await panel.locator('[data-sd=pair-test]').click()
  await browserExpect(
    panel.getByText('Connection checked', { exact: true }),
  ).toBeVisible({ timeout: 15000 })
  const devices = apiDevicesSchema.parse(await (await admin('devices')).json())
  const added = devices.filter(
    (device) => !before.some((previous) => previous.id === device.id),
  )
  expect(added.length).toBe(1)
  const device = added[0]!
  expect(/^[a-f0-9]{32}$/.test(device.id)).toBe(true)
  expect(device.kind).toBe('extension')
  expect(device.scopes).toEqual(['capture:write', 'guides:read'])
  expect(
    await fixture.inspect(
      `SELECT extension_id FROM tokens WHERE id='${device.id}'`,
    ),
  ).toEqual([{ extension_id: origin }])
  await panel.reload()
  await browserExpect(
    panel.getByText('Connection checked', { exact: true }),
  ).toBeVisible()
  await panel.locator('[data-sd=pair-test]').click()
  await browserExpect(panel.locator('[data-sd=pair-status]')).toHaveText(
    'Connection checked.',
  )

  await panel.locator('[data-sd=pair-back]').click()
  await panel.locator('[data-sd=capture-destination-server]').click()
  // This is the side-panel surface. Its source is the active tab in the focused
  // window; the explicit picker belongs to surface=tab controls.
  const sourceTab = await worker.evaluate(async (url) => {
    const api = (globalThis as unknown as { chrome: FixtureBrowserApi }).chrome
    return (await api.tabs.query({})).find((tab) => tab.url === url)
  }, sourceUrl)
  expect(sourceTab).toBeTruthy()
  await source.bringToFront()
  await worker.evaluate(async (tab) => {
    const api = (globalThis as unknown as { chrome: FixtureBrowserApi }).chrome
    await api.windows.update(tab.windowId, { focused: true })
    await api.tabs.update(tab.id, { active: true })
  }, sourceTab!)
  const press = async (name: string) => {
    await browserExpect(panel.locator(`[data-sd=${name}]`)).toBeEnabled()
    await panel
      .locator(`[data-sd=${name}]`)
      .evaluate((element) => (element as HTMLButtonElement).click())
  }
  const phase = () =>
    worker.evaluate(async () => {
      const api = (globalThis as unknown as { chrome: FixtureBrowserApi })
        .chrome
      return (await api.storage.local.get(['captureReview'])).captureReview as
        | {
            phase?: string
          }
        | undefined
    })
  await press('capture-start')
  await browserExpect
    .poll(async () => (await phase())?.phase, { timeout: 20000 })
    .toBe('recording')
    .catch(async (error) => {
      console.log('Capture startup metadata', {
        trace: await worker.evaluate(() =>
          (
            globalThis as unknown as {
              captureStartupTrace: () => unknown
            }
          ).captureStartupTrace(),
        ),
        source: await source.evaluate(() => ({
          visibility: document.visibilityState,
          focused: document.hasFocus(),
        })),
      })
      throw error
    })
  await panel.bringToFront()
  await browserExpect(panel.locator('[data-sd=capture-review]')).toBeEnabled()
  await source.bringToFront()
  await source.locator('#email').fill('PRIVATE_TYPED_NATIVE_CAPTURE')
  let expected = 1
  for (const button of ['one', 'two', 'three', 'four', 'five']) {
    await source.locator(`#${button}`).click()
    expected++
    await browserExpect
      .poll(
        async () =>
          worker.evaluate(async () => {
            const api = (globalThis as unknown as { chrome: FixtureBrowserApi })
              .chrome
            return (
              (await api.storage.local.get(['capturedSteps']))
                .capturedSteps as unknown[]
            ).length
          }),
        { timeout: 20000 },
      )
      .toBe(expected)
      .catch(async (error: unknown) => {
        const diagnostic = await worker.evaluate(async () => {
          const api = (globalThis as unknown as { chrome: FixtureBrowserApi })
            .chrome
          const state = await api.storage.local.get([
            'captureReview',
            'captureError',
            'recording',
            'steps',
            'capturedSteps',
          ])
          return {
            phase: (state.captureReview as { phase?: string } | undefined)
              ?.phase,
            error: state.captureError,
            recording: state.recording,
            count: (state.capturedSteps as unknown[] | undefined)?.length,
            retainedBytes: (
              state.steps as Array<{ screenshot: string }> | undefined
            )?.reduce((sum, step) => sum + step.screenshot.length, 0),
          }
        })
        console.log('Native capture metadata after failed action', diagnostic)
        throw error
      })
  }
  await press('capture-review')
  await browserExpect
    .poll(async () => (await phase())?.phase, { timeout: 20000 })
    .toBe('review')
  expect(aiRequests).toBe(0)
  const aiConfigured = await admin('settings/ai', 'PUT', {
    enabled: true,
    provider: 'local',
    model: 'native-fixture-model',
    baseUrl: aiEndpoint,
    version: 0,
  })
  expect(aiConfigured.status).toBe(200)
  await aiConfigured.arrayBuffer()
  await panel.locator('[data-sd=ai-review-open]').click()
  await panel.locator('[data-sd=ai-review-request]').click()
  await browserExpect(panel.locator('[data-sd=ai-review-select]')).toBeVisible()
  expect((await new AxeBuilder({ page: panel }).analyze()).violations).toEqual(
    [],
  )
  await browserExpect(panel.locator('[data-sd=ai-review-apply]')).toBeDisabled()
  await panel.locator('[data-sd=ai-review-select]').check()
  await panel.locator('[data-sd=ai-review-apply]').click()
  await browserExpect(
    panel.getByRole('dialog', { name: 'Review AI suggestions' }),
  )
    .not.toBeVisible()
    .catch(async (error) => {
      const metadata = await worker.evaluate(async () => {
        const api = (globalThis as unknown as { chrome: FixtureBrowserApi })
          .chrome
        const state = await api.storage.local.get([
          'captureReview',
          'capturedSteps',
          'steps',
        ])
        return {
          phase: performance
            .getEntriesByName('stepdoc:capture:review')
            .map((entry) => (entry as PerformanceMark).detail)
            .filter((value) => typeof value === 'string')
            .slice(-1),
          revision: (state.captureReview as { revision?: number })?.revision,
          count: (state.capturedSteps as unknown[])?.length,
          images: (state.steps as unknown[])?.length,
        }
      })
      console.log('AI apply acknowledgement metadata', metadata)
      throw error
    })
  expect(aiRequests).toBe(1)
  const retained = await worker.evaluate(async () => {
    const api = (globalThis as unknown as { chrome: FixtureBrowserApi }).chrome
    const state = await api.storage.local.get([
      'captureSessionId',
      'steps',
      'capturedSteps',
      'captureReview',
    ])
    const frames = state.steps as Array<{ screenshot: string }>
    const firstImage = (
      state.capturedSteps as Array<{
        screenshot?: { width: number; height: number }
      }>
    )[0]?.screenshot
    const hashes: string[] = []
    for (const frame of frames) {
      const file = await (await fetch(frame.screenshot)).blob()
      const hash = new Uint8Array(
        await crypto.subtle.digest('SHA-256', await file.arrayBuffer()),
      )
      hashes.push(
        [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
      )
    }
    return {
      sessionId: state.captureSessionId as string,
      total: frames.reduce((sum, frame) => sum + frame.screenshot.length, 0),
      hashes,
      imageWidth: firstImage?.width,
      imageHeight: firstImage?.height,
      privateText: JSON.stringify(state).includes(
        'PRIVATE_TYPED_NATIVE_CAPTURE',
      ),
      destination: (
        state.captureReview as { destination?: { kind?: string } } | undefined
      )?.destination?.kind,
    }
  })
  expect(retained.privateText).toBe(false)
  expect(retained.destination).toBe('server')
  expect(retained.total).toBeGreaterThan(10 * 1024 * 1024)
  const id = `capture-${retained.sessionId}`
  expect(id).toMatch(/^capture-[a-f0-9-]{36}$/)
  // Six noisy full-resolution pairs are prepared/uploaded sequentially. The
  // native trace showed 10/12 uploads at 30s, including a six-second encode.
  const opened = context.waitForEvent('page', { timeout: 60000 })
  void opened.catch(() => {})
  await press('capture-save')
  await browserExpect
    .poll(async () => (await phase())?.phase, { timeout: 60000 })
    .toBe('idle')
    .catch(async (error) => {
      console.log('Save boundary metadata', {
        trace: await worker.evaluate(() =>
          (
            globalThis as unknown as {
              captureStartupTrace: () => unknown
            }
          ).captureStartupTrace(),
        ),
        hasEditor: context!
          .pages()
          .some((page) =>
            page.url().startsWith(fixture.server.origin + '/tools/g/'),
          ),
      })
      throw error
    })
  await worker.evaluate(() =>
    (
      globalThis as unknown as { restoreCaptureStartupTrace: () => void }
    ).restoreCaptureStartupTrace(),
  )
  const editor = await opened
  const stored = await admin(`guides/${id}`)
  expect(stored.status).toBe(200)
  const saved = guideSchema.parse(await stored.json())
  // Prove actual worker transfers at the PHP storage boundary: every committed
  // image key must come from this paired device's multipart staging audit.
  expect(
    await fixture.inspect(
      `SELECT COUNT(*) AS n FROM audit_log WHERE action='capture.blob' AND member_id='token:${device.id}' AND subject IN (SELECT key FROM blobs WHERE guide_id='${id}')`,
    ),
  ).toEqual([{ n: 12 }])
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThan(32768)
  expect(saved.steps).toHaveLength(6)
  expect(saved.steps[0]!.value?.kind).toBe('secret')
  expect(
    saved.steps.some((step) =>
      step.redactions.some((mask) => mask.status === 'applied'),
    ),
  ).toBe(true)
  expect(JSON.stringify(saved)).not.toContain('PRIVATE_TYPED_NATIVE_CAPTURE')
  for (const [index, step] of saved.steps.entries()) {
    const response = await admin(`blobs/${step.screenshot!.original!}`)
    expect(response.status).toBe(200)
    expect(
      createHash('sha256')
        .update(Buffer.from(await response.arrayBuffer()))
        .digest('hex'),
    ).toBe(retained.hashes[index])
  }
  expect(
    await fixture.inspect(
      `SELECT COUNT(*) AS n FROM guide_versions WHERE guide_id='${id}'`,
    ),
  ).toEqual([{ n: 1 }])
  // Follow the extension-created editor tab through actual hosted sign-in.
  // The extension's scoped token stays private; the page uses its own cookie.
  await browserExpect(editor).toHaveURL(
    `${fixture.server.origin}/tools/g/${id}/edit`,
  )
  await browserExpect(editor.locator('[data-sd=auth-submit]')).toBeVisible()
  await editor.locator('[data-sd=auth-method-email]').click()
  await editor.locator('[data-sd=auth-email]').fill(ownerEmail)
  await editor.locator('[data-sd=auth-submit]').click()
  await browserExpect(editor.locator('[data-sd=auth-code]')).toBeVisible()
  await editor.locator('[data-sd=auth-code]').fill(smtp.code(ownerEmail))
  await editor.locator('[data-sd=auth-submit]').click()
  await browserExpect(editor.locator('[data-sd=auth-continue]')).toBeEnabled()
  await editor.locator('[data-sd=auth-continue]').click()
  await browserExpect(editor.locator('[data-sd=step-title]')).toBeVisible()
  await editor.locator('[data-sd=ai-cleanup]').click()
  await editor.locator('[data-sd=ai-review-open]').click()
  await editor.locator('[data-sd=ai-review-request]').click()
  await browserExpect(
    editor.locator('[data-sd=ai-review-select]'),
  ).toBeVisible()
  expect((await new AxeBuilder({ page: editor }).analyze()).violations).toEqual(
    [],
  )
  await editor.locator('[data-sd=ai-review-select]').check()
  await editor.locator('[data-sd=ai-review-apply]').click()
  await editor.locator('[data-sd=cleanup-cancel]').click()
  await browserExpect(editor.locator('[data-sd=step-title]')).toHaveValue(
    'AI-cleaned editor',
  )
  await editor.keyboard.press('Control+s')
  await browserExpect(
    editor.locator('[data-sd=editor-save-status]'),
  ).toContainText('Saved ·')
  expect(aiRequests).toBe(2)
  const settings = await context.newPage()
  await settings.setViewportSize({ width: 1440, height: 900 })
  await settings.goto(fixture.server.origin + '/tools/settings/ai')
  await browserExpect(
    settings.locator('[data-sd=ai-settings-model]'),
  ).toHaveValue('native-fixture-model')
  await browserExpect(
    settings.locator('[data-sd=ai-settings-key]'),
  ).toHaveValue('')
  expect(
    (await settings.locator('.ai-provider-card').boundingBox())?.width,
  ).toBe(380)
  const contextIcon = settings.locator('[data-asset=ai-context]')
  expect(await contextIcon.boundingBox()).toMatchObject({
    width: 18,
    height: 18,
  })
  const iconUrl = await contextIcon.evaluate(
    (node) =>
      getComputedStyle(node)
        .getPropertyValue('--sd-icon-image')
        .match(/url\(["']?(.*?)["']?\)/)?.[1],
  )
  expect(iconUrl).toBeTruthy()
  const iconResponse = await settings.request.get(
    new URL(iconUrl!, settings.url()).href,
  )
  expect(iconResponse.status()).toBe(200)
  expect((await iconResponse.body()).byteLength).toBeGreaterThan(100)
  expect(
    (await new AxeBuilder({ page: settings }).analyze()).violations,
  ).toEqual([])
  await settings
    .locator('[data-sd=ai-settings-model]')
    .fill('native-configured-model')
  const settingSaved = settings.waitForResponse(
    (reply) =>
      reply.url().endsWith('/settings/ai') &&
      reply.request().method() === 'PUT' &&
      reply.status() === 200,
  )
  await settings.locator('[data-sd=ai-settings-save]').click()
  await settingSaved
  await browserExpect(
    settings.locator('[data-sd=ai-settings-status]'),
  ).toHaveText('AI provider settings saved.')
  await settings.reload()
  await browserExpect(
    settings.locator('[data-sd=ai-settings-model]'),
  ).toHaveValue('native-configured-model')
  for (const mode of ['light', 'dark', 'mobile']) {
    await settings.evaluate((theme) => {
      document.documentElement.dataset.theme =
        theme === 'dark' ? 'dark' : 'light'
    }, mode)
    if (mode === 'mobile')
      await settings.setViewportSize({ width: 390, height: 844 })
    expect(
      await settings.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    expect(
      (await new AxeBuilder({ page: settings }).analyze()).violations,
    ).toEqual([])
    if (
      !process.env.STEPDOC_CONTRACT_TARGET ||
      process.env.STEPDOC_CONTRACT_TARGET === 'php'
    ) {
      let tree = await settings.locator('body').ariaSnapshot()
      tree = tree.replaceAll(aiEndpoint, '<provider-api>')
      const treePath = new URL(
        `../../docs/v2/screens/w10-ai-${mode}.aria.txt`,
        import.meta.url,
      )
      if (process.env.STEPDOC_UPDATE_SCREENS === '1')
        await writeFile(treePath, tree + '\n')
      else
        expect(tree + '\n').toBe(
          (await readFile(treePath, 'utf8')).replaceAll('\r\n', '\n'),
        )
      await settings.screenshot({
        fullPage: true,
        path: fileURLToPath(
          new URL(`../../docs/v2/screens/w10-ai-${mode}.png`, import.meta.url),
        ),
      })
    }
  }
  await settings.close()
  await browserExpect(
    editor.locator('[data-sd=canvas-image] img'),
  ).toBeVisible()
  await editor.locator('[data-sd=export-open]').click()
  await editor.locator('[data-sd=export-format-docx]').check()
  for (const format of await editor
    .locator('[data-sd^=export-format-]')
    .all()) {
    if (
      (await format.getAttribute('data-sd')) !== 'export-format-docx' &&
      (await format.isChecked())
    )
      await format.uncheck()
  }
  const downloaded = editor.waitForEvent('download', { timeout: 30000 })
  await editor.locator('[data-sd=export-download]').click()
  const documentPath = await (await downloaded).path()
  expect(documentPath).toBeTruthy()
  const docxBytes = await readFile(documentPath!)
  expect(docxBytes.subarray(0, 4).toString('hex')).toBe('504b0304')
  expect(docxBytes.includes(Buffer.from('word/document.xml'))).toBe(true)
  await editor.locator('[data-sd=export-close]').click()
  expect(retained.imageWidth).toBeGreaterThan(1700)
  expect(saved.steps[0]!.screenshot?.width).toBe(retained.imageWidth)
  expect(saved.steps[0]!.screenshot?.height).toBe(retained.imageHeight)
  expect(
    await editor
      .locator('[data-sd=canvas-image] img')
      .evaluate((node) => (node as HTMLImageElement).naturalWidth),
  ).toBe(retained.imageWidth)
  expect(
    await editor
      .locator('[data-sd=canvas-image] img')
      .evaluate((node) => (node as HTMLImageElement).naturalHeight),
  ).toBe(retained.imageHeight)
  await editor
    .locator('[data-sd=step-title]')
    .fill('Edited in the PHP-hosted app')
  await editor.keyboard.press('Control+s')
  await browserExpect(
    editor.locator('[data-sd=editor-save-status]'),
  ).toContainText('Saved ·')
  await browserExpect
    .poll(
      async () =>
        guideSchema.parse(await (await admin(`guides/${id}`)).json()).steps[0]!
          .title,
    )
    .toBe('Edited in the PHP-hosted app')
  await editor.reload()
  await browserExpect(editor.locator('[data-sd=step-title]')).toHaveValue(
    'Edited in the PHP-hosted app',
  )
  await browserExpect(
    editor.locator('[data-sd=canvas-image] img'),
  ).toBeVisible()
  await browserExpect(
    panel.locator('[data-sd=capture-recent]'),
  ).toHaveAttribute('href', `${fixture.server.origin}/tools/g/${id}/edit`)
  await panel.locator('[data-sd=capture-pair]').click()
  await browserExpect(panel.locator('[data-sd=pair-test]')).toBeEnabled()
  const revoked = await admin(`devices/${device.id}`, 'DELETE')
  expect(revoked.status).toBe(204)
  await panel.locator('[data-sd=pair-test]').click()
  await browserExpect(
    panel.getByText('Access revoked', { exact: true }),
  ).toBeVisible()
  await browserExpect(panel.locator('[data-sd=pair-status]')).toContainText(
    'no longer has server access',
  )
})
