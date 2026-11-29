import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'storage.contract.test.ts',
      'auth.contract.test.ts',
      'capture.contract.test.ts',
      'ai.contract.test.ts',
      'node*.test.ts',
    ],
    env: { STEPDOC_CONTRACT_TARGET: 'node' },
    fileParallelism: false,
    testTimeout: 30000,
    // Two actual Next processes plus private native Postgres provisioning.
    hookTimeout: 90000,
  },
})
