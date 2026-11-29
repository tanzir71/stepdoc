import { beforeAll, afterAll, it, expect } from 'vitest'
import { guideSchema } from '@stepdoc/schema'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { nodeFixture } from './node-fixture'
let fixture: Awaited<ReturnType<typeof nodeFixture>>
beforeAll(async () => {
  fixture = await nodeFixture({ maxUploadBytes: 16 * 1024 * 1024 })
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
async function request(
  path: string,
  body?: unknown,
  api = fixture.server.api,
  token = fixture.owner.token,
) {
  return fetch(api + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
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
it('rejects a staged association replaced after integrity checking and can retry with its replacement', async () => {
  const input = capture('stage-replacement-race'),
    key = await stage(input)
  input.steps[0]!.screenshot!.rendered = key
  const held = fixture.objects.holdGet(),
    pending = request('sessions', input)
  let replacement: string
  try {
    await held.ready
    replacement = await stage(input, Buffer.concat([png, Buffer.from([7])]))
  } finally {
    held.release()
  }
  const failed = await pending
  expect(failed.status).toBe(400)
  expect((await failed.json()).error.code).toBe('invalid_blob')
  expect((await request(`guides/${input.id}`)).status).toBe(404)
  input.steps[0]!.screenshot!.rendered = replacement!
  const retry = await request('sessions', input)
  expect(retry.status).toBe(201)
  await retry.arrayBuffer()
  expect(
    Buffer.from(
      await (await request('blobs/' + replacement!)).arrayBuffer(),
    ).equals(Buffer.concat([png, Buffer.from([7])])),
  ).toBe(true)
})
it('serializes simultaneous staging across independent production Next processes to one canonical role', async () => {
  const input = capture('stage-independent-race'),
    keys = await Promise.all([
      stage(input),
      stage(input, png, fixture.peer.api),
    ])
  expect(keys[0] === keys[1]).toBe(true)
  expect(
    await fixture.inspect(
      'SELECT COUNT(*) AS n FROM capture_blobs WHERE guide_id=?',
      input.id,
    ),
  ).toEqual([{ n: 1 }])
  input.steps[0]!.screenshot!.rendered = keys[0]!
  const reply = await request('sessions', input)
  expect(reply.status).toBe(201)
  await reply.arrayBuffer()
})
it('rolls back promoted associations, history and audit on a late SQL failure and retains staged bytes for retry', async () => {
  const input = capture('capture-projection-rollback'),
    key = await stage(input)
  input.steps[0]!.screenshot!.rendered = key
  await fixture.pool.query(
    `CREATE FUNCTION stepdoc_v2.test_capture_failure() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN IF NEW.guide_id='capture-projection-rollback' THEN RAISE EXCEPTION 'private fixture failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER test_capture_failure BEFORE INSERT ON stepdoc_v2.guide_search FOR EACH ROW EXECUTE FUNCTION stepdoc_v2.test_capture_failure()`,
  )
  try {
    const reply = await request('sessions', input)
    expect(reply.status).toBe(503)
    expect((await reply.json()).error.code).toBe('storage_unavailable')
    for (const table of ['blobs', 'guide_versions', 'guide_search'])
      expect(
        await fixture.inspect(
          `SELECT COUNT(*) AS n FROM ${table} WHERE guide_id=?`,
          input.id,
        ),
      ).toEqual([{ n: 0 }])
    expect(
      await fixture.inspect(
        'SELECT COUNT(*) AS n FROM audit_log WHERE subject=?',
        input.id,
      ),
    ).toEqual([{ n: 0 }])
    expect((await request('guides/' + input.id)).status).toBe(404)
    expect(
      (await fixture.inspect('SELECT key FROM capture_blobs WHERE key=?', key))
        .length,
    ).toBe(1)
    expect(
      (await readFile(join(fixture.objects.directory, key))).equals(png),
    ).toBe(true)
  } finally {
    await fixture.pool.query(
      'DROP TRIGGER test_capture_failure ON stepdoc_v2.guide_search; DROP FUNCTION stepdoc_v2.test_capture_failure()',
    )
  }
  const retry = await request('sessions', input)
  expect(retry.status).toBe(201)
  await retry.arrayBuffer()
})
it('expires abandoned staging without deleting committed images', async () => {
  const abandoned = capture('capture-abandoned'),
    key = await stage(abandoned),
    complete = capture('capture-retained'),
    kept = await stage(complete)
  complete.steps[0]!.screenshot!.rendered = kept
  const reply = await request('sessions', complete)
  expect(reply.status).toBe(201)
  await reply.arrayBuffer()
  await fixture.inspect(
    'UPDATE capture_uploads SET updated_at=0 WHERE guide_id IN (?,?)',
    abandoned.id,
    complete.id,
  )
  await stage(capture('capture-expiry-sweep'))
  expect(
    await readFile(join(fixture.objects.directory, key)).then(
      () => true,
      () => false,
    ),
  ).toBe(false)
  expect(
    Buffer.from(await (await request('blobs/' + kept)).arrayBuffer()).equals(
      png,
    ),
  ).toBe(true)
})
it('rechecks revocation after a private object upload and leaves no guide or association behind', async () => {
  const token = await fixture.issue(['capture:write']),
    input = capture('capture-revoked-in-flight'),
    held = fixture.objects.holdPut(),
    pending = request('sessions', input, fixture.server.api, token.token)
  try {
    await held.ready
    await fixture.revoke(token.id)
  } finally {
    held.release()
  }
  const reply = await pending
  expect(reply.status).toBe(401)
  await reply.arrayBuffer()
  for (const table of ['guides', 'blobs', 'guide_versions'])
    expect(
      await fixture.inspect(
        `SELECT COUNT(*) AS n FROM ${table} WHERE ${table === 'guides' ? 'id' : 'guide_id'}=?`,
        input.id,
      ),
    ).toEqual([{ n: 0 }])
})
it('carries a complete 16 MiB raster through the production proxy and rejects the next byte', async () => {
  const input = capture('capture-max-raster'),
    bytes = Buffer.concat([png, Buffer.alloc(16 * 1024 * 1024 - png.length)]),
    key = await stage(input, bytes)
  input.steps[0]!.screenshot!.rendered = key
  const committed = await request('sessions', input)
  expect(committed.status).toBe(201)
  await committed.arrayBuffer()
  expect(
    Buffer.from(await (await request('blobs/' + key)).arrayBuffer()).equals(
      bytes,
    ),
  ).toBe(true)
  const rejected = capture('capture-over-max'),
    form = new FormData()
  form.set(
    'file',
    new Blob([Buffer.concat([bytes, Buffer.from([0])])], { type: 'image/png' }),
    'private.png',
  )
  form.set('captureUuid', rejected.uuid!)
  form.set('stepId', 'one')
  form.set('kind', 'rendered')
  const reply = await request(`guides/${rejected.id}/blobs`, form)
  expect(reply.status).toBe(413)
  await reply.arrayBuffer()
  expect(
    await fixture.inspect(
      'SELECT COUNT(*) AS n FROM capture_blobs WHERE guide_id=?',
      rejected.id,
    ),
  ).toEqual([{ n: 0 }])
})
