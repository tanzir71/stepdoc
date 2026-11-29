import { it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import {
  aiContextSchema,
  aiSettingsWriteSchema,
  aiSuggestionsSchema,
  aiSettingsSchema,
} from '../src/ai'
it('keeps PHP/OpenAPI AI JSON schemas generated from the schema-owned projections', async () => {
  const supplied = JSON.parse(
    await readFile(
      new URL('../../../docs/v2/ai-api.schema.json', import.meta.url),
      'utf8',
    ),
  ) as unknown
  expect(supplied).toEqual({
    context: z.toJSONSchema(aiContextSchema),
    settings: z.toJSONSchema(aiSettingsWriteSchema),
    suggestions: z.toJSONSchema(aiSuggestionsSchema),
  })
})
it('never permits a key or ciphertext in the public settings projection', () => {
  const value = {
    enabled: false,
    provider: 'anthropic',
    model: '',
    hasKey: false,
    version: 0,
  }
  expect(aiSettingsSchema.safeParse(value).success).toBe(true)
  expect(
    aiSettingsSchema.safeParse({ ...value, apiKey: 'secret' }).success,
  ).toBe(false)
  expect(
    aiSettingsSchema.safeParse({ ...value, sealed: 'ciphertext' }).success,
  ).toBe(false)
})
