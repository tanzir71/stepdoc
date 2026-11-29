import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdir, mkdtemp } from 'node:fs/promises'

const target =
  process.argv.find((value) => value.startsWith('--target='))?.slice(9) || 'php'
if (!['php', 'worker', 'node'].includes(target))
  throw new Error('Expected --target=php|worker|node')
const require = createRequire(import.meta.url)
const cli = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs')
async function run(args, cwd, extraEnv = {}) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, ...extraEnv, STEPDOC_CONTRACT_TARGET: target },
    stdio: 'inherit',
    windowsHide: true,
  })
  const handlers = ['SIGTERM', 'SIGINT'].map((signal) => {
    const stop = () => child.kill(signal)
    process.once(signal, stop)
    return [signal, stop]
  })
  try {
    return await new Promise((resolve) => {
      child.once('error', () => resolve(1))
      child.once('exit', (code) => resolve(code ?? 1))
    })
  } finally {
    for (const [signal, stop] of handlers) process.removeListener(signal, stop)
  }
}
// Hosted contracts must exercise this source tree's production client, never a stale dist/.
const appRequire = createRequire(
  new URL('../../apps/app/package.json', import.meta.url),
)
const vite = join(
  dirname(appRequire.resolve('vite/package.json')),
  'bin/vite.js',
)
let built = await run(
  [vite, 'build'],
  new URL('../../apps/app/', import.meta.url),
)
const workerEnv = {}
if (!built && target === 'worker') {
  const results = fileURLToPath(new URL('../../test-results/', import.meta.url))
  await mkdir(results, { recursive: true })
  const directory = await mkdtemp(join(results, 'worker-build-'))
  const bundle = join(directory, 'worker.mjs')
  built = await run(
    [
      fileURLToPath(
        new URL('../../servers/worker/scripts/build.mjs', import.meta.url),
      ),
      bundle,
    ],
    new URL('../../servers/worker/', import.meta.url),
  )
  if (!built) workerEnv.STEPDOC_CONTRACT_WORKER_BUNDLE = bundle
}
if (!built && target === 'node') {
  built = await run(
    [
      fileURLToPath(
        new URL('../../apps/web/scripts/stage-client.mjs', import.meta.url),
      ),
    ],
    new URL('../../apps/web/', import.meta.url),
  )
  if (!built)
    built = await run(
      [
        createRequire(
          new URL('../../apps/web/package.json', import.meta.url),
        ).resolve('next/dist/bin/next'),
        'build',
      ],
      new URL('../../apps/web/', import.meta.url),
      { STEPDOC_TEST_MODE: '1', NEXT_TELEMETRY_DISABLED: '1' },
    )
}
process.exitCode =
  built ||
  (await run(
    [
      cli,
      'run',
      ...(target === 'worker' || target === 'node'
        ? ['--config', `vitest.${target}.config.ts`]
        : []),
    ],
    new URL('./', import.meta.url),
    workerEnv,
  ))
