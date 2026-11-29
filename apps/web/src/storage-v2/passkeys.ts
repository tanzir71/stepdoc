import { z } from 'zod'
import { randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server'
import {
  ApiError,
  actor,
  hash,
  newId,
  type Member,
  type Principal,
} from './config'
import {
  audit,
  decode,
  emailSchema,
  encode,
  hashCookie,
  keyed,
  now,
  parse,
  random,
  rate,
  requireOrigin,
  setCookie,
  type AuthContext,
} from './auth-state'
import {
  authenticate,
  finishSession,
  issueSession,
  requireLive,
} from './sessions'

const userBytes = (id: string) => Buffer.from(id, 'hex')
export const passkeysAvailable = (origin: string) =>
  !/^\[|^[0-9.]+$/.test(new URL(origin).hostname)
async function registrationMember(
  client: PoolClient,
  email: string,
  p: Principal,
) {
  await requireLive(client, p, p.kind === 'session' ? undefined : 'admin')
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    'passkey-enrollment:' + p.workspace_id,
  ])
  const member = (
    await client.query<Member>(
      'SELECT * FROM stepdoc_v2.members WHERE email=$1 AND workspace_id=$2 FOR UPDATE',
      [email, p.workspace_id],
    )
  ).rows[0]
  if (!member) throw new ApiError('forbidden', 403)
  if (p.kind === 'session') {
    if (p.id !== member.id) throw new ApiError('forbidden', 403)
  } else if (
    member.role !== 'owner' ||
    (
      await client.query(
        'SELECT p.id FROM stepdoc_v2.passkeys p JOIN stepdoc_v2.members m ON m.id=p.member_id WHERE m.workspace_id=$1 LIMIT 1',
        [p.workspace_id],
      )
    ).rowCount
  )
    throw new ApiError('forbidden', 403)
  return member
}
export async function options(c: AuthContext, input: unknown) {
  requireOrigin(c)
  const body = parse(
    z.strictObject({
      mode: z.enum(['register', 'authenticate']),
      email: emailSchema.optional(),
    }),
    input,
  )
  if (!passkeysAvailable(c.settings.origin))
    throw new ApiError('passkeys_unavailable', 503)
  await rate(c, [['passkey-node', 30, 60]])
  const rpID = new URL(c.settings.origin).hostname
  let member: Member | undefined, p: Principal | undefined, publicKey
  if (body.mode === 'register') {
    if (!body.email) throw new ApiError('invalid_options')
    p = await authenticate(c)
    const registered = await c.db.auth(async (client) => {
      const found = await registrationMember(client, body.email!, p!)
      const keys = await client.query<{ id: string }>(
        'SELECT credential_id AS id FROM stepdoc_v2.passkeys WHERE member_id=$1',
        [found.id],
      )
      return { member: found, keys: keys.rows }
    }, p.workspace_id)
    member = registered.member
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
      excludeCredentials: registered.keys,
    })
  } else
    publicKey = await generateAuthenticationOptions({
      rpID,
      userVerification: 'required',
      timeout: 120000,
    })
  const raw = random(),
    expires = now() + 300
  await c.db.auth(async (client) => {
    await client.query(
      'DELETE FROM stepdoc_v2.auth_challenges WHERE id_hash=$1 OR expires_at<=$2',
      [hashCookie(c, 'sd_auth'), now()],
    )
    await client.query(
      'INSERT INTO stepdoc_v2.auth_challenges VALUES($1,$2,$3,$4,$5,$6,$7,NULL)',
      [
        hash(raw),
        hash(encode(decode(publicKey.challenge, 32))),
        body.mode,
        body.email ? keyed(c.settings, 'email', body.email) : null,
        member?.id ?? null,
        p ? actor(p) : null,
        expires,
      ],
    )
  })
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
export async function verify(c: AuthContext, input: unknown) {
  requireOrigin(c)
  await rate(c, [['passkey-verify-node', 30, 60]])
  const challenge = await c.db.auth(
    async (client) =>
      (
        await client.query<{
          challenge_hash: string
          mode: string
          email_hash: string | null
          member_id: string | null
          actor: string | null
        }>(
          'UPDATE stepdoc_v2.auth_challenges SET used_at=$1 WHERE id_hash=$2 AND expires_at>$3 AND used_at IS NULL RETURNING *',
          [now(), hashCookie(c, 'sd_auth'), now()],
        )
      ).rows[0],
  )
  setCookie(c, 'sd_auth', '', 1)
  if (!challenge) throw new ApiError('invalid_credential')
  try {
    const credential = responseSchema.parse(input)
    decode(credential.rawId, 1024)
    if (credential.id !== credential.rawId) throw new Error()
    const clientData: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        decode(credential.response.clientDataJSON, 8192),
      ),
    )
    if (
      !clientData ||
      typeof clientData !== 'object' ||
      ('crossOrigin' in clientData && clientData.crossOrigin !== false) ||
      'topOrigin' in clientData
    )
      throw new Error()
    const expectedChallenge = async (value: string) =>
      hash(encode(decode(value, 32))) === challenge.challenge_hash
    const origin = c.settings.origin,
      rpID = new URL(origin).hostname
    if (challenge.mode === 'register') {
      const p = await authenticate(c)
      if (actor(p) !== challenge.actor) throw new Error()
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
      const key = verified.registrationInfo.credential
      const result = await c.db.auth(async (client) => {
        const known = (
          await client.query<{ email: string }>(
            'SELECT email FROM stepdoc_v2.members WHERE id=$1',
            [challenge.member_id],
          )
        ).rows[0]
        if (!known) throw new ApiError('invalid_credential')
        const member = await registrationMember(client, known.email, p)
        const first = !(
          await client.query(
            'SELECT 1 FROM stepdoc_v2.passkeys WHERE member_id=$1 LIMIT 1',
            [member.id],
          )
        ).rowCount
        const recovery = first
          ? Array.from({ length: 10 }, () =>
              randomBytes(12)
                .toString('hex')
                .toUpperCase()
                .match(/.{6}/g)!
                .join('-'),
            )
          : undefined
        await client.query(
          'INSERT INTO stepdoc_v2.passkeys VALUES($1,$2,$3,$4,$5,$6,$7)',
          [
            newId(),
            member.id,
            key.id,
            encode(key.publicKey),
            key.counter,
            JSON.stringify(credential.response.transports ?? []),
            new Date().toISOString(),
          ],
        )
        if (recovery)
          for (const code of recovery)
            await client.query(
              'INSERT INTO stepdoc_v2.recovery_codes VALUES($1,$2,NULL)',
              [member.id, keyed(c.settings, 'recovery', code)],
            )
        const issued = await issueSession(c, client, member.id, 'passkey')
        await audit(
          client,
          member.workspace_id,
          'member:' + member.id,
          'passkey.register',
          member.id,
        )
        return { issued, recovery }
      }, p.workspace_id)
      return {
        ...finishSession(c, result.issued),
        ...(result.recovery ? { recoveryCodes: result.recovery } : {}),
      }
    }
    const known = await c.db.auth(async (client) => {
      const key = (
        await client.query<{
          id: string
          member_id: string
          public_key: string
          sign_count: string | number
        }>('SELECT * FROM stepdoc_v2.passkeys WHERE credential_id=$1', [
          credential.id,
        ])
      ).rows[0]
      const member = key
        ? (
            await client.query<Member>(
              'SELECT * FROM stepdoc_v2.members WHERE id=$1',
              [key.member_id],
            )
          ).rows[0]
        : undefined
      return { key, member }
    })
    const { key, member } = known
    if (
      !key ||
      !member ||
      (challenge.email_hash !== null &&
        keyed(c.settings, 'email', member.email) !== challenge.email_hash) ||
      credential.response.userHandle !== encode(userBytes(member.id))
    )
      throw new Error()
    const counter = Number(key.sign_count)
    if (!Number.isSafeInteger(counter) || counter < 0) throw new Error()
    const verified = await verifyAuthenticationResponse({
      response: credential as AuthenticationResponseJSON,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: credential.id,
        publicKey: decode(key.public_key),
        counter,
      },
    })
    if (!verified.verified) throw new Error()
    const issued = await c.db.auth(async (client) => {
      const freshMember = (
        await client.query<Member>(
          'SELECT * FROM stepdoc_v2.members WHERE id=$1 FOR UPDATE',
          [member.id],
        )
      ).rows[0]
      if (!freshMember) throw new ApiError('invalid_credential')
      const saved = await client.query(
        'UPDATE stepdoc_v2.passkeys SET sign_count=$1 WHERE id=$2 AND sign_count=$3',
        [verified.authenticationInfo.newCounter, key.id, counter],
      )
      if (saved.rowCount !== 1) throw new ApiError('invalid_credential')
      return issueSession(c, client, freshMember.id, 'passkey')
    })
    return finishSession(c, issued)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('invalid_credential')
  }
}
