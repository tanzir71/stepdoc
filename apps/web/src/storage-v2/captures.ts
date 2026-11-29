import type { Guide } from '@stepdoc/schema'
import { validateGuide, validateId } from '@stepdoc/storage/guides'
import type { PoolClient } from 'pg'
import { randomBytes } from 'node:crypto'
import { actor, ApiError, hash, newId, type Principal } from './config'
import { audit, now, type AuthContext } from './auth-state'
import { Database, databaseError } from './database'
import { createGuideIn, guideRow } from './guides'
import { image } from './blobs'
import { Objects } from './objects'
import { requireLive } from './sessions'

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
type Intent = { uuid: string; actor: string; committed_at: string | null }
const values = (r: ImageRow) => [
  r.key,
  r.workspace_id,
  r.guide_id,
  r.step_id,
  r.kind,
  r.mime,
  r.bytes,
  r.sha256,
  r.created_at,
]
async function lock(client: PoolClient, p: Principal, id: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    'capture:' + p.workspace_id + ':' + id,
  ])
}
async function intent(
  client: PoolClient,
  p: Principal,
  id: string,
  uuid: string,
) {
  validateId(id)
  if (
    !/^(?:urn:uuid:)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uuid)
  )
    throw new ApiError('invalid_guide')
  await lock(client, p, id)
  await client.query(
    `INSERT INTO stepdoc_v2.capture_uploads(workspace_id,guide_id,uuid,actor,updated_at)
    SELECT $1,$2,$3,$4,$5 WHERE NOT EXISTS(SELECT 1 FROM stepdoc_v2.guides WHERE workspace_id=$1 AND id=$2)
    ON CONFLICT(workspace_id,guide_id) DO NOTHING`,
    [p.workspace_id, id, uuid, actor(p), now()],
  )
  const row = (
    await client.query<Intent>(
      'SELECT uuid,actor,committed_at FROM stepdoc_v2.capture_uploads WHERE workspace_id=$1 AND guide_id=$2 FOR UPDATE',
      [p.workspace_id, id],
    )
  ).rows[0]
  if (!row || row.uuid !== uuid || row.actor !== actor(p))
    throw new ApiError('conflict', 409)
  await client.query(
    'UPDATE stepdoc_v2.capture_uploads SET updated_at=$1 WHERE workspace_id=$2 AND guide_id=$3',
    [now(), p.workspace_id, id],
  )
  return row
}
async function intact(objects: Objects, row: ImageRow) {
  const bytes = await objects.get(row.key)
  return bytes.length === row.bytes && hash(bytes) === row.sha256
}
async function discard(
  db: Database,
  objects: Objects,
  workspace: string,
  keys: string[],
) {
  for (const key of new Set(keys)) {
    // Unknown commit outcomes retain private bytes; both staging and final rows protect them.
    const used = await db
      .workspace(workspace, (client) =>
        client.query(
          'SELECT key FROM stepdoc_v2.blobs WHERE key=$1 UNION ALL SELECT key FROM stepdoc_v2.capture_blobs WHERE key=$1',
          [key],
        ),
      )
      .catch(() => undefined)
    if (used?.rowCount === 0) await objects.remove(key).catch(() => {})
  }
}
async function expire(c: AuthContext, objects: Objects, p: Principal) {
  const keys = await c.db.workspace(p.workspace_id, async (client) => {
    const rows = (
      await client.query<{ guide_id: string }>(
        `SELECT guide_id FROM stepdoc_v2.capture_uploads WHERE workspace_id=$1 AND committed_at IS NULL AND updated_at<$2 ORDER BY updated_at LIMIT 100 FOR UPDATE SKIP LOCKED`,
        [p.workspace_id, now() - 86400],
      )
    ).rows
    if (!rows.length) return []
    const ids = rows.map((r) => r.guide_id)
    const keys = (
      await client.query<{ key: string }>(
        'SELECT key FROM stepdoc_v2.capture_blobs WHERE workspace_id=$1 AND guide_id=ANY($2::text[])',
        [p.workspace_id, ids],
      )
    ).rows.map((r) => r.key)
    await client.query(
      'DELETE FROM stepdoc_v2.capture_uploads WHERE workspace_id=$1 AND guide_id=ANY($2::text[])',
      [p.workspace_id, ids],
    )
    return keys
  })
  await discard(c.db, objects, p.workspace_id, keys)
}
async function receive(
  objects: Objects,
  p: Principal,
  id: string,
  step: string,
  kind: string,
  bytes: Uint8Array,
  mime: string,
  max: number,
): Promise<ImageRow> {
  const extension = image(bytes, mime, max),
    key = randomBytes(24).toString('hex') + '.' + extension
  await objects.put(key, bytes, mime)
  return {
    key,
    workspace_id: p.workspace_id,
    guide_id: id,
    step_id: step,
    kind,
    mime,
    bytes: bytes.length,
    sha256: hash(bytes),
    created_at: new Date().toISOString(),
  }
}
export async function stageCapture(
  c: AuthContext,
  objects: Objects,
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
  const bytes = new Uint8Array(await file.arrayBuffer())
  image(bytes, file.type, c.settings.maxUploadBytes)
  await expire(c, objects, p)
  await c.db.auth(async (client) => {
    await requireLive(client, p, 'capture:write')
    if ((await intent(client, p, id, uuid)).committed_at !== null)
      throw new ApiError('conflict', 409)
  }, p.workspace_id)
  const row = await receive(
    objects,
    p,
    id,
    step,
    kind,
    bytes,
    file.type,
    c.settings.maxUploadBytes,
  )
  const garbage = [row.key]
  try {
    const key = await c.db.auth(async (client) => {
      await requireLive(client, p, 'capture:write')
      if ((await intent(client, p, id, uuid)).committed_at !== null)
        throw new ApiError('conflict', 409)
      const old = (
        await client.query<ImageRow>(
          'SELECT * FROM stepdoc_v2.capture_blobs WHERE workspace_id=$1 AND guide_id=$2 AND step_id=$3 AND kind=$4',
          [p.workspace_id, id, step, kind],
        )
      ).rows[0]
      if (
        old &&
        old.sha256 === row.sha256 &&
        old.mime === row.mime &&
        old.bytes === row.bytes &&
        (await intact(objects, old))
      )
        return old.key
      if (
        !old &&
        Number(
          (
            await client.query<{ n: string }>(
              'SELECT COUNT(*) AS n FROM stepdoc_v2.capture_blobs WHERE workspace_id=$1 AND guide_id=$2',
              [p.workspace_id, id],
            )
          ).rows[0]?.n,
        ) >= 1000
      )
        throw new ApiError('upload_too_large', 413)
      if (old) {
        await client.query(
          'DELETE FROM stepdoc_v2.capture_blobs WHERE key=$1',
          [old.key],
        )
        garbage.push(old.key)
      }
      await client.query(
        'INSERT INTO stepdoc_v2.capture_blobs VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        values(row),
      )
      await audit(client, p.workspace_id, actor(p), 'capture.blob', row.key)
      return row.key
    }, p.workspace_id)
    await discard(c.db, objects, p.workspace_id, garbage)
    return { key }
  } catch (error) {
    await discard(c.db, objects, p.workspace_id, garbage)
    databaseError(error)
  }
}
export async function commitCapture(
  c: AuthContext,
  objects: Objects,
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
  await expire(c, objects, p)
  const capture = await c.db.auth(async (client) => {
    await requireLive(client, p, 'capture:write')
    return intent(client, p, guide.id, guide.uuid!)
  }, p.workspace_id)
  const result = async () => ({
    guide: (
      await c.db.workspace(p.workspace_id, (client) =>
        guideRow(client, p.workspace_id, guide.id),
      )
    ).guide,
    editUrl:
      c.settings.apiPath.slice(0, -'api/v1'.length) + 'g/' + guide.id + '/edit',
  })
  if (capture.committed_at !== null) return result()
  const created: string[] = [],
    pending: ImageRow[] = [],
    staged = new Set<string>()
  try {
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
            match[2]!.length > Math.ceil(c.settings.maxUploadBytes / 3) * 4
          )
            throw new ApiError('invalid_blob')
          const bytes = Buffer.from(match[2]!, 'base64')
          if (bytes.toString('base64') !== match[2])
            throw new ApiError('invalid_blob')
          image(bytes, match[1]!, c.settings.maxUploadBytes)
          prepared.push({ step, kind, bytes, mime: match[1]! })
        } else {
          const row = await c.db.workspace(
            p.workspace_id,
            async (client) =>
              (
                await client.query<ImageRow>(
                  'SELECT * FROM stepdoc_v2.capture_blobs WHERE key=$1 AND workspace_id=$2 AND guide_id=$3 AND step_id=$4 AND kind=$5',
                  [source, p.workspace_id, guide.id, step.id, kind],
                )
              ).rows[0],
          )
          if (!row) throw new ApiError('invalid_blob')
          if (!(await intact(objects, row)))
            throw new ApiError('corrupt_data', 500)
          prepared.push({ step, kind, row })
        }
      }
    }
    for (const item of prepared) {
      const row =
        item.row ??
        (await receive(
          objects,
          p,
          guide.id,
          item.step.id,
          item.kind,
          item.bytes!,
          item.mime!,
          c.settings.maxUploadBytes,
        ))
      if (item.row) staged.add(row.key)
      else created.push(row.key)
      pending.push(row)
      item.step.screenshot![item.kind] = row.key
    }
    guide.updatedAt = new Date().toISOString()
    const unused = await c.db.auth(async (client) => {
      await requireLive(client, p, 'capture:write')
      if (
        (await intent(client, p, guide.id, guide.uuid!)).committed_at !== null
      )
        return []
      for (const row of pending)
        if (staged.has(row.key)) {
          const present = await client.query(
            'SELECT 1 FROM stepdoc_v2.capture_blobs WHERE key=$1 AND workspace_id=$2 AND guide_id=$3 AND step_id=$4 AND kind=$5 AND mime=$6 AND bytes=$7 AND sha256=$8',
            [
              row.key,
              p.workspace_id,
              guide.id,
              row.step_id,
              row.kind,
              row.mime,
              row.bytes,
              row.sha256,
            ],
          )
          if (present.rowCount !== 1) throw new ApiError('invalid_blob')
        }
      const unused = (
        await client.query<{ key: string }>(
          'SELECT key FROM stepdoc_v2.capture_blobs WHERE workspace_id=$1 AND guide_id=$2',
          [p.workspace_id, guide.id],
        )
      ).rows.map((r) => r.key)
      await client.query('SET CONSTRAINTS ALL DEFERRED')
      for (const row of pending)
        await client.query(
          'INSERT INTO stepdoc_v2.blobs VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          values(row),
        )
      await createGuideIn(client, p, guide)
      await client.query(
        'UPDATE stepdoc_v2.capture_uploads SET committed_at=$1,updated_at=$1,commit_id=$2 WHERE workspace_id=$3 AND guide_id=$4',
        [now(), newId(), p.workspace_id, guide.id],
      )
      await client.query(
        'DELETE FROM stepdoc_v2.capture_blobs WHERE workspace_id=$1 AND guide_id=$2',
        [p.workspace_id, guide.id],
      )
      return unused
    }, p.workspace_id)
    await discard(c.db, objects, p.workspace_id, [...created, ...unused])
    return result()
  } catch (error) {
    await discard(c.db, objects, p.workspace_id, created)
    databaseError(error)
  }
}
