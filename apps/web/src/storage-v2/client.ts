import { readFile, realpath, stat } from 'node:fs/promises'
import { resolve, sep, extname } from 'node:path'
import { ApiError } from './config'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.json': 'application/json',
}
/** Only the compiled public SPA is readable. No Next/v1 routes run in v2 mode. */
export async function serveClient(request: Request) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'",
  })
  try {
    const api = process.env.STEPDOC_API_PATH ?? '/api/v1'
    if (!/^\/(?:[a-zA-Z0-9_-]+\/)*api\/v1$/.test(api))
      throw new ApiError('invalid_options', 503)
    const base = api.slice(0, -'/api/v1'.length),
      url = new URL(request.url)
    if (!['GET', 'HEAD'].includes(request.method))
      throw new ApiError('method_not_allowed', 405)
    if (
      /%(?:2f|5c|00)|\\/i.test(url.pathname) ||
      (url.pathname !== base && !url.pathname.startsWith(base + '/'))
    )
      throw new ApiError('not_found', 404)
    let path: string
    try {
      path = decodeURIComponent(url.pathname.slice(base.length))
    } catch {
      throw new ApiError('not_found', 404)
    }
    if (path.includes('..') || /[\\\0]/.test(path))
      throw new ApiError('not_found', 404)
    const browser = path === '/browser' || path.startsWith('/browser/'),
      clientBase = base + (browser ? '/browser' : '')
    if (browser) path = path.slice('/browser'.length)
    const asset = path.startsWith('/assets/') || path === '/theme-init.js'
    if (
      !asset &&
      !/^(?:\/?|\/index\.html|\/(?:signin|trash)|\/g\/[a-z0-9-]+(?:\/(?:edit|export|review))?|\/c\/[a-z0-9-]+|\/settings(?:\/[a-z-]+)?)$/.test(
        path,
      )
    )
      throw new ApiError('not_found', 404)
    const root = await realpath(resolve(process.cwd(), '.stepdoc-client'))
    const file = await realpath(
      resolve(root, '.' + (asset ? path : '/index.html')),
    ).catch(() => {
      throw new ApiError('not_found', 404)
    })
    const type = types[extname(file)]
    if (!file.startsWith(root + sep) || !type || !(await stat(file)).isFile())
      throw new ApiError('not_found', 404)
    let body: Uint8Array<ArrayBuffer> = new Uint8Array(await readFile(file))
    if (!asset) {
      const meta = browser
        ? `<meta name="stepdoc-base" content="${clientBase}">`
        : `<meta name="stepdoc-api" content="${api}/">`
      body = new TextEncoder().encode(
        Buffer.from(body)
          .toString('utf8')
          .replace('<head>', '<head>' + meta)
          .replace(
            /((?:src|href)=")\.?\/(assets\/[^" ]+|theme-init\.js)(")/g,
            (_match: string, start: string, file: string, end: string) =>
              start + clientBase + '/' + file + end,
          ),
      )
    }
    headers.set('Content-Type', type)
    headers.set('Content-Length', String(body.length))
    return new Response(request.method === 'HEAD' ? null : body, { headers })
  } catch (error) {
    const code = error instanceof ApiError ? error.code : 'storage_unavailable',
      status = error instanceof ApiError ? error.status : 503
    return Response.json(
      { error: { code, message: 'Storage operation failed.' } },
      { status, headers },
    )
  }
}
