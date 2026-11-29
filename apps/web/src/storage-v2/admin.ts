import { createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { z } from 'zod'
import { apiScopeSchema } from '@stepdoc/schema/storage-api'
import { ApiError, extensionOrigin, hash, newId } from './config'
import { databasePool, databaseError } from './database'
import { emailSchema, keyed } from './auth-state'

export async function migrations() {
  const directory = new URL('../../supabase/migrations/', import.meta.url)
  const files = (await readdir(directory)).filter((file) =>
    /^\d+_(?:storage_v2|node_auth_capture|node_ai_settings)\.sql$/.test(file),
  )
  if (files.length !== 3) throw new ApiError('storage_unavailable', 503)
  return Promise.all(
    files.sort().map(async (file) => ({
      version: file.endsWith('_storage_v2.sql')
        ? 'storage@1'
        : file.endsWith('_node_ai_settings.sql')
          ? 'ai-settings@1'
          : 'auth-capture@1',
      sql: await readFile(new URL(file, directory), 'utf8'),
    })),
  )
}
export async function migrate(url: string) {
  const pool = databasePool(url)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('stepdoc-v2-storage-migration'))",
    )
    const exists = await client.query<{ table_name: string | null }>(
      "SELECT to_regclass('stepdoc_v2.schema_migrations') AS table_name",
    )
    let hasTable = !!exists.rows[0]?.table_name
    for (const { version, sql } of await migrations()) {
      const checksum = hash(sql.replaceAll('\r\n', '\n'))
      const applied = hasTable
        ? (
            await client.query<{ sha256: string }>(
              'SELECT sha256 FROM stepdoc_v2.schema_migrations WHERE version=$1',
              [version],
            )
          ).rows[0]
        : undefined
      if (applied) {
        if (applied.sha256 !== checksum) throw new ApiError('corrupt_data', 500)
        continue
      }
      await client.query(sql)
      await client.query(
        'INSERT INTO stepdoc_v2.schema_migrations(version,sha256,created_at) VALUES($1,$2,$3)',
        [version, checksum, new Date().toISOString()],
      )
      hasTable = true
    }
    await client.query('COMMIT')
    return { migrated: 'ai-settings@1' }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
    await pool.end()
  }
}
function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input)
  if (!result.success) throw new ApiError('invalid_options')
  return result.data
}
const workspaceId = z.string().regex(/^[a-f0-9]{32}$/)
function scram(password: string) {
  const salt = randomBytes(16)
  const salted = pbkdf2Sync(password, salt, 4096, 32, 'sha256')
  const clientKey = createHmac('sha256', salted).update('Client Key').digest()
  const storedKey = Buffer.from(hash(clientKey), 'hex').toString('base64')
  const serverKey = createHmac('sha256', salted)
    .update('Server Key')
    .digest('base64')
  return `SCRAM-SHA-256$4096:${salt.toString('base64')}$${storedKey}:${serverKey}`
}
/** Private local CLI only. Never imported by HTTP handlers or client code. */
export async function admin(
  url: string,
  command: string,
  raw: unknown,
  authKey = process.env.STEPDOC_AUTH_KEY ?? '',
) {
  if (command === 'db:migrate') {
    parse(z.strictObject({}), raw)
    return migrate(url)
  }
  const pool = databasePool(url),
    client = await pool.connect()
  try {
    await client.query('BEGIN')
    let result: unknown
    if (command === 'member:create' || command === 'owner:create') {
      const input = parse(
        z.strictObject({
          workspaceId,
          email: emailSchema,
          name: z.string().trim().min(1).max(120),
          role: z.enum(['owner', 'editor', 'viewer']).optional(),
        }),
        raw,
      )
      const id = newId(),
        role = command === 'owner:create' ? 'owner' : (input.role ?? 'editor')
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'owner:' + input.workspaceId,
      ])
      if (
        command === 'owner:create' &&
        (
          await client.query(
            'SELECT 1 FROM stepdoc_v2.members WHERE workspace_id=$1 LIMIT 1',
            [input.workspaceId],
          )
        ).rowCount
      )
        throw new ApiError('conflict', 409)
      const code =
        command === 'owner:create'
          ? randomBytes(12)
              .toString('hex')
              .toUpperCase()
              .match(/.{6}/g)!
              .join('-')
          : undefined
      const codeHash = code ? keyed({ authKey }, 'recovery', code) : undefined
      await client.query(
        'INSERT INTO stepdoc_v2.members(id,workspace_id,email,name,role,created_at) VALUES($1,$2,$3,$4,$5,$6)',
        [
          id,
          input.workspaceId,
          input.email,
          input.name,
          role,
          new Date().toISOString(),
        ],
      )
      if (codeHash)
        await client.query(
          'INSERT INTO stepdoc_v2.recovery_codes VALUES($1,$2,NULL)',
          [id, codeHash],
        )
      result = { id, ...(code ? { recoveryCode: code } : {}) }
    } else if (command === 'runtime:create') {
      const input = parse(
        z.strictObject({
          name: z.string().regex(/^[a-z_][a-z0-9_]{2,40}$/),
        }),
        raw,
      )
      const password = randomBytes(32).toString('hex')
      // Only a strict identifier and a generated SCRAM verifier enter DDL.
      await client.query(
        `CREATE ROLE "${input.name}" LOGIN PASSWORD '${scram(password)}' IN ROLE stepdoc_v2_app`,
      )
      const connection = new URL(url)
      connection.username = input.name
      connection.password = password
      result = { name: input.name, databaseUrl: connection.href }
    } else if (command === 'workspace:create') {
      const input = parse(
          z.strictObject({ name: z.string().trim().min(1).max(200) }),
          raw,
        ),
        id = newId()
      await client.query(
        'INSERT INTO stepdoc_v2.workspaces(id,name,created_at) VALUES($1,$2,$3)',
        [id, input.name, new Date().toISOString()],
      )
      await client.query(
        "INSERT INTO stepdoc_v2.audit_log VALUES($1,$2,'cli','workspace.create',$2,'{}',$3)",
        [newId(), id, new Date().toISOString()],
      )
      result = { id }
    } else if (command === 'token:issue') {
      const input = parse(
        z.strictObject({
          workspaceId,
          name: z.string().trim().min(1).max(120),
          scopes: apiScopeSchema
            .array()
            .min(1)
            .max(6)
            .refine((scopes) => new Set(scopes).size === scopes.length),
          origin: z.string().refine(extensionOrigin).optional(),
        }),
        raw,
      )
      if (
        (
          await client.query(
            'SELECT 1 FROM stepdoc_v2.workspaces WHERE id=$1',
            [input.workspaceId],
          )
        ).rowCount !== 1
      )
        throw new ApiError('not_found', 404)
      const id = newId(),
        token = 'sd_' + randomBytes(32).toString('base64url')
      await client.query(
        'INSERT INTO stepdoc_v2.tokens(id,workspace_id,name,kind,token_hash,scopes,extension_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          id,
          input.workspaceId,
          input.name,
          input.origin ? 'extension' : 'token',
          hash(token),
          JSON.stringify(input.scopes),
          input.origin ?? null,
        ],
      )
      if (input.origin)
        await client.query(
          'INSERT INTO stepdoc_v2.extension_origins(origin) VALUES($1) ON CONFLICT DO NOTHING',
          [input.origin],
        )
      await client.query(
        "INSERT INTO stepdoc_v2.audit_log VALUES($1,$2,'cli','token.issue',$3,'{}',$4)",
        [newId(), input.workspaceId, id, new Date().toISOString()],
      )
      result = { id, token, scopes: input.scopes }
    } else if (command === 'token:revoke') {
      const input = parse(z.strictObject({ id: workspaceId }), raw)
      const row = (
        await client.query<{ workspace_id: string }>(
          'UPDATE stepdoc_v2.tokens SET revoked_at=$1 WHERE id=$2 RETURNING workspace_id',
          [new Date().toISOString(), input.id],
        )
      ).rows[0]
      if (!row) throw new ApiError('not_found', 404)
      await client.query(
        "INSERT INTO stepdoc_v2.audit_log VALUES($1,$2,'cli','token.revoke',$3,'{}',$4)",
        [newId(), row.workspace_id, input.id, new Date().toISOString()],
      )
      result = { revoked: true }
    } else throw new ApiError('invalid_options')
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === '42710'
    )
      throw new ApiError('conflict', 409)
    databaseError(error)
  } finally {
    client.release()
    await pool.end()
  }
}
