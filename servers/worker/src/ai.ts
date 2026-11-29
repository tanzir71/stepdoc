import { aiContextSchema } from '@stepdoc/schema/ai'
import { rewriteWithAi, AiRewriteError } from '@stepdoc/core/ai'
import {
  aiMetadata,
  updateAi,
  sealAi,
  openAi,
  type SealedAi,
} from '@stepdoc/core/ai/private'
import { ApiError, textHash } from './util'
import { type ApiContext, actor, hashCookie, now, rate } from './auth-state'
import { authenticate } from './sessions'
import type { Principal } from './types'

function allow(p: Principal, admin = false) {
  if (
    !p.scopes.includes('admin') &&
    (admin ||
      !p.scopes.some((s) => ['guides:write', 'capture:write'].includes(s)))
  )
    throw new ApiError('forbidden', 403)
}
export async function ai(c: ApiContext, principal: Principal, input?: unknown) {
  const write = c.req.method === 'PUT',
    run = c.req.method === 'POST'
  allow(principal, write)
  try {
    const read = () =>
      c.env.DB.prepare('SELECT settings_json FROM workspaces WHERE id=?')
        .bind(principal.workspace_id)
        .first<{ settings_json: string }>()
    const row = await read()
    if (!row) throw new ApiError('not_found', 404)
    const state = JSON.parse(row.settings_json) as { ai?: SealedAi }
    const config = await openAi(
      state.ai,
      c.env.STEPDOC_AUTH_KEY ?? '',
      principal.workspace_id,
    )
    if (!write && !run) return aiMetadata(config, state.ai?.version)
    if (write) {
      const update = updateAi(input, config)
      if (update.version !== (state.ai?.version ?? 0))
        throw new ApiError('conflict', 409)
      const next = {
        version: update.version + 1,
        sealed: await sealAi(
          update.config,
          c.env.STEPDOC_AUTH_KEY ?? '',
          principal.workspace_id,
        ),
      }
      allow(await authenticate(c), true)
      // Recheck the credential in the write itself, including linked-member role.
      const cookie = principal.kind === 'session'
      const credential = cookie ? await hashCookie(c, 'sd_session') : await textHash((c.req.header('authorization') ?? '').slice(7))
      const guard = cookie
        ? "EXISTS(SELECT 1 FROM sessions s JOIN members m ON m.id=s.member_id WHERE s.id_hash=? AND s.expires_at>? AND s.role=m.role AND m.role='owner' AND m.workspace_id=workspaces.id)"
        : "EXISTS(SELECT 1 FROM tokens t LEFT JOIN members m ON m.id=t.created_by AND m.workspace_id=t.workspace_id WHERE t.token_hash=? AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>?) AND t.workspace_id=workspaces.id AND EXISTS(SELECT 1 FROM json_each(t.scopes) WHERE value='admin') AND (t.created_by IS NULL OR m.role='owner'))"
      const results = await c.env.DB.batch([
        c.env.DB.prepare(`UPDATE workspaces SET settings_json=json_set(settings_json,'$.ai',json(?)) WHERE id=? AND settings_json=? AND ${guard}`).bind(JSON.stringify(next), principal.workspace_id, row.settings_json, credential, now()),
        c.env.DB.prepare("INSERT INTO audit_log SELECT lower(hex(randomblob(16))),?,?,?,?,'{}',? FROM workspaces WHERE id=? AND json_extract(settings_json,'$.ai.sealed')=?").bind(principal.workspace_id, actor(principal), 'ai.settings', principal.workspace_id, new Date().toISOString(), principal.workspace_id, next.sealed),
      ])
      if (!results[0]!.meta.changes) {
        allow(await authenticate(c), true)
        throw new ApiError('conflict', 409)
      }
      return aiMetadata(update.config, next.version)
    }
    if (!config?.enabled) throw new ApiError('ai_disabled', 409)
    await rate(c, [[`ai:${principal.workspace_id}`, 10, 60]])
    const context = aiContextSchema.parse(input)
    const result = await rewriteWithAi({ context, stepIds: [] }, config, {
      signal: c.req.raw.signal,
      // Workers supports manual/follow only. The shared transport rejects 3xx.
      fetch: (input, init) => fetch(input, { ...init, redirect: 'manual' }),
    })
    allow(await authenticate(c))
    const current = JSON.parse((await read())!.settings_json) as {
      ai?: SealedAi
    }
    if (current.ai?.version !== state.ai?.version)
      throw new ApiError('conflict', 409)
    return result
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(
      error instanceof AiRewriteError && run
        ? 'ai_unavailable'
        : 'invalid_options',
      error instanceof AiRewriteError && run ? 502 : 400,
    )
  }
}
