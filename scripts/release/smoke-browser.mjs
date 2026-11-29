import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { get } from 'node:http'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkRelease } from './package.mjs'
import { extract, workspace, unzip } from './archive.mjs'

const { chromium, expect } = createRequire(
  join(workspace, 'apps/app/package.json'),
)('@playwright/test')
await checkRelease()
await mkdir(join(workspace, 'test-results'), { recursive: true })
const directory = await mkdtemp(
  join(workspace, 'test-results/release-browser-'),
)
await extract(
  await readFile(join(workspace, 'site/downloads/stepdoc-browser.zip')),
  directory,
)
let child, browser
try {
  child = spawn(
    process.execPath,
    [join(directory, 'serve.mjs'), '--port', '0'],
    { cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const origin = await new Promise((accept, reject) => {
    let text = ''
    const timer = setTimeout(
      () => reject(new Error('Packaged server startup timed out')),
      10_000,
    )
    child.stdout.on('data', (bytes) => {
      text = (text + bytes.toString('utf8')).slice(-4096)
      const match = /StepDoc browser app: (http:\/\/127\.0\.0\.1:\d+)/.exec(
        text,
      )
      if (match) {
        clearTimeout(timer)
        accept(match[1])
      }
    })
    child.once('error', () => {
      clearTimeout(timer)
      reject(new Error('Packaged server failed to start'))
    })
    child.once('exit', () => {
      clearTimeout(timer)
      reject(new Error('Packaged server stopped during startup'))
    })
  })
  const deniedHost = await new Promise((accept, reject) => {
    const request = get(
      origin + '/',
      { headers: { Host: 'untrusted.example' } },
      (response) => {
        response.resume()
        accept(response.statusCode)
      },
    )
    request.once('error', reject)
    request.setTimeout(2000, () =>
      request.destroy(new Error('Local host probe timed out')),
    )
  })
  assert.equal(deniedHost, 403)
  assert.equal((await fetch(origin + '/api/v1/health')).status, 404)
  assert.equal((await fetch(origin + '/%2e%2e%2fpackage.json')).status, 400)
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  const failures = []
  page.on('pageerror', () => failures.push('Browser runtime failure'))
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url.startsWith(origin + '/') || /^(data:|blob:)/.test(url))
      return route.continue()
    failures.push('External resource request')
    return route.abort()
  })
  await page.goto(origin)
  await expect(
    page.getByRole('heading', { name: 'Your library is ready' }),
  ).toBeVisible()
  await page.locator('[data-sd=library-create-empty]').click()
  await page
    .locator('[data-sd=guide-create-title]')
    .fill('Packaged browser smoke')
  await page
    .locator('[data-sd=guide-create-instruction]')
    .fill('Check the local browser app')
  await page.locator('[data-sd=guide-create-submit]').click()
  await page.locator('[data-sd=guide-edit]').click()
  await expect(page.locator('[data-sd=step-title]')).toHaveValue(
    'Check the local browser app',
  )
  await page.reload()
  await expect(page.locator('[data-sd=step-title]')).toHaveValue(
    'Check the local browser app',
  )
  await page.locator('[data-sd=export-open]').click()
  await page.locator('[data-sd=site-options-open]').click()
  const pending = page.waitForEvent('download')
  await page.locator('[data-sd=site-download]').click()
  const downloaded = await pending
  const site = unzip(await readFile(await downloaded.path()))
  const index = JSON.parse(new TextDecoder().decode(site['guides/index.json']))
  assert.equal(index.length, 1)
  assert.equal(index[0].title, 'Packaged browser smoke')
  assert(site[index[0].url] && site[index[0].json] && site[index[0].replay])
  assert.deepEqual(failures, [])
  console.log(
    'Packaged browser smoke passed: real CLI startup, private loopback host, saved guide, editor deep-link reload and documentation ZIP; no external requests.',
  )
} finally {
  await browser?.close()
  if (child && child.exitCode === null) {
    child.kill()
    await new Promise((resolve) => {
      child.once('exit', resolve)
      setTimeout(resolve, 5000)
    })
  }
}
