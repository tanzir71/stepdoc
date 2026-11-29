import { afterEach, it, expect, vi } from 'vitest'
import { AiClient } from '../src/ai'
import type { AiContext } from '@stepdoc/schema/ai'
const context: AiContext = {
  schema: 'stepdoc/ai-context@1',
  task: 'cleanup',
  steps: [
    {
      step: 1,
      type: 'manual',
      title: 'Continue',
      description: '',
      target: { role: '', name: '' },
      hasExpectedResult: false,
    },
  ],
}
afterEach(() => vi.unstubAllGlobals())
it('rejects unexpected fields and oversized context before any authenticated request', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  const client = new AiClient(
    'http://localhost:3000/api/v1/',
    async () => 'sd_private-test-token',
  )
  await expect(
    client.rewrite({ ...context, value: 'PRIVATE_LITERAL' } as AiContext),
  ).rejects.toThrow()
  await expect(
    client.rewrite({
      ...context,
      steps: Array.from({ length: 500 }, (_, i) => ({
        ...context.steps[0]!,
        step: i + 1,
        description: 'x'.repeat(8192),
      })),
    }),
  ).rejects.toThrow()
  expect(fetcher).not.toHaveBeenCalled()
})
it('fetches credentials fresh and omits cookies, redirects and referrers', async () => {
  const fetcher = vi.fn(async (_input: unknown, _init: RequestInit) =>
    Response.json({ suggestions: [] }),
  )
  vi.stubGlobal('fetch', fetcher)
  const credential = vi.fn(async () => 'sd_private-test-token')
  const client = new AiClient('http://localhost:3000/tools/api/v1/', credential)
  await client.rewrite(context)
  await client.rewrite(context)
  expect(credential).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    headers: { Authorization: 'Bearer sd_private-test-token' },
  })
})
