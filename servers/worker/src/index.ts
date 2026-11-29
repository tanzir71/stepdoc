import { Hono } from 'hono'
import { StorageError } from '@stepdoc/storage/adapter'
import type { Bindings } from './types'
import {
  ApiError,
  config,
  extensionOrigin,
  jsonBody,
  MAX_JSON_BYTES,
} from './util'
import { allowsOrigin, requireScope } from './tokens'
import { authenticate, current, logout } from './sessions'
import { authEnabled } from './auth-state'
import {
  options as passkeyOptions,
  verify as passkeyVerify,
  passkeysAvailable,
} from './passkeys'
import { requestCode, verifyCode, mailEnabled } from './codes'
import { pairingCode, claim, list as devices, issue, revoke } from './devices'
import { commitCapture, stageCapture } from './captures'
import { ai } from './ai'
import { serveClient } from './client'
import {
  createGuide,
  saveGuide,
  deleteGuide,
  guideRow,
  versions,
  listGuides,
} from './guides'
import { getBlob, putBlob, uploadForm } from './blobs'

const app = new Hono<{ Bindings: Bindings }>()
app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; connect-src 'self'; frame-ancestors 'none'",
  )
  c.header('Vary', 'Origin')
  if (new URL(c.req.url).protocol === 'https:')
    c.header('Strict-Transport-Security', 'max-age=31536000')
  await next()
})
app.onError((error, c) => {
  const failure =
    error instanceof ApiError
      ? error
      : error instanceof StorageError
        ? new ApiError(error.code, error.code === 'corrupt_data' ? 500 : 400)
        : new ApiError('storage_unavailable', 503)
  return c.newResponse(
    JSON.stringify({
      error: {
        code: failure.code,
        message: 'Storage operation failed.',
        ...(failure.currentVersion !== undefined && {
          currentVersion: failure.currentVersion,
        }),
      },
    }),
    failure.status,
    { 'Content-Type': 'application/json; charset=utf-8' },
  )
})
app.all('*', async (c) => {
  const settings = config(c.env)
  const url = new URL(c.req.url),
    request = c.req.raw
  if (!url.pathname.startsWith(settings.apiPath + '/')) return serveClient(c)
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
      !(await allowsOrigin(c.env, origin))
    )
      throw new ApiError('forbidden', 403)
    c.header('Access-Control-Allow-Origin', origin)
    c.header(
      'Access-Control-Expose-Headers',
      'ETag, Content-Type, Content-Length',
    )
    if (origin === settings.origin)
      c.header('Access-Control-Allow-Credentials', 'true')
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
    c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE')
    c.header(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, If-Match',
    )
    c.header('Access-Control-Max-Age', '600')
    return c.body(null, 204)
  }
  if (route === 'health') {
    if (request.method !== 'GET') throw new ApiError('method_not_allowed', 405)
    await c.env.DB.prepare(
      "SELECT name FROM d1_migrations WHERE name='0002-auth-capture.sql'",
    )
      .first()
      .then((value) => {
        if (!value) throw new ApiError('storage_unavailable', 503)
      })
    // Prove the actual private bucket binding responds, without listing objects.
    await c.env.BLOBS.head('stepdoc-health-not-an-image')
    return c.json({
      target: 'cloudflare',
      version: '2.0.0-dev',
      schema: 'stepdoc/guide@1',
      capabilities: {
        members: false,
        passkeys: authEnabled(c.env) && passkeysAvailable(settings.origin),
        emailCodes: authEnabled(c.env) && mailEnabled(c),
        publicLinks: false,
        githubPages: false,
        mcp: false,
        captureBlobUpload: true,
        maxUploadBytes: settings.maxUploadBytes,
        maxJsonBytes: MAX_JSON_BYTES,
      },
      checks: [
        {
          id: 'd1',
          status: 'ok',
          message: 'D1 storage and migrations are available.',
        },
        {
          id: 'r2',
          status: 'ok',
          message: 'Private R2 storage is available.',
        },
        {
          id: 'sign-in',
          status: 'warn',
          message: authEnabled(c.env)
            ? passkeysAvailable(settings.origin)
              ? 'Passkey, recovery and configured email sign-in are available. Local administration provisions the first owner.'
              : 'Recovery and configured email sign-in are available. Use a hostname to enable passkeys.'
            : 'Configure the private authentication key before enabling sign-in and pairing.',
        },
      ],
    })
  }
  if (route === 'auth/session') {
    if (request.method !== 'GET') throw new ApiError('method_not_allowed', 405)
    return c.json(await current(c))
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
    if (request.method !== 'POST') throw new ApiError('method_not_allowed', 405)
    if (route === 'auth/logout') {
      await logout(c)
      return c.body(null, 204)
    }
    const input = await jsonBody(request)
    if (route === 'auth/passkey/options')
      return c.json(await passkeyOptions(c, input))
    if (route === 'auth/passkey/verify')
      return c.json(await passkeyVerify(c, input))
    if (route === 'auth/code/request') {
      await requestCode(c, input)
      return c.json({ accepted: true }, 202)
    }
    if (route === 'auth/code/verify') return c.json(await verifyCode(c, input))
    if (route === 'auth/recovery')
      return c.json(await verifyCode(c, input, true))
    return c.json(await claim(c, input), 201)
  }
  const principal = await authenticate(c)
  if (route === 'settings/ai' || route === 'ai/rewrite') {
    if (
      !(route === 'settings/ai' ? ['GET', 'PUT'] : ['POST']).includes(
        request.method,
      )
    )
      throw new ApiError('method_not_allowed', 405)
    return c.json(
      await ai(
        c,
        principal,
        request.method === 'GET' ? undefined : await jsonBody(request),
      ),
    )
  }
  const method = request.method
  if (route === 'sessions') {
    if (method !== 'POST') throw new ApiError('method_not_allowed', 405)
    requireScope(principal, 'capture:write')
    return c.json(
      await commitCapture(c.env, principal, await jsonBody(request)),
      201,
    )
  }
  if (route === 'pairing/codes') {
    if (method !== 'POST') throw new ApiError('method_not_allowed', 405)
    return c.json(await pairingCode(c, principal), 201)
  }
  if (route === 'tokens') {
    if (method !== 'POST') throw new ApiError('method_not_allowed', 405)
    return c.json(await issue(c, principal, await jsonBody(request)), 201)
  }
  if (route === 'devices') {
    if (method !== 'GET') throw new ApiError('method_not_allowed', 405)
    return c.json(await devices(c, principal))
  }
  const device = route.match(/^devices\/([^/]+)$/)
  if (device) {
    if (method !== 'DELETE') throw new ApiError('method_not_allowed', 405)
    await revoke(c, principal, device[1]!)
    return c.body(null, 204)
  }
  if (route === 'guides') {
    if (method === 'GET') {
      requireScope(principal, 'guides:read')
      return c.json(
        await listGuides(
          c.env,
          principal.workspace_id,
          url.searchParams,
          settings.pageSize,
        ),
      )
    }
    if (method === 'POST') {
      requireScope(principal, 'guides:write')
      return c.json(
        await createGuide(c.env, principal, await jsonBody(request)),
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
        const row = await guideRow(c.env, principal.workspace_id, id)
        c.header('ETag', `"${row.version}"`)
        return c.json(row.guide)
      }
      if (method === 'PUT') {
        requireScope(principal, 'guides:write')
        const saved = await saveGuide(
          c.env,
          principal,
          id,
          await jsonBody(request),
          request.headers.get('if-match'),
        )
        c.header('ETag', `"${saved.version}"`)
        return c.json(saved)
      }
      if (method === 'DELETE') {
        requireScope(principal, 'guides:write')
        await deleteGuide(c.env, principal, id)
        return c.body(null, 204)
      }
    }
    if (operation === 'versions' && method === 'GET') {
      requireScope(principal, 'guides:read')
      return c.json(await versions(c.env, principal.workspace_id, id, version))
    }
    if (operation === 'blobs' && !version && method === 'POST') {
      const form = await uploadForm(request, settings.maxUploadBytes)
      if (form.has('captureUuid')) {
        requireScope(principal, 'capture:write')
        return c.json(await stageCapture(c.env, principal, id, form), 201)
      }
      requireScope(principal, 'guides:write')
      return c.json(
        await putBlob(c.env, principal, id, form, settings.maxUploadBytes),
        201,
      )
    }
    throw new ApiError('method_not_allowed', 405)
  }
  const blob = route.match(/^blobs\/([^/]+)$/)
  if (blob) {
    if (method !== 'GET') throw new ApiError('method_not_allowed', 405)
    requireScope(principal, 'guides:read')
    return await getBlob(c.env, principal.workspace_id, blob[1]!)
  }
  throw new ApiError('not_found', 404)
})
export default app
