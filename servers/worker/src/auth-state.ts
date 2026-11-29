import { z } from 'zod'
import type { Context } from 'hono'
import type { Bindings, Principal } from './types'
import { ApiError, config, textHash } from './util'

export type ApiContext = Context<{ Bindings: Bindings }>
export const now = () => Math.floor(Date.now() / 1000)
export const authEnabled = (env: Bindings) =>
  /^[a-f0-9]{64}$/.test(env.STEPDOC_AUTH_KEY ?? '')
export const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
export const random = () => encode(crypto.getRandomValues(new Uint8Array(32)))
export function decode(value: unknown, max = 65536) {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length > max * 2
  )
    throw new ApiError('invalid_credential')
  try {
    const bytes = Uint8Array.from(
      atob(value.replaceAll('-', '+').replaceAll('_', '/')),
      (c) => c.charCodeAt(0),
    )
    if (bytes.length > max || encode(bytes) !== value) throw new Error()
    return bytes
  } catch {
    throw new ApiError('invalid_credential')
  }
}
export async function keyed(env: Bindings, kind: string, value: string) {
  if (!authEnabled(env)) throw new ApiError('auth_unavailable', 503)
  const bytes = Uint8Array.from(env.STEPDOC_AUTH_KEY!.match(/../g)!, (part) =>
    parseInt(part, 16),
  )
  const key = await crypto.subtle.importKey(
    'raw',
    bytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return encode(
    new Uint8Array(
      await crypto.subtle.sign(
        'HMAC',
        key,
        new TextEncoder().encode(kind + '\0' + value),
      ),
    ),
  )
}
export function parse<S extends z.ZodType>(
  schema: S,
  value: unknown,
): z.output<S> {
  const result = schema.safeParse(value)
  if (!result.success) throw new ApiError('invalid_options')
  return result.data
}
export const emailSchema = z
  .email()
  .max(254)
  .transform((value) => value.toLowerCase())
export const actor = (principal: Principal) =>
  `${principal.kind === 'session' ? 'member' : 'token'}:${principal.id}`
export const memberId = (principal: Principal) =>
  principal.kind === 'session' ? principal.id : (principal.created_by ?? null)
export function requireOrigin(c: ApiContext) {
  if (c.req.header('origin') !== config(c.env).origin)
    throw new ApiError('forbidden', 403)
}
export function cookie(c: ApiContext, name: string) {
  const value = (c.req.header('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(name + '='))
    ?.slice(name.length + 1)
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null
}
export function setCookie(
  c: ApiContext,
  name: string,
  value: string,
  expires: number,
) {
  const path = config(c.env).apiPath.slice(0, -'api/v1'.length)
  c.header(
    'Set-Cookie',
    `${name}=${value}; Path=${path}; Expires=${new Date(expires * 1000).toUTCString()}; Secure; HttpOnly; SameSite=Lax`,
    { append: true },
  )
}
export async function rate(c: ApiContext, buckets: [string, number, number][]) {
  const time = now()
  const statements = await Promise.all(
    buckets.map(async ([name, , seconds]) =>
      c.env.DB.prepare(
        'INSERT INTO auth_rates VALUES(?,?,1) ON CONFLICT(key_hash) DO UPDATE SET attempts=CASE WHEN window_started>? THEN attempts+1 ELSE 1 END,window_started=CASE WHEN window_started>? THEN window_started ELSE excluded.window_started END RETURNING attempts',
      ).bind(
        await keyed(c.env, 'rate', name),
        time,
        time - seconds,
        time - seconds,
      ),
    ),
  )
  const results = await c.env.DB.batch<{ attempts: number }>(statements)
  if (
    results.some(
      (result, i) => (result.results[0]?.attempts ?? Infinity) > buckets[i]![1],
    )
  ) {
    c.header('Retry-After', '60')
    throw new ApiError('rate_limited', 429)
  }
}
export const ip = (c: ApiContext) => c.req.header('cf-connecting-ip') ?? 'local'
export const audit = (
  env: Bindings,
  workspace: string,
  who: string,
  action: string,
  subject: string,
) =>
  env.DB.prepare(
    'INSERT INTO audit_log VALUES(lower(hex(randomblob(16))),?,?,?,?,?,?)',
  ).bind(workspace, who, action, subject, '{}', new Date().toISOString())
export const hashCookie = async (c: ApiContext, name: string) => {
  const raw = cookie(c, name)
  return raw ? textHash(raw) : ''
}
