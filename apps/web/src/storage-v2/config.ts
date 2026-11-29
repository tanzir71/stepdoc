import { createHash, randomBytes } from 'node:crypto'
import { apiScopeSchema } from '@stepdoc/schema/storage-api'
import type { z } from 'zod'

export type ApiScope = z.output<typeof apiScopeSchema>

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
    readonly currentVersion?: number,
  ) {
    super(`Storage operation failed: ${code}`)
  }
}
export const MAX_JSON_BYTES = 1024 * 1024
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024
export const newId = () => randomBytes(16).toString('hex')
export const hash = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex')
export const extensionOrigin = (value: string) =>
  /^(?:chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(
    value,
  )

function integer(value: string, maximum: number) {
  if (
    !/^[1-9][0-9]*$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) > maximum
  )
    throw new ApiError('invalid_options', 503)
  return Number(value)
}
function httpOrigin(value: string) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ApiError('invalid_options', 503)
  }
  if (
    url.origin !== value ||
    url.username ||
    url.password ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  )
    throw new ApiError('invalid_options', 503)
  return value
}
export function config(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const origin = httpOrigin(env.STEPDOC_ORIGIN ?? 'http://localhost:3000')
  const apiPath = env.STEPDOC_API_PATH ?? '/api/v1'
  if (!/^\/(?:[a-zA-Z0-9_-]+\/)*api\/v1$/.test(apiPath))
    throw new ApiError('invalid_options', 503)
  const bucket = env.STEPDOC_STORAGE_BUCKET ?? 'stepdoc-v2-images'
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket))
    throw new ApiError('invalid_options', 503)
  const storageUrl = httpOrigin(env.STEPDOC_STORAGE_URL ?? '')
  const storageKey = env.STEPDOC_STORAGE_KEY ?? ''
  if (
    storageKey.length < 16 ||
    storageKey.length > 16384 ||
    /[\r\n]/.test(storageKey)
  )
    throw new ApiError('invalid_options', 503)
  return {
    origin,
    apiPath,
    bucket,
    storageUrl,
    storageKey,
    authKey: env.STEPDOC_AUTH_KEY ?? '',
    mailFrom: env.STEPDOC_MAIL_FROM ?? '',
    smtp: smtpConfig(env),
    databaseUrl: env.STEPDOC_DATABASE_URL ?? '',
    maxUploadBytes: integer(
      env.STEPDOC_MAX_UPLOAD_BYTES ?? String(MAX_UPLOAD_BYTES),
      MAX_UPLOAD_BYTES,
    ),
    pageSize: integer(env.STEPDOC_PAGE_SIZE ?? '100', 100),
  }
}
export type Settings = ReturnType<typeof config>
function smtpConfig(env: Readonly<Record<string, string | undefined>>) {
  const host = env.STEPDOC_SMTP_HOST
  if (!host) return null
  if (
    !/^[a-zA-Z0-9._-]+$/.test(host) ||
    !['true', 'false', undefined].includes(env.STEPDOC_SMTP_SECURE)
  )
    throw new ApiError('invalid_options', 503)
  const secure = env.STEPDOC_SMTP_SECURE === 'true'
  const user = env.STEPDOC_SMTP_USER,
    pass = env.STEPDOC_SMTP_PASSWORD
  if (!!user !== !!pass) throw new ApiError('invalid_options', 503)
  return {
    host,
    port: integer(env.STEPDOC_SMTP_PORT ?? (secure ? '465' : '587'), 65535),
    secure,
    requireTLS: !secure && !['localhost', '127.0.0.1'].includes(host),
    ...(user && pass ? { auth: { user, pass } } : {}),
  }
}
export interface Member {
  id: string
  workspace_id: string
  email: string
  name: string
  role: 'owner' | 'editor' | 'viewer'
}
export interface Principal {
  id: string
  workspace_id: string
  scopes: ApiScope[]
  extension_id: string | null
  kind?: 'token' | 'extension' | 'session'
  member?: Member
  created_by?: string | null
  credentialHash?: string
}
export const actor = (principal: Principal) =>
  `${principal.kind === 'session' ? 'member' : 'token'}:${principal.id}`
export const memberId = (principal: Principal) =>
  principal.kind === 'session' ? principal.id : (principal.created_by ?? null)
export function requireScope(principal: Principal, scope: ApiScope) {
  if (!principal.scopes.includes('admin') && !principal.scopes.includes(scope))
    throw new ApiError('forbidden', 403)
}

export async function readBounded(request: Request, limit: number) {
  const length = request.headers.get('content-length')
  if (length && (!/^[0-9]+$/.test(length) || Number(length) > limit))
    throw new ApiError('upload_too_large', 413)
  const reader = request.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel().catch(() => {})
        throw new ApiError('upload_too_large', 413)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}
export async function jsonBody(request: Request): Promise<unknown> {
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
    'application/json'
  )
    throw new ApiError('unsupported_media_type', 415)
  const bytes = await readBounded(request, MAX_JSON_BYTES)
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    ) as unknown
  } catch {
    throw new ApiError('invalid_guide')
  }
}
