import { NextResponse, type NextRequest } from 'next/server'
import { serveClient } from './storage-v2/client'

export async function proxy(request: NextRequest) {
  if (process.env.STEPDOC_NODE_V2 !== '1') return NextResponse.next()
  const api = process.env.STEPDOC_API_PATH ?? '/api/v1'
  if (request.nextUrl.pathname.startsWith(api + '/')) return NextResponse.next()
  return serveClient(request)
}
export const config = { matcher: '/:path*' }
