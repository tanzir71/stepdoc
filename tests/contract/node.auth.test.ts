import { beforeEach, afterEach, it, expect } from 'vitest'
import {
  apiSessionSchema,
  apiPairingCodeSchema,
  issuedTokenSchema,
} from '@stepdoc/schema/storage-api'
import { guideSchema } from '@stepdoc/schema'
import { nodeAuthFixture, apiClient } from './auth-fixture'
import { authBrowser } from './auth-browser'
let fixture: Awaited<ReturnType<typeof nodeAuthFixture>>
beforeEach(async () => {
  fixture = await nodeAuthFixture()
}, 90000)
afterEach(async () => {
  await fixture?.close()
})
async function login(email: string) {
  const client = apiClient(fixture)
  expect(
    (await client.request('auth/code/request', 'POST', { email })).status,
  ).toBe(202)
  const reply = await client.request('auth/code/verify', 'POST', {
    email,
    code: fixture.smtp.code(email),
  })
  expect(reply.status).toBe(200)
  await reply.arrayBuffer()
  return client
}
it('persists hashes/public keys without raw sessions, challenge cookies, pairing or recovery values', async () => {
  const native = await authBrowser(fixture)
  try {
    const credential = await native.ceremony(
      'register',
      fixture.members.owner.email,
      fixture.owner.token,
    )
    const challenge = (await native.context.cookies()).find(
      (cookie) => cookie.name === 'sd_auth',
    )!.value
    const reply = await native.request(
      'auth/passkey/verify',
      'POST',
      credential,
      fixture.owner.token,
    )
    expect(reply.status).toBe(200)
    const session = apiSessionSchema.parse(reply.body)
    const raw = (await native.context.cookies()).find(
      (cookie) => cookie.name === 'sd_session',
    )!.value
    const pair = apiPairingCodeSchema.parse(
      (await native.request('pairing/codes', 'POST')).body,
    )
    const tables = [
      'tokens',
      'sessions',
      'auth_challenges',
      'passkeys',
      'recovery_codes',
      'pairing_codes',
      'auth_rates',
      'audit_log',
    ]
    const persisted = JSON.stringify(
      await Promise.all(
        tables.map((table) => fixture.inspect(`SELECT * FROM ${table}`)),
      ),
    )
    const values = [
      fixture.owner.token,
      challenge,
      raw,
      pair.code,
      ...session.recoveryCodes!,
      credential.response.clientDataJSON,
    ]
    expect(values.some((value) => persisted.includes(value))).toBe(false)
    expect(
      (await fixture.inspect('SELECT public_key FROM passkeys')).length,
    ).toBe(1)
    expect(
      await fixture.inspect(
        "SELECT conname FROM pg_constraint WHERE connamespace='stepdoc_v2'::regnamespace AND NOT convalidated",
      ),
    ).toEqual([])
    const assertion = await native.ceremony('authenticate')
    await fixture.inspect('UPDATE passkeys SET sign_count=2147483647')
    expect(
      (await native.request('auth/passkey/verify', 'POST', assertion)).status,
    ).toBe(400)
  } finally {
    await native.close()
  }
}, 60000)
it('rejects expired challenges, email codes, pairing and sessions without waiting for time to elapse', async () => {
  const native = await authBrowser(fixture)
  try {
    const credential = await native.ceremony(
      'register',
      fixture.members.owner.email,
      fixture.owner.token,
    )
    await fixture.inspect('UPDATE auth_challenges SET expires_at=0')
    expect(
      (
        await native.request(
          'auth/passkey/verify',
          'POST',
          credential,
          fixture.owner.token,
        )
      ).status,
    ).toBe(400)
  } finally {
    await native.close()
  }
  const email = fixture.members.editor.email,
    client = apiClient(fixture)
  expect(
    (await client.request('auth/code/request', 'POST', { email })).status,
  ).toBe(202)
  const code = fixture.smtp.code(email)
  await fixture.inspect('UPDATE login_codes SET expires_at=0')
  expect(
    (await client.request('auth/code/verify', 'POST', { email, code })).status,
  ).toBe(400)
  const signed = await login(email)
  const pair = apiPairingCodeSchema.parse(
    await (await signed.request('pairing/codes', 'POST')).json(),
  )
  await fixture.inspect('UPDATE pairing_codes SET expires_at=0')
  expect(
    (
      await client.request(
        'pairing/claim',
        'POST',
        { code: pair.code, deviceName: 'Expired', extensionId: 'c'.repeat(32) },
        { Origin: 'chrome-extension://' + 'c'.repeat(32) },
      )
    ).status,
  ).toBe(400)
  await fixture.inspect('UPDATE sessions SET expires_at=0')
  expect((await signed.request('auth/session')).status).toBe(401)
}, 60000)
it('permanently rotates sessions on role changes and removes member-linked credentials on deletion', async () => {
  const member = fixture.members.editor,
    client = await login(member.email)
  const token = issuedTokenSchema.parse(
    await (
      await client.request('tokens', 'POST', {
        name: 'Role-bound writer',
        scopes: ['guides:read', 'guides:write'],
      })
    ).json(),
  )
  await fixture.inspect(
    "UPDATE members SET role='viewer' WHERE id=?",
    member.id,
  )
  expect((await client.request('auth/session')).status).toBe(401)
  await fixture.inspect(
    "UPDATE members SET role='editor' WHERE id=?",
    member.id,
  )
  expect((await client.request('auth/session')).status).toBe(401)
  await fixture.inspect(
    "UPDATE members SET role='viewer' WHERE id=?",
    member.id,
  )
  const api = apiClient(fixture),
    headers = { Authorization: `Bearer ${token.token}` }
  expect((await api.request('guides', 'GET', undefined, headers)).status).toBe(
    200,
  )
  const guide = guideSchema.parse({
    schema: 'stepdoc/guide@1',
    id: 'demoted-writer',
    title: 'Denied',
    steps: [{ id: 'one', index: 1, type: 'manual', title: 'Continue' }],
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })
  expect((await api.request('guides', 'POST', guide, headers)).status).toBe(403)
  await fixture.inspect('DELETE FROM members WHERE id=?', member.id)
  expect((await api.request('guides', 'GET', undefined, headers)).status).toBe(
    401,
  )
  expect(
    await fixture.inspect(
      "SELECT conname FROM pg_constraint WHERE connamespace='stepdoc_v2'::regnamespace AND NOT convalidated",
    ),
  ).toEqual([])
})
it('keeps nested tokens and pairing issuers bound to current member permissions', async () => {
  const owner = await login(fixture.members.owner.email),
    api = apiClient(fixture)
  const parent = issuedTokenSchema.parse(
    await (
      await owner.request('tokens', 'POST', {
        name: 'Parent admin',
        scopes: ['admin'],
      })
    ).json(),
  )
  const request = (path: string, method = 'GET', body?: unknown) =>
    api.request(path, method, body, { Authorization: `Bearer ${parent.token}` })
  const child = issuedTokenSchema.parse(
    await (
      await request('tokens', 'POST', {
        name: 'Nested reader',
        scopes: ['guides:read'],
      })
    ).json(),
  )
  const code = apiPairingCodeSchema.parse(
    await (await request('pairing/codes', 'POST')).json(),
  )
  await fixture.inspect(
    "UPDATE members SET role='editor' WHERE id=?",
    fixture.members.owner.id,
  )
  const origin = 'chrome-extension://' + 'd'.repeat(32)
  expect(
    (
      await api.request(
        'pairing/claim',
        'POST',
        {
          code: code.code,
          deviceName: 'Demoted issuer',
          extensionId: 'd'.repeat(32),
        },
        { Origin: origin },
      )
    ).status,
  ).toBe(400)
  await fixture.inspect(
    'DELETE FROM members WHERE id=?',
    fixture.members.owner.id,
  )
  expect(
    (
      await api.request('guides', 'GET', undefined, {
        Authorization: `Bearer ${child.token}`,
      })
    ).status,
  ).toBe(401)
})
