import { it, expect } from 'vitest'
import { stepSchema } from '@stepdoc/schema'
import { sealAi, openAi, updateAi, aiMetadata } from '../src/ai/private'
import { applyAiSuggestions } from '../src/ai'

const config = {
  enabled: true,
  provider: 'local' as const,
  model: 'chosen-model',
  baseUrl: 'http://127.0.0.1:11434/v1/',
  apiKey: 'private-fixture-key',
}
it('authenticates encrypted provider settings to workspace/key and detects corruption', async () => {
  const secret = 'a'.repeat(64)
  const sealed = await sealAi(config, secret, 'workspace-a')
  expect(sealed).not.toContain(config.apiKey)
  expect(await openAi({ version: 1, sealed }, secret, 'workspace-a')).toEqual(
    config,
  )
  await expect(
    openAi({ version: 1, sealed }, secret, 'workspace-b'),
  ).rejects.toThrow()
  await expect(
    openAi({ version: 1, sealed }, 'b'.repeat(64), 'workspace-a'),
  ).rejects.toThrow()
  await expect(
    openAi(
      { version: 1, sealed: 'ff' + sealed.slice(2) },
      secret,
      'workspace-a',
    ),
  ).rejects.toThrow()
  expect(JSON.stringify(aiMetadata(config, 1))).not.toContain(config.apiKey)
})
it('preserves only same-provider/endpoint keys and permits explicit removal while disabled', () => {
  const { apiKey: _key, ...publicConfig } = config
  expect(updateAi({ ...publicConfig, version: 1 }, config).config.apiKey).toBe(
    config.apiKey,
  )
  expect(
    updateAi(
      {
        ...publicConfig,
        baseUrl: 'http://localhost:11434/v1/',
        version: 1,
      },
      config,
    ).config.apiKey,
  ).toBeUndefined()
  expect(
    updateAi(
      {
        ...publicConfig,
        provider: 'openai',
        baseUrl: undefined,
        enabled: false,
        apiKey: null,
        version: 1,
      },
      config,
    ).config.apiKey,
  ).toBeUndefined()
  expect(() =>
    updateAi(
      {
        ...publicConfig,
        provider: 'openai',
        baseUrl: undefined,
        apiKey: null,
        version: 1,
      },
      config,
    ),
  ).toThrow()
  expect(() =>
    updateAi(
      { ...publicConfig, baseUrl: 'http://example.test/v1/', version: 1 },
      config,
    ),
  ).toThrow()
})
it('applies prose and derived checks without model-authored values/actions or changed source pixels', () => {
  const source = stepSchema.parse({
    id: 'source',
    index: 1,
    type: 'action',
    action: 'fill',
    title: 'Fill account',
    value: { kind: 'secret', variable: 'account' },
    screenshot: { rendered: 'masked-source', width: 1200, height: 900 },
    redactions: [
      {
        kind: 'custom',
        source: 'manual',
        rect: { x: 2, y: 3, width: 40, height: 30 },
        status: 'applied',
      },
    ],
    edits: {
      annotations: [{ type: 'rectangle', x: 2, y: 3, width: 40, height: 30 }],
    },
    expect: { visible: { role: 'button', name: 'Continue' } },
  })
  const rewrite = applyAiSuggestions(
    [source],
    {
      suggestions: [
        {
          kind: 'rewrite',
          steps: [1],
          title: 'Enter the account',
          description: 'Use the configured account.',
        },
      ],
    },
    [0],
  )[0]!.step
  expect(rewrite.action).toBe('fill')
  expect(rewrite.value).toEqual(source.value)
  expect(rewrite.screenshot).toEqual(source.screenshot)
  expect(source.title).toBe('Fill account')
  const check = applyAiSuggestions(
    [source],
    {
      suggestions: [
        {
          kind: 'check',
          steps: [1],
          title: 'Check Continue',
          description: '',
        },
      ],
    },
    [0],
  )
  expect(check[0]!.step).toEqual(source)
  expect(check[1]!.step.expect).toEqual(source.expect)
  expect(check[1]!.sourceId).toBe(source.id)
  expect(check[1]!.step.edits).toEqual(source.edits)
  expect(check[1]!.step.redactions).toEqual(source.redactions)
})
it('merges reviewed adjacent sources into an inert manual step while retaining the first image', () => {
  const steps = [1, 2].map((index) =>
    stepSchema.parse({
      id: String(index),
      index,
      type: 'action',
      action: 'click',
      title: 'Continue',
      redactions: [
        {
          kind: 'custom',
          source: 'manual',
          rect: { x: 2, y: 3, width: 40, height: 30 },
          status: 'applied',
        },
      ],
      edits: {
        annotations: [{ type: 'rectangle', x: 2, y: 3, width: 40, height: 30 }],
      },
      screenshot: {
        rendered: `masked-${index}`,
        width: 100,
        height: 100,
      },
    }),
  )
  const result = applyAiSuggestions(
    steps,
    {
      suggestions: [
        {
          kind: 'merge',
          steps: [1, 2],
          title: 'Continue twice',
          description: 'Follow both instructions.',
        },
      ],
    },
    [0],
  )
  expect(result).toHaveLength(1)
  expect(result[0]!.step.type).toBe('manual')
  expect(result[0]!.step.action).toBeUndefined()
  expect(result[0]!.step.screenshot).toEqual(steps[0]!.screenshot)
  expect(result[0]!.step.edits).toEqual(steps[0]!.edits)
  expect(result[0]!.step.redactions).toEqual(steps[0]!.redactions)
  expect(() =>
    applyAiSuggestions(
      steps,
      {
        suggestions: [
          {
            kind: 'merge',
            steps: [1, 2],
            title: 'Continue',
            description: '',
          },
        ],
      },
      [0, 0],
    ),
  ).toThrow()
})
