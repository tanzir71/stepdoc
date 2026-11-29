import type { Bindings, Principal } from './types'
import { guideRow } from './guides'
import { ApiError, hash, hex, readBounded } from './util'

export const validBlobKey = (key: string) =>
  /^[a-f0-9]{48}\.(?:png|webp)$/.test(key)
interface BlobRow {
  key: string
  mime: string
  bytes: number
  sha256: string
}
export async function putBlob(
  env: Bindings,
  principal: Principal,
  id: string,
  request: Request | FormData,
  maxBytes: number,
) {
  const current = await guideRow(env, principal.workspace_id, id)
  const form =
    request instanceof FormData ? request : await uploadForm(request, maxBytes)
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
  if (file.size < 12) throw new ApiError('invalid_blob')
  const bytes = new Uint8Array(await file.arrayBuffer())
  // Transport signature only. Never decode, resize or inspect image pixels.
  const png =
    file.type === 'image/png' &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)
  const webp =
    file.type === 'image/webp' &&
    new TextDecoder().decode(bytes.subarray(0, 4)) === 'RIFF' &&
    new TextDecoder().decode(bytes.subarray(8, 12)) === 'WEBP'
  if (!png && !webp) throw new ApiError('invalid_blob')
  const sha256 = await hash(bytes)
  const key =
    hex(crypto.getRandomValues(new Uint8Array(24))) + (png ? '.png' : '.webp')
  await env.BLOBS.put(key, bytes, {
    httpMetadata: { contentType: file.type },
    sha256,
  })
  // R2 stays private. Only this committed D1 association makes bytes reachable.
  try {
    const result = await env.DB.prepare(
      `INSERT INTO blobs(key,workspace_id,guide_id,step_id,kind,mime,bytes,sha256,created_at)
      SELECT ?,?,?,?,?,?,?,?,? FROM guides WHERE workspace_id=? AND id=? AND version=? AND deleted_at IS NULL`,
    )
      .bind(
        key,
        principal.workspace_id,
        id,
        stepId,
        kind,
        file.type,
        file.size,
        sha256,
        new Date().toISOString(),
        principal.workspace_id,
        id,
        current.version,
      )
      .run()
    if (!result.meta.changes) throw new ApiError('conflict', 409)
  } catch (error) {
    const known = await env.DB.prepare('SELECT key FROM blobs WHERE key=?')
      .bind(key)
      .first()
      .catch(() => undefined)
    if (known === null) await env.BLOBS.delete(key).catch(() => {})
    if (!known) throw error
  }
  return { key }
}
export async function uploadForm(request: Request, maxBytes: number) {
  const contentType = request.headers.get('content-type')
  if (!contentType?.toLowerCase().startsWith('multipart/form-data;'))
    throw new ApiError('invalid_blob')
  const body = await readBounded(request, maxBytes + 65536)
  let form: FormData
  try {
    form = await new Request('https://private.invalid/', {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: new Uint8Array(body),
    }).formData()
  } catch {
    throw new ApiError('invalid_blob')
  }
  return form
}
export async function getBlob(env: Bindings, workspace: string, key: string) {
  if (!validBlobKey(key)) throw new ApiError('not_found', 404)
  const row = await env.DB.prepare(
    `SELECT b.key,b.mime,b.bytes,b.sha256 FROM blobs b JOIN guides g ON g.workspace_id=b.workspace_id AND g.id=b.guide_id
    WHERE b.key=? AND b.workspace_id=? AND g.deleted_at IS NULL`,
  )
    .bind(key, workspace)
    .first<BlobRow>()
  if (!row) throw new ApiError('not_found', 404)
  const object = await env.BLOBS.get(key)
  if (!object || object.size !== row.bytes)
    throw new ApiError('corrupt_data', 500)
  const bytes = new Uint8Array(await object.arrayBuffer())
  if ((await hash(bytes)) !== row.sha256)
    throw new ApiError('corrupt_data', 500)
  return new Response(bytes, {
    headers: {
      'Content-Type': row.mime,
      'Content-Length': String(bytes.length),
      ETag: `"${row.sha256}"`,
    },
  })
}
