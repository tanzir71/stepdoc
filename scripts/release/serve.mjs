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
import { spawn } from 'node:child_process'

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
  if (!(await stat(join(directory, 'index.html'))).isFile())
    throw new Error('Compiled app entry is missing')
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
const usage = 'Use node serve.mjs [--port 4173] [--open|--no-open]'
export function browserOptions(args) {
  let port = 4173,
    open = false,
    suppliedPort = false
  for (let index = 0; index < args.length; index++) {
    const value = args[index]
    if (value === '--open') open = true
    else if (value === '--no-open') open = false
    else if (
      value === '--port' &&
      !suppliedPort &&
      /^\d+$/.test(args[index + 1] ?? '')
    ) {
      port = Number(args[++index])
      suppliedPort = true
    } else throw new Error(usage)
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error(usage)
  return { port, open }
}
function openLocalBrowser(origin) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw new Error('Invalid local address')
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', origin]]
      : process.platform === 'darwin'
        ? ['open', [origin]]
        : ['xdg-open', [origin]]
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
/** Start listening before opening the fixed local origin. No automatic port fallback. */
export async function launchBrowserApp(options, opener = openLocalBrowser) {
  const app = await serveBrowser(options)
  if (options.open)
    await Promise.resolve()
      .then(() => opener(app.origin))
      .catch(() => {
        console.error(`Open ${app.origin} in your browser.`)
      })
  return app
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.includes('--help')) console.log(usage)
  else {
    let options
    try {
      options = browserOptions(process.argv.slice(2))
      const [major, minor] = process.versions.node.split('.').map(Number)
      if (major < 22 || (major === 22 && minor < 12)) {
        console.error(
          'StepDoc needs Node.js 22.12 or newer. No package install or app build is needed.',
        )
        process.exitCode = 1
      } else {
        const app = await launchBrowserApp(options)
        console.log(`StepDoc browser app: ${app.origin}`)
        console.log(
          'Keep this address/port for the same browser library. Ctrl+C stops the local server.',
        )
        for (const signal of ['SIGINT', 'SIGTERM'])
          process.once(signal, () => {
            void app.close().then(() => process.exit(0))
          })
      }
    } catch (error) {
      console.error(
        error?.code === 'EADDRINUSE'
          ? `Port ${options.port} is already in use. Stop the existing instance or choose another port deliberately. Each port has its own browser library.`
          : options
            ? 'The local app could not start. Extract the complete browser ZIP and retry.'
            : usage,
      )
      process.exitCode = 1
    }
  }
}
