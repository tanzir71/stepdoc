import { z } from 'zod'
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server'
import type { Member, Principal } from './types'
import { ApiError, config, newId, textHash } from './util'
import {
  actor,
  audit,
  decode,
  emailSchema,
  encode,
  hashCookie,
  ip,
  keyed,
  now,
  parse,
  random,
  rate,
  requireOrigin,
  setCookie,
  type ApiContext,
} from './auth-state'
import { authenticate, finish, issuance } from './sessions'
import { requireScope } from './tokens'

async function registrationMember(
  c: ApiContext,
  email: string,
  principal: Principal,
) {
  const member = await c.env.DB.prepare(
    'SELECT * FROM members WHERE email=? AND workspace_id=?',
  )
    .bind(email, principal.workspace_id)
    .first<Member>()
  if (!member) throw new ApiError('forbidden', 403)
  if (principal.kind === 'session') {
    if (principal.id !== member.id) throw new ApiError('forbidden', 403)
  } else {
    requireScope(principal, 'admin')
    if (
      member.role !== 'owner' ||
      (await c.env.DB.prepare(
        'SELECT p.id FROM passkeys p JOIN members m ON m.id=p.member_id WHERE m.workspace_id=? LIMIT 1',
      )
        .bind(member.workspace_id)
        .first())
    )
      throw new ApiError('forbidden', 403)
  }
  return member
}
const userBytes = (id: string) =>
  Uint8Array.from(id.match(/../g)!, (value) => parseInt(value, 16))
