import type { Guide } from '@stepdoc/schema'
import { validateGuide, validateId } from '@stepdoc/storage/guides'
import type { Bindings, Principal } from './types'
import { ApiError, config, hash, hex, newId } from './util'
import { actor, now } from './auth-state'
import { creationStatements, guideRow } from './guides'

interface ImageRow {
  key: string
  workspace_id: string
  guide_id: string
  step_id: string
  kind: string
  mime: string
  bytes: number
  sha256: string
  created_at: string
}
const rowValues = (row: ImageRow) => [
  row.key,
  row.workspace_id,
  row.guide_id,
  row.step_id,
  row.kind,
  row.mime,
  row.bytes,
  row.sha256,
  row.created_at,
]
async function intact(env: Bindings, row: ImageRow) {
  const object = await env.BLOBS.get(row.key)
  return (
    !!object &&
    object.size === row.bytes &&
    (await hash(new Uint8Array(await object.arrayBuffer()))) === row.sha256
  )
}
async function discard(env: Bindings, keys: string[]) {
  for (const key of keys) {
    // Ambiguous D1 outcomes retain private objects; never delete a committed or
    // staged image merely because its response acknowledgement was lost.
    const used = await env.DB.prepare(
      'SELECT key FROM blobs WHERE key=? UNION ALL SELECT key FROM capture_blobs WHERE key=?',
    )
      .bind(key, key)
      .first()
      .catch(() => undefined)
    if (used === null) await env.BLOBS.delete(key).catch(() => {})
  }
}
async function expire(env: Bindings) {
  const rows = await env.DB.prepare(
    'SELECT b.key FROM capture_blobs b JOIN capture_uploads c ON c.workspace_id=b.workspace_id AND c.guide_id=b.guide_id WHERE c.committed_at IS NULL AND c.updated_at<?',
  )
    .bind(now() - 86400)
    .all<{ key: string }>()
  await env.DB.prepare(
    'DELETE FROM capture_uploads WHERE committed_at IS NULL AND updated_at<?',
  )
    .bind(now() - 86400)
    .run()
  await discard(
    env,
    rows.results.map((row) => row.key),
  )
}
async function intent(env: Bindings, p: Principal, id: string, uuid: string) {
  validateId(id)
  if (
    !/^(?:urn:uuid:)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uuid)
  )
    throw new ApiError('invalid_guide')
  try {
    await env.DB.prepare(
      'INSERT INTO capture_uploads(workspace_id,guide_id,uuid,actor,updated_at) SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM guides WHERE workspace_id=? AND id=?) ON CONFLICT(workspace_id,guide_id) DO NOTHING',
    )
      .bind(p.workspace_id, id, uuid, actor(p), now(), p.workspace_id, id)
      .run()
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('UNIQUE constraint failed')
    )
      throw new ApiError('conflict', 409)
    throw error
  }
  const row = await env.DB.prepare(
    'SELECT * FROM capture_uploads WHERE workspace_id=? AND guide_id=?',
  )
    .bind(p.workspace_id, id)
    .first<{ uuid: string; actor: string; committed_at: number | null }>()
  if (!row || row.uuid !== uuid || row.actor !== actor(p))
    throw new ApiError('conflict', 409)
  await env.DB.prepare(
    'UPDATE capture_uploads SET updated_at=? WHERE workspace_id=? AND guide_id=?',
  )
    .bind(now(), p.workspace_id, id)
    .run()
  return row
}
function image(bytes: Uint8Array, mime: string, max: number) {
  if (bytes.length > max) throw new ApiError('upload_too_large', 413)
  if (bytes.length < 12) throw new ApiError('invalid_blob')
  const png =
    mime === 'image/png' &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)
  const webp =
    mime === 'image/webp' &&
    new TextDecoder().decode(bytes.subarray(0, 4)) === 'RIFF' &&
    new TextDecoder().decode(bytes.subarray(8, 12)) === 'WEBP'
  if (!png && !webp) throw new ApiError('invalid_blob')
  return png ? 'png' : 'webp'
}
async function receive(
  env: Bindings,
  p: Principal,
  id: string,
  step: string,
  kind: string,
  bytes: Uint8Array,
  mime: string,
): Promise<ImageRow> {
  const extension = image(bytes, mime, config(env).maxUploadBytes),
    sha256 = await hash(bytes)
  const key = hex(crypto.getRandomValues(new Uint8Array(24))) + '.' + extension
  await env.BLOBS.put(key, bytes, {
    httpMetadata: { contentType: mime },
    sha256,
  })
  return {
    key,
    workspace_id: p.workspace_id,
    guide_id: id,
    step_id: step,
    kind,
    mime,
    bytes: bytes.length,
    sha256,
    created_at: new Date().toISOString(),
  }
}
export async function stageCapture(
  env: Bindings,
  p: Principal,
  id: string,
  form: FormData,
) {
  const entries = [...form],
    file = form.get('file'),
    uuid = form.get('captureUuid'),
    step = form.get('stepId'),
    kind = form.get('kind')
  if (
    entries.length !== 4 ||
    new Set(entries.map(([key]) => key)).size !== 4 ||
    entries.some(
      ([key]) => !['file', 'captureUuid', 'stepId', 'kind'].includes(key),
    ) ||
    !(file instanceof Blob) ||
    typeof uuid !== 'string' ||
    typeof step !== 'string' ||
    !step ||
    [...step].length > 200 ||
    typeof kind !== 'string' ||
    !['original', 'rendered'].includes(kind)
  )
    throw new ApiError('invalid_blob')
  const value = new Uint8Array(await file.arrayBuffer())
  image(value, file.type, config(env).maxUploadBytes)
  await expire(env)
  if ((await intent(env, p, id, uuid)).committed_at !== null)
    throw new ApiError('conflict', 409)
  const old = await env.DB.prepare(
    'SELECT * FROM capture_blobs WHERE workspace_id=? AND guide_id=? AND step_id=? AND kind=?',
  )
    .bind(p.workspace_id, id, step, kind)
    .first<ImageRow>()
  const sha256 = await hash(value)
  if (!old) {
    const count = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM capture_blobs WHERE workspace_id=? AND guide_id=?',
    )
      .bind(p.workspace_id, id)
      .first<{ n: number }>()
    if ((count?.n ?? 0) >= 1000) throw new ApiError('upload_too_large', 413)
  }
  if (
    old &&
    old.sha256 === sha256 &&
    old.mime === file.type &&
    old.bytes === value.length &&
    (await intact(env, old))
  )
    return { key: old.key }
  const row = await receive(env, p, id, step, kind, value, file.type)
  try {
    const guard =
      'EXISTS(SELECT 1 FROM capture_uploads WHERE workspace_id=? AND guide_id=? AND actor=? AND uuid=? AND committed_at IS NULL)'
    const statement = old
      ? env.DB.prepare(
          `UPDATE capture_blobs SET key=?,mime=?,bytes=?,sha256=?,created_at=? WHERE key=? AND ${guard}`,
        ).bind(
          row.key,
          row.mime,
          row.bytes,
          row.sha256,
          row.created_at,
          old.key,
          p.workspace_id,
          id,
          actor(p),
          uuid,
        )
      : env.DB.prepare(
          `INSERT INTO capture_blobs SELECT ?,?,?,?,?,?,?,?,? WHERE ${guard} AND (SELECT COUNT(*) FROM capture_blobs WHERE workspace_id=? AND guide_id=?)<1000 ON CONFLICT(workspace_id,guide_id,step_id,kind) DO NOTHING`,
        ).bind(
          ...rowValues(row),
          p.workspace_id,
          id,
          actor(p),
          uuid,
          p.workspace_id,
          id,
        )
    await env.DB.batch([
      statement,
      env.DB.prepare(
        'INSERT INTO audit_log SELECT lower(hex(randomblob(16))),?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM capture_blobs WHERE key=?)',
      ).bind(
        p.workspace_id,
        actor(p),
        'capture.blob',
        row.key,
        '{}',
        new Date().toISOString(),
        row.key,
      ),
    ])
    const saved = await env.DB.prepare(
      'SELECT * FROM capture_blobs WHERE workspace_id=? AND guide_id=? AND step_id=? AND kind=?',
    )
      .bind(p.workspace_id, id, step, kind)
      .first<ImageRow>()
    if (
      !saved ||
      saved.sha256 !== sha256 ||
      saved.mime !== file.type ||
      saved.bytes !== value.length ||
      !(await intact(env, saved))
    )
      throw new ApiError('conflict', 409)
    await discard(env, [row.key, ...(old ? [old.key] : [])])
    return { key: saved.key }
  } catch (error) {
    await discard(env, [row.key])
    throw error
  }
}
export async function commitCapture(
  env: Bindings,
  p: Principal,
  input: unknown,
) {
  const guide = validateGuide(input as Guide)
  if (
    !guide.uuid ||
    guide.version !== 1 ||
    guide.status !== 'draft' ||
    guide.publish?.isPublic ||
    guide.publish?.publicId ||
    guide.publish?.targets.length
  )
    throw new ApiError('invalid_guide')
  for (const step of guide.steps) {
    if (step.redactions.some((mask) => mask.status === 'open'))
      throw new ApiError('redaction_open', 423)
    const s = step.screenshot
    if (
      s &&
      (s.width < 1 ||
        s.width > 16384 ||
        s.height < 1 ||
        s.height > 16384 ||
        s.devicePixelRatio <= 0 ||
        s.devicePixelRatio > 8)
    )
      throw new ApiError('invalid_blob')
  }
  await expire(env)
  const capture = await intent(env, p, guide.id, guide.uuid)
  const result = async () => ({
    guide: (await guideRow(env, p.workspace_id, guide.id)).guide,
    editUrl:
      config(env).apiPath.slice(0, -'api/v1'.length) +
      'g/' +
      guide.id +
      '/edit',
  })
  if (capture.committed_at !== null) return result()
  const created: string[] = [],
    pending: ImageRow[] = []
  const staged = new Set<string>()
  try {
    // Validate every reference and inline envelope before writing any R2 bytes.
    const prepared: {
      step: Guide['steps'][number]
      kind: 'original' | 'rendered'
      bytes?: Uint8Array
      mime?: string
      row?: ImageRow
    }[] = []
    for (const step of guide.steps) {
      if (!step.screenshot) continue
      for (const kind of ['original', 'rendered'] as const) {
        const source = step.screenshot[kind]
        if (source === null && kind === 'original') continue
        if (!source) throw new ApiError('invalid_blob')
        if (source.startsWith('data:')) {
          const match = source.match(
            /^data:(image\/(?:png|webp));base64,([A-Za-z0-9+/]*={0,2})$/,
          )
          if (
            !match ||
            match[2]!.length > Math.ceil(config(env).maxUploadBytes / 3) * 4
          )
            throw new ApiError('invalid_blob')
          let value: Uint8Array
          try {
            const binary = atob(match[2]!)
            if (btoa(binary) !== match[2]) throw new Error()
            value = Uint8Array.from(binary, (char) => char.charCodeAt(0))
          } catch {
            throw new ApiError('invalid_blob')
          }
          image(value, match[1]!, config(env).maxUploadBytes)
          prepared.push({ step, kind, bytes: value, mime: match[1]! })
        } else {
          const row = await env.DB.prepare(
            'SELECT * FROM capture_blobs WHERE key=? AND workspace_id=? AND guide_id=? AND step_id=? AND kind=?',
          )
            .bind(source, p.workspace_id, guide.id, step.id, kind)
            .first<ImageRow>()
          if (!row) throw new ApiError('invalid_blob')
          if (!(await intact(env, row))) throw new ApiError('corrupt_data', 500)
          prepared.push({ step, kind, row })
        }
      }
    }
    for (const item of prepared) {
      const row =
        item.row ??
        (await receive(
          env,
          p,
          guide.id,
          item.step.id,
          item.kind,
          item.bytes!,
          item.mime!,
        ))
      if (!item.row) created.push(row.key)
      else staged.add(row.key)
      pending.push(row)
      item.step.screenshot![item.kind] = row.key
    }
    guide.updatedAt = new Date().toISOString()
    const writeId = newId(),
      guard =
        'EXISTS(SELECT 1 FROM capture_uploads WHERE workspace_id=? AND guide_id=? AND commit_id=? AND committed_at IS NULL)',
      args = [p.workspace_id, guide.id, writeId]
    const unused = await env.DB.prepare(
      'SELECT key FROM capture_blobs WHERE workspace_id=? AND guide_id=?',
    )
      .bind(p.workspace_id, guide.id)
      .all<{ key: string }>()
    await env.DB.batch([
      // Blob references and guide/history become visible at this batch commit.
      // D1 still checks every foreign key at the end of the transaction.
      env.DB.prepare('PRAGMA defer_foreign_keys=ON'),
      env.DB.prepare(
        'UPDATE capture_uploads SET commit_id=? WHERE workspace_id=? AND guide_id=? AND actor=? AND uuid=? AND committed_at IS NULL',
      ).bind(writeId, p.workspace_id, guide.id, actor(p), guide.uuid),
      ...pending.map((row) =>
        env.DB.prepare(
          `INSERT INTO blobs SELECT ?,?,?,?,?,?,?,?,? WHERE ${guard}${staged.has(row.key) ? ' AND EXISTS(SELECT 1 FROM capture_blobs WHERE key=? AND workspace_id=? AND guide_id=? AND step_id=? AND kind=? AND mime=? AND bytes=? AND sha256=?)' : ''}`,
        ).bind(
          ...rowValues(row),
          ...args,
          ...(staged.has(row.key)
            ? [
                row.key,
                p.workspace_id,
                guide.id,
                row.step_id,
                row.kind,
                row.mime,
                row.bytes,
                row.sha256,
              ]
            : []),
        ),
      ),
      ...creationStatements(env, p, guide, writeId, guard, args),
      env.DB.prepare(
        'UPDATE capture_uploads SET committed_at=?,updated_at=? WHERE workspace_id=? AND guide_id=? AND commit_id=? AND committed_at IS NULL',
      ).bind(now(), now(), ...args),
      env.DB.prepare(
        'DELETE FROM capture_blobs WHERE workspace_id=? AND guide_id=? AND EXISTS(SELECT 1 FROM capture_uploads WHERE workspace_id=? AND guide_id=? AND commit_id=? AND committed_at IS NOT NULL)',
      ).bind(p.workspace_id, guide.id, ...args),
    ])
    await discard(env, [...created, ...unused.results.map((row) => row.key)])
    return result()
  } catch (error) {
    await discard(env, created)
    if (error instanceof Error && error.message.includes('sd_invalid_blob'))
      throw new ApiError('invalid_blob')
    throw error
  }
}
