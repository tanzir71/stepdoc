import {
  aiSettingsSchema,
  aiSuggestionsSchema,
  aiContextSchema,
  aiSettingsWriteSchema,
  AI_LIMITS,
  type AiContext,
  type AiSettingsWrite,
} from '@stepdoc/schema/ai'
import { storageApiUrl } from './http'
import { jsonBody } from './json-body'

export class AiClientError extends Error {
  constructor(
    readonly code:
      | 'disabled'
      | 'forbidden'
      | 'conflict'
      | 'unavailable' = 'unavailable',
  ) {
    super(code)
  }
}
/** Explicit user requests only; credentials are fetched fresh and never persisted here. */
export class AiClient {
  readonly api: string
  constructor(
    server: string,
    private readonly bearer?: () => Promise<string>,
  ) {
    this.api = storageApiUrl(server)
  }
  async request(
    path: string,
    method: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    try {
      const token = await this.bearer?.()
      const response = await fetch(this.api + path, {
        method,
        credentials: token ? 'omit' : 'same-origin',
        mode: token ? 'cors' : 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([
          AbortSignal.timeout(35000),
          ...(signal ? [signal] : []),
        ]),
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined
          ? {}
          : {
              body: jsonBody(
                body,
                path === 'ai/rewrite' ? AI_LIMITS.contextBytes : 16384,
                'invalid_options',
              ),
            }),
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new AiClientError(
          response.status === 409
            ? path === 'ai/rewrite'
              ? 'disabled'
              : 'conflict'
            : [401, 403].includes(response.status)
              ? 'forbidden'
              : 'unavailable',
        )
      }
      if (!response.headers.get('Content-Type')?.startsWith('application/json'))
        throw new AiClientError()
      const reader = response.body?.getReader()
      if (!reader) throw new AiClientError()
      let text = '',
        size = 0,
        complete = false
      const decoder = new TextDecoder('utf-8', { fatal: true })
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) {
            text += decoder.decode()
            complete = true
            break
          }
          size += value.length
          if (size > 512 * 1024) throw new AiClientError()
          text += decoder.decode(value, { stream: true })
        }
      } finally {
        if (!complete) await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
      signal?.throwIfAborted()
      return JSON.parse(text) as unknown
    } catch (error) {
      if (error instanceof AiClientError) throw error
      throw new AiClientError()
    }
  }
  async settings(signal?: AbortSignal) {
    return aiSettingsSchema.parse(
      await this.request('settings/ai', 'GET', undefined, signal),
    )
  }
  async save(value: AiSettingsWrite, signal?: AbortSignal) {
    const parsed = aiSettingsWriteSchema.safeParse(value)
    if (!parsed.success) throw new AiClientError()
    return aiSettingsSchema.parse(
      await this.request('settings/ai', 'PUT', parsed.data, signal),
    )
  }
  async rewrite(context: AiContext, signal?: AbortSignal) {
    const parsed = aiContextSchema.safeParse(context)
    if (!parsed.success) throw new AiClientError()
    return aiSuggestionsSchema.parse(
      await this.request('ai/rewrite', 'POST', parsed.data, signal),
    )
  }
}
