import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'

/** Local Supabase Storage HTTP boundary; stores unchanged bytes on private disk. */
export async function nodeObjectsFixture(directory: string) {
  await mkdir(directory, { recursive: true })
  const key = randomBytes(32).toString('base64url'),
    bucket = 'stepdoc-v2-images'
  let publicBucket = false,
    nextPutFails = false,
    redirectGet = false
  let heldPut: { entered: () => void; released: Promise<void> } | undefined
  let heldGet: { entered: () => void; released: Promise<void> } | undefined
  const calls: { method: string; path: string; authorized: boolean }[] = []
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://local.invalid').pathname
    const authorized =
      request.headers.authorization === 'Bearer ' + key &&
      request.headers.apikey === key
    calls.push({ method: request.method ?? '', path, authorized })
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(value))
    }
    const fail = (status: number) =>
      reply(status, {
        statusCode: String(status),
        error: 'storage_error',
        message: 'Storage operation failed.',
      })
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 17 * 1024 * 1024) {
          fail(413)
          return
        }
        chunks.push(Buffer.from(chunk))
      }
      if (!authorized) {
        fail(403)
        return
      }
      if (request.method === 'GET' && path === '/storage/v1/bucket/' + bucket) {
        reply(200, {
          id: bucket,
          name: bucket,
          public: publicBucket,
          owner: '',
          created_at: '2026-11-29T00:00:00Z',
          updated_at: '2026-11-29T00:00:00Z',
        })
        return
      }
      if (request.method === 'POST' && path === '/storage/v1/bucket') {
        reply(409, {
          statusCode: '409',
          error: 'Duplicate',
          message: 'The resource already exists',
        })
        return
      }
      const object = path.match(
        new RegExp(
          '^/storage/v1/object/(?:authenticated/)?' +
            bucket +
            '/([a-f0-9]{48}\\.(?:png|webp))$',
        ),
      )
      if (object) {
        const file = join(directory, object[1]!)
        if (request.method === 'POST') {
          if (nextPutFails) {
            nextPutFails = false
            fail(503)
            return
          }
          try {
            await writeFile(file, Buffer.concat(chunks), { flag: 'wx' })
          } catch {
            fail(409)
            return
          }
          if (heldPut) {
            const held = heldPut
            heldPut = undefined
            held.entered()
            await held.released
          }
          reply(200, { Key: bucket + '/' + object[1], Id: object[1] })
          return
        }
        if (request.method === 'GET') {
          if (redirectGet) {
            redirectGet = false
            response.writeHead(307, { location: 'http://127.0.0.1:1/private' })
            response.end()
            return
          }
          const bytes = await readFile(file).catch(() => null)
          if (!bytes) {
            fail(404)
            return
          }
          if (heldGet) {
            const held = heldGet
            heldGet = undefined
            held.entered()
            await held.released
          }
          response.writeHead(200, {
            'content-type': file.endsWith('.png') ? 'image/png' : 'image/webp',
            'content-length': bytes.length,
          })
          response.end(bytes)
          return
        }
      }
      if (
        request.method === 'DELETE' &&
        path === '/storage/v1/object/' + bucket
      ) {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (
          !body ||
          typeof body !== 'object' ||
          !('prefixes' in body) ||
          !Array.isArray(body.prefixes) ||
          body.prefixes.some(
            (name) =>
              typeof name !== 'string' ||
              !/^[a-f0-9]{48}\.(png|webp)$/.test(name),
          )
        ) {
          fail(400)
          return
        }
        for (const name of body.prefixes as string[])
          await unlink(join(directory, name)).catch(() => {})
        reply(200, [])
        return
      }
      fail(404)
    } catch {
      if (!response.headersSent) fail(500)
      else response.end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('Local object fixture unavailable')
  return {
    url: `http://127.0.0.1:${address.port}`,
    key,
    bucket,
    directory,
    calls,
    public(value: boolean) {
      publicBucket = value
    },
    failPut() {
      nextPutFails = true
    },
    redirectGet() {
      redirectGet = true
    },
    holdPut() {
      let entered!: () => void, release!: () => void
      const ready = new Promise<void>((resolve) => {
        entered = resolve
      })
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      heldPut = { entered, released }
      return { ready, release }
    },
    holdGet() {
      let entered!: () => void, release!: () => void
      const ready = new Promise<void>((resolve) => {
          entered = resolve
        }),
        released = new Promise<void>((resolve) => {
          release = resolve
        })
      heldGet = { entered, released }
      return { ready, release }
    },
    async corrupt(name: string) {
      if (!/^[a-f0-9]{48}\.(png|webp)$/.test(name))
        throw new Error('Invalid fixture key')
      await writeFile(
        join(directory, name),
        Buffer.from('corrupt fixture bytes'),
      )
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
    },
  }
}
