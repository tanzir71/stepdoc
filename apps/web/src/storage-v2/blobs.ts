import { Database } from './database'
import { guideRow } from './guides'
import { Objects } from './objects'
import { ApiError, hash, readBounded, type Principal } from './config'
import { randomBytes } from 'node:crypto'
import { requireLive } from './sessions'

export const validBlobKey = (key: string) =>
  /^[a-f0-9]{48}\.(?:png|webp)$/.test(key)
export async function putBlob(
  db: Database,
  objects: Objects,
  principal: Principal,
  id: string,
  form: FormData,
  maxBytes: number,
) {
  const current = await db.workspace(principal.workspace_id, (client) =>
    guideRow(client, principal.workspace_id, id),
  )
  const entries = [...form]
  if (
    entries.length !== 3 ||
    new Set(entries.map(([key]) => key)).size !== 3 ||
    entries.some(([key]) => !['file', 'stepId', 'kind'].includes(key))
  )
    throw new ApiError('invalid_blob')
  const file = form.get('file'),
    stepId = form.get('stepId'),
    kind = form.get('kind')
  if (
    !(file instanceof Blob) ||
    typeof stepId !== 'string' ||
    typeof kind !== 'string' ||
    !['original', 'rendered', 'thumb'].includes(kind) ||
    !current.guide.steps.some((step) => step.id === stepId)
  )
    throw new ApiError('invalid_blob')
  if (file.size > maxBytes) throw new ApiError('upload_too_large', 413)
  const value = new Uint8Array(await file.arrayBuffer())
  const extension = image(value, file.type, maxBytes)
  const sha256 = hash(value)
  const key = randomBytes(24).toString('hex') + '.' + extension
  await objects.put(key, value, file.type)
  try {
    await db.auth(async (client) => {
      await requireLive(client, principal, 'guides:write')
      const result = await client.query(
        `INSERT INTO stepdoc_v2.blobs(key,workspace_id,guide_id,step_id,kind,mime,bytes,sha256,created_at)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 FROM stepdoc_v2.guides WHERE workspace_id=$2 AND id=$3 AND version=$10 AND deleted_at IS NULL`,
        [
          key,
          principal.workspace_id,
          id,
          stepId,
          kind,
          file.type,
          file.size,
          sha256,
          new Date().toISOString(),
          current.version,
        ],
      )
      if (result.rowCount !== 1) throw new ApiError('conflict', 409)
    }, principal.workspace_id)
  } catch (error) {
    const known = await db
      .workspace(principal.workspace_id, (client) =>
        client.query('SELECT key FROM stepdoc_v2.blobs WHERE key=$1', [key]),
      )
      .catch(() => undefined)
    if (known?.rowCount === 0) await objects.remove(key).catch(() => {})
    if (!known?.rowCount) throw error
  }
  return { key }
}
export async function uploadForm(request: Request, maxBytes: number) {
  const contentType = request.headers.get('content-type')
  if (!contentType?.toLowerCase().startsWith('multipart/form-data;'))
    throw new ApiError('invalid_blob')
  const bytes = await readBounded(request, maxBytes + 65536)
  let form: FormData
  try {
    form = await new Request('https://private.invalid/', {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: bytes,
    }).formData()
  } catch {
    throw new ApiError('invalid_blob')
  }
  return form
}
/** Envelope validation only; images are never decoded or transformed on Node. */
export function image(value: Uint8Array, mime: string, maxBytes: number) {
  if (value.length > maxBytes) throw new ApiError('upload_too_large', 413)
  if (value.length < 12) throw new ApiError('invalid_blob')
  const png =
    mime === 'image/png' &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => value[i] === n)
  const webp =
    mime === 'image/webp' &&
    Buffer.from(value.subarray(0, 4)).toString() === 'RIFF' &&
    Buffer.from(value.subarray(8, 12)).toString() === 'WEBP'
  if (!png && !webp) throw new ApiError('invalid_blob')
  return png ? 'png' : 'webp'
}
export async function getBlob(
  db: Database,
  objects: Objects,
  workspace: string,
  key: string,
) {
  if (!validBlobKey(key)) throw new ApiError('not_found', 404)
  const row = await db.workspace(
    workspace,
    async (client) =>
      (
        await client.query<{ mime: string; bytes: number; sha256: string }>(
          `SELECT b.mime,b.bytes,b.sha256 FROM stepdoc_v2.blobs b JOIN stepdoc_v2.guides g ON g.workspace_id=b.workspace_id AND g.id=b.guide_id
     WHERE b.key=$1 AND b.workspace_id=$2 AND g.deleted_at IS NULL`,
          [key, workspace],
        )
      ).rows[0],
  )
  if (!row) throw new ApiError('not_found', 404)
  const bytes = await objects.get(key)
  if (bytes.length !== row.bytes || hash(bytes) !== row.sha256)
    throw new ApiError('corrupt_data', 500)
  return new Response(bytes, {
    headers: {
      'Content-Type': row.mime,
      'Content-Length': String(bytes.length),
      ETag: `"${row.sha256}"`,
    },
  })
}
