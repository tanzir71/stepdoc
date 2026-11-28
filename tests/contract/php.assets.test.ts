import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { phpFixture } from './php-fixture'
import {
  apacheAvailable,
  installationArtifact,
  installerFixture,
} from './installer-fixture'
import { holdSqliteWrite } from './sqlite-write-lock'

let artifact: Awaited<ReturnType<typeof installationArtifact>>
const fixtures: { close(): Promise<void> }[] = []
beforeAll(async () => {
  artifact = await installationArtifact()
}, 180000)
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close()
})

async function assets(origin: string, app: string, base: string) {
  const svg = (await readdir(join(app, 'assets'))).find((name) =>
    name.endsWith('.svg'),
  )
  if (!svg) throw new Error('Missing compiled SVG fixture')
  for (const [route, file, mime] of [
    [`${base}/assets/${svg}`, join(app, 'assets', svg), 'image/svg+xml'],
    [`${base}/theme-init.js`, join(app, 'theme-init.js'), 'text/javascript'],
    [
      `${base}/browser/assets/${svg}`,
      join(app, 'assets', svg),
      'image/svg+xml',
    ],
  ] as const) {
    const response = await fetch(origin + route, {
      signal: AbortSignal.timeout(10000),
    })
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')?.split(';')[0]).toBe(mime)
    expect(Buffer.from(bytes)).toEqual(await readFile(file))
    const head = await fetch(origin + route, {
      method: 'HEAD',
      signal: AbortSignal.timeout(10000),
    })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(bytes.length))
    expect(await head.text()).toBe('')
  }
}
describe('compiled PHP assets are independent of storage writers', () => {
  it('serves hosted asset bytes and HEAD while a real private SQLite writer is held', async () => {
    const fixture = await phpFixture()
    fixtures.push(fixture)
    const release = await holdSqliteWrite(
      join(fixture.dataDir, 'stepdoc.sqlite'),
    )
    try {
      await assets(
        fixture.server.origin,
        fileURLToPath(new URL('../../apps/app/dist', import.meta.url)),
        '/tools',
      )
    } finally {
      await release()
    }
  })
  it('serves extracted installer assets through Apache or PHP without checking installation in SQLite', async () => {
    const fixture = await installerFixture(artifact, {
      base: '/tools',
      apache: apacheAvailable,
    })
    fixtures.push(fixture)
    const claim = await fixture.request('claim', { key: fixture.key })
    expect(claim.status).toBe(200)
    await claim.arrayBuffer()
    const release = await holdSqliteWrite(
      join(fixture.root, 'data/stepdoc.sqlite'),
    )
    try {
      await assets(fixture.origin, join(fixture.root, 'app'), '/tools')
    } finally {
      await release()
    }
  })
})
