import { getPlatformProxy } from 'wrangler'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { admin } from '../src/admin'
import { ApiError } from '../src/util'
import type { Bindings } from '../src/types'

process.env.WRANGLER_SEND_METRICS = 'false'
const args = process.argv.slice(2)
const command = args.shift() ?? ''
const root = fileURLToPath(new URL('../', import.meta.url))
const options: Record<string, string> = Object.create(null)
let platform: Awaited<ReturnType<typeof getPlatformProxy<Bindings>>> | undefined
try {
  while (args.length) {
    const key = args.shift(),
      value = args.shift()
    if (
      !key ||
      !['--config', '--persist-to'].includes(key) ||
      !value ||
      key in options
    )
      throw new ApiError('invalid_options')
    options[key] = value
  }
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > 8192) throw new ApiError('invalid_options')
    chunks.push(buffer)
  }
  let input: unknown
  try {
    input = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
    ) as unknown
  } catch {
    throw new ApiError('invalid_options')
  }
  platform = await getPlatformProxy<Bindings>({
    envFiles: [],
    configPath: resolve(options['--config'] ?? join(root, 'wrangler.toml')),
    persist: {
      path: join(
        resolve(options['--persist-to'] ?? join(root, '.wrangler/state')),
        'v3',
      ),
    },
    remoteBindings: false,
  })
  process.stdout.write(
    JSON.stringify(await admin(platform.env.DB, command, input)) + '\n',
  )
} catch (error) {
  const code = error instanceof ApiError ? error.code : 'storage_unavailable'
  process.stderr.write(
    JSON.stringify({
      error: { code, message: `Local administration failed: ${code}` },
    }) + '\n',
  )
  process.exitCode = 1
} finally {
  await platform?.dispose()
}
