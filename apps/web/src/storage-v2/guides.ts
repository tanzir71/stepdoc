import type { Guide } from '@stepdoc/schema'
import type { GuideQuery } from '@stepdoc/storage/adapter'
import {
  summary,
  validateGuide,
  validateId,
  validateQuery,
} from '@stepdoc/storage/guides'
import type { PoolClient } from 'pg'
import { Database, databaseError } from './database'
import { requireLive } from './sessions'
import {
  actor,
  ApiError,
  hash,
  MAX_JSON_BYTES,
  newId,
  type Principal,
} from './config'

export function stored(input: unknown): Guide {
  return validateGuide(input as Guide, true)
}
export async function guideRow(
  client: PoolClient,
  workspace: string,
  id: string,
) {
  validateId(id)
  const row = (
    await client.query<{ doc_json: unknown; version: number }>(
      'SELECT doc_json,version FROM stepdoc_v2.guides WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL',
      [workspace, id],
    )
  ).rows[0]
  if (!row) throw new ApiError('not_found', 404)
  const guide = stored(row.doc_json)
  if (guide.id !== id || guide.version !== row.version)
    throw new ApiError('corrupt_data', 500)
  return { guide, version: row.version }
}
function encode(guide: Guide) {
  const json = JSON.stringify(guide)
  if (Buffer.byteLength(json) > MAX_JSON_BYTES)
    throw new ApiError('upload_too_large', 413)
  return json
}
async function project(client: PoolClient, workspace: string, guide: Guide) {
  const info = summary(guide)
  const texts = [
    guide.title,
    guide.description,
    guide.app?.name ?? '',
    guide.app?.origin ?? '',
    ...guide.tags,
    ...guide.steps.flatMap((step) => [step.title, step.description]),
  ].map((text) => text.toLowerCase())
  await client.query(
    `INSERT INTO stepdoc_v2.guide_search(workspace_id,guide_id,summary_json,search_text,needs_review,verification,updated_at,status,collection_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(workspace_id,guide_id) DO UPDATE
     SET summary_json=excluded.summary_json,search_text=excluded.search_text,needs_review=excluded.needs_review,
     verification=excluded.verification,updated_at=excluded.updated_at,status=excluded.status,collection_id=excluded.collection_id`,
    [
      workspace,
      guide.id,
      JSON.stringify(info),
      JSON.stringify(texts),
      info.openRedactions > 0 || guide.steps.some((step) => step.lowConfidence),
      info.verification,
      guide.updatedAt,
      guide.status,
      guide.collectionId ?? null,
    ],
  )
}
export async function createGuide(
  db: Database,
  principal: Principal,
  input: unknown,
) {
  const guide = validateGuide(input as Guide)
  validateId(guide.id)
  if (
    guide.publish &&
    (guide.publish.isPublic ||
      guide.publish.publicId ||
      guide.publish.targets.length)
  )
    throw new ApiError('forbidden', 403)
  guide.version = 1
  guide.updatedAt = new Date().toISOString()
  try {
    await db.auth(async (client) => {
      await requireLive(client, principal, 'guides:write')
      await createGuideIn(client, principal, guide)
    }, principal.workspace_id)
  } catch (error) {
    databaseError(error)
  }
  return guide
}
/** Shared transaction for guide creation and atomic capture promotion. */
export async function createGuideIn(
  client: PoolClient,
  principal: Principal,
  guide: Guide,
) {
  await client.query(
    `INSERT INTO stepdoc_v2.guides(workspace_id,id,slug,title,status,collection_id,version,doc_json,updated_at,created_at,write_id,updated_by)
         VALUES($1,$2,$2,$3,$4,$5,1,$6,$7,$8,$9,$10)`,
    [
      principal.workspace_id,
      guide.id,
      guide.title,
      guide.status,
      guide.collectionId ?? null,
      encode(guide),
      guide.updatedAt,
      guide.createdAt,
      newId(),
      actor(principal),
    ],
  )
  await project(client, principal.workspace_id, guide)
}
export async function saveGuide(
  db: Database,
  principal: Principal,
  id: string,
  input: unknown,
  ifMatch: string | null,
) {
  const guide = validateGuide(input as Guide)
  const match = ifMatch?.match(/^(?:"([1-9][0-9]{0,15})"|([1-9][0-9]{0,15}))$/)
  const expected = Number(match?.[1] ?? match?.[2])
  if (
    guide.id !== id ||
    !match ||
    !Number.isSafeInteger(expected) ||
    expected >= Number.MAX_SAFE_INTEGER
  )
    throw new ApiError('invalid_guide')
  try {
    return await db.auth(async (client) => {
      await requireLive(client, principal, 'guides:write')
      const old = await guideRow(client, principal.workspace_id, id)
      if (old.version !== expected || guide.version !== expected)
        throw new ApiError('conflict', 409, old.version)
      if (
        guide.uuid !== old.guide.uuid ||
        guide.createdAt !== old.guide.createdAt
      )
        throw new ApiError('invalid_guide')
      if (JSON.stringify(guide.publish) !== JSON.stringify(old.guide.publish))
        throw new ApiError('forbidden', 403)
      guide.version = expected + 1
      guide.updatedAt = new Date().toISOString()
      const result = await client.query(
        `UPDATE stepdoc_v2.guides SET title=$1,status=$2,collection_id=$3,version=$4,doc_json=$5,updated_at=$6,write_id=$7,updated_by=$8
         WHERE workspace_id=$9 AND id=$10 AND version=$11 AND deleted_at IS NULL`,
        [
          guide.title,
          guide.status,
          guide.collectionId ?? null,
          guide.version,
          encode(guide),
          guide.updatedAt,
          newId(),
          actor(principal),
          principal.workspace_id,
          id,
          expected,
        ],
      )
      if (result.rowCount !== 1) {
        const current = await guideRow(client, principal.workspace_id, id)
        throw new ApiError('conflict', 409, current.version)
      }
      await project(client, principal.workspace_id, guide)
      return guide
    }, principal.workspace_id)
  } catch (error) {
    databaseError(error)
  }
}
export async function deleteGuide(
  db: Database,
  principal: Principal,
  id: string,
) {
  validateId(id)
  await db.auth(async (client) => {
    await requireLive(client, principal, 'guides:write')
    const result = await client.query(
      'UPDATE stepdoc_v2.guides SET deleted_at=$1,updated_by=$2 WHERE workspace_id=$3 AND id=$4 AND deleted_at IS NULL',
      [new Date().toISOString(), actor(principal), principal.workspace_id, id],
    )
    if (result.rowCount !== 1) throw new ApiError('not_found', 404)
  }, principal.workspace_id)
}
export async function versions(
  db: Database,
  workspace: string,
  id: string,
  version?: string,
) {
  return db.workspace(workspace, async (client) => {
    await guideRow(client, workspace, id)
    if (version !== undefined) {
      if (
        !/^[1-9][0-9]{0,15}$/.test(version) ||
        !Number.isSafeInteger(Number(version))
      )
        throw new ApiError('invalid_guide')
      const row = (
        await client.query<{ doc_json: unknown }>(
          'SELECT doc_json FROM stepdoc_v2.guide_versions WHERE workspace_id=$1 AND guide_id=$2 AND version=$3',
          [workspace, id, Number(version)],
        )
      ).rows[0]
      if (!row) throw new ApiError('not_found', 404)
      const guide = stored(row.doc_json)
      if (guide.id !== id || guide.version !== Number(version))
        throw new ApiError('corrupt_data', 500)
      return guide
    }
    return (
      await client.query(
        'SELECT version,created_at AS at,member_id AS "by",summary FROM stepdoc_v2.guide_versions WHERE workspace_id=$1 AND guide_id=$2 ORDER BY version DESC',
        [workspace, id],
      )
    ).rows
  })
}
export async function listGuides(
  db: Database,
  workspace: string,
  params: URLSearchParams,
  pageSize: number,
) {
  const query: Record<string, string> = Object.create(null)
  for (const [key, value] of params) {
    if (
      !['q', 'status', 'collection', 'cursor'].includes(key) ||
      key in query ||
      value.length > 4000
    )
      throw new ApiError('invalid_query')
    query[key] = value
  }
  validateQuery(query as GuideQuery)
  const q = (query.q ?? '').trim().toLowerCase()
  const filter = hash(
    JSON.stringify([
      workspace,
      q,
      query.status ?? null,
      query.collection ?? null,
    ]),
  )
  let cursor: { id: string; at: string } | undefined
  if (query.cursor !== undefined) {
    try {
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(query.cursor)) throw new Error()
      const bytes = Buffer.from(query.cursor, 'base64')
      if (bytes.toString('base64') !== query.cursor) throw new Error()
      const raw: unknown = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      )
      if (
        !raw ||
        typeof raw !== 'object' ||
        Object.keys(raw).length !== 3 ||
        !('id' in raw) ||
        typeof raw.id !== 'string' ||
        !('at' in raw) ||
        typeof raw.at !== 'string' ||
        !Number.isFinite(Date.parse(raw.at)) ||
        !('filter' in raw) ||
        raw.filter !== filter
      )
        throw new Error()
      validateId(raw.id)
      cursor = { id: raw.id, at: raw.at }
    } catch {
      throw new ApiError('invalid_query')
    }
  }
  let sql =
    'SELECT summary_json FROM stepdoc_v2.guide_search WHERE workspace_id=$1'
  const args: (string | number)[] = [workspace]
  const bind = (value: string | number) => {
    args.push(value)
    return '$' + args.length
  }
  if (query.collection !== undefined)
    sql += ` AND COALESCE(collection_id,'')=${bind(query.collection)}`
  if (q)
    sql += ` AND EXISTS(SELECT 1 FROM jsonb_array_elements_text(search_text) AS t(value) WHERE strpos(t.value,${bind(q)})>0)`
  if (query.status === 'needs-review') sql += ' AND needs_review=true'
  else if (query.status === 'replay-passed') sql += " AND verification='passed'"
  else if (query.status) sql += ' AND status=' + bind(query.status)
  if (cursor) {
    const at = bind(cursor.at),
      id = bind(cursor.id)
    sql += ` AND (updated_at<${at} OR (updated_at=${at} AND guide_id>${id}))`
  }
  sql += ' ORDER BY updated_at DESC,guide_id ASC LIMIT ' + bind(pageSize + 1)
  return db.workspace(workspace, async (client) => {
    const rows = (
      await client.query<{ summary_json: ReturnType<typeof summary> }>(
        sql,
        args,
      )
    ).rows
    const items = rows.slice(0, pageSize).map((row) => row.summary_json)
    const last = items.at(-1)
    return {
      items,
      nextCursor:
        rows.length > pageSize && last
          ? Buffer.from(
              JSON.stringify({ id: last.id, at: last.updatedAt, filter }),
            ).toString('base64')
          : null,
    }
  })
}
