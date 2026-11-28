import type { D1Database, R2Bucket } from '@cloudflare/workers-types'
import type { ApiScope } from './util'

export interface Bindings {
  DB: D1Database
  BLOBS: R2Bucket
  STEPDOC_ORIGIN?: string
  STEPDOC_API_PATH?: string
  STEPDOC_MAX_UPLOAD_BYTES?: string
  STEPDOC_PAGE_SIZE?: string
}
export interface Principal {
  id: string
  workspace_id: string
  scopes: ApiScope[]
  extension_id: string | null
}
