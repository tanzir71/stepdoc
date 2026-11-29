import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { apiScopeSchema } from '@stepdoc/schema/storage-api'
import {
  ApiError,
  actor,
  extensionOrigin,
  hash,
  memberId,
  newId,
  requireScope,
  type Member,
  type Principal,
} from './config'
import {
  audit,
  keyed,
  now,
  parse,
  random,
  rate,
  scope,
  type AuthContext,
} from './auth-state'
import { requireLive } from './sessions'
import { constrain } from './roles'

function manage(p: Principal) {
  if (p.kind === 'session' && p.member?.role === 'editor') return
  requireScope(p, 'admin')
}
export async function pairingCode(c: AuthContext, p: Principal) {
  manage(p)
  await rate(c, [['pair-create:' + actor(p), 10, 60]])
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const chars = [...randomBytes(6)].map((n) => alphabet[n % 32]).join('')
  const code = chars.slice(0, 3) + '-' + chars.slice(3),
    expires = now() + 300
  await c.db.auth(async (client) => {
    const fresh = await requireLive(client, p)
    manage(fresh)
    await client.query(
      'DELETE FROM stepdoc_v2.pairing_codes WHERE workspace_id=$1 AND expires_at<$2',
      [p.workspace_id, now() - 86400],
    )
    await client.query(
      'INSERT INTO stepdoc_v2.pairing_codes VALUES($1,$2,$3,$4,$5,NULL)',
      [
        keyed(c.settings, 'pair', code),
        p.workspace_id,
        actor(fresh),
        memberId(fresh),
        expires,
      ],
    )
    await audit(
      client,
      p.workspace_id,
      actor(fresh),
      'pairing.create',
      p.workspace_id,
    )
  }, p.workspace_id)
  return { code, expiresAt: new Date(expires * 1000).toISOString() }
}
export async function claim(c: AuthContext, input: unknown) {
  await rate(c, [
    ['pair-claim-node', 10, 60],
    ['pair-hour-node', 60, 3600],
  ])
  const body = parse(
    z.strictObject({
      code: z.string(),
      deviceName: z.string(),
      extensionId: z.string(),
    }),
    input,
  )
  const origin = c.request.headers.get('origin') ?? ''
  if (!extensionOrigin(origin) || new URL(origin).host !== body.extensionId)
    throw new ApiError('forbidden', 403)
  if (
    !/^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(body.code) ||
    !body.deviceName.trim() ||
    body.deviceName.length > 120
  )
    throw new ApiError('invalid_code')
  const codeHash = keyed(c.settings, 'pair', body.code)
  const id = newId(),
    token = 'sd_' + random(),
    scopes = ['capture:write', 'guides:read'] as const
  await c.db.auth(async (client) => {
    const row = (
      await client.query<{
        workspace_id: string
        created_by: string
        member_id: string | null
      }>(
        'SELECT * FROM stepdoc_v2.pairing_codes WHERE code_hash=$1 AND expires_at>$2 AND used_at IS NULL FOR UPDATE',
        [codeHash, now()],
      )
    ).rows[0]
    if (!row) throw new ApiError('invalid_code')
    await scope(client, row.workspace_id)
    const member = row.member_id
      ? (
          await client.query<Member>(
            'SELECT * FROM stepdoc_v2.members WHERE id=$1 AND workspace_id=$2 FOR UPDATE',
            [row.member_id, row.workspace_id],
          )
        ).rows[0]
      : undefined
    if (row.member_id && (!member || member.role === 'viewer'))
      throw new ApiError('invalid_code')
    if (row.created_by.startsWith('token:')) {
      const issuer = (
        await client.query<{ scopes: unknown; created_by: string | null }>(
          'SELECT scopes,created_by FROM stepdoc_v2.tokens WHERE id=$1 AND workspace_id=$2 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>$3) FOR UPDATE',
          [row.created_by.slice(6), row.workspace_id, now()],
        )
      ).rows[0]
      if (!issuer || issuer.created_by !== row.member_id)
        throw new ApiError('invalid_code')
      const parsed = apiScopeSchema.array().parse(issuer.scopes)
      if (!(member ? constrain(parsed, member.role) : parsed).includes('admin'))
        throw new ApiError('invalid_code')
    } else if (!member || row.created_by !== 'member:' + member.id)
      throw new ApiError('invalid_code')
    await client.query(
      'UPDATE stepdoc_v2.pairing_codes SET used_at=$1 WHERE code_hash=$2',
      [now(), codeHash],
    )
    await client.query(
      "INSERT INTO stepdoc_v2.tokens(id,workspace_id,name,kind,token_hash,scopes,extension_id,created_by) VALUES($1,$2,$3,'extension',$4,$5,$6,$7)",
      [
        id,
        row.workspace_id,
        body.deviceName.trim(),
        hash(token),
        JSON.stringify(scopes),
        origin,
        row.member_id,
      ],
    )
    await client.query(
      'INSERT INTO stepdoc_v2.extension_origins(origin) VALUES($1) ON CONFLICT DO NOTHING',
      [origin],
    )
    await audit(client, row.workspace_id, row.created_by, 'pairing.claim', id)
  })
  return { id, token, scopes: [...scopes] }
}
export async function list(c: AuthContext, p: Principal) {
  manage(p)
  return c.db.auth(async (client) => {
    const fresh = await requireLive(client, p)
    manage(fresh)
    const own = fresh.kind === 'session' && fresh.member?.role === 'editor'
    const rows = await client.query<{
      id: string
      kind: string
      name: string
      scopes: unknown
      lastSeenAt: string | null
    }>(
      `SELECT id,kind,name,scopes,last_seen_at AS "lastSeenAt" FROM stepdoc_v2.tokens WHERE workspace_id=$1 AND revoked_at IS NULL${own ? ' AND created_by=$2' : ''} ORDER BY id`,
      [p.workspace_id, ...(own ? [p.id] : [])],
    )
    return rows.rows.map((row) => ({
      ...row,
      scopes: apiScopeSchema.array().parse(row.scopes),
    }))
  }, p.workspace_id)
}
export async function issue(c: AuthContext, p: Principal, input: unknown) {
  manage(p)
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
  await rate(c, [['token-create:' + actor(p), 10, 60]])
  const id = newId(),
    token = 'sd_' + random()
  await c.db.auth(async (client) => {
    const fresh = await requireLive(client, p)
    manage(fresh)
    for (const requested of body.scopes) requireScope(fresh, requested)
    await client.query(
      "INSERT INTO stepdoc_v2.tokens(id,workspace_id,name,kind,token_hash,scopes,created_by) VALUES($1,$2,$3,'token',$4,$5,$6)",
      [
        id,
        p.workspace_id,
        body.name,
        hash(token),
        JSON.stringify(body.scopes),
        memberId(fresh),
      ],
    )
    await audit(client, p.workspace_id, actor(fresh), 'token.issue', id)
  }, p.workspace_id)
  return { id, token, scopes: body.scopes }
}
export async function revoke(c: AuthContext, p: Principal, id: string) {
  manage(p)
  await c.db.auth(async (client) => {
    const fresh = await requireLive(client, p)
    manage(fresh)
    const own = fresh.kind === 'session' && fresh.member?.role === 'editor'
    const result = await client.query(
      `UPDATE stepdoc_v2.tokens SET revoked_at=$1 WHERE id=$2 AND workspace_id=$3${own ? ' AND created_by=$4' : ''}`,
      [new Date().toISOString(), id, p.workspace_id, ...(own ? [p.id] : [])],
    )
    if (result.rowCount !== 1) throw new ApiError('not_found', 404)
    await audit(client, p.workspace_id, actor(fresh), 'token.revoke', id)
  }, p.workspace_id)
}
