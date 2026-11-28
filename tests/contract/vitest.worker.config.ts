import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    // Day 1 storage matrix only. Auth/capture contracts join when Day 2 ships.
    include: ['storage.contract.test.ts', 'worker.contract.test.ts'],
    env: { STEPDOC_CONTRACT_TARGET: 'worker' },
    fileParallelism: false,
    testTimeout: 30000,
    // Native multi-worker setup plus independent CLI migration/provisioning.
    hookTimeout: 90000,
  },
})
