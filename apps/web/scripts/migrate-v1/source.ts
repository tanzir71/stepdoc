import { createClient } from '@supabase/supabase-js'
import { databasePool } from '../../src/storage-v2/database'
import {
  v1GuideSchema,
  type V1Guide,
} from '@stepdoc/schema/migrations/v1-to-guide1'
import type { MigrationConfig } from './types'

export const MAX_IMAGE = 16 * 1024 * 1024
export const MAX_METADATA = 2 * 1024 * 1024

// Project in SQL: value/unknown properties and input innerText/text never cross
// the database boundary. Do not replace this with SELECT *, row_to_json or db.ts.
const steps = `SELECT s.id,s.guide_id,s.position,s.type,
  CASE WHEN s.element_meta->>'event'='input' THEN 'Fill field' ELSE s.text END AS text,
  s.page_url,s.screenshot_path,s.rendered_path,s.click,s.edits,s.created_at,
  CASE WHEN s.element_meta IS NULL THEN NULL ELSE
    (SELECT jsonb_object_agg(e.key,e.value) FROM jsonb_each(s.element_meta) e
     WHERE e.key=ANY(ARRAY['event','tag','role','label','ariaLabel','placeholder','alt','title','name','inputType','autocomplete','optionLabel','selector','rect','url','lowConfidence'])
       OR (e.key='innerText' AND s.element_meta->>'event'<>'input')) END AS element_meta
  FROM public.steps s WHERE guide_id=$1 ORDER BY position,id LIMIT 501`

export async function legacySource(config: MigrationConfig['source']) {
  const pool = databasePool(config.databaseUrl)
  const origin = new URL(config.storageUrl).origin
  const storage = createClient(config.storageUrl, config.storageKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: async (input, init) => {
        const url = new URL(
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
        )
        if (
          url.origin !== origin ||
          !url.pathname.startsWith('/storage/v1/') ||
          (init?.method ?? 'GET').toUpperCase() !== 'GET'
        )
          throw new Error('source_unavailable')
        const response = await fetch(input, {
          ...init,
          redirect: 'manual',
          signal: AbortSignal.timeout(15000),
        })
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel()
          throw new Error('source_unavailable')
        }
        const limit = url.pathname.startsWith('/storage/v1/bucket/')
          ? 65536
          : MAX_IMAGE
        const length = response.headers.get('content-length')
        if (length && (!/^\d+$/.test(length) || Number(length) > limit)) {
          await response.body?.cancel()
          throw new Error('source_unavailable')
        }
        const reader = response.body?.getReader()
        const chunks: Uint8Array[] = []
        let size = 0
        if (reader)
          try {
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              size += value.length
              if (size > limit) {
                await reader.cancel()
                throw new Error('source_unavailable')
              }
              chunks.push(value)
            }
          } finally {
            reader.releaseLock()
          }
        return new Response(Buffer.concat(chunks), {
          status: response.status,
          headers: response.headers,
        })
      },
    },
  })
  return {
    async guide(id: string): Promise<V1Guide> {
      const db = await pool.connect()
      try {
        await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const guides = await db.query(
          `SELECT id,title,description,source_url,is_public,public_id,created_at,updated_at FROM public.guides WHERE id=$1`,
          [id],
        )
        const rows = await db.query(steps, [id])
        if (!guides.rows[0]) throw new Error('source_missing')
        const date = (value: unknown) =>
          value instanceof Date ? value.toISOString() : value
        const source: unknown = {
          ...guides.rows[0],
          created_at: date(guides.rows[0].created_at),
          updated_at: date(guides.rows[0].updated_at),
          steps: rows.rows.map((row) => ({
            ...row,
            created_at: date(row.created_at),
          })),
        }
        // Strip unknown nested properties before serialization, including edits.
        const guide = v1GuideSchema.parse(source)
        const serialized = JSON.stringify(guide)
        if (Buffer.byteLength(serialized) > MAX_METADATA)
          throw new Error('source_invalid')
        await db.query('COMMIT')
        return guide
      } finally {
        await db.query('ROLLBACK').catch(() => {})
        db.release()
      }
    },
    async image(guide: V1Guide, step: V1Guide['steps'][number]) {
      const path = step.screenshot_path ?? step.rendered_path
      // Only this selected guide's v1 raster objects; never signed/public URLs.
      if (
        !path ||
        !new RegExp(
          `^guides/${guide.id}/${step.id}/(?:original|rendered)\\.(?:png|webp)$`,
          'i',
        ).test(path)
      )
        throw new Error('source_image_invalid')
      const { data: bucket, error: bucketError } =
        await storage.storage.getBucket(config.bucket)
      if (
        bucketError ||
        bucket?.id !== config.bucket ||
        bucket.public !== false
      )
        throw new Error('source_unavailable')
      const { data, error } = await storage.storage
        .from(config.bucket)
        .download(path)
      if (error || !data || data.size > MAX_IMAGE)
        throw new Error('source_image_missing')
      return { bytes: Buffer.from(await data.arrayBuffer()), mime: data.type }
    },
    close: () => pool.end(),
  }
}
