import type { D1Database, R2Bucket } from '@cloudflare/workers-types'
import type { ApiScope } from './util'

export interface Bindings {
  DB: D1Database
  BLOBS: R2Bucket
  STEPDOC_ORIGIN?: string
  STEPDOC_API_PATH?: string
  STEPDOC_MAX_UPLOAD_BYTES?: string
  STEPDOC_PAGE_SIZE?: string
  STEPDOC_AUTH_KEY?: string
  STEPDOC_MAIL_FROM?: string
  EMAIL?: {
    send(message: {
      to: string
      from: string
      subject: string
      text: string
    }): Promise<unknown>
  }
  ASSETS?: { fetch(request: Request): Promise<Response> }
}
export interface Member {
  id: string
  workspace_id: string
  email: string
  name: string
  role: 'owner' | 'editor' | 'viewer'
}
export interface Principal {
  id: string
  workspace_id: string
  scopes: ApiScope[]
  extension_id: string | null
  kind?: 'token' | 'extension' | 'session'
  created_by?: string | null
  member?: Member
}
