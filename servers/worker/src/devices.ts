import { z } from 'zod'
import { apiScopeSchema } from '@stepdoc/schema/storage-api'
import type { Principal, Member } from './types'
import { ApiError, extensionOrigin, newId, textHash } from './util'
import {
  actor,
  audit,
  memberId,
  keyed,
  now,
  parse,
  random,
  rate,
  ip,
  type ApiContext,
} from './auth-state'
import { requireScope } from './tokens'
import { constrain } from './roles'

function manage(principal: Principal) {
  if (principal.kind === 'session' && principal.member?.role === 'editor')
    return
  requireScope(principal, 'admin')
}
export async function pairingCode(c: ApiContext, principal: Principal) {
  manage(principal)
  await rate(c, [[`pair-create:${actor(principal)}`, 10, 60]])
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const chars = [...crypto.getRandomValues(new Uint8Array(6))]
    .map((n) => alphabet[n % 32])
    .join('')
  const code = chars.slice(0, 3) + '-' + chars.slice(3),
    expires = now() + 300
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM pairing_codes WHERE expires_at<?').bind(
      now() - 86400,
    ),
    c.env.DB.prepare(
      'INSERT INTO pairing_codes VALUES(?,?,?,?,?,NULL,NULL)',
    ).bind(
      await keyed(c.env, 'pair', code),
      principal.workspace_id,
      actor(principal),
      memberId(principal),
      expires,
    ),
    audit(
      c.env,
      principal.workspace_id,
      actor(principal),
      'pairing.create',
      principal.workspace_id,
    ),
  ])
  return { code, expiresAt: new Date(expires * 1000).toISOString() }
}
export async function claim(c: ApiContext, input: unknown) {
  await rate(c, [
    [`pair-claim:${ip(c)}`, 10, 60],
    [`pair-hour:${ip(c)}`, 60, 3600],
  ])
  const body = parse(
    z.strictObject({
      code: z.string(),
      deviceName: z.string(),
      extensionId: z.string(),
    }),
    input,
  )
  const origin = c.req.header('origin') ?? ''
  if (!extensionOrigin(origin) || new URL(origin).host !== body.extensionId)
    throw new ApiError('forbidden', 403)
  if (
    !/^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(body.code) ||
    !body.deviceName.trim() ||
    body.deviceName.length > 120
  )
    throw new ApiError('invalid_code')
  const hash = await keyed(c.env, 'pair', body.code)
  const row = await c.env.DB.prepare(
    'SELECT * FROM pairing_codes WHERE code_hash=? AND expires_at>? AND used_at IS NULL',
  )
    .bind(hash, now())
    .first<{
      workspace_id: string
      created_by: string
      member_id: string | null
    }>()
  if (!row) throw new ApiError('invalid_code')
  // Revalidate the issuer at claim time, including role changes and revocation.
  if (row.member_id) {
    const member = await c.env.DB.prepare(
      'SELECT role FROM members WHERE id=? AND workspace_id=?',
    )
      .bind(row.member_id, row.workspace_id)
      .first<Pick<Member, 'role'>>()
    if (!member || member.role === 'viewer') throw new ApiError('invalid_code')
  }
  if (row.created_by.startsWith('token:')) {
    const issuer = await c.env.DB.prepare(
      'SELECT t.scopes,t.created_by,m.role FROM tokens t LEFT JOIN members m ON m.id=t.created_by AND m.workspace_id=t.workspace_id WHERE t.id=? AND t.workspace_id=? AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>?)',
    )
      .bind(row.created_by.slice(6), row.workspace_id, now())
      .first<{
        scopes: string
        created_by: string | null
        role: Member['role'] | null
      }>()
    if (
      !issuer ||
      (issuer.created_by !== null && issuer.role === null) ||
      !(
        issuer.created_by !== null
          ? constrain(
              apiScopeSchema.array().parse(JSON.parse(issuer.scopes)),
              issuer.role!,
            )
          : apiScopeSchema.array().parse(JSON.parse(issuer.scopes))
      ).includes('admin')
    )
      throw new ApiError('invalid_code')
  }
  const id = newId(),
    token = 'sd_' + random(),
    scopes = ['capture:write', 'guides:read'] as const
  const guard = `EXISTS(SELECT 1 FROM pairing_codes WHERE code_hash=? AND claim_id=?)`
  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE pairing_codes SET used_at=?,claim_id=? WHERE code_hash=? AND used_at IS NULL AND expires_at>?
       AND (member_id IS NULL OR EXISTS(SELECT 1 FROM members m WHERE m.id=pairing_codes.member_id AND m.workspace_id=pairing_codes.workspace_id AND m.role IN ('owner','editor')))
       AND (substr(created_by,1,6)!='token:' OR EXISTS(SELECT 1 FROM tokens t LEFT JOIN members m ON m.id=t.created_by AND m.workspace_id=t.workspace_id
        WHERE t.id=substr(pairing_codes.created_by,7) AND t.workspace_id=pairing_codes.workspace_id AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>?)
        AND (t.created_by IS NULL OR m.role='owner') AND EXISTS(SELECT 1 FROM json_each(t.scopes) WHERE value='admin')))`,
    ).bind(now(), id, hash, now(), now()),
    c.env.DB.prepare(
      `INSERT INTO tokens(id,workspace_id,name,kind,token_hash,scopes,extension_id,created_by) SELECT ?,?,?,'extension',?,?,?,? WHERE ${guard}`,
    ).bind(
      id,
      row.workspace_id,
      body.deviceName.trim(),
      await textHash(token),
      JSON.stringify(scopes),
      origin,
      row.member_id,
      hash,
      id,
    ),
    c.env.DB.prepare(
      `INSERT INTO audit_log SELECT lower(hex(randomblob(16))),?,?,?,?,?,? WHERE ${guard}`,
    ).bind(
      row.workspace_id,
      row.created_by,
      'pairing.claim',
      id,
      '{}',
      new Date().toISOString(),
      hash,
      id,
    ),
  ])
  if (!results[0]!.meta.changes || !results[1]!.meta.changes)
    throw new ApiError('invalid_code')
  return { id, token, scopes: [...scopes] }
}
export async function list(c: ApiContext, principal: Principal) {
  manage(principal)
  const own =
    principal.kind === 'session' && principal.member?.role === 'editor'
  const rows = await c.env.DB.prepare(
    `SELECT id,kind,name,scopes,last_seen_at AS lastSeenAt FROM tokens WHERE workspace_id=? AND revoked_at IS NULL${own ? ' AND created_by=?' : ''} ORDER BY id`,
  )
    .bind(principal.workspace_id, ...(own ? [principal.id] : []))
    .all<{
      id: string
      kind: string
      name: string
      scopes: string
      lastSeenAt: string | null
    }>()
  return rows.results.map((row) => ({
    ...row,
    scopes: apiScopeSchema.array().parse(JSON.parse(row.scopes)),
  }))
}
export async function issue(
  c: ApiContext,
  principal: Principal,
  input: unknown,
) {
  manage(principal)
  const body = parse(
    z.strictObject({
      name: z.string().trim().min(1).max(120),
      scopes: apiScopeSchema
        .array()
        .min(1)
        .max(6)
        .refine((values) => new Set(values).size === values.length),
    }),
    input,
  )
  for (const scope of body.scopes) requireScope(principal, scope)
  await rate(c, [[`token-create:${actor(principal)}`, 10, 60]])
  const id = newId(),
    token = 'sd_' + random()
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO tokens(id,workspace_id,name,kind,token_hash,scopes,created_by) VALUES(?,?,?,'token',?,?,?)",
    ).bind(
      id,
      principal.workspace_id,
      body.name,
      await textHash(token),
      JSON.stringify(body.scopes),
      memberId(principal),
    ),
    audit(c.env, principal.workspace_id, actor(principal), 'token.issue', id),
  ])
  return { id, token, scopes: body.scopes }
}
export async function revoke(c: ApiContext, principal: Principal, id: string) {
  manage(principal)
  const own =
    principal.kind === 'session' && principal.member?.role === 'editor'
  const result = await c.env.DB.prepare(
    `UPDATE tokens SET revoked_at=? WHERE id=? AND workspace_id=?${own ? ' AND created_by=?' : ''}`,
  )
    .bind(
      new Date().toISOString(),
      id,
      principal.workspace_id,
      ...(own ? [principal.id] : []),
    )
    .run()
  if (!result.meta.changes) throw new ApiError('not_found', 404)
  await audit(
    c.env,
    principal.workspace_id,
    actor(principal),
    'token.revoke',
    id,
  ).run()
}
