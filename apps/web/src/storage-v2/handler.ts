import { StorageError } from '@stepdoc/storage/adapter'
import {
  ApiError,
  config,
  extensionOrigin,
  hash,
  jsonBody,
  MAX_JSON_BYTES,
  requireScope,
  type Settings,
} from './config'
import { Database } from './database'
import { Objects } from './objects'
import { allowsOrigin } from './tokens'
import { authenticate, current, logout } from './sessions'
import { authEnabled } from './auth-state'
import {
  options as passkeyOptions,
  verify as passkeyVerify,
  passkeysAvailable,
} from './passkeys'
import { mailEnabled, requestCode, verifyCode } from './codes'
import { claim, pairingCode, issue, list as devices, revoke } from './devices'
import { commitCapture, stageCapture } from './captures'
import { ai } from './ai'
import {
  createGuide,
  deleteGuide,
  guideRow,
  listGuides,
  saveGuide,
  versions,
} from './guides'
import { getBlob, putBlob, uploadForm } from './blobs'

interface Backend {
  settings: Settings
  db: Database
  objects: Objects
}
const root = globalThis as typeof globalThis & {
  __stepdocStorageV2?: { fingerprint: string; backend: Backend }
}
export function backend(): Backend {
  const settings = config()
  const fingerprint = hash(JSON.stringify(settings))
  if (root.__stepdocStorageV2?.fingerprint !== fingerprint) {
    void root.__stepdocStorageV2?.backend.db.close().catch(() => {})
    root.__stepdocStorageV2 = {
      fingerprint,
      backend: {
        settings,
        db: new Database(settings.databaseUrl),
        objects: new Objects(settings),
      },
    }
  }
  return root.__stepdocStorageV2.backend
}
const json = (value: unknown, status = 200, headers?: HeadersInit) =>
  Response.json(value, { status, headers })
