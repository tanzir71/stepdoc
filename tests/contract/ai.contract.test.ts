import { beforeAll, afterAll, it, expect } from 'vitest'
import { createServer, type ServerResponse } from 'node:http'
import { aiSettingsSchema, aiSuggestionsSchema } from '@stepdoc/schema/ai'
import { issuedTokenSchema } from '@stepdoc/schema/storage-api'
import { authFixture, apiClient, type AuthFixture } from './auth-fixture'

let fixture: AuthFixture
const calls: { path: string; body: string }[] = []
let proposal: unknown = {
  suggestions: [
    {
      kind: 'rewrite',
      steps: [1],
      title: 'Open workspace settings',
      description: 'Choose Settings.',
    },
  ],
}
let release: (() => void) | undefined
let hold = false
let redirectProvider = false
let providerStatus = 200
const server = createServer(async (request, response: ServerResponse) => {
  let body = ''
  for await (const chunk of request) body += String(chunk)
  calls.push({ path: request.url ?? '', body })
  if (redirectProvider) {
    response.writeHead(302, { Location: '/redirect-trap' })
    response.end()
    return
  }
  if (hold)
    await new Promise<void>((resolve) => {
      release = resolve
    })
  response.writeHead(providerStatus, { 'Content-Type': 'application/json' })
  response.end(
    JSON.stringify({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify(proposal),
          },
        },
      ],
    }),
  )
})
let endpoint: string
const context = {
  schema: 'stepdoc/ai-context@1',
  task: 'cleanup',
  steps: [
    {
      step: 1,
      type: 'action',
      action: 'click',
      title: 'Settings',
      description: '',
      target: { role: 'button', name: 'Settings' },
      hasExpectedResult: false,
    },
  ],
}
const call = (
  path: string,
  method = 'GET',
  body?: unknown,
  token?: string,
  peer = false,
) =>
  fetch((peer ? fixture.peer.api : fixture.server.api) + path, {
    method,
    headers: {
      Authorization: `Bearer ${token ?? fixture.owner.token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
  })
async function metadata() {
  const reply = await call('settings/ai')
  expect(reply.status).toBe(200)
  return aiSettingsSchema.parse(await reply.json())
}
async function save(patch: object = {}, peer = false) {
  const current = await metadata()
  return call(
    'settings/ai',
    'PUT',
    {
      enabled: true,
      provider: 'local',
      model: 'fixture-model',
      baseUrl: endpoint,
      apiKey: 'fixture-provider-key',
      version: current.version,
      ...patch,
    },
    undefined,
    peer,
  )
}
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('Missing provider listener')
  endpoint = `http://127.0.0.1:${address.port}/prefix/v1/`
  fixture = await authFixture()
}, 90000)
afterAll(async () => {
  release?.()
  await fixture?.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})
it('defaults off and rejects requests without contacting any provider', async () => {
  expect(await metadata()).toEqual({
    enabled: false,
    provider: 'anthropic',
    model: '',
    hasKey: false,
    version: 0,
  })
  expect((await call('ai/rewrite', 'POST', context)).status).toBe(409)
  expect(calls).toHaveLength(0)
})
it('requires owner/admin settings writes and a write-capable rewrite credential', async () => {
  const body = {
    enabled: true,
    provider: 'local',
    model: 'fixture',
    baseUrl: endpoint,
    version: 0,
  }
  expect(
    (await call('settings/ai', 'PUT', body, fixture.reader.token)).status,
  ).toBe(403)
  expect(
    (await call('settings/ai', 'PUT', body, fixture.capture.token)).status,
  ).toBe(403)
  expect(
    (await call('ai/rewrite', 'POST', context, fixture.reader.token)).status,
  ).toBe(403)
  const client = apiClient(fixture)
  await client.request('auth/code/request', 'POST', {
    email: fixture.members.editor.email,
  })
  const signed = await client.request('auth/code/verify', 'POST', {
    email: fixture.members.editor.email,
    code: fixture.smtp.code(fixture.members.editor.email),
  })
  expect(signed.status).toBe(200)
  await signed.arrayBuffer()
  expect((await client.request('settings/ai', 'PUT', body)).status).toBe(403)
  expect(calls).toHaveLength(0)
})
it('stores authenticated ciphertext, returns metadata only and preserves settings isolation', async () => {
  const response = await save()
  expect(response.status).toBe(200)
  const publicText = await response.text()
  expect(publicText.includes('fixture-provider-key')).toBe(false)
  expect(aiSettingsSchema.parse(JSON.parse(publicText))).toMatchObject({
    enabled: true,
    hasKey: true,
    version: 1,
  })
  const rows = await fixture.inspect('SELECT settings_json FROM workspaces')
  const raw = JSON.stringify(rows)
  expect(raw.includes('fixture-provider-key')).toBe(false)
  expect(raw.includes('fixture-model')).toBe(false)
  expect(raw.includes('sealed')).toBe(true)
  const other = await call('settings/ai', 'GET', undefined, fixture.other.token)
  expect(aiSettingsSchema.parse(await other.json()).hasKey).toBe(false)
  expect(calls).toHaveLength(0)
})
it('accepts strict ordinal context, rechecks redaction and returns validated text proposals without a guide write', async () => {
  const before = calls.length
  const result = await call(
    'ai/rewrite',
    'POST',
    {
      ...context,
      steps: [
        {
          ...context.steps[0],
          description: 'Email alice@example.test using fixture-provider-key',
        },
      ],
    },
    fixture.capture.token,
  )
  expect(result.status).toBe(200)
  expect(
    aiSuggestionsSchema.parse(await result.json()).suggestions[0]?.title,
  ).toBe('Open workspace settings')
  expect(calls.length).toBe(before + 1)
  expect(calls.at(-1)!.path).toBe('/prefix/v1/chat/completions')
  expect(calls.at(-1)!.body.includes('alice@example.test')).toBe(false)
  expect(calls.at(-1)!.body.includes('fixture-provider-key')).toBe(false)
  const rows = (await fixture.inspect(
    'SELECT count(*) AS n FROM guides',
  )) as Array<{ n: number | string }>
  expect(Number(rows[0]?.n)).toBe(0)
})
it('rejects image/value/provider fields and malformed model proposals without exposing raw errors', async () => {
  const before = calls.length
  for (const input of [
    { ...context, screenshot: 'private' },
    { ...context, apiKey: 'private' },
    { ...context, steps: [{ ...context.steps[0], value: 'private' }] },
  ]) {
    expect((await call('ai/rewrite', 'POST', input)).status).toBe(400)
  }
  expect(calls.length).toBe(before)
  proposal = {
    suggestions: [
      {
        kind: 'rewrite',
        steps: [1],
        title: 'Provider diagnostic should never return',
        description: '',
        action: 'click',
      },
    ],
  }
  const response = await call('ai/rewrite', 'POST', context)
  expect(response.status).toBe(502)
  expect(await response.text()).not.toContain('Provider diagnostic')
  proposal = {
    suggestions: [
      {
        kind: 'rewrite',
        steps: [1],
        title: 'Open workspace settings',
        description: 'Choose Settings.',
      },
    ],
  }
})
it('uses settings versions and cannot retain a key across a provider endpoint change', async () => {
  const current = await metadata()
  const retained = await call('settings/ai', 'PUT', {
    enabled: true,
    provider: 'local',
    model: 'changed-model',
    baseUrl: endpoint,
    version: current.version,
  })
  expect(retained.status).toBe(200)
  expect(aiSettingsSchema.parse(await retained.json()).hasKey).toBe(true)
  expect(
    (
      await call('settings/ai', 'PUT', {
        enabled: false,
        provider: 'local',
        model: 'stale',
        baseUrl: endpoint,
        version: current.version,
      })
    ).status,
  ).toBe(409)
  const removed = await save({ enabled: false, apiKey: null })
  expect(aiSettingsSchema.parse(await removed.json()).hasKey).toBe(false)
  const offCalls = calls.length
  expect((await call('ai/rewrite', 'POST', context)).status).toBe(409)
  expect(calls.length).toBe(offCalls)
})
it('discards an in-flight reply after configuration changes on the independent server', async () => {
  expect((await save()).status).toBe(200)
  const current = await metadata()
  hold = true
  const before = calls.length
  const pending = call('ai/rewrite', 'POST', context)
  try {
    await expect.poll(() => calls.length).toBe(before + 1)
    expect(
      (
        await call(
          'settings/ai',
          'PUT',
          {
            enabled: false,
            provider: 'local',
            model: 'fixture-model',
            baseUrl: endpoint,
            version: current.version,
          },
          undefined,
          true,
        )
      ).status,
    ).toBe(200)
  } finally {
    hold = false
    release?.()
    release = undefined
  }
  expect((await pending).status).toBe(409)
})

it('never follows a provider redirect or forwards credentials to its destination', async () => {
  expect((await save()).status).toBe(200)
  const before = calls.length
  redirectProvider = true
  try {
    expect((await call('ai/rewrite', 'POST', context)).status).toBe(502)
  } finally {
    redirectProvider = false
  }
  expect(calls.length).toBe(before + 1)
})

it('discards a provider reply after its scoped credential is revoked in flight', async () => {
  expect((await save()).status).toBe(200)
  const issued = await call('tokens', 'POST', {
    name: 'AI requester',
    scopes: ['guides:write'],
  })
  expect(issued.status).toBe(201)
  const token = issuedTokenSchema.parse(await issued.json())
  const before = calls.length
  hold = true
  const pending = call('ai/rewrite', 'POST', context, token.token)
  try {
    await expect.poll(() => calls.length).toBe(before + 1)
    expect(
      (await call('devices/' + token.id, 'DELETE', undefined, undefined, true))
        .status,
    ).toBe(204)
  } finally {
    hold = false
    release?.()
    release = undefined
  }
  expect((await pending).status).toBe(401)
})

it('requires the provider HTTP success status before accepting a valid-looking envelope', async () => {
  expect((await save()).status).toBe(200)
  providerStatus = 201
  try {
    expect((await call('ai/rewrite', 'POST', context)).status).toBe(502)
  } finally {
    providerStatus = 200
  }
})
