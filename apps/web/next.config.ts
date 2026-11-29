import type { NextConfig } from 'next'
import { resolve } from 'node:path'
const config: NextConfig = {
  transpilePackages: ['@stepdoc/schema', '@stepdoc/core', '@stepdoc/storage'],
  serverExternalPackages: ['sharp', 'pg'],
  // Preserve the API's 16 MiB raster limit through Next's proxy body clone.
  experimental: { proxyClientMaxBodySize: 17 * 1024 * 1024 },
  turbopack: { root: resolve(process.cwd(), '../..') },
}
export default config