export async function handleStorage(request: Request): Promise<Response> {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'none'; connect-src 'self'; frame-ancestors 'none'",
    Vary: 'Origin',
  })
  if (new URL(request.url).protocol === 'https:')
    headers.set('Strict-Transport-Security', 'max-age=31536000')
  let response: Response
  try {
    response = await dispatch(request, headers)
  } catch (error) {
    const failure =
      error instanceof ApiError
        ? error
        : error instanceof StorageError
          ? new ApiError(error.code, error.code === 'corrupt_data' ? 500 : 400)
          : new ApiError('storage_unavailable', 503)
    response = json(
      {
        error: {
          code: failure.code,
          message: 'Storage operation failed.',
          ...(failure.currentVersion !== undefined && {
            currentVersion: failure.currentVersion,
          }),
        },
      },
      failure.status,
    )
  }
  for (const [key, value] of headers)
    if (key !== 'set-cookie') response.headers.set(key, value)
  for (const cookie of headers.getSetCookie())
    response.headers.append('Set-Cookie', cookie)
  return response
}
async function dispatch(request: Request, headers: Headers) {
  const { db, objects, settings } = backend()
  const c = { request, headers, db, settings }
  const url = new URL(request.url)
  if (
    !url.pathname.startsWith(settings.apiPath + '/') ||
    /%(?:2f|5c|00)/i.test(url.pathname)
  )
    throw new ApiError('not_found', 404)
  let route: string
  try {
    route = decodeURIComponent(url.pathname.slice(settings.apiPath.length + 1))
  } catch {
    throw new ApiError('not_found', 404)
  }
  if (/[\\\0]/.test(route)) throw new ApiError('not_found', 404)
  const origin = request.headers.get('origin')
  if (origin !== null) {
    if (
      origin !== settings.origin &&
      !(route === 'pairing/claim' && extensionOrigin(origin)) &&
      !(await allowsOrigin(db, origin))
    )
      throw new ApiError('forbidden', 403)
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set(
      'Access-Control-Expose-Headers',
      'ETag, Content-Type, Content-Length',
    )
    if (origin === settings.origin)
      headers.set('Access-Control-Allow-Credentials', 'true')
  }
  if (request.method === 'OPTIONS') {
    if (
      !origin ||
      !['GET', 'POST', 'PUT', 'DELETE'].includes(
        request.headers.get('access-control-request-method') ?? '',
      ) ||
      (request.headers.get('access-control-request-headers') ?? '')
        .toLowerCase()
        .split(',')
        .some(
          (value) =>
            value.trim() &&
            !['authorization', 'content-type', 'if-match'].includes(
              value.trim(),
            ),
        )
    )
      throw new ApiError('forbidden', 403)
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE')
    headers.set(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, If-Match',
    )
    headers.set('Access-Control-Max-Age', '600')
    return new Response(null, { status: 204 })
  }
  const method = request.method
  if (route === 'health') {
    if (method !== 'GET') throw new ApiError('method_not_allowed', 405)
    await db.transaction(null, null, async (client) => {
      const migration = await client.query(
        "SELECT 1 FROM stepdoc_v2.schema_migrations WHERE version IN ('storage@1','auth-capture@1','ai-settings@1')",
      )
      if (migration.rowCount !== 3)
        throw new ApiError('storage_unavailable', 503)
    })
    await objects.check()
    return json({
      target: 'node-postgres',
      version: '2.0.0-dev',
      schema: 'stepdoc/guide@1',
      capabilities: {
        members: false,
        passkeys: authEnabled(settings) && passkeysAvailable(settings.origin),
        emailCodes: authEnabled(settings) && mailEnabled(c),
        publicLinks: false,
        githubPages: false,
        mcp: false,
        captureBlobUpload: true,
        maxUploadBytes: settings.maxUploadBytes,
        maxJsonBytes: MAX_JSON_BYTES,
      },
      checks: [
        {
          id: 'postgres',
          status: 'ok',
          message: 'Postgres storage and migrations are available.',
        },
        {
          id: 'blobs',
          status: 'ok',
          message: 'Private image storage is available.',
        },
        {
          id: 'sign-in',
          status: 'warn',
          message: authEnabled(settings)
            ? passkeysAvailable(settings.origin)
              ? 'Passkey, recovery and configured email sign-in are available. Local administration provisions the first owner.'
              : 'Recovery and configured email sign-in are available. Use a hostname to enable passkeys.'
            : 'Configure the private authentication key before enabling sign-in and pairing.',
        },
      ],
    })
  }
  if (route === 'auth/session') {
    if (method !== 'GET') throw new ApiError('method_not_allowed', 405)
    return json(await current(c))
  }
  if (
    [
      'auth/passkey/options',
      'auth/passkey/verify',
      'auth/code/request',
      'auth/code/verify',
      'auth/recovery',
      'auth/logout',
      'pairing/claim',
    ].includes(route)
  ) {
    if (method !== 'POST') throw new ApiError('method_not_allowed', 405)
    if (route === 'auth/logout') {
      await logout(c)
      return new Response(null, { status: 204 })
    }
    const input = await jsonBody(request)
    if (route === 'auth/passkey/options')
      return json(await passkeyOptions(c, input))
    if (route === 'auth/passkey/verify')
      return json(await passkeyVerify(c, input))
    if (route === 'auth/code/request') {
      await requestCode(c, input)
      return json({ accepted: true }, 202)
    }
    if (route === 'auth/code/verify') return json(await verifyCode(c, input))
    if (route === 'auth/recovery') return json(await verifyCode(c, input, true))
    return json(await claim(c, input), 201)
  }
  const principal = await authenticate(c)
  if (route === 'settings/ai' || route === 'ai/rewrite') {
    if (!(route === 'settings/ai' ? ['GET', 'PUT'] : ['POST']).includes(method))
      throw new ApiError('method_not_allowed', 405)
    return json(
      await ai(
        c,
        principal,
        method === 'GET' ? undefined : await jsonBody(request),
      ),
    )
  }
  if (route === 'sessions') {
    if (method !== 'POST') throw new ApiError('method_not_allowed', 405)
    requireScope(principal, 'capture:write')
    return json(
      await commitCapture(c, objects, principal, await jsonBody(request)),
      201,
    )
  }
  if (route === 'pairing/codes') {
    if (method !== 'POST') throw new ApiError('method_not_allowed', 405)
    return json(await pairingCode(c, principal), 201)
  }
  if (route === 'tokens') {
    if (method !== 'POST') throw new ApiError('method_not_allowed', 405)
    return json(await issue(c, principal, await jsonBody(request)), 201)
  }
  if (route === 'devices') {
    if (method !== 'GET') throw new ApiError('method_not_allowed', 405)
    return json(await devices(c, principal))
  }
  const device = route.match(/^devices\/([^/]+)$/)
  if (device) {
    if (method !== 'DELETE') throw new ApiError('method_not_allowed', 405)
    await revoke(c, principal, device[1]!)
    return new Response(null, { status: 204 })
  }
  if (route === 'guides') {
    if (method === 'GET') {
      requireScope(principal, 'guides:read')
      return json(
        await listGuides(
          db,
          principal.workspace_id,
          url.searchParams,
          settings.pageSize,
        ),
      )
    }
    if (method === 'POST') {
      requireScope(principal, 'guides:write')
      return json(
        await createGuide(db, principal, await jsonBody(request)),
        201,
      )
    }
    throw new ApiError('method_not_allowed', 405)
  }
  const guide = route.match(
    /^guides\/([^/]+)(?:\/(versions|blobs)(?:\/([^/]+))?)?$/,
  )
  if (guide) {
    const id = guide[1]!,
      operation = guide[2],
      version = guide[3]
    if (!operation) {
      if (method === 'GET') {
        requireScope(principal, 'guides:read')
        const row = await db.workspace(principal.workspace_id, (client) =>
          guideRow(client, principal.workspace_id, id),
        )
        return json(row.guide, 200, { ETag: `"${row.version}"` })
      }
      if (method === 'PUT') {
        requireScope(principal, 'guides:write')
        const saved = await saveGuide(
          db,
          principal,
          id,
          await jsonBody(request),
          request.headers.get('if-match'),
        )
        return json(saved, 200, { ETag: `"${saved.version}"` })
      }
      if (method === 'DELETE') {
        requireScope(principal, 'guides:write')
        await deleteGuide(db, principal, id)
        return new Response(null, { status: 204 })
      }
      throw new ApiError('method_not_allowed', 405)
    }
    if (operation === 'versions' && method === 'GET') {
      requireScope(principal, 'guides:read')
      return json(await versions(db, principal.workspace_id, id, version))
    }
    if (operation === 'blobs' && !version && method === 'POST') {
      const form = await uploadForm(request, settings.maxUploadBytes)
      if (form.has('captureUuid')) {
        requireScope(principal, 'capture:write')
        return json(await stageCapture(c, objects, principal, id, form), 201)
      }
      requireScope(principal, 'guides:write')
      return json(
        await putBlob(
          db,
          objects,
          principal,
          id,
          form,
          settings.maxUploadBytes,
        ),
        201,
      )
    }
    throw new ApiError('method_not_allowed', 405)
  }
  const blob = route.match(/^blobs\/([^/]+)$/)
  if (blob) {
    if (method !== 'GET') throw new ApiError('method_not_allowed', 405)
    requireScope(principal, 'guides:read')
    return getBlob(db, objects, principal.workspace_id, blob[1]!)
  }
  throw new ApiError('not_found', 404)
}
