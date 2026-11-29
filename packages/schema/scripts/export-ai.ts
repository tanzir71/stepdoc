import { z } from 'zod'
import { writeFile, readFile } from 'node:fs/promises'
import {
  aiContextSchema,
  aiSettingsWriteSchema,
  aiSuggestionsSchema,
} from '../src/ai'
const schemas = {
  context: aiContextSchema,
  settings: aiSettingsWriteSchema,
  suggestions: aiSuggestionsSchema,
}
const output =
  JSON.stringify(
    Object.fromEntries(
      Object.entries(schemas).map(([key, schema]) => [
        key,
        z.toJSONSchema(schema),
      ]),
    ),
    null,
    2,
  ) + '\n'
const path = new URL('../../../docs/v2/ai-api.schema.json', import.meta.url)
if (process.argv.includes('--check')) {
  if ((await readFile(path, 'utf8')) !== output)
    throw new Error('Stale shared AI schemas')
} else await writeFile(path, output)
