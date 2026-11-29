import { Pool, type PoolClient } from 'pg'
import { ApiError } from './config'

export function databasePool(connectionString: string) {
  let url: URL
  try {
    url = new URL(connectionString)
  } catch {
    throw new ApiError('invalid_options', 503)
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.username ||
    !url.password ||
    !url.pathname.slice(1)
  )
    throw new ApiError('invalid_options', 503)
  // URL SSL flags must never override certificate verification on remote hosts.
  if (
    [...url.searchParams].some(
      ([key, value]) => key !== 'sslmode' || value !== 'verify-full',
    )
  )
    throw new ApiError('invalid_options', 503)
  url.search = ''
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  const pool = new Pool({
    connectionString: url.href,
    ssl: loopback ? false : { rejectUnauthorized: true },
    max: 8,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 10000,
    idle_in_transaction_session_timeout: 15000,
    application_name: 'stepdoc-storage-v2',
  })
  // Never emit raw driver errors, query text, connection strings or credentials.
  pool.on('error', () => {})
  return pool
}
export class Database {
  readonly pool: Pool
  constructor(url: string) {
    this.pool = databasePool(url)
  }
  async transaction<T>(
    workspace: string | null,
    tokenHash: string | null,
    work: (client: PoolClient) => Promise<T>,
    auth = false,
  ): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const role = await client.query<{ allowed: boolean }>(
        `SELECT NOT r.rolsuper AND NOT r.rolbypassrls AND pg_has_role(current_user,'stepdoc_v2_app','MEMBER')
         AND NOT pg_has_role(current_user::regrole,n.nspowner,'MEMBER') AS allowed
         FROM pg_roles r JOIN pg_namespace n ON n.nspname='stepdoc_v2' WHERE r.rolname=current_user`,
      )
      if (role.rows[0]?.allowed !== true)
        throw new ApiError('storage_unavailable', 503)
      await client.query(
        "SELECT set_config('stepdoc.workspace_id',$1,true),set_config('stepdoc.token_hash',$2,true),set_config('stepdoc.auth_mode',$3,true)",
        [workspace ?? '', tokenHash ?? '', auth ? '1' : ''],
      )
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }
  workspace<T>(id: string, work: (client: PoolClient) => Promise<T>) {
    return this.transaction(id, null, work)
  }
  auth<T>(
    work: (client: PoolClient) => Promise<T>,
    workspace: string | null = null,
  ) {
    return this.transaction(workspace, null, work, true)
  }
  close() {
    return this.pool.end()
  }
}
export function databaseError(error: unknown): never {
  const code =
    error && typeof error === 'object' && 'code' in error ? error.code : null
  const message = error instanceof Error ? error.message : ''
  if (message.includes('sd_invalid_blob')) throw new ApiError('invalid_blob')
  if (code === '23505') throw new ApiError('conflict', 409)
  throw error
}