export const passkeysAvailable = (origin: string) =>
  !/^\[|^[0-9.]+$/.test(new URL(origin).hostname)
export async function options(c: ApiContext, input: unknown) {
  requireOrigin(c)
  const body = parse(
    z.strictObject({
      mode: z.enum(['register', 'authenticate']),
      email: emailSchema.optional(),
    }),
    input,
  )
  const origin = config(c.env).origin,
    rpID = new URL(origin).hostname
  if (!passkeysAvailable(origin))
    throw new ApiError('passkeys_unavailable', 503)
  await rate(c, [[`passkey:${ip(c)}`, 30, 60]])
  let member: Member | null = null,
    who: string | null = null
  let publicKey
  if (body.mode === 'register') {
    if (!body.email) throw new ApiError('invalid_options')
    const principal = await authenticate(c)
    member = await registrationMember(c, body.email, principal)
    who = actor(principal)
    const keys = await c.env.DB.prepare(
      'SELECT credential_id AS id FROM passkeys WHERE member_id=?',
    )
      .bind(member.id)
      .all<{ id: string }>()
    publicKey = await generateRegistrationOptions({
      rpName: 'StepDoc',
      rpID,
      userID: userBytes(member.id),
      userName: member.email,
      userDisplayName: member.name,
      attestationType: 'none',
      timeout: 120000,
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
      excludeCredentials: keys.results,
    })
  } else
    publicKey = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      timeout: 120000,
    })
  const raw = random(),
    expires = now() + 300
  await c.env.DB.batch([
    c.env.DB.prepare(
      'DELETE FROM auth_challenges WHERE id_hash=? OR expires_at<=?',
    ).bind(await hashCookie(c, 'sd_auth'), now()),
    c.env.DB.prepare(
      'INSERT INTO auth_challenges VALUES(?,?,?,?,?,?,?,NULL)',
    ).bind(
      await textHash(raw),
      await textHash(encode(decode(publicKey.challenge, 32))),
      body.mode,
      body.email ? await keyed(c.env, 'email', body.email) : null,
      member?.id ?? null,
      who,
      expires,
    ),
  ])
  setCookie(c, 'sd_auth', raw, expires)
  return { publicKey }
}
const responseSchema = z.strictObject({
  id: z.string(),
  rawId: z.string(),
  type: z.literal('public-key'),
  response: z.strictObject({
    clientDataJSON: z.string(),
    attestationObject: z.string().optional(),
    authenticatorData: z.string().optional(),
    signature: z.string().optional(),
    userHandle: z.string().nullable().optional(),
    transports: z
      .array(
        z.enum([
          'usb',
          'nfc',
          'ble',
          'hybrid',
          'internal',
          'cable',
          'smart-card',
        ]),
      )
      .max(7)
      .optional(),
    publicKey: z.string().optional(),
    publicKeyAlgorithm: z.number().optional(),
  }),
  clientExtensionResults: z.record(z.string(), z.unknown()).optional(),
  authenticatorAttachment: z.string().optional(),
})
export async function verify(c: ApiContext, input: unknown) {
  requireOrigin(c)
  await rate(c, [[`passkey-verify:${ip(c)}`, 30, 60]])
  const challenge = await c.env.DB.prepare(
    'UPDATE auth_challenges SET used_at=? WHERE id_hash=? AND expires_at>? AND used_at IS NULL RETURNING *',
  )
    .bind(now(), await hashCookie(c, 'sd_auth'), now())
    .first<{
      challenge_hash: string
      mode: string
      email_hash: string | null
      member_id: string | null
      actor: string | null
    }>()
  setCookie(c, 'sd_auth', '', 1)
  if (!challenge) throw new ApiError('invalid_credential')
  try {
    const credential = responseSchema.parse(input)
    decode(credential.rawId, 1024)
    if (credential.id !== credential.rawId) throw new Error()
    const client: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        decode(credential.response.clientDataJSON, 8192),
      ),
    )
    if (
      !client ||
      typeof client !== 'object' ||
      ('crossOrigin' in client && client.crossOrigin !== false) ||
      'topOrigin' in client
    )
      throw new Error()
    const origin = config(c.env).origin,
      rpID = new URL(origin).hostname
    const expectedChallenge = async (value: string) =>
      (await textHash(encode(decode(value, 32)))) === challenge.challenge_hash
    if (challenge.mode === 'register') {
      const principal = await authenticate(c)
      if (actor(principal) !== challenge.actor) throw new Error()
      const known = await c.env.DB.prepare(
        'SELECT email FROM members WHERE id=?',
      )
        .bind(challenge.member_id)
        .first<{ email: string }>()
      if (!known) throw new Error()
      const member = await registrationMember(c, known.email, principal)
      const verified = await verifyRegistrationResponse({
        response: credential as RegistrationResponseJSON,
        expectedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
      })
      if (
        !verified.verified ||
        verified.registrationInfo.credential.id !== credential.id
      )
        throw new Error()
      const key = verified.registrationInfo.credential,
        id = newId()
      const first = !(await c.env.DB.prepare(
        'SELECT id FROM passkeys WHERE member_id=? LIMIT 1',
      )
        .bind(member.id)
        .first())
      const recovery = first
        ? Array.from({ length: 10 }, () =>
            [...crypto.getRandomValues(new Uint8Array(12))]
              .map((byte) => byte.toString(16).padStart(2, '0'))
              .join('')
              .toUpperCase()
              .match(/.{6}/g)!
              .join('-'),
          )
        : undefined
      const guard = 'EXISTS(SELECT 1 FROM passkeys WHERE id=?)'
      const issued = await issuance(c, member, 'passkey', guard, [id])
      const statements = [
        c.env.DB.prepare(
          `INSERT INTO passkeys(id,member_id,credential_id,public_key,sign_count,transports,created_at) SELECT ?,?,?,?,?,?,? WHERE ${principal.kind === 'session' ? '1' : 'NOT EXISTS(SELECT 1 FROM passkeys p JOIN members m ON m.id=p.member_id WHERE m.workspace_id=?)'}`,
        ).bind(
          id,
          member.id,
          key.id,
          encode(key.publicKey),
          key.counter,
          JSON.stringify(credential.response.transports ?? []),
          new Date().toISOString(),
          ...(principal.kind === 'session' ? [] : [member.workspace_id]),
        ),
      ]
      if (recovery)
        for (const code of recovery)
          statements.push(
            c.env.DB.prepare(
              `INSERT INTO recovery_codes SELECT ?,?,NULL WHERE ${guard}`,
            ).bind(member.id, await keyed(c.env, 'recovery', code), id),
          )
      statements.push(...issued.statements)
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO audit_log SELECT lower(hex(randomblob(16))),?,?,?,?,?,? WHERE ${guard}`,
        ).bind(
          member.workspace_id,
          'member:' + member.id,
          'passkey.register',
          member.id,
          '{}',
          new Date().toISOString(),
          id,
        ),
      )
      const results = await c.env.DB.batch(statements)
      if (!results[0]!.meta.changes) throw new Error()
      return {
        ...(await finish(c, member, 'passkey', issued)),
        ...(recovery ? { recoveryCodes: recovery } : {}),
      }
    }
    const key = await c.env.DB.prepare(
      'SELECT * FROM passkeys WHERE credential_id=?',
    )
      .bind(credential.id)
      .first<{
        id: string
        member_id: string
        public_key: string
        sign_count: number
      }>()
    const member =
      key &&
      (await c.env.DB.prepare('SELECT * FROM members WHERE id=?')
        .bind(key.member_id)
        .first<Member>())
    if (
      !key ||
      !member ||
      (challenge.email_hash !== null &&
        (await keyed(c.env, 'email', member.email)) !== challenge.email_hash) ||
      credential.response.userHandle !== encode(userBytes(member.id))
    )
      throw new Error()
    const verified = await verifyAuthenticationResponse({
      response: credential as AuthenticationResponseJSON,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: credential.id,
        publicKey: decode(key.public_key),
        counter: key.sign_count,
      },
    })
    if (!verified.verified) throw new Error()
    const writeId = newId(),
      issued = await issuance(
        c,
        member,
        'passkey',
        'EXISTS(SELECT 1 FROM passkeys WHERE id=? AND last_auth_id=?)',
        [key.id, writeId],
      )
    const results = await c.env.DB.batch([
      c.env.DB.prepare(
        'UPDATE passkeys SET sign_count=?,last_auth_id=? WHERE id=? AND sign_count=?',
      ).bind(
        verified.authenticationInfo.newCounter,
        writeId,
        key.id,
        key.sign_count,
      ),
      ...issued.statements,
    ])
    if (!results[0]!.meta.changes) throw new Error()
    return finish(c, member, 'passkey', issued)
  } catch (error) {
    if (error instanceof ApiError) throw error
    // Library/CBOR/crypto errors never expose credential material or raw text.
    throw new ApiError('invalid_credential')
  }
}
