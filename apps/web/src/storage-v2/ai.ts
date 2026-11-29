import { aiContextSchema } from '@stepdoc/schema/ai'
import { rewriteWithAi, AiRewriteError } from '@stepdoc/core/ai'
import {
  aiMetadata,
  updateAi,
  sealAi,
  openAi,
  type SealedAi,
} from '@stepdoc/core/ai/private'
import { ApiError, actor, type Principal } from './config'
import { type AuthContext, audit, rate } from './auth-state'
import { requireLive } from './sessions'

function allow(p: Principal, admin = false) {
  if (
    !p.scopes.includes('admin') &&
    (admin ||
      !p.scopes.some((s) => ['guides:write', 'capture:write'].includes(s)))
  )
    throw new ApiError('forbidden', 403)
}
export async function ai(
  c: AuthContext,
  principal: Principal,
  input?: unknown,
) {
  const method = c.request.method,
    write = method === 'PUT',
    run = method === 'POST'
  allow(principal, write)
  try {
    const row = await c.db.auth(async (client) => {
      const fresh = await requireLive(client, principal)
      allow(fresh, write)
      return (
        await client.query<{ settings_json: { ai?: SealedAi } }>(
          'SELECT settings_json FROM stepdoc_v2.workspaces WHERE id=$1',
          [principal.workspace_id],
        )
      ).rows[0]!.settings_json
    }, principal.workspace_id)
    const config = await openAi(
      row.ai,
      c.settings.authKey,
      principal.workspace_id,
    )
    if (!write && !run) return aiMetadata(config, row.ai?.version)
    if (write) {
      const update = updateAi(input, config)
      if (update.version !== (row.ai?.version ?? 0))
        throw new ApiError('conflict', 409)
      const next = {
        version: update.version + 1,
        sealed: await sealAi(
          update.config,
          c.settings.authKey,
          principal.workspace_id,
        ),
      }
      await c.db.auth(async (client) => {
        allow(await requireLive(client, principal), true)
        const result = await client.query(
          "UPDATE stepdoc_v2.workspaces SET settings_json=jsonb_set(settings_json,'{ai}',$1::jsonb) WHERE id=$2 AND settings_json=$3::jsonb",
          [JSON.stringify(next), principal.workspace_id, JSON.stringify(row)],
        )
        if (!result.rowCount) throw new ApiError('conflict', 409)
        await audit(
          client,
          principal.workspace_id,
          actor(principal),
          'ai.settings',
          principal.workspace_id,
        )
      }, principal.workspace_id)
      return aiMetadata(update.config, next.version)
    }
    if (!config?.enabled) throw new ApiError('ai_disabled', 409)
    await rate(c, [[`ai:${principal.workspace_id}`, 10, 60]])
    const context = aiContextSchema.parse(input)
    const result = await rewriteWithAi({ context, stepIds: [] }, config, {
      signal: c.request.signal,
    })
    await c.db.auth(async (client) => {
      allow(await requireLive(client, principal))
      const current = (
        await client.query<{ settings_json: { ai?: SealedAi } }>(
          'SELECT settings_json FROM stepdoc_v2.workspaces WHERE id=$1',
          [principal.workspace_id],
        )
      ).rows[0]!.settings_json.ai
      if (current?.version !== row.ai?.version)
        throw new ApiError('conflict', 409)
    }, principal.workspace_id)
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
