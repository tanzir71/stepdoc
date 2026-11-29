import { afterEach, it, expect, vi } from 'vitest'
import { CaptureAi } from './capture-ai'
import type { LegacyStorage } from './background'
import type { ConnectionVault } from './connection-vault'
import { stepSchema } from '@stepdoc/schema'

const sessionId = '10000000-0000-4000-8000-000000000001'
const jobId = '20000000-0000-4000-8000-000000000001'
function fixture() {
  const image = {
    screenshot: 'private-mask-source',
    position: 0,
  } as NonNullable<LegacyStorage['steps']>[number]
  let state: LegacyStorage = {
    captureSessionId: sessionId,
    captureReview: { phase: 'review', revision: 0 },
    capturedSteps: [
      stepSchema.parse({
        id: 'private-step-id',
        index: 1,
        type: 'action',
        action: 'click',
        title: 'Open Settings',
        target: {
          name: 'Settings',
          role: 'button',
          locators: [{ strategy: 'css', value: '#private-locator' }],
        },
      }),
    ],
    steps: [image],
  }
  let generation = crypto.randomUUID()
  const read = async () => structuredClone(state)
  let imageReads = 0
  const vault = {
    read: async () => ({
      generation,
      connection: {
        server: 'http://localhost:3000/api/v1/',
        token: 'sd_private-fixture-token',
        deviceId: 'device',
        status: 'ready',
      },
    }),
  } as unknown as ConnectionVault
  const ai = new CaptureAi({
    read: async (images = false) => {
      if (images) {
        imageReads++
        return read()
      }
      const { steps: _images, ...metadata } = state
      return structuredClone(metadata)
    },
    vault,
    mutate: (work) => work(),
    write: async (patch) => {
      state = { ...state, ...patch }
    },
  })
  return {
    ai,
    read,
    imageReads: () => imageReads,
    edit: () => {
      state.captureReview!.revision!++
    },
    replaceConnection: () => {
      generation = crypto.randomUUID()
    },
  }
}
const propose = { type: 'AI_CAPTURE_PROPOSE', sessionId, revision: 0, jobId }
const result = {
  suggestions: [
    {
      kind: 'rewrite',
      steps: [1],
      title: 'Open workspace settings',
      description: 'Choose Settings.',
    },
  ],
}
afterEach(() => vi.unstubAllGlobals())
it('requests redacted text only, then applies only its private reviewed proposals with unchanged image bytes', async () => {
  const input = fixture()
  const fetcher = vi.fn(async (_url: unknown, options: RequestInit) => {
    const text = options.body as string
    expect(text.includes('private-mask-source')).toBe(false)
    expect(text.includes('private-step-id')).toBe(false)
    expect(text.includes('private-locator')).toBe(false)
    return Response.json(result)
  })
  vi.stubGlobal('fetch', fetcher)
  expect((await input.ai.handle(propose)).ok).toBe(true)
  expect(input.imageReads()).toBe(0)
  expect((await input.read()).capturedSteps![0]!.title).toBe('Open Settings')
  await input.ai.handle({ ...propose, type: 'AI_CAPTURE_APPLY', selected: [0] })
  expect((await input.read()).capturedSteps![0]!.title).toBe(
    'Open workspace settings',
  )
  expect((await input.read()).steps![0]!.screenshot).toBe('private-mask-source')
  expect((await input.read()).captureReview!.revision).toBe(1)
  expect(input.imageReads()).toBe(0)
  expect(fetcher).toHaveBeenCalledTimes(1)
})
it('rejects stale sources, replaced connections and forged selections without a write', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(result)),
  )
  for (const mutation of ['edit', 'replaceConnection'] as const) {
    const input = fixture()
    await input.ai.handle(propose)
    input[mutation]()
    await expect(
      input.ai.handle({ ...propose, type: 'AI_CAPTURE_APPLY', selected: [0] }),
    ).rejects.toThrow()
    expect((await input.read()).capturedSteps![0]!.title).toBe('Open Settings')
  }
  const input = fixture()
  await input.ai.handle(propose)
  await expect(
    input.ai.handle({ ...propose, type: 'AI_CAPTURE_APPLY', selected: [9] }),
  ).rejects.toThrow()
})
it('cancels an in-flight request and refuses its late result', async () => {
  let finish: ((response: Response) => void) | undefined
  const fetcher = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
  )
  vi.stubGlobal('fetch', fetcher)
  const input = fixture()
  const pending = input.ai.handle(propose)
  const denied = expect(pending).rejects.toThrow()
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
  await input.ai.handle({ ...propose, type: 'AI_CAPTURE_CANCEL' })
  finish!(Response.json(result))
  await denied
  await expect(
    input.ai.handle({ ...propose, type: 'AI_CAPTURE_APPLY', selected: [0] }),
  ).rejects.toThrow()
  expect((await input.read()).captureReview!.revision).toBe(0)
})
