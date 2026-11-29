import { apiScopeSchema } from '@stepdoc/schema/storage-api'
import type { Database } from './database'
import {
  ApiError,
  extensionOrigin,
  hash,
  type Principal,
  type Member,
} from './config'
import { constrain } from './roles'

export async function allowsOrigin(db: Database, origin: string) {
  if (!extensionOrigin(origin)) return false
  // Public origin metadata has a separate minimal DB policy; never token data.
  return db.transaction(
    null,
    null,
    async (client) =>
      (
        await client.query(
          'SELECT 1 FROM stepdoc_v2.extension_origins WHERE origin=$1',
          [origin],
        )
      ).rowCount !== 0,
  )
}
export async function authenticate(
  db: Database,
  request: Request,
): Promise<Principal> {
  const authorization = request.headers.get('authorization')
  if (!authorization || !/^Bearer sd_[A-Za-z0-9_-]{43}$/.test(authorization))
    throw new ApiError('unauthorized', 401)
  return db.transaction(null, hash(authorization.slice(7)), async (client) => {
    const row = (
      await client.query<
        Principal & {
          revoked_at: string | null
          last_seen_at: string | null
          member_role: Member['role'] | null
        }
      >(
        'SELECT t.id,t.workspace_id,t.scopes,t.extension_id,t.kind,t.created_by,t.revoked_at,t.last_seen_at,m.role AS member_role FROM stepdoc_v2.tokens t LEFT JOIN stepdoc_v2.members m ON m.id=t.created_by AND m.workspace_id=t.workspace_id WHERE t.token_hash=$1 AND (t.expires_at IS NULL OR t.expires_at>$2)',
        [hash(authorization.slice(7)), Math.floor(Date.now() / 1000)],
      )
    ).rows[0]
    if (!row || row.revoked_at) throw new ApiError('unauthorized', 401)
    const origin = request.headers.get('origin')
    if (
      row.extension_id &&
      !(
        origin === row.extension_id ||
        (origin === null && request.method === 'GET')
      )
    )
      throw new ApiError('forbidden', 403)
    const parsed = apiScopeSchema.array().min(1).max(6).safeParse(row.scopes)
    if (!parsed.success) throw new ApiError('unauthorized', 401)
    if (row.created_by && !row.member_role)
      throw new ApiError('unauthorized', 401)
    if (!row.last_seen_at || Date.parse(row.last_seen_at) <= Date.now() - 60000)
      await client.query(
        'UPDATE stepdoc_v2.tokens SET last_seen_at=$1 WHERE id=$2 AND revoked_at IS NULL',
        [new Date().toISOString(), row.id],
      )
    return {
      id: row.id,
      workspace_id: row.workspace_id,
      extension_id: row.extension_id,
      scopes: row.created_by
        ? constrain(parsed.data, row.member_role!)
        : parsed.data,
      kind: row.kind,
      created_by: row.created_by,
      credentialHash: hash(authorization.slice(7)),
    }
  })
}
