import { describe, expect, it } from 'vitest'
import { config, jsonBody, readBounded } from './config'
import { databasePool } from './database'

const settings = {
  STEPDOC_ORIGIN: 'http://localhost:3000',
  STEPDOC_STORAGE_URL: 'http://127.0.0.1:54321',
  STEPDOC_STORAGE_KEY: 'local-unit-fixture-private-key',
}
describe('Node storage transport configuration', () => {
  it('requires encrypted remote SMTP and rejects incomplete credentials or insecure option spelling', () => {
    const smtp = {
      ...settings,
      STEPDOC_SMTP_HOST: 'smtp.fixture.test',
      STEPDOC_SMTP_USER: 'fixture-user',
      STEPDOC_SMTP_PASSWORD: 'fixture-password',
    }
    expect(config(smtp).smtp).toMatchObject({
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: 'fixture-user', pass: 'fixture-password' },
    })
    expect(config({ ...smtp, STEPDOC_SMTP_SECURE: 'true' }).smtp).toMatchObject(
      { port: 465, secure: true },
    )
    for (const invalid of [
      { STEPDOC_SMTP_PASSWORD: '' },
      { STEPDOC_SMTP_SECURE: 'FALSE' },
      { STEPDOC_SMTP_PORT: '0' },
      { STEPDOC_SMTP_HOST: 'smtp.fixture.test/path' },
    ])
      expect(() => config({ ...smtp, ...invalid })).toThrow()
  })
  it('rejects remote plaintext origins, unsafe prefixes and invalid byte limits', () => {
    for (const value of [
      'http://remote.fixture.test',
      'https://user:pass@fixture.test',
      'https://fixture.test/path',
    ])
      expect(() => config({ ...settings, STEPDOC_ORIGIN: value })).toThrow()
    for (const value of ['/api/v1/../private', '/tools/"/api/v1', 'api/v1'])
      expect(() => config({ ...settings, STEPDOC_API_PATH: value })).toThrow()
    for (const value of [
      '0',
      '-1',
      '99999999999999999999',
      String(16 * 1024 * 1024 + 1),
    ])
      expect(() =>
        config({ ...settings, STEPDOC_MAX_UPLOAD_BYTES: value }),
      ).toThrow()
  })
  it('never accepts certificate-verification downgrade parameters or non-Postgres credentials', () => {
    for (const value of [
      'https://user:password@fixture.test/db',
      'postgres://user@fixture.test/db',
      'postgres://user:password@fixture.test/db?sslmode=disable',
      'postgres://user:password@fixture.test/db?sslmode=require',
    ])
      expect(() => databasePool(value)).toThrow()
    const pool = databasePool(
      'postgres://user:password@fixture.test/db?sslmode=verify-full',
    )
    expect(pool.options.ssl).toEqual({ rejectUnauthorized: true })
    return pool.end()
  })
  it('counts streamed bytes even with a forged short length and cancels an oversized producer', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(10))
        controller.enqueue(new Uint8Array(10))
      },
      cancel() {
        cancelled = true
      },
    })
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { 'content-length': '1' },
    }
    await expect(
      readBounded(new Request('https://fixture.test/', init), 12),
    ).rejects.toMatchObject({ code: 'upload_too_large', status: 413 })
    expect(cancelled).toBe(true)
  })
  it('rejects malformed UTF-8, unsupported media and oversized declared JSON before parsing', async () => {
    await expect(
      jsonBody(
        new Request('https://fixture.test/', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: new Uint8Array([0xff]),
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_guide' })
    await expect(
      jsonBody(
        new Request('https://fixture.test/', { method: 'POST', body: '{}' }),
      ),
    ).rejects.toMatchObject({ code: 'unsupported_media_type', status: 415 })
    await expect(
      jsonBody(
        new Request('https://fixture.test/', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': '1048577',
          },
          body: '{}',
        }),
      ),
    ).rejects.toMatchObject({ code: 'upload_too_large', status: 413 })
  })
})
