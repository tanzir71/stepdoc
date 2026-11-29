import { createHmac, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { PoolClient } from 'pg'
import { Database } from './database'
import { ApiError, hash, newId, type Settings } from './config'

export interface AuthContext {
  request: Request
  headers: Headers
  db: Database
  settings: Settings
}
export const now = () => Math.floor(Date.now() / 1000)
export const random = () => randomBytes(32).toString('base64url')
export const authEnabled = (settings: Pick<Settings, 'authKey'>) =>
  /^[a-f0-9]{64}$/.test(settings.authKey)
export function keyed(
  settings: Pick<Settings, 'authKey'>,
  kind: string,
  value: string,
) {
  if (!authEnabled(settings)) throw new ApiError('auth_unavailable', 503)
  return createHmac('sha256', Buffer.from(settings.authKey, 'hex'))
    .update(kind + '\0' + value)
    .digest('base64url')
}
export const encode = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString('base64url')
export function decode(value: unknown, max = 65536) {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length > max * 2
  )
    throw new ApiError('invalid_credential')
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length > max || encode(bytes) !== value)
    throw new ApiError('invalid_credential')
  return bytes
}
export function parse<S extends z.ZodType>(
  schema: S,
  input: unknown,
): z.output<S> {
  const result = schema.safeParse(input)
  if (!result.success) throw new ApiError('invalid_options')
  return result.data
}
export const emailSchema = z
  .email()
  .max(254)
  .transform((value) => value.toLowerCase())
export function requireOrigin(c: AuthContext) {
  if (c.request.headers.get('origin') !== c.settings.origin)
    throw new ApiError('forbidden', 403)
}
export function hashCookie(c: AuthContext, name: string) {
  const value = (c.request.headers.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(name + '='))
    ?.slice(name.length + 1)
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? hash(value) : ''
}
export function setCookie(
  c: AuthContext,
  name: string,
  value: string,
  expires: number,
) {
  const path = c.settings.apiPath.slice(0, -'api/v1'.length)
  c.headers.append(
    'Set-Cookie',
    `${name}=${value}; Path=${path}; Expires=${new Date(expires * 1000).toUTCString()}; Secure; HttpOnly; SameSite=Lax`,
  )
}
export async function scope(client: PoolClient, workspace: string) {
  await client.query("SELECT set_config('stepdoc.workspace_id',$1,true)", [
    workspace,
  ])
}
export async function audit(
  client: PoolClient,
  workspace: string,
  who: string,
  action: string,
  subject: string,
) {
  await client.query(
    'INSERT INTO stepdoc_v2.audit_log VALUES($1,$2,$3,$4,$5,$6,$7)',
    [newId(), workspace, who, action, subject, '{}', new Date().toISOString()],
  )
}
export async function rate(
  c: AuthContext,
  buckets: [string, number, number][],
) {
  const time = now()
  const counts = await c.db.auth(async (client) => {
    const results: number[] = []
    for (const [name, , seconds] of buckets) {
      const row = (
        await client.query<{ attempts: number }>(
          `INSERT INTO stepdoc_v2.auth_rates VALUES($1,$2,1) ON CONFLICT(key_hash) DO UPDATE SET
         attempts=CASE WHEN auth_rates.window_started>$3 THEN auth_rates.attempts+1 ELSE 1 END,
         window_started=CASE WHEN auth_rates.window_started>$3 THEN auth_rates.window_started ELSE excluded.window_started END RETURNING attempts`,
          [keyed(c.settings, 'rate', name), time, time - seconds],
        )
      ).rows[0]
      results.push(row?.attempts ?? Infinity)
    }
    return results
  })
  // Commit failed-guess accounting before reporting the error.
  if (counts.some((count, i) => count > buckets[i]![1])) {
    c.headers.set('Retry-After', '60')
    throw new ApiError('rate_limited', 429)
  }
}
