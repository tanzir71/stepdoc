import { beforeAll, afterAll, it, expect } from 'vitest'
import { expect as browserExpect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import type { nodeFixture } from './node-fixture'
import { authBrowser } from './auth-browser'
let fixture: Awaited<ReturnType<typeof nodeFixture>>
beforeAll(async () => {
  const { nodeFixture } = await import('./node-fixture')
  fixture = await nodeFixture({ hostname: 'localhost' })
})
afterAll(async () => {
  await fixture?.close()
})

it('boots a private first owner through the existing recovery/passkey UI, pairs in Devices and signs in after restart without email', async () => {
  const owner = await fixture.firstOwner('first-owner@fixture.test')
  const native = await authBrowser(fixture)
  const { page } = native,
    errors: string[] = []
  page.on('pageerror', () => errors.push('Hosted runtime error'))
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? ''
    const kind = /^net::ERR_[A-Z_]+$/.test(failure) ? failure : 'unclassified'
    // These explicit navigations/unmounts cancel fetches and old-page images.
    // Real transport/CSP failures and completed static HTTP errors still fail.
    if (kind !== 'net::ERR_ABORTED')
      errors.push(`Hosted resource failed: ${request.resourceType()}:${kind}`)
  })
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname
    if (
      (path.includes('/assets/') || path.endsWith('/theme-init.js')) &&
      response.status() >= 400
    )
      errors.push(`Hosted static HTTP failure: ${response.status()}`)
  })
  const painted = async () => {
    await page.evaluate(() => document.fonts.ready)
    await browserExpect
      .poll(() =>
        page
          .locator('img:visible')
          .evaluateAll(
            (nodes) =>
              nodes.length > 0 &&
              nodes.every(
                (node) =>
                  (node as HTMLImageElement).complete &&
                  (node as HTMLImageElement).naturalWidth > 0,
              ),
          ),
      )
      .toBe(true)
  }
  try {
    await page.goto(fixture.server.origin + '/tools/')
    await browserExpect(
      page.locator('[data-sd=auth-method-recovery]'),
    ).toBeVisible()
    await browserExpect(
      page.locator('[data-sd=auth-method-email]'),
    ).toHaveCount(0)
    await page.locator('[data-sd=auth-method-recovery]').click()
    await page.locator('[data-sd=auth-email]').fill(owner.email)
    await page.locator('[data-sd=auth-code]').fill(owner.recoveryCode)
    await page.locator('[data-sd=auth-submit]').click()
    await browserExpect(page.locator('[data-sd=auth-enroll]')).toBeEnabled()
    await painted()
    expect(
      (await new AxeBuilder({ page }).analyze()).violations.map(
        (value) => value.id,
      ),
    ).toEqual([])
    await page.locator('[data-sd=auth-enroll]').click()
    await browserExpect(
      page.locator('[data-sd=auth-recovery-codes]'),
    ).toBeVisible()
    const codes = (await page
      .locator('[data-sd=auth-recovery-codes]')
      .textContent())!
      .trim()
      .split('\n')
    expect(codes.length === 10 && new Set(codes).size === 10).toBe(true)
    await page.locator('[data-sd=auth-recovery-saved]').check()
    await page.locator('[data-sd=auth-continue]').click()
    await browserExpect(page.locator('[data-sd=library-create]')).toBeVisible()
    await browserExpect(page.locator('[data-sd=storage-info]')).toContainText(
      'Node + Postgres',
    )
    await page.goto(fixture.server.origin + '/tools/settings/devices')
    await browserExpect(page.locator('[data-sd=pairing-create]')).toBeEnabled()
    await painted()
    expect(
      (await new AxeBuilder({ page }).analyze()).violations.map(
        (value) => value.id,
      ),
    ).toEqual([])
    await page.locator('[data-sd=pairing-create]').click()
    await browserExpect(page.locator('[data-sd=pairing-code]')).toBeVisible()
    expect(
      /^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(
        (await page
          .locator('[data-sd=pairing-code] .sd-sr-only')
          .textContent())!.trim(),
      ),
    ).toBe(true)
    const privateState = JSON.stringify(
      await fixture.inspect('SELECT * FROM recovery_codes'),
    )
    expect(
      [owner.recoveryCode, ...codes].some((code) =>
        privateState.includes(code),
      ),
    ).toBe(false)
    await fixture.restart()
    await page.reload()
    await browserExpect(page.locator('[data-sd=pairing-create]')).toBeEnabled()
    await page.locator('[data-sd=auth-logout]').click()
    await browserExpect(page.locator('[data-sd=auth-submit]')).toBeVisible()
    await page.locator('[data-sd=auth-submit]').click()
    await browserExpect(page.locator('[data-sd=pairing-create]')).toBeEnabled()
    await painted()
    expect(errors).toEqual([])
  } finally {
    await native.close()
  }
}, 90000)
