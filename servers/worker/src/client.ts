import { ApiError, config } from './util'
import type { ApiContext } from './auth-state'

/** The same compiled SPA runs with cookie auth; no credentials enter HTML. */
export async function serveClient(c: ApiContext) {
  if (!c.env.ASSETS) throw new ApiError('not_found', 404)
  const url = new URL(c.req.url),
    base = config(c.env).apiPath.slice(0, -'/api/v1'.length)
  if (!['GET', 'HEAD'].includes(c.req.method))
    throw new ApiError('method_not_allowed', 405)
  if (/%(?:2f|5c|00)|\\/i.test(url.pathname))
    throw new ApiError('not_found', 404)
  if (url.pathname !== base && !url.pathname.startsWith(base + '/'))
    throw new ApiError('not_found', 404)
  let path: string
  try {
    path = decodeURIComponent(url.pathname.slice(base.length))
  } catch {
    throw new ApiError('not_found', 404)
  }
  if (path.includes('..') || /[\\\0]/.test(path))
    throw new ApiError('not_found', 404)
  const browser = path === '/browser' || path.startsWith('/browser/')
  const clientBase = base + (browser ? '/browser' : '')
  if (browser) path = path.slice('/browser'.length)
  const asset = path.startsWith('/assets/') || path === '/theme-init.js'
  if (
    !asset &&
    !/^(?:\/?|\/index\.html|\/(?:signin|trash)|\/g\/[a-z0-9-]+(?:\/(?:edit|export|review))?|\/c\/[a-z0-9-]+|\/settings(?:\/[a-z-]+)?)$/.test(
      path,
    )
  )
    throw new ApiError('not_found', 404)
  url.pathname = asset ? path : '/index.html'
  url.search = ''
  const response = await c.env.ASSETS.fetch(new Request(url, { method: 'GET' }))
  if (!response.ok) throw new ApiError('not_found', 404)
  c.header(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'",
  )
  if (asset) {
    c.header(
      'Content-Type',
      response.headers.get('content-type') ?? 'application/octet-stream',
    )
    if (response.headers.has('content-length'))
      c.header('Content-Length', response.headers.get('content-length')!)
    return c.newResponse(c.req.method === 'HEAD' ? null : response.body, 200)
  }
  const meta = browser
    ? `<meta name="stepdoc-base" content="${clientBase}">`
    : `<meta name="stepdoc-api" content="${config(c.env).apiPath}/">`
  const html = (await response.text())
    .replace('<head>', '<head>' + meta)
    .replace(
      /((?:src|href)=")\.?\/(assets\/[^" ]+|theme-init\.js)(")/g,
      (_match: string, start: string, file: string, end: string) =>
        start + clientBase + '/' + file + end,
    )
  c.header('Content-Type', 'text/html; charset=utf-8')
  c.header('Content-Length', String(new TextEncoder().encode(html).length))
  return c.newResponse(c.req.method === 'HEAD' ? null : html, 200)
}
