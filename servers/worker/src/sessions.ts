import type { Bindings, Member, Principal } from './types'
import { ApiError, textHash } from './util'
import {
  hashCookie,
  now,
  random,
  requireOrigin,
  setCookie,
  type ApiContext,
} from './auth-state'
import { authenticate as bearer } from './tokens'
import { roleScopes } from './roles'
export async function authenticate(c: ApiContext): Promise<Principal> {
  if (c.req.header('authorization') !== undefined)
    return bearer(c.env, c.req.raw)
  const member = await c.env.DB.prepare(
    'SELECT m.*,s.role AS session_role FROM sessions s JOIN members m ON m.id=s.member_id WHERE s.id_hash=? AND s.expires_at>?',
  )
    .bind(await hashCookie(c, 'sd_session'), now())
    .first<Member & { session_role: string }>()
  if (!member || member.role !== member.session_role)
    throw new ApiError('unauthorized', 401)
  if (c.req.method !== 'GET') requireOrigin(c)
  return {
    id: member.id,
    workspace_id: member.workspace_id,
    kind: 'session',
    scopes: roleScopes(member.role),
    extension_id: null,
    member,
  }
}
export async function view(env: Bindings, member: Member, method: string) {
  const workspace = await env.DB.prepare(
    'SELECT id,name FROM workspaces WHERE id=?',
  )
    .bind(member.workspace_id)
    .first()
  return {
    member: {
      id: member.id,
      name: member.name,
      email: member.email,
      role: member.role,
    },
    workspace,
    needsPasskey:
      method === 'recovery' ||
      !(await env.DB.prepare(
        'SELECT id FROM passkeys WHERE member_id=? LIMIT 1',
      )
        .bind(member.id)
        .first()),
  }
}
export async function current(c: ApiContext) {
  const principal = await authenticate(c)
  if (principal.kind !== 'session' || !principal.member)
    throw new ApiError('unauthorized', 401)
  const row = await c.env.DB.prepare(
    'SELECT method FROM sessions WHERE id_hash=?',
  )
    .bind(await hashCookie(c, 'sd_session'))
    .first<{ method: string }>()
  if (!row) throw new ApiError('unauthorized', 401)
  return view(c.env, principal.member, row.method)
}
export async function issuance(
  c: ApiContext,
  member: Member,
  method: string,
  guard = '1',
  args: (string | number | null)[] = [],
) {
  const raw = random(),
    hash = await textHash(raw),
    expires = now() + 7 * 86400
  return {
    raw,
    hash,
    expires,
    statements: [
      c.env.DB.prepare(
        'DELETE FROM sessions WHERE id_hash=? OR expires_at<=?',
      ).bind(await hashCookie(c, 'sd_session'), now()),
      c.env.DB.prepare(
        `INSERT INTO sessions SELECT ?,id,?,?,role,? FROM members WHERE id=? AND ${guard}`,
      ).bind(
        hash,
        expires,
        await textHash(c.req.header('user-agent') ?? ''),
        method,
        member.id,
        ...args,
      ),
      c.env.DB.prepare(
        'UPDATE members SET last_seen_at=? WHERE id=? AND EXISTS(SELECT 1 FROM sessions WHERE id_hash=?)',
      ).bind(new Date().toISOString(), member.id, hash),
      c.env.DB.prepare(
        'INSERT INTO audit_log SELECT lower(hex(randomblob(16))),?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM sessions WHERE id_hash=?)',
      ).bind(
        member.workspace_id,
        'member:' + member.id,
        'auth.' + method,
        member.id,
        '{}',
        new Date().toISOString(),
        hash,
      ),
    ],
  }
}
export async function finish(
  c: ApiContext,
  member: Member,
  method: string,
  issued: Awaited<ReturnType<typeof issuance>>,
) {
  const fresh = await c.env.DB.prepare(
    'SELECT m.* FROM sessions s JOIN members m ON m.id=s.member_id WHERE s.id_hash=? AND s.expires_at>? AND s.role=m.role',
  )
    .bind(issued.hash, now())
    .first<Member>()
  if (!fresh) throw new ApiError('invalid_credential')
  setCookie(c, 'sd_session', issued.raw, issued.expires)
  return view(c.env, fresh, method)
}
export async function login(c: ApiContext, member: Member, method: string) {
  const issued = await issuance(c, member, method)
  await c.env.DB.batch(issued.statements)
  return finish(c, member, method, issued)
}
export async function logout(c: ApiContext) {
  requireOrigin(c)
  await c.env.DB.prepare('DELETE FROM sessions WHERE id_hash=?')
    .bind(await hashCookie(c, 'sd_session'))
    .run()
  setCookie(c, 'sd_session', '', 1)
  setCookie(c, 'sd_auth', '', 1)
}
