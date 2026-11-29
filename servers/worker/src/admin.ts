import { z } from 'zod'
import type { D1Database } from '@cloudflare/workers-types'
import { apiScopeSchema } from '@stepdoc/schema/storage-api'
import { ApiError, extensionOrigin, newId, textHash } from './util'
import { emailSchema, keyed } from './auth-state'
import type { Bindings } from './types'

const workspaceInput = z.strictObject({
  name: z.string().trim().min(1).max(200),
})
const tokenInput = z.strictObject({
  workspaceId: z.string().regex(/^[a-f0-9]{32}$/),
  name: z.string().trim().min(1).max(120),
  scopes: apiScopeSchema
    .array()
    .min(1)
    .max(6)
    .refine((scopes) => new Set(scopes).size === scopes.length),
  origin: z.string().refine(extensionOrigin).optional(),
})
const revokeInput = z.strictObject({ id: z.string().regex(/^[a-f0-9]{32}$/) })
function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input)
  if (!result.success) throw new ApiError('invalid_options')
  return result.data
}
function audit(
  db: D1Database,
  workspace: string,
  action: string,
  subject: string,
) {
  return db
    .prepare('INSERT INTO audit_log VALUES(?,?,?,?,?,?,?)')
    .bind(
      newId(),
      workspace,
      'cli',
      action,
      subject,
      '{}',
      new Date().toISOString(),
    )
}
/** Private local administration only. This module is never imported by fetch(). */
export async function admin(
  db: D1Database,
  command: string,
  raw: unknown,
  env?: Bindings,
) {
  if (command === 'member:create' || command === 'owner:create') {
    const input = parse(
      z.strictObject({
        workspaceId: z.string().regex(/^[a-f0-9]{32}$/),
        email: emailSchema,
        name: z.string().trim().min(1).max(120),
        role: z.enum(['owner', 'editor', 'viewer']).optional(),
      }),
      raw,
    )
    const id = newId(),
      role = command === 'owner:create' ? 'owner' : (input.role ?? 'editor')
    const code =
      command === 'owner:create'
        ? [...crypto.getRandomValues(new Uint8Array(12))]
            .map((n) => n.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase()
            .match(/.{6}/g)!
            .join('-')
        : undefined
    const codeHash = code ? await keyed(env!, 'recovery', code) : undefined
    const statements = [
      db
        .prepare(
          `INSERT INTO members(id,workspace_id,email,name,role,created_at) SELECT ?,?,?,?,?,? WHERE ${command === 'owner:create' ? 'NOT EXISTS(SELECT 1 FROM members WHERE workspace_id=?)' : '1'}`,
        )
        .bind(
          id,
          input.workspaceId,
          input.email,
          input.name,
          role,
          new Date().toISOString(),
          ...(command === 'owner:create' ? [input.workspaceId] : []),
        ),
    ]
    if (codeHash)
      statements.push(
        db
          .prepare(
            'INSERT INTO recovery_codes SELECT ?,?,NULL WHERE EXISTS(SELECT 1 FROM members WHERE id=?)',
          )
          .bind(id, codeHash, id),
      )
    try {
      const results = await db.batch(statements)
      if (!results[0]!.meta.changes) throw new ApiError('conflict', 409)
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('UNIQUE constraint failed')
      )
        throw new ApiError('conflict', 409)
      throw error
    }
    return { id, ...(code ? { recoveryCode: code } : {}) }
  }
  if (command === 'workspace:create') {
    const input = parse(workspaceInput, raw),
      id = newId()
    await db.batch([
      db
        .prepare('INSERT INTO workspaces(id,name,created_at) VALUES(?,?,?)')
        .bind(id, input.name, new Date().toISOString()),
      audit(db, id, 'workspace.create', id),
    ])
    return { id }
  }
  if (command === 'token:issue') {
    const input = parse(tokenInput, raw)
    if (
      !(await db
        .prepare('SELECT id FROM workspaces WHERE id=?')
        .bind(input.workspaceId)
        .first())
    )
      throw new ApiError('not_found', 404)
    const id = newId()
    const token =
      'sd_' +
      btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replace(/=+$/, '')
    await db.batch([
      db
        .prepare(
          'INSERT INTO tokens(id,workspace_id,name,kind,token_hash,scopes,extension_id) VALUES(?,?,?,?,?,?,?)',
        )
        .bind(
          id,
          input.workspaceId,
          input.name,
          input.origin ? 'extension' : 'token',
          await textHash(token),
          JSON.stringify(input.scopes),
          input.origin ?? null,
        ),
      audit(db, input.workspaceId, 'token.issue', id),
    ])
    return { id, token, scopes: input.scopes }
  }
  if (command === 'token:revoke') {
    const { id } = parse(revokeInput, raw)
    const row = await db
      .prepare('SELECT workspace_id FROM tokens WHERE id=?')
      .bind(id)
      .first<{ workspace_id: string }>()
    if (!row) throw new ApiError('not_found', 404)
    await db.batch([
      db
        .prepare('UPDATE tokens SET revoked_at=? WHERE id=?')
        .bind(new Date().toISOString(), id),
      audit(db, row.workspace_id, 'token.revoke', id),
    ])
    return { revoked: true }
  }
  throw new ApiError('invalid_options')
}
