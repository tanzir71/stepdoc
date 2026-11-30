import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { installerFixture, type InstallerFixture } from './installer-fixture'

const root = fileURLToPath(new URL('../../', import.meta.url))
const codec = createRequire(join(root, 'packages/core/package.json'))(
  'fflate',
) as {
  unzipSync: (bytes: Uint8Array) => Record<string, Uint8Array>
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array
}
const hash = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex')
await mkdir(join(root, 'test-results'), { recursive: true })
const temporary = await mkdtemp(join(root, 'test-results/deployments-smoke-'))
const metadata = JSON.parse(
  await readFile(join(root, 'site/downloads/deployments.json'), 'utf8'),
) as { artifacts: { file: string; sha256: string; bytes: number }[] }
for (const artifact of metadata.artifacts) {
  const bytes = await readFile(join(root, 'site/downloads', artifact.file))
  assert.equal(bytes.length, artifact.bytes)
  assert.equal(hash(bytes), artifact.sha256)
}
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(
      new URL(request.url ?? '/', 'http://localhost').pathname,
    )
    if (!path.startsWith('/stepdoc/') || path.includes('..')) {
      response.writeHead(404).end()
      return
    }
    const name = path.slice('/stepdoc/'.length) || 'index.html'
    if (
      !(name === 'index.html' || name.startsWith('site/')) ||
      name.split('/').some((part) => part.startsWith('.'))
    ) {
      response.writeHead(404).end()
      return
    }
    const target = await realpath(
      join(root, name.endsWith('/') ? name + 'index.html' : name),
    )
    if (relative(root, target).startsWith('..' + sep))
      throw new Error('Invalid test path')
    const mime = target.endsWith('.html')
      ? 'text/html'
      : target.endsWith('.css')
        ? 'text/css'
        : target.endsWith('.js')
          ? 'text/javascript'
          : target.endsWith('.svg')
            ? 'image/svg+xml'
            : target.endsWith('.woff2')
              ? 'font/woff2'
              : target.endsWith('.zip')
                ? 'application/zip'
                : 'application/octet-stream'
    response.writeHead(200, { 'content-type': mime })
    response.end(await readFile(target))
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert(address && typeof address !== 'string')
const origin = `http://127.0.0.1:${address.port}`
const browser = await chromium.launch({ headless: true })
let installed: InstallerFixture | undefined
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  })
  const errors: string[] = []
  page.on('pageerror', () => errors.push('Landing/helper runtime error'))
  await page.goto(origin + '/stepdoc/')
  for (const [id, name] of Object.entries({
    browser: 'stepdoc-offline.zip',
    php: 'stepdoc-php.zip',
    cloudflare: 'stepdoc-cloudflare.zip',
    node: 'stepdoc-node.zip',
    pages: 'stepdoc-static-site.zip',
  })) {
    const pending = page.waitForEvent('download')
    await page.locator(`[data-sd=landing-host-${id}]`).click()
    const download = await pending
    assert.equal(download.suggestedFilename(), name)
    const path = await download.path()
    assert(path)
    assert.equal(
      hash(await readFile(path)),
      metadata.artifacts.find((value) => value.file === name)!.sha256,
    )
  }
  await page.setViewportSize({ width: 390, height: 844 })
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  )
  await page.goto(origin + '/stepdoc/site/docs/php-setup-key.html')
  await page.locator('[data-sd=php-key-generate]').click()
  const key = await page.locator('[data-sd=php-key-value]').inputValue()
  assert.equal(key.length, 43, 'A fresh private key is generated locally')
  const pendingHash = page.waitForEvent('download')
  await page.locator('[data-sd=php-key-download]').click()
  const keyHashPath = await (await pendingHash).path()
  assert(keyHashPath)
  const keyHash = await readFile(keyHashPath)
  assert.equal(keyHash.toString().trim(), hash(key))
  const php = codec.unzipSync(
    await readFile(join(root, 'site/downloads/stepdoc-php.zip')),
  )
  assert(
    !php['stepdoc/setup-key.sha256'],
    'Public PHP ZIP must not have a shared bootstrap credential',
  )
  assert(php['stepdoc/vendor/autoload.php'] && php['stepdoc/app/index.html'])
  const manifest = JSON.parse(
    new TextDecoder().decode(php['stepdoc/manifest.json']),
  ) as { files: Record<string, string> }
  for (const [name, expected] of Object.entries(manifest.files))
    assert.equal(hash(php['stepdoc/' + name]!), expected)
  php['stepdoc/setup-key.sha256'] = keyHash
  const archive = join(temporary, 'configured-php.zip'),
    keyFile = join(temporary, 'private-key.txt')
  await writeFile(archive, codec.zipSync(php))
  await writeFile(keyFile, key, { mode: 0o600 })
  await page.locator('[data-sd=php-key-clear]').click()
  await expect(page.locator('[data-sd=php-key-value]')).toHaveValue('')
  installed = await installerFixture({
    archive,
    setupKeyFile: keyFile,
    fileCount: Object.keys(php).length,
  })
  await page.goto(installed.origin + '/setup')
  await expect(page.locator('[data-sd=setup-continue]')).toBeEnabled()
  await page.locator('[data-sd=setup-continue]').click()
  try {
    await page.locator('[data-sd=setup-key]').fill(key)
  } catch {
    throw new Error('Private fixture key could not be entered')
  }
  await page.locator('[data-sd=setup-unlock]').click()
  await expect(page.locator('[data-sd=setup-owner-email]')).toBeVisible({
    timeout: 25000,
  })
  const worker = codec.unzipSync(
    await readFile(join(root, 'site/downloads/stepdoc-cloudflare.zip')),
  )
  assert(
    worker['worker.mjs'] &&
      worker['scripts/admin.mjs'] &&
      worker['migrations/0001-storage.sql'] &&
      worker['app/index.html'],
  )
  const node = codec.unzipSync(
    await readFile(join(root, 'site/downloads/stepdoc-node.zip')),
  )
  assert(
    node['Dockerfile'] &&
      node['DEPLOY.md'] &&
      node['apps/web/src/storage-v2/handler.ts'] &&
      node['apps/web/MIGRATE_V1.md'] &&
      node['apps/web/scripts/migrate-v1.ts'] &&
      node['apps/web/scripts/migrate-v1/browser.ts'] &&
      node['apps/app/dist/index.html'],
  )
  assert(
    !Object.keys(node).some((path) =>
      /(?:^|\/)(?:\.env\.local|\.dev.vars|node_modules)(?:\/|$)/.test(path),
    ),
  )
  const site = codec.unzipSync(
    await readFile(join(root, 'site/downloads/stepdoc-static-site.zip')),
  )
  assert(site['index.html'] && site['llms.txt'] && site['guides/index.json'])
  const siteRoot = join(temporary, 'static')
  for (const [path, bytes] of Object.entries(site)) {
    const target = join(siteRoot, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes)
  }
  await page.goto(pathToFileURL(join(siteRoot, 'index.html')).href)
  await page.locator('[data-sd=site-guide-open]').click()
  await expect(page.locator('h1')).toBeVisible()
  await page.locator('[data-sd=site-view-text]').click()
  assert.equal(await page.locator('figure:visible').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    'Deployment-download smoke passed: all five landing downloads/checksums under project prefix, mobile overflow, private PHP hash generation and actual ZIP installer authorization, Worker/Node payloads and extracted static site.',
  )
} finally {
  await installed?.close()
  await browser.close()
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}
