import type { PlatformProxy } from 'wrangler'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { admin } from '../src/admin'
import { ApiError } from '../src/util'
import type { Bindings } from '../src/types'
import { readFile, writeFile } from 'node:fs/promises'

process.env.WRANGLER_SEND_METRICS = 'false'
process.env.WRANGLER_LOG = 'none'
process.env.WRANGLER_WRITE_LOGS = 'false'
const args = process.argv.slice(2)
const command = args.shift() ?? ''
const root = fileURLToPath(new URL('../', import.meta.url))
const options: Record<string, string> = Object.create(null)
let platform: PlatformProxy<Bindings> | undefined
try {
  if (command === 'key:create') {
    if (
      args.length &&
      (args.length !== 2 || args[0] !== '--auth-key-file' || !args[1])
    )
      throw new ApiError('invalid_options')
    const key = [...crypto.getRandomValues(new Uint8Array(32))]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
    await writeFile(
      resolve(args[1] ?? join(root, '.dev.vars')),
      `STEPDOC_AUTH_KEY="${key}"\n`,
      {
        flag: 'wx',
        mode: 0o600,
      },
    )
    process.stdout.write(JSON.stringify({ created: true }) + '\n')
  } else {
    while (args.length) {
      const key = args.shift(),
        value = args.shift()
      if (
        !key ||
        !['--config', '--persist-to', '--auth-key-file'].includes(key) ||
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
    const { getPlatformProxy } = await import('wrangler')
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
    // Read only the private authentication key. No general dotenv loading,
    // remote bindings, command-line credentials or credentials in HTTP routes.
    const privateKey = await readFile(
      resolve(options['--auth-key-file'] ?? join(root, '.dev.vars')),
      'utf8',
    ).catch(() => undefined)
    const match = privateKey?.match(/^STEPDOC_AUTH_KEY="?([a-f0-9]{64})"?\r?$/m)
    const env = {
      ...platform.env,
      ...(match ? { STEPDOC_AUTH_KEY: match[1] } : {}),
    }
    process.stdout.write(
      JSON.stringify(await admin(platform.env.DB, command, input, env)) + '\n',
    )
  }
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
