import { apiScopeSchema } from '@stepdoc/schema/storage-api'
import type { z } from 'zod'
import type { Bindings } from './types'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

export type ApiScope = z.output<typeof apiScopeSchema>
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: ContentfulStatusCode = 400,
    readonly currentVersion?: number,
  ) {
    super(`Storage operation failed: ${code}`)
  }
}
export const MAX_JSON_BYTES = 1024 * 1024
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024
export const hex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
export const newId = () => hex(crypto.getRandomValues(new Uint8Array(16)))
export const hash = async (bytes: Uint8Array) =>
  hex(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)),
    ),
  )
export const textHash = (value: string) => hash(new TextEncoder().encode(value))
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
export function config(env: Bindings) {
  const origin = env.STEPDOC_ORIGIN ?? 'http://localhost:8787'
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw new ApiError('invalid_options', 503)
  }
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  )
    throw new ApiError('invalid_options', 503)
  const apiPath = env.STEPDOC_API_PATH ?? '/api/v1'
  if (!/^\/(?:[a-zA-Z0-9_-]+\/)*api\/v1$/.test(apiPath))
    throw new ApiError('invalid_options', 503)
  return {
    origin,
    apiPath,
    maxUploadBytes: integer(
      env.STEPDOC_MAX_UPLOAD_BYTES ?? String(MAX_UPLOAD_BYTES),
      MAX_UPLOAD_BYTES,
    ),
    pageSize: integer(env.STEPDOC_PAGE_SIZE ?? '100', 100),
  }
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
