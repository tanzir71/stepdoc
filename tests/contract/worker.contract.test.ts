import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { guideSchema } from '@stepdoc/schema'
import {
  issuedTokenSchema,
  type IssuedToken,
} from '@stepdoc/schema/storage-api'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { workerFixture } from './worker-fixture'
import { workerCliFixture } from './worker-cli-fixture'

let fixture: Awaited<ReturnType<typeof workerFixture>>
let local: Awaited<ReturnType<typeof workerCliFixture>>
let cliReader: IssuedToken
const workerRoot = fileURLToPath(
  new URL('../../servers/worker/', import.meta.url),
)
const require = createRequire(join(workerRoot, 'package.json'))
const execute = promisify(execFile)
async function cli(command: string, input: unknown): Promise<unknown> {
  const pending = execute(
    process.execPath,
    [
      require.resolve('tsx/cli'),
      join(workerRoot, 'scripts/admin.ts'),
      command,
      '--config',
      local.configPath,
      '--persist-to',
      local.stateDir,
    ],
    {
      cwd: workerRoot,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
      env: {
        ...process.env,
        WRANGLER_SEND_METRICS: 'false',
        CLOUDFLARE_API_TOKEN: '',
        CLOUDFLARE_ACCOUNT_ID: '',
      },
    },
  )
  pending.child.stdin?.end(JSON.stringify(input))
  const result = await pending
  return JSON.parse(result.stdout) as unknown
}
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB30AAAAASUVORK5CYII=',
  'base64',
)
const document = (id: string) =>
  guideSchema.parse({
    schema: 'stepdoc/guide@1',
    id,
    uuid: crypto.randomUUID(),
    title: 'Private worker guide',
    steps: [
      { id: 'first-step', index: 1, type: 'manual', title: 'Open the guide' },
    ],
    version: 1,
    createdAt: '2026-11-29T00:00:00Z',
    updatedAt: '2026-11-29T00:00:00Z',
  })
