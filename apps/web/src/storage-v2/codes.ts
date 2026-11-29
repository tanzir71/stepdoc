import { z } from 'zod'
import { randomInt } from 'node:crypto'
import nodemailer from 'nodemailer'
import { ApiError, type Member } from './config'
import {
  emailSchema,
  keyed,
  now,
  parse,
  rate,
  requireOrigin,
  type AuthContext,
} from './auth-state'
import { finishSession, issueSession } from './sessions'

export const mailEnabled = (c: Pick<AuthContext, 'settings'>) =>
  !!c.settings.smtp && emailSchema.safeParse(c.settings.mailFrom).success
export async function requestCode(c: AuthContext, input: unknown) {
  requireOrigin(c)
  const { email } = parse(z.strictObject({ email: emailSchema }), input)
  if (!mailEnabled(c)) throw new ApiError('mail_unavailable', 503)
  await rate(c, [
    ['mail-node', 10, 600],
    ['mail-email:' + email, 3, 600],
  ])
  const emailHash = keyed(c.settings, 'email', email),
    code = String(randomInt(1000000)).padStart(6, '0')
  const codeHash = keyed(c.settings, 'login:' + emailHash, code)
  const known = await c.db.auth(async (client) => {
    await client.query(
      'INSERT INTO stepdoc_v2.login_codes VALUES($1,$2,$3,0) ON CONFLICT(email_hash) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0',
      [emailHash, codeHash, now() + 600],
    )
    return (
      (
        await client.query('SELECT 1 FROM stepdoc_v2.members WHERE email=$1', [
          email,
        ])
      ).rowCount === 1
    )
  })
  if (known) {
    const mail = nodemailer.createTransport({
      ...c.settings.smtp!,
      logger: false,
      debug: false,
      disableFileAccess: true,
      disableUrlAccess: true,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      tls: { rejectUnauthorized: true },
    })
    try {
      await mail.sendMail({
        to: email,
        from: c.settings.mailFrom,
        subject: 'Your StepDoc sign-in code',
        text: `Your StepDoc sign-in code is: ${code}\nIt expires in 10 minutes. If you did not request it, ignore this message.`,
      })
    } catch {
      await c.db.auth((client) =>
        client.query(
          'DELETE FROM stepdoc_v2.login_codes WHERE email_hash=$1 AND code_hash=$2',
          [emailHash, codeHash],
        ),
      )
    } finally {
      mail.close()
    }
  }
}
export async function verifyCode(
  c: AuthContext,
  input: unknown,
  recovery = false,
) {
  requireOrigin(c)
  const body = parse(
    z.strictObject({ email: emailSchema, code: z.string() }),
    input,
  )
  await rate(c, [
    ['code-node', 30, 600],
    ['code-email:' + body.email, 10, 600],
  ])
  if (
    !(recovery ? /^[A-F0-9]{6}(?:-[A-F0-9]{6}){3}$/ : /^[0-9]{6}$/).test(
      body.code,
    )
  )
    throw new ApiError('invalid_code')
  const issued = await c.db.auth(async (client) => {
    const member = (
      await client.query<Member>(
        'SELECT * FROM stepdoc_v2.members WHERE email=$1 FOR UPDATE',
        [body.email],
      )
    ).rows[0]
    let consumed = false
    if (recovery && member)
      consumed =
        (
          await client.query(
            'UPDATE stepdoc_v2.recovery_codes SET used_at=$1 WHERE member_id=$2 AND code_hash=$3 AND used_at IS NULL RETURNING code_hash',
            [now(), member.id, keyed(c.settings, 'recovery', body.code)],
          )
        ).rowCount === 1
    else if (!recovery) {
      const emailHash = keyed(c.settings, 'email', body.email)
      const attempt = await client.query(
        'UPDATE stepdoc_v2.login_codes SET attempts=attempts+1 WHERE email_hash=$1 AND expires_at>$2 AND attempts<5',
        [emailHash, now()],
      )
      if (attempt.rowCount)
        consumed =
          (
            await client.query(
              'DELETE FROM stepdoc_v2.login_codes WHERE email_hash=$1 AND code_hash=$2 AND expires_at>$3 AND attempts<=5 RETURNING email_hash',
              [
                emailHash,
                keyed(c.settings, 'login:' + emailHash, body.code),
                now(),
              ],
            )
          ).rowCount === 1
    }
    // Return, rather than throw, so failed-attempt accounting is committed.
    return member && consumed
      ? issueSession(c, client, member.id, recovery ? 'recovery' : 'email')
      : null
  })
  if (!issued) throw new ApiError('invalid_code')
  return finishSession(c, issued)
}
