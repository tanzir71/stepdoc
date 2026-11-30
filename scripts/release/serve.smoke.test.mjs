import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { browserOptions, launchBrowserApp } from './serve.mjs'

test('launcher options keep the stable port, support headless use and reject ambiguous ports', () => {
  assert.deepEqual(browserOptions([]), { port: 4173, open: false })
  assert.deepEqual(browserOptions(['--open', '--no-open', '--port', '0']), {
    port: 0,
    open: false,
  })
  for (const args of [
    ['--port', '-1'],
    ['--port', '65536'],
    ['--port', '1234', '--port', '1235'],
    ['--unknown'],
  ])
    assert.throws(() => browserOptions(args))
})
test('the browser opens only after the real loopback server is ready', async () => {
  const root = await mkdtemp(
    join(
      fileURLToPath(new URL('../../test-results/', import.meta.url)),
      'launcher-',
    ),
  )
  await writeFile(join(root, 'index.html'), '<h1>Launcher fixture</h1>')
  let opened
  let ready
  const app = await launchBrowserApp(
    { root, port: 0, open: true },
    async (origin) => {
      opened = origin
      ready = (await fetch(origin)).status
    },
  )
  try {
    assert.equal(opened, app.origin)
    assert.match(opened, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.equal(ready, 200)
  } finally {
    await app.close()
  }
})
test('an incomplete extracted app fails before opening the browser', async () => {
  const root = await mkdtemp(
    join(
      fileURLToPath(new URL('../../test-results/', import.meta.url)),
      'launcher-empty-',
    ),
  )
  let opened = false
  // Close a wrongly-started server too, so this reproducer leaves no listener behind.
  let app
  try {
    await assert.rejects(async () => {
      app = await launchBrowserApp({ root, port: 0, open: true }, () => {
        opened = true
      })
    })
    assert.equal(opened, false)
  } finally {
    await app?.close()
  }
})
