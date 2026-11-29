import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
/** In-memory email delivery boundary for a native Worker RPC binding. */
export async function mailBindingFixture() {
  const messages: { to: string; text: string }[] = [],
    key = randomUUID()
  let fail = false
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(403).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    if (fail) {
      fail = false
      res.writeHead(503).end()
      return
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      to: string
      text: string
    }
    messages.push(body)
    res.writeHead(204).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('Missing local email boundary')
  return {
    url: `http://127.0.0.1:${address.port}`,
    key,
    count: () => messages.length,
    code: (email: string) => {
      const code = messages
        .slice()
        .reverse()
        .find((message) => message.to === email)
        ?.text.match(/code is: ([0-9]{6})/)?.[1]
      if (!code)
        throw new Error('No sign-in code delivered to the local email binding')
      return code
    },
    failNext: () => {
      fail = true
    },
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
    },
  }
}
