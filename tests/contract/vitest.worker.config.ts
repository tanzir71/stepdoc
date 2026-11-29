import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    include: [
      'storage.contract.test.ts',
      'auth.contract.test.ts',
      'capture.contract.test.ts',
      'ai.contract.test.ts',
      'worker.contract.test.ts',
      'worker.hosted.test.ts',
      'worker.auth.test.ts',
      'worker.capture.test.ts',
    ],
    env: { STEPDOC_CONTRACT_TARGET: 'worker' },
    fileParallelism: false,
    testTimeout: 30000,
    // Native multi-worker setup plus independent CLI migration/provisioning.
    hookTimeout: 90000,
  },
})
