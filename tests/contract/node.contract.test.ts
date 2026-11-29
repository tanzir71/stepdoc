import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { guideSchema } from '@stepdoc/schema'
import { issuedTokenSchema } from '@stepdoc/schema/storage-api'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readdir, readFile } from 'node:fs/promises'
import { nodeFixture } from './node-fixture'
import { Database, databasePool } from '../../apps/web/src/storage-v2/database'
import { hash } from '../../apps/web/src/storage-v2/config'

let fixture: Awaited<ReturnType<typeof nodeFixture>>
const web = fileURLToPath(new URL('../../apps/web/', import.meta.url))
const require = createRequire(join(web, 'package.json')),
  execute = promisify(execFile)
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB30AAAAASUVORK5CYII=',
  'base64',
)
const document = (id: string) =>
  guideSchema.parse({
    schema: 'stepdoc/guide@1',
    id,
    uuid: crypto.randomUUID(),
    title: 'Private Node guide',
    steps: [
      {
        id: 'first-step',
        index: 1,
        type: 'manual',
        title: 'Open settings',
      },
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
  if (token) headers.set('authorization', 'Bearer ' + token)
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
function upload(id: string, token = fixture.owner.token) {
  const body = new FormData()
  body.set(
    'file',
    new Blob([png], { type: 'image/png' }),
    'PRIVATE_FILENAME.png',
  )
  body.set('stepId', 'first-step')
  body.set('kind', 'rendered')
  return call(`guides/${id}/blobs`, { method: 'POST', body }, token)
}
async function fail(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(await response.json()).toMatchObject({
    error: { code, message: 'Storage operation failed.' },
  })
}
async function cli(command: string, input: unknown) {
  const env = { ...process.env }
  for (const name of Object.keys(env))
    if (/^(?:STEPDOC_|SUPABASE_|DATABASE_URL$)/.test(name)) delete env[name]
  const pending = execute(
    process.execPath,
    [
      require.resolve('tsx/cli'),
      join(web, 'scripts/storage-admin.ts'),
      command,
      '--env-file',
      fixture.envFile,
    ],
    {
      cwd: web,
      env,
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
    },
  )
  pending.child.stdin?.end(JSON.stringify(input))
  return JSON.parse((await pending).stdout) as unknown
}
beforeAll(async () => {
  fixture = await nodeFixture()
})
afterEach(() => {
  fixture?.objects.public(false)
})
afterAll(async () => {
  await fixture?.close()
})

describe('native Node/Postgres storage boundaries', () => {
  it('creates a private authentication key without printing it or overwriting an existing key', async () => {
    const path = join(fixture.directory, 'generated.dev.vars'),
      env = { ...process.env }
    for (const name of Object.keys(env))
      if (/^STEPDOC_/.test(name)) delete env[name]
    async function createKey() {
      const pending = execute(
        process.execPath,
        [
          require.resolve('tsx/cli'),
          join(web, 'scripts/storage-admin.ts'),
          'auth-key:create',
          '--auth-key-file',
          path,
        ],
        {
          cwd: web,
          env,
          encoding: 'utf8',
          timeout: 20000,
          windowsHide: true,
        },
      )
      pending.child.stdin?.end('{}')
      return pending
    }
    const receipt = await createKey(),
      original = await readFile(path, 'utf8')
    expect(JSON.parse(receipt.stdout)).toEqual({ created: true })
    expect(/^STEPDOC_AUTH_KEY=[a-f0-9]{64}\n$/.test(original)).toBe(true)
    const duplicate = await createKey().then(
      () => ({ failed: false }),
      () => ({ failed: true }),
    )
    expect(duplicate.failed).toBe(true)
    expect((await readFile(path, 'utf8')) === original).toBe(true)
  })
  it('advertises implemented capabilities and keeps private configuration, legacy routes and local administration outside HTTP', async () => {
    const response = await call('health', {}, '')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      target: 'node-postgres',
      capabilities: {
        passkeys: false,
        emailCodes: false,
        captureBlobUpload: true,
        members: false,
        mcp: false,
        publicLinks: false,
      },
    })
    await fail(await call('admin'), 404, 'not_found')
    await fail(await call('auth/session'), 401, 'unauthorized')
    for (const path of ['tokens', 'pairing/codes', 'sessions'])
      await fail(await call(path), 405, 'method_not_allowed')
    for (const path of [
      '/node.env',
      '/private-images/file.png',
      '/.dev.vars',
      '/storage-v2/admin.ts',
      '/api/sessions',
      '/api/guides',
      '/_next/image?url=private.png&w=640&q=75',
      '/guides',
    ])
      await fail(await fetch(fixture.server.origin + path), 404, 'not_found')
    expect(fixture.logs().includes(fixture.owner.token)).toBe(false)
    expect(fixture.logs().includes(fixture.adminUrl)).toBe(false)
    expect(fixture.logs().includes(fixture.objects.key)).toBe(false)
  })
  it('uses a restricted runtime role with native RLS and clears workspace context before pooled reuse', async () => {
    await create('rls-private-guide')
    const db = new Database(fixture.runtimeUrl)
    try {
      const visible = await db.workspace(fixture.workspaceId, (client) =>
        client.query('SELECT id FROM stepdoc_v2.guides'),
      )
      expect(visible.rows.map((row) => row.id)).toContain('rls-private-guide')
      const privateRows = await db.transaction(null, null, (client) =>
        client.query('SELECT id FROM stepdoc_v2.guides'),
      )
      expect(privateRows.rows).toEqual([])
      const otherRows = await db.workspace(fixture.otherWorkspaceId, (client) =>
        client.query('SELECT id FROM stepdoc_v2.guides'),
      )
      expect(otherRows.rows).toEqual([])
      const broker = await db.auth((client) =>
        client.query(
          "SELECT current_setting('stepdoc.auth_mode',true) AS mode",
        ),
      )
      expect(broker.rows).toEqual([{ mode: '1' }])
      const cleared = await db.transaction(null, null, (client) =>
        client.query(
          "SELECT current_setting('stepdoc.auth_mode',true) AS mode",
        ),
      )
      expect(cleared.rows).toEqual([{ mode: '' }])
      const settingsGrant = await db.workspace(fixture.workspaceId, (client) =>
        client.query<{ settings: boolean; identity: boolean }>(
          "SELECT has_column_privilege(current_user,'stepdoc_v2.workspaces','settings_json','UPDATE') AS settings,has_column_privilege(current_user,'stepdoc_v2.workspaces','id','UPDATE') AS identity",
        ),
      )
      expect(settingsGrant.rows).toEqual([{ settings: true, identity: false }])
      const otherSettings = await db.workspace(
        fixture.otherWorkspaceId,
        (client) =>
          client.query(
            'UPDATE stepdoc_v2.workspaces SET settings_json=settings_json WHERE id=$1',
            [fixture.workspaceId],
          ),
      )
      expect(otherSettings.rowCount).toBe(0)
      await expect(
        db.transaction(null, null, (client) =>
          client.query('UPDATE stepdoc_v2.tokens SET scopes=\'["admin"]\''),
        ),
      ).rejects.toMatchObject({ code: '42501' })
      await expect(
        db.workspace(fixture.workspaceId, (client) =>
          client.query('DELETE FROM stepdoc_v2.guide_versions'),
        ),
      ).rejects.toMatchObject({ code: '42501' })
    } finally {
      await db.close()
    }
    const privileged = new Database(fixture.adminUrl)
    try {
      await expect(
        privileged.transaction(null, null, (client) =>
          client.query('SELECT 1'),
        ),
      ).rejects.toMatchObject({ code: 'storage_unavailable' })
    } finally {
      await privileged.close()
    }
    const tables = await fixture.pool.query<{ relrowsecurity: boolean }>(
      "SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='stepdoc_v2' AND c.relkind='r'",
    )
    expect(tables.rowCount).toBe(19)
    expect(tables.rows.every((row) => row.relrowsecurity)).toBe(true)
    const grants = await fixture.pool.query<{ allowed: boolean }>(
      "SELECT has_table_privilege('stepdoc_runtime','stepdoc_v2.guide_versions','UPDATE') AS allowed",
    )
    expect(grants.rows[0]?.allowed).toBe(false)
  })
  it('rolls back guide, immutable history, audit and projection together after a real late Postgres failure', async () => {
    const guide = await create('rollback-guide')
    await fixture.pool
      .query(`CREATE FUNCTION stepdoc_v2.reject_projection() RETURNS TRIGGER LANGUAGE plpgsql SET search_path=pg_catalog AS $$
      BEGIN IF NEW.guide_id='rollback-guide' THEN RAISE EXCEPTION 'fixed_projection_failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER reject_projection BEFORE UPDATE ON stepdoc_v2.guide_search FOR EACH ROW EXECUTE FUNCTION stepdoc_v2.reject_projection();`)
    try {
      await fail(
        await call('guides/rollback-guide', {
          method: 'PUT',
          headers: { 'if-match': '1' },
          body: JSON.stringify({ ...guide, title: 'Uncommitted edit' }),
        }),
        503,
        'storage_unavailable',
      )
      expect(
        guideSchema.parse(await (await call('guides/rollback-guide')).json()),
      ).toEqual(guide)
      expect(
        (
          await fixture.pool.query(
            "SELECT version FROM stepdoc_v2.guide_versions WHERE guide_id='rollback-guide'",
          )
        ).rows,
      ).toEqual([{ version: 1 }])
      expect(
        (
          await fixture.pool.query(
            "SELECT action FROM stepdoc_v2.audit_log WHERE subject='rollback-guide'",
          )
        ).rows,
      ).toEqual([{ action: 'guide.create' }])
    } finally {
      await fixture.pool.query(
        'DROP TRIGGER reject_projection ON stepdoc_v2.guide_search; DROP FUNCTION stepdoc_v2.reject_projection()',
      )
    }
    await expect(
      fixture.pool.query(
        "UPDATE stepdoc_v2.guide_versions SET summary='Changed' WHERE guide_id='rollback-guide'",
      ),
    ).rejects.toMatchObject({ code: 'P0001' })
    await expect(
      fixture.pool.query(
        "DELETE FROM stepdoc_v2.guide_versions WHERE guide_id='rollback-guide'",
      ),
    ).rejects.toMatchObject({ code: 'P0001' })
    expect(
      (
        await call('guides/rollback-guide', {
          method: 'PUT',
          headers: { 'if-match': '1' },
          body: JSON.stringify({ ...guide, title: 'Committed retry' }),
        })
      ).status,
    ).toBe(200)
  })
  it('keeps blobs unreachable after storage failure or a concurrent guide change and removes only its unassociated upload', async () => {
    const guide = await create('upload-failure-guide')
    fixture.objects.failPut()
    await fail(await upload(guide.id), 503, 'storage_unavailable')
    expect(
      (
        await fixture.pool.query(
          'SELECT key FROM stepdoc_v2.blobs WHERE guide_id=$1',
          [guide.id],
        )
      ).rowCount,
    ).toBe(0)
    expect(await readdir(fixture.objects.directory)).toEqual([])
    const held = fixture.objects.holdPut()
    const pending = upload(guide.id)
    try {
      await held.ready
      expect(
        (
          await call('guides/' + guide.id, {
            method: 'PUT',
            headers: { 'if-match': '1' },
            body: JSON.stringify({ ...guide, title: 'Concurrent edit' }),
          })
        ).status,
      ).toBe(200)
    } finally {
      held.release()
    }
    await fail(await pending, 409, 'conflict')
    expect(
      (
        await fixture.pool.query(
          'SELECT key FROM stepdoc_v2.blobs WHERE guide_id=$1',
          [guide.id],
        )
      ).rowCount,
    ).toBe(0)
    expect(await readdir(fixture.objects.directory)).toEqual([])
  })
  it('rejects revocation and member demotion after ordinary image upload before attaching private bytes', async () => {
    const guide = await create('upload-permission-recheck')
    for (const change of ['revoke', 'demote'] as const) {
      const token = await fixture.issue(['guides:write'])
      const member =
        change === 'demote'
          ? await fixture.member('writer-recheck@fixture.test', 'editor')
          : undefined
      if (member)
        await fixture.pool.query(
          'UPDATE stepdoc_v2.tokens SET created_by=$1 WHERE id=$2',
          [member.id, token.id],
        )
      const held = fixture.objects.holdPut(),
        pending = upload(guide.id, token.token)
      try {
        await held.ready
        if (member)
          await fixture.pool.query(
            "UPDATE stepdoc_v2.members SET role='viewer' WHERE id=$1",
            [member.id],
          )
        else await fixture.revoke(token.id)
      } finally {
        held.release()
      }
      await fail(
        await pending,
        member ? 403 : 401,
        member ? 'forbidden' : 'unauthorized',
      )
      expect(
        (
          await fixture.pool.query(
            'SELECT key FROM stepdoc_v2.blobs WHERE guide_id=$1',
            [guide.id],
          )
        ).rowCount,
      ).toBe(0)
      expect(await readdir(fixture.objects.directory)).toEqual([])
    }
  })
  it('checks access before reading storage, rejects public buckets and redirects, and fails closed for corrupt bytes', async () => {
    const guide = await create('private-image-guide')
    const uploaded = await upload(guide.id)
    expect(uploaded.status).toBe(201)
    const { key } = (await uploaded.json()) as { key: string }
    const before = fixture.objects.calls.length
    await fail(await call('blobs/' + key, {}, ''), 401, 'unauthorized')
    await fail(
      await call('blobs/' + key, {}, fixture.other.token),
      404,
      'not_found',
    )
    expect(fixture.objects.calls.length).toBe(before)
    const publicRead = await fetch(
      fixture.objects.url +
        '/storage/v1/object/' +
        fixture.objects.bucket +
        '/' +
        key,
    )
    expect(publicRead.status).toBe(403)
    await publicRead.arrayBuffer()
    fixture.objects.public(true)
    await fail(await call('blobs/' + key), 503, 'storage_unavailable')
    fixture.objects.public(false)
    fixture.objects.redirectGet()
    await fail(await call('blobs/' + key), 500, 'corrupt_data')
    expect(
      Buffer.from(await (await call('blobs/' + key)).arrayBuffer()),
    ).toEqual(png)
    await fixture.objects.corrupt(key)
    await fail(await call('blobs/' + key), 500, 'corrupt_data')
    expect(
      fixture.objects.calls.some((row) =>
        row.path.includes('PRIVATE_FILENAME'),
      ),
    ).toBe(false)
    expect(
      fixture.objects.calls.every((row) => row.path.startsWith('/storage/v1/')),
    ).toBe(true)
  })
  it('uses the actual private CLI for checksummed migrations, shown-once hashed tokens and immediate revocation', async () => {
    expect(await cli('db:migrate', {})).toEqual({
      migrated: 'ai-settings@1',
    })
    expect(await cli('bucket:create', {})).toEqual({
      privateBucket: true,
    })
    const issued = issuedTokenSchema.parse(
      await cli('token:issue', {
        workspaceId: fixture.workspaceId,
        name: 'CLI reader',
        scopes: ['guides:read'],
      }),
    )
    const stored = (
      await fixture.pool.query<{ token_hash: string }>(
        'SELECT token_hash FROM stepdoc_v2.tokens WHERE id=$1',
        [issued.id],
      )
    ).rows[0]
    expect(stored?.token_hash === hash(issued.token)).toBe(true)
    expect(JSON.stringify(stored).includes(issued.token)).toBe(false)
    expect((await call('guides', {}, issued.token)).status).toBe(200)
    expect(await cli('token:revoke', { id: issued.id })).toEqual({
      revoked: true,
    })
    await fail(await call('guides', {}, issued.token), 401, 'unauthorized')
    const marker = (
      await fixture.pool.query<{ sha256: string }>(
        "SELECT sha256 FROM stepdoc_v2.schema_migrations WHERE version='storage@1'",
      )
    ).rows[0]!
    await fixture.pool.query(
      "UPDATE stepdoc_v2.schema_migrations SET sha256='invalid' WHERE version='storage@1'",
    )
    try {
      await expect(cli('db:migrate', {})).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining('corrupt_data'),
      })
    } finally {
      await fixture.pool.query(
        "UPDATE stepdoc_v2.schema_migrations SET sha256=$1 WHERE version='storage@1'",
        [marker.sha256],
      )
    }
    expect(fixture.logs().includes(issued.token)).toBe(false)
  })
  it('preserves committed guides, history, blobs and revocation after actual Postgres and Next process restart', async () => {
    const guide = await create('database-restart-guide')
    const uploaded = await upload(guide.id)
    expect(uploaded.status).toBe(201)
    const { key } = (await uploaded.json()) as { key: string }
    guide.steps[0]!.screenshot = {
      original: key,
      rendered: key,
      width: 1,
      height: 1,
      devicePixelRatio: 1,
    }
    const response = await call('guides/' + guide.id, {
      method: 'PUT',
      headers: { 'if-match': '1' },
      body: JSON.stringify(guide),
    })
    expect(response.status).toBe(200)
    const saved = guideSchema.parse(await response.json())
    const revoked = await fixture.issue(['guides:read'])
    await fixture.revoke(revoked.id)
    await fixture.restartDatabase()
    expect(
      guideSchema.parse(await (await call('guides/' + guide.id)).json()),
    ).toEqual(saved)
    expect(
      Buffer.from(await (await call('blobs/' + key)).arrayBuffer()),
    ).toEqual(png)
    expect(
      (
        (await (
          await call('guides/' + guide.id + '/versions')
        ).json()) as unknown[]
      ).length,
    ).toBe(2)
    await fail(await call('guides', {}, revoked.token), 401, 'unauthorized')
    const legacy = JSON.stringify(
      (
        await fixture.pool.query('SELECT * FROM public.guides WHERE id=$1', [
          fixture.legacyId,
        ])
      ).rows,
    )
    expect(legacy).toBe(fixture.legacySnapshot)
    const unsafe = databasePool(fixture.runtimeUrl)
    try {
      await expect(
        unsafe.query('SELECT * FROM public.guides'),
      ).rejects.toMatchObject({ code: '42501' })
    } finally {
      await unsafe.end()
    }
  })
})
