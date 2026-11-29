import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestHarness } from 'wrangler'
import { issuedTokenSchema } from '@stepdoc/schema/storage-api'
import { admin } from '../../servers/worker/src/admin'
import type { Bindings } from '../../servers/worker/src/types'

const root = fileURLToPath(new URL('../../', import.meta.url))
const workerRoot = join(root, 'servers/worker')
// Both production Worker isolates share one native D1/R2 binding owner, as on
// Cloudflare. Separate Miniflare processes opening the same SQLite file do not
// provide that topology. A separate CLI fixture proves process persistence.
export async function workerFixture(
  options: {
    maxUploadBytes?: number
    hostname?: 'localhost'
    mail?: { url: string; key: string }
  } = {},
) {
  await mkdir(join(root, 'test-results'), { recursive: true })
  const dataDir = await mkdtemp(join(root, 'test-results/worker-native-'))
  console.log('Preparing native Cloudflare fixture')
  const bundle = join(dataDir, 'worker.mjs')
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
  const apiPath = '/tools/api/v1'
  const maxUploadBytes = options.maxUploadBytes ?? 4096
  const base = {
    main: bundle,
    // Keep Wrangler's ordinary local dev build enabled: its standard body-drain
    // middleware completes early error responses without resetting an upload.
    compatibility_date: '2026-11-28',
    observability: { enabled: false },
    vars: {
      STEPDOC_ORIGIN: 'http://localhost:8787',
      STEPDOC_API_PATH: apiPath,
      STEPDOC_MAX_UPLOAD_BYTES: String(maxUploadBytes),
      STEPDOC_PAGE_SIZE: '3',
      STEPDOC_AUTH_KEY: [...crypto.getRandomValues(new Uint8Array(32))]
        .map((n) => n.toString(16).padStart(2, '0'))
        .join(''),
      ...(options.mail ? { STEPDOC_MAIL_FROM: 'stepdoc@fixture.test' } : {}),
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
    assets: {
      directory: join(root, 'apps/app/dist'),
      binding: 'ASSETS',
      run_worker_first: true as const,
    },
    ...(options.mail
      ? {
          services: [
            {
              binding: 'EMAIL',
              service: 'stepdoc-test-mail',
              entrypoint: 'Mail',
            },
          ],
        }
      : {}),
  }
  const mainConfig = {
    ...base,
    name: 'stepdoc-contract-main',
    vars: { ...base.vars },
  }
  const peerConfig = {
    ...base,
    name: 'stepdoc-contract-peer',
    vars: { ...base.vars },
  }
  const configuration = {
    root: workerRoot,
    workers: [
      { config: mainConfig },
      { config: peerConfig },
      ...(options.mail
        ? [
            {
              config: {
                name: 'stepdoc-test-mail',
                main: join(root, 'tests/contract/mail-worker.mjs'),
                compatibility_date: '2026-11-28',
                vars: {
                  MAIL_URL: options.mail.url,
                  MAIL_KEY: options.mail.key,
                },
                observability: { enabled: false },
              },
            },
          ]
        : []),
    ],
  }
  const harness = createTestHarness(configuration)
  // Transparent HTTP transports to independently loaded isolates. These buffer
  // test payloads and forward their unchanged bytes/headers to native Workers;
  // they add no API behavior, storage implementation or administrative route.
  const httpServer = (name: string) =>
    createServer(async (incoming, outgoing) => {
      try {
        const headers: Record<string, string> = {}
        for (const [key, value] of Object.entries(incoming.headers))
          if (value !== undefined)
            headers[key] = Array.isArray(value) ? value.join(', ') : value
        const chunks: Buffer[] = []
        for await (const chunk of incoming) chunks.push(Buffer.from(chunk))
        const dispatch =
          name === 'stepdoc-contract-main'
            ? harness.fetch
            : harness.getWorker(name).fetch
        const response = await dispatch(
          new URL(incoming.url ?? '/', 'http://transport.invalid').href,
          {
            method: incoming.method,
            headers,
            ...(!['GET', 'HEAD'].includes(incoming.method ?? '') && {
              body: new Uint8Array(Buffer.concat(chunks)),
            }),
          },
        )
        const outgoingHeaders: Record<string, string | string[]> =
          Object.fromEntries(response.headers)
        const cookies = response.headers.getSetCookie()
        if (cookies.length) outgoingHeaders['set-cookie'] = cookies
        outgoing.writeHead(response.status, outgoingHeaders)
        const reader = response.body?.getReader()
        if (reader)
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            outgoing.write(value)
          }
        outgoing.end()
      } catch {
        outgoing.destroy()
      }
    })
  const mainServer = httpServer('stepdoc-contract-main')
  const peerServer = httpServer('stepdoc-contract-peer')
  async function listen(server: typeof mainServer) {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new Error('Missing HTTP port')
    return `http://${options.hostname ?? '127.0.0.1'}:${address.port}`
  }
  async function close() {
    try {
      for (const server of [mainServer, peerServer])
        if (server.listening) {
          server.closeAllConnections()
          await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          )
        }
    } finally {
      await harness.close()
    }
  }
  try {
    await harness.listen()
    console.log('Native Cloudflare bindings started')
    const origin = await listen(mainServer)
    const peerOrigin = await listen(peerServer)
    mainConfig.vars.STEPDOC_ORIGIN = origin
    peerConfig.vars.STEPDOC_ORIGIN = peerOrigin
    await harness.update(configuration)
    const worker = harness.getWorker<Bindings>()
    await worker.applyD1Migrations('DB')
    console.log('Native D1 migrations applied')
    let env = await worker.getEnv()
    const workspace = await admin(env.DB, 'workspace:create', {
      name: 'Contract workspace A',
    })
    const otherWorkspace = await admin(env.DB, 'workspace:create', {
      name: 'Contract workspace B',
    })
    if (
      typeof workspace.id !== 'string' ||
      typeof otherWorkspace.id !== 'string'
    )
      throw new Error('Missing private workspace')
    const workspaceId = workspace.id
    const issue = async (
      id: string,
      scopes: string[],
      registeredOrigin?: string,
    ) =>
      issuedTokenSchema.parse(
        await admin(env.DB, 'token:issue', {
          workspaceId: id,
          name: 'Contract device',
          scopes,
          ...(registeredOrigin && { origin: registeredOrigin }),
        }),
      )
    const owner = await issue(workspaceId, ['admin'])
    const other = await issue(otherWorkspace.id, ['admin'])
    const reader = await issue(workspaceId, ['guides:read'])
    const capture = await issue(workspaceId, ['capture:write', 'guides:read'])
    const extensionOrigin =
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop'
    const extension = await issue(
      workspaceId,
      ['guides:read', 'guides:write'],
      extensionOrigin,
    )
    return {
      target: 'cloudflare' as const,
      server: { origin, api: `${origin}${apiPath}/` },
      peer: { origin: peerOrigin, api: `${peerOrigin}${apiPath}/` },
      dataDir,
      workspaceId,
      owner,
      other,
      reader,
      capture,
      extension,
      extensionOrigin,
      maxUploadBytes,
      member: async (
        email: string,
        role: 'owner' | 'editor' | 'viewer',
        name = 'Contract member',
      ) => {
        const result = await admin(
          env.DB,
          'member:create',
          { workspaceId, email, role, name },
          env,
        )
        if (typeof result.id !== 'string')
          throw new Error('Missing local member')
        return { id: result.id, email, name, role }
      },
      firstOwner: async (email: string, name = 'First owner') => {
        const result = await admin(
          env.DB,
          'owner:create',
          { workspaceId, email, name },
          env,
        )
        if (
          typeof result.id !== 'string' ||
          !('recoveryCode' in result) ||
          typeof result.recoveryCode !== 'string'
        )
          throw new Error('Missing private first-owner credential')
        return { id: result.id, email, recoveryCode: result.recoveryCode }
      },
      issue: (scopes: string[]) => issue(workspaceId, scopes),
      revoke: (id: string) => admin(env.DB, 'token:revoke', { id }),
      inspect: async (sql: string, ...args: (string | number | null)[]) =>
        (
          await env.DB.prepare(sql)
            .bind(...args)
            .all()
        ).results,
      get db() {
        return env.DB
      },
      get bucket() {
        return env.BLOBS
      },
      restart: async () => {
        await harness.update(configuration)
        env = await harness.getWorker<Bindings>().getEnv()
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
