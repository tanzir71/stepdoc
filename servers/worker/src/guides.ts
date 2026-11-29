import type { Guide } from '@stepdoc/schema'
import {
  summary,
  validateGuide,
  validateId,
  validateQuery,
} from '@stepdoc/storage/guides'
import type { GuideQuery } from '@stepdoc/storage/adapter'
import type { Bindings, Principal } from './types'
import { ApiError, MAX_JSON_BYTES, newId, textHash } from './util'
import { actor } from './auth-state'

interface GuideRow {
  doc_json: string
  version: number
}
function stored(json: string) {
  try {
    return validateGuide(JSON.parse(json) as Guide, true)
  } catch {
    throw new ApiError('corrupt_data', 500)
  }
}
export async function guideRow(env: Bindings, workspace: string, id: string) {
  validateId(id)
  const row = await env.DB.prepare(
    'SELECT doc_json,version FROM guides WHERE workspace_id=? AND id=? AND deleted_at IS NULL',
  )
    .bind(workspace, id)
    .first<GuideRow>()
  if (!row) throw new ApiError('not_found', 404)
  const guide = stored(row.doc_json)
  if (guide.id !== id || guide.version !== row.version)
    throw new ApiError('corrupt_data', 500)
  return { ...row, guide }
}
function encode(guide: Guide) {
  const json = JSON.stringify(guide)
  if (new TextEncoder().encode(json).length > MAX_JSON_BYTES)
    throw new ApiError('upload_too_large', 413)
  return json
}
function projection(guide: Guide) {
  const info = summary(guide)
  const texts = [
    guide.title,
    guide.description,
    guide.app?.name ?? '',
    guide.app?.origin ?? '',
    ...guide.tags,
    ...guide.steps.flatMap((step) => [step.title, step.description]),
  ]
  return {
    json: JSON.stringify(info),
    search: JSON.stringify(texts.map((text) => text.toLowerCase())),
    review: Number(
      info.openRedactions > 0 || guide.steps.some((step) => step.lowConfidence),
    ),
    verification: info.verification,
  }
}
function databaseError(error: unknown): never {
  // Driver text is inspected only for our fixed constraints, never returned/logged.
  const message = error instanceof Error ? error.message : ''
  if (message.includes('sd_invalid_blob')) throw new ApiError('invalid_blob')
  if (message.includes('UNIQUE constraint failed: guides.'))
    throw new ApiError('conflict', 409)
  throw error
}
export async function createGuide(
  env: Bindings,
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
    await env.DB.batch(creationStatements(env, principal, guide, newId()))
  } catch (error) {
    databaseError(error)
  }
  return guide
}
/** Shared transactional guide/history/audit/projection creation for captures. */
export function creationStatements(
  env: Bindings,
  principal: Principal,
  guide: Guide,
  writeId: string,
  guard = '1',
  args: (string | number | null)[] = [],
) {
  const p = projection(guide)
  return [
    env.DB.prepare(
      `INSERT INTO guides(workspace_id,id,slug,title,status,collection_id,version,doc_json,updated_at,created_at,write_id,updated_by) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ${guard}`,
    ).bind(
      principal.workspace_id,
      guide.id,
      guide.id,
      guide.title,
      guide.status,
      guide.collectionId ?? null,
      1,
      encode(guide),
      guide.updatedAt,
      guide.createdAt,
      writeId,
      actor(principal),
      ...args,
    ),
    env.DB.prepare(
      'INSERT INTO guide_search SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM guides WHERE workspace_id=? AND id=? AND write_id=?)',
    ).bind(
      principal.workspace_id,
      guide.id,
      p.json,
      p.search,
      p.review,
      p.verification,
      guide.updatedAt,
      guide.status,
      guide.collectionId ?? null,
      principal.workspace_id,
      guide.id,
      writeId,
    ),
  ]
}
export async function saveGuide(
  env: Bindings,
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
  const old = await guideRow(env, principal.workspace_id, id)
  if (old.version !== expected || guide.version !== expected)
    throw new ApiError('conflict', 409, old.version)
  if (old.guide.uuid !== guide.uuid || old.guide.createdAt !== guide.createdAt)
    throw new ApiError('invalid_guide')
  if (JSON.stringify(old.guide.publish) !== JSON.stringify(guide.publish))
    throw new ApiError('forbidden', 403)
  guide.version = expected + 1
  guide.updatedAt = new Date().toISOString()
  const p = projection(guide),
    writeId = newId()
  let changed = 0
  try {
    const results = await env.DB.batch([
      env.DB.prepare(
        'UPDATE guides SET title=?,status=?,collection_id=?,version=?,doc_json=?,updated_at=?,write_id=?,updated_by=? WHERE workspace_id=? AND id=? AND version=? AND deleted_at IS NULL',
      ).bind(
        guide.title,
        guide.status,
        guide.collectionId ?? null,
        guide.version,
        encode(guide),
        guide.updatedAt,
        writeId,
        actor(principal),
        principal.workspace_id,
        id,
        expected,
      ),
      env.DB.prepare(
        'UPDATE guide_search SET summary_json=?,search_text=?,needs_review=?,verification=?,updated_at=?,status=?,collection_id=? WHERE workspace_id=? AND guide_id=? AND EXISTS(SELECT 1 FROM guides WHERE workspace_id=? AND id=? AND write_id=? AND deleted_at IS NULL)',
      ).bind(
        p.json,
        p.search,
        p.review,
        p.verification,
        guide.updatedAt,
        guide.status,
        guide.collectionId ?? null,
        principal.workspace_id,
        id,
        principal.workspace_id,
        id,
        writeId,
      ),
    ])
    changed = results[0]!.meta.changes
  } catch (error) {
    databaseError(error)
  }
  if (!changed) {
    const current = await guideRow(env, principal.workspace_id, id)
    throw new ApiError('conflict', 409, current.version)
  }
  return guide
}
export async function deleteGuide(
  env: Bindings,
  principal: Principal,
  id: string,
) {
  validateId(id)
  const result = await env.DB.prepare(
    'UPDATE guides SET deleted_at=?,updated_by=? WHERE workspace_id=? AND id=? AND deleted_at IS NULL',
  )
    .bind(
      new Date().toISOString(),
      actor(principal),
      principal.workspace_id,
      id,
    )
    .run()
  if (!result.meta.changes) throw new ApiError('not_found', 404)
}
export async function versions(
  env: Bindings,
  workspace: string,
  id: string,
  version?: string,
) {
  await guideRow(env, workspace, id)
  if (version !== undefined) {
    if (
      !/^[1-9][0-9]{0,15}$/.test(version) ||
      !Number.isSafeInteger(Number(version))
    )
      throw new ApiError('invalid_guide')
    const row = await env.DB.prepare(
      'SELECT doc_json FROM guide_versions WHERE workspace_id=? AND guide_id=? AND version=?',
    )
      .bind(workspace, id, Number(version))
      .first<{ doc_json: string }>()
    if (!row) throw new ApiError('not_found', 404)
    const historical = stored(row.doc_json)
    if (historical.id !== id || historical.version !== Number(version))
      throw new ApiError('corrupt_data', 500)
    return historical
  }
  return (
    await env.DB.prepare(
      'SELECT version,created_at AS at,member_id AS "by",summary FROM guide_versions WHERE workspace_id=? AND guide_id=? ORDER BY version DESC',
    )
      .bind(workspace, id)
      .all()
  ).results
}
export async function listGuides(
  env: Bindings,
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
  const filter = await textHash(
    JSON.stringify([
      workspace,
      q,
      query.status ?? null,
      query.collection ?? null,
    ]),
  )
  let cursor: { id: string; at: string; filter: string } | undefined
  if (query.cursor !== undefined) {
    try {
      const raw: unknown = JSON.parse(atob(query.cursor))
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
      cursor = { id: raw.id, at: raw.at, filter }
    } catch {
      throw new ApiError('invalid_query')
    }
  }
  let sql = 'SELECT summary_json FROM guide_search WHERE workspace_id=?'
  const args: (string | number | null)[] = [workspace]
  if (query.collection !== undefined) {
    sql += " AND COALESCE(collection_id,'')=?"
    args.push(query.collection)
  }
  if (q) {
    sql +=
      ' AND EXISTS(SELECT 1 FROM json_each(search_text) WHERE instr(value,?)>0)'
    args.push(q)
  }
  if (query.status === 'needs-review') sql += ' AND needs_review=1'
  else if (query.status === 'replay-passed') sql += " AND verification='passed'"
  else if (query.status) {
    sql += ' AND status=?'
    args.push(query.status)
  }
  if (cursor) {
    sql += ' AND (updated_at<? OR (updated_at=? AND guide_id>?))'
    args.push(cursor.at, cursor.at, cursor.id)
  }
  sql += ' ORDER BY updated_at DESC,guide_id ASC LIMIT ?'
  args.push(pageSize + 1)
  const rows = (
    await env.DB.prepare(sql)
      .bind(...args)
      .all<{ summary_json: string }>()
  ).results
  const items = rows
    .slice(0, pageSize)
    .map((row) => JSON.parse(row.summary_json) as ReturnType<typeof summary>)
  const last = items.at(-1)
  return {
    items,
    nextCursor:
      rows.length > pageSize && last
        ? btoa(JSON.stringify({ id: last.id, at: last.updatedAt, filter }))
        : null,
  }
}
