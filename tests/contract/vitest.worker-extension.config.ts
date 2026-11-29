import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    include: ['extension.integration.test.ts'],
    env: { STEPDOC_CONTRACT_TARGET: 'worker' },
    fileParallelism: false,
    hookTimeout: 90000,
    testTimeout: 180000,
  },
})
