import { createClient } from '@supabase/supabase-js'
import { ApiError, type Settings } from './config'

/** Private unchanged raster storage. No signed/public URLs or image transforms. */
export class Objects {
  private readonly client
  constructor(private readonly settings: Settings) {
    const origin = new URL(settings.storageUrl).origin
    this.client = createClient(settings.storageUrl, settings.storageKey, {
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
          if (url.origin !== origin || !url.pathname.startsWith('/storage/v1/'))
            throw new ApiError('storage_unavailable', 503)
          const response = await fetch(input, {
            ...init,
            redirect: 'manual',
            signal: AbortSignal.timeout(10000),
          })
          if (response.status >= 300 && response.status < 400)
            throw new ApiError('storage_unavailable', 503)
          const maximum = settings.maxUploadBytes + 65536
          const length = response.headers.get('content-length')
          if (length && (!/^[0-9]+$/.test(length) || Number(length) > maximum))
            throw new ApiError('storage_unavailable', 503)
          const reader = response.body?.getReader()
          const chunks: Uint8Array[] = []
          let size = 0
          if (reader) {
            try {
              for (;;) {
                const { done, value } = await reader.read()
                if (done) break
                size += value.length
                if (size > maximum) {
                  await reader.cancel().catch(() => {})
                  throw new ApiError('storage_unavailable', 503)
                }
                chunks.push(value)
              }
            } finally {
              reader.releaseLock()
            }
          }
          return new Response(
            response.status === 204 ? null : Buffer.concat(chunks),
            { status: response.status, headers: response.headers },
          )
        },
      },
    })
  }
  async check() {
    const { data, error } = await this.client.storage.getBucket(
      this.settings.bucket,
    )
    if (
      error ||
      !data ||
      data.public !== false ||
      data.id !== this.settings.bucket
    )
      throw new ApiError('storage_unavailable', 503)
  }
  async create() {
    const { error } = await this.client.storage.createBucket(
      this.settings.bucket,
      {
        public: false,
        fileSizeLimit: this.settings.maxUploadBytes,
        allowedMimeTypes: ['image/png', 'image/webp'],
      },
    )
    if (error && error.message !== 'The resource already exists')
      throw new ApiError('storage_unavailable', 503)
    await this.check()
  }
  async put(key: string, bytes: Uint8Array, mime: string) {
    await this.check()
    const { error } = await this.client.storage
      .from(this.settings.bucket)
      .upload(key, bytes, { contentType: mime, upsert: false })
    if (error) throw new ApiError('storage_unavailable', 503)
  }
  async get(key: string) {
    await this.check()
    const { data, error } = await this.client.storage
      .from(this.settings.bucket)
      .download(key)
    if (error || !data) throw new ApiError('corrupt_data', 500)
    if (data.size > this.settings.maxUploadBytes)
      throw new ApiError('corrupt_data', 500)
    return new Uint8Array(await data.arrayBuffer())
  }
  async remove(key: string) {
    const { error } = await this.client.storage
      .from(this.settings.bucket)
      .remove([key])
    if (error) throw new ApiError('storage_unavailable', 503)
  }
}
