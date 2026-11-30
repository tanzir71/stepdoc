import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { guideSchema } from '@stepdoc/schema'
import { CaptureHttpClient, HttpAdapter } from '@stepdoc/storage/http'
import { StorageError } from '@stepdoc/storage'
import { workerFixture } from './worker-fixture'

// One native local Worker scenario, independent of the full contract suite.
const fixture = await workerFixture({ maxUploadBytes: 16 * 1024 * 1024 })
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB30AAAAASUVORK5CYII=',
  'base64',
)
// The existing contract's prepared 1px PNG, padded past the inline limit.
// These synthetic bytes contain no user data and are never decoded by the server.
const bytes = Buffer.concat([png, Buffer.alloc(9 * 1024 * 1024)])
const file = new Blob([new Uint8Array(bytes)], { type: 'image/png' })
const guide = guideSchema.parse({
  schema: 'stepdoc/guide@1',
  id: 'worker-multipart-smoke',
  uuid: crypto.randomUUID(),
  title: 'Private multipart capture',
  version: 1,
  createdAt: '2026-11-30T00:00:00Z',
  updatedAt: '2026-11-30T00:00:00Z',
  variables: [{ name: 'field', kind: 'secret' }],
  steps: [
    {
      id: 'first',
      index: 1,
      type: 'action',
      action: 'fill',
      title: 'Fill field',
      value: { kind: 'secret', variable: 'field' },
      screenshot: { original: null, rendered: 'prepared', width: 1, height: 1 },
      redactions: [
        {
          kind: 'field',
          source: 'auto',
          rect: { x: 0, y: 0, width: 1, height: 1 },
          status: 'applied',
        },
      ],
    },
  ],
})
let phase = 'open',
  cut = false,
  cutStatus: number | undefined,
  uploads = 0
let client: CaptureHttpClient | undefined, editor: HttpAdapter | undefined
const query = async (sql: string) => fixture.inspect(sql, guide.id)
const count = async (
  table: 'guides' | 'guide_versions' | 'blobs' | 'capture_blobs',
) => {
  const column = table === 'guides' ? 'id' : 'guide_id'
  const rows = await query(
    `SELECT count(*) AS n FROM ${table} WHERE ${column}=?`,
  )
  return Number(rows[0]?.n)
}
try {
  client = await CaptureHttpClient.open(fixture.server.api, {
    token: () => fixture.capture.token,
    fetch: async (input, init) => {
      if (!(init?.body instanceof FormData)) return fetch(input, init)
      uploads++
      if (cut) return fetch(input, init)
      cut = true
      const request = new Request(input, init)
      const url = new URL(request.url)
      assert.equal(url.origin, new URL(fixture.server.api).origin)
      assert.equal(url.protocol, 'http:')
      const body = new Uint8Array(await request.arrayBuffer())
      // Use a real local socket, then discard its response at the header boundary.
      // A 201 proves staging committed before the client sees a transport error.
      return new Promise<Response>((_resolve, reject) => {
        const outgoing = httpRequest(
          url,
          {
            method: request.method,
            headers: {
              ...Object.fromEntries(request.headers),
              'content-length': String(body.length),
            },
          },
          (response) => {
            cutStatus = response.statusCode
            response.on('error', () => {})
            response.destroy()
            outgoing.destroy()
            reject(new TypeError('Deliberately discarded local stage response'))
          },
        )
        outgoing.on('error', () =>
          reject(new TypeError('Local multipart transport failed')),
        )
        outgoing.setTimeout(15000, () =>
          outgoing.destroy(new Error('Local upload deadline')),
        )
        outgoing.end(body)
      })
    },
  })
  const provider = async () => ({
    original: file,
    rendered: file,
    width: 1,
    height: 1,
  })
  phase = 'cut-stage-response'
  await assert.rejects(
    client.uploadPrepared(guide, provider),
    (error: unknown) =>
      error instanceof StorageError && error.code === 'storage_unavailable',
  )
  assert.equal(cutStatus, 201)
  assert.equal(uploads, 1)
  assert.equal(await count('guides'), 0)
  assert.equal(await count('guide_versions'), 0)
  const pending = await query('SELECT key FROM capture_blobs WHERE guide_id=?')
  assert.equal(pending.length, 1)
  const hidden = await fetch(
    fixture.server.api + 'blobs/' + encodeURIComponent(String(pending[0]!.key)),
    {
      headers: { authorization: 'Bearer ' + fixture.owner.token },
      signal: AbortSignal.timeout(15000),
    },
  )
  assert.equal(hidden.status, 404)
  await hidden.body?.cancel()
  console.log(
    'PASS accepted 9 MiB multipart stage with a cut HTTP response; no partial guide/history and staged bytes private',
  )

  phase = 'same-identity-retry'
  const result = await client.uploadPrepared(guide, provider)
  assert.equal(result.guide.id, guide.id)
  assert.equal(result.guide.uuid, guide.uuid)
  assert.equal(result.guide.version, 1)
  assert.equal(result.guide.publish?.isPublic ?? false, false)
  assert.equal(await count('guides'), 1)
  assert.equal(await count('guide_versions'), 1)
  assert.equal(await count('blobs'), 2)
  assert.equal(await count('capture_blobs'), 0)
  editor = await HttpAdapter.open(fixture.server.api, {
    auth: { kind: 'bearer', token: () => fixture.owner.token },
  })
  const screenshot = result.guide.steps[0]!.screenshot!
  for (const key of [screenshot.original, screenshot.rendered]) {
    assert.ok(key)
    const blob = await editor.getBlob(key)
    assert.ok(
      Buffer.from(await blob.arrayBuffer()).equals(bytes),
      'Each committed image is byte-identical to the prepared input',
    )
  }
  console.log(
    'PASS same-UUID retry commits one complete private guide and both intact prepared images',
  )

  phase = 'preserve-later-edit'
  await editor.saveGuide({ ...result.guide, title: 'Later editor change' }, 1)
  const beforeUploads = uploads
  let imageReads = 0
  const existing = await client.uploadPrepared(guide, async () => {
    imageReads++
    return provider()
  })
  assert.equal(existing.guide.title, 'Later editor change')
  assert.equal(existing.guide.version, 2)
  assert.equal(uploads, beforeUploads)
  assert.equal(imageReads, 0)
  assert.equal(await count('guides'), 1)
  assert.equal(await count('guide_versions'), 2)
  assert.equal(await count('blobs'), 2)
  console.log(
    'PASS another retry uploads nothing, creates no duplicate guide/version, and preserves the later editor revision',
  )
} catch (error) {
  console.error('Worker multipart smoke failure metadata', {
    phase,
    uploads,
    cutStatus: cutStatus ?? null,
    code: error instanceof StorageError ? error.code : 'assertion-or-fixture',
  })
  throw error
} finally {
  client?.close()
  editor?.close()
  await fixture.close()
}
