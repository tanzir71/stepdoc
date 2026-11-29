import { createRequire } from 'node:module'
import {
  spawn,
  execFile,
  execFileSync,
  type ChildProcess,
} from 'node:child_process'
import { promisify } from 'node:util'
import { getPlatformProxy } from 'wrangler'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { admin } from '../../servers/worker/src/admin'
import type { Bindings } from '../../servers/worker/src/types'
import { issuedTokenSchema } from '@stepdoc/schema/storage-api'

const root = fileURLToPath(new URL('../../', import.meta.url))
const workerRoot = join(root, 'servers/worker')
const require = createRequire(import.meta.url)
const wrangler = join(
  dirname(require.resolve('wrangler/package.json')),
  'bin/wrangler.js',
)
const execute = promisify(execFile)
async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('Missing local Worker port')
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  return address.port
}
export async function workerCliFixture(
  options: { maxUploadBytes?: number } = {},
) {
  await mkdir(join(root, 'test-results'), { recursive: true })
  const dataDir = await mkdtemp(join(root, 'test-results/worker-contract-'))
  const stateDir = join(dataDir, 'state'),
    configPath = join(dataDir, 'wrangler.json'),
    keyFile = join(dataDir, '.dev.vars')
  const authKey = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('')
  await writeFile(keyFile, `STEPDOC_AUTH_KEY="${authKey}"\n`, {
    flag: 'wx',
    mode: 0o600,
  })
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`,
    apiPath = '/tools/api/v1'
  const maxUploadBytes = options.maxUploadBytes ?? 4096
  // Wrangler's no-bundle watcher observes the module root recursively. Keep
  // writable D1/R2 state and startup logs outside it: their writes must never
  // reload a Worker halfway through a storage request.
  const moduleRoot = join(dataDir, 'build')
  await mkdir(moduleRoot)
  // Compile the actual production bundle before the runtime readiness budget.
  const bundle = join(moduleRoot, 'worker.mjs')
  execFileSync(
    process.execPath,
    [join(workerRoot, 'scripts/build.mjs'), bundle],
    {
      cwd: workerRoot,
      stdio: 'pipe',
      windowsHide: true,
      timeout: 30000,
    },
  )
  const configuration = {
    name: 'stepdoc-contract',
    main: bundle,
    base_dir: moduleRoot,
    compatibility_date: '2026-11-28',
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: false },
    vars: {
      STEPDOC_ORIGIN: origin,
      STEPDOC_API_PATH: apiPath,
      STEPDOC_PAGE_SIZE: '3',
      STEPDOC_MAX_UPLOAD_BYTES: String(maxUploadBytes),
    },
    d1_databases: [
      {
        binding: 'DB',
        database_name: 'stepdoc',
        database_id: crypto.randomUUID(),
        migrations_dir: join(workerRoot, 'migrations'),
      },
    ],
    r2_buckets: [{ binding: 'BLOBS', bucket_name: 'stepdoc-private' }],
  }
  await writeFile(configPath, JSON.stringify(configuration))
  const env = {
    ...process.env,
    CI: 'true',
    WRANGLER_SEND_METRICS: 'false',
    CLOUDFLARE_API_TOKEN: '',
    CLOUDFLARE_ACCOUNT_ID: '',
  }
  execFileSync(
    process.execPath,
    [
      wrangler,
      'd1',
      'migrations',
      'apply',
      'stepdoc',
      '--local',
      '--config',
      configPath,
      '--persist-to',
      stateDir,
    ],
    {
      cwd: workerRoot,
      env,
      stdio: 'pipe',
      windowsHide: true,
      timeout: 60000,
    },
  )
  const platform = await getPlatformProxy<Bindings>({
    configPath,
    envFiles: [],
    persist: { path: join(stateDir, 'v3') },
    remoteBindings: false,
  })
  const children: ChildProcess[] = []
  async function stop(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return
    const closed = new Promise<void>((resolve) =>
      child.once('exit', () => resolve()),
    )
    if (process.platform === 'win32') {
      // Stop only this fixture's owned Wrangler process and its workerd children.
      try {
        await execute('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
        })
      } catch (error) {
        // The owned process may have exited while taskkill was starting.
        if (child.exitCode === null && child.signalCode === null) throw error
      }
    } else if (child.pid) process.kill(-child.pid, 'SIGTERM')
    await closed
  }
  async function start(listenPort: number) {
    const child = spawn(
      process.execPath,
      [
        wrangler,
        'dev',
        '--local',
        '--no-bundle',
        '--config',
        configPath,
        '--env-file',
        keyFile,
        '--persist-to',
        stateDir,
        '--ip',
        '127.0.0.1',
        '--port',
        String(listenPort),
        '--inspector-port',
        '0',
        '--log-level',
        'info',
      ],
      {
        cwd: workerRoot,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      },
    )
    children.push(child)
    // Startup requests are anonymous health probes. Retain only bounded startup
    // framework diagnostics on failure; drop output before any authenticated use.
    let started = false,
      startup = ''
    const captureStartup = (chunk: Buffer) => {
      if (!started) startup = (startup + chunk.toString('utf8')).slice(-16000)
    }
    child.stdout?.on('data', captureStartup)
    child.stderr?.on('data', captureStartup)
    let ended = false
    child.once('exit', () => {
      ended = true
    })
    child.once('error', () => {
      ended = true
    })
    const localOrigin = `http://127.0.0.1:${listenPort}`,
      api = `${localOrigin}${apiPath}/`
    const deadline = Date.now() + 30000
    let lastStatus = 0
    while (Date.now() < deadline) {
      if (ended) {
        await writeFile(join(dataDir, `startup-${listenPort}.log`), startup)
        throw new Error('Local Worker exited during startup')
      }
      try {
        const response = await fetch(api + 'health', {
          // Cold D1/R2 initialization can outlive a 500 ms probe. Let the
          // actual handshake settle within the unchanged total startup budget.
          signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
        })
        lastStatus = response.status
        if (response.ok) {
          started = true
          return { origin: localOrigin, api, child }
        }
        await response.body?.cancel()
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await stop(child)
    await writeFile(join(dataDir, `startup-${listenPort}.log`), startup)
    throw new Error(`Local Worker did not become healthy (HTTP ${lastStatus})`)
  }
  try {
    const workspace = await admin(platform.env.DB, 'workspace:create', {
      name: 'Contract workspace A',
    })
    const otherWorkspace = await admin(platform.env.DB, 'workspace:create', {
      name: 'Contract workspace B',
    })
    if (
      typeof workspace.id !== 'string' ||
      typeof otherWorkspace.id !== 'string'
    )
      throw new Error('Missing private workspace')
    const workspaceId = workspace.id
    const otherWorkspaceId = otherWorkspace.id
    const issue = async (
      workspaceId: string,
      scopes: string[],
      registeredOrigin?: string,
    ) =>
      issuedTokenSchema.parse(
        await admin(platform.env.DB, 'token:issue', {
          workspaceId,
          name: 'Contract device',
          scopes,
          ...(registeredOrigin && { origin: registeredOrigin }),
        }),
      )
    const extensionOrigin =
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
    const owner = await issue(workspaceId, ['admin']),
      other = await issue(otherWorkspaceId, ['admin'])
    const reader = await issue(workspaceId, ['guides:read']),
      capture = await issue(workspaceId, ['capture:write', 'guides:read'])
    const extension = await issue(
      workspaceId,
      ['guides:read', 'guides:write'],
      extensionOrigin,
    )
    const server = await start(port)
    return {
      target: 'cloudflare' as const,
      server,
      dataDir,
      stateDir,
      configPath,
      keyFile,
      workspaceId,
      owner,
      other,
      reader,
      capture,
      extension,
      extensionOrigin,
      maxUploadBytes,
      issue: (scopes: string[]) => issue(workspaceId, scopes),
      revoke: (id: string) => admin(platform.env.DB, 'token:revoke', { id }),
      command: (command: string, input: unknown) =>
        admin(platform.env.DB, command, input, {
          ...platform.env,
          STEPDOC_AUTH_KEY: authKey,
        }),
      inspect: async (sql: string, ...args: (string | number | null)[]) =>
        (
          await platform.env.DB.prepare(sql)
            .bind(...args)
            .all()
        ).results,
      db: platform.env.DB,
      bucket: platform.env.BLOBS,
      restart: async () => {
        await stop(server.child)
        Object.assign(server, await start(port))
      },
      close: async () => {
        try {
          await Promise.all(children.map(stop))
        } finally {
          await platform.dispose()
        }
      },
    }
  } catch (error) {
    try {
      await Promise.all(children.map(stop))
    } finally {
      await platform.dispose()
    }
    throw error
  }
}
