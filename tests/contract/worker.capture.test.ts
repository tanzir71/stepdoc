import { beforeAll, afterAll, it, expect } from 'vitest'
import { guideSchema } from '@stepdoc/schema'
import type { Bindings, Principal } from '../../servers/worker/src/types'
import { commitCapture } from '../../servers/worker/src/captures'
import type { workerFixture } from './worker-fixture'
let fixture: Awaited<ReturnType<typeof workerFixture>>
beforeAll(async () => {
  const { workerFixture } = await import('./worker-fixture')
  fixture = await workerFixture({ maxUploadBytes: 16 * 1024 * 1024 })
})
afterAll(async () => {
  await fixture?.close()
})
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB30AAAAASUVORK5CYII=',
  'base64',
)
const capture = (id: string) =>
  guideSchema.parse({
    schema: 'stepdoc/guide@1',
    id,
    uuid: crypto.randomUUID(),
    title: 'Private capture',
    steps: [
      {
        id: 'one',
        index: 1,
        type: 'manual',
        title: 'Continue',
        screenshot: {
          original: null,
          rendered: 'data:image/png;base64,' + png.toString('base64'),
          width: 1,
          height: 1,
        },
      },
    ],
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })
async function request(path: string, body?: unknown, api = fixture.server.api) {
  return fetch(api + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${fixture.capture.token}`,
      ...(body === undefined || body instanceof FormData
        ? {}
        : { 'content-type': 'application/json' }),
    },
    ...(body === undefined
      ? {}
      : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  })
}
async function stage(
  input: ReturnType<typeof capture>,
  bytes = png,
  api = fixture.server.api,
) {
  const form = new FormData()
  form.set('file', new Blob([bytes], { type: 'image/png' }), 'private.png')
  form.set('captureUuid', input.uuid!)
  form.set('stepId', 'one')
  form.set('kind', 'rendered')
  const reply = await request(`guides/${input.id}/blobs`, form, api)
  expect(reply.status).toBe(201)
  return ((await reply.json()) as { key: string }).key
}
it('rejects a staged image replaced after integrity checking instead of committing an unreachable original', async () => {
  const input = capture('stage-replacement-race'),
    key = await stage(input)
  input.steps[0]!.screenshot!.rendered = key
  let replacement = '',
    intercept = true
  const bucket = new Proxy(fixture.bucket, {
    get(target, name) {
      if (name === 'get')
        return async (objectKey: string) => {
          const object = await target.get(objectKey)
          if (objectKey === key && object && intercept) {
            intercept = false
            const retained = await object.arrayBuffer()
            replacement = await stage(
              input,
              Buffer.concat([png, Buffer.from([7])]),
            )
            return new Proxy(object, {
              get(value, property) {
                if (property === 'arrayBuffer') return async () => retained
                const member = Reflect.get(value, property)
                return typeof member === 'function'
                  ? member.bind(value)
                  : member
              },
            })
          }
          return object
        }
      const member = Reflect.get(target, name)
      return typeof member === 'function' ? member.bind(target) : member
    },
  })
  const env: Bindings = {
    DB: fixture.db,
    BLOBS: bucket,
    STEPDOC_ORIGIN: fixture.server.origin,
    STEPDOC_API_PATH: '/tools/api/v1',
  }
  const principal: Principal = {
    id: fixture.capture.id,
    workspace_id: fixture.workspaceId,
    scopes: ['capture:write', 'guides:read'],
    extension_id: null,
    kind: 'token',
  }
  await expect(commitCapture(env, principal, input)).rejects.toMatchObject({
    code: 'invalid_blob',
  })
  expect(intercept).toBe(false)
  expect((await request(`guides/${input.id}`)).status).toBe(404)
  input.steps[0]!.screenshot!.rendered = replacement
  const committed = await request('sessions', input)
  expect(committed.status).toBe(201)
  await committed.arrayBuffer()
  expect(
    Buffer.from(
      await (await request(`blobs/${replacement}`)).arrayBuffer(),
    ).equals(Buffer.concat([png, Buffer.from([7])])),
  ).toBe(true)
})
it('deduplicates simultaneous staging in independent Workers to one canonical image role', async () => {
  const input = capture('stage-independent-race')
  const keys = await Promise.all([
    stage(input),
    stage(input, png, fixture.peer.api),
  ])
  expect(keys[0] === keys[1]).toBe(true)
  expect(
    (
      await fixture.db
        .prepare('SELECT key FROM capture_blobs WHERE guide_id=?')
        .bind(input.id)
        .all()
    ).results.length,
  ).toBe(1)
  input.steps[0]!.screenshot!.rendered = keys[0]!
  const reply = await request('sessions', input)
  expect(reply.status).toBe(201)
  await reply.arrayBuffer()
})
it('rolls back promoted associations, history and audit with a late projection failure while retaining pending bytes for retry', async () => {
  const input = capture('capture-projection-rollback'),
    key = await stage(input)
  input.steps[0]!.screenshot!.rendered = key
  await fixture.db
    .prepare(
      "CREATE TRIGGER sd_capture_test_failure BEFORE INSERT ON guide_search WHEN NEW.guide_id='capture-projection-rollback' BEGIN SELECT RAISE(ABORT,'private fixture failure'); END",
    )
    .run()
  try {
    const reply = await request('sessions', input)
    expect(reply.status).toBe(503)
    await reply.arrayBuffer()
    for (const table of ['blobs', 'guide_versions'])
      expect(
        (await fixture.db
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE guide_id=?`)
          .bind(input.id)
          .first<{ n: number }>())!.n,
      ).toBe(0)
    expect((await request(`guides/${input.id}`)).status).toBe(404)
    expect(
      (await fixture.db
        .prepare('SELECT key FROM capture_blobs WHERE key=?')
        .bind(key)
        .first()) !== null,
    ).toBe(true)
    expect((await fixture.bucket.head(key)) !== null).toBe(true)
  } finally {
    await fixture.db.prepare('DROP TRIGGER sd_capture_test_failure').run()
  }
  const retry = await request('sessions', input)
  expect(retry.status).toBe(201)
  await retry.arrayBuffer()
  expect(await fixture.inspect('PRAGMA foreign_key_check')).toEqual([])
})
it('expires only abandoned staging and preserves every committed image', async () => {
  const abandoned = capture('capture-abandoned'),
    key = await stage(abandoned)
  const complete = capture('capture-retained'),
    kept = await stage(complete)
  complete.steps[0]!.screenshot!.rendered = kept
  const committed = await request('sessions', complete)
  expect(committed.status).toBe(201)
  await committed.arrayBuffer()
  await fixture.db
    .prepare('UPDATE capture_uploads SET updated_at=0 WHERE guide_id IN (?,?)')
    .bind(abandoned.id, complete.id)
    .run()
  await stage(capture('capture-expiry-sweep'))
  expect(await fixture.bucket.head(key)).toBe(null)
  expect((await fixture.bucket.head(kept)) !== null).toBe(true)
  expect(
    Buffer.from(await (await request(`blobs/${kept}`)).arrayBuffer()).equals(
      png,
    ),
  ).toBe(true)
})