async function call(
  path: string,
  init: RequestInit = {},
  token = fixture.owner.token,
) {
  const headers = new Headers(init.headers)
  if (token) headers.set('authorization', `Bearer ${token}`)
  if (typeof init.body === 'string')
    headers.set('content-type', 'application/json')
  return fetch(fixture.server.api + path, {
    ...init,
    headers,
    redirect: 'manual',
  })
}
async function create(id: string) {
  const response = await call('guides', {
    method: 'POST',
    body: JSON.stringify(document(id)),
  })
  expect(response.status).toBe(201)
  return guideSchema.parse(await response.json())
}
async function upload(id: string) {
  const body = new FormData()
  body.set(
    'file',
    new Blob([png], { type: 'image/png' }),
    'PRIVATE_FILENAME.png',
  )
  body.set('stepId', 'first-step')
  body.set('kind', 'rendered')
  return call(`guides/${id}/blobs`, { method: 'POST', body })
}
async function fail(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(await response.json()).toMatchObject({
    error: { code, message: `Storage operation failed: ${code}` },
  })
}
beforeAll(async () => {
  fixture = await workerFixture()
  local = await workerCliFixture()
  // Provisioning is setup. The behavior case retains the same 30-second budget
  // for HTTP access and a real independent CLI revocation.
  cliReader = issuedTokenSchema.parse(
    await cli('token:issue', {
      workspaceId: local.workspaceId,
      name: 'CLI reader',
      scopes: ['guides:read'],
    }),
  )
})
afterAll(async () => {
  try {
    await fixture?.close()
  } finally {
    await local?.close()
  }
})
describe('actual local D1/R2 storage boundaries', () => {
  it('reports only implemented capabilities and exposes neither binding data nor administrative routes', async () => {
    const health = (await (await call('health', {}, '')).json()) as {
      capabilities: Record<string, unknown>
    }
    expect(health.capabilities).toMatchObject({
      members: false,
      passkeys: false,
      emailCodes: false,
      captureBlobUpload: false,
      publicLinks: false,
      mcp: false,
      maxUploadBytes: 4096,
    })
    await fail(
      await call('admin/token:issue', { method: 'POST', body: '{}' }),
      404,
      'not_found',
    )
    await fail(
      await call('guides', { headers: { origin: 'null' } }),
      403,
      'forbidden',
    )
    await fail(await call('guides?q=one&q=two'), 400, 'invalid_query')
    await fail(await call('guides/one%2fversions'), 404, 'not_found')
  })
  it('keeps token hashes, audit data and blob metadata free of shown-once credentials and filenames', async () => {
    await create('worker-private-metadata')
    expect((await upload('worker-private-metadata')).status).toBe(201)
    const tokens = await fixture.inspect('SELECT token_hash,scopes FROM tokens')
    for (const row of tokens) expect(row.token_hash).toMatch(/^[a-f0-9]{64}$/)
    const persisted = JSON.stringify([
      tokens,
      await fixture.inspect('SELECT * FROM blobs'),
      await fixture.inspect('SELECT * FROM audit_log'),
    ])
    for (const token of [
      fixture.owner,
      fixture.other,
      fixture.reader,
      fixture.capture,
      fixture.extension,
    ])
      expect(persisted).not.toContain(token.token)
    expect(persisted).not.toContain('PRIVATE_FILENAME')
  })
  it('rolls back the guide, immutable version and audit when the projection write fails', async () => {
    const guide = await create('worker-atomic-write')
    await fixture.db.exec(
      "CREATE TRIGGER contract_projection_failure BEFORE UPDATE ON guide_search BEGIN SELECT RAISE(ABORT,'contract_projection_failure'); END;",
    )
    try {
      await fail(
        await call(`guides/${guide.id}`, {
          method: 'PUT',
          headers: { 'if-match': '1' },
          body: JSON.stringify({ ...guide, title: 'Uncommitted proposal' }),
        }),
        503,
        'storage_unavailable',
      )
      expect(
        guideSchema.parse(await (await call(`guides/${guide.id}`)).json()),
      ).toEqual(guide)
      expect(
        await (await call(`guides/${guide.id}/versions`)).json(),
      ).toHaveLength(1)
      expect(
        await fixture.inspect(
          "SELECT id FROM audit_log WHERE subject=? AND action='guide.save'",
          guide.id,
        ),
      ).toEqual([])
    } finally {
      await fixture.db.exec('DROP TRIGGER contract_projection_failure')
    }
    expect(
      (
        await call(`guides/${guide.id}`, {
          method: 'PUT',
          headers: { 'if-match': '1' },
          body: JSON.stringify({ ...guide, title: 'Committed proposal' }),
        })
      ).status,
    ).toBe(200)
    await expect(
      fixture.db
        .prepare("UPDATE guide_versions SET summary='Changed' WHERE guide_id=?")
        .bind(guide.id)
        .run(),
    ).rejects.toThrow('sd_immutable_history')
    await expect(
      fixture.db
        .prepare('DELETE FROM guide_versions WHERE guide_id=?')
        .bind(guide.id)
        .run(),
    ).rejects.toThrow('sd_immutable_history')
  })
  it('removes its own private R2 upload if the D1 association fails', async () => {
    await create('worker-blob-failure')
    const before = (await fixture.bucket.list()).objects
      .map((object) => object.key)
      .sort()
    await fixture.db.exec(
      "CREATE TRIGGER contract_blob_failure BEFORE INSERT ON blobs BEGIN SELECT RAISE(ABORT,'contract_blob_failure'); END;",
    )
    try {
      await fail(
        await upload('worker-blob-failure'),
        503,
        'storage_unavailable',
      )
    } finally {
      await fixture.db.exec('DROP TRIGGER contract_blob_failure')
    }
    expect(
      (await fixture.bucket.list()).objects.map((object) => object.key).sort(),
    ).toEqual(before)
    expect(
      await fixture.inspect(
        'SELECT key FROM blobs WHERE guide_id=?',
        'worker-blob-failure',
      ),
    ).toEqual([])
  })
  it('preserves exact bytes across independent Workers and restart, and refuses corrupt or missing private objects', async () => {
    await create('worker-durable-blob')
    const response = await upload('worker-durable-blob')
    expect(response.status).toBe(201)
    const { key } = (await response.json()) as { key: string }
    const peer = await fetch(fixture.peer.api + `blobs/${key}`, {
      headers: { authorization: `Bearer ${fixture.owner.token}` },
    })
    expect(Buffer.from(await peer.arrayBuffer())).toEqual(png)
    await fixture.restart()
    expect(
      Buffer.from(await (await call(`blobs/${key}`)).arrayBuffer()),
    ).toEqual(png)
    const corrupt = new Uint8Array(png)
    corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1
    await fixture.bucket.put(key, corrupt, {
      httpMetadata: { contentType: 'image/png' },
    })
    await fail(await call(`blobs/${key}`), 500, 'corrupt_data')
    await fixture.bucket.delete(key)
    await fail(await call(`blobs/${key}`), 500, 'corrupt_data')
  })
  it('provisions and revokes through the local CLI and retains guide/blob bytes across a real process restart', async () => {
    const token = cliReader
    const headers = { authorization: `Bearer ${local.owner.token}` }
    await fail(
      await fetch(local.server.api + 'guides', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: ' '.repeat(8 * 1024 * 1024 + 1),
      }),
      413,
      'upload_too_large',
    )
    const guide = document('cli-persisted-guide')
    const saved = await fetch(local.server.api + 'guides', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(guide),
    })
    expect(saved.status).toBe(201)
    const data = new FormData()
    data.set('file', new Blob([png], { type: 'image/png' }), 'unused.png')
    data.set('stepId', 'first-step')
    data.set('kind', 'rendered')
    const uploaded = await fetch(
      local.server.api + `guides/${guide.id}/blobs`,
      {
        method: 'POST',
        headers,
        body: data,
      },
    )
    expect(uploaded.status).toBe(201)
    const { key } = (await uploaded.json()) as { key: string }
    await local.restart()
    const readerHeaders = { authorization: `Bearer ${token.token}` }
    const restored = await fetch(local.server.api + `guides/${guide.id}`, {
      headers: readerHeaders,
    })
    expect(restored.status).toBe(200)
    expect(guideSchema.parse(await restored.json()).id).toBe(guide.id)
    const blob = await fetch(local.server.api + `blobs/${key}`, {
      headers: readerHeaders,
    })
    expect(blob.status).toBe(200)
    expect(Buffer.from(await blob.arrayBuffer())).toEqual(png)
    expect(await cli('token:revoke', { id: token.id })).toEqual({
      revoked: true,
    })
    await fail(
      await fetch(local.server.api + 'guides', { headers: readerHeaders }),
      401,
      'unauthorized',
    )
  })
})
