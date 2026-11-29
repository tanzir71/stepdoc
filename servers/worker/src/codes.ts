import { z } from 'zod'
import type { Member } from './types'
import { ApiError } from './util'
import {
  emailSchema,
  keyed,
  now,
  parse,
  rate,
  ip,
  requireOrigin,
  type ApiContext,
} from './auth-state'
import { login } from './sessions'

export const mailEnabled = (c: Pick<ApiContext, 'env'>) =>
  !!c.env.EMAIL && emailSchema.safeParse(c.env.STEPDOC_MAIL_FROM).success
export async function requestCode(c: ApiContext, input: unknown) {
  requireOrigin(c)
  const { email } = parse(z.strictObject({ email: emailSchema }), input)
  if (!mailEnabled(c)) throw new ApiError('mail_unavailable', 503)
  await rate(c, [
    [`mail-ip:${ip(c)}`, 10, 600],
    [`mail-email:${email}`, 3, 600],
  ])
  const emailHash = await keyed(c.env, 'email', email)
  // Rejection sampling avoids modulo bias without reading any user field value.
  let n: number
  do {
    n = crypto.getRandomValues(new Uint32Array(1))[0]!
  } while (n >= 4294000000)
  const code = String(n % 1000000).padStart(6, '0')
  const codeHash = await keyed(c.env, 'login:' + emailHash, code)
  await c.env.DB.prepare(
    'INSERT INTO login_codes VALUES(?,?,?,0) ON CONFLICT(email_hash) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0',
  )
    .bind(emailHash, codeHash, now() + 600)
    .run()
  if (
    await c.env.DB.prepare('SELECT id FROM members WHERE email=?')
      .bind(email)
      .first()
  ) {
    try {
      await c.env.EMAIL!.send({
        to: email,
        from: c.env.STEPDOC_MAIL_FROM!,
        subject: 'Your StepDoc sign-in code',
        text: `Your StepDoc sign-in code is: ${code}\nIt expires in 10 minutes. If you did not request it, ignore this message.`,
      })
    } catch {
      await c.env.DB.prepare(
        'DELETE FROM login_codes WHERE email_hash=? AND code_hash=?',
      )
        .bind(emailHash, codeHash)
        .run()
      // Delivery errors and unknown addresses share the same public response.
    }
  }
}
export async function verifyCode(
  c: ApiContext,
  input: unknown,
  recovery = false,
) {
  requireOrigin(c)
  const body = parse(
    z.strictObject({ email: emailSchema, code: z.string() }),
    input,
  )
  await rate(c, [
    [`code-ip:${ip(c)}`, 30, 600],
    [`code-email:${body.email}`, 10, 600],
  ])
  if (
    !(recovery ? /^[A-F0-9]{6}(?:-[A-F0-9]{6}){3}$/ : /^[0-9]{6}$/).test(
      body.code,
    )
  )
    throw new ApiError('invalid_code')
  const member = await c.env.DB.prepare('SELECT * FROM members WHERE email=?')
    .bind(body.email)
    .first<Member>()
  let consumed: unknown
  if (recovery) {
    consumed =
      member &&
      (await c.env.DB.prepare(
        'UPDATE recovery_codes SET used_at=? WHERE member_id=? AND code_hash=? AND used_at IS NULL RETURNING code_hash',
      )
        .bind(now(), member.id, await keyed(c.env, 'recovery', body.code))
        .first())
  } else {
    const emailHash = await keyed(c.env, 'email', body.email)
    const codeHash = await keyed(c.env, 'login:' + emailHash, body.code)
    // One transaction increments every permitted guess and atomically consumes
    // only the matching, unexpired code. Wrong guesses never reset attempts.
    const result = await c.env.DB.batch([
      c.env.DB.prepare(
        'UPDATE login_codes SET attempts=attempts+1 WHERE email_hash=? AND expires_at>? AND attempts<5',
      ).bind(emailHash, now()),
      c.env.DB.prepare(
        'DELETE FROM login_codes WHERE email_hash=? AND code_hash=? AND expires_at>? AND attempts<=5 RETURNING email_hash',
      ).bind(emailHash, codeHash, now()),
    ])
    consumed = result[0]!.meta.changes && result[1]!.results[0]
  }
  if (!member || !consumed) throw new ApiError('invalid_code')
  return login(c, member, recovery ? 'recovery' : 'email')
}
