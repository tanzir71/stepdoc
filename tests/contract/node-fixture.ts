import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { issuedTokenSchema } from '@stepdoc/schema/storage-api'
import { admin, migrate } from '../../apps/web/src/storage-v2/admin'
import { databasePool } from '../../apps/web/src/storage-v2/database'
import { nodeObjectsFixture } from './node-objects-fixture'

const execute = promisify(execFile)
const root = fileURLToPath(new URL('../../', import.meta.url)),
  web = join(root, 'apps/web')
const require = createRequire(join(web, 'package.json'))
async function port() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('Local port unavailable')
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return address.port
}
export async function nodeFixture(options: { maxUploadBytes?: number } = {}) {
  await mkdir(join(root, 'test-results'), { recursive: true })
  const directory = await mkdtemp(join(root, 'test-results/node-postgres-'))
  const container = 'stepdoc-node-' + randomBytes(8).toString('hex')
  const password = randomBytes(32).toString('hex')
  const envFile = join(directory, 'postgres.env')
  await writeFile(
    envFile,
    `POSTGRES_PASSWORD=${password}\nPOSTGRES_DB=postgres\n`,
    { mode: 0o600 },
  )
  let objects: Awaited<ReturnType<typeof nodeObjectsFixture>> | undefined
  let pool: ReturnType<typeof databasePool> | undefined
  const children: ChildProcess[] = []
  let logs = ''
  async function stopServers() {
    for (const child of children.splice(0)) {
      if (child.pid && child.exitCode === null) {
        if (process.platform === 'win32')
          await execute('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
          }).catch(() => {})
        else child.kill('SIGTERM')
        await Promise.race([
          new Promise<void>((resolve) => child.once('exit', () => resolve())),
          delay(5000),
        ])
      }
    }
  }
  async function close() {
    await stopServers()
    await pool?.end().catch(() => {})
    await objects?.close().catch(() => {})
    await execute('docker', ['rm', '--force', '--volumes', container], {
      windowsHide: true,
    }).catch(() => {})
  }
  try {
    const postgresPort = await port()
    await execute(
      'docker',
      [
        'run',
        '--detach',
        '--rm',
        '--name',
        container,
        '--label',
        'stepdoc.test=node-storage',
        '--env-file',
        envFile,
        '--publish',
        `127.0.0.1:${postgresPort}:5432`,
        'postgres:17.6-alpine',
        '-c',
        'log_statement=none',
        '-c',
        'log_min_error_statement=panic',
        '-c',
        'log_min_messages=panic',
      ],
      { windowsHide: true, timeout: 30000 },
    )
    const mapped = await execute('docker', ['port', container, '5432/tcp'], {
      windowsHide: true,
    })
    const databasePort = mapped.stdout
      .trim()
      .match(/^127\.0\.0\.1:([0-9]+)$/)?.[1]
    if (!databasePort) throw new Error('Local Postgres port unavailable')
    const adminUrl = `postgresql://postgres:${password}@127.0.0.1:${databasePort}/postgres`
    pool = databasePool(adminUrl)
    const deadline = Date.now() + 25000
    for (;;) {
      try {
        await pool.query('SELECT 1')
        break
      } catch {
        if (Date.now() > deadline)
          throw new Error('Local Postgres did not become ready')
        await delay(100)
      }
    }
    // Keep a real v1 schema/row alongside v2 to catch accidental rewrites.
    const v1Sql = await readFile(
      join(web, 'supabase/migrations/20260710190000_initial_stepdoc.sql'),
      'utf8',
    )
    await pool.query(
      v1Sql.split('alter table public.guides enable row level security;')[0]!,
    )
    const legacyId = crypto.randomUUID()
    await pool.query('INSERT INTO public.guides(id,title) VALUES($1,$2)', [
      legacyId,
      'Untouched legacy guide',
    ])
    const legacySnapshot = JSON.stringify(
      (await pool.query('SELECT * FROM public.guides WHERE id=$1', [legacyId]))
        .rows,
    )
    await migrate(adminUrl)
    const runtime = (await admin(adminUrl, 'runtime:create', {
      name: 'stepdoc_runtime',
    })) as { databaseUrl: string }
    const workspace = (await admin(adminUrl, 'workspace:create', {
      name: 'Contract workspace',
    })) as { id: string }
    const otherWorkspace = (await admin(adminUrl, 'workspace:create', {
      name: 'Other workspace',
    })) as { id: string }
    const issueFor = async (
      workspaceId: string,
      scopes: string[],
      origin?: string,
    ) =>
      issuedTokenSchema.parse(
        await admin(adminUrl, 'token:issue', {
          workspaceId,
          scopes,
          name: 'Contract token',
          ...(origin ? { origin } : {}),
        }),
      )
    const extensionOrigin = 'chrome-extension://' + 'a'.repeat(32)
    const owner = await issueFor(workspace.id, ['admin'])
    const other = await issueFor(otherWorkspace.id, ['admin'])
    const reader = await issueFor(workspace.id, ['guides:read'])
    const capture = await issueFor(workspace.id, ['capture:write'])
    const extension = await issueFor(
      workspace.id,
      ['guides:read', 'guides:write'],
      extensionOrigin,
    )
    objects = await nodeObjectsFixture(join(directory, 'private-images'))
    const mainPort = await port(),
      peerPort = await port()
    const apiPath = '/tools/api/v1'
    const server = {
      origin: `http://127.0.0.1:${mainPort}`,
      api: `http://127.0.0.1:${mainPort}${apiPath}/`,
    }
    const peer = {
      origin: `http://127.0.0.1:${peerPort}`,
      api: `http://127.0.0.1:${peerPort}${apiPath}/`,
    }
    const maxUploadBytes = options.maxUploadBytes ?? 4096
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const name of Object.keys(env))
      if (/^(?:STEPDOC_|SUPABASE_|DATABASE_URL$)/.test(name)) delete env[name]
    Object.assign(env, {
      NEXT_TELEMETRY_DISABLED: '1',
      NODE_ENV: 'production',
      STEPDOC_API_PATH: apiPath,
      STEPDOC_DATABASE_URL: runtime.databaseUrl,
      STEPDOC_DATABASE_ADMIN_URL: adminUrl,
      STEPDOC_STORAGE_URL: objects.url,
      STEPDOC_STORAGE_KEY: objects.key,
      STEPDOC_STORAGE_BUCKET: objects.bucket,
      STEPDOC_PAGE_SIZE: '3',
      STEPDOC_MAX_UPLOAD_BYTES: String(maxUploadBytes),
    })
    // Raw credentials stay in a private fixture env file, never process arguments.
    const privateFile = join(directory, 'node.env')
    await writeFile(
      privateFile,
      Object.entries({ ...env, STEPDOC_ORIGIN: server.origin })
        .filter(([name]) => /^STEPDOC_/.test(name))
        .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
        .join('\n') + '\n',
      { mode: 0o600 },
    )
    async function startServers() {
      for (const [target, number] of [
        [server, mainPort],
        [peer, peerPort],
      ] as const) {
        const child = spawn(
          process.execPath,
          [
            require.resolve('next/dist/bin/next'),
            'start',
            '--hostname',
            '127.0.0.1',
            '--port',
            String(number),
          ],
          {
            cwd: web,
            env: { ...env, STEPDOC_ORIGIN: target.origin },
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        )
        children.push(child)
        child.stdout?.on('data', (chunk) => {
          if (logs.length < 65536) logs += String(chunk)
        })
        child.stderr?.on('data', (chunk) => {
          if (logs.length < 65536) logs += String(chunk)
        })
        const ready = Date.now() + 25000
        for (;;) {
          try {
            const response = await fetch(target.api + 'health')
            if (response.status === 200) {
              await response.arrayBuffer()
              break
            }
            await response.arrayBuffer()
          } catch {
            /* bounded native server startup */
          }
          if (child.exitCode !== null || Date.now() > ready) {
            await writeFile(join(directory, 'server.log'), logs)
            throw new Error(
              'Production Node server did not become ready; private diagnostics retained',
            )
          }
          await delay(100)
        }
      }
    }
    await startServers()
    return {
      target: 'node-postgres' as const,
      server,
      peer,
      owner,
      other,
      reader,
      capture,
      extension,
      extensionOrigin,
      maxUploadBytes,
      directory,
      adminUrl,
      runtimeUrl: runtime.databaseUrl,
      workspaceId: workspace.id,
      otherWorkspaceId: otherWorkspace.id,
      legacyId,
      legacySnapshot,
      objects,
      pool,
      envFile: privateFile,
      logs: () => logs,
      issue: (scopes: string[]) => issueFor(workspace.id, scopes),
      revoke: (id: string) => admin(adminUrl, 'token:revoke', { id }),
      async restart() {
        await stopServers()
        await startServers()
      },
      async restartDatabase() {
        await stopServers()
        await execute('docker', ['restart', container], {
          windowsHide: true,
          timeout: 30000,
        })
        const restarted = await execute(
          'docker',
          ['port', container, '5432/tcp'],
          { windowsHide: true },
        )
        if (restarted.stdout.trim() !== mapped.stdout.trim())
          throw new Error(
            'Local Postgres ephemeral port changed across container restart',
          )
        await startServers()
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
