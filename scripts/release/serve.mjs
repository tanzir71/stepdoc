import { createServer } from 'node:http'
import { readFile, realpath, stat } from 'node:fs/promises'
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'
import { fileURLToPath } from 'node:url'

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}
/** A loopback-only static SPA host. It has no API, uploads or private configuration. */
export async function serveBrowser({
  root = dirname(fileURLToPath(import.meta.url)),
  port = 4173,
} = {}) {
  const directory = await realpath(root)
  const server = createServer(async (request, response) => {
    const send = (status, body = '') => {
      response.writeHead(status, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      response.end(request.method === 'HEAD' ? undefined : body)
    }
    try {
      const address = server.address()
      const allowed = [`127.0.0.1:${address.port}`, `localhost:${address.port}`]
      if (!allowed.includes(request.headers.host))
        return send(403, 'Local host required.')
      if (!['GET', 'HEAD'].includes(request.method))
        return send(405, 'Read-only static app.')
      const raw = (request.url ?? '/').split('?', 1)[0]
      let path
      try {
        path = decodeURIComponent(raw)
      } catch {
        return send(400, 'Invalid path.')
      }
      if (
        !path.startsWith('/') ||
        /[\\\u0000-\u001f]/.test(path) ||
        path.split('/').some((part) => part === '..' || part === '.')
      )
        return send(400, 'Invalid path.')
      if (path.startsWith('/api/') || path === '/api')
        return send(404, 'Browser mode has no server API.')
      const asset =
        path.startsWith('/assets/') ||
        path === '/theme-init.js' ||
        path === '/index.html'
      if (!asset && extname(path)) return send(404, 'File not found.')
      const target = await realpath(
        join(directory, asset ? path.slice(1) : 'index.html'),
      ).catch(() => null)
      if (
        !target ||
        isAbsolute(relative(directory, target)) ||
        relative(directory, target).startsWith('..' + sep) ||
        relative(directory, target) === '..'
      )
        return send(404, 'File not found.')
      if (!(await stat(target)).isFile()) return send(404, 'File not found.')
      const mime = types[extname(target)]
      if (!mime) return send(404, 'File not found.')
      const bytes = await readFile(target)
      response.writeHead(200, {
        'content-type': mime,
        'content-length': bytes.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      })
      response.end(request.method === 'HEAD' ? undefined : bytes)
    } catch {
      if (!response.headersSent) send(500, 'Static app unavailable.')
      else response.destroy()
    }
  })
  await new Promise((accept, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', accept)
  })
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }),
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2)
  if (
    args.length &&
    (args.length !== 2 || args[0] !== '--port' || !/^\d+$/.test(args[1]))
  )
    throw new Error('Use node serve.mjs [--port 4173]')
  const port = args.length ? Number(args[1]) : 4173
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Invalid local port')
  const app = await serveBrowser({ port })
  console.log(`StepDoc browser app: ${app.origin}`)
  console.log(
    'Keep this address/port for the same browser library. Ctrl+C stops the local server.',
  )
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      void app.close().then(() => process.exit(0))
    })
}
