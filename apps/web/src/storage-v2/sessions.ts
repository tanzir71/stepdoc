import type { PoolClient } from 'pg'
import {
  ApiError,
  hash,
  type Member,
  type Principal,
  type ApiScope,
} from './config'
import { authenticate as bearer } from './tokens'
import { roleScopes, constrain } from './roles'
import {
  audit,
  hashCookie,
  now,
  random,
  requireOrigin,
  scope,
  setCookie,
  type AuthContext,
} from './auth-state'

export async function authenticate(c: AuthContext): Promise<Principal> {
  if (c.request.headers.has('authorization')) return bearer(c.db, c.request)
  const cookieHash = hashCookie(c, 'sd_session')
  const member = await c.db.auth(
    async (client) =>
      (
        await client.query<Member>(
          'SELECT m.* FROM stepdoc_v2.sessions s JOIN stepdoc_v2.members m ON m.id=s.member_id WHERE s.id_hash=$1 AND s.expires_at>$2 AND s.role=m.role',
          [cookieHash, now()],
        )
      ).rows[0],
  )
  if (!member) throw new ApiError('unauthorized', 401)
  if (c.request.method !== 'GET') requireOrigin(c)
  return {
    id: member.id,
    workspace_id: member.workspace_id,
    kind: 'session',
    scopes: roleScopes(member.role),
    extension_id: null,
    member,
    credentialHash: cookieHash,
  }
}
export async function requireLive(
  client: PoolClient,
  p: Principal,
  requested?: ApiScope,
) {
  if (!p.credentialHash) throw new ApiError('unauthorized', 401)
  let scopes = p.scopes
  const member =
    p.kind === 'session' || p.created_by
      ? (
          await client.query<Member>(
            'SELECT * FROM stepdoc_v2.members WHERE id=$1 AND workspace_id=$2 FOR UPDATE',
            [p.kind === 'session' ? p.id : p.created_by, p.workspace_id],
          )
        ).rows[0]
      : undefined
  if ((p.kind === 'session' || p.created_by) && !member)
    throw new ApiError('unauthorized', 401)
  if (p.kind === 'session') {
    const active = (
      await client.query<{ role: string }>(
        'SELECT role FROM stepdoc_v2.sessions WHERE id_hash=$1 AND member_id=$2 AND expires_at>$3 FOR UPDATE',
        [p.credentialHash, p.id, now()],
      )
    ).rows[0]
    if (!active || active.role !== member!.role)
      throw new ApiError('unauthorized', 401)
    scopes = roleScopes(member!.role)
  } else {
    const active = (
      await client.query<{ scopes: ApiScope[] }>(
        'SELECT scopes FROM stepdoc_v2.tokens WHERE id=$1 AND token_hash=$2 AND workspace_id=$3 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>$4) FOR UPDATE',
        [p.id, p.credentialHash, p.workspace_id, now()],
      )
    ).rows[0]
    if (!active) throw new ApiError('unauthorized', 401)
    scopes = member ? constrain(active.scopes, member.role) : active.scopes
  }
  if (requested && !scopes.includes('admin') && !scopes.includes(requested))
    throw new ApiError('forbidden', 403)
  return { ...p, scopes, ...(member ? { member } : {}) }
}
export async function view(client: PoolClient, member: Member, method: string) {
  await scope(client, member.workspace_id)
  const workspace = (
    await client.query<{ id: string; name: string }>(
      'SELECT id,name FROM stepdoc_v2.workspaces WHERE id=$1',
      [member.workspace_id],
    )
  ).rows[0]
  const passkeys = await client.query(
    'SELECT 1 FROM stepdoc_v2.passkeys WHERE member_id=$1 LIMIT 1',
    [member.id],
  )
  return {
    member: {
      id: member.id,
      name: member.name,
      email: member.email,
      role: member.role,
    },
    workspace,
    needsPasskey: method === 'recovery' || !passkeys.rowCount,
  }
}
export async function issueSession(
  c: AuthContext,
  client: PoolClient,
  memberId: string,
  method: string,
) {
  const member = (
    await client.query<Member>(
      'SELECT * FROM stepdoc_v2.members WHERE id=$1 FOR UPDATE',
      [memberId],
    )
  ).rows[0]
  if (!member) throw new ApiError('invalid_credential')
  await scope(client, member.workspace_id)
  const raw = random(),
    expires = now() + 7 * 86400
  await client.query(
    'DELETE FROM stepdoc_v2.sessions WHERE id_hash=$1 OR (member_id=$2 AND expires_at<=$3)',
    [hashCookie(c, 'sd_session'), member.id, now()],
  )
  await client.query(
    'INSERT INTO stepdoc_v2.sessions VALUES($1,$2,$3,$4,$5,$6)',
    [
      hash(raw),
      member.id,
      expires,
      hash(c.request.headers.get('user-agent') ?? ''),
      member.role,
      method,
    ],
  )
  await client.query(
    'UPDATE stepdoc_v2.members SET last_seen_at=$1 WHERE id=$2',
    [new Date().toISOString(), member.id],
  )
  await audit(
    client,
    member.workspace_id,
    'member:' + member.id,
    'auth.' + method,
    member.id,
  )
  return { raw, expires, value: await view(client, member, method) }
}
export function finishSession(
  c: AuthContext,
  issued: Awaited<ReturnType<typeof issueSession>>,
) {
  setCookie(c, 'sd_session', issued.raw, issued.expires)
  return issued.value
}
export async function current(c: AuthContext) {
  const p = await authenticate(c)
  if (p.kind !== 'session' || !p.member) throw new ApiError('unauthorized', 401)
  return c.db.auth(async (client) => {
    const fresh = await requireLive(client, p)
    const session = (
      await client.query<{ method: string }>(
        'SELECT method FROM stepdoc_v2.sessions WHERE id_hash=$1',
        [p.credentialHash],
      )
    ).rows[0]
    if (!session) throw new ApiError('unauthorized', 401)
    return view(client, fresh.member!, session.method)
  }, p.workspace_id)
}
export async function logout(c: AuthContext) {
  requireOrigin(c)
  await c.db.auth((client) =>
    client.query('DELETE FROM stepdoc_v2.sessions WHERE id_hash=$1', [
      hashCookie(c, 'sd_session'),
    ]),
  )
  setCookie(c, 'sd_session', '', 1)
  setCookie(c, 'sd_auth', '', 1)
}
