import { apiScopeSchema } from '@stepdoc/schema/storage-api'
import type { Bindings, Principal } from './types'
import { ApiError, extensionOrigin, textHash } from './util'

export async function allowsOrigin(env: Bindings, origin: string) {
  if (!extensionOrigin(origin)) return false
  // A revoked registered origin may receive its authenticated 401 response.
  return !!(await env.DB.prepare(
    'SELECT id FROM tokens WHERE extension_id=? LIMIT 1',
  )
    .bind(origin)
    .first())
}
export async function authenticate(
  env: Bindings,
  request: Request,
): Promise<Principal> {
  const authorization = request.headers.get('authorization')
  if (!authorization || !/^Bearer sd_[A-Za-z0-9_-]{43}$/.test(authorization))
    throw new ApiError('unauthorized', 401)
  const row = await env.DB.prepare(
    'SELECT id,workspace_id,scopes,extension_id,last_seen_at FROM tokens WHERE token_hash=? AND revoked_at IS NULL',
  )
    .bind(await textHash(authorization.slice(7)))
    .first<{
      id: string
      workspace_id: string
      scopes: string
      extension_id: string | null
      last_seen_at: string | null
    }>()
  if (!row) throw new ApiError('unauthorized', 401)
  const origin = request.headers.get('origin')
  if (
    row.extension_id &&
    !(
      origin === row.extension_id ||
      (origin === null && request.method === 'GET')
    )
  )
    throw new ApiError('forbidden', 403)
  let scopes: Principal['scopes']
  try {
    scopes = apiScopeSchema.array().min(1).max(6).parse(JSON.parse(row.scopes))
  } catch {
    throw new ApiError('unauthorized', 401)
  }
  const now = new Date().toISOString()
  if (!row.last_seen_at || Date.parse(row.last_seen_at) <= Date.now() - 60_000)
    await env.DB.prepare(
      'UPDATE tokens SET last_seen_at=? WHERE id=? AND revoked_at IS NULL',
    )
      .bind(now, row.id)
      .run()
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    scopes,
    extension_id: row.extension_id,
  }
}
export function requireScope(
  principal: Principal,
  scope: Principal['scopes'][number],
) {
  if (!principal.scopes.includes('admin') && !principal.scopes.includes(scope))
    throw new ApiError('forbidden', 403)
}
