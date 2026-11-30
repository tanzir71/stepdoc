import { z } from 'zod'

const serviceUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value)
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    )
  })
export const migrationConfigSchema = z.strictObject({
  source: z.strictObject({
    databaseUrl: z.string().min(1),
    storageUrl: serviceUrl.refine((value) => new URL(value).pathname === '/'),
    storageKey: z.string().min(1).max(8192),
    bucket: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
      .default('screenshots'),
    // v1 did not persist DPR. Require an explicit value, never guess from pixels.
    devicePixelRatio: z.number().min(1).max(8),
  }),
  target: z.strictObject({
    server: serviceUrl,
    token: z.string().min(1).max(8192),
  }),
  guideIds: z
    .array(z.string().uuid())
    .min(1)
    .max(1000)
    .refine(
      (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
    ),
})
export type MigrationConfig = z.output<typeof migrationConfigSchema>
export type MigrationFailure =
  | 'source_invalid'
  | 'source_unavailable'
  | 'source_image_invalid'
  | 'source_image_missing'
  | 'source_input_rect_missing'
  | 'client_unavailable'
  | 'target_conflict'
  | 'target_unavailable'
export interface MigrationReport {
  schema: 'stepdoc/node-v1-migration@1'
  checkOnly: boolean
  results: {
    id: string
    status: 'checked' | 'imported' | 'preserved' | 'failed'
    code?: MigrationFailure
  }[]
}
