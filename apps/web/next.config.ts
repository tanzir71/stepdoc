import type { NextConfig } from 'next'
import { resolve } from 'node:path'
const config: NextConfig = {
  transpilePackages: ['@stepdoc/schema', '@stepdoc/core', '@stepdoc/storage'],
  serverExternalPackages: ['sharp', 'pg'],
  turbopack: { root: resolve(process.cwd(), '../..') },
}
export default config
