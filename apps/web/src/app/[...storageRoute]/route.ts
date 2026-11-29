import { handleStorage } from '@/storage-v2/handler'

// Installation prefixes use the same production handler. No filesystem fallback.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = handleStorage
export const POST = handleStorage
export const PUT = handleStorage
export const DELETE = handleStorage
export const OPTIONS = handleStorage
export const PATCH = handleStorage
export const HEAD = handleStorage
