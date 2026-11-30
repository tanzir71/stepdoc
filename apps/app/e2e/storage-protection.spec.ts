import { test, expect } from '@playwright/test'
import { hook, prepare } from './helpers'

test('storage smoke: persistence decline/grant feedback and all target transfer/download controls', async ({
  page,
}) => {
  // Browsers decide grants; test both outcomes without an interactive permission prompt.
  await page.addInitScript(() => {
    let attempts = 0,
      granted = false
    Object.defineProperty(navigator.storage, 'persisted', {
      configurable: true,
      value: async () => granted,
    })
    Object.defineProperty(navigator.storage, 'persist', {
      configurable: true,
      value: async () => (granted = ++attempts > 1),
    })
  })
  await prepare(page, false)
  await page.goto('/settings/storage')
  await expect(hook(page, 'storage-persistence')).toContainText('not enabled')
  await hook(page, 'storage-protect').click()
  await expect(hook(page, 'storage-feedback')).toContainText('did not grant')
  await expect(hook(page, 'storage-protect')).toBeEnabled()
  await hook(page, 'storage-protect').click()
  await expect(hook(page, 'storage-persistence')).toContainText(
    'Protected from automatic',
  )
  await expect(hook(page, 'storage-protect')).toBeDisabled()
  await hook(page, 'storage-check').click()
  await expect(hook(page, 'storage-persistence')).toContainText(
    'Protected from automatic',
  )
  for (const [target, file] of [
    ['browser', 'stepdoc-offline'],
    ['php-sqlite', 'stepdoc-php'],
    ['cloudflare', 'stepdoc-cloudflare'],
    ['node-postgres', 'stepdoc-node'],
  ]) {
    await expect(hook(page, `storage-download-${target}`)).toHaveAttribute(
      'href',
      `https://github.com/tanzir71/stepdoc/raw/refs/heads/main/site/downloads/${file}.zip`,
    )
    await expect(hook(page, `storage-migrate-${target}`)).toBeEnabled()
  }
  await hook(page, 'storage-migrate-cloudflare').click()
  await expect(page).toHaveURL(
    '/settings/storage?action=backup&target=cloudflare',
  )
  await expect(page.getByRole('dialog')).toContainText(
    'Existing guides are kept',
  )
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL('/settings/storage')
})
