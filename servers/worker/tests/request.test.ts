import { describe, expect, it } from 'vitest'
import { config, jsonBody, readBounded, MAX_UPLOAD_BYTES } from '../src/util'
import type { Bindings } from '../src/types'
const bindings = (vars: Partial<Bindings>) => ({ ...vars }) as Bindings
describe('Worker ingress and configuration limits', () => {
  it('accepts only a canonical HTTPS or loopback origin, bounded sizes and installation-relative API path', () => {
    expect(
      config(
        bindings({
          STEPDOC_ORIGIN: 'https://docs.example',
          STEPDOC_API_PATH: '/tools/api/v1',
        }),
      ),
    ).toMatchObject({
      origin: 'https://docs.example',
      apiPath: '/tools/api/v1',
      maxUploadBytes: MAX_UPLOAD_BYTES,
    })
    for (const vars of [
      { STEPDOC_ORIGIN: 'http://untrusted.example' },
      { STEPDOC_ORIGIN: 'https://PRIVATE_USER:PRIVATE_PASSWORD@docs.example' },
      { STEPDOC_ORIGIN: 'https://docs.example/path' },
      { STEPDOC_API_PATH: '/api/v1/../public' },
      { STEPDOC_MAX_UPLOAD_BYTES: '0' },
      { STEPDOC_MAX_UPLOAD_BYTES: String(MAX_UPLOAD_BYTES + 1) },
      { STEPDOC_PAGE_SIZE: '101' },
    ]) {
      expect(() => config(bindings(vars))).toThrow(
        'Storage operation failed: invalid_options',
      )
    }
  })
  it('counts actual UTF-8 bytes even if Content-Length is missing or understated', async () => {
    const request = () =>
      new Request('https://fixture.test/', {
        method: 'POST',
        headers: { 'content-length': '1' },
        body: 'é'.repeat(5),
      })
    await expect(readBounded(request(), 9)).rejects.toMatchObject({
      code: 'upload_too_large',
      status: 413,
    })
    expect(await readBounded(request(), 10)).toHaveLength(10)
  })
  it('cancels an overflowing chunked body before collecting an unbounded payload', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(8))
      },
      cancel() {
        cancelled = true
      },
    })
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      body: stream,
      duplex: 'half',
    }
    await expect(
      readBounded(new Request('https://fixture.test/', init), 10),
    ).rejects.toMatchObject({ code: 'upload_too_large' })
    expect(cancelled).toBe(true)
  })
  it('rejects malformed JSON/UTF-8 without returning its private contents, and checks MIME before reading', async () => {
    for (const body of ['{"PRIVATE_BROKEN":', new Uint8Array([0xff, 0xff])]) {
      const request = new Request('https://fixture.test/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
      await expect(jsonBody(request)).rejects.toMatchObject({
        code: 'invalid_guide',
        message: 'Storage operation failed: invalid_guide',
      })
    }
    await expect(
      jsonBody(
        new Request('https://fixture.test/', {
          method: 'POST',
          body: 'PRIVATE_PLAIN',
        }),
      ),
    ).rejects.toMatchObject({ code: 'unsupported_media_type', status: 415 })
  })
})
