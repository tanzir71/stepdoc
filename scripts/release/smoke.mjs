import { writeArtifact as writeFile } from './archive.mjs'
import { spawn } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkRelease } from './package.mjs'
import { json, workspace } from './archive.mjs'

const distribution = join(workspace, 'site/downloads')
const candidate = JSON.parse(
  await readFile(join(distribution, 'release.json'), 'utf8'),
)
const receipt = {
  format: 'stepdoc/release-smoke@1',
  version: candidate.version,
  bundleSha256: candidate.bundle.sha256,
  runtimeSourceSha256: candidate.runtimeSourceSha256,
  packagingSourceSha256: candidate.packagingSourceSha256,
  level: 'smoke-only',
  status: 'running',
  checkedAt: new Date().toISOString(),
  steps: [],
}
const save = async () => {
  await writeFile(join(distribution, 'smoke-results.json'), json(receipt))
  await mkdir(join(workspace, 'dist'), { recursive: true })
  await writeFile(join(workspace, 'dist/smoke-results.json'), json(receipt))
}
await save()
await mkdir(join(workspace, 'test-results'), { recursive: true })
async function step(name, action) {
  const at = Date.now()
  const result = { name, status: 'running' }
  receipt.steps.push(result)
  await save()
  try {
    await action()
    result.status = 'passed'
  } catch {
    result.status = 'failed'
    throw new Error(`Release smoke failed: ${name}; see the matching local log`)
  } finally {
    result.elapsedMs = Date.now() - at
    await save()
  }
  console.log(`Release smoke passed: ${name}`)
}
async function run(name, path) {
  const log = join(workspace, 'test-results', `day7-${name}.log`)
  const output = []
  const child = spawn(process.execPath, [join(workspace, path)], {
    cwd: workspace,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const handlers = ['SIGINT', 'SIGTERM'].map((signal) => {
    const stop = () => child.kill(signal)
    process.once(signal, stop)
    return [signal, stop]
  })
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (bytes) => {
      output.push(bytes)
      if (
        output.reduce((sum, bytes) => sum + bytes.length, 0) >
        2 * 1024 * 1024
      )
        child.kill()
    })
  try {
    const code = await new Promise((accept, reject) => {
      child.once('error', reject)
      child.once('exit', accept)
    })
    await writeFile(log, Buffer.concat(output))
    if (code !== 0) throw new Error('Native smoke did not pass')
  } finally {
    for (const [signal, handler] of handlers)
      process.removeListener(signal, handler)
  }
}
try {
  await step('distribution-integrity', checkRelease)
  await step('compiled-capture', () =>
    run('compiled-capture', 'scripts/release/smoke-capture.mjs'),
  )
  await step('offline-exports', () =>
    run('offline-exports', 'apps/extension/scripts/verify-offline-exports.mjs'),
  )
  await step('packaged-browser', () =>
    run('packaged-browser', 'scripts/release/smoke-browser.mjs'),
  )
  await step('distribution-integrity-after-smoke', checkRelease)
  receipt.status = 'passed'
} catch (error) {
  receipt.status = 'failed'
  throw error
} finally {
  receipt.checkedAt = new Date().toISOString()
  await save()
}
console.log(
  `Release ${candidate.version} smoke checks passed. Broader testing remains with the owner.`,
)
